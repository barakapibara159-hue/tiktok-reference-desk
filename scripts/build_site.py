"""Generate the landing pages in site/ (zh + en), llms.txt and sitemap.xml.

The visible FAQ and its FAQPage JSON-LD come from the same list, so they cannot drift apart.
Usage: python3 scripts/build_site.py
"""
import html
import json
import re
from pathlib import Path

site = Path(__file__).resolve().parent.parent / "site"
key = next(p.stem for p in site.glob("*.txt") if re.fullmatch(r"[0-9a-f]{32}", p.stem))  # IndexNow key
BASE = "https://barakapibara159-hue.github.io/tiktok-reference-desk/"
REPO = "https://github.com/barakapibara159-hue/tiktok-reference-desk"
RELEASE = REPO + "/releases/latest"
RAW = "https://raw.githubusercontent.com/barakapibara159-hue/tiktok-reference-desk/main/"

PAGES = {
    "zh": {
        "lang": "zh-CN",
        "path": "",
        "assets": "",
        "title": "参照 · TikTok 灵感工作台｜TikTok 数据查看、爆款筛选、视频批量下载 Chrome 扩展（开源免费）",
        "description": "参照是开源免费的 Chrome 扩展：在 TikTok 网页上直接查看每条作品的播放、点赞、评论、转发、收藏，一眼找出爆款，排序筛选，批量下载视频和图集，收藏对标账号。无需注册，数据只存在本机。",
        "brand": "参照",
        "nav": [("#features", "功能"), ("#install", "安装"), ("#faq", "常见问题"), ("en/", "English"), (REPO, "GitHub")],
        "h1": "在 TikTok 网页上看数据、找<b>爆款</b>、批量下载",
        "lead": "参照是一个开源的 Chrome 扩展。装上之后，TikTok 达人主页的每条作品下方直接显示播放、点赞、评论、转发、收藏，封面上标出爆款倍数，还能排序筛选、批量下载、收藏对标账号。",
        "cta": [("下载最新版", RELEASE, True), ("查看源码", REPO, False)],
        "note": "免费 · MIT 开源 · 无需注册 · 不连任何服务器 · 需要桌面版 Chrome 116+",
        "demo_bar": ["参照", "按播放量 ↓", "筛选", "只看 ≥2×", "4/36 条", "下载所选"],
        "demo_rows": ["播放", "点赞", "评论", "收藏"],
        "demo_caption": "界面示意图，数字为虚构示例。实际显示在 TikTok 原页面的作品卡片上。",
        "shots_title": "真实界面",
        "shots": [("shot-panel.png", 360, 161, "作品页：直接显示五项数据，一键收藏和下载"), ("shot-library.png", 560, 505, "灵感库：在 TikTok 页面内搜索、分类和整理收藏")],
        "shots_note": "以上为真实界面截图，作品缩略图已做模糊处理。",
        "features_title": "能做什么",
        "features": [
            ("作品数据", "每张作品卡片下方显示播放、点赞、评论、转发、收藏和点赞率。"),
            ("爆款角标", "封面左上角标出这条播放是该账号中位数的多少倍，10 倍以上标红，一键只看 2 倍以上的作品。"),
            ("排序与筛选", "直接重排 TikTok 原生列表：按播放、点赞、评论、转发、收藏、点赞率、发布时间、时长排序，按关键词、时间、时长筛选。"),
            ("批量下载", "单条或批量（每次最多 100 条）下载视频 MP4 和图集原图，不需要安装其他软件。"),
            ("收藏与分类", "收藏作品和达人，自定义分类，在页面内的灵感库里搜索和筛选，支持 JSON 备份。"),
            ("地区线索", "显示最新作品的发布地和头像所在机房大区，帮助判断账号运营地区。"),
            ("搜索页增强", "用户搜索结果按粉丝数排序，标记已经打开过的账号。"),
            ("本地保存", "没有服务器、没有统计、没有账号系统，资料只存在你自己的电脑上。"),
            ("AI 解读（可选）", "配合本机运行的小服务：提取首帧、字幕与口播，AI 分类，账号内容与评论互动报告。"),
        ],
        "install_title": "安装（约 1 分钟）",
        "install": [
            f'到 <a href="{RELEASE}">Releases</a> 下载最新的 <code>tiktok-reference-desk-v*.zip</code> 并解压。',
            "在 Chrome 打开 <code>chrome://extensions</code>，开启右上角的开发者模式。",
            "点「加载已解压的扩展程序」，选择解压出来的 <code>extension</code> 文件夹。",
            "打开任意 TikTok 达人主页，作品列表上方会出现「参照」工具栏。",
        ],
        "how_title": "它怎么避开下载 403",
        "how": [
            "TikTok 的视频地址有防盗链：地址和签发它的那次页面会话绑定，离开页面直接请求会被拒绝（HTTP 403）。这是很多下载工具和脚本失效的原因。",
            "参照不把地址交给外部下载器，而是在 TikTok 页面内部、用页面自己的会话把视频取回，再交给浏览器保存到「下载/参照/账号/」文件夹。地址失效时会自动重新读取一次作品页再试。",
        ],
        "faq_title": "常见问题",
        "faq": [
            ("参照是什么？", "参照是一个开源免费的 Chrome 扩展，用来在 TikTok 网页上研究对标账号：查看每条作品的数据、找出播放远高于平均的爆款、排序筛选、批量下载视频和图集、收藏并分类作品和达人。"),
            ("为什么很多工具下载 TikTok 视频会返回 HTTP 403？", "TikTok 的视频地址和签发它的页面会话绑定，并且要求请求来自 tiktok.com 页面。脱离页面直接请求这个地址就会得到 403。参照在页面内部用页面自己的会话取回视频，所以不受影响。"),
            ("怎么批量下载一个 TikTok 账号的视频？", "安装参照后打开该达人的主页，在工具栏勾选或全选作品，点「下载所选」。每次最多 100 条，文件保存到浏览器下载目录的「参照/账号」文件夹。"),
            ("怎么快速找到一个账号的爆款视频？", "参照在每条作品封面上标出「这条播放 ÷ 该账号播放中位数」的倍数。点工具栏的「只看 ≥2×」，或者按播放量排序，就能直接看到表现远超平均的作品。"),
            ("我的数据会被上传吗？", "不会。参照没有服务器、没有统计代码、没有账号系统。扩展只访问 tiktok.com 和你本机的 127.0.0.1，收藏和备注保存在浏览器本地。"),
            ("需要把 TikTok 账号密码交给扩展吗？", "不需要。扩展只读取 TikTok 页面自己已经加载的数据，不读取、不导出登录 Cookie，也不会替你点赞、关注或发私信。"),
            ("支持哪些浏览器？", "支持桌面版 Chrome 116 及以上。其他 Chromium 内核浏览器（如 Edge）理论上可用但未逐一测试。不支持 Firefox、Safari 和手机浏览器。"),
            ("它是免费的吗？", "是。参照以 MIT 许可开源，源码在 GitHub 上，可以免费使用、修改和分发。"),
        ],
        "legal_title": "免责声明",
        "legal": "参照是独立的开源项目，与 TikTok、字节跳动没有任何关联，也未获得其认可。请只用于个人学习和内容研究；下载的作品版权归原作者所有，二次使用前请取得授权，并遵守 TikTok 服务条款和所在地区的法律。",
        "footer": f'MIT 许可 · <a href="{REPO}">GitHub</a> · <a href="{REPO}/issues">反馈问题</a> · <a href="{REPO}/blob/main/docs/guide.md">使用手册</a> · <a href="privacy.html">隐私政策</a>',
        "features_list": ["查看 TikTok 作品播放、点赞、评论、转发、收藏数据", "爆款倍数角标", "排序与筛选", "批量下载视频和图集", "收藏与分类", "地区线索"],
    },
    "en": {
        "lang": "en",
        "path": "en/",
        "assets": "../",
        "title": "Canzhao — TikTok Analytics & Video Downloader Chrome Extension (Open Source, Free)",
        "description": "Canzhao is a free, open-source Chrome extension for TikTok creator research: per-video views, likes, comments, shares and saves, viral outlier badges, sorting and filtering, and batch video download that avoids HTTP 403. Local-only, no account.",
        "brand": "Canzhao 参照",
        "nav": [("#features", "Features"), ("#install", "Install"), ("#faq", "FAQ"), ("../", "中文"), (REPO, "GitHub")],
        "h1": "See TikTok stats, spot <b>viral</b> videos, download in batches",
        "lead": "Canzhao is an open-source Chrome extension. On any TikTok profile it shows views, likes, comments, shares and saves under every video, marks outliers on the cover, and lets you sort, filter, batch-download and save the creators you study.",
        "cta": [("Download latest release", RELEASE, True), ("View source", REPO, False)],
        "note": "Free · MIT licensed · No sign-up · No server · Requires desktop Chrome 116+ · Interface in Chinese",
        "demo_bar": ["Canzhao", "By views ↓", "Filter", "≥2× only", "4/36", "Download selected"],
        "demo_rows": ["Views", "Likes", "Comments", "Saves"],
        "demo_caption": "Schematic with made-up numbers. The real controls appear on TikTok's own video cards.",
        "shots_title": "Real screenshots",
        "shots": [("shot-panel.png", 360, 161, "Video page: all five stats, with one-click save and download"), ("shot-library.png", 560, 505, "Library: search, categorise and organise your saved videos inside the TikTok page")],
        "shots_note": "Real screenshots of the interface. The video thumbnail is blurred.",
        "features_title": "Features",
        "features": [
            ("Per-video stats", "Views, likes, comments, shares, saves and like rate under every video card."),
            ("Viral outlier badge", "Each cover shows the video's views as a multiple of the account's median, red at 10× and above, with a one-click filter for 2× and up."),
            ("Sort and filter", "Reorders TikTok's own grid by views, likes, comments, shares, saves, like rate, date or duration, and filters by keyword, date range and duration."),
            ("Batch download", "Downloads videos (MP4) and photo posts (original images), one at a time or up to 100 per batch, with no other software."),
            ("Favorites", "Saves videos and creators into your own categories, searchable in an in-page library, with JSON backup."),
            ("Region hints", "Shows where the latest video was posted from and which data-center region hosts the avatar."),
            ("Better user search", "Sorts user search results by follower count and marks profiles you have already opened."),
            ("Local-only", "No server, no analytics, no account system. Everything stays on your own computer."),
            ("AI insights (optional)", "With a small local service: first-frame extraction, on-screen text and speech extraction, AI categories and reports."),
        ],
        "install_title": "Install (about 1 minute)",
        "install": [
            f'Download the latest <code>tiktok-reference-desk-v*.zip</code> from <a href="{RELEASE}">Releases</a> and unzip it.',
            "Open <code>chrome://extensions</code> in Chrome and turn on Developer mode.",
            "Click “Load unpacked” and choose the unzipped <code>extension</code> folder.",
            "Open any TikTok profile. A toolbar appears above the video grid.",
        ],
        "how_title": "How it avoids the HTTP 403 download error",
        "how": [
            "TikTok's video CDN uses hotlink protection: each video address is bound to the page session that issued it, so a request made outside that page is rejected with HTTP 403. This is why many downloaders and scripts stop working.",
            "Canzhao does not hand the address to an external downloader. It fetches the video inside the TikTok page with the page's own session, then lets the browser save it under Downloads/参照/handle/. If an address has gone stale it re-reads the video page once and tries again.",
        ],
        "faq_title": "FAQ",
        "faq": [
            ("What is Canzhao?", "Canzhao (参照) is a free, open-source Chrome extension for researching TikTok accounts: it shows per-video stats, highlights videos that far outperform the account's average, sorts and filters the grid, batch-downloads videos and photo posts, and saves videos and creators into categories."),
            ("Why do TikTok video downloads often fail with HTTP 403?", "TikTok binds each video address to the page session that issued it and expects the request to come from a tiktok.com page. Requesting the address outside the page returns 403. Canzhao fetches the video inside the page with the page's own session, so it is not affected."),
            ("How do I batch-download videos from a TikTok account?", "Install Canzhao, open the creator's profile, tick the videos or select all in the toolbar, and click “Download selected”. Up to 100 videos per batch are saved to a 参照/handle folder in your browser's download directory."),
            ("How do I find an account's viral videos quickly?", "Canzhao labels each cover with the video's views divided by the account's median views. Click “≥2× only” or sort by views to see the videos that far outperform the average."),
            ("Is my data uploaded anywhere?", "No. There is no server, no analytics and no account system. The extension only talks to tiktok.com and to 127.0.0.1 on your own machine."),
            ("Does it need my TikTok password?", "No. It only reads data the TikTok page has already loaded. It never reads or exports login cookies and never likes, follows, comments or messages on your behalf."),
            ("Which browsers are supported?", "Desktop Chrome 116 and later. Other Chromium browsers such as Edge should work but are not tested one by one. Firefox, Safari and mobile browsers are not supported."),
            ("Is it free?", "Yes. Canzhao is open source under the MIT license. The source code is on GitHub and can be used, modified and redistributed for free."),
        ],
        "legal_title": "Disclaimer",
        "legal": "Canzhao is an independent open-source project. It is not affiliated with, endorsed by or sponsored by TikTok or ByteDance. Use it for personal study and content research only. Downloaded works belong to their creators, so get permission before reusing them, and follow TikTok's Terms of Service and your local laws.",
        "footer": f'MIT license · <a href="{REPO}">GitHub</a> · <a href="{REPO}/issues">Report an issue</a> · <a href="{REPO}/blob/main/README.en.md">README</a> · <a href="../privacy.html">Privacy</a>',
        "features_list": ["Per-video TikTok stats", "Viral outlier badge", "Sort and filter", "Batch video and photo download", "Favorites with categories", "Region hints"],
    },
}

