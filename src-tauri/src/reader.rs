use crate::model::*;
use crate::reset::{state_from_snapshot, GroupTopicState};
use anyhow::{anyhow, Result};
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

pub trait ClusterReader: Send + Sync {
    fn snapshot(&self) -> Result<RawSnapshot>;
    fn read_messages(&self, topic: &str, partition: i32, from: i64, limit: usize) -> Result<Vec<RawMessage>>;
    /// Every config of `topic`, sorted by name. Changes nothing; sensitive values come back as `None`.
    fn topic_configs(&self, topic: &str) -> Result<Vec<RawConfig>>;
    /// A write, gated by Allow writes in the UI: a single user-initiated record. `partition: None` lets the key (or the broker) pick.
    fn produce(&self, topic: &str, partition: Option<i32>, key: Option<&str>, headers: &[(String, String)], payload: &str) -> Result<Produced>;
    /// The other write, gated by Allow writes in the UI: delete one consumer group. A broker refusal (e.g. NON_EMPTY_GROUP) comes back as the error.
    fn delete_group(&self, group: &str) -> Result<()>;
    /// First offset whose timestamp is >= `ts_ms`, per partition; `None` when no message is that new. Read-only.
    fn offsets_for_times(&self, topic: &str, partitions: &[i32], ts_ms: i64) -> Result<Vec<(i32, Option<i64>)>>;
    /// A group's state, member count and committed offsets plus the log bounds of `topic`. Read-only;
    /// the default goes through a full snapshot, a real reader can ask for just this group and topic.
    fn group_topic_state(&self, group: &str, topic: &str) -> Result<GroupTopicState> {
        state_from_snapshot(&self.snapshot()?, group, topic)
    }
    /// The third write, gated by Allow writes in the UI: commit `(partition, offset)` for `group` on `topic`.
    /// One entry per requested partition: `None` = committed, `Some(text)` = that partition failed.
    fn commit_offsets(&self, group: &str, topic: &str, offsets: &[(i32, i64)]) -> Result<Vec<(i32, Option<String>)>>;
}

// ---- demo cluster (seeded from the UI mockup) ----

/// (topic, total msg/s, [(low, high at start)] per partition)
const fn clickstream() -> [(i64, i64); 94] {
    let mut a = [(0, 0); 94];
    let mut i = 0;
    while i < 94 {
        a[i] = (0, 20_000 + (i as i64 * 7919) % 30_000);
        i += 1;
    }
    a
}
const CLICKSTREAM: [(i64, i64); 94] = clickstream();

const TOPICS: &[(&str, f64, &[(i64, i64)])] = &[
    ("orders", 124.0, &[(1000, 482_911), (0, 479_302), (0, 501_876)]),
    ("payments", 46.0, &[(0, 191_440), (0, 90_113)]),
    ("inventory", 7.0, &[(0, 12_004), (0, 11_950)]),
    ("clickstream", 30.0, &CLICKSTREAM),
    ("__consumer_offsets", 12.0, &[(0, 50_000), (0, 48_000), (0, 51_000)]),
];

