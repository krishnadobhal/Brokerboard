//! Metadata tools against the demo cluster (FakeReader): shapes, paging, unknown names, sensitive configs, history.
use kafka_visualizer::chat::mcp::{self, ToolCtx, ToolError};
use kafka_visualizer::{connect_demo, snapshot, Shared};
use serde_json::{json, Value};
use std::sync::Arc;

fn ctx() -> ToolCtx {
    let shared = Shared::default();
    let cluster = connect_demo(&shared).unwrap().cluster;
    ToolCtx { shared, cluster, payloads: Default::default(), offset_at_time: true, armed: std::sync::Arc::new(true.into()) }
}

fn call(c: &ToolCtx, name: &str, args: Value) -> Result<Value, ToolError> {
    let reg = mcp::registry();
    let d = reg.iter().find(|d| d.name == name).unwrap_or_else(|| panic!("no tool {name}"));
    (d.run)(c, args)
}

fn ok(c: &ToolCtx, name: &str, args: Value) -> Value {
    call(c, name, args).unwrap_or_else(|e| panic!("{name}: {}", e.message))
}

const TOOLS: &[&str] = &[
    "cluster_overview", "list_brokers", "find_problems", "list_topics", "describe_topic", "topic_configs", "topic_consumers", "list_groups",
    "describe_group", "group_lag", "find_members", "lag_trend",
];

#[test]
fn registry_has_the_metadata_tools_all_allowed_and_described() {
    let reg = mcp::registry();
    for t in TOOLS {
        let d = reg.iter().find(|d| d.name == *t).unwrap_or_else(|| panic!("{t} missing"));
        assert!(mcp::ALLOWED.contains(&d.name));
        assert!(!d.description.is_empty() && d.input_schema["type"] == "object");
    }
    assert!(reg.iter().any(|d| d.name == "ping"));
}

#[test]
fn overview_counts_the_demo_cluster() {
    let o = ok(&ctx(), "cluster_overview", json!({}));
    assert_eq!(o["topics"], 5);
    assert_eq!(o["groups"], 4);
    assert!(o["underReplicated"].as_u64().unwrap() >= 1);
    assert_eq!(o["groupsByState"]["Stable"], 3);
    assert_eq!(o["topLagging"][0]["group"], "fraud-replay");
    assert_eq!(o["topLagging"][0]["link"], "brokerboard://group/fraud-replay");
    assert!(o["asOf"].as_str().unwrap().ends_with('Z'));
}

#[test]
fn list_topics_pages_with_total_and_truncated() {
    let c = ctx();
    let p = ok(&c, "list_topics", json!({ "limit": 2, "includeInternal": true, "sort": "name" }));
    assert_eq!(p["total"], 5);
    assert_eq!(p["truncated"], true);
    assert_eq!(p["items"].as_array().unwrap().len(), 2);
    let all = ok(&c, "list_topics", json!({}));
    assert_eq!(all["total"], 4); // internal hidden by default
    assert_eq!(all["truncated"], false);
    let last = ok(&c, "list_topics", json!({ "limit": 3, "offset": 2 }));
    assert_eq!((last["items"].as_array().unwrap().len(), last["truncated"].clone()), (2, json!(false)));
    // limit is capped at 100, 0 and junk are refused
    assert_eq!(call(&c, "list_topics", json!({ "limit": 0 })).unwrap_err().code, "invalid_input");
    assert_eq!(call(&c, "list_topics", json!({ "sort": "bogus" })).unwrap_err().code, "invalid_input");
    assert_eq!(ok(&c, "list_topics", json!({ "limit": 1000 }))["items"].as_array().unwrap().len(), 4);
}

#[test]
fn list_topics_filters_and_links() {
    let c = ctx();
    let p = ok(&c, "list_topics", json!({ "name": "ORD" }));
    assert_eq!(p["items"][0]["name"], "orders");
    assert_eq!(p["items"][0]["link"], "brokerboard://topic/orders");
    assert_eq!(p["items"][0]["partitions"], 3);
    assert_eq!(ok(&c, "list_topics", json!({ "underReplicated": true }))["items"].as_array().unwrap().len(), 2);
}

#[test]
fn unknown_topic_and_group_suggest_close_names() {
    let c = ctx();
    for (tool, key, bad, want, code) in [("describe_topic", "topic", "order", "orders", "unknown_topic"), ("describe_group", "group", "billin", "billing", "unknown_group")] {
        let e = call(&c, tool, json!({ key: bad })).unwrap_err();
        assert_eq!(e.code, code);
        assert!(e.suggestions.contains(&want.to_string()), "{:?}", e.suggestions);
    }
    assert_eq!(call(&c, "topic_consumers", json!({ "topic": "nope" })).unwrap_err().code, "unknown_topic");
    assert_eq!(call(&c, "topic_configs", json!({ "topic": "ordres" })).unwrap_err().suggestions, vec!["orders".to_string()]);
    assert_eq!(call(&c, "describe_topic", json!({})).unwrap_err().code, "invalid_input");
}

#[test]
fn describe_topic_and_consumers() {
    let c = ctx();
    let d = ok(&c, "describe_topic", json!({ "topic": "orders" }));
    assert_eq!(d["partitions"].as_array().unwrap().len(), 3);
    assert_eq!(d["partitions"][0]["retained"].as_i64().unwrap(), d["partitions"][0]["high"].as_i64().unwrap() - 1000);
    let g = ok(&c, "topic_consumers", json!({ "topic": "orders" }));
    assert_eq!(g["items"][0]["group"], "analytics");
    assert_eq!(g["total"], 3);
}

