//! Chat assistant backend (docs/chat/contract.md). Read-only: nothing here touches `write()`, `require_writes` or Allow writes.
//! Layout: `mcp` loopback tool server, `acp` agent client, `sandbox` permission matcher, `error` codes. State lives in `ChatState`.

pub mod acp;
pub mod error;
pub mod history;
pub mod mcp;
pub mod sandbox;
pub mod tools;

pub use error::ChatError;

use crate::Shared;
use acp::Cmd;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{atomic::AtomicBool, atomic::AtomicU64, atomic::Ordering, Arc, Mutex},
    time::Duration,
};
use tokio::sync::{mpsc, oneshot};

// ---- events (contract section 2) ----

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum EndReason {
    User,
    ClusterSwitch,
    Disconnect,
    Exit,
    Crashed,
    CancelTimeout,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase", rename_all_fields = "camelCase")]
pub enum ChatEvent {
    Status { state: &'static str },
    Delta { text: String },
    Tool { id: String, name: String, state: &'static str },
    /// the agent's model and effort dropdowns with their current values; sent when it is ready and after each change
    Config { selectors: Vec<acp::Selector> },
    Done { stop_reason: &'static str },
    Error { code: &'static str, message: String },
    Ended { reason: EndReason },
}

/// The payload of the `chat-event` Tauri event: `{ chatId } & ChatEvent`.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Envelope<'a> {
    pub chat_id: &'a str,
    #[serde(flatten)]
    pub event: ChatEvent,
}

/// How events leave the module: `(chatId, event)`. lib.rs wires it to `app.emit("chat-event", Envelope)`.
pub type EmitFn = Arc<dyn Fn(&str, ChatEvent) + Send + Sync>;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatContext {
    pub screen: String,
    pub topic: Option<String>,
    pub group: Option<String>,
    pub partition: Option<i32>,
}

/// One line, names only, prepended to the prompt.
pub fn context_line(c: &ChatContext) -> String {
    let mut s = format!("[context: screen={}", c.screen);
    for (k, v) in [("topic", &c.topic), ("group", &c.group)] {
        if let Some(v) = v {
            s += &format!(", {k}={v}");
        }
    }
    if let Some(p) = c.partition {
        s += &format!(", partition={p}");
    }
    s + "]\n"
}

// ---- per-agent launch presets (docs/chat/agents.md) ----

pub struct Preset {
    /// pinned default; the user can edit the command in Settings (presets go stale)
    pub command: &'static str,
    /// the adapter's installed binary (`npm i -g`); used when it is on PATH and the user kept the default command
    pub bin: &'static str,
    /// `session/set_mode` after `session/new`, so the agent asks before every tool use
    pub mode: Option<&'static str>,
}

pub fn preset(agent: &str) -> Option<Preset> {
    Some(match agent {
        "claude" => Preset { command: "npx -y @agentclientprotocol/claude-agent-acp@0.116.0", bin: "claude-agent-acp", mode: Some("default") },
        "codex" => Preset { command: "npx -y @agentclientprotocol/codex-acp@2.13.0", bin: "codex-acp", mode: Some("read-only") },
        _ => return None,
    })
}

/// The command to run. Empty or the unchanged pinned preset means automatic: an installed adapter if one is on PATH (no npx download, no npx cache),
/// else the pinned npx command. Anything the user wrote is used as is.
pub fn launch_command(p: &Preset, given: &str, path: Option<std::ffi::OsString>) -> String {
    let given = given.trim();
    if given.is_empty() || given == p.command {
        return if resolve(p.bin, path).is_some() { p.bin } else { p.command }.to_string();
    }
    given.to_string()
}

/// The last `max` bytes of the agent's output (on a char boundary), trimmed: what shows in a start error.
pub fn tail(s: &str, max: usize) -> String {
    let s = s.trim();
    let mut from = s.len().saturating_sub(max);
    while !s.is_char_boundary(from) {
        from += 1;
    }
    s[from..].to_string()
}

fn with_output(mut e: ChatError, out: &str) -> ChatError {
    let out = tail(out, 300);
    if !out.is_empty() {
        e.message = format!("{}\n{out}", e.message);
    }
    e
}

/// Keeps the last 2 KB of the agent's stderr, read to the end so the pipe never fills.
fn watch_stderr(err: tokio::process::ChildStderr) -> (Arc<Mutex<String>>, tokio::task::JoinHandle<()>) {
    use tokio::io::AsyncReadExt;
    let buf = Arc::new(Mutex::new(String::new()));
    let b = buf.clone();
    let h = tokio::spawn(async move {
        let (mut err, mut chunk) = (err, [0u8; 1024]);
        while let Ok(n) = err.read(&mut chunk).await {
            if n == 0 {
                break;
            }
            let mut g = b.lock().unwrap_or_else(|e| e.into_inner());
            g.push_str(&String::from_utf8_lossy(&chunk[..n]));
            let t = tail(&g, 2000);
            *g = t;
        }
    });
    (buf, h)
}

/// Split on spaces; a "double quoted" part keeps its spaces (Windows paths).
pub fn split_command(s: &str) -> Vec<String> {
    let (mut out, mut cur, mut quoted, mut any) = (vec![], String::new(), false, false);
    for ch in s.chars() {
        match ch {
            '"' => (quoted, any) = (!quoted, true),
            c if c.is_whitespace() && !quoted => {
                if any {
                    out.push(std::mem::take(&mut cur));
                    any = false;
                }
            }
            c => (cur.push(c), any = true).1,
        }
    }
    if any {
        out.push(cur);
    }
    out
}

/// Windows spawns `npx` by bare name (`.cmd` / `.exe`), so look the program up on PATH ourselves.
/// For a bare name Windows tries the bare name last: npm leaves an extensionless `npx` shell script next to `npx.cmd`, and spawning it fails with os error 193.
pub fn resolve(program: &str, path: Option<std::ffi::OsString>) -> Option<PathBuf> {
    let exts: &[&str] = if cfg!(windows) { &[".exe", ".cmd", ".bat", ""] } else { &[""] };
    let try_in = |dir: &Path| exts.iter().map(|e| dir.join(format!("{program}{e}"))).find(|p| p.is_file());
    if program.contains(['/', '\\']) {
        // an explicit path is taken exactly as written; only a missing file falls back to its suffixed siblings
        let exact = Path::new(program);
        return if exact.is_file() { Some(exact.to_path_buf()) } else { try_in(Path::new("")) };
    }
    std::env::split_paths(&path?).find_map(|d| try_in(&d))
}

/// The Claude adapter run through `npx` lacks its native binary ("Claude native binary not found"), so point it at an installed one.
/// Only a real executable counts (the npm `claude.cmd` shim is a script), and the newest wins: the adapter needs Claude Code 2.1.326+,
/// while an old winget copy can sit earlier on PATH. The npm package keeps its native exe under `node_modules/@anthropic-ai/claude-code/bin`.
pub fn claude_exe(command: &str, path: Option<std::ffi::OsString>, version: impl Fn(&Path) -> Option<(u32, u32, u32)>) -> Option<PathBuf> {
    if !command.contains("claude") {
        return None;
    }
    let name = if cfg!(windows) { "claude.exe" } else { "claude" };
    let mut found = Vec::new();
    for d in std::env::split_paths(&path?) {
        found.push(d.join(name));
        found.push(d.join("node_modules/@anthropic-ai/claude-code/bin").join(name));
    }
    found.into_iter().filter(|p| p.is_file()).filter_map(|p| version(&p).map(|v| (v, p))).max_by_key(|(v, _)| *v).map(|(_, p)| p)
}

pub fn parse_version(out: &str) -> Option<(u32, u32, u32)> {
    let mut n = out.split_whitespace().next()?.split('.').map(|x| x.parse().ok());
    Some((n.next()??, n.next()??, n.next()??))
}

/// `<p> --version`, ready or not within `timeout`. A probe that does not exit in time is killed and reaped.
pub fn probe_version(p: &Path, timeout: std::time::Duration) -> Option<(u32, u32, u32)> {
    let mut c = std::process::Command::new(p);
    c.arg("--version").stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null());
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut c, 0x0800_0000);
    let mut child = c.spawn().ok()?;
    let end = std::time::Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break s,
            Ok(None) if std::time::Instant::now() < end => std::thread::sleep(std::time::Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    };
    let mut out = String::new();
    std::io::Read::read_to_string(&mut child.stdout.take()?, &mut out).ok()?;
    status.success().then(|| parse_version(&out)).flatten()
}

fn claude_version(p: &Path) -> Option<(u32, u32, u32)> {
    probe_version(p, std::time::Duration::from_secs(3))
}

/// Login files live under the home dir (agents.md: no env vars needed), so pass the system basics, nothing else (no API keys, no tokens).
const ENV_KEEP: &[&str] = &[
    "PATH", "PATHEXT", "SystemRoot", "SYSTEMROOT", "SystemDrive", "windir", "COMSPEC", "TEMP", "TMP", "TMPDIR", "USERPROFILE", "HOMEDRIVE",
    "HOMEPATH", "HOME", "USER", "USERNAME", "APPDATA", "LOCALAPPDATA", "ProgramData", "ProgramFiles", "ProgramFiles(x86)", "LANG", "XDG_CONFIG_HOME",
    "XDG_DATA_HOME", "XDG_CACHE_HOME",
];

/// `claude_exe` is looked up by the caller beforehand: its `--version` probes block, so they must not run under the `live` lock.
fn spawn_agent(command: &str, cwd: &Path, claude: Option<PathBuf>) -> Result<tokio::process::Child, ChatError> {
    let parts = split_command(command);
    let prog = parts.first().ok_or_else(|| ChatError::new("agent_not_found", "the agent command is empty"))?;
    let path = resolve(prog, std::env::var_os("PATH")).ok_or_else(|| ChatError::new("agent_not_found", format!("`{prog}` was not found on PATH")))?;
    let mut c = tokio::process::Command::new(path);
    c.args(&parts[1..]).current_dir(cwd).env_clear();
    for k in ENV_KEEP {
        if let Some(v) = std::env::var_os(k) {
            c.env(k, v);
        }
    }
    // Claude loads our 16 tools up front instead of searching for them, so its ToolSearch never hits the strict permission gate (unverified with the adapter)
    c.env("ENABLE_TOOL_SEARCH", "false");
    if let Some(exe) = claude {
        c.env("CLAUDE_CODE_EXECUTABLE", exe);
    }
    c.stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped()).kill_on_drop(true);
    #[cfg(windows)]
    c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    #[cfg(unix)]
    c.process_group(0);
    c.spawn().map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => ChatError::new("agent_not_found", e),
        _ => ChatError::new("agent_start_failed", e),
    })
}

