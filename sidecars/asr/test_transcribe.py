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


if __name__ == "__main__":
    unittest.main(verbosity=2)
