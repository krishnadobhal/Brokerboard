use kafka_visualizer::*;
use std::collections::BTreeMap;

// ---- helpers ----

fn snap(ts: i64, topics: &[(&str, &[(i64, i64)])], groups: Vec<RawGroup>) -> RawSnapshot {
    RawSnapshot {
        cluster: "t".into(),
        brokers: 1,
        broker_list: vec![],
        taken_at_ms: ts,
        topics: topics
            .iter()
            .map(|(name, parts)| RawTopic {
                name: name.to_string(),
                partitions: parts
                    .iter()
                    .enumerate()
                    .map(|(i, (low, high))| RawPartition { id: i as i32, low: *low, high: *high, leader: 1, replicas: vec![1, 2], isr: vec![1, 2] })
                    .collect(),
            })
            .collect(),
        groups,
    }
}

fn group(id: &str, committed: &[(&str, i32, Option<i64>)]) -> RawGroup {
    RawGroup {
        id: id.into(),
        state: "Stable".into(),
        assignor: "range".into(),
        members: vec![],
        committed: committed
            .iter()
            .map(|(t, p, o)| RawCommitted { topic: t.to_string(), partition: *p, offset: *o })
            .collect(),
    }
}

#[test]
fn demo_stable_group_has_assignor() {
    let s = build_snapshot(None, &FakeReader::new().snapshot().unwrap());
    let g = s.groups.iter().find(|g| g.state == "Stable").unwrap();
    assert!(!g.assignor.is_empty());
}

fn msg(offset: i64, key: Option<&str>, value: Option<&[u8]>) -> RawMessage {
    RawMessage {
        offset,
        timestamp_ms: Some(1000 + offset),
        key: key.map(|k| k.as_bytes().to_vec()),
        value: value.map(|v| v.to_vec()),
        headers: vec![],
    }
}

fn rows_of(page: &MessagePage) -> Vec<&MessageRow> {
    page.rows.iter().filter_map(|r| if let Row::Message(m) = r { Some(m) } else { None }).collect()
}

// ---- 1. fake snapshot shape ----

#[test]
fn fake_snapshot_shape() {
    let s = FakeReader::new().snapshot().unwrap();
    assert_eq!(s.cluster, "demo");
    assert_eq!(s.brokers, 3);

    let parts = |n: &str| s.topics.iter().find(|t| t.name == n).unwrap_or_else(|| panic!("no topic {n}")).partitions.len();
    assert_eq!(parts("orders"), 3);
    assert_eq!(parts("payments"), 2);
    assert_eq!(parts("inventory"), 2);
    assert!((1..=3).contains(&parts("__consumer_offsets")));
    assert_eq!(s.topics.len(), 5);

    for t in &s.topics {
        for p in &t.partitions {
            assert!(p.low <= p.high, "{}:{} low>high", t.name, p.id);
            assert!((1..=3).contains(&p.leader));
        }
    }

    let g = |n: &str| s.groups.iter().find(|g| g.id == n).unwrap_or_else(|| panic!("no group {n}"));
    assert_eq!(s.groups.len(), 4);
    assert_eq!((g("billing").state.as_str(), g("billing").members.len()), ("Stable", 2));
    assert_eq!((g("shipping").state.as_str(), g("shipping").members.len()), ("Stable", 3));
    assert_eq!((g("analytics").state.as_str(), g("analytics").members.len()), ("Stable", 1));
    assert_eq!((g("fraud-replay").state.as_str(), g("fraud-replay").members.len()), ("Empty", 0));
    // fraud-replay has a partition without a committed offset
    assert!(g("fraud-replay").committed.iter().any(|c| c.offset.is_none()));
}

#[test]
fn fake_demo_lag_is_close_to_mockup() {
    let s = build_snapshot(None, &FakeReader::new().snapshot().unwrap());
    let lag = |g: &str, t: &str| s.groups.iter().find(|x| x.id == g).unwrap().lag[t];
    assert!((lag("billing", "orders") - 600).abs() < 100);
    assert!((lag("analytics", "orders") - 18430).abs() < 1000);
    assert!((lag("fraud-replay", "payments") - 90113).abs() < 1000);
}

// ---- 2/3. lag ----

