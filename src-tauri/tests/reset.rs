//! Reset consumer group offsets (a write, behind Allow writes): the pure plan, the preview, the
//! guarded command logic and per-partition failure reporting. No Tauri runtime, no broker.
use anyhow::Result;
use kafka_visualizer::reset::{plan, GroupTopicState, PartitionOffsets, PlanRow, ResetMode, ResetOutcome, MAX_RESET_PARTITIONS};
use kafka_visualizer::store;
use kafka_visualizer::{connect_demo, open, reset_offsets, reset_offsets_preview, snapshot};
use kafka_visualizer::{ClusterReader, FakeReader, Produced, RawConfig, RawMessage, RawSnapshot, Shared};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

const OFF: &str = "writes are disabled: turn on Allow writes in Settings";

fn tmp(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("kv-reset-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    d
}

/// A data dir with Allow writes on.
fn writes_on(name: &str) -> PathBuf {
    let d = tmp(name);
    store::set_allow_writes(&d, true).unwrap();
    d
}

fn demo() -> Shared {
    let s = Shared::default();
    connect_demo(&s).unwrap();
    s
}

/// The connection id a dialog would carry from its preview into the reset (0 = not connected).
fn cid(s: &Shared) -> u64 {
    reset_offsets_preview(s, "demo", "fraud-replay", "payments", &[0], &ResetMode::Earliest).map(|p| p.connection).unwrap_or(0)
}

fn committed(s: &Shared, group: &str, topic: &str, partition: i32) -> Option<i64> {
    let snap = snapshot(s, false).unwrap();
    let g = snap.groups.iter().find(|g| g.id == group).unwrap();
    g.partitions.iter().find(|p| p.topic == topic && p.partition == partition).unwrap().committed
}

// ---- the pure plan ----

fn po(partition: i32, current: Option<i64>, low: i64, high: i64) -> PartitionOffsets {
    PartitionOffsets { partition, current, low, high }
}

#[test]
fn earliest_goes_to_low_and_counts_replayed() {
    let rows = plan(&ResetMode::Earliest, &[po(0, Some(50), 10, 100)], &[]);
    assert_eq!(rows, vec![PlanRow { partition: 0, current: Some(50), new: 10, clamped: false, delta: Some(-40), replayed: 40, skipped: 0 }]);
}

#[test]
fn latest_goes_to_high_and_counts_skipped() {
    let rows = plan(&ResetMode::Latest, &[po(3, Some(50), 10, 100)], &[]);
    assert_eq!(rows, vec![PlanRow { partition: 3, current: Some(50), new: 100, clamped: false, delta: Some(50), replayed: 0, skipped: 50 }]);
}

#[test]
fn time_uses_the_resolved_offset() {
    let rows = plan(&ResetMode::Time { ts_ms: 5 }, &[po(0, Some(50), 10, 100)], &[(0, Some(70))]);
    assert_eq!((rows[0].new, rows[0].clamped, rows[0].delta, rows[0].skipped, rows[0].replayed), (70, false, Some(20), 20, 0));
}

#[test]
fn time_after_the_last_message_falls_back_to_log_end() {
    // None = no message that new, same fallback as seek_time
    let rows = plan(&ResetMode::Time { ts_ms: i64::MAX }, &[po(0, Some(50), 10, 100)], &[(0, None)]);
    assert_eq!((rows[0].new, rows[0].clamped), (100, false));
    // a partition missing from the lookup is treated the same way
    let rows = plan(&ResetMode::Time { ts_ms: 9 }, &[po(0, Some(50), 10, 100)], &[]);
    assert_eq!(rows[0].new, 100);
}

#[test]
fn a_resolved_offset_outside_low_high_is_clamped_and_flagged() {
    let ps = [po(0, Some(50), 10, 100), po(1, Some(50), 10, 100)];
    let rows = plan(&ResetMode::Time { ts_ms: 5 }, &ps, &[(0, Some(5)), (1, Some(500))]);
    assert_eq!((rows[0].new, rows[0].clamped), (10, true));
    assert_eq!((rows[1].new, rows[1].clamped), (100, true));
}

#[test]
fn nothing_committed_has_no_delta_and_counts_from_low() {
    // same convention as lag: no committed offset reads as `low`
    let rows = plan(&ResetMode::Latest, &[po(1, None, 10, 100)], &[]);
    assert_eq!(rows[0], PlanRow { partition: 1, current: None, new: 100, clamped: false, delta: None, replayed: 0, skipped: 90 });
    let rows = plan(&ResetMode::Earliest, &[po(1, None, 10, 100)], &[]);
    assert_eq!((rows[0].delta, rows[0].replayed, rows[0].skipped), (None, 0, 0));
}

#[test]
fn a_current_offset_outside_the_log_counts_from_the_nearest_end() {
    // committed offset already expired below low: only the retained messages count
    let rows = plan(&ResetMode::Latest, &[po(2, Some(3), 10, 100)], &[]);
    assert_eq!((rows[0].delta, rows[0].skipped), (Some(97), 90));
}

#[test]
fn plan_keeps_input_order_and_does_not_mix_partitions() {
    let ps = [po(2, Some(5), 0, 9), po(0, Some(5), 0, 9)];
    let rows = plan(&ResetMode::Time { ts_ms: 1 }, &ps, &[(0, Some(1)), (2, Some(7))]);
    assert_eq!(rows.iter().map(|r| (r.partition, r.new)).collect::<Vec<_>>(), vec![(2, 7), (0, 1)]);
}

#[test]
fn json_shapes_match_what_the_frontend_sends_and_reads() {
    let m: ResetMode = serde_json::from_str(r#"{"kind":"time","tsMs":1700000000000}"#).unwrap();
    assert_eq!(m, ResetMode::Time { ts_ms: 1_700_000_000_000 });
    assert_eq!(serde_json::from_str::<ResetMode>(r#"{"kind":"earliest"}"#).unwrap(), ResetMode::Earliest);
    assert_eq!(serde_json::from_str::<ResetMode>(r#"{"kind":"latest"}"#).unwrap(), ResetMode::Latest);
    assert!(serde_json::from_str::<ResetMode>(r#"{"kind":"offset"}"#).is_err());
    let row = serde_json::to_value(&plan(&ResetMode::Earliest, &[po(0, Some(5), 0, 9)], &[])[0]).unwrap();
    assert_eq!(row, serde_json::json!({"partition":0,"current":5,"new":0,"clamped":false,"delta":-5,"replayed":5,"skipped":0}));
    let out = serde_json::to_value(ResetOutcome { partition: 1, new_offset: 7, error: None }).unwrap();
    assert_eq!(out, serde_json::json!({"partition":1,"newOffset":7,"error":null}));
}

// ---- preview: read-only, needs no data dir and no Allow writes ----

#[test]
fn preview_reports_the_group_state_and_the_plan_without_changing_anything() {
    let s = demo();
    let p = reset_offsets_preview(&s, "demo", "fraud-replay", "payments", &[0, 1], &ResetMode::Earliest).unwrap();
    assert_eq!((p.group_state.as_str(), p.members), ("Empty", 0));
    assert_eq!(p.rows.iter().map(|r| (r.partition, r.new)).collect::<Vec<_>>(), vec![(0, 0), (1, 0)]);
    assert!(p.rows[0].current.is_some_and(|c| c >= 191_000) && p.rows[0].replayed >= 191_000 && p.rows[1].current.is_none());
    // an active group is previewed too (the UI refuses it), with its state
    let p = reset_offsets_preview(&s, "demo", "billing", "orders", &[0], &ResetMode::Latest).unwrap();
    assert_eq!((p.group_state.as_str(), p.members), ("Stable", 2));
    assert!(p.rows[0].new > p.rows[0].current.unwrap());
    // nothing was written
    assert_eq!(committed(&s, "fraud-replay", "payments", 1), None);
}

#[test]
fn preview_and_reset_reject_bad_arguments() {
    let s = demo();
    let dir = writes_on("badargs");
    let m = ResetMode::Earliest;
    let many: Vec<i32> = (0..=MAX_RESET_PARTITIONS as i32).collect();
    for (what, parts) in [("empty", vec![]), ("oversized", many), ("unknown partition", vec![0, 9]), ("negative", vec![-1])] {
        assert!(reset_offsets_preview(&s, "demo", "fraud-replay", "payments", &parts, &m).is_err(), "preview: {what}");
        assert!(reset_offsets(&dir, &s, "demo", cid(&s), "fraud-replay", "payments", &parts, &m).is_err(), "reset: {what}");
    }
    assert_eq!(reset_offsets_preview(&s, "demo", "fraud-replay", "payments", &[], &m).unwrap_err(), "no partitions selected");
    assert!(reset_offsets_preview(&s, "demo", "fraud-replay", "payments", &many_ids(), &m).unwrap_err().contains("too many partitions"));
    assert!(reset_offsets_preview(&s, "demo", "fraud-replay", "nope", &[0], &m).is_err());
    assert!(reset_offsets_preview(&s, "demo", "nope", "payments", &[0], &m).is_err());
    assert!(reset_offsets_preview(&s, "demo", "  ", "payments", &[0], &m).is_err());
    assert!(reset_offsets_preview(&s, "demo", "fraud-replay", "payments", &[0], &ResetMode::Time { ts_ms: -1 }).is_err());
    // the connected cluster is not the one the dialog showed
    assert!(reset_offsets_preview(&s, "staging", "fraud-replay", "payments", &[0], &m).is_err());
    assert!(reset_offsets(&dir, &s, "staging", cid(&s), "fraud-replay", "payments", &[0], &m).is_err());
    assert_eq!(reset_offsets_preview(&Shared::default(), "demo", "g", "t", &[0], &m).unwrap_err(), "not connected");
    // a rejected request wrote nothing
    assert_eq!(committed(&s, "fraud-replay", "payments", 1), None);
}

fn many_ids() -> Vec<i32> {
    (0..=MAX_RESET_PARTITIONS as i32).collect()
}

// ---- the write: guarded ----

#[test]
fn reset_refuses_when_writes_are_off_before_looking_at_anything_else() {
    let s = demo();
    let dir = tmp("off"); // never enabled
    let m = ResetMode::Earliest;
    assert_eq!(reset_offsets(&dir, &s, "demo", cid(&s), "fraud-replay", "payments", &[0, 1], &m).unwrap_err(), OFF);
    // the switch is checked first: bad arguments and no connection give the same answer
    assert_eq!(reset_offsets(&dir, &s, "demo", cid(&s), "fraud-replay", "payments", &[], &m).unwrap_err(), OFF);
    assert_eq!(reset_offsets(&dir, &Shared::default(), "demo", cid(&Shared::default()), "g", "t", &[0], &m).unwrap_err(), OFF);
    assert_eq!(committed(&s, "fraud-replay", "payments", 1), None);
    // and the same call goes through once the switch is on
    store::set_allow_writes(&dir, true).unwrap();
    reset_offsets(&dir, &s, "demo", cid(&s), "fraud-replay", "payments", &[0, 1], &m).unwrap();
    assert_eq!(committed(&s, "fraud-replay", "payments", 1), Some(0));
}

#[test]
fn reset_refuses_a_group_that_is_not_empty_and_changes_nothing() {
    let s = demo();
    let dir = writes_on("active");
    let before = committed(&s, "billing", "orders", 0);
    let e = reset_offsets(&dir, &s, "demo", cid(&s), "billing", "orders", &[0], &ResetMode::Earliest).unwrap_err();
    assert!(e.contains("NonEmptyGroup"), "{e}");
    assert!(e.starts_with("billing: "), "same `{{group}}: {{code}}` shape as delete_group: {e}");
    // the wording the frontend already maps for delete_group
    assert!(regex_like_non_empty(&e));
    assert_eq!(committed(&s, "billing", "orders", 0), before);
}

fn regex_like_non_empty(e: &str) -> bool {
    e.contains("NonEmptyGroup") || e.contains("NON_EMPTY_GROUP")
}

#[test]
fn reset_earliest_latest_and_time_commit_the_recomputed_plan() {
    let s = demo();
    let dir = writes_on("modes");
    let out = reset_offsets(&dir, &s, "demo", cid(&s), "fraud-replay", "payments", &[1, 0], &ResetMode::Latest).unwrap();
    // sorted by partition, no errors, and it is what the Consumers screen reads back
    assert_eq!(out.iter().map(|o| (o.partition, o.error.clone())).collect::<Vec<_>>(), vec![(0, None), (1, None)]);
    assert!(out[0].new_offset >= 191_440 && out[1].new_offset >= 90_113);
    assert!(committed(&s, "fraud-replay", "payments", 0).unwrap() >= 191_440);
    // earliest brings it back (p1 had nothing committed at first)
    let out = reset_offsets(&dir, &s, "demo", cid(&s), "fraud-replay", "payments", &[0, 1], &ResetMode::Earliest).unwrap();
    assert_eq!(out.iter().map(|o| o.new_offset).collect::<Vec<_>>(), vec![0, 0]);
    assert_eq!((committed(&s, "fraud-replay", "payments", 0), committed(&s, "fraud-replay", "payments", 1)), (Some(0), Some(0)));
    // only the chosen partitions move
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64;
    let out = reset_offsets(&dir, &s, "demo", cid(&s), "fraud-replay", "payments", &[1], &ResetMode::Time { ts_ms: now + 3_600_000 }).unwrap();
    assert_eq!(out.len(), 1);
    assert!(out[0].new_offset >= 90_113);
    assert_eq!(committed(&s, "fraud-replay", "payments", 0), Some(0));
    // time before the first message: the first retained offset
    reset_offsets(&dir, &s, "demo", cid(&s), "fraud-replay", "payments", &[1], &ResetMode::Time { ts_ms: 1 }).unwrap();
    assert_eq!(committed(&s, "fraud-replay", "payments", 1), Some(0));
}

#[test]
fn duplicate_partitions_are_committed_once() {
    let s = demo();
    let dir = writes_on("dups");
    let out = reset_offsets(&dir, &s, "demo", cid(&s), "fraud-replay", "payments", &[1, 1, 0, 1], &ResetMode::Earliest).unwrap();
    assert_eq!(out.iter().map(|o| o.partition).collect::<Vec<_>>(), vec![0, 1]);
}

#[test]
fn reset_is_bound_to_the_connection_the_preview_came_from_not_just_its_name() {
    let s = demo();
    let dir = writes_on("conn");
    let first = cid(&s);
    assert_ne!(first, 0);
    assert_eq!(cid(&s), first, "the id is stable while the connection lasts");
    // reconnecting under the same name is a different connection
    connect_demo(&s).unwrap();
    let e = reset_offsets(&dir, &s, "demo", first, "fraud-replay", "payments", &[0, 1], &ResetMode::Earliest).unwrap_err();
    assert!(e.contains("connected cluster changed"), "{e}");
    assert_eq!(committed(&s, "fraud-replay", "payments", 1), None);
    let second = cid(&s);
    assert_ne!(second, first);
    reset_offsets(&dir, &s, "demo", second, "fraud-replay", "payments", &[0, 1], &ResetMode::Earliest).unwrap();
    assert_eq!(committed(&s, "fraud-replay", "payments", 1), Some(0));
}

// ---- a log that grew between the bounds read and the time lookup ----

/// The demo cluster, except the first bounds read says partition 0 ends at 100 and later reads say 105.
struct Growing {
    inner: FakeReader,
    reads: Mutex<u32>,
}

impl ClusterReader for Growing {
    fn snapshot(&self) -> Result<RawSnapshot> {
        self.inner.snapshot()
    }
    fn read_messages(&self, t: &str, p: i32, from: i64, limit: usize) -> Result<Vec<RawMessage>> {
        self.inner.read_messages(t, p, from, limit)
    }
    fn topic_configs(&self, t: &str) -> Result<Vec<RawConfig>> {
        self.inner.topic_configs(t)
    }
    fn produce(&self, t: &str, p: Option<i32>, k: Option<&str>, h: &[(String, String)], v: &str) -> Result<Produced> {
        self.inner.produce(t, p, k, h, v)
    }
    fn delete_group(&self, g: &str) -> Result<()> {
        self.inner.delete_group(g)
    }
    fn offsets_for_times(&self, _: &str, p: &[i32], _: i64) -> Result<Vec<(i32, Option<i64>)>> {
        Ok(p.iter().map(|&p| (p, Some(105))).collect())
    }
    fn commit_offsets(&self, _: &str, _: &str, offsets: &[(i32, i64)]) -> Result<Vec<(i32, Option<String>)>> {
        Ok(offsets.iter().map(|&(p, _)| (p, None)).collect())
    }
    fn group_topic_state(&self, _: &str, _: &str) -> Result<GroupTopicState> {
        let mut n = self.reads.lock().unwrap();
        *n += 1;
        let high = if *n == 1 { 100 } else { 105 };
        Ok(GroupTopicState { state: "Empty".into(), members: 0, partitions: vec![po(0, Some(50), 0, high)] })
    }
}

#[test]
fn a_time_lookup_past_the_bounds_read_is_not_pulled_back_to_the_stale_high() {
    let r = Growing { inner: FakeReader::new(), reads: Mutex::new(0) };
    let p = kafka_visualizer::reset::preview(&r, "g", "t", &[0], &ResetMode::Time { ts_ms: 5 }).unwrap();
    // 105 is the first offset at or after the time; clamping to the earlier high (100) would replay 5 messages the time excludes
    assert_eq!((p.rows[0].new, p.rows[0].clamped), (105, false));
}

/// p0 resolves to 105 (past its old end, so the bounds are re-read); p1 has no match at first, then a record at 200 arrives and matches.
struct LateMatch {
    inner: FakeReader,
    reads: Mutex<u32>,
    lookups: Mutex<u32>,
}

impl ClusterReader for LateMatch {
    fn snapshot(&self) -> Result<RawSnapshot> {
        self.inner.snapshot()
    }
    fn read_messages(&self, t: &str, p: i32, from: i64, limit: usize) -> Result<Vec<RawMessage>> {
        self.inner.read_messages(t, p, from, limit)
    }
    fn topic_configs(&self, t: &str) -> Result<Vec<RawConfig>> {
        self.inner.topic_configs(t)
    }
    fn produce(&self, t: &str, p: Option<i32>, k: Option<&str>, h: &[(String, String)], v: &str) -> Result<Produced> {
        self.inner.produce(t, p, k, h, v)
    }
    fn delete_group(&self, g: &str) -> Result<()> {
        self.inner.delete_group(g)
    }
    fn offsets_for_times(&self, _: &str, p: &[i32], _: i64) -> Result<Vec<(i32, Option<i64>)>> {
        let mut n = self.lookups.lock().unwrap();
        *n += 1;
        let first = *n == 1;
        Ok(p.iter().map(|&p| (p, if p == 0 { Some(105) } else if first { None } else { Some(200) })).collect())
    }
    fn commit_offsets(&self, _: &str, _: &str, offsets: &[(i32, i64)]) -> Result<Vec<(i32, Option<String>)>> {
        Ok(offsets.iter().map(|&(p, _)| (p, None)).collect())
    }
    fn group_topic_state(&self, _: &str, _: &str) -> Result<GroupTopicState> {
        let mut n = self.reads.lock().unwrap();
        *n += 1;
        let (h0, h1) = if *n == 1 { (100, 200) } else { (105, 201) };
        Ok(GroupTopicState { state: "Empty".into(), members: 0, partitions: vec![po(0, Some(50), 0, h0), po(1, Some(50), 0, h1)] })
    }
}

#[test]
fn a_partition_with_no_time_match_is_looked_up_again_after_a_bounds_refresh() {
    let r = LateMatch { inner: FakeReader::new(), reads: Mutex::new(0), lookups: Mutex::new(0) };
    let p = kafka_visualizer::reset::preview(&r, "g", "t", &[0, 1], &ResetMode::Time { ts_ms: 5 }).unwrap();
    // p1's record at 200 arrived after the first lookup and qualifies; falling back to the new end (201) would skip it
    assert_eq!((p.rows[0].new, p.rows[1].new), (105, 200));
}

// ---- partial failure is reported per partition ----

/// The demo cluster, except that committing fails for one partition; remembers what it was asked to commit.
struct Flaky {
    inner: FakeReader,
    fail: i32,
    seen: Mutex<Vec<(i32, i64)>>,
}

impl ClusterReader for Flaky {
    fn snapshot(&self) -> Result<RawSnapshot> {
        self.inner.snapshot()
    }
    fn read_messages(&self, t: &str, p: i32, from: i64, limit: usize) -> Result<Vec<RawMessage>> {
        self.inner.read_messages(t, p, from, limit)
    }
    fn topic_configs(&self, t: &str) -> Result<Vec<RawConfig>> {
        self.inner.topic_configs(t)
    }
    fn produce(&self, t: &str, p: Option<i32>, k: Option<&str>, h: &[(String, String)], v: &str) -> Result<Produced> {
        self.inner.produce(t, p, k, h, v)
    }
    fn delete_group(&self, g: &str) -> Result<()> {
        self.inner.delete_group(g)
    }
    fn offsets_for_times(&self, t: &str, p: &[i32], ts: i64) -> Result<Vec<(i32, Option<i64>)>> {
        self.inner.offsets_for_times(t, p, ts)
    }
    fn commit_offsets(&self, group: &str, _topic: &str, offsets: &[(i32, i64)]) -> Result<Vec<(i32, Option<String>)>> {
        self.seen.lock().unwrap().extend_from_slice(offsets);
        Ok(offsets.iter().map(|&(p, _)| (p, (p == self.fail).then(|| format!("{group}: GroupAuthorizationFailed")))).collect())
    }
}

#[test]
fn a_partition_that_fails_to_commit_is_reported_and_the_others_still_succeed() {
    let flaky = Arc::new(Flaky { inner: FakeReader::new(), fail: 1, seen: Mutex::new(vec![]) });
    let s = Shared::default();
    open(&s, flaky.clone(), None).unwrap();
    let dir = writes_on("flaky");
    let out = reset_offsets(&dir, &s, "demo", cid(&s), "fraud-replay", "payments", &[0, 1], &ResetMode::Earliest).unwrap();
    assert_eq!(
        out,
        vec![
            ResetOutcome { partition: 0, new_offset: 0, error: None },
            ResetOutcome { partition: 1, new_offset: 0, error: Some("fraud-replay: GroupAuthorizationFailed".into()) },
        ]
    );
    // the backend computed the offsets itself and sent every requested partition
    assert_eq!(*flaky.seen.lock().unwrap(), vec![(0, 0), (1, 0)]);
}

#[test]
fn a_reader_that_forgets_a_partition_is_an_error_for_that_partition() {
    struct Forgetful(Flaky);
    impl ClusterReader for Forgetful {
        fn snapshot(&self) -> Result<RawSnapshot> {
            self.0.snapshot()
        }
        fn read_messages(&self, t: &str, p: i32, f: i64, l: usize) -> Result<Vec<RawMessage>> {
            self.0.read_messages(t, p, f, l)
        }
        fn topic_configs(&self, t: &str) -> Result<Vec<RawConfig>> {
            self.0.topic_configs(t)
        }
        fn produce(&self, t: &str, p: Option<i32>, k: Option<&str>, h: &[(String, String)], v: &str) -> Result<Produced> {
            self.0.produce(t, p, k, h, v)
        }
        fn delete_group(&self, g: &str) -> Result<()> {
            self.0.delete_group(g)
        }
        fn offsets_for_times(&self, t: &str, p: &[i32], ts: i64) -> Result<Vec<(i32, Option<i64>)>> {
            self.0.offsets_for_times(t, p, ts)
        }
        fn commit_offsets(&self, _: &str, _: &str, offsets: &[(i32, i64)]) -> Result<Vec<(i32, Option<String>)>> {
            Ok(offsets.iter().take(1).map(|&(p, _)| (p, None)).collect())
        }
    }
    let s = Shared::default();
    open(&s, Arc::new(Forgetful(Flaky { inner: FakeReader::new(), fail: -1, seen: Mutex::new(vec![]) })), None).unwrap();
    let dir = writes_on("forgetful");
    let out = reset_offsets(&dir, &s, "demo", cid(&s), "fraud-replay", "payments", &[0, 1], &ResetMode::Earliest).unwrap();
    assert_eq!(out[0].error, None);
    assert!(out[1].error.as_deref().is_some_and(|e| !e.is_empty()));
}

// ---- the real reader's error text ----

#[test]
fn commit_errors_use_the_group_code_shape() {
    use kafka_visualizer::kafka::commit_error;
    use rdkafka::error::{KafkaError, RDKafkaErrorCode};
    let e = KafkaError::ConsumerCommit(RDKafkaErrorCode::GroupAuthorizationFailed);
    assert_eq!(commit_error("billing", &e), "billing: GroupAuthorizationFailed");
    let other = KafkaError::ClientCreation("boom".into());
    assert!(commit_error("billing", &other).starts_with("billing: "));
}

#[test]
fn time_before_the_first_message_lands_on_low_without_clamping() {
    // the broker answers the first retained offset for a time older than the log
    let rows = plan(&ResetMode::Time { ts_ms: 1 }, &[po(0, Some(50), 10, 100)], &[(0, Some(10))]);
    assert_eq!((rows[0].new, rows[0].clamped), (10, false));
}

#[test]
fn fake_commit_offsets_shows_up_in_the_next_snapshot_and_rejects_unknowns() {
    let r = FakeReader::new();
    let res = r.commit_offsets("fraud-replay", "payments", &[(0, 5), (1, 7)]).unwrap();
    assert_eq!(res, vec![(0, None), (1, None)]);
    let g = r.snapshot().unwrap().groups.into_iter().find(|g| g.id == "fraud-replay").unwrap();
    let off = |p: i32| g.committed.iter().find(|c| c.topic == "payments" && c.partition == p).unwrap().offset;
    assert_eq!((off(0), off(1)), (Some(5), Some(7)));
    // validated before anything is stored
    assert!(r.commit_offsets("nope", "payments", &[(0, 1)]).is_err());
    assert!(r.commit_offsets("fraud-replay", "nope", &[(0, 1)]).is_err());
    assert!(r.commit_offsets("fraud-replay", "payments", &[(0, 1), (9, 1)]).is_err());
    let g = r.snapshot().unwrap().groups.into_iter().find(|g| g.id == "fraud-replay").unwrap();
    assert_eq!(g.committed.iter().find(|c| c.partition == 0).unwrap().offset, Some(5));
}

#[test]
fn group_topic_state_reports_state_members_watermarks_and_committed() {
    let st: GroupTopicState = FakeReader::new().group_topic_state("fraud-replay", "payments").unwrap();
    assert_eq!((st.state.as_str(), st.members), ("Empty", 0));
    assert_eq!(st.partitions.len(), 2);
    // p0 is fully committed (near the log end), p1 never committed
    assert!(st.partitions[0].current.is_some_and(|c| c >= 191_000));
    assert_eq!(st.partitions[1].current, None);
    assert!(st.partitions.iter().all(|p| p.low == 0 && p.high > 0));
    let st = FakeReader::new().group_topic_state("billing", "orders").unwrap();
    assert_eq!((st.state.as_str(), st.members), ("Stable", 2));
    assert!(FakeReader::new().group_topic_state("nope", "orders").is_err());
    assert!(FakeReader::new().group_topic_state("billing", "nope").is_err());
}

#[test]
fn preview_time_mode_resolves_through_the_offset_lookup() {
    let s = demo();
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64;
    // ten seconds ago: somewhere strictly inside the log
    let mid = reset_offsets_preview(&s, "demo", "fraud-replay", "payments", &[0], &ResetMode::Time { ts_ms: now - 10_000 }).unwrap();
    let latest = reset_offsets_preview(&s, "demo", "fraud-replay", "payments", &[0], &ResetMode::Latest).unwrap();
    assert!(mid.rows[0].new > 0 && mid.rows[0].new < latest.rows[0].new + 1_000);
    // before the first message: the first retained offset
    let first = reset_offsets_preview(&s, "demo", "fraud-replay", "payments", &[0], &ResetMode::Time { ts_ms: 1 }).unwrap();
    assert_eq!(first.rows[0].new, 0);
    // after the last message: log end
    let end = reset_offsets_preview(&s, "demo", "fraud-replay", "payments", &[0], &ResetMode::Time { ts_ms: now + 3_600_000 }).unwrap();
    assert!(end.rows[0].new >= 191_440);
}
