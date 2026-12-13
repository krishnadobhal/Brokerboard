//! read_messages, search_messages, offset_at_time, sample_topic. Read-only; the first three need the chat's payload toggle.

use super::{arg_str, arg_usize, def, find_topic, iso, req_str, view};
use crate::chat::mcp::{deadline, ToolCtx, ToolDef, ToolError, MESSAGES_TIMEOUT};
use crate::{filter_rows, to_page_with, KeyAs, MessageRow, RawMessage, Row};
use serde_json::{json, Value};
use std::sync::{atomic::Ordering, Mutex};

const MAX_COUNT: usize = 50;
const MAX_BYTES: usize = 4096;
const MAX_SCAN: i64 = 5000;
const CHUNK: usize = 500;
const MARKER: &str = "...[truncated]";

// ponytail: one message call at a time for the whole app (not per chat); per-chat lock if chats ever run in parallel
static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

fn offset_at_time_allowed(ctx: &ToolCtx) -> bool {
    ctx.offset_at_time
}

pub fn register(v: &mut Vec<ToolDef>) {
    let slow = |d: ToolDef| ToolDef { timeout: MESSAGES_TIMEOUT, ..d };
    let count = json!({ "type": "integer", "minimum": 1, "maximum": MAX_COUNT });
    v.push(slow(def("read_messages", "Messages of one partition from an offset (default: the latest ones), max 50. Needs the payload toggle.",
        json!({ "type": "object", "properties": { "topic": { "type": "string" }, "partition": { "type": "integer", "minimum": 0 }, "offset": { "type": "integer", "minimum": 0 }, "count": count }, "required": ["topic", "partition"] }), read_messages)));
    v.push(slow(def("search_messages", "Case-insensitive text search in the last 5,000 messages per partition; reports how many were scanned. Needs the payload toggle.",
        json!({ "type": "object", "properties": { "topic": { "type": "string" }, "partition": { "type": "integer", "minimum": 0 }, "text": { "type": "string" },
            "in": { "type": "string", "enum": ["key", "value", "header"] }, "keyAs": { "type": "string", "enum": ["text", "int32", "int64", "uuid"] }, "count": count }, "required": ["topic", "text"] }), search_messages)));
    v.push(slow(def("offset_at_time", "First offset at or after an ISO time, per partition (the end offset when nothing is that new). Offsets only.",
        json!({ "type": "object", "properties": { "topic": { "type": "string" }, "time": { "type": "string", "description": "ISO 8601, e.g. 2026-12-10T21:00:00Z" } }, "required": ["topic", "time"] }), offset_at_time)));
    v.push(slow(def("sample_topic", "The latest messages across all partitions of a topic, max 50. Needs the payload toggle.",
        json!({ "type": "object", "properties": { "topic": { "type": "string" }, "count": count }, "required": ["topic"] }), sample_topic)));
}

fn gate(ctx: &ToolCtx) -> Result<(), ToolError> {
    if ctx.payloads.load(Ordering::SeqCst) { Ok(()) } else { Err(ToolError::new("payloads_disabled", "message payloads are off for this chat; the user can turn them on in the chat")) }
}

fn count_arg(args: &Value) -> Result<usize, ToolError> {
    match arg_usize(args, "count")? {
        Some(0) => Err(ToolError::new("invalid_input", "count must be at least 1")),
        n => Ok(n.unwrap_or(10).min(MAX_COUNT)),
    }
}

fn reader_err(e: anyhow::Error) -> ToolError {
    ToolError::new("reader_error", format!("{e:#}"))
}

/// Partition (low, high) offsets from the snapshot, or `invalid_input` when the partition does not exist.
fn bounds(t: &crate::Topic, p: i32) -> Result<(i64, i64), ToolError> {
    t.partitions.iter().find(|x| x.id == p).map(|x| (x.low, x.high)).ok_or_else(|| ToolError::new("invalid_input", format!("{} has no partition {p}", t.name)))
}

fn partition_arg(args: &Value) -> Result<Option<i32>, ToolError> {
    arg_usize(args, "partition")?.map(|p| i32::try_from(p).map_err(|_| ToolError::new("invalid_input", "partition is too large"))).transpose()
}

fn cut(s: &str) -> (String, bool) {
    if s.len() <= MAX_BYTES {
        return (s.to_string(), false);
    }
    let end = (0..=MAX_BYTES).rev().find(|&i| s.is_char_boundary(i)).unwrap_or(0);
    (format!("{}{MARKER}", &s[..end]), true)
}

/// Same decoding as the Messages screen (`to_page_with`), then cut at 4 KB.
fn rows(raw: Vec<RawMessage>, from: i64, key_as: KeyAs) -> Vec<MessageRow> {
    to_page_with(raw, from, key_as).rows.into_iter().filter_map(|r| if let Row::Message(m) = r { Some(m) } else { None }).collect()
}

