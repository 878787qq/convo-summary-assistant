use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::UNIX_EPOCH;

/// 读取单个 UTF-8 文本文件（历史能力，保持原样）。
#[tauri::command]
pub fn read_text_file(path: String) -> Result<String, String> {
    fs::read_to_string(&path).map_err(|error| format!("读取文件失败: {}", error))
}

const MAX_TEXT_BYTES: u64 = 20 * 1024 * 1024;
// 本次更新：媒体分两类返回。小文件内嵌 dataUrl（图片/表情走 IndexedDB），
// 大文件（常见为视频）只返回本机路径，按需交给系统程序打开，绝不整批 base64 进内存。
const MAX_INLINE_MEDIA_FILE_BYTES: u64 = 32 * 1024 * 1024;
const MAX_INLINE_MEDIA_TOTAL_BYTES: u64 = 64 * 1024 * 1024;
const MAX_MEDIA_FILE_BYTES: u64 = 1024 * 1024 * 1024;
const MAX_MEDIA_FILES: usize = 400;
const MAX_EXPORT_DIRECTORIES: usize = 60;
const MAX_BACKUP_FILES: usize = 20;
const BACKUP_PREFIX: &str = "convo-summary-backup-";
const BACKUP_MAX_BYTES: u64 = 20 * 1024 * 1024;

