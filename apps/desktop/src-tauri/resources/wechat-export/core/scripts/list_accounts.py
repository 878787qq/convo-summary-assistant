"""列出本机微信候选账号的 db_storage 目录（只读 ini 配置与目录结构）。

不读取消息表、密钥、WAL 或任何聊天正文；stdout 只输出一个 JSON 数组，
供桌面端在检测到多个账号时让用户明确选择本人账号。
"""
from __future__ import annotations

import glob
import json
import os


def data_roots() -> list[str]:
    config_dir = os.path.join(os.environ.get("APPDATA", ""), "Tencent", "xwechat", "config")
    roots: list[str] = []
    for ini_file in sorted(glob.glob(os.path.join(config_dir, "*.ini"))):
        try:
            with open(ini_file, "rb") as handle:
                raw = handle.read(1024)
        except OSError:
            continue
        for encoding in ("utf-8-sig", "gbk"):
            try:
                content = raw.decode(encoding).strip()
                break
            except UnicodeDecodeError:
                continue
        else:
            continue
        if content and os.path.isdir(content) and content not in roots:
            roots.append(content)
    return roots


def account_dirs() -> list[str]:
    found: list[str] = []
    for root in data_roots():
        for candidate in sorted(glob.glob(os.path.join(root, "xwechat_files", "*", "db_storage"))):
            if os.path.isdir(candidate) and candidate not in found:
                found.append(candidate)
    return found


if __name__ == "__main__":
    print(json.dumps(account_dirs(), ensure_ascii=False))
