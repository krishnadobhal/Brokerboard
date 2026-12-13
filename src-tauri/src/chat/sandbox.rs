//! Permission matcher (contract section 7). Pure functions over JSON, no I/O.
//! Strict: allow only server `brokerboard` plus a tool in the registry. Shapes are the ones recorded in docs/chat/agents.md.

use serde_json::Value;
use std::collections::HashMap;

pub const SERVER: &str = "brokerboard";

/// Our tool name inside one tool-call JSON (a `toolCall` of a permission request or a `tool_call` update), per agent shape:
/// Claude `_meta.claudeCode.{mcpServer.name,toolName}`, Codex `rawInput.{server,tool}` + `_meta.is_mcp_tool_call`,
pub fn tool_name(call: &Value) -> Option<String> {
    let cc = &call["_meta"]["claudeCode"];
    if cc["mcpServer"]["name"] == SERVER {
        return cc["toolName"].as_str()?.strip_prefix("mcp__brokerboard__").map(str::to_string);
    }
    if call["_meta"]["is_mcp_tool_call"] == true && call["rawInput"]["server"] == SERVER {
        return call["rawInput"]["tool"].as_str().map(str::to_string);
    }
    None
}

/// Remembers `tool_call` updates by id: Codex's permission request carries only the id.
#[derive(Default)]
pub struct Tracker(HashMap<String, String>);

impl Tracker {
    /// Feed every `session/update` (as JSON). Returns `(toolCallId, our tool name)` for a call to one of our tools.
    pub fn note(&mut self, update: &Value) -> Option<(String, String)> {
        if !matches!(update["sessionUpdate"].as_str(), Some("tool_call" | "tool_call_update")) {
            return None;
        }
        let id = update["toolCallId"].as_str()?.to_string();
        if let Some(t) = tool_name(update) {
            self.0.insert(id.clone(), t);
        }
        self.0.get(&id).map(|t| (id, t.clone()))
    }

    /// Our tool name behind a `session/request_permission` request (as JSON), if it is a call to one of our tools.
    pub fn permission_tool(&self, req: &Value) -> Option<String> {
        // Step 1: match tool call directly
        let call = &req["toolCall"];
        let direct = tool_name(call);
        if direct.is_some() {
            return direct;
        }
        // Step 2: match remembered Codex call; only an MCP approval for an id we saw as `brokerboard` counts; `kind: execute` alone is not safe
        if req["_meta"]["is_mcp_tool_approval"] == true {
            return self.0.get(call["toolCallId"].as_str()?).cloned();
        }
        None
    }
}

#[derive(Debug, PartialEq)]
pub enum Decision {
    Select(String),
    Cancel,
}

/// Pick by `kind`, never by order: allow_once (else any allow*) for our tools, reject_once (else any reject*) for the rest, none -> Cancel.
pub fn decide(req: &Value, tracker: &Tracker, registry: &[&str]) -> Decision {
    // Step 1: is it our tool
    let ours = tracker.permission_tool(req).is_some_and(|t| registry.contains(&t.as_str()));
    let (once, prefix) = if ours { ("allow_once", "allow") } else { ("reject_once", "reject") };
    // Step 2: find option by kind
    let opts = req["options"].as_array().map(Vec::as_slice).unwrap_or_default();
    let by = |ok: &dyn Fn(&str) -> bool| opts.iter().find(|o| o["kind"].as_str().is_some_and(ok)).and_then(|o| o["optionId"].as_str());
    // Step 3: select or cancel
    match by(&|k| k == once).or_else(|| by(&|k| k.starts_with(prefix))) {
        Some(id) => Decision::Select(id.to_string()),
        None => Decision::Cancel,
    }
}
