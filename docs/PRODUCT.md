# Lumen — product plan

## One line
**散落各处的文件，一次全部找回来。** Find any file you own on your Mac by a fragment of its name in Chinese, pinyin or English. The repository has bounded Linux measurements, while real-Mac latency depends on the index, storage and system load.

## Who it's for (first)
1. **中文 Mac 用户**：文件名大量中文，Spotlight/Finder 不支持拼音、结果混杂。
2. **内容创作者**：素材、成片、封面、BGM 散在桌面/下载/外置盘。（我们自己就是：14 期视频的素材分布在十几个目录。）
3. **学生与职场人**：合同、发票、论文、简历，"上次那个 PDF 放哪了"。

## Why people switch
| Pain | Spotlight / Finder | Lumen |
|---|---|---|
| 只想找自己的文件 | 混着邮件、设置、网页 | 只有个人文件，系统和缓存全排除 |
| 中文名 | 不支持拼音 | 全拼、首字母、任意子串 |
| 速度 | Finder 搜索要等 | 输入即出结果 |
| 筛选 | 要点好几层菜单 | `kind:pdf >10mb in:下载 after:2024` 一行 |
| 好看 | — | 毛玻璃、弹簧动效、扫描雷达 |

## Launch-day bar (v1.0 must have)

These marks track implementation. See the [v1.0 plan](v1.0-plan.md#english) for acceptance criteria.

以下标记表示实现进度。验收条件见 [v1.0 规划](v1.0-plan.md#简体中文)。

以下標記表示實作進度。驗收條件見 [v1.0 規劃](v1.0-plan.md#繁體中文)。

- [x] Full scan + live incremental sync, system exclusions
- [x] Pinyin search, filter language, kind chips with counts
- [x] ⌥Space summon, keyboard-first, Quick Look, reveal
- [x] Insights, duplicates, forgotten files
- [~] Notarized universal DMG (needs Apple Developer account) + auto-update (tauri-plugin-updater, shipped v0.5)
- [x] Menu-bar extra (v0.2) and Spotlight-style quick panel (v0.3)
- [x] External drives: index offline volumes, show "on drive X (not connected)" (v0.2)
- [x] Move duplicates to Trash (Put Back from Trash), clean-up-all (v0.2)
- [x] Settings: hotkey rebinding (v0.2); launch at login, light/dark/auto (v0.3)
- [x] Onboarding asks for Full Disk Access with a one-click deep link (v0.2)
- [~] English + 简体中文 + 繁體中文 (the three UI translations are present; native language review remains open)

## Current implementation status
- **正文搜索**已在 v0.2 的代码中提供，支持 PDF 文字层、Word、Markdown、PPT、Excel、EPUB 等格式。是否划入 Pro 仍未决定。
- **OCR 与智能合集**已在 v0.4 的代码中提供。图片和扫描版 PDF 使用打包 macOS 应用中的 Apple Vision 辅助程序。
- **时间线、分享卡片和应用内更新**已在 v0.5 的代码中提供。
- **按意思搜索与 Homebrew cask**已在 v0.6 的代码中提供。缺少语言资源时 macOS 可能请求一次 Apple 模型下载，文件内容不会离开本机。
- **Raycast、Alfred、Shortcuts URL、CLI 和 iCloud 云盘**已在 v0.7 的代码中提供。未下载文件会保留名称和元数据，Lumen 不会为读取内容触发下载。
- **首扫体验、后台任务、错误修复入口、常打开文件排序和自定义跳过**已在 v0.8 的代码中提供。旧版的 30 万行基准是历史证据，不能作为当前 v0.9.2 代码的验收结果。
- **v0.9.2 仓库状态**包含 `~/Library/CloudStorage` 云盘同步目录、`cloud:` 筛选、拉丁字母名称不分重音、读取前的本地状态复核、繁体筛选别名、搜索框筛选帮助、日志入口和首屏隐私文案。
- **仍待完成**：正式 Cargo 依赖解析、当前代码的真实 macOS 验证、Apple Developer ID 签名与公证，以及当前 v0.9.2 代码的 30 万行目标验证。多台 Mac 索引合并和端到端加密仍是未实现的想法。

## Business model
- **免费版**：文件名搜索、增量同步、筛选、洞察 —— 足够好用，负责口碑。
- **Pro 买断** ¥68 / $14.99（含 1 年大版本更新）：OCR 搜索、重复清理、外置盘、智能视图、语义搜索。正文搜索留在免费版（见上）。目前尚无授权代码，所有功能免费；哪些划入 Pro 在 1.0 前定。
- 之后进 Setapp 拿订阅分成。Mac App Store 沙盒限制全盘扫描，首发走官网 + Homebrew cask（v0.6 已上线，tap 即本仓库），App Store 版本做"选定文件夹"精简版引流。

## Go-to-market
**中国（首发）**
1. **抖音/小红书**：用《Vibe知识大赏》同款卡通风做 50 秒短片——"你的 Mac 里有几万个文件，散在几千个文件夹"，扫描雷达是天然的视觉钩子。每个功能一条（拼音搜索、重复文件可释放多少空间、两年没动的大文件）。
2. **少数派**投稿首发评测 + 限时早鸟价；**V2EX** 分享创造；**即刻**独立开发者圈子。
3. 开源引擎（MIT）+ App 闭源或同仓库开源，GitHub README 中文优先，争取 Trending。

**海外（第 2–4 周）**
1. Product Hunt（周二发，提前一周预热 hunter），Show HN（强调 Rust + SQLite trigram + FSEvents 的工程细节），r/macapps。
2. 一个 15 秒 GIF：输入 "nzzj" → 秒出《年终总结.key》。

**增长回路**
- 扫描完成页"找到 X 个文件，散落在 Y 个文件夹"做成可分享卡片（一键存图），天然适合发朋友圈/小红书。
- "可释放 X GB"是第二个分享点。

## Metrics
- 激活：首次扫描完成率 > 85%，首扫后 60 秒内第一次搜索 > 70%。
- 留存：D7 每日唤起 ≥ 1 次的用户比例；⌥Space 使用占比。
- 付费：免费→Pro 转化 4–6%。

## Open decisions
- **名字**："Lumen" 是工作名，同名产品不少，上线前需查商标与域名（备选：寻迹 / Trove / Recall）。
- Apple Developer 账号（$99/年）用于签名公证，否则用户首次打开会被 Gatekeeper 拦截。
