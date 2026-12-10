#!/usr/bin/env python3
"""本地语音转写 sidecar：调用 faster-whisper 做真实转写。

设计原则：绝不静默降级。模型或依赖不可用时明确返回结构化错误码，
由上层决定如何提示用户。stdout 永远是一行 JSON；进度走 stderr 的
JSON 行，避免污染最终结果。

说话人标签是「按停顿切 turn」的启发式结果，不是身份识别，用户必须校对。
"""

import argparse
import json
import os
import re
import sys
from typing import Any, Dict, List, Optional, Tuple

ERROR_AUDIO_MISSING = "ASR_AUDIO_MISSING"
ERROR_DEPENDENCY_MISSING = "ASR_DEPENDENCY_MISSING"
ERROR_MODEL_MISSING = "ASR_MODEL_MISSING"
ERROR_TRANSCRIBE_FAILED = "ASR_TRANSCRIBE_FAILED"

DEFAULT_SPEAKER_GAP = 1.5
SPEAKER_LABELS = ["A", "B", "C", "D"]


def emit(status: str, segments: List[Dict[str, Any]], **extra: Any) -> None:
    payload: Dict[str, Any] = {"status": status, "segments": segments}
    payload.update(extra)
    print(json.dumps(payload, ensure_ascii=False))


def emit_progress(processed: float, total: float, index: int) -> None:
    """进度走 stderr，Rust 侧逐行解析后转成 asr-progress 事件。"""
    percent = min(100.0, processed / total * 100.0) if total > 0 else 0.0
    payload = {
        "type": "progress",
        "percent": round(percent, 1),
        "processed": round(processed, 2),
        "total": round(total, 2),
        "message": "正在转写第 %d 段" % (index + 1),
    }
    print(json.dumps(payload, ensure_ascii=False), file=sys.stderr, flush=True)


def fail(code: str, message: str) -> None:
    emit("error", [], error=code, message=message)
    sys.exit(0)


def configured_model_dir() -> Optional[str]:
    """读取 Rust 侧固化的配置（%APPDATA%/Convo Insight/asr-config.json）。

    正常调用时 Rust 一定会传 --model-dir，这里是直接跑脚本时的兜底，
    保证两条路径不会指向不同的模型目录。配置损坏按「未配置」处理。
    """
    roaming = os.environ.get("APPDATA") or os.environ.get("LOCALAPPDATA")
    if not roaming:
        return None
    path = os.path.join(roaming, "Convo Insight", "asr-config.json")
    try:
        with open(path, "r", encoding="utf-8") as handle:
            value = json.load(handle).get("modelDir")
    except Exception:
        return None
    return value.strip() if isinstance(value, str) and value.strip() else None


def resolve_model_dir(explicit: Optional[str], model: str) -> str:
    """模型根目录：显式参数 > 配置 > 环境变量 > %LOCALAPPDATA%/Convo Insight/asr/models。"""
    if explicit:
        return explicit
    configured = configured_model_dir()
    if configured:
        return configured
    env = os.environ.get("CONVO_ASR_MODEL_DIR")
    if env and env.strip():
        return env.strip()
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
    # repo 目录形如 models--<owner>--faster-whisper-<model>，只按 model 名后缀匹配。
    for entry in os.listdir(model_dir):
        if not (entry.startswith("models--") and entry.endswith(model)):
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


# --- 中文短语音引擎（sherpa-onnx + SenseVoice / Paraformer） ----------------
# 为什么不能只用 whisper：large-v3-turbo 的解码器只有 4 层，对 1~3 秒的川渝
# 口音短句经常把实词听错（"先吃饭" 听成 "去换"），还会输出繁体字。
# SenseVoice 用中文和方言语料训练，int8 只有 228MB，CPU 上单条 0.1 秒出结果，
# 且自带标点与数字规整；同一条语音上它比 turbo 少错字、且没有繁体问题。

ENGINE_AUTO = "auto"
ENGINE_SENSE_VOICE = "sensevoice"
ENGINE_PARAFORMER = "paraformer"
ENGINE_WHISPER = "whisper"

DEFAULT_CHUNK_SEC = 25.0
FRAME_SEC = 0.02


