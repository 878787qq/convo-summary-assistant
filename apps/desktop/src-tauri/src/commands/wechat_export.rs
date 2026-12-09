//! 本机微信 4.x 聊天记录导出适配层（Tauri 2 / Rust，仅 Windows）。
//!
//! 职责边界：
//! - 首启动把随包的 `core/` 复制到 `%LOCALAPPDATA%/Convo Insight/wechat-export/skill/`；
//! - 在同目录用随包 Python 建立独立 venv，并用随包离线 wheel 安装依赖（永不联网）；
//! - UI 只传参数，由本模块以隐藏窗口的子进程运行 `export_wechat.py`；
//! - 解析退出码 0/1/2 与 `@@EVENT@@` 事件，stdout 必须是纯 JSON；
//! - 互斥锁保证同一时间只有一个导出任务，取消时 kill 子进程并清理半写 `.tmp` 目录。
//!
//! 安全边界：不读取微信数据库、不接触密钥、不发起任何网络请求、不写遥测；
//! 日志只记录时间、事件类别、会话 ID、条数与输出路径，绝不记录聊天正文。

use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, State};

const APP_FOLDER: &str = "Convo Insight";
const RESOURCE_FOLDER: &str = "wechat-export";
const EVENT_PREFIX: &str = "@@EVENT@@";
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const RUNTIME_ASSERT: &str =
    "import sys,sqlite3;assert sys.version_info>=(3,11) and hasattr(sqlite3.Connection,'deserialize')";

/// 随包 ffmpeg 的绝对路径，由 paths() 设置。
/// skill 目录不再复制这份 100MB 二进制；所有 Python 子进程通过
/// CONVO_FFMPEG_PATH 环境变量拿到它。
static BUNDLED_FFMPEG: OnceLock<PathBuf> = OnceLock::new();

// ---------------------------------------------------------------------------
// 全局状态：互斥锁 + 取消标记 + 当前输出目录
// ---------------------------------------------------------------------------

#[derive(Default)]
struct ExportLock {
    active: Mutex<Option<Arc<Mutex<Child>>>>,
    cancelled: AtomicBool,
    output_root: Mutex<Option<PathBuf>>,
}

#[derive(Default)]
pub struct WeChatExportState {
    inner: Arc<ExportLock>,
}

#[derive(Clone)]
struct Paths {
    base: PathBuf,
    skill: PathBuf,
    venv_python: PathBuf,
    wheels: PathBuf,
    resources: PathBuf,
    output_root: PathBuf,
    output_root_note: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvironmentInfo {
    pub skill_dir: String,
    pub venv_python: String,
    pub wheels_dir: String,
    pub output_root: String,
    pub output_root_note: String,
    pub ready: bool,
    pub runtime_ok: bool,
    pub python_source: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    /// `--list-chats` 返回的 username（会话 ID），不是显示名。
    pub chats: Vec<String>,
    pub minutes: Option<i64>,
    pub start: Option<String>,
    pub end: Option<String>,
    #[serde(default)]
    pub all_history: bool,
    pub output_root: Option<String>,
    pub db_dir: Option<String>,
    /// 媒体导出默认关闭；必须由界面上的专用授权勾选后才传 true。
    #[serde(default)]
    pub include_media: bool,
    /// 任一媒体提取失败即整体失败，避免产出看似完整的结果。
    #[serde(default)]
    pub strict_media: bool,
    /// 逗号分隔的白名单类型；None 表示全部。
    pub media_kinds: Option<String>,
    /// 0.3.0 全量会话发现：每次重新枚举本机消息表，新群自动纳入。
    #[serde(default)]
    pub all_chats: bool,
    /// 0.3.0 增量断点：从上次导出的水位继续，首次只取最近 60 分钟。
    #[serde(default)]
    pub resume: bool,
    /// 断点回退窗口（分钟），默认 180，防止迟到消息被漏掉。
    pub overlap_minutes: Option<i64>,
    /// 断点文件路径；None 表示使用输出根目录下的默认状态文件。
    pub state_file: Option<String>,
    /// 正文关键词补盲（逗号分隔）；命中会话自动纳入导出。
    pub message_keyword: Option<String>,
}

struct RawOutcome {
    code: i32,
    stdout: String,
    stderr: String,
}

// ---------------------------------------------------------------------------
// 只读日志：时间 / 类别 / 会话 ID / 条数 / 输出路径，绝不含正文
// ---------------------------------------------------------------------------

fn audit(kind: &str, chat_ids: &[String], count: Option<u64>, output_root: Option<&Path>) {
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let ids = chat_ids.join(",");
    let n = count.map(|v| v.to_string()).unwrap_or_else(|| "-".into());
    let root = output_root
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|| "-".into());
    eprintln!(
        "[wechat-export] ts={} kind={} chat_ids={} count={} output_root={}",
        ts, kind, ids, n, root
    );
}

// ---------------------------------------------------------------------------
// 路径与进程创建
// ---------------------------------------------------------------------------

