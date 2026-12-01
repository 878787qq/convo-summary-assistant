"""0.3.0 导出核心四项增强：53 接龙、增量断点、全量会话发现、关键词补盲。

全部使用合成 SQLite 与临时目录，不访问真实微信数据，不联网。
"""
from __future__ import annotations

import json
from pathlib import Path
import sqlite3
import sys
from types import SimpleNamespace

import pytest

import appmsg
import export_state
import export_wechat as target

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="完整实时入口针对 Windows")


# ---------------------------------------------------------------------------
# 1. type=53 群接龙
# ---------------------------------------------------------------------------

SOLITAIRE_XML = (
    "<msg><appmsg><type>53</type>"
    "<title>#接龙\n周末徒步报名\n1. 张三\n2. 李四\n3、王五</title>"
    "<des></des><url>https://example.com/jump</url></appmsg></msg>"
)


def test_type53_solitaire_parses_numbered_items_and_drops_jump_url():
    card = appmsg.parse_app_message(SOLITAIRE_XML, 49)
    assert card["app_type"] == 53
    assert card["kind"] == "group_solitaire"
    assert card["label"] == "群接龙"
    assert card["solitaire_item_count"] == 3
    assert card["solitaire_items"] == ["张三", "李四", "王五"]
    assert "张三" in card["summary"]
    assert "example.com" not in card["summary"]  # 小程序跳转链接不写入阅读文件
    assert card["url"] == "" and card["thumb_url"] == ""


def test_type53_solitaire_reads_nested_content_when_title_is_empty():
    xml = (
        "<msg><appmsg><type>53</type><title></title>"
        "<des>#接龙 报名</des>"
        "<solitaire><content>#接龙 值班表\n1. 甲\n2. 乙</content></solitaire>"
        "</appmsg></msg>"
    )
    card = appmsg.parse_app_message(xml, 49)
    assert card["solitaire_items"] == ["甲", "乙"]
    assert "值班表" in card["summary"]


def test_xml_dtd_is_rejected_and_oversized_cards_are_limited():
    dtd = '<!DOCTYPE msg [<!ENTITY x "boom">]><msg><appmsg><type>5</type><title>&x;</title></appmsg></msg>'
    assert appmsg.parse_app_message(dtd, 49)["title"] == ""
    # 正文里正常讨论 XML 不受影响（DTD 只在文档头部才拒绝）。
    normal = '<msg><appmsg><type>5</type><title>用户提到 &lt;!ENTITY 这个字符串</title></appmsg></msg>'
    assert "字符串" in appmsg.parse_app_message(normal, 49)["title"]
    long = "<msg><appmsg><title>" + "x" * 30000 + "</title></appmsg></msg>"
    assert len(appmsg._xml_fragment(long)) <= appmsg.MAX_XML_CHARS


# ---------------------------------------------------------------------------
# 2. 增量断点
# ---------------------------------------------------------------------------

def test_resume_first_run_and_overlap_window():
    state = export_state.empty_state()
    since, first_run = export_state.resume_since(state, 1_790_000_600, 180)
    assert first_run is True
    assert since == 1_790_000_600 - 3600  # 首次只取最近 60 分钟，不做全量历史

    state["chats"] = {"chat_a": {"lastUntil": 1_790_000_000},
                      "chat_b": {"lastUntil": 1_790_000_300}}
    since, first_run = export_state.resume_since(state, 1_790_000_600, 180)
    assert first_run is False
    assert since == 1_790_000_000 - 180 * 60  # 取最早水位 - 回退窗口


def test_resume_ignores_chats_outside_selection_and_future_watermarks():
    state = {"chats": {"a": {"lastUntil": 1_790_000_000}, "b": {"lastUntil": 1_700_000_000}}}
    since, _ = export_state.resume_since(state, 1_790_000_600, 10, {"a"})
    assert since == 1_790_000_000 - 600
    future = {"chats": {"a": {"lastUntil": 9_999_999_999}}}
    since, _ = export_state.resume_since(future, 1_790_000_600, 10)
    assert since == 1_790_000_600 - 3600


