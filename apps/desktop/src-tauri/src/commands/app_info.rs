use std::path::PathBuf;

/// 判断当前运行的是「安装版」还是「便携版」。
///
/// NSIS 默认把软件装到 `%LOCALAPPDATA%\Convo Insight`；便携版是解压在任意目录直接跑 exe。
/// 这个区别只在一个地方影响用户：自动更新下载的是安装包，会把软件装到系统默认位置，
/// 而**不会替换**解压目录里那个 exe。界面要据此换一句说明，
/// 否则便携版用户更新完会发现「原来那个 exe 还是老的」，以为更新失败。
#[tauri::command]
pub fn app_install_kind() -> String {
    let Ok(exe) = std::env::current_exe() else {
        return "unknown".to_string();
    };
    let Some(dir) = exe.parent() else {
        return "unknown".to_string();
    };

    for key in ["LOCALAPPDATA", "PROGRAMFILES", "PROGRAMFILES(X86)"] {
        let Ok(root) = std::env::var(key) else {
            continue;
        };
        if root.trim().is_empty() {
            continue;
        }
        if dir.starts_with(PathBuf::from(root)) {
            return "installed".to_string();
        }
    }

    "portable".to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    /// 只验证路径前缀判断本身：把 exe 目录拼在 root 下面应当算「已安装」。
    fn under(root: &str, exe_dir: &str) -> bool {
        Path::new(exe_dir).starts_with(PathBuf::from(root))
    }

    #[test]
    fn local_appdata_counts_as_installed() {
        let root = r"C:\Users\me\AppData\Local";
        assert!(under(root, r"C:\Users\me\AppData\Local\Convo Insight"));
    }

    #[test]
    fn other_drive_counts_as_portable() {
        let root = r"C:\Users\me\AppData\Local";
        assert!(!under(root, r"F:\Convo Insight"));
    }

    /// 前缀必须是完整路径段，`Local2` 不能因为字面量前缀相同而被误判。
    #[test]
    fn sibling_with_similar_prefix_is_not_installed() {
        let root = r"C:\Users\me\AppData\Local";
        assert!(!under(root, r"C:\Users\me\AppData\Local2\Convo Insight"));
    }

    /// 结果只可能是三个固定值之一，界面按字符串分支，不能出现意外取值。
    #[test]
    fn kind_is_one_of_known_values() {
        let kind = app_install_kind();
        assert!(
            kind == "installed" || kind == "portable" || kind == "unknown",
            "unexpected kind: {}",
            kind
        );
    }
}
