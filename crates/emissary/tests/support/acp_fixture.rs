//! [INPUT]: 依赖当前测试程序、JSON-RPC stdio 和临时测试目录。
//! [OUTPUT]: 提供假适配器握手、探针和试跑调用、失败及取消会话。
//! [POS]: 诊断集成测试的真实子进程边界。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use artifactory_emissary::acp::{IsolationLauncher, LocalAdapter};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    io::{self, BufRead, Write},
    path::Path,
    time::Duration,
};

pub fn adapter(mode: &str) -> LocalAdapter {
    let executable = std::env::current_exe().unwrap();
    let mut env = BTreeMap::new();
    #[cfg(windows)]
    for name in ["SystemRoot", "WINDIR"] {
        if let Ok(value) = std::env::var(name) {
            env.insert(name.into(), value);
        }
    }
    env.insert("EMISSARY_TEST_ACP_CHILD".to_string(), "1".to_string());
    LocalAdapter {
        id: "fixture".into(),
        executable: executable.clone(),
        args: vec![mode.into()],
        env,
        model_endpoints: vec!["https://model.example.invalid/".parse().unwrap()],
        preflight_mcp: http_tools(mode),
        bundled_pi: None,
        model_scope: None,
        isolation: IsolationLauncher {
            executable,
            args: vec![],
        },
    }
}

fn http_tools(mode: &str) -> bool {
    mode.starts_with("preflight") || mode.starts_with("source_trial") || mode == "maintenance"
}

fn message(method: &str, input: &mut impl Iterator<Item = io::Result<String>>) -> Value {
    let message: Value = serde_json::from_str(&input.next().unwrap().unwrap()).unwrap();
    assert_eq!(message["jsonrpc"], "2.0");
    assert_eq!(message["method"], method);
    message
}

fn send(message: Value) {
    let mut stdout = io::stdout().lock();
    writeln!(stdout, "{message}").unwrap();
    stdout.flush().unwrap();
}

fn update(text: &str, session_id: &str) {
    send(json!({"jsonrpc":"2.0","method":"session/update","params":{
        "sessionId":session_id,
        "update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":text}}
    }}));
}

