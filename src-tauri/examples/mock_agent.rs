//! Test double for an ACP agent (tests/all/chat.rs spawns it). Speaks JSON-RPC over stdio; behaviour is picked by words in the prompt.
//! usage: mock_agent <pid-file>   (writes its pid there, so a test can check the process is gone)

use serde_json::{json, Value};
use std::io::{BufRead, Read, Write};

struct Io {
    lines: std::io::Lines<std::io::StdinLock<'static>>,
    next: i64,
}

impl Io {
    fn send(&self, v: Value) {
        let mut o = std::io::stdout().lock();
        let _ = writeln!(o, "{v}");
        let _ = o.flush();
    }
    fn read(&mut self) -> Option<Value> {
        let l = self.lines.next()?.ok()?;
        serde_json::from_str(&l).ok()
    }
    fn chunk(&self, sid: &str, text: &str) {
        self.send(json!({"jsonrpc":"2.0","method":"session/update","params":{"sessionId":sid,"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":text}}}}));
    }
    /// request to the client, wait for its answer (other lines are dropped)
    fn ask(&mut self, method: &str, params: Value) -> Value {
        self.next += 1;
        let id = 1000 + self.next;
        self.send(json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}));
        while let Some(m) = self.read() {
            if m["id"] == id && m.get("method").is_none() {
                return m;
            }
        }
        std::process::exit(0)
    }
}

/// minimal HTTP/1.1 POST to the MCP server, returns (status, body). `Connection: close`, the reply is read to the end.
fn post(url: &str, auth: Option<&str>, session: Option<&str>, body: &Value) -> (u16, String, String) {
    let addr = url.trim_start_matches("http://").split('/').next().unwrap().to_string();
    let mut s = std::net::TcpStream::connect(&addr).unwrap();
    s.set_read_timeout(Some(std::time::Duration::from_secs(10))).unwrap();
    let body = body.to_string();
    let mut req = format!("POST /mcp HTTP/1.1\r\nHost: {addr}\r\nContent-Type: application/json\r\nAccept: application/json, text/event-stream\r\nConnection: close\r\nContent-Length: {}\r\n", body.len());
    if let Some(a) = auth {
        req += &format!("Authorization: {a}\r\n");
    }
    if let Some(sid) = session {
        req += &format!("Mcp-Session-Id: {sid}\r\nMcp-Protocol-Version: 2025-06-18\r\n");
    }
    s.write_all(format!("{req}\r\n{body}").as_bytes()).unwrap();
    let mut raw = String::new();
    let _ = s.read_to_string(&mut raw);
    let (head, rest) = raw.split_once("\r\n\r\n").unwrap_or((&raw, ""));
    let status = head.split_whitespace().nth(1).and_then(|c| c.parse().ok()).unwrap_or(0);
    let sid = head.lines().find_map(|l| l.to_lowercase().starts_with("mcp-session-id:").then(|| l.split(':').nth(1).unwrap().trim().to_string())).unwrap_or_default();
    (status, sid, rest.to_string())
}

/// first JSON-RPC message in an SSE or plain body
fn parse(body: &str) -> Value {
    body.lines().filter_map(|l| l.strip_prefix("data:")).filter_map(|d| serde_json::from_str::<Value>(d.trim()).ok()).find(|v| v.get("result").is_some() || v.get("error").is_some()).or_else(|| serde_json::from_str(body.trim()).ok()).unwrap_or(Value::Null)
}

fn mcp_ping(url: &str, auth: &str) -> String {
    let (st, sid, b) = post(url, Some(auth), None, &json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"mock","version":"1"}}}));
    if st != 200 {
        return format!("init-status:{st}:{b}");
    }
    post(url, Some(auth), Some(&sid), &json!({"jsonrpc":"2.0","method":"notifications/initialized"}));
    let (_, _, list) = post(url, Some(auth), Some(&sid), &json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}));
    let hints: Vec<Value> = parse(&list)["result"]["tools"].as_array().cloned().unwrap_or_default().iter().map(|t| t["annotations"]["readOnlyHint"].clone()).collect();
    let (_, _, call) = post(url, Some(auth), Some(&sid), &json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"ping","arguments":{}}}));
    format!("{} hints={}", parse(&call)["result"]["content"][0]["text"].as_str().unwrap_or("none"), json!(hints))
}

