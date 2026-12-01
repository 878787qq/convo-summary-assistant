"""Windows 微信 4.x 媒体缓存的本机密钥推导与解码（纯本机、只读）。

边界（与 media_export.py 一致，不可放宽）：
- 不联网、不写微信目录、不把任何密钥写到磁盘；密钥只存在于当前进程内存。
- 账号级 seed 只从本机微信配置目录里 ``*.statistic`` 的**文件名**推导（不读文件内容），
  并且必须用该账号内真实的 .dat / 表情缓存做判定式验证：只有解密结果出现已知容器头
  才采用该 seed。任何猜测都不算成功。
- 微信 4.x 的图片是 V2 .dat（15 字节头 + AES-128-ECB 段 + 单字节 XOR 尾段），
  表情是 AES-128-CBC（key == IV，PKCS7）；两者解密后多为微信私有 wxgf 容器。
- wxgf 只有在本机已安装的微信自带解码组件可用时才转码：多帧动图优先导出完整 GIF
  （失败降级 APNG），静态表情仍导出 JPEG 首帧；失败则保留原始 wxgf，
  由上层如实标注，绝不伪造成功、绝不写入未经验证的数据。
- wxam_dec_wxam2pic_5 的第 5 参数是 32 字节配置结构，首字段是输出格式选择器
  （0=JPEG 首帧 / 1=单帧 PNG / 2=APNG 动画 / 3=GIF 动画 / 5=MP4）。
  该接口无公开文档，只按本机实测签名调用；微信版本变化时必须能安全降级。
"""
from __future__ import annotations

import hashlib
import os
import re
import sys
from collections import Counter
from dataclasses import dataclass
from pathlib import Path

try:  # 生产依赖 pycryptodome 已随包提供
    from Crypto.Cipher import AES
except ImportError:  # pragma: no cover - 合成环境始终安装
    AES = None

V4_MAGIC_2 = b"\x07\x08\x56\x32"
V4_MAGIC_1 = b"\x07\x08\x56\x31"
FIXED_KEY_1 = b"cfcd208495d565ef"
MAX_MEDIA_BYTES = 32 * 1024 * 1024
MAX_SAMPLE_BYTES = 2 * 1024 * 1024
_DLL_ARG5 = bytes.fromhex(
    "000000000000000000000000aaaaaaaa00000000000000000000000000000000"
)
_DLL_CACHE: dict[str, object] = {}

_CONTAINER_HEADS = (
    b"\xff\xd8\xff", b"\x89PNG\r\n\x1a\n", b"GIF87a", b"GIF89a", b"wxgf",
    b"BM", b"II*\x00", b"MM\x00*", b"RIFF", b"%PDF-", b"PK\x03\x04",
)


def _known_head(data: bytes) -> bool:
    """解密结果必须能识别为真实容器，才允许作为候选明文。"""
    if len(data) < 16:
        return False
    if data[4:8] == b"ftyp":
        return True
    return any(data.startswith(magic) for magic in _CONTAINER_HEADS)


def account_wxid(account_root: Path) -> str:
    """只去掉客户端添加的设备后缀，不误删 wxid 里的下划线。"""
    return re.sub(r"_[0-9a-fA-F]{4,}$", "", account_root.name)


def kvcomm_seeds(appdata: str | Path | None = None) -> list[str]:
    """枚举本机微信配置目录中的账号级 seed 候选；只读文件名，不读内容。

    仅扫描 ``%APPDATA%/Tencent/xwechat/net*/kvcomm/`` 下的 ``key_<seed>_*.statistic``
    文件名，不递归其它目录、不读取文件字节、不跨用户、不联网。
    """
    roots: list[Path] = []
    if appdata:
        roots.append(Path(appdata))
    env = os.environ.get("APPDATA")
    if env:
        roots.append(Path(env) / "Tencent" / "xwechat")
    found: dict[str, float] = {}
    for root in roots:
        try:
            nets = sorted(root.glob("net*"))
        except (OSError, ValueError):
            continue
        for net in nets:
            kv = net / "kvcomm"
            if not kv.is_dir():
                continue
            try:
                paths = kv.glob("key_*_*.statistic")
                for path in paths:
                    parts = path.name.split("_")
                    if len(parts) < 3 or not parts[1].isdigit():
                        continue
                    try:
                        mtime = path.stat().st_mtime
                    except OSError:
                        mtime = 0.0
                    if mtime > found.get(parts[1], -1.0):
                        found[parts[1]] = mtime
            except (OSError, ValueError):
                continue
    # 非零 seed 优先、较新的优先；避免把 0 当有效密钥反复尝试。
    return sorted(found, key=lambda value: (value == "0", -found[value]))


