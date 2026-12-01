use serde_json::{json, Value};

#[tauri::command]
pub fn run_asr(audio_path: String) -> Result<Value, String> {
    let name = audio_path
        .rsplit(|c| c == '/' || c == '\\')
        .next()
        .unwrap_or("录音");
    Ok(json!({
        "engine": "local-whisper-sidecar",
        "status": "queued",
        "segments": [
            { "speaker": "说话人 1", "text": format!("{} 的本地转写占位结果", name) }
        ]
    }))
}
