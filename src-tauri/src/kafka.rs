//! Real cluster access through librdkafka. Reads (metadata, watermarks, group listing,
//! committed-offset fetch, topic config describe, group-less consumers that are only ever assigned)
//! except `produce` (one explicit user-initiated record), `delete_group` and `commit_offsets` (reset a group's offsets); the UI gates all three behind Allow writes.
use crate::model::*;
use crate::reader::ClusterReader;
use crate::reset::{GroupTopicState, PartitionOffsets};
use anyhow::{anyhow, Result};
use rdkafka::admin::{AdminClient, AdminOptions, ConfigSource, ResourceSpecifier};
use rdkafka::client::DefaultClientContext;
use rdkafka::consumer::{BaseConsumer, CommitMode, Consumer};
use rdkafka::error::KafkaError;
use rdkafka::message::{Header, Headers, OwnedHeaders};
use rdkafka::producer::{BaseProducer, BaseRecord, DeliveryResult, Producer, ProducerContext};
use rdkafka::ClientContext;
use std::sync::mpsc::{channel, Sender};
use rdkafka::{ClientConfig, Message, Offset, TopicPartitionList};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::time::{Duration, Instant};

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnConfig {
    pub bootstrap_servers: String,
    pub security: Security,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Security {
    Plaintext,
    /// TLS, no SASL
    Ssl,
    SaslPlaintext { mechanism: SaslMechanism, username: String, password: String },
    SaslSsl { mechanism: SaslMechanism, username: String, password: String },
}

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SaslMechanism {
    Plain,
    ScramSha256,
    ScramSha512,
}

/// Connection settings for every client we create. `ssl.ca.location` is left unset on purpose:
/// on Windows librdkafka then uses the system Root store.
pub fn client_config(cfg: &ConnConfig) -> ClientConfig {
    // Step 1: set brokers and client id
    let mut c = ClientConfig::new();
    c.set("bootstrap.servers", &cfg.bootstrap_servers);
    c.set("client.id", "kafka-visualizer");
    // Step 2: helper to set SASL login
    let sasl =|c: &mut ClientConfig, m: &SaslMechanism, user: &str, pass: &str| {
        let m = match m {
            SaslMechanism::Plain => "PLAIN",
            SaslMechanism::ScramSha256 => "SCRAM-SHA-256",
            SaslMechanism::ScramSha512 => "SCRAM-SHA-512",
        };
        c.set("sasl.mechanisms", m).set("sasl.username", user).set("sasl.password", pass);
    };
    // Step 3: pick protocol per security type
    match &cfg.security {
        Security::Plaintext => {
            c.set("security.protocol", "plaintext");
        }
        Security::Ssl => {
            c.set("security.protocol", "ssl");
        }
        Security::SaslPlaintext { mechanism, username, password } => {
            c.set("security.protocol", "sasl_plaintext");
            sasl(&mut c, mechanism, username, password);
        }
        Security::SaslSsl { mechanism, username, password } => {
            c.set("security.protocol", "sasl_ssl");
            sasl(&mut c, mechanism, username, password);
        }
    }
    c
}

/// Hands each delivery report back to the `produce` call that sent it.
struct Delivery;
impl ClientContext for Delivery {}
impl ProducerContext for Delivery {
    type DeliveryOpaque = Box<Sender<Result<Produced, String>>>;
    fn delivery(&self, result: &DeliveryResult<'_>, tx: Self::DeliveryOpaque) {
        // Step 1: wrap result as offset or error
        // Step 2: send it back to caller
        let _ = tx.send(match result {
            Ok(m) => Ok(Produced { partition: m.partition(), offset: m.offset() }),
            Err((e, _)) => Err(e.to_string()),
        });
    }
}

const READ_BUDGET: Duration = Duration::from_millis(1500);

/// `budget`, cut to what is left of the running MCP tool call's deadline (a dropped call must not keep a broker wait going); an error once it is spent.
pub fn within_deadline(budget: Duration) -> Result<Duration> {
    let Some(end) = crate::chat::mcp::deadline() else { return Ok(budget) };
    let left = end.saturating_duration_since(Instant::now());
    if left.is_zero() {
        return Err(anyhow!("the call ran out of time"));
    }
    Ok(budget.min(left))
}

pub struct RdkafkaReader {
    cfg: ConnConfig,
    timeout: Duration,
    connect_timeout: Duration,
}

impl RdkafkaReader {
    pub fn new(cfg: ConnConfig) -> Self {
        RdkafkaReader { cfg, timeout: Duration::from_secs(10), connect_timeout: Duration::from_secs(30) }
    }

    /// Per-request timeout for metadata/offset calls, and how long a broker connection may take to set up.
    pub fn with_timeouts(mut self, request_secs: u64, connect_secs: u64) -> Self {
        self.timeout = Duration::from_secs(request_secs.max(1));
        self.connect_timeout = Duration::from_secs(connect_secs.max(1));
        self
    }

    /// A consumer that never commits or stores offsets. `group` is only set to *query* that
    /// group's committed offsets; nothing ever subscribes on a consumer, and only the group-less
    /// reader (placeholder group id) assigns.
    fn consumer(&self, group: Option<&str>) -> Result<BaseConsumer> {
        // Step 1: start from base client config
        let mut c = client_config(&self.cfg);
        // Step 2: set connection timeout
        c.set("socket.connection.setup.timeout.ms", self.connect_timeout.as_millis().to_string());
        // Step 3: turn off all offset commits
        c.set("enable.auto.commit", "false").set("enable.auto.offset.store", "false");
        // librdkafka refuses `assign` ("Unknown group") without a group.id; we only assign, so it never joins or commits.
        c.set("group.id", group.unwrap_or("kafka-visualizer-reader"));
        Ok(c.create()?)
    }

    /// What `group` has committed, for every partition of the topics it has committed anything in.
    fn committed(&self, group: &str, topics: &[RawTopic]) -> Result<Vec<RawCommitted>> {
        // Step 1: list every topic-partition to query
        let mut tpl = TopicPartitionList::new();
        for t in topics {
            for p in &t.partitions {
                tpl.add_partition(&t.name, p.id);
            }
        }
        // Step 2: ask broker for group's offsets
        let res =self.consumer(Some(group))?.committed_offsets(tpl, self.timeout)?;
        let all: Vec<RawCommitted> = res
            .elements()
            .iter()
            .map(|e| RawCommitted {
                topic: e.topic().to_string(),
                partition: e.partition(),
                offset: match e.offset() {
                    Offset::Offset(n) if n >= 0 => Some(n),
                    _ => None,
                },
            })
            .collect();
        // Step 3: keep only topics group consumed
        let consumed: BTreeSet<String> = all.iter().filter(|c| c.offset.is_some()).map(|c| c.topic.clone()).collect();
        Ok(all.into_iter().filter(|c| consumed.contains(&c.topic)).collect())
    }
}

impl ClusterReader for RdkafkaReader {
    // : a producer per send (fine for hand-sent records); keep one around if bulk producing is ever added.
    fn produce(&self, topic: &str, partition: Option<i32>, key: Option<&str>, headers: &[(String, String)], payload: &str) -> Result<Produced> {
        // Step 1: build config with timeouts
        let mut c = client_config(&self.cfg);
        c.set("socket.connection.setup.timeout.ms", self.connect_timeout.as_millis().to_string());
        c.set("message.timeout.ms", self.timeout.as_millis().to_string());
        // Step 2: create producer plus reply channel
        let p: BaseProducer<Delivery> = c.create_with_context(Delivery)?;
        let (tx, rx) = channel();
        // Step 3: build record with optional key, partition
        let mut rec = BaseRecord::with_opaque_to(topic, Box::new(tx)).payload(payload);
        if let Some(k) = key {
            rec = rec.key(k);
        }
        if let Some(part) = partition {
            rec = rec.partition(part);
        }
        if !headers.is_empty() {
            rec = rec.headers(headers.iter().fold(OwnedHeaders::new(), |h, (k, v)| h.insert(Header { key: k, value: Some(v.as_str()) })));
        }
        // Step 4: queue record for sending
        p.send(rec).map_err(|(e, _)| anyhow!(e))?;
        // Step 5: wait until broker acknowledges
        p.flush(self.timeout)?;
        // Step 6: read delivery report result
        rx.try_recv().map_err(|_| anyhow!("no delivery report within {}s", self.timeout.as_secs()))?.map_err(|e| anyhow!(e))
    }

    // explicit, opt-in delete-group action; the broker decides (a non-empty group is refused with NON_EMPTY_GROUP)
    fn delete_group(&self, group: &str) -> Result<()> {
        let mut c = client_config(&self.cfg);
        c.set("socket.connection.setup.timeout.ms", self.connect_timeout.as_millis().to_string());
        let admin: AdminClient<DefaultClientContext> = c.create()?;
        let opts = AdminOptions::new().request_timeout(Some(self.timeout));
        let res = tauri::async_runtime::block_on(admin.delete_groups(&[group], &opts))?;
        match res.into_iter().next() {
            Some(Ok(_)) => Ok(()),
            Some(Err((g, code))) => Err(anyhow!("{g}: {code:?}")),
            None => Err(anyhow!("no result returned for group {group}")),
        }
    }

    // explicit, opt-in reset: a consumer with the group's id commits the new offsets. It never subscribes or
    // polls, so it does not join the group. One sync commit per partition, so a failure names its partition.
    // The whole reset gets `self.timeout`: each sync commit's socket wait is capped to it, and once it is spent the
    // remaining partitions are reported as timed out (earlier results are kept) instead of waiting again.
    fn commit_offsets(&self, group: &str, topic: &str, offsets: &[(i32, i64)]) -> Result<Vec<(i32, Option<String>)>> {
        let mut cfg = client_config(&self.cfg);
        cfg.set("socket.connection.setup.timeout.ms", self.connect_timeout.as_millis().to_string());
        cfg.set("enable.auto.commit", "false").set("enable.auto.offset.store", "false").set("group.id", group);
        cfg.set("socket.timeout.ms", self.timeout.as_millis().clamp(10, 300_000).to_string());
        let c: BaseConsumer = cfg.create()?;
        let end = Instant::now() + self.timeout;
        offsets
            .iter()
            .map(|&(p, o)| {
                if Instant::now() >= end {
                    return Ok((p, Some(format!("{group}: timed out after {}s", self.timeout.as_secs()))));
                }
                let mut tpl = TopicPartitionList::new();
                tpl.add_partition_offset(topic, p, Offset::Offset(o))?;
                Ok((p, c.commit(&tpl, CommitMode::Sync).err().map(|e| commit_error(group, &e))))
            })
            .collect()
    }

    // just this group and topic instead of a whole snapshot
    fn group_topic_state(&self, group: &str, topic: &str) -> Result<GroupTopicState> {
        // Step 1: partitions and their bounds
        let c = self.consumer(None)?;
        let md = c.fetch_metadata(Some(topic), self.timeout)?;
        let t = md.topics().iter().find(|t| t.name() == topic && t.error().is_none()).ok_or_else(|| anyhow!("unknown topic {topic}"))?;
        let mut parts = Vec::new();
        for p in t.partitions() {
            let (low, high) = c.fetch_watermarks(topic, p.id(), within_deadline(self.timeout)?)?;
            parts.push(RawPartition { id: p.id(), low, high, leader: p.leader(), replicas: p.replicas().to_vec(), isr: p.isr().to_vec() });
        }
        parts.sort_by_key(|p| p.id);
        // Step 2: the group's state and members (a group the broker does not know is not resettable)
        let list = c.fetch_group_list(Some(group), self.timeout)?;
        let g = list.groups().iter().find(|g| g.name() == group).ok_or_else(|| anyhow!("unknown group {group}"))?;
        // Step 3: what it has committed on this topic
        let committed = self.committed(group, &[RawTopic { name: topic.to_string(), partitions: parts.clone() }])?;
        let partitions = parts
            .iter()
            .map(|p| PartitionOffsets {
                partition: p.id,
                current: committed.iter().find(|c| c.partition == p.id).and_then(|c| c.offset),
                low: p.low,
                high: p.high,
            })
            .collect();
        Ok(GroupTopicState { state: g.state().to_string(), members: g.members().len(), partitions })
    }

    // an admin client per call (opened on demand, dropped after); keep one around if configs are ever polled.
    fn topic_configs(&self, topic: &str) -> Result<Vec<RawConfig>> {
        // Step 1: admin client on the same connection settings
        let mut c = client_config(&self.cfg);
        c.set("socket.connection.setup.timeout.ms", self.connect_timeout.as_millis().to_string());
        let admin: AdminClient<DefaultClientContext> = c.create()?;
        // Step 2: one DescribeConfigs request (changes nothing); the future only waits on the admin thread's reply
        let opts = AdminOptions::new().request_timeout(Some(within_deadline(self.timeout)?));
        let spec = ResourceSpecifier::Topic(topic);
        let res = tauri::async_runtime::block_on(admin.describe_configs([&spec], &opts))?;
        let described = res.into_iter().next().ok_or_else(|| anyhow!("no config returned for {topic}"))?.map_err(|e| anyhow!("{topic}: {e}"))?;
        // Step 3: map entries; a sensitive value is dropped here so it never leaves the backend
        let mut out: Vec<RawConfig> = described
            .entries
            .into_iter()
            .map(|e| RawConfig {
                name: e.name,
                value: if e.is_sensitive { None } else { e.value },
                source: match e.source {
                    ConfigSource::DynamicTopic => ConfigOrigin::Topic,
                    ConfigSource::DynamicBroker | ConfigSource::DynamicDefaultBroker => ConfigOrigin::Broker,
                    ConfigSource::StaticBroker => ConfigOrigin::Static,
                    ConfigSource::Default => ConfigOrigin::Default,
                    ConfigSource::Unknown => ConfigOrigin::Unknown,
                },
                sensitive: e.is_sensitive,
            })
            .collect();
        out.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(out)
    }

    // one watermark round trip per partition and one consumer per group; batch/parallelise if big clusters feel slow.
    fn snapshot(&self) -> Result<RawSnapshot> {
        // Step 1: create consumer, fetch cluster metadata
        let c = self.consumer(None)?;
        let md = c.fetch_metadata(None, self.timeout)?;
        // Step 2: per topic, fetch partition watermarks
        let mut topics = Vec::new();
        for t in md.topics().iter().filter(|t| t.error().is_none()) {
            let mut partitions = Vec::new();
            for p in t.partitions() {
                let (low, high) = c.fetch_watermarks(t.name(), p.id(), self.timeout)?;
                partitions.push(RawPartition { id: p.id(), low, high, leader: p.leader(), replicas: p.replicas().to_vec(), isr: p.isr().to_vec() });
            }
            partitions.sort_by_key(|p| p.id);
            topics.push(RawTopic { name: t.name().to_string(), partitions });
        }
        topics.sort_by(|a, b| a.name.cmp(&b.name));

        // Step 3: list consumer groups, fetch their offsets
        let mut groups = Vec::new();
        for g in c.fetch_group_list(None, self.timeout)?.groups() {
            if !matches!(g.protocol_type(), "" | "consumer") {
                continue;
            }
            // a group we may not describe/fetch (ACLs) just shows without lag instead of failing the snapshot
            let committed = self.committed(g.name(), &topics).unwrap_or_default();
            // assignment bytes only mean something for the consumer protocol; anything else shows no partitions
            let consumer = g.protocol_type() == "consumer";
            let members = g
                .members()
                .iter()
                .map(|m| Member {
                    id: m.id().to_string(),
                    client_id: m.client_id().to_string(),
                    host: m.client_host().to_string(),
                    assignment: m.assignment().filter(|_| consumer).map(parse_assignment).unwrap_or_default(),
                })
                .collect();
            groups.push(RawGroup { id: g.name().to_string(), state: g.state().to_string(), assignor: g.protocol().to_string(), members, committed });
        }

        // Step 4: add name, time, broker list
        let name = self.cfg.bootstrap_servers.split(',').next().unwrap_or("").trim().to_string();
        let taken_at_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0);
        Ok(RawSnapshot { cluster: name, brokers: md.brokers().len(),
            broker_list: {
                let mut b: Vec<Broker> = md.brokers().iter().map(|b| Broker { id: b.id(), host: b.host().to_string(), port: b.port() }).collect();
                b.sort_by_key(|b| b.id);
                b
            },
            taken_at_ms, topics, groups })
    }

    fn offsets_for_times(&self, topic: &str, partitions: &[i32], ts_ms: i64) -> Result<Vec<(i32, Option<i64>)>> {
        // Step 1: one timestamp per partition
        let mut tpl = TopicPartitionList::new();
        for &p in partitions {
            tpl.add_partition_offset(topic, p, Offset::Offset(ts_ms))?;
        }
        // Step 2: ask the broker; End means no message that new
        let got = self.consumer(None)?.offsets_for_times(tpl, within_deadline(self.timeout)?)?;
        Ok(got.elements().iter().map(|e| (e.partition(), if let Offset::Offset(o) = e.offset() { Some(o) } else { None })).collect())
    }

    /// Group-less consumer, manual `assign` at `from`, polled until `limit`, the high watermark,
    /// or a short time budget.
    fn read_messages(&self, topic: &str, partition: i32, from: i64, limit: usize) -> Result<Vec<RawMessage>> {
        // Step 1: get low/high offsets of partition
        let c = self.consumer(None)?;
        let (low, high) = c.fetch_watermarks(topic, partition, within_deadline(self.timeout)?)?;
        // Step 2: clamp start, bail if empty
        let start = from.max(low);
        if limit == 0 || start >= high {
            return Ok(vec![]);
        }
        // Step 3: assign consumer at start offset
        let mut tpl = TopicPartitionList::new();
        tpl.add_partition_offset(topic, partition, Offset::Offset(start))?;
        c.assign(&tpl)?;

        // Step 4: poll until limit, end, or timeout
        let deadline = Instant::now() + within_deadline(READ_BUDGET)?;
        let mut out = Vec::new();
        while out.len() < limit && Instant::now() < deadline {
            match c.poll(Duration::from_millis(100)) {
                None => {}
                Some(Err(e)) if out.is_empty() => return Err(anyhow!(e)),
                Some(Err(_)) => break,
                Some(Ok(m)) => {
                    if m.offset() >= high {
                        break;
                    }
                    out.push(RawMessage {
                        offset: m.offset(),
                        timestamp_ms: m.timestamp().to_millis(),
                        key: m.key().map(<[u8]>::to_vec),
                        value: m.payload().map(<[u8]>::to_vec),
                        headers: m
                            .headers()
                            .map(|h| (0..h.count()).map(|i| h.get(i)).map(|h| (h.key.to_string(), h.value.map(<[u8]>::to_vec))).collect())
                            .unwrap_or_default(),
                    });
                    if m.offset() + 1 >= high {
                        break;
                    }
                }
            }
        }
        Ok(out)
    }
}

/// `{group}: {code}` for a failed commit (same shape as the delete-group error), so the UI can map the code.
pub fn commit_error(group: &str, e: &KafkaError) -> String {
    match e.rdkafka_error_code() {
        Some(code) => format!("{group}: {code:?}"),
        None => format!("{group}: {e}"),
    }
}
