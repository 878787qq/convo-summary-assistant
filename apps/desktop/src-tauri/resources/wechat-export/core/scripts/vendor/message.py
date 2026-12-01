# Derived from wechat-decrypt/message.py (MIT); database-dependent sender detection removed.
"""Message formatting, type mapping, and sender detection."""
from datetime import datetime
from functools import lru_cache
import html
import re
import xml.etree.ElementTree as ET


MSG_TYPES = {
    "1": "文本", "3": "图片", "34": "语音", "42": "名片",
    "43": "视频", "47": "表情", "48": "位置", "49": "链接/文件",
    "50": "通话", "10000": "系统消息", "10002": "撤回",
}

SYSTEM_EVENTS = {
    "pat": "拍一拍",
    "recall": "撤回",
    "group_join": "加入群聊",
    "group_remove": "移出群聊",
    "group_leave": "退出群聊",
    "group_rename": "修改群名",
    "group_notice": "群公告",
    "group_admin": "群管理员",
    "group_owner": "群主变更",
    "group_disband": "解散群聊",
    "friend_added": "添加好友",
    "red_packet": "红包",
    "payment": "转账/收款",
    "call": "通话",
    "chat_pinned": "置顶",
    "system": "系统消息",
}

_SYSTEM_RULES = (
    ("pat", ("拍了拍", "拍一拍")),
    ("recall", ("撤回了一条消息", "撤回了")),
    ("group_disband", ("解散该群聊", "解散了群聊", "群聊已解散")),
    ("group_remove", ("移出群聊", "移除群聊")),
    ("group_leave", ("退出群聊", "退出了群聊", "已退出群聊")),
    ("group_join", ("加入群聊", "加入了群聊", "进入群聊")),
    ("group_rename", ("修改群名", "群名改为", "修改群聊名称", "群聊名称修改为")),
    ("group_notice", ("群公告", "发布了新公告")),
    ("group_admin", ("群管理员", "设为管理员", "设置成为管理员", "取消管理员")),
    ("group_owner", ("成为新群主", "转让群主", "群主已转让")),
    ("friend_added", ("你已添加了", "朋友验证", "添加你为朋友")),
    ("red_packet", ("红包",)),
    ("payment", ("转账", "收款", "付款")),
    ("call", ("通话", "语音聊天", "视频聊天")),
    ("chat_pinned", ("置顶",)),
)

_XML_EVENT_TYPES = {
    "pat": "pat",
    "revokemsg": "recall",
}

_SYSTEM_EVENT_ALIASES = {
    "拍了拍": "pat",
    "拍一拍": "pat",
    "撤回": "recall",
    "进群": "group_join",
    "入群": "group_join",
    "加群": "group_join",
    "移出群聊": "group_remove",
    "退群": "group_leave",
    "群名": "group_rename",
    "公告": "group_notice",
    "管理员": "group_admin",
    "群主": "group_owner",
    "解散": "group_disband",
    "好友": "friend_added",
    "红包": "red_packet",
    "转账": "payment",
    "收款": "payment",
    "通话": "call",
    "置顶": "chat_pinned",
}

_ZSTD_MAGIC = b"\x28\xb5\x2f\xfd"
_SENDER_PREFIX = re.compile(r"^[^\s:]{1,60}:[\n ]")


def _local_tag(tag) -> str:
    return str(tag).rsplit("}", 1)[-1].lower()


def _named_leaf(node, *names: str) -> str:
    """按字段名优先级取叶子文本，而不是按 XML 文档顺序。"""
    for name in names:
        for child in node.iter():
            if _local_tag(child.tag) == name.lower() and len(child) == 0:
                value = (child.text or "").strip()
                if value:
                    return html.unescape(value)
    return ""


def _first_leaf(node) -> str:
    for child in node.iter():
        if len(child) == 0:
            value = (child.text or "").strip()
            if value:
                return html.unescape(value)
    return ""