def _sample_dat_files(account_root: Path, limit: int = 6) -> list[Path]:
    base = account_root / "msg" / "attach"
    if not base.is_dir():
        return []
    small: list[Path] = []
    other: list[Path] = []
    try:
        for path in base.rglob("*.dat"):
            if not path.is_file() or path.is_symlink():
                continue
            try:
                if path.stat().st_size > MAX_SAMPLE_BYTES:
                    continue
            except OSError:
                continue
            (small if path.name.endswith("_t.dat") else other).append(path)
            if len(small) >= limit:
                break
    except (OSError, ValueError):
        return []
    return (small + other)[:limit]


def _sample_emoticon_files(account_root: Path, limit: int = 3) -> list[Path]:
    result: list[Path] = []
    for relative in ("business/emoticon", "cache"):
        base = account_root / relative
        if not base.is_dir():
            continue
        try:
            for path in base.rglob("*"):
                if not path.is_file() or path.is_symlink() or path.suffix:
                    continue
                if not re.fullmatch(r"[0-9a-fA-F]{32}", path.name):
                    continue
                if path.stat().st_size > MAX_SAMPLE_BYTES:
                    continue
                result.append(path)
                if len(result) >= limit:
                    return result
        except (OSError, ValueError):
            continue
    return result


def decode_v2_dat(raw: bytes, image_key: bytes, xor_key: int) -> bytes | None:
    """微信 4.x 聊天图片 V2 .dat：15B 头 + AES-128-ECB 段 + 单字节 XOR 尾段。"""
    if AES is None or len(raw) < 47:
        return None
    magic = raw[:4]
    if magic == V4_MAGIC_1:
        image_key = FIXED_KEY_1
    elif magic != V4_MAGIC_2:
        return None
    if len(image_key) != 16:
        return None
    aes_len = int.from_bytes(raw[6:10], "little")
    xor_len = int.from_bytes(raw[10:14], "little")
    if not (0 < aes_len <= MAX_MEDIA_BYTES) or xor_len < 0:
        return None
    body = raw[15:]
    cipher_len = (aes_len + 16) // 16 * 16
    if len(body) < cipher_len or len(body) - cipher_len != xor_len:
        return None
    try:
        head = AES.new(image_key, AES.MODE_ECB).decrypt(body[:cipher_len])[:aes_len]
    except (ValueError, TypeError):
        return None
    key = xor_key & 0xFF
    plain = head + bytes(byte ^ key for byte in body[cipher_len:])
    if not _known_head(plain):
        return None
    # XOR 尾段解错会产出「头对尾坏」的残图；标准容器必须再过一次尾部结构校验。
    if plain.startswith(b"\xff\xd8\xff") and not plain.rstrip(b"\x00").endswith(b"\xff\xd9"):
        return None
    if plain.startswith(b"\x89PNG") and b"IEND" not in plain[-16:]:
        return None
    if plain.startswith((b"GIF87a", b"GIF89a")) and not plain.endswith(b"\x3b"):
        return None
    return plain


def decode_emoticon(raw: bytes, emoticon_key: bytes) -> bytes | None:
    """微信 4.x 表情缓存：AES-128-CBC，key == IV，PKCS7 填充。"""
    if AES is None or len(emoticon_key) != 16:
        return None
    if len(raw) < 32 or len(raw) > MAX_MEDIA_BYTES or len(raw) % 16:
        return None
    try:
        data = AES.new(emoticon_key, AES.MODE_CBC, emoticon_key).decrypt(raw)
    except (ValueError, TypeError):
        return None
    pad = data[-1]
    if not (1 <= pad <= 16 and data[-pad:] == bytes([pad]) * pad):
        return None
    plain = data[:-pad]
    return plain if _known_head(plain) else None


