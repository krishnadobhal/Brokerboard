pub mod chat;
pub mod kafka;
pub mod model;
pub mod reader;
pub mod reset;
pub mod search;
pub mod store;

pub use kafka::RdkafkaReader;
pub use model::*;
pub use reader::{ClusterReader, FakeReader};

use kafka::{ConnConfig, Security};
use reset::{ResetMode, ResetOutcome, ResetPreview};
use serde::Serialize;
use std::sync::{Arc, Mutex};
use store::{Keychain, SavedCluster, SavedSecurity, Secrets};
use tauri::{async_runtime::spawn_blocking, Manager};

// ---- connection state ----

pub struct Conn {
    name: String,
    /// unique per `open`: a reset carries it from its preview, so a same-named cluster opened later is refused
    id: u64,
    reader: Arc<dyn ClusterReader>,
    /// previous raw snapshot, for write rates
    prev: Option<RawSnapshot>,
    /// last built snapshot (with rates), what backend searches filter
    last: Option<Snapshot>,
    /// lag samples for the assistant's `lag_trend`; dies with the connection
    history: chat::history::History,
}

static NEXT_CONN_ID: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

/// One cluster at a time; `None` = on the connect screen.
pub type Shared = Arc<Mutex<Option<Conn>>>;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClusterInfo {
    pub cluster: String,
    pub brokers: usize,
}

const MAX_PAGE: usize = 500;
const NOT_CONNECTED: &str = "not connected";
const MAX_PAYLOAD: usize = 1_000_000;

fn err(e: impl std::fmt::Display) -> String {
    format!("{e:#}")
}

pub fn conn_config(c: &SavedCluster, password: &str) -> ConnConfig {
    let sasl = || {
        (
            c.mechanism.unwrap_or(kafka::SaslMechanism::Plain),
            c.username.clone().unwrap_or_default(),
            password.to_string(),
        )
    };
    let security = match c.security {
        SavedSecurity::Plaintext => Security::Plaintext,
        SavedSecurity::Ssl => Security::Ssl,
        SavedSecurity::SaslPlaintext => {
            let (mechanism, username, password) = sasl();
            Security::SaslPlaintext {
                mechanism,
                username,
                password,
            }
        }
        SavedSecurity::SaslSsl => {
            let (mechanism, username, password) = sasl();
            Security::SaslSsl {
                mechanism,
                username,
                password,
            }
        }
    };
    ConnConfig {
        bootstrap_servers: c.bootstrap_servers.clone(),
        security,
    }
}

// ---- command bodies (plain functions so tests need no Tauri runtime) ----

/// Take one snapshot to prove the reader works, then make it the current connection.
/// Blocking: runs a broker round trip.
pub fn open(
    state: &Shared,
    reader: Arc<dyn ClusterReader>,
    name: Option<&str>,
) -> Result<ClusterInfo, String> {
    // Step 1: take a test snapshot from broker
    let raw = reader.snapshot().map_err(err)?;
    // Step 2: build info shown to UI
    let info = ClusterInfo {
        cluster: name.map_or_else(|| raw.cluster.clone(), str::to_string),
        brokers: raw.brokers,
    };
    // Step 3: store connection as current one
    let last = Snapshot { cluster: info.cluster.clone(), ..build_snapshot(None, &raw) };
    let mut history = chat::history::History::default();
    history.record(raw.taken_at_ms, &last.groups);
    *state.lock().unwrap() = Some(Conn { name: info.cluster.clone(), id: NEXT_CONN_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed), reader, last: Some(last), prev: Some(raw), history });
    Ok(info)
}

pub fn connect_demo(state: &Shared) -> Result<ClusterInfo, String> {
    open(state, Arc::new(FakeReader::new()), None)
}

pub fn disconnect(state: &Shared) {
    *state.lock().unwrap() = None;
}

