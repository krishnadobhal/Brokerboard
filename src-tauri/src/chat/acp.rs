//! ACP client over a child's stdio (contract section 7): handshake, prompt loop, strict permission answers.

use super::{sandbox, ChatError, ChatEvent};
use agent_client_protocol::schema::ProtocolVersion;
use agent_client_protocol::v1::schema::{
    ClientCapabilities, ContentBlock, FileSystemCapabilities, HttpHeader, InitializeRequest, McpServer, McpServerHttp,
    NewSessionRequest, PromptRequest, ReadTextFileRequest, RequestPermissionOutcome, RequestPermissionRequest,
    RequestPermissionResponse, SelectedPermissionOutcome, SessionId, SessionNotification, SetSessionConfigOptionRequest, SetSessionModeRequest, StopReason, TextContent,
    WriteTextFileRequest, CancelNotification,
};
use agent_client_protocol::v1::ConnectionTo;
use agent_client_protocol::{Agent, ByteStreams, Client, Error};
use serde::Serialize;
use serde_json::Value;
use std::{
    path::PathBuf,
    sync::{atomic::AtomicBool, atomic::Ordering, Arc, Mutex},
    time::Duration,
};
use tokio::sync::{mpsc, oneshot};
use tokio_util::compat::{TokioAsyncReadCompatExt, TokioAsyncWriteCompatExt};

pub enum Cmd {
    Prompt(String),
    Cancel,
    /// `category` is `model` or `effort`
    SetConfig { category: String, value: String },
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Choice {
    pub value: String,
    pub name: String,
}

/// One dropdown the agent offers: its model or its reasoning effort.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Selector {
    pub category: &'static str,
    pub id: String,
    pub current: String,
    pub options: Vec<Choice>,
}

/// The model and effort selectors in an agent's `config_options` (other options and toggles are left out); option groups are flattened.
pub fn pick_options(opts: &Value) -> Vec<Selector> {
    opts.as_array()
        .into_iter()
        .flatten()
        .filter_map(|o| {
            let category = match o["category"].as_str()? {
                "model" => "model",
                "thought_level" => "effort",
                _ => return None,
            };
            let flat = o["options"].as_array()?.iter().flat_map(|x| match x["options"].as_array() {
                Some(group) => group.clone(),
                None => vec![x.clone()],
            });
            Some(Selector {
                category,
                id: o["id"].as_str()?.into(),
                current: o["currentValue"].as_str()?.into(),
                options: flat.filter_map(|c| Some(Choice { value: c["value"].as_str()?.into(), name: c["name"].as_str()?.into() })).collect(),
            })
        })
        .collect()
}

pub type Emit = Arc<dyn Fn(ChatEvent) + Send + Sync>;

pub struct Params {
    pub cwd: PathBuf,
    pub mcp_url: String,
    pub token: String,
    /// `session/set_mode` right after `session/new` (Claude `default`, Codex `read-only`). A refusal aborts the start:
    /// without it the agent may run tools without asking us.
    pub mode: Option<&'static str>,
    pub tools: Vec<&'static str>,
    /// saved choices, applied after `session/new` when the agent offers them; a value it no longer knows is ignored
    pub model: Option<String>,
    pub effort: Option<String>,
    pub emit: Emit,
    pub rx: mpsc::UnboundedReceiver<Cmd>,
    pub ready: oneshot::Sender<Result<(), ChatError>>,
    /// true while a prompt runs; cleared here when it ends
    pub busy: Arc<AtomicBool>,
}

const HANDSHAKE: Duration = Duration::from_secs(90); // first `npx -y` run downloads the adapter

pub fn map_err(e: &Error) -> ChatError {
    let text = e.to_string();
    if text.to_lowercase().contains("auth") {
        ChatError::new("agent_auth_required", text)
    } else {
        ChatError::new("agent_start_failed", text)
    }
}

type Chosen = std::pin::Pin<Box<dyn std::future::Future<Output = Result<Vec<Selector>, Error>> + Send>>;

