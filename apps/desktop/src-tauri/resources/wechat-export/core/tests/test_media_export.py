"""媒体导出的合成测试：全部使用假数据，绝不访问真实微信目录或聊天内容。"""
import hashlib
import json
from pathlib import Path
import sqlite3
import sys
from types import SimpleNamespace

import pytest
import export_wechat as target
import media_export as media

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="完整实时入口针对 Windows")

AES_KEY = b"0123456789abcdef"
MD5_A = "a" * 32
MD5_B = "b" * 32
MD5_C = "c" * 32
MD5_D = "d" * 32
MD5_E = "e" * 32
MD5_F = "f" * 32

JPG = b"\xff\xd8\xff" + b"SYNTHETIC-JPEG" * 4 + b"\xff\xd9"
SILK = b"#!SILK_V3" + b"\x00" * 40
WXGF = b"wxgf" + b"\x02" * 44
MP4 = b"\x00\x00\x00\x18ftypmp42" + b"\x00" * 40
PDF = b"%PDF-1.7\n" + b"SYNTHETIC-FILE" * 4
V2_PLAIN = b"\xff\xd8\xff" + b"A" * 59 + b"\xff\xd9"  # 64 字节，AES 块对齐


def xor_bytes(data: bytes, key: int) -> bytes:
    return bytes(byte ^ key for byte in data)


def make_hint(kind: str, md5: str, owner: str = "owner-1", name: str = "", key: str = "") -> dict:
    hint = media.extract_hints(
        f'<msg><img aeskey="{key}" md5="{md5}" /></msg>', kind,
        owner, 1, 100, "wxid_example",
    )[0]
    hint["md5"] = md5
    hint["identifiers"] = [md5]
    hint["display_name"] = media.safe_display_name(name, fallback=media.KIND_LABELS[kind])
    if key:
        hint["aes_key"] = key
    return hint


# ---------------------------------------------------------------------------
# 格式识别与解码器
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("raw,expected", [
    (JPG, "jpeg"), (SILK, "silk"), (WXGF, "wxgf"),
    (MP4, "mp4"), (PDF, "pdf"),
])
def test_identify_and_verify_known_containers(raw, expected):
    ext, fmt = media.identify_format(raw)
    assert fmt == expected
    assert media.verify_container(raw, fmt)
    assert media.decode_plain(raw) == (raw, "plain")


@pytest.mark.parametrize("raw,expected", [
    (b"RIFF" + b"\x00" * 4 + b"AVI " + b"\x00" * 40, "avi"),
    (b"\x1aE\xdf\xa3" + b"\x00" * 40, "matroska"),
    (b"FLV\x01" + b"\x00" * 40, "flv"),
    (b"\xff\xfb" + b"\x00" * 40, "mp3"),
])
def test_video_and_audio_containers_are_recognized(raw, expected):
    ext, fmt = media.identify_format(raw)
    assert fmt == expected
    assert media.verify_container(raw, fmt)


def test_unknown_file_formats_are_exported_opaque_but_dat_is_never_guessed():
    raw = b"\x00" * 20 + b"custom-document-content" + b"\x00" * 20
    assert media.identify_format(raw) is None
    ext, fmt = media.identify_format(raw, allow_opaque=True)
    assert (ext, fmt) == (".bin", "binary")
    data, decoder, reason = media.decode_candidate(raw, [], allow_opaque=True)
    assert data == raw and decoder == "opaque" and reason == ""
    assert media.refine_extension(raw, ext, fmt, "报告", "报告.xyz") == ".xyz"
    assert not media.opaque_allowed({"kind": "file"}, Path("msg/file/cache.dat"))
    assert media.opaque_allowed({"kind": "video"}, Path("msg/video/clip.mp4"))


def test_collect_media_exports_unknown_document_with_original_extension(tmp_path):
    root = build_account(tmp_path)
    raw = b"SYNTHETIC-UNKNOWN-FORMAT" + b"\x00" * 40
    put(root, "msg/file", f"{MD5_E}.xyz", raw)
    summary, by_owner = media.collect_media(
        root, tmp_path / "session" / "media",
        [make_hint("file", MD5_E, "m-doc", name="报告.xyz")], {"file"},
    )
    assert summary["exported"] == 1 and summary["failed"] == 0
    entry = by_owner["m-doc"][0]
    assert entry["status"] == "exported" and entry["format"] == "binary"
    assert entry["relative_path"].endswith(".xyz")
    assert "原样导出" in entry["note"]
    assert (tmp_path / "session" / "media" / Path(entry["relative_path"]).name).read_bytes() == raw