/// Blocking. The lock is not held across the broker call.
pub fn snapshot(state: &Shared, hide: bool) -> Result<Snapshot, String> {
    // Step 1: copy reader and previous snapshot
    let (reader, prev, name) = {
        let g = state.lock().unwrap();
        let c = g.as_ref().ok_or(NOT_CONNECTED)?;
        (c.reader.clone(), c.prev.clone(), c.name.clone())
    };
    // Step 2: fetch fresh data from broker
    let raw = reader.snapshot().map_err(err)?;
    // Step 3: compute lag and rates
    let mut s = build_snapshot(prev.as_ref(), &raw);
    s.cluster = name;
    // Step 4: save as prev and last
    // overlapping polls race on `prev`; last writer wins, rates stay >= 0 either way.
    // a poll that finished after the connection was replaced (same reader = same connection) is dropped.
    if let Some(c) = state.lock().unwrap().as_mut().filter(|c| Arc::ptr_eq(&c.reader, &reader)) {
        c.history.record(raw.taken_at_ms, &s.groups);
        c.prev = Some(raw);
        c.last = Some(s.clone());
    }
    // Step 5: optionally hide internal topics
    Ok(if hide { hide_internal(s) } else { s })
}

fn last_snapshot(state: &Shared) -> Result<Snapshot, String> {
    // Step 1: lock state, clone cached snapshot
    let g = state.lock().unwrap();
    g.as_ref().ok_or(NOT_CONNECTED)?.last.clone().ok_or_else(|| "no snapshot yet".into())
}

/// Filtered topics from the last polled snapshot (no broker call).
pub fn cluster_topics(state: &Shared, f: &TopicFilter) -> Result<Vec<Topic>, String> {
    // Step 1: get cached snapshot topics
    // Step 2: apply query, broker, URP filters
    Ok(filter_topics(last_snapshot(state)?.topics, f))
}

/// Flow search over the last polled snapshot (no broker call).
pub fn search_snapshot(state: &Shared, query: &str, hide: bool) -> Result<Snapshot, String> {
    // Step 1: get cached snapshot
    let s = last_snapshot(state)?;
    // Step 2: hide internal, then search
    Ok(filter_snapshot(if hide { hide_internal(s) } else { s }, query))
}

pub fn read(state: &Shared, topic: &str, partition: i32, from: i64, limit: usize, query: &str) -> Result<MessagePage, String> {
    read_with(state, topic, partition, from, limit, query, KeyAs::Text)
}

/// `read` with keys decoded as `key_as`.
pub fn read_with(
    state: &Shared,
    topic: &str,
    partition: i32,
    from: i64,
    limit: usize,
    query: &str,
    key_as: KeyAs,
) -> Result<MessagePage, String> {
    // Step 1: clone reader, release lock
    let reader = state
        .lock()
        .unwrap()
        .as_ref()
        .ok_or(NOT_CONNECTED)?
        .reader
        .clone();
    // Step 2: read messages, capped at 500
    let raw = reader
        .read_messages(topic, partition, from, limit.min(MAX_PAGE))
        .map_err(err)?;
    // filters this page only; whole-partition search is `search::scan`.
    // Step 3: decode messages, mark offset gaps
    let page = to_page_with(raw, from, key_as);
    // Step 4: filter rows by search text
    Ok(MessagePage { rows: filter_rows(page.rows, query) })
}

/// Blocking. First offset at or after `ts_ms`; None when no message is that new.
pub fn seek_time(state: &Shared, topic: &str, partition: i32, ts_ms: i64) -> Result<Option<i64>, String> {
    // Step 1: clone reader, release lock
    let reader = state.lock().unwrap().as_ref().ok_or(NOT_CONNECTED)?.reader.clone();
    // Step 2: ask the broker for the offset
    let got = reader.offsets_for_times(topic, &[partition], ts_ms).map_err(err)?;
    Ok(got.into_iter().find(|(p, _)| *p == partition).and_then(|(_, o)| o))
}

/// Running partition searches, by job id.
#[derive(Default)]
pub struct SearchState {
    jobs: Arc<Mutex<std::collections::HashMap<String, Arc<std::sync::atomic::AtomicBool>>>>,
    next: std::sync::atomic::AtomicU64,
}

