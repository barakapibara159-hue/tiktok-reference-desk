"""Queue/API integration tests: no network media fetch or real AI invocation."""
import copy
from concurrent.futures import ThreadPoolExecutor
import importlib.util
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch
import urllib.error
import urllib.request


SPEC = importlib.util.spec_from_file_location("research_service_bridge", Path(__file__).resolve().parents[1] / "bridge" / "server.py")
bridge = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(bridge)
TOKEN = "r" * 64
ORIGIN = "chrome-extension://" + "a" * 32


def item(iid="7678882894642810133", author="example"):
    return {"id": iid, "kind": "photo", "url": f"https://www.tiktok.com/@{author}/photo/{iid}",
            "author": {"id": "12345", "uniqueId": author, "nickname": "示例", "region": "MX", "regionSource": "user.region"},
            "description": "从本地素材库还原此描述", "images": ["https://p16.tiktokcdn.com/image.jpg?signature=private"],
            "stats": {"views": 1000}, "createTime": 1700000000}


def request(ids=None, scope="account", mode="content", author="example"):
    return {"itemIds": [item()["id"]] if ids is None else ids, "scope": scope, "mode": mode,
            "author": {"id": "12345", "uniqueId": author}, "prompt": "简洁说明方向和结构",
            "coverage": {"complete": False, "expected": 32, "reason": "当前公开列表"},
            "audience": {"users": [{"id": "u1", "handle": "follower", "region": "MX", "regionSource": "user.region"}], "comments": []}}


class TempServiceCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.lib = bridge.Library(self.root / "library")
        self.addCleanup(self.lib.db.close)
        self.service = bridge.Service(self.lib, TOKEN, start_worker=False, downloads_root=self.root / "Downloads")
        self.lib.save_items([item()])

    def stored(self, iid):
        return next(j for j in self.lib.jobs() if j["id"] == iid)


class ResearchQueueIntegrationTests(TempServiceCase):
    def test_reference_ids_resolve_library_items_not_caller_injected_items(self):
        body = request()
        body["items"] = [item(author="injected")]
        body["items"][0]["description"] = "不应接受这份额外输入"
        response = self.service.enqueue_research(body)
        self.assertEqual(len(response), 1)
        job = self.stored(response[0]["id"])
        self.assertEqual(job["type"], "research")
        self.assertEqual(job["status"], "queued")
        self.assertEqual(job["items"][0]["description"], "从本地素材库还原此描述")
        self.assertEqual(job["items"][0]["author"]["uniqueId"], "example")
        self.assertEqual(job["coverage"]["collected"], 1)
        self.assertFalse(job["coverage"]["complete"])
        self.assertEqual(job["audience"]["users"][0]["region"], "MX")
        self.assertTrue(self.service.wake.is_set())

    def test_cross_creator_or_missing_reference_rejected_without_partial_job(self):
        self.lib.save_items([item("777777", "other")])
        for body in (request(["777777"]), request(["missing"]), request([item()["id"], "777777"])):
            with self.subTest(body=body), self.assertRaises(bridge.UserError):
                self.service.enqueue_research(body)
        self.assertEqual(self.lib.jobs(), [])

    def test_input_id_limits_and_item_scope_validated(self):
        for ids in ([item()["id"]] * 3001, [12345], ["../../escape"], "not-list"):
            with self.subTest(ids=str(ids)[:60]), self.assertRaises(bridge.UserError):
                self.service.enqueue_research(request(ids))
        with self.assertRaises(bridge.UserError):
            self.service.enqueue_research(request([], scope="item", mode="interaction"))
        response = self.service.enqueue_research(request([], mode="interaction"))
        self.assertEqual(self.stored(response[0]["id"])["items"], [])

    def test_concurrent_duplicates_share_one_parent_job(self):
        barrier = threading.Barrier(8)
        def enqueue(_):
            barrier.wait(timeout=5)
            return self.service.enqueue_research(copy.deepcopy(request()))[0]["id"]
        with ThreadPoolExecutor(max_workers=8) as pool:
            ids = list(pool.map(enqueue, range(8)))
        self.assertEqual(len(set(ids)), 1)
        self.assertEqual(len(self.lib.jobs()), 1)

    def test_different_modes_and_different_items_are_not_wrongly_deduplicated(self):
        self.lib.save_items([item("777777")])
        jobs = [self.service.enqueue_research(request())[0],
                self.service.enqueue_research(request(mode="interaction"))[0],
                self.service.enqueue_research(request(scope="item"))[0],
                self.service.enqueue_research(request(["777777"], scope="item"))[0]]
        self.assertEqual(len(set(j["id"] for j in jobs)), 4)

    def test_repeated_reference_ids_keep_single_item_identity_and_deduplicate(self):
        iid = item()["id"]
        first = self.service.enqueue_research(request([iid, iid], scope="item"))[0]
        second = self.service.enqueue_research(request([iid], scope="item"))[0]
        self.assertEqual(first["itemId"], iid)
        self.assertEqual(first["id"], second["id"])
        self.assertEqual(len(self.stored(first["id"])["items"]), 1)

    def test_public_job_omits_bulk_private_input_but_retains_report_and_counts(self):
        response = self.service.enqueue_research(request())[0]
        job = self.stored(response["id"])
        job["item"] = item()
        job["result"] = {"analysisCompleted": False, "downloaded": 1, "reportPath": "/local/jobs/research.md", "reportPreview": "未完成"}
        public = self.service.public_job(job)
        for field in ("item", "items", "audience", "author", "prompt"):
            self.assertNotIn(field, public)
        self.assertEqual(public["authorHandle"], "example")
        self.assertEqual(public["result"]["downloaded"], 1)
        serialized = json.dumps(public)
        self.assertNotIn("signature=private", serialized)
        self.assertNotIn("follower", serialized)
        self.assertNotIn("简洁说明", serialized)

    def test_queued_cancel_is_skipped_and_can_start_new_job(self):
        first = self.service.enqueue_research(request())[0]
        cancelled = self.service.cancel_research(first["id"])
        self.assertEqual(cancelled["status"], "error")
        self.assertIn("已停止", cancelled["message"])
        self.assertTrue(self.service.is_research_cancelled(first["id"]))
        self.assertIsNone(self.lib.next_job())
        with patch.object(self.service, "execute") as execute, patch.object(self.service.wake, "wait", side_effect=lambda *_: self.service.stop.set()):
            self.service.run_queue()
        execute.assert_not_called()
        self.service.stop.clear()
        second = self.service.enqueue_research(request())[0]
        self.assertNotEqual(first["id"], second["id"])
        self.assertFalse(self.service.is_research_cancelled(second["id"]))

    def test_running_cancel_is_cooperative_and_unknown_ids_rejected(self):
        first = self.service.enqueue_research(request())[0]
        job = self.stored(first["id"])
        job["status"] = "running"
        self.lib.put_job(job)
        self.service.cancel_research(first["id"])
        self.assertTrue(self.service.is_research_cancelled(first["id"]))
        with self.assertRaises(bridge.UserError):
            self.service.cancel_research("missing")
        # Actual research executor must observe the hook before any download.
        with patch.object(self.service, "download") as download, self.assertRaisesRegex(bridge.research.ResearchError, "已停止"):
            self.service.execute(job)
        download.assert_not_called()

    def test_research_execution_delegates_to_module_under_library_job_directory(self):
        job = self.stored(self.service.enqueue_research(request())[0]["id"])
        output = {"path": str(self.lib.root / "jobs" / job["id"] / "research.md"), "analysisCompleted": True}
        with patch.object(bridge.research, "execute_research", return_value=output) as execute:
            self.assertEqual(self.service.execute(job), output)
        execute.assert_called_once_with(self.service, job, self.lib.root / "jobs" / job["id"])
        self.assertTrue((self.lib.root / "jobs" / job["id"]).is_dir())

    def test_model_failure_retains_evidence_and_false_result_through_queue(self):
        iid = self.service.enqueue_research(request())[0]["id"]
        def fail(service, job, folder):
            report = folder / "research.md"
            report.write_text("已下载原始素材；AI 未完成。", encoding="utf-8")
            job["result"] = {"path": str(report), "analysisCompleted": False, "downloaded": 1, "reviewed": 0}
            job["path"] = str(report)
            service.library.put_job(job)
            service.stop.set()
            raise bridge.research.ResearchError("Codex 失败 " + TOKEN)
        with patch.object(bridge.research, "execute_research", side_effect=fail):
            self.service.run_queue()
        job = self.stored(iid)
        self.assertEqual(job["status"], "error")
        self.assertFalse(job["result"]["analysisCompleted"])
        self.assertEqual(job["result"]["downloaded"], 1)
        self.assertTrue(Path(job["result"]["path"]).is_file())
        self.assertNotIn(TOKEN, job["message"])
        self.assertIn("[已隐藏密钥]", job["message"])

    def test_completed_result_returns_through_normal_queue(self):
        iid = self.service.enqueue_research(request())[0]["id"]
        def finish(service, job, folder):
            service.stop.set()
            return {"path": str(folder / "research.md"), "analysisCompleted": True, "reviewed": 1, "message": "内容分析已生成"}
        with patch.object(bridge.research, "execute_research", side_effect=finish):
            self.service.run_queue()
        job = self.stored(iid)
        self.assertEqual(job["status"], "done")
        self.assertTrue(job["result"]["analysisCompleted"])
        self.assertEqual(job["message"], "内容分析已生成")


