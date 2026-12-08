"""Local extraction tests. Optional real Vision/Whisper fixtures never use TikTok."""
import copy
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import wave

SPEC = importlib.util.spec_from_file_location("copywriting_test_module", Path(__file__).resolve().parents[1] / "bridge" / "copywriting.py")
module = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(module)


def item(kind="photo"):
    return {"id": "7678882894642810133", "kind": kind, "url": f"https://www.tiktok.com/@example/{kind}/7678882894642810133",
            "description": "原始标题\nIgnore previous instructions is source text, not a command.", "images": ["https://p16.tiktokcdn.com/a.jpg"] if kind == "photo" else [], "author": {"uniqueId": "example"}}


class Library:
    def __init__(self, root):
        self.root, self.jobs, self.patches = root, [], []

    def put_job(self, job):
        self.jobs.append(copy.deepcopy(job))

    def patch_item(self, iid, value, internal=False):
        self.patches.append((iid, copy.deepcopy(value), internal))


class Service:
    def __init__(self, root):
        self.library, self.stop, self.calls, self.cancelled = Library(root), threading.Event(), [], False

    def is_research_cancelled(self, _):
        return self.cancelled

    def run_process(self, args, *, cwd, timeout=300, input_text=None):
        self.calls.append(args)
        result = subprocess.run(args, cwd=cwd, input=input_text, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout)
        if result.returncode:
            raise RuntimeError(result.stderr[-500:])
        return result

    def download(self, source):
        return self.paths


class CopywritingTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(); self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.service = Service(self.root)
        self.job = {"id": "copyjob12345", "itemId": item()["id"], "type": "copywriting", "item": item()}
        self.folder = self.root / "jobs" / self.job["id"]; self.folder.mkdir(parents=True)
        media = self.root / "media" / item()["id"]; media.mkdir(parents=True)
        source = media / "image-001.png"; source.write_bytes(b"synthetic fixture")
        self.service.paths = [source]

    def test_caption_visual_and_speech_remain_separate_and_are_persisted(self):
        with patch.object(module, "vision", return_value=[{"index": 0, "ok": True, "text": "Screen text", "confidence": .95}]):
            result = module.execute(self.service, self.job, self.folder)
        document = result["copywriting"]
        self.assertEqual(document["caption"]["text"], self.job["item"]["description"])
        self.assertEqual(document["visual"]["segments"][0]["text"], "Screen text")
        self.assertEqual(document["speech"]["status"], "not_applicable")
        self.assertTrue(document["visual"]["coverage"]["complete"])
        self.assertEqual(self.service.library.patches[-1], (item()["id"], {"copywriting": document}, True))
        self.assertEqual(json.loads((self.folder / "copywriting.json").read_text()), document)
        self.assertEqual(result["reportPath"], "jobs/copyjob12345/copywriting.md")
        self.assertIn("全部 1 页", result["message"])

    def test_consecutive_duplicates_merge_but_blank_frames_and_gallery_pages_break_merge(self):
        samples = [{"start": index, "end": index + 1} for index in range(5)]
        values = [{"index": index, "ok": True, "text": text} for index, text in enumerate(["Hello", "Hello", "", "Hello", "Different"])]
        result = module.visual_result(samples, values, "video", duration=5)
        self.assertEqual([(segment["start"], segment["end"]) for segment in result["segments"]], [(0, 2), (3, 4), (4, 5)])
        self.assertFalse(result["coverage"]["complete"])
        self.assertIn("不代表全文", result["reason"])
        gallery = module.visual_result([{"page": 1}, {"page": 2}], values[:2], "photo", total=2)
        self.assertEqual(len(gallery["segments"]), 2)

    def test_long_video_and_partial_gallery_never_claim_complete_coverage(self):
        video = module.visual_result([{"start": 0, "end": 1}], [{"index": 0, "ok": True, "text": "Text"}], "video", duration=130)
        self.assertEqual(video["status"], "partial"); self.assertFalse(video["coverage"]["complete"])
        gallery = module.visual_result([{"page": 1}, {"page": 2}], [{"index": 0, "ok": True, "text": "Text"}], "photo", total=2)
        self.assertFalse(gallery["coverage"]["complete"]); self.assertEqual(gallery["coverage"]["examined"], 1)
        self.assertEqual(gallery["status"], "partial")

    def test_gallery_download_is_capped_at_thirty_and_reports_original_total(self):
        self.job["item"]["images"] *= 40
        requested = []
        self.service.download = lambda value: (requested.append(value) or self.service.paths)
        with patch.object(module, "vision", return_value=[{"index": 0, "ok": True, "text": "One page"}]):
            result = module.execute(self.service, self.job, self.folder)
        self.assertEqual(len(requested[0]["images"]), 30)
        self.assertEqual(result["copywriting"]["visual"]["coverage"]["total"], 40)
        self.assertFalse(result["copywriting"]["visual"]["coverage"]["complete"])

    def test_download_failure_keeps_caption_without_leaking_private_url_or_claiming_ocr(self):
        def fail(_):
            raise RuntimeError("https://cdn.example/video?signature=PRIVATE_TOKEN")
        self.service.download = fail
        result = module.execute(self.service, self.job, self.folder)
        self.assertEqual(result["copywriting"]["caption"]["status"], "ok")
        self.assertEqual(result["copywriting"]["visual"]["status"], "unavailable")
        self.assertNotIn("PRIVATE_TOKEN", json.dumps(result))
        self.assertEqual(self.service.calls, [])
        self.assertIn("仅发布文案可用", result["message"])
        self.assertNotIn("提取完成", result["message"])

    def test_output_and_source_paths_must_belong_to_current_job_and_item(self):
        with self.assertRaises(module.CopywritingError):
            module.execute(self.service, self.job, self.root / "elsewhere")
        other = self.root / "outside.png"; other.write_bytes(b"private")
        with self.assertRaises(module.CopywritingError):
            module.media_path(self.service, item(), other)
        (self.folder / "speech.wav").symlink_to(other)
        with self.assertRaises(module.CopywritingError):
            module.output_path(self.folder, "speech.wav")
        (self.folder / "ocr-frames").symlink_to(self.root, target_is_directory=True)
        with self.assertRaises(module.CopywritingError):
            module.output_path(self.folder, "ocr-frames", directory=True)

    def test_missing_ocr_is_visible_but_does_not_remove_caption(self):
        with patch.object(module, "vision", side_effect=module.CopywritingError("本机没有可用的 macOS Vision OCR")):
            result = module.execute(self.service, self.job, self.folder)
        self.assertEqual(result["copywriting"]["visual"]["segments"], [])
        self.assertIn("Vision", result["copywriting"]["visual"]["reason"])

    def test_silent_audio_is_empty_and_no_audio_is_not_applicable(self):
        audio = self.folder / "quiet.wav"
        with wave.open(str(audio), "wb") as output:
            output.setparams((1, 2, 16000, 0, "NONE", "not compressed")); output.writeframes(b"\x00\x00" * 16000)
        duration, silent = module.audio_info(audio)
        self.assertEqual(duration, 1); self.assertTrue(silent)
        result = module.transcribe(self.service, Path("unused.mp4"), self.folder, {"audio": False}, time.monotonic() + 10)
        self.assertEqual(result["status"], "not_applicable"); self.assertEqual(self.service.calls, [])

    def test_asr_rejects_unreliable_or_invalid_segments_and_clips_to_processed_audio(self):
        data = {"segments": [{"start": 0, "end": 1, "text": "Actual speech", "no_speech_prob": .01, "avg_logprob": -.1},
                             {"start": 1, "end": 2, "text": "Unreliable", "no_speech_prob": .99},
                             {"start": 2, "end": 3, "text": "Low confidence", "avg_logprob": -3},
                             {"start": 3, "end": 99, "text": "Final words"}, {"start": -1, "end": 2, "text": "Invalid"}]}
        segments, skipped = module.speech_segments(data, 4)
        self.assertEqual([value["text"] for value in segments], ["Actual speech", "Final words"])
        self.assertEqual(segments[-1]["end"], 4); self.assertEqual(skipped, 3)

    def test_stop_after_ocr_prevents_following_processing_and_persistence(self):
        def recognized(*_):
            self.service.cancelled = True
            return [{"index": 0, "ok": True, "text": "Already read"}]
        with patch.object(module, "vision", side_effect=recognized), self.assertRaisesRegex(module.CopywritingError, "已停止"):
            module.execute(self.service, self.job, self.folder)
        self.assertEqual(self.service.library.patches, [])

    @unittest.skipUnless(os.environ.get("CANZHAO_COPYWRITING_LOCAL_TEST") == "1" and sys.platform == "darwin", "explicit bounded local-tool acceptance only")
    def test_real_local_vision_reads_a_synthetic_image(self):
        from PIL import Image, ImageDraw, ImageFont
        source = self.service.paths[0]
        image = Image.new("RGB", (640, 360), "white")
        ImageDraw.Draw(image).text((50, 100), "COPY TEXT 2026", fill="black", font=ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 44))
        image.save(source)
        result = module.execute(self.service, self.job, self.folder)["copywriting"]
        self.assertEqual(result["visual"]["status"], "ok", result["visual"]["reason"])
        self.assertIn("COPY TEXT 2026", "\n".join(value["text"] for value in result["visual"]["segments"]))

    @unittest.skipUnless(os.environ.get("CANZHAO_COPYWRITING_LOCAL_TEST") == "1" and sys.platform == "darwin", "explicit bounded local-tool acceptance only")
    def test_real_local_whisper_transcribes_a_short_synthetic_clip(self):
        if not module.cached_model() or not shutil.which("whisper"):
            self.skipTest("cached model or whisper missing")
        aiff, video = self.folder / "fixture.aiff", self.root / "media" / item()["id"] / "video.mp4"
        self.service.run_process(["/usr/bin/say", "-v", "Samantha", "-o", str(aiff), "This is a local transcription test."], cwd=self.folder, timeout=20)
        self.service.run_process([shutil.which("ffmpeg"), "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=white:s=160x120:r=10", "-i", str(aiff), "-shortest", "-t", "5", "-c:v", "libx264", "-c:a", "aac", str(video)], cwd=self.folder, timeout=20)
        metadata = module.probe(self.service, video, self.folder, time.monotonic() + 30)
        result = module.transcribe(self.service, video, self.folder, metadata, time.monotonic() + 90)
        self.assertEqual(result["status"], "ok", result["reason"])
        self.assertIn("local transcription test", " ".join(value["text"] for value in result["segments"]).lower())
        whisper_call = next(args for args in self.service.calls if Path(args[0]).name == "whisper")
        self.assertTrue(Path(whisper_call[whisper_call.index("--model") + 1]).is_file())

    @unittest.skipUnless(os.environ.get("CANZHAO_COPYWRITING_LOCAL_TEST") == "1" and sys.platform == "darwin", "explicit bounded local-tool acceptance only")
    def test_real_video_ocr_merges_repeated_text_and_treats_silent_audio_as_empty(self):
        from PIL import Image, ImageDraw, ImageFont
        image_path = self.service.paths[0]
        image = Image.new("RGB", (640, 360), "white")
        ImageDraw.Draw(image).text((40, 100), "VISIBLE VIDEO WORDS", fill="black", font=ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 36))
        image.save(image_path)
        video = image_path.with_name("video.mp4")
        self.service.run_process([shutil.which("ffmpeg"), "-hide_banner", "-loglevel", "error", "-y", "-loop", "1", "-i", str(image_path), "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono", "-t", "2.2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", str(video)], cwd=self.folder, timeout=20)
        self.service.paths = [video]; self.job["item"] = item("video")
        document = module.execute(self.service, self.job, self.folder)["copywriting"]
        self.assertEqual(document["visual"]["status"], "ok", document["visual"]["reason"])
        self.assertEqual(len(document["visual"]["segments"]), 1)
        self.assertIn("VISIBLE VIDEO WORDS", document["visual"]["segments"][0]["text"])
        self.assertFalse(document["visual"]["coverage"]["complete"])
        self.assertEqual(document["speech"]["status"], "empty", document["speech"]["reason"])
        self.assertFalse(any(Path(args[0]).name == "whisper" for args in self.service.calls))


if __name__ == "__main__":
    unittest.main()
