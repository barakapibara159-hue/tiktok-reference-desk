import importlib.util
import io
import json
from pathlib import Path
import socket
import tempfile
import unittest
from unittest.mock import MagicMock, patch

ROOT = Path(__file__).resolve().parents[1]


def load(name):
    spec = importlib.util.spec_from_file_location("canzhao_test_" + name, ROOT / "bridge" / (name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


bridge = load("server")
tiktok = bridge.tiktok
ID = "7678882894642810133"
URL = f"https://www.tiktok.com/@example/video/{ID}"


def page(struct=None, status=0):
    detail = {"statusCode": status}
    if struct is not None:
        detail["itemInfo"] = {"itemStruct": struct}
    data = {"__DEFAULT_SCOPE__": {"webapp.video-detail": detail}}
    return f'<html><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">{json.dumps(data)}</script></html>'


def struct(**extra):
    return {"id": ID, "author": {"uniqueId": "Example"}, **extra}


def response(status=200, body=b"", cookies=(), location=None):
    reply = MagicMock(status=status)
    reply.headers.get_all.return_value = list(cookies)
    reply.getheader.side_effect = lambda key, default=None: location if key == "Location" else default
    reply.read.side_effect = io.BytesIO(body).read
    connection = MagicMock()
    connection.getresponse.return_value = reply
    return connection


class ParseTests(unittest.TestCase):
    def test_detail_requires_the_requested_work_and_author(self):
        self.assertEqual(tiktok.parse_detail(page(struct()), ID, "example")["id"], ID)
        for html, wanted, handle in ((page(struct()), "7678882894642810134", "example"), (page(struct()), ID, "someone.else"), ("<html></html>", ID, "example"), (None, ID, "example")):
            with self.assertRaises(tiktok.DetailError):
                tiktok.parse_detail(html, wanted, handle)

    def test_missing_work_reports_the_status_tiktok_gave(self):
        for status, text in ((10216, "私密"), (10222, "私密账号"), (10204, "不可用"), (99999, "状态码 99999")):
            with self.assertRaises(tiktok.DetailError) as raised:
                tiktok.parse_detail(page(status=status), ID, "example")
            self.assertIn(text, str(raised.exception))

    def test_video_urls_prefer_best_non_dash_rendition_then_generic_addresses(self):
        video = {"bitrateInfo": [
            {"QualityType": 20, "PlayAddr": {"UrlList": ["https://v16-webapp-prime.tiktok.com/low.mp4"]}},
            {"QualityType": 2, "Format": "DASH", "PlayAddr": {"UrlList": ["https://v16-webapp-prime.tiktok.com/dash.m4s"]}},
            {"QualityType": True, "PlayAddr": {"UrlList": ["https://v16-webapp-prime.tiktok.com/bool.mp4"]}},
            {"QualityType": 10, "PlayAddr": {"UrlList": ["https://v16-webapp-prime.tiktok.com/best.mp4", "https://www.tiktok.com/aweme/v1/play/?video_id=x", "http://insecure.example/x"]}}],
            "playAddr": "https://v16-webapp-prime.tiktok.com/generic.mp4", "downloadAddr": ""}
        self.assertEqual(tiktok.video_urls(struct(video=video)), ["https://v16-webapp-prime.tiktok.com/best.mp4", "https://www.tiktok.com/aweme/v1/play/?video_id=x", "https://v16-webapp-prime.tiktok.com/generic.mp4"])
        self.assertEqual(tiktok.video_urls(struct()), [])
        many = {"playAddr": [f"https://v16-webapp-prime.tiktok.com/{n}.mp4" for n in range(30)]}
        self.assertEqual(len(tiktok.video_urls(struct(video=many))), tiktok.MAX_CANDIDATES)

    def test_image_urls_need_every_original_slide_in_order(self):
        slides = [{"imageURL": {"urlList": [f"https://p16.tiktokcdn.com/{n}.jpg", "https://p16.tiktokcdn.com/alt.jpg"]}} for n in range(3)]
        self.assertEqual(tiktok.image_urls(struct(imagePost={"images": slides})), [f"https://p16.tiktokcdn.com/{n}.jpg" for n in range(3)])
        self.assertEqual(tiktok.image_urls(struct(imagePost={"images": slides + [{"cover": "https://p16.tiktokcdn.com/cover.jpg"}]})), [])
        self.assertEqual(tiktok.image_urls(struct(imagePost={"images": []})), [])
        self.assertEqual(tiktok.image_urls(struct()), [])


class SessionTests(unittest.TestCase):
    def test_public_page_session_keeps_its_cookies_and_follows_only_the_same_work(self):
        redirect = response(302, cookies=["ttwid=first; Path=/; HttpOnly"], location=f"/@example/photo/{ID}")
        final = response(200, page(struct()).encode(), cookies=["tt_chain_token=chain==; Domain=.tiktok.com; HttpOnly", "bad name=x"])
        with patch.object(bridge, "media_connection", side_effect=[redirect, final]) as connect:
            detail, cookie = bridge.fetch_detail(URL.replace("/video/", "/photo/"))
        self.assertEqual(detail["id"], ID)
        self.assertEqual(cookie, "ttwid=first; tt_chain_token=chain==")
        self.assertEqual([call.args[0] for call in connect.call_args_list], ["www.tiktok.com", "www.tiktok.com"])
        first, second = redirect.request.call_args, final.request.call_args
        self.assertEqual(first.args, ("GET", f"/@example/video/{ID}"))
        self.assertNotIn("Cookie", first.kwargs["headers"])
        self.assertEqual(second.args, ("GET", f"/@example/photo/{ID}"))
        self.assertEqual(second.kwargs["headers"]["Cookie"], "ttwid=first")

    def test_public_page_rejects_foreign_redirects_errors_and_oversized_pages(self):
        cases = (
            [response(302, location="https://evil.test/@example/video/" + ID)],
            [response(302, location="/login?redirect_url=x")],
            [response(302, location="/@example/video/7678882894642810134")],
            [response(403)],
            [response(200, page(status=10216).encode())],
            [response(200, b"x" * (bridge.MAX_PAGE + 1))],
            [response(302, location=f"/@example/video/{ID}") for _ in range(4)],
        )
        for connections in cases:
            with self.subTest(n=len(connections), status=connections[0].getresponse.return_value.status), patch.object(bridge, "media_connection", side_effect=connections), self.assertRaises(bridge.UserError):
                bridge.fetch_detail(URL)
            for connection in connections:
                connection.close.assert_called_once()

    def test_session_cookie_goes_only_to_tiktok_hosts(self):
        payload = b"\x00\x00\x00\x20ftypisom" + b"0" * 64
        redirect = response(302, location="https://v16m-default.tiktokcdn-us.com/media.mp4")
        final = response(200, payload)
        with tempfile.TemporaryDirectory() as folder, patch.object(bridge, "media_connection", side_effect=[redirect, final]):
            path = bridge.download_cdn("https://v16-webapp-prime.tiktok.com/video/tos/a.mp4", Path(folder) / "video.mp4", "video", cookie="tt_chain_token=own")
            self.assertEqual(path.read_bytes(), payload)
        self.assertEqual(redirect.request.call_args.kwargs["headers"]["Cookie"], "tt_chain_token=own")
        self.assertEqual(redirect.request.call_args.kwargs["headers"]["Referer"], "https://www.tiktok.com/")
        self.assertNotIn("Cookie", final.request.call_args.kwargs["headers"])


class NetworkRuleTests(unittest.TestCase):
    def test_web_video_hosts_in_every_region_are_allowed_and_lookalikes_are_not(self):
        for host in ("v16-webapp-prime.tiktok.com", "v19-webapp-prime.us.tiktok.com", "v16-webapp.tiktok.com", "v45.tiktokcdn-eu.com"):
            self.assertTrue(bridge.media_url(f"https://{host}/video/tos/a.mp4"))
        for url in ("https://www.tiktok.com/@example/video/1", "https://m.tiktok.com/a.mp4", "https://v16-webapp-prime.tiktok.com.evil.test/a.mp4", "https://evil-v16.tiktok.com.cn/a.mp4", "https://v16x.attacker.us.tiktok.com/a.mp4"):
            with self.subTest(url=url), self.assertRaises(bridge.UserError):
                bridge.media_url(url)

    def test_local_proxy_placeholder_addresses_resolve_but_private_ones_do_not(self):
        answer = lambda *ips: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, 443)) for ip in ips]
        with patch.object(socket, "getaddrinfo", return_value=answer("198.18.0.12")):
            self.assertEqual(bridge.public_addresses("v16-webapp-prime.tiktok.com"), ["198.18.0.12"])
        for ips in (("198.18.0.12", "10.0.0.2"), ("100.64.0.1",), ("192.168.1.3",)):
            with patch.object(socket, "getaddrinfo", return_value=answer(*ips)), self.assertRaises(bridge.UserError):
                bridge.public_addresses("v16-webapp-prime.tiktok.com")

    def test_network_tools_inherit_proxy_settings_but_not_other_secrets(self):
        service = bridge.Service(MagicMock(), "a" * 64, start_worker=False)
        env = {"HTTPS_PROXY": "http://127.0.0.1:7890", "all_proxy": "socks5://127.0.0.1:7891", "OPENAI_API_KEY": "secret", "PATH": "/usr/bin"}
        with tempfile.TemporaryDirectory() as folder, patch.dict(bridge.os.environ, env, clear=True), patch.object(bridge.subprocess, "run", return_value=MagicMock(returncode=0)) as run:
            service.run_process(["/test/yt-dlp"], cwd=folder)
        self.assertEqual(run.call_args.kwargs["env"], {key: value for key, value in env.items() if key != "OPENAI_API_KEY"})


if __name__ == "__main__":
    unittest.main(verbosity=2)
