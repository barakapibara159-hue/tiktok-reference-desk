import copy
import importlib.util
import io
import json
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import unittest
from unittest.mock import patch, MagicMock
import urllib.error
import urllib.request

SPEC = importlib.util.spec_from_file_location("canzhao_bridge", Path(__file__).resolve().parents[1] / "bridge" / "server.py")
bridge = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(bridge)
TOKEN = "a" * 64
ORIGIN = "chrome-extension://" + "a" * 32


def fixture(iid="7678882894642810133", kind="video"):
    return {"id": iid, "kind": kind, "url": f"https://www.tiktok.com/@example/{kind}/{iid}", "author": {"id": "12345", "uniqueId": "example", "nickname": "示例", "region": None, "regionSource": None}, "description": "测试标题", "stats": {"views": 5000, "likes": 20, "comments": None, "shares": 0}, "duration": 4, "createTime": 1700000000, "source": "page-json", "images": []}


class TempCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.lib = bridge.Library(self.root / "library")
        self.addCleanup(self.lib.db.close)


class ValidationTests(unittest.TestCase):
    def test_optional_category_validation_trims_and_preserves_explicit_empty(self):
        self.assertNotIn("category", bridge.clean_item(fixture()))
        self.assertNotIn("category", bridge.clean_author(fixture()["author"]))
        self.assertEqual(bridge.clean_item({**fixture(), "category": "  角色剧情  "})["category"], "角色剧情")
        self.assertEqual(bridge.clean_author({**fixture()["author"], "category": "  动漫  "})["category"], "动漫")
        self.assertEqual(bridge.clean_patch({"category": "  \n "}), {"category": ""})
        self.assertEqual(bridge.clean_patch({"category": "分类" * 40})["category"], "分类" * 40)
        for invalid in (None, False, 12, [], {}, "长" * 81, "bad\x00category"):
            with self.subTest(invalid=invalid):
                for clean in (lambda: bridge.clean_patch({"category": invalid}),
                              lambda: bridge.clean_item({**fixture(), "category": invalid}),
                              lambda: bridge.clean_author({**fixture()["author"], "category": invalid})):
                    with self.assertRaises(bridge.UserError):
                        clean()

    def test_canonical_url(self):
        url, iid, kind = bridge.canonical_url("https://m.tiktok.com/@example/video/123456?foo=bar")
        self.assertEqual(url, "https://www.tiktok.com/@example/video/123456")
        self.assertEqual((iid, kind), ("123456", "video"))

    def test_reject_bad_source_urls(self):
        values = ["http://www.tiktok.com/@x/video/123456", "file:///etc/passwd", "https://www.tiktok.com.evil.test/@x/video/123456", "https://127.0.0.1/@x/video/123456", "https://user@www.tiktok.com/@x/video/123456", "https://www.tiktok.com:4430/@x/video/123456", "https://www.tiktok.com/@x/../video/123456", "https://vm.tiktok.com/abc", "https://www.tiktok.com/@x/video/123456%2f..", "https://www.tiktok.com/@x/video/123456\nHeader: x"]
        for value in values:
            with self.subTest(value=value), self.assertRaises(bridge.UserError):
                bridge.canonical_url(value)

    def test_id_mismatch_and_path_rejected(self):
        for iid in ("../../etc/passwd", "other", "/tmp/test", "x/y"):
            item = fixture()
            item["id"] = iid
            with self.assertRaises(bridge.UserError):
                bridge.clean_item(item)

    def test_unknown_is_not_zero_and_no_region_inference(self):
        item = fixture()
        item["stats"] = {"views": None, "likes": -1, "comments": "1k", "shares": 0, "saves": float("nan")}
        cleaned = bridge.clean_item(item)
        self.assertEqual(cleaned["stats"], {"views": None, "likes": None, "comments": None, "shares": 0, "saves": None})
        self.assertIsNone(cleaned["author"]["region"])
        self.assertIsNone(cleaned["author"]["regionSource"])

    def test_image_url_allowlist(self):
        self.assertEqual(bridge.media_url("https://p16.tiktokcdn-us.com/a.jpg?x=abc"), "https://p16.tiktokcdn-us.com/a.jpg?x=abc")
        for value in ("https://tiktokcdn.com.evil.test/a.jpg", "http://p16.tiktokcdn.com/a.jpg", "https://127.0.0.1/a.jpg", "https://u:p@p16.tiktokcdn.com/a.jpg", "https://p16.tiktokcdn.com:8080/a.jpg"):
            with self.subTest(value=value), self.assertRaises(bridge.UserError):
                bridge.media_url(value)

    def test_actual_tiktok_video_cdn_hosts_are_allowed_without_opening_all_tiktok(self):
        for host in ("v16-webapp-prime.us.tiktok.com", "v19-webapp-prime.us.tiktok.com"):
            value = "https://" + host + "/media.mp4?signature=example"
            self.assertEqual(bridge.media_url(value), value)
        for host in ("www.tiktok.com", "login.tiktok.com", "v16-webapp-prime.us.tiktok.com.evil.test", "evil.v16-webapp-prime.us.tiktok.com", "v16-webapp-prime.us-tiktok.com"):
            with self.subTest(host=host), self.assertRaises(bridge.UserError):
                bridge.media_url("https://" + host + "/media.mp4")
        self.assertEqual(bridge.media_url("https://www.tiktok.com/aweme/v1/play/?video_id=source-id"), "https://www.tiktok.com/aweme/v1/play/?video_id=source-id")
        for path in ("/", "/login", "/aweme/v1/play/../secret", "/aweme/v1/play/%2e%2e/secret", "/aweme/v1/play"):
            with self.subTest(path=path), self.assertRaises(bridge.UserError):
                bridge.media_url("https://www.tiktok.com" + path)

    def test_download_candidates_are_bounded_and_survive_cleaning(self):
        item = fixture()
        item["downloadUrls"] = [f"https://v16.tiktokv.com/{n}.mp4" for n in range(20)]
        cleaned = bridge.clean_item(item)
        self.assertEqual(cleaned["downloadUrls"], item["downloadUrls"][:8])
        item["downloadUrls"] = [item["downloadUrls"][0], item["downloadUrls"][0], None, {}]
        self.assertEqual(bridge.clean_item(item)["downloadUrls"], [item["downloadUrls"][0]])

    def test_proxy_accepts_only_configured_http_literal_loopback_without_credentials(self):
        for url, expected in (("http://127.0.0.1:10808", ("127.0.0.1", 10808)), ("http://[::1]:8080", ("::1", 8080))):
            with patch.object(bridge.urllib.request, "getproxies", return_value={"https": url}):
                self.assertEqual(bridge.local_https_proxy(), expected)
        invalid = ("", "http://localhost:10808", "http://10.0.0.1:10808", "http://proxy.example:8080", "https://127.0.0.1:10808", "socks5://127.0.0.1:10808", "http://u:p@127.0.0.1:10808", "http://127.0.0.1:10808/path", "http://127.0.0.1:10808?x=y", "http://127.0.0.1:99999")
        for url in invalid:
            with self.subTest(url=url), patch.object(bridge.urllib.request, "getproxies", return_value={"https": url}):
                self.assertIsNone(bridge.local_https_proxy())

    def test_configured_local_proxy_tunnels_cdn_with_verified_tls_and_without_local_dns(self):
        context = bridge.ssl.create_default_context()
        self.assertTrue(context.check_hostname)
        self.assertEqual(context.verify_mode, bridge.ssl.CERT_REQUIRED)
        with patch.object(bridge, "local_https_proxy", return_value=("127.0.0.1", 10808)), patch.object(bridge.ssl, "create_default_context", return_value=context), patch.object(bridge.http.client, "HTTPSConnection") as connection, patch.object(bridge, "public_addresses") as resolve:
            result = bridge.media_connection("v16-webapp-prime.us.tiktok.com")
        connection.assert_called_once_with("127.0.0.1", 10808, timeout=30, context=context)
        result.set_tunnel.assert_called_once_with("v16-webapp-prime.us.tiktok.com", 443)
        resolve.assert_not_called()

    def test_dns_rebinding_private_and_mixed_dns_rejected(self):
        for ips in (["127.0.0.1"], ["::1"], ["169.254.169.254"], ["10.0.0.2"], ["8.8.8.8", "192.168.1.3"]):
            answers = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, 443)) for ip in ips]
            with patch.object(socket, "getaddrinfo", return_value=answers), self.assertRaises(bridge.UserError):
                bridge.public_addresses("p16.tiktokcdn.com")


