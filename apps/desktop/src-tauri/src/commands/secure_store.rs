use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

static SECRETS: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();

fn store() -> &'static Mutex<HashMap<String, String>> {
    SECRETS.get_or_init(|| Mutex::new(HashMap::new()))
}

#[tauri::command]
pub fn store_secret(key: String, value: String) -> Result<(), String> {
    let mut map = store().lock().map_err(|_| "密钥存储锁定失败".to_string())?;
    map.insert(key, value);
    Ok(())
}

#[tauri::command]
pub fn load_secret(key: String) -> Result<Option<String>, String> {
    let map = store().lock().map_err(|_| "密钥存储锁定失败".to_string())?;
    Ok(map.get(&key).cloned())
}