/// model (ungrouped) and thought level (grouped, to cover both shapes), like a real agent's `configOptions`
fn config(model: &str, effort: &str) -> Value {
    json!([
        {"id":"mode","name":"Mode","category":"mode","type":"select","currentValue":"default","options":[{"value":"default","name":"Default"}]},
        {"id":"model","name":"Model","category":"model","type":"select","currentValue":model,"options":[{"value":"m1","name":"Model one"},{"value":"m2","name":"Model two"}]},
        {"id":"effort","name":"Effort","category":"thought_level","type":"select","currentValue":effort,"options":[{"group":"g","name":"G","options":[{"value":"low","name":"Low"},{"value":"high","name":"High"}]}]}
    ])
}

fn outcome(resp: &Value) -> String {
    let o = &resp["result"]["outcome"];
    match o["outcome"].as_str() {
        Some("selected") => format!("selected:{}", o["optionId"].as_str().unwrap_or("?")),
        Some(x) => x.to_string(),
        None => "none".into(),
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if let Some(f) = args.get(1) {
        let _ = std::fs::write(f, std::process::id().to_string());
    }
    if args.get(2).map(String::as_str) == Some("fail") {
        eprintln!("npm error ENOENT boom");
        std::process::exit(1);
    }
    let stdin: &'static std::io::Stdin = Box::leak(Box::new(std::io::stdin()));
    let mut io = Io { lines: stdin.lock().lines(), next: 0 };
    let (mut url, mut auth) = (String::new(), String::new());
    let (mut model, mut effort) = ("m1".to_string(), "low".to_string());
    while let Some(m) = io.read() {
        let (id, method) = (m["id"].clone(), m["method"].as_str().unwrap_or(""));
        let ok = |io: &Io, r: Value| io.send(json!({"jsonrpc":"2.0","id":id,"result":r}));
        match method {
            "initialize" => ok(&io, json!({"protocolVersion":1,"agentCapabilities":{"mcpCapabilities":{"http":true}},"authMethods":[],
                "_echo":m["params"]["clientCapabilities"]})),
            "session/new" => {
                let s = &m["params"]["mcpServers"][0];
                url = s["url"].as_str().unwrap_or_default().into();
                auth = s["headers"][0]["value"].as_str().unwrap_or_default().into();
                // report what we were given through the cwd, so the test can look at it
                let cwd = m["params"]["cwd"].as_str().unwrap_or_default();
                let _ = std::fs::write(std::path::Path::new(cwd).join("given.json"), json!({"name":s["name"],"type":s["type"],"url":url,"auth":s["headers"][0]["name"]}).to_string());
                ok(&io, json!({"sessionId":"s1","configOptions":config(&model, &effort)}));
            }
            "session/set_mode" => ok(&io, json!({})),
            "session/set_config_option" => {
                let (c, v) = (m["params"]["configId"].as_str().unwrap_or(""), m["params"]["value"].as_str().unwrap_or("").to_string());
                match (c, v.as_str()) {
                    ("model", "m1" | "m2") => model = v,
                    ("effort", "low" | "high") => effort = v,
                    _ => {
                        io.send(json!({"jsonrpc":"2.0","id":id,"error":{"code":-32602,"message":"bad value"}}));
                        continue;
                    }
                }
                ok(&io, json!({"configOptions":config(&model, &effort)}));
            }
            "session/prompt" => {
                let text = m["params"]["prompt"][0]["text"].as_str().unwrap_or("").to_string();
                let sid = "s1";
                let perm = |io: &mut Io, call: Value| outcome(&io.ask("session/request_permission", json!({"sessionId":sid,"toolCall":call,"options":[
                    {"optionId":"allow-always","name":"a","kind":"allow_always"},{"optionId":"reject","name":"r","kind":"reject_once"},{"optionId":"allow-once","name":"o","kind":"allow_once"}]})));
                let claude = |server: &str, tool: &str| json!({"toolCallId":"t1","name":tool,"title":"x","kind":"other","rawInput":{},"_meta":{"claudeCode":{"toolName":tool,"mcpServer":{"name":server}}}});
                if text.contains("crash") {
                    std::process::exit(3);
                } else if text.contains("slow") {
                    // waits for session/cancel, then ends the turn like a real agent
                    while let Some(n) = io.read() {
                        if n["method"] == "session/cancel" {
                            io.send(json!({"jsonrpc":"2.0","id":id,"result":{"stopReason":"cancelled"}}));
                            break;
                        }
                    }
                    continue;
                } else if text.contains("deaf") {
                    loop { std::thread::sleep(std::time::Duration::from_secs(60)); }
                } else if text.contains("ping") {
                    io.send(json!({"jsonrpc":"2.0","method":"session/update","params":{"sessionId":sid,"update":{"sessionUpdate":"tool_call","toolCallId":"t1","title":"brokerboard: ping","status":"in_progress","_meta":{"claudeCode":{"toolName":"mcp__brokerboard__ping","mcpServer":{"name":"brokerboard"}}}}}}));
                    let o = perm(&mut io, claude("brokerboard", "mcp__brokerboard__ping"));
                    let r = if o.starts_with("selected:allow") { mcp_ping(&url, &auth) } else { "not-called".into() };
                    io.chunk(sid, &format!("perm={o} ping={r}"));
                    io.send(json!({"jsonrpc":"2.0","method":"session/update","params":{"sessionId":sid,"update":{"sessionUpdate":"tool_call_update","toolCallId":"t1","status":"completed"}}}));
                } else if text.contains("noauth") {
                    let (a, _, _) = post(&url, None, None, &json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}));
                    let (b, _, _) = post(&url, Some("Bearer wrong"), None, &json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}));
                    io.chunk(sid, &format!("none={a} wrong={b}"));
                } else if text.contains("shell") {
                    let o = perm(&mut io, json!({"toolCallId":"t2","name":"Bash","title":"ls","kind":"execute","rawInput":{"command":"ls"}}));
                    io.chunk(sid, &format!("perm={o}"));
                } else if text.contains("foreign") {
                    let o = perm(&mut io, claude("other", "mcp__other__ping"));
                    // a lookalike: our server name but a tool that is not in the registry
                    let o2 = perm(&mut io, claude("brokerboard", "mcp__brokerboard__delete_everything"));
                    io.chunk(sid, &format!("perm={o} perm2={o2}"));
                } else if text.contains("codex") {
                    // Codex shape: the request carries only the id, the earlier tool_call names the server
                    io.send(json!({"jsonrpc":"2.0","method":"session/update","params":{"sessionId":sid,"update":{"sessionUpdate":"tool_call","toolCallId":"c1","kind":"execute","title":"brokerboard: ping","status":"in_progress","rawInput":{"server":"brokerboard","tool":"ping","arguments":{}},"_meta":{"is_mcp_tool_call":true}}}}));
                    io.send(json!({"jsonrpc":"2.0","method":"session/update","params":{"sessionId":sid,"update":{"sessionUpdate":"tool_call","toolCallId":"c2","kind":"execute","title":"rm","status":"in_progress","rawInput":{"command":"rm"}}}}));
                    let ask = |io: &mut Io, cid: &str| outcome(&io.ask("session/request_permission", json!({"sessionId":sid,"toolCall":{"toolCallId":cid,"kind":"execute","status":"pending"},"_meta":{"is_mcp_tool_approval":true},"options":[{"optionId":"cancel","name":"c","kind":"reject_once"},{"optionId":"allow_once","name":"a","kind":"allow_once"}]})));
                    let (a, b) = (ask(&mut io, "c1"), ask(&mut io, "c2"));
                    io.chunk(sid, &format!("perm={a} perm2={b}"));
                } else if text.contains("fs") {
                    let r = io.ask("fs/read_text_file", json!({"sessionId":sid,"path":"C:\\secret.txt"}));
                    let t = io.ask("terminal/create", json!({"sessionId":sid,"command":"ls"}));
                    io.chunk(sid, &format!("fs={} terminal={}", r["error"]["code"], t["error"]["code"]));
                } else {
                    io.chunk(sid, "Hello");
                    io.chunk(sid, &format!(" world | {}", text.lines().next().unwrap_or("")));
                }
                io.send(json!({"jsonrpc":"2.0","id":id,"result":{"stopReason":"end_turn"}}));
            }
            _ if !id.is_null() => io.send(json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"no"}})),
            _ => {}
        }
    }
}
