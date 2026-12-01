"""Parse WeChat app-message cards such as music, links, files, and Channels."""

from __future__ import annotations

import html
import re
import xml.etree.ElementTree as ET


APP_MESSAGE_TYPES = {
    1: ("text_share", "文本分享"),
    2: ("image_share", "图片分享"),
    3: ("music", "音乐分享"),
    4: ("video_link", "视频分享"),
    5: ("link", "链接分享"),
    6: ("file", "文件"),
    7: ("link", "链接分享"),
    8: ("emoji", "表情分享"),
    17: ("live_location", "实时位置"),
    19: ("chat_history", "聊天记录"),
    21: ("mini_program", "小程序"),
    33: ("mini_program", "小程序"),
    36: ("mini_program", "小程序"),
    40: ("forwarded", "转发消息"),
    51: ("finder", "视频号"),
    57: ("quote", "引用消息"),
    63: ("finder_live", "视频号直播"),
    68: ("link", "链接分享"),
    53: ("group_solitaire", "群接龙"),
    87: ("group_notice", "群公告"),
    88: ("finder_live", "视频号直播"),
    2000: ("payment", "转账/收款"),
    2001: ("red_packet", "红包"),
    2003: ("red_packet", "红包"),
}

_UNKNOWN_KIND = ("app_message", "分享卡片")
_UNSUPPORTED_TITLES = ("当前版本不支持", "请升级至最新版本")

# 聊天正文来自不可信的历史数据库：拒绝 DTD / 实体声明，避免 XML 实体展开，
# 并对超长卡片限长后再解析（借鉴 wechat-todo 的 XML 防护建议）。
MAX_XML_CHARS = 20000
_DTD_MARKERS = ("<!doctype", "<!entity")


def _clean(value) -> str:
    if value is None:
        return ""
    if isinstance(value, bytes):
        value = value.decode("utf-8", errors="replace")
    return html.unescape(str(value)).strip("\x00\r\n \t")


def _first(*values) -> str:
    for value in values:
        cleaned = _clean(value)
        if cleaned:
            return cleaned
    return ""


def _local_name(tag: str) -> str:
    return str(tag).rsplit("}", 1)[-1].lower()


def _node_text(node: ET.Element | None) -> str:
    if node is None:
        return ""
    return _clean("".join(node.itertext()))


def _direct_node(node: ET.Element | None, *names: str) -> ET.Element | None:
    if node is None:
        return None
    wanted = {name.lower() for name in names}
    return next((child for child in node if _local_name(child.tag) in wanted), None)


def _descendant_node(node: ET.Element | None, *names: str) -> ET.Element | None:
    if node is None:
        return None
    wanted = {name.lower() for name in names}
    return next((child for child in node.iter() if _local_name(child.tag) in wanted), None)


def _direct_text(node: ET.Element | None, *names: str) -> str:
    return _node_text(_direct_node(node, *names))


def _descendant_text(node: ET.Element | None, *names: str) -> str:
    return _node_text(_descendant_node(node, *names))


def _extract_block(text: str, tag: str) -> str:
    match = re.search(
        rf"<{re.escape(tag)}\b[^>]*>([\s\S]*?)</{re.escape(tag)}>",
        text,
        flags=re.IGNORECASE,
    )
    return match.group(1) if match else ""


def _extract_tag_text(text: str, tag: str) -> str:
    block = _extract_block(text, tag)
    if not block:
        return ""
    cdata = re.fullmatch(r"\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*", block)
    if cdata:
        return _clean(cdata.group(1))
    return _clean(re.sub(r"<[^>]+>", "", block))


def _xml_fragment(content: str | bytes | None) -> str:
    if content is None:
        return ""
    if isinstance(content, bytes):
        text = content.decode("utf-8", errors="replace")
    else:
        text = str(content)
    text = text.strip("\x00\r\n \t")
    if not text:
        return ""
    text = "".join(
        char for char in text
        if char in "\r\n\t" or ord(char) >= 32
    )
    # DTD / 实体声明只可能出现在文档头部；拒绝它而不是让 ElementTree 展开实体。
    # 正文里正常讨论 XML 的文本不受影响。
    head = text[:512].lower()
    if any(marker in head for marker in _DTD_MARKERS):
        return ""
    if len(text) > MAX_XML_CHARS:
        text = text[:MAX_XML_CHARS]
    positions = [position for marker in ("<?xml", "<msg", "<appmsg")
                 if (position := text.lower().find(marker)) >= 0]
    if positions:
        text = text[min(positions):]
    lower = text.lower()
    root_probe = re.sub(r"^<\?xml[\s\S]*?\?>\s*", "", lower).lstrip()
    closings = ("</msg>",) if root_probe.startswith("<msg") else ("</appmsg>", "</msg>")
    for closing in closings:
        end = lower.rfind(closing)
        if end >= 0:
            text = text[:end + len(closing)]
            break
    return text.strip()