#[test]
fn lag_with_committed_offset() {
    let raw = snap(
        0,
        &[("a", &[(0, 100), (0, 50)]), ("b", &[(0, 10)])],
        vec![group("g", &[("a", 0, Some(90)), ("a", 1, Some(40)), ("b", 0, Some(10))])],
    );
    let s = build_snapshot(None, &raw);
    let g = &s.groups[0];
    assert_eq!(g.lag, BTreeMap::from([("a".to_string(), 20), ("b".to_string(), 0)]));
    assert_eq!(g.partitions.len(), 3);
    assert_eq!(g.partitions[0], GroupPartition { topic: "a".into(), partition: 0, committed: Some(90), lag: 10 });
}

#[test]
fn lag_without_committed_offset_is_high_minus_low() {
    let raw = snap(0, &[("a", &[(30, 100), (0, 50)])], vec![group("g", &[("a", 0, None), ("a", 1, Some(45))])]);
    let s = build_snapshot(None, &raw);
    let g = &s.groups[0];
    assert_eq!(g.partitions[0].committed, None);
    assert_eq!(g.partitions[0].lag, 70);
    assert_eq!(g.lag["a"], 75);
}

#[test]
fn lag_never_negative() {
    let raw = snap(0, &[("a", &[(0, 10)])], vec![group("g", &[("a", 0, Some(25))])]);
    assert_eq!(build_snapshot(None, &raw).groups[0].lag["a"], 0);
}

#[test]
fn group_without_entries_has_no_lag() {
    let raw = snap(0, &[("a", &[(0, 10)])], vec![group("idle", &[])]);
    let g = &build_snapshot(None, &raw).groups[0];
    assert!(g.lag.is_empty() && g.partitions.is_empty());
}

// ---- 4. internal topics ----

#[test]
fn internal_topics_flagged_and_hidden() {
    let raw = snap(
        0,
        &[("orders", &[(0, 5)]), ("__consumer_offsets", &[(0, 9)])],
        vec![group("g", &[("orders", 0, Some(1)), ("__consumer_offsets", 0, Some(1))])],
    );
    let s = build_snapshot(None, &raw);
    assert!(!s.topics[0].internal);
    assert!(s.topics[1].internal);
    assert_eq!(s.groups[0].lag.len(), 2);

    let h = hide_internal(s);
    assert_eq!(h.topics.len(), 1);
    assert_eq!(h.topics[0].name, "orders");
    assert_eq!(h.groups[0].lag.keys().collect::<Vec<_>>(), vec!["orders"]);
    assert!(h.groups[0].partitions.iter().all(|p| p.topic == "orders"));
}

// ---- 5. write rate ----

#[test]
fn write_rate_from_two_snapshots() {
    let a = snap(10_000, &[("t", &[(0, 1000), (0, 500)])], vec![]);
    let b = snap(12_000, &[("t", &[(0, 1200), (0, 560)])], vec![]);
    let s = build_snapshot(Some(&a), &b);
    assert_eq!(s.topics[0].partitions[0].rate, 100.0);
    assert_eq!(s.topics[0].partitions[1].rate, 30.0);
    assert_eq!(s.topics[0].rate, 130.0);
}

#[test]
fn write_rate_zero_without_prev_or_time() {
    let a = snap(10_000, &[("t", &[(0, 1000)])], vec![]);
    let b = snap(12_000, &[("t", &[(0, 1200)])], vec![]);
    assert_eq!(build_snapshot(None, &b).topics[0].rate, 0.0);
    let same_time = snap(10_000, &[("t", &[(0, 1200)])], vec![]);
    assert_eq!(build_snapshot(Some(&a), &same_time).topics[0].rate, 0.0);
    let earlier = snap(9_000, &[("t", &[(0, 1200)])], vec![]);
    assert_eq!(build_snapshot(Some(&a), &earlier).topics[0].rate, 0.0);
}

#[test]
fn write_rate_never_negative() {
    let a = snap(0, &[("t", &[(0, 1000)])], vec![]);
    let b = snap(2_000, &[("t", &[(0, 5)])], vec![]); // topic recreated
    assert_eq!(build_snapshot(Some(&a), &b).topics[0].rate, 0.0);
}

#[test]
fn write_rate_new_topic_or_partition_is_zero() {
    let a = snap(0, &[("t", &[(0, 10)])], vec![]);
    let b = snap(1_000, &[("t", &[(0, 20), (0, 99)]), ("u", &[(0, 99)])], vec![]);
    let s = build_snapshot(Some(&a), &b);
    assert_eq!(s.topics[0].partitions[0].rate, 10.0);
    assert_eq!(s.topics[0].partitions[1].rate, 0.0);
    assert_eq!(s.topics[1].rate, 0.0);
}