fn base_dir() -> Result<PathBuf, String> {
    let local =
        std::env::var_os("LOCALAPPDATA").ok_or_else(|| "ENV_LOCALAPPDATA_MISSING".to_string())?;
    Ok(PathBuf::from(local).join(APP_FOLDER).join("wechat-export"))
}

fn cloud_roots() -> Vec<PathBuf> {
    ["ONEDRIVE", "ONEDRIVECOMMERCIAL", "OneDriveConsumer"]
        .iter()
        .filter_map(|key| std::env::var_os(key))
        .map(PathBuf::from)
        .collect()
}

/// 默认 Documents/WeChat Exports；若 Documents 被 OneDrive 接管则退到本机非同步目录。
pub(super) fn output_location() -> Result<(PathBuf, String), String> {
    let home =
        std::env::var_os("USERPROFILE").ok_or_else(|| "ENV_USERPROFILE_MISSING".to_string())?;
    let documents = PathBuf::from(&home)
        .join("Documents")
        .join("WeChat Exports");
    let roots = cloud_roots();
    let redirected = roots
        .iter()
        .find(|root| documents.starts_with(root) || root.join("Documents").is_dir());
    if let Some(root) = redirected {
        let fallback = base_dir()?.join("WeChat Exports");
        return Ok((
            fallback,
            format!(
                "检测到 Documents 可能已同步到 OneDrive（{}），已改用本机非云同步目录。",
                root.display()
            ),
        ));
    }
    Ok((
        documents,
        "默认保存到 Documents/WeChat Exports（本机目录）。".into(),
    ))
}

/// 兼容开发态与打包态的资源目录布局；也可通过环境变量显式指定（仅开发用）。
fn resource_root(app: &AppHandle) -> Result<PathBuf, String> {
    let resource_dir = app
        .path()
        .resource_dir()
        .map_err(|error| format!("RESOURCE_DIR_FAILED: {}", error))?;
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(overridden) = std::env::var("CONVO_WECHAT_EXPORT_BUNDLE") {
        candidates.push(PathBuf::from(overridden));
    }
    candidates.push(resource_dir.join(RESOURCE_FOLDER));
    candidates.push(resource_dir.join("resources").join(RESOURCE_FOLDER));
    if let Ok(mut current) = std::env::current_dir() {
        for _ in 0..6 {
            candidates.push(current.join("resources").join(RESOURCE_FOLDER));
            candidates.push(
                current
                    .join("apps")
                    .join("desktop")
                    .join("src-tauri")
                    .join("resources")
                    .join(RESOURCE_FOLDER),
            );
            if !current.pop() {
                break;
            }
        }
    }
    for candidate in &candidates {
        if candidate
            .join("core")
            .join("scripts")
            .join("export_wechat.py")
            .is_file()
        {
            return Ok(candidate.clone());
        }
    }
    Err("BUNDLE_RESOURCE_DIR_MISSING: 未找到随包 wechat-export/core 资源".into())
}

fn paths(app: &AppHandle) -> Result<Paths, String> {
    let base = base_dir()?;
    let resources = resource_root(app)?;
    let (output_root, output_root_note) = output_location()?;
    // 记录随包 ffmpeg 位置；脚本复制到 skill 时会跳过 bin/ffmpeg.exe，
    // 由环境变量把子进程指向安装目录里唯一的那一份。
    let _ = BUNDLED_FFMPEG.set(resources.join("core").join("bin").join("ffmpeg.exe"));
    Ok(Paths {
        skill: base.join("skill"),
        venv_python: base.join("venv").join("Scripts").join("python.exe"),
        wheels: base.join("wheels"),
        output_root,
        output_root_note,
        resources,
        base,
    })
}