def test_single_byte_xor_is_recovered_without_any_key():
    cipher = xor_bytes(JPG, 0x5A)
    assert media.identify_format(cipher) is None
    plain, decoder = media.decode_xor(cipher)
    assert plain == JPG and decoder == "xor-5a"
    data, used, reason = media.decode_candidate(cipher, [])
    assert data == JPG and used.startswith("xor-") and reason == ""


def test_v2_aes_ecb_head_is_recovered_when_key_is_available():
    from Crypto.Cipher import AES
    encrypted_head = AES.new(AES_KEY, AES.MODE_ECB).encrypt(V2_PLAIN)
    assert media.identify_format(encrypted_head) is None
    data, decoder, reason = media.decode_candidate(encrypted_head, [AES_KEY])
    assert data == V2_PLAIN and decoder == "v2-aes-128-ecb" and reason == ""


def test_missing_key_and_unknown_layout_are_explicit_failures():
    from Crypto.Cipher import AES
    encrypted_head = AES.new(AES_KEY, AES.MODE_ECB).encrypt(V2_PLAIN)
    assert media.decode_candidate(encrypted_head, [])[2] == "key_unavailable"
    garbage = b"\x00" * 64
    assert media.decode_candidate(garbage, [AES_KEY])[2] in {
        "key_unavailable", "unsupported_layout_or_key",
    }
    assert media.decode_candidate(garbage, [AES_KEY])[0] is None


def test_damaged_container_is_never_accepted():
    truncated = JPG[:-2]
    assert media.verify_container(truncated, "jpeg") is False
    assert media.decode_plain(truncated) is None


def test_prefixed_silk_keeps_its_container_header():
    # 0x02 是 SILK v3 规范的头部长度标记，不是多余前缀；剥掉后解码器会直接失败，
    # 所以规范化只统一扩展名/格式名，字节必须原样保留。
    prefixed = b"\x02" + SILK
    ext, fmt = media.identify_format(prefixed)
    assert fmt == "silk_prefixed"
    plain, new_ext, new_fmt = media.normalize_bytes(prefixed, fmt, ext)
    assert plain == prefixed and new_ext == ".silk" and new_fmt == "silk"


def test_zip_family_extension_uses_display_name_only_as_text():
    zipped = b"PK\x03\x04" + b"[Content_Types].xml" + b"\x00" * 32
    assert media.refine_extension(zipped, ".zip", "zip", "报告.docx") == ".docx"
    assert media.refine_extension(zipped, ".zip", "zip", "") == ".docx"


# ---------------------------------------------------------------------------
# 线索抽取与文件名安全
# ---------------------------------------------------------------------------

def test_hints_keep_only_identifiers_and_never_leak_transport_material():
    xml = ('<msg><img aeskey="deadbeefdeadbeefdeadbeefdeadbeef" '
           'md5="11111111111111111111111111111111" '
           'cdnthumburl="https://cdn.example.invalid/secret-token" /></msg>')
    hint = media.extract_hints(xml, "image", "owner-1", 7, 100, "wxid_example")[0]
    dump = json.dumps(hint, ensure_ascii=False)
    assert "cdn.example.invalid" not in dump
    assert "secret-token" not in dump
    assert hint["aes_key"] == "deadbeefdeadbeefdeadbeefdeadbeef"
    assert "11111111111111111111111111111111" in hint["identifiers"]
    assert hint["forward_index"] is None


def test_chat_supplied_file_names_are_display_only_and_never_become_paths():
    hostile = '../../../Windows/System32/evil\x00.png'
    cleaned = media.safe_display_name(hostile, fallback="媒体")
    assert "/" not in cleaned and "\\" not in cleaned and "\x00" not in cleaned
    assert not Path(cleaned).is_absolute()
    assert all(part not in {"..", "."} for part in Path(cleaned).parts)
    hint = make_hint("image", MD5_A, name=hostile)
    assert hint["display_name"] == cleaned
    assert hostile not in json.dumps(hint, ensure_ascii=False)


def test_key_candidates_are_derived_only_from_in_memory_hex_clues():
    hint = make_hint("image", MD5_A, key=AES_KEY.hex())
    keys = media.key_candidates(hint)
    assert AES_KEY in keys and bytes.fromhex(MD5_A) in keys
    assert all(isinstance(key, bytes) for key in keys)


# ---------------------------------------------------------------------------
# 缓存索引与提取主流程
# ---------------------------------------------------------------------------

def build_account(tmp_path: Path) -> Path:
    root = tmp_path / "xwechat_files" / "wxid_example_abcd"
    (root / "db_storage" / "message").mkdir(parents=True)
    return root


def put(root: Path, subdir: str, name: str, data: bytes) -> None:
    folder = root / subdir
    folder.mkdir(parents=True, exist_ok=True)
    (folder / name).write_bytes(data)