@dataclass(frozen=True)
class MediaKeys:
    """仅内存持有的账号级媒体密钥；绝不序列化、绝不写日志或导出文件。"""

    image_key: bytes
    emoticon_key: bytes
    xor_key: int

    def decode(self, raw: bytes) -> tuple[bytes, str] | None:
        plain = decode_v2_dat(raw, self.image_key, self.xor_key)
        if plain is not None:
            return plain, "v4-dat-aes-ecb+xor"
        plain = decode_emoticon(raw, self.emoticon_key)
        if plain is not None:
            return plain, "v4-emoticon-aes-cbc"
        return None

    def to_viewable(self, data: bytes, dll_path: Path | None = None) -> tuple[bytes, str, str] | None:
        """wxgf → 本机可直接查看的文件：(字节, 扩展名, 格式名)。

        多帧动图优先完整 GIF / APNG，单帧仍走 JPEG 首帧；任何一步失败都向内降级，
        全部失败返回 None，由调用方保留原始 wxgf 并明确标注。
        """
        if not data.startswith(b"wxgf"):
            return None
        frames = wxgf_frame_count(data, dll_path)
        if frames is not None and frames > 1:
            animation = wxgf_to_animation(data, dll_path)
            if animation is not None:
                return animation
        jpeg = wxgf_to_jpeg(data, dll_path)
        if jpeg is None:
            return None
        return jpeg, ".jpg", "jpeg"


def xor_key_from_thumbnails(account_root: Path) -> int | None:
    """从 _t.dat 缩略图的 JPEG 尾部反推 XOR key，作为 seed 推导值的独立交叉验证。

    只读每个缩略图的最后 2 字节，不解任何聊天内容；至少两个文件一致才采信。
    """
    votes: Counter[int] = Counter()
    base = account_root / "msg" / "attach"
    if not base.is_dir():
        return None
    try:
        for path in base.rglob("*_t.dat"):
            if not path.is_file() or path.is_symlink():
                continue
            try:
                with path.open("rb") as handle:
                    handle.seek(-2, os.SEEK_END)
                    tail = handle.read(2)
            except (OSError, ValueError):
                continue
            if len(tail) < 2:
                continue
            first, second = tail[0] ^ 0xFF, tail[1] ^ 0xD9
            if first == second:
                votes[first] += 1
    except (OSError, ValueError):
        return None
    if not votes:
        return None
    key, count = votes.most_common(1)[0]
    return key if count >= 2 else None


def derive_keys(account_root: Path, appdata: str | Path | None = None,
                _samples: list[bytes] | None = None) -> MediaKeys | None:
    """判定式推导密钥：只有真实缓存文件解出容器头才返回密钥，否则返回 None。"""
    if AES is None:
        return None
    root = account_root.resolve()
    wxid = account_wxid(root)
    samples = _samples
    if samples is None:
        samples = []
        for path in _sample_dat_files(root) + _sample_emoticon_files(root):
            try:
                samples.append(path.read_bytes())
            except OSError:
                continue
    if not samples:
        return None
    thumb_key = xor_key_from_thumbnails(root)
    for seed in kvcomm_seeds(appdata):
        if not seed.isdigit():
            continue
        xor_key = int(seed) & 0xFF
        # 缩略图尾部给出的独立证据与 seed 不一致时，拒绝该 seed，不写出尾段损坏的文件。
        if thumb_key is not None and thumb_key != xor_key:
            continue
        image_key = hashlib.md5((seed + wxid).encode("utf-8")).hexdigest()[:16].encode("ascii")
        emoticon_key = hashlib.md5((seed + wxid + "EMOTICON").encode("utf-8")).digest()
        keys = MediaKeys(image_key, emoticon_key, xor_key)
        if any(keys.decode(raw) is not None for raw in samples):
            return keys
    return None


def find_voipengine() -> Path | None:
    """定位本机已安装微信自带的解码组件；只读枚举安装目录，不写、不联网。"""
    if sys.platform != "win32":
        return None
    roots: list[Path] = []
    for variable in ("ProgramFiles", "ProgramFiles(x86)"):
        value = os.environ.get(variable)
        if value:
            roots.append(Path(value))
    for root in roots:
        base = root / "Tencent" / "Weixin"
        try:
            versions = sorted((p for p in base.iterdir() if p.is_dir()),
                              key=lambda p: p.name, reverse=True)
        except (OSError, ValueError):
            continue
        for version in versions:
            dll = version / "VoipEngine.dll"
            if dll.is_file():
                return dll
    return None