class _Payload:
    def __init__(self, content: str | bytes | None):
        self.text = _xml_fragment(content)
        self.root: ET.Element | None = None
        self.app: ET.Element | None = None
        if self.text:
            try:
                self.root = ET.fromstring(self.text)
            except ET.ParseError:
                self.root = None
        if self.root is not None:
            self.app = (
                self.root
                if _local_name(self.root.tag) == "appmsg"
                else _descendant_node(self.root, "appmsg")
            )
        self.app_text = _extract_block(self.text, "appmsg") or self.text

    def direct(self, *names: str) -> str:
        value = _direct_text(self.app, *names)
        if value or self.app is not None:
            return value
        for name in names:
            value = _extract_tag_text(self.app_text, name)
            if value:
                return value
        return ""

    def nested_node(self, *names: str) -> ET.Element | None:
        return _descendant_node(self.app, *names)

    def nested_text(self, scope: ET.Element | None, *names: str) -> str:
        value = _descendant_text(scope, *names)
        if value:
            return value
        block = ""
        for scope_name in ("finderFeed", "finderLive", "weappinfo", "wxaappinfo", "refermsg"):
            if scope_name.lower() in {_local_name(scope.tag) if scope is not None else ""}:
                block = _extract_block(self.app_text, scope_name)
                break
        for name in names:
            value = _extract_tag_text(block or self.app_text, name)
            if value:
                return value
        return ""


def _first_field(node: ET.Element | None, *names: str) -> str:
    """按字段名优先级取值。

    ``_descendant_node`` 会把多个候选名合成一个集合并按 XML 文档顺序取第一个，
    在 <refermsg> 里会先撞上 ``fromusr``（群聊 ID），把真正的人名丢掉。
    """
    for name in names:
        value = _node_text(_descendant_node(node, name))
        if value:
            return value
    return ""


def _is_group_id(value: str) -> bool:
    return "@chatroom" in value.casefold()


def _integer(value, default: int = 0) -> int:
    try:
        return int(str(value or "0").strip())
    except (TypeError, ValueError):
        return default


def _raw_subtype(raw_type) -> int:
    try:
        return (int(raw_type or 0) >> 32) & 0xFFFFFFFF
    except (TypeError, ValueError):
        return 0


def _human_size(value: str) -> str:
    size = _integer(value)
    if size <= 0:
        return ""
    number = float(size)
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if number < 1024 or unit == "TB":
            return f"{number:.0f} {unit}" if unit == "B" else f"{number:.1f} {unit}"
        number /= 1024
    return ""


def _is_placeholder_title(value: str) -> bool:
    return any(marker in value for marker in _UNSUPPORTED_TITLES)


_UPGRADE_TAIL = re.compile(
    r"[。.!！]?\s*(?:如需收钱|如需使用|如需体验)?[，,]?\s*"
    r"(?:请点击|请点此|点击|点此)?\s*(?:升级|更新)[^\n]*$",
    re.I,
)
_UPGRADE_SENTENCE = re.compile(
    r"(?:当前版本不支持|请升级|请更新)[^。.!！\n]*[。.!！]?",
    re.I,
)


def _strip_upgrade_boilerplate(value: str) -> str:
    """去掉卡片文案里「请升级微信」的客户端提示，保留真实转账说明。"""
    cleaned = _clean(value)
    if not cleaned:
        return ""
    cleaned = _UPGRADE_TAIL.sub("", cleaned)
    cleaned = _UPGRADE_SENTENCE.sub("", cleaned)
    cleaned = re.sub(r"https?://\S*support\.weixin\.qq\.com\S*", "", cleaned, flags=re.I)
    cleaned = re.sub(r"[。.!！]{2,}", "。", cleaned)
    return cleaned.strip(" \t\r\n。|｜")


def _base_result(app_type: int, payload: _Payload) -> dict:
    kind, label = APP_MESSAGE_TYPES.get(app_type, _UNKNOWN_KIND)
    return {
        "app_type": app_type,
        "kind": kind,
        "label": label,
        "title": payload.direct("title"),
        "description": payload.direct("des", "description"),
        "source": payload.direct("sourcedisplayname", "appname"),
        "source_username": payload.direct("sourceusername"),
        "url": payload.direct("url"),
        "thumb_url": payload.direct("thumburl", "cdnthumburl"),
    }