pub type SearchEmit = Arc<dyn Fn(search::Envelope) + Send + Sync>;

impl SearchState {
    /// Cancel any running job, then scan on a blocking thread; returns the job id.
    #[allow(clippy::too_many_arguments)]
    pub fn start(&self, state: &Shared, topic: &str, partition: i32, query: &str, key_as: KeyAs, before: Option<i64>, emit: SearchEmit) -> Result<String, String> {
        use std::sync::atomic::Ordering;
        // Step 1: bounds from the last snapshot, like the chat tools
        let (reader, low, high) = {
            let g = state.lock().unwrap();
            let c = g.as_ref().ok_or(NOT_CONNECTED)?;
            let t = c.last.as_ref().ok_or("no snapshot yet")?.topics.iter().find(|t| t.name == topic).ok_or_else(|| format!("unknown topic {topic}"))?;
            let p = t.partitions.iter().find(|x| x.id == partition).ok_or_else(|| format!("{topic} has no partition {partition}"))?;
            (c.reader.clone(), p.low, p.high)
        };
        // Step 2: one job at a time
        self.cancel_all();
        let id = format!("s{}", self.next.fetch_add(1, Ordering::SeqCst) + 1);
        let flag = Arc::new(std::sync::atomic::AtomicBool::new(false));
        self.jobs.lock().unwrap().insert(id.clone(), flag.clone());
        // Step 3: scan off the caller's thread
        let (jobs, job, topic, query) = (self.jobs.clone(), id.clone(), topic.to_string(), query.to_string());
        spawn_blocking(move || {
            let mut send = |event| emit(search::Envelope { job_id: job.clone(), event });
            if let Err(e) = search::scan(reader.as_ref(), &topic, partition, low, high, &query, key_as, before, &flag, &mut send, &search::Caps::default()) {
                // a failed read still ends the job
                send(search::SearchEvent::Done { reason: search::Stop::Failed, next: None });
                eprintln!("search failed: {e:#}");
            }
            jobs.lock().unwrap().remove(&job);
        });
        Ok(id)
    }

    /// Unknown ids are ignored.
    pub fn cancel(&self, id: &str) {
        if let Some(f) = self.jobs.lock().unwrap().get(id) {
            f.store(true, std::sync::atomic::Ordering::SeqCst);
        }
    }

    /// Cluster switch, disconnect.
    pub fn cancel_all(&self) {
        for f in self.jobs.lock().unwrap().values() {
            f.store(true, std::sync::atomic::Ordering::SeqCst);
        }
    }
}

/// Blocking: one describe-configs round trip. Changes nothing.
pub fn topic_configs(state: &Shared, topic: &str) -> Result<Vec<RawConfig>, String> {
    // Step 1: clone reader, release lock
    let reader = state.lock().unwrap().as_ref().ok_or(NOT_CONNECTED)?.reader.clone();
    // Step 2: ask the broker for the topic's configs
    reader.topic_configs(topic).map_err(err)
}

/// Backend half of the Allow writes switch: refuses unless it is on, whatever the frontend does.
fn require_writes(dir: &std::path::Path) -> Result<(), String> {
    match store::allow_writes(dir) {
        Ok(true) => Ok(()),
        _ => Err("writes are disabled: turn on Allow writes in Settings".into()),
    }
}

pub fn produce(
    dir: &std::path::Path,
    state: &Shared,
    topic: &str,
    partition: Option<i32>,
    key: Option<&str>,
    headers: &[(String, String)],
    payload: &str,
) -> Result<Produced, String> {
    // Step 1: refuse unless Allow writes is on, reject payloads over 1 MB
    require_writes(dir)?;
    if payload.len() > MAX_PAYLOAD {
        return Err(format!("payload too large (max {MAX_PAYLOAD} bytes)"));
    }
    // Step 2: clone reader, release lock
    let reader = state.lock().unwrap().as_ref().ok_or(NOT_CONNECTED)?.reader.clone();
    // Step 3: send record, return position
    reader.produce(topic, partition, key, headers, payload).map_err(err)
}

