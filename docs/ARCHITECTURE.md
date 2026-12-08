# 架构说明

面向想读代码或提交改动的人。功能和界面行为见 [使用手册](guide.md)。

## 总览

```
TikTok 页面
├─ 主世界脚本（MAIN world）        collector.js · research.js
│    只读旁观页面自己的接口响应，用 postMessage 发给隔离世界
├─ 隔离世界内容脚本                content.js 及各 *-ui.js
│    工具栏、卡片数据、抽屉界面；用 chrome.runtime 消息和后台通信
└─ 页面内下载                      page-download.js

扩展后台（service worker）         background.js
    按标签页路由保存已读取的记录、收藏、请求队列、下载、与本地服务通信

本地服务（可选）                   bridge/server.py   仅监听 127.0.0.1:18765
    SQLite 素材库、任务队列、下载、ffmpeg / whisper / Codex 子进程
```

扩展没有构建步骤，`extension/` 里的文件就是浏览器加载的文件。

## 扩展

| 文件 | 职责 |
| --- | --- |
| `collector.js` | 主世界。包裹 `fetch` / XHR，旁观 TikTok 自己请求到的作品列表和详情，整理成记录 |
| `research.js` | 主世界与后台共用。解析粉丝、评论及分页证据，供互动分析使用 |
| `traffic.js` | 后台的请求调度器：插件自己的公开页补查一次一个、间隔 2–3 秒，处理 429 退避、去重和短期缓存 |
| `traffic-main.js` `traffic-client.js` | 给 TikTok 原生作品列表请求排队的闸门。自 v0.4.15 起 `traffic-main.js` 不再注入页面（原生请求只旁观、不拦截，由 `tests/manifest-observe-only.test.cjs` 固定），这部分代码目前处于停用状态 |
| `content.js` | 隔离世界主脚本：工具栏、排序筛选、卡片数据与角标、作品详情控件、动作分发 |
| `card-layout.js` `category-menu.js` `theme.js` `region.js` `profile-recovery.js` | 卡片布局、分类菜单、主题切换、地区推断、列表加载失败时的恢复 |
| `library-ui.js` `collection-ui.js` `analysis-ui.js` `curation-ui.js` | 灵感库、采集进度、分析面板、AI 分类等页内抽屉 |
| `search-users.js` `search-state.js` | 用户搜索页的排序、收藏和「已打开」标记 |
| `page-download.js` | 在页面内取回视频并交给后台保存（见下文） |
| `media.js` `common.js` | 媒体地址补查与校验；记录规范化和合并 |
| `background.js` | 后台：消息校验、按路由缓存记录、收藏的离线保存与同步、下载、本地服务请求 |
| `app.html` `app.js` `app.css` | 选项页：本地服务地址与令牌、JSON 备份导入导出 |
| `local-config.js` | 启动器生成的本机配对令牌，不进版本库，缺失时扩展照常加载 |

### 消息边界

- 主世界 → 隔离世界：`CANZHAO_CAPTURE_V1`、`CANZHAO_RESEARCH_V1`。只携带采集到的数据，视为不可信输入，不能下达指令。隔离世界只接受同源、当前路由的消息。
- 内容脚本 → 后台：所有 `PAGE_*` 消息都带当前 `pageUrl`。后台校验发送方扩展 ID、顶层文档、TikTok 来源，并用 `chrome.tabs.get` 核对标签页的实时路由；动作只接受作品 ID，由后台用自己缓存的记录解析，不接受页面提交的作品或作者数据。
- 设置、导入导出、配对令牌只对扩展自己的页面开放，从不返回给内容脚本。

### 数据约定

一条作品记录包含字符串 ID、规范化的 TikTok 链接、类型（视频 / 图集）、文案、作者、发布时间、时长、五项指标、封面、媒体地址、来源和采集时间。未知的指标是 `null`，不是 0。TikTok 的数字 ID 一律按字符串处理，不经过 JavaScript `Number`。用户的收藏、分类、备注与采集数据分开保存，刷新采集数据不会覆盖它们。

## 下载

