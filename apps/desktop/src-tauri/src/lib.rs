mod commands;
mod db;

use tauri::Manager;

pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        // 录音文件选择用系统原生对话框（Win32 IFileDialog），不走 WebView2 的文件框，
        // 避免「文档」被重定向到其它盘时 Chromium 记住的旧目录报「位置不可用」。
        .plugin(tauri_plugin_dialog::init())
        .manage(commands::wechat_export::WeChatExportState::default())
        .manage(commands::wechat_bridge::WechatBridgeState::default())
        .manage(commands::sidecar::AsrState::default())
        .invoke_handler(tauri::generate_handler![
            commands::file::read_text_file,
            commands::file::read_export_bundle,
            commands::file::trash_export_directory,
            commands::export_merge::merge_export_directory,
            commands::file::inspect_export_directory,
            commands::file::list_export_directories,
            commands::file::open_local_path,
            commands::file::open_external_url,
            commands::app_info::app_install_kind,
            commands::file::open_export_directory,
            commands::file::list_open_with_apps,
            commands::file::open_file_with,
            commands::file::list_backup_files,
            commands::file::read_backup_file,
            commands::goods_export::export_goods_list,
            commands::goods_export::goods_default_output_dir,
            commands::llm::llm_status,
            commands::llm::llm_start,
            commands::llm::llm_stop,
            commands::tasks::shared_tasks_path,
            commands::tasks::read_shared_tasks,
            commands::tasks::write_shared_tasks,
            commands::secure_store::store_secret,
            commands::secure_store::load_secret,
            commands::sidecar::run_asr,
            commands::sidecar::asr_environment,
            commands::sidecar::asr_prepare_model,
            commands::sidecar::asr_prepare_audio,
            commands::sidecar::asr_cancel,
            commands::sidecar::asr_clean_temp,
            commands::sidecar::asr_write_temp_audio,
            commands::sidecar::asr_settings,
            commands::sidecar::asr_set_model_dir,
            commands::wechat_export::wechat_export_environment,
            commands::wechat_export::wechat_export_prepare,
            commands::wechat_export::wechat_export_accounts,
            commands::wechat_export::wechat_export_list_chats,
            commands::wechat_export::wechat_export_run,
            commands::wechat_export::wechat_export_cancel,
            commands::wechat_bridge::wechat_bridge_state,
            commands::wechat_bridge::wechat_bridge_start,
            commands::wechat_bridge::wechat_bridge_call,
            commands::wechat_bridge::wechat_bridge_stop,
            commands::wechat_bridge::wechat_bridge_qr
        ])
        .setup(|app| {
            if let Ok(data_dir) = app.path().app_data_dir() {
                if let Err(error) = db::init_db(&data_dir) {
                    eprintln!("数据库初始化失败: {}", error);
                }
            }
            // 首次启动后台准备导出环境：只复制随包 core、建 venv、离线装依赖；
            // 不读取微信数据，也不联网。失败只记错误类别，不影响主程序启动。
            let handle = app.handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                if let Err(error) = commands::wechat_export::prepare_if_needed(handle) {
                    let category = error.split(':').next().unwrap_or("unknown");
                    eprintln!("[wechat-export] prepare_failed category={}", category);
                }
            });
            let window = app.get_webview_window("main");
            if window.is_none() {
                eprintln!("主窗口未找到");
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("启动桌面枢纽失败");
    app.run(|app, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            commands::llm::stop_server();
            // 桥接进程是长轮询，不主动收掉会留在后台继续拉消息。
            let _ = commands::wechat_bridge::wechat_bridge_stop(app.clone());
        }
    });
}
