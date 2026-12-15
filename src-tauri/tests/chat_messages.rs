//! Message tools against the demo cluster (FakeReader) and a reader with oversized values.
use kafka_visualizer::chat::mcp::{self, ToolCtx, ToolError};
use kafka_visualizer::{connect_demo, open, ClusterReader, FakeReader, Produced, RawConfig, RawMessage, RawSnapshot, Shared};
use serde_json::{json, Value};
use std::sync::{atomic::{AtomicBool, AtomicUsize, Ordering}, Arc};
use std::time::{Duration, Instant};

fn ctx_with(payloads: bool) -> ToolCtx {
    let shared = Shared::default();
    let cluster = connect_demo(&shared).unwrap().cluster;
    let c = ToolCtx { shared, cluster, payloads: Default::default(), offset_at_time: true, armed: std::sync::Arc::new(true.into()) };
    c.payloads.store(payloads, Ordering::SeqCst);
    c
}

fn call(c: &ToolCtx, name: &str, args: Value) -> Result<Value, ToolError> {
    let reg = mcp::registry();
    let d = reg.iter().find(|d| d.name == name).unwrap_or_else(|| panic!("no tool {name}"));
    (d.run)(c, args)
}

fn ok(c: &ToolCtx, name: &str, args: Value) -> Value {
    call(c, name, args).unwrap_or_else(|e| panic!("{name}: {}", e.message))
}

#[test]
fn registry_has_sixteen_tools_plus_ping_all_allowed_none_write_like() {
    let reg = mcp::registry();
    assert_eq!(reg.len(), 17);
    for d in &reg {
        assert!(mcp::ALLOWED.contains(&d.name), "{} not allowed", d.name);
        for bad in ["write", "produce", "delete", "create", "alter", "commit"] {
            assert!(!d.name.contains(bad), "{} looks like a write", d.name);
        }
    }
    for n in ["read_messages", "search_messages", "offset_at_time", "sample_topic"] {
        assert_eq!(reg.iter().find(|d| d.name == n).unwrap().timeout, mcp::MESSAGES_TIMEOUT);
    }
}

#[test]
fn payload_gate_refuses_three_tools_and_offset_at_time_needs_no_toggle() {
    let off = ctx_with(false);
    for (t, a) in [
        ("read_messages", json!({ "topic": "orders", "partition": 0 })),
        ("search_messages", json!({ "topic": "orders", "text": "x" })),
        ("sample_topic", json!({ "topic": "orders" })),
    ] {
        assert_eq!(call(&off, t, a.clone()).unwrap_err().code, "payloads_disabled", "{t}");
        off.payloads.store(true, Ordering::SeqCst);
        ok(&off, t, a);
        off.payloads.store(false, Ordering::SeqCst);
    }
    let r = ok(&off, "offset_at_time", json!({ "topic": "orders", "time": "2020-01-01T00:00:00Z" }));
    assert_eq!(r["offsets"].as_array().unwrap().len(), 3);
}

#[test]
fn offset_at_time_off_in_settings_is_tool_disabled() {
    let mut c = ctx_with(false);
    let args = json!({ "topic": "orders", "time": "2020-01-01T00:00:00Z" });
    ok(&c, "offset_at_time", args.clone());
    c.offset_at_time = false;
    let e = call(&c, "offset_at_time", args).unwrap_err();
    assert_eq!((e.code, e.message.as_str()), ("tool_disabled", "the user turned this tool off in Settings"));
}

#[test]
fn offset_at_time_past_is_low_future_is_high_and_bad_time_refused() {
    let c = ctx_with(false);
    let old = ok(&c, "offset_at_time", json!({ "topic": "orders", "time": "2020-01-01T00:00:00+00:00" }));
    assert!(old["offsets"][0]["offset"].as_i64().unwrap() >= 1000, "clamped to the first retained offset"); // partition 0 low is 1000
    let new = ok(&c, "offset_at_time", json!({ "topic": "orders", "time": "2999-01-01T00:00:00Z" }));
    let high = ok(&c, "describe_topic", json!({ "topic": "orders" }))["partitions"][0]["high"].as_i64().unwrap();
    assert!(new["offsets"][0]["offset"].as_i64().unwrap() >= high - 10_000);
    for bad in ["yesterday", "2026-13-01T00:00:00Z", "2026-12-10T25:00:00Z", "2026-12-10T10:00:00"] {
        assert_eq!(call(&c, "offset_at_time", json!({ "topic": "orders", "time": bad })).unwrap_err().code, "invalid_input", "{bad}");
    }
}