def test_collect_media_exports_five_kinds_and_reports_missing(tmp_path):
    root = build_account(tmp_path)
    put(root, "msg/attach/Img", f"{MD5_A}.dat", JPG)
    put(root, "msg/voice", f"{MD5_B}.dat", xor_bytes(SILK, 0x3C))
    put(root, "msg/emoji", f"{MD5_C}.dat", WXGF)
    put(root, "msg/video", f"{MD5_D}.dat", MP4)
    put(root, "msg/file", f"{MD5_E}.dat", PDF)
    hints = [
        make_hint("image", MD5_A, "m1"), make_hint("voice", MD5_B, "m2"),
        make_hint("sticker", MD5_C, "m3"), make_hint("video", MD5_D, "m4"),
        make_hint("file", MD5_E, "m5"), make_hint("image", MD5_F, "m6"),
    ]
    events = []
    out = tmp_path / "session" / "media"
    summary, by_owner = media.collect_media(
        root, out, hints, set(media.DEFAULT_KINDS),
        lambda event, data: events.append((event, data)),
    )
    assert summary["exported"] == 5 and summary["missing"] == 1
    assert summary["failed"] == 0 and summary["status"] == "partial"
    assert summary["by_kind"]["语音"]["exported"] == 1
    assert by_owner["m6"][0]["status"] == "missing"
    exported = [entry for group in by_owner.values() for entry in group
                if entry["status"] == "exported"]
    assert len({entry["relative_path"] for entry in exported}) == 5
    # 文档类附件（PDF/DOCX/XLSX…）单独放 files/，其余媒体仍在 media/。
    session = tmp_path / "session"
    for entry in exported:
        path = session / entry["relative_path"]
        assert path.is_file()
        assert hashlib.sha256(path.read_bytes()).hexdigest() == entry["sha256"]
        assert "aes_key" not in entry and "cdn" not in json.dumps(entry)
    pdf_entry = next(entry for entry in exported if entry["relative_path"].endswith(".pdf"))
    assert pdf_entry["relative_path"].startswith("files/")
    assert all(
        entry["relative_path"].startswith("media/")
        for entry in exported if entry is not pdf_entry
    )
    assert summary["files_directory"].endswith("files")
    assert any(event == "media_done" for event, _ in events)
    assert any(event == "media_index_ready" for event, _ in events)


def test_kind_selection_skips_unselected_types(tmp_path):
    root = build_account(tmp_path)
    put(root, "msg/attach/Img", f"{MD5_A}.dat", JPG)
    put(root, "msg/voice", f"{MD5_B}.dat", SILK)
    hints = [make_hint("image", MD5_A, "m1"), make_hint("voice", MD5_B, "m2")]
    summary, by_owner = media.collect_media(
        root, tmp_path / "out" / "media", hints, {"image"}, None,
    )
    assert summary["exported"] == 1 and summary["skipped"] == 1
    assert by_owner["m2"][0]["status"] == "skipped"


def test_undecodable_cache_is_a_failed_item_not_a_bad_file(tmp_path):
    root = build_account(tmp_path)
    put(root, "msg/attach/Img", f"{MD5_A}.dat", b"\x00" * 64)
    summary, by_owner = media.collect_media(
        root, tmp_path / "out" / "media",
        [make_hint("image", MD5_A, "m1")], {"image"}, None,
    )
    assert summary["failed"] == 1 and summary["exported"] == 0
    assert summary["status"] == "incomplete"
    assert by_owner["m1"][0]["reason"] in {"key_unavailable", "unsupported_layout_or_key"}
    assert not [path for path in (tmp_path / "out" / "media").iterdir() if path.is_file()]


def test_index_never_leaves_the_selected_account_directory(tmp_path):
    root = build_account(tmp_path)
    outside = tmp_path / "another_account" / "msg" / "attach"
    outside.mkdir(parents=True)
    (outside / f"{MD5_A}.dat").write_bytes(JPG)
    put(root, "msg/attach/Img", f"{MD5_B}.dat", JPG)
    files, index = media.build_cache_index(root)
    assert all(str(path).startswith(str(root.resolve())) for path in files)
    assert not any("another_account" in str(path) for path in files)
    assert index.get(MD5_A) is None


