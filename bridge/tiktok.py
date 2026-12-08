"""Parse a TikTok public detail page. Standard library only, no network access.

The caller fetches the HTML; this module only reads the rehydration JSON that
TikTok embeds in the page and lists the media addresses it contains. Every
address is still validated against the CDN allowlist before it is requested.
"""
from __future__ import annotations

import json
import re

SCRIPT_RE = re.compile(
    r"<script\b[^>]*\bid\s*=\s*([\"'])__UNIVERSAL_DATA_FOR_REHYDRATION__\1[^>]*>(.*?)</script\s*>",
    re.S | re.I,
)
URL_KEYS = ("urlList", "url_list", "UrlList", "url", "Url")
MAX_CANDIDATES = 8
# Codes TikTok returns instead of the work when it will not serve it anonymously.
STATUS_HINTS = {
    10204: "作品不可用（可能已删除，或当前网络所在地区无法访问）",
    10216: "作品为私密或仅好友可见",
    10222: "账号为私密账号",
}


class DetailError(Exception):
    pass


def parse_detail(html, item_id, handle):
    """Return the page's itemStruct after checking it is the requested work."""
    match = SCRIPT_RE.search(html) if isinstance(html, str) else None
    if not match:
        raise DetailError("公开页面没有作品数据（可能触发了验证，或需要登录才能查看）")
    try:
        data = json.loads(match.group(2))
    except ValueError:
        raise DetailError("公开页面的作品数据无法解析")
    scope = data.get("__DEFAULT_SCOPE__") if isinstance(data, dict) else None
    detail = scope.get("webapp.video-detail") if isinstance(scope, dict) else None
    detail = detail if isinstance(detail, dict) else {}
    info = detail.get("itemInfo") if isinstance(detail.get("itemInfo"), dict) else {}
    struct = info.get("itemStruct")
    if not isinstance(struct, dict) or not struct.get("id"):
        status = detail.get("statusCode")
        raise DetailError(STATUS_HINTS.get(status) or f"TikTok 未返回作品详情（状态码 {status}）")
    author = struct.get("author") if isinstance(struct.get("author"), dict) else {}
    if str(struct["id"]) != item_id or str(author.get("uniqueId") or "").lower() != handle.lower():
        raise DetailError("公开页面返回的作品与请求的不一致")
    return struct


def _collect(value, urls, depth=0):
    if depth > 4 or len(urls) >= MAX_CANDIDATES:
        return
    if isinstance(value, str):
        if value.startswith("https://") and value not in urls:
            urls.append(value)
    elif isinstance(value, list):
        for entry in value[:100]:
            _collect(entry, urls, depth + 1)
    elif isinstance(value, dict):
        for key in URL_KEYS:
            _collect(value.get(key), urls, depth + 1)


def video_urls(struct):
    """Addresses of the best non-DASH rendition first, then generic fallbacks."""
    video = struct.get("video") if isinstance(struct, dict) else None
    if not isinstance(video, dict):
        return []
    urls = []
    variants = [
        entry for entry in (video.get("bitrateInfo") or [])[:100]
        if isinstance(entry, dict)
        and isinstance(entry.get("QualityType"), (int, float)) and not isinstance(entry.get("QualityType"), bool)
        and str(entry.get("Format") or "").lower() != "dash"
    ] if isinstance(video.get("bitrateInfo"), list) else []
    # TikTok numbers renditions so that a lower QualityType is a better one.
    for entry in sorted(variants, key=lambda entry: entry["QualityType"]):
        _collect([entry.get("PlayAddr"), entry.get("playAddr"), entry.get("play_addr")], urls)
        if urls:
            break
    for key in ("PlayAddrStruct", "playAddr", "play_addr", "downloadAddr", "download_addr"):
        _collect(video.get(key), urls)
    return urls


def image_urls(struct):
    """Every slide of a photo post in order, or [] unless all are present."""
    post = None
    if isinstance(struct, dict):
        post = struct.get("imagePost") or struct.get("image_post_info") or struct.get("imagePostInfo")
    images = post.get("images") if isinstance(post, dict) else None
    if not isinstance(images, list) or not images or len(images) > 100:
        return []
    urls = []
    for entry in images:
        found = []
        if isinstance(entry, dict):
            # Cover and thumbnail fields are not the original slide.
            _collect([entry.get("imageURL"), entry.get("image_url"), entry.get("displayImage")], found)
        if not found:
            return []
        urls.append(found[0])
    return urls