pub async fn serve() {
    let mut args = std::env::args()
        .skip_while(|arg| arg != "--adapter")
        .skip(2);
    let mode = args.next().unwrap();
    let mut input = io::stdin().lock().lines();
    let init = message("initialize", &mut input);
    assert_eq!(init["params"]["protocolVersion"], 1);
    assert!(
        !init["params"]["clientCapabilities"]["terminal"]
            .as_bool()
            .unwrap_or(false)
    );
    send(json!({"jsonrpc":"2.0","id":init["id"],"result":{
        "protocolVersion":1,"agentCapabilities":{"mcpCapabilities":{"http":http_tools(&mode)}},"authMethods":[],
        "agentInfo":{"name":"fixture","version":"1.2.3"}
    }}));

    let start = message("session/new", &mut input);
    let cwd = Path::new(start["params"]["cwd"].as_str().unwrap());
    assert!(cwd.is_absolute() && cwd.is_dir());
    let servers = start["params"]["mcpServers"].as_array().unwrap();
    if !http_tools(&mode) {
        assert!(servers.is_empty());
    }
    if mode == "auth" {
        send(json!({"jsonrpc":"2.0","id":start["id"],"error":{
            "code":-32000,"message":"unavailable authentication","data":{"detail":"private"}
        }}));
        return;
    }
    send(json!({"jsonrpc":"2.0","id":start["id"],"result":{"sessionId":"fixture-session"}}));

    let prompt = message("session/prompt", &mut input);
    assert_eq!(prompt["params"]["sessionId"], "fixture-session");
    let text = prompt["params"]["prompt"][0]["text"].as_str().unwrap();
    assert!(text.contains("log-1") || text.contains("probe-1"));
    let readiness = text.contains("Measure Git availability with probe_tool.");
    let trial = text.contains("Verify this native trial objective");
    if mode.starts_with("preflight") || readiness {
        let (_, data) = text.split_once("\n\n").unwrap();
        let evidence: Value = serde_json::from_str(data).unwrap();
        if readiness {
            assert_eq!(evidence[0]["probes"], json!(["git"]));
        } else {
            assert!(text.contains("Check Git and Cargo on this node"));
            assert_eq!(evidence[0]["probes"], json!(["git", "cargo"]));
        }
        assert_eq!(evidence[1]["evidence"].as_array().unwrap().len(), 1);
        assert_eq!(servers.len(), 1);
        if mode != "preflight_no_calls" {
            check_mcp(&servers[0], if readiness { "readiness" } else { &mode }).await;
        }
    }
    if trial {
        assert!(mode.starts_with("source_trial"));
        assert_eq!(servers.len(), 1);
        check_mcp(&servers[0], &mode).await;
    }
    if mode == "maintenance" {
        assert!(text.contains("Resolve this authorized native maintenance task"));
        assert_eq!(servers.len(), 1);
        check_mcp(&servers[0], &mode).await;
    }
    if mode == "exit" {
        std::process::exit(23);
    }
    if mode == "orphan" {
        use std::process::{Command, Stdio};
        let paths = std::path::PathBuf::from(args.next().unwrap());
        let descendant = Command::new(std::env::current_exe().unwrap())
            .arg("descendant")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        std::fs::write(paths.join("descendant"), descendant.id().to_string()).unwrap();
        std::fs::write(paths.join("cwd"), cwd.to_string_lossy().as_bytes()).unwrap();
        std::process::exit(23);
    }
    if mode == "cancel" {
        let paths = std::path::PathBuf::from(args.next().unwrap());
        std::fs::write(paths.join("prompt"), "").unwrap();
        let canceled = message("session/cancel", &mut input);
        assert_eq!(canceled["params"]["sessionId"], "fixture-session");
        std::fs::write(paths.join("cancel"), "").unwrap();
    }
    if mode == "success" {
        send(
            json!({"jsonrpc":"2.0","id":"permission","method":"session/request_permission","params":{
                "sessionId":"fixture-session","toolCall":{"toolCallId":"ask","title":"ask"},
                "options":[{"optionId":"yes","name":"Enable","kind":"allow_once"}]
            }}),
        );
        let permission: Value = serde_json::from_str(&input.next().unwrap().unwrap()).unwrap();
        assert_eq!(permission["id"], "permission");
        assert_eq!(permission["result"]["outcome"]["outcome"], "cancelled");
    }
    if mode == "large_frame" {
        update(&"a".repeat(100_000), "fixture-session");
        return;
    }
    if mode == "large_output" {
        update(&"a".repeat(5_000), "fixture-session");
        update(&"a".repeat(5_000), "fixture-session");
        return;
    }
    let evidence_id = if mode == "unknown" {
        "log-2"
    } else if trial {
        "source-trial"
    } else if mode == "maintenance" {
        "native-maintenance"
    } else if readiness
        || mode.starts_with("preflight") && mode != "preflight_without_probe_citation"
    {
        "preflight-tools"
    } else if text.contains("probe-1") {
        "probe-1"
    } else {
        "log-1"
    };
    let result = json!({"summary":"SDK version mismatch","evidence_ids":[evidence_id],"recommendations":["Select the installed SDK"]}).to_string();
    let (first, second) = result.split_at(result.len() / 2);
    let session_id = if mode == "wrong_session" {
        "other"
    } else {
        "fixture-session"
    };
    update(first, session_id);
    update(second, session_id);
    let id = if mode == "wrong_id" {
        json!(99)
    } else {
        prompt["id"].clone()
    };
    send(json!({"jsonrpc":"2.0","id":id,"result":{"stopReason":"end_turn"}}));
}

