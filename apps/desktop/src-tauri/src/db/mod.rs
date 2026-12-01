use rusqlite::Connection;
use std::collections::HashSet;
use std::fs;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

const MIGRATIONS: &[(&str, &str)] = &[
    ("001_init", include_str!("schema.sql")),
    (
        "002_add_version_columns",
        include_str!("migrations/002_add_version_columns.sql"),
    ),
];

fn now_seconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn applied_versions(conn: &Connection) -> Result<HashSet<String>, String> {
    let mut statement = conn
        .prepare("SELECT version FROM schema_migrations")
        .map_err(|error| format!("读取迁移记录失败: {}", error))?;
    let rows = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|error| format!("查询迁移记录失败: {}", error))?;
    let mut versions = HashSet::new();
    for row in rows {
        if let Ok(version) = row {
            versions.insert(version);
        }
    }
    Ok(versions)
}

pub fn init_db(data_dir: &Path) -> Result<(), String> {
    fs::create_dir_all(data_dir).map_err(|error| format!("创建数据目录失败: {}", error))?;
    let db_path = data_dir.join("convo.sqlite3");
    let mut conn = Connection::open(db_path).map_err(|error| format!("打开数据库失败: {}", error))?;

    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA foreign_keys = ON;
         CREATE TABLE IF NOT EXISTS schema_migrations (
           version TEXT PRIMARY KEY,
           applied_at INTEGER NOT NULL
         );",
    )
    .map_err(|error| format!("初始化迁移表失败: {}", error))?;

    let applied = applied_versions(&conn)?;
    for (version, sql) in MIGRATIONS {
        if applied.contains(*version) {
            continue;
        }
        let transaction = conn
            .transaction()
            .map_err(|error| format!("开启迁移事务失败: {}", error))?;
        transaction
            .execute_batch(sql)
            .map_err(|error| format!("执行迁移 {} 失败: {}", version, error))?;
        transaction
            .execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                rusqlite::params![version, now_seconds() as i64],
            )
            .map_err(|error| format!("记录迁移 {} 失败: {}", version, error))?;
        transaction
            .commit()
            .map_err(|error| format!("提交迁移 {} 失败: {}", version, error))?;
    }

    println!("数据库迁移已就绪，共 {} 个版本", MIGRATIONS.len());
    Ok(())
}
