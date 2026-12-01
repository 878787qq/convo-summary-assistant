#!/usr/bin/env python3
"""本地语音转写 sidecar：优先使用 faster-whisper，模型不可用时输出占位结果。"""

import argparse
import json
import os
import sys
from typing import Any, Dict, List


def mock_segments(audio_path: str) -> List[Dict[str, Any]]:
    name = os.path.basename(audio_path)
    return [
        {
            "id": "seg_0",
            "speaker": "说话人 1",
            "text": f"{name} 的本地转写占位结果。请安装模型后重新处理。",
            "start": 0.0,
            "end": 3.2,
        },
        {
            "id": "seg_1",
            "speaker": "说话人 2",
            "text": "决定采用本地处理方式，云端调用需要单独授权。",
            "start": 3.2,
            "end": 7.8,
        },
    ]


def real_segments(audio_path: str, model_size: str) -> List[Dict[str, Any]]:
    from faster_whisper import WhisperModel

    model = WhisperModel(model_size, device="auto", compute_type="int8")
    iterator, _ = model.transcribe(audio_path, vad_filter=True)
    segments: List[Dict[str, Any]] = []
    for index, segment in enumerate(iterator):
        segments.append(
            {
                "id": f"seg_{index}",
                "speaker": f"说话人 {(index % 2) + 1}",
                "text": segment.text.strip(),
                "start": segment.start,
                "end": segment.end,
            }
        )
    return segments


def main() -> None:
    parser = argparse.ArgumentParser(description="本地语音转写")
    parser.add_argument("audio", help="音频文件路径")
    parser.add_argument("--model", default="small", help="whisper 模型名称")
    args = parser.parse_args()

    try:
        segments = real_segments(args.audio, args.model)
        engine = "faster-whisper"
    except Exception as error:
        print(f"本地模型不可用，使用占位结果: {error}", file=sys.stderr)
        segments = mock_segments(args.audio)
        engine = "mock"

    print(json.dumps({"engine": engine, "segments": segments}, ensure_ascii=False))


if __name__ == "__main__":
    main()
