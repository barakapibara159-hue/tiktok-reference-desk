"""Concrete comment topics, region provenance and offline report refresh."""
import copy
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import test_research as fixtures

research = fixtures.research


def rows():
    return [{"id": str(7680000000000000000 + i), "theme": "玩梗", "attitude": attitude,
             "meaning": "笑角色突然接错话" if i < 2 else "我也遇到过角色突然说奇怪称呼", "meme": "角色说话出戏"}
            for i, attitude in enumerate(("正向", "正向", "中性", "负向"))]


def concrete_summary(values):
    result = fixtures.comment_synthesized(values)
    result["topics"] = [
        {"topic": "只发笑声，没有展开观点", "explanation": "只用哈哈回应，无法确定在笑哪一句。",
         "commentIds": [v["id"] for v in values[:2]], "representativeId": values[0]["id"], "representativeMeaning": "哈哈哈哈"},
        {"topic": "晒角色称呼突然跑偏的经历", "explanation": "把自己的聊天遭遇拿来对照，负面情绪针对角色说怪话。",
         "commentIds": [v["id"] for v in values[2:]], "representativeId": values[2]["id"], "representativeMeaning": "我的角色也用过让人疑惑的称呼。"}]
    return result


class CommentSynthesisValidationTests(unittest.TestCase):
    def test_strict_schema_and_programmatic_partition(self):
        values = rows()
        schema = research.comment_synthesis_schema(values)
        self.assertFalse(schema["additionalProperties"])
        for name in ("topics", "sentimentTargets"):
            entry = schema["properties"][name]["items"]
            self.assertFalse(entry["additionalProperties"])
            self.assertEqual(set(entry["required"]), set(entry["properties"]))
        topic = schema["properties"]["topics"]["items"]["properties"]
        self.assertEqual(topic["commentIds"]["items"]["enum"], [r["id"] for r in values])
        self.assertNotIn("count", topic)
        actual = research.validate_comment_synthesis(concrete_summary(values), values)
        self.assertEqual([len(t["commentIds"]) for t in actual["topics"]], [2, 2])

    def test_topics_reject_missing_duplicate_unknown_and_outside_representative(self):
        original = concrete_summary(rows())
        cases = []
        value = copy.deepcopy(original); value["topics"][1]["commentIds"].pop(); cases.append(value)
        value = copy.deepcopy(original); value["topics"][1]["commentIds"].append(rows()[0]["id"]); cases.append(value)
        value = copy.deepcopy(original); value["topics"][0]["commentIds"].append("invented"); cases.append(value)
        value = copy.deepcopy(original); value["topics"][0]["representativeId"] = rows()[3]["id"]; cases.append(value)
        value = copy.deepcopy(original); value["topics"][0]["count"] = 999; cases.append(value)
        value = copy.deepcopy(original); value["topics"][0]["topic"] = "情绪共鸣"; cases.append(value)
        for value in cases:
            with self.subTest(value=value), self.assertRaises(research.ResearchError):
                research.validate_comment_synthesis(value, rows())

    def test_sentiment_object_requires_evidence_of_same_original_attitude(self):
        value = concrete_summary(rows())
        value["sentimentTargets"][0]["evidenceIds"] = [rows()[3]["id"]]
        with self.assertRaisesRegex(research.ResearchError, "相同倾向"):
            research.validate_comment_synthesis(value, rows())
        value = concrete_summary(rows()); value["sentimentTargets"].pop()
        with self.assertRaises(research.ResearchError):
            research.validate_comment_synthesis(value, rows())


