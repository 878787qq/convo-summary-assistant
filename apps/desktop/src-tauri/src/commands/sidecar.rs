//! 本地语音转写 sidecar 适配层。
//!
//! 职责：用隔离 venv 里的 Python 运行 `sidecars/asr/transcribe.py`，
//! 把 stdout 的 JSON 原样解析后交给上层；依赖缺失 / 模型缺失必须携带
//! 明确错误码返回，绝不伪造转写结果。
//!
//! P1 起增加：
//! - 用随包 ffmpeg 把任意常见音频预处理为 16 kHz 单声道 PCM WAV；
//! - 子进程可取消，进度经 `asr-progress` 事件推给前端；
//! - stdout/stderr 分别由独立线程读取，避免管道写满造成死锁。
//!
//! 安全边界：音频只在本地处理；默认禁止 sidecar 联网下载模型，
//! 下载只能由用户主动调用 `asr_prepare_model` 触发。

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::hash_map::DefaultHasher,
    fs,
    hash::{Hash, Hasher},
    io::{BufRead, BufReader, Read},
    path::{Path, PathBuf},
    process::{Child, Command},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager, State};

const APP_FOLDER: &str = "Convo Insight";
const ASR_FOLDER: &str = "asr";
/// 模型目录等 ASR 偏好固化在这里，放在漫游目录随用户配置走。
const ASR_CONFIG_FILE: &str = "asr-config.json";
const DEFAULT_MODEL: &str = "large-v3-turbo";
/// 前端监听的进度事件名。
pub const ASR_PROGRESS_EVENT: &str = "asr-progress";
const MAX_AUDIO_BYTES: u64 = 500 * 1024 * 1024;
const TRANSCRIBE_TIMEOUT: Duration = Duration::from_secs(7200);
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Default)]
struct AsrLock {
    active: Mutex<Option<(String, Arc<Mutex<Child>>)>>,
    cancelled: AtomicBool,
    staging: Mutex<Option<PathBuf>>,
}

#[derive(Default)]
pub struct AsrState {
    inner: Arc<AsrLock>,
}

/// ASR 偏好配置：目前只有模型目录。字段全部可选，缺省即「用默认目录」。
#[derive(Debug, Default, Serialize, Deserialize)]
struct AsrConfig {
    #[serde(default, rename = "modelDir", skip_serializing_if = "Option::is_none")]
    model_dir: Option<String>,
}

fn base_dir() -> Result<PathBuf, String> {
    let local = std::env::var_os("LOCALAPPDATA")
        .ok_or_else(|| "ENV_LOCALAPPDATA_MISSING".to_string())?;
    Ok(PathBuf::from(local).join(APP_FOLDER).join(ASR_FOLDER))
}

/// 配置文件：%APPDATA%/Convo Insight/asr-config.json（缺失时退回 LOCALAPPDATA）。
/// 放在漫游目录，换机器或重装后偏好还在。
fn config_path() -> Result<PathBuf, String> {
    let roaming = std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("LOCALAPPDATA").map(PathBuf::from))
        .ok_or_else(|| "ENV_APPDATA_MISSING".to_string())?;
    Ok(roaming.join(APP_FOLDER).join(ASR_CONFIG_FILE))
}

/// 读配置失败一律降级为默认值：配置文件损坏不该让转写直接不可用。
fn read_config() -> AsrConfig {
    let Ok(path) = config_path() else {
        return AsrConfig::default();
    };
    let Ok(raw) = fs::read_to_string(&path) else {
        return AsrConfig::default();
    };
    serde_json::from_str::<AsrConfig>(&raw).unwrap_or_default()
}

fn write_config(config: &AsrConfig) -> Result<(), String> {
    let path = config_path()?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("ASR_CONFIG_MKDIR_FAILED: {:?}", error.kind()))?;
    }
    let body = serde_json::to_string_pretty(config)
        .map_err(|error| format!("ASR_CONFIG_ENCODE_FAILED: {}", error))?;
    fs::write(&path, body).map_err(|error| format!("ASR_CONFIG_WRITE_FAILED: {:?}", error.kind()))?;
    Ok(())
}