/// 调 `where.exe` 查可执行文件位置，返回标准输出。
///
/// `where.exe` 是控制台程序：GUI 主进程直接 `output()` 启动它，Windows 会为它
/// 新建一个控制台窗口（黑框一闪）。必须带 CREATE_NO_WINDOW。
#[cfg(windows)]
fn where_listing(name: &str) -> Option<String> {
    use std::os::windows::process::CommandExt;
    let mut command = Command::new("where");
    command
        .arg(name)
        .stdin(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW);
    let output = command.output().ok()?;
    if !output.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// 所有子进程统一：不弹控制台窗口、UTF-8、禁止写字节码、禁止用户 site、禁止 pip 联网。
fn new_command(program: &Path) -> Command {
    let mut command = Command::new(program);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUTF8", "1")
        .env("PYTHONNOUSERSITE", "1")
        .env("PYTHONDONTWRITEBYTECODE", "1")
        .env("PIP_NO_INDEX", "1")
        .env("PIP_DISABLE_PIP_VERSION_CHECK", "1");
    if let Some(ffmpeg) = BUNDLED_FFMPEG.get() {
        command.env("CONVO_FFMPEG_PATH", ffmpeg);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

fn run_capture(program: &Path, args: &[String]) -> Result<std::process::Output, String> {
    let mut command = new_command(program);
    command.args(args);
    command
        .output()
        .map_err(|error| format!("SPAWN_FAILED: {:?}", error.kind()))
}

fn runtime_ok(python: &Path) -> bool {
    let args = vec!["-B".into(), "-c".into(), RUNTIME_ASSERT.into()];
    run_capture(python, &args)
        .map(|out| out.status.success())
        .unwrap_or(false)
}

fn deps_ok(python: &Path) -> bool {
    let args = vec!["-B".into(), "-c".into(), "import Crypto,zstandard".into()];
    run_capture(python, &args)
        .map(|out| out.status.success())
        .unwrap_or(false)
}

// ---------------------------------------------------------------------------
// 安装：复制 core / 离线 wheel、创建 venv、离线安装
// ---------------------------------------------------------------------------

fn fingerprint(dir: &Path) -> u64 {
    fn walk(dir: &Path, hash: &mut u64) {
        let mut entries: Vec<_> = match fs::read_dir(dir) {
            Ok(reader) => reader.filter_map(Result::ok).collect(),
            Err(_) => return,
        };
        entries.sort_by_key(|entry| entry.file_name());
        for entry in entries {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name == "__pycache__" || name == ".pytest_cache" || name.ends_with(".pyc") {
                continue;
            }
            for byte in name.as_bytes() {
                *hash = (*hash ^ u64::from(*byte)).wrapping_mul(1_099_511_628_211);
            }
            let path = entry.path();
            if path.is_dir() {
                walk(&path, hash);
            } else if let Ok(bytes) = fs::read(&path) {
                for byte in bytes {
                    *hash = (*hash ^ u64::from(byte)).wrapping_mul(1_099_511_628_211);
                }
            }
        }
    }
    let mut hash = 14_695_981_039_346_656_037u64;
    walk(dir, &mut hash);
    hash
}

fn copy_dir(source: &Path, destination: &Path, skip_ffmpeg: bool) -> Result<(), String> {
    fs::create_dir_all(destination).map_err(|error| format!("MKDIR_FAILED: {:?}", error.kind()))?;
    let entries =
        fs::read_dir(source).map_err(|error| format!("READDIR_FAILED: {:?}", error.kind()))?;
    for entry in entries {
        let entry = entry.map_err(|error| format!("READDIR_FAILED: {:?}", error.kind()))?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if name == "__pycache__"
            || name == ".pytest_cache"
            || name == ".git"
            || name.ends_with(".pyc")
        {
            continue;
        }
        let from = entry.path();
        // ffmpeg.exe 体积约 100MB，随包已有一份；skill 副本里不再重复复制。
        if skip_ffmpeg
            && name == "ffmpeg.exe"
            && from
                .parent()
                .and_then(|parent| parent.file_name())
                .map(|parent| parent == "bin")
                .unwrap_or(false)
        {
            continue;
        }
        let to = destination.join(entry.file_name());
        let is_dir = entry
            .file_type()
            .map_err(|error| format!("FILETYPE_FAILED: {:?}", error.kind()))?
            .is_dir();
        if is_dir {
            copy_dir(&from, &to, skip_ffmpeg)?;
        } else {
            fs::copy(&from, &to).map_err(|error| format!("COPY_FAILED: {:?}", error.kind()))?;
        }
    }
    Ok(())
}

fn sync_bundle(
    source: &Path,
    destination: &Path,
    marker: &Path,
    skip_ffmpeg: bool,
) -> Result<(), String> {
    // 升级到新版本后，清理上一版遗留在 skill 目录里的那份大文件。
    if skip_ffmpeg {
        let stale = destination.join("bin").join("ffmpeg.exe");
        if stale.is_file() {
            let _ = fs::remove_file(&stale);
        }
    }
    let wanted = fingerprint(source).to_string();
    let current = fs::read_to_string(marker).unwrap_or_default();
    if current.trim() == wanted && destination.is_dir() {
        return Ok(());
    }
    copy_dir(source, destination, skip_ffmpeg)?;
    fs::write(marker, &wanted).map_err(|error| format!("MARKER_FAILED: {:?}", error.kind()))?;
    Ok(())
}

/// 覆盖安装 / 自动更新后，安装包里的 core 与 wheels 可能已升级，
/// 而 %LOCALAPPDATA% 下仍是旧副本。比较指纹，决定是否需要重新同步。
/// 注意：不能只判断「文件已存在且 venv 就绪」，否则旧版环境会一直沿用旧核心。
fn bundle_outdated(p: &Paths) -> bool {
    let core_source = p.resources.join("core");
    let wheels_source = p.resources.join("wheels");
    if !core_source.is_dir() || !wheels_source.is_dir() {
        // 资源缺失交给 prepare_environment 报出明确错误，这里不拦截启动。
        return false;
    }
    let unchanged = |source: &Path, marker_name: &str| {
        let current = fs::read_to_string(p.base.join(marker_name)).unwrap_or_default();
        current.trim() == fingerprint(source).to_string()
    };
    !unchanged(&core_source, "core.fingerprint") || !unchanged(&wheels_source, "wheels.fingerprint")
}

/// 优先使用随包的完整 CPython 3.11+；开发环境未随包时可回落到本机解释器。
fn resolve_base_python(resources: &Path) -> Result<(PathBuf, String), String> {
    let bundled = [
        resources.join("python").join("python.exe"),
        resources.join("python").join("Scripts").join("python.exe"),
    ];
    for candidate in bundled {
        if candidate.is_file() && runtime_ok(&candidate) {
            return Ok((candidate, "bundled".into()));
        }
    }
    #[cfg(windows)]
    {
        if let Some(listing) = where_listing("python.exe") {
            for line in listing.lines() {
                let candidate = PathBuf::from(line.trim());
                if candidate.is_file() && runtime_ok(&candidate) {
                    return Ok((candidate, "system-dev-fallback".into()));
                }
            }
        }
    }
    Err("PYTHON_RUNTIME_MISSING: 安装包缺少内置 Python 3.11+（或内置解释器不支持 venv）".into())
}

/// 幂等的环境初始化；只写 %LOCALAPPDATA%，绝不写 Program Files / 安装目录。
pub fn prepare_environment(app: AppHandle) -> Result<EnvironmentInfo, String> {
    let p = paths(&app)?;
    let core_source = p.resources.join("core");
    let wheels_source = p.resources.join("wheels");
    if !core_source.is_dir() {
        return Err("BUNDLE_CORE_MISSING: 安装包缺少 wechat-export/core".into());
    }
    if !wheels_source.is_dir() {
        return Err("BUNDLE_WHEELS_MISSING: 安装包缺少离线 wheels".into());
    }
    fs::create_dir_all(&p.base)
        .map_err(|error| format!("MKDIR_BASE_FAILED: {:?}", error.kind()))?;

    sync_bundle(&core_source, &p.skill, &p.base.join("core.fingerprint"), true)?;
    sync_bundle(
        &wheels_source,
        &p.wheels,
        &p.base.join("wheels.fingerprint"),
        false,
    )?;

    let mut python_source = "existing-venv".to_string();
    if !p.venv_python.is_file() {
        let (base_python, source) = resolve_base_python(&p.resources)?;
        python_source = source;
        let venv_dir = p.base.join("venv");
        let args = vec![
            "-m".into(),
            "venv".into(),
            venv_dir.to_string_lossy().into_owned(),
        ];
        let out = run_capture(&base_python, &args)?;
        if !out.status.success() || !p.venv_python.is_file() {
            return Err("VENV_CREATE_FAILED: 无法用随包 Python 创建独立虚拟环境".into());
        }
    }
    if !runtime_ok(&p.venv_python) {
        return Err(
            "PYTHON_RUNTIME_INCOMPATIBLE: 需要 Python 3.11+ 且支持 sqlite3.deserialize".into(),
        );
    }

    let requirements = p.skill.join("requirements.txt");
    if !requirements.is_file() {
        return Err("REQUIREMENTS_MISSING: core/requirements.txt 缺失".into());
    }
    // 只用随包离线 wheel，--no-index 保证运行时绝不联网。
    let install_args = vec![
        "-m".into(),
        "pip".into(),
        "install".into(),
        "--no-index".into(),
        "--find-links".into(),
        p.wheels.to_string_lossy().into_owned(),
        "--only-binary=:all:".into(),
        "--disable-pip-version-check".into(),
        "-r".into(),
        requirements.to_string_lossy().into_owned(),
    ];
    let out = run_capture(&p.venv_python, &install_args)?;
    if !out.status.success() {
        return Err("OFFLINE_INSTALL_FAILED: 离线安装生产依赖失败".into());
    }
    audit("prepare", &[], None, None);
    Ok(EnvironmentInfo {
        skill_dir: p.skill.to_string_lossy().into_owned(),
        venv_python: p.venv_python.to_string_lossy().into_owned(),
        wheels_dir: p.wheels.to_string_lossy().into_owned(),
        output_root: p.output_root.to_string_lossy().into_owned(),
        output_root_note: p.output_root_note,
        ready: deps_ok(&p.venv_python),
        runtime_ok: true,
        python_source,
    })
}

/// 首启动 / 安装后准备；已就绪时直接返回，避免每次启动都重复安装。
pub fn prepare_if_needed(app: AppHandle) -> Result<(), String> {
    let p = paths(&app)?;
    let exporter = p.skill.join("scripts").join("export_wechat.py");
    if exporter.is_file()
        && p.venv_python.is_file()
        && runtime_ok(&p.venv_python)
        && deps_ok(&p.venv_python)
        && !bundle_outdated(&p)
    {
        return Ok(());
    }
    prepare_environment(app).map(|_| ())
}

fn ensure_ready(app: &AppHandle) -> Result<Paths, String> {
    let p = paths(app)?;
    let exporter = p.skill.join("scripts").join("export_wechat.py");
    if !exporter.is_file()
        || !p.venv_python.is_file()
        || !runtime_ok(&p.venv_python)
        || !deps_ok(&p.venv_python)
        || bundle_outdated(&p)
    {
        prepare_environment(app.clone())?;
    }
    Ok(p)
}

// ---------------------------------------------------------------------------
// 参数构建（UI 只传参数；不使用 shell，参数逐个传递）
// ---------------------------------------------------------------------------

fn safe_value(value: &str) -> Result<(), String> {
    if value.trim().is_empty()
        || value.starts_with('-')
        || value.contains('\0')
        || value.contains('\r')
        || value.contains('\n')
    {
        return Err("INVALID_ARGUMENT: 参数不能为空、以 - 开头或含控制字符".into());
    }
    Ok(())
}

fn resolve_output_root(p: &Paths, requested: Option<&str>) -> Result<(PathBuf, String), String> {
    let (root, note) = match requested {
        Some(value) if !value.trim().is_empty() => {
            safe_value(value)?;
            (PathBuf::from(value), "使用用户指定的输出目录。".to_string())
        }
        _ => (p.output_root.clone(), p.output_root_note.clone()),
    };
    // 不把聊天记录放进云同步目录。
    if cloud_roots().iter().any(|cloud| root.starts_with(cloud)) {
        return Err("OUTPUT_ROOT_IS_CLOUD_SYNC: 输出目录位于云同步目录，请改选本机目录".into());
    }
    Ok((root, note))
}

fn build_list_args(p: &Paths, keyword: &str, db_dir: Option<&str>,
                   with_activity: bool) -> Result<Vec<String>, String> {
    let mut args = vec![
        "-B".into(),
        p.skill
            .join("scripts")
            .join("export_wechat.py")
            .to_string_lossy()
            .into_owned(),
        "--list-chats".into(),
        keyword.to_string(),
    ];
    if with_activity {
        args.push("--with-activity".into());
    }
    if let Some(dir) = db_dir {
        if !dir.trim().is_empty() {
            safe_value(dir)?;
            args.push("--db-dir".into());
            args.push(dir.to_string());
        }
    }
    Ok(args)
}

fn build_export_args(p: &Paths, req: &ExportRequest) -> Result<(Vec<String>, PathBuf), String> {
    if !req.all_chats && (req.chats.is_empty() || req.chats.iter().any(|chat| chat.trim().is_empty())) {
        return Err("EMPTY_CHAT_SELECTION: 会话列表不能为空".into());
    }
    if req.all_chats && !req.chats.is_empty() {
        return Err("CONFLICTING_CHAT_SELECTION: 全量会话发现不能同时指定具体会话".into());
    }
    for chat in &req.chats {
        safe_value(chat)?;
    }
    let modes = [
        req.all_history,
        req.start.is_some(),
        req.minutes.is_some(),
        req.resume,
    ]
    .iter()
    .filter(|flag| **flag)
    .count();
    if modes > 1 {
        return Err("CONFLICTING_TIME_WINDOW: 时间窗参数只能选一种".into());
    }
    if req.end.is_some() && req.start.is_none() {
        return Err("END_WITHOUT_START: --end 必须和 --start 一起使用".into());
    }
    if let Some(minutes) = req.minutes {
        if minutes <= 0 {
            return Err("INVALID_MINUTES: minutes 必须是正整数".into());
        }
    }
    if let Some(overlap) = req.overlap_minutes {
        if overlap <= 0 {
            return Err("INVALID_OVERLAP: overlapMinutes 必须是正整数".into());
        }
    }
    for value in [
        req.start.as_deref(),
        req.end.as_deref(),
        req.db_dir.as_deref(),
        req.state_file.as_deref(),
        req.message_keyword.as_deref(),
    ]
    .into_iter()
    .flatten()
    {
        safe_value(value)?;
    }
    let (output_root, _note) = resolve_output_root(p, req.output_root.as_deref())?;

    let mut args = vec![
        "-B".into(),
        p.skill
            .join("scripts")
            .join("export_wechat.py")
            .to_string_lossy()
            .into_owned(),
    ];
    if req.all_chats {
        args.push("--all-chats".into());
    } else {
        for chat in &req.chats {
            args.push("--chat".into());
            args.push(chat.clone());
        }
    }
    if req.resume {
        args.push("--resume".into());
        args.push("--overlap-minutes".into());
        args.push(req.overlap_minutes.unwrap_or(180).to_string());
    } else if req.all_history {
        args.push("--all-history".into());
    } else if let Some(start) = req.start.as_deref() {
        args.push("--start".into());
        args.push(start.to_string());
        if let Some(end) = req.end.as_deref() {
            args.push("--end".into());
            args.push(end.to_string());
        }
    } else {
        args.push("--minutes".into());
        args.push(req.minutes.unwrap_or(60).to_string());
    }
    if let Some(keyword) = req.message_keyword.as_deref() {
        if !keyword.trim().is_empty() {
            args.push("--message-keyword".into());
            args.push(keyword.trim().to_string());
        }
    }
    if let Some(state_file) = req.state_file.as_deref() {
        if !state_file.trim().is_empty() {
            args.push("--state-file".into());
            args.push(state_file.trim().to_string());
        }
    }
    args.push("--output-root".into());
    args.push(output_root.to_string_lossy().into_owned());
    if let Some(dir) = req.db_dir.as_deref() {
        if !dir.trim().is_empty() {
            args.push("--db-dir".into());
            args.push(dir.to_string());
        }
    }
    // 媒体参数是显式开关：未勾选授权时绝不把任何媒体相关参数传给核心。
    if req.include_media {
        args.push("--include-media".into());
        if let Some(kinds) = req.media_kinds.as_deref() {
            let cleaned = kinds.trim();
            if !cleaned.is_empty() {
                safe_value(cleaned)?;
                for part in cleaned.split(',').map(str::trim).filter(|p| !p.is_empty()) {
                    if !["image", "sticker", "voice", "video", "file"].contains(&part) {
                        return Err(
                            "INVALID_MEDIA_KIND: 媒体类型必须是 image/sticker/voice/video/file"
                                .into(),
                        );
                    }
                }
                args.push("--media-kinds".into());
                args.push(cleaned.to_string());
            }
        }
        if req.strict_media {
            args.push("--strict-media".into());
        }
    } else if req.strict_media
        || req
            .media_kinds
            .as_deref()
            .is_some_and(|value| !value.trim().is_empty())
    {
        return Err(
            "MEDIA_FLAGS_REQUIRE_INCLUDE_MEDIA: 媒体参数必须与 includeMedia 一起使用".into(),
        );
    }
    Ok((args, output_root))
}

// ---------------------------------------------------------------------------
// 子进程执行：互斥锁、UTF-8、取消、退出码、事件
// ---------------------------------------------------------------------------

fn run_core(lock: &Arc<ExportLock>, python: &Path, args: &[String]) -> Result<RawOutcome, String> {
    {
        let active = lock
            .active
            .lock()
            .map_err(|_| "WECHAT_EXPORT_LOCK_POISONED".to_string())?;
        if active.is_some() {
            return Err("WECHAT_EXPORT_BUSY: 已有导出任务正在运行".into());
        }
    }
    lock.cancelled.store(false, Ordering::SeqCst);

    let mut command = new_command(python);
    command.args(args);
    let mut child = command
        .spawn()
        .map_err(|error| format!("WECHAT_EXPORT_SPAWN_FAILED: {:?}", error.kind()))?;
    let mut stdout_pipe = child
        .stdout
        .take()
        .ok_or_else(|| "WECHAT_EXPORT_STDOUT_PIPE".to_string())?;
    let mut stderr_pipe = child
        .stderr
        .take()
        .ok_or_else(|| "WECHAT_EXPORT_STDERR_PIPE".to_string())?;

    let shared = Arc::new(Mutex::new(child));
    {
        let mut active = lock
            .active
            .lock()
            .map_err(|_| "WECHAT_EXPORT_LOCK_POISONED".to_string())?;
        *active = Some(shared.clone());
    }

    let out_reader = thread::spawn(move || {
        let mut buffer = Vec::new();
        let _ = stdout_pipe.read_to_end(&mut buffer);
        buffer
    });
    let err_reader = thread::spawn(move || {
        let mut buffer = Vec::new();
        let _ = stderr_pipe.read_to_end(&mut buffer);
        buffer
    });

    // 短时持锁轮询，让 cancel 能在两次轮询之间拿到锁并 kill 子进程。
    let deadline = Instant::now() + Duration::from_secs(1800);
    let code = loop {
        let maybe = shared
            .lock()
            .map(|mut guard| guard.try_wait().ok().flatten())
            .unwrap_or(None);
        if let Some(status) = maybe {
            break status.code().unwrap_or(-1);
        }
        if Instant::now() > deadline {
            if let Ok(mut guard) = shared.lock() {
                let _ = guard.kill();
            }
            break -1;
        }
        thread::sleep(Duration::from_millis(40));
    };

    let stdout_bytes = out_reader.join().unwrap_or_default();
    let stderr_bytes = err_reader.join().unwrap_or_default();
    {
        let mut active = lock
            .active
            .lock()
            .map_err(|_| "WECHAT_EXPORT_LOCK_POISONED".to_string())?;
        if active
            .as_ref()
            .map(|value| Arc::ptr_eq(value, &shared))
            .unwrap_or(false)
        {
            *active = None;
        }
    }
    Ok(RawOutcome {
        code,
        stdout: String::from_utf8_lossy(&stdout_bytes).into_owned(),
        stderr: String::from_utf8_lossy(&stderr_bytes).into_owned(),
    })
}

fn split_events(stderr: &str) -> (Vec<Value>, Vec<String>) {
    let mut events = Vec::new();
    let mut plain = Vec::new();
    for line in stderr.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(payload) = trimmed.strip_prefix(EVENT_PREFIX) {
            if let Ok(value) = serde_json::from_str::<Value>(payload) {
                events.push(value);
            }
            continue;
        }
        plain.push(trimmed.to_string());
    }
    (events, plain)
}

fn build_outcome(raw: RawOutcome, cancelled: bool) -> Value {
    let (events, plain) = split_events(&raw.stderr);
    let last = plain.last().cloned().unwrap_or_default();
    let stderr_payload: Value = if last.starts_with('{') {
        serde_json::from_str(&last)
            .unwrap_or_else(|_| json!({ "status": "failed", "reason": "ERROR_OUTPUT_UNPARSEABLE" }))
    } else {
        json!({
            "status": "failed",
            "reason": if last.is_empty() { format!("导出进程退出码 {}", raw.code) } else { last }
        })
    };
    let stdout_payload = serde_json::from_str::<Value>(raw.stdout.trim());

    let (status, payload) = if cancelled {
        (
            "cancelled".to_string(),
            json!({ "status": "cancelled", "reason": "用户已取消导出" }),
        )
    } else if raw.code == 0 {
        match stdout_payload {
            Ok(value) => (
                value
                    .get("status")
                    .and_then(|item| item.as_str())
                    .unwrap_or("complete")
                    .to_string(),
                value,
            ),
            Err(_) => (
                "failed".to_string(),
                json!({ "status": "failed", "reason": "FINAL_JSON_UNPARSEABLE: stdout 不是纯 JSON" }),
            ),
        }
    } else if raw.code == 2 {
        let mut value = stderr_payload.clone();
        if value.get("status").and_then(|item| item.as_str()) != Some("needs_selection") {
            let reason = value
                .get("reason")
                .and_then(|item| item.as_str())
                .unwrap_or("需要选择会话");
            value = json!({
                "status": "needs_selection",
                "reason": reason,
                "candidates": []
            });
        }
        ("needs_selection".to_string(), value)
    } else {
        ("failed".to_string(), stderr_payload.clone())
    };

    let reason = payload
        .get("reason")
        .and_then(|item| item.as_str())
        .unwrap_or("");
    let hint = if status == "failed"
        && (reason.contains("changed") || reason.contains("快照") || reason.contains("WAL"))
    {
        "WAL 快照最多重试 3 次；请让微信保持登录并尽量空闲后重试。"
    } else if reason.contains("多个账号") {
        "检测到多个微信账号，请在账号选择框中明确选择本人账号后再重试。"
    } else {
        ""
    };
    json!({
        "exitCode": raw.code,
        "status": status,
        "payload": payload,
        "events": events,
        "hint": hint
    })
}

/// 只清理本功能自己生成的 `.xxxx.tmp` 半写目录（内含导出文件名），避免留下半写产物。
fn cleanup_partial(output_root: &Path) {
    let entries = match fs::read_dir(output_root) {
        Ok(reader) => reader,
        Err(_) => return,
    };
    let mut removed = 0u64;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.starts_with('.') || !name.ends_with(".tmp") {
            continue;
        }
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let is_ours = ["聊天记录.txt", "聊天记录.json", "验证报告.json"]
            .iter()
            .any(|file| path.join(file).is_file());
        if is_ours && fs::remove_dir_all(&path).is_ok() {
            removed += 1;
        }
    }
    if removed > 0 {
        audit("partial_cleanup", &[], Some(removed), Some(output_root));
    }
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn wechat_export_environment(app: AppHandle) -> Result<EnvironmentInfo, String> {
    let p = paths(&app)?;
    let runtime_ready = p.venv_python.is_file() && runtime_ok(&p.venv_python);
    let ready = runtime_ready && deps_ok(&p.venv_python);
    Ok(EnvironmentInfo {
        skill_dir: p.skill.to_string_lossy().into_owned(),
        venv_python: p.venv_python.to_string_lossy().into_owned(),
        wheels_dir: p.wheels.to_string_lossy().into_owned(),
        output_root: p.output_root.to_string_lossy().into_owned(),
        output_root_note: p.output_root_note,
        ready,
        runtime_ok: runtime_ready,
        python_source: "n/a".into(),
    })
}

#[tauri::command]
pub async fn wechat_export_prepare(app: AppHandle) -> Result<EnvironmentInfo, String> {
    tauri::async_runtime::spawn_blocking(move || prepare_environment(app))
        .await
        .map_err(|error| format!("PREPARE_JOIN_FAILED: {}", error))?
}

/// 只读取微信本地 ini 配置与目录结构，列出候选 db_storage；不读取数据库、密钥或正文。
#[tauri::command]
pub async fn wechat_export_accounts(app: AppHandle) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<Value, String> {
        let p = ensure_ready(&app)?;
        let helper = p
            .skill
            .join("scripts")
            .join("list_accounts.py")
            .to_string_lossy()
            .into_owned();
        if !Path::new(&helper).is_file() {
            return Ok(
                json!({ "accounts": [], "multiple": false, "error": "ACCOUNT_HELPER_MISSING" }),
            );
        }
        let args = vec!["-B".into(), helper];
        let out = run_capture(&p.venv_python, &args)?;
        if !out.status.success() {
            return Ok(
                json!({ "accounts": [], "multiple": false, "error": "ACCOUNT_SCAN_FAILED" }),
            );
        }
        let list: Vec<String> =
            serde_json::from_str(String::from_utf8_lossy(&out.stdout).trim()).unwrap_or_default();
        let accounts: Vec<Value> = list
            .iter()
            .map(|path| {
                let name = Path::new(path)
                    .parent()
                    .and_then(|parent| parent.file_name())
                    .map(|item| item.to_string_lossy().into_owned())
                    .unwrap_or_default();
                json!({ "name": name, "dbDir": path })
            })
            .collect();
        let multiple = accounts.len() > 1;
        audit("accounts", &[], Some(accounts.len() as u64), None);
        Ok(json!({ "accounts": accounts, "multiple": multiple }))
    })
    .await
    .map_err(|error| format!("ACCOUNTS_JOIN_FAILED: {}", error))?
}