/// (group, state, members, [(topic, lag per partition; None = nothing committed)])
type DemoGroup = (&'static str, &'static str, usize, &'static [(&'static str, &'static [Option<i64>])]);
const GROUPS: &[DemoGroup] = &[
    ("billing", "Stable", 2, &[("orders", &[Some(200), Some(200), Some(200)])]),
    ("shipping", "Stable", 3, &[("orders", &[Some(4), Some(3), Some(3)]), ("payments", &[Some(10), Some(10)])]),
    (
        "analytics",
        "Stable",
        1,
        &[("orders", &[Some(6000), Some(6000), Some(6430)]), ("payments", &[Some(1000), Some(150)]), ("inventory", &[Some(100), Some(100)])],
    ),
    // idle replay group: p0 is fully committed, p1 never committed -> lag = high - low
    ("fraud-replay", "Empty", 0, &[("payments", &[Some(0), None])]),
];

/// Demo topic configs, sorted by name: (name, value, where it comes from when not overridden).
const CONFIG_DEFAULTS: &[(&str, &str, ConfigOrigin)] = &[
    ("cleanup.policy", "delete", ConfigOrigin::Default),
    ("compression.type", "producer", ConfigOrigin::Default),
    ("delete.retention.ms", "86400000", ConfigOrigin::Default),
    ("file.delete.delay.ms", "60000", ConfigOrigin::Default),
    ("flush.messages", "9223372036854775807", ConfigOrigin::Default),
    ("flush.ms", "9223372036854775807", ConfigOrigin::Default),
    ("index.interval.bytes", "4096", ConfigOrigin::Default),
    ("max.compaction.lag.ms", "9223372036854775807", ConfigOrigin::Default),
    ("max.message.bytes", "1048588", ConfigOrigin::Default),
    ("message.timestamp.type", "CreateTime", ConfigOrigin::Default),
    ("min.cleanable.dirty.ratio", "0.5", ConfigOrigin::Default),
    ("min.compaction.lag.ms", "0", ConfigOrigin::Default),
    ("min.insync.replicas", "1", ConfigOrigin::Static),
    ("preallocate", "false", ConfigOrigin::Default),
    ("retention.bytes", "-1", ConfigOrigin::Default),
    ("retention.ms", "604800000", ConfigOrigin::Default),
    ("segment.bytes", "1073741824", ConfigOrigin::Default),
    ("segment.index.bytes", "10485760", ConfigOrigin::Default),
    ("segment.jitter.ms", "0", ConfigOrigin::Default),
    ("segment.ms", "604800000", ConfigOrigin::Default),
];

/// Per-topic overrides of `CONFIG_DEFAULTS`.
const CONFIG_OVERRIDES: &[(&str, &[(&str, &str)])] = &[
    ("orders", &[("retention.ms", "259200000"), ("min.insync.replicas", "2"), ("max.message.bytes", "2097152")]),
    ("payments", &[("cleanup.policy", "compact,delete"), ("min.insync.replicas", "2"), ("retention.ms", "-1")]),
    ("inventory", &[("cleanup.policy", "compact"), ("segment.bytes", "536870912"), ("min.cleanable.dirty.ratio", "0.1")]),
    ("clickstream", &[("retention.ms", "86400000"), ("retention.bytes", "10737418240"), ("compression.type", "lz4")]),
    ("__consumer_offsets", &[("cleanup.policy", "compact"), ("segment.bytes", "104857600")]),
];

/// Offsets 45..=49 of every 50 in inventory/0 are "compacted away".
fn compacted(topic: &str, partition: i32, offset: i64) -> bool {
    topic == "inventory" && partition == 0 && offset % 50 >= 45
}

fn poisoned() -> anyhow::Error {
    anyhow!("internal state is unavailable (a task panicked), restart the app")
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// splitmix64: cheap deterministic pseudo-randomness for message contents.
fn mix(x: u64) -> u64 {
    let mut z = x.wrapping_add(0x9E37_79B9_7F4A_7C15);
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^ (z >> 31)
}

fn pick<'a>(xs: &[&'a str], h: u64) -> &'a str {
    xs[(h % xs.len() as u64) as usize]
}

pub struct FakeReader {
    started: Instant,
    /// demo groups removed by `delete_group`
    deleted: Mutex<HashSet<String>>,
    /// committed offsets set by `commit_offsets`, keyed (group, topic, partition); they win over the seeded lag
    reset: Mutex<HashMap<(String, String, i32), i64>>,
}

impl Default for FakeReader {
    fn default() -> Self {
        Self::new()
    }
}

impl FakeReader {
    pub fn new() -> Self {
        FakeReader { started: Instant::now(), deleted: Mutex::new(HashSet::new()), reset: Mutex::new(HashMap::new()) }
    }

    fn part(&self, topic: &str, partition: i32) -> Result<(i64, i64, f64)> {
        // Step 1: find topic in demo table
        let (_, rate, parts) = TOPICS.iter().find(|t| t.0 == topic).ok_or_else(|| anyhow!("unknown topic {topic}"))?;
        // Step 2: find partition's low and base offset
        let (low, base) = *parts.get(usize::try_from(partition)?).ok_or_else(|| anyhow!("unknown partition {topic}/{partition}"))?;
        // Step 3: split topic rate across partitions
        let per_part = rate / parts.len() as f64;
        // Step 4: high offset grows with elapsed time
        Ok((low, base + (per_part * self.started.elapsed().as_secs_f64()) as i64, per_part))
    }