/// What the agent printed so far; waits briefly for the pipe to close so a process that just exited has its last words in.
async fn agent_output(err: Option<(Arc<Mutex<String>>, tokio::task::JoinHandle<()>)>) -> String {
    let Some((buf, h)) = err else { return String::new() };
    let _ = tokio::time::timeout(Duration::from_millis(300), h).await;
    let g = buf.lock().unwrap_or_else(|e| e.into_inner());
    g.clone()
}

/// Kill the process and every child it started (npx -> node, agent -> its tools).
pub fn kill_tree(pid: u32) {
    let mut c;
    #[cfg(windows)]
    {
        c = std::process::Command::new("taskkill");
        c.args(["/PID", &pid.to_string(), "/T", "/F"]);
        std::os::windows::process::CommandExt::creation_flags(&mut c, 0x0800_0000);
    }
    #[cfg(unix)]
    {
        c = std::process::Command::new("kill");
        c.args(["-KILL", "--", &format!("-{pid}")]);
    }
    let _ = c.stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).status();
}

// ---- state ----

/// Everything a started chat owns. `teardown` releases it, synchronously.
struct Live {
    tx: mpsc::UnboundedSender<Cmd>,
    pid: u32,
    cwd: PathBuf,
    mcp: mcp::Mcp,
    /// set before a deliberate kill, so the exit watcher does not report a crash
    stopped: Arc<AtomicBool>,
}