// ---- 6. pending rule ----

#[test]
fn pending_rule() {
    assert!(is_pending(50, Some(50)));
    assert!(!is_pending(49, Some(50)));
    assert!(is_pending(51, Some(50)));
    assert!(is_pending(0, None));
}

// ---- 7. to_page / read_messages ----

#[test]
fn page_detects_kinds() {
    let page = to_page(
        vec![
            msg(0, Some("k"), Some(br#"{"a":1}"#)),
            msg(1, None, Some(b"[1,2]")),
            msg(2, None, Some(b"hello")),
            msg(3, None, Some(b"42")), // valid json but not object/array -> text
            msg(4, None, Some(&[0xff, 0xfe, 0x00])),
            msg(5, Some("tomb"), None),
        ],
        0,
    );
    let r = rows_of(&page);
    let kinds: Vec<_> = r.iter().map(|m| m.kind).collect();
    assert_eq!(kinds, vec![Kind::Json, Kind::Json, Kind::Text, Kind::Text, Kind::Bytes, Kind::Text]);
    assert_eq!(r[0].key.as_deref(), Some("k"));
    assert_eq!(r[0].value, r#"{"a":1}"#);
    assert_eq!(r[0].size, 7);
    assert_eq!(r[4].value, "//4A"); // base64 of ff fe 00
    assert_eq!(r[4].size, 3);
    assert_eq!(r[5].value, "");
    assert_eq!(r[5].size, 0);
}

#[test]
fn page_headers_and_json_shape() {
    let mut m = msg(7, None, Some(b"x"));
    m.headers = vec![("trace-id".into(), Some(b"abc".to_vec())), ("empty".into(), None)];
    let page = to_page(vec![m], 7);
    let r = rows_of(&page);
    assert_eq!(r[0].headers, vec![HeaderRow { key: "trace-id".into(), value: "abc".into() }, HeaderRow { key: "empty".into(), value: "".into() }]);

    let v = serde_json::to_value(&page).unwrap();
    assert_eq!(v["rows"][0]["type"], "message");
    assert_eq!(v["rows"][0]["timestampMs"], 1007);
    assert_eq!(v["rows"][0]["kind"], "text");
    let gap = serde_json::to_value(Row::Gap { from: 1, to: 2 }).unwrap();
    assert_eq!(gap, serde_json::json!({"type": "gap", "from": 1, "to": 2}));
}

#[test]
fn page_gaps() {
    let page = to_page(vec![msg(5, None, Some(b"a")), msg(6, None, Some(b"b")), msg(9, None, Some(b"c"))], 3);
    let shape: Vec<String> = page
        .rows
        .iter()
        .map(|r| match r {
            Row::Message(m) => format!("m{}", m.offset),
            Row::Gap { from, to } => format!("g{from}-{to}"),
        })
        .collect();
    assert_eq!(shape, vec!["g3-4", "m5", "m6", "g7-8", "m9"]);
    assert!(to_page(vec![], 0).rows.is_empty());
}

fn high_of(r: &FakeReader, topic: &str, p: usize) -> (i64, i64) {
    let s = r.snapshot().unwrap();
    let part = &s.topics.iter().find(|t| t.name == topic).unwrap().partitions[p];
    (part.low, part.high)
}

#[test]
fn fake_messages_ordered_with_all_kinds() {
    let r = FakeReader::new();
    let raw = r.read_messages("orders", 1, 100, 200).unwrap();
    assert_eq!(raw.len(), 200);
    assert!(raw.windows(2).all(|w| w[0].offset < w[1].offset));
    assert_eq!(raw[0].offset, 100);
    assert!(raw.iter().all(|m| m.timestamp_ms.is_some() && m.headers.iter().any(|(k, _)| k == "trace-id")));

    let page = to_page(raw, 100);
    let kinds: Vec<Kind> = rows_of(&page).iter().map(|m| m.kind).collect();
    for k in [Kind::Json, Kind::Text, Kind::Bytes] {
        assert!(kinds.contains(&k), "missing kind {k:?}");
    }
    assert!(rows_of(&page).iter().any(|m| m.key.as_deref().is_some_and(|k| k.starts_with("order-"))));
    // deterministic
    // (timestamps come from the wall clock, so they may differ by a millisecond between two readers)
    let strip = |mut v: Vec<RawMessage>| {
        v.iter_mut().for_each(|m| m.timestamp_ms = None);
        v
    };
    assert_eq!(strip(r.read_messages("orders", 1, 100, 10).unwrap()), strip(FakeReader::new().read_messages("orders", 1, 100, 10).unwrap()));
}

#[test]
fn fake_compaction_hole_becomes_gap() {
    let r = FakeReader::new();
    let raw = r.read_messages("inventory", 0, 0, 1000).unwrap();
    let page = to_page(raw, 0);
    let gaps: Vec<_> = page.rows.iter().filter(|r| matches!(r, Row::Gap { .. })).collect();
    assert!(!gaps.is_empty());
    assert_eq!(gaps[0], &Row::Gap { from: 45, to: 49 });
}

#[test]
fn fake_read_clamps_and_bounds() {
    let r = FakeReader::new();
    // orders p0 has low > 0
    let (low, high) = high_of(&r, "orders", 0);
    assert!(low > 0);
    assert_eq!(r.read_messages("orders", 0, -5, 3).unwrap()[0].offset, low);
    assert_eq!(r.read_messages("orders", 0, 0, 3).unwrap()[0].offset, low);

    assert!(r.read_messages("orders", 0, high + 1_000_000, 10).unwrap().is_empty());
    assert!(r.read_messages("orders", 0, i64::MAX, 10).unwrap().is_empty());
    assert!(r.read_messages("orders", 0, low, 0).unwrap().is_empty());

    // never returns offsets at or past the high watermark
    let (_, high_now) = high_of(&r, "orders", 0);
    let tail = r.read_messages("orders", 0, high - 5, 1000).unwrap();
    assert!(!tail.is_empty() && tail.iter().all(|m| m.offset < high_now + 1000));
    assert!(tail.len() as i64 <= high_now - (high - 5) + 1);

    assert!(r.read_messages("nope", 0, 0, 5).is_err());
    assert!(r.read_messages("orders", 9, 0, 5).is_err());
}

// ---- produce (a user-initiated write, gated by Allow writes) ----

#[test]
fn fake_produce_routes_and_validates() {
    let r = FakeReader::new();
    let (_, high) = high_of(&r, "orders", 1);
    let p = r.produce("orders", Some(1), Some("k"), &[("h".into(), "v".into())], "{}").unwrap();
    assert_eq!(p.partition, 1);
    assert!(p.offset >= high);
    // no explicit partition: key picks one inside the topic, same key -> same partition
    let a = r.produce("orders", None, Some("order-1"), &[], "x").unwrap();
    let b = r.produce("orders", None, Some("order-1"), &[], "y").unwrap();
    assert!((0..3).contains(&a.partition) && a.partition == b.partition);
    assert!(r.produce("nope", None, None, &[], "x").is_err());
    assert!(r.produce("orders", Some(9), None, &[], "x").is_err());
}

// ---- 8. write guard (only the producer, the delete-group admin call and the reset-offsets commit are allowed) ----
// `AdminClient` is allowed in kafka.rs alone, for `describe_configs` and the delete-group action; every other mutating admin call and its argument types stay banned below.
// `.commit(` / `CommitMode` are allowed in kafka.rs alone, for the opt-in reset-offsets action (`commit_offsets`).

const FORBIDDEN: &[&str] = &[
    "FutureProducer", "ThreadedProducer", ".commit(", "commit_message",
    "commit_consumer_state", "store_offset", "create_topics", "delete_topics",
    "delete_groups", "delete_records", "alter_configs", "create_partitions", ".subscribe(",
    "NewTopic", "NewPartitions", "AlterConfig", "CommitMode",
];
/// The explicit, opt-in write actions (delete a group, reset its offsets): the only exemptions, and only in kafka.rs.
const ONLY_IN_KAFKA: &[&str] = &["delete_groups", ".commit(", "CommitMode"];

/// Returns the first violation in `files` (file name, text), if any.
fn write_api_violation(files: &[(String, String)]) -> Option<String> {
    for (name, text) in files {
        for bad in FORBIDDEN {
            if ONLY_IN_KAFKA.contains(bad) && name == "kafka.rs" {
                continue;
            }
            if text.contains(bad) {
                return Some(format!("{name} contains forbidden `{bad}`"));
            }
        }
        if name != "kafka.rs" && text.contains("AdminClient") {
            return Some(format!("{name} uses AdminClient outside kafka.rs"));
        }
    }
    None
}

#[test]
fn source_has_no_write_apis() {
    let src = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    // recurse: src/chat/ and other sub folders count too
    fn walk(dir: &std::path::Path, out: &mut Vec<(String, String)>) {
        for e in std::fs::read_dir(dir).unwrap() {
            let path = e.unwrap().path();
            if path.is_dir() {
                walk(&path, out);
            } else if path.extension().is_some_and(|x| x == "rs") {
                out.push((path.file_name().unwrap().to_string_lossy().into_owned(), std::fs::read_to_string(&path).unwrap()));
            }
        }
    }
    let mut files = Vec::new();
    walk(&src, &mut files);
    assert_eq!(write_api_violation(&files), None);
    assert!(files.len() >= 3);
}

#[test]
fn write_guard_allows_only_the_opt_in_writes_in_kafka_rs() {
    let k = |t: &str| vec![("kafka.rs".to_string(), t.to_string())];
    for ok in ["admin.delete_groups(&[g], &o)", "c.commit(&tpl, CommitMode::Sync)"] {
        assert_eq!(write_api_violation(&k(ok)), None);
        assert!(write_api_violation(&[("lib.rs".into(), ok.into())]).is_some(), "`{ok}` allowed outside kafka.rs");
    }
    // every other write API is still caught, even inside kafka.rs
    for bad in FORBIDDEN.iter().filter(|b| !ONLY_IN_KAFKA.contains(b)) {
        assert!(write_api_violation(&k(bad)).is_some(), "`{bad}` slipped through");
    }
}

// ---- 10. group members and delete ----

#[test]
fn assignment_parser_decodes_and_never_panics() {
    let tp = |t: &str, p: i32| MemberPartition { topic: t.into(), partition: p };
    // version 0, one topic "orders" with partitions 0 and 2, then user data (ignored)
    let one = [0, 0, 0, 0, 0, 1, 0, 6, b'o', b'r', b'd', b'e', b'r', b's', 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0, 3, 9, 9, 9];
    assert_eq!(parse_assignment(&one), vec![tp("orders", 0), tp("orders", 2)]);
    // two topics
    let two = [0, 1, 0, 0, 0, 2, 0, 1, b'a', 0, 0, 0, 1, 0, 0, 0, 7, 0, 1, b'b', 0, 0, 0, 1, 0, 0, 0, 1];
    assert_eq!(parse_assignment(&two), vec![tp("a", 7), tp("b", 1)]);
    // empty, version only, truncated at every byte, absurd lengths
    assert!(parse_assignment(&[]).is_empty());
    assert!(parse_assignment(&[0, 0]).is_empty());
    for n in 0..one.len() - 3 {
        let _ = parse_assignment(&one[..n]);
    }
    assert!(parse_assignment(&one[..14]).is_empty(), "cut inside the topic name: no partial result");
    assert!(parse_assignment(&[0, 0, 0x7f, 0xff, 0xff, 0xff]).is_empty());
    assert!(parse_assignment(&[0, 0, 0, 0, 0, 1, 0x7f, 0xff, b'x']).is_empty());
    assert!(parse_assignment(&[0, 0, 0, 0, 0, 1, 0, 1, b'x', 0xff, 0xff, 0xff, 0xff]).is_empty());
}

#[test]
fn assignment_parser_bounds_broker_supplied_sizes() {
    // topic name longer than Kafka allows (249): refuse rather than clone it per partition
    let mut long = vec![0, 0, 0, 0, 0, 1, 0x03, 0xe8];
    long.extend(std::iter::repeat(b'x').take(1000));
    long.extend([0, 0, 0, 1, 0, 0, 0, 0]);
    assert!(parse_assignment(&long).is_empty());
    // far more partitions than any member holds
    let mut many = vec![0, 0, 0, 0, 0, 1, 0, 1, b'x', 0, 1, 0x86, 0xa1];
    many.extend(std::iter::repeat(0u8).take(4 * 100_001));
    assert!(parse_assignment(&many).is_empty());
    // a valid topic followed by a negative partition count: all-or-nothing, no partial result
    let neg = [0, 0, 0, 0, 0, 2, 0, 1, b'a', 0, 0, 0, 1, 0, 0, 0, 7, 0, 1, b'b', 0xff, 0xff, 0xff, 0xff];
    assert!(parse_assignment(&neg).is_empty());
}

#[test]
fn fake_members_cover_committed_partitions() {
    let s = FakeReader::new().snapshot().unwrap();
    for g in &s.groups {
        let mut assigned: Vec<_> = g.members.iter().flat_map(|m| m.assignment.iter().map(|a| (a.topic.clone(), a.partition))).collect();
        let mut committed: Vec<_> = g.committed.iter().map(|c| (c.topic.clone(), c.partition)).collect();
        assigned.sort();
        committed.sort();
        if g.members.is_empty() {
            assert!(assigned.is_empty());
        } else {
            assert_eq!(assigned, committed, "group {}", g.id);
            assert!(g.members.iter().all(|m| !m.id.is_empty() && !m.client_id.is_empty() && !m.host.is_empty()));
        }
    }
    let n = |id: &str| s.groups.iter().find(|g| g.id == id).unwrap().members.len();
    assert_eq!((n("billing"), n("shipping"), n("fraud-replay")), (2, 3, 0));
    // derived group keeps the count and exposes the members
    let d = build_snapshot(None, &s);
    let g = d.groups.iter().find(|g| g.id == "shipping").unwrap();
    assert_eq!((g.members, g.member_list.len()), (3, 3));
}

#[test]
fn fake_delete_group_removes_it_and_rejects_unknown() {
    let r = FakeReader::new();
    r.delete_group("billing").unwrap();
    assert!(r.snapshot().unwrap().groups.iter().all(|g| g.id != "billing"));
    assert!(r.delete_group("billing").is_err());
    assert!(r.delete_group("nope").is_err());
}

// ---- 9. connection config ----

use kafka_visualizer::kafka::{client_config, ConnConfig, SaslMechanism, Security};

fn conf(security: Security) -> rdkafka::ClientConfig {
    client_config(&ConnConfig { bootstrap_servers: "b1:9092,b2:9092".into(), security })
}

fn sasl(m: SaslMechanism) -> (SaslMechanism, String, String) {
    (m, "alice".into(), "s3cret".into())
}

#[test]
fn client_config_plaintext() {
    let c = conf(Security::Plaintext);
    assert_eq!(c.get("bootstrap.servers"), Some("b1:9092,b2:9092"));
    assert_eq!(c.get("security.protocol"), Some("plaintext"));
    assert_eq!(c.get("sasl.mechanisms"), None);
    assert_eq!(c.get("sasl.username"), None);
    assert_eq!(c.get("ssl.ca.location"), None);
}

#[test]
fn client_config_ssl_without_sasl() {
    let c = conf(Security::Ssl);
    assert_eq!(c.get("security.protocol"), Some("ssl"));
    assert_eq!(c.get("sasl.mechanisms"), None);
    assert_eq!(c.get("ssl.ca.location"), None);
}

#[test]
fn client_config_sasl_modes() {
    for (m, name) in [(SaslMechanism::Plain, "PLAIN"), (SaslMechanism::ScramSha256, "SCRAM-SHA-256"), (SaslMechanism::ScramSha512, "SCRAM-SHA-512")] {
        let (mechanism, username, password) = sasl(m);
        let c = conf(Security::SaslSsl { mechanism, username, password });
        assert_eq!(c.get("security.protocol"), Some("sasl_ssl"));
        assert_eq!(c.get("sasl.mechanisms"), Some(name));
        assert_eq!(c.get("sasl.username"), Some("alice"));
        assert_eq!(c.get("sasl.password"), Some("s3cret"));
        assert_eq!(c.get("ssl.ca.location"), None); // Windows: system root store
    }
    let (mechanism, username, password) = sasl(SaslMechanism::Plain);
    let c = conf(Security::SaslPlaintext { mechanism, username, password });
    assert_eq!(c.get("security.protocol"), Some("sasl_plaintext"));
    assert_eq!(c.get("sasl.mechanisms"), Some("PLAIN"));
}

// ---- broker list + replica health ----

#[test]
fn under_replicated_when_isr_shorter_than_replicas() {
    let mut raw = snap(1000, &[("t", &[(0, 10), (0, 10)])], vec![]);
    raw.topics[0].partitions[1].isr = vec![1];
    let s = build_snapshot(None, &raw);
    let p = &s.topics[0].partitions;
    assert!(!p[0].under_replicated);
    assert!(p[1].under_replicated);
    assert_eq!((p[1].replicas.clone(), p[1].isr.clone()), (vec![1, 2], vec![1]));
}

#[test]
fn fake_snapshot_lists_brokers_and_flags_under_replicated_partitions() {
    let s = build_snapshot(None, &FakeReader::new().snapshot().unwrap());
    assert_eq!(s.broker_list.iter().map(|b| b.id).collect::<Vec<_>>(), vec![1, 2, 3]);
    let urp: Vec<_> = s.topics.iter().flat_map(|t| t.partitions.iter().map(move |p| (t.name.as_str(), p.id, p.under_replicated))).filter(|x| x.2).collect();
    assert_eq!(urp.len(), 7);
    assert_eq!(urp[0], ("orders", 2, true));
    assert!(urp[1..].iter().all(|x| x.0 == "clickstream" && x.1 % 17 == 5));
}

// ---- 8. typed key decode and header filter ----

fn raw_key(key: &[u8]) -> RawMessage {
    RawMessage { offset: 0, timestamp_ms: None, key: Some(key.to_vec()), value: Some(b"v".to_vec()), headers: vec![] }
}

fn key_of(key: &[u8], key_as: KeyAs) -> Option<String> {
    to_page_with(vec![raw_key(key)], 0, key_as).rows.iter().find_map(|r| if let Row::Message(m) = r { m.key.clone() } else { None })
}

#[test]
fn key_as_decodes_big_endian_ints_and_uuid() {
    assert_eq!(key_of(&[0, 0, 0, 42], KeyAs::Int32).as_deref(), Some("42"));
    assert_eq!(key_of(&(-7i32).to_be_bytes(), KeyAs::Int32).as_deref(), Some("-7"));
    assert_eq!(key_of(&9_000_000_000i64.to_be_bytes(), KeyAs::Int64).as_deref(), Some("9000000000"));
    let uuid = [0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0xde, 0xf0, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88];
    assert_eq!(key_of(&uuid, KeyAs::Uuid).as_deref(), Some("12345678-9abc-def0-1122-334455667788"));
}

#[test]
fn key_as_text_is_the_default_and_unchanged() {
    assert_eq!(key_of(b"order-7", KeyAs::Text).as_deref(), Some("order-7"));
    assert_eq!(key_of(&[0xff, 0xfe], KeyAs::Text).as_deref(), Some("//4="));
    assert_eq!(KeyAs::default(), KeyAs::Text);
    // to_page keeps working and means Text
    assert_eq!(to_page(vec![raw_key(&[0, 0, 0, 42])], 0).rows, to_page_with(vec![raw_key(&[0, 0, 0, 42])], 0, KeyAs::Text).rows);
}

#[test]
fn key_as_wrong_length_falls_back_to_text_or_base64() {
    // 5 bytes is no i32: readable UTF-8 stays text, anything else becomes base64
    assert_eq!(key_of(b"hello", KeyAs::Int32).as_deref(), Some("hello"));
    assert_eq!(key_of(&[0xff, 0, 0, 0, 1], KeyAs::Int32).as_deref(), Some("/wAAAAE="));
    // 4 bytes is no i64, 8 bytes is no uuid, 15 bytes is no uuid
    assert_eq!(key_of(&[0xff, 0, 0, 1], KeyAs::Int64).as_deref(), Some("/wAAAQ=="));
    assert_eq!(key_of(b"order-12", KeyAs::Uuid).as_deref(), Some("order-12"));
    assert_eq!(key_of(&[0xff; 15], KeyAs::Uuid).as_deref(), Some("////////////////////"));
    // empty key is no int either
    assert_eq!(key_of(b"", KeyAs::Int32).as_deref(), Some(""));
}

#[test]
fn key_as_leaves_a_missing_key_missing() {
    let mut m = raw_key(b"x");
    m.key = None;
    let page = to_page_with(vec![m], 0, KeyAs::Int32);
    assert_eq!(rows_of(&page)[0].key, None);
}

#[test]
fn key_as_parses_from_lowercase_wire_names() {
    for (s, k) in [("text", KeyAs::Text), ("int32", KeyAs::Int32), ("int64", KeyAs::Int64), ("uuid", KeyAs::Uuid)] {
        assert_eq!(serde_json::from_str::<KeyAs>(&format!("\"{s}\"")).unwrap(), k);
    }
}

#[test]
fn filter_matches_the_decoded_key() {
    let page = to_page_with(vec![raw_key(&[0, 0, 0, 42]), raw_key(&[0, 0, 0, 7])], 0, KeyAs::Int32);
    let hit = filter_rows(page.rows, "42");
    assert_eq!(hit.len(), 1);
    assert!(matches!(&hit[0], Row::Message(m) if m.key.as_deref() == Some("42")));
}

fn with_headers(offset: i64, headers: &[(&str, &str)]) -> Row {
    let mut m = msg(offset, Some("k"), Some(b"value"));
    m.headers = headers.iter().map(|(k, v)| (k.to_string(), Some(v.as_bytes().to_vec()))).collect();
    to_page(vec![m], offset).rows.remove(0)
}

#[test]
fn filter_matches_header_name_value_and_name_equals_value() {
    let rows = vec![
        with_headers(0, &[("trace-id", "ABC123"), ("client", "mobile")]),
        with_headers(1, &[("trace-id", "zzz")]),
        with_headers(2, &[]),
    ];
    let offsets = |q: &str| filter_rows(rows.clone(), q).iter().map(|r| if let Row::Message(m) = r { m.offset } else { -1 }).collect::<Vec<_>>();
    assert_eq!(offsets("abc123"), vec![0]); // value, case-insensitive
    assert_eq!(offsets("mobile"), vec![0]); // value
    assert_eq!(offsets("client"), vec![0]); // name
    assert_eq!(offsets("trace-id=abc123"), vec![0]); // name=value
    assert_eq!(offsets("trace-id"), vec![0, 1]);
    assert_eq!(offsets("trace-id=nope"), Vec::<i64>::new());
    assert_eq!(offsets("client=abc123"), Vec::<i64>::new()); // name and value must belong to the same header
}

/// A reader whose first poll swaps the connection to another cluster while the poll is still in flight.
struct SwapsDuringPoll {
    inner: FakeReader,
    state: Shared,
    armed: std::sync::atomic::AtomicBool,
}
impl ClusterReader for SwapsDuringPoll {
    fn snapshot(&self) -> anyhow::Result<RawSnapshot> {
        let s = self.inner.snapshot();
        if self.armed.swap(false, std::sync::atomic::Ordering::SeqCst) {
            open(&self.state, std::sync::Arc::new(FakeReader::new()), Some("B")).unwrap();
        }
        s
    }
    fn read_messages(&self, t: &str, p: i32, f: i64, l: usize) -> anyhow::Result<Vec<RawMessage>> { self.inner.read_messages(t, p, f, l) }
    fn topic_configs(&self, t: &str) -> anyhow::Result<Vec<RawConfig>> { self.inner.topic_configs(t) }
    fn produce(&self, t: &str, p: Option<i32>, k: Option<&str>, h: &[(String, String)], v: &str) -> anyhow::Result<Produced> { self.inner.produce(t, p, k, h, v) }
    fn commit_offsets(&self, g: &str, t: &str, o: &[(i32, i64)]) -> anyhow::Result<Vec<(i32, Option<String>)>> {
        self.inner.commit_offsets(g, t, o)
    }
    fn delete_group(&self, g: &str) -> anyhow::Result<()> { self.inner.delete_group(g) }
    fn offsets_for_times(&self, t: &str, p: &[i32], ts: i64) -> anyhow::Result<Vec<(i32, Option<i64>)>> { self.inner.offsets_for_times(t, p, ts) }
}

#[test]
fn a_poll_that_finishes_after_a_cluster_switch_does_not_touch_the_new_connection() {
    let state = Shared::default();
    let reader = std::sync::Arc::new(SwapsDuringPoll { inner: FakeReader::new(), state: state.clone(), armed: false.into() });
    open(&state, reader.clone(), Some("A")).unwrap();
    reader.armed.store(true, std::sync::atomic::Ordering::SeqCst);
    snapshot(&state, false).unwrap(); // the poll for A finishes after B replaced it
    assert_eq!(search_snapshot(&state, "", false).unwrap().cluster, "B");
}
