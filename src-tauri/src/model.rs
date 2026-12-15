//! Wire types (camelCase JSON) and the pure lag / rate / decode math shared by every reader.
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};

/// Where a produced record landed.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Produced {
    pub partition: i32,
    pub offset: i64,
}

// ---- raw data, as read from a cluster ----

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawSnapshot {
    pub cluster: String,
    pub brokers: usize,
    pub broker_list: Vec<Broker>,
    pub taken_at_ms: i64,
    pub topics: Vec<RawTopic>,
    pub groups: Vec<RawGroup>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Broker {
    pub id: i32,
    pub host: String,
    pub port: i32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawTopic {
    pub name: String,
    pub partitions: Vec<RawPartition>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawPartition {
    pub id: i32,
    pub low: i64,
    pub high: i64,
    pub leader: i32,
    pub replicas: Vec<i32>,
    pub isr: Vec<i32>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawGroup {
    pub id: String,
    pub state: String,
    /// chosen partition assignor (e.g. "range"); empty when the group has none
    pub assignor: String,
    pub members: Vec<Member>,
    pub committed: Vec<RawCommitted>,
}

/// A live group member and the partitions the coordinator assigned to it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Member {
    pub id: String,
    pub client_id: String,
    pub host: String,
    pub assignment: Vec<MemberPartition>,
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemberPartition {
    pub topic: String,
    pub partition: i32,
}

/// Decodes a Kafka ConsumerProtocolAssignment: Int16 version, [topic (Int16 len + utf8), [Int32 partition]],
/// then user data (ignored). All-or-nothing: empty, truncated or malformed bytes give no assignments.
// Broker-supplied sizes: Kafka topic names top out at 249 bytes; no member holds anywhere near 100k partitions.
const MAX_TOPIC_LEN: usize = 249;
const MAX_ASSIGNED: usize = 100_000;

pub fn parse_assignment(b: &[u8]) -> Vec<MemberPartition> {
    fn go(b: &[u8]) -> Option<Vec<MemberPartition>> {
        if b.len() < 2 {
            return None;
        }
        let mut at: usize = 2; // skip version
        let mut take = |n: usize| -> Option<&[u8]> {
            let s = b.get(at..at.checked_add(n)?)?;
            at += n;
            Some(s)
        };
        let int = |s: &[u8]| s.iter().fold(0i64, |a, &x| (a << 8) | x as i64);
        let mut out = Vec::new();
        let topics = int(take(4)?) as i32;
        if topics < 0 {
            return None;
        }
        for _ in 0..topics {
            let n = int(take(2)?) as usize;
            if n > MAX_TOPIC_LEN {
                return None;
            }
            let topic = String::from_utf8(take(n)?.to_vec()).ok()?;
            let parts = int(take(4)?) as i32;
            if parts < 0 {
                return None;
            }
            for _ in 0..parts {
                if out.len() >= MAX_ASSIGNED {
                    return None;
                }
                out.push(MemberPartition { topic: topic.clone(), partition: int(take(4)?) as i32 });
            }
        }
        Some(out)
    }
    go(b).unwrap_or_default()
}

/// One (topic, partition) the group has an entry for; `offset` None = nothing committed yet.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawCommitted {
    pub topic: String,
    pub partition: i32,
    pub offset: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawMessage {
    pub offset: i64,
    pub timestamp_ms: Option<i64>,
    pub key: Option<Vec<u8>>,
    pub value: Option<Vec<u8>>,
    pub headers: Vec<(String, Option<Vec<u8>>)>,
}

/// Where a topic config value comes from. `Topic` = set on the topic itself (an override).
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConfigOrigin {
    Topic,
    Broker,
    Static,
    Default,
    Unknown,
}

/// One topic config entry. `value` is None for sensitive entries: readers never pass those on.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawConfig {
    pub name: String,
    pub value: Option<String>,
    pub source: ConfigOrigin,
    pub sensitive: bool,
}

// ---- UI types ----

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub cluster: String,
    pub brokers: usize,
    pub broker_list: Vec<Broker>,
    pub topics: Vec<Topic>,
    pub groups: Vec<Group>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Topic {
    pub name: String,
    pub internal: bool,
    /// messages per second
    pub rate: f64,
    pub partitions: Vec<Partition>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Partition {
    pub id: i32,
    pub low: i64,
    pub high: i64,
    pub leader: i32,
    pub replicas: Vec<i32>,
    pub isr: Vec<i32>,
    /// fewer in-sync replicas than assigned replicas
    pub under_replicated: bool,
    pub rate: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Group {
    pub id: String,
    pub state: String,
    pub assignor: String,
    /// member count (same as `member_list.len()`)
    pub members: usize,
    pub member_list: Vec<Member>,
    pub lag: BTreeMap<String, i64>,
    pub partitions: Vec<GroupPartition>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupPartition {
    pub topic: String,
    pub partition: i32,
    pub committed: Option<i64>,
    pub lag: i64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Json,
    Text,
    Bytes,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeaderRow {
    pub key: String,
    pub value: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageRow {
    pub offset: i64,
    pub timestamp_ms: Option<i64>,
    pub key: Option<String>,
    /// text as-is (json/text) or base64 (bytes)
    pub value: String,
    pub kind: Kind,
    pub size: usize,
    pub headers: Vec<HeaderRow>,
}

/// Either a message or a run of missing offsets (compaction / retention).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Row {
    Message(MessageRow),
    /// offsets `from..=to` (inclusive) do not exist
    Gap { from: i64, to: i64 },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessagePage {
    pub rows: Vec<Row>,
}

// ---- pure math ----

type Index<'a> = HashMap<(&'a str, i32), &'a RawPartition>;

fn index(s: &RawSnapshot) -> Index<'_> {
    s.topics.iter().flat_map(|t| t.partitions.iter().map(move |p| ((t.name.as_str(), p.id), p))).collect()
}

fn partition_rate(prev: Option<(&RawSnapshot, &Index)>, cur: &RawSnapshot, topic: &str, p: &RawPartition) -> f64 {
    // Step 1: no previous snapshot means zero
    let Some((prev, before)) = prev else { return 0.0 };
    // Step 2: seconds between the two snapshots
    let secs =(cur.taken_at_ms - prev.taken_at_ms) as f64 / 1000.0;
    // Step 3: new messages divided by seconds
    match before.get(&(topic, p.id)) {
        Some(b) if secs > 0.0 => (p.high - b.high).max(0) as f64 / secs,
        _ => 0.0,
    }
}

pub fn build_snapshot(prev: Option<&RawSnapshot>, cur: &RawSnapshot) -> Snapshot {
    // lookups by (topic, partition) must stay O(1): clusters can have thousands of partitions
    // Step 1: index old and new partitions
    let prev_idx = prev.map(index);
    let prev = prev.zip(prev_idx.as_ref());
    let now = index(cur);
    // Step 2: per partition add URP flag, rate
    let topics = cur
        .topics
        .iter()
        .map(|t| {
            let partitions: Vec<Partition> = t
                .partitions
                .iter()
                .map(|p| Partition {
                    id: p.id,
                    low: p.low,
                    high: p.high,
                    leader: p.leader,
                    replicas: p.replicas.clone(),
                    isr: p.isr.clone(),
                    under_replicated: p.isr.len() < p.replicas.len(),
                    rate: partition_rate(prev, cur, &t.name, p),
                })
                .collect();
            Topic { name: t.name.clone(), internal: t.name.starts_with("__"), rate: partitions.iter().map(|p| p.rate).sum(), partitions }
        })
        .collect();

    // Step 3: per group compute lag per partition
    let groups = cur
        .groups
        .iter()
        .map(|g| {
            let mut lag = BTreeMap::new();
            let mut partitions = Vec::new();
            for c in &g.committed {
                let Some(p) = now.get(&(c.topic.as_str(), c.partition)) else {
                    continue;
                };
                let l = (p.high - c.offset.unwrap_or(p.low)).max(0);
                *lag.entry(c.topic.clone()).or_insert(0) += l;
                partitions.push(GroupPartition { topic: c.topic.clone(), partition: c.partition, committed: c.offset, lag: l });
            }
            Group { id: g.id.clone(), state: g.state.clone(), assignor: g.assignor.clone(), members: g.members.len(), member_list: g.members.clone(), lag, partitions }
        })
        .collect();

    Snapshot { cluster: cur.cluster.clone(), brokers: cur.brokers, broker_list: cur.broker_list.clone(), topics, groups }
}

/// Cluster-screen filters, applied in the backend.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TopicFilter {
    /// case-insensitive topic-name substring
    pub query: String,
    /// keep partitions this broker leads
    pub broker: Option<i32>,
    pub only_urp: bool,
}

/// Drops non-matching partitions, then topics left with none.
pub fn filter_topics(mut topics: Vec<Topic>, f: &TopicFilter) -> Vec<Topic> {
    // Step 1: keep topics matching name text
    let q = f.query.trim().to_lowercase();
    topics.retain(|t| t.name.to_lowercase().contains(&q));
    // Step 2: drop partitions failing broker/URP filter
    for t in &mut topics {
        t.partitions
            .retain(|p| (!f.only_urp || p.under_replicated) && f.broker.is_none_or(|b| p.leader == b));
    }
    // Step 3: remove topics left empty
    topics.retain(|t| !t.partitions.is_empty());
    topics
}

/// Flow search: topics match by name, groups by id; a hit keeps what it is connected to.
pub fn filter_snapshot(mut s: Snapshot, query: &str) -> Snapshot {
    // Step 1: empty query returns everything
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return s;
    }
    // Step 2: find matching topics and groups
    let has = |x: &str| x.to_lowercase().contains(&q);
    let topic_hit: Vec<String> = s.topics.iter().filter(|t| has(&t.name)).map(|t| t.name.clone()).collect();
    let group_hit: Vec<String> = s.groups.iter().filter(|g| has(&g.id)).map(|g| g.id.clone()).collect();
    // Step 3: keep groups linked to hits
    s.groups.retain(|g| group_hit.contains(&g.id) || g.lag.keys().any(|t| topic_hit.contains(t)));
    // Step 4: keep topics linked to groups
    let shown: Vec<String> = s.groups.iter().filter(|g| group_hit.contains(&g.id)).flat_map(|g| g.lag.keys().cloned()).collect();
    s.topics.retain(|t| topic_hit.contains(&t.name) || shown.contains(&t.name));
    s
}

/// Message filter: case-insensitive substring of key, value, or a header's name, value or `name=value`. Gaps are dropped while a filter is set.
pub fn filter_rows(rows: Vec<Row>, query: &str) -> Vec<Row> {
    // Step 1: empty query keeps all rows
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return rows;
    }
    // Step 2: `h:name=value`, `h:name`, `h:=value` match headers only (substrings, same header)
    if let Some(spec) = q.strip_prefix("h:") {
        let (name, value) = spec.split_once('=').unwrap_or((spec, ""));
        return rows.into_iter()
            .filter(|r| matches!(r, Row::Message(m) if m.headers.iter().any(|h| h.key.to_lowercase().contains(name) && h.value.to_lowercase().contains(value))))
            .collect();
    }
    // Step 3: keep messages matching key/value/headers
    let has = |x: &str| x.to_lowercase().contains(&q);
    rows.into_iter()
        .filter(|r| matches!(r, Row::Message(m) if has(&m.value) || m.key.as_deref().is_some_and(has) || m.headers.iter().any(|h| has(&h.key) || has(&h.value) || has(&format!("{}={}", h.key, h.value)))))
        .collect()
}

pub fn hide_internal(mut s: Snapshot) -> Snapshot {
    // Step 1: collect internal topic names
    let hidden: Vec<String> = s.topics.iter().filter(|t| t.internal).map(|t| t.name.clone()).collect();
    // Step 2: remove them from topics
    s.topics.retain(|t| !t.internal);
    // Step 3: remove them from group lag
    for g in &mut s.groups {
        g.lag.retain(|t, _| !hidden.contains(t));
        g.partitions.retain(|p| !hidden.contains(&p.topic));
    }
    s
}

/// A message is pending for a group when it has not been consumed yet.
pub fn is_pending(offset: i64, committed: Option<i64>) -> bool {
    committed.is_none_or(|c| offset >= c)
}

fn text_or_b64(b: &[u8]) -> String {
    match std::str::from_utf8(b) {
        Ok(s) => s.to_string(),
        Err(_) => B64.encode(b),
    }
}

/// How to show a message key. Anything that does not fit the type falls back to text, or base64 if not UTF-8.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum KeyAs {
    #[default]
    Text,
    Int32,
    Int64,
    Uuid,
}

fn decode_key(b: &[u8], key_as: KeyAs) -> String {
    // Step 1: big-endian number or UUID when the length fits
    let typed = match (key_as, b.len()) {
        (KeyAs::Int32, 4) => Some(i32::from_be_bytes(b.try_into().unwrap()).to_string()),
        (KeyAs::Int64, 8) => Some(i64::from_be_bytes(b.try_into().unwrap()).to_string()),
        (KeyAs::Uuid, 16) => {
            let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
            Some(format!("{}-{}-{}-{}-{}", &h[..8], &h[8..12], &h[12..16], &h[16..20], &h[20..]))
        }
        _ => None,
    };
    // Step 2: otherwise the plain text / base64 rule
    typed.unwrap_or_else(|| text_or_b64(b))
}

fn to_row(m: RawMessage, key_as: KeyAs) -> MessageRow {
    // Step 1: take value bytes (empty if none)
    let bytes = m.value.unwrap_or_default();
    // Step 2: detect json, text, or bytes
    let (kind, value) = match std::str::from_utf8(&bytes) {
        Ok(s) if matches!(serde_json::from_str::<serde_json::Value>(s), Ok(serde_json::Value::Object(_) | serde_json::Value::Array(_))) => (Kind::Json, s.to_string()),
        Ok(s) => (Kind::Text, s.to_string()),
        Err(_) => (Kind::Bytes, B64.encode(&bytes)),
    };
    // Step 3: decode key, headers; build row
    MessageRow {
        offset: m.offset,
        timestamp_ms: m.timestamp_ms,
        key: m.key.as_deref().map(|k| decode_key(k, key_as)),
        value,
        kind,
        size: bytes.len(),
        headers: m.headers.into_iter().map(|(key, v)| HeaderRow { key, value: v.as_deref().map(text_or_b64).unwrap_or_default() }).collect(),
    }
}

/// `from` is where the read started; a hole before the first message is reported as a gap too.
/// Offsets are assumed ascending. A hole after the last message is unknowable here.
pub fn to_page(raw: Vec<RawMessage>, from: i64) -> MessagePage {
    to_page_with(raw, from, KeyAs::Text)
}

/// `to_page` with keys decoded as `key_as`.
pub fn to_page_with(raw: Vec<RawMessage>, from: i64, key_as: KeyAs) -> MessagePage {
    // Step 1: track next expected offset
    let mut rows = Vec::with_capacity(raw.len());
    let mut next = from;
    for m in raw {
        // Step 2: jump ahead means missing offsets, add Gap
        if m.offset > next {
            rows.push(Row::Gap { from: next, to: m.offset - 1 });
        }
        // Step 3: convert message, advance expected offset
        next = m.offset + 1;
        rows.push(Row::Message(to_row(m, key_as)));
    }
    MessagePage { rows }
}