def test_verify_media_files_detects_mismatch(tmp_path):
    session = tmp_path / "session"
    (session / "media").mkdir(parents=True)
    payload = (session / "media" / "0001_abcd.jpg").write_bytes(JPG)
    digest = hashlib.sha256(JPG).hexdigest()
    entry = {"status": "exported", "relative_path": "media/0001_abcd.jpg", "sha256": digest}
    summary = {"exported": 1}
    media.verify_media_files(session, [{"media": [entry]}], summary)
    with pytest.raises(ValueError, match="不一致"):
        media.verify_media_files(session, [{"media": [entry]}], {"exported": 2})
    with pytest.raises(ValueError, match="哈希"):
        media.verify_media_files(session, [{"media": [{**entry, "sha256": "0" * 64}]}], summary)
    with pytest.raises(ValueError, match="不合法|越界"):
        media.verify_media_files(session, [{"media": [{**entry, "relative_path": "media/../escape"}]}], summary)


# ---------------------------------------------------------------------------
# CLI 参数门控（默认关闭、严格模式必须配套）
# ---------------------------------------------------------------------------

def test_media_flags_are_opt_in_and_validated_before_any_data_access():
    args, _, _ = target.parse_args(["--include-media", "--output-root", "out"])
    assert args.include_media is True and args.media_kind_set is None
    args, _, _ = target.parse_args(["--include-media", "--media-kinds", "image,voice",
                                    "--strict-media", "--output-root", "out"])
    assert args.media_kind_set == {"image", "voice"} and args.strict_media is True
    for flags in (["--strict-media"], ["--media-kinds", "image"],
                  ["--include-media", "--media-kinds", "bogus"]):
        with pytest.raises(SystemExit):
            target.parse_args(flags)
    plain, _, _ = target.parse_args([])
    assert plain.include_media is False and plain.strict_media is False


def test_default_format_message_still_discards_transport_xml():
    row = {"local_type": 3, "create_time": 1, "sender_username": "wxid_example",
           "local_id": 1, "server_id": 1,
           "message_content": '<msg><img aeskey="synthetic-only" md5="abcd"/></msg>'}
    item = target.format_message(row, "wxid_example", "synthetic.db")
    assert item["content"] == "[图片]" and item["media_exported"] is False
    assert "synthetic-only" not in json.dumps(item, ensure_ascii=False)
    assert "_media_hints" not in item

    enabled = target.format_message(row, "wxid_example", "synthetic.db",
                                    include_media=True, chat_username="wxid_example")
    assert "_media_hints" in enabled
    assert "synthetic-only" not in json.dumps(
        {key: value for key, value in enabled.items() if key != "_media_hints"},
        ensure_ascii=False,
    )


# ---------------------------------------------------------------------------
# 端到端：合成账号 + 合成媒体，验证原子输出与不写密钥
# ---------------------------------------------------------------------------