/// Blocking: delete one consumer group (the broker may refuse, e.g. a non-empty group). Opt-in in the UI.
pub fn delete_group(dir: &std::path::Path, state: &Shared, cluster: &str, group: &str) -> Result<(), String> {
    // Step 1: refuse unless Allow writes is on, reject an empty name
    require_writes(dir)?;
    if group.trim().is_empty() {
        return Err("group name is empty".into());
    }
    // Step 2: clone reader, release lock; refuse if the active cluster is not the one the user confirmed
    let reader = {
        let guard = state.lock().unwrap();
        let conn = guard.as_ref().ok_or(NOT_CONNECTED)?;
        if conn.name != cluster {
            return Err("the connected cluster changed, reopen the dialog".into());
        }
        conn.reader.clone()
    };
    // Step 3: send the delete, pass the broker error on unchanged
    reader.delete_group(group).map_err(err)
}

/// The reader and id of the connected cluster, if it is the one the user confirmed in the dialog
/// (same name, and the same connection when `connection` is given).
fn reader_of(state: &Shared, cluster: &str, connection: Option<u64>) -> Result<(Arc<dyn ClusterReader>, u64), String> {
    let guard = state.lock().map_err(err)?;
    let conn = guard.as_ref().ok_or(NOT_CONNECTED)?;
    if conn.name != cluster || connection.is_some_and(|c| c != conn.id) {
        return Err("the connected cluster changed, reopen the dialog".into());
    }
    Ok((conn.reader.clone(), conn.id))
}

/// Blocking, read-only (no Allow writes needed): the group's state and what a reset would change.
pub fn reset_offsets_preview(state: &Shared, cluster: &str, group: &str, topic: &str, partitions: &[i32], mode: &ResetMode) -> Result<ResetPreview, String> {
    let (reader, id) = reader_of(state, cluster, None)?;
    let mut p = reset::preview(reader.as_ref(), group, topic, partitions, mode).map_err(err)?;
    p.connection = id;
    Ok(p)
}

/// Blocking: reset the group's committed offsets on `topic`. A write, so Allow writes is checked first; the
/// group must be Empty (re-checked here) and the offsets are recomputed here, never taken from the client.
/// `connection` is the id the preview returned: a reconnect in between (even to a same-named cluster) refuses.
pub fn reset_offsets(dir: &std::path::Path, state: &Shared, cluster: &str, connection: u64, group: &str, topic: &str, partitions: &[i32], mode: &ResetMode) -> Result<Vec<ResetOutcome>, String> {
    // Step 1: refuse unless Allow writes is on
    require_writes(dir)?;
    // Step 2: refuse if the active connection is not the one the user confirmed
    let (reader, _) = reader_of(state, cluster, Some(connection))?;
    // Step 3: check Empty, plan, commit; per-partition errors come back in the outcome
    reset::apply(reader.as_ref(), group, topic, partitions, mode).map_err(err)
}

// ---- Tauri commands (same names as the contract; the plain functions above hold the logic) ----

mod commands {
    use super::*;