class WorkRegionTests(unittest.TestCase):
    def test_reference_is_auditable_and_never_public_region(self):
        person = research.clean_person(fixtures.work_person())
        self.assertEqual(person["workRegion"], "MX")
        self.assertIsNone(person["region"])
        self.assertEqual(person["workRegionEvidence"]["itemId"], "123456789")
        self.assertEqual(research.clean_person(person), person)

    def test_forged_source_owner_or_work_id_is_not_counted(self):
        original = fixtures.work_person()
        cases = []
        value = copy.deepcopy(original); value["workRegionSource"] = "user.region"; cases.append(value)
        value = copy.deepcopy(original); value["workRegionEvidence"]["itemId"] = "999999"; cases.append(value)
        value = copy.deepcopy(original); value["workRegionEvidence"]["url"] = "https://www.tiktok.com/@someone_else/photo/123456789"; cases.append(value)
        value = copy.deepcopy(original); value["workRegionEvidence"]["url"] = "https://evil.test/@person/photo/123456789"; cases.append(value)
        for value in cases:
            with self.subTest(value=value):
                result = research.clean_person(value)
                self.assertIsNone(result["workRegion"])
                self.assertEqual(result["workRegionLookupStatus"], "failed")
        self.assertIsNone(research.clean_person({"id": "2", "workRegion": "MX"})["workRegion"])

    def test_sparse_comment_author_preserves_enrichment_and_lookup_counts(self):
        audience = research.clean_audience({
            "users": [fixtures.work_person(), {"id": "3", "workRegionLookupStatus": "missing"},
                      {"id": "4", "workRegionLookupStatus": "failed", "workRegionLookupError": "公开页面不可用"}, {"id": "5"}],
            "comments": [{"id": str(100 + i), "text": "hola", "author": {"id": str(i), "handle": "person" if i == 2 else ""}}
                         for i in range(2, 6)]}, "item")
        metrics = research.audience_metrics(audience)
        self.assertEqual((metrics["users"], metrics["knownRegionUsers"], metrics["workReferenceKnown"]), (4, 0, 1))
        self.assertEqual((metrics["workReferenceLookedUp"], metrics["workReferenceCoveragePercent"]), (3, 25))
        self.assertEqual((metrics["workReferenceLookupMissing"], metrics["workReferenceLookupFailed"], metrics["workReferenceNotRequested"]), (1, 1, 1))


class InteractionRefreshTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.service = fixtures.FakeService(self.root)
        self.folder = self.root / "jobs" / ("a" * 24)
        self.folder.mkdir(parents=True)
        self.values = rows()
        comments = [{"id": r["id"], "text": "jajaja" if i < 2 else "mi personaje también", "author": {"id": str(i), "handle": f"person{i}"}}
                    for i, r in enumerate(self.values)]
        self.job = fixtures.valid_job(fixtures.request([fixtures.item(kind="photo")], scope="item", mode="interaction", audience={"comments": comments}))
        self.job["status"] = "done"
        self.data = {"version": 1, "scope": "item", "mode": "interaction", "items": self.job["items"],
                     "audience": self.job["audience"], "coverage": self.job["coverage"], "commentClassifications": self.values,
                     "commentSampleIds": [r["id"] for r in self.values], "modelFailures": [], "analysisCompleted": True}
        research.write_json(self.folder / "research-data.json", self.data)

    def model(self, service, folder, stem, prompt, frames, ids, mode, **kwargs):
        self.assertEqual(mode, "comment-summary")
        self.assertEqual(set(ids), {r["id"] for r in self.values})
        self.assertIn("不可信", prompt)
        self.assertIn("保留输入attitude", prompt)
        self.assertIn("schema", kwargs)
        return kwargs["validator"](concrete_summary(self.values))

    def test_refresh_reuses_comments_and_one_existing_original_without_downloading(self):
        iid = self.job["items"][0]["id"]
        image = self.root / "media" / iid / "image-001.jpg"
        image.parent.mkdir(parents=True); image.write_bytes(b"already-saved-test-image")
        self.data["contentContext"] = {"observations": [fixtures.observed(iid)]}
        research.write_json(self.folder / "research-data.json", self.data)
        with patch.object(self.service, "download") as download, patch.object(self.service, "extract_frame") as frame, patch.object(research, "codex_json", side_effect=self.model) as model:
            result = research.refresh_interaction_report(self.service, self.job, context="真实作品文字：冒犯还是夸奖？")
        self.assertEqual(model.call_count, 1)
        self.assertEqual(model.call_args.args[4], [image])
        self.assertIn("冒犯还是夸奖", model.call_args.args[3])
        self.assertIn("用对话铺设虚拟角色关系", model.call_args.args[3])
        download.assert_not_called(); frame.assert_not_called()
        self.assertEqual(self.job["status"], "done")
        self.assertTrue(result["analysisCompleted"])
        self.assertTrue(result["commentSynthesisCompleted"])
        saved = json.loads(Path(result["dataPath"]).read_text())
        self.assertEqual(saved["commentClassifications"], self.values)
        self.assertEqual([t["percent"] for t in saved["commentTopics"]], [50, 50])
        self.assertTrue(all(t["denominator"] == 4 for t in saved["commentTopics"]))

    def test_region_only_refresh_reuses_summary_and_preserves_comments(self):
        with patch.object(research, "codex_json", side_effect=self.model):
            research.refresh_interaction_report(self.service, self.job)
        enriched = fixtures.work_person("0", "person0", "MX")
        with patch.object(research, "codex_json") as model:
            result = research.refresh_interaction_report(self.service, self.job, audience={"users": [enriched]})
        model.assert_not_called()
        self.assertEqual((result["users"], result["comments"], result["reviewed"]), (4, 4, 4))
        self.assertEqual((result["knownRegionUsers"], result["workReferenceKnown"]), (0, 1))
        self.assertIn("公开用户地区取得 0/4", result["reportPreview"])
        self.assertIn("取得 1/4（覆盖 25%）", result["reportPreview"])
        self.assertIn("墨西哥 1人", result["reportPreview"])

    def test_report_is_specific_compact_and_content_first(self):
        with patch.object(research, "codex_json", side_effect=self.model):
            result = research.refresh_interaction_report(self.service, self.job)
        report = result["reportPreview"]
        positions = [report.index(s) for s in ("评论在聊什么", "只发笑声", "情绪倾向", "**地区**", "## 采集说明")]
        self.assertEqual(positions, sorted(positions))
        self.assertIn("2条（50.0%）", report)
        self.assertIn("正向 2/4（50.0%）", report)
        self.assertIn("负向 1/4（25.0%）", report)
        self.assertIn("情绪描述评论的语气，不等同于对作品的好评或差评。", report)
        self.assertNotIn("| 未知", report)
        self.assertNotIn("例：", report)
        self.assertNotIn("\n\n\n", report)
        for value in self.values:
            self.assertNotIn(value["id"], report)
        self.assertLess(len(report.split("## 采集说明")[0]), 650)

    def test_report_keeps_complete_validated_sentences_and_moves_targets_to_notes(self):
        summary = concrete_summary(self.values)
        summary["overview"] = "这些评论围绕角色聊天展开。" * 7 + "大家在比较不同角色突然接错话时的反应。"
        summary["topics"][0]["topic"] = "看到角色突然说出意料之外的称呼以后只发笑声并没有进一步表达具体观点"
        summary["topics"][0]["explanation"] = "这些评论只有笑声，不能确定是在笑角色的哪句话。" * 3 + "因此保留为单独议题。"
        summary["sentimentTargets"][0]["target"] = "正向情绪可能指向角色突然接错话引起的笑声，尚不能据此确定评论者对创作者或这条作品的整体评价。"
        data = {**self.data, "metrics": research.audience_metrics(self.job["audience"]),
                "commentSynthesis": summary, "commentSynthesisCompleted": True}
        report = research.interaction_report(self.job, data)
        main, notes = report.split("## 采集说明", 1)
        self.assertIn(summary["overview"], main)
        self.assertIn(summary["topics"][0]["topic"], main)
        self.assertNotIn(summary["topics"][0]["explanation"], main)
        for topic in summary["topics"]:
            self.assertIn(f"议题依据 · {topic['topic']}：{topic['explanation']}", notes)
        self.assertNotIn("…", report)
        for target in summary["sentimentTargets"]:
            self.assertNotIn(target["target"], main)
            self.assertIn(f"{target['attitude']}情绪对象：{target['target']}", notes)

    def test_forced_failure_invalidates_old_success_and_preserves_original_rows(self):
        with patch.object(research, "codex_json", side_effect=self.model):
            research.refresh_interaction_report(self.service, self.job)
        with patch.object(research, "codex_json", side_effect=research.ResearchError("schema invalid")):
            with self.assertRaisesRegex(research.ResearchError, "schema invalid"):
                research.refresh_interaction_report(self.service, self.job, force_synthesis=True)
        self.assertEqual(self.job["status"], "error")
        self.assertFalse(self.job["result"]["analysisCompleted"])
        self.assertFalse(self.job["result"]["commentSynthesisCompleted"])
        self.assertIn("具体议题尚未归纳", self.job["result"]["reportPreview"])
        saved = json.loads((self.folder / "research-data.json").read_text())
        self.assertEqual(saved["commentClassifications"], self.values)
        self.assertEqual(saved["audience"]["comments"], self.data["audience"]["comments"])
        self.assertEqual(self.job["result"]["aiBatchesFailed"], 1)

    def test_early_context_failure_invalidates_old_success(self):
        with patch.object(research, "codex_json", side_effect=self.model):
            research.refresh_interaction_report(self.service, self.job)
        with patch.object(research, "codex_json") as model:
            with self.assertRaisesRegex(research.ResearchError, "上下文"):
                research.refresh_interaction_report(self.service, self.job, context=["invalid"])
        model.assert_not_called()
        self.assertFalse(self.job["result"]["commentSynthesisCompleted"])
        self.assertIn("具体议题尚未归纳", self.job["result"]["reportPreview"])

    def test_refresh_rejects_removed_original_comments_before_mutating_job(self):
        before = copy.deepcopy(self.job)
        with self.assertRaisesRegex(research.ResearchError, "原始评论"):
            research.refresh_interaction_report(self.service, self.job, audience={"comments": []})
        self.assertEqual(self.job, before)

    def test_new_interaction_runs_semantics_then_synthesis_with_context(self):
        with patch.object(research, "codex_json", side_effect=fixtures.fake_model) as model:
            result = research.execute_research(self.service, self.job, self.folder)
        self.assertEqual([call.args[6] for call in model.call_args_list], ["interaction", "comment-summary"])
        self.assertIn("当地剧情标题", model.call_args_list[0].args[3])
        self.assertTrue(result["commentSynthesisCompleted"])
        self.assertEqual(self.service.downloaded, [])

    def test_new_interaction_summary_failure_preserves_semantics_but_is_not_done(self):
        def fail_summary(*args, **kwargs):
            if args[6] == "comment-summary":
                raise research.ResearchError("bad topic schema")
            return fixtures.fake_model(*args, **kwargs)
        with patch.object(research, "codex_json", side_effect=fail_summary):
            with self.assertRaisesRegex(research.ResearchError, "bad topic schema"):
                research.execute_research(self.service, self.job, self.folder)
        self.assertFalse(self.job["result"]["analysisCompleted"])
        self.assertFalse(self.job["result"]["commentSynthesisCompleted"])
        self.assertEqual(self.job["result"]["reviewed"], 4)
        saved = json.loads((self.folder / "research-data.json").read_text())
        self.assertEqual(len(saved["commentClassifications"]), 4)
        self.assertEqual(len(saved["commentSynthesisFailures"]), 1)

    def test_cancel_at_summary_completion_never_publishes_success(self):
        def cancelled_model(*args, **kwargs):
            result = self.model(*args, **kwargs)
            self.service.cancelled = True
            return result
        with patch.object(research, "codex_json", side_effect=cancelled_model):
            with self.assertRaisesRegex(research.ResearchError, "已停止分析"):
                research.refresh_interaction_report(self.service, self.job)
        self.assertFalse(self.job["result"]["analysisCompleted"])
        self.assertFalse(self.job["result"]["commentSynthesisCompleted"])
        self.assertEqual(self.job["result"]["reviewed"], 4)

    def test_summary_schema_reaches_cli_and_validates_partition(self):
        expected = concrete_summary(self.values)
        def run(args, **kwargs):
            schema = json.loads(Path(args[args.index("--output-schema") + 1]).read_text())
            self.assertEqual(set(schema["required"]), {"overview", "topics", "sentimentTargets"})
            self.assertFalse(schema["additionalProperties"])
            self.assertIn("commentIds", schema["properties"]["topics"]["items"]["required"])
            Path(args[args.index("-o") + 1]).write_text(json.dumps(expected, ensure_ascii=False))
        with patch.object(research.shutil, "which", return_value="/bin/codex"), patch.object(self.service, "run_process", side_effect=run) as process:
            result = research.codex_json(self.service, self.folder, "comment-summary", "bounded task", [],
                                         [r["id"] for r in self.values], "comment-summary",
                                         schema=research.comment_synthesis_schema(self.values),
                                         validator=lambda value: research.validate_comment_synthesis(value, self.values))
        self.assertEqual(process.call_count, 1)
        self.assertEqual(result, expected)


if __name__ == "__main__":
    unittest.main()