fn msg(p: i32, m: &MessageRow) -> Value {
    let (value, vt) = cut(&m.value);
    let (key, kt) = m.key.as_deref().map_or((None, false), |k| { let (k, t) = cut(k); (Some(k), t) });
    let headers: Vec<Value> = m.headers.iter().map(|h| json!({ "name": h.key, "value": cut(&h.value).0 })).collect();
    json!({ "partition": p, "offset": m.offset, "timestamp": m.timestamp_ms.map(iso), "key": key, "value": value, "headers": headers, "truncated": vt || kt })
}

fn timed_out() -> ToolError {
    ToolError::new("timeout", "the call ran out of time")
}

/// The call's time budget is spent (always false outside the MCP server).
fn expired() -> bool {
    deadline().is_some_and(|d| std::time::Instant::now() >= d)
}

/// Take the single message slot; a second call waits its turn, but not past its own deadline (a timed-out call must not keep queueing).
fn one_at_a_time() -> Result<std::sync::MutexGuard<'static, ()>, ToolError> {
    if expired() {
        return Err(timed_out());
    }
    loop {
        match ONE_AT_A_TIME.try_lock() {
            Ok(g) => return Ok(g),
            Err(std::sync::TryLockError::Poisoned(e)) => return Ok(e.into_inner()),
            Err(_) if expired() => return Err(timed_out()),
            Err(_) => std::thread::sleep(std::time::Duration::from_millis(5)),
        }
    }
}

/// Last look before results leave: the user may have turned payloads off while the call waited or read.
fn release(ctx: &ToolCtx, v: Value) -> Result<Value, ToolError> {
    gate(ctx).map(|_| v)
}

fn read_messages(ctx: &ToolCtx, args: Value) -> Result<Value, ToolError> {
    // Step 1: gate and inputs
    gate(ctx)?;
    let name = req_str(&args, "topic")?;
    let v = view(ctx)?;
    let t = find_topic(&v.snap, &name)?;
    let p = partition_arg(&args)?.ok_or_else(|| ToolError::new("invalid_input", "partition is required"))?;
    let (_, high) = bounds(t, p)?;
    let n = count_arg(&args)?;
    let from = arg_usize(&args, "offset")?.map_or((high - n as i64).max(0), |o| o as i64);
    // Step 2: read from the broker
    let _slot = one_at_a_time()?;
    let raw = ctx.reader()?.read_messages(&name, p, from, n).map_err(reader_err)?;
    // Step 3: shape
    let out: Vec<Value> = rows(raw, from, KeyAs::Text).iter().map(|m| msg(p, m)).collect();
    release(ctx, json!({ "topic": name, "messages": out, "asOf": v.as_of }))
}

fn search_messages(ctx: &ToolCtx, args: Value) -> Result<Value, ToolError> {
    // Step 1: gate and inputs
    gate(ctx)?;
    let name = req_str(&args, "topic")?;
    let text = req_str(&args, "text")?;
    let v = view(ctx)?;
    let t = find_topic(&v.snap, &name)?;
    let n = count_arg(&args)?;
    let scope = arg_str(&args, "in")?;
    if !matches!(scope.as_deref(), None | Some("key" | "value" | "header")) {
        return Err(ToolError::new("invalid_input", "in must be key, value or header"));
    }
    let key_as = match arg_str(&args, "keyAs")?.as_deref() {
        None | Some("text") => KeyAs::Text,
        Some("int32") => KeyAs::Int32,
        Some("int64") => KeyAs::Int64,
        Some("uuid") => KeyAs::Uuid,
        _ => return Err(ToolError::new("invalid_input", "keyAs must be text, int32, int64 or uuid")),
    };
    let parts: Vec<i32> = match partition_arg(&args)? {
        Some(p) => bounds(t, p).map(|_| vec![p])?,
        None => t.partitions.iter().map(|p| p.id).collect(),
    };
    // Step 2: scan the tail of each partition in chunks, newest range only
    let reader = ctx.reader()?;
    // stop 2 s before the tool timeout so the caller gets partial matches, not an error; queueing counts against it
    let scan_end = deadline().map_or_else(|| std::time::Instant::now() + MESSAGES_TIMEOUT.saturating_sub(std::time::Duration::from_secs(2)), |d| d.checked_sub(std::time::Duration::from_secs(2)).unwrap_or(d));
    let _slot = one_at_a_time()?;
    let q = text.to_lowercase();
    let has = |x: &str| x.to_lowercase().contains(&q);
    let (mut matches, mut scanned, mut partial) = (vec![], 0usize, false);
    'parts: for p in parts {
        let (low, high) = bounds(t, p)?;
        let mut from = low.max(high - MAX_SCAN);
        while from < high {
            if std::time::Instant::now() >= scan_end {
                partial = true;
                break 'parts;
            }
            let raw = reader.read_messages(&name, p, from, CHUNK).map_err(reader_err)?;
            let Some(last) = raw.last().map(|m| m.offset) else { break };
            let start = std::mem::replace(&mut from, last + 1);
            for m in rows(raw, start, key_as) {
                scanned += 1;
                // Step 3: match by scope (any = the Messages-screen filter)
                let hit = match scope.as_deref() {
                    Some("key") => m.key.as_deref().is_some_and(has),
                    Some("value") => has(&m.value),
                    Some("header") => m.headers.iter().any(|h| has(&h.key) || has(&h.value)),
                    _ => !filter_rows(vec![Row::Message(m.clone())], &text).is_empty(),
                };
                if hit {
                    matches.push(msg(p, &m));
                    if matches.len() >= n {
                        break 'parts;
                    }
                }
            }
        }
    }
    release(ctx, json!({ "topic": name, "matches": matches, "scanned": scanned, "partial": partial, "asOf": v.as_of }))
}