impl Live {
    fn teardown(self) {
        self.stopped.store(true, Ordering::SeqCst);
        kill_tree(self.pid);
        self.mcp.stop();
        let _ = std::fs::remove_dir_all(&self.cwd);
    }
}

struct Chat {
    id: String,
    cluster: String,
    command: String,
    mode: Option<&'static str>,
    shared: Shared,
    emit: EmitFn,
    payloads: Arc<AtomicBool>,
    /// set by the first `send`; until then the agent's tools refuse to run
    armed: Arc<AtomicBool>,
    offset_at_time: bool,
    busy: Arc<AtomicBool>,
    /// bumped by every `send`; a cancel watchdog only acts on the turn it was started for
    turn: AtomicU64,
    /// makes "become busy + bump turn" and the watchdog's "same turn and busy?" check atomic against each other
    turn_gate: Mutex<()>,
    /// Stop pressed during the current turn; a prompt still waiting for the agent to start is dropped instead of sent
    stop_asked: AtomicBool,
    ended: AtomicBool,
    live: Mutex<Option<Live>>,
    /// saved model and effort, set by `prepare` before the agent starts
    initial: Mutex<(Option<String>, Option<String>)>,
    /// serialises the lazy start
    starting: tokio::sync::Mutex<()>,
}

impl Chat {
    fn say(&self, e: ChatEvent) {
        (self.emit)(&self.id, e);
    }

