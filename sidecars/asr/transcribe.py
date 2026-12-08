#!/usr/bin/env python3
"""本地语音转写 sidecar：调用 faster-whisper 做真实转写。

设计原则：绝不静默降级。模型或依赖不可用时明确返回结构化错误码，
由上层决定如何提示用户。stdout 永远是一行 JSON。
"""

import argparse
import json
import os
import sys
from typing import Any, Dict, List, Optional

ERROR_AUDIO_MISSING = "ASR_AUDIO_MISSING"
ERROR_DEPENDENCY_MISSING = "ASR_DEPENDENCY_MISSING"
ERROR_MODEL_MISSING = "ASR_MODEL_MISSING"
ERROR_TRANSCRIBE_FAILED = "ASR_TRANSCRIBE_FAILED"


def emit(status: str, segments: List[Dict[str, Any]], **extra: Any) -> None:
    payload: Dict[str, Any] = {"status": status, "segments": segments}
    payload.update(extra)
    print(json.dumps(payload, ensure_ascii=False))


def fail(code: str, message: str) -> None:
    emit("error", [], error=code, message=message)
    sys.exit(0)


def resolve_model_dir(explicit: Optional[str], model: str) -> str:
    """模型根目录：显式参数 > 环境变量 > %LOCALAPPDATA%/Convo Insight/asr/models。"""
    if explicit:
        return explicit
    env = os.environ.get("CONVO_ASR_MODEL_DIR")
    if env:
        return env
    local = os.environ.get("LOCALAPPDATA")
    if local:
        return os.path.join(local, "Convo Insight", "asr", "models")
    return os.path.join(os.path.dirname(os.path.abspath(__file__)), "models")


def model_is_local(model_dir: str, model: str) -> bool:
    """判断模型是否已在本地，避免 faster-whisper 静默联网下载。"""
    direct = os.path.join(model_dir, model)
    if os.path.isfile(os.path.join(direct, "model.bin")):
        return True
    if not os.path.isdir(model_dir):
        return False
    # HF 缓存布局：models--<owner>--<repo>/snapshots/<hash>/model.bin。
    # turbo 属于 mobiuslabsgmbh，其余是 Systran，不能写死 owner。
    # 必须确认 model.bin 真实存在，否则下载中断留下的空 snapshots
    # 会被误判为「模型已就绪」，导致转写时空指针崩。
    # repo 目录形如 models--<owner>--faster-whisper-<model>，
    # owner 可能是 Systran 或 mobiuslabsgmbh，只按 model 名后缀匹配。
    suffix = model
    for entry in os.listdir(model_dir):
        if not (entry.startswith("models--") and entry.endswith(suffix)):
            continue
        snapshot = os.path.join(model_dir, entry, "snapshots")
        if not os.path.isdir(snapshot):
            continue
        for revision in os.listdir(snapshot):
            if os.path.isfile(os.path.join(snapshot, revision, "model.bin")):
                return True
    return False


def ensure_model(model: str, model_dir: str, allow_download: bool) -> None:
    """确保模型在本地；默认不联网。

    allow_download=True 时即使 model.bin 已在也重跑一次 snapshot_download：
    HF 会跳过已有大文件，只补缺失的小文件（如 vocabulary.json）。
    """
    if not allow_download and model_is_local(model_dir, model):
        return
    if not allow_download:
        fail(ERROR_MODEL_MISSING,
             "模型 %s 未找到。请放到 %s，或显式允许下载后重试。" % (model, model_dir))
    try:
        from huggingface_hub import snapshot_download
        from faster_whisper.utils import _MODELS
        repo_id = _MODELS.get(model)
        if not repo_id:
            fail(ERROR_MODEL_MISSING,
                 "未知模型 %s，可用模型：%s" % (model, ", ".join(sorted(_MODELS))))
        os.makedirs(model_dir, exist_ok=True)
        snapshot_download(
            repo_id=repo_id,
            cache_dir=model_dir,
            allow_patterns=["config.json", "model.bin", "tokenizer.json",
                            "vocabulary.txt", "vocabulary.json",
                            "preprocessor_config.json"],
        )
    except SystemExit:
        raise
    except Exception as error:
        fail(ERROR_MODEL_MISSING, "模型下载失败：%s" % error)


def real_segments(audio_path: str, model: str, model_dir: str, language: str,
                  allow_download: bool) -> List[Dict[str, Any]]:
    try:
        from faster_whisper import WhisperModel
    except Exception as error:
        fail(ERROR_DEPENDENCY_MISSING,
             "faster-whisper 未安装：%s。请在隔离 venv 中安装。" % error)

    ensure_model(model, model_dir, allow_download)

    try:
        # 默认 CPU int8：零外部 DLL 依赖，任何机器都能跑。
        # device=auto 在有 NVIDIA 卡时会走 CUDA，但更快-whisper 的 pip 包
        # 不含 cublas/cudnn，缺 DLL 时转写会直接失败。需要 GPU 的用户
        # 装好 CUDA 运行库后用 CONVO_ASR_DEVICE=cuda 显式开启。
        device = os.environ.get("CONVO_ASR_DEVICE", "cpu")
        kwargs: Dict[str, Any] = {
            "device": device,
            "compute_type": "int8",
            "download_root": model_dir,
        }
        direct = os.path.join(model_dir, model, "model.bin")
        if os.path.isfile(direct):
            kwargs["model_size_or_path"] = os.path.join(model_dir, model)
        else:
            # HF 缓存布局交给 faster-whisper 用 download_root 自己解析；
            # 已通过 ensure_model 确认本地有 model.bin，不会联网。
            kwargs["model_size_or_path"] = model
            kwargs["local_files_only"] = True
        whisper = WhisperModel(**kwargs)
        iterator, info = whisper.transcribe(
            audio_path,
            language=language or None,
            vad_filter=True,
        )
        segments: List[Dict[str, Any]] = []
        for index, segment in enumerate(iterator):
            segments.append({
                "id": "seg_%d" % index,
                "speaker": "片段 %d" % (index % 3 + 1),
                "text": segment.text.strip(),
                "start": segment.start,
                "end": segment.end,
            })
        return segments
    except SystemExit:
        raise
    except Exception as error:
        fail(ERROR_TRANSCRIBE_FAILED, "转写失败：%s" % error)


def main() -> None:
    parser = argparse.ArgumentParser(description="本地语音转写")
    parser.add_argument("audio", nargs="?", default="", help="音频文件路径")
    parser.add_argument("--model", default="large-v3-turbo", help="模型名称或本地目录")
    parser.add_argument("--model-dir", default="", help="模型根目录")
    parser.add_argument("--language", default="", help="语言代码，留空自动检测")
    parser.add_argument("--allow-download", action="store_true",
                        help="允许在模型缺失时联网下载（默认禁止）")
    parser.add_argument("--prepare-only", action="store_true",
                        help="只准备模型与依赖，不做转写")
    args = parser.parse_args()

    if not args.prepare_only and not os.path.isfile(args.audio):
        fail(ERROR_AUDIO_MISSING, "音频文件不存在：%s" % args.audio)

    model_dir = resolve_model_dir(args.model_dir, args.model)
    if args.prepare_only:
        ensure_model(args.model, model_dir, args.allow_download)
        emit("ok", [], engine="faster-whisper", model=args.model, prepared=True)
        return
    segments = real_segments(args.audio, args.model, model_dir,
                             args.language, args.allow_download)
    emit("ok", segments, engine="faster-whisper", model=args.model)


if __name__ == "__main__":
    main()
