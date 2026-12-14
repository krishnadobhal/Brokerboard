//! Loopback MCP server (contract section 4): rmcp streamable HTTP behind a bearer-token layer, read-only tools only.

use crate::{ClusterReader, Shared};
use rmcp::{
    handler::server::ServerHandler,
    model::{
        CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, Implementation, JsonObject, ListToolsResult,
        PaginatedRequestParams, ServerCapabilities, ServerConfig, Tool, ToolAnnotations,
    },
    service::RequestContext,
    transport::streamable_http_server::{session::local::LocalSessionManager, StreamableHttpServerConfig, StreamableHttpService},
    ErrorData as McpError, RoleServer,
};
use serde_json::{json, Value};
use std::{
    future::Future,
    sync::{atomic::{AtomicBool, Ordering}, Arc},
    time::Duration,
};
use tokio_util::sync::CancellationToken;

/// Tool names the registry may contain (contract section 6, plus `ping` for the plumbing). A test enforces it.
pub const ALLOWED: &[&str] = &[
    "ping", "cluster_overview", "list_brokers", "find_problems", "list_topics", "describe_topic", "topic_configs", "topic_consumers",
    "list_groups", "describe_group", "group_lag", "find_members", "lag_trend", "read_messages", "search_messages", "offset_at_time",
    "sample_topic",
];

pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(10);
pub const MESSAGES_TIMEOUT: Duration = Duration::from_secs(20);

thread_local! {
    static DEADLINE: std::cell::Cell<Option<std::time::Instant>> = const { std::cell::Cell::new(None) };
}

/// The end of the running tool call's time budget. Dropping the join handle on timeout does not stop a blocking tool, so tools check this themselves.
/// `None` outside the MCP server (direct calls in tests).
pub fn deadline() -> Option<std::time::Instant> {
    DEADLINE.with(|d| d.get())
}

/// Run `f` on this thread with `deadline()` set to `end`.
pub fn with_deadline<T>(end: std::time::Instant, f: impl FnOnce() -> T) -> T {
    let prev = DEADLINE.with(|d| d.replace(Some(end)));
    let out = f();
    DEADLINE.with(|d| d.set(prev));
    out
}

/// What a tool sees. One per chat, bound to the cluster the chat was started on.
pub struct ToolCtx {
    pub shared: Shared,
    pub cluster: String,
    /// the per-chat "include message payloads" toggle (`chat_payloads`); message tools return `payloads_disabled` while false
    pub payloads: Arc<AtomicBool>,
    /// the Settings switch "Allow offset_at_time", fixed at `chat_start`; `offset_at_time` returns `tool_disabled` while false
    pub offset_at_time: bool,
    /// false until the user's first Send: the agent starts early (to list its models) but may not read the cluster before then
    pub armed: Arc<AtomicBool>,
}

impl ToolCtx {
    /// The reader of the connected cluster, only while it is still the chat's cluster.
    pub fn reader(&self) -> Result<Arc<dyn ClusterReader>, ToolError> {
        let g = self.shared.lock().unwrap_or_else(|e| e.into_inner());
        match g.as_ref() {
            Some(c) if c.name == self.cluster => Ok(c.reader.clone()),
            _ => Err(ToolError::new("reader_error", "the connected cluster changed")),
        }
    }
}

/// `{"error":{code,message,suggestions?}}` (contract section 5)
#[derive(Debug, Clone, PartialEq)]
pub struct ToolError {
    pub code: &'static str,
    pub message: String,
    pub suggestions: Vec<String>,
}

impl ToolError {
    pub fn new(code: &'static str, message: impl std::fmt::Display) -> Self {
        Self { code, message: message.to_string(), suggestions: vec![] }
    }
    pub fn to_json(&self) -> Value {
        let mut e = json!({ "code": self.code, "message": self.message });
        if !self.suggestions.is_empty() {
            e["suggestions"] = json!(self.suggestions);
        }
        json!({ "error": e })
    }
}

/// A tool is a plain blocking function: it runs through `spawn_blocking` with `timeout`.
pub type ToolFn = fn(&ToolCtx, Value) -> Result<Value, ToolError>;

pub struct ToolDef {
    pub name: &'static str,
    pub description: &'static str,
    /// JSON schema of the input object
    pub input_schema: Value,
    pub timeout: Duration,
    pub run: ToolFn,
}

fn ping(_: &ToolCtx, _: Value) -> Result<Value, ToolError> {
    Ok(json!({ "pong": true }))
}

/// Every tool the assistant has. All are read-only (the server stamps `readOnlyHint: true` on each).
/// The tools agent adds its tools here: `tools::register(&mut v)`.
pub fn registry() -> Vec<ToolDef> {
    let mut v = vec![ToolDef {
        name: "ping",
        description: "Health check. Returns {\"pong\":true}.",
        input_schema: json!({ "type": "object", "properties": {} }),
        timeout: DEFAULT_TIMEOUT,
        run: ping,
    }];
    super::tools::register(&mut v);
    v
}