    fn sender(&self) -> Option<mpsc::UnboundedSender<Cmd>> {
        self.live.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map(|l| l.tx.clone())
    }

    /// Stop everything, tell the UI once. Idempotent.
    fn terminate(&self, reason: EndReason) {
        if self.ended.swap(true, Ordering::SeqCst) {
            return;
        }
        if let Some(l) = self.live.lock().unwrap_or_else(|e| e.into_inner()).take() {
            l.teardown();
        }
        self.say(ChatEvent::Ended { reason });
    }

    fn check_cluster(&self) -> Result<(), ChatError> {
        check_cluster(&self.shared, &self.cluster)
    }

    /// First send: MCP server, temp cwd, agent process, handshake. Later sends reuse it.
    async fn ensure_live(self: &Arc<Self>) -> Result<mpsc::UnboundedSender<Cmd>, ChatError> {
        let _once = self.starting.lock().await;
        if let Some(tx) = self.sender() {
            return Ok(tx);
        }
        // Step 1: start MCP server
        self.say(ChatEvent::Status { state: "starting" });
        let tools = mcp::registry();
        let names: Vec<&'static str> = tools.iter().map(|d| d.name).collect();
        let ctx = Arc::new(mcp::ToolCtx { shared: self.shared.clone(), cluster: self.cluster.clone(), payloads: self.payloads.clone(), offset_at_time: self.offset_at_time, armed: self.armed.clone() });
        let mcp = mcp::start(ctx, tools).await.map_err(|e| ChatError::new("internal", e))?;
        // Step 2: make empty temp cwd
        let cwd = std::env::temp_dir().join(format!("brokerboard-chat-{}", self.id));
        std::fs::create_dir_all(&cwd).map_err(|e| ChatError::new("internal", e))?;
        let fail = |e: ChatError, cwd: &Path| {
            let _ = std::fs::remove_dir_all(cwd);
            e
        };
        // Step 3: look up the Claude executable (blocking `--version` probes, so off the async thread and before the lock)
        let (cmd, path) = (self.command.clone(), std::env::var_os("PATH"));
        let claude = tokio::task::spawn_blocking(move || claude_exe(&cmd, path, claude_version)).await.ok().flatten();
        // Step 3b: spawn agent process. The `live` lock is held from the `ended` check to the install below (no await in between),
        // so `terminate` either ran first (nothing is launched) or waits and then tears down what we launched.
        let (mut child, tx, ready_rx, stopped, err) = {
            let mut slot = self.live.lock().unwrap_or_else(|e| e.into_inner());
            if self.ended.load(Ordering::SeqCst) {
                drop(slot);
                mcp.stop();
                let _ = std::fs::remove_dir_all(&cwd);
                return Err(ChatError::new("agent_crashed", "the chat ended while starting"));
            }
            let mut child = spawn_agent(&self.command, &cwd, claude).map_err(|e| fail(e, &cwd))?;
            let pid = child.id().unwrap_or_default();
            let (stdin, stdout) = (child.stdin.take(), child.stdout.take());
            let err = child.stderr.take().map(watch_stderr);
            let (Some(stdin), Some(stdout)) = (stdin, stdout) else {
                kill_tree(pid);
                return Err(fail(ChatError::new("agent_start_failed", "no stdio pipes"), &cwd));
            };
            // Step 4: run ACP handshake
            let (tx, rx) = mpsc::unbounded_channel();
            let (ready_tx, ready_rx) = oneshot::channel();
            let stopped = Arc::new(AtomicBool::new(false));
            let me = self.clone();
            let emit: acp::Emit = Arc::new(move |e| me.say(e));
            let (model, effort) = self.initial.lock().unwrap_or_else(|e| e.into_inner()).clone();
            let params = acp::Params {
                cwd: cwd.clone(),
                mcp_url: mcp.url(),
                token: mcp.token.clone(),
                mode: self.mode,
                tools: names,
                model,
                effort,
                emit,
                rx,
                ready: ready_tx,
                busy: self.busy.clone(),
            };
            let live = Live { tx: tx.clone(), pid, cwd: cwd.clone(), mcp, stopped: stopped.clone() };
            *slot = Some(live);
            drop(slot);
            tokio::spawn(acp::run(stdin, stdout, params));
            (child, tx, ready_rx, stopped, err)
        };
        // Step 5: watch for crash
        let me = self.clone();
        tokio::spawn(async move {
            let _ = child.wait().await;
            if !stopped.load(Ordering::SeqCst) {
                me.say(ChatEvent::Error { code: "agent_crashed", message: "the agent process exited".into() });
                me.terminate(EndReason::Crashed);
            }
        });
        // Step 6: wait until ready
        match ready_rx.await {
            Ok(Ok(())) if !self.ended.load(Ordering::SeqCst) => {
                self.say(ChatEvent::Status { state: "ready" });
                Ok(tx)
            }
            Ok(Ok(())) => Err(ChatError::new("agent_crashed", "the chat ended while starting")),
            Ok(Err(e)) => {
                if let Some(l) = self.live.lock().unwrap_or_else(|e| e.into_inner()).take() {
                    l.teardown();
                }
                Err(with_output(e, &agent_output(err).await))
            }
            // handshake task ended without answering: the agent died
            Err(_) => {
                self.terminate(EndReason::Crashed);
                Err(with_output(ChatError::new("agent_crashed", "the agent exited during start"), &agent_output(err).await))
            }
        }
    }
}