/// `YYYY-MM-DDTHH:MM:SS[.fff](Z|+hh:mm|-hh:mm)` to epoch milliseconds.
fn parse_iso(s: &str) -> Option<i64> {
    let (date, rest) = s.split_once(['T', 't', ' '])?;
    let mut d = date.splitn(3, '-').map(|x| x.parse::<i64>().ok());
    let (y, m, day) = (d.next()??, d.next()??, d.next()??);
    if !(1..=12).contains(&m) || !(1..=31).contains(&day) {
        return None;
    }
    let (clock, off) = match rest.find(['Z', 'z', '+', '-']) {
        Some(i) => (&rest[..i], &rest[i..]),
        None => return None,
    };
    let mut c = clock.splitn(3, ':');
    let (h, mi) = (c.next()?.parse::<i64>().ok()?, c.next()?.parse::<i64>().ok()?);
    let sec = c.next().unwrap_or("0").parse::<f64>().ok()?;
    if h > 23 || mi > 59 || !(0.0..61.0).contains(&sec) {
        return None;
    }
    let off_min = match off.as_bytes()[0] {
        b'Z' | b'z' => 0,
        sign => {
            let (oh, om) = off[1..].split_once(':')?;
            let v = oh.parse::<i64>().ok()? * 60 + om.parse::<i64>().ok()?;
            if sign == b'+' { v } else { -v }
        }
    };
    // days-from-civil (H. Hinnant)
    let y = y - i64::from(m <= 2);
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + day - 1;
    let days = era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468;
    Some(((days * 24 + h) * 60 + mi - off_min) * 60_000 + (sec * 1000.0) as i64)
}

fn offset_at_time(ctx: &ToolCtx, args: Value) -> Result<Value, ToolError> {
    // Step 1: gate (a Settings switch, not the payload toggle) and inputs
    if !offset_at_time_allowed(ctx) {
        return Err(ToolError::new("tool_disabled", "the user turned this tool off in Settings"));
    }
    let name = req_str(&args, "topic")?;
    let ts = parse_iso(&req_str(&args, "time")?).ok_or_else(|| ToolError::new("invalid_input", "time must be ISO 8601 with a zone, e.g. 2026-12-10T21:00:00Z"))?;
    let v = view(ctx)?;
    let t = find_topic(&v.snap, &name)?;
    // Step 2: ask the broker; no message that new -> the end offset
    let ids: Vec<i32> = t.partitions.iter().map(|p| p.id).collect();
    let _slot = one_at_a_time()?;
    let got = ctx.reader()?.offsets_for_times(&name, &ids, ts).map_err(reader_err)?;
    let offsets: Vec<Value> = got.into_iter().map(|(p, o)| json!({ "partition": p, "offset": o.or_else(|| bounds(t, p).ok().map(|b| b.1)) })).collect();
    Ok(json!({ "topic": name, "offsets": offsets, "asOf": v.as_of }))
}

fn sample_topic(ctx: &ToolCtx, args: Value) -> Result<Value, ToolError> {
    // Step 1: gate and inputs
    gate(ctx)?;
    let name = req_str(&args, "topic")?;
    let v = view(ctx)?;
    let t = find_topic(&v.snap, &name)?;
    let n = count_arg(&args)?;
    // Step 2: the last `n` of every partition
    let reader = ctx.reader()?;
    let _slot = one_at_a_time()?;
    let mut all = vec![];
    for p in &t.partitions {
        if expired() {
            return Err(timed_out());
        }
        let from = p.low.max(p.high - n as i64);
        let raw = reader.read_messages(&name, p.id, from, n).map_err(reader_err)?;
        all.extend(rows(raw, from, KeyAs::Text).into_iter().map(|m| (p.id, m)));
    }
    // Step 3: newest first across partitions
    all.sort_by_key(|(_, m)| std::cmp::Reverse(m.timestamp_ms));
    let out: Vec<Value> = all.iter().take(n).map(|(p, m)| msg(*p, m)).collect();
    release(ctx, json!({ "topic": name, "messages": out, "asOf": v.as_of }))
}
