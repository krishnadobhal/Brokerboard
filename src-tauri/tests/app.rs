//! Phase 2: saved-cluster store, connection mapping, and the command layer (no Tauri runtime).
use kafka_visualizer::kafka::{client_config, SaslMechanism};
use kafka_visualizer::store::{self, MemSecrets, SavedCluster, SavedSecurity, Secrets};
use kafka_visualizer::search::{Envelope, SearchEvent};
use kafka_visualizer::{seek_time, SearchState, cluster_topics, search_snapshot, conn_config, connect_demo, delete_group, disconnect, produce, read, read_with, snapshot, KeyAs, Shared, TopicFilter};
use std::path::PathBuf;

fn tmp(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("kv-test-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    d // deliberately not created: save must create it
}

fn cluster(name: &str) -> SavedCluster {
    SavedCluster {
        id: String::new(),
        name: name.into(),
        bootstrap_servers: "b1:9092,b2:9092".into(),
        security: SavedSecurity::Plaintext,
        mechanism: None,
        username: None,
    }
}

fn sasl_cluster() -> SavedCluster {
    SavedCluster {
        security: SavedSecurity::SaslSsl,
        mechanism: Some(SaslMechanism::ScramSha512),
        username: Some("alice".into()),
        ..cluster("prod")
    }
}

// ---- store ----

#[test]
fn store_round_trip() {
    let dir = tmp("roundtrip");
    let keys = MemSecrets::default();
    assert!(store::list(&dir).unwrap().is_empty());

    let a = store::save(&dir, &keys, cluster("alpha"), None).unwrap();
    let b = store::save(&dir, &keys, cluster("beta"), None).unwrap();
    assert!(!a.id.is_empty() && a.id != b.id);
    assert_eq!(
        store::list(&dir)
            .unwrap()
            .iter()
            .map(|c| c.name.as_str())
            .collect::<Vec<_>>(),
        ["alpha", "beta"]
    );

    // update in place by id
    let mut edited = a.clone();
    edited.name = "alpha-2".into();
    store::save(&dir, &keys, edited, None).unwrap();
    let all = store::list(&dir).unwrap();
    assert_eq!(all.len(), 2);
    assert_eq!(all[0].name, "alpha-2");
    assert_eq!(all[0].id, a.id);

    store::delete(&dir, &keys, &a.id).unwrap();
    assert_eq!(store::list(&dir).unwrap().len(), 1);
    store::delete(&dir, &keys, "nope").unwrap(); // unknown id is not an error
}

#[test]
fn json_is_camel_case_and_never_holds_the_password() {
    let dir = tmp("nopass");
    let keys = MemSecrets::default();
    let saved = store::save(&dir, &keys, sasl_cluster(), Some("hunter2")).unwrap();

    let text = std::fs::read_to_string(dir.join("clusters.json")).unwrap();
    assert!(
        !text.contains("hunter2") && !text.to_lowercase().contains("password"),
        "{text}"
    );
    let v: serde_json::Value = serde_json::from_str(&text).unwrap();
    assert_eq!(v[0]["bootstrapServers"], "b1:9092,b2:9092");
    assert_eq!(v[0]["security"], "saslSsl");
    assert_eq!(v[0]["mechanism"], "scramSha512");
    assert_eq!(v[0]["username"], "alice");
    assert_eq!(keys.get(&saved.id).unwrap().as_deref(), Some("hunter2"));
}

#[test]
fn password_none_keeps_existing_some_replaces_delete_removes() {
    let dir = tmp("pw");
    let keys = MemSecrets::default();
    let c = store::save(&dir, &keys, sasl_cluster(), Some("one")).unwrap();
    store::save(&dir, &keys, c.clone(), None).unwrap();
    assert_eq!(keys.get(&c.id).unwrap().as_deref(), Some("one"));
    store::save(&dir, &keys, c.clone(), Some("")).unwrap(); // blank = keep
    assert_eq!(keys.get(&c.id).unwrap().as_deref(), Some("one"));
    store::save(&dir, &keys, c.clone(), Some("two")).unwrap();
    assert_eq!(keys.get(&c.id).unwrap().as_deref(), Some("two"));
    store::delete(&dir, &keys, &c.id).unwrap();
    assert_eq!(keys.get(&c.id).unwrap(), None);
}

// ---- conn_config ----

fn proto(
    c: &SavedCluster,
    pw: &str,
) -> (
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
) {
    let cc = client_config(&conn_config(c, pw));
    let g = |k: &str| cc.get(k).map(str::to_string);
    (
        g("security.protocol"),
        g("sasl.mechanisms"),
        g("sasl.username"),
        g("sasl.password"),
    )
}

#[test]
fn conn_config_maps_every_security_kind() {
    let mut c = cluster("x");
    assert_eq!(
        proto(&c, "pw"),
        (Some("plaintext".into()), None, None, None)
    );
    c.security = SavedSecurity::Ssl;
    assert_eq!(proto(&c, "pw"), (Some("ssl".into()), None, None, None));

    for (m, name) in [
        (SaslMechanism::Plain, "PLAIN"),
        (SaslMechanism::ScramSha256, "SCRAM-SHA-256"),
        (SaslMechanism::ScramSha512, "SCRAM-SHA-512"),
    ] {
        let s = |security| SavedCluster {
            security,
            mechanism: Some(m),
            username: Some("alice".into()),
            ..c.clone()
        };
        assert_eq!(
            proto(&s(SavedSecurity::SaslSsl), "pw"),
            (
                Some("sasl_ssl".into()),
                Some(name.into()),
                Some("alice".into()),
                Some("pw".into())
            )
        );
        assert_eq!(
            proto(&s(SavedSecurity::SaslPlaintext), "pw").0.as_deref(),
            Some("sasl_plaintext")
        );
    }
    // a SASL cluster saved without a mechanism falls back to PLAIN
    let c = SavedCluster {
        security: SavedSecurity::SaslSsl,
        ..c
    };
    assert_eq!(proto(&c, "pw").1.as_deref(), Some("PLAIN"));
    assert_eq!(
        client_config(&conn_config(&c, "")).get("bootstrap.servers"),
        Some("b1:9092,b2:9092")
    );
}

// ---- command layer ----

#[test]
fn not_connected_errors() {
    let s = Shared::default();
    assert_eq!(snapshot(&s, false).unwrap_err(), "not connected");
    assert_eq!(read(&s, "orders", 0, 0, 10, "").unwrap_err(), "not connected");
}

#[test]
fn demo_connect_snapshot_rates_and_disconnect() {
    let s = Shared::default();
    let info = connect_demo(&s).unwrap();
    assert_eq!(info.brokers, 3);
    assert_eq!(info.cluster, "demo");

    let first = snapshot(&s, false).unwrap();
    assert_eq!(first.cluster, "demo");
    assert!(first.topics.iter().any(|t| t.name == "orders"));
    assert!(first.topics.iter().any(|t| t.internal));
    assert!(first.groups.iter().any(|g| g.id == "billing"));

    std::thread::sleep(std::time::Duration::from_millis(30));
    let second = snapshot(&s, false).unwrap();
    assert!(second
        .topics
        .iter()
        .all(|t| t.rate >= 0.0 && t.partitions.iter().all(|p| p.rate >= 0.0)));

    let hidden = snapshot(&s, true).unwrap();
    assert!(hidden.topics.iter().all(|t| !t.internal));

    disconnect(&s);
    assert_eq!(snapshot(&s, false).unwrap_err(), "not connected");
}

#[test]
fn read_messages_through_command_layer() {
    let s = Shared::default();
    connect_demo(&s).unwrap();
    let page = read(&s, "orders", 0, 1100, 5, "").unwrap();
    assert_eq!(page.rows.len(), 5);
    // limit is clamped, not trusted
    assert!(read(&s, "orders", 0, 1000, 1_000_000, "").unwrap().rows.len() <= 500);
    assert!(read(&s, "nope", 0, 0, 5, "").is_err());
}

fn offsets(page: &kafka_visualizer::model::MessagePage) -> Vec<i64> {
    use kafka_visualizer::model::Row;
    page.rows.iter().map(|r| match r { Row::Message(m) => m.offset, Row::Gap { from, .. } => *from }).collect()
}

#[test]
fn read_from_a_mid_offset_starts_there() {
    let s = Shared::default();
    connect_demo(&s).unwrap();
    let page = read(&s, "orders", 0, 5000, 3, "").unwrap();
    assert_eq!(offsets(&page), vec![5000, 5001, 5002]);
}

#[test]
fn read_past_the_high_watermark_is_empty() {
    let s = Shared::default();
    connect_demo(&s).unwrap();
    assert!(read(&s, "orders", 0, 100_000_000, 10, "").unwrap().rows.is_empty());
}

#[test]
fn read_inside_a_compacted_gap_reports_it() {
    use kafka_visualizer::model::Row;
    let s = Shared::default();
    connect_demo(&s).unwrap();
    // inventory/0: offsets 45..=49 of every 50 are gone
    let page = read(&s, "inventory", 0, 43, 4, "").unwrap();
    assert_eq!(page.rows[..3].iter().map(|r| matches!(r, Row::Gap { .. })).collect::<Vec<_>>(), vec![false, false, true]);
    assert_eq!(page.rows[2], Row::Gap { from: 45, to: 49 });
    assert_eq!(offsets(&page), vec![43, 44, 45, 50, 51]);
    // starting inside the gap: leading gap from the requested offset
    let page = read(&s, "inventory", 0, 47, 2, "").unwrap();
    assert_eq!(page.rows[0], Row::Gap { from: 47, to: 49 });
    assert_eq!(offsets(&page), vec![47, 50, 51]);
}

/// Touches the real OS keychain; run with `cargo test -- --ignored`.
#[test]
#[ignore]
fn real_keychain_round_trip() {
    let k = store::Keychain;
    let id = format!("test-{}", std::process::id());
    assert_eq!(k.get(&id).unwrap(), None);
    k.set(&id, "pw").unwrap();
    assert_eq!(k.get(&id).unwrap().as_deref(), Some("pw"));
    k.delete(&id).unwrap();
    k.delete(&id).unwrap();
    assert_eq!(k.get(&id).unwrap(), None);
}

#[test]
fn clear_passwords_removes_every_saved_password_but_keeps_clusters() {
    let dir = tmp("clear");
    let keys = MemSecrets::default();
    let a = store::save(&dir, &keys, sasl_cluster(), Some("pw-a")).unwrap();
    let b = store::save(&dir, &keys, cluster("dev"), None).unwrap();
    assert_eq!(store::clear_passwords(&dir, &keys).unwrap(), 1, "only clusters with a stored password count");
    assert_eq!(keys.get(&a.id).unwrap(), None);
    assert_eq!(store::list(&dir).unwrap().len(), 2);
    assert_eq!(keys.get(&b.id).unwrap(), None);
}

#[test]
fn produce_needs_a_connection_and_caps_payload() {
    let s = Shared::default();
    let dir = tmp("produce");
    store::set_allow_writes(&dir, true).unwrap();
    assert_eq!(produce(&dir, &s, "orders", None, None, &[], "x").unwrap_err(), "not connected");
    connect_demo(&s).unwrap();
    let p = produce(&dir, &s, "orders", Some(0), Some("k"), &[], "{\"a\":1}").unwrap();
    assert_eq!(p.partition, 0);
    assert!(produce(&dir, &s, "orders", Some(0), None, &[], &"x".repeat(1_000_001)).is_err());
    assert!(produce(&dir, &s, "nope", None, None, &[], "x").is_err());
}

#[test]
fn cluster_topics_filters_in_the_backend() {
    let s = Shared::default();
    let f = TopicFilter::default();
    assert_eq!(cluster_topics(&s, &f).unwrap_err(), "not connected");
    connect_demo(&s).unwrap();
    let all = cluster_topics(&s, &f).unwrap();
    assert!(all.len() > 1);
    let by_name = cluster_topics(&s, &TopicFilter { query: "ORDERS".into(), ..f.clone() }).unwrap();
    assert!(!by_name.is_empty() && by_name.iter().all(|t| t.name.contains("orders")));
    let urp = cluster_topics(&s, &TopicFilter { only_urp: true, ..f.clone() }).unwrap();
    assert!(!urp.is_empty() && urp.iter().all(|t| t.partitions.iter().all(|p| p.under_replicated)));
    let b1 = cluster_topics(&s, &TopicFilter { broker: Some(1), ..f.clone() }).unwrap();
    assert!(b1.iter().all(|t| t.partitions.iter().all(|p| p.leader == 1)));
    let n = |v: &[kafka_visualizer::Topic]| v.iter().map(|t| t.partitions.len()).sum::<usize>();
    assert!(n(&b1) > 0 && n(&b1) < n(&all)); // a broker filter must actually narrow the table
    let none = cluster_topics(&s, &TopicFilter { broker: Some(999), ..f }).unwrap();
    assert!(none.is_empty());
}

#[test]
fn read_filters_messages_by_key_or_value_in_the_backend() {
    let s = Shared::default();
    connect_demo(&s).unwrap();
    let all = read(&s, "orders", 0, 1000, 50, "").unwrap();
    assert!(all.rows.len() > 1);
    let first = match &all.rows[0] { kafka_visualizer::Row::Message(m) => m.clone(), _ => panic!("expected a message") };
    let q = first.value.chars().take(6).collect::<String>().to_uppercase();
    let hit = read(&s, "orders", 0, 1000, 50, &format!("  {q} ")).unwrap();
    assert!(!hit.rows.is_empty() && hit.rows.len() <= all.rows.len());
    assert!(hit.rows.iter().all(|r| matches!(r, kafka_visualizer::Row::Message(m)
        if m.value.to_uppercase().contains(&q) || m.key.as_deref().unwrap_or("").to_uppercase().contains(&q))));
    assert!(read(&s, "orders", 0, 1000, 50, "zzz-no-such-text").unwrap().rows.is_empty());
}

#[test]
fn read_filters_messages_by_scoped_header_query() {
    let s = Shared::default();
    connect_demo(&s).unwrap();
    let rows = |q: &str| read(&s, "orders", 0, 1000, 50, q).unwrap().rows;
    let all = rows("");
    assert!(all.len() > 1);
    let has = |r: &kafka_visualizer::Row, name: &str, val: &str| matches!(r, kafka_visualizer::Row::Message(m)
        if m.headers.iter().any(|h| h.key.to_lowercase().contains(name) && h.value.to_lowercase().contains(val)));
    // name only, value only, and both (case-insensitive substrings)
    for (q, name, val) in [("h:TRACE", "trace", ""), ("  H:trace-id=TR-  ", "trace-id", "tr-"), ("h:=tr-", "", "tr-"), ("h:content=", "content", "")] {
        let hit = rows(q);
        assert!(!hit.is_empty(), "{q}");
        assert!(hit.iter().all(|r| has(r, name, val)), "{q}");
    }
    // name and value must belong to the same header
    assert!(rows("h:content-type=tr-").is_empty());
    assert!(rows("h:no-such-header").is_empty());
    // the scope hides key/value matches: demo keys/values never match a header name
    let first = match &all[0] { kafka_visualizer::Row::Message(m) => m.clone(), _ => panic!("expected a message") };
    assert!(rows(&format!("h:{}", first.value.chars().take(6).collect::<String>())).is_empty());
}

#[test]
fn search_snapshot_filters_topics_and_groups_in_the_backend() {
    let s = Shared::default();
    assert_eq!(search_snapshot(&s, "x", false).unwrap_err(), "not connected");
    connect_demo(&s).unwrap();
    let all = search_snapshot(&s, "  ", false).unwrap();
    let by_topic = search_snapshot(&s, "ORDERS", false).unwrap();
    assert!(by_topic.topics.iter().any(|t| t.name == "orders") && by_topic.topics.len() < all.topics.len());
    assert!(by_topic.groups.iter().all(|g| g.lag.contains_key("orders")));
    let by_group = search_snapshot(&s, "billing", false).unwrap();
    assert!(by_group.groups.iter().any(|g| g.id == "billing"));
    assert!(by_group.topics.iter().all(|t| by_group.groups.iter().any(|g| g.id == "billing" && g.lag.contains_key(&t.name))));
    assert!(search_snapshot(&s, "zzz", false).unwrap().topics.is_empty());
    assert!(search_snapshot(&s, "", true).unwrap().topics.iter().all(|t| !t.internal));
}

#[test]
fn read_with_key_as_threads_the_type_through_and_defaults_to_text() {
    let s = Shared::default();
    connect_demo(&s).unwrap();
    let keys = |p: kafka_visualizer::MessagePage| -> Vec<Option<String>> {
        p.rows.into_iter().filter_map(|r| if let kafka_visualizer::Row::Message(m) = r { Some(m.key) } else { None }).collect()
    };
    let plain = keys(read(&s, "orders", 0, 1000, 20, "").unwrap());
    assert!(!plain.is_empty());
    assert_eq!(keys(read_with(&s, "orders", 0, 1000, 20, "", KeyAs::Text).unwrap()), plain);
    // demo keys are 11-12 byte text, which fit no fixed-size type: every type falls back to the text key
    for k in [KeyAs::Int32, KeyAs::Int64, KeyAs::Uuid] {
        assert_eq!(keys(read_with(&s, "orders", 0, 1000, 20, "", k).unwrap()), plain);
    }
}

#[test]
fn delete_group_command_logic() {
    let s = Shared::default();
    let dir = tmp("delgroup");
    store::set_allow_writes(&dir, true).unwrap();
    assert_eq!(delete_group(&dir, &s, "demo", "billing").unwrap_err(), "not connected");
    connect_demo(&s).unwrap();
    assert!(delete_group(&dir, &s, "demo", "  ").is_err());
    delete_group(&dir, &s, "demo", "billing").unwrap();
    assert!(snapshot(&s, false).unwrap().groups.iter().all(|g| g.id != "billing"));
    assert!(delete_group(&dir, &s, "demo", "billing").is_err());
}

#[test]
fn delete_group_refuses_when_the_active_cluster_is_not_the_displayed_one() {
    let s = Shared::default();
    let dir = tmp("delother");
    store::set_allow_writes(&dir, true).unwrap();
    connect_demo(&s).unwrap();
    assert!(delete_group(&dir, &s, "staging", "billing").is_err());
    assert!(snapshot(&s, false).unwrap().groups.iter().any(|g| g.id == "billing"));
}

#[test]
fn allow_writes_defaults_off_and_persists() {
    let dir = tmp("allow");
    assert!(!store::allow_writes(&dir).unwrap());
    store::set_allow_writes(&dir, true).unwrap();
    assert!(store::allow_writes(&dir).unwrap());
    store::set_allow_writes(&dir, false).unwrap();
    assert!(!store::allow_writes(&dir).unwrap());
    // a settings file without the field still loads as off
    std::fs::write(dir.join("app.json"), "{}").unwrap();
    assert!(!store::allow_writes(&dir).unwrap());
}

#[test]
fn produce_and_delete_group_refuse_when_writes_off() {
    let s = Shared::default();
    connect_demo(&s).unwrap();
    let dir = tmp("refuse");
    let off = "writes are disabled: turn on Allow writes in Settings";
    assert_eq!(produce(&dir, &s, "orders", Some(0), None, &[], "x").unwrap_err(), off);
    assert_eq!(delete_group(&dir, &s, "demo", "billing").unwrap_err(), off);
    assert!(snapshot(&s, false).unwrap().groups.iter().any(|g| g.id == "billing"));
    store::set_allow_writes(&dir, true).unwrap();
    produce(&dir, &s, "orders", Some(0), None, &[], "x").unwrap();
    delete_group(&dir, &s, "demo", "billing").unwrap();
}

#[test]
fn seek_time_past_gives_offset_future_gives_none() {
    let s = Shared::default();
    connect_demo(&s).unwrap();
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64;
    // orders p0 low is 1000
    assert!(seek_time(&s, "orders", 0, now - 3_600_000).unwrap().unwrap() >= 1000);
    assert_eq!(seek_time(&s, "orders", 0, now + 3_600_000).unwrap(), None);
    assert!(seek_time(&s, "nope", 0, now).is_err());
}

#[test]
fn search_start_emits_events_and_finishes_cancel_unknown_is_noop() {
    let s = Shared::default();
    connect_demo(&s).unwrap();
    snapshot(&s, false).unwrap();
    let jobs = SearchState::default();
    jobs.cancel("unknown");
    let (tx, rx) = std::sync::mpsc::channel::<Envelope>();
    let tx = std::sync::Mutex::new(tx);
    let id = jobs.start(&s, "orders", 0, "", KeyAs::Text, None, std::sync::Arc::new(move |e| { let _ = tx.lock().unwrap().send(e); })).unwrap();
    let mut got = vec![];
    while let Ok(e) = rx.recv_timeout(std::time::Duration::from_secs(30)) {
        let done = matches!(e.event, SearchEvent::Done { .. });
        got.push(e);
        if done { break; }
    }
    assert!(got.iter().all(|e| e.job_id == id));
    assert!(matches!(got.last().unwrap().event, SearchEvent::Done { .. }));
    assert!(got.iter().any(|e| matches!(e.event, SearchEvent::Matches { .. })));
    // before connecting there is nothing to search
    assert!(jobs.start(&Shared::default(), "orders", 0, "", KeyAs::Text, None, std::sync::Arc::new(|_| {})).is_err());
}