/// 设置页里固化下来的目录（非空才算数）。
fn configured_model_dir() -> Option<PathBuf> {
    read_config()
        .model_dir
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

/// 环境变量覆盖，留给开发调试与脚本；优先级低于设置页。
fn env_model_dir() -> Option<PathBuf> {
    std::env::var("CONVO_ASR_MODEL_DIR")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

fn default_model_dir() -> Result<PathBuf, String> {
    Ok(base_dir()?.join("models"))
}

/// 生效的模型目录：设置页固化值 > 环境变量 > 默认目录。
/// Rust 与 Python（transcribe.py 的 resolve_model_dir）保持同一语义，
/// 这里算出来的路径会通过 `--model-dir` 显式传给 sidecar。
fn model_dir() -> Result<PathBuf, String> {
    if let Some(configured) = configured_model_dir() {
        return Ok(configured);
    }
    if let Some(overridden) = env_model_dir() {
        return Ok(overridden);
    }
    default_model_dir()
}

fn model_dir_source() -> &'static str {
    if configured_model_dir().is_some() {
        "config"
    } else if env_model_dir().is_some() {
        "env"
    } else {
        "default"
    }
}

fn staging_dir() -> Result<PathBuf, String> {
    if let Ok(overridden) = std::env::var("CONVO_ASR_STAGING") {
        return Ok(PathBuf::from(overridden));
    }
    Ok(base_dir()?.join("staging"))
}

/// 建目录并写一个探针文件：1.6 GB 模型下载到一半才发现目录只读，体验太差。
fn ensure_writable(dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|error| format!("ASR_DIR_MKDIR_FAILED: {:?}", error.kind()))?;
    let probe = dir.join(".convo-asr-write-probe");
    fs::write(&probe, b"ok").map_err(|error| format!("ASR_DIR_NOT_WRITABLE: {:?}", error.kind()))?;
    let _ = fs::remove_file(&probe);
    Ok(())
}

fn normalize_model_dir(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim().trim_matches('"').trim_matches('\'');
    if trimmed.is_empty() {
        return Err("ASR_DIR_EMPTY: 请填写模型目录".into());
    }
    let candidate = PathBuf::from(trimmed);
    if !candidate.is_absolute() {
        return Err("ASR_DIR_NOT_ABSOLUTE: 请填写完整路径，例如 D:\\ConvoData\\asr-models".into());
    }
    if candidate.is_file() {
        return Err("ASR_DIR_IS_FILE: 这个路径是文件，需要填目录".into());
    }
    ensure_writable(&candidate)?;
    Ok(candidate)
}

fn same_dir(left: &Path, right: &Path) -> bool {
    let normalize = |path: &Path| {
        fs::canonicalize(path)
            .unwrap_or_else(|_| path.to_path_buf())
            .to_string_lossy()
            .trim_end_matches(['\\', '/'])
            .to_lowercase()
    };
    normalize(left) == normalize(right)
}

fn settings_value() -> Result<Value, String> {
    let models = model_dir()?;
    let default = default_model_dir()?;
    let exists = models.is_dir();
    let writable = if exists {
        let probe = models.join(".convo-asr-write-probe");
        let ok = fs::write(&probe, b"ok").is_ok();
        let _ = fs::remove_file(&probe);
        ok
    } else {
        false
    };
    Ok(json!({
        "modelDir": models.to_string_lossy(),
        "defaultModelDir": default.to_string_lossy(),
        "configuredDir": configured_model_dir()
            .map(|path| path.to_string_lossy().into_owned())
            .unwrap_or_default(),
        "envOverride": env_model_dir()
            .map(|path| path.to_string_lossy().into_owned())
            .unwrap_or_default(),
        "source": model_dir_source(),
        "configPath": config_path()
            .map(|path| path.to_string_lossy().into_owned())
            .unwrap_or_default(),
        "exists": exists,
        "writable": writable
    }))
}

/// 读当前生效的模型目录与来源，供设置界面回显。
#[tauri::command]
pub fn asr_settings() -> Result<Value, String> {
    settings_value()
}

/// 把模型目录固化进配置文件；传空值表示恢复默认（直接删掉这一项）。
#[tauri::command]
pub fn asr_set_model_dir(dir: Option<String>) -> Result<Value, String> {
    let mut config = read_config();
    match dir.as_deref().map(str::trim).unwrap_or("") {
        "" => config.model_dir = None,
        raw => {
            let resolved = normalize_model_dir(raw)?;
            if same_dir(&resolved, &default_model_dir()?) {
                // 与默认目录等价就不写死路径，避免以后默认目录调整时跟着失效。
                config.model_dir = None;
            } else {
                config.model_dir = Some(resolved.to_string_lossy().into_owned());
            }
        }
    }
    write_config(&config)?;
    settings_value()
}

