//! 微信桥接子进程的生命周期管理。
//!
//! 桥接层是一个独立 Node 进程（`bridge/bridge.mjs`），用 stdin/stdout 的 JSON 行协议通信：
//!
//! ```text
//! 本进程 → 子进程：{"id":"7","method":"send.text","params":{"text":"..."}}
//! 子进程 → 本进程：{"id":"7","ok":true,"result":{...}}
//! 子进程 → 本进程：{"event":"inbound","data":{...}}      // 主动推送，没有 id
//! ```
//!
//! 不开端口、不绑地址：外部无法连进来，只有本机能拉起它。所以这里只做三件事——
//! 找得到 Node、收得干净、事件照原样转给前端。
//!
//! 请求/响应靠 `id` 配对：命令把 id 和一个发送端登记进 `pending`，读到同一 id 的回包就
//! 唤醒等待中的命令。这样多个命令并发也不会串台，慢的 `send.file` 不会堵住快的 `status`。

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

/// 前端监听的事件名。子进程的 `{"event":...}` 原样透传，`event` 字段不变。
pub const BRIDGE_EVENT: &str = "wechat-bridge-event";
/// 默认等多久算超时；`send.file` 要传大文件，调用方会显式放宽。
const DEFAULT_TIMEOUT_MS: u64 = 45_000;

#[derive(Default)]
pub struct WechatBridgeState {
    inner: Mutex<BridgeInner>,
    next_id: AtomicU64,
}

#[derive(Default)]
struct BridgeInner {
    child: Option<Child>,
    stdin: Option<ChildStdin>,
    /// 请求 id → 等待者。回包到达或进程退出都会把它们清空。
    pending: HashMap<u64, Sender<Result<Value, String>>>,
    node: String,
    script: String,
    state_dir: String,
    last_error: String,
}

impl WechatBridgeState {
    fn lock(&self) -> MutexGuard<'_, BridgeInner> {
        // 读线程 panic 时锁会中毒；这里只存进程句柄，取回内部值继续用比整机崩溃安全。
        self.inner.lock().unwrap_or_else(|error| error.into_inner())
    }
}

/// 桥接层的数据目录。
///
/// 与 `bridge.mjs` 的默认值保持一致（`%APPDATA%\Convo Insight\wechat`）而不是用 Tauri 的
/// `app_data_dir`：登录态（token、长轮询游标）就存在那里，换目录等于让用户重新扫一次码。
fn resolve_state_dir() -> PathBuf {
    if let Ok(app_data) = std::env::var("APPDATA") {
        if !app_data.trim().is_empty() {
            return PathBuf::from(app_data).join("Convo Insight").join("wechat");
        }
    }
    PathBuf::from("wechat")
}

/// 找 Node。顺序：环境变量 → exe 同级的 `node/node.exe` → 系统 PATH 里的 `node`。
///
/// 便携版没有随包带 Node，所以最后一档是 PATH；找不到时命令会报出明确的错误，
/// 前端据此提示「需要装 Node 或把 node.exe 放进安装目录」。
fn resolve_node() -> PathBuf {
    if let Ok(custom) = std::env::var("CONVO_INSIGHT_NODE") {
        if !custom.trim().is_empty() {
            return PathBuf::from(custom);
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let candidate = dir.join("node").join("node.exe");
            if candidate.exists() {
                return candidate;
            }
        }
    }
    PathBuf::from("node")
}

/// 找桥接脚本。顺序：环境变量 → exe 同级 `bridge/bridge.mjs` → 打包资源 → 源码目录。
///
/// 第四档只对开发机有意义：`cargo build` 出来的 exe 不在 resources 布局里，
/// 但源码就在仓库中，直接指过去比先拷文件更省事。
fn resolve_script() -> PathBuf {
    if let Ok(custom) = std::env::var("CONVO_INSIGHT_BRIDGE") {
        if !custom.trim().is_empty() {
            return PathBuf::from(custom);
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for candidate in [dir.join("bridge").join("bridge.mjs"), dir.join("resources").join("bridge").join("bridge.mjs")] {
                if candidate.exists() {
                    return candidate;
                }
            }
        }
    }
    let dev = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("..")
        .join("bridge")
        .join("bridge.mjs");
    dev
}

