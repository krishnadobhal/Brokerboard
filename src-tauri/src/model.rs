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
    pub members: usize,
    pub committed: Vec<RawCommitted>,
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
    pub members: usize,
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
    let Some((prev, before)) = prev else { return 0.0 };
    let secs = (cur.taken_at_ms - prev.taken_at_ms) as f64 / 1000.0;
    match before.get(&(topic, p.id)) {
        Some(b) if secs > 0.0 => (p.high - b.high).max(0) as f64 / secs,
        _ => 0.0,
    }
}

pub fn build_snapshot(prev: Option<&RawSnapshot>, cur: &RawSnapshot) -> Snapshot {
    // lookups by (topic, partition) must stay O(1): clusters can have thousands of partitions
    let prev_idx = prev.map(index);
    let prev = prev.zip(prev_idx.as_ref());
    let now = index(cur);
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
            Group { id: g.id.clone(), state: g.state.clone(), members: g.members, lag, partitions }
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
    let q = f.query.trim().to_lowercase();
    topics.retain(|t| t.name.to_lowercase().contains(&q));
    for t in &mut topics {
        t.partitions
            .retain(|p| (!f.only_urp || p.under_replicated) && f.broker.is_none_or(|b| p.leader == b));
    }
    topics.retain(|t| !t.partitions.is_empty());
    topics
}

/// Flow search: topics match by name, groups by id; a hit keeps what it is connected to.
pub fn filter_snapshot(mut s: Snapshot, query: &str) -> Snapshot {
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return s;
    }
    let has = |x: &str| x.to_lowercase().contains(&q);
    let topic_hit: Vec<String> = s.topics.iter().filter(|t| has(&t.name)).map(|t| t.name.clone()).collect();
    let group_hit: Vec<String> = s.groups.iter().filter(|g| has(&g.id)).map(|g| g.id.clone()).collect();
    s.groups.retain(|g| group_hit.contains(&g.id) || g.lag.keys().any(|t| topic_hit.contains(t)));
    let shown: Vec<String> = s.groups.iter().filter(|g| group_hit.contains(&g.id)).flat_map(|g| g.lag.keys().cloned()).collect();
    s.topics.retain(|t| topic_hit.contains(&t.name) || shown.contains(&t.name));
    s
}

/// Message filter: case-insensitive substring of key or value. Gaps are dropped while a filter is set.
pub fn filter_rows(rows: Vec<Row>, query: &str) -> Vec<Row> {
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return rows;
    }
    rows.into_iter()
        .filter(|r| matches!(r, Row::Message(m) if m.value.to_lowercase().contains(&q) || m.key.as_deref().is_some_and(|k| k.to_lowercase().contains(&q))))
        .collect()
}

pub fn hide_internal(mut s: Snapshot) -> Snapshot {
    let hidden: Vec<String> = s.topics.iter().filter(|t| t.internal).map(|t| t.name.clone()).collect();
    s.topics.retain(|t| !t.internal);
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

fn to_row(m: RawMessage) -> MessageRow {
    let bytes = m.value.unwrap_or_default();
    let (kind, value) = match std::str::from_utf8(&bytes) {
        Ok(s) if matches!(serde_json::from_str::<serde_json::Value>(s), Ok(serde_json::Value::Object(_) | serde_json::Value::Array(_))) => (Kind::Json, s.to_string()),
        Ok(s) => (Kind::Text, s.to_string()),
        Err(_) => (Kind::Bytes, B64.encode(&bytes)),
    };
    MessageRow {
        offset: m.offset,
        timestamp_ms: m.timestamp_ms,
        key: m.key.as_deref().map(text_or_b64),
        value,
        kind,
        size: bytes.len(),
        headers: m.headers.into_iter().map(|(key, v)| HeaderRow { key, value: v.as_deref().map(text_or_b64).unwrap_or_default() }).collect(),
    }
}

/// `from` is where the read started; a hole before the first message is reported as a gap too.
/// Offsets are assumed ascending. A hole after the last message is unknowable here.
pub fn to_page(raw: Vec<RawMessage>, from: i64) -> MessagePage {
    let mut rows = Vec::with_capacity(raw.len());
    let mut next = from;
    for m in raw {
        if m.offset > next {
            rows.push(Row::Gap { from: next, to: m.offset - 1 });
        }
        next = m.offset + 1;
        rows.push(Row::Message(to_row(m)));
    }
    MessagePage { rows }
}