/// 列会话：只返回名称/类型/ID，核心保证 message_bodies_read=false、files_written=false。
#[tauri::command]
pub async fn wechat_export_list_chats(
    app: AppHandle,
    state: State<'_, WeChatExportState>,
    keyword: Option<String>,
    db_dir: Option<String>,
    with_activity: Option<bool>,
) -> Result<Value, String> {
    let lock = state.inner.clone();
    let keyword = keyword.unwrap_or_default();
    let with_activity = with_activity.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || -> Result<Value, String> {
        let p = ensure_ready(&app)?;
        let args = build_list_args(&p, &keyword, db_dir.as_deref(), with_activity)?;
        let raw = run_core(&lock, &p.venv_python, &args)?;
        let cancelled = lock.cancelled.load(Ordering::SeqCst);
        let outcome = build_outcome(raw, cancelled);
        let status = outcome
            .get("status")
            .and_then(|item| item.as_str())
            .unwrap_or("failed");
        let count = outcome
            .get("payload")
            .and_then(|item| item.get("chat_count"))
            .and_then(|item| item.as_u64());
        audit(&format!("list_{}", status), &[], count, None);
        Ok(outcome)
    })
    .await
    .map_err(|error| format!("LIST_JOIN_FAILED: {}", error))?
}

#[tauri::command]
pub async fn wechat_export_run(
    app: AppHandle,
    state: State<'_, WeChatExportState>,
    request: ExportRequest,
) -> Result<Value, String> {
    let lock = state.inner.clone();
    let chats = request.chats.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<Value, String> {
        let p = ensure_ready(&app)?;
        let (args, output_root) = build_export_args(&p, &request)?;
        cleanup_partial(&output_root);
        {
            let mut current = lock
                .output_root
                .lock()
                .map_err(|_| "WECHAT_EXPORT_LOCK_POISONED".to_string())?;
            *current = Some(output_root.clone());
        }
        audit("export_start", &chats, None, Some(&output_root));
        // 只记录「是否请求了媒体」这一类别，不记录任何媒体内容、文件名或密钥。
        if request.include_media {
            audit("media_export_requested", &chats, None, Some(&output_root));
        }
        let raw = run_core(&lock, &p.venv_python, &args)?;
        let cancelled = lock.cancelled.load(Ordering::SeqCst);
        let outcome = build_outcome(raw, cancelled);
        {
            let mut current = lock
                .output_root
                .lock()
                .map_err(|_| "WECHAT_EXPORT_LOCK_POISONED".to_string())?;
            *current = None;
        }
        if cancelled {
            cleanup_partial(&output_root);
        }
        let status = outcome
            .get("status")
            .and_then(|item| item.as_str())
            .unwrap_or("failed");
        let count = outcome
            .get("payload")
            .and_then(|item| item.get("messages"))
            .and_then(|item| item.as_u64());
        audit(
            &format!("export_{}", status),
            &chats,
            count,
            Some(&output_root),
        );
        Ok(outcome)
    })
    .await
    .map_err(|error| format!("EXPORT_JOIN_FAILED: {}", error))?
}

#[tauri::command]
pub fn wechat_export_cancel(
    app: AppHandle,
    state: State<'_, WeChatExportState>,
) -> Result<(), String> {
    state.inner.cancelled.store(true, Ordering::SeqCst);
    {
        let active = state
            .inner
            .active
            .lock()
            .map_err(|_| "WECHAT_EXPORT_LOCK_POISONED".to_string())?;
        if let Some(child) = active.as_ref() {
            if let Ok(mut guard) = child.lock() {
                let _ = guard.kill();
            }
        }
    }
    audit("cancel", &[], None, None);
    let root = state
        .inner
        .output_root
        .lock()
        .ok()
        .and_then(|guard| guard.as_ref().cloned())
        .or_else(|| paths(&app).ok().map(|p| p.output_root));
    if let Some(path) = root {
        cleanup_partial(&path);
    }
    Ok(())
}