def test_state_roundtrip_new_chats_and_corrupt_file(tmp_path):
    path = tmp_path / "state.json"
    state = export_state.empty_state()
    fresh = export_state.new_chats_since(state, ["a", "b"])
    assert fresh == ["a", "b"]
    updated = export_state.update_state(state, ["a"], ["a", "b"], 1_790_000_600)
    export_state.save_state(path, updated)
    loaded = export_state.load_state(path)
    assert loaded["chats"]["a"]["lastUntil"] == 1_790_000_600
    assert export_state.new_chats_since(loaded, ["a", "b", "c"]) == ["c"]
    assert sorted(path.parent.iterdir()) == [path]  # 不留下 .tmp
    path.write_text("{broken", encoding="utf-8")
    assert export_state.load_state(path) == export_state.empty_state()


# ---------------------------------------------------------------------------
# 3/4. 全量会话发现 + 关键词补盲（合成数据库集成测试）
# ---------------------------------------------------------------------------

def install_fake_account(monkeypatch, tmp_path, rows_by_chat: dict[str, list[tuple[int, int, str]]]):
    """构造一个只有合成内存的微信账号；返回 (storage, holder)，改 holder['plain'] 可模拟新群。"""
    storage = tmp_path / "xwechat_files" / "wxid_example_abcd" / "db_storage"
    (storage / "message").mkdir(parents=True)
    encrypted = b"0123456789abcdef" + bytes(target.PAGE - 16)
    (storage / "message" / "message_0.db").write_bytes(encrypted)

    holder = {"plain": b""}

    def build(chats):
        con = sqlite3.connect(":memory:")
        con.row_factory = sqlite3.Row
        con.execute("CREATE TABLE Name2Id(user_name TEXT)")
        for username in chats:
            con.execute("INSERT INTO Name2Id VALUES(?)", (username,))
        for username, rows in chats.items():
            table = target.message_table(username)
            con.execute(
                f'CREATE TABLE "{table}"(local_id INTEGER,server_id INTEGER,create_time INTEGER,'
                "local_type INTEGER,real_sender_id INTEGER,message_content BLOB)"
            )
            for local_id, stamp, text in rows:
                con.execute(
                    f'INSERT INTO "{table}" VALUES(?,?,?,?,?,?)',
                    (local_id, local_id, stamp, 1, 1, text),
                )
        plain = con.serialize()
        con.close()
        return plain

    holder["plain"] = build(rows_by_chat)
    holder["build"] = build

    tool = SimpleNamespace(auto_detect_db_dir=lambda: str(storage), collect_db_files=None)
    tool._scan_memory_raw_key = lambda directory, unused: {encrypted[:16].hex(): bytes(range(32)).hex()}
    monkeypatch.setattr(target, "load_key_tool", lambda: tool)
    monkeypatch.setattr(target, "read_snapshot", lambda path: encrypted)
    monkeypatch.setattr(target, "decrypt_snapshot", lambda data, key: holder["plain"])
    return storage, holder


BASE = 1_790_000_000


def test_all_chats_discovers_every_conversation_and_skips_empty_exports(tmp_path, monkeypatch):
    chats = {
        "wxid_a": [(1, BASE + 10, "群A的通知内容"), (2, BASE + 20, "群A第二条")],
        "wxid_b": [(1, BASE + 30, "群B的通知内容")],
        "wxid_c": [],  # 本轮无消息，不应产出空目录
    }
    storage, _ = install_fake_account(monkeypatch, tmp_path, chats)
    events = []
    out = tmp_path / "results"
    result = target.export(
        BASE, BASE + 600, out, db_dir=storage, all_chats=True, resume=True,
        on_event=lambda name, data: events.append((name, data)),
    )
    assert result["status"] == "complete"
    assert result["chat_count"] == 2
    assert result["messages"] == 3
    disc = result["discovery"]
    assert disc["all_chats"] is True and disc["resume"] is True and disc["first_run"] is True
    assert disc["known_chat_count"] == 3 and disc["new_chat_count"] == 3
    assert set(disc["new_chats"]) == {"wxid_a", "wxid_b", "wxid_c"}
    assert "resume_ready" in [name for name, _ in events]
    state = export_state.load_state(Path(disc["state_file"]))
    assert len(state["chats"]) == 2  # 只推进实际导出过的会话
    assert sorted(state["knownChats"]) == ["wxid_a", "wxid_b", "wxid_c"]