/// Same guard as `delete_group`: the chat only works against the cluster it was started on.
fn check_cluster(shared: &Shared, cluster: &str) -> Result<(), ChatError> {
    match shared.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        None => Err(ChatError::new("not_connected", "not connected")),
        Some(c) if c.name != cluster => Err(ChatError::new("cluster_mismatch", "the connected cluster changed")),
        Some(_) => Ok(()),
    }
}

#[derive(Default)]
pub struct ChatState {
    chats: Mutex<HashMap<String, Arc<Chat>>>,
}

const CANCEL_GRACE: Duration = Duration::from_secs(5);

impl ChatState {
    fn get(&self, id: &str) -> Result<Arc<Chat>, ChatError> {
        self.chats.lock().unwrap_or_else(|e| e.into_inner()).get(id).cloned().ok_or_else(|| ChatError::new("chat_not_found", id))
    }

    /// `chat_start`: validate and register. Spawns nothing.
    pub fn start(&self, shared: &Shared, emit: EmitFn, cluster: &str, agent: &str, command: &str, offset_at_time: Option<bool>) -> Result<String, ChatError> {
        // Step 1: check agent exists
        let p = preset(agent).ok_or_else(|| ChatError::new("agent_not_found", format!("unknown agent {agent}")))?;
        // Step 2: check connected cluster
        check_cluster(shared, cluster)?;
        // Step 3: register chat only
        let id = mcp::random_token()[..32].to_string();
        let command = launch_command(&p, command, std::env::var_os("PATH"));
        let chat = Arc::new(Chat {
            id: id.clone(),
            cluster: cluster.into(),
            command,
            mode: p.mode,
            shared: shared.clone(),
            emit,
            payloads: Arc::new(AtomicBool::new(false)),
            armed: Arc::new(AtomicBool::new(false)),
            offset_at_time: offset_at_time.unwrap_or(true),
            busy: Arc::new(AtomicBool::new(false)),
            turn: AtomicU64::new(0),
            turn_gate: Mutex::new(()),
            stop_asked: AtomicBool::new(false),
            ended: AtomicBool::new(false),
            live: Mutex::new(None),
            initial: Mutex::new((None, None)),
            starting: tokio::sync::Mutex::new(()),
        });
        self.chats.lock().unwrap_or_else(|e| e.into_inner()).insert(id.clone(), chat);
        Ok(id)
    }