    fn data_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
        app.path().app_data_dir().map_err(err)
    }

    #[tauri::command]
    pub fn list_clusters(app: tauri::AppHandle) -> Result<Vec<SavedCluster>, String> {
        store::list(&data_dir(&app)?).map_err(err)
    }

    #[tauri::command]
    pub fn save_cluster(
        app: tauri::AppHandle,
        cluster: SavedCluster,
        password: Option<String>,
    ) -> Result<SavedCluster, String> {
        store::save(&data_dir(&app)?, &Keychain, cluster, password.as_deref()).map_err(err)
    }

    #[tauri::command]
    pub fn get_allow_writes(app: tauri::AppHandle) -> Result<bool, String> {
        store::allow_writes(&data_dir(&app)?).map_err(err)
    }

    #[tauri::command]
    pub fn set_allow_writes(app: tauri::AppHandle, allow: bool) -> Result<(), String> {
        store::set_allow_writes(&data_dir(&app)?, allow).map_err(err)
    }

    #[tauri::command]
    pub fn delete_cluster(app: tauri::AppHandle, id: String) -> Result<(), String> {
        store::delete(&data_dir(&app)?, &Keychain, &id).map_err(err)
    }

    #[tauri::command]
    pub async fn connect(
        app: tauri::AppHandle,
        state: tauri::State<'_, Shared>,
        chats: tauri::State<'_, chat::ChatState>,
        searches: tauri::State<'_, super::SearchState>,
        id: String,
        request_timeout_secs: Option<u64>,
        connect_timeout_secs: Option<u64>,
    ) -> Result<ClusterInfo, String> {
        // Step 1: find app data folder
        let dir = data_dir(&app)?;
        let state = state.inner().clone();
        // Step 2: move work off async thread
        let opened = spawn_blocking(move || {
            // Step 3: look up saved cluster by id
            let saved = store::list(&dir)
                .map_err(err)?
                .into_iter()
                .find(|c| c.id == id)
                .ok_or("unknown cluster")?;
            // Step 4: fetch password from OS keychain
            let password = Keychain.get(&id).map_err(err)?.unwrap_or_default();
            // Step 5: build reader, open connection
            super::open(
                &state,
                Arc::new(
                    RdkafkaReader::new(conn_config(&saved, &password))
                        .with_timeouts(request_timeout_secs.unwrap_or(10), connect_timeout_secs.unwrap_or(30)),
                ),
                Some(&saved.name),
            )
        })
        .await
        .map_err(err)?;
        // Step 6: end chats on cluster switch; a new connection replaces the cluster the chats were bound to
        if opened.is_ok() {
            chats.end_all(chat::EndReason::ClusterSwitch);
            searches.cancel_all();
        }
        opened
    }

    /// Remove every saved password from the OS keychain. Returns how many were stored.
    #[tauri::command]
    pub fn clear_passwords(app: tauri::AppHandle) -> Result<usize, String> {
        store::clear_passwords(&data_dir(&app)?, &Keychain).map_err(err)
    }

    #[tauri::command]
    pub async fn connect_demo(
        state: tauri::State<'_, Shared>,
        chats: tauri::State<'_, chat::ChatState>,
        searches: tauri::State<'_, super::SearchState>,
    ) -> Result<ClusterInfo, String> {
        let state = state.inner().clone();
        // Step 1: open demo cluster
        let opened = spawn_blocking(move || super::connect_demo(&state)).await.map_err(err)?;
        // Step 2: end chats on switch
        if opened.is_ok() {
            chats.end_all(chat::EndReason::ClusterSwitch);
            searches.cancel_all();
        }
        opened
    }

    #[tauri::command]
    pub fn disconnect(state: tauri::State<'_, Shared>, chats: tauri::State<'_, chat::ChatState>, searches: tauri::State<'_, super::SearchState>) {
        // Step 1: drop connection
        super::disconnect(&state);
        // Step 2: end all chats and searches
        searches.cancel_all();
        chats.end_all(chat::EndReason::Disconnect)
    }

    /// First offset at or after a time; None if none that new.
    #[tauri::command]
    pub async fn seek_time(state: tauri::State<'_, Shared>, topic: String, partition: i32, ts_ms: i64) -> Result<Option<i64>, String> {
        let state = state.inner().clone();
        spawn_blocking(move || super::seek_time(&state, &topic, partition, ts_ms)).await.map_err(err)?
    }

    /// Start a partition search; events arrive as `search-event`.
    #[tauri::command]
    pub fn search_start(
        app: tauri::AppHandle,
        state: tauri::State<'_, Shared>,
        searches: tauri::State<'_, super::SearchState>,
        topic: String,
        partition: i32,
        query: String,
        key_as: Option<KeyAs>,
        before: Option<i64>,
    ) -> Result<String, String> {
        use tauri::Emitter;
        let emit: super::SearchEmit = Arc::new(move |e| {
            let _ = app.emit("search-event", e);
        });
        searches.start(&state, &topic, partition, &query, key_as.unwrap_or_default(), before, emit)
    }

    #[tauri::command]
    pub fn search_cancel(searches: tauri::State<'_, super::SearchState>, job_id: String) {
        searches.cancel(&job_id)
    }

    #[tauri::command]
    pub async fn snapshot(
        state: tauri::State<'_, Shared>,
        hide_internal: bool,
    ) -> Result<Snapshot, String> {
        let state = state.inner().clone();
        spawn_blocking(move || super::snapshot(&state, hide_internal))
            .await
            .map_err(err)?
    }

    #[tauri::command]
    pub fn cluster_topics(state: tauri::State<'_, Shared>, filter: TopicFilter) -> Result<Vec<Topic>, String> {
        super::cluster_topics(&state, &filter)
    }

    #[tauri::command]
    pub fn search_snapshot(state: tauri::State<'_, Shared>, query: String, hide_internal: bool) -> Result<Snapshot, String> {
        super::search_snapshot(&state, &query, hide_internal)
    }

    #[tauri::command]
    pub async fn read_messages(
        state: tauri::State<'_, Shared>,
        topic: String,
        partition: i32,
        from: i64,
        limit: usize,
        query: Option<String>,
        key_as: Option<KeyAs>,
    ) -> Result<MessagePage, String> {
        let state = state.inner().clone();
        spawn_blocking(move || super::read_with(&state, &topic, partition, from, limit, query.as_deref().unwrap_or(""), key_as.unwrap_or_default()))
            .await
            .map_err(err)?
    }

    #[tauri::command]
    pub async fn topic_configs(state: tauri::State<'_, Shared>, topic: String) -> Result<Vec<RawConfig>, String> {
        let state = state.inner().clone();
        spawn_blocking(move || super::topic_configs(&state, &topic))
            .await
            .map_err(err)?
    }

    #[tauri::command]
    pub async fn delete_group(app: tauri::AppHandle, state: tauri::State<'_, Shared>, cluster: String, group: String) -> Result<(), String> {
        let dir = data_dir(&app)?;
        let state = state.inner().clone();
        spawn_blocking(move || super::delete_group(&dir, &state, &cluster, &group))
            .await
            .map_err(err)?
    }

    #[tauri::command]
    pub async fn reset_offsets_preview(
        state: tauri::State<'_, Shared>,
        cluster: String,
        group: String,
        topic: String,
        partitions: Vec<i32>,
        mode: ResetMode,
    ) -> Result<ResetPreview, String> {
        let state = state.inner().clone();
        spawn_blocking(move || super::reset_offsets_preview(&state, &cluster, &group, &topic, &partitions, &mode))
            .await
            .map_err(err)?
    }

    #[tauri::command]
    pub async fn reset_offsets(
        app: tauri::AppHandle,
        state: tauri::State<'_, Shared>,
        cluster: String,
        connection: u64,
        group: String,
        topic: String,
        partitions: Vec<i32>,
        mode: ResetMode,
    ) -> Result<Vec<ResetOutcome>, String> {
        let dir = data_dir(&app)?;
        let state = state.inner().clone();
        spawn_blocking(move || super::reset_offsets(&dir, &state, &cluster, connection, &group, &topic, &partitions, &mode))
            .await
            .map_err(err)?
    }

    #[tauri::command]
    pub async fn produce(
        app: tauri::AppHandle,
        state: tauri::State<'_, Shared>,
        topic: String,
        partition: Option<i32>,
        key: Option<String>,
        headers: Vec<(String, String)>,
        payload: String,
    ) -> Result<Produced, String> {
        let dir = data_dir(&app)?;
        let state = state.inner().clone();
        spawn_blocking(move || super::produce(&dir, &state, &topic, partition, key.as_deref(), &headers, &payload))
            .await
            .map_err(err)?
    }

    // ---- chat assistant (docs/chat/contract.md). Read-only: no write(), no require_writes ----

    fn chat_emit(app: &tauri::AppHandle) -> chat::EmitFn {
        use tauri::Emitter;
        let app = app.clone();
        Arc::new(move |id: &str, event| {
            let _ = app.emit("chat-event", chat::Envelope { chat_id: id, event });
        })
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct ChatStarted {
        chat_id: String,
    }

    #[tauri::command]
    pub fn chat_start(
        app: tauri::AppHandle,
        state: tauri::State<'_, Shared>,
        chats: tauri::State<'_, chat::ChatState>,
        cluster: String,
        agent: String,
        command: String,
        offset_at_time: Option<bool>,
    ) -> Result<ChatStarted, chat::ChatError> {
        chats.start(&state, chat_emit(&app), &cluster, &agent, &command, offset_at_time).map(|chat_id| ChatStarted { chat_id })
    }

    #[tauri::command]
    pub async fn chat_prepare(
        chats: tauri::State<'_, chat::ChatState>,
        chat_id: String,
        model: Option<String>,
        effort: Option<String>,
    ) -> Result<(), chat::ChatError> {
        chats.prepare(&chat_id, model, effort).await
    }

    #[tauri::command]
    pub fn chat_set_config(chats: tauri::State<'_, chat::ChatState>, chat_id: String, category: String, value: String) -> Result<(), chat::ChatError> {
        chats.set_config(&chat_id, &category, &value)
    }

    #[tauri::command]
    pub async fn chat_send(
        chats: tauri::State<'_, chat::ChatState>,
        chat_id: String,
        text: String,
        context: chat::ChatContext,
    ) -> Result<(), chat::ChatError> {
        chats.send(&chat_id, &text, &context).await
    }

    #[tauri::command]
    pub fn chat_cancel(chats: tauri::State<'_, chat::ChatState>, chat_id: String) -> Result<(), chat::ChatError> {
        chats.cancel(&chat_id)
    }

    #[tauri::command]
    pub fn chat_payloads(chats: tauri::State<'_, chat::ChatState>, chat_id: String, on: bool) -> Result<(), chat::ChatError> {
        chats.payloads(&chat_id, on)
    }

    #[tauri::command]
    pub fn chat_end(chats: tauri::State<'_, chat::ChatState>, chat_id: String) -> Result<(), chat::ChatError> {
        chats.end(&chat_id, chat::EndReason::User);
        Ok(())
    }
}

