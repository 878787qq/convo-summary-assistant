"""微信 4.x 图片缩略图回退的合成测试：不接触真机、不联网、不写密钥。

复现场景：原图/中图没下载，本机只留有 msg/attach/<md5(会话名)>/<月份>/Img/*_t.dat，
文件名与消息 md5 / CDN fileid 完全无关，旧版 find_candidates 会误报 missing。
"""
from __future__ import annotations

import hashlib
from pathlib import Path
import struct

from Crypto.Cipher import AES

import export_wechat as export
import media_export as media
import wechat4_media as v4

SEED = "1917581452"
WXID = "wxid_synthetic"
IMAGE_KEY = hashlib.md5((SEED + WXID).encode()).hexdigest()[:16].encode("ascii")
EMO_KEY = hashlib.md5((SEED + WXID + "EMOTICON").encode()).digest()
XOR_KEY = int(SEED) & 0xFF
CHAT = "chat@room"
MSG_MD5 = "c" * 32
THUMB_NAME = "d" * 32


def _keys():
    return v4.MediaKeys(IMAGE_KEY, EMO_KEY, XOR_KEY)


def _jpeg(width: int = 96, height: int = 210, length: int = 6166) -> bytes:
    """最小的可校验 JPEG：SOF0 声明宽高，结尾 EOI，长度可任意指定。"""
    head = (
        b"\xff\xd8\xff\xe0\x00\x10"
        + b"JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00"  # APP0 长度字段声明的 14 字节
        + b"\xff\xc0" + struct.pack(">H", 11) + b"\x08"
        + struct.pack(">HH", height, width) + b"\x01\x01\x11\x00"
    )
    body = b"\x11" * max(0, length - len(head) - 2)
    return head + body + b"\xff\xd9"


def _v4_dat(plain: bytes) -> bytes:
    aes_len = 1024
    cipher = AES.new(IMAGE_KEY, AES.MODE_ECB).encrypt(plain[:aes_len] + bytes(16))
    tail = bytes(byte ^ (XOR_KEY & 0xFF) for byte in plain[aes_len:])
    return (v4.V4_MAGIC_2 + b"\x08\x07" + struct.pack("<I", aes_len)
            + struct.pack("<I", len(tail)) + b"\x01") + cipher + tail


def _account(tmp_path: Path, thumb: bytes, chat: str = CHAT,
             name: str = THUMB_NAME) -> Path:
    root = tmp_path / "xwechat_files" / f"{WXID}_thumbnail"
    folder = hashlib.md5(chat.encode("utf-8")).hexdigest()
    img = root / "msg" / "attach" / folder / "2026-11" / "Img"
    img.mkdir(parents=True)
    (img / f"{name}_t.dat").write_bytes(_v4_dat(thumb))
    return root


def _hints(chat: str = CHAT, length: int = 6166, width: int = 96,
           height: int = 210, with_metadata: bool = True) -> list[dict]:
    extra = (f' cdnthumblength="{length}" cdnthumbwidth="{width}" '
             f'cdnthumbheight="{height}"' if with_metadata else "")
    xml = (f'<msg><img aeskey="{"b" * 32}" md5="{MSG_MD5}" '
           f'length="55393"{extra}/></msg>')
    return media.extract_hints(xml, "image", "chat|db|1", 1, 0, chat)


def _collect(root: Path, tmp_path: Path, hints: list[dict]):
    session = tmp_path / "session"
    summary, by_owner = media.collect_media(root, session / "media", hints, {"image"}, v4=_keys())
    return session, summary, by_owner["chat|db|1"][0]


def test_extract_hints_collects_thumbnail_metadata():
    hint = _hints()[0]
    assert (hint["thumb_length"], hint["thumb_width"], hint["thumb_height"]) == (6166, 96, 210)
    assert hint["chat_username"] == CHAT
    assert _hints(with_metadata=False)[0]["thumb_length"] == 0


def test_image_dimensions_helper():
    assert media._image_dimensions(_jpeg(), "jpeg") == (96, 210)
    assert media._image_dimensions(_jpeg(320, 240), "jpeg") == (320, 240)
    assert media._image_dimensions(b"\xff\xd8\xff" + b"\x11" * 20, "jpeg") is None
    assert media._image_dimensions(b"\x89PNG\r\n\x1a\n" + b"\x00" * 8
                                   + struct.pack(">II", 12, 34), "png") == (12, 34)


def test_missing_image_exports_verified_thumbnail_with_label(tmp_path: Path):
    jpeg = _jpeg()
    root = _account(tmp_path, jpeg)
    assert media.find_candidates(_hints()[0], media.build_cache_index(root)[1]) == []
    session, summary, entry = _collect(root, tmp_path, _hints())
    assert summary["exported"] == 1 and summary["missing"] == 0
    assert entry["status"] == "exported" and entry["thumbnail"] is True
    assert entry["format"] == "jpeg" and "+thumbnail" in entry["decoder"]
    assert "仅本机缓存的缩略图" in entry["note"] and "96×210" in entry["note"]
    assert entry["bytes"] == len(jpeg)
    assert (session / entry["relative_path"]).read_bytes() == jpeg
    assert entry["sha256"] == hashlib.sha256(jpeg).hexdigest()
    media.verify_media_files(session, [{"media": [entry]}], summary)
    assert any("仅本机缩略图" in line for line in export.media_text_lines({"media": [entry]}))


def test_thumbnail_rejected_on_length_mismatch(tmp_path: Path):
    root = _account(tmp_path, _jpeg())
    _session, summary, entry = _collect(root, tmp_path, _hints(length=6167))
    assert summary["missing"] == 1 and summary["exported"] == 0
    assert entry["status"] == "missing" and entry["reason"] == "no_local_cache_matched"


def test_thumbnail_rejected_on_dimension_mismatch(tmp_path: Path):
    root = _account(tmp_path, _jpeg())
    _session, summary, entry = _collect(root, tmp_path, _hints(width=97))
    assert summary["missing"] == 1 and entry["status"] == "missing"


def test_thumbnail_rejected_without_metadata_or_in_other_chat(tmp_path: Path):
    root = _account(tmp_path, _jpeg())
    _session, summary, entry = _collect(root, tmp_path, _hints(with_metadata=False))
    assert summary["missing"] == 1 and entry["status"] == "missing"

    other = _account(tmp_path / "other", _jpeg(), chat="another@chatroom")
    _session2, summary2, entry2 = _collect(other, tmp_path / "other", _hints())
    assert summary2["missing"] == 1 and entry2["status"] == "missing"


def test_original_takes_precedence_over_thumbnail(tmp_path: Path):
    """本机若有按消息 md5 命名的原图，绝不退回去导出缩略图。"""
    jpeg, original = _jpeg(), _jpeg(640, 480, 2400)
    root = _account(tmp_path, jpeg)
    (root / "msg" / "attach" / hashlib.md5(CHAT.encode()).hexdigest()
     / "2026-11" / "Img" / f"{MSG_MD5}.dat").write_bytes(_v4_dat(original))
    session, summary, entry = _collect(root, tmp_path, _hints())
    assert summary["exported"] == 1 and summary["missing"] == 0
    assert not entry.get("thumbnail")
    assert (session / entry["relative_path"]).read_bytes() == original
