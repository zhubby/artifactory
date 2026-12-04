//! [INPUT]: 依赖当前测试程序、JSON-RPC stdio 和临时测试目录。
//! [OUTPUT]: 提供独立的假适配器握手、提示、失败及取消会话。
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
        isolation: IsolationLauncher {
            executable,
            args: vec![],
        },
    }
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

pub fn serve() {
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
        "protocolVersion":1,"agentCapabilities":{},"authMethods":[],
        "agentInfo":{"name":"fixture","version":"1.2.3"}
    }}));

    let start = message("session/new", &mut input);
    let cwd = Path::new(start["params"]["cwd"].as_str().unwrap());
    assert!(cwd.is_absolute() && cwd.is_dir());
    assert!(start["params"]["mcpServers"].as_array().unwrap().is_empty());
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

pub async fn wait_for(path: &Path) {
    tokio::time::timeout(Duration::from_secs(8), async {
        while !path.exists() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
}