    /// `chat_send`: lazy start on the first call, then hand the prompt to the agent. Output arrives as events.
    pub async fn send(&self, id: &str, text: &str, context: &ChatContext) -> Result<(), ChatError> {
        // Step 1: find chat, check cluster
        let chat = self.get(id)?;
        if let Err(e) = chat.check_cluster() {
            self.end(id, EndReason::ClusterSwitch);
            return Err(e);
        }
        // Step 2: reject if busy
        {
            let _g = chat.turn_gate.lock().unwrap_or_else(|e| e.into_inner());
            if chat.busy.swap(true, Ordering::SeqCst) {
                return Err(ChatError::new("busy", "a prompt is already running"));
            }
            chat.turn.fetch_add(1, Ordering::SeqCst);
            chat.stop_asked.store(false, Ordering::SeqCst);
            chat.armed.store(true, Ordering::SeqCst);
        }
        let sent = async {
            // Step 3: start agent if needed
            let tx = chat.ensure_live().await?;
            // Step 4: send prompt, unless Stop came in while the agent was starting
            if chat.stop_asked.load(Ordering::SeqCst) {
                chat.busy.store(false, Ordering::SeqCst);
                chat.say(ChatEvent::Done { stop_reason: "cancelled" });
                return Ok(());
            }
            chat.say(ChatEvent::Status { state: "busy" });
            tx.send(Cmd::Prompt(format!("{}{text}", context_line(context)))).map_err(|_| ChatError::new("agent_crashed", "the agent is gone"))
        }
        .await;
        if sent.is_err() {
            chat.busy.store(false, Ordering::SeqCst);
        }
        sent
    }

    /// `chat_prepare`: start the agent now (instead of at the first send) so its model and effort lists are known; `model` and `effort` are the saved choices.
    pub async fn prepare(&self, id: &str, model: Option<String>, effort: Option<String>) -> Result<(), ChatError> {
        let chat = self.get(id)?;
        chat.check_cluster()?;
        *chat.initial.lock().unwrap_or_else(|e| e.into_inner()) = (model, effort);
        chat.ensure_live().await.map(|_| ())
    }

    /// `chat_set_config`: change the model or effort (`category`) of the running agent; the answer is a `Config` event. Not while a prompt runs.
    pub fn set_config(&self, id: &str, category: &str, value: &str) -> Result<(), ChatError> {
        let chat = self.get(id)?;
        if chat.busy.load(Ordering::SeqCst) {
            return Err(ChatError::new("busy", "a prompt is running"));
        }
        let tx = chat.sender().ok_or_else(|| ChatError::new("internal", "the agent is not running"))?;
        tx.send(Cmd::SetConfig { category: category.into(), value: value.into() }).map_err(|_| ChatError::new("agent_crashed", "the agent is gone"))
    }

    /// `chat_cancel`: `session/cancel`; if the turn is still running 5 s later, kill the agent.
    pub fn cancel(&self, id: &str) -> Result<(), ChatError> {
        let chat = self.get(id)?;
        chat.stop_asked.store(true, Ordering::SeqCst);
        if let Some(tx) = chat.sender() {
            // Step 1: ask agent to cancel
            let _ = tx.send(Cmd::Cancel);
            // Step 2: kill after grace, unless that turn ended (a newer turn is not ours to kill)
            let turn = chat.turn.load(Ordering::SeqCst);
            tokio::spawn(async move {
                tokio::time::sleep(CANCEL_GRACE).await;
                let stuck = {
                    let _g = chat.turn_gate.lock().unwrap_or_else(|e| e.into_inner());
                    chat.turn.load(Ordering::SeqCst) == turn && chat.busy.load(Ordering::SeqCst) && !chat.ended.load(Ordering::SeqCst)
                };
                if stuck {
                    chat.say(ChatEvent::Error { code: "agent_timeout", message: "the agent did not stop after cancel".into() });
                    chat.terminate(EndReason::CancelTimeout);
                }
            });
        }
        Ok(())
    }

    pub fn payloads(&self, id: &str, on: bool) -> Result<(), ChatError> {
        self.get(id)?.payloads.store(on, Ordering::SeqCst);
        Ok(())
    }

    /// `chat_end`: idempotent, synchronous.
    pub fn end(&self, id: &str, reason: EndReason) {
        let chat = self.chats.lock().unwrap_or_else(|e| e.into_inner()).remove(id);
        if let Some(c) = chat {
            c.terminate(reason);
        }
    }

    /// Cluster switch, disconnect, app exit.
    pub fn end_all(&self, reason: EndReason) {
        let all: Vec<_> = self.chats.lock().unwrap_or_else(|e| e.into_inner()).drain().map(|(_, c)| c).collect();
        for c in all {
            c.terminate(reason);
        }
    }
}