/// 兼容开发态与打包态；也可通过环境变量显式指定（仅开发用）。
fn sidecar_script(app: &AppHandle) -> Result<PathBuf, String> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(overridden) = std::env::var("CONVO_ASR_SIDECAR") {
        candidates.push(PathBuf::from(overridden));
    }
    if let Ok(resource_dir) = app.path().resource_dir() {
        candidates.push(resource_dir.join("sidecars").join("asr").join("transcribe.py"));
        candidates.push(resource_dir.join("asr").join("transcribe.py"));
        candidates.push(
            resource_dir
                .join("resources")
                .join("sidecars")
                .join("asr")
                .join("transcribe.py"),
        );
        // `tauri.conf.json` 里 `../../../sidecars/**/*` 是越界资源，Tauri 会把
        // 每级 `..` 映射成一个 `_up_` 目录，落盘成 `_up_/_up_/_up_/sidecars/...`。
        // 层级数等于相对 src-tauri 的深度，以后工程结构一调就会变，所以按
        // 1..=4 层全试一遍，不写死。
        let mut up = resource_dir.clone();
        for _ in 0..4 {
            up = up.join("_up_");
            candidates.push(up.join("sidecars").join("asr").join("transcribe.py"));
        }
    }
    if let Ok(mut current) = std::env::current_dir() {
        for _ in 0..6 {
            candidates.push(current.join("sidecars").join("asr").join("transcribe.py"));
            if !current.pop() {
                break;
            }
        }
    }
    for candidate in candidates {
        if candidate.is_file() {
            return Ok(candidate);
        }
    }
    Err("ASR_SIDECAR_MISSING: 未找到 transcribe.py".into())
}

/// 随包 ffmpeg：微信导出模块已经带了一份，ASR 直接复用，不额外打包。
fn ffmpeg_path(app: &AppHandle) -> Result<PathBuf, String> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(overridden) = std::env::var("CONVO_FFMPEG_PATH") {
        candidates.push(PathBuf::from(overridden));
    }
    if let Ok(resource_dir) = app.path().resource_dir() {
        // `resources/wechat-export/**/*` 是包内相对路径，打包后多一层 `resources/`；
        // 开发态和旧版本可能没有这一层，两种都试。
        for base in [resource_dir.clone(), resource_dir.join("resources")] {
            let bundled = base.join("wechat-export").join("core").join("bin");
            candidates.push(bundled.join("ffmpeg.exe"));
            candidates.push(bundled.join("ffmpeg"));
        }
    }
    // 开发态：从 src-tauri 目录逐级向上找资源目录。
    if let Ok(mut current) = std::env::current_dir() {
        for _ in 0..6 {
            candidates.push(
                current
                    .join("resources")
                    .join("wechat-export")
                    .join("core")
                    .join("bin")
                    .join("ffmpeg.exe"),
            );
            if !current.pop() {
                break;
            }
        }
    }
    #[cfg(windows)]
    if let Some(listing) = where_listing("ffmpeg.exe") {
        for line in listing.lines() {
            let candidate = PathBuf::from(line.trim());
            if candidate.is_file() {
                candidates.push(candidate);
            }
        }
    }
    candidates
        .into_iter()
        .find(|candidate| candidate.is_file())
        .ok_or_else(|| "ASR_FFMPEG_MISSING: 未找到随包 ffmpeg".into())
}

fn python_candidates(app: &AppHandle) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Ok(overridden) = std::env::var("CONVO_ASR_PYTHON") {
        out.push(PathBuf::from(overridden));
    }
    if let Ok(base) = base_dir() {
        out.push(base.join("venv").join("Scripts").join("python.exe"));
        out.push(base.join("venv").join("bin").join("python"));
    }
    // 复用微信导出已建好的 venv，避免重复建环境。
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let shared = PathBuf::from(local)
            .join(APP_FOLDER)
            .join("wechat-export")
            .join("venv")
            .join("Scripts")
            .join("python.exe");
        out.push(shared);
    }
    if let Ok(resource_dir) = app.path().resource_dir() {
        // 同 ffmpeg：打包后多一层 `resources/`，开发态没有。
        for base in [resource_dir.clone(), resource_dir.join("resources")] {
            out.push(base.join("wechat-export").join("python").join("python.exe"));
        }
    }
    #[cfg(windows)]
    if let Some(listing) = where_listing("python.exe") {
        for line in listing.lines() {
            let candidate = PathBuf::from(line.trim());
            if candidate.is_file() {
                out.push(candidate);
            }
        }
    }
    out
}

fn resolve_python(app: &AppHandle) -> Result<PathBuf, String> {
    python_candidates(app)
        .into_iter()
        .find(|candidate| candidate.is_file())
        .ok_or_else(|| "ASR_PYTHON_MISSING: 未找到可用的 Python 解释器".into())
}

