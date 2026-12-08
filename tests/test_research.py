import copy
import importlib.util
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("canzhao_research_test", ROOT / "bridge" / "research.py")
research = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(research)
BRIDGE_SPEC = importlib.util.spec_from_file_location("canzhao_bridge_research_test", ROOT / "bridge" / "server.py")
bridge = importlib.util.module_from_spec(BRIDGE_SPEC)
BRIDGE_SPEC.loader.exec_module(bridge)


def item(iid="7678882894642810133", kind="video", when=1700000000):
    return {"id": iid, "kind": kind, "url": f"https://www.tiktok.com/@example/{kind}/{iid}",
            "author": {"id": "12345", "uniqueId": "example", "nickname": "示例"},
            "description": "当地剧情标题", "createTime": when, "duration": 6,
            "stats": {"views": 1000, "likes": 20}, "images": ["https://p16.tiktokcdn.com/1.jpg", "https://p16.tiktokcdn.com/2.jpg"] if kind == "photo" else []}


def request(items=None, scope="account", mode="content", audience=None, coverage=None):
    return {"type": "research", "scope": scope, "mode": mode, "author": {"id": "12345", "uniqueId": "example"},
            "items": [item()] if items is None else items, "audience": audience or {}, "coverage": coverage or {"complete": False, "reason": "只能访问已公开页面"}}


def valid_job(body=None):
    fields = research.validate_research(body or request(), bridge.clean_item, bridge.clean_author)
    return {**fields, "id": "a" * 24, "status": "running", "created": 1700000000}


def observed(iid):
    return {"id": iid, "observed": True, "category": "角色剧情", "style": "文字卡片", "topic": "用对话铺设虚拟角色关系",
            "structure": "开头设定关系，后面提出悬念", "visual": "黑底白字与角色插画", "meme": "语境不足", "evidence": "附件1呈现两段对话", "recreate": ["黑底白字，每屏只写一个情节点"], "reason": ""}


def synthesized(rows):
    ids = [row["id"] for row in rows]
    categories = list(dict.fromkeys(row["category"] for row in rows))
    return {"positioning": "围绕 PolyBuzz 虚拟角色聊天，用剧情、情绪和玩梗展示关系互动。",
            "themeConsistency": {"assessment": "有主线", "explanation": "表达用途不同，但主要围绕同一角色聊天与关系互动主题。", "evidenceIds": ids[:3]},
            "visualConsistency": {"assessment": "基本统一", "explanation": "以聊天截屏与文字卡片为主。", "evidenceIds": ids[:3]},
            "categories": [{"category": category, "summary": category + "围绕角色互动表达共性内容。", "representativeId": [r["id"] for r in rows if r["category"] == category][-1]} for category in categories],
            "memes": [{"id": r["id"], "explanation": r["meme"]} for r in rows if research.meaningful_meme(r)][:2]}


def comment_synthesized(rows):
    return {"overview": "评论主要在接角色聊天的反转，也有人只发笑声。",
            "topics": [{"topic": "接角色聊天的反转", "explanation": "把角色突然跑偏的台词当作笑点。", "commentIds": [r["id"] for r in rows],
                        "representativeId": rows[0]["id"], "representativeMeaning": "这个角色突然接错话，让人出戏。"}],
            "sentimentTargets": [{"attitude": attitude, "target": "针对角色台词或自己的聊天遭遇，不能等同作品评价。",
                                  "evidenceIds": [r["id"] for r in rows if r["attitude"] == attitude][:2]}
                                 for attitude in dict.fromkeys(r["attitude"] for r in rows)]}


def work_person(uid="2", handle="person", region="MX"):
    return {"id": uid, "handle": handle, "workRegion": region, "workRegionSource": "item.locationCreated",
            "workRegionEvidence": {"itemId": "123456789", "url": f"https://www.tiktok.com/@{handle}/photo/123456789"},
            "workRegionLookupStatus": "found"}