const BASE64_TABLE: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn base64_encode(data: &[u8]) -> String {
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = chunk.get(1).copied().unwrap_or(0) as u32;
        let b2 = chunk.get(2).copied().unwrap_or(0) as u32;
        let value = (b0 << 16) | (b1 << 8) | b2;
        out.push(BASE64_TABLE[((value >> 18) & 63) as usize] as char);
        out.push(BASE64_TABLE[((value >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 {
            BASE64_TABLE[((value >> 6) & 63) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            BASE64_TABLE[(value & 63) as usize] as char
        } else {
            '='
        });
    }
    out
}

fn mime_for(extension: &str) -> Option<&'static str> {
    match extension.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        "tif" | "tiff" => Some("image/tiff"),
        "svg" => Some("image/svg+xml"),
        "wxgf" => Some("application/octet-stream"),
        "mp4" | "m4v" | "mov" => Some("video/mp4"),
        "avi" => Some("video/x-msvideo"),
        "mkv" => Some("video/x-matroska"),
        "flv" => Some("video/x-flv"),
        "webm" => Some("video/webm"),
        "wmv" => Some("video/x-ms-wmv"),
        "mpeg" | "mpg" | "ts" | "3gp" => Some("video/mpeg"),
        "m4a" => Some("audio/mp4"),
        "mp3" => Some("audio/mpeg"),
        "wav" => Some("audio/wav"),
        "amr" => Some("audio/amr"),
        "silk" => Some("audio/silk"),
        "ogg" => Some("audio/ogg"),
        "opus" => Some("audio/ogg"),
        "flac" => Some("audio/flac"),
        "aac" => Some("audio/aac"),
        "pdf" => Some("application/pdf"),
        "txt" | "csv" | "md" | "log" => Some("text/plain"),
        "json" => Some("application/json"),
        "xml" | "html" | "htm" => Some("text/plain"),
        "doc" => Some("application/msword"),
        "docx" => Some("application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
        "xls" => Some("application/vnd.ms-excel"),
        "xlsx" => Some("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
        "ppt" => Some("application/vnd.ms-powerpoint"),
        "pptx" => Some("application/vnd.openxmlformats-officedocument.presentationml.presentation"),
        "odt" => Some("application/vnd.oasis.opendocument.text"),
        "ods" => Some("application/vnd.oasis.opendocument.spreadsheet"),
        "odp" => Some("application/vnd.oasis.opendocument.presentation"),
        "rtf" => Some("application/rtf"),
        "epub" => Some("application/epub+zip"),
        "zip" | "rar" | "7z" | "gz" | "tgz" | "bz2" | "tar" => Some("application/zip"),
        "apk" | "jar" => Some("application/zip"),
        _ => None,
    }
}

/// 小程序格式的兜底：只接受纯字母数字的短扩展名，拒绝可执行/脚本类型，
/// 其余一律按二进制附件处理，保证视频、压缩包、文档等不再被静默丢弃。
fn media_mime(extension: &str) -> Option<String> {
    let lower = extension.to_ascii_lowercase();
    if let Some(mime) = mime_for(&lower) {
        return Some(mime.to_string());
    }
    if lower.is_empty()
        || lower.len() > 12
        || !lower.bytes().all(|byte| byte.is_ascii_alphanumeric())
    {
        return None;
    }
    const BLOCKED: &[&str] = &[
        "exe", "dll", "sys", "scr", "lnk", "bat", "cmd", "ps1", "vbs", "vbe", "js", "jse",
        "hta", "msi", "msp", "reg", "com", "cpl", "pif", "gadget"
    ];
    if BLOCKED.contains(&lower.as_str()) {
        return None;
    }
    Some("application/octet-stream".to_string())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BundleMediaFile {
    pub name: String,
    pub mime: String,
    pub size: u64,
    /// media/xxx 或 files/xxx：导入后据此在导出目录下重新定位文件。
    pub relative_path: String,
    /// 小文件的 base64 内容；大文件为空，改用 localPath 指向本机文件。
    pub data_url: String,
    /// 大于 32 MiB 的媒体（通常是视频）只返回路径，按需用系统程序打开。
    pub local_path: Option<String>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportBundle {
    pub text: String,
    pub file_name: String,
    pub directory: String,
    pub media: Vec<BundleMediaFile>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportDirectoryInfo {
    pub name: String,
    pub path: String,
    pub text_file: String,
    pub media_count: usize,
    pub modified: u64,
}

/// 应用自己产生导出目录的位置。系统「文档」可能被重定向到别的盘，WebView2
/// 会把记住的上次目录解析到那个盘，导致原生文件对话框报「位置不可用」。
/// 工作台因此改为由这里枚举真实存在的目录，不依赖系统文件对话框。
fn export_root_candidates() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Ok((root, _)) = super::wechat_export::output_location() {
        roots.push(root);
    }
    if let Some(home) = std::env::var_os("USERPROFILE") {
        roots.push(PathBuf::from(&home).join("Documents").join("WeChat Exports"));
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        roots.push(
            PathBuf::from(local)
                .join("Convo Insight")
                .join("wechat-export")
                .join("WeChat Exports"),
        );
    }
    roots.sort();
    roots.dedup();
    roots
}

/// 只统计 media/ 一层的白名单普通文件，不读内容、不递归、不跟随符号链接。
fn count_media_files(media_dir: &Path) -> usize {
    let root = match fs::canonicalize(media_dir) {
        Ok(value) if value.is_dir() => value,
        _ => return 0,
    };
    let entries = match fs::read_dir(&root) {
        Ok(value) => value,
        Err(_) => return 0,
    };
    let mut count = 0;
    for entry in entries.flatten() {
        if count >= MAX_MEDIA_FILES {
            break;
        }
        let file_type = match entry.file_type() {
            Ok(value) => value,
            Err(_) => continue,
        };
        if !file_type.is_file() || file_type.is_symlink() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        let extension = Path::new(&name)
            .extension()
            .map(|value| value.to_string_lossy().into_owned())
            .unwrap_or_default();
        if media_mime(&extension).is_none() {
            continue;
        }
        count += 1;
    }
    count
}

/// 会话目录里的附件总数：media/（图片视频语音）+ files/（docx/pdf/xlsx 等文档）。
/// 新版把文档单独放 files/，旧目录只有 media/，所以两边都数，避免显示「0 个附件」。
fn count_attachment_files(session_dir: &Path) -> usize {
    count_media_files(&session_dir.join("media")) + count_media_files(&session_dir.join("files"))
}

/// canonicalize 在 Windows 上会返回 \\?\ 前缀；界面里展示成普通盘符路径。
fn display_path(path: &Path) -> String {
    let value = path.to_string_lossy().into_owned();
    if let Some(rest) = value.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{}", rest)
    } else if let Some(rest) = value.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        value
    }
}

/// 只列导出根目录的一层：正文文件名 + media/ 计数 + 修改时间，不读正文内容。
fn collect_export_directories(root: &Path) -> Vec<ExportDirectoryInfo> {
    let canonical_root = match fs::canonicalize(root) {
        Ok(value) if value.is_dir() => value,
        _ => return Vec::new(),
    };
    let entries = match fs::read_dir(&canonical_root) {
        Ok(value) => value,
        Err(_) => return Vec::new(),
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let file_type = match entry.file_type() {
            Ok(value) => value,
            Err(_) => continue,
        };
        if !file_type.is_dir() || file_type.is_symlink() {
            continue;
        }
        let path = match fs::canonicalize(entry.path()) {
            Ok(value) => value,
            Err(_) => continue,
        };
        if path == canonical_root || !path.starts_with(&canonical_root) {
            continue;
        }
        let text_file = match pick_text_file(&path) {
            Ok(value) => value
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default(),
            Err(_) => continue,
        };
        let modified = fs::metadata(&path)
            .and_then(|meta| meta.modified())
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|duration| duration.as_secs())
            .unwrap_or(0);
        out.push(ExportDirectoryInfo {
            name: entry.file_name().to_string_lossy().into_owned(),
            path: display_path(&path),
            text_file,
            media_count: count_attachment_files(&path),
            modified,
        });
    }
    out
}

/// 列出本机已有的微信导出会话目录，供工作台直接选取（不弹系统文件对话框）。
#[tauri::command]
pub fn list_export_directories() -> Result<Vec<ExportDirectoryInfo>, String> {
    let mut out: Vec<ExportDirectoryInfo> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for root in export_root_candidates() {
        for info in collect_export_directories(&root) {
            if out.len() >= MAX_EXPORT_DIRECTORIES {
                break;
            }
            if seen.insert(info.path.to_lowercase()) {
                out.push(info);
            }
        }
    }
    out.sort_by(|a, b| b.modified.cmp(&a.modified).then_with(|| a.name.cmp(&b.name)));
    Ok(out)
}

/// 系统「文档」被重定向到别的盘时，资源管理器给出的路径可能带错盘符。
/// 只在原路径不可用时把盘符换成 USERPROFILE 所在盘再试一次，目录结构不变。
fn redirect_drive_candidate(cleaned: &str, home: &str) -> Option<String> {
    if cleaned.as_bytes().get(1) != Some(&b':') || home.as_bytes().get(1) != Some(&b':') {
        return None;
    }
    if home[..2].eq_ignore_ascii_case(&cleaned[..2]) {
        return None;
    }
    Some(format!("{}{}", &home[..2], &cleaned[2..]))
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupFileInfo {
    pub name: String,
    pub path: String,
    pub size: u64,
    pub modified: u64,
}

/// 只在本机常见下载位置找应用自己命名的 JSON 备份，不读内容、不递归。
fn backup_root_candidates() -> Vec<PathBuf> {
    let Some(home) = std::env::var_os("USERPROFILE") else {
        return Vec::new();
    };
    let home = PathBuf::from(home);
    vec![
        home.join("Downloads"),
        home.join("Documents"),
        home.join("Desktop"),
    ]
}

fn collect_backup_files(root: &Path) -> Vec<BackupFileInfo> {
    let canonical = match fs::canonicalize(root) {
        Ok(value) if value.is_dir() => value,
        _ => return Vec::new(),
    };
    let entries = match fs::read_dir(&canonical) {
        Ok(value) => value,
        Err(_) => return Vec::new(),
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let file_type = match entry.file_type() {
            Ok(value) => value,
            Err(_) => continue,
        };
        if !file_type.is_file() || file_type.is_symlink() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        let lower = name.to_lowercase();
        if !lower.starts_with(BACKUP_PREFIX) || !lower.ends_with(".json") {
            continue;
        }
        let path = entry.path();
        let meta = match fs::metadata(&path) {
            Ok(value) => value,
            Err(_) => continue,
        };
        if meta.len() > BACKUP_MAX_BYTES {
            continue;
        }
        let modified = meta
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|duration| duration.as_secs())
            .unwrap_or(0);
        out.push(BackupFileInfo {
            name,
            path: display_path(&path),
            size: meta.len(),
            modified,
        });
    }
    out
}

/// 列出本机备份文件，供「选择备份文件」使用，同样不弹系统文件对话框。
#[tauri::command]
pub fn list_backup_files() -> Result<Vec<BackupFileInfo>, String> {
    let mut out = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for root in backup_root_candidates() {
        for info in collect_backup_files(&root) {
            if out.len() >= MAX_BACKUP_FILES {
                break;
            }
            if seen.insert(info.path.to_lowercase()) {
                out.push(info);
            }
        }
    }
    out.sort_by(|a, b| b.modified.cmp(&a.modified));
    Ok(out)
}

/// 按用户明确给出的路径读取备份 JSON；限制大小与扩展名，不读任意大文件。
#[tauri::command]
pub fn read_backup_file(path: String) -> Result<String, String> {
    let cleaned = path.trim().replace('/', "\\");
    let resolved = fs::canonicalize(&cleaned)
        .map_err(|_| "备份文件不存在或无法访问；请从上方列表选择，或粘贴正确路径。".to_string())?;
    let meta = fs::metadata(&resolved).map_err(|_| "无法读取备份文件信息".to_string())?;
    if !meta.is_file() || meta.len() > BACKUP_MAX_BYTES {
        return Err("备份文件无效或超过 20 MB 上限".to_string());
    }
    let extension = resolved
        .extension()
        .map(|value| value.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    if extension != "json" {
        return Err("请选择 .json 备份文件".to_string());
    }
    fs::read_to_string(&resolved).map_err(|_| "备份文件不是 UTF-8 文本".to_string())
}

fn resolve_export_directory(raw: &str) -> Result<PathBuf, String> {
    let cleaned = raw
        .trim()
        .trim_matches('"')
        .trim_matches('\'')
        .replace('/', "\\");
    if cleaned.is_empty() {
        return Err("请先填写导出目录路径".to_string());
    }
    if let Ok(path) = fs::canonicalize(&cleaned) {
        if path.is_dir() {
            return Ok(path);
        }
        // 用户可能复制的是文件地址；取所在目录，仍只在本机读取该目录。
        if path.is_file() {
            if let Some(parent) = path.parent() {
                return Ok(parent.to_path_buf());
            }
        }
    }
    if let Some(home) = std::env::var_os("USERPROFILE") {
        let home = home.to_string_lossy().into_owned();
        if let Some(candidate) = redirect_drive_candidate(&cleaned, &home) {
            if let Ok(path) = fs::canonicalize(&candidate) {
                if path.is_dir() {
                    return Ok(path);
                }
            }
        }
    }
    Err("导出目录不存在或无法访问；请从「选择导出目录」列表里选取，或粘贴正确路径。".to_string())
}

fn text_candidate_score(name: &str) -> Option<u8> {
    let lower = name.to_lowercase();
    if lower == "聊天记录.json" {
        return Some(0);
    }
    if lower == "聊天记录.txt" {
        return Some(1);
    }
    if lower.contains("验证报告") || lower.starts_with("backup") {
        return None;
    }
    if lower.ends_with(".json") {
        return Some(2);
    }
    if lower.ends_with(".txt") || lower.ends_with(".md") {
        return Some(3);
    }
    None
}

fn pick_text_file(dir: &Path) -> Result<PathBuf, String> {
    let entries = fs::read_dir(dir).map_err(|_| "无法列出导出目录".to_string())?;
    let mut candidates: Vec<(u8, String, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if let Some(score) = text_candidate_score(&name) {
            candidates.push((score, name, path));
        }
    }
    candidates.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    candidates
        .into_iter()
        .next()
        .map(|(_, _, path)| path)
        .ok_or_else(|| "目录中没有找到聊天记录.json / .txt".to_string())
}

/// 一次性读取「微信本机导出」的会话目录：正文 + media/ 下已通过校验的附件。
///
/// 严格限制：只读取用户明确给出的目录及其 media/ 一层子目录；不递归、不跟随
/// 目录外的符号链接；扩展名白名单；文件数 / 单文件 / 总量三重上限。
/// 返回内容只进入前端本机媒体库，不写日志、不联网、不上传。
/// 读一个附件子目录（media/ 或 files/）里的普通文件。
/// prefix 写进 relativePath，导入后据此在导出目录下重新定位；符号链接必须仍在该子目录内。
fn collect_bundle_attachments(
    dir: &Path,
    prefix: &str,
    inline_total: &mut u64,
    media: &mut Vec<BundleMediaFile>,
) {
    let root = match fs::canonicalize(dir) {
        Ok(value) if value.is_dir() => value,
        _ => return,
    };
    let entries = match fs::read_dir(&root) {
        Ok(value) => value,
        Err(_) => return,
    };
    for entry in entries.flatten() {
        if media.len() >= MAX_MEDIA_FILES {
            break;
        }
        let path = entry.path();
        let file_type = match entry.file_type() {
            Ok(value) => value,
            Err(_) => continue,
        };
        if !file_type.is_file() {
            continue;
        }
        // 符号链接可能指向账号目录之外；解析后必须仍在子目录内。
        let resolved = match fs::canonicalize(&path) {
            Ok(value) => value,
            Err(_) => continue,
        };
        if !resolved.starts_with(&root) {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        let extension = Path::new(&name)
            .extension()
            .map(|value| value.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        let mime = match media_mime(&extension) {
            Some(value) => value,
            None => continue,
        };
        let size = match fs::metadata(&resolved) {
            Ok(value) => value.len(),
            Err(_) => continue,
        };
        if size > MAX_MEDIA_FILE_BYTES {
            continue;
        }
        // 大文件（视频/压缩包）只读元数据，不读字节；界面显示卡片并可直接打开。
        if size > MAX_INLINE_MEDIA_FILE_BYTES
            || inline_total.saturating_add(size) > MAX_INLINE_MEDIA_TOTAL_BYTES
        {
            media.push(BundleMediaFile {
                relative_path: format!("{}/{}", prefix, name),
                name,
                mime,
                size,
                data_url: String::new(),
                local_path: Some(display_path(&resolved)),
            });
            continue;
        }
        let bytes = match fs::read(&resolved) {
            Ok(value) => value,
            Err(_) => continue,
        };
        *inline_total = inline_total.saturating_add(size);
        media.push(BundleMediaFile {
            relative_path: format!("{}/{}", prefix, name),
            name,
            mime: mime.clone(),
            size,
            data_url: format!("data:{};base64,{}", mime, base64_encode(&bytes)),
            local_path: Some(display_path(&resolved)),
        });
    }
}

#[tauri::command]
pub fn read_export_bundle(directory: String) -> Result<ExportBundle, String> {
    // 系统「文档」重定向到别的盘时，用户从资源管理器复制的路径可能带错盘符；
    // resolve_export_directory 会做一次同结构、不同盘符的容错，并接受文件地址。
    let root = resolve_export_directory(&directory)?;
    if !root.is_dir() {
        return Err("指定路径不是目录".to_string());
    }

    let text_path = pick_text_file(&root)?;
    let text_len = fs::metadata(&text_path)
        .map_err(|_| "无法读取正文文件信息".to_string())?
        .len();
    if text_len > MAX_TEXT_BYTES {
        return Err("正文文件超过 20 MB 上限".to_string());
    }
    let text_bytes = fs::read(&text_path).map_err(|_| "正文文件读取失败".to_string())?;
    let text = String::from_utf8(text_bytes).map_err(|_| "正文不是 UTF-8 文本".to_string())?;
    let file_name = text_path
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_else(|| "聊天记录.json".to_string());

    let mut media: Vec<BundleMediaFile> = Vec::new();
    let mut inline_total: u64 = 0;
    // 新版导出把文档类附件放 files/，媒体放 media/；两边都读，旧目录只有 media/ 也兼容。
    collect_bundle_attachments(&root.join("media"), "media", &mut inline_total, &mut media);
    collect_bundle_attachments(&root.join("files"), "files", &mut inline_total, &mut media);

    Ok(ExportBundle {
        text,
        file_name,
        // 返回实际解析到的目录，避免界面显示一个并不存在的重定向路径。
        directory: display_path(&root),
        media,
    })
}

/// 用系统程序打开本机导出目录或媒体文件。
///
/// 只接受本机已存在的绝对路径；目录直接打开，文件用资源管理器默认关联程序打开。
/// 参数以独立 argv 传递（不经过 shell），不记录路径到日志，不联网。
#[tauri::command]
pub fn open_local_path(path: String) -> Result<String, String> {
    let trimmed = path.trim().trim_matches('"').trim_matches('\'');
    if trimmed.is_empty() {
        return Err("请先选择导出目录".to_string());
    }
    let candidate = PathBuf::from(trimmed);
    if !candidate.is_absolute() {
        return Err("只支持打开本机绝对路径".to_string());
    }
    let resolved = fs::canonicalize(&candidate)
        .map_err(|_| "路径不存在或无法访问，可能已被移动或删除".to_string())?;
    if !resolved.is_dir() && !resolved.is_file() {
        return Err("路径既不是文件也不是目录".to_string());
    }
    // explorer.exe 传目录会打开资源管理器，传文件会用系统关联程序（播放器/阅读器）打开。
    let target = resolved;
    open_path_with_system(target.as_path())?;
    Ok(display_path(&target))
}

/// 用资源管理器 / 系统默认程序打开一个已存在的路径。
fn open_path_with_system(target: &Path) -> Result<(), String> {
    let opener = if cfg!(windows) { "explorer.exe" } else { "xdg-open" };
    spawn_quiet({
        let mut command = Command::new(opener);
        command.arg(display_path(target));
        command
    })
    .map_err(|error| format!("无法打开本机目录: {}", error))
}

/// 用系统默认浏览器打开 http/https 链接。
///
/// 只放行 http(s)：前端能传什么完全由前端决定，若不过滤就等于给了一个
/// 「任意协议启动器」，`file://`、`ms-settings:` 之类都能被唤起。
#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err("只支持打开 http/https 链接".to_string());
    }

    #[cfg(windows)]
    {
        let operation = wide("open");
        let target = wide(trimmed);
        // ShellExecuteW 的历史约定：返回值 > 32 才算成功。
        let result = unsafe {
            ShellExecuteW(
                0,
                operation.as_ptr(),
                target.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1,
            )
        };
        if result <= 32 {
            return Err(format!("系统未能打开浏览器（错误码 {}）", result));
        }
        Ok(())
    }

    #[cfg(not(windows))]
    {
        spawn_visible({
            let mut command = Command::new("xdg-open");
            command.arg(trimmed);
            command
        })
        .map_err(|error| format!("无法打开浏览器: {}", error))
    }
}

/// 目标是否位于某个导出根目录内（大小写与分隔符不敏感）。
fn within_export_root(target: &Path, roots: &[PathBuf]) -> bool {
    let target = target.to_string_lossy().to_lowercase().replace('/', "\\");
    roots.iter().any(|root| {
        let root = root.to_string_lossy().to_lowercase().replace('/', "\\");
        let root = root.trim_end_matches('\\').to_string();
        target == root || target.starts_with(&format!("{}\\", root))
    })
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenExportPathResult {
    pub requested: String,
    pub opened: String,
    pub fallback: bool,
    pub message: String,
}

/// 打开某次导出的目录。目录被删/移走（例如用 agent 删除过）时不再直接失败：
/// 退到仍在的上级目录（最多到导出根目录），并如实说明发生了什么。
/// 只允许导出根目录及其子目录，避免被拼出任意路径去打开。
#[tauri::command]
pub fn open_export_directory(path: String) -> Result<OpenExportPathResult, String> {
    let trimmed = path.trim().trim_matches('"').trim_matches('\'');
    if trimmed.is_empty() {
        return Err("请先选择导出目录".to_string());
    }
    let candidate = PathBuf::from(trimmed);
    if !candidate.is_absolute() {
        return Err("只支持打开本机绝对路径".to_string());
    }
    let roots = export_root_candidates();
    if !within_export_root(&candidate, &roots) {
        return Err("只能打开微信导出目录下的文件夹".to_string());
    }

    if candidate.is_dir() {
        let resolved = fs::canonicalize(&candidate)
            .map_err(|_| "路径不存在或无法访问，可能已被移动或删除".to_string())?;
        open_path_with_system(&resolved)?;
        return Ok(OpenExportPathResult {
            requested: trimmed.to_string(),
            opened: display_path(&resolved),
            fallback: false,
            message: String::new(),
        });
    }

    // 文件夹已经不在了：向上找第一个仍然存在的目录，最多到导出根目录。
    let mut cursor = candidate.parent();
    while let Some(dir) = cursor {
        if within_export_root(dir, &roots) && dir.is_dir() {
            let resolved = fs::canonicalize(dir)
                .map_err(|_| "上级目录也无法访问".to_string())?;
            open_path_with_system(&resolved)?;
            return Ok(OpenExportPathResult {
                requested: trimmed.to_string(),
                opened: display_path(&resolved),
                fallback: true,
                message: format!(
                    "该次导出的文件夹已经不存在（可能已被删除或移走），已改为打开上级目录：{}",
                    display_path(&resolved)
                ),
            });
        }
        cursor = dir.parent();
    }
    Err("导出目录不存在，也没有可打开的上级目录".to_string())
}

/// GUI 程序启动子进程时不闪出控制台黑窗，也不经过 shell。
fn spawn_quiet(mut command: Command) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW：reg.exe / rundll32.exe 这类控制台子进程不弹窗。
        command.creation_flags(0x0800_0000);
    }
    command.spawn().map(|_| ())
}

/// 启动必须可见窗口的程序（系统「打开方式」对话框、资源管理器、播放器）。
/// 这里不能复用 spawn_quiet：CREATE_NO_WINDOW 会把系统对话框一起藏掉，
/// 用户会看到「点了没反应」，正是之前 windows_choose 弹不出来的原因。
fn spawn_visible(mut command: Command) -> std::io::Result<()> {
    command.spawn().map(|_| ())
}

/// 生成 explorer「选中文件」所需的两个独立参数：("/select,", 路径)。
///
/// 关键教训：绝不能把 `/select,"<path>"` 拼成单个参数传给 Command。
/// Windows 下 Rust 会给含空格的参数再加一层引号，最终命令行变成
/// `"/select,\"C:\...\WeChat Exports\a.mp4\""`，explorer 不认识这个开关，
/// 便退回默认的「文档」目录（常被重定向到 D 盘）。
/// 必须让 /select, 与路径各自成为一个参数，Rust 只给路径加引号，
/// 命令行才是 explorer 期望的 `/select, "C:\...\a.mp4"`。
fn explorer_select_arguments(path: &str) -> (&'static str, String) {
    ("/select,", path.trim_matches('"').to_string())
}

#[cfg(windows)]
#[link(name = "shell32")]
extern "system" {
    fn ShellExecuteW(
        hwnd: isize,
        operation: *const u16,
        file: *const u16,
        parameters: *const u16,
        directory: *const u16,
        show_cmd: i32,
    ) -> isize;
    /// Windows 官方「打开方式」对话框入口。与 ShellExecute("openas") 不同，
    /// 它不依赖扩展名的默认关联，关联的 ProgId 指向已卸载程序时也能弹出。
    fn SHOpenWithDialog(hwnd: isize, info: *const OpenAsInfo) -> i32;
}

/// SHOpenWithDialog 的参数结构（OPENASINFO）。
#[cfg(windows)]
#[repr(C)]
struct OpenAsInfo {
    pcsz_file: *const u16,
    pcsz_class: *const u16,
    dw_flags: u32,
}

// SHOpenWithDialog 的 OPENASINFO 标志位。
#[cfg(windows)]
const OAIF_ALLOW_REGISTRATION: u32 = 0x0000_0001;
#[cfg(windows)]
const OAIF_EXEC: u32 = 0x0000_0004;
#[cfg(windows)]
const OAIF_HIDE_REGISTRATION: u32 = 0x0000_0020;

#[cfg(windows)]
fn wide(value: &str) -> Vec<u16> {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStrExt;
    OsString::from(value)
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

/// Windows 原生「你要如何打开这个文件？」对话框。
///
/// 首选 SHOpenWithDialog：这是 Windows 专门显示「打开方式」的官方 API，
/// 直接弹出系统选择界面，且**不依赖扩展名的默认关联**。实测本机
/// ShellExecute("openas") 恒返回 31、rundll32 OpenAs_RunDLL 秒退不弹窗，
/// 都是因为 .mp4 默认关联指向已卸载/失效程序（UserChoice 指向的 ProgId 无打开命令）。
/// SHOpenWithDialog 绕开关联，因此在这种情况下依然能弹出对话框。
///
/// 它是模态调用：会阻塞当前线程直到用户选完或关闭对话框。Tauri 命令在独立
/// 线程池执行，不会卡住界面主线程，所以可以直接调用。
/// 返回 `Ok(true)` 表示对话框正常走完；`Ok(false)` 表示用户点了取消/关闭对话框，
/// 这属于正常操作，不能当成启动失败去报错。
#[cfg(windows)]
fn shell_open_as(path: &str) -> Result<bool, String> {
    let file = wide(path);
    let info = OpenAsInfo {
        pcsz_file: file.as_ptr(),
        pcsz_class: std::ptr::null(),
        // 允许用户在对话框里勾选「始终使用此应用」注册默认程序；同时隐藏注册相关提示，
        // 让用户专注于「选哪个程序打开」。
        // OAIF_EXEC：用户选完程序后立即用它打开文件，而不仅是设置关联。
        dw_flags: OAIF_ALLOW_REGISTRATION | OAIF_EXEC | OAIF_HIDE_REGISTRATION,
    };
    // HRESULT: >=0 成功（S_OK=0, S_FALSE=1）；负数失败。
    let hr = unsafe { SHOpenWithDialog(0, &info) };
    if hr >= 0 {
        return Ok(true);
    }
    // HRESULT_FROM_WIN32(ERROR_CANCELLED) = 0x800704C7：
    // 用户关掉了系统「打开方式」对话框（点空白处、按 Esc 或点关闭）。
    // 以前这里会继续走 ShellExecute 兜底，最终把 0x800704c7 当成错误弹给用户。
    if hr as u32 == 0x8007_04C7 {
        return Ok(false);
    }

    // 兜底：ShellExecuteW 的 openas 动词（关联健康时能弹）。
    let operation = wide("openas");
    let result = unsafe {
        ShellExecuteW(
            0,
            operation.as_ptr(),
            file.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            5, // SW_SHOW
        )
    };
    if result as usize > 32 {
        return Ok(true);
    }

    Err(format!(
        "系统「打开方式」对话框启动失败（代码 {:#x}）。\
         可改用上方的「用 VLC 打开」或「打开所在文件夹」；\
         这两项不依赖系统关联，始终可用。",
        hr as u32
    ))
}

#[cfg(not(windows))]
fn shell_open_as(_path: &str) -> Result<bool, String> {
    Err("该操作仅在 Windows 上可用".to_string())
}

// ---------------------------------------------------------------------------
// 「选择打开方式」
//
// Windows 的文件关联可能指向早已卸载的程序（例如 .mp4 关联到不存在的
// UniConverter VCPlayer.exe），此时 explorer.exe <file> 只会弹「找不到应用程序」。
// 因此这里主动探测本机真实存在的播放器，让用户显式选择用哪个程序打开，
// 而不是把成败交给一个可能已失效的系统默认关联。
// ---------------------------------------------------------------------------

#[derive(serde::Serialize, Clone, Debug, PartialEq, Eq)]
pub struct OpenWithApp {
    pub id: String,
    pub name: String,
    pub path: String,
    pub hint: String,
}

struct PlayerSpec {
    id: &'static str,
    name: &'static str,
    hint: &'static str,
    /// 相对于 Program Files / LOCALAPPDATA / 盘符根目录的常见安装位置。
    relative: &'static [&'static str],
}

static PLAYER_SPECS: &[PlayerSpec] = &[
    PlayerSpec {
        id: "vlc",
        name: "VLC 媒体播放器",
        hint: "支持 H.265/HEVC 等几乎所有格式，推荐",
        relative: &[
            "VideoLAN/VLC/vlc.exe",
            "VLC/vlc.exe",
            "Program Files/VideoLAN/VLC/vlc.exe",
        ],
    },
    PlayerSpec {
        id: "wmplayer",
        name: "Windows Media Player",
        hint: "Windows 自带，部分 H.265 视频需要额外解码器",
        relative: &["Windows Media Player/wmplayer.exe"],
    },
    PlayerSpec {
        id: "potplayer",
        name: "PotPlayer",
        hint: "常见于国内影音环境，支持 HEVC",
        relative: &[
            "DAUM/PotPlayer/PotPlayerMini64.exe",
            "DAUM/PotPlayer/PotPlayerMini.exe",
            "PotPlayer/PotPlayerMini64.exe",
            "PotPlayer/PotPlayerMini.exe",
            "Program Files/DAUM/PotPlayer/PotPlayerMini64.exe",
            "Program Files/DAUM/PotPlayer/PotPlayerMini.exe",
        ],
    },
    PlayerSpec {
        id: "mpc-hc",
        name: "MPC-HC",
        hint: "轻量本地播放器",
        relative: &["MPC-HC/mpc-hc64.exe", "MPC-HC/mpc-hc.exe"],
    },
    PlayerSpec {
        id: "qqplayer",
        name: "腾讯视频 / QQ 影音",
        hint: "若本机安装可用",
        relative: &["Tencent/QQPlayer/QQPlayer.exe", "QQPlayer/QQPlayer.exe"],
    },
    // 新增候选：常见于本地视频场景，装在非系统盘根目录时也能由盘符扫描发现。
    PlayerSpec {
        id: "mpv",
        name: "mpv",
        hint: "轻量开源播放器，支持 HEVC",
        relative: &["mpv/mpv.exe", "Program Files/mpv/mpv.exe"],
    },
    PlayerSpec {
        id: "mpc-be",
        name: "MPC-BE",
        hint: "MPC-HC 的继任者，支持 HEVC",
        relative: &[
            "MPC-BE/mpc-be64.exe",
            "MPC-BE/mpc-be.exe",
            "Program Files/MPC-BE/mpc-be64.exe",
        ],
    },
];

// 探测本机播放器用到的 Windows API。手写 FFI 而不是引新 crate：
// 这两组 API 都在系统 DLL 里，调用点只有这里，没必要为它们增加依赖。
#[cfg(windows)]
#[link(name = "advapi32")]
extern "system" {
    fn RegOpenKeyExW(
        key: isize,
        sub_key: *const u16,
        options: u32,
        desired: u32,
        result: *mut isize,
    ) -> i32;
    fn RegQueryValueExW(
        key: isize,
        value_name: *const u16,
        reserved: *mut u32,
        value_type: *mut u32,
        data: *mut u8,
        data_size: *mut u32,
    ) -> i32;
    fn RegCloseKey(key: isize) -> i32;
}

#[cfg(windows)]
#[link(name = "shlwapi")]
extern "system" {
    fn AssocQueryStringW(
        flags: u32,
        kind: u32,
        assoc: *const u16,
        extra: *const u16,
        out: *mut u16,
        size: *mut u32,
    ) -> i32;
}

#[cfg(windows)]
const HKEY_CURRENT_USER: isize = 0x8000_0001u32 as isize;
#[cfg(windows)]
const HKEY_LOCAL_MACHINE: isize = 0x8000_0002u32 as isize;
#[cfg(windows)]
const KEY_READ: u32 = 0x0002_0019;
#[cfg(windows)]
const ASSOCSTR_EXECUTABLE: u32 = 2;

/// 注册表和文件关联里常出现 `%ProgramFiles%` 这类变量，先展开再判存在。
fn expand_common_env(value: &str) -> String {
    let mut out = value.to_string();
    for key in [
        "ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA", "SystemRoot", "USERPROFILE",
    ] {
        if let Ok(found) = std::env::var(key) {
            out = out
                .replace(&format!("%{key}%"), &found)
                .replace(&format!("%{}%", key.to_ascii_lowercase()), &found);
        }
    }
    out
}

/// 从「"C:\path\vlc.exe" "%1"」这种命令行里取程序本体，丢掉参数与引号。
fn command_exe_token(raw: &str) -> Option<String> {
    // AssocQueryStringW / 注册表返回的是 UTF-16 字符串，转出来末尾会带 \0；
    // 不去掉会让 Path::is_file() 把真实存在的播放器误判成不存在。
    let text = raw.trim_matches(|value: char| value.is_whitespace() || value == '\0');
    if text.is_empty() {
        return None;
    }
    let token = if text.starts_with('"') {
        text[1..].split('"').next().unwrap_or("")
    } else {
        text.split_whitespace().next().unwrap_or("")
    };
    let token = token.trim_matches('"').trim();
    if token.is_empty() {
        None
    } else {
        Some(token.to_string())
    }
}

fn parse_command_exe(raw: &str) -> Option<PathBuf> {
    let path = PathBuf::from(command_exe_token(&expand_common_env(raw))?);
    // 商店应用（电影和电视等）的 exe 不能直接用 Command 启动，会静默失败；
    // 这类关联交给「让 Windows 选择其他应用」兜底，别在列表里放点了没反应的项。
    if path.to_string_lossy().to_ascii_lowercase().contains(r"\windowsapps\") {
        return None;
    }
    if path.is_absolute() && path.is_file() {
        Some(path)
    } else {
        None
    }
}

/// 查 App Paths 注册表：装在任意目录（例如 D:\Apps\VLC\vlc.exe）的播放器靠它发现。
#[cfg(windows)]
fn registry_player_paths(spec: &PlayerSpec) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let names: Vec<String> = spec
        .relative
        .iter()
        .filter_map(|relative| Path::new(relative).file_name()?.to_str())
        .map(str::to_string)
        .collect();
    for name in names {
        for (hive, sub_key) in [
            (
                HKEY_CURRENT_USER,
                format!(r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{name}"),
            ),
            (
                HKEY_LOCAL_MACHINE,
                format!(r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{name}"),
            ),
            (
                HKEY_LOCAL_MACHINE,
                format!(r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths\{name}"),
            ),
        ] {
            let sub_key = wide(&sub_key);
            let mut handle: isize = 0;
            if unsafe { RegOpenKeyExW(hive, sub_key.as_ptr(), 0, KEY_READ, &mut handle) } != 0 {
                continue;
            }
            // 值为 REG_SZ / REG_EXPAND_SZ，先问长度再读，避免缓冲区越界。
            let mut bytes: u32 = 0;
            unsafe {
                RegQueryValueExW(
                    handle,
                    std::ptr::null(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    &mut bytes,
                );
            }
            if bytes > 0 && bytes < 8192 {
                let mut buffer = vec![0u16; bytes as usize / 2 + 4];
                let mut length = (buffer.len() * 2) as u32;
                let ok = unsafe {
                    RegQueryValueExW(
                        handle,
                        std::ptr::null(),
                        std::ptr::null_mut(),
                        std::ptr::null_mut(),
                        buffer.as_mut_ptr() as *mut u8,
                        &mut length,
                    )
                };
                if ok == 0 {
                    let raw = String::from_utf16_lossy(&buffer[..length as usize / 2]);
                    if let Some(path) = parse_command_exe(&raw) {
                        out.push(path);
                    }
                }
            }
            unsafe {
                RegCloseKey(handle);
            }
        }
    }
    out
}

#[cfg(not(windows))]
fn registry_player_paths(_spec: &PlayerSpec) -> Vec<PathBuf> {
    Vec::new()
}

fn player_candidates(spec: &PlayerSpec) -> Vec<PathBuf> {
    // 注册表路径优先：它指向用户真正安装的位置，比猜目录更准。
    let mut out = registry_player_paths(spec);
    let roots: Vec<PathBuf> = [
        std::env::var_os("ProgramFiles"),
        std::env::var_os("ProgramFiles(x86)"),
        std::env::var_os("LOCALAPPDATA"),
    ]
    .into_iter()
    .flatten()
    .map(PathBuf::from)
    .collect();
    for root in &roots {
        for relative in spec.relative {
            out.push(root.join(relative));
        }
    }
    // 播放器常被装在非系统盘根目录（例如 F:\VLC\vlc.exe），补一次盘符扫描。
    #[cfg(windows)]
    for drive in b'C'..=b'Z' {
        let root = PathBuf::from(format!("{}:\\", drive as char));
        if !root.is_dir() {
            continue;
        }
        for relative in spec.relative {
            out.push(root.join(relative));
        }
    }
    out
}

/// 读 .mp4 在 Windows 里设置的默认打开程序。关联失效时会返回空，
/// 此时按原来的候选顺序展示，不会把「默认程序」这一项硬塞给用户。
#[cfg(windows)]
fn system_default_player() -> Option<PathBuf> {
    let assoc = wide(".mp4");
    let mut size: u32 = 0;
    let hr = unsafe {
        AssocQueryStringW(
            0,
            ASSOCSTR_EXECUTABLE,
            assoc.as_ptr(),
            std::ptr::null(),
            std::ptr::null_mut(),
            &mut size,
        )
    };
    if hr < 0 || size == 0 || size > 4096 {
        return None;
    }
    let mut buffer = vec![0u16; size as usize + 8];
    let mut length = buffer.len() as u32;
    let hr = unsafe {
        AssocQueryStringW(
            0,
            ASSOCSTR_EXECUTABLE,
            assoc.as_ptr(),
            std::ptr::null(),
            buffer.as_mut_ptr(),
            &mut length,
        )
    };
    if hr < 0 {
        return None;
    }
    parse_command_exe(&String::from_utf16_lossy(&buffer[..length as usize]))
}

#[cfg(not(windows))]
fn system_default_player() -> Option<PathBuf> {
    None
}

/// 默认程序是不是这份 spec 描述的程序：按 exe 文件名比对（忽略大小写）。
fn spec_matches_path(spec: &PlayerSpec, path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|value| value.to_str()) else {
        return false;
    };
    spec.relative.iter().any(|relative| {
        Path::new(relative)
            .file_name()
            .and_then(|value| value.to_str())
            .is_some_and(|candidate| candidate.eq_ignore_ascii_case(name))
    })
}

/// 系统默认的那一个额外标注，排在列表第一；其它 spec 的文案原样保留。
fn player_hint(spec: &PlayerSpec, is_default: bool) -> String {
    if is_default {
        format!("系统默认 · {}", spec.hint.trim_end_matches("，推荐"))
    } else {
        spec.hint.to_string()
    }
}

/// 探测结果缓存：打开一次对话框会扫注册表 + 各盘符，没必要每次都重扫。
/// 30 秒足够短，用户刚装完播放器稍等片刻即可出现。
static PLAYER_CACHE: std::sync::Mutex<Option<(std::time::Instant, Vec<OpenWithApp>)>> =
    std::sync::Mutex::new(None);
const PLAYER_CACHE_TTL: std::time::Duration = std::time::Duration::from_secs(30);

fn detect_open_with_apps() -> Vec<OpenWithApp> {
    let default = system_default_player().filter(|path| path.is_file());
    let mut result: Vec<OpenWithApp> = Vec::new();
    for spec in PLAYER_SPECS {
        let Some(found) = player_candidates(spec).into_iter().find(|path| path.is_file()) else {
            continue;
        };
        let is_default = default.as_ref().is_some_and(|path| spec_matches_path(spec, path));
        let app = OpenWithApp {
            id: spec.id.to_string(),
            name: spec.name.to_string(),
            path: display_path(&found),
            hint: player_hint(spec, is_default),
        };
        // 默认程序排第一（前端把第一项高亮成推荐），其余按声明顺序。
        if is_default {
            result.insert(0, app);
        } else {
            result.push(app);
        }
    }
    // 默认程序不在已知清单里时，也列出它本身，不然「系统默认」这件事对不上。
    if let Some(path) = default {
        if !PLAYER_SPECS.iter().any(|spec| spec_matches_path(spec, &path)) {
            let name = path
                .file_stem()
                .and_then(|value| value.to_str())
                .unwrap_or("播放器");
            result.insert(
                0,
                OpenWithApp {
                    id: "system_default_player".to_string(),
                    name: format!("系统默认播放器（{name}）"),
                    path: display_path(&path),
                    hint: "Windows 为视频设置的默认程序 · 若关联已失效请改用 VLC 或让 Windows 选择".to_string(),
                },
            );
        }
    }
    result
}

/// 列出本机真实存在的可用播放器；只返回路径，界面不暴露可任意指定的程序。
#[tauri::command]
pub fn list_open_with_apps() -> Vec<OpenWithApp> {
    if !cfg!(windows) {
        return Vec::new();
    }
    if let Ok(cache) = PLAYER_CACHE.lock() {
        if let Some((at, apps)) = cache.as_ref() {
            if at.elapsed() < PLAYER_CACHE_TTL {
                return apps.clone();
            }
        }
    }
    let apps = detect_open_with_apps();
    if let Ok(mut cache) = PLAYER_CACHE.lock() {
        *cache = Some((std::time::Instant::now(), apps.clone()));
    }
    apps
}

/// 按当前导出根目录重新定位媒体文件。
///
/// 背景：附件的 localPath 是「导入那一刻」的绝对路径。之后用户可能：
///   1) 把「文档」从 C 盘重定向到 D 盘，路径前缀整体变化；
///   2) 重新导出，会话目录名带新时间戳，旧路径下的文件已不存在。
/// 若直接照旧路径打开，资源管理器会退回到一个毫不相关的目录，
/// 系统「打开方式」对话框也会因文件不存在而报「无关联程序」（代码 31）。
///
/// 策略：先试原始路径；失效时用当前导出根目录 + 附件相对路径（media/xxx）
/// 逐级查找同名文件。只在根目录一层子目录内查找、不跟随越界符号链接。
/// 收集可用于重新定位媒体的导出根目录候选。
///
/// 前端传来的 output_root 优先；之后追加 export_root_candidates() 的内置默认位置
/// （USERPROFILE/Documents/WeChat Exports 等）作为兜底。
/// 关键：用户从没在「输出根目录」框里手填过时，偏好里没有该字段，前端会传空；
/// 若只依赖前端传参，重新定位将永远失败（reveal 退回文档目录、打开方式报代码 31）。
fn media_search_roots(output_root: Option<&str>) -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Some(raw) = output_root {
        if let Ok(path) = resolve_export_directory(raw) {
            if !roots.contains(&path) {
                roots.push(path);
            }
        }
    }
    for path in export_root_candidates() {
        // 系统「文档」可能被重定向到别的盘；统一 canonicalize 后再比较，
        // 否则同一目录的两种写法会被当成两个根，兜底匹配也会失效。
        let path = fs::canonicalize(&path).unwrap_or(path);
        if !roots.contains(&path) {
            roots.push(path);
        }
    }
    roots
}

fn locate_media_file(
    raw_path: &str,
    output_root: Option<&str>,
    relative_path: Option<&str>,
) -> Result<PathBuf, String> {
    let trimmed = raw_path.trim().trim_matches('"').trim_matches('\'');

    // 1. 原始路径仍有效：直接用，最快且最准确。
    if let Ok(path) = fs::canonicalize(trimmed) {
        if path.is_file() {
            return Ok(path);
        }
    }

    // 2. 从相对路径或原始路径里取出文件名，作为在导出根目录下查找的锚点。
    let file_name = relative_path
        .and_then(|value| Path::new(value).file_name())
        .or_else(|| Path::new(trimmed).file_name())
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_default();
    if file_name.is_empty() || file_name == "." || file_name == ".." || file_name.contains(['/', '\\']) {
        return Err("媒体文件名无效，无法重新定位；请重新导入该会话".to_string());
    }

    let roots = media_search_roots(output_root);
    if roots.is_empty() {
        return Err(format!(
            "原文件已不存在（{}），且没有可用的导出根目录；请在「微信本机导出」里确认输出位置后重新导入",
            trimmed
        ));
    }

    // 3. 先按相对路径直接拼：root/<会话目录>/media/xxx。
    //    会话目录名带时间戳每次都变，所以在根目录的一层子目录里找。
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(rel) = relative_path {
        let rel = rel.trim().replace('/', "\\");
        if !rel.is_empty() && !rel.contains("..") {
            candidates.push(PathBuf::from(&rel));
        }
    }
    candidates.push(PathBuf::from(&file_name));
    candidates.push(Path::new("media").join(&file_name));

    // 逐个候选根目录查找；原路径失效时前端可能没传 output_root，
    // 内置的 USERPROFILE 默认目录此时就是关键兜底。
    for root in &roots {
        if let Ok(entries) = fs::read_dir(root) {
            for entry in entries.flatten() {
                let dir = entry.path();
                if !dir.is_dir() {
                    continue;
                }
                for candidate in &candidates {
                    let target = dir.join(candidate);
                    if !target.is_file() {
                        continue;
                    }
                    if let Ok(resolved) = fs::canonicalize(&target) {
                        // 必须仍在导出根目录内，防止符号链接指到目录外。
                        if resolved.starts_with(root) && resolved.is_file() {
                            return Ok(resolved);
                        }
                    }
                }
            }
        }
    }

    let roots_display = roots
        .iter()
        .map(|p| display_path(p))
        .collect::<Vec<_>>()
        .join(" / ");
    Err(format!(
        "原文件已不存在（{}），且在这些导出目录下未找到同名文件（{}）；请确认输出位置后重新导入",
        trimmed,
        roots_display
    ))
}

/// 打开文件的结果。`cancelled` 单独标出来：用户在系统「打开方式」里点了取消，
/// 不是失败，前端据此保持安静，不弹红色错误条。
#[derive(serde::Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OpenFileResult {
    pub path: String,
    pub cancelled: bool,
    pub message: String,
}

/// 用指定方式打开本机文件。app_id 只接受内置枚举或探测到的播放器 id，
/// 绝不接受前端传来的任意可执行文件路径，避免变成任意程序启动器。
///
/// output_root / relative_path 用于在旧 localPath 失效时重新定位真实文件：
/// 用户改过导出目录或重新导出后，导入时记录的路径可能已不存在。
#[tauri::command]
pub fn open_file_with(
    path: String,
    app_id: String,
    output_root: Option<String>,
    relative_path: Option<String>,
) -> Result<OpenFileResult, String> {
    let id = app_id.trim();

    // 「打开所在文件夹」即使文件找不到，也要打开用户配置的导出根目录，
    // 让路径可控；其余操作必须定位到真实文件。
    let reveal_fallback = if id == "reveal" {
        media_search_roots(output_root.as_deref()).into_iter().next()
    } else {
        None
    };

    let resolved = match locate_media_file(&path, output_root.as_deref(), relative_path.as_deref()) {
        Ok(value) => value,
        Err(error) => match reveal_fallback {
            Some(root) => {
                let mut command = Command::new("explorer.exe");
                command.arg(display_path(&root));
                spawn_visible(command)
                    .map_err(|cause| format!("无法打开导出目录: {}", cause))?;
                return Ok(OpenFileResult {
                    path: display_path(&root),
                    cancelled: false,
                    message: String::new(),
                });
            }
            None => return Err(error),
        },
    };
    let display = display_path(&resolved);

    match id {
        // 系统原生「你要如何打开这个文件？」界面，可选任意已安装应用。
        "windows_choose" => {
            let shown = shell_open_as(&display)
                .map_err(|error| format!("无法打开系统选择界面: {}", error))?;
            return Ok(OpenFileResult {
                path: display,
                cancelled: !shown,
                message: if shown {
                    String::new()
                } else {
                    "已取消系统「打开方式」，没有启动任何程序。".to_string()
                },
            });
        }
        // 打开所在文件夹并选中该文件，用户可自行右键「打开方式」。
        "reveal" => {
            let opener = if cfg!(windows) { "explorer.exe" } else { "xdg-open" };
            let mut command = Command::new(opener);
            if cfg!(windows) {
                // /select, 与路径必须是两个独立参数，否则 explorer 收不到 /select 开关。
                let (switch, target) = explorer_select_arguments(&display);
                command.arg(switch).arg(&target);
            } else {
                command.arg(resolved.parent().unwrap_or(Path::new(".")));
            }
            spawn_visible(command).map_err(|error| format!("无法打开所在文件夹: {}", error))?;
        }
        // 保留系统默认关联行为，供用户明确选择（已知失效时界面会提示风险）。
        "system_default" => {
            let opener = if cfg!(windows) { "explorer.exe" } else { "xdg-open" };
            let mut command = Command::new(opener);
            command.arg(&display);
            spawn_visible(command).map_err(|error| format!("无法调用系统默认程序: {}", error))?;
        }
        player_id => {
            let app = list_open_with_apps()
                .into_iter()
                .find(|item| item.id == player_id)
                .ok_or_else(|| "未找到该播放程序，请重新选择".to_string())?;
            let mut command = Command::new(&app.path);
            command.arg(&display);
            spawn_visible(command).map_err(|error| format!("启动 {} 失败: {}", app.name, error))?;
        }
    }
    Ok(OpenFileResult {
        path: display,
        cancelled: false,
        message: String::new(),
    })
}

#[derive(serde::Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TrashExportResult {
    pub path: String,
    pub moved: bool,
    pub already_missing: bool,
    pub message: String,
}

/// 拒绝删除导出根目录或其上级目录：它们内部可能还有别的会话。
fn is_export_root_or_ancestor(path: &Path) -> bool {
    export_root_candidates().into_iter().any(|root| {
        fs::canonicalize(root)
            .map(|root| path == root || root.starts_with(path))
            .unwrap_or(false)
    })
}

fn is_forbidden_system_location(path: &Path) -> bool {
    let mut forbidden: Vec<PathBuf> = Vec::new();
    if let Some(home) = std::env::var_os("USERPROFILE") {
        let home = PathBuf::from(home);
        forbidden.extend([
            home.clone(),
            home.join("Documents"),
            home.join("Desktop"),
            home.join("Downloads"),
        ]);
    }
    for key in ["SystemRoot", "ProgramFiles", "ProgramFiles(x86)", "ProgramData"] {
        if let Some(value) = std::env::var_os(key) {
            forbidden.push(PathBuf::from(value));
        }
    }
    forbidden.into_iter().any(|candidate| {
        fs::canonicalize(candidate)
            .map(|candidate| path == candidate)
            .unwrap_or(false)
    })
}

/// 只允许删除「确实像微信导出会话」的目录：必须直接含聊天记录.json/.txt，
/// 且不能是导出根目录、用户主目录或系统目录。避免前端传入错误路径时误删。
fn validate_trash_target(raw: &str) -> Result<PathBuf, String> {
    let path = resolve_export_directory(raw)?;
    if path.parent().is_none() {
        return Err("拒绝删除磁盘根目录。".to_string());
    }
    if is_export_root_or_ancestor(&path) {
        return Err("拒绝删除导出根目录或其上级目录；请具体到某一个会话文件夹。".to_string());
    }
    if is_forbidden_system_location(&path) {
        return Err("目标目录是用户主目录或系统目录，已拒绝删除。".to_string());
    }
    if pick_text_file(&path).is_err() {
        return Err("目标目录里没有聊天记录.json / .txt，已拒绝删除。".to_string());
    }
    Ok(path)
}

#[cfg(windows)]
fn send_to_recycle_bin(path: &Path) -> Result<(), String> {
    #[repr(C)]
    struct ShFileOpStructW {
        hwnd: *mut std::ffi::c_void,
        w_func: u32,
        p_from: *const u16,
        p_to: *const u16,
        f_flags: u16,
        f_any_operations_aborted: i32,
        h_name_mappings: *mut std::ffi::c_void,
        lpsz_progress_title: *const u16,
    }

    #[link(name = "shell32")]
    extern "system" {
        fn SHFileOperationW(operation: *mut ShFileOpStructW) -> i32;
    }

    const FO_DELETE: u32 = 0x0003;
    const FOF_SILENT: u16 = 0x0004;
    const FOF_NOCONFIRMATION: u16 = 0x0010;
    const FOF_ALLOWUNDO: u16 = 0x0040;
    const FOF_NOERRORUI: u16 = 0x0400;
    // 回收站不可用时不要静默永久删除，让系统弹出“永久删除”警告供用户取消。
    const FOF_WANTNUKEWARNING: u16 = 0x4000;

    // SHFileOperationW 要求 pFrom 是双空字符结尾的路径列表。
    let mut from: Vec<u16> = display_path(path).encode_utf16().collect();
    from.push(0);
    from.push(0);

    let mut operation = ShFileOpStructW {
        hwnd: std::ptr::null_mut(),
        w_func: FO_DELETE,
        p_from: from.as_ptr(),
        p_to: std::ptr::null(),
        f_flags: FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI
            | FOF_WANTNUKEWARNING,
        f_any_operations_aborted: 0,
        h_name_mappings: std::ptr::null_mut(),
        lpsz_progress_title: std::ptr::null(),
    };

    let code = unsafe { SHFileOperationW(&mut operation) };
    if operation.f_any_operations_aborted != 0 {
        return Err("系统取消了移入回收站的操作。".to_string());
    }
    if code != 0 {
        return Err(format!("移入回收站失败（Windows 错误码 {}）。", code));
    }
    if path.exists() {
        return Err("系统没有完成删除，导出目录仍然存在。".to_string());
    }
    Ok(())
}

#[cfg(not(windows))]
fn send_to_recycle_bin(_path: &Path) -> Result<(), String> {
    Err("只有 Windows 桌面端支持把导出目录移入回收站。".to_string())
}

/// 核验某个导出目录里“到底有没有内容”：只读正文文件大小、media/ 附件数，
/// 并按需统计某个名字在正文里出现多少次。删除前用它给出真实依据，
/// 避免只凭目录名就声称“有聊天记录”。
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportDirectoryInspection {
    pub path: String,
    pub exists: bool,
    pub has_chat_log: bool,
    pub text_file: String,
    pub text_bytes: u64,
    pub media_count: usize,
    pub modified: u64,
    pub mentions: usize,
}

/// 正文扫描上限：超过部分不读，避免为了数一个名字把几百 MB 全塞进内存。
const MAX_INSPECT_SCAN_BYTES: u64 = 16 * 1024 * 1024;

fn count_mentions(text_path: &Path, needle: &str) -> usize {
    use std::io::Read;
    let needle = needle.trim().to_lowercase();
    if needle.is_empty() {
        return 0;
    }
    let Ok(file) = fs::File::open(text_path) else {
        return 0;
    };
    let mut buffer = Vec::new();
    if file.take(MAX_INSPECT_SCAN_BYTES).read_to_end(&mut buffer).is_err() {
        return 0;
    }
    let text = String::from_utf8_lossy(&buffer).to_lowercase();
    text.match_indices(&needle).count()
}

#[tauri::command]
pub fn inspect_export_directory(
    path: String,
    needle: Option<String>,
) -> Result<ExportDirectoryInspection, String> {
    let cleaned = path
        .trim()
        .trim_matches('"')
        .trim_matches('\'')
        .replace('/', "\\");
    if cleaned.is_empty() {
        return Err("导出目录路径为空".to_string());
    }
    // 目录已不存在也正常返回，让模型能明确说出“文件夹已经没了”。
    if !Path::new(&cleaned).exists() {
        return Ok(ExportDirectoryInspection {
            path: cleaned,
            exists: false,
            has_chat_log: false,
            text_file: String::new(),
            text_bytes: 0,
            media_count: 0,
            modified: 0,
            mentions: 0,
        });
    }
    let root = resolve_export_directory(&cleaned)?;
    let text_path = pick_text_file(&root).ok();
    let text_file = text_path
        .as_ref()
        .and_then(|value| value.file_name())
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let text_bytes = text_path
        .as_ref()
        .and_then(|value| fs::metadata(value).ok())
        .map(|meta| meta.len())
        .unwrap_or(0);
    let mentions = match (text_path.as_ref(), needle.as_deref()) {
        (Some(value), Some(term)) => count_mentions(value, term),
        _ => 0,
    };
    let modified = fs::metadata(&root)
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_secs())
        .unwrap_or(0);
    Ok(ExportDirectoryInspection {
        path: display_path(&root),
        exists: true,
        has_chat_log: text_path.is_some(),
        text_file,
        text_bytes,
        media_count: count_attachment_files(&root),
        modified,
        mentions,
    })
}

