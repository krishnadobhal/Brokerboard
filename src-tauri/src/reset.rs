//! Reset a consumer group's committed offsets (a write, gated behind Allow writes in `lib.rs`).
//! The plan is a pure function so it can be tested without a broker; `preview` is read-only and
//! `apply` recomputes the plan itself (never trusting client-sent offsets) before committing.
use crate::model::RawSnapshot;
use crate::reader::ClusterReader;
use anyhow::{anyhow, Result};
use serde::{Deserialize, Serialize};

/// Most partitions one reset may name (the UI picks from one topic's partitions).
pub const MAX_RESET_PARTITIONS: usize = 500;
/// The only group state a reset is allowed in: no member owns a partition.
const EMPTY_STATE: &str = "Empty";

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ResetMode {
    Earliest,
    Latest,
    /// First offset whose timestamp is >= `ts_ms` (log end when nothing is that new, like seek-to-time).
    Time {
        #[serde(rename = "tsMs")]
        ts_ms: i64,
    },
}

/// One partition of the topic as the group sees it. `current` None = nothing committed.
#[derive(Clone, Debug, PartialEq)]
pub struct PartitionOffsets {
    pub partition: i32,
    pub current: Option<i64>,
    pub low: i64,
    pub high: i64,
}

/// A group's state and its view of one topic.
#[derive(Clone, Debug, PartialEq)]
pub struct GroupTopicState {
    pub state: String,
    pub members: usize,
    pub partitions: Vec<PartitionOffsets>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanRow {
    pub partition: i32,
    pub current: Option<i64>,
    pub new: i64,
    /// The wanted offset was outside [low, high] and was pulled back in.
    pub clamped: bool,
    /// `new - current`; None when nothing was committed.
    pub delta: Option<i64>,
    /// Messages the group will read again.
    pub replayed: i64,
    /// Messages the group will never read.
    pub skipped: i64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResetPreview {
    pub group_state: String,
    pub members: usize,
    pub rows: Vec<PlanRow>,
    /// Id of the connection this was read from; filled in by `lib.rs` and sent back with the reset.
    pub connection: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResetOutcome {
    pub partition: i32,
    pub new_offset: i64,
    pub error: Option<String>,
}

/// The new offset per partition, in input order. `at_time` is the offset-at-time lookup for
/// `Time` (None or missing = log end, same fallback as seek-to-time).
pub fn plan(mode: &ResetMode, parts: &[PartitionOffsets], at_time: &[(i32, Option<i64>)]) -> Vec<PlanRow> {
    parts
        .iter()
        .map(|p| {
            let wanted = match mode {
                ResetMode::Earliest => p.low,
                ResetMode::Latest => p.high,
                ResetMode::Time { .. } => at_time.iter().find(|t| t.0 == p.partition).and_then(|t| t.1).unwrap_or(p.high),
            };
            let new = wanted.clamp(p.low, p.high);
            // no committed offset counts from `low`, like lag; an expired one counts from the nearest end
            let from = p.current.unwrap_or(p.low).clamp(p.low, p.high);
            PlanRow {
                partition: p.partition,
                current: p.current,
                new,
                clamped: new != wanted,
                delta: p.current.map(|c| new - c),
                replayed: (from - new).max(0),
                skipped: (new - from).max(0),
            }
        })
        .collect()
}

/// A group's state and its view of `topic`, from a full snapshot (the default for readers
/// that have no cheaper way).
pub fn state_from_snapshot(snap: &RawSnapshot, group: &str, topic: &str) -> Result<GroupTopicState> {
    let g = snap.groups.iter().find(|g| g.id == group).ok_or_else(|| anyhow!("unknown group {group}"))?;
    let t = snap.topics.iter().find(|t| t.name == topic).ok_or_else(|| anyhow!("unknown topic {topic}"))?;
    let partitions = t
        .partitions
        .iter()
        .map(|p| PartitionOffsets {
            partition: p.id,
            current: g.committed.iter().find(|c| c.topic == topic && c.partition == p.id).and_then(|c| c.offset),
            low: p.low,
            high: p.high,
        })
        .collect();
    Ok(GroupTopicState { state: g.state.clone(), members: g.members.len(), partitions })
}

/// Read-only: the group's state and what the reset would do to `partitions` of `topic`.
pub fn preview(reader: &dyn ClusterReader, group: &str, topic: &str, partitions: &[i32], mode: &ResetMode) -> Result<ResetPreview> {
    // Step 1: validate what the UI sent
    if group.trim().is_empty() {
        return Err(anyhow!("group name is empty"));
    }
    if topic.trim().is_empty() {
        return Err(anyhow!("topic name is empty"));
    }
    if partitions.is_empty() {
        return Err(anyhow!("no partitions selected"));
    }
    if partitions.len() > MAX_RESET_PARTITIONS {
        return Err(anyhow!("too many partitions (max {MAX_RESET_PARTITIONS})"));
    }
    if matches!(mode, ResetMode::Time { ts_ms } if *ts_ms < 0) {
        return Err(anyhow!("timestamp must not be negative"));
    }
    let mut wanted = partitions.to_vec();
    wanted.sort_unstable();
    wanted.dedup();
    // Step 2: the group's offsets and the log bounds, then keep only the chosen partitions
    let mut state = reader.group_topic_state(group, topic)?;
    let mut chosen = pick(&state, topic, &wanted)?;
    // Step 3: time mode asks the broker where that moment is
    let mut at_time = Vec::new();
    if let ResetMode::Time { ts_ms } = mode {
        at_time = reader.offsets_for_times(topic, &wanted, *ts_ms)?;
        // the log grew since the bounds were read: a lookup past the old end is real, so read the bounds again once
        // rather than clamping it back (anything still past the new end is clamped and flagged)
        let grew = chosen.iter().any(|p| at_time.iter().any(|t| t.0 == p.partition && t.1.is_some_and(|o| o > p.high)));
        if grew {
            state = reader.group_topic_state(group, topic)?;
            chosen = pick(&state, topic, &wanted)?;
            // a partition with no match may have gained one since: ask again rather than falling back to the new end
            let unresolved: Vec<i32> = at_time.iter().filter(|t| t.1.is_none()).map(|t| t.0).collect();
            if !unresolved.is_empty() {
                at_time.retain(|t| t.1.is_some());
                at_time.extend(reader.offsets_for_times(topic, &unresolved, *ts_ms)?);
            }
        }
    }
    Ok(ResetPreview { group_state: state.state, members: state.members, rows: plan(mode, &chosen, &at_time), connection: 0 })
}

fn pick(state: &GroupTopicState, topic: &str, wanted: &[i32]) -> Result<Vec<PartitionOffsets>> {
    wanted
        .iter()
        .map(|p| state.partitions.iter().find(|o| o.partition == *p).cloned().ok_or_else(|| anyhow!("{topic} has no partition {p}")))
        .collect()
}

/// The write: refuses unless the group is Empty, recomputes the plan, commits it, and reports
/// every partition separately so a partial failure can be retried.
pub fn apply(reader: &dyn ClusterReader, group: &str, topic: &str, partitions: &[i32], mode: &ResetMode) -> Result<Vec<ResetOutcome>> {
    let p = preview(reader, group, topic, partitions, mode)?;
    if p.group_state != EMPTY_STATE {
        return Err(anyhow!("{group}: NonEmptyGroup (state {}, {} members)", p.group_state, p.members));
    }
    let offsets: Vec<(i32, i64)> = p.rows.iter().map(|r| (r.partition, r.new)).collect();
    let results = reader.commit_offsets(group, topic, &offsets)?;
    Ok(offsets
        .iter()
        .map(|&(partition, new_offset)| ResetOutcome {
            partition,
            new_offset,
            error: match results.iter().find(|r| r.0 == partition) {
                Some((_, e)) => e.clone(),
                None => Some(format!("{group}: no commit result for partition {partition}")),
            },
        })
        .collect())
}
