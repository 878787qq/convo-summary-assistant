"""Windows 微信 4.x 本机「已缓存」媒体的只读提取。

边界（不可放宽）：
- 只读取用户明确选定账号目录内的缓存文件；不扫描其它位置，不联网，不补云端原图。
- 消息体里的 aeskey / CDN 地址 / packed_info 只在内存里当匹配线索，绝不写进导出文件、
  事件或日志；媒体密钥同样只在内存里，不落盘。
- 输出文件名完全由程序生成；聊天内容里的文件名只作为展示文本，不参与路径构造。
- 解密结果必须通过魔数与容器结构校验；无法识别或未取得密钥时明确记为 failed，
  绝不写入坏文件，也绝不把 missing 冒充 exported。

格式说明：解码器按公开常见的 V0/V1（单字节 XOR）、V2（AES-128-ECB 头部 +
XOR 尾部）、明文容器、wxgf 动图、SILK 语音实现，并且每一种都必须通过完整性校验。
微信 3.x 与 4.x 的缓存目录、加密方式完全不同：4.x 的账号级密钥由 wechat4_media
在本机判定式推导（只在内存），图片是 V2 .dat、表情是 AES-128-CBC，解密后多为 wxgf。
未取得密钥或布局不支持时明确报 key_unavailable / unsupported_layout，而不是猜测后宣称成功。
"""
from __future__ import annotations

import hashlib
from pathlib import Path
import re
import struct
import xml.etree.ElementTree as ET

try:  # 生产依赖 pycryptodome 已随包提供；缺库时 V2 明确不可用而不是崩溃。
    from Crypto.Cipher import AES
except ImportError:  # pragma: no cover - 合成环境始终安装
    AES = None

try:  # 4.x 支持是可选能力；模块缺失时保持 3.x 行为并如实报告。
    import wechat4_media
except ImportError:  # pragma: no cover
    wechat4_media = None

MAX_CANDIDATE_FILES = 30_000
MAX_MEDIA_ITEMS = 20_000
MAX_FILE_BYTES = 512 * 1024 * 1024
MAX_INDEX_DEPTH = 6
# 内容 md5 回退索引的单次哈希预算：只在本机选定账号目录内读取，2 GiB 足够覆盖
# 绝大多数账号的媒体缓存；超限文件跳过并如实记为 missing，不猜测也不联网。
MAX_CONTENT_HASH_BYTES = 2 * 1024 * 1024 * 1024

KIND_LABELS = {
    "image": "图片", "sticker": "表情", "voice": "语音", "video": "视频", "file": "文件",
}
DEFAULT_KINDS = ("image", "sticker", "voice", "video", "file")
TYPE_TO_KIND = {"3": "image", "47": "sticker", "34": "voice", "43": "video"}
FORWARD_TO_KIND = {"2": "image", "3": "voice", "4": "video", "8": "file"}

# 文档类附件单独放 files/，不与图片/视频/语音混在 media/：
# 资源管理器里一眼能分开「可直接预览的媒体」和「需要 Word/Excel/PDF 阅读器打开的文档」，
# 也方便用户按类型备份或清理。其余未知扩展名仍走 media/，不丢弃。
DOCUMENT_SUFFIXES = {
    ".doc", ".docx", ".docm", ".dot", ".dotx",
    ".xls", ".xlsx", ".xlsm", ".csv", ".ods",
    ".ppt", ".pptx", ".pptm", ".odp",
    ".pdf", ".rtf", ".txt", ".md", ".epub", ".odt",
    ".zip", ".rar", ".7z",
}


def attachment_folder(ext: str) -> str:
    """按扩展名决定附件写入哪个子目录：文档进 files/，其余进 media/。"""
    return "files" if (ext or "").lower() in DOCUMENT_SUFFIXES else "media"

# 候选缓存目录全部相对于「用户明确选定的账号目录」，绝不跨账号或跨盘扫描。
# 前两组是微信 3.x 布局，后一组是 4.x（xwechat_files/<wxid>/...）布局。
CACHE_SUBDIRS = (
    "msg/attach", "msg/file", "msg/image", "msg/img", "msg/video", "msg/voice",
    "msg/emoji", "msg/migrate", "msg/media", "msg/download",
    "FileStorage/Image", "FileStorage/Video", "FileStorage/File",
    "FileStorage/Voice", "FileStorage/Cache", "FileStorage/MsgAttach",
    # 4.x：表情缓存按内容 md5 命名，没有扩展名；cache 下按月份/Emoticon 分桶。
    "business/emoticon", "cache",
)