def find_sherpa_model(model_dir: str, keywords: Tuple[str, ...]) -> Optional[str]:
    """在模型根目录下找含 model*.onnx 与 tokens.txt 的子目录。

    只认「两个文件都在」的目录：下载中断留下的半成品必须当成没有，
    否则引擎会以奇怪的错误失败，用户看不出是模型没下完。
    """
    if not model_dir or not os.path.isdir(model_dir):
        return None
    for entry in sorted(os.listdir(model_dir)):
        if not any(key in entry.lower() for key in keywords):
            continue
        candidate = os.path.join(model_dir, entry)
        if not os.path.isdir(candidate):
            continue
        if not os.path.isfile(os.path.join(candidate, "tokens.txt")):
            continue
        if any(os.path.isfile(os.path.join(candidate, name))
               for name in ("model.int8.onnx", "model.onnx")):
            return candidate
    return None


def pick_sherpa_weights(directory: str) -> str:
    for name in ("model.int8.onnx", "model.onnx"):
        path = os.path.join(directory, name)
        if os.path.isfile(path):
            return path
    return ""


def load_pcm(audio_path: str) -> Tuple[Any, int]:
    """读 16bit PCM WAV，返回 (单声道 float32 样点, 采样率)。"""
    import wave

    import numpy as np

    try:
        with wave.open(audio_path, "rb") as handle:
            rate = handle.getframerate()
            channels = handle.getnchannels()
            width = handle.getsampwidth()
            frames = handle.readframes(handle.getnframes())
    except Exception as error:
        fail(ERROR_AUDIO_MISSING, "音频无法读取：%s" % error)
    if width != 2 or not frames:
        fail(ERROR_AUDIO_MISSING, "音频不是 16bit PCM：%s" % audio_path)
    data = np.frombuffer(frames, dtype="<i2").astype("float32") / 32768.0
    if channels > 1:
        data = data.reshape(-1, channels).mean(axis=1)
    return data, int(rate)