class PersistenceTests(TempCase):
    def test_item_category_roundtrip_clear_recapture_and_favorite_changes(self):
        item = fixture()
        saved = self.lib.save_items([{**item, "category": "  角色剧情  "}])[0]
        self.assertEqual(saved["category"], "角色剧情")
        self.assertFalse(saved["favorite"])
        changed = self.lib.patch_item(item["id"], {"category": "画面参考"})[0]
        self.assertEqual(changed["category"], "画面参考")
        self.assertFalse(changed["favorite"])
        for favorite in (True, False, True):
            changed = self.lib.patch_item(item["id"], {"favorite": favorite})[0]
            self.assertEqual(changed["category"], "画面参考")
        self.assertEqual(self.lib.save_items([item])[0]["category"], "画面参考")
        other = bridge.Library(self.lib.root)
        self.addCleanup(other.db.close)
        self.assertEqual(other.entries("items")[0]["category"], "画面参考")
        self.assertEqual(other.patch_item(item["id"], {"category": ""})[0]["category"], "")
        self.assertEqual(self.lib.save_items([item])[0]["category"], "")
        self.lib.patch_item(item["id"], {"category": "临时"})
        self.assertEqual(self.lib.save_items([{**item, "category": ""}])[0]["category"], "")

    def test_author_category_survives_id_upgrade_recapture_and_unfavorite(self):
        self.lib.save_author({"uniqueId": "example", "favorite": True, "category": "  动漫  ", "avatar": "https://cdn.example/avatar.jpg"})
        upgraded = self.lib.save_author(fixture()["author"])[0]
        self.assertEqual(upgraded["id"], "12345")
        self.assertEqual(upgraded["category"], "动漫")
        self.assertEqual(upgraded["avatar"], "https://cdn.example/avatar.jpg")
        changed = self.lib.patch_author("example", {"category": "对标账号"})[0]
        self.assertTrue(changed["favorite"])
        self.assertEqual(changed["category"], "对标账号")
        for favorite in (False, True, False):
            changed = self.lib.patch_author("12345", {"favorite": favorite})[0]
            self.assertEqual(changed["category"], "对标账号")
        refreshed = self.lib.save_author({"uniqueId": "example", "nickname": "updated"})[0]
        self.assertFalse(refreshed["favorite"])
        self.assertEqual(refreshed["category"], "对标账号")
        other = bridge.Library(self.lib.root)
        self.addCleanup(other.db.close)
        self.assertEqual(other.entries("authors")[0]["category"], "对标账号")
        self.assertEqual(other.patch_author("example", {"category": ""})[0]["category"], "")
        self.assertEqual(self.lib.save_author(fixture()["author"])[0]["category"], "")
        self.lib.patch_author("example", {"category": "临时"})
        self.assertEqual(self.lib.save_author({**fixture()["author"], "category": ""})[0]["category"], "")

    def test_category_choices_include_all_local_records_and_deduplicate(self):
        self.lib.save_items([{**fixture(), "category": "  动漫  ", "favorite": False},
                             {**fixture("123456"), "category": "教程", "favorite": False},
                             {**fixture("123457"), "category": ""}])
        self.lib.save_author({"uniqueId": "example", "category": "动漫", "favorite": False})
        self.assertEqual(set(self.lib.categories()), {"动漫", "教程"})
        self.lib.patch_item("123456", {"category": ""})
        self.assertEqual(self.lib.categories(), ["动漫"])

    def test_invalid_category_patch_is_atomic_for_items_and_authors(self):
        item = fixture()
        self.lib.save_items([{**item, "category": "保留", "favorite": True}])
        self.lib.save_author({**item["author"], "category": "保留", "favorite": True})
        before_items, before_authors = self.lib.entries("items"), self.lib.entries("authors")
        for invalid in (None, False, 1, [], {}, "长" * 81):
            with self.subTest(invalid=invalid):
                with self.assertRaises(bridge.UserError):
                    self.lib.patch_item(item["id"], {"favorite": False, "category": invalid})
                with self.assertRaises(bridge.UserError):
                    self.lib.patch_author(item["author"]["id"], {"favorite": False, "category": invalid})
        self.assertEqual(self.lib.entries("items"), before_items)
        self.assertEqual(self.lib.entries("authors"), before_authors)
        for invalid_patch in (None, [], {}, {"region": "FR"}):
            with self.assertRaises(bridge.UserError):
                self.lib.patch_author("example", invalid_patch)

    def test_sqlite_roundtrip_preserves_curation_and_unknown_updates(self):
        original = fixture()
        self.lib.save_items([original])
        self.lib.patch_item(original["id"], {"favorite": True, "note": "重要参考", "tags": ["AI", "AI", "相机"]})
        refreshed = fixture()
        refreshed["stats"]["views"] = None
        refreshed["duration"] = None
        result = self.lib.save_items([refreshed])[0]
        self.assertEqual((result["favorite"], result["note"], result["tags"]), (True, "重要参考", ["AI", "相机"]))
        self.assertEqual(result["stats"]["views"], 5000)
        self.assertEqual(result["duration"], 4)
        other = bridge.Library(self.lib.root)
        self.addCleanup(other.db.close)
        self.assertEqual(other.entries("items"), self.lib.entries("items"))

    def test_batch_validation_is_atomic(self):
        bad = fixture("123456")
        bad["url"] = "https://evil.test/a"
        with self.assertRaises(bridge.UserError):
            self.lib.save_items([fixture(), bad])
        self.assertEqual(self.lib.entries("items"), [])

    def test_authors_can_favorite_and_unfavorite(self):
        author = fixture()["author"]
        self.assertTrue(self.lib.save_author(author)[0]["favorite"])
        author["favorite"] = False
        self.assertFalse(self.lib.save_author(author)[0]["favorite"])

    def test_author_metadata_refresh_does_not_resurrect_tombstone(self):
        author = fixture()["author"]
        self.lib.save_author(author)
        self.lib.patch_author(author["uniqueId"], {"favorite": False})
        refreshed = self.lib.save_author({"id": author["uniqueId"], "uniqueId": author["uniqueId"], "nickname": "updated"})
        self.assertEqual(len(refreshed), 1)
        self.assertEqual(refreshed[0]["id"], author["id"])
        self.assertEqual(refreshed[0]["nickname"], "updated")
        self.assertFalse(refreshed[0]["favorite"])
        other = bridge.Library(self.lib.root)
        self.addCleanup(other.db.close)
        self.assertFalse(other.entries("authors")[0]["favorite"])
        self.assertTrue(other.patch_author(author["id"], {"favorite": True})[0]["favorite"])

    def test_author_stable_id_upgrade_keeps_one_record_and_false_state(self):
        self.lib.save_author({"uniqueId": "example", "favorite": False})
        result = self.lib.save_author(fixture()["author"])
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]["id"], "12345")
        self.assertFalse(result[0]["favorite"])

    def test_missing_item_favorite_defaults_to_false_only_for_new_entries(self):
        item = fixture()
        self.assertFalse(self.lib.save_items([item])[0]["favorite"])
        self.lib.patch_item(item["id"], {"favorite": True})
        self.assertTrue(self.lib.save_items([item])[0]["favorite"])
        self.lib.patch_item(item["id"], {"favorite": False})
        self.assertFalse(self.lib.save_items([item])[0]["favorite"])

    def test_no_paths_outside_library(self):
        for value in ("../../etc/passwd", "/etc/passwd", "media/../../escape"):
            with self.assertRaises(bridge.UserError):
                self.lib.resolve(value)
        (self.lib.root / "escape").symlink_to(self.root)
        with self.assertRaises(bridge.UserError):
            self.lib.resolve("escape/external.txt")