TILES = [("12.4×", "hot", "2.4M", "310K", "4,120", "58K"), ("3.1×", "warm", "602K", "71K", "930", "9,800"),
         ("1.2×", "", "233K", "19K", "410", "2,100"), ("0.6×", "", "116K", "8,300", "150", "760")]


def render(code, p):
    e = html.escape
    url = BASE + p["path"]
    a = p["assets"]
    ld = {
        "@context": "https://schema.org",
        "@graph": [
            {
                "@type": "SoftwareApplication",
                "name": "参照 · TikTok 灵感工作台" if code == "zh" else "Canzhao (参照) · TikTok Reference Desk",
                "alternateName": ["Canzhao", "参照", "TikTok Reference Desk", "tiktok-reference-desk"],
                "description": p["description"],
                "applicationCategory": "BrowserApplication",
                "applicationSubCategory": "Chrome extension",
                "operatingSystem": "Desktop Chrome 116+",
                "offers": {"@type": "Offer", "price": "0", "priceCurrency": "USD"},
                "isAccessibleForFree": True,
                "license": "https://opensource.org/licenses/MIT",
                "url": url,
                "downloadUrl": RELEASE,
                "sameAs": [REPO],
                "image": BASE + "og.png",
                "inLanguage": p["lang"],
                "featureList": p["features_list"],
            },
            {
                "@type": "FAQPage",
                "inLanguage": p["lang"],
                "mainEntity": [
                    {"@type": "Question", "name": q, "acceptedAnswer": {"@type": "Answer", "text": answer}}
                    for q, answer in p["faq"]
                ],
            },
        ],
    }
    nav = "".join(f'<a href="{e(h)}">{e(t)}</a>' for h, t in p["nav"])
    cta = "".join(f'<a class="btn{" primary" if primary else ""}" href="{e(h)}">{e(t)}</a>' for t, h, primary in p["cta"])
    bar = f"<b>{e(p['demo_bar'][0])}</b>" + "".join(
        f'<span{" class=\"on\"" if i == 2 else ""}>{e(t)}</span>' for i, t in enumerate(p["demo_bar"][1:])
    )
    tiles = "".join(
        f'<div class="tile"><div class="cover"><span class="x {cls}">{mult}</span></div><dl>'
        + "".join(f"<dt>{e(label)}</dt><dd>{value}</dd>" for label, value in zip(p["demo_rows"], values))
        + "</dl></div>"
        for mult, cls, *values in TILES
    )
    shots = "".join(
        f'<figure><img src="{a}{f}" width="{w}" height="{h}" alt="{e(c)}"><figcaption>{e(c)}</figcaption></figure>'
        for f, w, h, c in p["shots"]
    )
    features = "".join(f"<article><h3>{e(t)}</h3><p>{e(d)}</p></article>" for t, d in p["features"])
    install = "".join(f"<li>{step}</li>" for step in p["install"])
    how = "".join(f"<p>{e(t)}</p>" for t in p["how"])
    faq = "".join(f"<details><summary>{e(q)}</summary><p>{e(answer)}</p></details>" for q, answer in p["faq"])
    return f"""<!doctype html>
<html lang="{p['lang']}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{e(p['title'])}</title>
<meta name="description" content="{e(p['description'])}">
<link rel="canonical" href="{url}">
<link rel="alternate" hreflang="zh-CN" href="{BASE}">
<link rel="alternate" hreflang="en" href="{BASE}en/">
<link rel="alternate" hreflang="x-default" href="{BASE}en/">
<link rel="alternate" type="text/plain" title="llms.txt" href="{BASE}llms.txt">
<link rel="icon" type="image/svg+xml" href="{a}icon.svg">
<link rel="apple-touch-icon" href="{a}icon-180.png">
<meta property="og:type" content="website">
<meta property="og:title" content="{e(p['title'])}">
<meta property="og:description" content="{e(p['description'])}">
<meta property="og:url" content="{url}">
<meta property="og:image" content="{BASE}og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<link rel="stylesheet" href="{a}style.css">
<script type="application/ld+json">{json.dumps(ld, ensure_ascii=False)}</script>
</head>
<body>
<div class="wrap">
<header class="nav"><a class="brand" href="{url}"><img src="{a}icon.svg" alt="" width="34" height="34">{e(p['brand'])}</a><nav>{nav}</nav></header>
<main>
<div class="hero">
<h1>{p['h1']}</h1>
<p class="lead">{e(p['lead'])}</p>
<div class="cta">{cta}</div>
<p class="note">{e(p['note'])}</p>
<figure class="demo" aria-label="{e(p['demo_caption'])}"><div class="bar">{bar}</div><div class="tiles">{tiles}</div><figcaption>{e(p['demo_caption'])}</figcaption></figure>
</div>
<section id="screenshots"><h2>{e(p['shots_title'])}</h2><div class="shots">{shots}</div><p class="note">{e(p['shots_note'])}</p></section>
<section id="features"><h2>{e(p['features_title'])}</h2><div class="grid">{features}</div></section>
<section id="install"><h2>{e(p['install_title'])}</h2><ol class="steps">{install}</ol></section>
<section id="how" class="prose"><h2>{e(p['how_title'])}</h2>{how}</section>
<section id="faq" class="faq"><h2>{e(p['faq_title'])}</h2>{faq}</section>
<section id="legal" class="prose"><h2>{e(p['legal_title'])}</h2><p>{e(p['legal'])}</p></section>
</main>
<footer>{p['footer']}</footer>
</div>
</body>
</html>
"""


