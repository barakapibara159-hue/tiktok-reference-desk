"""Local, evidence-bounded caption / Vision OCR / Whisper transcription.

No remote AI, model download, cookies or caller-supplied executable paths. Each
part is reported separately; successfully reading a caption is not proof of
reading all video frames or hearing its speech.
"""
from __future__ import annotations

from array import array
from datetime import datetime, timezone
import hashlib
import json
import math
from pathlib import Path
import re
import shutil
import sys
import time
import wave

MAX_FRAMES = 120
MAX_PAGES = 30
MAX_SPEECH_SECONDS = 600
MAX_SOURCE_BYTES = 500 * 1024 * 1024
JOB_SECONDS = 720


class CopywritingError(RuntimeError):
    pass


def timestamp():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def finite(value):
    return float(value) if isinstance(value, (float, int)) and not isinstance(value, bool) and math.isfinite(value) and value >= 0 else None


def clean_text(value, limit=6000):
    return value.replace("\x00", "")[:limit].strip() if isinstance(value, str) else ""


def update(service, job, message):
    job.update(message=message, updatedAt=timestamp())
    service.library.put_job(job)


def check_stopped(service, job):
    cancelled = getattr(service, "is_research_cancelled", None)
    if callable(cancelled) and cancelled(job["id"]):
        raise CopywritingError("已停止文案提取，已经识别的部分仍保留在任务中")
    if getattr(service, "stop", None) is not None and service.stop.is_set():
        raise CopywritingError("本地服务已停止")


def output_path(folder, name, directory=False):
    path = Path(folder) / name
    if path.is_symlink() or path.resolve() != path.absolute():
        raise CopywritingError("本地提取输出路径无效")
    if directory:
        path.mkdir(exist_ok=True)
    return path


def remaining(service, deadline, maximum):
    if getattr(service, "stop", None) is not None and service.stop.is_set():
        raise CopywritingError("本地服务已停止")
    seconds = deadline - time.monotonic()
    if seconds <= 0:
        raise CopywritingError("达到本次提取时间上限")
    return max(1, min(maximum, int(seconds)))


def safe_folder(service, job, folder):
    if job.get("type") != "copywriting" or not re.fullmatch(r"[A-Za-z0-9_-]{5,100}", str(job.get("id", ""))):
        raise CopywritingError("文案任务标识无效")
    item = job.get("item")
    if not isinstance(item, dict) or item.get("kind") not in ("video", "photo") or not re.fullmatch(r"\d{5,30}", str(item.get("id", ""))) or item.get("id") != job.get("itemId", item.get("id")):
        raise CopywritingError("文案作品标识无效")
    root = Path(service.library.root).resolve()
    expected = root / "jobs" / job["id"]
    if Path(folder).resolve() != expected or not expected.is_relative_to(root):
        raise CopywritingError("文案输出目录不属于当前任务")
    expected.mkdir(parents=True, exist_ok=True)
    return expected


def media_path(service, item, value):
    root = Path(service.library.root).resolve()
    path = Path(value).resolve()
    if not path.is_relative_to(root / "media" / item["id"]) or not path.is_file() or path.stat().st_size <= 0 or path.stat().st_size > MAX_SOURCE_BYTES:
        raise CopywritingError("媒体文件不属于当前作品或文件过大")
    suffixes = (".jpg", ".jpeg", ".png", ".webp") if item["kind"] == "photo" else (".mp4",)
    if path.suffix.lower() not in suffixes:
        raise CopywritingError("媒体文件类型不支持")
    return path


def probe(service, video, folder, deadline):
    tool = shutil.which("ffprobe")
    if not tool:
        raise CopywritingError("未找到 ffprobe，无法确认音轨和视频时长")
    result = service.run_process([tool, "-v", "error", "-protocol_whitelist", "file,pipe", "-f", "mov", "-show_entries", "format=duration:stream=codec_type,duration", "-of", "json", str(video)], cwd=folder, timeout=remaining(service, deadline, 30))
    data = json.loads(result.stdout)
    raw = data.get("format", {}).get("duration")
    try:
        duration = finite(float(raw))
    except (TypeError, ValueError):
        duration = None
    return {"duration": duration, "audio": any(stream.get("codec_type") == "audio" for stream in data.get("streams", []))}