class APITests(TempCase):
    def setUp(self):
        super().setUp()
        self.service = bridge.Service(self.lib, TOKEN, start_worker=False, downloads_root=self.root / "Downloads")
        self.server = bridge.make_server(self.service, port=0)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.port = self.server.server_address[1]
        self.base = f"http://127.0.0.1:{self.port}"
        self.addCleanup(self.close_server)

    def close_server(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)

    def request(self, path, method="GET", body=None, headers=None):
        request_headers = {"Authorization": "Bearer " + TOKEN, "Origin": ORIGIN}
        if headers:
            request_headers.update(headers)
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            request_headers["Content-Type"] = "application/json"
        request = urllib.request.Request(self.base + path, data=data, method=method, headers=request_headers)
        try:
            response = urllib.request.urlopen(request, timeout=3)
        except urllib.error.HTTPError as exc:
            response = exc
        with response:
            raw = response.read()
            return response.status, json.loads(raw) if raw else None, dict(response.headers)

    def test_health_auth_tools_no_token_leak(self):
        status, data, headers = self.request("/health")
        self.assertEqual(status, 200)
        self.assertEqual(set(data["tools"]), {"ffmpeg", "ytDlp", "codex"})
        self.assertNotIn(TOKEN, json.dumps(data))
        self.assertEqual(headers["Access-Control-Allow-Origin"], ORIGIN)
        self.assertEqual(self.request("/health", headers={"Authorization": "Bearer bad"})[0], 401)

    def test_origin_host_and_null_origin_rejected(self):
        for origin in ("https://www.tiktok.com", "https://evil.test", "null", "chrome-extension://abc", "http://localhost:9876"):
            self.assertEqual(self.request("/health", headers={"Origin": origin})[0], 403)
        self.assertEqual(self.request("/health", headers={"Host": "evil.test"})[0], 403)
        self.assertEqual(self.request("/health", headers={"Host": "127.0.0.1:1"})[0], 403)

    def test_preflight_allows_only_extension_origin(self):
        status, _, headers = self.request("/jobs", method="OPTIONS", headers={"Authorization": ""})
        self.assertEqual(status, 204)
        self.assertEqual(headers["Access-Control-Allow-Headers"], "Authorization, Content-Type")
        self.assertEqual(self.request("/jobs", method="OPTIONS", headers={"Origin": "https://evil.test"})[0], 403)

    def test_real_save_patch_export(self):
        self.assertEqual(self.request("/items", "POST", {"items": [fixture()]})[0], 200)
        status, data, _ = self.request("/items/" + fixture()["id"], "PATCH", {"favorite": True, "tags": ["手工"], "note": "留存"})
        self.assertEqual(status, 200)
        self.assertTrue(data["items"][0]["favorite"])
        self.assertEqual(self.request("/export")[1]["items"][0]["note"], "留存")

    def test_author_patch_route_updates_only_favorite_and_rejects_invalid_state(self):
        author = fixture()["author"]
        self.request("/authors", "POST", {"author": author})
        status, data, _ = self.request("/authors/" + author["uniqueId"], "PATCH", {"favorite": False, "region": "FR"})
        self.assertEqual(status, 200)
        self.assertFalse(data["authors"][0]["favorite"])
        self.assertIsNone(data["authors"][0]["region"])
        self.assertEqual(self.request("/authors/" + author["id"], "PATCH", {"favorite": "false"})[0], 400)
        self.assertEqual(self.request("/authors/missing", "PATCH", {"favorite": False})[0], 400)

    def test_category_routes_allow_category_only_and_export_all_choices(self):
        item = fixture()
        self.request("/items", "POST", {"items": [item]})
        self.request("/authors", "POST", {"author": item["author"]})
        status, result, _ = self.request("/items/" + item["id"], "PATCH", {"category": "  画面参考  "})
        self.assertEqual(status, 200)
        self.assertEqual(result["items"][0]["category"], "画面参考")
        self.assertFalse(result["items"][0]["favorite"])
        status, result, _ = self.request("/authors/example", "PATCH", {"category": "对标账号"})
        self.assertEqual(status, 200)
        self.assertTrue(result["authors"][0]["favorite"])
        for path in ("/library", "/export"):
            self.assertEqual(set(self.request(path)[1]["categories"]), {"画面参考", "对标账号"})
        self.assertEqual(self.request("/authors/example", "PATCH", {"category": ""})[1]["authors"][0]["category"], "")
        self.assertEqual(self.request("/library")[1]["categories"], ["画面参考"])
        self.assertEqual(self.request("/items/" + item["id"], "PATCH", {"category": None})[0], 400)
        self.assertEqual(self.request("/authors/example", "PATCH", {"category": 123})[0], 400)

    def test_job_capture_never_changes_favorite_notes_or_category(self):
        item = fixture()
        self.request("/jobs", "POST", {"type": "download", "items": [dict(item, favorite=True, category="stale")]})
        self.assertFalse(self.lib.entries("items")[0]["favorite"])
        self.assertNotIn("category", self.lib.entries("items")[0])
        self.lib.patch_item(item["id"], {"favorite": True, "note": "keep", "category": "保留"})
        self.request("/jobs", "POST", {"type": "frame", "items": [dict(item, favorite=False, note="stale", category="stale")]})
        self.assertTrue(self.lib.entries("items")[0]["favorite"])
        self.assertEqual(self.lib.entries("items")[0]["note"], "keep")
        self.assertEqual(self.lib.entries("items")[0]["category"], "保留")
        self.lib.patch_item(item["id"], {"favorite": False})
        self.request("/jobs", "POST", {"type": "download", "items": [dict(item, favorite=True, category="")]})
        self.assertFalse(self.lib.entries("items")[0]["favorite"])
        self.assertEqual(self.lib.entries("items")[0]["category"], "保留")

    def test_api_path_traversal_and_sensitive_assets_blocked(self):
        for path in ("/assets/%2e%2e%2fsecret.jpg", "/assets/%2Fetc%2Fpasswd", "/assets/library.sqlite3", "/assets/jobs/no.json", "/health?token=" + TOKEN):
            self.assertIn(self.request(path)[0], (400, 404))
        (self.lib.root / "media").mkdir()
        (self.lib.root / "media" / "link.jpg").symlink_to(self.root / "outside.jpg")
        self.assertEqual(self.request("/assets/media/link.jpg")[0], 400)

    def test_jobs_invalid_or_duplicate(self):
        self.assertEqual(self.request("/jobs", "POST", {"type": "shell", "items": [fixture()]})[0], 400)
        first = self.request("/jobs", "POST", {"type": "download", "items": [fixture()]})[1]
        second = self.request("/jobs", "POST", {"type": "download", "items": [fixture()]})[1]
        self.assertEqual(first["jobs"][0]["id"], second["jobs"][0]["id"])
        self.assertNotIn("item", first["jobs"][0])
        self.assertEqual(len(self.request("/jobs")[1]["jobs"]), 1)

    def test_invalid_request_body(self):
        self.assertEqual(self.request("/items", "POST", [fixture()])[0], 400)
        self.assertEqual(self.request("/items", "POST", {"items": [fixture()] * 2001})[0], 400)
        self.assertEqual(self.request("/items", "POST", {"items": "bad"})[0], 400)


