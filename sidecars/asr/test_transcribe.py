#!/usr/bin/env python3
"""sidecar 纯逻辑自测：不依赖 faster-whisper 或模型文件。

运行：python sidecars/asr/test_transcribe.py
"""

import contextlib
import io
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import transcribe  # noqa: E402


class AssignSpeakersTest(unittest.TestCase):
    def test_short_pause_stays_in_same_turn(self):
        segments = [
            {"start": 0.0, "end": 1.0, "text": "甲"},
            {"start": 1.2, "end": 2.0, "text": "乙"},
        ]
        result = transcribe.assign_speakers(segments, gap=1.5)
        self.assertEqual([item["speaker"] for item in result], ["A", "A"])
        self.assertEqual([item["turnId"] for item in result], ["turn_0", "turn_0"])

    def test_long_pause_switches_turn(self):
        segments = [
            {"start": 0.0, "end": 1.0, "text": "甲"},
            {"start": 3.0, "end": 4.0, "text": "乙"},
            {"start": 4.2, "end": 5.0, "text": "丙"},
        ]
        result = transcribe.assign_speakers(segments, gap=1.5)
        self.assertEqual([item["speaker"] for item in result], ["A", "B", "B"])

    def test_labels_are_marked_as_heuristic(self):
        result = transcribe.assign_speakers([{"start": 0, "end": 1, "text": "x"}])
        self.assertEqual(result[0]["speakerSource"], "heuristic-pause")
        self.assertEqual(result[0]["id"], "seg_0")

    def test_empty_input(self):
        self.assertEqual(transcribe.assign_speakers([]), [])


class ProgressTest(unittest.TestCase):
    def test_progress_is_json_line_on_stderr(self):
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            transcribe.emit_progress(5.0, 20.0, 2)
        line = stderr.getvalue().strip()
        payload = json.loads(line)
        self.assertEqual(payload["type"], "progress")
        self.assertEqual(payload["percent"], 25.0)
        self.assertEqual(payload["processed"], 5.0)
        self.assertEqual(payload["total"], 20.0)

    def test_zero_total_does_not_crash(self):
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            transcribe.emit_progress(0.0, 0.0, 0)
        self.assertEqual(json.loads(stderr.getvalue().strip())["percent"], 0.0)


class ModelCacheTest(unittest.TestCase):
    def test_empty_snapshot_dir_is_not_ready(self):
        with tempfile.TemporaryDirectory() as directory:
            os.makedirs(os.path.join(directory, "models--x--faster-whisper-large-v3-turbo",
                                     "snapshots", "deadbeef"))
            self.assertFalse(transcribe.model_is_local(directory, "large-v3-turbo"))

    def test_real_model_bin_is_ready(self):
        with tempfile.TemporaryDirectory() as directory:
            revision = os.path.join(directory, "models--mobiuslabsgmbh--faster-whisper-large-v3-turbo",
                                    "snapshots", "abc123")
            os.makedirs(revision)
            with open(os.path.join(revision, "model.bin"), "wb") as handle:
                handle.write(b"stub")
            self.assertTrue(transcribe.model_is_local(directory, "large-v3-turbo"))


class SherpaModelTest(unittest.TestCase):
    def _make(self, root, name, weights=True, tokens=True):
        directory = os.path.join(root, name)
        os.makedirs(directory)
        if weights:
            with open(os.path.join(directory, "model.int8.onnx"), "wb") as handle:
                handle.write(b"stub")
        if tokens:
            with open(os.path.join(directory, "tokens.txt"), "w", encoding="utf-8") as handle:
                handle.write("a 1\n")
        return directory

    def test_found_when_both_files_exist(self):
        with tempfile.TemporaryDirectory() as directory:
            made = self._make(directory, "paraformer-zh")
            self.assertEqual(transcribe.find_sherpa_model(directory, ("paraformer",)), made)

    def test_incomplete_download_is_ignored(self):
        """只有 tokens 没有权重，必须当没有，否则引擎会在初始化时莫名失败。"""
        with tempfile.TemporaryDirectory() as directory:
            self._make(directory, "sense-voice", weights=False)
            self.assertIsNone(
                transcribe.find_sherpa_model(directory, ("sense-voice",)))

    def test_missing_root_is_none(self):
        self.assertIsNone(transcribe.find_sherpa_model("", ("paraformer",)))
        self.assertIsNone(transcribe.find_sherpa_model(r"Z:\nope", ("paraformer",)))


