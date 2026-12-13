//! list_groups, describe_group, group_lag, find_members, lag_trend.

use super::{arg_sort, arg_str, arg_usize, def, find_group, find_topic, group_link, iso, page, req_str, samples, view};
use crate::chat::history::slope_per_min;
use crate::chat::mcp::{ToolCtx, ToolDef, ToolError};
use serde_json::{json, Value};

pub fn register(v: &mut Vec<ToolDef>) {
    let group = |extra: Value| {
        let mut p = json!({ "group": { "type": "string" } });
        p.as_object_mut().into_iter().for_each(|m| m.extend(extra.as_object().cloned().unwrap_or_default()));
        json!({ "type": "object", "properties": p, "required": ["group"] })
    };
    let paging = json!({ "limit": { "type": "integer", "minimum": 1, "maximum": 100 }, "offset": { "type": "integer", "minimum": 0 } });
    let mut list = json!({ "state": { "type": "string", "description": "e.g. Stable, Empty, Dead" }, "name": { "type": "string", "description": "case-insensitive substring" },
        "sort": { "type": "string", "enum": ["lag", "name", "members"] } });
    list.as_object_mut().into_iter().for_each(|m| m.extend(paging.as_object().cloned().unwrap_or_default()));
    v.push(def("list_groups", "Consumer groups with state, member count and total lag. Filter by state or name, sort by lag, name or members. Paged.", json!({ "type": "object", "properties": list }), list_groups));
    v.push(def("describe_group", "One group: assignor, members and their partitions, per-partition committed/end/lag, and an estimated time to drain the lag.", group(json!({})), describe_group));
    v.push(def("group_lag", "Lag of one group by topic and its worst partitions.", group(json!({ "top": { "type": "integer", "minimum": 1, "maximum": 100, "description": "worst partitions, default 10" } })), group_lag));
    v.push(def(
        "find_members",
        "Find group members by client id and/or host (case-insensitive substring); at least one is required. Paged.",
        json!({ "type": "object", "properties": { "clientId": { "type": "string" }, "host": { "type": "string" }, "limit": { "type": "integer", "minimum": 1, "maximum": 100 }, "offset": { "type": "integer", "minimum": 0 } } }),
        find_members,
    ));
    v.push(def(
        "lag_trend",
        "Lag samples since the connection opened (about every poll) for a group, optionally one topic or partition, with a slope in messages per minute (negative = draining).",
        group(json!({ "topic": { "type": "string" }, "partition": { "type": "integer", "minimum": 0 } })),
        lag_trend,
    ));
}

fn total(g: &crate::Group) -> i64 {
    g.lag.values().sum()
}

fn list_groups(ctx: &ToolCtx, args: Value) -> Result<Value, ToolError> {
    // Step 1: read the snapshot and inputs
    let v = view(ctx)?;
    let sort = arg_sort(&args, &["lag", "name", "members"])?;
    let state = arg_str(&args, "state")?.map(|s| s.to_lowercase());
    let name = arg_str(&args, "name")?.map(|s| s.to_lowercase());
    // Step 2: filter
    let mut rows: Vec<_> = v
        .snap
        .groups
        .iter()
        .filter(|g| state.as_ref().is_none_or(|s| g.state.to_lowercase() == *s) && name.as_ref().is_none_or(|n| g.id.to_lowercase().contains(n)))
        .collect();
    // Step 3: sort in Rust, id breaks ties
    rows.sort_by(|a, b| {
        let o = match sort {
            "lag" => total(b).cmp(&total(a)),
            "members" => b.members.cmp(&a.members),
            _ => std::cmp::Ordering::Equal,
        };
        o.then(a.id.cmp(&b.id))
    });
    let items = rows.iter().map(|g| json!({ "id": g.id, "state": g.state, "members": g.members, "lag": total(g), "link": group_link(&g.id) })).collect();
    page(items, &args, &v.as_of)
}

/// "unknown" without history; "not draining" when the lag is flat or growing; else the time to reach 0 at the observed rate.
fn drain_estimate(lag: i64, points: &[(i64, i64)]) -> String {
    if lag == 0 {
        return "no lag".into();
    }
    match slope_per_min(points) {
        None => "unknown".into(),
        Some(s) if s >= 0.0 => "not draining".into(),
        Some(s) => {
            let mins = lag as f64 / -s;
            if mins < 1.0 { "under 1 minute".into() } else if mins < 120.0 { format!("about {} minutes", mins.round()) } else { format!("about {:.1} hours", mins / 60.0) }
        }
    }
}