#[derive(Clone)]
struct Bridge {
    ctx: Arc<ToolCtx>,
    tools: Arc<Vec<ToolDef>>,
}

fn text_result(v: &Value, is_error: bool) -> CallToolResponse {
    let blocks = vec![ContentBlock::text(v.to_string())];
    (if is_error { CallToolResult::error(blocks) } else { CallToolResult::success(blocks) }).into()
}

impl ServerHandler for Bridge {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("brokerboard", env!("CARGO_PKG_VERSION")))
    }

    fn list_tools(
        &self,
        _: Option<PaginatedRequestParams>,
        _: RequestContext<RoleServer>,
    ) -> impl Future<Output = Result<ListToolsResult, McpError>> + Send + '_ {
        // Step 1: list tools, all read-only
        let tools = self
            .tools
            .iter()
            .map(|d| {
                let schema: JsonObject = d.input_schema.as_object().cloned().unwrap_or_default();
                Tool::new(d.name, d.description, Arc::new(schema)).with_annotations(ToolAnnotations::new().read_only(true))
            })
            .collect();
        std::future::ready(Ok(ListToolsResult::with_all_items(tools)))
    }

    fn call_tool(
        &self,
        req: CallToolRequestParams,
        _: RequestContext<RoleServer>,
    ) -> impl Future<Output = Result<CallToolResponse, McpError>> + Send + '_ {
        let ctx = self.ctx.clone();
        let tools = self.tools.clone();
        async move {
            // Step 1: find tool by name
            let Some(def) = tools.iter().find(|d| d.name == req.name) else {
                return Ok(text_result(&ToolError::new("invalid_input", format!("unknown tool {}", req.name)).to_json(), true));
            };
            if !ctx.armed.load(Ordering::SeqCst) {
                return Ok(text_result(&ToolError::new("not_started", "tools are available once the user sends a prompt").to_json(), true));
            }
            // Step 2: run on blocking thread
            let (run, timeout) = (def.run, def.timeout);
            let args = Value::Object(req.arguments.unwrap_or_default());
            let end = std::time::Instant::now() + timeout;
            let job = tokio::task::spawn_blocking(move || with_deadline(end, || run(&ctx, args)));
            // Step 3: apply timeout, map errors
            let out = match tokio::time::timeout(timeout, job).await {
                Ok(Ok(r)) => r,
                Ok(Err(e)) => Err(ToolError::new("reader_error", e)),
                Err(_) => Err(ToolError::new("timeout", format!("no answer within {} s", timeout.as_secs()))),
            };
            // Step 4: wrap result as text
            Ok(match out {
                Ok(v) => text_result(&v, false),
                Err(e) => text_result(&e.to_json(), true),
            })
        }
    }
}

/// A running MCP server. Dropping it stops it too.
pub struct Mcp {
    pub port: u16,
    pub token: String,
    stop: CancellationToken,
}

impl Mcp {
    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}/mcp", self.port)
    }
    pub fn stop(&self) {
        self.stop.cancel();
    }
}

impl Drop for Mcp {
    fn drop(&mut self) {
        self.stop.cancel();
    }
}

pub(super) fn random_token() -> String {
    use rand::Rng;
    let mut b = [0u8; 32];
    rand::rng().fill(&mut b);
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |d, (x, y)| d | (x ^ y)) == 0
}

async fn bearer(
    axum::extract::State(token): axum::extract::State<Arc<String>>,
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    // Step 1: read bearer header, compare in constant time
    let ok = req
        .headers()
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|h| h.to_str().ok())
        .and_then(|h| h.strip_prefix("Bearer "))
        .is_some_and(|t| same(t.as_bytes(), token.as_bytes()));
    // Step 2: pass on or reject 401
    if ok {
        next.run(req).await
    } else {
        axum::http::StatusCode::UNAUTHORIZED.into_response()
    }
}
use axum::response::IntoResponse;

/// Bind `127.0.0.1:0` (loopback only) and serve `tools` until the returned `Mcp` is stopped or dropped.
pub async fn start(ctx: Arc<ToolCtx>, tools: Vec<ToolDef>) -> std::io::Result<Mcp> {
    // Step 1: bind loopback port
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await?;
    let port = listener.local_addr()?.port();
    // Step 2: make bearer token
    let token = random_token();
    let stop = CancellationToken::new();
    // Step 3: build MCP service
    let bridge = Bridge { ctx, tools: Arc::new(tools) };
    let service = StreamableHttpService::new(
        move || Ok(bridge.clone()),
        LocalSessionManager::default().into(),
        StreamableHttpServerConfig::default().with_cancellation_token(stop.child_token()),
    );
    // Step 4: require token on route
    let app = axum::Router::new()
        .route_service("/mcp", service)
        .layer(axum::middleware::from_fn_with_state(Arc::new(token.clone()), bearer));
    // Step 5: serve until stopped
    let done = stop.clone().cancelled_owned();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).with_graceful_shutdown(done).await;
    });
    Ok(Mcp { port, token, stop })
}
