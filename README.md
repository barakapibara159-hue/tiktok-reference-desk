# 参照 · TikTok 灵感工作台

[![CI](https://github.com/barakapibara159-hue/tiktok-reference-desk/actions/workflows/ci.yml/badge.svg)](https://github.com/barakapibara159-hue/tiktok-reference-desk/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/barakapibara159-hue/tiktok-reference-desk)](https://github.com/barakapibara159-hue/tiktok-reference-desk/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

**简体中文** | [English](README.en.md) | [项目主页](https://barakapibara159-hue.github.io/tiktok-reference-desk/)

**参照是一个开源的 Chrome 扩展：在 TikTok 网页上直接看每条作品的数据、一眼找出爆款、排序筛选、批量下载视频和图集、收藏对标账号。**

装上就能用。不用注册，不连任何服务器，所有资料只存在你自己的电脑上。

适合做 TikTok 内容的创作者、运营和跨境电商团队，用来研究对标账号、拆解爆款、整理素材。

![参照在账号主页上的效果：工具栏、封面爆款倍数角标、每条作品的五项数据](docs/images/screenshot-profile.png)

账号主页效果。界面由扩展真实渲染，页面和数据是演示用的虚构内容。

![只看 ≥2×：一键筛出远超账号平均的作品](docs/images/screenshot-filter.png)

点「只看 ≥2×」，只留下播放远超账号平均的作品（演示数据）。

| 作品页：五项数据、收藏、下载 | 灵感库：页面内搜索和分类 |
| --- | --- |
| <img src="docs/images/screenshot-panel.png" width="360" alt="参照在 TikTok 作品页显示的数据面板"> | <img src="docs/images/screenshot-library.png" width="400" alt="参照的灵感库抽屉"> |

这两张截自真实 TikTok 页面，作品缩略图已做模糊处理。

## 能做什么

| | 功能 | 说明 |
| --- | --- | --- |
| 📊 | **作品数据** | 每张作品卡片下方显示播放、点赞、评论、转发、收藏和点赞率 |
| 🔥 | **爆款角标** | 封面左上角标出「这条播放 ÷ 该账号播放中位数」的倍数，10 倍以上标红；一键 **只看 ≥2×** |
| ↕️ | **排序与筛选** | 直接重排 TikTok 原生列表：按播放、点赞、评论、转发、收藏、点赞率、发布时间、时长排序，按关键词、时间范围、时长筛选 |
| ⬇️ | **批量下载** | 单条或批量（每次最多 100 条）下载视频 MP4 和图集原图，不需要安装任何其他软件 |
| ⭐ | **收藏与分类** | 收藏作品和达人，自定义分类，在页面内的「灵感库」里搜索和筛选，支持 JSON 备份 |
| 🌍 | **地区线索** | 账号名旁显示最新作品的发布地和头像所在机房大区，每条作品封面标出发布地 |
| 🔎 | **搜索页增强** | 用户搜索结果按粉丝数排序，标记已经打开过的账号，后台新开主页 |
| 🌗 | **深色 / 浅色** | 一键切换 TikTok 整页主题 |
| 🧠 | **AI 解读（可选）** | 配合本地服务：提取首帧、提取字幕与口播、AI 分类、账号内容与评论互动报告 |

所有日常操作都在 TikTok 原页面完成，不跳转到别的标签页。

## 安装（约 1 分钟）

需要桌面版 Chrome 116 或更高版本。

1. 到 [Releases](https://github.com/barakapibara159-hue/tiktok-reference-desk/releases/latest) 下载最新的 `tiktok-reference-desk-v*.zip` 并解压。
2. 打开 `chrome://extensions`，开启右上角 **开发者模式**。
3. 点 **加载已解压的扩展程序**，选择解压出来的 **`extension`** 文件夹。
4. 打开任意 TikTok 达人主页（`https://www.tiktok.com/@账号`），作品列表上方会出现「参照」工具栏。

到这一步，看数据、排序筛选、下载、收藏、地区线索都已经可用。之后不要移动或删除这个文件夹；更新时用新版本覆盖文件，再到扩展管理页点一次 **重新加载**。

也可以直接克隆仓库，加载其中的 `extension` 文件夹：

```bash
git clone https://github.com/barakapibara159-hue/tiktok-reference-desk.git
```

完整的界面说明见 [使用手册](docs/guide.md)。

## 常见问题

### 为什么很多工具下载 TikTok 视频会失败（HTTP 403），参照可以？

TikTok 的视频地址有防盗链：地址和签发它的那次页面会话绑定，离开页面直接请求会被拒绝。参照不把地址交给外部下载器，而是在 TikTok 页面内部、用页面自己的会话把视频取回，再交给浏览器保存。

- **只装扩展时**：视频保存为 `下载/参照/<账号>/<作品ID>.mp4`，图集保存为 `下载/参照/<账号>/<作品ID>_<序号>.jpg`。
- **连接本地服务时**：依次尝试三条路线——页面读到的地址 → 本地服务以访客身份重新打开作品公开页并用那次会话下载 → `yt-dlp`（装了才用）。文件保存到 `下载/参照/<账号>/<作品ID>/`。

失败时任务里会写明每条路线各自的原因（作品已删除、私密、地区不可见、网络不通等）。只能下载你在网页上本来就能正常播放的公开作品。

### 下载的是什么画质？

下载的是 TikTok 网页播放用的视频流，优先选页面提供的最高画质档位，画面和你在网页上看到的一致。

### 我的数据会被上传吗？

不会。参照没有服务器、没有统计代码、没有账号系统。扩展只访问 `tiktok.com` 和你本机的 `127.0.0.1`，收藏和备注保存在浏览器本地存储里。

### 需要把 TikTok 账号密码交给扩展吗？

不需要。扩展只读取 TikTok 页面自己已经加载的数据，不读取、不导出登录 Cookie。

### 它会替我点赞、关注或发私信吗？

不会。参照只读旁观，不做任何自动互动；它自己发起的补查请求全部排队，一次一个、间隔 2–3 秒，遇到限流自动退避。但任何第三方工具都无法对 TikTok 的风控做出保证，请自行判断使用。

### 支持哪些浏览器？能在手机上用吗？

支持桌面版 Chrome 116+，其他 Chromium 内核浏览器（如 Edge）理论上可用但未逐一测试。不支持 Firefox、Safari 和手机浏览器。

### 爆款角标的倍数是怎么算的？

这条作品的播放量 ÷ 该账号已读取作品的播放中位数。已读取作品少于 8 条时不显示，避免小样本误导。

## 可选：本地素材库

抽取首帧、提取字幕与口播、AI 分类和 AI 报告需要一个只在本机运行的小服务（Python 标准库实现，没有第三方依赖）。

```bash
python3 bridge/launcher.py
```

macOS 也可以直接双击 **`启动本地素材库.command`**。首次启动会生成本机配对令牌，启动后到 `chrome://extensions` 重新加载一次扩展。

| 功能 | 额外需要 |
| --- | --- |
| 素材库同步、下载到本地库 | Python 3.10+ |
| 提取首帧、视频文案 | [`ffmpeg`](https://ffmpeg.org/) |
| 画面文字识别（OCR） | macOS + Xcode Command Line Tools |
| 口播转写 | [`whisper`](https://github.com/openai/whisper) CLI 和已下载的多语言模型 |
| AI 分类、内容 / 互动报告 | 已登录的 [Codex CLI](https://github.com/openai/codex) |
| 下载的最后一道备用 | [`yt-dlp`](https://github.com/yt-dlp/yt-dlp) |

缺哪一项，只是对应功能不可用，其余照常工作。详见 [本地服务说明](bridge/README.md)。

## 已知限制

- 数据来自 TikTok 网页已经加载的内容，「已读取作品」不一定等于账号全部作品；缺失的指标显示为未知，不会补零。
- 地区标签是由作品发布地和头像机房推断出的线索，**不是登录 IP，也不能证明居住地**。
- TikTok 改版可能让部分功能暂时失效，欢迎提 [Issue](https://github.com/barakapibara159-hue/tiktok-reference-desk/issues) 并附上页面类型和报错文字。
- 不包含自动关注、私信、发布、全网爬取或云端协作，也不打算加入。

## 开发

扩展不需要构建，改完代码在扩展管理页重新加载即可。

```bash
npm ci
```

```bash
npm test
```

```bash
python3 -m unittest discover -s tests -p 'test_*.py'
```

```bash
npm run format
```

```bash
npm run package
```

`npm run package` 会在 `dist/` 生成可分发的压缩包。代码结构和消息约定见 [架构说明](docs/ARCHITECTURE.md)，版本记录见 [CHANGELOG](CHANGELOG.md)。欢迎提交 Pull Request：请保持测试通过，并为新行为补上测试。

## 免责声明

本项目是独立的开源工具，与 TikTok、字节跳动没有任何关联，也未获得其认可。「TikTok」是其各自所有者的商标。

请只用于个人学习和内容研究。下载的作品版权归原作者所有，二次使用前请取得授权；使用时请遵守 TikTok 服务条款和你所在地区的法律。因使用本工具产生的后果由使用者自行承担。

## 许可

[MIT](LICENSE)