def extract_samples(service, video, folder, deadline):
    tool = shutil.which("ffmpeg")
    if not tool:
        raise CopywritingError("未找到 ffmpeg，无法抽取画面")
    frames = output_path(folder, "ocr-frames", directory=True)
    # Only this job's generated numeric files are cleaned, never source media.
    for existing in frames.glob("sample-*.jpg"):
        if existing.is_symlink():
            raise CopywritingError("抽帧输出路径无效")
        if re.fullmatch(r"sample-\d{3}\.jpg", existing.name):
            existing.unlink()
    service.run_process([tool, "-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-protocol_whitelist", "file,pipe", "-f", "mov", "-i", str(video), "-an", "-t", "120", "-vf", "fps=1:start_time=0,scale='min(1600,iw)':-2", "-frames:v", str(MAX_FRAMES), "-q:v", "2", str(frames / "sample-%03d.jpg")], cwd=folder, timeout=remaining(service, deadline, 90))
    paths = sorted(frames.glob("sample-*.jpg"))[:MAX_FRAMES]
    if not paths:
        first = output_path(frames, "sample-001.jpg")
        service.extract_frame(video, first, 0)
        paths = [first]
    for path in paths:
        if path.resolve().parent != frames.resolve() or path.is_symlink() or path.stat().st_size > 20 * 1024 * 1024:
            raise CopywritingError("抽帧文件路径或大小无效")
    return [{"path": str(path), "start": index, "end": index + 1} for index, path in enumerate(paths)]


def vision(service, samples, folder, deadline):
    compiler = shutil.which("swiftc")
    if not compiler or sys.platform != "darwin":
        raise CopywritingError("本机没有可用的 macOS Vision OCR")
    source = Path(__file__).with_name("copywriting_vision.swift")
    digest = hashlib.sha256(source.read_bytes()).hexdigest()[:12]
    cache = Path(service.library.root).resolve() / ".tools"
    if cache.resolve() != cache:
        raise CopywritingError("本地 OCR 工具缓存路径无效")
    cache.mkdir(exist_ok=True)
    binary = cache / ("vision-ocr-" + digest)
    if binary.is_symlink():
        raise CopywritingError("本地 OCR 工具路径无效")
    if not binary.is_file():
        service.run_process([compiler, "-O", str(source), "-o", str(binary)], cwd=folder, timeout=remaining(service, deadline, 90))
    manifest = output_path(folder, "ocr-input.json")
    manifest.write_text(json.dumps(samples, ensure_ascii=False), encoding="utf-8")
    result = service.run_process([str(binary), str(manifest)], cwd=folder, timeout=remaining(service, deadline, 150))
    if len(result.stdout) > 2 * 1024 * 1024:
        raise CopywritingError("OCR 输出超过本次大小上限")
    values = json.loads(result.stdout).get("results")
    if not isinstance(values, list) or len(values) > len(samples):
        raise CopywritingError("OCR 返回格式无效")
    return values


def visual_result(samples, output, kind, total=None, duration=None):
    by_index = {value["index"]: value for value in output if isinstance(value, dict) and isinstance(value.get("index"), int) and not isinstance(value.get("index"), bool)}
    segments, examined, failures, skipped = [], 0, 0, 0
    for index, sample in enumerate(samples):
        result = by_index.get(index)
        if not result or result.get("ok") is not True:
            failures += 1
            continue
        examined += 1
        skipped += max(0, min(160, int(result.get("skippedLowConfidence") or 0)))
        text = clean_text(result.get("text"))
        if not text:
            continue
        segment = {key: sample[key] for key in ("start", "end", "page") if key in sample}
        if kind == "video" and duration is not None and "end" in segment:
            segment["end"] = min(segment["end"], duration)
        confidence = finite(result.get("confidence"))
        segment.update(text=text, **({"confidence": min(1, round(confidence, 3))} if confidence is not None else {}))
        # Merge only adjacent time windows with exactly matching recognized text.
        # A blank/error frame breaks a repeated block; gallery pages remain distinct.
        if kind == "video" and segments and segments[-1]["text"] == text and segments[-1].get("end") == sample.get("start"):
            segments[-1]["end"] = segment["end"]
        else:
            segments.append(segment)
    complete = kind == "photo" and total is not None and examined == total and not failures
    partial = failures > 0 or kind == "photo" and not complete or kind == "video" and (duration is None or duration > MAX_FRAMES)
    status = "error" if samples and not examined else "partial" if partial else "ok" if segments else "empty"
    coverage = {"kind": "gallery" if kind == "photo" else "sampled_video", "examined": examined, "attempted": len(samples), "complete": complete}
    if kind == "photo":
        coverage["total"] = total
        reason = f"已识别 {examined}/{total} 页。" + ("超过 30 页的部分未提取。" if total and total > MAX_PAGES else "")
    else:
        coverage.update(sampleEverySeconds=1, coveredSeconds=min(len(samples), duration) if duration is not None else len(samples), totalSeconds=duration)
        reason = f"仅对视频前 {min(len(samples), MAX_FRAMES)} 秒每秒抽取一帧；瞬间出现的文字可能遗漏，不代表全文。"
    if failures:
        reason += f" {failures} 帧/页未能识别。"
    if skipped:
        reason += f" 跳过 {skipped} 处低置信文字。"
    return {"status": status, "segments": segments, "coverage": coverage, "reason": reason, "engine": "macOS Vision"}


