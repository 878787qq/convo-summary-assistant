//! 本地离线大模型运行时管理。
//!
//! 只在本机启动 llama.cpp 的 llama-server.exe，并通过 127.0.0.1 回环端口通信；
//! 不发起任何外网请求，也不把聊天内容发送到外部服务。

use std::{
    net::{TcpStream, ToSocketAddrs},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::Mutex,
    time::{Duration, Instant},
};

use serde::Serialize;
use tauri::{AppHandle, Manager};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

const PORT: u16 = 8089;
const HOST: &str = "127.0.0.1";
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

static SERVER: Mutex<Option<Child>> = Mutex::new(None);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ModelTier {
    Low,
    Mid,
    High,
}

impl ModelTier {
    fn file_name(self) -> &'static str {
        match self {
            ModelTier::Low => "qwen3-1.7b-q4_k_m.gguf",
            ModelTier::Mid => "qwen3-4b-instruct-2507-q4_k_m.gguf",
            ModelTier::High => "qwen3-8b-q4_k_m.gguf",
        }
    }

    fn label(self) -> &'static str {
        match self {
            ModelTier::Low => "1.7B 低配档",
            ModelTier::Mid => "4B 标准档",
            ModelTier::High => "8B 高配档",
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct LlmInfo {
    pub available: bool,
    pub running: bool,
    pub model: String,
    pub tier: String,
    pub tier_label: String,
    pub acceleration: String,
    pub memory_gb: f64,
    pub vulkan_available: bool,
    pub port: u16,
    pub note: String,
}

#[cfg(windows)]
fn total_memory_gb() -> f64 {
    #[repr(C)]
    struct MemoryStatusEx {
        dw_length: u32,
        dw_memory_load: u32,
        ull_total_phys: u64,
        ull_avail_phys: u64,
        ull_total_pagefile: u64,
        ull_avail_pagefile: u64,
        ull_total_virtual: u64,
        ull_avail_virtual: u64,
        ull_total_virtual_user: u64,
        dw_memory_use: u32,
    }
    extern "system" {
        fn GlobalMemoryStatusEx(lp_buffer: *mut MemoryStatusEx) -> i32;
    }
    let mut status = MemoryStatusEx {
        dw_length: std::mem::size_of::<MemoryStatusEx>() as u32,
        dw_memory_load: 0,
        ull_total_phys: 0,
        ull_avail_phys: 0,
        ull_total_pagefile: 0,
        ull_avail_pagefile: 0,
        ull_total_virtual: 0,
        ull_avail_virtual: 0,
        ull_total_virtual_user: 0,
        dw_memory_use: 0,
    };
    if unsafe { GlobalMemoryStatusEx(&mut status) } == 0 {
        return 0.0;
    }
    status.ull_total_phys as f64 / (1024.0 * 1024.0 * 1024.0)
}

#[cfg(not(windows))]
fn total_memory_gb() -> f64 {
    16.0
}

fn auto_tier(total_gb: f64) -> ModelTier {
    if total_gb > 0.0 && total_gb < 8.0 {
        ModelTier::Low
    } else if total_gb <= 16.0 {
        ModelTier::Mid
    } else {
        ModelTier::High
    }
}

fn current_tier() -> ModelTier {
    if let Ok(overridden) = std::env::var("CONVO_LLM_TIER") {
        match overridden.trim().to_ascii_lowercase().as_str() {
            "low" | "1.7b" => return ModelTier::Low,
            "high" | "8b" => return ModelTier::High,
            "mid" | "4b" => return ModelTier::Mid,
            _ => {}
        }
    }
    auto_tier(total_memory_gb())
}

fn vulkan_requested() -> bool {
    matches!(
        std::env::var("CONVO_LLM_VULKAN").ok().as_deref(),
        Some("1") | Some("true") | Some("TRUE") | Some("on")
    )
}

fn roots(app: &AppHandle) -> Vec<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(overridden) = std::env::var("CONVO_LLM_DIR") {
        candidates.push(PathBuf::from(overridden));
    }
    if let Ok(resource_dir) = app.path().resource_dir() {
        candidates.push(resource_dir.join("llm"));
        candidates.push(resource_dir.join("resources").join("llm"));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            candidates.push(parent.join("resources").join("llm"));
            candidates.push(parent.join("llm"));
        }
    }
    if let Ok(mut current) = std::env::current_dir() {
        for _ in 0..6 {
            candidates.push(current.join("resources").join("llm"));
            candidates.push(current.join("llm"));
            if !current.pop() {
                break;
            }
        }
    }
    let mut seen = std::collections::HashSet::new();
    candidates.retain(|path| seen.insert(path.clone()));
    candidates
}

fn first_existing(candidates: &[PathBuf], relative: &str) -> Option<PathBuf> {
    candidates
        .iter()
        .map(|root| root.join(relative))
        .find(|path| path.is_file())
}

fn binary_path(app: &AppHandle, vulkan: bool) -> Option<PathBuf> {
    if vulkan {
        first_existing(&roots(app), "bin/vulkan/llama-server.exe")
            .or_else(|| first_existing(&roots(app), "bin/vulkan/llama-server"))
            .or_else(|| first_existing(&roots(app), "bin/llama-server.exe"))
            .or_else(|| first_existing(&roots(app), "bin/llama-server"))
    } else {
        first_existing(&roots(app), "bin/llama-server.exe")
            .or_else(|| first_existing(&roots(app), "bin/llama-server"))
    }
}