TikTok 视频 CDN 的地址和签发它的页面会话（`tt_chain_token` Cookie）绑定，并要求来自 `www.tiktok.com` 的 `Referer`；CDN 的跨域头只允许 `https://www.tiktok.com` 携带凭据访问。

**未连接本地服务**（`background.js` → `browserDownload`，`page-download.js`）

1. 后台不直接下载视频，而是返回一个计划 `pageDownloads: [{ id, urls }]`。
2. 内容脚本在页面内 `fetch` 这些地址（先带凭据、再不带），校验 MP4 文件头，生成 `blob:` 地址。
3. 通过 `PAGE_SAVE_MEDIA` 把 `blob:` 地址交给后台，由 `chrome.downloads` 保存为 `参照/<账号>/<作品ID>.mp4`。后台只接受属于当前页面来源的 `blob:` 地址。
4. 浏览器拒绝保存时，内容脚本退回 `<a download>`。
5. 计划里的地址全部失败时，内容脚本发 `PAGE_MEDIA_REFRESH`，后台强制重新读取作品公开页并返回新地址，再试一次。

注意：TikTok 顶层的 `video.playAddr` 对普通请求只返回空壳。采集时（`collector.js` → `videoUrls`）记录的是最高画质非 DASH 档位的一个直连地址和它的 `/aweme/v1/play/` 形式，后者无论带不带 Cookie 都能取到视频，所以排在最前。

图集原图不受这项限制，由 `chrome.downloads` 直接下载。

**已连接本地服务**（`bridge/server.py` → `Service.download_video`）

1. 页面读到的地址，`/aweme/v1/play/` 形式优先（TikTok 会为请求方重新签名）。
2. `fetch_detail` 以访客身份请求作品公开页，保留返回的 Cookie；`bridge/tiktok.py` 从页面内嵌 JSON 里取出地址；带着这份 Cookie 和 `Referer` 下载。
3. `yt-dlp`，如已安装。

每个候选地址都要通过域名白名单、公网地址校验（兼容 Fake-IP 网段）和逐跳重定向检查，Cookie 只发给 TikTok 域名。

## 本地服务

Python 标准库实现，无第三方依赖。

| 文件 | 职责 |
| --- | --- |
| `launcher.py` | 生成配对令牌、写入 `extension/local-config.js`、启动服务 |
| `server.py` | HTTP 接口、SQLite 素材库、串行任务队列、下载与导出、首帧提取 |
| `tiktok.py` | 解析 TikTok 公开详情页，无网络访问 |
| `research.py` | 账号 / 作品的内容分析与互动分析报告 |
| `curation.py` | 收藏的 AI 分类 |
| `copywriting.py` `copywriting_vision.swift` | 画面文字识别（macOS Vision）与口播转写（Whisper） |

主要接口：`GET /health`、`GET /library`、`POST /items`、`PATCH /items/{id}`、`POST /authors`、`PATCH /authors/{id}`、`POST /jobs`、`GET /jobs`、`GET /jobs/{id}`、`GET /export`、`GET /assets/{path}`，以及 `/research/*`、`/classify/jobs`、`/ai/cancel`。所有接口需要 `Authorization: Bearer <令牌>`，并检查 `Host` 和 `Origin`。

子进程一律用参数数组启动，不经过 Shell；Codex 在只读沙箱里运行；作品文案、评论和图片文字作为不可信数据传入，不能选择命令或文件路径。

## 测试

```bash
npm test
```

```bash
python3 -m unittest discover -s tests -p 'test_*.py'
```

- `tests/*.test.cjs`：Node 自带测试运行器 + jsdom，在 `vm` 里加载扩展脚本，覆盖消息校验、收藏同步、排序筛选、下载计划、请求队列等。
- `tests/test_*.py`：`unittest`，覆盖接口认证、路径安全、任务队列、下载回退链、公开页解析、导出完整性等；Python 测试需要绑定本机端口。

自动化测试使用虚构数据，不能替代在真实 TikTok 页面上的验证。改动采集或下载相关代码后，请在真实页面上手动确认一次。