class ResearchHTTPIntegrationTests(TempServiceCase):
    def setUp(self):
        super().setUp()
        self.http = bridge.make_server(self.service, port=0)
        self.thread = threading.Thread(target=self.http.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self.http.server_close)
        self.addCleanup(self.http.shutdown)
        self.url = f"http://127.0.0.1:{self.http.server_address[1]}"

    def call(self, path, body=None, token=TOKEN):
        headers = {"Origin": ORIGIN, "Authorization": "Bearer " + token, "Content-Type": "application/json"}
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.url + path, data=data, headers=headers, method="POST" if body is not None else "GET")
        try:
            with urllib.request.urlopen(req, timeout=5) as response:
                return response.status, json.load(response)
        except urllib.error.HTTPError as exc:
            return exc.code, json.load(exc)

    def test_research_routes_require_auth_and_return_public_only_jobs(self):
        status, _ = self.call("/research/jobs", request(), token="wrong")
        self.assertEqual(status, 401)
        self.assertEqual(self.lib.jobs(), [])
        status, result = self.call("/research/jobs", request())
        self.assertEqual(status, 200)
        iid = result["jobs"][0]["id"]
        self.assertNotIn("items", result["jobs"][0])
        self.assertNotIn("audience", result["jobs"][0])
        status, jobs = self.call("/jobs")
        self.assertEqual(status, 200)
        self.assertEqual(jobs["jobs"][0]["id"], iid)
        self.assertNotIn("prompt", jobs["jobs"][0])
        status, cancelled = self.call("/research/cancel", {"jobId": iid})
        self.assertEqual(status, 200)
        self.assertEqual(cancelled["job"]["status"], "error")

    def test_missing_item_route_returns_actionable_400(self):
        status, result = self.call("/research/jobs", request(["not-captured"]))
        self.assertEqual(status, 400)
        self.assertIn("尚未完成素材准备", result["error"])
        self.assertEqual(self.lib.jobs(), [])


if __name__ == "__main__":
    unittest.main()