def _template_variables(root) -> dict[str, str]:
    """微信 4.x sysmsgtemplate 用 $name$ 占位，变量值在 link_list/link[@name]。"""
    variables = {}
    for node in root.iter():
        if _local_tag(node.tag) != "link":
            continue
        name = (node.attrib.get("name") or "").strip()
        if not name:
            continue
        if (node.attrib.get("type") or "").strip().lower() == "link_profile":
            # 成员链接优先显示昵称；只有 wxid 时再用账号名兜底。
            value = _named_leaf(node, "nickname", "username")
        else:
            value = _named_leaf(node, "plain", "nickname", "title", "content")
        if not value:
            value = _first_leaf(node)
        if value:
            variables.setdefault(name, value)
    return variables


def _substitute_template(text: str, variables: dict[str, str], fields: dict[str, str]) -> str:
    """同时兼容 4.x 的 $name$ 与旧版 ${name}；查不到值时保留占位符原文。"""
    def replace(match):
        key = match.group(1) or match.group(2)
        return variables.get(key) or fields.get(key) or match.group(0)

    return re.sub(r"\$([A-Za-z0-9_]+)\$|\$\{([A-Za-z0-9_]+)\}", replace, text)


def _extract_xml_system_text(content: str) -> tuple[str, str]:
    try:
        root = ET.fromstring(content)
    except ET.ParseError:
        for tag in ("replacemsg", "template", "content", "title"):
            match = re.search(
                rf"<{tag}>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?</{tag}>",
                content,
            )
            if match:
                text = html.unescape(match.group(1)).strip()
                return "", _substitute_template(text, {}, {}).strip()
        return "", ""

    xml_type = root.attrib.get("type", "").strip().lower()
    fields = {}
    for node in root.iter():
        value = (node.text or "").strip()
        if value and len(node) == 0:
            fields.setdefault(_local_tag(node.tag), html.unescape(value))
    variables = _template_variables(root)

    text = ""
    for tag in ("replacemsg", "template", "content", "title"):
        if fields.get(tag):
            text = fields[tag]
            break
    if text:
        text = _substitute_template(text, variables, fields)
    return xml_type, text.strip()


_VOIP_RESULT_LABELS = {
    "未应答": "未接听",
    "无人接听": "未接听",
    "对方已拒绝": "已拒绝",
    "已拒绝": "已拒绝",
    "已取消": "已取消",
    "已在其它设备接听": "已在其它设备接听",
    "已在其他设备接听": "已在其它设备接听",
    "对方忙": "对方忙",
    "忙线": "对方忙",
}


def parse_voip_message(content: str | bytes | None) -> dict[str, str]:
    """把微信 4.x 的 voipmsg XML 压成一句可读正文。

    微信 4.x 把通话消息（local_type=50）存成整段 ``<voipmsg>`` XML，
    之前没有解析分支，原始 XML 会直接出现在软件时间轴里。这里只取
    ``<msg>`` 的结果文案与 ``<business>`` 的语音/视频标记，其余标识、
    roomid、时间戳等材料一律不进入正文。
    """
    if content is None:
        return {"text": "[通话]", "result": "", "mode": ""}
    text = content.decode("utf-8", errors="replace") if isinstance(content, bytes) else str(content)
    text = html.unescape(text).strip("\x00\r\n ")
    # 聊天正文来自不可信历史数据库：拒绝 DTD/实体声明，限制长度后再解析。
    if len(text) > 20000 or any(marker in text.lower() for marker in ("<!doctype", "<!entity")):
        return {"text": "[通话]", "result": "", "mode": ""}
    try:
        root = ET.fromstring(text)
    except ET.ParseError:
        root = None

    result = ""
    mode = ""
    duration = ""
    if root is not None:
        # <msg><![CDATA[未应答]]></msg> 是微信 4.x 的结果文案。
        for node in root.iter():
            tag = _local_tag(node.tag)
            value = (node.text or "").strip()
            if not value:
                continue
            if tag == "msg" and not result:
                result = html.unescape(value)
            elif tag == "business" and not mode:
                # 1=视频，2=语音；不认识的值不猜。
                mode = {"1": "视频通话", "2": "语音通话"}.get(value, "")
            elif tag == "duration" and not duration:
                try:
                    seconds = int(value)
                except ValueError:
                    seconds = 0
                if seconds > 0:
                    minutes, remain = divmod(seconds, 60)
                    duration = f"{minutes}分{remain:02d}秒" if minutes else f"{seconds}秒"
    if not result:
        # XML 结构变化时仍给一句人话，绝不把原文塞回时间轴。
        result = ""

    parts = [mode or "通话"]
    if result:
        parts.append(_VOIP_RESULT_LABELS.get(result, result))
    elif duration:
        parts.append("已接通")
    if duration:
        parts.append(duration)
    return {"text": " · ".join(parts), "result": result, "mode": mode}