#[test]
fn topic_configs_lists_overrides_first_and_never_sensitive() {
    let c = ctx();
    let r = ok(&c, "topic_configs", json!({ "topic": "orders" }));
    let e = r["entries"].as_array().unwrap();
    assert_eq!(e[0]["isDefault"], false);
    let first_default = e.iter().position(|x| x["isDefault"] == true).unwrap();
    assert!(e[first_default..].iter().all(|x| x["isDefault"] == true), "non-default entries must come first");
    assert!(e.iter().any(|x| x["name"] == "retention.ms" && x["value"] == "259200000"));
    assert!(!r.to_string().contains("password"));
}

#[test]
fn groups_list_describe_lag_members() {
    let c = ctx();
    let l = ok(&c, "list_groups", json!({ "sort": "lag" }));
    assert_eq!(l["items"][0]["id"], "fraud-replay");
    assert_eq!(ok(&c, "list_groups", json!({ "state": "empty" }))["items"][0]["id"], "fraud-replay");
    let d = ok(&c, "describe_group", json!({ "group": "billing" }));
    assert_eq!(d["members"].as_array().unwrap().len(), 2);
    assert_eq!(d["partitions"].as_array().unwrap().len(), 3);
    assert!(d["partitions"][0]["end"].is_i64());
    assert_eq!(d["drainEstimate"], "unknown"); // one poll only
    let lag = ok(&c, "group_lag", json!({ "group": "analytics", "top": 2 }));
    assert_eq!(lag["lagByTopic"][0]["topic"], "orders");
    assert_eq!(lag["topPartitions"].as_array().unwrap().len(), 2);
    let m = ok(&c, "find_members", json!({ "clientId": "shipping-client" }));
    assert_eq!(m["total"], 3);
    assert_eq!(call(&c, "find_members", json!({})).unwrap_err().code, "invalid_input");
}

#[test]
fn lag_trend_says_no_history_yet_then_gives_a_slope() {
    let c = ctx();
    let t = ok(&c, "lag_trend", json!({ "group": "billing" }));
    assert_eq!(t["note"], "no history yet");
    assert!(t["slopePerMin"].is_null());
    // two more polls give samples and a slope
    std::thread::sleep(std::time::Duration::from_millis(30));
    snapshot(&c.shared, false).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(30));
    snapshot(&c.shared, false).unwrap();
    let t = ok(&c, "lag_trend", json!({ "group": "billing" }));
    assert!(t["samples"].as_array().unwrap().len() >= 2);
    assert!(t.get("note").is_none());
    assert!(t["slopePerMin"].is_number());
    let one = ok(&c, "lag_trend", json!({ "group": "billing", "topic": "orders", "partition": 0 }));
    assert!(one["samples"][0]["lag"].is_number());
    assert_eq!(call(&c, "lag_trend", json!({ "group": "billing", "partition": 0 })).unwrap_err().code, "invalid_input");
    assert_eq!(call(&c, "lag_trend", json!({ "group": "zzz" })).unwrap_err().code, "unknown_group");
}

#[test]
fn history_is_cleared_on_a_new_connection() {
    let c = ctx();
    snapshot(&c.shared, false).unwrap();
    assert!(ok(&c, "lag_trend", json!({ "group": "billing" }))["samples"].as_array().unwrap().len() >= 2);
    connect_demo(&c.shared).unwrap();
    assert_eq!(ok(&c, "lag_trend", json!({ "group": "billing" }))["note"], "no history yet");
}

#[test]
fn find_problems_finds_demo_issues_and_pages() {
    let c = ctx();
    let p = ok(&c, "find_problems", json!({ "limit": 100 }));
    let kinds: Vec<&str> = p["items"].as_array().unwrap().iter().map(|i| i["kind"].as_str().unwrap()).collect();
    for k in ["under_replicated", "no_consumers", "group_empty_with_lag", "rates_unknown"] {
        assert!(kinds.contains(&k), "{k} missing in {kinds:?}");
    }
    let total = p["total"].as_u64().unwrap();
    let one = ok(&c, "find_problems", json!({ "limit": 1 }));
    assert_eq!(one["total"].as_u64().unwrap(), total);
    assert_eq!(one["truncated"], total > 1);
    let next = ok(&c, "find_problems", json!({ "limit": 1, "offset": 1 }));
    assert_ne!(one["items"][0], next["items"][0]);
    // after a second poll the rate checks run, so the placeholder goes away
    snapshot(&c.shared, false).unwrap();
    let p2 = ok(&c, "find_problems", json!({ "limit": 100 }));
    assert!(!p2["items"].as_array().unwrap().iter().any(|i| i["kind"] == "rates_unknown"));
}

#[test]
fn brokers_report_leaders_and_urp() {
    let b = ok(&ctx(), "list_brokers", json!({}));
    assert_eq!(b["total"], 3);
    assert!(b["items"].as_array().unwrap().iter().map(|i| i["leaders"].as_u64().unwrap()).sum::<u64>() > 0);
}

#[test]
fn a_changed_cluster_is_refused() {
    let c = ctx();
    let other = ToolCtx { shared: c.shared.clone(), cluster: "other".into(), payloads: Arc::default(), offset_at_time: true, armed: std::sync::Arc::new(true.into()) };
    assert_eq!(call(&other, "cluster_overview", json!({})).unwrap_err().code, "reader_error");
}
