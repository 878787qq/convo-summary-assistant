"""导出增量断点：只持久化「水位时间戳 + 会话 ID」，绝不写入任何聊天正文。

借鉴 wechat-todo 的断点做法：每次导出成功后记录本次时间窗右边界，
下次从「所有已导出会话里最早的水位 - 回退窗口」继续；回退窗口用于覆盖
微信分页/乱序写入导致的迟到消息。状态文件原子替换，坏文件视为无状态。
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path


SCHEMA_VERSION = 1
STATE_FILENAME = ".convo-export-state.json"
DEFAULT_OVERLAP_MINUTES = 180
FIRST_RUN_WINDOW_MINUTES = 60
SHANGHAI = timezone(timedelta(hours=8))


def default_state_path(output_root: Path) -> Path:
    return Path(output_root) / STATE_FILENAME


def empty_state() -> dict:
    return {"schemaVersion": SCHEMA_VERSION, "updatedAt": None, "chats": {}, "knownChats": []}


def load_state(path: Path) -> dict:
    """坏文件/旧版本一律当空状态，不让一个损坏的状态文件阻断导出。"""
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return empty_state()
    if not isinstance(data, dict) or not isinstance(data.get("chats"), dict):
        return empty_state()
    chats = {}
    for username, entry in data["chats"].items():
        if not isinstance(username, str) or not isinstance(entry, dict):
            continue
        watermark = entry.get("lastUntil")
        if isinstance(watermark, int) and not isinstance(watermark, bool) and watermark > 0:
            chats[username] = {"lastUntil": watermark}
    known = [value for value in data.get("knownChats", []) if isinstance(value, str)] \
        if isinstance(data.get("knownChats", []), list) else []
    return {"schemaVersion": SCHEMA_VERSION, "updatedAt": data.get("updatedAt"),
            "chats": chats, "knownChats": known}


def resume_since(state: dict, until: int, overlap_minutes: int = DEFAULT_OVERLAP_MINUTES,
                 chat_usernames: set[str] | None = None) -> tuple[int, bool]:
    """返回 (since, first_run)。first_run 为真表示状态里还没有任何水位。"""
    watermarks = [
        entry["lastUntil"]
        for username, entry in state.get("chats", {}).items()
        if chat_usernames is None or username in chat_usernames
    ]
    if not watermarks:
        return max(0, int(until) - FIRST_RUN_WINDOW_MINUTES * 60), True
    since = min(watermarks) - max(0, int(overlap_minutes)) * 60
    # 所有水位都在未来（例如用户手动改过状态文件）时，退回到最近一小时而不是全量历史。
    if since >= until:
        since = int(until) - FIRST_RUN_WINDOW_MINUTES * 60
    return max(0, since), False


def new_chats_since(state: dict, known_chats: list[str]) -> list[str]:
    previous = set(state.get("knownChats", []))
    return sorted(set(known_chats) - previous)


def update_state(state: dict, exported_chats: list[str], known_chats: list[str],
                 until: int) -> dict:
    """只推进实际产出过文件的会话水位；新群不写水位但纳入 knownChats。"""
    chats = dict(state.get("chats", {}))
    for username in exported_chats:
        chats[username] = {"lastUntil": int(until)}
    return {
        "schemaVersion": SCHEMA_VERSION,
        "updatedAt": datetime.fromtimestamp(int(until), SHANGHAI).isoformat(),
        "chats": chats,
        "knownChats": sorted(set(known_chats) | set(chats)),
    }


def save_state(path: Path, state: dict) -> None:
    """相邻 .tmp + os.replace：任何时刻读到的都是完整状态，不会留下半写文件。"""
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_name(target.name + ".tmp")
    tmp.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, target)