fn describe_io(error: std::io::Error) -> String {
    error.to_string()
}

/// 回包里的请求 id。
///
/// 桌面端发出去的是字符串（`"id":"7"`），但协议也允许数字。两种都认——只认一种会让
/// 所有回包被静默丢弃，命令一直等到超时，界面就永远显示「未连接」。
fn reply_id(message: &Value) -> Option<u64> {
    message.get("id").and_then(|value| {
        value
            .as_u64()
            .or_else(|| value.as_str().and_then(|text| text.trim().parse::<u64>().ok()))
    })
}

/// 把子进程的 stdout 逐行读出来：有 `event` 的转成 Tauri 事件，有 `id` 的唤醒等待者。
fn spawn_reader(app: AppHandle, stdout: std::process::ChildStdout) {
    std::thread::spawn(move || {
        let reader = BufReader::new(stdout);
        for line in reader.lines() {
            let Ok(line) = line else { break };
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(message) = serde_json::from_str::<Value>(trimmed) else {
                // 子进程若打了非协议内容，丢掉即可，不能因此断掉整条通道。
                continue;
            };

            if message.get("event").is_some() {
                let _ = app.emit(BRIDGE_EVENT, message);
                continue;
            }

            // 请求里的 id 是字符串（协议第一版就是这么定的），这里必须两种都认：
            // 只认数字会让每一个回包都被当成「没有 id」丢掉，表现为前端一直等到超时。
            let Some(id) = reply_id(&message) else {
                continue;
            };
            let waiter = {
                let state = app.state::<WechatBridgeState>();
                let mut inner = state.lock();
                inner.pending.remove(&id)
            };
            if let Some(waiter) = waiter {
                let outcome = if message.get("ok").and_then(Value::as_bool) == Some(true) {
                    Ok(message.get("result").cloned().unwrap_or(Value::Null))
                } else {
                    Err(message
                        .get("error")
                        .and_then(Value::as_str)
                        .unwrap_or("桥接层返回了失败")
                        .to_string())
                };
                let _ = waiter.send(outcome);
            }
        }

        // stdout 关闭 = 子进程结束。等在里面的请求必须收到明确失败，
        // 否则界面会一直转圈，看起来像是「发送中」而不是「进程没了」。
        let state = app.state::<WechatBridgeState>();
        let mut inner = state.lock();
        inner.child = None;
        inner.stdin = None;
        let pending: Vec<_> = inner.pending.drain().map(|(_, sender)| sender).collect();
        drop(inner);
        for sender in pending {
            let _ = sender.send(Err("桥接进程已退出".to_string()));
        }
        let _ = app.emit(
            BRIDGE_EVENT,
            json!({ "event": "exit", "data": { "reason": "stream-closed" } }),
        );
    });
}

fn spawn_log_reader(stderr: std::process::ChildStderr) {
    std::thread::spawn(move || {
        let reader = BufReader::new(stderr);
        for line in reader.lines() {
            let Ok(line) = line else { break };
            if !line.trim().is_empty() {
                // 只在终端里留痕，不进日志文件：里面可能带二维码 URL。
                eprintln!("[wechat-bridge] {}", line);
            }
        }
    });
}