def cached_model():
    # Fixed, local cache filenames only. Passing an existing absolute .pt path
    # prevents Whisper from silently downloading a named model.
    folder = Path.home() / ".cache" / "whisper"
    for name in ("base.pt", "small.pt", "tiny.pt"):
        path = folder / name
        if path.is_file() and not path.is_symlink() and path.stat().st_size > 1024:
            return path
    return None


def audio_info(path):
    peak, count = 0, 0
    with wave.open(str(path), "rb") as source:
        if source.getnchannels() != 1 or source.getsampwidth() != 2 or source.getframerate() != 16000:
            raise CopywritingError("转写音频格式无效")
        duration = source.getnframes() / 16000
        while chunk := source.readframes(16000):
            samples = array("h", chunk)
            if sys.byteorder != "little":
                samples.byteswap()
            peak = max(peak, max((abs(value) for value in samples), default=0))
            count += len(samples)
    return duration, count == 0 or peak <= 10


def speech_segments(data, duration):
    values = data.get("segments") if isinstance(data, dict) else None
    result, skipped, budget = [], 0, 120000
    for value in (values if isinstance(values, list) else [])[:600]:
        if not isinstance(value, dict):
            continue
        start, end = finite(value.get("start")), finite(value.get("end"))
        probability, score = finite(value.get("no_speech_prob")), value.get("avg_logprob")
        low_score = isinstance(score, (int, float)) and not isinstance(score, bool) and (not math.isfinite(score) or score < -1)
        if start is None or end is None or start >= duration or end <= start or low_score or probability is not None and probability >= 0.8:
            skipped += 1
            continue
        text = clean_text(value.get("text"), min(4000, budget))
        if text:
            result.append({"start": round(start, 3), "end": round(min(end, duration), 3), "text": text})
            budget -= len(text)
        if budget <= 0:
            break
    return result, skipped


