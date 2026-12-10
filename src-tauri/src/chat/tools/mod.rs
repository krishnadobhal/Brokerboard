//! Read-only metadata tools (contract section 6). They read the last polled snapshot: no broker round trip,
//! except `topic_configs`. Shared helpers live here; each file registers its own tools.
//! To add tools: write a `fn(&ToolCtx, Value) -> Result<Value, ToolError>`, push a `def(..)` in your file's `register`, call it below.

mod cluster;
mod groups;
mod messages;
mod topics;

use super::{
    history::Sample,
    mcp::{ToolCtx, ToolDef, ToolError, ToolFn, DEFAULT_TIMEOUT},
};
use crate::Snapshot;
use serde_json::{json, Value};

pub const DEFAULT_LIMIT: usize = 25;
pub const MAX_LIMIT: usize = 100;

pub fn register(v: &mut Vec<ToolDef>) {
    cluster::register(v);
    topics::register(v);
    groups::register(v);
    messages::register(v);
}

/// A `ToolDef` with the default timeout.
pub fn def(name: &'static str, description: &'static str, input_schema: Value, run: ToolFn) -> ToolDef {
    ToolDef { name, description, input_schema, timeout: DEFAULT_TIMEOUT, run }
}

/// What a metadata tool works on: the last polled snapshot of the chat's cluster.
pub struct View {
    pub snap: Snapshot,
    /// ISO time of the newest poll
    pub as_of: String,
    /// polls since connect; below 2 the write rates are not measured yet
    pub polls: usize,
}

pub fn view(ctx: &ToolCtx) -> Result<View, ToolError> {
    // Step 1: lock state, check it is still this chat's cluster
    let g = ctx.shared.lock().unwrap_or_else(|e| e.into_inner());
    let c = match g.as_ref() {
        Some(c) if c.name == ctx.cluster => c,
        _ => return Err(ToolError::new("reader_error", "the connected cluster changed")),
    };
    // Step 2: copy the cached snapshot
    let snap = c.last.clone().ok_or_else(|| ToolError::new("reader_error", "no snapshot yet"))?;
    Ok(View { snap, as_of: iso(c.history.last_at()), polls: c.history.polls() })
}

/// Lag samples of one group, oldest first.
pub fn samples(ctx: &ToolCtx, group: &str) -> Vec<Sample> {
    let g = ctx.shared.lock().unwrap_or_else(|e| e.into_inner());
    g.as_ref().filter(|c| c.name == ctx.cluster).map_or_else(Vec::new, |c| c.history.samples(group))
}

// ---- output helpers ----

/// `Page<T>` (contract section 5): one window of `items` plus `total`, `truncated`, `asOf`. `args` carries `limit`/`offset`.
pub fn page(items: Vec<Value>, args: &Value, as_of: &str) -> Result<Value, ToolError> {
    // Step 1: read limit (default 25, max 100) and offset
    let limit = arg_usize(args, "limit")?.unwrap_or(DEFAULT_LIMIT);
    if limit == 0 {
        return Err(ToolError::new("invalid_input", "limit must be at least 1"));
    }
    let limit = limit.min(MAX_LIMIT);
    let offset = arg_usize(args, "offset")?.unwrap_or(0);
    // Step 2: cut the window, say if more exist
    let total = items.len();
    let window: Vec<Value> = items.into_iter().skip(offset).take(limit).collect();
    Ok(json!({ "items": window, "total": total, "truncated": offset.saturating_add(limit) < total, "asOf": as_of }))
}

fn encode(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

pub fn topic_link(name: &str) -> String {
    format!("brokerboard://topic/{}", encode(name))
}

pub fn group_link(id: &str) -> String {
    format!("brokerboard://group/{}", encode(id))
}

/// ISO 8601 UTC time, e.g. `2026-12-10T21:39:02Z`.
pub fn iso(ms: i64) -> String {
    // civil-from-days (H. Hinnant), no date crate needed
    let (days, secs) = (ms.div_euclid(86_400_000), ms.div_euclid(1000).rem_euclid(86_400));
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", secs / 3600, secs % 3600 / 60, secs % 60)
}

// ---- input helpers (bad input -> invalid_input) ----

pub fn arg_str(args: &Value, key: &str) -> Result<Option<String>, ToolError> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.clone())),
        _ => Err(ToolError::new("invalid_input", format!("{key} must be a string"))),
    }
}

