fn main() {
    let log = |s: &str| {
        let _ = std::fs::write(
            std::env::var("OUT_DIR").unwrap_or_else(|_| ".".to_string()) + "/__build_progress.txt",
            s,
        );
    };
    log("before tauri_build::build");
    let result = tauri_build::build();
    log("after tauri_build::build");
    result
}