/// 调 `where.exe` 查可执行文件位置，返回标准输出。
///
/// `where.exe` 是控制台程序：GUI 主进程直接 `output()` 启动它，Windows 会为它
/// 新建一个控制台窗口，用户看到的就是黑框一闪（语音转写首次探测 ffmpeg/python
/// 时最容易撞上）。必须带 CREATE_NO_WINDOW 把它藏起来。
#[cfg(windows)]
fn where_listing(name: &str) -> Option<String> {
    use std::os::windows::process::CommandExt;
    let mut command = Command::new("where");
    command
        .arg(name)
        .stdin(std::process::Stdio::null())
        .creation_flags(CREATE_NO_WINDOW);
    let output = command.output().ok()?;
    if !output.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn new_command(program: &Path) -> Command {
    let mut command = Command::new(program);
    command
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUTF8", "1")
        .env("PYTHONNOUSERSITE", "1")
        .env("PYTHONDONTWRITEBYTECODE", "1");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

/// 解析 sidecar stdout。必须是单行 JSON；任何异常都变成明确错误码。
fn parse_sidecar_output(stdout: &str) -> Result<Value, String> {
    let trimmed = stdout.trim();
    if trimmed.is_empty() {
        return Err("ASR_EMPTY_OUTPUT: sidecar 没有输出".into());
    }
    let value: Value = serde_json::from_str(trimmed)
        .map_err(|error| format!("ASR_INVALID_OUTPUT: {}", error))?;
    if value.get("status").and_then(Value::as_str) == Some("error") {
        let code = value
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("ASR_UNKNOWN_ERROR");
        let message = value
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("未知错误");
        return Err(format!("{}: {}", code, message));
    }
    if value.get("status").and_then(Value::as_str) != Some("ok") {
        return Err("ASR_INVALID_OUTPUT: status 不是 ok".into());
    }
    Ok(value)
}

fn run_sidecar(app: &AppHandle, args: &[String]) -> Result<Value, String> {
    let python = resolve_python(app)?;
    let script = sidecar_script(app)?;
    let mut command = new_command(&python);
    command.arg(&script).args(args);
    let output = command
        .output()
        .map_err(|error| format!("ASR_SPAWN_FAILED: {:?}", error.kind()))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(format!(
            "ASR_PROCESS_FAILED: 退出码 {:?} {}",
            output.status.code(),
            stderr
        ));
    }
    parse_sidecar_output(&String::from_utf8_lossy(&output.stdout))
}

fn emit_progress(
    app: &AppHandle,
    task_id: &str,
    phase: &str,
    percent: f64,
    processed: f64,
    total: f64,
    message: &str,
) {
    let _ = app.emit(
        ASR_PROGRESS_EVENT,
        json!({
            "taskId": task_id,
            "phase": phase,
            "percent": percent,
            "processed": processed,
            "total": total,
            "message": message,
        }),
    );
}

/// 扩展名白名单。SILK 单独拒绝：随包 ffmpeg 9.0 不含 silk 解码器，
/// 含糊地交给 ffmpeg 只会产出「无效数据」错误，不如明确告诉用户。
fn check_audio_extension(name: &str) -> Result<String, String> {
    let ext = Path::new(name)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if ext == "silk" {
        return Err("ASR_FORMAT_UNSUPPORTED: 随包 ffmpeg 不支持微信 SILK 语音。请先用微信导出为 mp3/m4a/wav，或转成通用格式后重试。".into());
    }
    const ALLOWED: &[&str] = &[
        "wav", "mp3", "m4a", "aac", "flac", "ogg", "oga", "opus", "webm", "mp4", "amr", "wma",
    ];
    if !ALLOWED.contains(&ext.as_str()) {
        return Err(format!(
            "ASR_FORMAT_UNSUPPORTED: 不支持的音频格式 .{}。可用：{}",
            ext,
            ALLOWED.join(" / ")
        ));
    }
    Ok(ext)
}

/// 从标准 WAV 的 fmt/data chunk 读取时长；不依赖 ffprobe。
fn wav_duration(path: &Path) -> f64 {
    let data = match fs::read(path) {
        Ok(value) => value,
        Err(_) => return 0.0,
    };
    if data.len() < 12 || &data[0..4] != b"RIFF" || &data[8..12] != b"WAVE" {
        return 0.0;
    }
    let mut pos = 12usize;
    let mut byte_rate = 32_000.0; // 16 kHz × 单声道 × 16 bit 的默认值
    while pos + 8 <= data.len() {
        let id = &data[pos..pos + 4];
        let size = u32::from_le_bytes([
            data[pos + 4],
            data[pos + 5],
            data[pos + 6],
            data[pos + 7],
        ]) as usize;
        if id == b"fmt " && pos + 8 + 16 <= data.len() {
            let offset = pos + 8;
            byte_rate = u32::from_le_bytes([
                data[offset + 8],
                data[offset + 9],
                data[offset + 10],
                data[offset + 11],
            ]) as f64;
        }
        if id == b"data" {
            return if byte_rate > 0.0 {
                size as f64 / byte_rate
            } else {
                0.0
            };
        }
        let next = pos + 8 + size + (size % 2);
        if next <= pos {
            break;
        }
        pos = next;
    }
    0.0
}

fn parse_progress_line(line: &str) -> Option<(f64, f64, f64, String)> {
    let value: Value = serde_json::from_str(line).ok()?;
    if value.get("type").and_then(Value::as_str) != Some("progress") {
        return None;
    }
    Some((
        value.get("percent").and_then(Value::as_f64).unwrap_or(0.0),
        value.get("processed").and_then(Value::as_f64).unwrap_or(0.0),
        value.get("total").and_then(Value::as_f64).unwrap_or(0.0),
        value
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("正在转写")
            .to_string(),
    ))
}

fn cleanup_staging(state: &AsrState) {
    let target = state
        .inner
        .staging
        .lock()
        .ok()
        .and_then(|guard| guard.clone());
    if let Some(path) = target {
        let _ = fs::remove_file(path);
    }
}

#[tauri::command]
pub fn asr_environment(app: AppHandle) -> Result<Value, String> {
    let python = resolve_python(&app)?;
    let script = sidecar_script(&app)?;
    let models = model_dir()?;
    let ffmpeg = ffmpeg_path(&app).ok();
    let deps = new_command(&python)
        .args(["-c", "import faster_whisper"])
        .output()
        .map(|out| out.status.success())
        .unwrap_or(false);
    let mut check = new_command(&python);
    check
        .arg(&script)
        .arg("--prepare-only")
        .arg("--model")
        .arg(DEFAULT_MODEL)
        .arg("--model-dir")
        .arg(&models);
    let model_ready = check
        .output()
        .map(|out| {
            out.status.success()
                && parse_sidecar_output(&String::from_utf8_lossy(&out.stdout)).is_ok()
        })
        .unwrap_or(false);
    Ok(json!({
        "python": python.to_string_lossy(),
        "script": script.to_string_lossy(),
        "ffmpeg": ffmpeg.as_ref().map(|p| p.to_string_lossy()).unwrap_or_default(),
        "model": DEFAULT_MODEL,
        "modelDir": models.to_string_lossy(),
        "modelDirSource": model_dir_source(),
        "modelDirDefault": default_model_dir()
            .map(|path| path.to_string_lossy().into_owned())
            .unwrap_or_default(),
        "depsReady": deps,
        "ffmpegReady": ffmpeg.is_some(),
        "modelReady": model_ready,
        "ready": deps && model_ready && ffmpeg.is_some()
    }))
}

/// 用户主动触发模型下载。默认路径下 run_asr 绝不联网。
#[tauri::command]
pub fn asr_prepare_model(app: AppHandle, model: Option<String>) -> Result<Value, String> {
    let models = model_dir()?;
    fs::create_dir_all(&models).map_err(|error| format!("ASR_MKDIR_FAILED: {:?}", error.kind()))?;
    let name = model.unwrap_or_else(|| DEFAULT_MODEL.into());
    let args = vec![
        "--prepare-only".into(),
        "--allow-download".into(),
        "--model".into(),
        name.clone(),
        "--model-dir".into(),
        models.to_string_lossy().into_owned(),
    ];
    let value = run_sidecar(&app, &args)?;
    Ok(json!({
        "status": "ok",
        "model": name,
        "prepared": value.get("prepared").and_then(Value::as_bool).unwrap_or(false)
    }))
}

/// 把任意常见音频统一转成 16 kHz 单声道 PCM WAV，写入 staging 供转写使用。
/// 同一源文件 + 修改时间命中缓存时直接复用，避免重复转码。
#[tauri::command]
pub fn asr_prepare_audio(app: AppHandle, path: String) -> Result<Value, String> {
    let source = PathBuf::from(&path);
    if !source.is_file() {
        return Err(format!("ASR_AUDIO_MISSING: 音频文件不存在：{}", path));
    }
    let source_bytes = fs::metadata(&source)
        .map_err(|error| format!("ASR_AUDIO_METADATA_FAILED: {:?}", error.kind()))?
        .len();
    if source_bytes > MAX_AUDIO_BYTES {
        return Err(format!(
            "ASR_AUDIO_TOO_LARGE: 文件 {:.0} MB 超过 500 MB 上限",
            source_bytes as f64 / 1024.0 / 1024.0
        ));
    }
    check_audio_extension(&path)?;

    let directory = staging_dir()?;
    fs::create_dir_all(&directory)
        .map_err(|error| format!("ASR_STAGING_MKDIR_FAILED: {:?}", error.kind()))?;
    let modified = fs::metadata(&source)
        .and_then(|meta| meta.modified())
        .map(|time| time.duration_since(UNIX_EPOCH).unwrap_or_default().as_secs())
        .unwrap_or(0);
    let mut hasher = DefaultHasher::new();
    path.hash(&mut hasher);
    modified.hash(&mut hasher);
    let destination = directory.join(format!("{:016x}.wav", hasher.finish()));

    let reused = destination.is_file() && fs::metadata(&destination).map(|m| m.len() > 44).unwrap_or(false);
    if !reused {
        let ffmpeg = ffmpeg_path(&app)?;
        let output = new_command(&ffmpeg)
            .arg("-y")
            .arg("-nostdin")
            .arg("-i")
            .arg(&source)
            .args(["-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le"])
            .arg(&destination)
            .output()
            .map_err(|error| format!("ASR_PREPARE_SPAWN_FAILED: {:?}", error.kind()))?;
        if !output.status.success() {
            let _ = fs::remove_file(&destination);
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            let tail = stderr.lines().rev().take(3).collect::<Vec<_>>().join(" | ");
            return Err(format!("ASR_PREPARE_FAILED: {}", tail));
        }
    }
    let duration = wav_duration(&destination);
    if duration <= 0.0 {
        let _ = fs::remove_file(&destination);
        return Err("ASR_PREPARE_FAILED: 预处理结果没有有效音频数据".into());
    }
    Ok(json!({
        "status": "ok",
        "path": destination.to_string_lossy(),
        "durationSec": duration,
        "reused": reused,
        "sourceBytes": source_bytes,
    }))
}

#[tauri::command]
pub fn run_asr(
    app: AppHandle,
    state: State<'_, AsrState>,
    audio_path: String,
    model: Option<String>,
    language: Option<String>,
) -> Result<Value, String> {
    if !Path::new(&audio_path).is_file() {
        return Err(format!("ASR_AUDIO_MISSING: 音频文件不存在：{}", audio_path));
    }
    if state
        .inner
        .active
        .lock()
        .map_err(|_| "ASR_LOCK_POISONED".to_string())?
        .is_some()
    {
        return Err("ASR_BUSY: 已有转写任务在运行，请先等待或取消".into());
    }
    state.inner.cancelled.store(false, Ordering::SeqCst);

    let staging = staging_dir().ok();
    let in_staging = staging
        .as_ref()
        .map(|dir| Path::new(&audio_path).parent() == Some(dir.as_path()))
        .unwrap_or(false);
    {
        let mut guard = state
            .inner
            .staging
            .lock()
            .map_err(|_| "ASR_LOCK_POISONED".to_string())?;
        *guard = if in_staging {
            Some(PathBuf::from(&audio_path))
        } else {
            None
        };
    }

    let task_id = format!(
        "{}-{}",
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis(),
        std::process::id()
    );
    let python = resolve_python(&app)?;
    let script = sidecar_script(&app)?;
    let models = model_dir()?;
    let name = model.unwrap_or_else(|| DEFAULT_MODEL.into());
    let mut args = vec![
        audio_path.clone(),
        "--model".into(),
        name.clone(),
        "--model-dir".into(),
        models.to_string_lossy().into_owned(),
    ];
    if let Some(language) = language.filter(|value| !value.trim().is_empty()) {
        args.push("--language".into());
        args.push(language);
    }

    emit_progress(&app, &task_id, "preparing", 0.0, 0.0, 0.0, "正在准备本地模型");
    let mut command = new_command(&python);
    command.arg(&script).args(&args);
    let mut child = command
        .spawn()
        .map_err(|error| format!("ASR_SPAWN_FAILED: {:?}", error.kind()))?;
    let stdout = child.stdout.take().ok_or("ASR_STDOUT_PIPE")?;
    let stderr = child.stderr.take().ok_or("ASR_STDERR_PIPE")?;
    let shared = Arc::new(Mutex::new(child));
    {
        let mut active = state
            .inner
            .active
            .lock()
            .map_err(|_| "ASR_LOCK_POISONED".to_string())?;
        *active = Some((task_id.clone(), shared.clone()));
    }

    // stdout 与 stderr 各由独立线程读到 EOF：单行 JSON 在片段很多时会超过
    // 管道缓冲区，若等进程退出后再读，子进程会写满管道永久阻塞。
    let stdout_handle = thread::spawn(move || {
        let mut text = String::new();
        let _ = BufReader::new(stdout).read_to_string(&mut text);
        text
    });
    let progress_app = app.clone();
    let progress_task = task_id.clone();
    let stderr_handle = thread::spawn(move || {
        for line in BufReader::new(stderr).lines() {
            let Ok(line) = line else { break };
            if let Some((percent, processed, total, message)) = parse_progress_line(&line) {
                emit_progress(
                    &progress_app,
                    &progress_task,
                    "transcribing",
                    percent,
                    processed,
                    total,
                    &message,
                );
            }
        }
    });

    let deadline = Instant::now() + TRANSCRIBE_TIMEOUT;
    let (cancelled, timed_out, code) = loop {
        if state.inner.cancelled.load(Ordering::SeqCst) {
            if let Ok(mut guard) = shared.lock() {
                let _ = guard.kill();
            }
            break (true, false, -1);
        }
        if let Ok(mut guard) = shared.lock() {
            if let Ok(Some(status)) = guard.try_wait() {
                break (false, false, status.code().unwrap_or(-1));
            }
        }
        if Instant::now() > deadline {
            if let Ok(mut guard) = shared.lock() {
                let _ = guard.kill();
            }
            break (false, true, -1);
        }
        thread::sleep(Duration::from_millis(50));
    };

    {
        let mut active = state
            .inner
            .active
            .lock()
            .map_err(|_| "ASR_LOCK_POISONED".to_string())?;
        *active = None;
    }
    let stdout_text = stdout_handle.join().unwrap_or_default();
    let _ = stderr_handle.join();

    if cancelled {
        cleanup_staging(&state);
        emit_progress(&app, &task_id, "cancelled", 0.0, 0.0, 0.0, "已取消");
        return Err("ASR_CANCELLED: 转写已取消".into());
    }
    if timed_out {
        return Err("ASR_TIMEOUT: 转写超过 2 小时上限".into());
    }
    if code != 0 {
        return Err(format!("ASR_PROCESS_FAILED: 退出码 {}", code));
    }
    let value = parse_sidecar_output(&stdout_text)?;
    emit_progress(&app, &task_id, "done", 100.0, 1.0, 1.0, "转写完成");
    Ok(json!({
        "status": "ok",
        "taskId": task_id,
        "engine": value.get("engine").and_then(Value::as_str).unwrap_or("faster-whisper"),
        "model": name,
        "durationSec": value.get("durationSec").and_then(Value::as_f64).unwrap_or(0.0),
        "segments": value.get("segments").cloned().unwrap_or_else(|| json!([]))
    }))
}

#[tauri::command]
pub fn asr_cancel(state: State<'_, AsrState>) -> Result<Value, String> {
    state.inner.cancelled.store(true, Ordering::SeqCst);
    if let Some((task_id, child)) = state
        .inner
        .active
        .lock()
        .map_err(|_| "ASR_LOCK_POISONED".to_string())?
        .as_ref()
    {
        if let Ok(mut guard) = child.lock() {
            let _ = guard.kill();
        }
        return Ok(json!({ "status": "ok", "taskId": task_id, "cancelled": true }));
    }
    Ok(json!({ "status": "ok", "cancelled": false }))
}

/// 把前端解码好的音频写成 staging 临时文件，返回可交给 `run_asr` 的路径。
///
/// 微信语音是 SILK，前端用 WASM 解成 WAV 后没有文件系统写权限；这里只负责
/// 「base64 → 临时文件」这一步，转写仍走 `run_asr` 的完整链路（进度、取消、
/// 预处理都一样）。文件落在 staging 目录，`asr_clean_temp` 能一并清掉。
#[tauri::command]
pub fn asr_write_temp_audio(base64: String, ext: Option<String>) -> Result<String, String> {
    let payload = decode_base64(&base64)?;
    if payload.is_empty() {
        return Err("ASR_BAD_AUDIO: 语音内容为空，可能导出时文件就不完整".into());
    }
    if payload.len() as u64 > MAX_AUDIO_BYTES {
        return Err("ASR_AUDIO_TOO_LARGE: 音频超过 500 MB 上限".into());
    }
    let suffix = match ext.as_deref().map(str::trim).map(str::to_ascii_lowercase) {
        Some(value) if matches!(value.as_str(), "wav" | "mp3" | "m4a" | "ogg" | "flac") => value,
        _ => "wav".to_string(),
    };
    let directory = staging_dir()?;
    fs::create_dir_all(&directory).map_err(|error| format!("ASR_MKDIR_FAILED: {:?}", error.kind()))?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let path = directory.join(format!("voice-{}.{}", stamp, suffix));
    fs::write(&path, &payload).map_err(|error| format!("ASR_WRITE_FAILED: {:?}", error.kind()))?;
    Ok(path.to_string_lossy().into_owned())
}

/// 标准 base64 解码，容忍缺省 padding、换行与 URL 安全字符。
/// 不引入额外 crate：只为这一处小用途，避免多一个编译依赖。
fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    fn sextet(byte: u8) -> Option<u8> {
        match byte {
            b'A'..=b'Z' => Some(byte - b'A'),
            b'a'..=b'z' => Some(byte - b'a' + 26),
            b'0'..=b'9' => Some(byte - b'0' + 52),
            b'+' | b'-' => Some(62),
            b'/' | b'_' => Some(63),
            _ => None,
        }
    }
    let mut out = Vec::with_capacity(input.len() / 4 * 3 + 3);
    let mut buffer: u32 = 0;
    let mut bits = 0u32;
    for byte in input.bytes() {
        if byte == b'=' {
            break;
        }
        let Some(value) = sextet(byte) else {
            continue;
        };
        buffer = (buffer << 6) | u32::from(value);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buffer >> bits) & 0xff) as u8);
        }
    }
    if out.is_empty() {
        return Err("ASR_BAD_AUDIO_BASE64: 无法解析语音内容".into());
    }
    Ok(out)
}