/// `session/set_config_option` on the selector of `category`; the agent answers with its full option list.
/// Returns an owned future, so the run loop can keep waiting for a slow agent without blocking prompts and Stop.
fn choose(cx: &ConnectionTo<Agent>, sid: &SessionId, sels: &[Selector], category: &str, value: &str) -> Chosen {
    let Some(s) = sels.iter().find(|s| s.category == category) else { return Box::pin(async { Err(Error::invalid_params()) }) };
    let sent = cx.send_request(SetSessionConfigOptionRequest::new(sid.clone(), s.id.clone(), value)).block_task();
    Box::pin(async move { Ok(pick_options(&json(&sent.await?.config_options))) })
}

fn json<T: serde::Serialize>(v: &T) -> Value {
    serde_json::to_value(v).unwrap_or(Value::Null)
}

/// Runs until the agent closes its pipe or `rx` is dropped.
pub async fn run(
    stdin: tokio::process::ChildStdin,
    stdout: tokio::process::ChildStdout,
    p: Params,
) -> Result<(), Error> {
    let Params { cwd, mcp_url, token, mode, tools, model, effort, emit, mut rx, ready, busy } = p;
    let tracker = Arc::new(Mutex::new(sandbox::Tracker::default()));
    let (t1, t2, e1) = (tracker.clone(), tracker, emit.clone());
    // the agent's current selectors, shared so a `config_option_update` notification and our own changes stay in step
    let cache = Arc::new(Mutex::new(Vec::<Selector>::new()));
    let c1 = cache.clone();
    let transport = ByteStreams::new(stdin.compat_write(), stdout.compat());

    // Step 1: handle agent updates
    Client
        .v1()
        .on_receive_notification(
            async move |n: SessionNotification, _cx| {
                let u = json(&n.update);
                let named = t1.lock().unwrap_or_else(|e| e.into_inner()).note(&u);
                match (u["sessionUpdate"].as_str(), named) {
                    (Some("agent_message_chunk"), _) => {
                        if let Some(text) = u["content"]["text"].as_str() {
                            e1(ChatEvent::Delta { text: text.to_string() });
                        }
                    }
                    (Some("config_option_update"), _) => {
                        let next = pick_options(&u["configOptions"]);
                        *c1.lock().unwrap_or_else(|e| e.into_inner()) = next.clone();
                        e1(ChatEvent::Config { selectors: next });
                    }
                    (Some("tool_call" | "tool_call_update"), Some((id, name))) => {
                        let state = match u["status"].as_str() {
                            Some("completed") => "done",
                            Some("failed") => "failed",
                            _ => "running",
                        };
                        e1(ChatEvent::Tool { id, name, state });
                    }
                    _ => {}
                }
                Ok(())
            },
            agent_client_protocol::on_receive_notification!(),
        )
        // Step 2: gate permission requests
        .on_receive_request(
            async move |req: RequestPermissionRequest, responder, _cx| {
                let d = sandbox::decide(&json(&req), &t2.lock().unwrap_or_else(|e| e.into_inner()), &tools);
                responder.respond(RequestPermissionResponse::new(match d {
                    sandbox::Decision::Select(id) => RequestPermissionOutcome::Selected(SelectedPermissionOutcome::new(id)),
                    sandbox::Decision::Cancel => RequestPermissionOutcome::Cancelled,
                }))
            },
            agent_client_protocol::on_receive_request!(),
        )
        // Step 3: refuse file access; fs/* is refused (-32602); terminal/* and anything unknown get method_not_found from the crate (-32601)
        .on_receive_request(
            async move |_: ReadTextFileRequest, responder, _cx| responder.respond_with_error(Error::invalid_params()),
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            async move |_: WriteTextFileRequest, responder, _cx| responder.respond_with_error(Error::invalid_params()),
            agent_client_protocol::on_receive_request!(),
        )
        .connect_with(transport, |cx: ConnectionTo<Agent>| async move {
            // Step 4: initialize, no fs or terminal
            let setup = async {
                cx.send_request(
                    InitializeRequest::new(ProtocolVersion::V1).client_capabilities(
                        ClientCapabilities::new()
                            .fs(FileSystemCapabilities::new().read_text_file(false).write_text_file(false))
                            .terminal(false),
                    ),
                )
                .block_task()
                .await?;
                // Step 5: open session with MCP
                let server = McpServer::Http(
                    McpServerHttp::new(sandbox::SERVER, mcp_url).headers(vec![HttpHeader::new("Authorization", format!("Bearer {token}"))]),
                );
                let made = cx.send_request(NewSessionRequest::new(cwd).mcp_servers(vec![server])).block_task().await?;
                let sid = made.session_id;
                *cache.lock().unwrap_or_else(|e| e.into_inner()) = pick_options(&json(&made.config_options)); // from here notifications and our own changes share this one state
                // Step 6: force permission mode
                if let Some(m) = mode {
                    cx.send_request(SetSessionModeRequest::new(sid.clone(), m)).block_task().await?;
                }
                // Step 6b: apply saved model, then effort (the model decides which efforts exist); a failure keeps the agent's default
                for (category, want) in [("model", &model), ("effort", &effort)] {
                    let cur = cache.lock().unwrap_or_else(|e| e.into_inner()).clone();
                    let usable = want.as_deref().filter(|w| cur.iter().any(|s| s.category == category && s.current != *w && s.options.iter().any(|c| c.value == *w)));
                    if let Some(w) = usable {
                        if let Ok(next) = choose(&cx, &sid, &cur, category, w).await {
                            *cache.lock().unwrap_or_else(|e| e.into_inner()) = next;
                        }
                    }
                }
                Ok::<_, Error>(sid)
            };
            // Step 7: report ready or failure
            let sid = match tokio::time::timeout(HANDSHAKE, setup).await {
                Ok(Ok(made)) => made,
                Ok(Err(e)) => {
                    let _ = ready.send(Err(map_err(&e)));
                    return Err(e);
                }
                Err(_) => {
                    let _ = ready.send(Err(ChatError::new("agent_timeout", "the agent did not start in time")));
                    return Ok(());
                }
            };
            // always report, even an empty list: the screen then leaves out settings this agent lacks
            emit(ChatEvent::Config { selectors: cache.lock().unwrap_or_else(|e| e.into_inner()).clone() });
            let _ = ready.send(Ok(()));

            // Step 8: serve prompts and cancel
            let mut prompt: Option<std::pin::Pin<Box<dyn std::future::Future<Output = Result<_, Error>> + Send>>> = None;
            // model and effort changes go one at a time; a slow agent keeps its answer pending instead of blocking the loop, and a late answer still updates the menu
            let mut cfg: Option<Chosen> = None;
            let mut queued = std::collections::VecDeque::<(String, String)>::new();
            loop {
                tokio::select! {
                    cmd = rx.recv() => match cmd {
                        None => break,
                        Some(Cmd::Prompt(text)) => {
                            let req = PromptRequest::new(sid.clone(), vec![ContentBlock::Text(TextContent::new(text))]);
                            prompt = Some(Box::pin(cx.send_request(req).block_task()));
                        }
                        Some(Cmd::Cancel) => { let _ = cx.send_notification(CancelNotification::new(sid.clone())); }
                        Some(Cmd::SetConfig { category, value }) => {
                            queued.push_back((category, value));
                            if cfg.is_none() {
                                let (c, v) = queued.pop_front().expect("just pushed");
                                cfg = Some(choose(&cx, &sid, &cache.lock().unwrap_or_else(|e| e.into_inner()), &c, &v));
                            }
                        }
                    },
                    res = async { cfg.as_mut().expect("guarded").await }, if cfg.is_some() => {
                        // a refusal is not a turn error (it would drop Stop from a running prompt): the menu resyncs with what the agent has
                        if let Ok(next) = res { *cache.lock().unwrap_or_else(|e| e.into_inner()) = next; }
                        emit(ChatEvent::Config { selectors: cache.lock().unwrap_or_else(|e| e.into_inner()).clone() });
                        cfg = queued.pop_front().map(|(c, v)| choose(&cx, &sid, &cache.lock().unwrap_or_else(|e| e.into_inner()), &c, &v));
                    }
                    res = async { prompt.as_mut().expect("guarded").await }, if prompt.is_some() => {
                        prompt = None;
                        busy.store(false, Ordering::SeqCst);
                        match res {
                            Ok(r) => {
                                let stop = if matches!(r.stop_reason, StopReason::Cancelled) { "cancelled" } else { "end_turn" };
                                emit(ChatEvent::Done { stop_reason: stop });
                                emit(ChatEvent::Status { state: "idle" });
                            }
                            Err(e) => emit(ChatEvent::Error { code: "internal", message: e.to_string() }),
                        }
                    }
                }
            }
            Ok(())
        })
        .await
}
