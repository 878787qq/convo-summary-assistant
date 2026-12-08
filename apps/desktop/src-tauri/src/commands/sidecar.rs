//! 本地语音转写 sidecar 适配层。
//!
//! 职责：用隔离 venv 里的 Python 运行 `sidecars/asr/transcribe.py`，
//! 把 stdout 的 JSON 原样解析后交给上层；依赖缺失 / 模型缺失必须携带
//! 明确错误码返回，绝不伪造转写结果。
//!
//! 安全边界：音频只在本地处理；默认禁止 sidecar 联网下载模型，
//! 下载只能由用户主动调用 `asr_prepare_model` 触发。

use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};
use tauri::{AppHandle, Manager};

const APP_FOLDER: &str = "Convo Insight";
const ASR_FOLDER: &str = "asr";
const DEFAULT_MODEL: &str = "large-v3-turbo";
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn base_dir() -> Result<PathBuf, String> {
    let local = std::env::var_os("LOCALAPPDATA")
        .ok_or_else(|| "ENV_LOCALAPPDATA_MISSING".to_string())?;
    Ok(PathBuf::from(local).join(APP_FOLDER).join(ASR_FOLDER))
}

fn model_dir() -> Result<PathBuf, String> {
    // 允许把模型放到非系统盘（C 盘空间紧张时尤其重要），与 Python 侧
    // CONVO_ASR_MODEL_DIR 环境变量保持同一语义。
    if let Ok(overridden) = std::env::var("CONVO_ASR_MODEL_DIR") {
        return Ok(PathBuf::from(overridden));
    }
    Ok(base_dir()?.join("models"))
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
        out.push(
            resource_dir
                .join("wechat-export")
                .join("python")
                .join("python.exe"),
        );
    }
    #[cfg(windows)]
    if let Ok(output) = Command::new("where").arg("python.exe").output() {
        for line in String::from_utf8_lossy(&output.stdout).lines() {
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

#[tauri::command]
pub fn asr_environment(app: AppHandle) -> Result<Value, String> {
    let python = resolve_python(&app)?;
    let script = sidecar_script(&app)?;
    let models = model_dir()?;
    let deps = new_command(&python)
        .args(["-c", "import faster_whisper"])
        .output()
        .map(|out| out.status.success())
        .unwrap_or(false);
    let mut check = new_command(&python);
    check.arg(&script).arg("--prepare-only").arg("--model").arg(DEFAULT_MODEL)
        .arg("--model-dir").arg(&models);
    let model_ready = check
        .output()
        .map(|out| out.status.success()
            && parse_sidecar_output(&String::from_utf8_lossy(&out.stdout)).is_ok())
        .unwrap_or(false);
    Ok(json!({
        "python": python.to_string_lossy(),
        "script": script.to_string_lossy(),
        "model": DEFAULT_MODEL,
        "modelDir": models.to_string_lossy(),
        "depsReady": deps,
        "modelReady": model_ready,
        "ready": deps && model_ready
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

#[tauri::command]
pub fn run_asr(app: AppHandle, audio_path: String, model: Option<String>) -> Result<Value, String> {
    if !Path::new(&audio_path).is_file() {
        return Err(format!("ASR_AUDIO_MISSING: 音频文件不存在：{}", audio_path));
    }
    let models = model_dir()?;
    let name = model.unwrap_or_else(|| DEFAULT_MODEL.into());
    let args = vec![
        audio_path,
        "--model".into(),
        name.clone(),
        "--model-dir".into(),
        models.to_string_lossy().into_owned(),
    ];
    let value = run_sidecar(&app, &args)?;
    Ok(json!({
        "status": "ok",
        "engine": value.get("engine").and_then(Value::as_str).unwrap_or("faster-whisper"),
        "model": name,
        "segments": value.get("segments").cloned().unwrap_or_else(|| json!([]))
    }))
}

#[cfg(test)]
mod tests {
    use super::parse_sidecar_output;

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
}