def transcribe(service, video, folder, metadata, deadline):
    if metadata.get("audio") is False:
        return {"status": "not_applicable", "segments": [], "reason": "此视频没有音轨，无需口播转写。"}
    ffmpeg, whisper, model = shutil.which("ffmpeg"), shutil.which("whisper"), cached_model()
    if not ffmpeg:
        return {"status": "unavailable", "segments": [], "reason": "未找到 ffmpeg，无法提取音轨。"}
    audio = output_path(folder, "speech.wav")
    service.run_process([ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-protocol_whitelist", "file,pipe", "-f", "mov", "-i", str(video), "-t", str(MAX_SPEECH_SECONDS), "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", str(audio)], cwd=folder, timeout=remaining(service, deadline, 60))
    duration, silent = audio_info(audio)
    if silent:
        return {"status": "empty", "segments": [], "reason": "音轨为静音，未检测到可转写声音。"}
    if not whisper or not model:
        return {"status": "unavailable", "segments": [], "reason": "缺少本地 Whisper 或已下载的多语模型；未自动下载模型。"}
    output = output_path(folder, "speech.json")
    output.unlink(missing_ok=True)
    service.run_process([whisper, str(audio), "--model", str(model), "--device", "cpu", "--fp16", "False", "--threads", "4", "--task", "transcribe", "--output_format", "json", "--output_dir", str(folder), "--verbose", "False", "--condition_on_previous_text", "False", "--temperature", "0", "--temperature_increment_on_fallback", "None"], cwd=folder, timeout=remaining(service, deadline, 300))
    if not output.is_file() or output.stat().st_size > 2 * 1024 * 1024:
        raise CopywritingError("口播转写没有生成有效结果")
    data = json.loads(output.read_text(encoding="utf-8"))
    segments, skipped = speech_segments(data, duration)
    total = metadata.get("duration")
    truncated = total is None or total > MAX_SPEECH_SECONDS
    partial = truncated or skipped > 0
    reason = "本地 Whisper 自动转写，保留原语言；低可信或无语音片段跳过，可能存在识别错字。"
    if truncated:
        reason += " 仅处理前 10 分钟，或原时长未能确认。"
    if skipped:
        reason += f" 已跳过 {skipped} 个不可靠片段，未补写这些内容。"
    if not segments:
        reason += " 未识别到可靠口播；音乐或环境声不等于口播。"
    return {"status": "partial" if partial else "ok" if segments else "empty", "segments": segments, "language": clean_text(data.get("language"), 30), "reason": reason, "engine": "Whisper " + model.stem, "coverage": {"coveredSeconds": round(duration, 3), "totalSeconds": total, "complete": not partial}, "skippedSegments": skipped}


def markdown(document):
    blocks = ["# 文案提取", "", "## 作品标题", "", document["caption"]["text"] or "（作品未提供标题）"]
    for key, title in (("visual", "画面文字"), ("speech", "口播转写")):
        section = document[key]
        blocks.extend(["", "## " + title, "", section["reason"], ""])
        for segment in section["segments"]:
            label = f"第 {segment['page']} 页" if "page" in segment else f"{segment.get('start', 0):g}–{segment.get('end', 0):g} 秒"
            blocks.extend([label, "", segment["text"], ""])
        if not section["segments"]:
            blocks.append("（无可复制的识别文本）")
    return "\n".join(blocks).strip() + "\n"


def summary(document):
    caption = bool(document["caption"]["text"])
    visual, speech = document["visual"], document["speech"]
    if not visual["segments"] and not speech["segments"]:
        return "仅发布文案可用；画面文字与口播请查看各自状态。" if caption else "本次未提取到可复制文字；请查看各部分原因。"
    if any(part["status"] in ("partial", "unavailable", "error") for part in (visual, speech)):
        return "已提取部分文案；未完成部分和覆盖范围已注明。"
    if visual["coverage"]["kind"] == "gallery" and visual["coverage"]["complete"]:
        return f"已识别全部 {visual['coverage']['examined']} 页图集的可识别文字。"
    return "已提取可用文案；画面文字来自抽帧采样，不代表全文。"


def execute(service, job, folder):
    folder = safe_folder(service, job, folder)
    item, deadline = job["item"], time.monotonic() + JOB_SECONDS
    caption = clean_text(item.get("description"), 12000)
    document = {"version": 1, "itemId": item["id"], "sourceUrl": item.get("url", ""), "createdAt": timestamp(),
                "caption": {"status": "ok" if caption else "empty", "text": caption, "source": "item.description"},
                "visual": {"status": "unavailable", "segments": [], "coverage": {"kind": "gallery" if item["kind"] == "photo" else "sampled_video", "examined": 0, "complete": False}, "reason": "素材尚未读取。"},
                "speech": {"status": "not_applicable" if item["kind"] == "photo" else "unavailable", "segments": [], "reason": "图集没有视频口播音轨。" if item["kind"] == "photo" else "音轨尚未读取。"}}
    job.setdefault("result", {})["copywriting"] = document
    update(service, job, "已读取标题，正在准备本地素材")
    check_stopped(service, job)
    try:
        remaining(service, deadline, 1)
        requested = {**item, "images": item.get("images", [])[:MAX_PAGES]} if item["kind"] == "photo" else item
        paths = [media_path(service, item, value) for value in service.download(requested)]
        if not paths:
            raise CopywritingError("素材文件为空")
    except Exception:
        document["visual"]["reason"] = "素材下载或读取失败，请刷新作品页面重新采集后重试。"
        if item["kind"] == "video":
            document["speech"]["reason"] = "素材未能读取，尚未进行口播转写。"
        paths = []
    check_stopped(service, job)
    if paths:
        metadata = {"duration": None, "audio": None}
        if item["kind"] == "video":
            try:
                metadata = probe(service, paths[0], folder, deadline)
            except Exception:
                pass
        try:
            update(service, job, "正在识别画面文字（视频每秒一帧，图集最多 30 页）")
            samples = [{"path": str(path), "page": index + 1} for index, path in enumerate(paths[:MAX_PAGES])] if item["kind"] == "photo" else extract_samples(service, paths[0], folder, deadline)
            values = vision(service, samples, folder, deadline)
            document["visual"] = visual_result(samples, values, item["kind"], len(item.get("images", [])) if item["kind"] == "photo" else None, metadata["duration"])
        except CopywritingError as error:
            document["visual"]["reason"] = clean_text(str(error), 300)
        except Exception:
            document["visual"].update(status="error", reason="画面识别未完成；本地工具可能超时或不支持此媒体。")
        check_stopped(service, job)
        if item["kind"] == "video":
            try:
                update(service, job, "正在提取和识别口播音轨")
                document["speech"] = transcribe(service, paths[0], folder, metadata, deadline)
            except CopywritingError as error:
                document["speech"]["reason"] = clean_text(str(error), 300)
            except Exception:
                document["speech"].update(status="error", reason="口播识别未完成；本地工具可能超时或音轨无法读取。")
    check_stopped(service, job)
    json_path, report = folder / "copywriting.json", folder / "copywriting.md"
    for path in (json_path, report):
        if path.is_symlink() or path.resolve().parent != folder:
            raise CopywritingError("文案结果路径无效")
    json_path.write_text(json.dumps(document, ensure_ascii=False, indent=2), encoding="utf-8")
    report.write_text(markdown(document), encoding="utf-8")
    service.library.patch_item(item["id"], {"copywriting": document}, internal=True)
    message = summary(document)
    update(service, job, message)
    return {"copywriting": document, "reportPath": str(report.relative_to(service.library.root)), "jsonPath": str(json_path.relative_to(service.library.root)), "message": message}