/// 一键清理预处理缓存；原始录音文件绝不会被删除。
#[tauri::command]
pub fn asr_clean_temp(state: State<'_, AsrState>) -> Result<Value, String> {
    let mut removed = 0usize;
    if let Ok(directory) = staging_dir() {
        if let Ok(entries) = fs::read_dir(directory) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.extension().and_then(|value| value.to_str()) == Some("wav")
                    && fs::remove_file(&path).is_ok()
                {
                    removed += 1;
                }
            }
        }
    }
    let mut guard = state
        .inner
        .staging
        .lock()
        .map_err(|_| "ASR_LOCK_POISONED".to_string())?;
    *guard = None;
    Ok(json!({ "status": "ok", "removed": removed }))
}

#[cfg(test)]
mod tests {
    use super::{
        check_audio_extension, parse_progress_line, parse_sidecar_output, wav_duration,
    };
    use std::io::Write;

    #[test]
    fn parses_ok_payload() {
        let value = parse_sidecar_output(r#"{"status":"ok","segments":[{"text":"你好"}]}"#).unwrap();
        assert_eq!(value["segments"][0]["text"], "你好");
    }

    #[test]
    fn surfaces_model_missing_code() {
        let err = parse_sidecar_output(
            r#"{"status":"error","error":"ASR_MODEL_MISSING","message":"没有模型"}"#,
        )
        .unwrap_err();
        assert!(err.starts_with("ASR_MODEL_MISSING:"));
    }

    #[test]
    fn rejects_mock_payload_without_status() {
        let err = parse_sidecar_output(r#"{"engine":"mock","segments":[]}"#).unwrap_err();
        assert!(err.contains("ASR_INVALID_OUTPUT"));
    }

    #[test]
    fn rejects_empty_output() {
        assert!(parse_sidecar_output("  ").unwrap_err().starts_with("ASR_EMPTY_OUTPUT"));
    }

    #[test]
    fn silk_is_rejected_explicitly() {
        let err = check_audio_extension("voice.silk").unwrap_err();
        assert!(err.starts_with("ASR_FORMAT_UNSUPPORTED:"));
        assert!(err.contains("SILK"));
    }

    #[test]
    fn common_audio_formats_allowed() {
        for name in ["a.mp3", "b.m4a", "c.WAV", "d.amr", "e.flac", "f.ogg"] {
            assert!(check_audio_extension(name).is_ok(), "{} should be allowed", name);
        }
        assert!(check_audio_extension("notes.txt").is_err());
    }

    #[test]
    fn parses_sidecar_progress() {
        let (percent, processed, total, message) = parse_progress_line(
            r#"{"type":"progress","percent":42.5,"processed":8.5,"total":20,"message":"正在转写"}"#,
        )
        .unwrap();
        assert_eq!(percent, 42.5);
        assert_eq!(processed, 8.5);
        assert_eq!(total, 20.0);
        assert_eq!(message, "正在转写");
        assert!(parse_progress_line(r#"{"type":"other"}"#).is_none());
    }

    #[test]
    fn reads_duration_from_wav_header() {
        let mut bytes: Vec<u8> = Vec::new();
        bytes.extend_from_slice(b"RIFF");
        bytes.extend_from_slice(&[0u8; 4]);
        bytes.extend_from_slice(b"WAVE");
        bytes.extend_from_slice(b"fmt ");
        bytes.extend_from_slice(&16u32.to_le_bytes());
        bytes.extend_from_slice(&[1u8, 0, 1, 0]);
        bytes.extend_from_slice(&16000u32.to_le_bytes());
        bytes.extend_from_slice(&32000u32.to_le_bytes()); // byte rate
        bytes.extend_from_slice(&[2u8, 0, 16, 0]);
        bytes.extend_from_slice(b"data");
        bytes.extend_from_slice(&64000u32.to_le_bytes()); // 2 秒
        bytes.extend_from_slice(&vec![0u8; 64000]);
        let path = std::env::temp_dir().join(format!("asr-wav-test-{}.wav", std::process::id()));
        let mut file = std::fs::File::create(&path).unwrap();
        file.write_all(&bytes).unwrap();
        drop(file);
        let duration = wav_duration(&path);
        let _ = std::fs::remove_file(&path);
        assert!((duration - 2.0).abs() < 0.01, "duration={}", duration);
    }
}
