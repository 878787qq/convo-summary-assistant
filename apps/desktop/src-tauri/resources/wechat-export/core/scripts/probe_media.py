"""只读的媒体格式探测（真机校准用），不导出任何文件、不读取聊天正文。

用法（由用户在本机主动执行一次）：

    <venv>/Scripts/python.exe -B probe_media.py --db-dir "<账号目录>/db_storage"

输出是一个纯 JSON 统计：缓存文件数量、扩展名/魔数分布、各类解码器命中数。
不输出文件名、路径、聊天内容、密钥或任何消息正文；不写任何文件；不联网。
统计结果用于判断这台微信版本用的是明文、V0/V1 XOR 还是 V2 布局，
以及 V2 是否能从消息线索里取得密钥，避免按错误格式写完一整套再返工。
"""
from __future__ import annotations

import argparse
from collections import Counter
import json
from pathlib import Path
import sys

import media_export as media

try:
    import wechat4_media
except ImportError:  # pragma: no cover
    wechat4_media = None

_XOR_PROBES = (
    b"\xff\xd8\xff", b"\x89PNG\r\n\x1a\n", b"GIF89a", b"GIF87a",
    b"%PDF-", b"PK\x03\x04", b"#!SILK_V3", b"wxgf",
)


def looks_like_xor(head: bytes) -> bool:
    """只用头部判断单字节 XOR 布局，不依赖文件尾（探测只读前 1KB）。"""
    if len(head) < 16:
        return False
    for magic in _XOR_PROBES:
        key = head[0] ^ magic[0]
        if key and bytes(byte ^ key for byte in head[:len(magic)]) == magic:
            return True
    return False


def probe(account_root: Path) -> dict:
    files, _index = media.build_cache_index(account_root)
    extensions: Counter[str] = Counter()
    head_shapes: Counter[str] = Counter()
    plain = xor = v2_suspect = unknown = v4_dat = 0
    size_buckets: Counter[str] = Counter()
    sampled = 0

    for path in files:
        extensions[path.suffix.lower() or "(none)"] += 1
        try:
            size = path.stat().st_size
            with path.open("rb") as handle:
                head = handle.read(1024)
        except (OSError, ValueError):
            continue
        size_buckets["<1KB" if size < 1024 else "<1MB" if size < 1 << 20
                     else "<10MB" if size < 10 << 20 else ">=10MB"] += 1
        if len(head) < 16:
            continue
        sampled += 1
        if head.startswith(b"\x07\x08\x56\x32"):
            v4_dat += 1
        found = media.identify_format(head)
        if found:
            plain += 1
            head_shapes["plain:" + found[1]] += 1
            continue
        if looks_like_xor(head):
            xor += 1
            head_shapes["xor-v0v1"] += 1
            continue
        # 头部不是任何明文容器、也不是单字节 XOR；记为 V2/未知布局疑似。
        v2_suspect += 1
        head_shapes[head[:4].hex()] += 1
        if head[0] >= 128:
            unknown += 1

    try:
        v4_keys = wechat4_media.derive_keys(account_root) if wechat4_media else None
        v4_decoder = bool(wechat4_media and wechat4_media.decoder_available())
    except (OSError, ValueError, RuntimeError):
        v4_keys, v4_decoder = None, False
    return {
        "status": "probed",
        "account_root_used": True,
        "candidate_files": len(files),
        "sampled_files": sampled,
        "extension_counts": dict(extensions.most_common(20)),
        "size_buckets": dict(size_buckets),
        "head_shapes_top": dict(head_shapes.most_common(20)),
        "decoder_hints": {
            "plain_containers": plain,
            "xor_v0v1": xor,
            "v2_or_unknown_layout": v2_suspect,
            "non_ascii_head": unknown,
        },
        "aes_backend_available": media.AES is not None,
        "wechat4": {
            "v4_dat_files": v4_dat,
            "account_keys_verified": bool(v4_keys),
            "wxgf_decoder_available": v4_decoder,
        },
        "notes": [
            "仅统计本机已缓存文件；不读取数据库、不读取聊天正文、不导出媒体文件。",
            "微信 4.x 的 V2 .dat 与加密表情需要账号级密钥；密钥只在本机判定式推导并留在内存。",
            "account_keys_verified=false 时请保持严格模式，媒体会如实记为 missing/failed。",
            "本脚本不输出文件名、目录路径或任何密钥材料。",
        ],
    }


def main(argv=None) -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db-dir", type=Path, required=True,
                        help="本人账号目录内的 db_storage（不读取其中内容）")
    args = parser.parse_args(argv)
    root = args.db_dir.expanduser().resolve()
    if root.name != "db_storage" or not root.is_dir():
        print(json.dumps({"status": "failed", "reason": "--db-dir 必须是已有的 db_storage 目录"},
                         ensure_ascii=False), file=sys.stderr)
        return 1
    try:
        print(json.dumps(probe(root.parent), ensure_ascii=False), flush=True)
    except (OSError, RuntimeError, ValueError) as exc:
        print(json.dumps({"status": "failed", "reason": str(exc)}, ensure_ascii=False),
              file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
