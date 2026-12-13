//! cluster_overview, list_brokers, find_problems.

use super::{def, group_link, hot_ratio, page, retained, topic_link, view};
use crate::chat::mcp::{ToolCtx, ToolDef, ToolError};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};

// find_problems thresholds: fixed, not configurable.
/// ponytail: a partition is hot above 3x the topic's mean rate; make it a setting if people tune it.
const HOT_RATIO: f64 = 3.0;
/// ponytail: ignore hot partitions on topics under 1 msg/s, where a ratio means nothing; scale by partition count if it hides real cases.
const HOT_MIN_TOPIC_RATE: f64 = 1.0;
/// ponytail: idle = measured rate exactly 0 over the last poll gap only; use a longer window from chat/history.rs if it flaps.
const IDLE_RATE: f64 = 0.0;
/// ponytail: lag above 0 counts for dead/empty groups; add a floor if tiny lags are noisy.
const DEAD_LAG_MIN: i64 = 1;

pub fn register(v: &mut Vec<ToolDef>) {
    let none = json!({ "type": "object", "properties": {} });
    v.push(def("cluster_overview", "Cluster summary: topic, partition, group counts, under-replicated partitions, groups by state, total lag and the 5 most lagging groups.", none.clone(), overview));
    v.push(def("list_brokers", "Brokers with how many partitions they lead and replicate, and how many of their replicas are out of sync.", none, brokers));
    v.push(def(
        "find_problems",
        "Likely problems: under-replicated or leaderless partitions, empty or idle topics, topics nobody consumes, hot partitions, dead or empty groups with lag. Paged.",
        json!({ "type": "object", "properties": { "limit": { "type": "integer", "minimum": 1, "maximum": 100 }, "offset": { "type": "integer", "minimum": 0 } } }),
        problems,
    ));
}

fn overview(ctx: &ToolCtx, _: Value) -> Result<Value, ToolError> {
    // Step 1: read the snapshot
    let v = view(ctx)?;
    let s = &v.snap;
    // Step 2: count states and lag
    let mut by_state: BTreeMap<&str, usize> = BTreeMap::new();
    for g in &s.groups {
        *by_state.entry(g.state.as_str()).or_default() += 1;
    }
    let lag = |g: &crate::Group| g.lag.values().sum::<i64>();
    let mut top: Vec<_> = s.groups.iter().map(|g| (lag(g), g)).collect();
    top.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.id.cmp(&b.1.id)));
    // Step 3: build answer
    Ok(json!({
        "topics": s.topics.len(),
        "partitions": s.topics.iter().map(|t| t.partitions.len()).sum::<usize>(),
        "groups": s.groups.len(),
        "underReplicated": s.topics.iter().flat_map(|t| &t.partitions).filter(|p| p.under_replicated).count(),
        "groupsByState": by_state,
        "totalLag": top.iter().map(|x| x.0).sum::<i64>(),
        "topLagging": top.iter().take(5).filter(|x| x.0 > 0).map(|(l, g)| json!({ "group": g.id, "lag": l, "link": group_link(&g.id) })).collect::<Vec<_>>(),
        "asOf": v.as_of,
    }))
}

fn brokers(ctx: &ToolCtx, args: Value) -> Result<Value, ToolError> {
    let v = view(ctx)?;
    let parts: Vec<_> = v.snap.topics.iter().flat_map(|t| &t.partitions).collect();
    // Step 1: one row per broker; a replica missing from the ISR counts as under-replicated on that broker
    let mut items: Vec<Value> = v
        .snap
        .broker_list
        .iter()
        .map(|b| {
            json!({
                "id": b.id,
                "host": format!("{}:{}", b.host, b.port),
                "leaders": parts.iter().filter(|p| p.leader == b.id).count(),
                "replicas": parts.iter().filter(|p| p.replicas.contains(&b.id)).count(),
                "underReplicated": parts.iter().filter(|p| p.replicas.contains(&b.id) && !p.isr.contains(&b.id)).count(),
            })
        })
        .collect();
    // Step 2: sort by id, page
    items.sort_by_key(|i| i["id"].as_i64());
    page(items, &args, &v.as_of)
}

fn problems(ctx: &ToolCtx, args: Value) -> Result<Value, ToolError> {
    // Step 1: read the snapshot
    let v = view(ctx)?;
    let s = &v.snap;
    let mut out: Vec<Value> = vec![];
    let mut add = |kind: &str, subject: String, detail: String, link: String| out.push(json!({ "kind": kind, "subject": subject, "detail": detail, "link": link }));
    let consumed: HashSet<&str> = s.groups.iter().flat_map(|g| g.lag.keys().map(String::as_str)).collect();
    // Step 2: partition-level problems, every topic
    for t in &s.topics {
        for p in t.partitions.iter().filter(|p| p.under_replicated) {
            add("under_replicated", format!("{}/{}", t.name, p.id), format!("{} of {} replicas in sync", p.isr.len(), p.replicas.len()), topic_link(&t.name));
        }
    }
    for t in &s.topics {
        for p in t.partitions.iter().filter(|p| p.leader < 0) {
            add("leaderless", format!("{}/{}", t.name, p.id), "no leader".into(), topic_link(&t.name));
        }
    }
    // Step 3: topic-level problems, user topics only; rates need two polls
    if v.polls < 2 {
        add("rates_unknown", "cluster".into(), "idle and hot-partition checks need a second poll; not checked yet".into(), String::new());
    }
    for t in s.topics.iter().filter(|t| !t.internal) {
        let held: i64 = t.partitions.iter().map(retained).sum();
        if held == 0 {
            add("empty_topic", t.name.clone(), "holds no messages".into(), topic_link(&t.name));
        } else if v.polls >= 2 && t.rate <= IDLE_RATE {
            add("idle_topic", t.name.clone(), format!("no new messages in the last poll, {held} retained"), topic_link(&t.name));
        }
        if !consumed.contains(t.name.as_str()) {
            add("no_consumers", t.name.clone(), "no consumer group has committed offsets here".into(), topic_link(&t.name));
        }
        if v.polls >= 2 && t.rate >= HOT_MIN_TOPIC_RATE && hot_ratio(t) > HOT_RATIO {
            add("hot_partition", t.name.clone(), format!("busiest partition takes {:.1}x the mean rate", hot_ratio(t)), topic_link(&t.name));
        }
    }
    // Step 4: groups that are dead or empty but still behind
    for (state, kind) in [("Dead", "group_dead_with_lag"), ("Empty", "group_empty_with_lag")] {
        for g in s.groups.iter().filter(|g| g.state == state) {
            let lag: i64 = g.lag.values().sum();
            if lag >= DEAD_LAG_MIN {
                add(kind, g.id.clone(), format!("state {state}, lag {lag}"), group_link(&g.id));
            }
        }
    }
    // Step 5: page
    page(out, &args, &v.as_of)
}