fn any_gguf(candidates: &[PathBuf]) -> Option<PathBuf> {
    candidates
        .iter()
        .flat_map(|root| std::fs::read_dir(root.join("models")).ok().into_iter().flatten())
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .find(|path| {
            path.extension()
                .and_then(|value| value.to_str())
                .map(|value| value.eq_ignore_ascii_case("gguf"))
                .unwrap_or(false)
        })
}

fn model_path(app: &AppHandle, tier: ModelTier) -> Option<PathBuf> {
    let roots = roots(app);
    // 环境变量显式指定文件名时优先。
    if let Ok(overridden) = std::env::var("CONVO_LLM_MODEL") {
        let name = overridden.trim();
        if !name.is_empty() {
            if let Some(path) = first_existing(&roots, &format!("models/{}", name)) {
                return Some(path);
            }
            if let Some(path) = roots.iter().map(|root| root.join("models").join(name)).find(|p| p.is_file()) {
                return Some(path);
            }
        }
    }
    // 按档位选择对应模型。
    if let Some(path) = first_existing(&roots, &format!("models/{}", tier.file_name())) {
        return Some(path);
    }
    // 档位模型缺失时，优先找任意 q4_k_m，再退到旧 3B，最后任意 gguf。
    let q4 = roots
        .iter()
        .flat_map(|root| std::fs::read_dir(root.join("models")).ok().into_iter().flatten())
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .find(|path| {
            path.file_name()
                .and_then(|value| value.to_str())
                .map(|name| name.contains("q4_k_m"))
                .unwrap_or(false)
        });
    q4.or_else(|| first_existing(&roots, "models/qwen2.5-3b-instruct-q4_k_m.gguf"))
        .or_else(|| any_gguf(&roots))
}

fn port_open() -> bool {
    let address = match (HOST, PORT).to_socket_addrs() {
        Ok(mut addresses) => match addresses.next() {
            Some(address) => address,
            None => return false,
        },
        Err(_) => return false,
    };
    TcpStream::connect_timeout(&address, Duration::from_millis(400)).is_ok()
}

fn info(app: &AppHandle, running: bool, note: &str, vulkan: bool) -> LlmInfo {
    let tier = current_tier();
    let model = model_path(app, tier)
        .and_then(|path| path.file_name().map(|name| name.to_string_lossy().into_owned()))
        .unwrap_or_default();
    let available = binary_path(app, vulkan).is_some() && !model.is_empty();
    let acceleration = if vulkan && binary_path(app, true).is_some() {
        "vulkan"
    } else {
        "cpu"
    };
    LlmInfo {
        available,
        running,
        model,
        tier: format!("{:?}", tier).to_ascii_lowercase(),
        tier_label: tier.label().to_string(),
        acceleration: acceleration.to_string(),
        memory_gb: total_memory_gb(),
        vulkan_available: binary_path(app, true).is_some(),
        port: PORT,
        note: note.to_string(),
    }
}

#[tauri::command]
pub fn llm_status(app: AppHandle) -> Result<LlmInfo, String> {
    let running = port_open();
    let vulkan = vulkan_requested();
    let note = if running {
        "本地模型已就绪"
    } else if binary_path(&app, vulkan).is_none() {
        "缺少本地推理程序"
    } else if model_path(&app, current_tier()).is_none() {
        "缺少本地模型文件"
    } else {
        "本地模型未启动"
    };
    Ok(info(&app, running, note, vulkan))
}

#[tauri::command]
pub fn llm_start(app: AppHandle, vulkan: Option<bool>) -> Result<LlmInfo, String> {
    if port_open() {
        let vulkan = vulkan.unwrap_or_else(vulkan_requested);
        return Ok(info(&app, true, "本地模型已就绪", vulkan));
    }
    let use_vulkan = vulkan.unwrap_or_else(vulkan_requested);
    let tier = current_tier();
    let binary = binary_path(&app, use_vulkan).ok_or_else(|| "LLM_BINARY_MISSING".to_string())?;
    let model = model_path(&app, tier).ok_or_else(|| "LLM_MODEL_MISSING".to_string())?;
    let gpu_layers = if use_vulkan { "-1" } else { "0" };

    let mut command = Command::new(&binary);
    command
        .arg("--model")
        .arg(&model)
        .arg("--host")
        .arg(HOST)
        .arg("--port")
        .arg(PORT.to_string())
        .arg("--ctx-size")
        .arg("8192")
        .arg("--threads")
        .arg("4")
        .arg("--n-gpu-layers")
        .arg(gpu_layers)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);

    let child = command
        .spawn()
        .map_err(|error| format!("LLM_SPAWN_FAILED: {}", error))?;
    if let Ok(mut guard) = SERVER.lock() {
        *guard = Some(child);
    }

    let deadline = Instant::now() + Duration::from_secs(90);
    while Instant::now() < deadline {
        if port_open() {
            return Ok(info(&app, true, "本地模型已就绪", use_vulkan));
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    stop_server();
    Err("LLM_START_TIMEOUT".to_string())
}

pub(crate) fn stop_server() {
    if let Ok(mut guard) = SERVER.lock() {
        if let Some(mut child) = guard.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

#[tauri::command]
pub fn llm_stop(app: AppHandle) -> Result<LlmInfo, String> {
    stop_server();
    Ok(info(&app, false, "本地模型已停止", vulkan_requested()))
}
