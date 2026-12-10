//! Lag history for `lag_trend`: a bounded ring buffer per group, fed by every polled snapshot, dropped with the connection.

use crate::Group;
use std::collections::{HashMap, VecDeque};

/// ponytail: 360 samples per group (30 min at a 5 s poll) and per-partition lag kept in each sample; use a coarser step for older samples if big clusters make this heavy.
pub const MAX_SAMPLES: usize = 360;

#[derive(Clone, Debug, PartialEq)]
pub struct Sample {
    pub at_ms: i64,
    /// total lag of the group
    pub lag: i64,
    /// (topic, partition, lag)
    pub parts: Vec<(String, i32, i64)>,
}

#[derive(Default)]
pub struct History {
    polls: usize,
    last_at_ms: i64,
    groups: HashMap<String, VecDeque<Sample>>,
}

impl History {
    /// Add one poll. Out-of-order polls (overlapping requests) are dropped.
    pub fn record(&mut self, at_ms: i64, groups: &[Group]) {
        // Step 1: count the poll, so rates are known to be real
        self.polls += 1;
        self.last_at_ms = self.last_at_ms.max(at_ms);
        // Step 2: keep one sample per group, newest last
        for g in groups {
            let q = self.groups.entry(g.id.clone()).or_default();
            if q.back().is_some_and(|s| s.at_ms >= at_ms) {
                continue;
            }
            if q.len() == MAX_SAMPLES {
                q.pop_front();
            }
            q.push_back(Sample {
                at_ms,
                lag: g.lag.values().sum(),
                parts: g.partitions.iter().map(|p| (p.topic.clone(), p.partition, p.lag)).collect(),
            });
        }
        // Step 3: forget groups that are gone
        self.groups.retain(|id, _| groups.iter().any(|g| &g.id == id));
    }

    /// Polls recorded since the connection opened; 0 means the write rates are not measured yet.
    pub fn polls(&self) -> usize {
        self.polls
    }

    /// Time of the newest poll (the `asOf` of every tool answer).
    pub fn last_at(&self) -> i64 {
        self.last_at_ms
    }

    pub fn samples(&self, group: &str) -> Vec<Sample> {
        self.groups.get(group).map_or_else(Vec::new, |q| q.iter().cloned().collect())
    }
}

/// Change per minute between the first and last point `(at_ms, value)`; None with fewer than two points or no time between them.
/// ponytail: endpoints only, so one noisy poll at either end skews it; fit a line if that bites.
pub fn slope_per_min(points: &[(i64, i64)]) -> Option<f64> {
    let (a, b) = (points.first()?, points.last()?);
    (b.0 > a.0).then(|| (b.1 - a.1) as f64 / ((b.0 - a.0) as f64 / 60_000.0))
}
