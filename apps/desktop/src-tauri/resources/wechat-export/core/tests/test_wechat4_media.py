"""微信 4.x 媒体缓存的合成数据测试：不接触真机、不联网、不写密钥。"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import struct

import pytest
from Crypto.Cipher import AES

import media_export as media
import wechat4_media as v4

SEED = "1917581452"
WXID = "wxid_synthetic"
IMAGE_KEY = hashlib.md5((SEED + WXID).encode()).hexdigest()[:16].encode("ascii")
EMO_KEY = hashlib.md5((SEED + WXID + "EMOTICON").encode()).digest()
XOR_KEY = int(SEED) & 0xFF
MD5 = "a" * 32


def wxgf_plain(size: int = 2400) -> bytes:
    data = b"wxgf" + b"\x12\x00\x00\x00" + b"\x00\x00\x00\x01" + b"\x40\x01" * 8
    return data + bytes((index * 7) & 0xFF for index in range(max(0, size - len(data))))


def v4_dat(plain: bytes, key: bytes = IMAGE_KEY, xor_key: int = XOR_KEY) -> bytes:
    aes_len = 1024
    aes_input = plain[:aes_len] + bytes(16)
    cipher = AES.new(key, AES.MODE_ECB).encrypt(aes_input)
    tail = bytes(byte ^ (xor_key & 0xFF) for byte in plain[aes_len:])
    header = (v4.V4_MAGIC_2 + b"\x08\x07" + struct.pack("<I", aes_len)
              + struct.pack("<I", len(tail)) + b"\x01")
    return header + cipher + tail


def encrypted_emoticon(plain: bytes, key: bytes = EMO_KEY) -> bytes:
    pad = 16 - len(plain) % 16
    padded = plain + bytes([pad]) * pad
    return AES.new(key, AES.MODE_CBC, key).encrypt(padded)


def test_v4_dat_roundtrip_and_rejects_wrong_keys():
    plain = wxgf_plain()
    raw = v4_dat(plain)
    assert v4.decode_v2_dat(raw, IMAGE_KEY, XOR_KEY) == plain
    assert v4.decode_v2_dat(raw, b"0" * 16, XOR_KEY) is None
    assert v4.decode_v2_dat(b"not-a-dat-file" * 8, IMAGE_KEY, XOR_KEY) is None
    # 标准容器的 XOR 尾段解错时，尾部结构校验必须拒绝，避免写出「头对尾坏」的残图。
    jpeg = b"\xff\xd8\xff" + b"\x33" * 2400 + b"\xff\xd9"
    jpeg_raw = v4_dat(jpeg)
    assert v4.decode_v2_dat(jpeg_raw, IMAGE_KEY, XOR_KEY) == jpeg
    assert v4.decode_v2_dat(jpeg_raw, IMAGE_KEY, XOR_KEY ^ 1) is None


def test_v4_dat_rejects_tampered_length():
    raw = bytearray(v4_dat(wxgf_plain()))
    raw[10:14] = struct.pack("<I", 999999)
    assert v4.decode_v2_dat(bytes(raw), IMAGE_KEY, XOR_KEY) is None


def test_emoticon_roundtrip_and_rejects_bad_padding():
    plain = wxgf_plain(1200)
    raw = encrypted_emoticon(plain)
    assert v4.decode_emoticon(raw, EMO_KEY) == plain
    assert v4.decode_emoticon(raw, b"1" * 16) is None
    assert v4.decode_emoticon(raw + b"\x00", EMO_KEY) is None
    assert v4.decode_emoticon(plain, EMO_KEY) is None


def test_format1_uses_fixed_key():
    plain = wxgf_plain()
    raw = bytearray(v4_dat(plain, key=v4.FIXED_KEY_1))
    raw[:4] = v4.V4_MAGIC_1
    assert v4.decode_v2_dat(bytes(raw), b"0" * 16, XOR_KEY) == plain


def test_kvcomm_seeds_only_reads_file_names(tmp_path: Path):
    kv = tmp_path / "net_2" / "kvcomm"
    kv.mkdir(parents=True)
    (kv / f"key_{SEED}_4065599501_1_123_3600_ready.statistic").write_bytes(b"SECRET")
    (kv / "key_0_4065599501_1_123_3600_ready.statistic").write_bytes(b"SECRET")
    (kv / "unrelated.txt").write_text("ignore", encoding="utf-8")
    seeds = v4.kvcomm_seeds(tmp_path)
    assert SEED in seeds and "0" in seeds
    assert seeds.index(SEED) < seeds.index("0")  # 非零候选优先


def test_derive_keys_requires_real_sample_verification(tmp_path: Path, monkeypatch):
    root = tmp_path / "xwechat_files" / f"{WXID}_abcd"
    (root / "msg" / "attach").mkdir(parents=True)
    appdata = tmp_path / "xwechat"
    kv = appdata / "net" / "kvcomm"
    kv.mkdir(parents=True)
    (kv / f"key_{SEED}_4065599501_1_123_3600_ready.statistic").write_bytes(b"")
    monkeypatch.setenv("APPDATA", str(appdata))

    sample = v4_dat(wxgf_plain())
    keys = v4.derive_keys(root, appdata=appdata, _samples=[sample])
    assert keys is not None
    assert keys.decode(sample) is not None
    assert keys.image_key == IMAGE_KEY and keys.xor_key == XOR_KEY
    assert v4.derive_keys(root, appdata=appdata, _samples=[]) is None
    assert v4.derive_keys(root, appdata=appdata, _samples=[b"garbage" * 100]) is None


def test_derive_keys_rejects_wrong_seed(tmp_path: Path, monkeypatch):
    root = tmp_path / "xwechat_files" / f"{WXID}_abcd"
    (root / "msg" / "attach").mkdir(parents=True)
    appdata = tmp_path / "xwechat"
    kv = appdata / "net" / "kvcomm"
    kv.mkdir(parents=True)
    (kv / "key_999_4065599501_1_123_3600_ready.statistic").write_bytes(b"")
    monkeypatch.setenv("APPDATA", str(appdata))
    assert v4.derive_keys(root, appdata=appdata, _samples=[v4_dat(wxgf_plain())]) is None


def test_xor_key_cross_check_from_thumbnails(tmp_path: Path):
    root = tmp_path / "xwechat_files" / f"{WXID}_abcd"
    folder = root / "msg" / "attach" / "aa" / "2026-11" / "Img"
    folder.mkdir(parents=True)
    for number in range(3):
        tail = bytes([0xFF ^ XOR_KEY, 0xD9 ^ XOR_KEY])
        (folder / f"{number}_t.dat").write_bytes(b"\x07\x08\x56\x32" + b"\x00" * 100 + tail)
    assert v4.xor_key_from_thumbnails(root) == XOR_KEY
    # 只有一个缩略图不足以采信（至少两票一致）。
    single = tmp_path / "single" / "xwechat_files" / f"{WXID}_abcd"
    folder2 = single / "msg" / "attach" / "aa" / "2026-11" / "Img"
    folder2.mkdir(parents=True)
    (folder2 / "0_t.dat").write_bytes(b"\x07\x08\x56\x32" + b"\x00" * 100
                                      + bytes([0xFF ^ XOR_KEY, 0xD9 ^ XOR_KEY]))
    assert v4.xor_key_from_thumbnails(single) is None


def test_trim_jpeg_output_and_missing_decoder_fallback(tmp_path: Path):
    jpeg = b"\xff\xd8\xff" + b"\x11" * 40 + b"\xff\xd9"
    assert v4.trim_jpeg_output(jpeg + b"\xaa" * 26) == jpeg
    assert v4.trim_jpeg_output(b"\xff\xd8\xff" + b"\x11" * 40) is None
    assert v4.wxgf_to_jpeg(wxgf_plain(), dll_path=tmp_path / "missing.dll") is None


def test_decode_candidate_uses_v4_and_reports_failure():
    keys = v4.MediaKeys(IMAGE_KEY, EMO_KEY, XOR_KEY)
    data, decoder, reason = media.decode_candidate(v4_dat(wxgf_plain()), [], v4=keys)
    assert data == wxgf_plain() and decoder.startswith("v4-") and reason == ""
    assert media.decode_candidate(b"\x00" * 64, [], v4=keys)[2] == "v4_key_or_layout_unavailable"
    # 未传 v4 时保持 3.x 行为不变
    assert media.decode_candidate(b"\x00" * 64, [])[2] == "key_unavailable"


def _account_with_emoticon(tmp_path: Path) -> Path:
    root = tmp_path / "xwechat_files" / f"{WXID}_abcd"
    folder = root / "business" / "emoticon" / "Persist" / MD5[:2]
    folder.mkdir(parents=True)
    (folder / MD5).write_bytes(encrypted_emoticon(wxgf_plain(1200)))
    return root


def _sticker_hints() -> list[dict]:
    xml = f'<msg><emoji md5="{MD5}" androidmd5="{MD5}" aeskey="{"b" * 32}" len="1200"/></msg>'
    return media.extract_hints(xml, "sticker", "chat|db|1", 1, 0, "chat@room")


def test_collect_media_exports_v4_emoticon_as_wxgf_when_decoder_missing(tmp_path: Path, monkeypatch):
    root = _account_with_emoticon(tmp_path)
    monkeypatch.setattr(v4, "wxgf_to_jpeg", lambda data, dll_path=None: None)
    session = tmp_path / "session"
    summary, by_owner = media.collect_media(
        root, session / "media", _sticker_hints(), {"sticker"},
        v4=v4.MediaKeys(IMAGE_KEY, EMO_KEY, XOR_KEY),
    )
    assert summary["exported"] == 1 and summary["failed"] == 0
    entry = by_owner["chat|db|1"][0]
    assert entry["status"] == "exported" and entry["relative_path"].endswith(".wxgf")
    assert "未转码" in entry["note"]
    assert (session / entry["relative_path"]).is_file()


def test_collect_media_converts_wxgf_to_jpeg_and_verifies(tmp_path: Path, monkeypatch):
    root = _account_with_emoticon(tmp_path)
    jpeg = b"\xff\xd8\xff" + b"\x22" * 60 + b"\xff\xd9"
    monkeypatch.setattr(v4, "wxgf_to_jpeg", lambda data, dll_path=None: jpeg)
    session = tmp_path / "session"
    summary, by_owner = media.collect_media(
        root, session / "media", _sticker_hints(), {"sticker"},
        v4=v4.MediaKeys(IMAGE_KEY, EMO_KEY, XOR_KEY),
    )
    entry = by_owner["chat|db|1"][0]
    assert entry["format"] == "jpeg" and entry["relative_path"].endswith(".jpg")
    assert "wxam2jpeg" in entry["decoder"] and "JPEG" in entry["note"]
    assert (session / entry["relative_path"]).read_bytes() == jpeg
    assert entry["sha256"] == hashlib.sha256(jpeg).hexdigest()
    media.verify_media_files(session, [{"media": [entry]}], summary)


def _png_chunk(kind: bytes, payload: bytes) -> bytes:
    return len(payload).to_bytes(4, "big") + kind + payload + b"\x00" * 4


def _fake_gif() -> bytes:
    return (b"GIF89a" + b"\x02\x00\x02\x00\x80\x00\x00"
            + b"\x21\xf9\x04\x04\x05\x00\x00\x00" * 3
            + b"\x2c" + b"\x00" * 9 + b"\x02\x02\x00" + b"\x3b")


def _fake_apng(frames: int = 3) -> bytes:
    return (b"\x89PNG\r\n\x1a\n"
            + _png_chunk(b"IHDR", b"\x00" * 13)
            + _png_chunk(b"acTL", frames.to_bytes(4, "big") + b"\x00" * 4)
            + _png_chunk(b"IEND", b""))


def test_animation_container_validation():
    gif = _fake_gif()
    assert v4._valid_gif_animation(gif)
    assert not v4._valid_gif_animation(gif[:-1])
    assert not v4._valid_gif_animation(b"GIF89a" + b"\x00" * 20 + b"\x3b")
    apng = _fake_apng(3)
    assert v4._valid_apng_animation(apng)
    assert not v4._valid_apng_animation(_fake_apng(1))
    assert not v4._valid_apng_animation(apng[:-1])
    assert media.verify_container(gif, "gif")
    assert media.verify_container(apng, "png")


def test_to_viewable_prefers_full_animation_then_degrades(monkeypatch):
    keys = v4.MediaKeys(IMAGE_KEY, EMO_KEY, XOR_KEY)
    gif = _fake_gif()
    apng = _fake_apng(3)
    jpeg = b"\xff\xd8\xff" + b"\x33" * 40 + b"\xff\xd9"
    monkeypatch.setattr(v4, "wxgf_frame_count", lambda data, dll_path=None: 12)
    calls = []
    monkeypatch.setattr(
        v4, "wxam_decode",
        lambda data, mode, dll_path=None: (calls.append(mode), {3: gif, 2: apng}.get(mode))[1],
    )
    assert keys.to_viewable(wxgf_plain()) == (gif, ".gif", "gif")
    assert calls == [3]  # GIF 成功就不再尝试 APNG
    monkeypatch.setattr(v4, "wxam_decode", lambda data, mode, dll_path=None: apng if mode == 2 else None)
    assert keys.to_viewable(wxgf_plain()) == (apng, ".png", "png")
    monkeypatch.setattr(
        v4, "wxam_decode",
        lambda data, mode, dll_path=None: jpeg + b"\xaa" * 8 if mode == 0 else None,
    )
    assert keys.to_viewable(wxgf_plain()) == (jpeg, ".jpg", "jpeg")
    monkeypatch.setattr(v4, "wxgf_frame_count", lambda data, dll_path=None: 1)
    assert keys.to_viewable(wxgf_plain()) == (jpeg, ".jpg", "jpeg")
    monkeypatch.setattr(v4, "wxam_decode", lambda data, mode, dll_path=None: None)
    assert keys.to_viewable(wxgf_plain()) is None
    assert keys.to_viewable(b"not-wxgf") is None


def test_collect_media_exports_full_gif_animation(tmp_path: Path, monkeypatch):
    root = _account_with_emoticon(tmp_path)
    gif = _fake_gif()
    monkeypatch.setattr(v4, "wxgf_frame_count", lambda data, dll_path=None: 12)
    monkeypatch.setattr(v4, "wxam_decode", lambda data, mode, dll_path=None: gif if mode == 3 else None)
    session = tmp_path / "session"
    summary, by_owner = media.collect_media(
        root, session / "media", _sticker_hints(), {"sticker"},
        v4=v4.MediaKeys(IMAGE_KEY, EMO_KEY, XOR_KEY),
    )
    entry = by_owner["chat|db|1"][0]
    assert entry["format"] == "gif" and entry["relative_path"].endswith(".gif")
    assert "wxam2gif" in entry["decoder"] and "完整" in entry["note"]
    assert (session / entry["relative_path"]).read_bytes() == gif
    assert entry["sha256"] == hashlib.sha256(gif).hexdigest()
    media.verify_media_files(session, [{"media": [entry]}], summary)


def _account_with_thumb_and_original(tmp_path: Path) -> tuple[Path, Path, Path]:
    """复现微信 4.x 自己发送表情时的两份缓存：Thumb 静态预览 + Persist 动图原件。"""
    root = tmp_path / "xwechat_files" / f"{WXID}_thumb"
    thumb_dir = root / "business" / "emoticon" / "Thumb" / MD5[:2]
    persist_dir = root / "business" / "emoticon" / "Persist" / MD5[:2]
    thumb_dir.mkdir(parents=True)
    persist_dir.mkdir(parents=True)
    thumb = thumb_dir / f"{MD5}.thumb"
    persist = persist_dir / MD5
    thumb.write_bytes(encrypted_emoticon(
        b"\x89PNG\r\n\x1a\n" + b"\x00" * 40 + b"IEND"))
    persist.write_bytes(encrypted_emoticon(wxgf_plain(1200)))
    return root, thumb, persist


@pytest.mark.parametrize("thumbnail_first", [True, False])
def test_collect_media_prefers_animated_original_over_thumbnail(
        tmp_path: Path, monkeypatch, thumbnail_first: bool):
    """无论 rglob 把 Thumb 还是 Persist 排在前面，都必须导出完整动图。"""
    root, thumb, persist = _account_with_thumb_and_original(tmp_path)
    gif = _fake_gif()
    monkeypatch.setattr(v4, "wxgf_frame_count", lambda data, dll_path=None: 21)
    monkeypatch.setattr(v4, "wxam_decode",
                        lambda data, mode, dll_path=None: gif if mode == 3 else None)
    order = [thumb, persist] if thumbnail_first else [persist, thumb]
    monkeypatch.setattr(media, "find_candidates", lambda hint, index: list(order))
    session = tmp_path / "session"
    summary, by_owner = media.collect_media(
        root, session / "media", _sticker_hints(), {"sticker"},
        v4=v4.MediaKeys(IMAGE_KEY, EMO_KEY, XOR_KEY),
    )
    assert summary["exported"] == 1 and summary["failed"] == 0
    entry = by_owner["chat|db|1"][0]
    assert entry["format"] == "gif" and entry["relative_path"].endswith(".gif")
    assert "wxam2gif" in entry["decoder"] and "完整" in entry["note"]
    assert (session / entry["relative_path"]).read_bytes() == gif
    assert entry["sha256"] == hashlib.sha256(gif).hexdigest()
    media.verify_media_files(session, [{"media": [entry]}], summary)


def test_rank_candidates_puts_persist_before_thumb_with_real_index(tmp_path: Path):
    root, thumb, persist = _account_with_thumb_and_original(tmp_path)
    _files, index = media.build_cache_index(root)
    hint = _sticker_hints()[0]
    found = media.find_candidates(hint, index)
    assert set(found) == {thumb, persist}
    ranked = media.rank_candidates(
        found, hint, v4.MediaKeys(IMAGE_KEY, EMO_KEY, XOR_KEY))
    assert ranked[0] == persist


def test_thumbnail_still_exports_when_original_is_absent(tmp_path: Path):
    """本机只有静态预览时仍如实导出预览，不误报 missing / failed。"""
    root, _thumb, persist = _account_with_thumb_and_original(tmp_path)
    persist.unlink()
    session = tmp_path / "session"
    summary, by_owner = media.collect_media(
        root, session / "media", _sticker_hints(), {"sticker"},
        v4=v4.MediaKeys(IMAGE_KEY, EMO_KEY, XOR_KEY),
    )
    assert summary["exported"] == 1 and summary["failed"] == 0
    entry = by_owner["chat|db|1"][0]
    assert entry["status"] == "exported" and entry["format"] == "png"


def test_no_key_material_or_cdn_clues_in_export_result(tmp_path: Path, monkeypatch):
    root = _account_with_emoticon(tmp_path)
    monkeypatch.setattr(v4, "wxgf_to_jpeg", lambda data, dll_path=None: None)
    summary, by_owner = media.collect_media(
        root, tmp_path / "session2" / "media", _sticker_hints(), {"sticker"},
        v4=v4.MediaKeys(IMAGE_KEY, EMO_KEY, XOR_KEY),
    )
    serialized = json.dumps({"summary": summary, "by_owner": by_owner}, ensure_ascii=False)
    for forbidden in (SEED, IMAGE_KEY.decode(), "image_key", "emoticon_key", "cdnurl", "aeskey"):
        assert forbidden not in serialized


@pytest.mark.parametrize("relative", ["business/emoticon", "cache"])
def test_cache_index_includes_wechat4_directories(tmp_path: Path, relative: str):
    folder = tmp_path / "xwechat_files" / "acct_abcd" / relative / "2026-11" / "Emoticon" / MD5[:2]
    folder.mkdir(parents=True)
    (folder / MD5).write_bytes(b"x" * 64)
    files, index = media.build_cache_index(tmp_path / "xwechat_files" / "acct_abcd")
    assert any(path.name == MD5 for path in files)
    assert MD5 in index