    fn message(&self, topic: &str, partition: i32, o: i64, high: i64, per_part: f64) -> RawMessage {
        // Step 1: make deterministic hash from offset
        let h = mix(o as u64 ^ ((partition as u64) << 48) ^ (topic.len() as u64) << 56);
        let n = 48_211 + o;
        // Step 2: older offsets get older timestamps
        let age_ms = ((high - o) as f64 * 1000.0 / per_part) as i64;
        // Step 3: pick key/value by topic, offset
        let (key, value, ctype): (String, Vec<u8>, &str) = if topic.starts_with("__") {
            (String::new(), [&[0xff][..], &h.to_le_bytes()].concat(), "application/octet-stream")
        } else {
            match o % 10 {
                3 => (format!("{topic}-{n}"), format!("retry scheduled for {topic}-{n}, attempt {}", h % 5 + 1).into_bytes(), "text/plain"),
                7 => (format!("{topic}-{n}"), [&[0xff][..], &h.to_le_bytes()].concat(), "application/octet-stream"),
                _ => {
                    let (key, v) = match topic {
                        "orders" => (
                            format!("order-{n}"),
                            serde_json::json!({"orderId": format!("order-{n}"), "customer": format!("c-{}", h % 900 + 100), "total": (h % 50_000) as f64 / 100.0,
                                "status": pick(&["NEW", "PAID", "SHIPPED"], h), "items": [{"sku": format!("sku-{}", h % 50), "qty": h % 4 + 1}]}),
                        ),
                        "payments" => (
                            format!("pay-{n}"),
                            serde_json::json!({"paymentId": format!("pay-{n}"), "orderId": format!("order-{}", n - h as i64 % 5), "amount": (h % 90_000) as f64 / 100.0,
                                "currency": "EUR", "method": pick(&["card", "sepa", "wallet"], h)}),
                        ),
                        _ => (format!("sku-{}", o % 50), serde_json::json!({"sku": format!("sku-{}", o % 50), "stock": h % 500, "warehouse": "eu-1"})),
                    };
                    (key, v.to_string().into_bytes(), "application/json")
                }
            }
        };
        // Step 4: wrap in message with headers
        RawMessage {
            offset: o,
            timestamp_ms: Some(now_ms() - age_ms),
            key: if key.is_empty() { None } else { Some(key.into_bytes()) },
            value: Some(value),
            headers: vec![("trace-id".into(), Some(format!("tr-{:08x}", h as u32).into_bytes())), ("content-type".into(), Some(ctype.as_bytes().to_vec()))],
        }
    }
}

impl ClusterReader for FakeReader {
    fn snapshot(&self) -> Result<RawSnapshot> {
        // Step 1: helper returns partition low/high
        let high_of = |t: &str, p: i32| self.part(t, p).map(|x| (x.0, x.1));
        // Step 2: build topics with leader, replicas, ISR
        let mut topics = Vec::new();
        for (name, _, parts) in TOPICS {
            let mut partitions = Vec::new();
            for i in 0..parts.len() as i32 {
                let (low, high) = high_of(name, i)?;
                let leader = i % 3 + 1;
                let mut replicas = vec![leader, leader % 3 + 1, (leader + 1) % 3 + 1];
                // demo: orders/0 is replicated 100x so the table has a wide replica list
                if *name == "orders" && i == 0 {
                    replicas = (1..=100).collect();
                }
                // demo: orders/2 has lost a follower, so the under-replicated flag has something to show
                // demo: every 17th clickstream partition has lost a follower too
                let isr = if (*name == "orders" && i == 2) || (*name == "clickstream" && i % 17 == 5) { replicas[..2].to_vec() } else { replicas.clone() };
                partitions.push(RawPartition { id: i, low, high, leader, replicas, isr });
            }
            topics.push(RawTopic { name: name.to_string(), partitions });
        }
        // small wobble so the demo lag moves a little between polls
        // Step 3: wobble makes demo lag move
        let wobble = (self.started.elapsed().as_secs() % 4) as i64 * 3;
        // Step 4: committed offset = high minus lag
        let mut groups = Vec::new();
        let deleted = self.deleted.lock().map_err(|_| poisoned())?;
        let reset = self.reset.lock().map_err(|_| poisoned())?;
        for (id, state, members_n, subs) in GROUPS.iter().filter(|g| !deleted.contains(g.0)) {
            let mut committed = Vec::new();
            for (topic, lags) in *subs {
                for (i, lag) in lags.iter().enumerate() {
                    let (low, high) = high_of(topic, i as i32)?;
                    let offset = lag.map(|l| (high - l - wobble).max(low));
                    committed.push(RawCommitted { topic: topic.to_string(), partition: i as i32, offset });
                }
            }
            // members share the committed partitions round-robin
            let members = (0..*members_n)
                .map(|m| Member {
                    id: format!("{id}-client-{}-{:04x}", m + 1, mix((id.len() * 31 + m) as u64) as u16),
                    client_id: format!("{id}-client-{}", m + 1),
                    host: format!("/10.0.1.{}", 10 + m),
                    assignment: committed
                        .iter()
                        .skip(m)
                        .step_by(*members_n)
                        .map(|c| MemberPartition { topic: c.topic.clone(), partition: c.partition })
                        .collect(),
                })
                .collect();
            // offsets reset through `commit_offsets` replace the seeded ones
            for ((_, topic, partition), offset) in reset.iter().filter(|(k, _)| k.0 == *id) {
                match committed.iter_mut().find(|c| c.topic == *topic && c.partition == *partition) {
                    Some(c) => c.offset = Some(*offset),
                    None => committed.push(RawCommitted { topic: topic.clone(), partition: *partition, offset: Some(*offset) }),
                }
            }
            groups.push(RawGroup { id: id.to_string(), state: state.to_string(), assignor: if *members_n == 0 { "" } else if *members_n > 2 { "cooperative-sticky" } else { "range" }.to_string(), members, committed });
        }
        Ok(RawSnapshot { cluster: "demo".into(), brokers: 3, broker_list: (1..=3).map(|id| Broker { id, host: format!("broker-{id}.demo"), port: 9092 }).collect(), taken_at_ms: now_ms(), topics, groups })
    }

