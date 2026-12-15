//! Scale check: a fake 5,000-partition cluster must go through the real command path
//! (`open` + `snapshot`, i.e. lag/rate math + hide_internal + JSON for the IPC) inside a time
//! budget and under a payload cap. Budgets hold for a plain debug `cargo test`.
use anyhow::Result;
use kafka_visualizer::*;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

const PARTITIONS: usize = 5_000;
const GROUPS: usize = 10;
/// Each group has committed offsets on this many partitions.
const GROUP_SPAN: usize = 1_000;

/// The UI polls every 2 s; building + serialising one snapshot must stay far below that.
const TIME_BUDGET: Duration = Duration::from_millis(250);
/// What one poll may push through the IPC.
const PAYLOAD_CAP: usize = 2 * 1024 * 1024;

/// `topics` topics of `PARTITIONS / topics` partitions. Every call to `snapshot` advances the
/// clock 2 s and every high watermark by 100, so rates are non-zero from the second poll on.
struct ScaleReader {
    topics: usize,
    tick: AtomicI64,
}

impl ScaleReader {
    fn new(topics: usize) -> Self {
        ScaleReader { topics, tick: AtomicI64::new(0) }
    }
}

impl ClusterReader for ScaleReader {
    fn commit_offsets(&self, _: &str, _: &str, _: &[(i32, i64)]) -> Result<Vec<(i32, Option<String>)>> {
        Err(anyhow::anyhow!("not supported"))
    }
    fn delete_group(&self, _: &str) -> Result<()> {
        Err(anyhow::anyhow!("not supported"))
    }
    fn produce(&self, _: &str, _: Option<i32>, _: Option<&str>, _: &[(String, String)], _: &str) -> Result<Produced> {
        Err(anyhow::anyhow!("not supported"))
    }
    fn topic_configs(&self, _: &str) -> Result<Vec<RawConfig>> {
        Ok(vec![])
    }
    fn offsets_for_times(&self, _: &str, _: &[i32], _: i64) -> Result<Vec<(i32, Option<i64>)>> {
        Err(anyhow::anyhow!("not supported"))
    }
    fn snapshot(&self) -> Result<RawSnapshot> {
        let t = self.tick.fetch_add(1, Ordering::SeqCst);
        let per = PARTITIONS / self.topics;
        let topics = (0..self.topics)
            .map(|n| RawTopic {
                name: format!("topic-{n:03}"),
                partitions: (0..per as i32)
                    .map(|id| RawPartition { id, low: 0, high: 1_000_000 + 100 * t, leader: id % 9 + 1, replicas: vec![id % 9 + 1], isr: vec![id % 9 + 1] })
                    .collect(),
            })
            .collect();
        // group g commits GROUP_SPAN consecutive partitions (in flattened topic/partition order)
        let groups = (0..GROUPS)
            .map(|g| RawGroup {
                id: format!("group-{g:02}"),
                state: "Stable".into(),
                assignor: "range".into(),
                members: vec![],
                committed: (0..GROUP_SPAN)
                    .map(|i| {
                        let flat = (g * GROUP_SPAN / 2 + i) % PARTITIONS;
                        RawCommitted { topic: format!("topic-{:03}", flat / per), partition: (flat % per) as i32, offset: Some(999_000 + 100 * t) }
                    })
                    .collect(),
            })
            .collect();
        Ok(RawSnapshot { cluster: "scale".into(), brokers: 9, broker_list: vec![], taken_at_ms: 2_000 * t, topics, groups })
    }

    fn read_messages(&self, _: &str, _: i32, _: i64, _: usize) -> Result<Vec<RawMessage>> {
        Ok(vec![])
    }
}

/// One poll as the UI sees it: command body, then the JSON the IPC would carry.
fn poll(state: &Shared) -> (Duration, usize, Snapshot) {
    let start = Instant::now();
    let s = snapshot(state, true).unwrap();
    let bytes = serde_json::to_vec(&s).unwrap().len();
    (start.elapsed(), bytes, s)
}

fn check(topics: usize) {
    let state: Shared = Default::default();
    open(&state, Arc::new(ScaleReader::new(topics)), None).unwrap();
    poll(&state); // warm-up: allocator, caches

    let (took, bytes, s) = poll(&state);
    eprintln!("{topics} topics x {} partitions: {took:?}, {} KiB", PARTITIONS / topics, bytes / 1024);

    // the snapshot really is the whole cluster, with rates computed (not a trivially empty result)
    assert_eq!(s.topics.iter().map(|t| t.partitions.len()).sum::<usize>(), PARTITIONS);
    assert_eq!(s.groups.len(), GROUPS);
    assert!(s.groups.iter().all(|g| g.partitions.len() == GROUP_SPAN && g.partitions.iter().all(|p| p.lag == 1_000)));
    assert!(s.topics.iter().all(|t| (t.rate - 50.0 * (PARTITIONS / topics) as f64).abs() < 1e-6), "100 msgs / 2 s per partition");

    assert!(took <= TIME_BUDGET, "snapshot took {took:?}, budget {TIME_BUDGET:?}");
    assert!(bytes <= PAYLOAD_CAP, "payload {bytes} B, cap {PAYLOAD_CAP} B");
}

#[test]
fn many_small_topics() {
    check(50); // 50 x 100
}

/// Worst case for any per-partition lookup that scans the topic.
#[test]
fn one_huge_topic() {
    check(1); // 1 x 5000
}