_WXAM_OUTPUT_CAP = MAX_MEDIA_BYTES  # 32 MiB，足够容纳 150 帧 APNG


def trim_jpeg_output(result: bytes) -> bytes | None:
    """解码组件返回 JPEG 后会带一小段附加数据，裁到 EOI 才是完整 JPEG。"""
    if len(result) < 32 or not result.startswith(b"\xff\xd8\xff"):
        return None
    index = result.rfind(b"\xff\xd9")
    if index < 0:
        return None
    jpeg = result[:index + 2]
    return jpeg if len(jpeg) >= 32 else None


_WXAM_TRAILER_HEAD = b"\xc2\x8b\xfc\x05\x00\x00\x00\x00"
_WXAM_TRAILER_LEN = 24


def trim_wxam_output(data: bytes, mode: int) -> bytes | None:
    """微信组件会在标准容器尾部追加 24 字节私有数据，按格式裁回完整文件。

    mode 0=JPEG / 1=PNG / 2=APNG / 3=GIF / 5=MP4。附加数据即使长度变化，
    也会再按容器自身的结束标记裁一次，绝不把私有尾部写进导出文件。
    """
    if len(data) <= _WXAM_TRAILER_LEN:
        return None
    if data[-_WXAM_TRAILER_LEN:-_WXAM_TRAILER_LEN + 8] == _WXAM_TRAILER_HEAD:
        data = data[:-_WXAM_TRAILER_LEN]
    if mode == 0:
        index = data.rfind(b"\xff\xd9")
        return data[:index + 2] if index >= 0 else None
    if mode in (1, 2):
        index = data.rfind(b"IEND")
        return data[:index + 8] if index >= 8 else None
    if mode == 3:
        index = data.rfind(b"\x3b")
        return data[:index + 1] if index >= 0 else None
    return data


def _valid_gif_animation(data: bytes) -> bool:
    """必须真的是多帧 GIF：头、尾与至少两个图形控制扩展都齐备。"""
    if not (data.startswith(b"GIF87a") or data.startswith(b"GIF89a")):
        return False
    if len(data) < 32 or not data.endswith(b"\x3b"):
        return False
    return data.count(b"\x21\xf9\x04") >= 2


def _valid_apng_animation(data: bytes) -> bool:
    """必须真的是多帧 APNG：PNG 头、acTL 帧数 >= 2、IEND 结尾。"""
    # 末尾必须是完整的 IEND chunk（长度 0 + 类型 + CRC）；
    # 只在最后 16 字节里找 "IEND" 会放过被截断的文件。
    if (not data.startswith(b"\x89PNG\r\n\x1a\n") or len(data) < 24
            or data[-12:-8] != b"\x00\x00\x00\x00" or data[-8:-4] != b"IEND"):
        return False
    offset = 8
    while offset + 12 <= len(data):
        length = int.from_bytes(data[offset:offset + 4], "big")
        kind = data[offset + 4:offset + 8]
        if kind == b"acTL" and length >= 8:
            return int.from_bytes(data[offset + 8:offset + 12], "big") >= 2
        offset += 12 + length
        if kind == b"IEND":
            break
    return False


def _wxam_dll(dll_path: Path | None):
    """按路径加载微信自带解码组件并缓存；缺组件 / 非 Windows 一律返回 None。"""
    if sys.platform != "win32":
        return None
    if dll_path is None:
        dll_path = find_voipengine()
    if dll_path is None or not dll_path.is_file():
        return None
    try:
        from ctypes import WinDLL  # noqa: PLC0415
        add_dll_directory = getattr(os, "add_dll_directory", None)
        if add_dll_directory is not None:
            add_dll_directory(str(dll_path.parent))
        key = str(dll_path)
        dll = _DLL_CACHE.get(key)
        if dll is None:
            dll = WinDLL(key)
            _DLL_CACHE[key] = dll
        return dll
    except (OSError, ValueError, TypeError, AttributeError):
        return None