#[test]
fn counts_are_capped_and_inputs_validated() {
    let c = ctx_with(true);
    let r = ok(&c, "read_messages", json!({ "topic": "orders", "partition": 1, "count": 500 }));
    assert_eq!(r["messages"].as_array().unwrap().len(), 50);
    assert_eq!(ok(&c, "sample_topic", json!({ "topic": "orders", "count": 500 }))["messages"].as_array().unwrap().len(), 50);
    assert_eq!(call(&c, "read_messages", json!({ "topic": "orders", "partition": 9 })).unwrap_err().code, "invalid_input");
    assert_eq!(call(&c, "read_messages", json!({ "topic": "orders" })).unwrap_err().code, "invalid_input");
    assert_eq!(call(&c, "read_messages", json!({ "topic": "orders", "partition": 0, "count": 0 })).unwrap_err().code, "invalid_input");
    assert_eq!(call(&c, "search_messages", json!({ "topic": "orders", "text": "x", "in": "body" })).unwrap_err().code, "invalid_input");
    assert_eq!(call(&c, "search_messages", json!({ "topic": "orders", "text": "x", "keyAs": "float" })).unwrap_err().code, "invalid_input");
}

#[test]
fn unknown_topic_suggests() {
    let c = ctx_with(true);
    for (t, a) in [
        ("read_messages", json!({ "topic": "ordres", "partition": 0 })),
        ("search_messages", json!({ "topic": "ordres", "text": "x" })),
        ("sample_topic", json!({ "topic": "ordres" })),
        ("offset_at_time", json!({ "topic": "ordres", "time": "2026-01-01T00:00:00Z" })),
    ] {
        let e = call(&c, t, a).unwrap_err();
        assert_eq!((e.code, e.suggestions), ("unknown_topic", vec!["orders".to_string()]), "{t}");
    }
}

#[test]
fn search_scans_at_most_5000_per_partition_and_reports_it() {
    let c = ctx_with(true);
    let r = ok(&c, "search_messages", json!({ "topic": "orders", "text": "no-such-text-zzz" }));
    let scanned = r["scanned"].as_u64().unwrap();
    assert!(scanned <= 15_000 && scanned > 10_000, "{scanned}");
    assert_eq!(r["matches"].as_array().unwrap().len(), 0);
    let hit = ok(&c, "search_messages", json!({ "topic": "orders", "partition": 0, "text": "ORDER-", "in": "key", "count": 5 }));
    assert_eq!(hit["matches"].as_array().unwrap().len(), 5);
    assert!(hit["matches"][0]["key"].as_str().unwrap().starts_with("order-"));
}

/// Demo cluster, but every value is 10 KB.
struct Big(FakeReader);
impl ClusterReader for Big {
    fn snapshot(&self) -> anyhow::Result<RawSnapshot> {
        self.0.snapshot()
    }
    fn read_messages(&self, t: &str, p: i32, from: i64, limit: usize) -> anyhow::Result<Vec<RawMessage>> {
        let mut m = self.0.read_messages(t, p, from, limit)?;
        m.iter_mut().for_each(|x| x.value = Some("é".repeat(5000).into_bytes()));
        Ok(m)
    }
    fn topic_configs(&self, t: &str) -> anyhow::Result<Vec<RawConfig>> {
        self.0.topic_configs(t)
    }
    fn produce(&self, t: &str, p: Option<i32>, k: Option<&str>, h: &[(String, String)], v: &str) -> anyhow::Result<Produced> {
        self.0.produce(t, p, k, h, v)
    }
    fn commit_offsets(&self, g: &str, t: &str, o: &[(i32, i64)]) -> anyhow::Result<Vec<(i32, Option<String>)>> {
        self.0.commit_offsets(g, t, o)
    }
    fn delete_group(&self, g: &str) -> anyhow::Result<()> {
        self.0.delete_group(g)
    }
    fn offsets_for_times(&self, t: &str, p: &[i32], ts: i64) -> anyhow::Result<Vec<(i32, Option<i64>)>> {
        self.0.offsets_for_times(t, p, ts)
    }
}

#[test]
fn values_are_cut_at_4kb_with_marker_and_flag() {
    let shared = Shared::default();
    let cluster = open(&shared, Arc::new(Big(FakeReader::new())), None).unwrap().cluster;
    let c = ToolCtx { shared, cluster, payloads: Default::default(), offset_at_time: true, armed: std::sync::Arc::new(true.into()) };
    c.payloads.store(true, Ordering::SeqCst);
    let r = ok(&c, "read_messages", json!({ "topic": "orders", "partition": 0, "count": 3 }));
    let m = &r["messages"][0];
    let v = m["value"].as_str().unwrap();
    assert_eq!(m["truncated"], true);
    assert!(v.ends_with("...[truncated]") && v.len() <= 4096 + 20, "{}", v.len());
    // a short message is untouched
    let small = ok(&ctx_with(true), "read_messages", json!({ "topic": "orders", "partition": 0, "count": 1 }));
    assert_eq!(small["messages"][0]["truncated"], false);
}