class ValidationTests(unittest.TestCase):
    def test_ownership_and_single_item_boundaries(self):
        values = [item(), item("777777")]
        with self.assertRaises(research.ResearchError):
            valid_job(request(values, scope="item"))
        bad = item()
        bad["url"] = bad["url"].replace("@example", "@other")
        with self.assertRaises(research.ResearchError):
            valid_job(request([bad]))
        bad = item()
        bad["author"]["uniqueId"] = "other"
        with self.assertRaises(research.ResearchError):
            valid_job(request([bad]))
        self.assertEqual(len(valid_job(request([item(), item()]))["items"]), 1)

    def test_limits_and_interaction_without_posts(self):
        self.assertEqual(valid_job(request([], mode="interaction"))["items"], [])
        with self.assertRaises(research.ResearchError):
            valid_job(request([]))
        with self.assertRaises(research.ResearchError):
            valid_job(request([item()] * 3001))
        with self.assertRaises(research.ResearchError):
            valid_job(request(mode="interaction", audience={"users": [{}] * 3001}))

    def test_count_mismatch_cannot_be_exhaustive(self):
        job = valid_job(request(coverage={"complete": True, "collected": 900, "expected": 32}))
        self.assertFalse(job["coverage"]["complete"])
        self.assertEqual(job["coverage"]["collected"], 1)
        self.assertEqual(job["coverage"]["reportedCollected"], 900)

    def test_interaction_top_coverage_counts_subject_after_deduplication(self):
        people = [{"id": str(i)} for i in range(30)]
        account = valid_job(request([], mode="interaction", audience={"users": people + [people[0]]},
                                    coverage={"collected": 30, "expected": 7130, "complete": False}))
        self.assertEqual(account["coverage"]["collected"], 30)
        self.assertEqual(account["coverage"]["expected"], 7130)
        self.assertEqual(account["coverage"]["reportedCollected"], 30)
        comments = [{"id": str(i), "text": "hola", "author": {"id": "user"}} for i in range(3)]
        single = valid_job(request(scope="item", mode="interaction", audience={"comments": comments + [comments[0]]},
                                   coverage={"collected": 3, "expected": 3, "complete": True}))
        self.assertEqual(single["coverage"]["collected"], 3)
        self.assertTrue(single["coverage"]["complete"])

    def test_public_regions_have_provenance_and_work_reference_stays_separate(self):
        people = [{"id": "1", "region": "MX", "regionSource": "user.region"},
                  {**work_person(), "region": "MX", "regionSource": "作品 item.locationCreated"},
                  {"id": "3", "region": "US"}, {"id": "4", "region": "US", "regionSource": "language inference"}]
        audience = research.clean_audience({"users": people}, "account")
        metrics = research.audience_metrics(audience)
        self.assertEqual(metrics["knownRegionUsers"], 1)
        self.assertEqual(metrics["unknownRegionUsers"], 3)
        self.assertEqual(metrics["workReferenceKnown"], 1)
        mx = next(r for r in metrics["publicRegions"] if r["name"] == "MX")
        self.assertEqual((mx["count"], mx["percent"], mx["denominator"]), (1, 25, 4))

    def test_dedupe_users_by_id_and_handle_and_conflicts_are_unknown(self):
        values = [{"handle": "Person", "region": "MX", "regionSource": "user.region"},
                  {"id": "123", "handle": "person", "region": "MX", "regionSource": "user.region"},
                  {"id": "123", "handle": "person", "region": "US", "regionSource": "user.region"},
                  {"id": "123", "handle": "person", "region": "MX", "regionSource": "user.region"}]
        people = research.unique_people(values)
        self.assertEqual(len(people), 1)
        self.assertIsNone(people[0]["region"])
        self.assertTrue(people[0]["regionConflict"])

    def test_comment_authors_are_not_automatically_followers(self):
        raw = {"users": [{"id": "follower"}], "comments": [{"id": "100", "text": "hola", "author": {"id": "commenter"}}]}
        self.assertEqual(len(research.clean_audience(raw, "account")["users"]), 1)
        self.assertEqual(len(research.clean_audience(raw, "item")["users"]), 2)

    def test_comment_dedupe_and_no_blank_rows(self):
        row = {"text": "hola", "author": {"id": "123"}, "createTime": 12}
        audience = research.clean_audience({"comments": [row, row, {"text": " "}]}, "item")
        self.assertEqual(len(audience["comments"]), 1)
        self.assertTrue(audience["comments"][0]["id"].startswith("sample-"))


class MetricsTests(unittest.TestCase):
    def test_report_spacing_and_chinese_punctuation_keep_tables_readable(self):
        report = research.format_report(["# 标题", "", "已有结论。。", "", "| 方向 | 条数 |", "|---|---:|", "| 剧情 | 2 |", "", "复刻：黑底白字。；加一个悬念。。"])
        self.assertNotIn("\n\n\n", report)
        self.assertNotIn("。。", report)
        self.assertNotIn("。；", report)
        self.assertIn("| 方向 | 条数 |\n|---|---:|\n| 剧情 | 2 |", report)
        self.assertIn("已有结论。\n\n|", report)
        self.assertIn("| 剧情 | 2 |\n\n复刻：黑底白字；加一个悬念。", report)

    def test_format_share_and_publication_window_are_observed_not_total_history(self):
        items = [item("123456", "photo", 1700000000), item("123457", "video", 1700604800), item("123458", "video", None)]
        metrics = research.content_metrics(items)
        photo = next(r for r in metrics["formats"] if r["name"] == "图文")
        self.assertEqual((photo["count"], photo["percent"], photo["denominator"]), (1, 33.3, 3))
        self.assertEqual(metrics["publicationWindow"]["datedPosts"], 2)
        self.assertEqual(metrics["publicationWindow"]["unknownOrInvalidDates"], 1)
        self.assertEqual(metrics["publicationWindow"]["medianGapDays"], 7)
        self.assertEqual(metrics["engagementTotals"]["comments"]["sum"], None)

    def test_short_window_no_weekly_extrapolation_and_future_date_rejected(self):
        metrics = research.content_metrics([item(), item("123456", when=999999999999)])
        self.assertIsNone(metrics["publicationWindow"]["postsPerWeek"])
        self.assertEqual(metrics["publicationWindow"]["unknownOrInvalidDates"], 1)

    def test_systematic_sampling_includes_time_extremes_without_duplicate_ids(self):
        values = [{"id": str(i), "createTime": i} for i in range(1000)]
        result = research.systematic_sample(values, 120)
        self.assertEqual((len(result), result[0]["id"], result[-1]["id"]), (120, "0", "999"))
        self.assertEqual(len(set(v["id"] for v in result)), 120)