pub fn run() {
    // Step 1: create the Tauri app builder
    tauri::Builder::default()
        // Step 2: register notification and opener plugins
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        // Step 3: add empty shared connection state
        .manage(Shared::default())
        .manage(chat::ChatState::default())
        .manage(SearchState::default())
        // Step 4: expose commands to the frontend
        .invoke_handler(tauri::generate_handler![
            commands::list_clusters,
            commands::save_cluster,
            commands::delete_cluster,
            commands::get_allow_writes,
            commands::set_allow_writes,
            commands::clear_passwords,
            commands::connect,
            commands::connect_demo,
            commands::disconnect,
            commands::snapshot,
            commands::cluster_topics,
            commands::search_snapshot,
            commands::read_messages,
            commands::topic_configs,
            commands::produce,
            commands::delete_group,
            commands::reset_offsets_preview,
            commands::reset_offsets,
            commands::chat_start,
            commands::chat_prepare,
            commands::chat_set_config,
            commands::chat_send,
            commands::chat_cancel,
            commands::chat_payloads,
            commands::chat_end,
            commands::seek_time,
            commands::search_start,
            commands::search_cancel
        ])
        // Step 5: embed assets, start the window
        .build(tauri::generate_context!())
        .expect("error while building Brokerboard")
        .run(|app, event| {
            // Step 6: on exit, stop agents
            if matches!(event, tauri::RunEvent::Exit) {
                app.state::<chat::ChatState>().end_all(chat::EndReason::Exit);
            }
        });
}
