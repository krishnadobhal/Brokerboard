//! Load test against a real broker holding millions of messages. Needs Docker and Kafka, so it
//! is `#[ignore]`d. Fill the broker with `loadtest/fill.ps1`, then (from src-tauri):
//!   cargo test --release --test all load -- --ignored --nocapture
//! Env: KAFKA_BOOTSTRAP (localhost:9092), LOAD_TOPIC (load), LOAD_MIN_MESSAGES (2000000).
use kafka_visualizer::kafka::{ConnConfig, Security};
use kafka_visualizer::*;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// The UI polls every 2 s, so a snapshot must come back well inside that.
const SNAPSHOT_P95: Duration = Duration::from_secs(1);
const PAGE_P95: Duration = Duration::from_secs(1);
/// Working-set growth over 100 more polls + page reads once warmed up (a leak shows here)...
const MAX_GROWTH: usize = 50 << 20;
/// ...and the absolute ceiling.
const MAX_RSS: usize = 400 << 20;
const PAGE: usize = 500;

fn env(k: &str, default: &str) -> String {
    std::env::var(k).unwrap_or_else(|_| default.into())
}

fn rss() -> usize {
    memory_stats::memory_stats().expect("memory stats").physical_mem
}

fn p95(v: &mut [Duration]) -> Duration {
    v.sort();
    v[(v.len() * 95).div_ceil(100) - 1]
}

#[test]
#[ignore]
fn real_broker_with_millions_of_messages() {
    let topic = env("LOAD_TOPIC", "load");
    let min: i64 = env("LOAD_MIN_MESSAGES", "2000000").parse().unwrap();
    let state: Shared = Default::default();
    let cfg = ConnConfig { bootstrap_servers: env("KAFKA_BOOTSTRAP", "localhost:9092"), security: Security::Plaintext };
    open(&state, Arc::new(RdkafkaReader::new(cfg)), None).expect("broker reachable (docker compose up, loadtest/fill.ps1)");

    // the data really is there, and the committed-offset path sees the group fill.ps1 left behind
    let s = snapshot(&state, false).unwrap();
    let parts = s.topics.iter().find(|t| t.name == topic).unwrap_or_else(|| panic!("no topic {topic}: run loadtest/fill.ps1")).partitions.clone();
    let total: i64 = parts.iter().map(|p| p.high - p.low).sum();
    assert!(total >= min, "topic has {total} messages, need {min}");
    let lag = s.groups.iter().find(|g| g.id == "load-lagging").and_then(|g| g.lag.get(&topic).copied());
    assert!(matches!(lag, Some(l) if l > 0 && l < total), "group load-lagging should be partly behind, got {lag:?}");

    let (mut snaps, mut pages) = (vec![], vec![]);
    let mut round = |i: usize| {
        let t = Instant::now();
        snapshot(&state, false).unwrap();
        snaps.push(t.elapsed());
        // walk every partition at its start, middle and end
        let p = &parts[i % parts.len()];
        let from = [p.low, (p.low + p.high) / 2, p.high - PAGE as i64][i / parts.len() % 3];
        let t = Instant::now();
        let page = read(&state, &topic, p.id, from, PAGE, "").unwrap();
        pages.push(t.elapsed());
        assert_eq!(page.rows.len(), PAGE, "partition {} from {from}: short page (read budget hit?)", p.id);
    };
    (0..20).for_each(&mut round);
    let warm = rss();
    (20..120).for_each(&mut round);
    let end = rss();

    let (sp, pp) = (p95(&mut snaps), p95(&mut pages));
    eprintln!("{total} messages / {} partitions", parts.len());
    eprintln!("snapshot p95 {sp:?} max {:?} | page p95 {pp:?} max {:?}", snaps.last().unwrap(), pages.last().unwrap());
    eprintln!("rss warm {} MiB -> end {} MiB", warm >> 20, end >> 20);
    assert!(sp <= SNAPSHOT_P95, "snapshot p95 {sp:?}");
    assert!(pp <= PAGE_P95, "page p95 {pp:?}");
    assert!(end.saturating_sub(warm) <= MAX_GROWTH, "rss grew {} MiB over 100 rounds", end.saturating_sub(warm) >> 20);
    assert!(end <= MAX_RSS, "rss {} MiB", end >> 20);
}