/// Demo cluster with a hook around every message read: `delay` per read, `reads` counted, `flip` switched off after the read (the user turning payloads off mid-call).
struct Hooked {
    inner: FakeReader,
    delay: Duration,
    reads: Arc<AtomicUsize>,
    flip: Option<Arc<AtomicBool>>,
}
impl ClusterReader for Hooked {
    fn snapshot(&self) -> anyhow::Result<RawSnapshot> {
        self.inner.snapshot()
    }
    fn read_messages(&self, t: &str, p: i32, from: i64, limit: usize) -> anyhow::Result<Vec<RawMessage>> {
        self.reads.fetch_add(1, Ordering::SeqCst);
        std::thread::sleep(self.delay);
        let m = self.inner.read_messages(t, p, from, limit)?;
        if let Some(f) = &self.flip {
            f.store(false, Ordering::SeqCst);
        }
        Ok(m)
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

fn hooked_ctx(delay_ms: u64, flip: bool) -> (ToolCtx, Arc<AtomicUsize>) {
    let shared = Shared::default();
    let reads = Arc::new(AtomicUsize::new(0));
    let payloads = Arc::new(AtomicBool::new(true));
    let r = Hooked { inner: FakeReader::new(), delay: Duration::from_millis(delay_ms), reads: reads.clone(), flip: flip.then(|| payloads.clone()) };
    let cluster = open(&shared, Arc::new(r), None).unwrap().cluster;
    (ToolCtx { shared, cluster, payloads, offset_at_time: true, armed: std::sync::Arc::new(true.into()) }, reads)
}

#[test]
fn payloads_turned_off_during_a_message_call_discard_the_result() {
    for (t, a) in [
        ("read_messages", json!({ "topic": "orders", "partition": 0 })),
        ("search_messages", json!({ "topic": "orders", "partition": 0, "text": "x", "count": 1 })),
        ("sample_topic", json!({ "topic": "orders" })),
    ] {
        let (c, _) = hooked_ctx(0, true);
        assert_eq!(call(&c, t, a).unwrap_err().code, "payloads_disabled", "{t}");
    }
}

#[test]
fn sample_topic_stops_at_the_deadline_instead_of_reading_every_partition() {
    let (c, reads) = hooked_ctx(150, false);
    let r = mcp::with_deadline(Instant::now() + Duration::from_millis(200), || call(&c, "sample_topic", json!({ "topic": "orders" })));
    assert_eq!(r.unwrap_err().code, "timeout");
    assert!(reads.load(Ordering::SeqCst) < 3, "read all {} partitions past the deadline", reads.load(Ordering::SeqCst));
}

/// The holder has taken the message slot once its first read has started (bounded wait, no fixed sleep).
fn wait_until_reading(reads: &AtomicUsize) {
    let end = Instant::now() + Duration::from_secs(5);
    while reads.load(Ordering::SeqCst) == 0 {
        assert!(Instant::now() < end, "the holder never started reading");
        std::thread::sleep(Duration::from_millis(1));
    }
}

#[test]
fn broker_waits_are_cut_to_the_call_deadline() {
    use kafka_visualizer::kafka::within_deadline;
    let ten = Duration::from_secs(10);
    assert_eq!(within_deadline(ten).unwrap(), ten); // no deadline outside the MCP server
    let cut = mcp::with_deadline(Instant::now() + Duration::from_millis(300), || within_deadline(ten).unwrap());
    assert!(cut <= Duration::from_millis(300), "{cut:?}");
    assert!(mcp::with_deadline(Instant::now(), || within_deadline(ten)).is_err());
}

#[test]
fn a_timed_out_call_waiting_for_the_slot_gives_up_at_its_deadline() {
    let (c, reads) = hooked_ctx(150, false);
    let c = Arc::new(c);
    let holder = { let c = c.clone(); std::thread::spawn(move || call(&c, "sample_topic", json!({ "topic": "orders" }))) }; // holds the slot ~450 ms
    wait_until_reading(&reads);
    let t = Instant::now();
    let r = mcp::with_deadline(Instant::now() + Duration::from_millis(100), || call(&c, "read_messages", json!({ "topic": "orders", "partition": 0 })));
    assert_eq!(r.unwrap_err().code, "timeout");
    assert!(t.elapsed() < Duration::from_millis(300), "waited {:?}", t.elapsed());
    holder.join().unwrap().unwrap();
}

#[test]
fn search_queued_behind_another_call_returns_partial_not_timeout() {
    let (c, reads) = hooked_ctx(150, false);
    let c = Arc::new(c);
    let holder = { let c = c.clone(); std::thread::spawn(move || call(&c, "sample_topic", json!({ "topic": "orders" }))) }; // holds the slot ~450 ms
    wait_until_reading(&reads);
    // outer budget 2.25 s -> scan budget 0.25 s, all spent waiting in the queue
    let r = mcp::with_deadline(Instant::now() + Duration::from_millis(2250), || call(&c, "search_messages", json!({ "topic": "orders", "text": "no-such-text-zzz" })));
    assert_eq!(r.unwrap()["partial"], true);
    holder.join().unwrap().unwrap();
}