    fn read_messages(&self, topic: &str, partition: i32, from: i64, limit: usize) -> Result<Vec<RawMessage>> {
        // Step 1: get partition offsets and rate
        let (low, high, per_part) = self.part(topic, partition)?;
        let mut out = Vec::new();
        // Step 2: start at from, not below low
        let mut o = from.max(low);
        // Step 3: generate messages, skip compacted offsets
        while o < high && out.len() < limit {
            if !compacted(topic, partition, o) {
                out.push(self.message(topic, partition, o, high, per_part));
            }
            o += 1;
        }
        Ok(out)
    }

    fn offsets_for_times(&self, topic: &str, partitions: &[i32], ts_ms: i64) -> Result<Vec<(i32, Option<i64>)>> {
        // Step 1: per partition, offsets grow at the partition rate (see `message`)
        partitions
            .iter()
            .map(|&p| {
                let (low, high, per_part) = self.part(topic, p)?;
                // Step 2: steps back from `high` = age / spacing, clamped to what is retained
                let back = ((now_ms() - ts_ms) as f64 * per_part / 1000.0).ceil() as i64;
                Ok((p, (back > 0).then(|| (high - back).max(low))))
            })
            .collect()
    }

    fn topic_configs(&self, topic: &str) -> Result<Vec<RawConfig>> {
        // Step 1: check topic exists
        TOPICS.iter().find(|t| t.0 == topic).ok_or_else(|| anyhow!("unknown topic {topic}"))?;
        // Step 2: defaults, with this topic's overrides on top
        let over = CONFIG_OVERRIDES.iter().find(|o| o.0 == topic).map_or(&[][..], |o| o.1);
        Ok(CONFIG_DEFAULTS
            .iter()
            .map(|&(name, value, source)| match over.iter().find(|o| o.0 == name) {
                Some(o) => RawConfig { name: name.into(), value: Some(o.1.into()), source: ConfigOrigin::Topic, sensitive: false },
                None => RawConfig { name: name.into(), value: Some(value.into()), source, sensitive: false },
            })
            .collect())
    }

    // validates and reports a plausible position but does not store the record, so it never appears in the demo reads.
    fn delete_group(&self, group: &str) -> Result<()> {
        let mut deleted = self.deleted.lock().map_err(|_| poisoned())?;
        if !GROUPS.iter().any(|g| g.0 == group) || !deleted.insert(group.to_string()) {
            return Err(anyhow!("unknown group {group}"));
        }
        Ok(())
    }

    // validates group, topic and every partition before storing anything; the demo never refuses a single partition.
    fn commit_offsets(&self, group: &str, topic: &str, offsets: &[(i32, i64)]) -> Result<Vec<(i32, Option<String>)>> {
        if !GROUPS.iter().any(|g| g.0 == group) || self.deleted.lock().map_err(|_| poisoned())?.contains(group) {
            return Err(anyhow!("unknown group {group}"));
        }
        for &(p, _) in offsets {
            self.part(topic, p)?;
        }
        let mut reset = self.reset.lock().map_err(|_| poisoned())?;
        for &(p, o) in offsets {
            reset.insert((group.to_string(), topic.to_string(), p), o);
        }
        Ok(offsets.iter().map(|&(p, _)| (p, None)).collect())
    }

    fn produce(&self, topic: &str, partition: Option<i32>, key: Option<&str>, _headers: &[(String, String)], _payload: &str) -> Result<Produced> {
        // Step 1: check topic exists, count partitions
        let n = TOPICS.iter().find(|t| t.0 == topic).ok_or_else(|| anyhow!("unknown topic {topic}"))?.2.len() as u64;
        // Step 2: choose partition: given, key hash, or 0
        let partition = match (partition, key) {
            (Some(p), _) => p,
            (None, Some(k)) => (mix(k.bytes().fold(0u64, |h, b| h.wrapping_mul(31).wrapping_add(b as u64))) % n) as i32,
            (None, None) => 0,
        };
        // Step 3: report next offset as position
        let (_, high, _) = self.part(topic, partition)?;
        Ok(Produced { partition, offset: high })
    }
}