# 微信「拍一拍」正文形如： “鞋子会飞” 拍了拍 “李琪骏（熊大）” 说请我喝百香果
# 这类消息在部分数据库里 local_type=49（appmsg 卡片）而非 10000，导致导出时被当成
# 分享卡片、sender 为空，前端误报「未解析的发送方」。用正文特征统一识别。
_PAT_TEXT_RE = re.compile(r"[“\"']\s*([^”\"']{1,40}?)\s*[”\"']\s*拍了拍\s*[“\"']")


def is_pat_message(text: str | bytes | None) -> bool:
    """True if the decoded body is a WeChat pat (拍一拍) system notice."""
    if not text:
        return False
    value = text.decode("utf-8", errors="replace") if isinstance(text, bytes) else str(text)
    return bool(_PAT_TEXT_RE.search(html.unescape(value)))


def parse_system_message(
    content: str | bytes | None,
    default_event: str = "",
) -> dict[str, str]:
    """Return a stable event code, display label, and readable system text."""
    if content is None:
        text = ""
    elif isinstance(content, bytes):
        text = content.decode("utf-8", errors="replace")
    else:
        text = str(content)
    text = html.unescape(text).strip("\x00\r\n ")
    xml_type = ""
    if re.match(r"^(?:<\?xml[\s\S]*?\?>\s*)?<[^\s>]+", text):
        parsed_type, parsed_text = _extract_xml_system_text(text)
        if parsed_type or parsed_text:
            xml_type = parsed_type
            if parsed_text:
                text = parsed_text

    event = _XML_EVENT_TYPES.get(xml_type, "")
    if not event:
        for candidate, needles in _SYSTEM_RULES:
            if any(needle in text for needle in needles):
                event = candidate
                break
    event = event or (default_event if default_event in SYSTEM_EVENTS else "system")
    return {"event": event, "label": SYSTEM_EVENTS[event], "text": text}


def normalize_system_event_filter(value: str) -> str:
    """Map a stable event code or common Chinese label to an event code."""
    normalized = value.strip().lower()
    if not normalized:
        return ""
    if normalized in SYSTEM_EVENTS:
        return normalized
    for code, label in SYSTEM_EVENTS.items():
        if normalized == label.lower():
            return code
    return _SYSTEM_EVENT_ALIASES.get(value.strip(), normalized)


def extract_text_from_blob(data: bytes) -> str:
    """Extract UTF-8 text from a WeChat 4.x container when zstd decoding fails."""
    offsets = [10, *(offset for offset in range(min(16, len(data))) if offset != 10)]
    for offset in offsets:
        chunk = data[offset:].split(b"\x01\x00", 1)[0]
        try:
            text = chunk.decode("utf-8")
        except UnicodeDecodeError:
            continue
        text = "".join(
            char for char in text
            if char in "\r\n\t" or ord(char) >= 32 and ord(char) != 127
        ).strip()
        if not text or not any(char.isalnum() for char in text):
            continue
        printable = sum(char.isprintable() or char in "\r\n\t" for char in text)
        if printable / len(text) >= 0.85:
            return text
    return ""


@lru_cache(maxsize=1)
def _zstd_decompressors() -> tuple:
    backends = []
    try:
        import zstd

        backends.append(zstd.decompress)
    except ImportError:
        pass
    try:
        import zstandard

        backends.append(zstandard.ZstdDecompressor().decompress)
    except ImportError:
        pass
    try:
        import pyzstd

        backends.append(pyzstd.decompress)
    except ImportError:
        pass

    return tuple(backends)


def _decompress_zstd(data: bytes) -> bytes:
    backends = _zstd_decompressors()

    error = None
    for decompress in backends:
        try:
            return decompress(data)
        except Exception as exc:
            error = exc
    if error is not None:
        raise error
    raise RuntimeError("zstd decompressor is unavailable")


