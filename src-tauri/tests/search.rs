//! Partition search scan against the demo cluster and wrapper readers.
use kafka_visualizer::search::{scan, Caps, SearchEvent, Stop};
use kafka_visualizer::{filter_rows, to_page_with, ClusterReader, FakeReader, KeyAs, Produced, RawConfig, RawMessage, RawSnapshot, Row};
use std::sync::{atomic::AtomicBool, atomic::Ordering, Mutex};
use std::time::Duration;

/// Records every read; optionally caps page size.
struct Spy {
    inner: FakeReader,
    page: usize,
    reads: Mutex<Vec<(i64, usize)>>,
}
impl Spy {
    fn new(page: usize) -> Self {
        Spy { inner: FakeReader::new(), page, reads: Mutex::new(vec![]) }
    }
}
impl ClusterReader for Spy {
    fn snapshot(&self) -> anyhow::Result<RawSnapshot> {
        self.inner.snapshot()
    }
    fn read_messages(&self, t: &str, p: i32, from: i64, limit: usize) -> anyhow::Result<Vec<RawMessage>> {
        self.reads.lock().unwrap().push((from, limit));
        self.inner.read_messages(t, p, from, limit.min(self.page))
    }
    fn topic_configs(&self, t: &str) -> anyhow::Result<Vec<RawConfig>> {
        self.inner.topic_configs(t)
    }
    fn produce(&self, t: &str, p: Option<i32>, k: Option<&str>, h: &[(String, String)], v: &str) -> anyhow::Result<Produced> {
        self.inner.produce(t, p, k, h, v)
    }
    fn commit_offsets(&self, g: &str, t: &str, o: &[(i32, i64)]) -> anyhow::Result<Vec<(i32, Option<String>)>> {
        self.inner.commit_offsets(g, t, o)
    }
    fn delete_group(&self, g: &str) -> anyhow::Result<()> {
        self.inner.delete_group(g)
    }
    fn offsets_for_times(&self, t: &str, p: &[i32], ts: i64) -> anyhow::Result<Vec<(i32, Option<i64>)>> {
        self.inner.offsets_for_times(t, p, ts)
    }
}

fn caps(window: i64) -> Caps {
    // exhaustive scans need room for every match; tests that check the cap override it
    Caps { window, max_matches: usize::MAX, ..Caps::default() }
}

