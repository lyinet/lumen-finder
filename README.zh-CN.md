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

Lumen 是一款以键盘操作为主的 macOS 文件搜索工具，面向你创建、下载和保存的文件。它在本机建立文件名、文件夹和受支持文档正文的索引，并在文件变化后持续更新。中文文件名支持拼音全拼和拼音首字母。

## 发布状态

`0.9.2` 是尚未发布的候选版本。仓库包含源码、预览资产和暂存的 Homebrew Cask，目前没有经过验证和公证的正式下载包。详见[变更记录](CHANGELOG.md)、[候选版本说明](docs/release-notes-v0.9.2.md)和[已知限制](#已知限制)。

**规划文档** · [v1.0 里程碑与限制](docs/v1.0-plan.md#简体中文) · [Mac 真机清单](docs/v1.0-qa.md#简体中文) · [升级路径](docs/v1.0-upgrade.md#简体中文)

## 已知限制

- **Mac 真机验证尚未完成。** 菜单栏、文件监听、外置硬盘、Vision OCR、按意思搜索、VoiceOver 和应用内更新仍需在 macOS 上实测。
- **性能证据有明确范围。** 已公布数字来自 Linux 合成 SQLite 测试。实际文件遍历和 30 万条记录的目标仍待验证，详见[性能基准说明](docs/search-performance.md)。
- **安装仍处于暂存阶段。** Developer ID 签名和 Apple 公证尚未完成。Cask 版本为 `0.9.2`，但 SHA-256 仍属于上一份 DMG。等发布 CI 验证匹配的 DMG 后再使用 Homebrew。
- **按意思搜索仍是测试版。** macOS 可能请求下载 Apple 语言模型，应用构建还需要随应用提供的 macOS 辅助程序。

**Mac 真机验证** · [English](docs/qa-checklist.md#english) · [简体中文](docs/qa-checklist.md#简体中文) · [繁體中文](docs/qa-checklist.md#繁體中文)

## 快速找到文件

### 扫描期间就能搜索

- 按文件名和父文件夹的子串、英文、中文、拼音全拼或拼音首字母搜索。文件名中的拉丁字母不区分重音。
- 首批扫描记录提交后即可开始搜索。正文提取、OCR、语义索引和文件监听更新使用可取消的独立后台任务继续进行。
- 后台读取完成后，可以搜索受支持的文档正文。读取器支持纯文本、RTF、HTML、Office Open XML、OpenDocument、EPUB 和 PDF 文字层。可选的 Apple Vision OCR 支持图片和扫描版 PDF。
- **按意思搜索**使用本机语义处理，这是测试版功能。混合排序会让强关键词匹配和精确文件名匹配保持较高位置。

### 用快速搜索直接执行下一步

按 `⌥ Space` 打开全局快速搜索小窗。搜索框为空时会显示置顶或已保存的搜索，以及最多 8 个最近打开的文件。输入查询词即可搜索，点选文件类型，或按 `⌘O` 在主窗口打开查询。

选中文件后按 `⌘K`、右键点按或点击「操作」按钮打开操作菜单。菜单可以「打开」「在访达中显示」「复制路径」或「快速查看」。外置硬盘未连接时仍可复制已保存的路径。最近文件可以置顶、上移、下移、取消置顶或从最近记录中移除。选中已保存的搜索后，可以运行、置顶或取消置顶它。

快速搜索在筛选时保留当前类型和结果焦点。没有占用数字快捷入口时，`⌘1`–`⌘7` 可选择显示的类型筛选。`Esc` 关闭操作菜单、从已保存搜索返回，或从空面板关闭快速搜索。

### 使用筛选条件搜索

普通文字可以与筛选条件组合。搜索栏的 `?` 按钮会按当前界面语言列出可用写法。

| 写法 | 含义 |
|---|---|
| `invoice` `合同` `hetong` `ht` | 匹配文件名、父文件夹或拼音字段。 |
| `name:invoice` | 只匹配文件名。 |
| `kind:pdf` | 按类型筛选，例如 `document`、`spreadsheet`、`presentation`、`pdf`、`ebook`、`audio`、`video`、`image`、`archive` 或 `design`。也支持 `doc`、`sheet`、`slides`、`music`、`photo` 和 `zip` 等别名。 |
| `ext:key` | 按扩展名筛选，不带开头的点号。 |
| `in:Downloads` | 匹配文件夹路径。含空格的值请加引号，`folder:` 是别名。 |
| `cloud:dropbox` | 按云服务筛选。使用 `cloud:any` 或 `cloud:none` 进行广义云盘筛选。 |
| `>100mb` `<=2gb` | 按大小筛选，支持 `b`、`kb`、`mb`、`gb` 和 `tb`。 |
| `after:2024-03` `before:2025` | 按修改日期筛选，支持 `YYYY`、`YYYY-MM`、`YYYY-MM-DD`，分隔符可用 `/` 或 `.`。 |
| `"meeting notes"` | 匹配完整短语。筛选值也可以加引号，例如 `name:"meeting notes"`。 |

`type:` 和 `is:` 是 `kind:` 的别名，`since:` 是 `after:` 的别名，`until:` 是 `before:` 的别名。支持简体中文和繁體中文筛选键。

## 保存常用搜索与合集

### 用已保存搜索处理重复任务

把查询词、文件类型、排序方式和可选的「按意思搜索」模式保存为命名搜索。已保存搜索会留在本机，重启后仍可编辑、复制或删除。

- 在主窗口或快速搜索中打开已保存搜索。运行记录会保存在本机，因此列表可以按原始顺序、最近使用或使用次数排序。
- 置顶搜索后，可用 `⌘1`–`⌘9` 或 `Ctrl+1`–`Ctrl+9` 运行前九个置顶项。用箭头调整置顶组顺序。按使用情况排序时，置顶项仍保留自己的快捷键编号。
- 按名称、查询文字、是否置顶、使用次数或最近使用范围筛选。筛选条件可以叠加，并保留行操作和快捷键行为。
- 用批量操作置顶或取消置顶所有匹配行。把可见清单复制为 Markdown，导出可见清单或全部搜索为 JSON，也可以导入兼容的 JSON 备份。导入副本会使用新的 ID，默认不置顶，也不会带入本机使用记录。
- **删除可见项（n）** 包括所有匹配的已保存搜索，也包括需要滚动才能看到的条目。未筛选时范围为整个列表。核对条数后，在 3 秒内再次点击确认删除。更改筛选或排序会取消确认。如果另一窗口更改了待删除的搜索，整批删除会取消。删除不会影响文件，筛选和排序保持不变，剩余置顶项的快捷键会重新编号。
- 最多可新增 1,000 条已保存搜索。超过这个数量的既有列表仍可编辑。

### 用智能合集管理动态文件集合

可以把关键词或文件类型规则保存为命名智能合集。在「合集」中打开它即可查看当前匹配文件，复制当前显示的 Markdown 文件清单，编辑或删除规则，或者用「在搜索中打开」把条件恢复到搜索栏。命名智能合集支持导出和导入带版本的 JSON。

「规则预览」显示匹配文件总数，并按所选排序列出前 3 个文件及完整路径。暂停输入或更改文件类型、排序后，预览会自动更新。在搜索页的「保存到」中选择「智能合集 · 我的合集」也可以预览。筛选条件有误时，编辑器会指出具体哪一项需要修正。要按原文搜索，可用双引号括起来，例如 `"draft:2027"`。即使当前没有匹配文件，也可以先保存规则，等待文件出现。预览或取消编辑不会更改已保存的合集。

「收藏文件」和「最近与常用」也支持已保存的文件合集。可以组合路径或文件名、文件类型、修改日期、大小，以及「收藏文件」中的分组条件。索引刷新后，新匹配文件会出现。这些规则保存在本机，重命名或删除时不会影响文件本身。

### 重新打开最近处理的文件

「最近与常用」会记录成功打开的文件，最多保留 50 个不同路径，也包括从快速搜索打开的文件。在完整列表中，点击文件旁的「置顶」或「取消置顶」，即可让置顶文件在最近、常用、名称和大小视图中保持优先显示。置顶状态会保存在本机，也会在快速搜索中优先显示。可以移除一条记录或清空历史。

完整列表的「搜索范围」默认为「文件名或路径」，按字面匹配路径中任意位置的关键词，忽略大小写。也可以缩小搜索范围。例如，输入 `report` 时，「仅文件夹路径」会匹配 `/Reports/April.pdf`，「仅文件名」会匹配 `/April/Report.pdf`。计数 `3 / 12` 表示最近的 12 个文件中有 3 个符合全部筛选条件。

搜索框有内容时，点击「清除搜索」（×）或按 Esc 只清除关键词，保留搜索范围、其他筛选、排序和分组。「清除筛选」还会重置搜索范围和其他筛选。选择「文件名或路径」「全部扩展名」「全部状态」「全部文件名」「全部长度」「全部首字符」「全部时间」「全部打开次数」和「全部文件夹」后可保存合集。搜索不会改写历史。

完整列表默认按「最近使用」排序，并按本地日期分组。「常用文件」按打开次数排序。切换排序不会改写历史，重新打开列表会恢复默认排序。

「名称 A–Z」按文件名排序，例如 `file2.pdf` 排在 `file10.pdf` 前面。「大小从大到小」会把大小未知的文件排在零字节文件之后。这两种方式默认对全部可见文件排序，开启「按日期分组」后改为在每个日期组内排序。排序值相同时，最近打开的文件排在前面。

复制和下载都只包含当前可见文件，保留搜索、文件名首字符、文件名长度、文件名重复情况、文件可用状态、所在文件夹、文件类型、扩展名、大小、修改时间、最近打开时间、打开次数范围等条件叠加后的显示顺序，包括各日期组内的排序。空历史和筛选零匹配会显示不同提示，两种情况下都会禁用复制和下载，不改动剪贴板，也不创建文件。操作成功后会显示文件数，不会修改源文件、收藏或最近记录。

- 「复制纯文本清单」每个文件占一行，不含表头或日期分组标题。每行依次列出名称、完整路径、打开次数和最近打开时间（UTC），例如 `Notes.txt — /Demo/Notes.txt · 打开 2 次 · 2027-01-01T12:00:00.000Z`。制表符、回车、换行和反斜杠分别显示为 `\t`、`\r`、`\n` 和 `\\`。
- 「下载 TXT 文件」将相同的纯文本清单保存为 `lumen-recent-files.txt`。
- 「复制 Markdown 清单」每行列出一个文件的名称和完整路径，以 `- ` 开头。Markdown 标点会转义，制表符显示为 `&#9;`，换行显示为 `<br>`。勾选「包含打开次数和上次打开时间（UTC）」后，每行追加这两项，例如 `` - Notes\.txt — /Demo/Notes\.txt · 打开 2 次 · `2027-01-01T12:00:00.000Z` ``。
- 「下载 Markdown 文件」将同一份清单保存为 `lumen-recent-files.md`。上述选项仅用于 Markdown 复制和下载，每次打开弹窗时默认不勾选。
- 「复制 JSON 清单」的每项包含 `name`、`path`、`extension` 和 UTC ISO 8601 格式的 `lastUsed`。
- 「下载 JSON 文件」将相同的数组保存为 `lumen-recent-files.json`，每个可见文件对应一个对象。
- 选择「复制 TSV 清单」可将结果粘贴到电子表格。表头依次为 `name`（文件名）、`path`（完整路径）、`openCount`（打开次数）和 `lastOpenedUtc`（最近打开时间，UTC ISO 8601 格式）。每个文件占一行。制表符、回车、换行、反斜杠和双引号分别显示为 `\t`、`\r`、`\n`、`\\` 和 `\"`。可能被识别为公式的文件名前会加一个英文单引号。
- 「下载 TSV 文件」将相同的表头和数据行保存为 `lumen-recent-files.tsv`。提示中的文件数不含表头。
- 「复制 CSV 清单」的表头、字段顺序和可见顺序与 TSV 相同。字段统一使用双引号包裹，内部双引号会成对显示，逗号和换行也会安全保留。可能被识别为公式的文件名和路径前会加一个英文单引号。
- 「下载 CSV 文件」将与「复制 CSV 清单」相同的内容保存为 `lumen-recent-files.csv`。

下载的 Markdown、JSON、TSV、TXT 和 CSV 文件与对应复制操作生成的 UTF-8 字节完全一致，不添加 BOM。下载不会访问剪贴板。桌面版保存到「下载」文件夹，重名时自动加上 `-1` 等数字后缀，不覆盖已有文件。浏览器预览版为每次下载提供不同的建议文件名，保存位置由浏览器设置决定。

在完整列表中打开「全部扩展名」，可查看其他筛选条件下各扩展名的文件数。`.PDF` 和 `.pdf` 合并计数，`archive.tar.gz` 归入 `.gz`，`README`、`.profile` 等归入「无扩展名」。

「全部类型」显示保留其他筛选条件时，文档、图片、音频、视频、压缩包、代码、设计和其他各类的文件数。无法识别的格式归入「其他」。

在「文件名重复情况」中选择「同名文件」可找出全部最近记录中不同路径下的同名文件，选择「文件名唯一」可查看名称只出现一次的文件。例如，`/Work/Report.PDF` 和 `/Archive/report.pdf` 同名，即使筛选到 `/Work`，前者仍属于同名文件。

筛选时只比较完整文件名（含扩展名），不读取文件内容。比较时忽略大小写，将等价的 Unicode 写法视为相同。例如，`Straße.txt` 和 `STRASSE.TXT` 计为两个同名文件。列表和剪贴板均保留各条路径的原始写法。

各档计数表示保留其他条件、切换到该档后可见的文件数。即使零匹配，也可以选择「全部文件名」保留其他条件，或点击「清除筛选」恢复完整列表。关闭列表后，文件名重复情况筛选自动重置。

「文件名长度」默认选择「全部长度」，可切换为「短名（1–8）」「中名（9–20）」或「长名（21+）」。按原始文件名的 Unicode 码点数计算，包含空格、点号和扩展名，不含文件夹路径。例如，`/Work/📷123.jpg` 的文件名长度为 8，📷 算一个字符，单独的组合重音符号也算一个字符。

各档计数表示保留「文件名重复情况」等其他条件、切换到该档后可见的文件数。零匹配的档位仍可选。选择「全部长度」仅取消长度筛选，点击「清除筛选」恢复完整列表。长度筛选在关闭列表后重置，不会保存到合集。

「文件名首字符」默认选择「全部首字符」。字母按「A–F」「G–L」「M–R」「S–Z」分组，不分大小写。只看原始文件名的第一个字符，保留开头的空格，不做 Unicode 归一化。例如，`/Work/apple.pdf` 和 `Fox.txt` 属于「A–F」，`7days.txt` 属于「数字开头（0–9）」，`报告.pdf`、`Été.txt`、`.profile` 和以空格开头的文件名都属于「其他字符开头」。

各档计数表示保留搜索、文件名重复情况、文件名长度等其他条件，切换到该档后可见的文件数。零匹配的档位仍可选。选择「全部首字符」仅取消首字符筛选，点击「清除筛选」恢复完整列表。关闭列表后自动重置，首字符筛选不会保存到合集。

「大小」筛选会在其他条件生效后显示 `<1 MB`、`1–10 MB`、`10–100 MB` 和 `>100 MB` 各区间的文件数。区间使用二进制 MiB 边界，恰好 10 和 100 MiB 的文件归入前一个区间。计数为零的区间仍可选中，空结果会明确显示。选择「不限大小」或「清除筛选」即可恢复全部可见文件。大小筛选是临时视图，不会写入最近记录。

「最近打开时间」筛选默认显示「全部时间」，还包括「今天」、「最近 7 天」、「最近 30 天」和「更早」。各档计数沿用当前搜索、扩展名、修改时间和大小条件，并与可见列表一致。时间按本地日历边界计算，「今天」从本地午夜开始，「最近 7 天」包括今天和前 6 个本地日期，「最近 30 天」包括今天和前 29 个本地日期。选择只作用于当前视图，不会保存到合集，也不会写入最近记录。空历史和时间范围零匹配会显示不同提示。

「打开次数」筛选提供「全部打开次数」「1 次」「2–4 次」和「5 次以上」四档。各档计数沿用当前搜索、扩展名、大小、修改时间和最近打开时间条件，并与可见列表一致。选择只作用于当前视图，不会保存到合集，也不会写入最近记录。空历史和打开次数范围零匹配会显示不同提示，点击「清除筛选」即可恢复全部最近文件。

「所在文件夹」列出当前历史记录中文件的直接父目录。例如，选择 `/Reports` 会显示 `/Reports/April.pdf`，不包括子目录中的 `/Reports/Archive/March.pdf`。长路径可能缩略显示，鼠标悬停在已选文件夹上即可查看用于精确匹配的完整路径。

每项计数表示保留其他筛选条件、切换到该文件夹后可见的文件数。计数为零的文件夹仍可选择。「全部文件夹」只取消文件夹筛选。若刷新后所选文件夹的最后一条记录消失，列表会自动切回「全部文件夹」。

「文件可用状态」复用完整列表已有的路径检查。「全部状态」包括「存在」「缺失」「磁盘离线」和「无法核实」。只有确认路径不存在的文件才计入「缺失」。无法读取的路径归入「无法核实」，断开连接的磁盘上的文件归入「磁盘离线」。缺少大小或修改时间信息不会影响状态判断。

各档计数表示保留其他筛选条件、切换到该状态后可见的文件数。切换状态会同步更新其他筛选项的计数，不会再次检查磁盘或改写历史。选择只在当前列表中生效。选回「全部状态」可保留其他条件，即使零匹配也可点击「清除筛选」恢复全部记录。

尚未检查、正在检查和检查失败时，列表都会显示提示。结果返回前无法按具体状态筛选。检查失败后仍可使用「全部状态」，重新打开列表即可重试。

即使匹配数变为零，选中的扩展名也会保留。点击「清除筛选」即可显示全部最近文件，不改写历史。要保留其他筛选条件，选回「全部扩展名」即可。扩展名和所在文件夹筛选仅对当前视图生效。

清除所有筛选条件后，「清理失效记录」会显示文件已不存在的记录数。核对列表中标为「路径失效」的条目，点击按钮并在 3 秒内再次点击确认。Lumen 会重新检查路径并报告实际移除条数，保留离线磁盘上的记录和无法核实的路径。如果确认前打开记录或失效路径有变化，请核对刷新后的列表并重新确认。

### 保留一份小巧的收藏清单

点击搜索结果或最近文件旁的星标即可加入「收藏文件」。本机最多保存 100 个路径。可以创建分组，在分组之间移动收藏，按分组或路径筛选，并按添加顺序或名称排序。分组可以导出为带版本的 JSON，也可以导入分组，导出当前路径为文本或复制指向本地 `file:///` 地址的 Markdown 链接。失效路径清理会显示失效数量，报告移除了多少项以及保留了多少项离线收藏，并提供撤销步骤。清空全部也支持撤销，二者都不会删除原文件。

## 处理搜索结果

- 用复选框、`⌘`/`Ctrl`-点按、`Shift`-点按或空格选择结果。复制所选路径，或导出包含文件名、路径、字节大小和 UTC ISO 8601 修改时间的 Markdown 和 CSV。
- 按完整父文件夹路径分组查看已加载的结果，同时保留每组内部的原始搜索顺序。组头显示路径和数量，可以在分组与平铺结果之间切换。折叠分组不会移除其中已选的文件。没有结果时，搜索页仍会显示明确的空态提示。
- 选择「查找重复文件」，按大小和完整内容的 BLAKE3 哈希比较当前已加载结果。可以检查分组、复制路径或导出 Markdown 和 CSV。离线、仅在线和无法核验的文件会跳过。
- 清理重复文件前会重新检查文件身份、元数据和内容，再将选中的副本移到废纸篓。重复扫描可以停止，已完成的哈希会缓存。

## 配置范围、隐私与集成

默认扫描从用户主目录开始，并跳过系统位置、大部分 `~/Library`、应用、软件包、常见开发缓存和隐藏文件。设置可以添加根目录、选择首扫文件夹、排除文件夹，或排除 `*.log` 等文件模式。可以选择收录 iCloud 云盘、云盘同步文件夹和外置硬盘。仅在线文件仍会显示云盘或离线标记，不会被打开来读正文、做 OCR 或计算重复文件哈希。

新安装默认使用 English。设置可切换 English、简体中文、繁體中文或「自动」。选择会持久化，并应用于主窗口、快速搜索和菜单栏。设置还可以控制正文搜索、OCR、按意思搜索、后台工作、外观、快速搜索快捷键和更新检查。

索引、设置和日志都保存在本机。Lumen 没有遥测或分析代码，不会上传文件名、文件内容、OCR 结果或索引数据库。预期的联网路径只有可选的更新检查，它从 GitHub Releases 读取 `latest.json`，以及按意思搜索缺少语言模型时发起的 Apple 语言模型请求。详见[隐私说明](docs/PRIVACY.md)。

应用包中包含 `lumen` CLI。Raycast 和 Alfred 使用同一个解析器和相关性顺序，应用也接受 `lumen://search`、`lumen://ask` 和 `lumen://quick` 链接。

## 截图

<p align="center">
  <img src="docs/assets/demo.gif" alt="输入查询、用键盘移动当前结果并打开快速查看" width="88%">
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
<td><img src="docs/assets/hero.jpg" alt="主窗口搜索 contract，选中 PDF 并显示正文片段"><p align="center"><sub>文件搜索与正文片段</sub></p></td>
</tr>
</table>

截图和动画使用 `app/ui` 浏览器预览中的虚构示例文件，不包含真实文件路径。

## 快捷键

| 快捷键 | 操作 |
|---|---|
| `⌥ Space` | 打开快速搜索，可在设置中修改快捷键。 |
| `↑` `↓` | 移动结果或菜单项。 |
| `Return` | 打开文件或运行选中的已保存搜索。 |
| `⌘ Return` | 在访达中显示选中的文件。 |
| `Space` | 在主窗口选择结果，或在快速搜索中预览当前结果。 |
| `⇧ Space` | 从搜索框或结果执行快速查看。 |
| `⌘K` | 聚焦主搜索，或在快速搜索中打开操作菜单。 |
| `⌘C` / `Ctrl+C` | 复制已选路径。没有选择时复制焦点路径。 |
| `⌘1`–`⌘9` 或 `Ctrl+1`–`Ctrl+9` | 在搜索或快速搜索中运行编号的置顶搜索。 |
| `⌘O` | 在主窗口打开快速搜索中输入的查询。 |
| `Esc` | 关闭操作菜单、从已保存搜索返回，或关闭快速搜索。 |

## 安装与构建

### Homebrew

项目 Cask 仍在暂存阶段，校验值尚未与经过验证的 `0.9.2` DMG 匹配。请等待发布 CI 完成并更新[Cask 状态](Casks/lumen-finder.rb)后再安装。

```bash
brew tap lyinet/lumen-finder https://github.com/lyinet/lumen-finder
brew install --cask lumen-finder
```

### 已验证的 DMG 发布包

匹配的标签版本发布后，从 [GitHub Releases](https://github.com/lyinet/lumen-finder/releases) 下载 DMG，将 `Lumen.app` 移入“应用程序”，并按[已知限制](#已知限制)中的首次启动说明操作。当前候选构建尚未经过 Apple 公证。Lumen 需要 macOS 11 或更高版本。完全磁盘访问权限不是必需项，但扫描受保护文件夹或外置卷时更方便。

### 从源码构建

引擎和 CLI 使用 Cargo。macOS 应用还需要 Xcode 命令行工具、Tauri CLI 和 Swift OCR 辅助程序。辅助程序在构建期间生成，仓库不保存编译好的文件。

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

[构建工作流](.github/workflows/build.yml) 用 `lipo` 合并 arm64 和 Intel 辅助程序与 CLI。拉取请求、推送到 `main` 和手动运行会在 **Lumen-macos-universal** 下生成预览产物。预览构建使用 ad-hoc 应用签名，跳过 Apple 公证和更新包签名。

使用 Node.js 24、Python 3.11+ 和 Rust 运行仓库检查。

```bash
for check in scripts/check-*.mjs; do node "$check" || exit 1; done
python3 -B -m unittest discover -s scripts/ci -v
cargo test --locked --workspace -- --test-threads=1
```

应用构建和 OCR 辅助程序需要 macOS。首次构建需要访问 Cargo 锁定的依赖。

## CLI 与集成

应用包中包含 `Lumen.app/Contents/MacOS/lumen`。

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

`lumen ask` 需要打包的 `lumen-ocr` 辅助程序和可用的 macOS 语言模型。`--json` 适合自动化处理。[Raycast 源码](integrations/raycast)和[Alfred 工作流](integrations/alfred)调用同一个 CLI。安装和排查步骤见[集成指南](docs/integrations.md)。

安装 Lumen 后，可运行 `node scripts/verify-install.mjs` 检查已安装的 CLI 版本、JSON 输出和 Alfred Script Filter 输出，不会扫描文件夹。

## 常见问题

<details>
<summary><b>首扫还没完成时可以搜索吗？</b></summary>

可以。首批文件记录提交后就会出现名称和元数据结果。正文提取、OCR 和按意思搜索会在独立的后台阶段继续。
</details>

<details>
<summary><b>为什么云端文件有记录，却搜不到正文？</b></summary>

Lumen 可以保留文件名和元数据，不会打开仅在线文件。你在 Finder 中打开它时，macOS 可能会下载文件。文件变成本地文件后，开启相应选项并再次扫描即可读取。
</details>

<details>
<summary><b>Lumen 会把文件发送出去吗？</b></summary>

不会。文件数据和索引都留在本机。更新检查和可选的 Apple 语言模型请求见[隐私说明](docs/PRIVACY.md)。
</details>

<details>
<summary><b>Lumen 把数据放在哪里？</b></summary>

SQLite 索引、设置、缓存和 WebKit 数据位于 `~/Library` 下应用的 `app.lumen.desktop` 目录。日志可能包含文件和文件夹路径，分享问题报告前请先检查日志内容。
</details>

<details>
<summary><b>怎样卸载 Lumen？</b></summary>

使用 Homebrew 时运行 `brew uninstall --zap --cask lumen-finder`。手动卸载时退出 Lumen，从“应用程序”移除应用，关闭「开机时启动」，如果还要删除本地索引和设置数据，再移除应用的 `app.lumen.desktop` 目录。
</details>

## 性能证据

当前有界基准使用合成 SQLite 索引和隔离 Linux 运行环境。5 万行规模下，11 项查询在三轮测试中的预热 P95 都达到 120 ms 目标以内，记录到的最慢首次查询为 1,111 ms。该测试不代表真实 Mac、物理文件扫描、大型 OCR 队列或 30 万行结果。完整条件与原始数据见[docs/search-performance.md](docs/search-performance.md)。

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