def split_chunks(samples: Any, rate: int,
                 max_sec: float = DEFAULT_CHUNK_SEC) -> List[Tuple[int, int]]:
    """按能量最低点切分长音频，每段不超过 max_sec。

    SenseVoice/Paraformer 是整段编码的离线模型，一次喂太久会丢后半句，
    所以在静音处切断；短语音（绝大多数微信语音）直接返回整段，不做任何切割。
    """
    import numpy as np

    samples = np.asarray(samples, dtype="float32")
    total = int(len(samples))
    limit = int(max_sec * rate)
    if total <= limit:
        return [(0, total)]
    frame = max(1, int(FRAME_SEC * rate))
    energies = [float(np.sqrt(np.mean(samples[i:i + frame] ** 2)))
                for i in range(0, total, frame)]
    chunks: List[Tuple[int, int]] = []
    start = 0
    while start < total:
        end = min(start + limit, total)
        if end >= total:
            chunks.append((start, total))
            break
        lowest = end // frame
        window_begin = max(start // frame, end // frame - int(3.0 / FRAME_SEC))
        best = energies[window_begin] if window_begin < len(energies) else 0.0
        for index in range(window_begin, min(end // frame, len(energies))):
            if energies[index] < best:
                best = energies[index]
                lowest = index
        cut = max(lowest * frame, start + int(1.0 * rate))
        chunks.append((start, cut))
        start = cut
    return chunks


def sherpa_segments(engine: str, audio_path: str, model_dir: str, language: str,
                    gap: float, report_progress: bool = True
                    ) -> Tuple[List[Dict[str, Any]], float]:
    """用 sherpa-onnx 的中文离线模型转写，返回与 whisper 路径同构的分段。"""
    try:
        import sherpa_onnx
    except Exception as error:
        fail(ERROR_DEPENDENCY_MISSING,
             "sherpa-onnx 未安装：%s。请在隔离 venv 中安装后重试。" % error)

    if engine == ENGINE_SENSE_VOICE:
        directory = find_sherpa_model(model_dir, ("sense-voice", "sensevoice"))
        missing_hint = "sense-voice（含 model.int8.onnx 与 tokens.txt）"
    else:
        directory = find_sherpa_model(model_dir, ("paraformer",))
        missing_hint = "paraformer-zh（含 model.int8.onnx 与 tokens.txt）"
    if not directory:
        fail(ERROR_MODEL_MISSING,
             "模型 %s 未找到，请放到 %s 下。" % (missing_hint, model_dir))

    weights = pick_sherpa_weights(directory)
    tokens = os.path.join(directory, "tokens.txt")
    threads = max(1, min(4, os.cpu_count() or 1))
    try:
        if engine == ENGINE_SENSE_VOICE:
            recognizer = sherpa_onnx.OfflineRecognizer.from_sense_voice(
                model=weights, tokens=tokens, num_threads=threads,
                use_itn=True, language=language or "auto", debug=False,
            )
        else:
            recognizer = sherpa_onnx.OfflineRecognizer.from_paraformer(
                paraformer=weights, tokens=tokens, num_threads=threads,
                sample_rate=16000, feature_dim=80,
                decoding_method="greedy_search", debug=False,
            )
    except Exception as error:
        fail(ERROR_TRANSCRIBE_FAILED, "识别引擎初始化失败：%s" % error)

    samples, rate = load_pcm(audio_path)
    duration = len(samples) / float(rate) if rate else 0.0
    raw: List[Dict[str, Any]] = []
    chunks = split_chunks(samples, rate)
    for index, (begin, end) in enumerate(chunks):
        stream = recognizer.create_stream()
        stream.accept_waveform(rate, samples[begin:end])
        recognizer.decode_stream(stream)
        text = (stream.result.text or "").strip()
        if text:
            raw.append({
                "text": text,
                "start": round(begin / float(rate), 2),
                "end": round(end / float(rate), 2),
            })
        if report_progress:
            emit_progress(end / float(rate), duration, index)
    return assign_speakers(raw, gap), duration


def resolve_engine(explicit: str, model_dir: str) -> str:
    """auto 时按「中文专用模型 > whisper」的顺序挑，模型缺失不报错只是不用它。

    Paraformer 优先：11 条川渝真实语音的对照里它把「幺儿」「你睡了没」「太卡了」
    都听对了，方言词也比 SenseVoice 稳；两者都缺时才回落到 whisper。
    """
    if explicit and explicit != ENGINE_AUTO:
        return explicit
    if find_sherpa_model(model_dir, ("paraformer",)):
        return ENGINE_PARAFORMER
    if find_sherpa_model(model_dir, ("sense-voice", "sensevoice")):
        return ENGINE_SENSE_VOICE
    return ENGINE_WHISPER


# 中文口播大约每秒 3~5 个字。低于每秒 1.2 字说明模型把整句吞掉了
# （实测 1.9 秒的语音被 Paraformer 解码成单个「我」），需要换引擎重试。
MIN_CHARS_PER_SEC = 1.2
TRAILING_PUNCT = "。！？，、,.!?"


def looks_degenerate(text: str, duration: float) -> bool:
    core = re.sub(r"[\s。！？，、,.?!]", "", text or "")
    if not core:
        return True
    if duration and len(core) / duration < MIN_CHARS_PER_SEC:
        return True
    return False


def polish_text(text: str) -> str:
    """补句末标点：Paraformer 不输出标点，界面上一句光秃秃的和微信观感差很远。"""
    value = (text or "").strip()
    if not value or value[-1] in TRAILING_PUNCT:
        return value
    return value + ("？" if value[-1] in "吗么呢" else "。")


def apply_polish(segments: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    for item in segments:
        item["text"] = polish_text(item.get("text", ""))
    return segments


def assign_speakers(segments: List[Dict[str, Any]],
                    gap: float = DEFAULT_SPEAKER_GAP) -> List[Dict[str, Any]]:
    """按停顿把片段切成发言轮次，交替标注 A/B/C/D。

    这是启发式分段，不是身份识别：单声道音频没有声纹信息，只能根据
    间隔猜测「换人」。标签必须经用户校对后才有意义，所以每段都带
    speakerSource=heuristic-pause，摘要生成时不应据此写姓名。
    """
    result: List[Dict[str, Any]] = []
    turn = 0
    previous_end: Optional[float] = None
    for index, segment in enumerate(segments):
        item = dict(segment)
        start = float(item.get("start") or 0.0)
        end = float(item.get("end") or start)
        if previous_end is not None and (start - previous_end) > gap:
            turn += 1
        item["id"] = "seg_%d" % index
        item["speaker"] = SPEAKER_LABELS[turn % len(SPEAKER_LABELS)]
        item["speakerSource"] = "heuristic-pause"
        item["turnId"] = "turn_%d" % turn
        result.append(item)
        previous_end = end
    return result


def real_segments(audio_path: str, model: str, model_dir: str, language: str,
                  allow_download: bool, gap: float) -> Tuple[List[Dict[str, Any]], float]:
    try:
        from faster_whisper import WhisperModel
    except Exception as error:
        fail(ERROR_DEPENDENCY_MISSING,
             "faster-whisper 未安装：%s。请在隔离 venv 中安装。" % error)

    ensure_model(model, model_dir, allow_download)

    try:
        # 默认 CPU int8：零外部 DLL 依赖，任何机器都能跑。
        # device=auto 在有 NVIDIA 卡时会走 CUDA，但 faster-whisper 的 pip 包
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
        # 中文必须给简体提示词：不给时模型在川渝口音上会输出繁体（实测
        # "我這邊才卡了"），提示词同时把语体锚定到口语对话。
        options: Dict[str, Any] = {"language": language or None, "vad_filter": True}
        if not language or language.lower().startswith("zh"):
            options["initial_prompt"] = "以下是普通话对话，请用简体中文转写。"
        iterator, info = whisper.transcribe(audio_path, **options)
        total = float(getattr(info, "duration", 0.0) or 0.0)
        raw: List[Dict[str, Any]] = []
        for index, segment in enumerate(iterator):
            raw.append({
                "text": segment.text.strip(),
                "start": segment.start,
                "end": segment.end,
            })
            emit_progress(float(segment.end), total, index)
        return assign_speakers(raw, gap), total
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
    parser.add_argument("--speaker-gap", type=float, default=DEFAULT_SPEAKER_GAP,
                        help="超过该停顿秒数视为换人（启发式，非身份识别）")
    parser.add_argument("--allow-download", action="store_true",
                        help="允许在模型缺失时联网下载（默认禁止）")
    parser.add_argument("--prepare-only", action="store_true",
                        help="只准备模型与依赖，不做转写")
    parser.add_argument("--engine", default=ENGINE_AUTO,
                        choices=[ENGINE_AUTO, ENGINE_SENSE_VOICE,
                                 ENGINE_PARAFORMER, ENGINE_WHISPER],
                        help="识别引擎；auto 优先中文专用模型，缺失时回落到 whisper")
    args = parser.parse_args()

    if not args.prepare_only and not os.path.isfile(args.audio):
        fail(ERROR_AUDIO_MISSING, "音频文件不存在：%s" % args.audio)

    model_dir = resolve_model_dir(args.model_dir, args.model)
    engine = resolve_engine(args.engine, model_dir)
    if args.prepare_only:
        if engine == ENGINE_WHISPER:
            ensure_model(args.model, model_dir, args.allow_download)
        emit("ok", [], engine=engine, model=args.model, prepared=True)
        return
    if engine == ENGINE_WHISPER:
        segments, duration = real_segments(
            args.audio, args.model, model_dir, args.language,
            args.allow_download, args.speaker_gap,
        )
        label = "faster-whisper"
    else:
        segments, duration = sherpa_segments(
            engine, args.audio, model_dir, args.language, args.speaker_gap,
        )
        label = engine
        joined = "".join(item["text"] for item in segments)
        if looks_degenerate(joined, duration):
            # 主引擎把整句吞了，用另一个中文引擎再听一遍；两个都退化就保留原结果，
            # 不能因为「疑似的退化」把一条本来没错的短语音直接判成空。
            backup = (ENGINE_SENSE_VOICE if engine == ENGINE_PARAFORMER
                      else ENGINE_PARAFORMER)
            if find_sherpa_model(model_dir, ("sense-voice", "sensevoice")
                                 if backup == ENGINE_SENSE_VOICE else ("paraformer",)):
                alt_segments, alt_duration = sherpa_segments(
                    backup, args.audio, model_dir, args.language,
                    args.speaker_gap, report_progress=False,
                )
                alt_joined = "".join(item["text"] for item in alt_segments)
                if not looks_degenerate(alt_joined, alt_duration):
                    segments, duration, label = alt_segments, alt_duration, backup
    if label != "faster-whisper":
        segments = apply_polish(segments)
    emit("ok", segments, engine=label, model=args.model,
         durationSec=round(duration, 2), speakerMode="heuristic-pause")


if __name__ == "__main__":
    main()
