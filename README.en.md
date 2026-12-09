# Canzhao (参照) · TikTok Reference Desk

[![CI](https://github.com/barakapibara159-hue/tiktok-reference-desk/actions/workflows/ci.yml/badge.svg)](https://github.com/barakapibara159-hue/tiktok-reference-desk/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/barakapibara159-hue/tiktok-reference-desk)](https://github.com/barakapibara159-hue/tiktok-reference-desk/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

[简体中文](README.md) | **English** | [Website](https://barakapibara159-hue.github.io/tiktok-reference-desk/en/)

**Canzhao is an open-source Chrome extension that turns any TikTok profile page into a research desk: see every video's stats, spot viral outliers at a glance, sort and filter, batch-download videos and photo posts, and save the creators you want to study.**

It works right after install. No sign-up, no server, no telemetry. Everything stays on your own computer.

Built for TikTok creators, social media managers and e-commerce teams who study competitor accounts and collect reference content.

> The interface is currently in Chinese. Translations are welcome.

![Canzhao on a profile page: toolbar, outlier badges on covers and five stats under each video](docs/images/screenshot-profile.png)

Profile page view. The interface is rendered by the real extension; the page and its data are fictional demo content.

![≥2× only: one click keeps the videos far above the account's average](docs/images/screenshot-filter.png)

Click "只看 ≥2×" (≥2× only) to keep just the videos far above the account's average (demo data).

| Video page: five stats, save, download | Library: search and categories in the page |
| --- | --- |
| <img src="docs/images/screenshot-panel.png" width="360" alt="Canzhao stats panel on a TikTok video page"> | <img src="docs/images/screenshot-library.png" width="400" alt="Canzhao library drawer"> |

These two were taken on real TikTok pages; the video thumbnail is blurred.

## Features

| | Feature | What it does |
| --- | --- | --- |
| 📊 | **Per-video stats** | Views, likes, comments, shares, saves and like rate under every video card |
| 🔥 | **Viral outlier badge** | Shows each video's views as a multiple of the account's median views, red at 10× and above, with a one-click **≥2× only** filter |
| ↕️ | **Sort and filter** | Reorders TikTok's own grid by views, likes, comments, shares, saves, like rate, date or duration; filters by keyword, date range and duration |
| ⬇️ | **Batch download** | Downloads videos (MP4) and photo posts (original images), one at a time or up to 100 per batch, with no other software needed |
| ⭐ | **Favorites** | Saves videos and creators into your own categories, searchable in an in-page library, with JSON backup |
| 🌍 | **Region hints** | Shows where the latest video was posted from and which data-center region hosts the avatar |
| 🔎 | **Better user search** | Sorts user search results by follower count and marks profiles you have already opened |
| 🌗 | **Dark / light** | Switches the whole TikTok page theme in one click |
| 🧠 | **AI insights (optional)** | With the local service: first-frame extraction, on-screen text and speech extraction, AI categories, account content and comment reports |

## Install (about 1 minute)

Requires desktop Chrome 116 or later.

1. Download the latest `tiktok-reference-desk-v*.zip` from [Releases](https://github.com/barakapibara159-hue/tiktok-reference-desk/releases/latest) and unzip it.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose the unzipped **`extension`** folder.
4. Open any TikTok profile (`https://www.tiktok.com/@handle`). A toolbar appears above the video grid.

Or clone the repository and load its `extension` folder:

```bash
git clone https://github.com/barakapibara159-hue/tiktok-reference-desk.git
```

## FAQ

### Why do TikTok video downloads often fail with HTTP 403, and how does this extension avoid it?

TikTok's video CDN uses hotlink protection: each video address is bound to the page session that issued it, so a request made outside that page is rejected. Canzhao does not hand the address to an external downloader. It fetches the video inside the TikTok page, with the page's own session, then passes the data to the browser to save.

- **Extension only:** videos are saved as `Downloads/参照/<handle>/<video id>.mp4`, photo posts as `Downloads/参照/<handle>/<video id>_<n>.jpg`.
- **With the local service:** three routes are tried in order: the addresses read from the page, then a fresh anonymous visit to the public video page using that visit's session, then `yt-dlp` if it is installed.

When a download fails, the task lists the reason for each route (deleted, private, not available in your region, network error). Only public videos that play normally in your browser can be downloaded.

### What quality are the downloads?

The stream TikTok's web player uses, picking the highest quality the page offers.

### Is my data uploaded anywhere?

No. There is no server, no analytics and no account system. The extension only talks to `tiktok.com` and to `127.0.0.1` on your own machine.

### Does it need my TikTok password, or act on my behalf?

No. It reads data the TikTok page has already loaded and never likes, follows, comments or messages. Its own lookups are queued one at a time, 2–3 seconds apart, and back off when rate-limited. No third-party tool can make promises about TikTok's risk controls, so use your own judgement.

### Which browsers are supported?

Desktop Chrome 116+. Other Chromium browsers such as Edge should work but are not tested one by one. Firefox, Safari and mobile browsers are not supported.

### How is the outlier multiple calculated?

A video's views divided by the median views of the account's loaded videos. It is hidden until at least 8 videos are loaded.

## Optional local service

First-frame extraction, text and speech extraction and the AI features need a small service that runs only on your machine (Python 3.10+, standard library only):

```bash
python3 bridge/launcher.py
```

Extra tools unlock extra features: `ffmpeg` (frames), macOS Vision (OCR), `whisper` (speech), Codex CLI (AI reports), `yt-dlp` (last-resort download). See [bridge/README.md](bridge/README.md) (Chinese).

## Limitations

- Stats come from what the TikTok page has loaded, which may be fewer videos than the account has. Missing numbers stay unknown instead of becoming zero.
- Region labels are hints inferred from where a video was posted and where the avatar is hosted. They are **not** a login IP and do not prove where someone lives.
- TikTok redesigns can break features. Please open an [issue](https://github.com/barakapibara159-hue/tiktok-reference-desk/issues).
- There is no auto-follow, messaging, posting or mass scraping, and none is planned.

## Development

No build step. Edit the files and reload the extension.

```bash
npm ci
```

```bash
npm test
```

```bash
python3 -m unittest discover -s tests -p 'test_*.py'
```

Architecture notes are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (Chinese). Pull requests are welcome: keep the tests green and add tests for new behavior.

## Disclaimer

This is an independent open-source project. It is not affiliated with, endorsed by or sponsored by TikTok or ByteDance. "TikTok" is a trademark of its respective owner.

Use it for personal study and content research only. Downloaded works belong to their creators, so get permission before reusing them, and follow TikTok's Terms of Service and your local laws. You are responsible for how you use this tool.

## License

[MIT](LICENSE)