class DownloadDestinationTests(TempCase):
    def setUp(self):
        super().setUp()
        self.service = bridge.Service(self.lib, TOKEN, start_worker=False, downloads_root=self.root / "Downloads")
        self.item = fixture()
        self.lib.save_items([self.item])
        self.cache = self.lib.resolve(f"media/{self.item['id']}")
        self.cache.mkdir(parents=True)
        self.video = self.cache / "video.mp4"
        self.video.write_bytes(b"\x00\x00\x00\x20ftypisom" + bytes(range(256)) * 256)
        self.destination = (self.root / "Downloads" / "参照" / "example" / self.item["id"]).resolve()

    def test_download_job_delivers_verified_copy_and_preserves_cache_for_preview(self):
        self.service.enqueue({"type": "download", "items": [self.item]})
        job = self.lib.jobs()[0]
        result = self.service.execute(job)
        target = self.destination / "video.mp4"
        self.assertEqual(result["path"], str(self.destination))
        self.assertEqual(result["files"], [str(target)])
        self.assertEqual(result["localFiles"], [str(self.video)])
        self.assertIn("下载/参照", result["message"])
        self.assertEqual(target.read_bytes(), self.video.read_bytes())
        self.assertNotEqual(target.stat().st_ino, self.video.stat().st_ino)
        self.assertEqual(self.lib.entries("items")[0]["localFiles"], [f"media/{self.item['id']}/video.mp4"])
        self.assertFalse(list(self.destination.glob(".partial-*")))

    def test_photos_export_all_and_repeated_export_reuses_unchanged_files(self):
        sources = [self.cache / "image-001.jpg", self.cache / "image-002.webp"]
        for i, path in enumerate(sources):
            path.write_bytes(bytes([i + 1]) * 1024)
        first = self.service.export_download(self.item, sources)
        before = [(Path(p).stat().st_ino, Path(p).stat().st_mtime_ns) for p in first["files"]]
        second = self.service.export_download(self.item, sources)
        self.assertEqual(first["files"], second["files"])
        self.assertEqual(before, [(Path(p).stat().st_ino, Path(p).stat().st_mtime_ns) for p in second["files"]])
        self.assertEqual(len(list(self.destination.iterdir())), 2)
        self.assertEqual([Path(p).read_bytes() for p in first["files"]], [p.read_bytes() for p in sources])

    def test_user_modified_file_is_retained_and_new_copy_is_idempotent(self):
        original = Path(self.service.export_download(self.item, [self.video])["files"][0])
        original.write_bytes(b"user edited content")
        second = self.service.export_download(self.item, [self.video])
        self.assertEqual(original.read_bytes(), b"user edited content")
        self.assertEqual(Path(second["files"][0]).name, "video (2).mp4")
        self.assertEqual(Path(second["files"][0]).read_bytes(), self.video.read_bytes())
        self.assertEqual(second["files"], self.service.export_download(self.item, [self.video])["files"])

    def test_destination_collision_during_copy_never_overwrites_existing_file(self):
        link = bridge.os.link
        attempts = []
        def race(source, target, **kwargs):
            attempts.append(target)
            if len(attempts) == 1:
                target.write_bytes(b"another writer")
                raise FileExistsError()
            return link(source, target, **kwargs)
        with patch.object(bridge.os, "link", side_effect=race):
            result = self.service.export_download(self.item, [self.video])
        self.assertEqual((self.destination / "video.mp4").read_bytes(), b"another writer")
        self.assertEqual(Path(result["files"][0]).name, "video (2).mp4")
        self.assertEqual(Path(result["files"][0]).read_bytes(), self.video.read_bytes())
        self.assertFalse(list(self.destination.glob(".partial-*")))

    def test_verification_failure_leaves_no_delivered_or_partial_file(self):
        digest = self.service.file_digest(self.video)
        with patch.object(self.service, "file_digest", side_effect=[digest, b"invalid"]), self.assertRaises(bridge.UserError):
            self.service.export_download(self.item, [self.video])
        self.assertEqual(list(self.destination.iterdir()), [])
        self.assertTrue(self.video.is_file())

    def test_export_rejects_sources_outside_item_cache_and_symlinks(self):
        outside = self.root / "outside.jpg"
        outside.write_bytes(b"outside")
        link = self.cache / "linked.jpg"
        link.symlink_to(outside)
        wrong = self.lib.resolve("media/123456/other.jpg")
        wrong.parent.mkdir(parents=True)
        wrong.write_bytes(b"different item")
        empty = self.cache / "empty.jpg"
        empty.touch()
        for source in (outside, link, wrong, empty, self.cache / "missing.mp4"):
            with self.subTest(source=source), self.assertRaises(bridge.UserError):
                self.service.export_download(self.item, [source])
        self.assertFalse(self.destination.exists())

    def test_export_validates_id_and_uses_canonical_handle_not_author_path(self):
        invalid = copy.deepcopy(self.item)
        invalid["id"] = "123456"
        with self.assertRaises(bridge.UserError):
            self.service.export_download(invalid, [self.video])
        invalid = copy.deepcopy(self.item)
        invalid["url"] = invalid["url"].replace("@example", "@..")
        with self.assertRaises(bridge.UserError):
            self.service.export_download(invalid, [self.video])
        item = copy.deepcopy(self.item)
        item["author"]["uniqueId"] = "../../outside"
        result = self.service.export_download(item, [self.video])
        self.assertEqual(result["path"], str(self.destination))

    def test_export_rejects_symlink_folder_and_does_not_follow_file_symlink(self):
        external = self.root / "external"
        external.mkdir()
        parent = self.root / "Downloads" / "参照"
        parent.mkdir(parents=True)
        (parent / "example").symlink_to(external, target_is_directory=True)
        with self.assertRaises(bridge.UserError):
            self.service.export_download(self.item, [self.video])
        self.assertEqual(list(external.iterdir()), [])
        (parent / "example").unlink()
        self.destination.mkdir(parents=True)
        outside = external / "user.mp4"
        outside.write_bytes(b"user file")
        (self.destination / "video.mp4").symlink_to(outside)
        result = self.service.export_download(self.item, [self.video])
        self.assertEqual(outside.read_bytes(), b"user file")
        self.assertTrue((self.destination / "video.mp4").is_symlink())
        self.assertEqual(Path(result["files"][0]).name, "video (2).mp4")