def parse_app_message(content: str | bytes | None, raw_type=0, name_resolver=None) -> dict:
    """Return stable metadata for a WeChat ``local_type=49`` app message.

    ``name_resolver`` 可把引用消息里的 wxid 转成通讯录备注；未提供时只使用
    XML 自带的 displayname，绝不把群聊 ID 当成人名。
    """
    payload = _Payload(content)
    xml_type = _integer(payload.direct("type"))
    app_type = xml_type or _raw_subtype(raw_type)
    result = _base_result(app_type, payload)
    kind = result["kind"]

    if kind == "music":
        result["artist"] = result["description"]
        result["url"] = _first(
            payload.direct("dataurl"),
            payload.direct("lowdataurl"),
            result["url"],
        )
        result["thumb_url"] = _first(
            payload.direct("songalbumurl", "mvcoverurl"),
            result["thumb_url"],
        )

    elif kind == "file":
        result["file_name"] = result["title"]
        result["file_ext"] = payload.direct("fileext")
        result["file_size"] = _integer(payload.direct("totallen"))
        result["file_md5"] = payload.direct("md5", "filemd5", "file_md5")

    elif kind == "mini_program":
        weapp = payload.nested_node("weappinfo", "wxaappinfo")
        result["mini_program_username"] = payload.nested_text(weapp, "username")
        result["mini_program_appid"] = payload.nested_text(weapp, "appid")
        result["page_path"] = payload.nested_text(weapp, "pagepath", "path")
        result["thumb_url"] = _first(
            payload.nested_text(weapp, "weappiconurl", "iconurl"),
            result["thumb_url"],
        )

    elif kind == "finder":
        finder = payload.nested_node("finderfeed")
        finder_desc = payload.nested_text(finder, "desc", "description")
        nickname = payload.nested_text(finder, "nickname", "findernickname")
        result["finder_username"] = payload.nested_text(
            finder, "username", "finderusername"
        )
        result["object_id"] = payload.nested_text(finder, "objectid")
        result["object_nonce_id"] = payload.nested_text(finder, "objectnonceid")
        result["description"] = _first(finder_desc, result["description"])
        result["source"] = _first(nickname, result["source"], "视频号")
        result["url"] = _first(
            result["url"],
            payload.nested_text(finder, "url", "playurl", "dataurl"),
        )
        result["thumb_url"] = _first(
            payload.nested_text(finder, "coverurl", "thumburl", "avatar"),
            result["thumb_url"],
        )
        if not result["title"] or _is_placeholder_title(result["title"]):
            result["title"] = result["description"]

    elif kind == "finder_live":
        live = payload.nested_node("finderlive")
        nickname = payload.nested_text(live, "nickname", "findernickname")
        result["finder_username"] = payload.nested_text(
            live, "finderusername", "username"
        )
        result["live_id"] = payload.nested_text(live, "liveid", "finderliveid")
        result["object_id"] = payload.nested_text(live, "objectid")
        result["description"] = _first(
            payload.nested_text(live, "desc", "description"),
            result["description"],
        )
        result["source"] = _first(nickname, result["source"], "视频号")
        result["thumb_url"] = _first(
            payload.nested_text(live, "coverurl", "headurl", "avatar"),
            result["thumb_url"],
        )
        if not result["title"] or _is_placeholder_title(result["title"]):
            result["title"] = result["description"]

    elif kind == "quote":
        refer = payload.nested_node("refermsg")
        original_name = _first_field(refer, "displayname")
        chat_user = _first_field(refer, "chatusr")
        from_user = _first_field(refer, "fromusr")
        # 群聊里 fromusr 往往是 50523…@chatroom，chatusr 才是被引用人的 wxid。
        if _is_group_id(chat_user):
            chat_user = ""
        if _is_group_id(from_user):
            from_user = ""
        resolved = ""
        if name_resolver and chat_user:
            candidate = _clean(name_resolver(chat_user))
            if candidate and candidate != chat_user and not _is_group_id(candidate):
                resolved = candidate
        sender = resolved or original_name or chat_user or from_user
        if resolved and original_name and resolved != original_name:
            sender = f"{resolved}（当时：{original_name}）"
        result["quoted_sender"] = sender
        result["quoted_content"] = _first_field(refer, "content")
        result["quoted_type"] = _integer(_first_field(refer, "type"))

    elif kind == "group_solitaire":
        # type=53 群接龙：微信把「#接龙 + 主题 + 编号条目」整段放在 <title>，
        # 部分版本改放 <solitaire>/<content> 或 <des>。三段都取，选最长的一段，
        # 并按「1. xxx」拆出条目，便于统计报名/接龙人数，不改写原文。
        body = _first(
            payload.direct("title"),
            payload.direct("des", "description"),
        )
        nested = payload.nested_node("solitaire", "solitaireinfo", "content")
        nested_text = _node_text(nested) if nested is not None else ""
        if len(nested_text) > len(body):
            body = nested_text
        result["title"] = _first(result["title"], "群接龙")
        result["description"] = body if body != result["title"] else ""
        items = []
        for line in body.splitlines():
            match = re.match(r"^\s*\d+\s*[.、．)）:：]?\s*(.+)$", _clean(line))
            if match and match.group(1).strip():
                items.append(match.group(1).strip())
        result["solitaire_items"] = items
        result["solitaire_item_count"] = len(items)
        # 接龙 URL 只是拉起小程序的入口，不是可校验的阅读正文，按群公告同样处理。
        result["url"] = ""
        result["thumb_url"] = ""

    elif kind == "group_notice":
        # type=87：<url> 是「请升级微信」占位链接，真正的公告在
        # <textannouncement>，或 <announcement> CDATA 里的 datadesc。
        notice = _clean(payload.direct("textannouncement"))
        if not notice:
            announcement = _direct_node(payload.app, "announcement")
            raw = "".join(announcement.itertext()).strip() if announcement is not None else ""
            try:
                inner = ET.fromstring(raw)
            except ET.ParseError:
                inner = None
            parts = []
            if inner is not None:
                for node in inner.iter():
                    if _local_name(node.tag) != "dataitem":
                        continue
                    if node.get("datatype") not in ("1", None, ""):
                        continue
                    value = _first(_direct_text(node, "datadesc"), _direct_text(node, "datatitle"))
                    if value and value not in parts:
                        parts.append(value)
            notice = "\n".join(parts)
        result["title"] = _first(result["title"], "群公告")
        result["description"] = notice
        # 不把升级占位链接或 announcement 里的 CDN 访问材料写进阅读文件。
        result["url"] = ""
        result["thumb_url"] = ""

    elif kind == "payment":
        result["description"] = _first(
            payload.direct("feedesc", "pay_memo", "sendertitle", "receivertitle"),
            result["description"],
        )
        # 转账卡片的 <des> 常夹带「请升级至最新版本」与升级 URL，
        # 这两段是微信的客户端提示，不是聊天正文，不能进阅读文件。
        result["description"] = _strip_upgrade_boilerplate(result["description"])
        result["title"] = _strip_upgrade_boilerplate(result["title"])
        result["url"] = ""

    elif kind == "red_packet":
        result["description"] = _first(
            payload.direct("sendertitle", "receivertitle", "wishing"),
            result["description"],
        )

    result["summary"] = format_app_message(result)
    return result