fn describe_group(ctx: &ToolCtx, args: Value) -> Result<Value, ToolError> {
    // Step 1: find the group or suggest ids
    let v = view(ctx)?;
    let g = find_group(&v.snap, &req_str(&args, "group")?)?;
    // Step 2: end offsets come from the topics of the same snapshot
    let end = |t: &str, p: i32| v.snap.topics.iter().find(|x| x.name == t).and_then(|x| x.partitions.iter().find(|y| y.id == p)).map(|y| y.high);
    // Step 3: drain estimate from the lag history
    let points: Vec<(i64, i64)> = samples(ctx, &g.id).iter().map(|s| (s.at_ms, s.lag)).collect();
    Ok(json!({
        "id": g.id, "link": group_link(&g.id), "state": g.state, "assignor": g.assignor,
        "members": g.member_list.iter().map(|m| json!({ "clientId": m.client_id, "host": m.host,
            "partitions": m.assignment.iter().map(|p| json!({ "topic": p.topic, "partition": p.partition })).collect::<Vec<_>>() })).collect::<Vec<_>>(),
        "partitions": g.partitions.iter().map(|p| json!({ "topic": p.topic, "partition": p.partition, "committed": p.committed, "end": end(&p.topic, p.partition), "lag": p.lag })).collect::<Vec<_>>(),
        "drainEstimate": drain_estimate(total(g), &points),
        "asOf": v.as_of,
    }))
}

fn group_lag(ctx: &ToolCtx, args: Value) -> Result<Value, ToolError> {
    // Step 1: find the group
    let v = view(ctx)?;
    let g = find_group(&v.snap, &req_str(&args, "group")?)?;
    let top = arg_usize(&args, "top")?.unwrap_or(10).clamp(1, super::MAX_LIMIT);
    // Step 2: lag by topic, biggest first
    let mut by_topic: Vec<_> = g.lag.iter().collect();
    by_topic.sort_by(|a, b| b.1.cmp(a.1).then(a.0.cmp(b.0)));
    // Step 3: worst partitions
    let mut parts: Vec<_> = g.partitions.iter().collect();
    parts.sort_by(|a, b| b.lag.cmp(&a.lag).then(a.topic.cmp(&b.topic)).then(a.partition.cmp(&b.partition)));
    Ok(json!({
        "group": g.id,
        "lagByTopic": by_topic.iter().map(|(t, l)| json!({ "topic": t, "lag": l })).collect::<Vec<_>>(),
        "topPartitions": parts.iter().take(top).map(|p| json!({ "topic": p.topic, "partition": p.partition, "lag": p.lag })).collect::<Vec<_>>(),
        "asOf": v.as_of,
    }))
}

fn find_members(ctx: &ToolCtx, args: Value) -> Result<Value, ToolError> {
    // Step 1: one filter is required
    let (client, host) = (arg_str(&args, "clientId")?.map(|s| s.to_lowercase()), arg_str(&args, "host")?.map(|s| s.to_lowercase()));
    if client.is_none() && host.is_none() {
        return Err(ToolError::new("invalid_input", "give clientId or host"));
    }
    // Step 2: scan members of every group
    let v = view(ctx)?;
    let has = |x: &str, q: &Option<String>| q.as_ref().is_none_or(|q| x.to_lowercase().contains(q));
    let mut items = vec![];
    for g in &v.snap.groups {
        for m in g.member_list.iter().filter(|m| has(&m.client_id, &client) && has(&m.host, &host)) {
            items.push(json!({ "group": g.id, "clientId": m.client_id, "host": m.host,
                "partitions": m.assignment.iter().map(|p| json!({ "topic": p.topic, "partition": p.partition })).collect::<Vec<_>>(), "link": group_link(&g.id) }));
        }
    }
    page(items, &args, &v.as_of)
}

fn lag_trend(ctx: &ToolCtx, args: Value) -> Result<Value, ToolError> {
    // Step 1: validate group, topic and partition against the snapshot
    let v = view(ctx)?;
    let g = find_group(&v.snap, &req_str(&args, "group")?)?;
    let topic = arg_str(&args, "topic")?;
    let partition = arg_usize(&args, "partition")?;
    if let Some(t) = &topic {
        find_topic(&v.snap, t)?;
    } else if partition.is_some() {
        return Err(ToolError::new("invalid_input", "partition needs topic"));
    }
    // Step 2: pick the lag of each sample: whole group, one topic, or one partition
    let points: Vec<(i64, i64)> = samples(ctx, &g.id)
        .iter()
        .map(|s| {
            let lag = s.parts.iter().filter(|p| topic.as_ref().is_none_or(|t| p.0 == *t) && partition.is_none_or(|n| p.1 as i64 == n as i64)).map(|p| p.2).sum();
            (s.at_ms, if topic.is_none() { s.lag } else { lag })
        })
        .collect();
    // Step 3: a slope needs two samples
    let mut out = json!({
        "samples": points.iter().map(|(at, lag)| json!({ "at": iso(*at), "lag": lag })).collect::<Vec<_>>(),
        "slopePerMin": slope_per_min(&points),
        "asOf": v.as_of,
    });
    if points.len() < 2 {
        out["note"] = json!("no history yet");
    }
    Ok(out)
}
