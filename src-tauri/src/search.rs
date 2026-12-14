//! Partition search: newest-first windowed scan.
use crate::{filter_rows, to_page_with, ClusterReader, KeyAs, Row};
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

pub const MAX_MATCHES: usize = 200;
pub const MAX_SCANNED: i64 = 200_000;
pub const WINDOW: i64 = 500;
pub const BUDGET_SECS: u64 = 60;

/// Why a scan ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Stop {
    Finished,
    MatchCap,
    ScanCap,
    Budget,
    Cancelled,
    /// a broker read failed; `next` is where to retry
    Failed,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SearchEvent {
    Matches { rows: Vec<Row> },
    Progress { scanned: i64, matches: usize },
    Done { reason: Stop, next: Option<i64> },
}

/// An event tagged with its job id.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Envelope {
    pub job_id: String,
    #[serde(flatten)]
    pub event: SearchEvent,
}

/// Limits; the constants are the defaults.
pub struct Caps {
    pub max_matches: usize,
    pub max_scanned: i64,
    pub window: i64,
    pub budget: Duration,
}

impl Default for Caps {
    fn default() -> Self {
        Caps { max_matches: MAX_MATCHES, max_scanned: MAX_SCANNED, window: WINDOW, budget: Duration::from_secs(BUDGET_SECS) }
    }
}

#[allow(clippy::too_many_arguments)]
pub fn scan(
    reader: &dyn ClusterReader,
    topic: &str,
    partition: i32,
    low: i64,
    high: i64,
    query: &str,
    key_as: KeyAs,
    before: Option<i64>,
    cancel: &AtomicBool,
    emit: &mut dyn FnMut(SearchEvent),
    caps: &Caps,
) -> anyhow::Result<()> {
    let started = Instant::now();
    // top = exclusive upper bound, moves down
    let mut top = before.map_or(high, |b| b.min(high));
    let (mut scanned, mut found) = (0i64, 0usize);
    let done = |emit: &mut dyn FnMut(SearchEvent), reason, next| emit(SearchEvent::Done { reason, next });
    while top > low {
        // Step 1: stop checks before each window
        if cancel.load(Ordering::SeqCst) {
            return Ok(done(emit, Stop::Cancelled, Some(top)));
        }
        if started.elapsed() >= caps.budget {
            return Ok(done(emit, Stop::Budget, Some(top)));
        }
        // Step 2: read the window, tolerating short pages
        let start = (top - caps.window.max(1)).max(low);
        let mut raw = Vec::new();
        let mut cur = start;
        while cur < top {
            // stop checks apply to short pages too; the window is dropped and `top` stays the retry point
            if cancel.load(Ordering::SeqCst) {
                return Ok(done(emit, Stop::Cancelled, Some(top)));
            }
            if started.elapsed() >= caps.budget {
                return Ok(done(emit, Stop::Budget, Some(top)));
            }
            let got = match reader.read_messages(topic, partition, cur, (top - cur) as usize) {
                Ok(g) => g,
                Err(e) => {
                    eprintln!("search read failed: {e:#}");
                    return Ok(done(emit, Stop::Failed, Some(top)));
                }
            };
            let Some(last) = got.last().map(|m| m.offset) else {
                // ponytail: an empty read after progress is taken as the window's end (trailing markers or gaps);
                // an empty first read is a timeout, so retry later instead of skipping the window.
                if cur == start {
                    return Ok(done(emit, Stop::Failed, Some(top)));
                }
                break;
            };
            // always advance past the last offset
            cur = (last + 1).max(cur + 1);
            raw.extend(got.into_iter().filter(|m| m.offset < top));
        }
        // Step 3: filter, newest first, cap matches
        let mut rows = filter_rows(to_page_with(raw, start, key_as).rows, query);
        rows.reverse();
        let room = caps.max_matches - found;
        let mut kept = 0;
        let mut cut = None;
        for (i, r) in rows.iter().enumerate() {
            if let Row::Message(m) = r {
                kept += 1;
                if kept == room {
                    cut = Some((i + 1, m.offset));
                    break;
                }
            }
        }
        if let Some((n, _)) = cut {
            rows.truncate(n);
        } else {
            kept = rows.iter().filter(|r| matches!(r, Row::Message(_))).count();
        }
        found += kept;
        scanned += top - start;
        top = start;
        if !rows.is_empty() {
            emit(SearchEvent::Matches { rows });
        }
        emit(SearchEvent::Progress { scanned, matches: found });
        // Step 4: match and scan caps
        if let Some((_, off)) = cut {
            return Ok(done(emit, Stop::MatchCap, Some(off)));
        }
        if scanned >= caps.max_scanned && top > low {
            return Ok(done(emit, Stop::ScanCap, Some(top)));
        }
    }
    done(emit, Stop::Finished, None);
    Ok(())
}
