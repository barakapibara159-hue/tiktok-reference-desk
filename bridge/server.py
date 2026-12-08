#!/usr/bin/env python3
"""参照 local library: Python 3.10+, no Python package dependencies."""
from __future__ import annotations

import argparse
import hashlib
import hmac
import http.client
import ipaddress
import importlib.util
import json
import math
import mimetypes
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import sqlite3
import ssl
import subprocess
import tempfile
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote, urljoin, urlsplit

_research_spec = importlib.util.spec_from_file_location('canzhao_research', Path(__file__).with_name('research.py'))
research = importlib.util.module_from_spec(_research_spec)
_research_spec.loader.exec_module(research)

def load_feature(name):
    spec = importlib.util.spec_from_file_location('canzhao_' + name, Path(__file__).with_name(name + '.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

tiktok = load_feature("tiktok")

MAX_BODY = 4 * 1024 * 1024
MAX_IMAGE = 40 * 1024 * 1024
MAX_VIDEO = 500 * 1024 * 1024
MAX_PAGE = 8 * 1024 * 1024
MAX_ITEMS = 2000
ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,100}$")
ORIGIN_RE = re.compile(r"^chrome-extension://[a-p]{32}$")
CDN_SUFFIXES = ("tiktokcdn.com", "tiktokcdn-us.com", "tiktokcdn-eu.com", "tiktokv.com", "ibytedtos.com", "byteoversea.com", "muscdn.com")
# Web video hosts such as v16-webapp-prime.tiktok.com and v19-webapp-prime.us.tiktok.com.
TIKTOK_VIDEO_CDN_RE = re.compile(r"v[0-9]+[a-z0-9-]*(\.[a-z]{2})?\.tiktok\.com")
# Local proxies in TUN / fake-IP mode answer DNS from this reserved benchmark range.
FAKE_IP_NETWORK = ipaddress.ip_network("198.18.0.0/15")
BROWSER_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
PROXY_ENV = ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy")



def _bridge_version():
    try:
        return json.loads((Path(__file__).resolve().parents[1] / "extension" / "manifest.json").read_text(encoding="utf-8"))["version"]
    except (OSError, ValueError, KeyError):
        return "unknown"


BRIDGE_VERSION = _bridge_version()

class UserError(Exception):
    pass


def now():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def text_value(value, limit=1000):
    return str(value or "")[:limit].replace("\x00", "")


def valid_id(value):
    if not isinstance(value, str) or not ID_RE.fullmatch(value):
        raise UserError("无效的素材 ID")
    return value


def canonical_url(value):
    if not isinstance(value, str):
        raise UserError("需要 TikTok 视频或图集链接")
    try:
        u = urlsplit(value)
        if u.scheme != "https" or u.hostname not in ("www.tiktok.com", "tiktok.com", "m.tiktok.com") or u.username or u.password or u.port not in (None, 443):
            raise ValueError()
        m = re.fullmatch(r"/@([A-Za-z0-9_.]{1,64})/(video|photo)/(\d{5,30})/?", u.path)
        if not m:
            raise ValueError()
    except (ValueError, AttributeError):
        raise UserError("仅支持完整 TikTok 视频/图集链接，请先在浏览器打开短链接")
    return f"https://www.tiktok.com/@{m[1]}/{m[2]}/{m[3]}", m[3], m[2]


def media_url(value):
    if not isinstance(value, str):
        raise UserError("图片链接无效")
    try:
        u = urlsplit(value)
        host = u.hostname or ""
        allowed = (any(host == d or host.endswith("." + d) for d in CDN_SUFFIXES)
                   or bool(TIKTOK_VIDEO_CDN_RE.fullmatch(host))
                   or (host == "www.tiktok.com" and u.path == "/aweme/v1/play/"))
        if u.scheme != "https" or u.username or u.password or u.port not in (None, 443) or not allowed:
            raise ValueError()
        if len(value) > 16000 or "\r" in value or "\n" in value:
            raise ValueError()
    except ValueError:
        raise UserError("只允许 TikTok 的 HTTPS 媒体地址")
    return value


def number(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value < 0:
        return None
    return min(value, 10**15)


def clean_category(value):
    if not isinstance(value, str):
        raise UserError("分类必须是文本")
    value = value.strip()
    if "\x00" in value:
        raise UserError("分类不能包含空字符")
    if len(value) > 80:
        raise UserError("分类不能超过 80 个字符")
    return value


def clean_author(author):
    if not isinstance(author, dict):
        raise UserError("达人信息格式无效")
    uid = text_value(author.get("uniqueId"), 64).lstrip("@")
    aid = text_value(author.get("id") or uid, 100)
    if not aid or not ID_RE.fullmatch(aid.replace(".", "_")):
        raise UserError("达人 ID 无效")
    region = text_value(author.get("region"), 80) or None
    region_source = text_value(author.get("regionSource"), 160) or None
    # Never invent a region or a source. Imported/captured claims retain their labels.
    out = {"id": aid, "uniqueId": uid, "nickname": text_value(author.get("nickname"), 200), "avatar": text_value(author.get("avatar"), 16000), "region": region, "regionSource": region_source, "savedAt": now()}
    if "favorite" in author:
        if not isinstance(author["favorite"], bool):
            raise UserError("收藏状态必须是布尔值")
        out["favorite"] = author["favorite"]
    if "category" in author:
        out["category"] = clean_category(author["category"])
    return out


def clean_patch(patch):
    if not isinstance(patch, dict):
        raise UserError("编辑内容格式无效")
    out = {}
    if "favorite" in patch:
        if not isinstance(patch["favorite"], bool):
            raise UserError("收藏状态必须是布尔值")
        out["favorite"] = patch["favorite"]
    if "tags" in patch:
        if not isinstance(patch["tags"], list):
            raise UserError("标签必须是列表")
        out["tags"] = list(dict.fromkeys(text_value(t, 80).strip() for t in patch["tags"] if isinstance(t, str) and t.strip()))[:30]
    if "note" in patch:
        out["note"] = text_value(patch["note"], 20000)
    if "category" in patch:
        out["category"] = clean_category(patch["category"])
    return out


def clean_item(item):
    if not isinstance(item, dict):
        raise UserError("素材格式无效")
    url, url_id, kind = canonical_url(item.get("url"))
    iid = valid_id(item.get("id"))
    if iid != url_id:
        raise UserError("素材 ID 与链接不一致")
    author = item.get("author") or {"uniqueId": url.split("/@", 1)[1].split("/", 1)[0]}
    stats = item.get("stats") if isinstance(item.get("stats"), dict) else {}
    images = item.get("images") if isinstance(item.get("images"), list) else []
    downloads = item.get("downloadUrls") if isinstance(item.get("downloadUrls"), list) else []
    out = {"id": iid, "kind": "photo" if kind == "photo" else "video", "url": url,
           "description": text_value(item.get("description"), 30000), "author": clean_author(author),
           "createTime": number(item.get("createTime")), "duration": number(item.get("duration")),
           "stats": {k: number(stats.get(k)) for k in ("views", "likes", "comments", "shares", "saves")},
           "cover": text_value(item.get("cover"), 16000), "downloadUrl": text_value(item.get("downloadUrl"), 16000),
           "downloadUrls": list(dict.fromkeys(text_value(v, 16000) for v in downloads[:8] if isinstance(v, str) and v)),
           "images": [media_url(v) for v in images[:100]],
           "source": item.get("source") if item.get("source") in ("page-json", "page-dom") else "page-dom",
           "capturedAt": text_value(item.get("capturedAt"), 100) or now()}
    out.update(clean_patch(item))
    return out


def public_addresses(host):
    addresses = list(dict.fromkeys(info[4][0] for info in socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)))
    # Loopback, private and link-local answers are refused. A fake-IP answer is a
    # local proxy's placeholder; the allowlisted host's TLS certificate is still verified.
    if not addresses or any(not (ipaddress.ip_address(a).is_global or ipaddress.ip_address(a) in FAKE_IP_NETWORK) for a in addresses):
        raise UserError("媒体地址未解析到公网，已拒绝下载")
    return addresses


class PinnedHTTPSConnection(http.client.HTTPSConnection):
    def __init__(self, host, address):
        super().__init__(host, timeout=30, context=ssl.create_default_context())
        self.address = address

    def connect(self):
        raw = socket.create_connection((self.address, 443), self.timeout)
        try:
            self.sock = self._context.wrap_socket(raw, server_hostname=self.host)
        except Exception:
            raw.close()
            raise


def local_https_proxy():
    """Honor an existing local proxy, never arbitrary remote proxy endpoints."""
    try:
        configured = urllib.request.getproxies().get("https", "")
        parsed = urlsplit(configured)
        host = parsed.hostname or ""
        if parsed.scheme != "http" or parsed.username or parsed.password or parsed.path not in ("", "/") or parsed.query or parsed.fragment:
            return None
        # Literal loopback only: resolving "localhost" here could use ambient DNS.
        if not ipaddress.ip_address(host).is_loopback:
            return None
        port = parsed.port or 80
        return host, port
    except (ValueError, OSError, AttributeError):
        return None


def media_connection(host):
    proxy = local_https_proxy()
    if proxy:
        # CONNECT lets the user's configured proxy resolve the already allowlisted
        # CDN host. HTTPSConnection still verifies that host's TLS certificate.
        connection = http.client.HTTPSConnection(*proxy, timeout=30, context=ssl.create_default_context())
        connection.set_tunnel(host, 443)
        return connection
    addresses = public_addresses(host)
    return PinnedHTTPSConnection(host, addresses[0])


def tiktok_host(host):
    return host == "tiktok.com" or host.endswith(".tiktok.com")


def fetch_detail(url):
    """Read one public detail page in a fresh anonymous session.

    Returns (itemStruct, cookie header). TikTok signs the video addresses in a
    page for the tt_chain_token cookie issued with that same response, so the
    cookie has to accompany the media request. Browser cookies are never read.
    """
    url, iid, _ = canonical_url(url)
    handle = url.split("/@", 1)[1].split("/", 1)[0]
    # Photo posts are served at the same /video/ address shape.
    path = f"/@{handle}/video/{iid}"
    jar = {}
    for _ in range(4):
        connection = media_connection("www.tiktok.com")
        try:
            headers = {"User-Agent": BROWSER_UA, "Accept": "text/html,application/xhtml+xml", "Accept-Language": "en-US,en;q=0.9"}
            if jar:
                headers["Cookie"] = "; ".join(f"{name}={value}" for name, value in jar.items())
            connection.request("GET", path, headers=headers)
            response = connection.getresponse()
            for value in response.headers.get_all("Set-Cookie") or []:
                name, _, rest = value.partition("=")
                if re.fullmatch(r"[\w.-]{1,64}", name.strip()):
                    jar[name.strip()] = rest.split(";", 1)[0].strip()
            if response.status in (301, 302, 303, 307, 308):
                target = urlsplit(urljoin("https://www.tiktok.com" + path, response.getheader("Location", "")))
                if target.scheme != "https" or target.hostname != "www.tiktok.com" or not re.fullmatch(rf"/@[\w.-]{{1,64}}/(video|photo)/{iid}/?", target.path):
                    raise UserError("TikTok 把公开页面跳转到了别处（可能需要登录，或作品已不可用）")
                path = target.path
                continue
            if response.status != 200:
                raise UserError(f"TikTok 公开页面返回 HTTP {response.status}")
            body = response.read(MAX_PAGE + 1)
        finally:
            connection.close()
        if len(body) > MAX_PAGE:
            raise UserError("TikTok 公开页面内容过大")
        try:
            detail = tiktok.parse_detail(body.decode("utf-8", "replace"), iid, handle)
        except tiktok.DetailError as exc:
            raise UserError(str(exc)) from exc
        return detail, "; ".join(f"{name}={value}" for name, value in jar.items())
    raise UserError("TikTok 公开页面重定向次数过多")


def download_cdn(url, destination, kind="image", cookie=""):
    """Validate each CDN redirect; use a local proxy or pin a public direct IP.

    ``cookie`` is the anonymous session from fetch_detail and is only ever sent
    to tiktok.com hosts, never to a redirect on another CDN domain.
    """
    maximum = MAX_IMAGE if kind == "image" else MAX_VIDEO
    temporary = destination.parent / (".partial-" + secrets.token_hex(12))
    started = time.monotonic()
    for _ in range(6):
        media_url(url)
        parsed = urlsplit(url)
        connection = media_connection(parsed.hostname)
        try:
            path = parsed.path or "/"
            if parsed.query:
                path += "?" + parsed.query
            headers = {"User-Agent": BROWSER_UA, "Referer": "https://www.tiktok.com/", "Accept": "image/*" if kind == "image" else "video/mp4,*/*"}
            if cookie and tiktok_host(parsed.hostname):
                headers["Cookie"] = cookie
            connection.request("GET", path, headers=headers)
            response = connection.getresponse()
            if response.status in (301, 302, 303, 307, 308):
                url = urljoin(url, response.getheader("Location", ""))
                continue
            if response.status != 200:
                raise UserError(f"媒体下载返回 HTTP {response.status}；请刷新 TikTok 页面重新采集")
            if int(response.getheader("Content-Length", "0")) > maximum:
                raise UserError(f"文件超过 {maximum // (1024 * 1024)} MB 限制")
            prefix = b""
            size = 0
            with temporary.open("xb") as stream:
                while True:
                    if time.monotonic() - started > 360:
                        raise UserError("媒体下载超过 6 分钟；请重新采集后重试")
                    chunk = response.read(min(65536, maximum + 1 - size))
                    if not chunk:
                        break
                    size += len(chunk)
                    if size > maximum:
                        raise UserError(f"文件超过 {maximum // (1024 * 1024)} MB 限制")
                    if len(prefix) < 64:
                        prefix += chunk[:64 - len(prefix)]
                    stream.write(chunk)
            if kind == "video":
                if len(prefix) < 12 or prefix[4:8] != b"ftyp":
                    raise UserError("返回内容不是 MP4 视频；拒绝播放列表或未知格式")
                ext = ".mp4"
            elif prefix.startswith(b"\xff\xd8\xff"):
                ext = ".jpg"
            elif prefix.startswith(b"\x89PNG\r\n\x1a\n"):
                ext = ".png"
            elif prefix.startswith(b"RIFF") and prefix[8:12] == b"WEBP":
                ext = ".webp"
            else:
                raise UserError("返回内容不是支持的 JPEG/PNG/WebP 图片")
            target = destination.with_suffix(ext)
            # Atomic replacement never follows a pre-existing destination symlink.
            os.replace(temporary, target)
            return target
        finally:
            connection.close()
            temporary.unlink(missing_ok=True)
    raise UserError("媒体重定向次数过多")


class Library:
    def __init__(self, root):
        self.root = Path(root).expanduser().resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self.db = sqlite3.connect(str(self.root / "library.sqlite3"), check_same_thread=False)
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.executescript("CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS authors (id TEXT PRIMARY KEY, data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, data TEXT NOT NULL, created REAL NOT NULL);")
        # Restarted subprocesses are never silently re-run, especially AI calls.
        for job in self.jobs():
            if job["status"] == "running":
                job.update(status="error", message="本地服务重启中断任务。请重新点击执行。", updatedAt=now())
                self.put_job(job)

    def resolve(self, relative):
        p = Path(relative)
        if p.is_absolute() or ".." in p.parts or "\x00" in str(p):
            raise UserError("无效文件路径")
        resolved = (self.root / p).resolve()
        if not resolved.is_relative_to(self.root):
            raise UserError("文件路径超出素材库")
        return resolved

    def entries(self, table):
        if table not in ("items", "authors"):
            raise ValueError(table)
        with self.lock:
            return [json.loads(r[0]) for r in self.db.execute(f"SELECT data FROM {table} ORDER BY rowid DESC")]

    def categories(self):
        # Classifications survive unfavoriting, and all local records supply
        # reusable choices. There is intentionally no separate directory table.
        with self.lock:
            values = {record["category"].strip() for table in ("items", "authors") for record in self.entries(table)
                      if isinstance(record.get("category"), str) and record["category"].strip()}
        return sorted(values, key=lambda value: (value.casefold(), value))

    def save_items(self, raw_items):
        if not isinstance(raw_items, list) or len(raw_items) > MAX_ITEMS:
            raise UserError(f"单次最多保存 {MAX_ITEMS} 条素材")
        items = [clean_item(i) for i in raw_items]
        with self.lock, self.db:
            for item in items:
                old_row = self.db.execute("SELECT data FROM items WHERE id=?", (item["id"],)).fetchone()
                if old_row:
                    old = json.loads(old_row[0])
                    # Capture refreshes must not erase user curation or resolved metadata.
                    for key in ("favorite", "tags", "note", "category", "localFiles", "firstFrame", "analysisPath", "aiCategory", "copywriting"):
                        if key not in item and key in old:
                            item[key] = old[key]
                    for key in ("createTime", "duration"):
                        if item[key] is None:
                            item[key] = old.get(key)
                    item["stats"] = {k: v if v is not None else old.get("stats", {}).get(k) for k, v in item["stats"].items()}
                # Inserting media for a download/analysis is not a favorite.
                # A legacy existing entry without a flag keeps its prior meaning.
                if not old_row and "favorite" not in item:
                    item["favorite"] = False
                item["savedAt"] = now()
                self.db.execute("INSERT INTO items VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data", (item["id"], json.dumps(item, ensure_ascii=False)))
        return self.entries("items")

    def save_author(self, raw_author):
        author = clean_author(raw_author)
        with self.lock, self.db:
            rows = [(key, json.loads(data)) for key, data in self.db.execute("SELECT id,data FROM authors")]
            old_entry = next(((key, old) for key, old in rows if key == author["id"]), None)
            if not old_entry and author["uniqueId"]:
                # Handle-only page captures may later acquire a stable numeric ID.
                old_entry = next(((key, old) for key, old in rows if old.get("uniqueId", "").lower() == author["uniqueId"].lower() and not (key.isdigit() and author["id"].isdigit() and key != author["id"])), None)
            if old_entry:
                old_key, old = old_entry
                if old_key.isdigit() and not author["id"].isdigit():
                    author["id"] = old_key
                for key in ("nickname", "avatar", "region", "regionSource"):
                    if not author.get(key):
                        author[key] = old.get(key)
                if "favorite" not in author:
                    author["favorite"] = old.get("favorite", True)
                if "category" not in author and "category" in old:
                    author["category"] = old["category"]
                if "aiCategory" in old:
                    author["aiCategory"] = old["aiCategory"]
                if old_key != author["id"]:
                    self.db.execute("DELETE FROM authors WHERE id=?", (old_key,))
            else:
                author.setdefault("favorite", True)
            self.db.execute("INSERT INTO authors VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data", (author["id"], json.dumps(author, ensure_ascii=False)))
        return self.entries("authors")

    def patch_author(self, aid, patch):
        if not isinstance(patch, dict):
            raise UserError("编辑内容格式无效")
        patch = clean_patch({key: value for key, value in patch.items() if key in ("favorite", "category")})
        if not patch:
            raise UserError("请提供收藏状态或分类")
        with self.lock, self.db:
            rows = [(key, json.loads(data)) for key, data in self.db.execute("SELECT id,data FROM authors")]
            entry = next(((key, author) for key, author in rows if key == aid), None)
            if not entry:
                entry = next(((key, author) for key, author in rows if author.get("uniqueId", "").lower() == aid.lstrip("@").lower()), None)
            if not entry:
                raise UserError("达人尚未收藏")
            key, author = entry
            author.update(patch)
            self.db.execute("UPDATE authors SET data=? WHERE id=?", (json.dumps(author, ensure_ascii=False), key))
        return self.entries("authors")

    def patch_item(self, iid, patch, internal=False):
        valid_id(iid)
        patch = patch if internal else clean_patch(patch)
        with self.lock, self.db:
            row = self.db.execute("SELECT data FROM items WHERE id=?", (iid,)).fetchone()
            if not row:
                raise UserError("素材尚未入库")
            item = json.loads(row[0])
            item.update(patch)
            self.db.execute("UPDATE items SET data=? WHERE id=?", (json.dumps(item, ensure_ascii=False), iid))
        return self.entries("items")

    def set_ai_category(self, kind, identifier, value, expected_id=None):
        """Only the local classification worker can write this separate field."""
        if kind not in ("items", "authors") or not isinstance(value, dict):
            raise UserError("AI 分类格式无效")
        status = value.get("status")
        label = clean_category(value.get("label"))
        basis = value.get("basis")
        if (status not in ("classified", "insufficient") or (status == "classified" and not label)
                or (status == "insufficient" and label) or not isinstance(basis, list)
                or len(basis) > 3 or any(x not in ("metadata", "visual", "copywriting") for x in basis)
                or not isinstance(value.get("reason"), str) or len(value["reason"]) > 240):
            raise UserError("AI 分类内容无效")
        checked = {"status": status, "label": label, "reason": value["reason"], "basis": list(dict.fromkeys(basis)),
                   "jobId": valid_id(value.get("jobId")), "updatedAt": now()}
        with self.lock, self.db:
            rows = [(key, json.loads(data)) for key, data in self.db.execute(f"SELECT id,data FROM {kind}")]
            found = next(((key, entry) for key, entry in rows if (key == identifier if kind == "items" else
                         entry.get("uniqueId", "").lower() == str(identifier).lstrip("@").lower())), None)
            if not found:
                return False
            key, entry = found
            if entry.get("favorite", True) is not True:
                return False
            if expected_id is not None and str(expected_id) != str(entry.get("id", "")):
                return False
            entry["aiCategory"] = checked
            self.db.execute(f"UPDATE {kind} SET data=? WHERE id=?", (json.dumps(entry, ensure_ascii=False), key))
        return True

    def jobs(self):
        with self.lock:
            return [json.loads(row[0]) for row in self.db.execute("SELECT data FROM jobs ORDER BY created DESC LIMIT 1000")]

    def put_job(self, job):
        with self.lock, self.db:
            self.db.execute("INSERT INTO jobs VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data", (job["id"], json.dumps(job, ensure_ascii=False), job.get("created", time.time())))

    def next_job(self):
        with self.lock:
            for row in self.db.execute("SELECT data FROM jobs ORDER BY created ASC"):
                job = json.loads(row[0])
                if job["status"] == "queued":
                    return job
        return None


class Service:
    def __init__(self, library, token, start_worker=True, downloads_root=None):
        if len(token) < 32:
            raise UserError("连接密钥至少需要 32 个字符")
        self.library = library
        self.token = token
        # A trusted local setting, never accepted from browser request bodies.
        self.downloads_root = Path(downloads_root if downloads_root is not None else Path.home() / "Downloads").expanduser().absolute()
        self.export_lock = threading.Lock()
        self.stop = threading.Event()
        self.wake = threading.Event()
        self.job_lock = threading.Lock()
        self.cancelled_research = set()
        self.worker = None
        if start_worker:
            self.worker = threading.Thread(target=self.run_queue, daemon=True, name="canzhao-jobs")
            self.worker.start()

    def tools(self):
        return {"ffmpeg": bool(shutil.which("ffmpeg")), "ytDlp": bool(shutil.which("yt-dlp")), "codex": bool(shutil.which("codex"))}

    def enqueue(self, body):
        job_type = body.get("type")
        if job_type not in ("download", "frame", "copywriting"):
            raise UserError("不支持的任务类型")
        raw_items = body.get("items")
        if not isinstance(raw_items, list) or not raw_items or len(raw_items) > 100:
            raise UserError("单批任务需要 1–100 条素材")
        items = [clean_item(i) for i in raw_items]
        # A job can refresh metadata, but must never overwrite local curation,
        # even if it received a stale favorite flag from a browser tab.
        self.library.save_items([{k: v for k, v in item.items() if k not in ("favorite", "tags", "note", "category")} for item in items])
        created_jobs = []
        # Atomic duplicate check/enqueue across concurrent HTTP requests.
        with self.job_lock:
            existing = self.library.jobs()
            for item in items:
                duplicate = next((j for j in existing if j["itemId"] == item["id"] and j["type"] == job_type and j["status"] in ("queued", "running")), None)
                if duplicate:
                    created_jobs.append(duplicate)
                    continue
                job = {"id": secrets.token_hex(12), "type": job_type, "status": "queued", "itemId": item["id"], "item": item, "created": time.time(), "createdAt": now(), "message": "等待本地处理"}
                self.library.put_job(job)
                existing.append(job)
                created_jobs.append(job)
        self.wake.set()
        return [self.public_job(j) for j in created_jobs]

    @staticmethod
    def public_job(job):
        return {k: v for k, v in job.items() if k not in ("item", "items", "audience", "author", "prompt")}

    def enqueue_research(self, body):
        ids = body.get('itemIds', [])
        if not isinstance(ids, list) or len(ids) > 3000 or any(not isinstance(i, str) or not ID_RE.fullmatch(i) for i in ids):
            raise UserError('分析作品列表无效，最多 3000 条')
        ids = list(dict.fromkeys(ids))
        known = {item['id']: item for item in self.library.entries('items')}
        if any(i not in known for i in ids):
            raise UserError('部分作品尚未完成素材准备，请重新开始')
        try:
            values = research.validate_research({**body, 'type':'research', 'items':[known[i] for i in dict.fromkeys(ids)]}, clean_item, clean_author)
        except research.ResearchError as exc:
            raise UserError(str(exc)) from exc
        with self.job_lock:
            existing = next((j for j in self.library.jobs() if j['type']=='research' and j['status'] in ('queued','running') and j.get('scope')==values['scope'] and j.get('mode')==values['mode'] and j.get('authorHandle')==values['author']['uniqueId'] and (values['scope']=='account' or j.get('itemId')==ids[0])), None)
            if existing:
                return [self.public_job(existing)]
            job={**values,'id':secrets.token_hex(12),'type':'research','status':'queued','itemId':ids[0] if len(ids)==1 else '', 'authorHandle':values['author']['uniqueId'],'created':time.time(),'createdAt':now(),'message':'等待分析'}
            self.library.put_job(job)
        self.wake.set()
        return [self.public_job(job)]

    def is_research_cancelled(self, job_id):
        return self.stop.is_set() or job_id in self.cancelled_research

    def cancel_research(self, job_id):
        valid_id(job_id)
        with self.job_lock:
            job=next((j for j in self.library.jobs() if j['id']==job_id and j['type'] in ('research', 'classify', 'copywriting')),None)
            if not job:
                raise UserError('分析任务不存在')
            if job['status'] not in ('queued','running'):
                return self.public_job(job)
            self.cancelled_research.add(job_id)
            if job['status']=='queued':
                job.update(status='error',message='已停止分析',updatedAt=now())
                self.library.put_job(job)
            return self.public_job(job)

    def run_queue(self):
        while not self.stop.is_set():
            job = self.library.next_job()
            if not job:
                self.wake.wait(1)
                self.wake.clear()
                continue
            job.update(status="running", message="本地处理中", updatedAt=now())
            self.library.put_job(job)
            try:
                result = self.execute(job)
                job.update(status="done", result=result, path=result.get("path"), message=result.get("message", "处理完成"))
            except Exception as exc:
                message = text_value(str(exc), 1600)
                message = message.replace(self.token, "[已隐藏密钥]")
                job.update(status="error", message=message or "任务失败")
            job["updatedAt"] = now()
            self.library.put_job(job)

    def run_process(self, args, *, cwd, timeout=300, input_text=None):
        # Never invoke a shell. Do not leak bridge secrets or ambient API keys.
        # Proxy settings pass through so yt-dlp and Codex reach the network the way the user does.
        env = {k: v for k, v in os.environ.items() if k in ("HOME", "PATH", "TMPDIR", "LANG", "LC_ALL", "CODEX_HOME", "SSL_CERT_FILE", "SSL_CERT_DIR") + PROXY_ENV}
        try:
            result = subprocess.run(args, cwd=str(cwd), env=env, input=input_text, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout, check=False)
        except subprocess.TimeoutExpired:
            raise UserError("处理超时；已保存的文件和提示包会保留，可重新执行")
        except OSError as exc:
            raise UserError(f"无法运行本地工具：{exc}")
        if result.returncode:
            detail = (result.stderr or result.stdout or "未知工具错误")[-1400:]
            raise UserError(f"{Path(args[0]).name} 执行失败：{detail}")
        return result

    def download(self, item):
        """Fetch a work's original media into the library cache and return the files."""
        folder = self.library.resolve(f"media/{valid_id(item['id'])}")
        folder.mkdir(parents=True, exist_ok=True)
        paths = self.download_photo(item) if item["kind"] == "photo" else [self.download_video(item, folder)]
        self.library.patch_item(item["id"], {"localFiles": [str(p.relative_to(self.library.root)) for p in paths]}, internal=True)
        return paths

    def download_photo(self, item):
        def fetch(urls):
            paths = []
            for i, url in enumerate(urls):
                destination = self.library.resolve(f"media/{item['id']}/image-{i+1:03d}")
                existing = next((p for ext in (".jpg", ".png", ".webp") if (p := destination.with_suffix(ext)).is_file() and p.stat().st_size > 0), None)
                if existing and not existing.resolve().is_relative_to(self.library.root):
                    raise UserError("文件路径超出素材库")
                paths.append(existing or download_cdn(url, destination, "image"))
            return paths

        failure = "页面没有提供图集原图地址"
        if item["images"]:
            try:
                return fetch(item["images"])
            except Exception as exc:
                failure = text_value(str(exc), 300)
        # Signed image addresses expire, and a card may never have carried them:
        # read the complete gallery again from the public page.
        try:
            fresh = [media_url(url) for url in tiktok.image_urls(fetch_detail(item["url"])[0])]
            if not fresh:
                raise UserError("公开页面没有完整的图集原图")
            return fetch(fresh)
        except Exception as exc:
            raise UserError(f"图集下载失败。页面地址：{failure}；重新读取公开页面：{text_value(str(exc), 300)}。请打开该图集确认可以查看后重试")

    def download_video(self, item, folder):
        destination = self.library.resolve(f"media/{item['id']}/video.mp4")
        ready = lambda: destination.is_file() and destination.stat().st_size > 0
        if ready():
            return destination
        failures = []

        def attempt(label, candidates, cookie=""):
            if not candidates:
                return False
            error = ""
            for candidate in candidates:
                try:
                    download_cdn(candidate, destination, "video", cookie=cookie)
                    if ready():
                        return True
                except Exception as exc:
                    error = text_value(str(exc), 300)
            failures.append(f"{label}：{error or '未生成文件'}")
            return False

        # 1. Addresses the browser read are signed for the browser's own session
        #    cookie, which this service never sees. Only the /aweme/v1/play/ form
        #    is served without one, so it goes first.
        supplied = list(dict.fromkeys(v for v in [item.get("downloadUrl")] + item.get("downloadUrls", []) if isinstance(v, str) and v))[:8]
        supplied.sort(key=lambda value: "/aweme/v1/play/" not in value)
        if attempt("页面直链", supplied):
            return destination
        # 2. Open the public page in an anonymous session of our own and download
        #    with the cookie that page was signed for.
        try:
            detail, cookie = fetch_detail(item["url"])
            if attempt("公开页面", tiktok.video_urls(detail), cookie):
                return destination
        except Exception as exc:
            failures.append(f"公开页面：{text_value(str(exc), 300)}")
        # 3. yt-dlp. TikTok direct HTTPS video only: no HLS/DASH, external
        #    downloader, browser cookie extraction, user config or postprocessing.
        tool = shutil.which("yt-dlp")
        if tool:
            url, _, _ = canonical_url(item["url"])
            args = [tool, "--ignore-config", "--no-cache-dir", "--no-playlist", "--no-progress", "--no-warnings", "--socket-timeout", "30", "--retries", "2", "--max-filesize", "500M", "--use-extractors", "TikTok", "--downloader", "native", "--fixup", "never", "--format", "best[protocol=https][ext=mp4]", "--output", str(destination), "--", url]
            try:
                self.run_process(args, cwd=folder, timeout=360)
                if ready():
                    return destination
                failures.append("yt-dlp：未生成视频文件")
            except UserError as exc:
                failures.append(f"yt-dlp：{text_value(str(exc), 300)}")
        else:
            failures.append("yt-dlp：未安装（可选的最后一道备用）")
        raise UserError("视频下载失败。" + "；".join(failures) + "。请确认该视频在 TikTok 页面可以正常播放，且本机网络能访问 TikTok")

    @staticmethod
    def file_digest(path):
        digest = hashlib.sha256()
        with path.open("rb") as source:
            for chunk in iter(lambda: source.read(1024 * 1024), b""):
                digest.update(chunk)
        return digest.digest()

    def export_download(self, item, paths):
        """Deliver cached originals to Downloads; safe to repeat for old jobs."""
        url, iid, _ = canonical_url(item.get("url"))
        if valid_id(item.get("id")) != iid:
            raise UserError("素材 ID 与链接不一致")
        handle = url.split("/@", 1)[1].split("/", 1)[0]
        if handle in (".", ".."):
            raise UserError("达人账号不能作为下载目录")
        cache_folder = self.library.resolve(f"media/{iid}")
        sources = []
        if not isinstance(paths, (list, tuple)) or not paths or len(paths) > 100:
            raise UserError("需要 1–100 个已下载的媒体文件")
        for path in paths:
            path = Path(path).absolute()
            if (path.is_symlink() or not path.is_file() or path.stat().st_size == 0
                    or path.parent.resolve() != cache_folder
                    or path.suffix.lower() not in (".mp4", ".jpg", ".jpeg", ".png", ".webp")):
                raise UserError("只能导出该作品素材库中的原始媒体文件")
            if path not in sources:
                sources.append(path)
        # Keep original cache paths for first-frame extraction and page previews.
        # Publication uses an atomic, no-clobber hard link from a verified copy;
        # a file already in Downloads is never replaced, including user edits.
        delivered = []
        with self.export_lock:
            self.downloads_root.mkdir(parents=True, exist_ok=True)
            root = self.downloads_root.resolve()
            folder = root
            for component in ("参照", handle, iid):
                folder = folder / component
                if folder.is_symlink():
                    raise UserError("下载目录包含符号链接，请选择普通目录")
                folder.mkdir(exist_ok=True)
                if not folder.is_dir() or not folder.resolve().is_relative_to(root):
                    raise UserError("下载目录无效")
            for source in sources:
                size = source.stat().st_size
                digest = self.file_digest(source)
                temporary = None
                try:
                    for index in range(1, 10001):
                        name = source.name if index == 1 else f"{source.stem} ({index}){source.suffix}"
                        destination = folder / name
                        # Existing identical bytes count as complete; partial or
                        # modified copies receive a new name and remain untouched.
                        if destination.is_symlink() or destination.exists():
                            if (not destination.is_symlink() and destination.is_file()
                                    and destination.stat().st_size == size
                                    and self.file_digest(destination) == digest):
                                delivered.append(destination)
                                break
                            continue
                        if temporary is None:
                            with tempfile.NamedTemporaryFile(prefix=".partial-", dir=folder, delete=False) as target:
                                temporary = Path(target.name)
                                copied = hashlib.sha256()
                                with source.open("rb") as media:
                                    for chunk in iter(lambda: media.read(1024 * 1024), b""):
                                        target.write(chunk)
                                        copied.update(chunk)
                                target.flush()
                                os.fsync(target.fileno())
                            if (temporary.stat().st_size != size or copied.digest() != digest
                                    or self.file_digest(temporary) != digest):
                                raise UserError("复制到下载目录时校验失败，请重试")
                        try:
                            os.link(temporary, destination, follow_symlinks=False)
                        except FileExistsError:
                            # Another process created this path while copying.
                            # Check that same name again before choosing a suffix.
                            if (not destination.is_symlink() and destination.is_file()
                                    and destination.stat().st_size == size
                                    and self.file_digest(destination) == digest):
                                delivered.append(destination)
                                break
                            continue
                        delivered.append(destination)
                        break
                    else:
                        raise UserError("下载目录同名文件过多，请整理后重试")
                finally:
                    if temporary is not None:
                        temporary.unlink(missing_ok=True)
        return {"path": str(folder), "files": [str(p) for p in delivered],
                "localFiles": [str(p) for p in sources], "exportedAt": now(),
                "message": f"已下载 {len(delivered)} 个文件到下载/参照"}

    def extract_frame(self, video, output, second=0):
        tool = shutil.which("ffmpeg")
        if not tool:
            raise UserError("未找到 ffmpeg，无法提取视频首帧")
        # Force MOV/MP4 demuxing; no playlist, concat, arbitrary file references,
        # or network protocols can be selected by a downloaded payload.
        args = [tool, "-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-protocol_whitelist", "file,pipe", "-f", "mov", "-ss", str(second), "-i", str(video), "-an", "-frames:v", "1", "-vf", "scale='min(1280,iw)':-2", "-q:v", "2", str(output)]
        self.run_process(args, cwd=output.parent, timeout=90)
        if not output.is_file() or output.stat().st_size == 0:
            raise UserError("未生成有效帧；视频可能损坏或时间点超出时长")
        return output

    def execute(self, job):
        folder = self.library.resolve(f"jobs/{valid_id(job['id'])}")
        folder.mkdir(parents=True, exist_ok=True)
        if job["type"] in ("classify", "copywriting"):
            return load_feature("curation" if job["type"] == "classify" else "copywriting").execute(self, job, folder)
        if job["type"] == "research":
            return research.execute_research(self, job, folder)
        item = job["item"]
        paths = self.download(item)
        if job["type"] == "download":
            return self.export_download(item, paths)
        # "frame": a video's real first frame, or a photo post's first original image.
        if item["kind"] == "photo":
            frame, message, scope = paths[0], "已保存图集第一张原图（图集没有视频首帧）", "first-slide"
        else:
            frame = self.extract_frame(paths[0], self.library.resolve(f"media/{item['id']}/first-frame.jpg"), 0)
            message, scope = "已提取视频 t=0 的实际首帧", "video-t0"
        self.library.patch_item(item["id"], {"firstFrame": str(frame.relative_to(self.library.root))}, internal=True)
        return {"path": str(frame), "message": message, "scope": scope}


class Handler(BaseHTTPRequestHandler):
    server_version = "CanzhaoLocal/0.1"

    @property
    def service(self):
        return self.server.service

    def log_message(self, fmt, *args):
        # Never log request URLs, signed media tokens, or Authorization headers.
        pass

    def reply(self, code, data):
        payload = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        origin = self.headers.get("Origin", "")
        if ORIGIN_RE.fullmatch(origin):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        self.end_headers()
        self.wfile.write(payload)

    def check_request(self, auth=True):
        port = self.server.server_address[1]
        if self.headers.get("Host") not in (f"127.0.0.1:{port}", f"localhost:{port}"):
            self.reply(403, {"ok": False, "error": "Host 不允许"})
            return False
        origins = self.headers.get_all("Origin", [])
        if len(origins) > 1 or (origins and not ORIGIN_RE.fullmatch(origins[0])):
            self.reply(403, {"ok": False, "error": "来源不允许"})
            return False
        if auth:
            values = self.headers.get_all("Authorization", [])
            if len(values) != 1 or not hmac.compare_digest(values[0].encode(), ("Bearer " + self.service.token).encode()):
                self.reply(401, {"ok": False, "error": "本地连接密钥无效"})
                return False
        return True

    def do_OPTIONS(self):
        if not self.check_request(auth=False):
            return
        origin = self.headers.get("Origin", "")
        if not ORIGIN_RE.fullmatch(origin):
            self.reply(403, {"ok": False, "error": "来源不允许"})
            return
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", origin)
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PATCH, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
        self.send_header("Access-Control-Allow-Private-Network", "true")
        self.send_header("Vary", "Origin")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def read_json(self):
        if self.headers.get("Transfer-Encoding"):
            raise UserError("不支持分块请求")
        if self.headers.get("Content-Type", "").split(";", 1)[0].strip() != "application/json":
            raise UserError("请求需要 application/json")
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise UserError("无效请求长度")
        if not 0 < length <= MAX_BODY:
            raise UserError("请求为空或超过 4 MB")
        try:
            data = json.loads(self.rfile.read(length))
        except (ValueError, UnicodeDecodeError):
            raise UserError("JSON 格式无效")
        if not isinstance(data, dict):
            raise UserError("请求内容必须为对象")
        return data

    def route(self, method):
        if not self.check_request():
            return
        try:
            parsed = urlsplit(self.path)
            if parsed.query or parsed.fragment:
                raise UserError("接口不接受查询参数")
            path = unquote(parsed.path)
            lib = self.service.library
            if method == "GET" and path == "/health":
                self.reply(200, {"ok": True, "libraryPath": str(lib.root), "tools": self.service.tools(), "version": BRIDGE_VERSION})
            elif method == "GET" and path in ("/library", "/export"):
                self.reply(200, {"ok": True, "items": lib.entries("items"), "authors": lib.entries("authors"), "categories": lib.categories()})
            elif method == "GET" and path == "/jobs":
                self.reply(200, {"ok": True, "jobs": [self.service.public_job(j) for j in lib.jobs()]})
            elif method == "GET" and path.startswith("/jobs/"):
                job_id = valid_id(path[len("/jobs/"):])
                job = next((j for j in lib.jobs() if j["id"] == job_id), None)
                self.reply(200 if job else 404, {"ok": True, "job": self.service.public_job(job)} if job else {"ok": False, "error": "任务不存在"})
            elif method == "POST" and path == "/items":
                self.reply(200, {"ok": True, "items": lib.save_items(self.read_json().get("items"))})
            elif method == "POST" and path == "/authors":
                self.reply(200, {"ok": True, "authors": lib.save_author(self.read_json().get("author"))})
            elif method == "PATCH" and path.startswith("/authors/"):
                self.reply(200, {"ok": True, "authors": lib.patch_author(path[len("/authors/"):], self.read_json())})
            elif method == "PATCH" and path.startswith("/items/"):
                self.reply(200, {"ok": True, "items": lib.patch_item(path[len("/items/"):], self.read_json())})
            elif method == "POST" and path == "/jobs":
                self.reply(200, {"ok": True, "jobs": self.service.enqueue(self.read_json())})
            elif method == 'POST' and path == '/research/jobs':
                self.reply(200, {'ok':True,'jobs':self.service.enqueue_research(self.read_json())})
            elif method == 'POST' and path == '/classify/jobs':
                feature = load_feature('curation')
                try:
                    jobs = feature.enqueue(self.service, self.read_json())
                except feature.CurationError as exc:
                    raise UserError(str(exc)) from exc
                self.reply(200, {'ok': True, 'jobs': jobs})
            elif method == 'POST' and path == '/research/cancel':
                self.reply(200, {'ok':True,'job':self.service.cancel_research(self.read_json().get('jobId'))})
            elif method == 'POST' and path == '/ai/cancel':
                self.reply(200, {'ok':True,'job':self.service.cancel_research(self.read_json().get('jobId'))})
            elif method == "GET" and path.startswith("/assets/"):
                relative = path[len("/assets/"):]
                asset = lib.resolve(relative)
                # Database, tokens, arbitrary JSON and hidden files are never served.
                if Path(relative).parts[0:1] not in (("media",), ("jobs",)) or asset.suffix.lower() not in (".jpg", ".jpeg", ".png", ".webp", ".mp4", ".md") or not asset.is_file():
                    self.reply(404, {"ok": False, "error": "文件不存在"})
                    return
                self.send_response(200)
                self.send_header("Content-Type", mimetypes.guess_type(asset.name)[0] or "application/octet-stream")
                self.send_header("Content-Length", str(asset.stat().st_size))
                self.send_header("X-Content-Type-Options", "nosniff")
                self.send_header("Cache-Control", "no-store")
                origin = self.headers.get("Origin", "")
                if ORIGIN_RE.fullmatch(origin):
                    self.send_header("Access-Control-Allow-Origin", origin)
                    self.send_header("Vary", "Origin")
                self.end_headers()
                with asset.open("rb") as stream:
                    shutil.copyfileobj(stream, self.wfile)
            else:
                self.reply(404, {"ok": False, "error": "接口不存在"})
        except UserError as exc:
            self.reply(400, {"ok": False, "error": str(exc)})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception:
            self.reply(500, {"ok": False, "error": "本地服务处理失败；请检查本地文件权限或重新启动"})

    def do_GET(self):
        self.route("GET")

    def do_POST(self):
        self.route("POST")

    def do_PATCH(self):
        self.route("PATCH")


def make_server(service, port=18765):
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    server.daemon_threads = True
    server.service = service
    return server


def main():
    parser = argparse.ArgumentParser(description="参照本地素材库服务")
    parser.add_argument("--port", type=int, default=18765)
    parser.add_argument("--library", required=True, type=Path)
    parser.add_argument("--token-file", required=True, type=Path)
    args = parser.parse_args()
    try:
        token = args.token_file.read_text(encoding="utf-8").strip()
        if not 1 <= args.port <= 65535:
            raise UserError("端口范围必须是 1–65535")
        library = Library(args.library)
        service = Service(library, token)
        server = make_server(service, args.port)
    except (OSError, UserError) as exc:
        parser.exit(1, f"无法启动：{exc}\n")
    print(f"参照本地服务：http://127.0.0.1:{args.port}\n素材库：{library.root}", flush=True)
    try:
        server.serve_forever(poll_interval=0.5)
    except KeyboardInterrupt:
        pass
    finally:
        service.stop.set()
        service.wake.set()
        server.server_close()


if __name__ == "__main__":
    main()