def wxgf_frame_count(data: bytes, dll_path: Path | None = None) -> int | None:
    """读取 wxgf 元信息里的帧数；无法确认就返回 None，绝不猜测。"""
    if (sys.platform != "win32" or not data.startswith(b"wxgf")
            or len(data) > MAX_MEDIA_BYTES):
        return None
    dll = _wxam_dll(dll_path)
    if dll is None:
        return None
    try:
        from ctypes import c_ubyte, c_uint32, c_int, c_void_p  # noqa: PLC0415
        function = getattr(dll, "wxam_dec_getWXGFInfo_5", None)
        if function is None:
            return None
        function.argtypes = [c_void_p, c_uint32, c_void_p, c_void_p, c_void_p, c_void_p]
        function.restype = c_int
        source = (c_ubyte * len(data)).from_buffer_copy(data)
        out = (c_ubyte * 4096)()
        if function(source, c_uint32(len(data)), out, None, None, None) != 0:
            return None
        width = int.from_bytes(out[0:4], "little")
        height = int.from_bytes(out[4:8], "little")
        frames = int.from_bytes(out[8:12], "little")
        if not (0 < width <= 4096 and 0 < height <= 4096 and 1 <= frames <= 2000):
            return None
        return frames
    except (OSError, ValueError, TypeError, AttributeError):
        return None


def wxam_decode(data: bytes, mode: int, dll_path: Path | None = None) -> bytes | None:
    """调用本机微信组件把 wxgf 转成指定格式。

    mode 是配置结构首字段：0=JPEG 首帧 / 1=单帧 PNG / 2=APNG 动画 / 3=GIF 动画 / 5=MP4。
    该接口无公开文档，只按本机实测签名调用；微信版本变化时必须能安全降级。
    """
    if (sys.platform != "win32" or not data.startswith(b"wxgf")
            or len(data) > MAX_MEDIA_BYTES or mode not in (0, 1, 2, 3, 5)):
        return None
    dll = _wxam_dll(dll_path)
    if dll is None:
        return None
    try:
        from ctypes import byref, c_ubyte, c_uint32, c_int, c_void_p, POINTER  # noqa: PLC0415
        function = getattr(dll, "wxam_dec_wxam2pic_5", None)
        if function is None:
            return None
        function.argtypes = [c_void_p, c_uint32, c_void_p, POINTER(c_uint32), c_void_p]
        function.restype = c_int
        config = bytearray(_DLL_ARG5)
        config[0:4] = mode.to_bytes(4, "little")
        source = (c_ubyte * len(data)).from_buffer_copy(data)
        if mode == 0:
            cap, declared = 8 << 20, 0x7CFB00
        else:
            cap = declared = _WXAM_OUTPUT_CAP
        output = (c_ubyte * cap)()
        size = c_uint32(declared)
        cfg = (c_ubyte * len(config)).from_buffer_copy(bytes(config))
        result = function(source, c_uint32(len(data)), output, byref(size), cfg)
        if result != 0:
            return None
        length = int(size.value)
        if not (0 < length <= cap):
            return None
        return trim_wxam_output(bytes(output[:length]), mode)
    except (OSError, ValueError, TypeError, AttributeError):
        return None


def wxgf_to_jpeg(data: bytes, dll_path: Path | None = None) -> bytes | None:
    """wxgf → JPEG 首帧；任何失败都返回 None（保留给上层降级）。"""
    result = wxam_decode(data, 0, dll_path)
    return trim_jpeg_output(result) if result is not None else None


def wxgf_to_animation(data: bytes, dll_path: Path | None = None) -> tuple[bytes, str, str] | None:
    """wxgf 多帧动图 → 完整 GIF（优先，体积小）或 APNG；都失败返回 None。"""
    gif = wxam_decode(data, 3, dll_path)
    if gif is not None and _valid_gif_animation(gif):
        return gif, ".gif", "gif"
    apng = wxam_decode(data, 2, dll_path)
    if apng is not None and _valid_apng_animation(apng):
        return apng, ".png", "png"
    return None


def decoder_available() -> bool:
    return find_voipengine() is not None
