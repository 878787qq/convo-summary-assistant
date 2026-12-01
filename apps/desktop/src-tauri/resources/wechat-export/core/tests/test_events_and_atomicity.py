"""事件回调、stdout 纯 JSON 与输出原子性的合成测试；不读取真实微信数据。"""
import json
from pathlib import Path
import sqlite3
import sys
from types import SimpleNamespace

import pytest
import export_wechat as target

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="完整实时入口针对 Windows")


@pytest.fixture
def synthetic_output(tmp_path, monkeypatch):
    """只构造合成加密页与内存 SQLite，密钥与正文都来自测试数据。"""
    storage = tmp_path / "xwechat_files" / "wxid_example_abcd" / "db_storage"
    (storage / "message").mkdir(parents=True)
    encrypted = b"0123456789abcdef" + bytes(target.PAGE - 16)
    (storage / "message" / "message_0.db").write_bytes(encrypted)

    con = sqlite3.connect(":memory:")
    con.execute("CREATE TABLE Name2Id(user_name TEXT)")
    con.execute("INSERT INTO Name2Id VALUES('wxid_example')")
    con.execute(
        f'CREATE TABLE "{target.TARGET_TABLE}"('
        "local_id INTEGER,server_id INTEGER,create_time INTEGER,"
        "local_type INTEGER,real_sender_id INTEGER,message_content BLOB)"
    )
    con.execute(
        f'INSERT INTO "{target.TARGET_TABLE}" VALUES(1,1,100,1,1,"合成正文")'
    )
    plaintext = con.serialize()
    con.close()

    tool = SimpleNamespace(auto_detect_db_dir=lambda: str(storage))

    def scan(directory, unused_output):
        tool.collect_db_files(directory)
        return {encrypted[:16].hex(): bytes(range(32)).hex()}

    tool._scan_memory_raw_key = scan
    monkeypatch.setattr(target, "load_key_tool", lambda: tool)
    monkeypatch.setattr(target, "read_snapshot", lambda path: encrypted)
    monkeypatch.setattr(target, "decrypt_snapshot", lambda data, key: plaintext)
    return tmp_path / "results"


def test_event_stream_order_and_unchanged_result(synthetic_output, capsys):
    events: list[tuple[str, dict]] = []
    result = target.export(
        100, 200, synthetic_output,
        on_event=lambda event, data: events.append((event, data)),
    )
    names = [event for event, _ in events]
    for required in ("args_validated", "scanning_keys", "catalog_ready",
                     "shard_start", "shard_done", "writing", "validated"):
        assert required in names
    assert names.index("scanning_keys") < names.index("catalog_ready")
    assert names.index("catalog_ready") < names.index("shard_done")
    assert names.index("shard_done") < names.index("validated")
    assert dict(events)["shard_done"]["status"] == "authenticated_and_checked"
    assert dict(events)["validated"]["message_count"] == 1

    captured = capsys.readouterr()
    assert captured.err == ""
    lines = captured.out.strip().splitlines()
    assert len(lines) == 1
    assert json.loads(lines[0])["status"] == "complete"
    assert result["status"] == "complete" and result["messages"] == 1


def test_default_callback_keeps_legacy_stderr_line(synthetic_output, capsys):
    target.export(100, 200, synthetic_output)
    captured = capsys.readouterr()
    assert "正在只读检查" in captured.err
    assert len(captured.out.strip().splitlines()) == 1


def test_cli_event_sink_uses_prefix_and_never_writes_stdout(capsys):
    target.stderr_event_sink("scanning_keys", {})
    target.stderr_event_sink("shard_done", {
        "database": "message_0.db", "status": "authenticated_and_checked", "messages": 1,
    })
    captured = capsys.readouterr()
    assert captured.out == ""
    lines = captured.err.strip().splitlines()
    assert len(lines) == 2
    assert all(line.startswith("@@EVENT@@") for line in lines)
    assert json.loads(lines[0][len("@@EVENT@@"):]) == {"event": "scanning_keys"}
    payload = json.loads(lines[1][len("@@EVENT@@"):])
    assert payload["event"] == "shard_done" and payload["messages"] == 1


def test_failed_validation_leaves_no_final_or_tmp_directory(synthetic_output, monkeypatch):
    def fail_validation(txt_path, json_path):
        raise ValueError("合成校验失败")

    monkeypatch.setattr(target, "validate_exports", fail_validation)
    with pytest.raises(ValueError, match="合成校验失败"):
        target.export(100, 200, synthetic_output)
    assert list(synthetic_output.iterdir()) == []


def test_success_publishes_only_the_validated_directory(synthetic_output):
    result = target.export(100, 200, synthetic_output)
    folder = Path(result["json_file"]).parent
    assert folder.parent == synthetic_output
    assert not folder.name.endswith(".tmp") and not folder.name.startswith(".")
    assert sorted(path.name for path in folder.iterdir()) == [
        "聊天记录.json", "聊天记录.txt", "验证报告.json",
    ]
    assert not [path for path in synthetic_output.iterdir() if path.name.endswith(".tmp")]
    assert all(Path(result[key]).is_absolute()
               for key in ("text_file", "json_file", "validation_file"))
    assert json.loads(Path(result["validation_file"]).read_text(encoding="utf-8"))["status"] == "passed"