def has_zstd_decoder() -> bool:
    return bool(_zstd_decompressors())


def decode_message_content(content: str | bytes | bytearray | None) -> str:
    """Decode one WeChat message body and remove its group-sender envelope."""
    compressed = False
    if content is None:
        return ""
    if isinstance(content, str):
        text = content
    elif isinstance(content, (bytes, bytearray)):
        raw = bytes(content)
        compressed = raw.startswith(_ZSTD_MAGIC)
        if compressed:
            try:
                raw = _decompress_zstd(raw)
            except Exception:
                text = extract_text_from_blob(raw)
            else:
                text = raw.decode("utf-8", errors="replace")
        else:
            text = raw.decode("utf-8", errors="replace")
    else:
        text = str(content)

    prefix = _SENDER_PREFIX.match(text)
    if prefix and (compressed or prefix.group(0).startswith("wxid_")):
        text = text[prefix.end():]
    return text


def decode_message_hex(value: str | None) -> str:
    """Decode a hexadecimal ``message_content`` value."""
    if not value:
        return ""
    return decode_message_content(bytes.fromhex(value))


_my_sender_id_cache: int | None = None
_my_sender_id_detected: bool = False








_CARD_ATTR_RE = re.compile(r'(?:nickname|name|displayname|title)\s*=\s*"([\s\S]*?)"', re.I)
_CARD_USER_RE = re.compile(r'(?:username|alias|wechatid)\s*=\s*"([\s\S]*?)"', re.I)


def parse_contact_card(content: str | bytes | None) -> dict[str, str]:
    """把微信名片(local_type=42)的整段 XML 压成一句可读正文。

    微信 4.x 名片正文形如 <msg bigheadimgurl="..." username="...@stranger"
    nickname="食号阿叔" fullypy="..." .../>，头像 URL、@stranger 账号、拼音等
    都是材料，不该进阅读文件；只保留昵称与「个人名片」文案。解析失败时返回空 text。
    """
    if content is None:
        return {"text": "", "nickname": "", "username": ""}
    text = content.decode("utf-8", errors="replace") if isinstance(content, (bytes, bytearray)) else str(content)
    text = text.strip()
    if not text or "<msg" not in text.lower():
        return {"text": "", "nickname": "", "username": ""}

    nickname = ""
    username = ""
    try:
        root = ET.fromstring(text if text.lstrip().startswith("<") else f"<root>{text}</root>")
        for node in root.iter():
            if not nickname:
                for key in ("nickname", "name", "displayname", "title"):
                    value = (node.attrib.get(key) or "").strip()
                    if value:
                        nickname = html.unescape(value)
                        break
            if not username:
                for key in ("username", "alias", "wechatid"):
                    value = (node.attrib.get(key) or "").strip()
                    if value:
                        username = html.unescape(value)
                        break
            if not nickname:
                value = _named_leaf(node, "nickname", "name", "title")
                if value:
                    nickname = value
    except ET.ParseError:
        # 属性里含未转义字符时退化为正则，只认nickname，绝不输出整段 XML。
        pass

    if not nickname:
        match = _CARD_ATTR_RE.search(text)
        if match:
            nickname = html.unescape(match.group(1).strip())
    if not username:
        match = _CARD_USER_RE.search(text)
        if match:
            username = html.unescape(match.group(1).strip())

    if not nickname:
        return {"text": "", "nickname": "", "username": username}
    label = f"{nickname} · 个人名片"
    return {"text": label, "nickname": nickname, "username": username}


def format_time(ts: str | int) -> str:
    """Format unix timestamp to readable string."""
    try:
        t = int(ts)
        if t > 0:
            return datetime.fromtimestamp(t).strftime("%Y-%m-%d %H:%M:%S")
    except (ValueError, TypeError, OSError):
        pass
    return "未知时间"


def normalize_type(raw_type: str) -> str:
    """Normalize local_type for MSG_TYPES lookup.

    WeChat Mac uses high bits for subtypes; extract low 16 bits.
    """
    try:
        return str(int(raw_type) & 0xFFFF) if raw_type else ""
    except (ValueError, TypeError):
        return raw_type