/// 删除会话对应的实际导出目录，统一走回收站，用户可从系统回收站还原。
/// 目录不存在时返回 already_missing，前端仍可清理应用内会话。
#[tauri::command]
pub fn trash_export_directory(path: String) -> Result<TrashExportResult, String> {
    let cleaned = path
        .trim()
        .trim_matches('"')
        .trim_matches('\'')
        .replace('/', "\\");
    if cleaned.is_empty() {
        return Err("导出目录路径为空".to_string());
    }
    if !Path::new(&cleaned).exists() {
        return Ok(TrashExportResult {
            path: cleaned,
            moved: false,
            already_missing: true,
            message: "导出目录已经不存在，无需再删除文件。".to_string(),
        });
    }
    let target = validate_trash_target(&cleaned)?;
    send_to_recycle_bin(&target)?;
    Ok(TrashExportResult {
        path: display_path(&target),
        moved: true,
        already_missing: false,
        message: "导出文件夹已移入系统回收站，可从回收站还原。".to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn export_root_matching_is_case_and_slash_insensitive() {
        let roots = vec![PathBuf::from(r"C:\Users\Administrator\Documents\WeChat Exports")];
        assert!(within_export_root(
            Path::new(r"C:\Users\Administrator\Documents\WeChat Exports\赵欣瑜_20261128_195611_1de77e"),
            &roots
        ));
        assert!(within_export_root(
            Path::new("c:/users/administrator/documents/wechat exports/赵欣瑜_1"),
            &roots
        ));
        // 根目录本身允许打开（回退到根目录时用）。
        assert!(within_export_root(
            Path::new(r"C:\Users\Administrator\Documents\WeChat Exports"),
            &roots
        ));
        assert!(!within_export_root(
            Path::new(r"C:\Users\Administrator\Documents\Other\赵欣瑜_1"),
            &roots
        ));
        // 前缀相同但不是同一目录，不能放行。
        assert!(!within_export_root(
            Path::new(r"C:\Users\Administrator\Documents\WeChat Exports2\a"),
            &roots
        ));
    }

    #[test]
    fn bundle_attachments_scan_media_and_files_directories() {
        let base = std::env::temp_dir().join(format!("convo-bundle-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(base.join("media")).unwrap();
        fs::create_dir_all(base.join("files")).unwrap();
        fs::write(base.join("media").join("0001_a.jpg"), b"\xff\xd8\xffdata").unwrap();
        fs::write(base.join("files").join("0002_b.pdf"), b"%PDF-1.7").unwrap();
        let mut media = Vec::new();
        let mut inline_total = 0u64;
        collect_bundle_attachments(&base.join("media"), "media", &mut inline_total, &mut media);
        collect_bundle_attachments(&base.join("files"), "files", &mut inline_total, &mut media);
        assert_eq!(media.len(), 2);
        assert!(media.iter().any(|file| file.relative_path == "media/0001_a.jpg"));
        assert!(media.iter().any(|file| file.relative_path == "files/0002_b.pdf"));
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn media_mime_covers_video_and_generic_documents() {
        assert_eq!(media_mime("MP4").as_deref(), Some("video/mp4"));
        assert_eq!(media_mime("mkv").as_deref(), Some("video/x-matroska"));
        assert_eq!(media_mime("rar").as_deref(), Some("application/zip"));
        assert_eq!(media_mime("7z").as_deref(), Some("application/zip"));
        assert_eq!(media_mime("odt").as_deref(), Some("application/vnd.oasis.opendocument.text"));
        assert_eq!(media_mime("xyz").as_deref(), Some("application/octet-stream"));
        assert_eq!(media_mime("exe"), None);
        assert_eq!(media_mime(""), None);
    }

    #[test]
    fn base64_matches_known_vectors() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn text_candidates_prefer_the_structured_export() {
        assert_eq!(text_candidate_score("聊天记录.json"), Some(0));
        assert_eq!(text_candidate_score("聊天记录.txt"), Some(1));
        assert_eq!(text_candidate_score("验证报告.json"), None);
        assert_eq!(text_candidate_score("会话备份.json"), Some(2));
        assert_eq!(text_candidate_score("0002_45731f7b4a4f.png"), None);
    }

    #[test]
    fn media_extension_whitelist_rejects_executables() {
        assert_eq!(mime_for("png"), Some("image/png"));
        assert_eq!(mime_for("JPG"), Some("image/jpeg"));
        assert_eq!(mime_for("exe"), None);
        assert_eq!(mime_for("js"), None);
    }

    #[test]
    fn drive_redirect_only_replaces_a_different_drive_letter() {
        assert_eq!(
            redirect_drive_candidate(
                r"d:\Users\Administrator\Documents\WeChat Exports\demo",
                r"C:\Users\Administrator"
            ),
            Some(r"C:\Users\Administrator\Documents\WeChat Exports\demo".to_string())
        );
        assert_eq!(
            redirect_drive_candidate(r"C:\Users\Administrator\demo", r"C:\Users\Administrator"),
            None
        );
        assert_eq!(
            redirect_drive_candidate("relative/demo", r"C:\Users\Administrator"),
            None
        );
    }

    #[test]
    fn directory_listing_and_resolution_use_only_real_export_folders() {
        let stamp = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "convo-export-dir-{}-{}",
            std::process::id(),
            stamp
        ));
        let session = root.join("会话A");
        let media = session.join("media");
        let other = root.join("会话B");
        fs::create_dir_all(&media).unwrap();
        fs::create_dir_all(&other).unwrap();
        fs::write(session.join("聊天记录.json"), "{}").unwrap();
        fs::write(media.join("0001.png"), b"x").unwrap();
        fs::write(media.join("bad.exe"), b"x").unwrap();
        fs::write(other.join("验证报告.json"), "{}").unwrap();

        let found = collect_export_directories(&root);
        assert_eq!(found.len(), 1, "只列出含正文的会话目录");
        assert_eq!(found[0].name, "会话A");
        assert_eq!(found[0].text_file, "聊天记录.json");
        assert_eq!(found[0].media_count, 1, "exe 不在白名单");
        assert!(!found[0].path.contains(r"\\?\"), "路径要能直接展示");

        let expected = fs::canonicalize(&session).unwrap();
        assert_eq!(resolve_export_directory(&display_path(&session)).unwrap(), expected);
        assert_eq!(
            resolve_export_directory(&display_path(&session.join("聊天记录.json"))).unwrap(),
            expected,
            "粘贴文件地址时取所在目录"
        );
        assert!(resolve_export_directory("Z:/definitely/missing/export").is_err());

        let _ = fs::remove_file(media.join("0001.png"));
        let _ = fs::remove_file(media.join("bad.exe"));
        let _ = fs::remove_file(session.join("聊天记录.json"));
        let _ = fs::remove_file(other.join("验证报告.json"));
        let _ = fs::remove_dir(&media);
        let _ = fs::remove_dir(&session);
        let _ = fs::remove_dir(&other);
        let _ = fs::remove_dir(&root);
    }

    #[test]
    fn inspection_reports_real_chat_log_size_media_and_mentions() {
        let stamp = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "convo-inspect-dir-{}-{}",
            std::process::id(),
            stamp
        ));
        let session = root.join("赵欣瑜_20261128_195611_1de77e");
        let media = session.join("media");
        fs::create_dir_all(&media).unwrap();
        fs::write(
            session.join("聊天记录.json"),
            r#"{"chat":"赵欣瑜","messages":[{"sender":"赵欣瑜"},{"sender":"赵欣瑜"}]}"#,
        )
        .unwrap();
        fs::write(media.join("0001.png"), b"x").unwrap();

        let found = inspect_export_directory(
            display_path(&session),
            Some("赵欣瑜".to_string()),
        )
        .unwrap();
        assert!(found.exists && found.has_chat_log);
        assert_eq!(found.text_file, "聊天记录.json");
        assert!(found.text_bytes > 0);
        assert_eq!(found.media_count, 1);
        assert_eq!(found.mentions, 3, "标题 + 两条发送人");

        let missing = inspect_export_directory(
            display_path(&root.join("不存在")),
            Some("赵欣瑜".to_string()),
        )
        .unwrap();
        assert!(!missing.exists && !missing.has_chat_log);

        let _ = fs::remove_file(media.join("0001.png"));
        let _ = fs::remove_file(session.join("聊天记录.json"));
        let _ = fs::remove_dir(&media);
        let _ = fs::remove_dir(&session);
        let _ = fs::remove_dir(&root);
    }

    #[test]
    fn backup_listing_only_accepts_app_named_json() {
        let stamp = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "convo-backup-list-{}-{}",
            std::process::id(),
            stamp
        ));
        fs::create_dir_all(&root).unwrap();
        let backup = root.join("convo-summary-backup-20261123-120000.json");
        let other = root.join("notes.json");
        let wrong_suffix = root.join("convo-summary-backup-20261123.exe");
        fs::write(&backup, "{}").unwrap();
        fs::write(&other, "{}").unwrap();
        fs::write(&wrong_suffix, "x").unwrap();

        let found = collect_backup_files(&root);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].name, backup.file_name().unwrap().to_string_lossy());
        assert_eq!(found[0].size, 2);
        assert!(!found[0].path.contains(r"\\?\"));
        // 按路径读取时只接受存在、大小合规的 .json 文件。
        assert_eq!(
            read_backup_file(backup.to_string_lossy().into_owned()).unwrap(),
            "{}"
        );
        assert!(read_backup_file(wrong_suffix.to_string_lossy().into_owned()).is_err());

        let _ = fs::remove_file(&backup);
        let _ = fs::remove_file(&other);
        let _ = fs::remove_file(&wrong_suffix);
        let _ = fs::remove_dir(&root);
    }

    #[test]
    fn player_candidates_are_absolute_exe_paths_only() {
        // 探测完全基于文件系统：不读注册表、不启动任何外部进程。
        for spec in PLAYER_SPECS {
            for path in player_candidates(spec) {
                assert!(path.is_absolute(), "探测路径必须是绝对路径: {:?}", path);
                assert_eq!(
                    path.extension()
                        .and_then(|value| value.to_str())
                        .map(str::to_ascii_lowercase),
                    Some("exe".to_string())
                );
            }
        }
    }

    #[test]
    fn detects_players_installed_outside_system_drive() {
        // 真机场景：VLC 装在 F 盘根目录、WMP 在 Program Files (x86)。
        let apps = list_open_with_apps();
        if PathBuf::from("F:/VLC/vlc.exe").is_file() {
            assert!(apps.iter().any(|app| app.id == "vlc"), "应探测到 F 盘上的 VLC");
        }
        if PathBuf::from("C:/Program Files (x86)/Windows Media Player/wmplayer.exe").is_file() {
            assert!(apps.iter().any(|app| app.id == "wmplayer"), "应探测到 WMP");
        }
    }

    #[test]
    fn open_with_apps_are_real_files_with_unique_ids() {
        let apps = list_open_with_apps();
        let mut ids = HashSet::new();
        for app in &apps {
            assert!(ids.insert(app.id.clone()), "播放器 id 不应重复");
            assert!(Path::new(&app.path).is_file(), "探测结果必须真实存在: {}", app.path);
            assert!(!app.path.contains(r"\\?\"), "展示路径不应带设备前缀");
            assert!(app.path.to_ascii_lowercase().ends_with(".exe"));
        }
    }

    #[test]
    fn explorer_select_arguments_are_separate_switch_and_path() {
        // /select, 必须是独立开关，路径单独成参；否则 Rust 会把整串包进一层引号，
        // explorer 收不到 /select 而退回默认文档目录。
        let (switch, path) = explorer_select_arguments(r"C:\Program Files\WeChat Exports\a.mp4");
        assert_eq!(switch, "/select,");
        assert_eq!(path, r"C:\Program Files\WeChat Exports\a.mp4");
        assert!(!path.contains('/'), "路径保持原样，由 Command 负责引用");

        // 前端可能传来带引号的路径，不能出现双层引号。
        let (switch, path) = explorer_select_arguments("\"D:/My Videos/a.mp4\"");
        assert_eq!(switch, "/select,");
        assert_eq!(path, "D:/My Videos/a.mp4");
    }

    #[test]
    fn open_file_with_rejects_bad_paths_and_unknown_apps() {
        assert!(open_file_with("relative/video.mp4".to_string(), "vlc".to_string(), None, None).is_err());
        assert!(open_file_with("Z:/definitely/missing/video.mp4".to_string(), "vlc".to_string(), None, None).is_err());
        let temp = std::env::temp_dir().join(format!("convo-openwith-{}.mp4", std::process::id()));
        let _ = fs::write(&temp, b"x");
        let result = open_file_with(display_path(&temp), "not-a-real-player".to_string(), None, None);
        assert!(result.is_err(), "未知 app id 必须拒绝，不能变成任意程序启动器");
        assert!(result.unwrap_err().contains("未找到该播放程序"));
        let _ = fs::remove_file(&temp);
    }

    #[test]
    fn locate_media_file_recovers_from_stale_path_using_export_root() {
        // 模拟真实故障：localPath 指向已不存在的旧导出目录，
        // 但文件仍存在于当前导出根目录的某个会话子目录里。
        let stamp = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("convo-relocate-root-{}", stamp));
        let session = root.join("蓓牡_20261125_002408_aff5b0");
        let media = session.join("media");
        fs::create_dir_all(&media).unwrap();
        let video = media.join("0001_b9e93c42284d.mp4");
        fs::write(&video, b"video").unwrap();

        let stale = r"D:\Users\Administrator\Documents\WeChat Exports\蓓牡\media\0001_b9e93c42284d.mp4";
        let found = locate_media_file(
            stale,
            Some(&display_path(&root)),
            Some(r"media/0001_b9e93c42284d.mp4"),
        );
        assert!(found.is_ok(), "应按导出根目录重新定位到真实文件: {:?}", found.err());
        assert_eq!(found.unwrap(), fs::canonicalize(&video).unwrap());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn locate_media_file_rejects_traversal_and_missing_files() {
        let stamp = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("convo-relocate-negative-{}", stamp));
        fs::create_dir_all(&root).unwrap();

        // 相对路径含 .. 时不能越界查找。
        let bad = locate_media_file(
            r"C:\stale\clip.mp4",
            Some(&display_path(&root)),
            Some(r"..\outside\clip.mp4"),
        );
        assert!(bad.is_err(), "相对路径含 .. 必须拒绝");

        // 找不到同名文件要给出明确提示，而不是静默退回错误目录。
        let missing = locate_media_file(
            r"C:\stale\clip.mp4",
            Some(&display_path(&root)),
            Some(r"media/clip.mp4"),
        );
        assert!(missing.is_err(), "找不到文件必须报错");
        assert!(missing.unwrap_err().contains("未找到同名文件"));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn trash_export_directory_missing_is_idempotent() {
        let path = std::env::temp_dir().join("convo-insight-trash-does-not-exist-9f2c");
        let result = trash_export_directory(path.to_string_lossy().into_owned()).unwrap();
        assert!(result.already_missing);
        assert!(!result.moved);
    }

    #[test]
    fn trash_validation_accepts_only_export_shaped_directories() {
        let root = std::env::temp_dir().join("convo-insight-trash-shape-7c1d");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("聊天记录.txt"), "合成测试内容").unwrap();
        assert!(validate_trash_target(&root.to_string_lossy()).is_ok());

        let empty = std::env::temp_dir().join("convo-insight-trash-empty-7c1d");
        let _ = fs::remove_dir_all(&empty);
        fs::create_dir_all(&empty).unwrap();
        assert!(validate_trash_target(&empty.to_string_lossy()).is_err());

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&empty);
    }

    #[test]
    fn trash_validation_rejects_user_home_and_export_roots() {
        if let Some(home) = std::env::var_os("USERPROFILE") {
            if let Ok(home) = fs::canonicalize(home) {
                assert!(is_forbidden_system_location(&home));
            }
        }
        for root in export_root_candidates() {
            if let Ok(root) = fs::canonicalize(root) {
                assert!(is_export_root_or_ancestor(&root));
            }
        }
    }

    #[test]
    fn command_exe_token_strips_arguments_and_quotes() {
        assert_eq!(
            command_exe_token(r#""C:\Program Files\VideoLAN\VLC\vlc.exe" "%1""#),
            Some(r"C:\Program Files\VideoLAN\VLC\vlc.exe".to_string())
        );
        assert_eq!(
            command_exe_token(r"D:\Apps\mpv\mpv.exe file.mp4"),
            Some(r"D:\Apps\mpv\mpv.exe".to_string())
        );
        assert_eq!(command_exe_token("   "), None);
        // AssocQueryStringW 的返回值在 UTF-16→String 后末尾带 \0，必须剥掉。
        assert_eq!(
            command_exe_token("F:\\VLC\\vlc.exe\0"),
            Some(r"F:\VLC\vlc.exe".to_string())
        );
    }

    #[test]
    fn spec_matches_path_uses_exe_name_case_insensitively() {
        let vlc = PLAYER_SPECS.iter().find(|spec| spec.id == "vlc").unwrap();
        assert!(spec_matches_path(vlc, Path::new(r"C:\Program Files\VideoLAN\VLC\VLC.EXE")));
        assert!(!spec_matches_path(vlc, Path::new(r"C:\Program Files\mpv\mpv.exe")));
        let mpv = PLAYER_SPECS.iter().find(|spec| spec.id == "mpv").unwrap();
        assert!(spec_matches_path(mpv, Path::new(r"D:\Apps\mpv\mpv.exe")));
    }

    #[test]
    fn default_player_hint_marks_system_default_without_duplicate_recommendation() {
        let vlc = PLAYER_SPECS.iter().find(|spec| spec.id == "vlc").unwrap();
        let hint = player_hint(vlc, true);
        assert!(hint.starts_with("系统默认 · "));
        assert!(!hint.contains("推荐"));
        assert!(player_hint(vlc, false).contains("推荐"));
    }

    #[test]
    fn player_specs_cover_new_candidates() {
        let ids: Vec<&str> = PLAYER_SPECS.iter().map(|spec| spec.id).collect();
        assert!(ids.contains(&"mpv"));
        assert!(ids.contains(&"mpc-be"));
        let pot = PLAYER_SPECS.iter().find(|spec| spec.id == "potplayer").unwrap();
        assert!(pot.relative.iter().any(|path| path.contains("PotPlayerMini64.exe")));
        assert!(pot.relative.iter().any(|path| path.contains("PotPlayerMini.exe")));
    }

    #[test]
    fn media_search_roots_includes_userprofile_fallback() {
        // 前端没传 output_root（用户从未手填偏好）时，内置兜底必须给出
        // USERPROFILE/Documents/WeChat Exports，否则重新定位无从下手。
        let candidates = media_search_roots(None);
        let home = std::env::var_os("USERPROFILE").map(PathBuf::from);
        if let Some(home) = home {
            let expected = home.join("Documents").join("WeChat Exports");
            if let Ok(canonical) = fs::canonicalize(&expected) {
                assert!(
                    candidates.contains(&canonical),
                    "候选根目录必须包含 USERPROFILE 下的默认导出目录: {:?}",
                    candidates
                );
            }
        }
    }
}