pub fn req_str(args: &Value, key: &str) -> Result<String, ToolError> {
    arg_str(args, key)?.filter(|s| !s.is_empty()).ok_or_else(|| ToolError::new("invalid_input", format!("{key} is required")))
}

pub fn arg_bool(args: &Value, key: &str) -> Result<bool, ToolError> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(false),
        Some(Value::Bool(b)) => Ok(*b),
        _ => Err(ToolError::new("invalid_input", format!("{key} must be true or false"))),
    }
}

pub fn arg_usize(args: &Value, key: &str) -> Result<Option<usize>, ToolError> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => v.as_u64().map(|n| Some(n as usize)).ok_or_else(|| ToolError::new("invalid_input", format!("{key} must be a non-negative integer"))),
    }
}

pub fn arg_f64(args: &Value, key: &str) -> Result<Option<f64>, ToolError> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => v.as_f64().map(Some).ok_or_else(|| ToolError::new("invalid_input", format!("{key} must be a number"))),
    }
}

/// `sort` must be one of `allowed` (first is the default).
pub fn arg_sort(args: &Value, allowed: &[&'static str]) -> Result<&'static str, ToolError> {
    match arg_str(args, "sort")? {
        None => Ok(allowed[0]),
        Some(s) => allowed.iter().copied().find(|a| *a == s).ok_or_else(|| ToolError::new("invalid_input", format!("sort must be one of {}", allowed.join(", ")))),
    }
}

// ---- unknown names ----

/// Up to 5 names close to `name`: substring either way, or a small edit distance.
pub fn suggest<'a>(name: &str, all: impl Iterator<Item = &'a str>) -> Vec<String> {
    let n = name.to_lowercase();
    let mut hits: Vec<(usize, &str)> = all
        .filter_map(|c| {
            let l = c.to_lowercase();
            let d = if l.contains(&n) || n.contains(&l) { 0 } else { edit_distance(&n, &l) };
            (d <= 3).then_some((d, c))
        })
        .collect();
    hits.sort();
    hits.into_iter().take(5).map(|(_, c)| c.to_string()).collect()
}

fn edit_distance(a: &str, b: &str) -> usize {
    let b: Vec<char> = b.chars().collect();
    let mut row: Vec<usize> = (0..=b.len()).collect();
    for (i, ca) in a.chars().enumerate() {
        let mut prev = row[0];
        row[0] = i + 1;
        for (j, cb) in b.iter().enumerate() {
            let cur = row[j + 1];
            row[j + 1] = (prev + usize::from(ca != *cb)).min(row[j] + 1).min(cur + 1);
            prev = cur;
        }
    }
    row[b.len()]
}

pub fn unknown_topic(snap: &Snapshot, name: &str) -> ToolError {
    let mut e = ToolError::new("unknown_topic", format!("no topic named {name}"));
    e.suggestions = suggest(name, snap.topics.iter().map(|t| t.name.as_str()));
    e
}

pub fn unknown_group(snap: &Snapshot, id: &str) -> ToolError {
    let mut e = ToolError::new("unknown_group", format!("no consumer group named {id}"));
    e.suggestions = suggest(id, snap.groups.iter().map(|g| g.id.as_str()));
    e
}

/// The named topic of the snapshot, or `unknown_topic`.
pub fn find_topic<'a>(snap: &'a Snapshot, name: &str) -> Result<&'a crate::Topic, ToolError> {
    snap.topics.iter().find(|t| t.name == name).ok_or_else(|| unknown_topic(snap, name))
}

/// The named group of the snapshot, or `unknown_group`.
pub fn find_group<'a>(snap: &'a Snapshot, id: &str) -> Result<&'a crate::Group, ToolError> {
    snap.groups.iter().find(|g| g.id == id).ok_or_else(|| unknown_group(snap, id))
}

/// Messages still held by the partition.
pub fn retained(p: &crate::Partition) -> i64 {
    (p.high - p.low).max(0)
}

/// Busiest partition rate divided by the mean; 0 without traffic or with a single partition.
pub fn hot_ratio(t: &crate::Topic) -> f64 {
    let n = t.partitions.len() as f64;
    let mean = t.rate / n.max(1.0);
    let max = t.partitions.iter().map(|p| p.rate).fold(0.0, f64::max);
    if n < 2.0 || mean <= 0.0 { 0.0 } else { max / mean }
}
