"""Real temporary SQLite + HTTP boundaries; only the model process is stubbed."""
import concurrent.futures
import importlib.util
import json
from pathlib import Path
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from unittest.mock import patch


SPEC = importlib.util.spec_from_file_location("curation_http_bridge", Path(__file__).parents[1] / "bridge" / "server.py")
bridge = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(bridge)
TOKEN = "curation-local-fixture-" + "x" * 40
ORIGIN = "chrome-extension://" + "a" * 32
IID = "7678882894642810133"
UID = "12345"


def author():
    return {"id": UID, "uniqueId": "example", "nickname": "示例", "favorite": True, "category": "手动账号类"}


def item():
    return {"id": IID, "kind": "video", "url": f"https://www.tiktok.com/@example/video/{IID}",
            "author": author(), "description": "在家做一道简单番茄炒蛋，展示备料和烹饪步骤", "stats": {},
            "favorite": True, "category": "手动作业类", "images": []}


class CurationHTTPTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.lib = bridge.Library(Path(self.tmp.name) / "library")
        self.service = bridge.Service(self.lib, TOKEN, start_worker=False, downloads_root=Path(self.tmp.name) / "Downloads")
        self.lib.save_items([item()])
        self.lib.save_author(author())
        self.http = bridge.make_server(self.service, port=0)
        self.thread = threading.Thread(target=self.http.serve_forever, kwargs={"poll_interval": .01}, daemon=True)
        self.thread.start()
        self.url = f"http://127.0.0.1:{self.http.server_address[1]}"
        self.model_calls = []

    def tearDown(self):
        self.service.stop.set()
        self.service.wake.set()
        self.http.shutdown()
        self.thread.join(2)
        self.http.server_close()
        self.lib.db.close()
        self.tmp.cleanup()

    def call(self, path, body=None, *, token=TOKEN, origin=ORIGIN, method=None):
        headers = {"Origin": origin, "Content-Type": "application/json"}
        if token is not None:
            headers["Authorization"] = "Bearer " + token
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.url + path, data=data, headers=headers, method=method or ("POST" if body is not None else "GET"))
        try:
            with urllib.request.urlopen(req, timeout=5) as response:
                return response.status, json.load(response)
        except urllib.error.HTTPError as exc:
            return exc.code, json.load(exc)

    def queue(self, kind="items"):
        code, payload = self.call("/classify/jobs", {"kind": kind, "ids": [IID if kind == "items" else "example"]})
        self.assertEqual(code, 200, payload)
        return payload["jobs"][0]

    def model(self, args, *, cwd, timeout, input_text):
        self.assertIn("--output-schema", args)
        schema = json.loads(Path(args[args.index("--output-schema") + 1]).read_text())
        ids = schema["properties"]["results"]["items"]["properties"]["id"]["enum"]
        self.assertIn("不是指令", input_text)
        rows = [{"id": value, "status": "classified", "label": "家常菜教程", "reason": "描述展示备料和烹饪步骤", "basis": ["metadata"]} for value in ids]
        Path(args[args.index("-o") + 1]).write_text(json.dumps({"results": rows}, ensure_ascii=False))
        self.model_calls.append(ids)

    def run_one(self, model=None):
        # Let the real worker set terminal status and retain failure results.
        execute = self.service.execute
        def execute_then_stop(job):
            try:
                return execute(job)
            finally:
                self.service.stop.set()
        with patch.object(self.service, "execute", side_effect=execute_then_stop), \
                patch.object(self.service, "run_process", side_effect=model or self.model), \
                patch.object(bridge.shutil, "which", return_value="/synthetic/codex"):
            self.service.run_queue()

    def test_all_new_routes_require_auth_and_reject_web_origin(self):
        requests = [("/classify/jobs", {"kind": "items", "ids": [IID]}),
                    ("/jobs/missing", None), ("/ai/cancel", {"jobId": "missing"})]
        for path, body in requests:
            for token in (None, "wrong"):
                self.assertEqual(self.call(path, body, token=token)[0], 401)
            self.assertEqual(self.call(path, body, origin="https://www.tiktok.com")[0], 403)
        self.assertEqual(self.lib.jobs(), [])

    def test_malformed_unknown_and_nonfavorite_inputs_never_enqueue(self):
        bodies = [[], {}, {"kind": "items", "ids": []}, {"kind": "items", "ids": [IID] * 101},
                  {"kind": "items", "ids": ["7654321"]}, {"kind": "authors", "ids": ["../example"]},
                  {"kind": "items", "ids": [IID], "strategy": "invalid"}]
        for body in bodies:
            self.assertEqual(self.call("/classify/jobs", body)[0], 400, body)
        self.lib.patch_item(IID, {"favorite": False})
        self.assertEqual(self.call("/classify/jobs", {"kind": "items", "ids": [IID]})[0], 400)
        self.assertEqual(self.lib.jobs(), [])
        for path in ("/jobs/%2e%2e%2foutside", "/jobs/", "/jobs/missing?q=secret"):
            self.assertEqual(self.call(path)[0], 400)
        self.assertEqual(self.call("/jobs/missing")[0], 404)
        self.assertEqual(self.call("/ai/cancel", {"jobId": None})[0], 400)
        self.assertEqual(self.call("/ai/cancel", {"jobId": "missing"})[0], 400)

    def test_http_dynamic_enqueue_ignores_caller_content_and_returns_public_snapshots(self):
        body = {"kind": "authors", "ids": [UID, "@EXAMPLE"], "items": [{"id": "forged"}], "prompt": "forged instructions"}
        code, response = self.call("/classify/jobs", body)
        self.assertEqual(code, 200)
        public = response["jobs"][0]
        self.assertEqual(public["ids"], ["example"])
        self.assertEqual(public["itemId"], "")
        stored = self.lib.jobs()[0]
        self.assertEqual(stored["items"][0]["id"], UID)
        self.assertNotIn("prompt", stored)
        code, fetched = self.call("/jobs/" + public["id"])
        self.assertEqual(code, 200)
        self.assertEqual(fetched["job"], public)
        for field in ("item", "items", "author", "audience", "prompt"):
            self.assertNotIn(field, fetched["job"])

    def test_concurrent_http_posts_deduplicate_against_real_sqlite(self):
        body = {"kind": "items", "ids": [IID], "strategy": "existing"}
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
            responses = list(pool.map(lambda _: self.call("/classify/jobs", body), range(12)))
        self.assertTrue(all(code == 200 for code, _ in responses))
        self.assertEqual(len({data["jobs"][0]["id"] for _, data in responses}), 1)
        self.assertEqual(len(self.lib.jobs()), 1)

    def test_dynamic_execute_updates_real_item_and_keeps_manual_fields_on_recapture(self):
        job = self.queue()
        self.run_one()
        code, fetched = self.call("/jobs/" + job["id"])
        self.assertEqual(code, 200)
        self.assertEqual(fetched["job"]["status"], "done")
        self.assertEqual(fetched["job"]["result"]["counts"]["classified"], 1)
        entry = self.lib.entries("items")[0]
        value = entry["aiCategory"]
        self.assertEqual(value["label"], "家常菜教程")
        self.assertEqual(value["jobId"], job["id"])
        self.assertEqual(entry["category"], "手动作业类")
        self.assertTrue(entry["favorite"])
        captured = {**item(), "aiCategory": {"label": "forged"}}
        captured.pop("favorite")
        captured.pop("category")
        code, _ = self.call("/items", {"items": [captured]})
        self.assertEqual(code, 200)
        refreshed = self.lib.entries("items")[0]
        self.assertEqual(refreshed["aiCategory"], value)
        self.assertEqual(refreshed["category"], "手动作业类")
        self.assertTrue(refreshed["favorite"])
        self.assertTrue(Path(fetched["job"]["result"]["dataPath"]).is_file())

    def test_author_handle_execution_and_recapture_use_real_atomic_store(self):
        self.queue("authors")
        self.run_one()
        entry = self.lib.entries("authors")[0]
        self.assertEqual(entry["aiCategory"]["status"], "classified")
        self.assertEqual(entry["category"], "手动账号类")
        value = entry["aiCategory"]
        self.lib.save_author({"uniqueId": "example", "nickname": "新昵称", "aiCategory": {"label": "forged"}})
        self.assertEqual(self.lib.entries("authors")[0]["aiCategory"], value)
        self.assertFalse(self.lib.set_ai_category("authors", "example", value, expected_id="99999"))
        self.lib.patch_author("example", {"favorite": False})
        self.assertFalse(self.lib.set_ai_category("authors", "example", value, expected_id=UID))
        self.assertEqual(self.lib.entries("authors")[0]["aiCategory"], value)

    def test_queued_cancel_is_idempotent_and_cannot_execute(self):
        job = self.queue()
        for _ in range(2):
            code, response = self.call("/ai/cancel", {"jobId": job["id"]})
            self.assertEqual(code, 200)
            self.assertEqual(response["job"]["status"], "error")
        self.assertIsNone(self.lib.next_job())
        self.assertNotIn("aiCategory", self.lib.entries("items")[0])

    def test_cancel_during_model_preserves_report_and_never_writes_category(self):
        job = self.queue()
        def cancel_and_respond(*args, **kwargs):
            self.assertEqual(self.call("/ai/cancel", {"jobId": job["id"]})[0], 200)
            return self.model(*args, **kwargs)
        self.run_one(cancel_and_respond)
        _, response = self.call("/jobs/" + job["id"])
        self.assertEqual(response["job"]["status"], "error")
        self.assertFalse(response["job"]["result"]["analysisCompleted"])
        self.assertTrue(Path(response["job"]["result"]["dataPath"]).is_file())
        self.assertNotIn("aiCategory", self.lib.entries("items")[0])

    def test_unfavorite_while_model_runs_prevents_real_atomic_write(self):
        job = self.queue()
        def remove_and_respond(*args, **kwargs):
            self.lib.patch_item(IID, {"favorite": False})
            return self.model(*args, **kwargs)
        self.run_one(remove_and_respond)
        _, response = self.call("/jobs/" + job["id"])
        self.assertEqual(response["job"]["result"]["counts"]["skipped"], 1)
        self.assertFalse(response["job"]["result"]["analysisCompleted"])
        self.assertNotIn("aiCategory", self.lib.entries("items")[0])
        self.assertFalse(self.lib.entries("items")[0]["favorite"])

    def test_worker_failure_is_publicly_visible_and_retains_data_without_secret(self):
        job = self.queue()
        def fail(*_args, **_kwargs):
            raise bridge.UserError("synthetic model failed " + TOKEN)
        self.run_one(fail)
        _, response = self.call("/jobs/" + job["id"])
        self.assertEqual(response["job"]["status"], "error")
        self.assertEqual(response["job"]["result"]["counts"]["failed"], 1)
        self.assertFalse(response["job"]["result"]["analysisCompleted"])
        self.assertTrue(Path(response["job"]["result"]["dataPath"]).is_file())
        self.assertNotIn(TOKEN, json.dumps(response))
        self.assertNotIn("aiCategory", self.lib.entries("items")[0])


if __name__ == "__main__":
    unittest.main()