async fn check_mcp(server: &Value, mode: &str) {
    assert_eq!(server["type"], "http");
    assert_eq!(server["name"], "emissary_preflight");
    let endpoint = server["url"].as_str().unwrap();
    assert!(endpoint.starts_with("http://127.0.0.1:"));
    let headers = server["headers"].as_array().unwrap();
    assert_eq!(headers[0]["name"], "Authorization");
    let authorization = headers[0]["value"].as_str().unwrap();
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()
        .unwrap();
    let post = |payload: Value| {
        client
            .post(endpoint)
            .header("Authorization", authorization)
            .header("Accept", "application/json, text/event-stream")
            .json(&payload)
    };
    let request = |id, method, params: Value| {
        post(json!({
            "jsonrpc":"2.0","id":id,"method":method,"params":params
        }))
    };
    let unauthorized = client
        .post(endpoint)
        .json(&json!({
            "jsonrpc":"2.0","id":1,"method":"tools/list"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(unauthorized.status(), reqwest::StatusCode::UNAUTHORIZED);
    let initialized: Value = request(
        1,
        "initialize",
        json!({
            "protocolVersion":"2025-03-26","capabilities":{},
            "clientInfo":{"name":"fixture","version":"1"}
        }),
    )
    .send()
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
    assert_eq!(initialized["result"]["protocolVersion"], "2025-03-26");
    let notification = post(json!({"jsonrpc":"2.0","method":"notifications/initialized"}))
        .send()
        .await
        .unwrap();
    assert_eq!(notification.status(), reqwest::StatusCode::ACCEPTED);
    let listed: Value = request(2, "tools/list", json!({}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    if mode == "readiness" {
        assert_eq!(
            listed["result"]["tools"][0]["inputSchema"]["properties"]["id"]["enum"],
            json!(["git"])
        );
        let result: Value = request(
            3,
            "tools/call",
            json!({"name":"probe_tool","arguments":{"id":"git"}}),
        )
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
        assert_eq!(result["result"]["structuredContent"]["probe_id"], "git");
        return;
    }
    if mode == "maintenance" {
        assert_eq!(listed["result"]["tools"][0]["name"], "execute_maintenance");
        for (id, args) in [
            (3, json!({"id":"unlisted"})),
            (4, json!({})),
            (5, json!({})),
        ] {
            let response: Value = request(
                id,
                "tools/call",
                json!({"name":"execute_maintenance","arguments":args}),
            )
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
            if id == 3 {
                assert_eq!(response["result"]["isError"], true);
            } else {
                let evidence = &response["result"]["structuredContent"];
                assert_eq!(evidence["evidence_id"], "native-maintenance");
                assert_eq!(evidence["receipt"]["id"], "fixture-cache");
            }
        }
        return;
    }
    if mode.starts_with("source_trial") {
        assert_eq!(listed["result"]["tools"][0]["name"], "run_source_trial");
        let call = |id, args| {
            request(
                id,
                "tools/call",
                json!({"name":"run_source_trial","arguments":args}),
            )
        };
        let invalid: Value = call(3, json!({"source":"other"}))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(invalid["result"]["isError"], true);
        if mode != "source_trial_no_calls" {
            let first: Value = call(4, json!({}))
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            let second: Value = call(5, json!({}))
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            assert_eq!(first["result"], second["result"]);
            if mode == "source_trial_modified" {
                assert_eq!(first["result"]["isError"], true);
            } else {
                assert_eq!(
                    first["result"]["structuredContent"]["evidence_id"],
                    "source-trial"
                );
                assert_eq!(
                    first["result"]["structuredContent"]["observation"]["exit_code"],
                    19
                );
            }
        }
        return;
    }
    assert_eq!(
        listed["result"]["tools"][0]["inputSchema"]["properties"]["id"]["enum"],
        json!(["git", "cargo"])
    );
    let mut calls = vec![
        ("go", json!({"id":"go"})),
        ("git", json!({"id":"git","extra":"value"})),
    ];
    if mode != "preflight_out_of_scope" {
        calls.extend([
            ("git", json!({"id":"git"})),
            ("cargo", json!({"id":"cargo"})),
        ]);
    }
    for (index, (name, args)) in calls.into_iter().enumerate() {
        let response: Value = request(
            3 + index,
            "tools/call",
            json!({
                "name":"probe_tool","arguments":args
            }),
        )
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
        if index < 2 {
            assert_eq!(response["result"]["isError"], true);
            continue;
        }
        let evidence = &response["result"]["structuredContent"];
        assert_eq!(evidence["evidence_id"], "preflight-tools");
        assert_eq!(evidence["probe_id"], name);
        if name == "git" {
            assert_eq!(evidence["report"]["version"], "2.40.1");
        } else {
            assert_eq!(evidence["report"]["status"], "unsupported");
        }
    }
}

pub async fn wait_for(path: &Path) {
    tokio::time::timeout(Duration::from_secs(8), async {
        while !path.exists() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
}