class ModelValidationTests(unittest.TestCase):
    def test_output_schema_is_strict_for_content_and_comments(self):
        for mode, key in (("content", "items"), ("interaction", "comments")):
            schema = research.model_schema(["12345", "67890"], mode)
            self.assertFalse(schema["additionalProperties"])
            self.assertEqual(schema["required"], [key])
            row = schema["properties"][key]["items"]
            self.assertFalse(row["additionalProperties"])
            self.assertEqual(set(row["required"]), set(row["properties"]))
            self.assertEqual(row["properties"]["id"]["enum"], ["12345", "67890"])
            if mode == "content":
                self.assertIn("observed", row["required"])
                self.assertIn("reason", row["required"])
                self.assertEqual(row["properties"]["category"]["enum"], list(research.CATEGORIES))
            else:
                self.assertEqual(set(row["required"]), {"id", "theme", "attitude", "meaning", "meme"})
                self.assertEqual(row["properties"]["theme"]["enum"], list(research.THEMES))

    def test_exact_id_correspondence_and_valid_classes_required(self):
        self.assertEqual(research.validate_rows({"items": [observed("1")]}, ["1"], "content")[0]["id"], "1")
        cases = [{"items": [observed("other")]}, {"items": [observed("1"), observed("1")]},
                 {"items": [{**observed("1"), "category": "捏造分类"}]},
                 {"items": [{**observed("1"), "observed": "true"}]},
                 {"items": [{**observed("1"), "evidence": ""}]}]
        for value in cases:
            with self.subTest(value=value), self.assertRaises(research.ResearchError):
                research.validate_rows(value, ["1"], "content")

    def test_not_visible_row_is_not_counted_as_observation(self):
        rows = research.validate_rows({"items": [{"id": "1", "observed": False, "reason": "附件不可辨认"}]}, ["1"], "content")
        self.assertFalse(rows[0]["observed"])

    def test_invalid_json_and_too_long_fields_fail(self):
        with self.assertRaises(research.ResearchError):
            research.parse_model_json("我觉得很棒，不需要JSON")
        with self.assertRaises(research.ResearchError):
            research.validate_rows({"items": [{**observed("1"), "meme": "a" * 301}]}, ["1"], "content")

    def test_comment_labels_and_ids_checked(self):
        row = {"id": "1", "theme": "玩梗", "attitude": "中性", "meaning": "跟随流行表达", "meme": "语境不足"}
        self.assertEqual(research.validate_rows({"comments": [row]}, ["1"], "interaction")[0]["theme"], "玩梗")
        with self.assertRaises(research.ResearchError):
            research.validate_rows({"comments": [{**row, "id": "2"}]}, ["1"], "interaction")