def test_resume_second_run_reports_only_new_chats(tmp_path, monkeypatch):
    chats = {"wxid_a": [(1, BASE + 10, "第一次的通知")]}
    storage, holder = install_fake_account(monkeypatch, tmp_path, chats)
    out = tmp_path / "results"
    first = target.export(BASE, BASE + 600, out, db_dir=storage, all_chats=True, resume=True)
    assert first["discovery"]["first_run"] is True

    # 模拟微信里新出现一个群：第二次枚举目录时它会被自动纳入。
    holder["plain"] = holder["build"]({
        "wxid_a": [(1, BASE + 10, "第一次的通知")],
        "wxid_new": [(1, BASE + 500, "新群的首条通知")],
    })
    second = target.export(BASE, BASE + 900, out, db_dir=storage, all_chats=True, resume=True)
    assert second["discovery"]["first_run"] is False
    assert second["discovery"]["new_chats"] == ["wxid_new"]
    assert second["discovery"]["new_chat_count"] == 1


def test_keyword_complement_pulls_in_unselected_conversation(tmp_path, monkeypatch):
    chats = {
        "wxid_a": [(1, BASE + 10, "日常闲聊")],
        "wxid_b": [(1, BASE + 20, "报名截止提醒，请尽快接龙")],
    }
    storage, _ = install_fake_account(monkeypatch, tmp_path, chats)
    out = tmp_path / "results"
    result = target.export(
        BASE, BASE + 600, out, db_dir=storage, chats=["wxid_a"],
        message_keywords=["报名", "截止"],
    )
    exports = result["exports"] if "exports" in result else [result]
    names = {item["chat_username"] for item in exports}
    assert names == {"wxid_a", "wxid_b"}
    disc = result["discovery"]
    assert disc["keyword_hits"] >= 1
    assert disc["keyword_matched_chats"] == 1
    assert disc["keywords"] == ["报名", "截止"]
    b = next(item for item in exports if item["chat_username"] == "wxid_b")
    data = json.loads(Path(b["json_file"]).read_text(encoding="utf-8"))
    assert data["messages"][0]["content"] == "报名截止提醒，请尽快接龙"  # 重复命中被去重


def test_list_chats_with_activity_sorts_by_last_message(tmp_path, monkeypatch):
    chats = {
        "wxid_old": [(1, BASE + 10, "旧消息")],
        "wxid_new": [(1, BASE + 500, "新消息")],
    }
    storage, _ = install_fake_account(monkeypatch, tmp_path, chats)
    result = target.export(
        BASE, BASE + 600, tmp_path / "out", db_dir=storage,
        list_only=True, with_activity=True,
    )
    assert result["activity_included"] is True
    assert [chat["username"] for chat in result["chats"]] == ["wxid_new", "wxid_old"]
    assert result["chats"][0]["last_message_time"] == BASE + 500


@pytest.mark.parametrize("argv", [
    ["--list-chats", "--resume"],
    ["--list-chats", "--message-keyword", "报名"],
    ["--with-activity"],
    ["--overlap-minutes", "0"],
    ["--all-chats", "--chat", "wxid_a"],
])
def test_new_cli_flags_reject_conflicting_combinations(argv):
    with pytest.raises(SystemExit) as failure:
        target.parse_args(argv)
    assert failure.value.code == 2


def test_new_cli_flags_are_parsed():
    args, _, _ = target.parse_args([
        "--all-chats", "--resume", "--overlap-minutes", "90",
        "--message-keyword", "报名,截止",
    ])
    assert args.all_chats is True and args.resume is True
    assert args.message_keyword == ["报名,截止"]
    assert args.state_file is None