@pytest.fixture
def media_account(tmp_path, monkeypatch):
    root = build_account(tmp_path)
    storage = root / "db_storage"
    encrypted = b"0123456789abcdef" + bytes(target.PAGE - 16)
    (storage / "message" / "message_0.db").write_bytes(encrypted)
    put(root, "msg/attach/Img", f"{MD5_A}.dat", JPG)
    put(root, "msg/voice", f"{MD5_B}.dat", SILK)

    con = sqlite3.connect(":memory:")
    con.execute("CREATE TABLE Name2Id(user_name TEXT)")
    con.execute("INSERT INTO Name2Id VALUES('wxid_example')")
    con.execute(
        f'CREATE TABLE "{target.TARGET_TABLE}"('
        "local_id INTEGER,server_id INTEGER,create_time INTEGER,"
        "local_type INTEGER,real_sender_id INTEGER,message_content BLOB)"
    )
    con.execute(
        f'INSERT INTO "{target.TARGET_TABLE}" VALUES(1,1,100,3,1,?)',
        (f'<msg><img aeskey="deadbeefdeadbeefdeadbeefdeadbeef" md5="{MD5_A}" '
         'cdnthumburl="https://cdn.invalid/secret"/></msg>',),
    )
    con.execute(
        f'INSERT INTO "{target.TARGET_TABLE}" VALUES(2,2,101,34,1,?)',
        (f'<msg><voicemsg md5="{MD5_B}" /></msg>',),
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


def test_full_export_with_media_writes_validated_files_and_no_secrets(media_account):
    result = target.export(100, 200, media_account, include_media=True,
                           on_event=lambda event, data: None)
    assert result["status"] == "complete" and result["messages"] == 2
    assert result["media"]["exported"] == 2 and result["media"]["failed"] == 0
    folder = Path(result["json_file"]).parent
    assert (folder / "聊天记录.txt").is_file()
    assert (folder / "验证报告.json").is_file()
    assert len(list((folder / "media").iterdir())) == 2
    report = json.loads((folder / "验证报告.json").read_text(encoding="utf-8"))
    assert report["media_files_exported"] == 2
    assert report["media"]["status"] == "complete"
    structured = json.loads((folder / "聊天记录.json").read_text(encoding="utf-8"))
    assert structured["metadata"]["media"]["exported"] == 2
    blob = (folder / "聊天记录.json").read_text(encoding="utf-8") + \
           (folder / "聊天记录.txt").read_text(encoding="utf-8") + \
           (folder / "验证报告.json").read_text(encoding="utf-8")
    for secret in ("deadbeefdeadbeefdeadbeefdeadbeef", "cdn.invalid", "secret",
                   "aeskey", "cdnthumburl"):
        assert secret not in blob
    for item in structured["messages"]:
        assert "_media_hints" not in item
        for entry in item.get("media", []):
            assert "aes_key" not in entry and entry["relative_path"].startswith("media/")
    assert "媒体已导出" in (folder / "聊天记录.txt").read_text(encoding="utf-8")
    assert not [path for path in media_account.iterdir() if path.name.endswith(".tmp")]


def test_disabled_media_keeps_legacy_output_shape(media_account):
    result = target.export(100, 200, media_account)
    assert "media" not in result
    folder = Path(result["json_file"]).parent
    assert not (folder / "media").exists()
    report = json.loads((folder / "验证报告.json").read_text(encoding="utf-8"))
    assert report["media_files_exported"] is False
    assert report["media"]["status"] == "disabled"


def test_strict_mode_failure_leaves_no_partial_output(tmp_path, media_account, monkeypatch):
    # 让缓存文件变成无法解码的数据，严格模式必须整体失败并清理 .tmp。
    for path in (media_account.parent / "xwechat_files" / "wxid_example_abcd").rglob("*.dat"):
        path.write_bytes(b"\x00" * 64)
    with pytest.raises(RuntimeError, match="严格模式中止"):
        target.export(100, 200, media_account, include_media=True, strict_media=True,
                      on_event=lambda event, data: None)
    assert list(media_account.iterdir()) == []


def test_media_module_has_no_network_or_key_persistence_path():
    source = Path(media.__file__).read_text(encoding="utf-8")
    for forbidden in ("import socket", "import urllib", "import requests", "urlopen",
                      "httpx", "telemetry", "sentry"):
        assert forbidden not in source
    assert "http://" not in source and "https://" not in source


def test_probe_is_read_only_and_emits_statistics_only(tmp_path):
    import probe_media
    root = build_account(tmp_path)
    put(root, "msg/attach/Img", "sample.dat", JPG)
    put(root, "msg/voice", "sample2.dat", xor_bytes(SILK, 0x11))
    data = probe_media.probe(root)
    assert data["status"] == "probed" and data["candidate_files"] == 2
    assert data["decoder_hints"]["plain_containers"] == 1
    assert data["decoder_hints"]["xor_v0v1"] == 1
    blob = json.dumps(data, ensure_ascii=False)
    assert "sample.dat" not in blob and "sample2.dat" not in blob
    assert "xwechat_files" not in blob and "db_storage" not in blob


# ---------------------------------------------------------------------------
# 4.x 内容 md5 回退：缓存文件按 CDN media id 命名，文件名匹配必然落空
# ---------------------------------------------------------------------------

def test_extract_hints_reads_video_length_attribute_and_content_md5s():
    # 4.x 把视频字节数写在 videomsg 的 length 属性里，且 md5 分散在多处属性。
    xml = ('<msg><videomsg length="475070" md5="abcdef0123456789abcdef0123456789" '
           'newmd5="11111111111111111111111111111111" '
           'originsourcemd5="22222222222222222222222222222222" '
           'aeskey="deadbeefdeadbeefdeadbeefdeadbeef" /></msg>')
    hint = media.extract_hints(xml, "video", "owner-1", 1, 100, "wxid_example")[0]
    assert hint["size_hint"] == 475070
    assert "abcdef0123456789abcdef0123456789" in hint["content_md5s"]
    assert "11111111111111111111111111111111" in hint["content_md5s"]
    assert "22222222222222222222222222222222" in hint["content_md5s"]
    # aeskey 绝不能进入内容 md5 线索。
    assert "deadbeefdeadbeefdeadbeefdeadbeef" not in hint["content_md5s"]
    assert "deadbeefdeadbeefdeadbeefdeadbeef" in hint["identifiers"]


def test_content_md5_matches_cache_named_by_cdn_media_id(tmp_path):
    """真机复现：视频 md5=内容 md5，缓存却叫 CDN id；文件名匹配 0 命中。"""
    root = build_account(tmp_path)
    video = MP4 + b"\x11" * 64  # 完整 mp4 容器
    content_md5 = hashlib.md5(video).hexdigest()
    # 文件名是完全无关的 CDN media id，find_candidates 无法命中。
    cdn_id = "04134e9428186c936f05cd9c93ec2d23"
    put(root, "msg/video/2026-11", cdn_id + ".mp4", video)
    hint = make_hint("video", content_md5, owner="m-video", name="视频")
    hint["size_hint"] = len(video)
    hint["content_md5s"] = [content_md5, "f" * 32]  # 含一个不存在的 md5

    files, name_index = media.build_cache_index(root)
    assert media.find_candidates(hint, name_index) == []  # 文件名路径确实落空
    digest_index = media.build_content_md5_index(files)
    assert media.find_by_content_md5(hint, digest_index) == [root / "msg/video/2026-11" / (cdn_id + ".mp4")]

    summary, by_owner = media.collect_media(
        root, tmp_path / "out" / "media", [hint], {"video"},
    )
    assert summary["exported"] == 1 and summary["missing"] == 0 and summary["failed"] == 0
    entry = by_owner["m-video"][0]
    assert entry["status"] == "exported" and entry["format"] == "mp4"
    out_file = tmp_path / "out" / "media" / Path(entry["relative_path"]).name
    assert out_file.read_bytes() == video


def test_content_md5_never_matches_on_wrong_digest(tmp_path):
    """内容 md5 是 128 位强证据：对不上的缓存绝不冒充，保持 missing。"""
    root = build_account(tmp_path)
    video = MP4 + b"\x22" * 48
    put(root, "msg/video/2026-11", "some_cdn_id.mp4", video)
    hint = make_hint("video", "0" * 32, owner="m-wrong")
    hint["content_md5s"] = ["0" * 32]
    summary, by_owner = media.collect_media(
        root, tmp_path / "out" / "media", [hint], {"video"},
    )
    assert summary["exported"] == 0 and summary["missing"] == 1
    assert by_owner["m-wrong"][0]["status"] == "missing"


def test_content_md5_index_reports_budget_event(tmp_path):
    root = build_account(tmp_path)
    put(root, "msg/video/2026-11", "cdn.mp4", MP4 + b"\x33" * 32)
    files, _ = media.build_cache_index(root)
    events = []
    index = media.build_content_md5_index(files, lambda event, data: events.append((event, data)))
    assert any(event == "content_md5_index_ready" for event, _ in events)
    assert index  # 至少有一条内容 md5


# ---------------------------------------------------------------------------
# H.265 视频封面（内置播放器无 HEVC 扩展时显示封面，不再空白）
# ---------------------------------------------------------------------------

def h265_mp4(width: int = 1280, height: int = 576) -> bytes:
    """合成一个带 stsd/hvc1 sample entry 的最小 mp4，宽高写在 entry+32/+34。"""
    import struct
    ftyp = b"\x00\x00\x00\x18ftypmp42" + b"\x00" * 16
    entry = b"\x00\x00\x00\x28hvc1" + b"\x00" * 24 + struct.pack(">HH", width, height)
    stsd = b"stsd" + b"\x00" * 8 + entry
    moov = b"\x00" + stsd
    return ftyp + moov + b"\x00" * 16


def jpeg_with_size(width: int, height: int) -> bytes:
    """合成一个带 SOF0 的 JPEG，jpeg_dimensions 能读出宽高。"""
    import struct
    sof = b"\xff\xc0" + struct.pack(">H", 17) + b"\x08" + struct.pack(">HH", height, width)
    return b"\xff\xd8" + sof + b"\xff\xda" + b"\x00" * 16 + b"\xff\xd9"


def test_video_codec_detects_hvc1_from_stsd():
    assert media.video_codec(h265_mp4()) == "hvc1"
    avc = h265_mp4().replace(b"hvc1", b"avc1", 1)
    assert media.video_codec(avc) == "avc1"
    assert media.video_codec(MP4) == ""  # 合成的基础 mp4 没有 stsd


def test_video_and_jpeg_dimensions_match():
    assert media.video_dimensions(h265_mp4(1280, 576)) == (1280, 576)
    assert media.jpeg_dimensions(jpeg_with_size(1280, 576)) == (1280, 576)
    assert media.jpeg_dimensions(JPG) == (0, 0)  # 合成 JPEG 无 SOF


def test_find_video_poster_strictly_requires_matching_dimensions(tmp_path):
    root = build_account(tmp_path)
    video = h265_mp4(1280, 576) + b"\x44" * 32
    content_md5 = hashlib.md5(video).hexdigest()
    cdn_id = "04134e9428186c936f05cd9c93ec2d23"
    video_path = put(root, "msg/video/2026-11", cdn_id + ".mp4", video) or \
        (root / "msg/video/2026-11" / (cdn_id + ".mp4"))
    hint = make_hint("video", content_md5, owner="m-cover")
    hint["content_md5s"] = [content_md5]

    # 尺寸不一致的 JPEG 绝不能被当作封面。
    put(root, "msg/video/2026-11", cdn_id + ".jpg", jpeg_with_size(640, 360))
    assert media.find_video_poster(video_path, hint, None, video) is None

    # 尺寸一致 + 通过 JPEG 完整性校验才接受。
    cover = jpeg_with_size(1280, 576)
    put(root, "msg/video/2026-11", cdn_id + ".jpg", cover)
    assert media.find_video_poster(video_path, hint, None, video) == video_path.with_suffix(".jpg")


def test_export_h265_video_includes_cover_and_codec(tmp_path):
    """真机场景：H.265 视频导出时附带封面并标注 codec，验证报告仍通过。"""
    root = build_account(tmp_path)
    video = h265_mp4(1280, 576) + b"\x55" * 48
    content_md5 = hashlib.md5(video).hexdigest()
    cdn_id = "04134e9428186c936f05cd9c93ec2d23"
    put(root, "msg/video/2026-11", cdn_id + ".mp4", video)
    put(root, "msg/video/2026-11", cdn_id + ".jpg", jpeg_with_size(1280, 576))
    hint = make_hint("video", content_md5, owner="m-h265", name="视频")
    hint["content_md5s"] = [content_md5]

    summary, by_owner = media.collect_media(
        root, tmp_path / "out" / "media", [hint], {"video"},
    )
    assert summary["exported"] == 1
    entry = by_owner["m-h265"][0]
    assert entry["codec"] == "hvc1"
    assert entry["poster_path"].startswith("media/") and entry["poster_path"].endswith("_poster.jpg")
    assert "H.265/HEVC" in entry["note"]
    cover_path = tmp_path / "out" / Path(entry["poster_path"])
    assert cover_path.is_file()
    assert hashlib.sha256(cover_path.read_bytes()).hexdigest() == entry["poster_sha256"]
    # 封面加入后 verify_media_files 的计数仍应通过。
    media.verify_media_files(tmp_path / "out", [{"media": [entry]}], summary)


def test_document_attachments_go_to_files_directory(tmp_path):
    """docx/pdf/xlsx 等文档单独进 files/，不再和图片视频混在 media/。"""
    root = build_account(tmp_path)
    docx = b"PK\x03\x04" + b"SYNTHETIC-DOCX" * 6
    put(root, "msg/file", f"{MD5_E}.dat", docx)
    session = tmp_path / "session"
    summary, by_owner = media.collect_media(
        root, session / "media",
        [make_hint("file", MD5_E, "m-doc", name="会议纪要.docx")], {"file"},
    )
    entry = by_owner["m-doc"][0]
    assert entry["status"] == "exported"
    assert entry["relative_path"].startswith("files/")
    assert (session / entry["relative_path"]).read_bytes() == docx
    media_dir = session / "media"
    assert not media_dir.exists() or not any(media_dir.iterdir())
    assert media.attachment_folder(".PDF") == "files"
    assert media.attachment_folder(".xlsx") == "files"
    assert media.attachment_folder(".mp4") == "media"
    assert media.attachment_folder("") == "media"
    assert summary["files_directory"].endswith("files")


def test_document_attachments_go_to_files_directory(tmp_path):
    """docx/pdf/xlsx 等文档单独进 files/，不再和图片视频混在 media/。"""
    root = build_account(tmp_path)
    docx = b"PK\x03\x04" + b"SYNTHETIC-DOCX" * 6
    put(root, "msg/file", f"{MD5_E}.dat", docx)
    session = tmp_path / "session"
    summary, by_owner = media.collect_media(
        root, session / "media",
        [make_hint("file", MD5_E, "m-doc", name="会议纪要.docx")], {"file"},
    )
    entry = by_owner["m-doc"][0]
    assert entry["status"] == "exported"
    assert entry["relative_path"].startswith("files/")
    assert (session / entry["relative_path"]).read_bytes() == docx
    media_dir = session / "media"
    assert not media_dir.exists() or not any(media_dir.iterdir())
    assert media.attachment_folder(".PDF") == "files"
    assert media.attachment_folder(".xlsx") == "files"
    assert media.attachment_folder(".mp4") == "media"
    assert media.attachment_folder("") == "media"
    assert summary["files_directory"].endswith("files")


def test_verify_media_files_accepts_files_directory(tmp_path):
    """回读校验要同时认可 media/ 与 files/，但仍拒绝任意其它前缀。"""
    session = tmp_path / "session"
    (session / "files").mkdir(parents=True)
    payload = b"%PDF-1.7\nSYNTHETIC"
    digest = hashlib.sha256(payload).hexdigest()
    (session / "files" / "0001_abcd.pdf").write_bytes(payload)
    entry = {"status": "exported", "relative_path": "files/0001_abcd.pdf", "sha256": digest}
    media.verify_media_files(session, [{"media": [entry]}], {"exported": 1})
    with pytest.raises(ValueError):
        media.verify_media_files(
            session,
            [{"media": [{**entry, "relative_path": "other/0001_abcd.pdf"}]}],
            {"exported": 1},
        )


def test_verify_media_files_accepts_files_directory(tmp_path):
    """回读校验要同时认可 media/ 与 files/，但仍拒绝任意其它前缀。"""
    session = tmp_path / "session"
    (session / "files").mkdir(parents=True)
    payload = b"%PDF-1.7\nSYNTHETIC"
    digest = hashlib.sha256(payload).hexdigest()
    (session / "files" / "0001_abcd.pdf").write_bytes(payload)
    entry = {"status": "exported", "relative_path": "files/0001_abcd.pdf", "sha256": digest}
    media.verify_media_files(session, [{"media": [entry]}], {"exported": 1})
    with pytest.raises(ValueError):
        media.verify_media_files(
            session,
            [{"media": [{**entry, "relative_path": "other/0001_abcd.pdf"}]}],
            {"exported": 1},
        )


# ---------------------------------------------------------------------------
# 4.x 语音：只存在 media_*.db 的 VoiceInfo.voice_data，没有文件缓存
# ---------------------------------------------------------------------------

def test_collect_media_writes_embedded_voice_blob_verbatim(tmp_path):
    """BLOB 必须原样落盘：0x02 是 SILK v3 的头部标记，剥掉就解不出声。"""
    root = build_account(tmp_path)
    hint = make_hint("voice", MD5_B, "voice-owner")
    hint["voice_blob"] = b"\x02" + SILK
    summary, by_owner = media.collect_media(
        root, tmp_path / "session" / "media", [hint], {"voice"})
    assert summary["exported"] == 1 and summary["missing"] == 0
    entry = by_owner["voice-owner"][0]
    assert entry["format"] == "silk" and entry["decoder"] == "db-voice-blob"
    written = (tmp_path / "session" / entry["relative_path"]).read_bytes()
    assert written == b"\x02" + SILK
    assert hashlib.sha256(written).hexdigest() == entry["sha256"]


def test_embedded_voice_blob_without_silk_header_is_not_written(tmp_path):
    """容器头不对就不落盘，如实记 missing，绝不把坏数据当语音导出。"""
    root = build_account(tmp_path)
    hint = make_hint("voice", MD5_B, "voice-bad")
    hint["voice_blob"] = b"not-a-silk-stream"
    summary, by_owner = media.collect_media(
        root, tmp_path / "session" / "media", [hint], {"voice"})
    assert summary["exported"] == 0
    assert by_owner["voice-bad"][0]["status"] == "missing"
    assert not list((tmp_path / "session" / "media").glob("*.silk"))


def test_collect_voice_blobs_requires_chat_local_id_and_time_to_match(tmp_path):
    """VoiceInfo 与消息行没有外键，只有三元组全等才认；缺一项就丢弃。"""
    import contextlib

    db = tmp_path / "media_0.db"
    db.write_bytes(b"\x00" * 5000)  # 只要够 PAGE 大小，内容由 fake database 提供

    @contextlib.contextmanager
    def fake_database(_path):
        con = sqlite3.connect(":memory:")
        con.row_factory = sqlite3.Row
        con.execute("CREATE TABLE Name2Id (user_name TEXT)")
        con.executemany("INSERT INTO Name2Id (user_name) VALUES (?)",
                        [("wxid_a",), ("123@chatroom",)])
        con.execute("CREATE TABLE VoiceInfo (chat_name_id INTEGER, create_time INTEGER,"
                    " local_id INTEGER, svr_id INTEGER, voice_data BLOB, data_index TEXT)")
        con.executemany("INSERT INTO VoiceInfo VALUES (?,?,?,?,?,?)", [
            (1, 100, 7, 1, b"\x02" + SILK, "0"),   # 正常：单聊
            (2, 100, 7, 2, b"\x02" + SILK, "0"),   # 正常：群聊，同一 local_id 不冲突
            (9, 100, 7, 3, b"\x02" + SILK, "0"),   # chat_name_id 查不到用户名 -> 丢弃
            (1, 200, 8, 4, b"", "0"),              # 空 BLOB -> 丢弃
        ])
        try:
            yield con
        finally:
            con.close()

    account = SimpleNamespace(media_files=[db], database=fake_database)
    blobs = target.collect_voice_blobs(account)
    assert set(blobs) == {("wxid_a", 7, 100), ("123@chatroom", 7, 100)}