/// 确保子进程在跑；已经在跑就直接返回，不重复拉起（重复拉起会抢同一份长轮询游标）。
fn ensure_started(app: &AppHandle) -> Result<(), String> {
    {
        let state = app.state::<WechatBridgeState>();
        let inner = state.lock();
        if inner.child.is_some() && inner.stdin.is_some() {
            return Ok(());
        }
    }

    let node = resolve_node();
    let script = resolve_script();
    if !script.exists() {
        return Err(format!(
            "找不到桥接脚本：{}。请把 bridge 目录放到软件安装目录下。",
            script.display()
        ));
    }
    let state_dir = resolve_state_dir();

    let mut command = Command::new(&node);
    command
        .arg(&script)
        .arg("--state")
        .arg(&state_dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW：不加这个，每次推送都会在桌面上闪一个黑框。
        command.creation_flags(0x0800_0000);
    }

    let mut child = command.spawn().map_err(|error| {
        format!(
            "启动 Node 桥接进程失败（{}）：{}。请确认已安装 Node.js，或把 node.exe 放到安装目录的 node 子目录。",
            node.display(),
            describe_io(error)
        )
    })?;

    let stdin = child.stdin.take().ok_or_else(|| "桥接进程缺少 stdin".to_string())?;
    let stdout = child.stdout.take().ok_or_else(|| "桥接进程缺少 stdout".to_string())?;
    let stderr = child.stderr.take().ok_or_else(|| "桥接进程缺少 stderr".to_string())?;

    spawn_reader(app.clone(), stdout);
    spawn_log_reader(stderr);

    let state = app.state::<WechatBridgeState>();
    let mut inner = state.lock();
    inner.node = node.display().to_string();
    inner.script = script.display().to_string();
    inner.state_dir = state_dir.display().to_string();
    inner.last_error.clear();
    inner.child = Some(child);
    inner.stdin = Some(stdin);
    Ok(())
}

#[tauri::command]
pub fn wechat_bridge_state(app: AppHandle) -> Value {
    let node = resolve_node();
    let script = resolve_script();
    let state_dir = resolve_state_dir();
    let state = app.state::<WechatBridgeState>();
    let inner = state.lock();
    let node_absolute = node.is_absolute();
    json!({
        "running": inner.child.is_some(),
        "node": inner.node_or(node.display().to_string()),
        "nodeReady": !node_absolute || node.exists(),
        "script": inner.script_or(script.display().to_string()),
        "scriptReady": script.exists(),
        "stateDir": inner.state_dir_or(state_dir.display().to_string()),
        "lastError": inner.last_error.clone(),
    })
}

/// 小工具：内部还没记录时用实时探测值，避免界面拿到空字符串。
impl BridgeInner {
    fn node_or(&self, fallback: String) -> String {
        if self.node.is_empty() {
            fallback
        } else {
            self.node.clone()
        }
    }
    fn script_or(&self, fallback: String) -> String {
        if self.script.is_empty() {
            fallback
        } else {
            self.script.clone()
        }
    }
    fn state_dir_or(&self, fallback: String) -> String {
        if self.state_dir.is_empty() {
            fallback
        } else {
            self.state_dir.clone()
        }
    }
}

/// 拉起桥接进程并立刻返回它的 `status`。
#[tauri::command]
pub async fn wechat_bridge_start(app: AppHandle) -> Result<Value, String> {
    ensure_started(&app)?;
    wechat_bridge_call(app, "status".to_string(), None, Some(15_000)).await
}

/// 发起一次协议调用。
#[tauri::command]
pub async fn wechat_bridge_call(
    app: AppHandle,
    method: String,
    params: Option<Value>,
    timeout_ms: Option<u64>,
) -> Result<Value, String> {
    ensure_started(&app)?;

    let id = {
        let state = app.state::<WechatBridgeState>();
        state.next_id.fetch_add(1, Ordering::Relaxed)
    };
    let (sender, receiver) = mpsc::channel::<Result<Value, String>>();

    {
        let state = app.state::<WechatBridgeState>();
        let mut inner = state.lock();
        if inner.stdin.is_none() {
            return Err("桥接进程未就绪".to_string());
        }
        inner.pending.insert(id, sender);
        let request = json!({
            "id": id.to_string(),
            "method": method,
            "params": params.unwrap_or_else(|| json!({})),
        });
        // 写 stdin 的借用必须在 `pending.remove` 之前释放，否则同一把锁上会同时存在两个可变借用。
        let write = {
            let stdin = inner.stdin.as_mut().expect("上方已确认存在");
            writeln!(stdin, "{}", request).and_then(|_| stdin.flush())
        };
        if let Err(error) = write {
            inner.pending.remove(&id);
            return Err(format!("写入桥接进程失败：{}", describe_io(error)));
        }
    }

    let wait = Duration::from_millis(timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS));
    let cleanup = app.clone();
    tauri::async_runtime::spawn_blocking(move || match receiver.recv_timeout(wait) {
        Ok(outcome) => outcome,
        Err(RecvTimeoutError::Timeout) => {
            // 超时后回包可能永远不来。不摘掉等待者，界面每 4 秒轮询一次就会往表里堆一条。
            cleanup.state::<WechatBridgeState>().lock().pending.remove(&id);
            Err(format!(
                "桥接层 {} 秒内没有回应，可能正在上传文件或网络不通",
                wait.as_secs()
            ))
        }
        Err(RecvTimeoutError::Disconnected) => Err("桥接进程已断开".to_string()),
    })
    .await
    .map_err(|error| error.to_string())?
}