class AccountSynthesisTests(unittest.TestCase):
    def setUp(self):
        self.rows = [observed(str(7678882894642810200 + i)) for i in range(6)]
        for row, category in zip(self.rows, ("情绪共鸣", "情绪共鸣", "梗与娱乐", "梗与娱乐", "角色剧情", "角色剧情")):
            row["category"] = category
        self.rows[0].update(topic="枯萎玫瑰", structure="孤立花朵", visual="花朵静物")
        self.rows[1].update(topic="虚拟角色的安慰与示爱", structure="聊天示爱→情绪反应")
        self.rows[2]["meme"] = "夸张地将温柔示爱当成危险威胁，是反话式调情。"
        self.summary = synthesized(self.rows)

    def test_synthesis_schema_is_strict_and_ids_are_from_the_observations(self):
        schema = research.account_synthesis_schema(self.rows)
        self.assertFalse(schema["additionalProperties"])
        self.assertEqual(set(schema["required"]), {"positioning", "themeConsistency", "visualConsistency", "categories", "memes"})
        for key in ("themeConsistency", "visualConsistency"):
            node = schema["properties"][key]
            self.assertFalse(node["additionalProperties"])
            self.assertEqual(set(node["required"]), set(node["properties"]))
        node = schema["properties"]["categories"]["items"]
        self.assertFalse(node["additionalProperties"])
        self.assertEqual(set(node["properties"]["representativeId"]["enum"]), {r["id"] for r in self.rows})
        self.assertEqual(research.validate_account_synthesis(self.summary, self.rows), self.summary)

    def test_cross_category_representatives_missing_directions_and_unfounded_memes_rejected(self):
        cases = []
        cross = copy.deepcopy(self.summary)
        cross["categories"][0]["representativeId"] = self.rows[4]["id"]
        cases.append(cross)
        missing = copy.deepcopy(self.summary)
        missing["categories"].pop()
        cases.append(missing)
        duplicate = copy.deepcopy(self.summary)
        duplicate["categories"][1] = duplicate["categories"][0]
        cases.append(duplicate)
        false_meme = copy.deepcopy(self.summary)
        false_meme["memes"] = [{"id": self.rows[0]["id"], "explanation": "不能凭空编梗"}]
        cases.append(false_meme)
        unknown_evidence = copy.deepcopy(self.summary)
        unknown_evidence["themeConsistency"]["evidenceIds"] = ["foreign"]
        cases.append(unknown_evidence)
        excessive = copy.deepcopy(self.summary)
        excessive["memes"] = excessive["memes"] * 3
        cases.append(excessive)
        for value in cases:
            with self.subTest(value=value), self.assertRaises(research.ResearchError):
                research.validate_account_synthesis(value, self.rows)

    def test_report_uses_group_summary_and_chosen_representative_without_share_based_judgment(self):
        job = valid_job(request([item(row["id"], "photo") for row in self.rows]))
        data = {"classifications": self.rows, "metrics": research.content_metrics(job["items"]),
                "downloads": {"completed": 6, "files": 12, "failures": []}, "visualSampleIds": [r["id"] for r in self.rows],
                "modelFailures": [], "synthesisCompleted": True, "synthesis": self.summary}
        report = research.content_report(job, data)
        self.assertIn("情绪共鸣 | 2 | 33.3%", report)
        self.assertIn("**主题统一性**：有主线", report)
        self.assertNotIn("内容方向较分散", report)
        self.assertNotIn("枯萎玫瑰", report)
        self.assertNotIn("孤立花朵", report)
        self.assertIn("聊天示爱→情绪反应", report)
        self.assertIn(self.summary["categories"][0]["summary"], report)
        del data["synthesis"]
        data["synthesisCompleted"] = False
        pending = research.content_report(job, data)
        self.assertIn("暂不判断主题统一性", pending)
        self.assertNotIn("内容方向较分散", pending)
        self.assertNotIn("孤立花朵", pending)


    def test_direction_performance_uses_known_metrics_and_medians(self):
        items = [item(row["id"], "photo") for row in self.rows]
        views = [1000, 3000, 250000, None, 12000, 800]
        for record, value in zip(items, views):
            record["stats"] = {"views": value, "likes": None if value is None else value // 10}
        job = valid_job(request(items))
        perf = research.direction_performance(job["items"], self.rows)
        self.assertEqual(perf["overall"]["known"], 5)
        self.assertEqual(perf["overall"]["medianViews"], 3000)
        self.assertAlmostEqual(perf["overall"]["medianLikeRate"], 0.1)
        self.assertEqual([t["views"] for t in perf["top"]], [250000, 12000, 3000])
        data = {"classifications": self.rows, "metrics": research.content_metrics(job["items"]),
                "downloads": {"completed": 6, "files": 12, "failures": []}, "visualSampleIds": [r["id"] for r in self.rows],
                "modelFailures": [], "synthesisCompleted": True, "synthesis": self.summary}
        report = research.content_report(job, data)
        self.assertIn("中位播放 3,000，中位点赞率 10.0%（5/6 条有播放数）", report)
        self.assertIn("25万", report)
        self.assertNotIn("#", report.split("**播放最高**")[1].split("\n")[0])
        for record in job["items"]:
            record["stats"] = {}
        report = research.content_report(job, data)
        self.assertIn("没有公开播放数，不比较各方向表现", report)
        self.assertNotIn("播放最高", report)


class FakeLibrary:
    def __init__(self, root):
        self.root = root
        self.jobs = []

    def put_job(self, job):
        self.jobs.append(copy.deepcopy(job))

    def resolve(self, path):
        return self.root / path


class FakeService:
    def __init__(self, root):
        self.library = FakeLibrary(root)
        self.stop = threading.Event()
        self.token = "sensitive-token"
        self.downloaded = []
        self.exported = []
        self.frames = []
        self.failed_downloads = set()
        self.cancelled = False

    def is_research_cancelled(self, iid):
        return self.cancelled

    def download(self, value):
        self.downloaded.append(value["id"])
        if value["id"] in self.failed_downloads:
            raise RuntimeError("example download failure sensitive-token https://cdn.example/x?secret=abcd")
        folder = self.library.root / "media" / value["id"]
        folder.mkdir(parents=True, exist_ok=True)
        names = [f"image-{i:03}.jpg" for i in range(1, len(value["images"]) + 1)] if value["kind"] == "photo" else ["video.mp4"]
        paths = [folder / name for name in names]
        for path in paths:
            path.write_bytes(b"real-file-placeholder")
        return paths

    def export_download(self, value, paths):
        self.exported.append(value["id"])
        return {"files": ["/Downloads/参照/" + value["id"] + "/" + p.name for p in paths]}

    def extract_frame(self, video, output, second):
        self.frames.append((video, second))
        output.write_bytes(b"real-frame-placeholder")
        return output

    def run_process(self, *args, **kwargs):
        raise AssertionError("Use the fake structured model, never call a real model in unit tests")


def fake_model(service, folder, stem, prompt, frames, expected_ids, mode, **kwargs):
    (folder / f"{stem}-prompt.md").write_text(prompt)
    if mode == "account-summary":
        data = json.loads((folder / "research-data.json").read_text())
        result = synthesized([r for r in data["classifications"] if r.get("observed")])
        return kwargs["validator"](result)
    if mode == "content":
        return [observed(iid) for iid in expected_ids]
    if mode == "comment-summary":
        data = json.loads((folder / "research-data.json").read_text())
        return kwargs["validator"](comment_synthesized(data["commentClassifications"]))
    return [{"id": iid, "theme": "玩梗", "attitude": "中性", "meaning": "评论在呼应剧情反转", "meme": "语境不足"} for iid in expected_ids]


class ExecutionTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.service = FakeService(self.root)
        self.folder = self.root / "jobs" / ("a" * 24)

    def test_downloads_every_item_batches_real_images_and_counts_failed_download(self):
        values = [item(str(7000000 + i), "photo" if i % 2 else "video", 1700000000 + i * 86400) for i in range(15)]
        self.service.failed_downloads.add(values[4]["id"])
        job = valid_job(request(values))
        with patch.object(research, "codex_json", side_effect=fake_model) as model:
            result = research.execute_research(self.service, job, self.folder)
        self.assertTrue(result["analysisCompleted"])
        self.assertEqual((result["downloaded"], result["downloadFailed"], result["reviewed"]), (14, 1, 14))
        self.assertEqual(len(self.service.downloaded), 15)
        self.assertEqual(len(self.service.exported), 14)
        self.assertEqual(model.call_count, 3)
        for call in model.call_args_list:
            if call.args[6] == "account-summary":
                self.assertEqual(call.args[4], [])
                continue
            self.assertLessEqual(len(call.args[5]), 12)
            self.assertLessEqual(len(call.args[4]), 36)
            self.assertTrue(all(Path(frame).is_file() for frame in call.args[4]))
        data = json.loads(Path(result["dataPath"]).read_text())
        self.assertEqual(sum(r["count"] for r in data["directions"]), 14)
        self.assertTrue(all(r["denominator"] == 14 for r in data["directions"]))
        self.assertNotIn("sensitive-token", data["downloads"]["failures"][0]["error"])
        self.assertNotIn("secret=", data["downloads"]["failures"][0]["error"])
        report = Path(result["path"]).read_text()
        self.assertIn("覆盖未完成", report)
        self.assertIn("完整媒体下载 14/15", report)

    def test_every_observed_direction_gets_compact_structure_visual_and_recreation(self):
        categories = list(research.CATEGORIES[:5])
        values = [item(str(7678882894642810100 + i), "photo", 1700000000 + i * 86400) for i in range(5)]
        by_id = {value["id"]: category for value, category in zip(values, categories)}
        def five_directions(service, folder, stem, prompt, frames, expected_ids, mode, **kwargs):
            if mode == "account-summary":
                return fake_model(service, folder, stem, prompt, frames, expected_ids, mode, **kwargs)
            rows = [observed(iid) for iid in expected_ids]
            for row in rows:
                row.update(category=by_id[row["id"]], structure="结构说明。" * 30, visual="画面说明。" * 30,
                           recreate=["复刻建议。" * 20], meme="这是一个常见反转梗。")
            return rows
        job = valid_job(request(values))
        with patch.object(research, "codex_json", side_effect=five_directions):
            result = research.execute_research(self.service, job, self.folder)
        report = Path(result["path"]).read_text()
        for value, category in zip(values, categories):
            self.assertIn(f"| {category} | 1 | 20% |", report)
            line = next(line for line in report.splitlines() if line.startswith(f"**{category}怎么做**"))
            structure, rest = line.split("结构：", 1)[1].split(" 画面：", 1)
            visual, recreate = rest.split(" 复刻：", 1)
            self.assertLessEqual(len(structure), 45)
            self.assertLessEqual(len(visual), 45)
            self.assertLessEqual(len(recreate.rstrip("。")), 60)
            self.assertNotIn(value["id"], report)
        data = json.loads(Path(result["dataPath"]).read_text())
        self.assertEqual({row["id"] for row in data["classifications"]}, set(by_id))
        self.assertTrue(all(len(row["structure"]) > 45 for row in data["classifications"]))

    def test_model_failure_marks_false_but_retains_report_and_downloads(self):
        job = valid_job()
        with patch.object(research, "codex_json", side_effect=research.ResearchError("Codex authentication failed")):
            with self.assertRaises(research.ResearchError):
                research.execute_research(self.service, job, self.folder)
        self.assertFalse(job["result"]["analysisCompleted"])
        self.assertEqual(job["result"]["aiBatchesFailed"], 1)
        self.assertEqual(job["result"]["downloaded"], 1)
        self.assertTrue(Path(job["result"]["path"]).is_file())
        self.assertIn("内容结论尚未生成", Path(job["result"]["path"]).read_text())
        self.assertEqual(json.loads(Path(job["result"]["dataPath"]).read_text())["analysisCompleted"], False)

    def test_synthesis_failure_keeps_per_work_analysis_but_parent_is_incomplete(self):
        job = valid_job()
        def fail_summary(*args, **kwargs):
            if args[6] == "account-summary":
                raise research.ResearchError("综合归纳schema失败")
            return fake_model(*args, **kwargs)
        with patch.object(research, "codex_json", side_effect=fail_summary):
            with self.assertRaisesRegex(research.ResearchError, "综合归纳schema失败"):
                research.execute_research(self.service, job, self.folder)
        result = job["result"]
        self.assertFalse(result["analysisCompleted"])
        self.assertFalse(result["synthesisCompleted"])
        self.assertEqual(result["reviewed"], 1)
        self.assertEqual(result["downloaded"], 1)
        data = json.loads(Path(result["dataPath"]).read_text())
        self.assertEqual(len(data["classifications"]), 1)
        self.assertEqual(data["modelFailures"], [])
        self.assertEqual(len(data["synthesisFailures"]), 1)
        self.assertIn("账号综合归纳未完成", Path(result["path"]).read_text())

    def test_refresh_existing_account_uses_one_summary_without_media_calls(self):
        job = valid_job()
        with patch.object(research, "codex_json", side_effect=fake_model):
            initial = research.execute_research(self.service, job, self.folder)
        job["status"] = "done"
        before = json.loads(Path(initial["dataPath"]).read_text())["classifications"]
        with patch.object(self.service, "download") as download, patch.object(self.service, "extract_frame") as frame, patch.object(self.service, "export_download") as export, patch.object(research, "codex_json", side_effect=fake_model) as model:
            result = research.refresh_account_synthesis(self.service, job)
        download.assert_not_called()
        frame.assert_not_called()
        export.assert_not_called()
        self.assertEqual(model.call_count, 1)
        self.assertEqual(model.call_args.args[6], "account-summary")
        self.assertEqual(model.call_args.args[4], [])
        self.assertIn("validator", model.call_args.kwargs)
        self.assertIn("schema", model.call_args.kwargs)
        self.assertEqual(job["status"], "done")
        self.assertTrue(result["analysisCompleted"])
        self.assertTrue(result["synthesisCompleted"])
        self.assertEqual(result["downloaded"], initial["downloaded"])
        after = json.loads(Path(result["dataPath"]).read_text())
        self.assertEqual(after["classifications"], before)
        self.assertIn("PolyBuzz", result["reportPreview"])

    def test_refresh_failure_clears_old_summary_and_preserves_evidence(self):
        job = valid_job()
        with patch.object(research, "codex_json", side_effect=fake_model):
            result = research.execute_research(self.service, job, self.folder)
        before = json.loads(Path(result["dataPath"]).read_text())["classifications"]
        with patch.object(research, "codex_json", side_effect=research.ResearchError("summary failed")):
            with self.assertRaisesRegex(research.ResearchError, "summary failed"):
                research.refresh_account_synthesis(self.service, job)
        self.assertEqual(job["status"], "error")
        self.assertFalse(job["result"]["analysisCompleted"])
        self.assertFalse(job["result"]["synthesisCompleted"])
        self.assertIn("账号综合归纳未完成", job["result"]["reportPreview"])
        data = json.loads(Path(result["dataPath"]).read_text())
        self.assertNotIn("synthesis", data)
        self.assertEqual(data["classifications"], before)

    def test_single_item_analysis_does_not_run_account_synthesis(self):
        job = valid_job(request(scope="item"))
        with patch.object(research, "codex_json", side_effect=fake_model) as model:
            result = research.execute_research(self.service, job, self.folder)
        self.assertEqual(model.call_count, 1)
        self.assertEqual(model.call_args.args[6], "content")
        self.assertTrue(result["analysisCompleted"])

    def test_no_real_media_never_uses_cover_as_observation(self):
        job = valid_job(request([item(kind="photo")]))
        self.service.failed_downloads.add(job["items"][0]["id"])
        with patch.object(research, "codex_json") as model:
            with self.assertRaises(research.ResearchError):
                research.execute_research(self.service, job, self.folder)
        model.assert_not_called()
        self.assertEqual(job["result"]["reviewed"], 0)
        self.assertFalse(job["result"]["analysisCompleted"])

    def test_partial_model_batches_retained_but_analysis_not_done(self):
        values = [item(str(7000000 + i)) for i in range(13)]
        def fail_second(*args, **kwargs):
            if args[2] == "content-002":
                raise research.ResearchError("bad model response")
            return fake_model(*args, **kwargs)
        job = valid_job(request(values))
        with patch.object(research, "codex_json", side_effect=fail_second):
            with self.assertRaises(research.ResearchError):
                research.execute_research(self.service, job, self.folder)
        self.assertEqual(job["result"]["reviewed"], 12)
        self.assertFalse(job["result"]["analysisCompleted"])

    def test_follower_regions_use_deterministic_count_no_model_required(self):
        job = valid_job(request([], mode="interaction", audience={"users": [{"id": "1", "region": "MX", "regionSource": "user.region"}, {"id": "2"}],
                                                                  "coverage": {"users": {"expected": 1000, "complete": False, "reason": "公开列表样本"}}}))
        with patch.object(research, "codex_json") as model:
            result = research.execute_research(self.service, job, self.folder)
        model.assert_not_called()
        self.assertTrue(result["analysisCompleted"])
        self.assertEqual(result["knownRegionUsers"], 1)
        report = Path(result["path"]).read_text()
        self.assertIn("取得 2/1000", report)
        self.assertIn("| 墨西哥 | 1 | 50% |", report)
        self.assertIn("| 未知 | 1 | 50% |", report)
        self.assertNotIn("未取得评论文本", report)
        self.assertNotIn("敏感特征", report)
        self.assertNotIn("购买意向", report)
        self.assertIn("含未知", report)
        self.assertEqual(result["coverage"]["collected"], 2)
        self.assertEqual(self.service.downloaded, [])

    def test_empty_audience_is_not_success(self):
        job = valid_job(request([], mode="interaction"))
        with self.assertRaises(research.ResearchError):
            research.execute_research(self.service, job, self.folder)
        self.assertFalse(job["result"]["analysisCompleted"])

    def test_item_comments_sampled_analysis_with_actual_denominator(self):
        comments = [{"id": str(10000 + i), "text": "qué?", "createTime": 1700000000 + i,
                     "author": {"id": str(i % 4), "region": "MX", "regionSource": "user.region"}} for i in range(300)]
        job = valid_job(request(scope="item", mode="interaction", audience={"comments": comments}))
        with patch.object(research, "codex_json", side_effect=fake_model) as model:
            result = research.execute_research(self.service, job, self.folder)
        self.assertEqual((result["users"], result["comments"], result["reviewed"]), (4, 300, 240))
        self.assertEqual(model.call_count, 5)
        report = Path(result["path"]).read_text()
        self.assertIn("已审阅的 240 条评论", report)
        self.assertEqual(self.service.downloaded, [])

    def test_complete_item_comment_report_does_not_claim_separate_user_coverage_gap(self):
        comments = [{"id": str(7680000000000000000 + i), "text": "hola", "author": {"id": str(i)}} for i in range(2)]
        audience = {"comments": comments, "coverage": {"comments": {"complete": True, "expected": 2, "collected": 2, "reason": "已遍历完评论。"}}}
        job = valid_job(request(scope="item", mode="interaction", audience=audience))
        self.assertFalse(job["audience"]["coverage"]["users"]["complete"])
        with patch.object(research, "codex_json", side_effect=fake_model):
            result = research.execute_research(self.service, job, self.folder)
        report = Path(result["path"]).read_text()
        self.assertIn("已取得 2 条评论，去重 2 名参与用户。", report)
        self.assertIn("取得 2/2 条评论", report)
        self.assertIn("实际语义审阅 2/2 条已取得评论", report)
        self.assertNotIn("总量未核实", report)
        self.assertNotIn("覆盖未完成", report)
        self.assertNotIn("非随机", report)
        self.assertNotIn("\n\n\n", report)
        self.assertNotIn("。。", report)
        self.assertNotIn(job["items"][0]["id"], report)
        for comment in comments:
            self.assertNotIn(comment["id"], report)
        evidence = json.loads(Path(result["dataPath"]).read_text())
        self.assertEqual({row["id"] for row in evidence["commentClassifications"]}, {c["id"] for c in comments})

    def test_cancellation_preserves_initial_evidence_and_never_starts_download(self):
        job = valid_job()
        self.service.cancelled = True
        with self.assertRaisesRegex(research.ResearchError, "已停止分析"):
            research.execute_research(self.service, job, self.folder)
        self.assertEqual(self.service.downloaded, [])
        self.assertTrue(Path(job["result"]["dataPath"]).is_file())
        self.assertFalse(job["result"]["analysisCompleted"])

    def test_cancel_during_last_model_batch_does_not_publish_completed_report(self):
        job = valid_job()
        def model_then_cancel(*args, **kwargs):
            result = fake_model(*args, **kwargs)
            self.service.cancelled = True
            return result
        with patch.object(research, "codex_json", side_effect=model_then_cancel):
            with self.assertRaisesRegex(research.ResearchError, "已停止分析"):
                research.execute_research(self.service, job, self.folder)
        self.assertFalse(job["result"]["analysisCompleted"])
        evidence = json.loads(Path(job["result"]["dataPath"]).read_text())
        self.assertFalse(evidence["analysisCompleted"])
        self.assertEqual(len(evidence["classifications"]), 1)
        self.assertEqual(evidence["downloads"]["completed"], 1)
        self.assertNotIn("内容分析已生成", job["message"])

    def test_codex_invocation_only_attaches_real_files_and_validates_output(self):
        self.folder.mkdir(parents=True)
        frame = self.folder / "real.jpg"
        frame.write_bytes(b"image")
        output = self.folder / "batch-response.json"
        def run(args, **kwargs):
            self.assertIn("--ignore-user-config", args)
            self.assertIn("read-only", args)
            self.assertEqual(args[-1], "-")
            self.assertEqual(args[args.index("-i") + 1], str(frame))
            schema = json.loads(Path(args[args.index("--output-schema") + 1]).read_text())
            self.assertFalse(schema["additionalProperties"])
            self.assertEqual(schema["properties"]["items"]["items"]["properties"]["id"]["enum"], ["1"])
            output.write_text(json.dumps({"items": [observed("1")]}))
        with patch.object(research.shutil, "which", return_value="/bin/codex"), patch.object(self.service, "run_process", side_effect=run):
            result = research.codex_json(self.service, self.folder, "batch", "trusted instructions", [frame], ["1"], "content")
        self.assertEqual(result[0]["id"], "1")

    def test_truncated_json_retries_once_with_schema_and_preserves_original(self):
        self.folder.mkdir(parents=True)
        truncated = '{"items":[' + json.dumps(observed("1"), ensure_ascii=False)
        calls = []
        def run(args, **kwargs):
            calls.append((args, kwargs))
            output = Path(args[args.index("-o") + 1])
            output.write_text(truncated if len(calls) == 1 else json.dumps({"items": [observed("1")]}), encoding="utf-8")
        with patch.object(research.shutil, "which", return_value="/bin/codex"), patch.object(self.service, "run_process", side_effect=run):
            result = research.codex_json(self.service, self.folder, "batch", "original task", [], ["1"], "content")
        self.assertEqual(len(calls), 2)
        self.assertEqual(result[0]["id"], "1")
        self.assertEqual((self.folder / "batch-response.json").read_text(), truncated)
        self.assertTrue((self.folder / "batch-retry-1-response.json").is_file())
        self.assertTrue((self.folder / "batch-retry-1-prompt.md").is_file())
        for args, _ in calls:
            self.assertEqual(args[args.index("--output-schema") + 1], str(self.folder / "batch-schema.json"))
        self.assertIn("本地校验", calls[1][1]["input_text"])

    def test_both_invalid_responses_fail_without_auto_repair_or_extra_retries(self):
        self.folder.mkdir(parents=True)
        count = 0
        def run(args, **kwargs):
            nonlocal count
            count += 1
            Path(args[args.index("-o") + 1]).write_text('{"comments":[', encoding="utf-8")
            schema = json.loads(Path(args[args.index("--output-schema") + 1]).read_text())
            self.assertEqual(schema["required"], ["comments"])
        with patch.object(research.shutil, "which", return_value="/bin/codex"), patch.object(self.service, "run_process", side_effect=run):
            with self.assertRaisesRegex(research.ResearchError, "两次结果均未通过"):
                research.codex_json(self.service, self.folder, "comments", "original task", [], ["1"], "interaction")
        self.assertEqual(count, 2)
        self.assertEqual((self.folder / "comments-response.json").read_text(), '{"comments":[')
        self.assertEqual((self.folder / "comments-retry-1-response.json").read_text(), '{"comments":[')

    def test_cli_process_failure_is_not_retried(self):
        self.folder.mkdir(parents=True)
        with patch.object(research.shutil, "which", return_value="/bin/codex"), patch.object(self.service, "run_process", side_effect=RuntimeError("not authenticated")) as run:
            with self.assertRaisesRegex(RuntimeError, "not authenticated"):
                research.codex_json(self.service, self.folder, "batch", "original task", [], ["1"], "content")
        self.assertEqual(run.call_count, 1)

    def test_cancel_after_invalid_response_prevents_retry(self):
        self.folder.mkdir(parents=True)
        def run(args, **kwargs):
            Path(args[args.index("-o") + 1]).write_text("invalid", encoding="utf-8")
            self.service.cancelled = True
        with patch.object(research.shutil, "which", return_value="/bin/codex"), patch.object(self.service, "run_process", side_effect=run) as execute:
            with self.assertRaisesRegex(research.ResearchError, "已停止分析"):
                research.codex_json(self.service, self.folder, "batch", "original task", [], ["1"], "content")
        self.assertEqual(execute.call_count, 1)


if __name__ == "__main__":
    unittest.main()
