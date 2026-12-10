//! list_topics, describe_topic, topic_configs, topic_consumers.

use super::{arg_bool, arg_f64, arg_sort, arg_str, def, find_topic, group_link, hot_ratio, page, req_str, retained, topic_link, view};
use crate::chat::mcp::{ToolCtx, ToolDef, ToolError};
use crate::{filter_topics, ConfigOrigin, TopicFilter};
use serde_json::{json, Value};
use std::collections::HashSet;

pub fn register(v: &mut Vec<ToolDef>) {
    let topic = json!({ "type": "object", "properties": { "topic": { "type": "string" } }, "required": ["topic"] });
    let paging = json!({ "limit": { "type": "integer", "minimum": 1, "maximum": 100 }, "offset": { "type": "integer", "minimum": 0 } });
    let mut list = json!({ "name": { "type": "string", "description": "case-insensitive name substring" }, "includeInternal": { "type": "boolean" },
        "underReplicated": { "type": "boolean", "description": "only topics with an under-replicated partition" }, "minRate": { "type": "number", "description": "minimum messages per second" },
        "sort": { "type": "string", "enum": ["rate", "size", "partitions", "name"] } });
    list.as_object_mut().into_iter().for_each(|m| m.extend(paging.as_object().cloned().unwrap_or_default()));
    v.push(def("list_topics", "Topics with partitions, replication factor, retained message count (size), write rate and under-replicated flag. Filter and sort in the tool. Paged.", json!({ "type": "object", "properties": list }), list_topics));
    v.push(def("describe_topic", "One topic: per-partition offsets, leader, replicas, ISR, rate and retained messages, plus leader skew and hot-partition ratio.", topic.clone(), describe_topic));
    v.push(def("topic_configs", "Topic configs, non-default first. Sensitive values are never returned. One broker round trip.", topic.clone(), topic_configs));
    v.push(def("topic_consumers", "Consumer groups that have committed offsets on a topic, with state and lag. Paged.", json!({ "type": "object", "properties": { "topic": { "type": "string" }, "limit": { "type": "integer", "minimum": 1, "maximum": 100 }, "offset": { "type": "integer", "minimum": 0 } }, "required": ["topic"] }), topic_consumers));
}

fn list_topics(ctx: &ToolCtx, args: Value) -> Result<Value, ToolError> {
    // Step 1: read the snapshot and inputs
    let v = view(ctx)?;
    let sort = arg_sort(&args, &["rate", "size", "partitions", "name"])?;
    let (internal, urp, min_rate) = (arg_bool(&args, "includeInternal")?, arg_bool(&args, "underReplicated")?, arg_f64(&args, "minRate")?.unwrap_or(0.0));
    // Step 2: reuse the Cluster-screen filter for name and under-replicated; keep whole topics
    let f = TopicFilter { query: arg_str(&args, "name")?.unwrap_or_default(), only_urp: urp, broker: None };
    let keep: HashSet<String> = filter_topics(v.snap.topics.clone(), &f).into_iter().map(|t| t.name).collect();
    let mut rows: Vec<_> = v.snap.topics.iter().filter(|t| keep.contains(&t.name) && (internal || !t.internal) && t.rate >= min_rate).collect();
    // Step 3: sort in Rust, name breaks ties
    let size = |t: &crate::Topic| t.partitions.iter().map(retained).sum::<i64>();
    rows.sort_by(|a, b| {
        let o = match sort {
            "size" => size(b).cmp(&size(a)),
            "partitions" => b.partitions.len().cmp(&a.partitions.len()),
            "rate" => b.rate.total_cmp(&a.rate),
            _ => std::cmp::Ordering::Equal,
        };
        o.then(a.name.cmp(&b.name))
    });
    // Step 4: shape and page; replication factor comes from the first partition
    let items = rows
        .iter()
        .map(|t| json!({ "name": t.name, "partitions": t.partitions.len(), "replicationFactor": t.partitions.first().map_or(0, |p| p.replicas.len()),
            "size": size(t), "rate": t.rate, "underReplicated": t.partitions.iter().any(|p| p.under_replicated), "link": topic_link(&t.name) }))
        .collect();
    page(items, &args, &v.as_of)
}

fn describe_topic(ctx: &ToolCtx, args: Value) -> Result<Value, ToolError> {
    // Step 1: find the topic or suggest names
    let v = view(ctx)?;
    let t = find_topic(&v.snap, &req_str(&args, "topic")?)?;
    // Step 2: leader skew = most leaders on one broker over the mean across brokers
    let leaders = |id: i32| t.partitions.iter().filter(|p| p.leader == id).count() as f64;
    let n = v.snap.broker_list.len().max(1) as f64;
    let mean = t.partitions.len() as f64 / n;
    let skew = if mean > 0.0 { v.snap.broker_list.iter().map(|b| leaders(b.id)).fold(0.0, f64::max) / mean } else { 0.0 };
    // Step 3: build answer
    let parts: Vec<Value> = t
        .partitions
        .iter()
        .map(|p| json!({ "id": p.id, "low": p.low, "high": p.high, "leader": p.leader, "replicas": p.replicas, "isr": p.isr, "rate": p.rate, "retained": retained(p) }))
        .collect();
    Ok(json!({ "name": t.name, "link": topic_link(&t.name), "partitions": parts, "leaderSkew": skew, "hotPartitionRatio": hot_ratio(t), "asOf": v.as_of }))
}

fn topic_configs(ctx: &ToolCtx, args: Value) -> Result<Value, ToolError> {
    // Step 1: check the topic in the snapshot, for suggestions
    let name = req_str(&args, "topic")?;
    let v = view(ctx)?;
    find_topic(&v.snap, &name)?;
    // Step 2: ask the broker (the one round trip); the reader already drops sensitive values, drop them again to be safe
    let raw = ctx.reader()?.topic_configs(&name).map_err(|e| ToolError::new("reader_error", format!("{e:#}")))?;
    let mut entries: Vec<(bool, Value)> = raw
        .into_iter()
        .filter(|c| !c.sensitive)
        .filter_map(|c| {
            let default = c.source != ConfigOrigin::Topic;
            c.value.map(|val| (default, json!({ "name": c.name, "value": val, "isDefault": default })))
        })
        .collect();
    // Step 3: non-default first (stable, so name order stays inside each group)
    entries.sort_by_key(|e| e.0);
    Ok(json!({ "topic": name, "entries": entries.into_iter().map(|e| e.1).collect::<Vec<_>>() }))
}

fn topic_consumers(ctx: &ToolCtx, args: Value) -> Result<Value, ToolError> {
    // Step 1: find the topic
    let v = view(ctx)?;
    let t = find_topic(&v.snap, &req_str(&args, "topic")?)?;
    // Step 2: groups with lag on it, biggest lag first
    let mut rows: Vec<_> = v.snap.groups.iter().filter_map(|g| g.lag.get(&t.name).map(|l| (*l, g))).collect();
    rows.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.id.cmp(&b.1.id)));
    let items = rows.iter().map(|(l, g)| json!({ "group": g.id, "state": g.state, "lag": l, "link": group_link(&g.id) })).collect();
    page(items, &args, &v.as_of)
}