/// 结束桥接进程：先礼后兵，超时才 kill。
#[tauri::command]
pub fn wechat_bridge_stop(app: AppHandle) -> Result<Value, String> {
    let state = app.state::<WechatBridgeState>();
    let mut inner = state.lock();
    if let Some(mut stdin) = inner.stdin.take() {
        let _ = writeln!(stdin, "{}", json!({ "id": "0", "method": "shutdown" }));
        let _ = stdin.flush();
    }
    if let Some(mut child) = inner.child.take() {
        let deadline = Instant::now() + Duration::from_millis(1_500);
        loop {
            match child.try_wait() {
                Ok(Some(_)) => break,
                Ok(None) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(80));
                }
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    break;
                }
            }
        }
    }
    let pending: Vec<_> = inner.pending.drain().map(|(_, sender)| sender).collect();
    drop(inner);
    for sender in pending {
        let _ = sender.send(Err("桥接进程已停止".to_string()));
    }
    Ok(json!({ "stopped": true }))
}

/// 二维码 PNG 转成 data URL。
///
/// 不走 Tauri 的 asset 协议：那需要额外配置 `assetProtocol.scope`，
/// 而这张图只有几 KB，编码成 base64 直接塞给 `<img src>` 最省事。
#[tauri::command]
pub fn wechat_bridge_qr(app: AppHandle) -> Option<String> {
    let state = app.state::<WechatBridgeState>();
    let dir = {
        let inner = state.lock();
        if inner.state_dir.is_empty() {
            resolve_state_dir()
        } else {
            PathBuf::from(inner.state_dir.clone())
        }
    };
    let bytes = std::fs::read(dir.join("qr.png")).ok()?;
    if bytes.is_empty() {
        return None;
    }
    Some(format!("data:image/png;base64,{}", base64_encode(&bytes)))
}

/// 极简 base64；只为一张 4 KB 的二维码服务，不值得为它加一个依赖。
fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((input.len() + 2) / 3 * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[(triple >> 18) as usize & 0x3f] as char);
        out.push(TABLE[(triple >> 12) as usize & 0x3f] as char);
        out.push(if chunk.len() > 1 {
            TABLE[(triple >> 6) as usize & 0x3f] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[triple as usize & 0x3f] as char
        } else {
            '='
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{base64_encode, reply_id};
    use serde_json::json;

    #[test]
    fn base64_pads_correctly() {
        assert_eq!(base64_encode(b"a"), "YQ==");
        assert_eq!(base64_encode(b"ab"), "YWI=");
        assert_eq!(base64_encode(b"abc"), "YWJj");
    }

    #[test]
    fn reply_id_accepts_string_and_number() {
        assert_eq!(reply_id(&json!({ "id": "7", "ok": true })), Some(7));
        assert_eq!(reply_id(&json!({ "id": 7, "ok": true })), Some(7));
        // 主动推送没有 id，不能被误当成回包。
        assert_eq!(reply_id(&json!({ "event": "inbound", "data": {} })), None);
        assert_eq!(reply_id(&json!({ "id": "abc" })), None);
    }
}