# (魔数, 扩展名, 格式名)。顺序即优先级；ftyp/wxgf 由专用分支处理。
_MAGIC_TABLE = (
    (b"\xff\xd8\xff", ".jpg", "jpeg"),
    (b"\x89PNG\r\n\x1a\n", ".png", "png"),
    (b"GIF87a", ".gif", "gif"),
    (b"GIF89a", ".gif", "gif"),
    (b"BM", ".bmp", "bmp"),
    (b"II*\x00", ".tif", "tiff"),
    (b"MM\x00*", ".tif", "tiff"),
    (b"%PDF-", ".pdf", "pdf"),
    (b"PK\x03\x04", ".zip", "zip"),
    (b"Rar!\x1a\x07", ".rar", "rar"),
    (b"7z\xbc\xaf'\x1c", ".7z", "7z"),
    (b"\x1f\x8b", ".gz", "gzip"),
    (b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1", ".doc", "ole"),
    (b"#!SILK_V3", ".silk", "silk"),
    (b"#!AMR\n", ".amr", "amr"),
    (b"ID3", ".mp3", "mp3"),
    (b"OggS", ".ogg", "ogg"),
    (b"fLaC", ".flac", "flac"),
    (b"\x00\x00\x00\x1cftyp", ".mp4", "mp4"),
    (b"\x00\x00\x00\x18ftyp", ".mp4", "mp4"),
    (b"\x00\x00\x00\x20ftyp", ".mp4", "mp4"),
    (b"\x1aE\xdf\xa3", ".mkv", "matroska"),  # MKV / WebM
    (b"FLV\x01", ".flv", "flv"),
    (b"\x30\x26\xb2\x75\x8e\x66\xcf\x11\xa6\xd9\x00\xaa\x00\x62\xce\x6c", ".wmv", "asf"),
)

# 只用于识别，绝不会作为输出文件名的一部分。
_SAFE_DISPLAY = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_HEX32_64 = re.compile(r"[0-9a-fA-F]{32,64}")
_IDENTIFIER = re.compile(r"[0-9a-fA-F]{16,64}|[A-Za-z0-9_\-]{8,64}")


def safe_display_name(value: str, fallback: str = "") -> str:
    """聊天内容中的文件名只做展示文本净化，绝不参与路径构造。"""
    cleaned = _SAFE_DISPLAY.sub("_", str(value or "")).strip(" .")[:120]
    return cleaned or fallback


def identify_format(data: bytes, allow_opaque: bool = False) -> tuple[str, str] | None:
    """返回 (扩展名, 格式名)；只认可能独立识别的容器。

    allow_opaque 只对「文件/视频」类且扩展名不是 .dat 的本机缓存启用：
    未知格式按二进制原样导出，绝不对加密/无法识别的 .dat 猜测内容。
    """
    if len(data) < 8:
        return None
    if data.startswith(b"wxgf"):
        return ".wxgf", "wxgf"
    if data[4:8] == b"ftyp":
        return ".mp4", "mp4"
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return ".webp", "webp"
    if data.startswith(b"RIFF") and data[8:12] == b"WAVE":
        return ".wav", "wav"
    if data.startswith(b"RIFF") and data[8:12] == b"AVI ":
        return ".avi", "avi"
    if len(data) > 188 and data[0] == 0x47 and data[188] == 0x47:
        return ".ts", "mpegts"
    if data[:2] in (b"\xff\xfb", b"\xff\xf3", b"\xff\xf2"):
        return ".mp3", "mp3"
    if len(data) > 262 and data[257:262] == b"ustar":
        return ".tar", "tar"
    # 微信语音常见的 1 字节前缀；识别但输出时剥掉，方便播放器读取。
    if data[1:10] == b"#!SILK_V3":
        return ".silk", "silk_prefixed"
    for magic, ext, fmt in _MAGIC_TABLE:
        if data.startswith(magic):
            return ext, fmt
    if allow_opaque:
        return ".bin", "binary"
    return None


def verify_container(data: bytes, fmt: str, allow_opaque: bool = False) -> bool:
    """完整性校验：不只认头，还要检查结尾/长度结构，避免写入被截断的坏文件。"""
    found = identify_format(data, allow_opaque)
    if found is None or found[1].replace("_prefixed", "") != fmt.replace("_prefixed", ""):
        return False
    if len(data) < 16:
        return False
    if fmt == "jpeg":
        return data.rstrip(b"\x00").endswith(b"\xff\xd9")
    if fmt == "png":
        return b"IEND" in data[-16:]
    if fmt == "gif":
        return data.endswith(b"\x3b")
    if fmt in {"webp", "wav"}:
        return int.from_bytes(data[4:8], "little") <= len(data) <= int.from_bytes(data[4:8], "little") + 9
    return True


def normalize_bytes(data: bytes, fmt: str, ext: str) -> tuple[bytes, str, str]:
    """规范化容器；PK 家族按展示名细化扩展名。

    SILK 必须保持原始字节：微信语音的 ``\\x02#!SILK_V3`` 头里，那个 0x02 是
    SILK v3 容器规范的头部长度标记，不是微信额外加的前缀。剥掉之后
    silk-wasm / 官方解码器一律报 silk decoding failure，导出的文件也就放不出声。
    这里只统一扩展名与格式名，字节原样保留。
    """
    if fmt in {"silk", "silk_prefixed"}:
        return data, ".silk", "silk"
    return data, ext, fmt


def refine_extension(data: bytes, ext: str, fmt: str, display_name: str,
                     source_name: str = "") -> str:
    if fmt == "binary":
        # 未知容器：沿用本机缓存文件自身的扩展名，便于系统关联程序打开。
        suffix = Path(source_name or safe_display_name(display_name)).suffix.lower()
        if re.fullmatch(r"\.[a-z0-9]{1,12}", suffix) and suffix != ".dat":
            return suffix
    if fmt == "zip":
        suffix = Path(safe_display_name(display_name)).suffix.lower()
        if suffix in {".docx", ".xlsx", ".pptx", ".apk", ".jar", ".odt"}:
            return suffix
        if b"[Content_Types].xml" in data[:2048]:
            return ".docx"
    return ext


# ---------------------------------------------------------------------------
# 解码器：每个都只有在完整性校验通过后才返回数据
# ---------------------------------------------------------------------------

def decode_plain(raw: bytes, allow_opaque: bool = False) -> tuple[bytes, str] | None:
    found = identify_format(raw, allow_opaque)
    if found and verify_container(raw, found[1], allow_opaque):
        return raw, "plain" if found[1] != "binary" else "opaque"
    return None


def decode_xor(raw: bytes) -> tuple[bytes, str] | None:
    """V0/V1 .dat：单字节 XOR。密钥由已知魔数首字节反推，无需外部密钥。"""
    if len(raw) < 16:
        return None
    probes = [(b"\xff\xd8\xff", "jpeg"), (b"\x89PNG\r\n\x1a\n", "png"),
              (b"GIF89a", "gif"), (b"GIF87a", "gif"), (b"%PDF-", "pdf"),
              (b"PK\x03\x04", "zip"), (b"#!SILK_V3", "silk")]
    for magic, _label in probes:
        key = raw[0] ^ magic[0]
        if key == 0:
            continue
        head = bytes(byte ^ key for byte in raw[:len(magic)])
        if head != magic:
            continue
        plain = bytes(byte ^ key for byte in raw)
        found = identify_format(plain)
        if found and verify_container(plain, found[1]):
            return plain, f"xor-{key:02x}"
    return None


def _tail_xor_keys(raw: bytes, keys: list[bytes]) -> list[int]:
    """V2 尾部 XOR 密钥候选：由已知文件尾反推 + 密钥材料字节，绝不暴力全采纳。"""
    candidates = {0}
    if len(raw) >= 2:
        candidates.add(raw[-1] ^ 0xD9)  # JPEG EOI
    if len(raw) >= 3:
        candidates.add(raw[-2] ^ 0xFF)
    for key in keys:
        candidates.update(key[:4])
    return sorted(value for value in candidates if 0 <= value <= 255)


def decode_v2(raw: bytes, keys: list[bytes]) -> tuple[bytes, str] | None:
    """V2 .dat：AES-128-ECB 加密的开头块 + 单字节 XOR 的剩余部分。

    布局与密钥来源随微信版本变化；只有 AES 解出的头部能识别为容器、且拼接
    尾部后整体通过容器校验时才采纳。没有可用密钥时返回 None，由调用方记为
    key_unavailable，绝不猜测或伪造。
    """
    if AES is None or len(raw) < 32:
        return None
    head_len = min(len(raw), 1024) & ~15
    if head_len < 16:
        return None
    for key in keys:
        if len(key) not in (16, 24, 32):
            continue
        try:
            head = AES.new(key, AES.MODE_ECB).decrypt(raw[:head_len])
        except (ValueError, TypeError):
            continue
        found = identify_format(head)
        if not found:
            continue
        tail = raw[head_len:]
        for xor_key in _tail_xor_keys(tail or raw[:2], keys):
            decoded_tail = bytes(byte ^ xor_key for byte in tail)
            candidate = head + decoded_tail
            if verify_container(candidate, found[1]):
                return candidate, "v2-aes-128-ecb"
    return None


def key_candidates(hint: dict) -> list[bytes]:
    """仅从内存里的消息线索派生候选密钥（CDN aeskey / filekey / md5）。"""
    result: list[bytes] = []
    for field in ("aes_key", "file_key", "md5"):
        value = hint.get(field, "")
        if not isinstance(value, str) or not _HEX32_64.fullmatch(value):
            continue
        raw = bytes.fromhex(value)
        for candidate in (raw[:16], raw[:32]):
            if len(candidate) in (16, 32) and candidate not in result:
                result.append(candidate)
    return result


def decode_candidate(raw: bytes, keys: list[bytes], v4=None,
                     allow_opaque: bool = False) -> tuple[bytes | None, str, str]:
    """返回 (数据|None, 解码器, 失败原因)。任何情况下都不返回未经验证的数据。

    v4 是 wechat4_media 在本机判定式推导出的密钥；存在时优先按 4.x 布局解码，
    失败就明确报错，不再退回 3.x 的猜测式 V2。
    """
    decoded = decode_plain(raw, allow_opaque)
    if decoded is not None:
        return decoded[0], decoded[1], ""
    decoded = decode_xor(raw)
    if decoded is not None:
        return decoded[0], decoded[1], ""
    if v4 is not None:
        decoded = v4.decode(raw)
        if decoded is not None:
            return decoded[0], decoded[1], ""
        return None, "", "v4_key_or_layout_unavailable"
    if AES is None:
        return None, "", "aes_backend_unavailable"
    if not keys:
        return None, "", "key_unavailable"
    decoded = decode_v2(raw, keys)
    if decoded is not None:
        return decoded[0], decoded[1], ""
    return None, "", "unsupported_layout_or_key"


# ---------------------------------------------------------------------------
# 消息线索：只保留匹配所需的标识与展示名，绝不保留 URL / 正文
# ---------------------------------------------------------------------------

def _attributes(node: ET.Element) -> dict:
    return {str(key).lower(): str(value or "") for key, value in node.attrib.items()}


def _first(attrs: dict, *names: str) -> str:
    for name in names:
        if attrs.get(name):
            return attrs[name]
    return ""


def extract_hints(xml_text: str, kind: str, owner_key: str, local_id: int,
                  timestamp: int, chat_username: str, app_message: dict | None = None,
                  forward_index: int | None = None) -> list[dict]:
    """从单条消息 XML 中抽取媒体线索；结果只在内存中传给提取器。"""
    hint = {
        "kind": kind, "label": KIND_LABELS.get(kind, "其他"),
        "owner_key": owner_key, "local_id": local_id, "timestamp": timestamp,
        "chat_username": chat_username, "forward_index": forward_index,
        "md5": "", "file_key": "", "aes_key": "", "display_name": "",
        "size_hint": 0, "identifiers": [], "content_md5s": [],
        # 4.x 缩略图缓存不按消息 md5 命名，只能用这三项在解密后严格校验同一性。
        "thumb_length": 0, "thumb_width": 0, "thumb_height": 0,
    }
    attrs: dict = {}
    try:
        root = ET.fromstring(xml_text.strip())
    except (ET.ParseError, TypeError):
        root = None
    if root is not None:
        for node in root.iter():
            tag = node.tag.split("}")[-1].lower()
            if tag in {"img", "emoji", "videomsg", "voicemsg", "appattach", "cdnthumbaeskey"}:
                attrs.update(_attributes(node))
        # appmsg 常用嵌套文本而不是属性。
        for node in root.iter():
            tag = node.tag.split("}")[-1].lower()
            text = (node.text or "").strip()
            if tag in {"aeskey", "filekey", "md5", "filemd5"} and text:
                attrs.setdefault(tag, text)
            if tag in {"totallen", "length", "size"} and text.isdigit():
                hint["size_hint"] = max(hint["size_hint"], int(text))
        for key, field in (("cdnthumblength", "thumb_length"),
                           ("cdnthumbwidth", "thumb_width"),
                           ("cdnthumbheight", "thumb_height")):
            value = attrs.get(key, "")
            if value.isdigit():
                hint[field] = int(value)
        # 4.x 视频把正文长度写在 videomsg 的 length 属性里（不是子元素文本），
        # 旧逻辑只读 text 导致 size_hint 恒为 0，无法按体积预判内容 md5。
        # 只接受 video 类的 length 属性：语音的 length 属性常表示时长而非字节数。
        if kind == "video" and attrs.get("length", "").isdigit():
            hint["size_hint"] = max(hint["size_hint"], int(attrs["length"]))
    if app_message:
        hint["md5"] = str(app_message.get("file_md5") or "")
        hint["display_name"] = safe_display_name(str(app_message.get("file_name") or ""))
        hint["size_hint"] = int(app_message.get("file_size") or 0) or hint["size_hint"]
        hint["file_key"] = str(app_message.get("file_key") or "")
    hint["md5"] = hint["md5"] or _first(attrs, "md5", "filemd5", "imgmd5", "videomd5")
    hint["aes_key"] = _first(attrs, "aeskey", "cdnthumbaeskey", "cdnvideourlaeskey")
    hint["file_key"] = hint["file_key"] or _first(attrs, "filekey", "cdnfilekey", "packedinfo")
    if not hint["display_name"]:
        hint["display_name"] = safe_display_name(_first(attrs, "filename", "title", "name"),
                                                 fallback=KIND_LABELS.get(kind, "媒体"))
    # 只保留看起来像哈希/文件标识的短串，避免把 URL、正文或任意文本当线索。
    seen = set()
    for value in (hint["md5"], hint["file_key"], hint["aes_key"], hint["display_name"]):
        if not value:
            continue
        for match in _IDENTIFIER.findall(value):
            if len(match) >= 16 and match.lower() not in seen:
                seen.add(match.lower())
                hint["identifiers"].append(match.lower())
    # 4.x 把内容 md5 分散在 md5 / androidmd5 / externmd5 / originsourcemd5 等属性里，
    # 表情缓存文件名就是其中某个 md5。只收纯十六进制短串，绝不收 URL 或正文。
    if root is not None:
        for node in root.iter():
            for name, value in node.attrib.items():
                if not str(name).lower().endswith("md5"):
                    continue
                token = str(value or "").lower()
                if re.fullmatch(r"[0-9a-f]{16,64}", token) and token not in seen:
                    seen.add(token)
                    hint["identifiers"].append(token)
    hint["identifiers"] = hint["identifiers"][:12]
    # 4.x 视频/文件的缓存文件名是 CDN media id，与消息里的 md5 没有文件名关系；
    # 但消息里的 md5 / newmd5 / originsourcemd5 / rawmd5 是文件「内容」的 md5。
    # 单列一组严格的内容 md5 候选，供按内容哈希匹配缓存文件（仍是内存线索，不落盘）。
    content_md5s: list[str] = []

    def add_content_md5(value: object) -> None:
        token = str(value or "").lower()
        if re.fullmatch(r"[0-9a-f]{32}", token) and token not in content_md5s:
            content_md5s.append(token)

    add_content_md5(hint.get("md5"))
    if root is not None:
        for node in root.iter():
            for name, value in node.attrib.items():
                # 只认明确的 md5 语义字段；aeskey / cdnurl 等绝不参与内容哈希匹配。
                if str(name).lower() in {"md5", "newmd5", "rawmd5", "originsourcemd5",
                                         "androidmd5", "externmd5", "filemd5", "imgmd5",
                                         "videomd5", "source_md5"}:
                    add_content_md5(value)
    if app_message:
        add_content_md5(app_message.get("file_md5"))
    hint["content_md5s"] = content_md5s[:8]
    return [hint]


# ---------------------------------------------------------------------------
# 缓存索引与匹配：精确标识优先，绝不猜测式错配
# ---------------------------------------------------------------------------

def build_cache_index(account_root: Path, on_event=None) -> tuple[list[Path], dict[str, list[Path]]]:
    """只读枚举选定账号目录下的缓存文件；限制深度、数量并拒绝符号链接。"""
    root = account_root.resolve()
    files: list[Path] = []
    by_token: dict[str, list[Path]] = {}

    def add_token(token: str, path: Path) -> None:
        bucket = by_token.setdefault(token.lower(), [])
        if len(bucket) < 12 and path not in bucket:
            bucket.append(path)

    for relative in CACHE_SUBDIRS:
        base = root / relative
        if not base.is_dir():
            continue
        for path in base.rglob("*"):
            if len(files) >= MAX_CANDIDATE_FILES:
                break
            try:
                rel_parts = path.relative_to(base).parts
                if len(rel_parts) > MAX_INDEX_DEPTH or not path.is_file() or path.is_symlink():
                    continue
                resolved = path.resolve()
                if not resolved.is_relative_to(root):
                    continue
            except (OSError, ValueError, RuntimeError):
                continue
            files.append(path)
            add_token(path.stem, path)
            add_token(path.name, path)
    if on_event is not None:
        on_event("media_index_ready", {"candidate_files": len(files)})
    return files, by_token


def find_candidates(hint: dict, index: dict[str, list[Path]]) -> list[Path]:
    matches: list[Path] = []
    for identifier in hint.get("identifiers", []):
        for key in (identifier, identifier[:32], identifier[:16]):
            for path in index.get(key, []):
                if path not in matches:
                    matches.append(path)
    # 精确同名（净化后的展示名）也作为线索，后续仍需魔数/大小校验。
    display = hint.get("display_name", "")
    if display:
        for key in (Path(display).stem, display):
            for path in index.get(key.lower(), []):
                if path not in matches:
                    matches.append(path)
    return matches[:12]


def build_content_md5_index(files: list[Path], on_event=None, v4=None,
                            keys: list[bytes] | None = None) -> dict[str, list[Path]]:
    """建立「文件内容 md5 -> 缓存文件」索引，只读、只在内存里哈希。

    微信 4.x 的视频/文件缓存文件名是 CDN media id（如 04134e94....mp4），
    与消息里的 md5 没有任何文件名关系，find_candidates 永远命中不了；
    但消息里的 md5 就是文件「内容」的 md5。对缓存文件算内容 md5 后精确比对，
    是 128 位强证据，比「体积差不多」猜测严格得多。

    - 只读选定账号目录内 build_cache_index 已枚举的文件；不联网、不写盘、不跨账号。
    - 对加密 .dat 在内存里解密后再算一次明文 md5，兼容图片/语音的内容 md5。
    - 有 2 GiB 读取预算，超限即停并如实报告，绝不为了凑结果放宽校验。
    """
    by_digest: dict[str, list[Path]] = {}
    hashed = 0

    def add(digest: str, path: Path) -> None:
        bucket = by_digest.setdefault(digest, [])
        if path not in bucket:
            bucket.append(path)

    for path in files:
        try:
            size = path.stat().st_size
            if size < 16 or size > MAX_FILE_BYTES:
                continue
            if hashed + size > MAX_CONTENT_HASH_BYTES:
                break
            raw = path.read_bytes()
        except (OSError, ValueError):
            continue
        hashed += size
        add(hashlib.md5(raw).hexdigest(), path)
        # 加密 .dat 的内容 md5 指解密后的明文；解密失败保持原始 md5 一条线索。
        if v4 is not None and path.suffix.lower() == ".dat":
            plain, _decoder, _reason = decode_candidate(raw, keys or [], v4)
            if plain is not None:
                add(hashlib.md5(plain).hexdigest(), path)
    if on_event is not None:
        on_event("content_md5_index_ready", {"hashed_bytes": hashed, "digests": len(by_digest)})
    return by_digest


def find_by_content_md5(hint: dict, by_digest: dict[str, list[Path]]) -> list[Path]:
    """用消息里的内容 md5 精确查缓存；任一命中都需过容器校验才被采纳。"""
    matches: list[Path] = []
    for digest in hint.get("content_md5s", []):
        for path in by_digest.get(digest, []):
            if path not in matches:
                matches.append(path)
    # 体积线索只作为同优先级内的弱排序，不硬性丢弃内容 md5 已精确命中的文件。
    size_hint = int(hint.get("size_hint") or 0)
    if size_hint > 0:
        def plausible(path: Path) -> int:
            try:
                return 0 if _size_plausible(path.stat().st_size, hint) else 1
            except OSError:
                return 1
        matches.sort(key=plausible)
    return matches[:12]


# ---------------------------------------------------------------------------
# 4.x 图片缩略图回退：只在本会话目录下、且解密后能被三项元数据严格证实时使用
# ---------------------------------------------------------------------------

def _image_dimensions(data: bytes, fmt: str) -> tuple[int, int] | None:
    """只读取容器头部的宽高声明，不做像素解码；无法可靠解析就返回 None。"""
    try:
        if fmt == "jpeg":
            pos = 2
            while pos + 9 < len(data):
                if data[pos] != 0xFF:
                    pos += 1
                    continue
                marker = data[pos + 1]
                if marker in (0xD8, 0xD9, 0x01) or 0xD0 <= marker <= 0xD7:
                    pos += 2
                    continue
                length = struct.unpack(">H", data[pos + 2:pos + 4])[0]
                if length < 2:
                    return None
                if marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7,
                              0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
                    height, width = struct.unpack(">HH", data[pos + 5:pos + 9])
                    return width, height
                pos += 2 + length
            return None
        if fmt == "png" and data.startswith(b"\x89PNG\r\n\x1a\n"):
            return struct.unpack(">II", data[16:24])
        if fmt == "gif" and data.startswith((b"GIF87a", b"GIF89a")):
            return struct.unpack("<HH", data[6:10])
        if fmt == "bmp" and data.startswith(b"BM"):
            width, height = struct.unpack("<ii", data[18:26])
            return abs(width), abs(height)
    except (struct.error, IndexError, ValueError):
        return None
    return None


def thumbnail_candidates(hint: dict, files: list[Path], account_root: Path) -> list[Path]:
    """微信 4.x 把图片缩略图放在 msg/attach/<md5(会话名)>/<月份>/Img/*_t.dat。

    文件名与消息里的 md5 / CDN fileid 无关，所以 find_candidates 永远命中不了。
    只枚举 build_cache_index 已在「用户选定账号目录」内索引过的文件，绝不跨账号扫描。
    """
    chat = str(hint.get("chat_username") or "")
    if not chat:
        return []
    folder = hashlib.md5(chat.encode("utf-8")).hexdigest()
    prefix = ("msg", "attach", folder)
    root = account_root.resolve()
    result: list[Path] = []
    for path in files:
        try:
            parts = path.relative_to(root).parts
            if len(parts) < len(prefix) + 3 or tuple(parts[:3]) != prefix:
                continue
            if parts[-2].lower() != "img" or not path.stem.lower().endswith("_t"):
                continue
            result.append(path)
        except (ValueError, OSError, RuntimeError):
            continue
    return result[:24]


def match_thumbnail(hint: dict, files: list[Path], account_root: Path,
                    keys: list[bytes], v4=None) -> Path | None:
    """严格确认缩略图就是这条消息的那一张，绝不靠「体积差不多」猜测错配。

    必须同时满足：解密成功、明文长度 == cdnthumblength、容器完整、宽高 ==
    cdnthumbwidth / cdnthumbheight。任一元数据缺失就不回退，保持 missing。
    """
    length = int(hint.get("thumb_length") or 0)
    width = int(hint.get("thumb_width") or 0)
    height = int(hint.get("thumb_height") or 0)
    if length <= 0 or width <= 0 or height <= 0:
        return None
    for path in thumbnail_candidates(hint, files, account_root):
        try:
            size = path.stat().st_size
            if size < 16 or size > MAX_FILE_BYTES:
                continue
            raw = path.read_bytes()
        except (OSError, ValueError):
            continue
        data, _decoder, _reason = decode_candidate(raw, keys, v4)
        if data is None or len(data) != length:
            continue
        found = identify_format(data)
        if not found or found[1] not in {"jpeg", "png", "gif", "bmp"}:
            continue
        if not verify_container(data, found[1]):
            continue
        if _image_dimensions(data, found[1]) != (width, height):
            continue
        return path
    return None


def _size_plausible(size: int, hint: dict) -> bool:
    declared = int(hint.get("size_hint") or 0)
    return declared <= 0 or size == declared or abs(size - declared) <= max(1024, declared // 100)


# 微信 4.x 把同一个表情按内容 md5 缓存成两份：
#   business/emoticon/Thumb/<md5>.thumb  → 静态预览（PNG / JPEG，通常 160x160）
#   business/emoticon/Persist/<md5>      → wxgf 动图原件（可能几十上百帧）
# 两者 stem 相同，find_candidates 会把它们放进同一个 token 桶，
# 而 rglob 的遍历顺序不保证哪个在前。旧逻辑「第一个可解码就 break」，
# 自己发送的表情因此常常只导出静态预览，动图原件从未被读取。
_THUMB_DIRS = {"thumb", "thumbs", "thumbnail", "thumbnails"}
_THUMB_SUFFIXES = {".thumb", ".thumbnail"}


def _is_thumbnail(path: Path) -> bool:
    if any(part.lower() in _THUMB_DIRS for part in path.parts):
        return True
    return path.suffix.lower() in _THUMB_SUFFIXES or path.name.lower().endswith("_t.dat")


def _candidate_priority(path: Path, plain: bytes, fmt: str) -> int:
    """同一 hint 下按「可直接播放的原件 > 私有动图 > 普通原件 > 静态预览」打分。"""
    if _is_thumbnail(path):
        return 10
    # 已是标准容器且可能带动画，直接导出即可，无需依赖本机解码组件。
    if fmt == "gif" or fmt == "webp" or (fmt == "png" and b"acTL" in plain[:2048]):
        return 110
    if fmt == "wxgf":
        return 100
    return 50


def opaque_allowed(hint: dict, path: Path) -> bool:
    """只对文件/视频类的普通缓存文件开放「未知格式原样导出」。"""
    return hint.get("kind") in {"file", "video"} and path.suffix.lower() != ".dat"


def rank_candidates(paths: list[Path], hint: dict, v4=None) -> list[Path]:
    """只读解密候选并按内容价值重排；不写文件、不改变候选集合。

    解不开 / 大小异常的候选降到最后，由主循环照常记录失败原因，
    因此 missing / failed 的语义与之前完全一致。size_hint 只作为同优先级的
    弱提示，不再硬性丢弃与预览体积不同的动图原件。
    """
    scored: list[tuple[int, int, int, Path]] = []
    for order, path in enumerate(paths):
        score, plain, fmt = -2, b"", ""
        try:
            size = path.stat().st_size
            if 16 <= size <= MAX_FILE_BYTES:
                data, _decoder, _reason = decode_candidate(
                    path.read_bytes(), key_candidates(hint), v4,
                    allow_opaque=opaque_allowed(hint, path))
                if data is not None:
                    found = identify_format(data)
                    if found:
                        plain, _ext, fmt = normalize_bytes(data, found[1], found[0])
                        score = _candidate_priority(path, plain, fmt)
                        if _size_plausible(size, hint):
                            score += 2
        except (OSError, ValueError):
            pass
        scored.append((score, len(plain), -order, path))
    scored.sort(key=lambda item: (item[0], item[1], item[2]), reverse=True)
    return [item[3] for item in scored]


# ---------------------------------------------------------------------------
# 视频编码探测与封面（微信 4.x 把视频按 CDN media id 命名，内容 md5 无法从文件名看出）
# ---------------------------------------------------------------------------

_MOVIE_CODECS = {
    b"hvc1": "hvc1", b"hev1": "hev1", b"hvcC": "hvc1", b"hevC": "hev1",
    b"avc1": "avc1", b"avc3": "avc3", b"avcC": "avc1",
    b"av01": "av01", b"vp09": "vp09",
}


def video_codec(data: bytes) -> str:
    """从 MP4/MOV 的 stsd sample entry 读出视频编码 fourcc，不做文件名猜测。"""
    if len(data) < 16 or data[4:8] != b"ftyp":
        return ""
    window = data[:262144]
    pos = window.find(b"stsd")
    if pos < 0:
        return ""
    tail = window[pos:pos + 65536]
    for fourcc, name in _MOVIE_CODECS.items():
        # hvc1/hev1 在前，混合容器（如 H.265 视频 + AAC）优先判定视频编码。
        if fourcc in tail:
            return name
    return ""


def _ffmpeg_binary() -> Path | None:
    """定位随包内置的 ffmpeg.exe。

    新版本不再把 100MB 的 ffmpeg 复制到用户数据目录的 skill 副本，
    由 Tauri 通过 CONVO_FFMPEG_PATH 指向安装目录里唯一的那一份；
    旧版本或独立运行脚本时仍回退到 core/bin/ffmpeg.exe。
    """
    import os

    override = os.environ.get("CONVO_FFMPEG_PATH", "").strip()
    if override:
        candidate = Path(override)
        if candidate.is_file():
            return candidate
    root = Path(__file__).resolve().parent.parent
    candidate = root / "bin" / "ffmpeg.exe"
    if candidate.is_file():
        return candidate
    return None


def transcode_h265_to_h264(data: bytes, on_event=None) -> tuple[bytes | None, str]:
    """用内置 ffmpeg 把 H.265/HEVC 视频离线转成 H.264，使软件内置播放器可直接播放。

    返回 (转码后的字节, 说明)。失败或 ffmpeg 缺失时返回 (None, 原因)，调用方保留原视频。
    全程离线，不联网；ffmpeg 以隐藏窗口运行，超时 180 秒。
    """
    ffmpeg = _ffmpeg_binary()
    if ffmpeg is None:
        return None, "ffmpeg_missing"

    import os
    import subprocess
    import tempfile

    try:
        with tempfile.TemporaryDirectory(prefix="convo-transcode-") as td:
            work = Path(td)
            src = work / "in.mp4"
            dst = work / "out.mp4"
            src.write_bytes(data)
            cmd = [
                str(ffmpeg), "-hide_banner", "-loglevel", "error", "-y",
                "-i", str(src),
                "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
                "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-b:a", "128k",
                "-movflags", "+faststart",
                str(dst),
            ]
            if on_event is not None:
                on_event("media_transcode", {"stage": "h265_to_h264"})
            creationflags = 0x08000000 if os.name == "nt" else 0  # CREATE_NO_WINDOW
            completed = subprocess.run(
                cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                timeout=180, creationflags=creationflags,
            )
            if completed.returncode != 0 or not dst.is_file():
                err = completed.stderr.decode("utf-8", "replace")[-300:]
                return None, f"ffmpeg_failed: {err}"
            result = dst.read_bytes()
            if not result or video_codec(result) not in {"avc1", "avc3"}:
                return None, "ffmpeg_bad_output"
            return result, "ok"
    except subprocess.TimeoutExpired:
        return None, "ffmpeg_timeout"
    except (OSError, ValueError) as exc:
        return None, f"ffmpeg_error: {exc}"


def video_dimensions(data: bytes) -> tuple[int, int]:
    """从 stsd 的第一个 sample entry 读宽高；box 起始 = stsd 位置 + 12。"""
    if len(data) < 16 or data[4:8] != b"ftyp":
        return (0, 0)
    window = data[:262144]
    pos = window.find(b"stsd")
    if pos < 0 or pos + 52 > len(window):
        return (0, 0)
    entry = pos + 12
    width = int.from_bytes(window[entry + 32:entry + 34], "big")
    height = int.from_bytes(window[entry + 34:entry + 36], "big")
    if not (0 < width <= 8192 and 0 < height <= 8192):
        return (0, 0)
    return width, height


def jpeg_dimensions(data: bytes) -> tuple[int, int]:
    """解析 JPEG SOF 标记，返回 (宽, 高)；失败返回 (0, 0)。"""
    if not data.startswith(b"\xff\xd8"):
        return (0, 0)
    offset = 2
    sof = {0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7,
           0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF}
    while offset + 9 < len(data):
        if data[offset] != 0xFF:
            offset += 1
            continue
        marker = data[offset + 1]
        if marker in (0xD8, 0xD9) or 0xD0 <= marker <= 0xD7:
            offset += 2
            continue
        length = int.from_bytes(data[offset + 2:offset + 4], "big")
        if length < 2:
            break
        if marker in sof:
            height = int.from_bytes(data[offset + 5:offset + 7], "big")
            width = int.from_bytes(data[offset + 7:offset + 9], "big")
            return width, height
        offset += 2 + length
    return (0, 0)


def find_video_poster(path: Path, hint: dict, v4=None, plain: bytes = b"") -> Path | None:
    """严格定位视频封面：只认同一缓存文件旁、同 stem 的 JPEG，且尺寸与视频一致。

    微信 4.x 把视频与首帧封面存在同一目录、同一 stem：
    `msg/video/2026-11/<media-id>.mp4` 与 `<media-id>.jpg`。
    封面必须解密成功、通过 JPEG 完整性校验、且宽高与视频 sample entry 一致；
    任一条件不满足就不附带，绝不靠「看起来像封面」猜测错配。
    """
    candidates = [path.with_suffix(".jpg"), path.with_suffix(".jpeg"),
                  path.with_name(f"{path.stem}_thumb.jpg")]
    video_size = video_dimensions(plain)
    seen: set[Path] = set()
    for candidate in candidates:
        try:
            resolved = candidate.resolve()
        except (OSError, RuntimeError):
            continue
        if resolved in seen or not candidate.is_file():
            continue
        seen.add(resolved)
        try:
            raw = candidate.read_bytes()
        except (OSError, ValueError):
            continue
        data, _decoder, _reason = decode_candidate(raw, key_candidates(hint), v4)
        if data is None:
            continue
        found = identify_format(data)
        if not found or found[1] != "jpeg" or not verify_container(data, "jpeg"):
            continue
        if not (16 <= len(data) <= MAX_FILE_BYTES):
            continue
        poster_size = jpeg_dimensions(data)
        if video_size[0] and poster_size[0] and video_size != poster_size:
            continue
        return candidate
    return None


# ---------------------------------------------------------------------------
# 提取主流程
# ---------------------------------------------------------------------------

def write_embedded_voice(hint: dict, number: int, media_dir: Path) -> dict | None:
    """把 media_*.db 内嵌的语音 BLOB 原样写成 .silk；返回落盘信息或 None。

    微信 4.x 的语音不像图片/视频那样留缓存文件，只存在 media_<n>.db 的
    VoiceInfo.voice_data 里。调用方（export_wechat.collect_voice_blobs）已经按
    (会话, local_id, create_time) 三元组严格匹配过，这里只做容器校验。

    字节原样写出，不剥 0x02 头——那是 SILK v3 规范的一部分，前端 silk-wasm
    正是靠它定位帧序列。
    """
    payload = hint.get("voice_blob")
    if not isinstance(payload, (bytes, bytearray)) or len(payload) < 16:
        return None
    raw = bytes(payload)
    if raw[:9] != b"#!SILK_V3" and raw[1:10] != b"#!SILK_V3":
        return None
    digest = hashlib.sha256(raw).hexdigest()
    name = f"{number:04d}_{digest[:12]}.silk"
    media_dir.mkdir(parents=True, exist_ok=True)
    target = media_dir / name
    # name 完全由程序生成；再次确认它不会逃出目标目录。
    if target.parent.resolve() != media_dir.resolve():
        return None
    target.write_bytes(raw)
    return {"relative_path": f"media/{name}", "sha256": digest, "bytes": len(raw)}


def collect_media(account_root: Path, media_dir: Path, hints: list[dict], kinds: set[str],
                  on_event=None, v4=None, files_dir: Path | None = None) -> tuple[dict, dict[str, list[dict]]]:
    """把本机已缓存的媒体写入 media_dir / files_dir；返回汇总与按消息分组的结果。

    所有文件都写在调用方传入的 .tmp 会话目录内，由上层统一校验后原子改名。
    文档类附件（docx/pdf/xlsx 等）写到 files_dir，其余媒体写到 media_dir。
    """
    if files_dir is None:
        files_dir = media_dir.parent / "files"
    eligible = [hint for hint in hints if hint.get("kind") in kinds][:MAX_MEDIA_ITEMS]
    skipped = [hint for hint in hints if hint.get("kind") not in kinds]
    by_owner: dict[str, list[dict]] = {}
    counters = {"exported": 0, "missing": 0, "failed": 0, "skipped": 0}
    by_kind = {label: {"exported": 0, "missing": 0, "failed": 0} for label in KIND_LABELS.values()}
    reasons: dict[str, int] = {}

    def record(hint: dict, status: str, **fields: object) -> None:
        entry = {"status": status, "kind": hint["kind"], "label": hint["label"]}
        if hint.get("forward_index") is not None:
            entry["forward_index"] = hint["forward_index"]
        entry.update(fields)
        by_owner.setdefault(hint["owner_key"], []).append(entry)
        if status in counters:
            counters[status] += 1
        if status in by_kind.get(hint["label"], {}):
            by_kind[hint["label"]][status] += 1
        if status == "failed":
            reason = str(fields.get("reason", "unknown"))
            reasons[reason] = reasons.get(reason, 0) + 1

    for hint in skipped:
        record(hint, "skipped", reason="kind_not_selected")

    if not eligible:
        summary = _summary(False, counters, by_kind, reasons, media_dir, files_dir)
        if on_event is not None:
            on_event("media_done", {"exported": 0, "missing": 0, "failed": 0})
        return summary, by_owner

    files, index = build_cache_index(account_root, on_event)
    media_dir.mkdir(parents=True, exist_ok=True)
    if on_event is not None:
        on_event("media_start", {"requested": len(eligible), "candidate_files": len(files)})

    # 4.x 视频/文件缓存按 CDN media id 命名，文件名匹配（find_candidates）必然落空；
    # 只在确有内容 md5 线索时才建索引（避免无谓的哈希开销），且一次导出只建一次。
    digest_index: dict[str, list[Path]] = {}
    if any(hint.get("content_md5s") for hint in eligible):
        digest_index = build_content_md5_index(files, on_event, v4)

    for number, hint in enumerate(eligible, 1):
        # 语音优先走内嵌 BLOB：微信 4.x 的语音根本不在文件缓存里，
        # 走文件索引必然 missing。BLOB 已在 export_wechat 里按三元组严格匹配过。
        if hint.get("kind") == "voice" and hint.get("voice_blob"):
            written = write_embedded_voice(hint, number, media_dir)
            if written is not None:
                record(hint, "exported", format="silk", decoder="db-voice-blob",
                       display_name=hint["display_name"],
                       note="语音直接存于本机消息库（media_*.db），已原样导出；"
                            "软件内本地解码播放，并可一键转文字",
                       **written)
                if on_event is not None and number % 25 == 0:
                    on_event("media_progress", {"done": number, "total": len(eligible),
                                                "exported": counters["exported"]})
                continue
        # 文件名 token 命中 + 内容 md5 精确命中合并去重；后者是 4.x 的关键回退。
        named = find_candidates(hint, index)
        by_content = find_by_content_md5(hint, digest_index)
        merged = []
        for path in by_content + named:
            if path not in merged:
                merged.append(path)
        # 按内容价值重排：优先动图原件与标准动画容器，最后才用 Thumb 静态预览。
        candidates = rank_candidates(merged, hint, v4)
        thumbnail_mode = False
        if not candidates and hint.get("kind") == "image":
            # 原图/中图没下载时，本机往往仍留有缩略图；文件名与消息线索无关，
            # 必须靠解密后的长度 + 宽高严格确认后才导出，并明确标注它不是原图。
            thumb = match_thumbnail(hint, files, account_root,
                                    key_candidates(hint), v4)
            if thumb is not None:
                candidates = [thumb]
                thumbnail_mode = True
        if not candidates:
            record(hint, "missing", reason="no_local_cache_matched",
                   display_name=hint["display_name"])
            continue
        outcome = None
        recorded = False
        for path in candidates:
            try:
                size = path.stat().st_size
                # size_hint 只用于 rank_candidates 的弱排序；这里不再硬性拒绝
                # 与静态预览体积不同的动图原件（4.x 表情的 len 常指预览）。
                if size < 16 or size > MAX_FILE_BYTES:
                    continue
                raw = path.read_bytes()
            except (OSError, ValueError):
                continue
            allow_opaque = opaque_allowed(hint, path)
            data, decoder, reason = decode_candidate(
                raw, key_candidates(hint), v4, allow_opaque=allow_opaque)
            if data is None:
                outcome = outcome or ("failed", reason)
                continue
            found = identify_format(data, allow_opaque)
            if not found:
                outcome = ("failed", "unverified_container")
                continue
            plain, ext, fmt = normalize_bytes(data, found[1], found[0])
            note = ("微信自研动图容器，未转码" if fmt == "wxgf" else
                    "微信 SILK 语音，软件内会本地解码播放并可一键转文字" if fmt == "silk" else
                    "未识别的容器，按本机缓存原样导出并按 sha256 校验字节完整性；未做内容级解析，请用对应程序打开" if fmt == "binary" else "")
            # wxgf 是微信私有容器，普通看图软件打不开；用本机微信自带解码组件转码：
            # 多帧动图优先完整 GIF / APNG，静态表情仍转 JPEG 首帧。
            # 组件缺失或版本变化时保留原始 wxgf 并如实标注，绝不伪造可查看文件。
            if fmt == "wxgf" and v4 is not None:
                converted = v4.to_viewable(plain)
                if converted is not None and verify_container(converted[0], converted[2]):
                    payload, ext, fmt = converted
                    plain = payload
                    if fmt == "gif":
                        decoder += "+wxam2gif"
                        note = "微信 wxgf 动图已用本机微信组件转为完整 GIF 动画（保留全部帧）"
                    elif fmt == "png":
                        decoder += "+wxam2apng"
                        note = "微信 wxgf 动图已用本机微信组件转为完整 APNG 动画（保留全部帧）"
                    else:
                        decoder += "+wxam2jpeg"
                        note = "微信 wxgf 静态图已用本机微信组件转为 JPEG 首帧"
            # H.265/HEVC 离线转码：软件内置播放器（WebView2）在没装 HEVC 扩展时
            # 解不出 H.265 画面。这里用随包 ffmpeg 转成 H.264，写入的文件本身即
            # 通用格式，前端识别到 avc1 后会自动切回内置 <video> 播放。
            # 转码失败不影响导出：保留原始视频，界面仍可用封面+本机播放器兜底。
            transcoded = False
            if hint["kind"] == "video" and ext in {".mp4", ".mov", ".m4v"} \
                    and video_codec(plain) in {"hvc1", "hev1"}:
                converted, transcode_reason = transcode_h265_to_h264(plain, on_event)
                if converted is not None:
                    plain = converted
                    transcoded = True
                    ext = ".mp4"
                else:
                    note = (f"{note}；" if note else "") + \
                        f"H.265 转码未成功（{transcode_reason}），保留原视频"

            ext = refine_extension(plain, ext, fmt, hint["display_name"], path.name)
            digest = hashlib.sha256(plain).hexdigest()
            name = f"{number:04d}_{digest[:12]}{ext}"
            folder_name = attachment_folder(ext)
            target_dir = files_dir if folder_name == "files" else media_dir
            target_dir.mkdir(parents=True, exist_ok=True)
            target = target_dir / name
            # name 完全由程序生成；再次确认它不会逃出目标目录。
            if target.parent.resolve() != target_dir.resolve():
                record(hint, "failed", reason="unsafe_output_path")
                recorded = True
                outcome = None
                break
            target.write_bytes(plain)
            relative_path = f"{folder_name}/{name}"
            recorded = True
            extra: dict[str, object] = {}
            if hint["kind"] == "video" and fmt == "mp4":
                # 4.x 视频常是 H.265（hvc1），本机 WebView 没装 HEVC 扩展时
                # 只能读出时长、解不出画面。记录编码并把微信缓存里的同 stem
                # 首帧封面一并导出，界面据此显示封面而不是空白播放器。
                codec = video_codec(plain)
                if codec:
                    extra["codec"] = codec
                if transcoded:
                    note = (f"{note}；" if note else "") + \
                        "已将 H.265/HEVC 离线转为 H.264，可在软件内直接播放"
                elif codec in {"hvc1", "hev1"}:
                    note = (f"{note}；" if note else "") + \
                        "H.265/HEVC 编码，内置播放器可能无法解码画面，请用本机程序打开观看"
                poster = find_video_poster(path, hint, v4, plain)
                if poster is not None:
                    try:
                        poster_data, _pdecoder, _preason = decode_candidate(
                            poster.read_bytes(), key_candidates(hint), v4)
                        found_poster = identify_format(poster_data) if poster_data else None
                        if (poster_data and found_poster and found_poster[1] == "jpeg"
                                and verify_container(poster_data, "jpeg")):
                            poster_name = f"{number:04d}_{digest[:12]}_poster.jpg"
                            poster_target = media_dir / poster_name
                            if poster_target.parent.resolve() == media_dir.resolve():
                                poster_target.write_bytes(poster_data)
                                extra["poster_path"] = f"media/{poster_name}"
                                extra["poster_sha256"] = hashlib.sha256(poster_data).hexdigest()
                    except (OSError, ValueError):
                        pass
            if thumbnail_mode:
                decoder += "+thumbnail"
                note = ("仅本机缓存的缩略图（%d×%d），原图/中图未下载，未联网补齐"
                        % (hint["thumb_width"], hint["thumb_height"]))
                record(hint, "exported", relative_path=relative_path, sha256=digest,
                       bytes=len(plain), format=fmt, decoder=decoder,
                       display_name=hint["display_name"], note=note, thumbnail=True, **extra)
            else:
                record(hint, "exported", relative_path=relative_path, sha256=digest,
                       bytes=len(plain), format=fmt, decoder=decoder,
                       display_name=hint["display_name"], note=note, **extra)
            outcome = None
            break
        if not recorded:
            if outcome is not None:
                record(hint, "failed", reason=outcome[1], display_name=hint["display_name"])
            else:
                record(hint, "missing", reason="cache_file_unreadable_or_size_mismatch",
                       display_name=hint["display_name"])
        if on_event is not None and number % 25 == 0:
            on_event("media_progress", {"done": number, "total": len(eligible),
                                        "exported": counters["exported"]})

    summary = _summary(True, counters, by_kind, reasons, media_dir, files_dir)
    if on_event is not None:
        on_event("media_done", {key: counters[key] for key in ("exported", "missing", "failed")})
    return summary, by_owner


def _summary(enabled: bool, counters: dict, by_kind: dict, reasons: dict, media_dir: Path,
             files_dir: Path | None = None) -> dict:
    total = counters["exported"] + counters["missing"] + counters["failed"]
    if not enabled:
        status = "disabled"
    elif counters["failed"]:
        status = "incomplete"
    elif counters["missing"]:
        status = "partial"  # 本机没有缓存属于客观缺失，明确报告而非宣称完整
    else:
        status = "complete"
    return {
        "requested": enabled, "status": status, "total": total,
        "exported": counters["exported"], "missing": counters["missing"],
        "failed": counters["failed"], "skipped": counters["skipped"],
        "by_kind": by_kind, "failure_reasons": dict(sorted(reasons.items())),
        "directory": str(media_dir) if enabled and counters["exported"] else None,
        "files_directory": (str(files_dir) if enabled and files_dir is not None
                            and files_dir.is_dir() and any(files_dir.iterdir()) else None),
        "note": ("仅提取本机已缓存且通过完整性校验的文件；微信 4.x 媒体密钥在本机判定式推导、"
                 "只在内存中使用，wxgf 多帧动图可转完整 GIF / APNG 动画、静态图转 JPEG 首帧；"
                 "语音直接取自本机消息库 media_*.db 的 VoiceInfo（微信不落文件缓存），"
                 "按会话 + local_id + 时间戳三元组精确匹配后原样导出为 .silk；"
                 "原图未下载但本机仅有缩略图时，严格校验后导出并标注 thumbnail，绝不冒充原图；"
                 "本机完全没有缓存时明确记为 missing，不联网补齐；密钥与 CDN 线索不写入任何输出文件。"),
    }


def verify_media_files(session_dir: Path, messages: list[dict], summary: dict) -> None:
    """回读校验：落盘文件数、相对路径、sha256 必须与 JSON 声明完全一致。

    视频封面是视频条目的附属文件（poster_path），也按 sha256 逐项校验，
    并计入 expected 文件数，避免新增封面后「文件数与声明不一致」误报。
    """
    declared = [entry for item in messages for entry in item.get("media", [])
                if entry.get("status") == "exported"]
    if len(declared) != summary.get("exported", 0):
        raise ValueError("媒体导出条数与验证报告不一致")
    roots = {
        "media": (session_dir / "media").resolve(),
        "files": (session_dir / "files").resolve(),
    }
    expected = {"media": 0, "files": 0}
    for entry in declared:
        for relative, digest in (
            (entry.get("relative_path", ""), entry.get("sha256")),
            (entry.get("poster_path", ""), entry.get("poster_sha256")),
        ):
            if not relative:
                continue
            parts = Path(relative).parts
            # 只允许 media/ 与 files/ 两层结构，拒绝 .. 越界。
            if len(parts) != 2 or parts[0] not in roots or ".." in parts:
                raise ValueError("媒体相对路径不合法")
            root = roots[parts[0]]
            path = (session_dir / relative).resolve()
            if not path.is_relative_to(root) or not path.is_file():
                raise ValueError("声明的媒体文件不存在或路径越界")
            if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
                raise ValueError("媒体文件校验哈希不一致")
            expected[parts[0]] += 1
    if summary.get("exported"):
        for prefix, root in roots.items():
            if not root.is_dir():
                if expected[prefix]:
                    raise ValueError("附件目录缺失")
                continue
            actual = sum(1 for path in root.iterdir() if path.is_file())
            if actual != expected[prefix]:
                raise ValueError("附件目录中的文件数与声明不一致")
