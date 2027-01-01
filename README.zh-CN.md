<p align="center">
  <img src="docs/assets/cover-zh.jpg" alt="Lumen Finder v0.9.2，macOS 文件搜索工具。你的所有文件，一键直达。快速搜索示意窗口显示了三个与「北海道」匹配的文件。" width="100%">
</p>

<p align="center">
  <a href="README.md">English</a> · <b>简体中文</b>
</p>

<p align="center">
  <img alt="平台" src="https://img.shields.io/badge/macOS-11%2B-111?logo=apple&logoColor=white">
  <img alt="Rust" src="https://img.shields.io/badge/Rust-engine-b7410e?logo=rust&logoColor=white">
  <img alt="Tauri" src="https://img.shields.io/badge/Tauri-2-24c8db?logo=tauri&logoColor=white">
  <img alt="SQLite" src="https://img.shields.io/badge/SQLite-FTS5-003b57?logo=sqlite&logoColor=white">
  <a href="LICENSE"><img alt="许可证" src="https://img.shields.io/badge/license-MIT-8b7bff"></a>
  <img alt="隐私" src="https://img.shields.io/badge/index-仅存本机-ff9a76">
</p>

<h3 align="center">只记得文件名里的几个字，或记得文件里的一句话，也能把它找回来。</h3>

Lumen 是一款 macOS 文件搜索工具，面向你创建、下载和保存的文件。它在本机建立文件名、文件夹和受支持文档的正文索引，可从键盘优先的搜索小窗或完整应用中查询。中文文件名支持拼音全拼和首字母。

## 发布状态

版本 `0.9.2` 正在准备发布。详见[变更记录](CHANGELOG.md)和[候选版本说明](docs/release-notes-v0.9.2.md)。