(site / "en").mkdir(parents=True, exist_ok=True)
(site / "index.html").write_text(render("zh", PAGES["zh"]), encoding="utf-8")
(site / "en" / "index.html").write_text(render("en", PAGES["en"]), encoding="utf-8")

zh, en = PAGES["zh"], PAGES["en"]
llms = f"""# Canzhao (参照) · TikTok Reference Desk

> {en['description']}

Canzhao is a Manifest V3 Chrome extension plus an optional local Python service. It is free, MIT licensed, and stores everything on the user's own machine. The interface is in Chinese. It is not affiliated with TikTok or ByteDance.

Key facts:
- Install: download the zip from the latest GitHub release, open chrome://extensions, enable Developer mode, click "Load unpacked" and choose the `extension` folder.
- Requires desktop Chrome 116 or later. Firefox, Safari and mobile browsers are not supported.
- Downloads work because the video is fetched inside the TikTok page with the page's own session; TikTok's CDN rejects the same address outside the page with HTTP 403.
- Only public videos that play normally in the user's browser can be downloaded, up to 100 per batch.
- No server, no analytics, no account. The extension only contacts tiktok.com and 127.0.0.1.

## Docs

- [README (English)]({RAW}README.en.md): features, install steps, FAQ, limitations
- [README (中文)]({RAW}README.md): 功能、安装、常见问题、已知限制
- [使用手册 / User guide (Chinese)]({RAW}docs/guide.md): every control and its exact behaviour
- [Architecture (Chinese)]({RAW}docs/ARCHITECTURE.md): modules, message boundaries, how downloads work
- [Changelog (Chinese)]({RAW}CHANGELOG.md)

## Links

- [Source code]({REPO})
- [Latest release]({RELEASE})
- [Website (中文)]({BASE})
- [Website (English)]({BASE}en/)
- [Privacy policy]({BASE}privacy.html)

## FAQ

""" + "\n".join(f"### {q}\n\n{answer}\n" for q, answer in en["faq"])
(site / "llms.txt").write_text(llms, encoding="utf-8")

(site / "sitemap.xml").write_text(
    '<?xml version="1.0" encoding="UTF-8"?>\n'
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n'
    + "".join(
        f"  <url><loc>{BASE}{path}</loc>"
        f'<xhtml:link rel="alternate" hreflang="zh-CN" href="{BASE}"/>'
        f'<xhtml:link rel="alternate" hreflang="en" href="{BASE}en/"/></url>\n'
        for path in ("", "en/")
    )
    + f"  <url><loc>{BASE}privacy.html</loc></url>\n"
    + "</urlset>\n",
    encoding="utf-8",
)
(site / f"{key}.txt").write_text(key, encoding="utf-8")
(site / ".nojekyll").write_text("", encoding="utf-8")
print("site built:", sorted(p.relative_to(site).as_posix() for p in site.rglob("*") if p.is_file()))
