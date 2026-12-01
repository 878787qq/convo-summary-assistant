//! 本地任务中心的共享文件桥接。
//!
//! 桌面软件与本地 MCP stdio server 读写**同一个** tasks.json，实现「软件里勾完成 /
//! MCP 里改状态」的双向对齐。文件只放在本机用户数据目录，不联网、不上传。
//! 路径规则与 `mcp/task-store.mjs` 完全一致：
//!   1. 环境变量 CONVO_INSIGHT_DATA_DIR（可覆盖）
//!   2. %LOCALAPPDATA%/Convo Insight
//!   3. %USERPROFILE%/AppData/Local/Convo Insight

use std::env;
use std::fs;
use std::path::PathBuf;

const APP_FOLDER: &str = "Convo Insight";
const TASKS_FILE: &str = "tasks.json";
const MAX_TASKS_BYTES: usize = 8 * 1024 * 1024;

const EMPTY_STORE: &str = "{\"schemaVersion\":1,\"updatedAt\":\"\",\"tasks\":[]}";

fn data_dir() -> Result<PathBuf, String> {
    if let Ok(custom) = env::var("CONVO_INSIGHT_DATA_DIR") {
        let path = PathBuf::from(custom.trim());
        if !path.as_os_str().is_empty() {
            return Ok(path);
        }
    }
    if let Some(local) = env::var_os("LOCALAPPDATA") {
        return Ok(PathBuf::from(local).join(APP_FOLDER));
    }
    if let Some(home) = env::var_os("USERPROFILE") {
        return Ok(PathBuf::from(home).join("AppData").join("Local").join(APP_FOLDER));
    }
    Err("TASKS_DIR_UNAVAILABLE: 无法定位本机用户数据目录".into())
}

fn tasks_path() -> Result<PathBuf, String> {
    Ok(data_dir()?.join(TASKS_FILE))
}

/// 供界面展示「MCP server 会读写哪个文件」，便于用户核对或配置环境变量。
#[tauri::command]
pub fn shared_tasks_path() -> Result<String, String> {
    Ok(tasks_path()?.to_string_lossy().into_owned())
}

/// 读取共享任务文件；文件不存在时返回空的合法结构，不创建任何文件。
#[tauri::command]
pub fn read_shared_tasks() -> Result<String, String> {
    let path = tasks_path()?;
    if !path.is_file() {
        return Ok(EMPTY_STORE.to_string());
    }
    let meta = fs::metadata(&path).map_err(|e| format!("TASKS_READ_FAILED: {}", e))?;
    if meta.len() as usize > MAX_TASKS_BYTES {
        return Err("TASKS_TOO_LARGE: 共享任务文件超过 8 MB 上限".into());
    }
    let text = fs::read_to_string(&path).map_err(|e| format!("TASKS_READ_FAILED: {}", e))?;
    let value: serde_json::Value =
        serde_json::from_str(&text).map_err(|_| "TASKS_INVALID_JSON: 共享任务文件不是合法 JSON".to_string())?;
    if !value.get("tasks").and_then(|v| v.as_array()).is_some() {
        return Err("TASKS_INVALID_SHAPE: 共享任务文件缺少 tasks 数组".into());
    }
    Ok(text)
}

/// 写入共享任务文件：先校验结构与大小，再写相邻 .tmp 后原子替换。
/// 只接受本应用产生的结构，绝不把任意路径或任意内容写进本机目录。
#[tauri::command]
pub fn write_shared_tasks(content: String) -> Result<(), String> {
    if content.len() > MAX_TASKS_BYTES {
        return Err("TASKS_TOO_LARGE: 任务数据超过 8 MB 上限".into());
    }
    let value: serde_json::Value =
        serde_json::from_str(&content).map_err(|_| "TASKS_INVALID_JSON: 任务数据不是合法 JSON".to_string())?;
    let tasks = value
        .get("tasks")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "TASKS_INVALID_SHAPE: 任务数据缺少 tasks 数组".to_string())?;
    if !value.is_object() || tasks.iter().any(|item| !item.is_object()) {
        return Err("TASKS_INVALID_SHAPE: 任务条目必须是对象".into());
    }

    let path = tasks_path()?;
    let dir = path.parent().ok_or_else(|| "TASKS_DIR_UNAVAILABLE".to_string())?;
    fs::create_dir_all(dir).map_err(|e| format!("TASKS_DIR_FAILED: {}", e))?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, content.as_bytes()).map_err(|e| format!("TASKS_WRITE_FAILED: {}", e))?;
    // Windows 上 rename 一般可直接替换；若目标已存在且平台不允许，则删除后重试。
    match fs::rename(&tmp, &path) {
        Ok(()) => Ok(()),
        Err(first) if path.is_file() => {
            fs::remove_file(&path).map_err(|e| format!("TASKS_REPLACE_FAILED: {}", e))?;
            fs::rename(&tmp, &path).map_err(|e| format!("TASKS_REPLACE_FAILED: {} ({})", e, first))
        }
        Err(error) => Err(format!("TASKS_WRITE_FAILED: {}", error)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_store_is_valid_json_with_tasks_array() {
        let value: serde_json::Value = serde_json::from_str(EMPTY_STORE).unwrap();
        assert!(value["tasks"].as_array().unwrap().is_empty());
    }

    #[test]
    fn write_validator_rejects_non_task_payloads() {
        for payload in ["not json", "{}", "{\"tasks\":[1]}", "{\"tasks\":{}}"] {
            let parsed: serde_json::Value = serde_json::from_str(payload).ok().unwrap_or_default();
            let ok = parsed.is_object()
                && parsed
                    .get("tasks")
                    .and_then(|v| v.as_array())
                    .map(|items| items.iter().all(|item| item.is_object()))
                    .unwrap_or(false);
            assert!(!ok, "应拒绝: {}", payload);
        }
    }
}