**v1.0 准备** · [版本规划与已知限制](docs/v1.0-plan.md#简体中文) · [真机验收](docs/v1.0-qa.md#简体中文) · [升级路径](docs/v1.0-upgrade.md#简体中文)

**v1.0 準備** · [版本規劃與已知限制](docs/v1.0-plan.md#繁體中文) · [實機驗收](docs/v1.0-qa.md#繁體中文) · [升級路徑](docs/v1.0-upgrade.md#繁體中文)

## 已知限制

- **Mac 真机验证尚未完成。** 菜单栏、文件监听、外置卷、Vision OCR、按意思搜索、VoiceOver 和应用内更新仍需实测。按意思搜索可能需要从 Apple 下载语言模型。
- **性能数据来自 [Linux 合成测试](docs/search-performance.md)。** 实际文件遍历和 30 万条记录的性能目标仍待验证。
- **安装流程仍待验证。** Developer ID 签名和 Apple 公证尚未完成，macOS 可能拦截通过 DMG 或 Homebrew 安装后的首次启动。[暂存的 Cask](Casks/lumen-finder.rb) 标为 `0.9.2`，SHA-256 仍属于上一版 DMG。请等发布 CI 验证新版 DMG 并更新校验值后再用 Homebrew 安装。

<details>
<summary>繁體中文 · 已知限制</summary>

版本 `0.9.2` 正在準備發佈。詳見[變更記錄](CHANGELOG.md)和[候選版本說明](docs/release-notes-v0.9.2.md)。

- **Mac 實機驗證尚未完成。** 選單列、檔案監看、外接磁碟、Vision OCR、按意思搜尋、VoiceOver 和 App 內更新仍需實測。按意思搜尋可能需要從 Apple 下載語言模型。
- **效能資料來自 [Linux 合成測試](docs/search-performance.md)。** 實際檔案走訪和 30 萬筆記錄的效能目標仍待驗證。
- **安裝流程仍待驗證。** Developer ID 簽署和 Apple 公證尚未完成，macOS 可能攔截透過 DMG 或 Homebrew 安裝後的首次啟動。[暫存的 Cask](Casks/lumen-finder.rb) 標示為 `0.9.2`，SHA-256 仍屬於上一版 DMG。請等發佈 CI 驗證新版 DMG 並更新校驗值後再用 Homebrew 安裝。

</details>

**Mac 真机验证清单** · [简体中文](docs/qa-checklist.md#简体中文) · [繁體中文實機驗證清單](docs/qa-checklist.md#繁體中文) · [English](docs/qa-checklist.md#english)

## Lumen 能做什么

- **搜索文件名和文件夹**，支持子串、英文、中文、拼音全拼和拼音首字母。
- **首扫期间即可搜索**。首批记录提交后，文件名和元数据结果就会出现。正文提取、OCR、语义索引和文件监听更新使用独立的可取消后台任务，并遵守暂停、电池和低电量模式设置。
- **搜索受支持的文档正文和图片文字**，正文读取在后台完成，支持纯文本、RTF、HTML、Office Open XML、OpenDocument、EPUB 和 PDF 文字层。开启 OCR 后，Apple Vision 会读取图片和扫描版 PDF。
- **按意思搜索并混合排序**，这是测试版功能。本机语言模型提供意思分数，关键词证据会让精确和强文件名匹配保持较高位置。缺少语言资源时，macOS 可能请求下载。
- **用键盘和辅助技术操作应用**。主搜索和快速搜索小窗提供循环焦点、活动结果语义、VoiceOver 标签、可见焦点、减少动效和高对比度状态。
- **多选并导出搜索结果清单**。点按结果复选框，使用 `⌘`/`Ctrl`-点按或 `Shift`-点按，也可以聚焦结果行后按空格。工具栏会显示已选数量。你可以批量复制路径，或导出 Markdown 或 CSV 清单，包含文件名、路径、字节大小和 ISO 8601 格式的修改时间。
- **按文件类型分组查看搜索结果**。选择「按类型分组」后，已加载的结果会按文档、图片、音频、视频、代码和其他分组显示。每组显示数量，组标题可用鼠标或键盘折叠和展开。折叠不会移除已选文件，批量计数和两种清单导出仍包含全部已选结果。
- **在搜索结果中查找重复文件**。点按「查找重复文件」比对当前已加载的结果，包含此前加载的各页。要扩大范围，可先滚动加载更多结果。Lumen 按大小和完整内容的 BLAKE3 哈希对本地非空文件分组，文件名不同也能匹配。离线、仅在线或无法核验的文件会跳过。可勾选单个文件或整组，用 `Shift`-点按连续选择，或用 `⌘A`/`Ctrl+A` 全选，再用 `⌘C`/`Ctrl+C` 复制路径或导出带组号的 Markdown 或 CSV 清单。此窗口没有删除操作，关闭后保留搜索页原有的选择。
- **持续更新索引**，通过增量扫描和文件监听跟进变化。首扫期间，首批记录提交后即可按名称和元数据搜索，正文、OCR 和意思索引随后在后台继续。
- **收录 iCloud 云盘、云盘同步文件夹和外置硬盘**，开启对应选项即可。仅在线文件仍会显示，并带云盘或未连接标记。Lumen 不会打开这类文件来读正文、做 OCR 或计算重复文件哈希。
- **安全检查重复文件并导出诊断信息**。移到废纸篓前会重新检查文件身份、时间戳和内容。重复扫描可以停止，已经完成的哈希会缓存并在下次继续使用。诊断信息包含应用版本、索引规模和最近错误类别，不包含文件内容、文件名或路径。
- **在设置中配置应用**。可选择语言、扫描位置、排除项、搜索能力、后台工作规则、外观、快速搜索快捷键和更新检查。更新只会在你选择后检查和安装。
- **使用三个集成入口**，包括随应用提供的 `lumen` CLI、`integrations/raycast` 中的 Raycast 源码和由 CI 打包的 Alfred 工作流。三者共用同一个解析器和相关性排序。`lumen://` URL 也可打开关键词搜索、按意思搜索和快速搜索小窗。

默认扫描从你的用户主目录开始，并跳过系统位置、大部分 `~/Library`、应用、软件包、常见开发缓存和隐藏文件。你可以在设置中添加位置，首扫时只选一个文件夹，排除文件夹名称，或用 `*.log` 这样的模式排除文件类型。

## 隐私

文件索引、设置和日志都保存在本机。Lumen 没有遥测或分析代码，不会上传文件名、文件内容、OCR 结果或索引数据库。

应用有两类预期的联网路径。

1. 更新检查会从 GitHub Releases 读取较小的 `latest.json` 清单。开启更新检查后才会运行，只有你主动选择时才会安装更新。
2. 开启按意思搜索时，如果本机缺少语言模型，macOS 可能请求下载 Apple 语言模型。模型下载由 macOS 处理，文件内容仍留在本机。

你在 Finder 中打开仅在线的 iCloud 或云盘文件时，macOS 可能会下载它。Lumen 建索引时不会打开这类文件。完整说明见 [docs/PRIVACY.md](docs/PRIVACY.md)。

## 截图

<p align="center">
  <img src="docs/assets/demo.gif" alt="输入搜索词、用键盘移动选中项并打开快速预览" width="88%">
</p>

<table>
<tr>
<td width="50%"><img src="docs/screenshots/v092-first-zh.jpg" alt="首扫期间可按名称搜索，后台索引继续运行"><p align="center"><sub>首扫与后台工作</sub></p></td>
<td width="50%"><img src="docs/screenshots/v092-semantic-zh.jpg" alt="针对北海道雪景旅行的按意思搜索与混合相关性分数"><p align="center"><sub>按意思搜索与混合排序</sub></p></td>
</tr>
<tr>
<td><img src="docs/screenshots/v092-settings-zh.jpg" alt="包含搜索选项、更新检查和隐私诊断的设置页面"><p align="center"><sub>设置、更新和诊断</sub></p></td>
<td><img src="docs/screenshots/v092-empty-zh.jpg" alt="带有明确下一步操作的空搜索状态"><p align="center"><sub>带下一步操作的空状态</sub></p></td>
</tr>
<tr>
<td><img src="docs/screenshots/v092-quick-zh.jpg" alt="带键盘选中结果的快速搜索小窗"><p align="center"><sub>键盘选择结果的快速搜索</sub></p></td>
<td><img src="docs/assets/hero.jpg" alt="主窗口搜索「contract」，选中 Contract — Northwind.pdf 并显示正文片段"><p align="center"><sub>文件搜索与正文片段</sub></p></td>
</tr>
</table>

截图和动画使用 `app/ui` 浏览器预览 fixture 及虚构示例文件，不包含真实文件路径。
查看[中英文封面拼图](docs/assets/cover-preview.jpg)或[截图预览拼图](docs/assets/preview-sheet.jpg)。

## 搜索语法

普通词会匹配文件名、父文件夹和拼音字段。受支持的文件完成正文读取后，同一个词也可以匹配正文并显示片段。普通词和筛选条件可以自由组合。

| 写法 | 含义 |
|---|---|
| `发票` `合同` `hetong` `ht` | 文件名或文件夹子串。中文名支持拼音全拼和首字母。文件名中的拉丁字母不区分重音，因此 `resume` 能找到 `Résumé`。 |
| `name:发票` | 只匹配文件名，不匹配正文和文件夹。 |
| `kind:pdf` `类型:音乐` | 文件类型。支持文档、表格、演示、PDF、电子书、音频、视频、图片、压缩包和设计。 |
| `ext:key` | 扩展名，不需要开头的点。 |
| `in:Downloads` | 路径中包含文件夹名。值有空格时使用 `in:"Application Support"`。`folder:` 是别名。 |
| `cloud:dropbox` `云盘:百度网盘` | 云盘服务筛选。支持 `icloud`、`dropbox`、`onedrive`、`gdrive`、`box`、`baidu` 和 `nutstore`，也支持 `CloudStorage` 中的文件夹名。`cloud:any` 查看所有云盘，`cloud:none` 排除云盘。 |
| `>100mb` `<=2gb` | 文件大小。支持 `b`、`kb`、`mb`、`gb` 和 `tb`。`>`、`<` 不包含边界，`>=`、`<=` 包含边界。 |
| `after:2024-03` `before:2025` | 修改日期。支持 `YYYY`、`YYYY-MM` 和 `YYYY-MM-DD`，分隔符也可以使用 `/` 或 `.`。 |
| `"会议记录"` | 精确短语。整段加引号时，`"会议：10:30"` 中的冒号按普通文字搜索。筛选值也可单独加引号，如 `name:"会议 记录"`。 |

`type:` 和 `is:` 是 `kind:` 的别名，`since:` 是 `after:` 的别名，`until:` 是 `before:` 的别名。简体和繁体筛选键都支持，包括 `类型:`、`檔名:`、`副檔名:`、`資料夾:`、`雲端:` 和 `之後:`。搜索框里的 **?** 按钮会用当前界面语言列出可用写法。

## 保存搜索与智能合集

在「搜索」中输入搜索词、选择文件类型，或同时使用两者。例如，输入 `invoice after:2025`，选择「PDF」，按「最新」排序。点击「保存搜索」，为规则命名并核对筛选条件和排序。

- 「保存到」默认选中「已保存的搜索」，以后可在搜索框下方一键重开。「按意思」搜索也保存在这里，必须填写搜索词。
- 在「已保存的搜索」旁点击「导出 JSON」，下载 `lumen-saved-searches.json`。这份 UTF-8 备份（`lumen-finder.saved-searches` v1）包含每条搜索的名称、搜索词、文件类型、排序和「按意思」设置，不含本机 ID、搜索历史和结果。列表为空时，导出按钮禁用。
- 点击同一区域的「导入 JSON」恢复备份。文件无法读取、JSON 语法错误或格式、版本不受支持时，整份文件都不会写入。文件内每个名称只保留第一条有效搜索。导入后会显示新增、重名跳过和无效跳过的数量，如有保存失败也会单独列出。
- 已保存的搜索名称必须唯一。Lumen 去除首尾空白后，按 Unicode NFC 规范化名称并区分大小写。已有同名搜索时，导入项计入重名跳过，原记录保持不变。这也适用于另一窗口在导入期间抢先保存的同名搜索。手动新建或改名时，如果名称已被占用，Lumen 会提示你换一个名称。
- 关键词搜索或仅按文件类型筛选时，可以选择「智能合集 · 我的合集」。在「合集」中点击卡片查看当前匹配的文件，点击「在搜索中打开」可恢复搜索词、文件类型和排序。
- 在「合集」页面点击「导出合集 JSON」，可以下载所有已命名智能合集的可迁移备份。文件包含名称、搜索词、文件类型筛选和排序，不包含本机 ID。点击「导入合集 JSON」可在另一台设备恢复。Lumen 会校验带版本的 JSON 结构并跳过无效项目。已存在同名合集会跳过，原合集不会被覆盖。没有已命名合集时，导出按钮会禁用。
- 打开内置智能合集或「我的合集」中的任一合集，点「复制 Markdown 清单」，即可按显示顺序复制筛选后的文件。每个文件占一项（`- 文件名 — /完整路径`），文件名和路径中的 Markdown 特殊字符都会转义。即使匹配总数更多，也只复制当前列表显示的文件（最多 300 个）。列表为空时，按钮会禁用并显示提示。
- 搜索框下方的「最近搜索」会在本机保留最近 20 条搜索条件。搜索框聚焦且为空时，还会显示可点击的最近搜索建议。重复条件会合并并移到最前，可以一键重跑、删除单条或清空全部。重启后仍会恢复关键词、文件类型、排序和按意思搜索模式。
- 点击「最近搜索」旁的「最近与常用」即可重新打开文件。本机配置最多保留最近打开的 50 个不同文件的路径、打开次数和上次打开时间。「最近打开」按时间倒序排列，「常用文件」按打开次数降序排列，次数相同的文件按最近打开时间排序。只统计成功打开的操作，包括快捷面板里的打开操作。重开时若文件已移走或外置磁盘未连接，会显示相应提示。可移除单条或清空打开记录，原文件、搜索历史和侧栏活动记录均不受影响。
- 「最近打开」按上次打开时间所在的本地日历日分组。「今天」「昨天」各自成组，「本周」指含今天在内的近 7 个日历日中除去今昨的 5 天（2 至 6 天前），跨周一也不重置。「更早」指 7 天前及以前。组头只统计符合当前搜索和筛选条件的文件，空组自动隐藏。「常用文件」仍按打开次数排列，不分组。
- 在「最近打开」或「常用文件」中点「复制 Markdown 清单」，即可按显示顺序复制符合当前搜索和筛选条件的所有文件。每项包含文件名和完整路径（`- 文件名 — /完整路径`），自动转义 Markdown 特殊字符，省略分组标题。没有可见文件时，按钮会禁用并显示提示。
- 点击搜索结果或「最近与常用」中文件旁的星标即可收藏或取消收藏。也可以将焦点移到搜索结果上，按 `Shift+F10` 打开菜单。在「最近与常用」旁点击「收藏文件」，即可打开文件或取消单项收藏。本机设置按完整路径去重，最多保留 100 个文件，最近收藏的排在前面。达到上限时需先取消一项收藏。文件移走或磁盘离线时仍会保留收藏，可手动移除。
- 在侧栏「合集」页或搜索框下打开「收藏文件」或「最近与常用」，在「智能合集」中组合文件类型、修改时间和大小。每个选项的数量都计入另外两项筛选、路径搜索和适用的收藏分组。选择「全部类型」「不限修改时间」或「不限大小」可单独解除一项筛选。
- 点「保存合集」，输入不重复的名称并点「保存」。应用会在本机保存条件，包括搜索文字首尾的空格。例如，可保存本周修改且不小于 100 MiB 的文档。重启后仍可使用，新符合条件的文件会自动出现。
- 在侧栏「已保存的文件合集」中，点名称重开保存时的列表，点星标或时钟旁的数量分别查看匹配的收藏或最近文件。分组条件（包括「未分组」）只用于收藏。分组改名或删除后，原名称匹配的收藏数为零，直到再次出现同名分组。
- 打开已保存的合集后，可点「重命名合集」，或在三秒内点两次「删除合集」。删除合集会保留文件、收藏和历史记录。若其他窗口已更改合集，请核对刷新后的列表再重试。
- 按修改时间筛选时，「今天」「本周」（从周一开始）和「本月」按本地日历计算，范围可以重叠。「本月以前」显示更早的文件。「大文件」包括恰好 100 MiB 及以上的文件。列表仅读取修改时间和大小，不读取文件内容。磁盘离线等原因导致信息不全时，仍按文件名归类，缺少的属性不参与时间或大小筛选。
- 在「收藏文件」中点「新建分组」，输入名称后点「保存」。用每条收藏旁的菜单把它移入一个分组，或选「未分组」将它移出。分组名称与归属保存在本机。旧版没有分组的收藏、新收藏和从 TXT 或 Markdown 导入的路径都默认归入「未分组」。
- 在「收藏文件 → 导出分组」中保存 `lumen-favorite-groups.json`（UTF-8，`lumen-finder.favorite-groups` v1）。备份的 `groups` 数组保存所有命名分组的名称（`name`）及组内完整路径（`paths`），包括空组和被筛选隐藏的分组，不含「未分组」和文件内容。没有命名分组时禁用导出。
- 点「导入分组」合并备份。文件无法读取、JSON 语法错误、格式或版本不受支持时拒绝整个文件。组名为空、含控制字符或任一路径不合法时，该组无效。路径须为绝对路径，不能含空路径段、`.` 或 `..` 路径段。组名去除首尾空白并按 Unicode NFC 规范化后区分大小写。已有同名组或文件内先出现的有效同名组优先，后续重名组连同路径一起跳过。
- 原收藏顺序及已有分组归属不变，未分组收藏可加入新组。新路径按备份顺序追加，收藏总数上限为 100。同一路径归先匹配的组，分组可为空。结果分别统计新增、重名跳过、无效的分组数，以及已分组、跳过、超限的路径数。相同的超限路径只计一次超限。
- 每次点击「导入分组」只接受一次文件选择。取消、选完文件或开始下一次分组导入或导出后，Lumen 会忽略旧窗口传回的选择。刷新后可以立即重试，无需等待旧文件或列表读取完毕。
- 从点击「导出分组」或「导入分组」起，包括选择文件期间，只要当前窗口刷新收藏，Lumen 就会取消待处理的操作。即使列表看起来没变，或更改后又恢复原状，也会取消。下载或合并前，Lumen 还会将完整的收藏列表和分组与已保存的数据核对。看到「收藏已刷新」或「收藏已变化」时，请核对列表后重试。
- 选择文件、读取文件或核对列表时关闭「收藏文件」会取消本次操作。保存一旦开始，关闭窗口就无法撤销。
- 在浏览器预览中，各标签页通过 Web Locks 依次保存收藏。浏览器不支持 Web Locks 时，Lumen 会在写入后立即复查是否被覆盖，但无法发现所有冲突，建议一次只在一个标签页编辑收藏。
- 在列表上方选「全部」「未分组」或具名分组，还可叠加文件名或路径筛选，仅导出当前显示的文件。选中具名分组后可点「重命名」，或点「删除分组」并在三秒内再次确认。删除分组后，组内收藏回到「未分组」，收藏和原顺序全部保留。要清空收藏或清理失效收藏，请解除分组和三项合集筛选，并清空筛选文字。
- 在重命名或确认删除期间，如果其他窗口更改了分组，Lumen 会取消本次操作并提示「收藏已变化」。请重新选择分组，核对组内收藏后再试。
- 默认按「添加顺序」显示，新收藏排在前面。可切换到「名称 A–Z」按文件名排序。排序偏好会保存在本机，切回添加顺序即可恢复原顺序，包括导入清单中的顺序。
- 打开「收藏文件」时，还会检查路径是否存在，不读取文件内容。清除全部筛选后，点「清理失效收藏」，三秒内再点一次确认。应用会复查标有「路径失效」的收藏，跳过离线磁盘。检查失败或失效路径有变化时，不移除任何收藏。关闭弹窗或变更收藏列表前，点「撤销清理」可将收藏恢复到原位置和原分组。如果其他窗口在清理成功后新增收藏，应用会保留新列表并停用撤销。此操作不会删除文件。
- 在「收藏文件」中点「清空全部收藏」，三秒内再点一次确认。等待确认超时或关闭弹窗即可取消。清空后，点「撤销清空」可恢复全部收藏的原顺序与分组。关闭弹窗、新增收藏或更改分组后，撤销按钮会消失。如果其他窗口在清空成功后新增收藏，应用会保留新列表并停用撤销。清空收藏不影响原文件和历史记录，清空历史也会保留收藏。
- 打开「收藏文件」或「最近与常用」后，输入文件名或路径的任意片段即可筛选。筛选不区分大小写，首尾空格也参与匹配。输入框旁显示匹配数和总数。按 `Tab` 可移到文件操作按钮。每按一次 `Esc`，依次清除已启用的筛选文字、智能合集和分组。筛选清除后，按 `Esc` 关闭弹窗。清除筛选后才会显示清空整个列表的按钮。
- 在「收藏文件」中，点「复制 Markdown 链接」可复制以文件名为链接文字、指向本地 `file:///` 地址的清单。点「导出文本」可下载 `lumen-favorites.txt`（UTF-8，每行一个完整路径）。含换行符的路径会写成带引号的 JSON 字符串。两种操作都只按当前顺序导出显示的文件。没有可导出的文件时会显示提示并禁用两个按钮。筛选和导出均不改变已保存的顺序和星标。
- 在「收藏文件 → 导入清单」中，粘贴任一种导出内容，或点「选择文件」载入本地 UTF-8 TXT 或 Markdown 清单。核对或编辑文本后点「加入收藏」。即使正在筛选，也会保留全部原有收藏及其顺序，再按清单顺序追加新路径。结果分别统计新增、跳过（无效行或完整路径重复）、超限（超过 100 条上限的不同路径）数量。空行不计。导入不会打开清单中的文件，也不会更改「最近与常用」。

点击已保存搜索旁或合集详情中的「编辑」，即可重命名或修改条件。连续点击两次「删除」确认移除。规则保存在本机，重启后仍可使用，每次打开时根据当前索引重新匹配。删除规则不会删除文件。

## 快捷键

| 快捷键 | 操作 |
|---|---|
| `⌥ Space` | 全局打开快速搜索小窗，可在设置中更改。 |
| `↑` `↓` | 移动结果选择。 |
| `Return` | 打开选中的文件。 |
| `⌘ Return` | 在 Finder 中显示选中的文件。 |
| `Space` | 在主搜索中切换焦点行的选择状态。在快速搜索小窗中预览焦点结果。 |
| `⇧ Space` | 在搜索框或结果行快速查看。 |
| `⇧ ↑` `⇧ ↓` | 在主搜索中把一段结果加入选择。 |
| `⌘`/`Ctrl`-点按、`Shift`-点按 | 切换结果，或把一段结果加入选择。 |
| `⌘A` / `Ctrl+A` | 主搜索结果行获得焦点时选择当前已加载的全部结果。 |
| `⌘C` | 按结果顺序复制所选路径，每行一条。未勾选时复制焦点路径。搜索框中有选中文字时优先复制文字。焦点在主搜索结果行时也可按 `Ctrl+C`。 |
| `⌘K` | 在主窗口聚焦搜索框，在快速搜索小窗中展开或收起所选结果的**操作**菜单。 |
| `⌘1`–`⌘9` | 在主窗口切换页面。 |
| `⌘1`–`⌘7` | 在快速搜索小窗按从左到右的顺序选择类型。`⌘1` 显示已加载的全部结果。 |
| `⌘Y` | 在快速搜索小窗中快速查看。 |
| `⌘O` | 在主窗口中打开当前搜索。 |

用 `⌥ Space` 打开**快速搜索**，点按结果列表上方的类型，或用 `⌘1` 到 `⌘7` 依次选择「全部」「文件夹」「文档」「图片」「音频视频」「代码」「其他」。也可以按 `Tab` 聚焦当前类型，再用 `←` / `→` 切换。在同一小窗中更改搜索词或清空搜索词查看最近文件，都会保留所选类型。筛选后没有匹配项时，点「显示当前全部结果」即可取消筛选并保留搜索词。

各类型的数量随当前批次更新，只统计已加载的最多 8 条搜索结果或 6 个最近文件。切换类型保留原顺序，不发起新搜索。`⌘O` 在主窗口打开完整查询，不携带小窗的类型筛选。标记为文件夹的项目不受扩展名影响。当前原生索引仅返回文件，因此「文件夹」通常为 0。文件扩展名不区分大小写，压缩包、设计文件和未知类型归入「其他」。

在快速搜索小窗中，按 `⌘K`、点按**操作**或右键点按结果，用方向键选择打开、在访达中显示、复制路径或快速查看，再按 `Return` 或空格执行。按 `Esc` 只关闭菜单，保留搜索内容。外置磁盘未连接时仍可复制路径。

主窗口结果工具栏会显示已选数量。空选择时批量操作不可用。「按类型分组」会在每个类型标题下保留原有结果顺序，标题可获得键盘焦点并报告展开或折叠状态。**复制所选路径**、**导出 Markdown**、**导出 CSV** 和 **清空选择** 都支持一个或多个结果。在列表和分组视图中，加载下一页时键盘焦点会停留在同一文件上，已选文件也会保留。改变搜索词、筛选条件、排序或搜索模式会清空选择。

两种清单都按结果顺序列出所选路径，同一路径只列一次，列名跟随界面语言，时间使用 UTC。CSV 会在可能被电子表格当作公式的文件名前加英文单引号。复制路径可获得原文。

应用首次启动默认使用 English。设置可切换 English、简体中文、繁體中文或“自动”。选择会持久化，并同时用于主窗口、快速搜索小窗和菜单栏。

## 安装

### Homebrew

安装前请先查看 [Cask 状态](#已知限制)。项目 tap 使用带版本标签的 GitHub Release 中的 DMG。Cask 保留 macOS 隔离标记，下面的首次打开说明同样适用于 Homebrew。

```bash
brew tap lyinet/lumen-finder https://github.com/lyinet/lumen-finder
brew install --cask lumen-finder
```

### DMG

当 Release 资产发布后，从 [GitHub Releases](https://github.com/lyinet/lumen-finder/releases) 下载 DMG，并把 `Lumen.app` 拖入“应用程序”。当前构建尚未经过 Apple 公证。若 macOS 拦截首次打开，请进入 **系统设置 → 隐私与安全性**，在 Lumen 的提示旁选择 **仍要打开**。

Lumen 需要 macOS 11 或更高版本。完全磁盘访问权限不是必需项，但如果你希望扫描桌面、文稿、下载、iCloud 云盘或外置硬盘而少遇到单独授权提示，建议开启。

### 从源码构建

引擎和 CLI 使用 Cargo。macOS 应用还需要 Xcode 命令行工具、Tauri CLI 和 Swift 辅助程序。辅助程序在构建时生成，仓库中不保存编译好的文件。

```bash
xcode-select --install
curl https://sh.rustup.rs -sSf | sh
cargo install tauri-cli --version "^2" --locked
git clone https://github.com/lyinet/lumen-finder.git
cd lumen-finder
```

为当前 Mac 构建单架构应用。

```bash
T=$(rustc -vV | sed -n 's/^host: //p')
mkdir -p app/src-tauri/binaries
swiftc -O -target "$(uname -m)-apple-macos11" app/ocr/main.swift -o "app/src-tauri/binaries/lumen-ocr-$T"
cargo build --locked --release -p lumen-cli
cp target/release/lumen "app/src-tauri/binaries/lumen-$T"

cd app/src-tauri
cargo tauri dev
APPLE_SIGNING_IDENTITY=- cargo tauri build --config '{"bundle":{"createUpdaterArtifacts":false}}' -- --locked
```

[构建工作流](.github/workflows/build.yml) 用 `lipo` 合并 arm64 和 Intel 版辅助程序与 CLI。拉取请求、向 `main` 推送和手动运行会生成 **Lumen-macos-universal**，其中包含通用 DMG 和 Alfred 工作流。预览构建对 DMG 内的应用使用 ad-hoc 临时签名，跳过 Apple 公证和更新包签名。

只有向上游仓库推送与应用版本一致的标签才能发布。即使应用使用临时签名，正式发布也必须通过更新包验签。密钥配置、资产检查和 Homebrew 重试方法见[发布指南](docs/releasing.md)。

在仓库根目录使用 Node.js 24、Python 3.11+ 和 Rust 运行跨平台检查。

```bash
for check in scripts/check-*.mjs; do node "$check" || exit 1; done
python3 -B -m unittest discover -s scripts/ci -v
cargo test --locked --workspace -- --test-threads=1
```

应用构建和 OCR 辅助程序需要 macOS。首次构建时，Cargo 必须能够下载锁定的依赖。

## CLI 和集成

应用包中包含 `Lumen.app/Contents/MacOS/lumen`。CLI 命令如下。

```bash
lumen scan [ROOT ...]
lumen search "合同" kind:pdf
lumen content
lumen ask "北海道旅行的雪景视频"
lumen stats
lumen dupes
lumen --json search 发票
lumen --version
```

`lumen ask` 需要打包的 `lumen-ocr` 辅助程序和可用的 macOS 语言模型。`--json` 适合自动化处理。Raycast 源码和 Alfred 工作流调用同一个 CLI。应用也支持 `lumen://search?q=…`、`lumen://ask?q=…` 和 `lumen://quick?q=…`。

Raycast 和 Alfred 集成兼容 Lumen `0.9.2+`。它们会把原始查询交给同一个 CLI 解析器，因此名称、拼音、文件夹、正文、类型、大小和日期筛选都会保留 CLI 的结果顺序。查询失败时，终端和集成诊断都使用 `lumen: ...` 错误前缀。安装和排查步骤见[集成指南](docs/integrations.md)。

安装 Lumen 后，可在本仓库根目录运行三入口自检。它会检查已安装的 CLI 版本、`--json` 输出和 Alfred Script Filter 输出，不会扫描文件夹。

```bash
node scripts/verify-install.mjs
# 或：LUMEN_BIN=/Applications/Lumen.app/Contents/MacOS/lumen node scripts/verify-install.mjs
```

## 常见问题

<details>
<summary><b>首扫还没完成时可以搜索吗？</b></summary>

可以。首批文件记录提交后，就能按名称和元数据搜索，扫描会继续进行。正文提取、OCR 和按意思索引是独立的后台阶段，可以稍后完成。
</details>

<details>
<summary><b>为什么云端文件有记录，却搜不到正文？</b></summary>

Lumen 可以保留仅在线的 iCloud 和云盘文件名及元数据，但不会打开它们。你在 Finder 中打开此类文件时，macOS 可能会下载文件。文件下载到本机后，如果开启相应搜索选项，下一次扫描就可以读取它。
</details>

<details>
<summary><b>为什么建议开启完全磁盘访问权限？</b></summary>

macOS 可能保护桌面、文稿、下载、iCloud 云盘和已挂载卷。打开 **系统设置 → 隐私与安全性 → 完全磁盘访问权限**，开启 Lumen，并在 macOS 提示时重新打开应用。Lumen 设置中有打开对应页面的按钮和操作指引。
</details>

<details>
<summary><b>Lumen 会把文件发送出去吗？</b></summary>

不会上传文件数据或索引。联网路径只有 [隐私说明](docs/PRIVACY.md) 中的更新检查，以及可选的 Apple 语言模型资源请求。你可以在设置中关闭更新检查。
</details>

<details>
<summary><b>Lumen 把数据放在哪里？</b></summary>

| 路径 | 内容 |
|---|---|
| `~/Library/Application Support/app.lumen.desktop` | SQLite 索引和保存的设置 |
| `~/Library/Logs/app.lumen.desktop/Lumen.log` | 本地日志 |
| `~/Library/Caches/app.lumen.desktop` | 缓存 |
| `~/Library/WebKit/app.lumen.desktop` | 网页视图数据 |
| `~/Library/Preferences/app.lumen.desktop.plist` | macOS 偏好设置 |
| `~/Library/LaunchAgents/Lumen.plist` | 开机启动项，开启后才存在 |

日志可能包含文件和文件夹路径，向 Issue 附件日志前请先检查内容。
</details>

<details>
<summary><b>怎样卸载 Lumen？</b></summary>

使用 Homebrew 时运行 `brew uninstall --zap --cask lumen-finder`。手动卸载时退出 Lumen，从“应用程序”移除应用，关闭“开机时启动”，再按上表删除目录即可清理索引和本地设置。
</details>

## 性能证据

当前有界基准使用合成 SQLite 索引和隔离 Linux 运行环境。5 万行规模下，11 项查询在三轮测试中的预热 P95 都达到 120 ms 目标以内，记录到的最慢首次查询为 1,111 ms。该测试不代表真实 Mac、物理文件扫描、大型 OCR 队列或 30 万行结果。30 万行目标和最终 macOS 测量仍待完成。完整条件与原始数据见 [docs/search-performance.md](docs/search-performance.md)。

## 架构

```text
app/ui              原生 JavaScript 和 CSS，带浏览器预览
app/src-tauri       Tauri 2 外壳、窗口、菜单栏、快捷键和 Finder 操作
crates/lumen-core   扫描、监听、SQLite WAL、FTS5、拼音、正文和 OCR 队列
crates/lumen-cli    命令行与集成入口
```

设计细节见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)，产品计划见 [docs/PRODUCT.md](docs/PRODUCT.md)。

## 参与贡献

欢迎提交 Issue 和 PR。引擎采用 MIT 许可证，测试可在 Linux 和 macOS 上运行。报告行为或性能问题时，请附上运行的命令和平台。

## 许可证

Lumen 采用 MIT 许可证，详见 [LICENSE](LICENSE)。主要第三方依赖及这份离线许可证快照的核验限制见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

<p align="center"><sub>MIT License · Made with Rust 🦀</sub></p>