class EngineChoiceTest(unittest.TestCase):
    def test_paraformer_wins_when_both_present(self):
        with tempfile.TemporaryDirectory() as directory:
            SherpaModelTest()._make(directory, "paraformer-zh")
            SherpaModelTest()._make(directory, "sense-voice")
            self.assertEqual(transcribe.resolve_engine("auto", directory),
                             transcribe.ENGINE_PARAFORMER)

    def test_falls_back_to_sense_voice(self):
        with tempfile.TemporaryDirectory() as directory:
            SherpaModelTest()._make(directory, "sense-voice")
            self.assertEqual(transcribe.resolve_engine("auto", directory),
                             transcribe.ENGINE_SENSE_VOICE)

    def test_falls_back_to_whisper(self):
        with tempfile.TemporaryDirectory() as directory:
            self.assertEqual(transcribe.resolve_engine("auto", directory),
                             transcribe.ENGINE_WHISPER)

    def test_explicit_engine_is_respected(self):
        with tempfile.TemporaryDirectory() as directory:
            SherpaModelTest()._make(directory, "paraformer-zh")
            self.assertEqual(transcribe.resolve_engine("whisper", directory),
                             transcribe.ENGINE_WHISPER)


class DegenerateTest(unittest.TestCase):
    def test_empty_text_is_degenerate(self):
        self.assertTrue(transcribe.looks_degenerate("", 2.0))

    def test_single_char_for_long_audio_is_degenerate(self):
        """实测 1.9 秒的川渝语音被 Paraformer 解成单个「我」，必须能识别出来。"""
        self.assertTrue(transcribe.looks_degenerate("我", 1.92))

    def test_normal_sentence_is_not_degenerate(self):
        self.assertFalse(transcribe.looks_degenerate("我这边太卡了", 2.2))

    def test_zero_duration_only_checks_emptiness(self):
        self.assertFalse(transcribe.looks_degenerate("你好", 0.0))


class PolishTest(unittest.TestCase):
    def test_appends_period(self):
        self.assertEqual(transcribe.polish_text("我这边太卡了"), "我这边太卡了。")

    def test_question_particle_becomes_question_mark(self):
        self.assertEqual(transcribe.polish_text("你睡了吗"), "你睡了吗？")

    def test_keeps_existing_punctuation(self):
        self.assertEqual(transcribe.polish_text("好的！"), "好的！")

    def test_empty_stays_empty(self):
        self.assertEqual(transcribe.polish_text("  "), "")


class ChunkTest(unittest.TestCase):
    def test_short_audio_is_single_chunk(self):
        self.assertEqual(transcribe.split_chunks([0.0] * 16000, 16000, max_sec=25.0),
                         [(0, 16000)])

    def test_long_audio_is_split_without_gaps(self):
        samples = [0.0] * (16000 * 70)
        chunks = transcribe.split_chunks(samples, 16000, max_sec=25.0)
        self.assertGreater(len(chunks), 1)
        self.assertEqual(chunks[0][0], 0)
        self.assertEqual(chunks[-1][1], len(samples))
        for previous, current in zip(chunks, chunks[1:]):
            self.assertEqual(previous[1], current[0])
        self.assertTrue(all(end - begin <= 16000 * 25 for begin, end in chunks))


if __name__ == "__main__":
    unittest.main(verbosity=2)