class JobsTests(TempCase):
    def wait_jobs(self, lib, count):
        deadline = time.time() + 5
        while time.time() < deadline:
            jobs = lib.jobs()
            if len(jobs) == count and all(j["status"] in ("done", "error") for j in jobs):
                return jobs
            time.sleep(0.02)
        self.fail("jobs did not finish")

    def test_serial_queue_continues_after_failure_and_persists(self):
        service = bridge.Service(self.lib, TOKEN, start_worker=False, downloads_root=self.root / "Downloads")
        service.enqueue({"type": "download", "items": [fixture("123456"), fixture("123457")]})
        order = []
        def execute(job):
            order.append(job["itemId"])
            if job["itemId"] == "123456":
                raise bridge.UserError("预计失败")
            return {"path": "ok", "message": "done"}
        service.execute = execute
        thread = threading.Thread(target=service.run_queue, daemon=True)
        thread.start()
        self.addCleanup(lambda: (service.stop.set(), service.wake.set(), thread.join(timeout=2)))
        jobs = self.wait_jobs(self.lib, 2)
        self.assertEqual(order, ["123456", "123457"])
        self.assertEqual({j["itemId"]: j["status"] for j in jobs}, {"123456": "error", "123457": "done"})

    def test_restart_marks_running_failed_keeps_queued(self):
        service = bridge.Service(self.lib, TOKEN, start_worker=False, downloads_root=self.root / "Downloads")
        service.enqueue({"type": "frame", "items": [fixture("123456"), fixture("123457")]})
        running = self.lib.jobs()[0]
        running["status"] = "running"
        self.lib.put_job(running)
        other = bridge.Library(self.lib.root)
        self.addCleanup(other.db.close)
        self.assertEqual(sorted(j["status"] for j in other.jobs()), ["error", "queued"])
        self.assertIn("中断", next(j for j in other.jobs() if j["status"] == "error")["message"])

    def test_frame_job_saves_real_first_frame_and_gallery_first_slide(self):
        service = bridge.Service(self.lib, TOKEN, start_worker=False, downloads_root=self.root / "Downloads")
        video, photo = fixture(), fixture("7678882894642810134", "photo")
        for item in (video, photo):
            service.enqueue({"type": "frame", "items": [item]})
        jobs = {job["itemId"]: job for job in self.lib.jobs()}
        media = self.lib.resolve(f"media/{video['id']}/video.mp4")
        slide = self.lib.resolve(f"media/{photo['id']}/image-001.jpg")
        for path in (media, slide):
            path.parent.mkdir(parents=True)
            path.write_bytes(b"stub")
        def extract(source, output, second=0):
            output.write_bytes(b"frame")
            return output
        with patch.object(service, "download", side_effect=lambda item: [media if item["kind"] == "video" else slide]), patch.object(service, "extract_frame", side_effect=extract) as frames:
            first = service.execute(jobs[video["id"]])
            second = service.execute(jobs[photo["id"]])
        frames.assert_called_once()
        self.assertEqual((first["scope"], Path(first["path"]).name), ("video-t0", "first-frame.jpg"))
        self.assertEqual((second["scope"], Path(second["path"]).name), ("first-slide", "image-001.jpg"))
        saved = {item["id"]: item["firstFrame"] for item in self.lib.entries("items")}
        self.assertEqual(saved, {video["id"]: f"media/{video['id']}/first-frame.jpg", photo["id"]: f"media/{photo['id']}/image-001.jpg"})

    def test_removed_single_prompt_analysis_job_type_is_rejected(self):
        service = bridge.Service(self.lib, TOKEN, start_worker=False, downloads_root=self.root / "Downloads")
        with self.assertRaises(bridge.UserError):
            service.enqueue({"type": "analysis", "items": [fixture()]})
        self.assertEqual(self.lib.jobs(), [])

    def test_yt_dlp_uses_only_canonical_url_and_secure_options(self):
        service = bridge.Service(self.lib, TOKEN, start_worker=False, downloads_root=self.root / "Downloads")
        item = fixture()
        item["downloadUrl"] = "http://127.0.0.1/secret"
        self.lib.save_items([item])
        calls = []
        def run(args, **kwargs):
            calls.append(args)
            Path(args[args.index("--output") + 1]).write_bytes(b"fake MP4 for command validation")
        with patch.object(bridge, "fetch_detail", side_effect=bridge.UserError("公开页面没有作品数据")) as detail, patch.object(shutil, "which", return_value="/test/yt-dlp"), patch.object(service, "run_process", side_effect=run):
            service.download(item)
        detail.assert_called_once_with(item["url"])
        args = calls[0]
        self.assertEqual(args[-1], item["url"])
        self.assertNotIn(item["downloadUrl"], args)
        self.assertIn("--ignore-config", args)
        self.assertEqual(args[args.index("--format") + 1], "best[protocol=https][ext=mp4]")
        self.assertEqual(args[args.index("--downloader") + 1], "native")
        self.assertNotIn("--cookies-from-browser", args)

    def test_ffmpeg_demuxer_and_protocol_restrictions(self):
        service = bridge.Service(self.lib, TOKEN, start_worker=False, downloads_root=self.root / "Downloads")
        output = self.lib.root / "test.jpg"
        calls = []
        def run(args, **kwargs):
            calls.append(args)
            output.write_bytes(b"jpeg")
        with patch.object(shutil, "which", return_value="/test/ffmpeg"), patch.object(service, "run_process", side_effect=run):
            service.extract_frame(self.lib.root / "input.mp4", output, 0)
        args = calls[0]
        self.assertEqual(args[args.index("-f") + 1], "mov")
        self.assertEqual(args[args.index("-protocol_whitelist") + 1], "file,pipe")
        self.assertEqual(args[args.index("-ss") + 1], "0")

    def test_pinned_direct_video_download_validates_mp4(self):
        payload = b"\x00\x00\x00\x20ftypisom" + b"0" * 500
        response = MagicMock(status=200)
        response.getheader.side_effect = lambda key, default=None: str(len(payload)) if key == "Content-Length" else default
        response.read.side_effect = io.BytesIO(payload).read
        connection = MagicMock()
        connection.getresponse.return_value = response
        destination = self.lib.root / "video.mp4"
        with patch.object(bridge, "local_https_proxy", return_value=None), patch.object(bridge, "public_addresses", return_value=["8.8.8.8"]), patch.object(bridge, "PinnedHTTPSConnection", return_value=connection) as connect:
            output = bridge.download_cdn("https://v16.tiktokv.com/media.mp4", destination, "video")
        self.assertEqual(output.read_bytes(), payload)
        connect.assert_called_once_with("v16.tiktokv.com", "8.8.8.8")
        self.assertFalse(list(self.lib.root.glob(".partial-*")))

    def test_direct_download_rejects_redirect_to_internal_and_fake_mp4(self):
        redirect = MagicMock(status=302)
        redirect.getheader.return_value = "http://127.0.0.1/secret"
        connection = MagicMock()
        connection.getresponse.return_value = redirect
        with patch.object(bridge, "local_https_proxy", return_value=None), patch.object(bridge, "public_addresses", return_value=["8.8.8.8"]), patch.object(bridge, "PinnedHTTPSConnection", return_value=connection), self.assertRaises(bridge.UserError):
            bridge.download_cdn("https://v16.tiktokv.com/media.mp4", self.lib.root / "bad.mp4", "video")
        response = MagicMock(status=200)
        response.getheader.return_value = "0"
        response.read.side_effect = io.BytesIO(b"#EXTM3U\nhttp://127.0.0.1/secret").read
        connection.getresponse.return_value = response
        with patch.object(bridge, "local_https_proxy", return_value=None), patch.object(bridge, "public_addresses", return_value=["8.8.8.8"]), patch.object(bridge, "PinnedHTTPSConnection", return_value=connection), self.assertRaises(bridge.UserError):
            bridge.download_cdn("https://v16.tiktokv.com/media.mp4", self.lib.root / "bad.mp4", "video")
        self.assertFalse((self.lib.root / "bad.mp4").exists())
        self.assertFalse(list(self.lib.root.glob(".partial-*")))

    def test_direct_video_download_precedes_extractor(self):
        service = bridge.Service(self.lib, TOKEN, start_worker=False, downloads_root=self.root / "Downloads")
        item = fixture()
        item["downloadUrl"] = "https://v16.tiktokv.com/media.mp4"
        self.lib.save_items([item])
        def direct(url, destination, kind, cookie=""):
            destination.write_bytes(b"\x00\x00\x00\x20ftypisom")
            return destination
        with patch.object(bridge, "download_cdn", side_effect=direct) as download, patch.object(bridge, "fetch_detail") as detail, patch.object(service, "run_process") as process:
            paths = service.download(item)
        download.assert_called_once()
        self.assertEqual(download.call_args.kwargs, {"cookie": ""})
        detail.assert_not_called()
        process.assert_not_called()
        self.assertTrue(paths[0].is_file())

    def test_cookie_free_aweme_address_is_tried_before_cookie_bound_ones(self):
        service = bridge.Service(self.lib, TOKEN, start_worker=False, downloads_root=self.root / "Downloads")
        item = fixture()
        item["downloadUrl"] = "https://v16-webapp-prime.us.tiktok.com/media.mp4"
        alternate = "https://www.tiktok.com/aweme/v1/play/?video_id=source-id"
        item["downloadUrls"] = [item["downloadUrl"], alternate]
        self.lib.save_items([item])
        calls = []
        def direct(url, destination, kind, cookie=""):
            calls.append(url)
            destination.write_bytes(b"\x00\x00\x00\x20ftypisom")
            return destination
        with patch.object(bridge, "download_cdn", side_effect=direct), patch.object(bridge, "fetch_detail") as detail, patch.object(service, "run_process") as process:
            paths = service.download(item)
        self.assertEqual(calls, [alternate])
        self.assertTrue(paths[0].is_file())
        detail.assert_not_called()
        process.assert_not_called()

    def test_forbidden_page_addresses_fall_back_to_own_public_session_with_its_cookie(self):
        service = bridge.Service(self.lib, TOKEN, start_worker=False, downloads_root=self.root / "Downloads")
        item = fixture()
        item["downloadUrl"] = "https://v16-webapp-prime.us.tiktok.com/browser-signed.mp4"
        item["downloadUrls"] = [item["downloadUrl"]]
        self.lib.save_items([item])
        fresh = "https://v16-webapp-prime.tiktok.com/own-session.mp4"
        struct = {"id": item["id"], "author": {"uniqueId": "example"}, "video": {"bitrateInfo": [
            {"QualityType": 20, "PlayAddr": {"UrlList": ["https://v19-webapp-prime.tiktok.com/lower.mp4"]}},
            {"QualityType": 2, "Format": "dash", "PlayAddr": {"UrlList": ["https://v16-webapp-prime.tiktok.com/dash.m4s"]}},
            {"QualityType": 10, "PlayAddr": {"UrlList": [fresh]}}], "playAddr": "https://v16-webapp-prime.tiktok.com/generic.mp4"}}
        calls = []
        def direct(url, destination, kind, cookie=""):
            calls.append((url, cookie))
            if url != fresh:
                raise bridge.UserError("媒体下载返回 HTTP 403")
            destination.write_bytes(b"\x00\x00\x00\x20ftypisom")
            return destination
        with patch.object(bridge, "download_cdn", side_effect=direct), patch.object(bridge, "fetch_detail", return_value=(struct, "tt_chain_token=own")) as detail, patch.object(service, "run_process") as process:
            paths = service.download(item)
        detail.assert_called_once_with(item["url"])
        self.assertEqual(calls, [(item["downloadUrl"], ""), (fresh, "tt_chain_token=own")])
        self.assertEqual(self.lib.entries("items")[0]["localFiles"], [f"media/{item['id']}/video.mp4"])
        self.assertTrue(paths[0].is_file())
        process.assert_not_called()

    def test_video_failure_names_every_stage_and_missing_optional_tool(self):
        service = bridge.Service(self.lib, TOKEN, start_worker=False, downloads_root=self.root / "Downloads")
        item = fixture()
        item["downloadUrl"] = "https://v16-webapp-prime.us.tiktok.com/browser-signed.mp4"
        self.lib.save_items([item])
        with patch.object(bridge, "download_cdn", side_effect=bridge.UserError("媒体下载返回 HTTP 403")), patch.object(bridge, "fetch_detail", side_effect=TimeoutError("timed out")), patch.object(shutil, "which", return_value=None), self.assertRaises(bridge.UserError) as raised:
            service.download(item)
        message = str(raised.exception)
        for part in ("页面直链：媒体下载返回 HTTP 403", "公开页面：timed out", "yt-dlp：未安装"):
            self.assertIn(part, message)

    def test_gallery_without_usable_addresses_is_read_again_from_the_public_page(self):
        service = bridge.Service(self.lib, TOKEN, start_worker=False, downloads_root=self.root / "Downloads")
        item = fixture(kind="photo")
        item["images"] = ["https://p16.tiktokcdn.com/expired-1.jpg"]
        self.lib.save_items([item])
        fresh = ["https://p16.tiktokcdn.com/fresh-1.jpg", "https://p16.tiktokcdn.com/fresh-2.jpg"]
        struct = {"id": item["id"], "author": {"uniqueId": "example"}, "imagePost": {"images": [{"imageURL": {"urlList": [url]}} for url in fresh]}}
        calls = []
        def direct(url, destination, kind, cookie=""):
            calls.append(url)
            if "expired" in url:
                raise bridge.UserError("媒体下载返回 HTTP 403")
            target = destination.with_suffix(".jpg")
            target.write_bytes(b"\xff\xd8\xff")
            return target
        cleaned = bridge.clean_item(item)
        with patch.object(bridge, "download_cdn", side_effect=direct), patch.object(bridge, "fetch_detail", return_value=(struct, "")):
            paths = service.download(cleaned)
        self.assertEqual(calls, [item["images"][0], *fresh])
        self.assertEqual([p.name for p in paths], ["image-001.jpg", "image-002.jpg"])
        incomplete = {**struct, "imagePost": {"images": [{"imageURL": {"urlList": [fresh[0]]}}, {"cover": "https://p16.tiktokcdn.com/cover.jpg"}]}}
        other = bridge.clean_item({**fixture("7678882894642810134", "photo"), "images": []})
        self.lib.save_items([other])
        with patch.object(bridge, "download_cdn", side_effect=direct), patch.object(bridge, "fetch_detail", return_value=(incomplete, "")), self.assertRaises(bridge.UserError) as raised:
            service.download(other)
        self.assertIn("公开页面没有完整的图集原图", str(raised.exception))

    def test_aweme_redirect_download_revalidates_destination_and_sends_no_cookies(self):
        payload = b"\x00\x00\x00\x20ftypisom" + b"0" * 500
        redirect = MagicMock(status=302)
        redirect.getheader.return_value = "https://v16m-default.tiktokcdn-us.com/media.mp4"
        response = MagicMock(status=200)
        response.getheader.side_effect = lambda key, default=None: str(len(payload)) if key == "Content-Length" else default
        response.read.side_effect = io.BytesIO(payload).read
        first, second = MagicMock(), MagicMock()
        first.getresponse.return_value = redirect
        second.getresponse.return_value = response
        with patch.object(bridge, "media_connection", side_effect=[first, second]) as connect:
            path = bridge.download_cdn("https://www.tiktok.com/aweme/v1/play/?video_id=source-id", self.lib.root / "alternate.mp4", "video")
        self.assertEqual([call.args[0] for call in connect.call_args_list], ["www.tiktok.com", "v16m-default.tiktokcdn-us.com"])
        self.assertEqual(path.read_bytes(), payload)
        for connection in (first, second):
            self.assertNotIn("Cookie", connection.request.call_args.kwargs["headers"])
            self.assertNotIn("Authorization", connection.request.call_args.kwargs["headers"])

    @unittest.skipUnless(shutil.which("ffmpeg"), "ffmpeg is not installed")
    def test_real_mp4_first_frame_extraction(self):
        item = fixture()
        video = self.lib.resolve(f"media/{item['id']}/video.mp4")
        video.parent.mkdir(parents=True)
        result = subprocess.run([shutil.which("ffmpeg"), "-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=red:s=64x64:d=0.2", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(video)], capture_output=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        service = bridge.Service(self.lib, TOKEN, start_worker=False, downloads_root=self.root / "Downloads")
        exported = Path(service.export_download(item, [video])["files"][0])
        self.assertEqual(service.file_digest(exported), service.file_digest(video))
        target = self.lib.root / "actual-first-frame.jpg"
        service.extract_frame(exported, target)
        self.assertTrue(target.read_bytes().startswith(b"\xff\xd8\xff"))
        malicious = self.lib.root / "playlist.mp4"
        malicious.write_text("#EXTM3U\nhttp://127.0.0.1:1/secret\n")
        with self.assertRaises(bridge.UserError):
            service.extract_frame(malicious, self.lib.root / "must-not-exist.jpg")
        self.assertFalse((self.lib.root / "must-not-exist.jpg").exists())


if __name__ == "__main__":
    unittest.main(verbosity=2)
