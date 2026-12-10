//! ACP client over a child's stdio (contract section 7): handshake, prompt loop, strict permission answers.

use super::{sandbox, ChatError, ChatEvent};
use agent_client_protocol::schema::ProtocolVersion;
use agent_client_protocol::v1::schema::{
    ClientCapabilities, ContentBlock, FileSystemCapabilities, HttpHeader, InitializeRequest, McpServer, McpServerHttp,
    NewSessionRequest, PromptRequest, ReadTextFileRequest, RequestPermissionOutcome, RequestPermissionRequest,
    RequestPermissionResponse, SelectedPermissionOutcome, SessionNotification, SetSessionModeRequest, StopReason, TextContent,
    WriteTextFileRequest, CancelNotification,
};
use agent_client_protocol::v1::ConnectionTo;
use agent_client_protocol::{Agent, ByteStreams, Client, Error};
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

fn json<T: serde::Serialize>(v: &T) -> Value {
    serde_json::to_value(v).unwrap_or(Value::Null)
}

/// Runs until the agent closes its pipe or `rx` is dropped.
pub async fn run(
    stdin: tokio::process::ChildStdin,
    stdout: tokio::process::ChildStdout,
    p: Params,
) -> Result<(), Error> {
    let Params { cwd, mcp_url, token, mode, tools, emit, mut rx, ready, busy } = p;
    let tracker = Arc::new(Mutex::new(sandbox::Tracker::default()));
    let (t1, t2, e1) = (tracker.clone(), tracker, emit.clone());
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
                let sid = cx.send_request(NewSessionRequest::new(cwd).mcp_servers(vec![server])).block_task().await?.session_id;
                // Step 6: force permission mode
                if let Some(m) = mode {
                    cx.send_request(SetSessionModeRequest::new(sid.clone(), m)).block_task().await?;
                }
                Ok::<_, Error>(sid)
            };
            // Step 7: report ready or failure
            let sid = match tokio::time::timeout(HANDSHAKE, setup).await {
                Ok(Ok(sid)) => sid,
                Ok(Err(e)) => {
                    let _ = ready.send(Err(map_err(&e)));
                    return Err(e);
                }
                Err(_) => {
                    let _ = ready.send(Err(ChatError::new("agent_timeout", "the agent did not start in time")));
                    return Ok(());
                }
            };
            let _ = ready.send(Ok(()));

            // Step 8: serve prompts and cancel
            let mut prompt: Option<std::pin::Pin<Box<dyn std::future::Future<Output = Result<_, Error>> + Send>>> = None;
            loop {
                tokio::select! {
                    cmd = rx.recv() => match cmd {
                        None => break,
                        Some(Cmd::Prompt(text)) => {
                            let req = PromptRequest::new(sid.clone(), vec![ContentBlock::Text(TextContent::new(text))]);
                            prompt = Some(Box::pin(cx.send_request(req).block_task()));
                        }
                        Some(Cmd::Cancel) => { let _ = cx.send_notification(CancelNotification::new(sid.clone())); }
                    },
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
