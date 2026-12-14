//! Chat backend tests. No real agent: `examples/mock_agent.rs` speaks ACP over stdio and, where a test needs it, calls our MCP server over HTTP.

use kafka_visualizer::chat::{self, mcp, sandbox, ChatContext, ChatEvent, ChatState, EmitFn, EndReason};
use kafka_visualizer::*;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

fn mock_path() -> std::path::PathBuf {
    // the test exe sits somewhere under target/<profile>; walk up to find examples/mock_agent
    let name = format!("mock_agent{}", std::env::consts::EXE_SUFFIX);
    std::env::current_exe().unwrap().ancestors().map(|d| d.join("examples").join(&name)).find(|p| p.exists()).expect("build the example first: cargo build --example mock_agent")
}

struct Rig {
    shared: Shared,
    state: ChatState,
    events: Arc<Mutex<Vec<(String, ChatEvent)>>>,
    emit: EmitFn,
    pid_file: std::path::PathBuf,
    name: String,
}

fn rig() -> Rig {
    let shared = Shared::default();
    let name = connect_demo(&shared).unwrap().cluster;
    let events: Arc<Mutex<Vec<(String, ChatEvent)>>> = Default::default();
    let ev = events.clone();
    let emit: EmitFn = Arc::new(move |id, e| ev.lock().unwrap().push((id.to_string(), e)));
    let pid_file = std::env::temp_dir().join(format!("bb-mock-{}-{}.pid", std::process::id(), rand_id()));
    Rig { shared, state: ChatState::default(), events, emit, pid_file, name }
}

fn rand_id() -> u128 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
}

const CTX: fn() -> ChatContext = || ChatContext { screen: "flow".into(), topic: None, group: None, partition: None };