def format_app_message(data: dict, include_url: bool = True) -> str:
    """Build a concise, loss-resistant human-readable summary."""
    kind = data.get("kind", "app_message")
    title = _clean(data.get("title"))
    description = _clean(data.get("description"))
    source = _clean(data.get("source"))
    url = _clean(data.get("url")) if include_url else ""

    if kind == "quote":
        quoted_sender = _clean(data.get("quoted_sender"))
        quoted_content = _clean(data.get("quoted_content"))
        base = title
        if quoted_sender or quoted_content:
            quote = f"{quoted_sender}: {quoted_content}".strip(": ")
            base = f"{base} [↩ {quote}]".strip()
        return base

    parts = []
    if title:
        parts.append(title)
    if description and description != title:
        parts.append(description)
    if source and source not in parts:
        parts.append(f"来源：{source}")

    if kind == "file":
        file_size = _human_size(str(data.get("file_size", "")))
        file_ext = _clean(data.get("file_ext"))
        detail = " / ".join(value for value in (file_ext, file_size) if value)
        if detail:
            parts.append(detail)
    elif kind == "mini_program":
        page_path = _clean(data.get("page_path"))
        if page_path:
            parts.append(f"页面：{page_path}")

    if include_url and url:
        parts.append(url)
    if not parts:
        app_type = _integer(data.get("app_type"))
        return f"类型 {app_type}" if app_type else "未识别分享内容"
    return " | ".join(dict.fromkeys(parts))