struct Run {
    events: Vec<SearchEvent>,
}
impl Run {
    fn offsets(&self) -> Vec<i64> {
        self.events
            .iter()
            .flat_map(|e| match e {
                SearchEvent::Matches { rows } => rows.clone(),
                _ => vec![],
            })
            .filter_map(|r| if let Row::Message(m) = r { Some(m.offset) } else { None })
            .collect()
    }
    fn done(&self) -> (Stop, Option<i64>) {
        match self.events.last() {
            Some(SearchEvent::Done { reason, next }) => (*reason, *next),
            e => panic!("no Done last: {e:?}"),
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn run(r: &dyn ClusterReader, topic: &str, part: i32, low: i64, high: i64, q: &str, before: Option<i64>, c: &Caps) -> Run {
    run_cancel(r, topic, part, low, high, q, before, c, &AtomicBool::new(false), false)
}

#[allow(clippy::too_many_arguments)]
fn run_cancel(r: &dyn ClusterReader, topic: &str, part: i32, low: i64, high: i64, q: &str, before: Option<i64>, c: &Caps, cancel: &AtomicBool, cancel_on_progress: bool) -> Run {
    let mut events = vec![];
    scan(r, topic, part, low, high, q, KeyAs::Text, before, cancel, &mut |e| {
        if cancel_on_progress && matches!(e, SearchEvent::Progress { .. }) {
            cancel.store(true, Ordering::SeqCst);
        }
        events.push(e)
    }, c)
    .unwrap();
    Run { events }
}

/// Matching offsets via the plain page path, newest first.
fn reference(r: &FakeReader, topic: &str, part: i32, from: i64, to: i64, q: &str) -> Vec<i64> {
    let raw = r.read_messages(topic, part, from, (to - from) as usize).unwrap();
    let page = to_page_with(raw, from, KeyAs::Text);
    let mut v: Vec<i64> = filter_rows(page.rows, q).into_iter().filter_map(|r| if let Row::Message(m) = r { Some(m.offset) } else { None }).collect();
    v.reverse();
    v
}

#[test]
fn newest_first_and_agrees_with_filter_rows() {
    let r = FakeReader::new();
    let got = run(&r, "orders", 1, 1000, 2000, "PAID", None, &caps(100));
    let want = reference(&r, "orders", 1, 1000, 2000, "PAID");
    assert!(!want.is_empty());
    assert_eq!(got.offsets(), want);
    assert_eq!(got.done(), (Stop::Finished, None));
}

#[test]
fn match_cap_stops_with_next_at_last_match() {
    let r = FakeReader::new();
    let c = Caps { max_matches: 5, ..caps(100) };
    let got = run(&r, "orders", 1, 1000, 2000, "PAID", None, &c);
    let offs = got.offsets();
    assert_eq!(offs.len(), 5);
    assert_eq!(got.done(), (Stop::MatchCap, Some(*offs.last().unwrap())));
}

#[test]
fn scan_cap_sets_next() {
    let r = FakeReader::new();
    let c = Caps { max_scanned: 300, ..caps(100) };
    let got = run(&r, "orders", 1, 1000, 2000, "", None, &c);
    assert_eq!(got.done(), (Stop::ScanCap, Some(1700)));
    assert_eq!(got.offsets().len(), 300);
}

#[test]
fn cancel_mid_scan_stops_within_one_window() {
    let r = Spy::new(usize::MAX);
    let flag = AtomicBool::new(false);
    let got = run_cancel(&r, "orders", 1, 1000, 2000, "", None, &caps(100), &flag, true);
    assert_eq!(got.done(), (Stop::Cancelled, Some(1900)));
    assert_eq!(got.offsets().len(), 100);
}

#[test]
fn budget_zero_stops_before_first_window() {
    let r = Spy::new(usize::MAX);
    let c = Caps { budget: Duration::ZERO, ..caps(100) };
    let got = run(&r, "orders", 1, 1000, 2000, "", None, &c);
    assert_eq!(got.done(), (Stop::Budget, Some(2000)));
    assert!(r.reads.lock().unwrap().is_empty());
}

#[test]
fn resume_with_before_skips_scanned_offsets() {
    let r = FakeReader::new();
    let first = run(&r, "orders", 1, 1000, 2000, "PAID", None, &Caps { max_matches: 5, ..caps(100) });
    let (_, next) = first.done();
    let second = run(&r, "orders", 1, 1000, 2000, "PAID", next, &caps(100));
    let mut all = first.offsets();
    all.extend(second.offsets());
    // next is exclusive, no overlap or loss
    assert_eq!(all, reference(&r, "orders", 1, 1000, 2000, "PAID"));
}

#[test]
fn before_bounds_reads() {
    let r = Spy::new(usize::MAX);
    let got = run(&r, "orders", 1, 1000, 2000, "", Some(1500), &caps(100));
    assert_eq!(got.offsets().len(), 500);
    assert!(got.offsets().iter().all(|o| *o < 1500));
    assert!(r.reads.lock().unwrap().iter().all(|(from, limit)| from + *limit as i64 <= 1500));
}

#[test]
fn compaction_gap_does_not_stall() {
    // inventory/0 drops offsets with o % 50 >= 45
    for w in [50, 40, 7] {
        let r = FakeReader::new();
        let got = run(&r, "inventory", 0, 0, 200, "", None, &caps(w));
        assert_eq!(got.done(), (Stop::Finished, None), "window {w}");
        assert_eq!(got.offsets().len(), 180, "window {w}");
    }
}

#[test]
fn empty_partition_finishes_at_once() {
    let r = Spy::new(usize::MAX);
    let got = run(&r, "orders", 1, 500, 500, "", None, &caps(100));
    assert_eq!(got.events, vec![SearchEvent::Done { reason: Stop::Finished, next: None }]);
    assert!(r.reads.lock().unwrap().is_empty());
}

#[test]
fn short_pages_still_scan_every_offset() {
    let r = Spy::new(7);
    let got = run(&r, "orders", 1, 1000, 1500, "", None, &caps(100));
    let mut offs = got.offsets();
    assert_eq!(offs.len(), 500);
    offs.dedup();
    assert_eq!(offs.len(), 500);
    assert_eq!(got.done(), (Stop::Finished, None));
}

/// Fails or returns nothing; cancels the scan on the first read when `cancel` is set.
struct Odd<'a> {
    inner: FakeReader,
    fail: bool,
    cancel: Option<&'a AtomicBool>,
}
impl ClusterReader for Odd<'_> {
    fn snapshot(&self) -> anyhow::Result<RawSnapshot> {
        self.inner.snapshot()
    }
    fn read_messages(&self, t: &str, p: i32, from: i64, limit: usize) -> anyhow::Result<Vec<RawMessage>> {
        if let Some(c) = self.cancel {
            c.store(true, Ordering::SeqCst);
            return self.inner.read_messages(t, p, from, 1);
        }
        if self.fail {
            anyhow::bail!("broker down");
        }
        let _ = limit;
        Ok(vec![])
    }
    fn topic_configs(&self, t: &str) -> anyhow::Result<Vec<RawConfig>> {
        self.inner.topic_configs(t)
    }
    fn produce(&self, t: &str, p: Option<i32>, k: Option<&str>, h: &[(String, String)], v: &str) -> anyhow::Result<Produced> {
        self.inner.produce(t, p, k, h, v)
    }
    fn commit_offsets(&self, g: &str, t: &str, o: &[(i32, i64)]) -> anyhow::Result<Vec<(i32, Option<String>)>> {
        self.inner.commit_offsets(g, t, o)
    }
    fn delete_group(&self, g: &str) -> anyhow::Result<()> {
        self.inner.delete_group(g)
    }
    fn offsets_for_times(&self, t: &str, p: &[i32], ts: i64) -> anyhow::Result<Vec<(i32, Option<i64>)>> {
        self.inner.offsets_for_times(t, p, ts)
    }
}

#[test]
fn failed_read_is_not_finished_and_keeps_position() {
    let r = Odd { inner: FakeReader::new(), fail: true, cancel: None };
    let got = run(&r, "orders", 1, 1000, 2000, "", None, &caps(100));
    assert_eq!(got.done(), (Stop::Failed, Some(2000)));
}

#[test]
fn empty_timed_read_is_not_a_finished_window() {
    let r = Odd { inner: FakeReader::new(), fail: false, cancel: None };
    let got = run(&r, "orders", 1, 1000, 2000, "", None, &caps(100));
    assert_eq!(got.done(), (Stop::Failed, Some(2000)));
}

#[test]
fn cancel_is_checked_between_page_reads() {
    let flag = AtomicBool::new(false);
    let r = Odd { inner: FakeReader::new(), fail: false, cancel: Some(&flag) };
    let got = run_cancel(&r, "orders", 1, 1000, 2000, "", None, &caps(100), &flag, false);
    assert_eq!(got.done(), (Stop::Cancelled, Some(2000)));
}