impl Rig {
    fn cluster(&self) -> String {
        self.name.clone()
    }
    fn start(&self) -> String {
        let cmd = format!("\"{}\" \"{}\"", mock_path().display(), self.pid_file.display());
        self.state.start(&self.shared, self.emit.clone(), &self.cluster(), "claude", &cmd, None).unwrap()
    }
    fn events(&self) -> Vec<ChatEvent> {
        self.events.lock().unwrap().iter().map(|(_, e)| e.clone()).collect()
    }
    #[allow(dead_code)]
    fn text(&self) -> String {
        self.events().into_iter().filter_map(|e| if let ChatEvent::Delta { text } = e { Some(text) } else { None }).collect()
    }
    async fn wait(&self, what: &str, f: impl Fn(&[ChatEvent]) -> bool) {
        let t = Instant::now();
        while t.elapsed() < Duration::from_secs(20) {
            if f(&self.events()) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("timeout waiting for {what}; events: {:?}", self.events());
    }
    async fn ask(&self, id: &str, text: &str) -> String {
        let before = self.events().len();
        self.state.send(id, text, &CTX()).await.unwrap();
        self.wait("done", |e| e[before..].iter().any(|x| matches!(x, ChatEvent::Done { .. } | ChatEvent::Ended { .. }))).await;
        self.events()[before..].iter().filter_map(|e| if let ChatEvent::Delta { text } = e { Some(text.clone()) } else { None }).collect()
    }
    async fn ask_on(&self, state: &ChatState, id: &str, text: &str) -> String {
        let before = self.events().len();
        state.send(id, text, &CTX()).await.unwrap();
        self.wait("done", |e| e[before..].iter().any(|x| matches!(x, ChatEvent::Done { .. } | ChatEvent::Ended { .. }))).await;
        self.events()[before..].iter().filter_map(|e| if let ChatEvent::Delta { text } = e { Some(text.clone()) } else { None }).collect()
    }
    fn pid(&self) -> u32 {
        std::fs::read_to_string(&self.pid_file).unwrap().trim().parse().unwrap()
    }
}

fn alive(pid: u32) -> bool {
    let out = if cfg!(windows) {
        std::process::Command::new("tasklist").args(["/FI", &format!("PID eq {pid}"), "/NH"]).output().unwrap()
    } else {
        std::process::Command::new("ps").args(["-p", &pid.to_string()]).output().unwrap()
    };
    String::from_utf8_lossy(&out.stdout).contains(&pid.to_string())
}

async fn gone(pid: u32) -> bool {
    for _ in 0..60 {
        if !alive(pid) {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    false
}

// ---- round trip ----

#[tokio::test(flavor = "multi_thread")]
async fn reply_streams_and_the_turn_ends() {
    let r = rig();
    let id = r.start();
    // starting a chat spawns nothing
    assert!(!r.pid_file.exists());
    let reply = r.ask(&id, "hi there").await;
    assert_eq!(reply, "Hello world | [context: screen=flow]");
    let e = r.events();
    assert!(e.contains(&ChatEvent::Status { state: "starting" }) && e.contains(&ChatEvent::Status { state: "ready" }));
    assert!(e.contains(&ChatEvent::Done { stop_reason: "end_turn" }));
    // a second prompt reuses the same process
    let pid = r.pid();
    assert!(r.ask(&id, "again").await.starts_with("Hello"));
    assert_eq!(pid, r.pid());
    r.state.end(&id, EndReason::User);
    assert!(gone(pid).await);
}

#[tokio::test(flavor = "multi_thread")]
async fn agent_gets_http_mcp_server_with_bearer_and_no_fs_or_terminal() {
    let r = rig();
    let id = r.start();
    let reply = r.ask(&id, "fs please").await;
    // fs/* -> -32602, terminal/* -> -32601
    assert_eq!(reply, "fs=-32602 terminal=-32601");
    // what we put in session/new: the mock wrote it into its cwd
    let cwd = std::env::temp_dir().join(format!("brokerboard-chat-{id}"));
    let given: Value = serde_json::from_str(&std::fs::read_to_string(cwd.join("given.json")).unwrap()).unwrap();
    assert_eq!(given["name"], "brokerboard");
    assert_eq!(given["type"], "http");
    assert_eq!(given["auth"], "Authorization");
    assert!(given["url"].as_str().unwrap().starts_with("http://127.0.0.1:") && given["url"].as_str().unwrap().ends_with("/mcp"));
    r.state.end(&id, EndReason::User);
    assert!(!cwd.exists(), "temp cwd is deleted on end");
}

#[tokio::test(flavor = "multi_thread")]
async fn mock_calls_ping_through_the_real_mcp_server() {
    let r = rig();
    let id = r.start();
    let reply = r.ask(&id, "ping").await;
    assert!(reply.contains("perm=selected:allow-once"), "{reply}");
    assert!(reply.contains(r#"{"pong":true}"#), "{reply}");
    // every registered tool (ping plus the metadata tools) carries readOnlyHint: true
    assert!(reply.contains("hints=[true") && !reply.contains("false"), "{reply}");
    assert!(r.events().contains(&ChatEvent::Tool { id: "t1".into(), name: "ping".into(), state: "done" }));
    r.state.end(&id, EndReason::User);
}

#[tokio::test(flavor = "multi_thread")]
async fn no_token_or_wrong_token_is_401() {
    let r = rig();
    let id = r.start();
    assert_eq!(r.ask(&id, "noauth").await, "none=401 wrong=401");
    r.state.end(&id, EndReason::User);
}

// ---- MCP server on its own ----

fn ctx() -> Arc<mcp::ToolCtx> {
    let shared = Shared::default();
    connect_demo(&shared).unwrap();
    Arc::new(mcp::ToolCtx { shared, cluster: "x".into(), payloads: Default::default(), offset_at_time: true, armed: std::sync::Arc::new(true.into()) })
}

#[tokio::test]
async fn mcp_binds_loopback_only() {
    let m = mcp::start(ctx(), mcp::registry()).await.unwrap();
    assert!(m.url().starts_with("http://127.0.0.1:"));
    assert_eq!(m.token.len(), 64);
    // a loopback connection works, and the listener is not on 0.0.0.0 / other addresses
    assert!(std::net::TcpStream::connect(("127.0.0.1", m.port)).is_ok());
    for other in local_non_loopback() {
        assert!(std::net::TcpStream::connect_timeout(&std::net::SocketAddr::new(other, m.port), Duration::from_millis(500)).is_err(), "reachable on {other}");
    }
    m.stop();
}

fn local_non_loopback() -> Vec<std::net::IpAddr> {
    // the address the OS would use to reach the outside; no packet is sent by `connect` on a UDP socket
    std::net::UdpSocket::bind("0.0.0.0:0")
        .and_then(|s| s.connect("192.0.2.1:9").map(|_| s))
        .and_then(|s| s.local_addr())
        .map(|a| vec![a.ip()])
        .unwrap_or_default()
        .into_iter()
        .filter(|ip| !ip.is_loopback() && !ip.is_unspecified())
        .collect()
}

#[tokio::test]
async fn tokens_are_random_per_server() {
    let (a, b) = (mcp::start(ctx(), mcp::registry()).await.unwrap(), mcp::start(ctx(), mcp::registry()).await.unwrap());
    assert_ne!(a.token, b.token);
    assert_ne!(a.port, b.port);
}

#[test]
fn registry_is_read_only_and_on_the_allow_list() {
    let reg = mcp::registry();
    assert!(!reg.is_empty());
    for d in &reg {
        assert!(mcp::ALLOWED.contains(&d.name), "{} is not on the allow-list", d.name);
        for bad in ["write", "delete", "produce", "create", "alter", "commit", "reset", "update", "send", "publish", "replay"] {
            assert!(!d.name.contains(bad), "{} looks like a write", d.name);
        }
        assert!(!d.name.starts_with("set_"), "{} looks like a write", d.name); // not `contains`: offset_at_time
    }
    let mut names: Vec<_> = reg.iter().map(|d| d.name).collect();
    names.sort();
    names.dedup();
    assert_eq!(names.len(), reg.len(), "duplicate tool name");
}

#[tokio::test(flavor = "multi_thread")]
async fn every_listed_tool_has_read_only_hint() {
    // through the wire: the mock reports the hint of every tool in tools/list
    let r = rig();
    let id = r.start();
    let reply = r.ask(&id, "ping").await;
    let n = mcp::registry().len();
    assert!(reply.contains(&format!("hints=[{}]", vec!["true"; n].join(","))), "{reply}");
    r.state.end(&id, EndReason::User);
}

// ---- permission sandbox ----

#[tokio::test(flavor = "multi_thread")]
async fn shell_and_foreign_tools_are_rejected_over_the_wire() {
    let r = rig();
    let id = r.start();
    assert_eq!(r.ask(&id, "shell").await, "perm=selected:reject");
    assert_eq!(r.ask(&id, "foreign").await, "perm=selected:reject perm2=selected:reject");
    // Codex shape: only the call that named our server and a registry tool is allowed
    assert_eq!(r.ask(&id, "codex").await, "perm=selected:allow_once perm2=selected:cancel");
    r.state.end(&id, EndReason::User);
}

fn opts() -> Value {
    json!([{"optionId":"a1","kind":"allow_always"},{"optionId":"r","kind":"reject_once"},{"optionId":"a2","kind":"allow_once"}])
}

#[test]
fn matcher_picks_by_kind_not_order_and_cancels_without_an_option() {
    let t = sandbox::Tracker::default();
    let ours = json!({"toolCall":{"_meta":{"claudeCode":{"toolName":"mcp__brokerboard__ping","mcpServer":{"name":"brokerboard"}}}},"options":opts()});
    assert_eq!(sandbox::decide(&ours, &t, &["ping"]), sandbox::Decision::Select("a2".into()));
    // not in the registry
    assert_eq!(sandbox::decide(&ours, &t, &["other"]), sandbox::Decision::Select("r".into()));
    // server name only in the title is not enough
    let title = json!({"toolCall":{"title":"brokerboard: ping","kind":"other","name":"Bash"},"options":opts()});
    assert_eq!(sandbox::decide(&title, &t, &["ping"]), sandbox::Decision::Select("r".into()));
    // no usable option at all
    let none = json!({"toolCall":{},"options":[{"optionId":"x","kind":"allow_once"}]});
    assert_eq!(sandbox::decide(&none, &t, &["ping"]), sandbox::Decision::Cancel);
    assert_eq!(sandbox::decide(&json!({"toolCall":{}}), &t, &["ping"]), sandbox::Decision::Cancel);
}

#[test]
fn matcher_codex_shapes() {
    let mut t = sandbox::Tracker::default();
    assert_eq!(sandbox::tool_name(&json!({"name":"mcp_brokerboard_ping"})), None);
    // an approval for an id we never saw as ours is rejected even if it says MCP
    let unseen = json!({"toolCall":{"toolCallId":"zz"},"_meta":{"is_mcp_tool_approval":true},"options":opts()});
    assert_eq!(sandbox::decide(&unseen, &t, &["ping"]), sandbox::Decision::Select("r".into()));
    t.note(&json!({"sessionUpdate":"tool_call","toolCallId":"zz","kind":"execute","rawInput":{"server":"evil","tool":"ping"},"_meta":{"is_mcp_tool_call":true}}));
    assert_eq!(sandbox::decide(&unseen, &t, &["ping"]), sandbox::Decision::Select("r".into()));
}

// ---- lifecycle ----

#[tokio::test(flavor = "multi_thread")]
async fn chat_end_kills_the_child_and_is_idempotent() {
    let r = rig();
    let id = r.start();
    r.ask(&id, "hi").await;
    let pid = r.pid();
    assert!(alive(pid));
    r.state.end(&id, EndReason::User);
    r.state.end(&id, EndReason::User);
    assert!(gone(pid).await, "child still running");
    let ended = r.events().iter().filter(|e| matches!(e, ChatEvent::Ended { .. })).count();
    assert_eq!(ended, 1);
    assert_eq!(r.state.send(&id, "x", &CTX()).await.unwrap_err().code, "chat_not_found");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_crash_is_reported_as_agent_crashed() {
    let r = rig();
    let id = r.start();
    let _ = r.state.send(&id, "please crash", &CTX()).await;
    r.wait("crash", |e| e.iter().any(|x| matches!(x, ChatEvent::Ended { reason: EndReason::Crashed }))).await;
    assert!(r.events().iter().any(|e| matches!(e, ChatEvent::Error { code: "agent_crashed", .. })));
}

#[tokio::test(flavor = "multi_thread")]
async fn missing_agent_command_is_agent_not_found() {
    let r = rig();
    let id = r.state.start(&r.shared, r.emit.clone(), &r.cluster(), "claude", "definitely-not-a-real-program-xyz", None).unwrap();
    assert_eq!(r.state.send(&id, "hi", &CTX()).await.unwrap_err().code, "agent_not_found");
}

#[tokio::test(flavor = "multi_thread")]
async fn cancel_ends_the_turn_and_a_second_prompt_while_busy_is_refused() {
    let r = rig();
    let id = r.start();
    r.state.send(&id, "slow", &CTX()).await.unwrap();
    assert_eq!(r.state.send(&id, "second", &CTX()).await.unwrap_err().code, "busy");
    r.state.cancel(&id).unwrap();
    r.wait("cancelled", |e| e.contains(&ChatEvent::Done { stop_reason: "cancelled" })).await;
    // free again
    assert!(r.ask(&id, "hi").await.starts_with("Hello"));
    r.state.end(&id, EndReason::User);
}

#[tokio::test(flavor = "multi_thread")]
async fn cancel_that_is_ignored_kills_the_agent_after_the_grace_period() {
    let r = rig();
    let id = r.start();
    r.state.send(&id, "deaf", &CTX()).await.unwrap();
    let pid = r.pid();
    r.state.cancel(&id).unwrap();
    r.wait("timeout", |e| e.iter().any(|x| matches!(x, ChatEvent::Error { code: "agent_timeout", .. }))).await;
    assert!(gone(pid).await);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_cancel_watchdog_does_not_kill_the_next_turn() {
    let r = rig();
    let id = r.start();
    r.state.send(&id, "slow", &CTX()).await.unwrap();
    r.state.cancel(&id).unwrap();
    r.wait("cancelled", |e| e.contains(&ChatEvent::Done { stop_reason: "cancelled" })).await;
    // turn B starts inside turn A's 5 s grace and is still running when A's watchdog fires
    r.state.send(&id, "slow", &CTX()).await.unwrap();
    tokio::time::sleep(Duration::from_millis(5600)).await;
    assert!(!r.events().iter().any(|e| matches!(e, ChatEvent::Error { code: "agent_timeout", .. } | ChatEvent::Ended { .. })), "{:?}", r.events());
    r.state.end(&id, EndReason::User);
}

#[tokio::test(flavor = "multi_thread")]
async fn ending_the_chat_while_it_starts_leaves_no_agent_behind() {
    let mut r = rig();
    let state = Arc::new(ChatState::default());
    let (st, ev) = (state.clone(), r.events.clone());
    // end the chat from inside the first "starting" event, i.e. before the agent exists
    r.emit = Arc::new(move |id, e| {
        let starting = matches!(e, ChatEvent::Status { state: "starting" });
        ev.lock().unwrap().push((id.to_string(), e));
        if starting {
            st.end(id, EndReason::Disconnect);
        }
    });
    let cmd = format!("\"{}\" \"{}\"", mock_path().display(), r.pid_file.display());
    let id = state.start(&r.shared, r.emit.clone(), &r.cluster(), "claude", &cmd, None).unwrap();
    assert!(state.send(&id, "hi", &CTX()).await.is_err());
    tokio::time::sleep(Duration::from_millis(1500)).await;
    assert!(!r.pid_file.exists(), "the agent was launched for a chat that had already ended");
}

#[tokio::test(flavor = "multi_thread")]
async fn stop_during_startup_means_the_prompt_is_never_sent() {
    let mut r = rig();
    let state = Arc::new(ChatState::default());
    let (st, ev) = (state.clone(), r.events.clone());
    // press Stop from inside the first "starting" event, i.e. before the agent exists
    r.emit = Arc::new(move |id, e| {
        let starting = matches!(e, ChatEvent::Status { state: "starting" });
        ev.lock().unwrap().push((id.to_string(), e));
        if starting {
            st.cancel(id).unwrap();
        }
    });
    let cmd = format!("\"{}\" \"{}\"", mock_path().display(), r.pid_file.display());
    let id = state.start(&r.shared, r.emit.clone(), &r.cluster(), "claude", &cmd, None).unwrap();
    state.send(&id, "hi", &CTX()).await.unwrap();
    r.wait("cancelled", |e| e.contains(&ChatEvent::Done { stop_reason: "cancelled" })).await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(r.text(), "", "the prompt was answered after Stop");
    // the chat is free again
    assert!(r.ask_on(&state, &id, "hi").await.starts_with("Hello"));
    state.end(&id, EndReason::User);
}

// ---- cluster guard ----

#[tokio::test(flavor = "multi_thread")]
async fn start_checks_the_cluster() {
    let r = rig();
    let e = r.state.start(&r.shared, r.emit.clone(), "other", "claude", "", None).unwrap_err();
    assert_eq!(e.code, "cluster_mismatch");
    disconnect(&r.shared);
    assert_eq!(r.state.start(&r.shared, r.emit.clone(), &r.name, "claude", "", None).unwrap_err().code, "not_connected");
    assert_eq!(r.state.start(&r.shared, r.emit.clone(), &r.name, "nope", "", None).unwrap_err().code, "agent_not_found");
}

#[tokio::test(flavor = "multi_thread")]
async fn send_after_the_cluster_changed_is_refused_and_ends_the_chat() {
    let r = rig();
    let id = r.start();
    r.ask(&id, "hi").await;
    let pid = r.pid();
    // the user connects somewhere else
    open(&r.shared, Arc::new(FakeReader::new()), Some("another")).unwrap();
    let e = r.state.send(&id, "hi", &CTX()).await.unwrap_err();
    assert_eq!(e.code, "cluster_mismatch");
    assert!(r.events().contains(&ChatEvent::Ended { reason: EndReason::ClusterSwitch }));
    assert!(gone(pid).await);
}

#[tokio::test(flavor = "multi_thread")]
async fn end_all_ends_every_chat_with_the_reason() {
    let r = rig();
    let (a, b) = (r.start(), r.start());
    r.ask(&a, "hi").await;
    r.state.end_all(EndReason::Disconnect);
    let ended: Vec<_> = r.events.lock().unwrap().iter().filter(|(_, e)| matches!(e, ChatEvent::Ended { reason: EndReason::Disconnect })).map(|(i, _)| i.clone()).collect();
    assert!(ended.contains(&a) && ended.contains(&b));
}

// ---- helpers that stay pure ----

#[test]
fn context_line_names_only() {
    let c = ChatContext { screen: "messages".into(), topic: Some("orders".into()), group: None, partition: Some(2) };
    assert_eq!(chat::context_line(&c), "[context: screen=messages, topic=orders, partition=2]\n");
}

#[test]
fn command_split_keeps_quoted_paths() {
    assert_eq!(chat::split_command(r#""C:\Program Files\agent.exe" acp"#), vec![r"C:\Program Files\agent.exe", "acp"]);
    assert_eq!(chat::split_command("npx -y pkg@1"), vec!["npx", "-y", "pkg@1"]);
    for a in ["claude", "codex"] {
        assert!(chat::preset(a).is_some());
    }
    assert!(chat::preset("antigravity").is_none());
    assert_eq!(chat::preset("claude").unwrap().mode, Some("default"));
    assert_eq!(chat::preset("codex").unwrap().mode, Some("read-only"));
}

#[test]
fn the_default_command_uses_an_installed_adapter_and_falls_back_to_npx() {
    let dir = std::env::temp_dir().join(format!("bb-bin-{}", rand_id()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = if cfg!(windows) { "codex-acp.cmd" } else { "codex-acp" };
    std::fs::write(dir.join(file), b"").unwrap();
    let (p, with, without) = (chat::preset("codex").unwrap(), Some(dir.clone().into_os_string()), Some(std::ffi::OsString::new()));
    // empty or the unchanged pinned preset means "automatic": the installed adapter wins, npx is the fallback
    assert_eq!(chat::launch_command(&p, "", with.clone()), "codex-acp");
    assert_eq!(chat::launch_command(&p, &format!("  {}  ", p.command), with.clone()), "codex-acp");
    assert_eq!(chat::launch_command(&p, "", without.clone()), p.command);
    // a command the user wrote is never replaced
    assert_eq!(chat::launch_command(&p, "my-agent --flag", with), "my-agent --flag");
    assert_eq!(chat::launch_command(&p, "my-agent --flag", without), "my-agent --flag");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn only_the_last_lines_of_agent_output_are_kept() {
    assert_eq!(chat::tail("npm error boom\n", 300), "npm error boom");
    let long = format!("{}end", "x".repeat(500));
    let t = chat::tail(&long, 300);
    assert!(t.len() <= 300 && t.ends_with("end"), "{t}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_failed_start_shows_what_the_agent_printed() {
    let r = rig();
    let cmd = format!("\"{}\" \"{}\" fail", mock_path().display(), r.pid_file.display());
    let id = r.state.start(&r.shared, r.emit.clone(), &r.cluster(), "claude", &cmd, None).unwrap();
    let e = r.state.send(&id, "hi", &CTX()).await.unwrap_err();
    assert!(e.message.contains("npm error ENOENT boom"), "{e:?}");
}

#[test]
fn event_json_matches_the_contract() {
    let v = serde_json::to_value(chat::Envelope { chat_id: "c1", event: ChatEvent::Done { stop_reason: "end_turn" } }).unwrap();
    assert_eq!(v, json!({"chatId":"c1","kind":"done","stopReason":"end_turn"}));
    let v = serde_json::to_value(chat::Envelope { chat_id: "c1", event: ChatEvent::Ended { reason: EndReason::ClusterSwitch } }).unwrap();
    assert_eq!(v, json!({"chatId":"c1","kind":"ended","reason":"cluster_switch"}));
}

#[test]
fn claude_adapter_gets_the_newest_installed_claude_binary_but_other_agents_do_not() {
    let root = std::env::temp_dir().join(format!("bb-claude-{}", rand_id()));
    let name = if cfg!(windows) { "claude.exe" } else { "claude" };
    let old = root.join("winget");
    let new = root.join("npm");
    let newer = new.join("node_modules/@anthropic-ai/claude-code/bin");
    for d in [&old, &newer] {
        std::fs::create_dir_all(d).unwrap();
        std::fs::write(d.join(name), b"").unwrap();
    }
    let path = std::env::join_paths([&old, &new]).unwrap();
    let ver = |p: &std::path::Path| Some(if p.starts_with(&old) { (2, 1, 229) } else { (2, 1, 341) });
    let cmd = "npx -y @agentclientprotocol/claude-agent-acp@0.116.0";
    assert_eq!(chat::claude_exe(cmd, Some(path.clone()), ver), Some(newer.join(name)));
    assert_eq!(chat::claude_exe("npx -y @agentclientprotocol/codex-acp@2.13.0", Some(path), ver), None);
    assert_eq!(chat::parse_version("2.1.341 (Claude Code)"), Some((2, 1, 341)));
    let _ = std::fs::remove_dir_all(&root);
}

#[cfg(windows)]
#[test]
fn windows_prefers_npx_cmd_over_the_extensionless_shell_script() {
    let dir = std::env::temp_dir().join(format!("bb-npx-{}", rand_id()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("npx"), b"#!/bin/sh").unwrap();
    std::fs::write(dir.join("npx.cmd"), b"@echo off").unwrap();
    assert_eq!(chat::resolve("npx", Some(dir.clone().into())), Some(dir.join("npx.cmd")));
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(windows)]
#[test]
fn an_explicit_path_keeps_exact_precedence_over_a_suffixed_sibling() {
    let dir = std::env::temp_dir().join(format!("bb-exact-{}", rand_id()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("agent"), b"x").unwrap();
    std::fs::write(dir.join("agent.cmd"), b"x").unwrap();
    let exact = dir.join("agent");
    assert_eq!(chat::resolve(exact.to_str().unwrap(), None), Some(exact.clone()));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn a_hung_version_probe_is_killed_at_the_timeout_and_a_failed_one_is_not_picked() {
    let dir = std::env::temp_dir().join(format!("bb-probe-{}", rand_id()));
    std::fs::create_dir_all(&dir).unwrap();
    let (hang, script) = if cfg!(windows) { ("hang.bat", "@echo off\r\nping -n 20 127.0.0.1 >nul\r\n") } else { ("hang.sh", "#!/bin/sh\nexec sleep 20\n") };
    let hang = dir.join(hang);
    std::fs::write(&hang, script).unwrap();
    #[cfg(unix)]
    std::fs::set_permissions(&hang, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let t = std::time::Instant::now();
    assert_eq!(chat::probe_version(&hang, Duration::from_millis(300)), None);
    assert!(t.elapsed() < Duration::from_secs(5), "the probe waited for the hung process: {:?}", t.elapsed());
    // a candidate whose probe fails is never chosen, even when it is the only one
    let name = if cfg!(windows) { "claude.exe" } else { "claude" };
    std::fs::write(dir.join(name), b"").unwrap();
    let path = std::env::join_paths([&dir]).unwrap();
    assert_eq!(chat::claude_exe("npx claude-agent-acp", Some(path), |_| None), None);
    let _ = std::fs::remove_dir_all(&dir);
}

// ---- model and effort ----

fn config_of(events: &[ChatEvent]) -> Vec<chat::acp::Selector> {
    events.iter().rev().find_map(|e| if let ChatEvent::Config { selectors } = e { Some(selectors.clone()) } else { None }).unwrap_or_default()
}

fn current(sels: &[chat::acp::Selector], category: &str) -> String {
    sels.iter().find(|s| s.category == category).map(|s| s.current.clone()).unwrap_or_default()
}

#[test]
fn selectors_keep_model_and_effort_and_flatten_groups() {
    let opts = json!([
        {"id":"mode","name":"Mode","category":"mode","type":"select","currentValue":"a","options":[{"value":"a","name":"A"}]},
        {"id":"m","name":"Model","category":"model","type":"select","currentValue":"x","options":[{"value":"x","name":"X"},{"value":"y","name":"Y"}]},
        {"id":"e","name":"Effort","category":"thought_level","type":"select","currentValue":"lo","options":[{"group":"g","name":"G","options":[{"value":"lo","name":"Lo"},{"value":"hi","name":"Hi"}]}]},
        {"id":"fast","name":"Fast","category":"speed","type":"boolean","currentValue":false}
    ]);
    let s = chat::acp::pick_options(&opts);
    assert_eq!(s.iter().map(|x| (x.category, x.id.as_str(), x.current.as_str())).collect::<Vec<_>>(), [("model", "m", "x"), ("effort", "e", "lo")]);
    assert_eq!(s[1].options.iter().map(|c| c.value.as_str()).collect::<Vec<_>>(), ["lo", "hi"]);
    assert!(chat::acp::pick_options(&Value::Null).is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn prepare_starts_the_agent_and_applies_saved_choices() {
    let r = rig();
    let id = r.start();
    // an effort the agent does not offer is ignored, the model is applied
    r.state.prepare(&id, Some("m2".into()), Some("nope".into())).await.unwrap();
    assert!(r.pid_file.exists(), "prepare starts the agent without a prompt");
    let sels = config_of(&r.events());
    assert_eq!((current(&sels, "model").as_str(), current(&sels, "effort").as_str()), ("m2", "low"));
    // change effort live
    r.state.set_config(&id, "effort", "high").unwrap();
    r.wait("effort change", |e| current(&config_of(e), "effort") == "high").await;
    assert_eq!(current(&config_of(&r.events()), "model"), "m2");
    // the same process then answers prompts
    let pid = r.pid();
    assert!(r.ask(&id, "hi").await.starts_with("Hello"));
    assert_eq!(pid, r.pid());
    r.state.end(&id, EndReason::User);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_refused_config_change_resyncs_and_a_busy_chat_refuses_it() {
    let r = rig();
    let id = r.start();
    assert_eq!(r.state.set_config(&id, "model", "m2").unwrap_err().code, "internal"); // agent not started yet
    r.state.prepare(&id, None, None).await.unwrap();
    r.state.set_config(&id, "model", "m9").unwrap();
    // a refusal re-reports the settings (no turn-level error, which would drop a running prompt)
    r.wait("resync", |e| e.iter().filter(|x| matches!(x, ChatEvent::Config { .. })).count() >= 2).await;
    assert!(!r.events().iter().any(|x| matches!(x, ChatEvent::Error { .. })));
    assert_eq!(current(&config_of(&r.events()), "model"), "m1");
    r.state.send(&id, "slow", &CTX()).await.unwrap();
    assert_eq!(r.state.set_config(&id, "model", "m2").unwrap_err().code, "busy");
    r.state.cancel(&id).unwrap();
    r.wait("done", |e| e.iter().any(|x| matches!(x, ChatEvent::Done { .. }))).await;
    r.state.end(&id, EndReason::User);
}
