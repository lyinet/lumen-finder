# Changelog

All notable changes to Lumen are documented here. This project follows the structure of [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). The entries below describe repository work and do not by themselves mean that a tagged release or notarized DMG is available.

## [0.9.2] — Unreleased

### Added · 新增

- **Quick Search actions / 快速搜索操作 / 快速搜尋操作**
  **EN** Press ⌘K in Quick Search, click Actions or right-click a result. Use the arrow keys and Return or Space to open (↵), show in Finder (⌘↵), copy the path (⌘C) or use Quick Look (⌘Y). Esc closes the menu without clearing your search. Selected search text takes priority for ⌘C. You can still copy a path from a disconnected drive.
  **简** 在快速搜索中按 ⌘K、点按“操作”或右键点按结果。用方向键选择，按回车或空格执行打开（↵）、在访达中显示（⌘↵）、复制路径（⌘C）或快速查看（⌘Y）。Esc 只关闭菜单，保留搜索内容。⌘C 优先复制选中的搜索文字。外置磁盘未连接时仍可复制路径。
  **繁** 在快速搜尋中按 ⌘K、點按「操作」或右鍵點按結果。用方向鍵選擇，按 Return 或空白鍵來開啟（↵）、在 Finder 中顯示（⌘↵）、複製路徑（⌘C）或快速檢視（⌘Y）。Esc 只關閉選單，保留搜尋內容。⌘C 優先複製選取的搜尋文字。外接磁碟未連線時仍可複製路徑。

- **English-first documentation**
  **EN** The repository README is now English-first, with a synchronized Simplified Chinese version at `README.zh-CN.md`, a search syntax reference, keyboard shortcuts, installation steps, FAQ and release-status notes.
  **简** 仓库 README 现在以英文为主，并提供同步的 `README.zh-CN.md`、搜索语法、快捷键、安装步骤、常见问题和发布状态说明。
  **繁** 倉庫 README 現在以英文為主，並提供同步的 `README.zh-CN.md`、搜尋語法、快捷鍵、安裝步驟、常見問題和發布狀態說明。

- **Privacy statement**
  **EN** Added `docs/PRIVACY.md` with the local-index policy, the update-check path, the optional Apple language-model request and cloud-only file behavior in English, Simplified Chinese and Traditional Chinese.
  **简** 新增 `docs/PRIVACY.md`，用英文、简体中文和繁體中文说明本地索引、更新检查、可选的 Apple 语言模型请求和仅在线文件行为。
  **繁** 新增 `docs/PRIVACY.md`，以英文、簡體中文和繁體中文說明本機索引、更新檢查、可選的 Apple 語言模型請求和僅在線上檔案行為。

### Changed · 变更

- **Bulk indexing / 批量索引 / 批次索引**
  **EN** Scans now keep the search index triggers when the first insert falls within the last five rows of a batch. This saves the cost of rebuilding the triggers for small additions.
  **简** 扫描时，如果到批次的最后五条记录才首次尝试插入文件，Lumen 会保留搜索索引触发器，省去少量新增文件时重建触发器的开销。
  **繁** 掃描時，如果到批次的最後五筆記錄才首次嘗試插入檔案，Lumen 會保留搜尋索引觸發器，省去少量新增檔案時重建觸發器的開銷。

  **EN** If the first change in a scan batch is a new path, Lumen can insert it without preparing statements to update existing file versions.
  **简** 如果批量扫描中的第一处变化是新增路径，Lumen 可以直接插入记录，省去为已有文件准备版本更新语句的开销。
  **繁** 如果批次掃描中的第一處變化是新增路徑，Lumen 可以直接插入記錄，省去為既有檔案準備版本更新陳述式的開銷。

  **EN** Bulk scans now index short Chinese, Japanese and Korean terms as they add files. A single non-ASCII name or folder no longer makes Lumen reread the whole batch for these terms.
  **简** 批量扫描在新增文件时直接索引中日韩短词。即使个别文件名或文件夹名包含非 ASCII 字符，Lumen 也无需为此重读整批新增记录。
  **繁** 批次掃描在新增檔案時直接為中日韓短詞建立索引。即使個別檔名或資料夾名稱包含非 ASCII 字元，Lumen 也無需為此重讀整批新增記錄。

- **Excel rich text / Excel 富文本 / Excel 多格式文字**
  **EN** Lumen skips repeated UTF-8 checks when an Excel cell stores each ASCII character in a separate text run. The characters stay together in search results.
  **简** 当 Excel 单元格把每个 ASCII 字符存为独立文本段时，Lumen 会跳过重复的 UTF-8 校验。搜索结果中这些字符仍连在一起。
  **繁** 當 Excel 儲存格將每個 ASCII 字元存為獨立文字片段時，Lumen 會略過重複的 UTF-8 檢查。搜尋結果中這些字元仍會連在一起。

- **Excel headings / Excel 标题 / Excel 標題**
  **EN** Lumen now looks for plain and namespace-prefixed inline text together when scanning long stretches of Excel formulas. Sheet names such as `This` still stay out of search results.
  **简** 扫描 Excel 中的长段公式时，Lumen 现在会同时查找带命名空间前缀和不带前缀的内联文本。公式中引用的 `This` 等工作表名仍不会出现在搜索结果中。
  **繁** 掃描 Excel 中的長段公式時，Lumen 現在會同時尋找有無命名空間前綴的內嵌文字。公式中參照的 `This` 等工作表名稱仍不會出現在搜尋結果中。

- **Excel formula rows / Excel 公式行 / Excel 公式列**
  **EN** Lumen finds text faster in Excel worksheets with long groups of cross-sheet formulas between headings. It still skips formulas, cached results and text hidden in XML comments.
  **简** Excel 工作表的标题之间有大量跨表公式时，Lumen 能更快地找到正文。公式、缓存的计算结果和 XML 注释中的文字仍会跳过。
  **繁** Excel 工作表的標題之間有大量跨表公式時，Lumen 能更快地找到內文。公式、快取的計算結果和 XML 註解中的文字仍會略過。

- **HTML and XML text / HTML 与 XML 正文 / HTML 與 XML 內文**
  **EN** Lumen now checks for word and line breaks while reading tag names. It keeps the same spacing between paragraphs and table cells.
  **简** Lumen 读取标签名时就能判断是否需要空格或换行，段落和表格单元格之间的分隔保持不变。
  **繁** Lumen 讀取標籤名稱時就能判斷是否需要空格或換行，段落和表格儲存格之間的分隔保持不變。

- **Text extraction with accents / 带重音的正文抽取 / 含重音的內文擷取**
  **EN** When reading letters with several accents, Lumen reuses the ordering information for 64 common combining marks. Lumen still considers every accent on the last letter before applying the character limit.
  **简** 读取带多个重音的字母时，Lumen 会复用 64 个常见组合标记的排序信息。按字符上限截断正文前，Lumen 仍会考虑最后一个字母的所有重音。
  **繁** 讀取帶有多個重音的字母時，Lumen 會重複使用 64 個常見組合標記的排序資訊。依字元上限截斷內文前，Lumen 仍會考慮最後一個字母的所有重音。

- **Stacked accents / 多重组合标记 / 多重組合標記**
  **EN** Lumen can now process up to four common combining marks on a Latin letter together, even when the first mark stays separate. All marks can still affect the last letter before the 120,000-character limit.
  **简** Lumen 现在能一起处理拉丁字母后的最多四个常见组合标记，即使第一个标记无法与字母合成。截断至 12 万字符前，仍会考虑末尾字母的所有标记。
  **繁** Lumen 現在能一起處理拉丁字母後的最多四個常見組合標記，即使第一個標記無法與字母合成。截斷至 12 萬字元前，仍會考慮末尾字母的所有標記。

- **Text normalization / 正文规范化 / 內文正規化**
  **EN** Lumen extracts text faster from documents with repeated three-mark sequences on Latin letters. It also processes mixed Korean notes with symbols and varied spacing more efficiently. Lumen considers every combining mark on the last letter before truncating text at 120,000 characters.
  **简** 文档中反复出现带三个组合标记的拉丁字母时，Lumen 能更快地抽取正文。处理混有符号和多种空白的韩文笔记时，效率也有所提升。达到 12 万字符上限时，Lumen 会先处理末尾字母的所有组合标记，再截断正文。
  **繁** 文件中反覆出現帶有三個組合標記的拉丁字母時，Lumen 能更快擷取內文。處理混有符號和多種空白的韓文筆記時，效率也有所提升。達到 12 萬字元上限時，Lumen 會先處理末尾字母的所有組合標記，再截斷內文。

- **Large Excel worksheets / 大型 Excel 工作表 / 大型 Excel 工作表**
  **EN** Lumen now reads large Excel sheets in smaller chunks even when the first row contains inline text. This reduces memory use for sheets with a heading followed by many numbers, formulas or shared references. Text near the end remains searchable within the existing read limit.
  **简** 即使首行含有内联文字，Lumen 也能分段读取大型 Excel 工作表。表头后有大量数字、公式或共享字符串引用时，抽取正文占用的内存更少。原读取上限内靠近表尾的文字仍可搜索。
  **繁** 即使首列含有內嵌文字，Lumen 也能分段讀取大型 Excel 工作表。表頭後有大量數字、公式或共用字串參照時，擷取內文佔用的記憶體更少。原讀取上限內靠近表尾的文字仍可搜尋。

- **Cold startup / 冷启动 / 冷啟動**
  **EN** After the synchronous SQLite integrity gate succeeds, Lumen reuses that validated connection for schema setup instead of reopening the index. Startup also skips the OCR preference query when the persisted index value already matches the settings file, while still applying a changed preference before background workers start.
  **简** SQLite 完整性同步检查通过后，Lumen 会复用已经验证的连接完成架构初始化，不再重复打开索引。若索引中保存的 OCR 偏好已与设置文件一致，启动时也会跳过重复查询，但在后台任务启动前仍会应用发生变化的偏好。
  **繁** SQLite 完整性同步檢查通過後，Lumen 會重用已驗證的連線完成結構初始化，不再重複開啟索引。若索引中儲存的 OCR 偏好已與設定檔一致，啟動時也會略過重複查詢，但在背景工作開始前仍會套用已變更的偏好。
  **EN** On macOS and Linux, Lumen checks which index pages are in memory before sampling the file. When only the header is cached, it can start read-ahead without waiting for a random disk read.
  **简** 在 macOS 和 Linux 上，Lumen 会在抽读索引前检查哪些页面已驻留内存。仅文件头已缓存时，可直接开始预读，省去等待随机读盘的时间。
  **繁** 在 macOS 和 Linux 上，Lumen 會在抽讀索引前檢查哪些頁面已駐留記憶體。僅檔頭已快取時，可直接開始預讀，省去等待隨機讀取磁碟的時間。
  **EN** On macOS and Linux, cold startup can now request index pages before SQLite loads the schema. This can shorten waits when table definitions are scattered across the file.
  **简** 在 macOS 和 Linux 上，冷启动时可在 SQLite 加载表结构前发出索引预读提示。表定义分散在文件各处时，这有助于缩短等待时间。
  **繁** 在 macOS 和 Linux 上，冷啟動時可在 SQLite 載入資料表結構前發出索引預讀提示。資料表定義分散在檔案各處時，這有助於縮短等待時間。
  **EN** On macOS and Linux, Lumen can now skip cached data during read-ahead for indexes smaller than 4 MiB when at least two full 128 KiB blocks are already in memory. SQLite still checks the entire index.
  **简** 在 macOS 和 Linux 上，若小于 4 MiB 的索引已有至少两个完整的 128 KiB 块驻留内存，Lumen 预读时也能跳过已缓存的数据。SQLite 仍会检查整个索引。
  **繁** 在 macOS 和 Linux 上，若小於 4 MiB 的索引已有至少兩個完整的 128 KiB 區塊駐留記憶體，Lumen 預讀時也能略過已快取的資料。SQLite 仍會檢查整個索引。
  **EN** On macOS and Linux, when a fresh cache check finds some pages of a 128 KiB block in memory, startup read-ahead can skip cached pages at both ends. SQLite still checks the full index.
  **简** 在 macOS 和 Linux 上，若复查发现某个 128 KiB 块已有部分页驻留内存，启动预读可跳过块首尾已缓存的页。SQLite 仍会检查整个索引。
  **繁** 在 macOS 和 Linux 上，若複查發現某個 128 KiB 區塊已有部分頁面駐留記憶體，啟動預讀可略過區塊首尾已快取的頁面。SQLite 仍會檢查整個索引。

- **Settings sync / 设置同步 / 設定同步**
  **EN** The main window reuses unchanged settings during status updates. The quick panel still requests only the settings it uses. Startup and saved search or collection replies now share a snapshot, so large lists can be sent without copying each entry. Edits made while a reply is in progress leave that reply unchanged.
  **简** 主窗口刷新状态时复用未变的设置，快捷面板仍只请求所需的设置。启动时和返回已保存搜索或自定义合集时，应用可共享同一份配置快照，省去逐条复制大列表的开销。此时修改设置也不会改变正在发送的内容。
  **繁** 主視窗重新整理狀態時沿用未變更的設定，快速搜尋面板仍只要求所需的設定。啟動時和傳回已儲存的搜尋或自訂合集時，應用程式可共用同一份設定快照，省去逐筆複製大型清單的開銷。此時修改設定也不會改變正在傳送的內容。
  **EN** Settings commands now return only the fields they changed, so toggling a preference does not serialize the root and exclusion lists again.
  **简** 设置命令现在只返回本次修改的字段，切换偏好设置时不会再次序列化根目录和排除列表。
  **繁** 設定命令現在只傳回本次修改的欄位，切換偏好設定時不會再次序列化根目錄和排除清單。
  **EN** Saving a long list of scan folders, excluded paths or exclusion rules now takes fewer memory allocations to send the list back to the window.
  **简** 保存较长的扫描目录、排除路径或排除规则列表时，应用向窗口返回列表所需的内存分配次数更少。
  **繁** 儲存較長的掃描目錄、排除路徑或排除規則清單時，應用程式將清單傳回視窗所需的記憶體配置次數更少。
  **EN** Lumen now caches long lists of scan folders, excluded paths and exclusion rules in compact buffers. Caching a single-item list or returning it after a save takes one fewer memory allocation.
  **简** Lumen 现在用连续缓冲区缓存较长的扫描目录、排除路径和排除规则列表。对于只有一项的列表，首次缓存和保存后返回给窗口时都能少分配一次内存。
  **繁** Lumen 現在用連續緩衝區快取較長的掃描目錄、排除路徑和排除規則清單。對於只有一項的清單，首次快取和儲存後傳回視窗時都能各省一次記憶體配置。
  **EN** For lists of three or more scan folders or excluded paths, Lumen now checks UTF-8 in one pass when preparing a settings reply. It still checks each path boundary so invalid paths are rejected.
  **简** 返回设置时，若扫描目录或排除路径列表有三项及以上，Lumen 会一次校验整份列表的 UTF-8 编码，并检查每条路径的边界，确保仍能识别无效路径。
  **繁** 傳回設定時，若掃描目錄或排除路徑清單有三項以上，Lumen 會一次驗證整份清單的 UTF-8 編碼，並檢查每條路徑的邊界，確保仍能識別無效路徑。
  **EN** Lumen now reuses built-in theme names, saving one memory allocation when preparing quick panel settings or refreshing preferences in the main window.
  **简** Lumen 现在复用内置主题名称，生成快捷面板设置或刷新主窗口偏好设置时可少分配一次内存。
  **繁** Lumen 現在會重用內建主題名稱，產生快速搜尋面板設定或重新整理主視窗偏好設定時可少配置一次記憶體。
  **EN** The first status refresh after startup or a settings edit can reuse the main window’s settings. After a pause or a missed edit, the window checks scan folders, excluded paths and exclusion rules separately. It fetches only the lists that changed, or all settings if it has no reliable version.
  **简** 启动或修改设置后的首次状态刷新可复用主窗口已有的设置。暂停后台任务或漏收修改后，主窗口会分别核对扫描目录、排除路径和排除规则，只重新获取有变化的列表。没有可靠的版本记录时会重新获取完整设置。
  **繁** 啟動或修改設定後首次重新整理狀態時，可沿用主視窗現有的設定。暫停背景工作或漏收變更後，主視窗會分別核對掃描目錄、排除路徑和排除規則，只重新取得有變更的清單。沒有可靠的版本記錄時會重新取得完整設定。

- **Repeated settings saves / 重复保存设置 / 重複儲存設定**
  **EN** Changing a preference such as the theme now reuses the folder and exclusion lists. Saving unchanged settings reuses the last encoded configuration and still checks the file on disk. Editing a saved search or collection now keeps only the affected entries for rollback.
  **简** 更改主题等偏好设置时，窗口可复用目录和排除列表。重复保存时复用上次编码的配置，仍会核对磁盘文件。编辑已保存搜索或自定义合集时，只保留受影响的条目用于回滚。
  **繁** 變更佈景主題等偏好設定時，視窗可沿用資料夾和排除清單。重複儲存時沿用上次編碼的設定，仍會核對磁碟檔案。編輯已儲存的搜尋或自訂合集時，僅保留受影響的項目以便復原。

- **Smart collection counts / 智能合集统计 / 智慧型合集統計**
  **EN** While the name index catches up, Lumen samples names across large libraries. This can speed up count refreshes when the first or last batch uses a different naming pattern from most files.
  **简** 名称索引尚未就绪时，Lumen 会在大型文件库中分段抽取文件名。若首尾批次与大多数文件的命名方式不同，合集统计刷新可能更快。
  **繁** 名稱索引尚未就緒時，Lumen 會在大型檔案庫中分段抽取檔名。若首尾批次與大多數檔案的命名方式不同，合集統計資料可能會更快更新。

- **Smart collections during indexing / 索引更新中的智能合集 / 索引更新中的智慧型合集**
  **EN** While the short CJK name index catches up, refreshing built-in collection counts can be faster in large libraries with mostly ASCII file names. Names in other scripts still get the full set of matching rules.
  **简** 中日韩短词索引尚未就绪时，如果大型文件库里的文件名大多只含 ASCII 字符，内置合集的统计刷新可能更快。其他文件名仍按全部规则匹配。
  **繁** 中日韓短詞索引尚未就緒時，若大型檔案庫中的檔名大多只含 ASCII 字元，內建合集的統計資料可能會更快更新。其他檔名仍按所有規則比對。

- **Smart collection counts / 智能合集统计 / 智慧型合集統計**
  **EN** When refreshing built-in collections, Lumen checks only the file types each rule needs. It stops counting types as soon as it can choose how to search. The file counts and sizes still include every match.
  **简** 刷新内置合集时，Lumen 只检查各条规则涉及的文件类型。确定查询方式后就停止按类型计数，最终的文件数和总大小仍涵盖所有匹配文件。
  **繁** 重新整理內建合集時，Lumen 只檢查各項規則涉及的檔案類型。確定查詢方式後就停止按類型計數，最終的檔案數和總大小仍涵蓋所有符合條件的檔案。

- **Smart collections after batch renames / 批量改名后的智能合集 / 批次重新命名後的智慧型合集**
  **EN** After a batch rename, built-in smart collections can open and refresh counts faster while the short CJK index catches up. Renamed files remain searchable during the update.
  **简** 批量改名后，在中日韩短词索引更新期间，内置智能合集的详情页可更快打开，统计也可更快刷新。更新期间仍可搜到改名后的文件。
  **繁** 批次重新命名後，在中日韓短詞索引更新期間，內建智慧型合集的詳細頁面可更快開啟，統計也可更快重新整理。更新期間仍可找到重新命名後的檔案。

- **Smart collection pages / 智能合集详情页 / 智慧型合集詳細頁面**
  **EN** The first page of a built-in collection opens faster on large indexes with a mix of file types or many matching names. Files with the same modification time now appear in a consistent order by type and file ID across pages.
  **简** 在文件类型混合或大量文件名命中的大型索引上，内置智能合集的首屏打开更快。修改时间相同的文件按类型和文件 ID 排列，翻页时顺序一致。
  **繁** 在檔案類型混合或大量檔名符合條件的大型索引上，內建智慧型合集的第一頁開啟得更快。修改時間相同的檔案依類型和檔案 ID 排列，翻頁時順序一致。

- **Smart collection refresh**
  **EN** Lumen uses less temporary memory when refreshing built-in smart collections on large indexes. Files that match both by name and by text still count once.
  **简** 在大型索引上刷新内置智能合集时，Lumen 使用的临时内存更少。文件名和正文同时命中的文件仍只统计一次。
  **繁** 在大型索引上重新整理內建智慧型合集時，Lumen 使用的暫存記憶體更少。檔名和內文同時符合條件的檔案仍只統計一次。

- **Index memory use / 索引内存占用 / 索引記憶體用量**
  **EN** Integrity checks, semantic search and OCR preference reads on a separate connection now request a 12,000-byte SQLite buffer for small allocations, down from the bundled default of 48,000 bytes. Semantic search also lowers its SQLite page cache target from 256 KiB to 192 KiB. The vector cache budget stays at 32 MiB.
  **简** 完整性检查、语义检索和通过独立连接回读 OCR 设置时，SQLite 小对象缓冲区的申请量从内置默认值 48,000 字节降至 12,000 字节。语义检索连接的 SQLite 页缓存目标从 256 KiB 降至 192 KiB，向量缓存预算仍为 32 MiB。
  **繁** 完整性檢查、語意搜尋和透過獨立連線讀取 OCR 設定時，SQLite 小物件緩衝區的申請量從內建預設值 48,000 位元組降至 12,000 位元組。語意搜尋連線的 SQLite 頁面快取目標從 256 KiB 降至 192 KiB，向量快取預算仍為 32 MiB。

- **Summary memory use / 汇总内存占用 / 彙總記憶體用量**
  **EN** After loading the overview, smart collections or timeline, Lumen keeps a smaller SQLite buffer on the connection they share. It now requests 12,000 bytes for small allocations, down from 48,000 bytes.
  **简** 加载概览、智能合集或时间线后，三者共用的 SQLite 连接会保留更小的缓冲区。用于小对象分配的缓冲区申请量从 48,000 字节降至 12,000 字节。
  **繁** 載入概覽、智慧型合集或時間軸後，三者共用的 SQLite 連線會保留較小的緩衝區。用於小物件配置的緩衝區申請量從 48,000 位元組降至 12,000 位元組。

- **Index status snapshots / 索引状态快照 / 索引狀態快照**
  **EN** Diagnostic exports reuse file and content counts from the startup snapshot. When the index changes, exports refresh those counts on a small read-only connection and skip vector counting. Each export still checks the current size of the database and its sidecar files.
  **简** 导出诊断信息时复用启动快照中的文件数和正文数。索引变化后，导出操作通过小缓存只读连接刷新统计，跳过向量计数。每次导出仍会核对数据库及其附属文件的当前大小。
  **繁** 匯出診斷資訊時沿用啟動快照中的檔案數和內文數。索引變更後，匯出作業透過小快取唯讀連線更新統計，略過向量計數。每次匯出仍會核對資料庫及其附屬檔案的目前大小。

  **EN** Startup and diagnostic scans now target a 16 KiB SQLite page cache for pages of 4 KiB or larger and keep the 64 KiB target for smaller pages. Lumen reduces the reader’s small allocation buffer before loading the schema. After a scan, Lumen releases the reader’s pages and keeps the counts for repeated requests at the same index revision and content search setting.
  **简** 启动和诊断扫描时，SQLite 页大小达到 4 KiB 的索引将页缓存目标降至 16 KiB，较小的页仍沿用 64 KiB 目标。Lumen 在加载数据库结构前就缩小该连接的小对象缓冲区。扫描结束后，Lumen 释放该只读连接的缓存页。索引版本和正文搜索设置未变时，后续请求仍可复用统计结果。
  **繁** 啟動和診斷掃描時，SQLite 頁面大小達到 4 KiB 的索引將頁面快取目標降至 16 KiB，較小的頁面仍沿用 64 KiB 目標。Lumen 在載入資料庫結構前就縮小該連線的小物件緩衝區。掃描結束後，Lumen 釋放該唯讀連線的快取頁面。索引版本和內文搜尋設定未變時，後續請求仍可沿用統計結果。

  **EN** Startup snapshots and diagnostics now request 12,000 bytes for small SQLite allocations on their shared reader, down from the bundled default of 48,000 bytes.
  **简** 启动快照与诊断共用的只读连接现在为 SQLite 小额分配申请 12,000 字节，原先使用内置默认值 48,000 字节。
  **繁** 啟動快照與診斷共用的唯讀連線現在為 SQLite 小額配置申請 12,000 位元組，原先使用內建預設值 48,000 位元組。

- **HTML and Excel text extraction / HTML 与 Excel 正文抽取 / HTML 與 Excel 內文擷取**
  **EN** Lumen extracts text faster from saved web pages with comments, scripts or styles and from Excel worksheets with many plain inline cells. Formatting changes within a cell still keep words together.
  **简** 对于含有注释、脚本或样式的网页文件，以及包含大量普通内联文本单元格的 Excel 工作表，Lumen 能更快地抽取正文。单元格内的格式变化仍不会拆开单词。
  **繁** 對於含有註解、指令碼或樣式的網頁檔案，以及含有大量一般內嵌文字儲存格的 Excel 工作表，Lumen 能更快地擷取內文。儲存格內的格式變化仍不會拆開單字。

- **Excel inline text / Excel 内联文本 / Excel 內嵌文字**
  **EN** In Excel worksheets, Lumen now reads simple inline text faster when the tags share a namespace prefix and the text tag uses `xml:space="preserve"`.
  **简** Excel 工作表中的内联文本使用相同的命名空间前缀，且文本标签带有 `xml:space="preserve"` 时，Lumen 现在能更快地读取这类普通文本。
  **繁** Excel 工作表中的內嵌文字使用相同的命名空間前綴，且文字標籤帶有 `xml:space="preserve"` 時，Lumen 現在能更快地讀取這類一般文字。

  **EN** Lumen reads simple inline text faster in Excel worksheets that use the same namespace prefix for the cell text and its container, even when many rows of numbers separate the labels.
  **简** Excel 工作表的内联文本与外层标签使用相同的命名空间前缀时，Lumen 能更快地读取普通文本，即使文字之间隔着多行数字。
  **繁** Excel 工作表的內嵌文字與外層標籤使用相同的命名空間前綴時，Lumen 能更快地讀取一般文字，即使文字之間隔著多列數字。

- **Excel shared string formatting / Excel 共享字符串格式 / Excel 共用字串格式**
  **EN** Lumen reads Excel shared strings faster when they preserve spaces, contain escaped ampersands or span several formatting runs. Words stay together across formatting changes, and separate entries keep their line breaks.
  **简** Lumen 能更快地读取含有保留空格、转义符号 `&amp;` 或多个格式片段的 Excel 共享字符串。格式变化不会拆开单词，不同条目之间仍保留换行。
  **繁** Lumen 能更快地讀取含有保留空格、跳脫符號 `&amp;` 或多個格式片段的 Excel 共用字串。格式變化不會拆開單字，不同項目之間仍保留換行。

- **Excel shared strings / Excel 共享字符串 / Excel 共用字串**
  **EN** Lumen extracts text faster from Excel workbooks with many distinct shared strings. Formatting changes within a string keep words together, and separate entries stay distinct.
  **简** 对于含有大量不同共享字符串的 Excel 工作簿，Lumen 能更快地抽取正文。同一条文本中的格式变化不会拆开单词，不同条目之间仍保留分隔。
  **繁** 針對含有大量不同共用字串的 Excel 活頁簿，Lumen 能更快地擷取內文。同一筆文字中的格式變化不會拆開單字，不同項目之間仍保留分隔。

- **Excel text extraction / Excel 正文抽取 / Excel 內文擷取**
  **EN** Lumen reads inline Excel text faster by processing adjacent text runs together. It keeps words intact across formatting changes and skips shared string references between cells.
  **简** Lumen 连续读取 Excel 单元格内相邻的文字片段，加快内联文字抽取。格式变化不会拆开单词，单元格之间的共享字符串引用仍会跳过。
  **繁** Lumen 連續讀取 Excel 儲存格內相鄰的文字片段，加快內嵌文字擷取。格式變化不會拆開單字，儲存格之間的共用字串參照仍會略過。

- **Preview highlighting / 预览高亮 / 預覽醒目標示**
  **EN** For searches such as “合同” and “📄”, both windows can highlight matches directly in the original text when combining accents follow basic Latin letters. The browser preview also reuses the original positions when selecting snippets.
  **简** 搜索“合同”“📄”等内容时，若组合重音跟在基本拉丁字母后，主窗口和快捷面板可直接在原文中高亮匹配项。浏览器预览截取正文片段时也会直接使用原文位置。
  **繁** 搜尋「合同」「📄」等內容時，若組合重音跟在基本拉丁字母後，主視窗和快速搜尋面板可直接在原文中醒目標示符合項目。瀏覽器預覽擷取內文片段時也會直接使用原文位置。

  **EN** Searches such as “打ち合わせ”, “レポート” and “회의록” now skip case conversion when highlighting results in either window. The browser preview also skips this step when finding text snippets. Highlights and snippets keep the original spelling.
  **简** 对于“打ち合わせ”“レポート”“회의록”等查询，主窗口和快捷面板在高亮结果时都可跳过大小写转换。浏览器预览在查找正文片段时也会跳过这一步。高亮和片段均保留原文。
  **繁** 對於「打ち合わせ」「レポート」「회의록」等查詢，主視窗和快速搜尋面板在醒目標示結果時都可略過大小寫轉換。瀏覽器預覽在尋找內文片段時也會略過這一步。醒目標示和片段均保留原文。

  **EN** When filenames and snippets mix accented Latin letters with Cyrillic, Greek, Arabic or Thai text, both windows now process longer stretches of text together. Highlights preserve the original spelling and accents.
  **简** 文件名和片段中带重音的拉丁字母与西里尔字母、希腊文、阿拉伯文或泰文混排时，主窗口和快捷面板现在能成段处理更多文字，高亮时保留原文的拼写和重音。
  **繁** 檔名和片段中帶重音的拉丁字母與西里爾字母、希臘文、阿拉伯文或泰文混排時，主視窗和快速搜尋面板現在能整段處理更多文字，醒目標示時保留原文的拼寫和重音。

  **EN** The main window and quick panel can now highlight queries such as “合同”, “2026-12” and “📄” without converting each filename and snippet to lowercase. Text with combining accents or unpaired UTF-16 surrogates still gets the full character boundary checks.
  **简** 搜索“合同”“2026-12”或“📄”等内容时，主窗口和快捷面板可以直接高亮匹配项，省去将每个文件名和片段转为小写的步骤。遇到组合重音符号或未配对的 UTF-16 代理项时，仍会完整检查字符边界。
  **繁** 搜尋「合同」、「2026-12」或「📄」等內容時，主視窗和快速搜尋面板可以直接醒目標示相符文字，省去將每個檔名和片段轉為小寫的步驟。遇到組合重音符號或未配對的 UTF-16 代理碼元時，仍會完整檢查字元邊界。

  **EN** For these searches, both windows now skip case conversion even in filenames and snippets with combining accents. Matching ignores the accents and highlighting preserves the original text.
  **简** 这类搜索遇到带组合重音符号的文件名和片段时，两个窗口也无需转换大小写。匹配时会忽略这些符号，高亮时保留原文。
  **繁** 這類搜尋遇到帶組合重音符號的檔名和片段時，兩個視窗也無須轉換大小寫。比對時會忽略這些符號，醒目標示時保留原文。

  **EN** For searches like “cafe 合同”, both windows now highlight matches faster in filenames and snippets that mix Chinese or Japanese text with accented Latin letters. The highlights keep the original accents and punctuation.
  **简** 搜索“cafe 合同”等内容时，如果文件名或片段里有中文或日文与带重音的拉丁字母混排，两个窗口都能更快地高亮匹配项，并保留原文的重音和标点。
  **繁** 搜尋「cafe 合同」等內容時，如果檔名或片段中有中文或日文與帶重音的拉丁字母混排，兩個視窗都能更快地醒目標示相符文字，並保留原文的重音和標點。

  **EN** The main window and quick panel now check the query for unpaired UTF-16 surrogates once per result list. Words like “Café” need no position map when removing accents preserves character positions. For one or two search terms, both views now merge matches in text order without allocating a bitmap, even when a word appears many times.
  **简** 主窗口和快捷面板每次生成结果列表时，只检查一次查询词中是否有未配对的 UTF-16 代理项。像“Café”这样的词，去掉重音后字符位置不变，就能省去位置表。搜索一两个词时，两个窗口都按原文顺序合并高亮区域，即使同一个词反复出现也无需分配位图。
  **繁** 主視窗和快速搜尋面板每次產生結果清單時，只檢查一次查詢詞中是否有未配對的 UTF-16 代理碼元。像「Café」這樣的詞，去掉重音後字元位置不變，就能省去位置表。搜尋一兩個詞時，兩個視窗都會依原文順序合併醒目標示區域，即使同一個詞反覆出現也無須配置點陣圖。

  **EN** Repeated identical search terms are removed before the highlighter is compiled, while the public term list and rendered HTML stay unchanged.
  **简** 高亮器编译前会移除重复的搜索词，同时保持公开词列表和渲染出的 HTML 不变。
  **繁** 醒目標示器編譯前會移除重複的搜尋詞，同時保持公開詞清單和算繪出的 HTML 不變。
  **EN** The same fast path now also handles queries with two or three repeated terms.
  **简** 两个或三个重复词的查询现在也会使用同一条快速路径。
  **繁** 包含兩個或三個重複詞的搜尋現在也會使用同一條快速路徑。

- **Semantic ranking / 语义排序 / 語意排序**
  **EN** Semantic search reuses each word’s matches for keyword scoring and title tie-breaking. On a single thread, it scores cached vectors in groups of eight or, on x86-64 with AVX2, in full batches of 16. With AVX-512F, it reads the same dimension across all 16 vectors at once. Each score keeps its original addition order. Consecutive identical vectors within a model share storage and a dot product. Cached files keep the name, pinyin key and folder together. When none of the query terms or CJK pairs can occur in those fields, semantic search skips keyword matching and still ranks the file by meaning.
  **简** 语义搜索复用每个词的匹配结果，计算关键词分并处理标题同分排序。单线程按每组 8 条计算缓存向量，支持 AVX2 的 x86-64 处理器可一次计算满批的 16 条。支持 AVX-512F 时，一次计算这 16 条向量的同一维度。每个分数的累加顺序不变。同一模型中连续相同的向量共用一份存储和一次点积结果。缓存将文件名、拼音键和目录一并存储。当这些字段中不可能出现任何查询词或中日韩双字片段时，语义搜索跳过关键词匹配，文件仍按语义参与排序。
  **繁** 語意搜尋重用每個詞的比對結果，計算關鍵字分數並處理標題同分排序。單一執行緒每組計算 8 筆快取向量，支援 AVX2 的 x86-64 處理器可一次計算滿批的 16 筆。支援 AVX-512F 時，一次計算這 16 筆向量的同一維度。每個分數的累加順序不變。同一模型中連續相同的向量共用一份儲存空間和一次內積結果。快取將檔名、拼音鍵和資料夾一併儲存。當這些欄位中不可能出現任何查詢詞或中日韓雙字片段時，語意搜尋會略過關鍵字比對，檔案仍依語意參與排序。

- **Repeated vectors in semantic search / 语义搜索中的重复向量 / 語意搜尋中的重複向量**
  **EN** Semantic search can score several long runs of repeated vectors in the same batch. When a large file cache holds too few vectors to fill a batch, it can score those runs directly. Files sharing a cached vector reuse the similarity calculation. Each file keeps its own text matches and position in the ranking.
  **简** 语义搜索能在一批中处理多组连续重复的向量。当缓存的文件很多、向量却不足一批时，可直接按组打分。共用缓存向量的文件可复用相似度计算结果，每个文件仍按自己的文本匹配情况独立参与排序。
  **繁** 語意搜尋能在同一批次中處理多組連續重複的向量。當快取的檔案很多、向量卻不足一個批次時，可直接按群組評分。共用快取向量的檔案可重用相似度計算結果，每個檔案仍依自己的文字比對結果獨立參與排序。

- **First semantic search / 首次语义搜索 / 首次語意搜尋**
  **EN** Semantic search can now count nonempty vectors while loading the cache even when IDs have gaps or some vectors are empty. This saves a separate table scan when the reservation fits. The 32 MiB budget and ranking rules are unchanged.
  **简** 即使 ID 有缺口或部分向量为空，语义搜索也能在装载缓存时统计非空向量。预留空间足够时可省去一次全表扫描。32 MiB 缓存预算和排序规则保持不变。
  **繁** 即使 ID 有缺口或部分向量為空，語意搜尋也能在載入快取時統計非空向量。預留空間足夠時可省去一次全表掃描。32 MiB 快取預算和排序規則維持不變。

- **Semantic search across sibling folders / 同级目录中的语义搜索 / 同層資料夾中的語意搜尋**
  **EN** Semantic search can reuse text scores within each folder when numbered files from folders such as `album-a` and `album-b` appear in turn. If the cache contains vectors from only one language model, search scans the file list once.
  **简** 当 `album-a`、`album-b` 等目录中的编号文件交替出现时，语义搜索可以在各自目录内复用文本评分。若缓存中只有一种语言模型的向量，搜索只扫描一次文件列表。
  **繁** 當 `album-a`、`album-b` 等資料夾中的編號檔案交替出現時，語意搜尋可在各自的資料夾內重用文字評分。若快取中只有一種語言模型的向量，搜尋只掃描一次檔案清單。

- **Numbered files in semantic search / 语义搜索中的编号文件 / 語意搜尋中的編號檔案**
  **EN** When search terms contain no ASCII digits, semantic search can reuse text scores for cached files such as `report-01.pdf` and `report-02.pdf` even when another series appears between them. Searching for a specific number still scores each file separately.
  **简** 当查询词不含 ASCII 数字时，即使缓存中的 `report-01.pdf` 和 `report-02.pdf` 之间夹着另一系列文件，语义搜索也可复用文本评分。搜索具体编号时仍逐个文件评分。
  **繁** 當查詢詞不含 ASCII 數字時，即使快取中的 `report-01.pdf` 和 `report-02.pdf` 之間夾著另一系列檔案，語意搜尋也可重用文字評分。搜尋特定編號時仍會逐一評分。

- **Duplicate cleanup**
  **EN** Duplicate previews and cleanup now resolve external drive roots once per path check. On Linux, when supported, Lumen checks the entire path for symbolic links and reads metadata from the same file handle. Paths shorter than 384 bytes use a stack buffer for this check. On macOS, it checks the parent path in one operation when possible. Both systems can fall back to checking each folder separately. When a preview contains just two copies, Lumen compares their paths and file identities directly. In larger batches it marks matches as it finds them. Offline entries still protect their paths. On rescans, Lumen reuses storage for the remaining paths even when a group gains or loses copies. Once Lumen confirms that all paths are distinct, it can skip rebuilding the path table on rescans with no new or changed paths, even when some files are offline. It always checks file identities again. Before moving any files, Lumen checks for repeated group selections without allocating a hash table for desktop previews. A repeated group still rejects the entire batch and leaves the preview available for another attempt. Each cleanup batch reuses one 4 KiB-aligned read buffer and initializes up to 256 KiB of it as needed. Before each move to the Trash, Lumen reads both files in full, checks each open file’s metadata before and after reading, then rechecks both paths. Files with valid snapshots reuse the preview-time validation result without repeating the full path metadata walk before opening.
  **简** 预览和清理重复文件时，每次检查路径只解析一次外接卷的挂载点。系统支持时，Linux 版会检查整条路径中的符号链接，并通过同一文件句柄读取元数据。检查短于 384 字节的路径时使用栈缓冲区。macOS 版仍会优先一次检查整条父目录路径。两者均可回退到逐层检查。预览仅有一组且只有两个副本时，Lumen 直接比较路径和文件标识。批量预览时，一旦发现重复路径或相同的文件标识，就标记相关副本。离线条目的路径仍受保护。重新扫描时，即使组内副本数量有增减，Lumen 也会复用其余路径的存储空间。确认所有路径互不重复后，只要没有新增或更改路径，即使部分文件离线，也无需重建路径表。文件标识仍会重新核对。移动文件前，Lumen 会检查是否重复选择了同一组。桌面预览的这项检查无需分配哈希表。若有重复，整批请求仍会被拒绝，用户可在原预览中重新选择。每批清理共用一个按 4 KiB 对齐的读取缓冲区，按需初始化最多 256 KiB 的读取区域。每次移入废纸篓前，Lumen 都会完整读取保留文件和待移副本，在读取前后核对已打开文件的元数据，最后复查两条路径。有效快照会复用预览时的校验结果，打开前无需重复遍历完整路径元数据。
  **繁** 預覽和清理重複檔案時，每次檢查路徑只解析一次外接卷宗的掛載點。系統支援時，Linux 版會檢查整條路徑中的符號連結，並透過同一檔案控制代碼讀取中繼資料。檢查短於 384 位元組的路徑時使用堆疊緩衝區。macOS 版仍會優先一次檢查整條上層資料夾路徑。兩者均可退回逐層檢查。預覽僅有一組且只有兩個副本時，Lumen 直接比較路徑和檔案識別碼。批次預覽時，一旦發現重複路徑或相同的檔案識別碼，就標記相關副本。離線項目的路徑仍受保護。重新掃描時，即使組內副本數量有增減，Lumen 也會重複使用其餘路徑的儲存空間。確認所有路徑互不重複後，只要沒有新增或變更路徑，即使部分檔案離線，也無須重建路徑表。檔案識別碼仍會重新核對。移動檔案前，Lumen 會檢查是否重複選取同一組。桌面預覽的這項檢查無須配置雜湊表。若有重複，整批請求仍會遭到拒絕，使用者可在原預覽中重新選取。每批清理共用一個按 4 KiB 對齊的讀取緩衝區，按需初始化最多 256 KiB 的讀取區域。每次移到廢紙簍前，Lumen 都會完整讀取保留檔案和待移副本，在讀取前後核對已開啟檔案的中繼資料，最後複查兩個路徑。有效快照會沿用預覽時的驗證結果，開啟前無需重複遍歷完整路徑中繼資料。

- **Faster recovery from a damaged index / 加快索引损坏恢复 / 加快索引損壞復原**
  **EN** In small directories where older files appear before many backups from the same second, Lumen finds a free backup name faster by resuming the directory scan sooner. With few collisions, it may read more entries.
  **简** 小目录中，如果旧文件排在大量同秒备份之前，Lumen 会更早继续读取目录，更快找到可用的备份名。重名较少时，可能多读一些目录项。
  **繁** 小目錄中，如果舊檔案排在大量同一秒建立的備份之前，Lumen 會提早繼續讀取目錄，更快找到可用的備份名稱。重名較少時，可能多讀一些目錄項目。

  **EN** When backup names collide, Lumen builds the timestamped path once and reuses it for each number. It recognizes numbered backups directly from directory entries and still checks the database, WAL and SHM paths before choosing a name.
  **简** 遇到备份重名时，Lumen 只生成一次带时间戳的路径前缀，试用不同编号时复用该前缀。读取目录时直接识别带编号的备份，选定前仍逐一检查主库、WAL 和 SHM 路径。
  **繁** 遇到備份名稱重複時，Lumen 只建立一次帶有時間戳記的路徑前綴，試用不同編號時重用此前綴。讀取目錄時直接辨識帶有編號的備份，選定前仍逐一檢查主資料庫、WAL 和 SHM 路徑。

  **EN** Lumen backs up the damaged index and its WAL and SHM files. When a temporary directory cannot be created or the volume supports neither exclusive rename nor hard links, SQLite can now prepare the new index header in place. This saves two disk syncs on the tested Linux filesystem.
  **简** Lumen 会将损坏的索引与 WAL、SHM 文件一同备份。无法创建临时目录，或卷既不支持排他改名也不支持硬链接时，SQLite 现在可以直接在新索引文件中准备页头。在测试所用的 Linux 文件系统上，这能减少两次磁盘同步。
  **繁** Lumen 會將損壞的索引與 WAL、SHM 檔案一併備份。無法建立暫存目錄，或卷宗既不支援排他重新命名也不支援硬連結時，SQLite 現在可以直接在新索引檔案中準備頁首。在測試所用的 Linux 檔案系統上，這能減少兩次磁碟同步。

- **Collections and saved searches**
  **EN** Custom collections with the same search terms can share one scan for counts and latest modification times. Adding, editing or deleting a saved search updates only the affected row and keeps the current results and selection in place.
  **简** 关键词相同的自定义合集可共用一次扫描，分别统计文件数和最近修改时间。新增、编辑或删除已保存的搜索时，只更新受影响的行，保留当前结果和选中项。
  **繁** 關鍵字相同的自訂合集可共用一次掃描，分別統計檔案數和最近修改時間。新增、編輯或刪除已儲存的搜尋時，只更新受影響的列，保留目前的結果和選取項目。

- **Builds and releases**
  **EN** Preview builds use ad-hoc signing. Tagged releases require a verified updater signature. CI verifies published assets before updating Homebrew, and the cask now preserves macOS quarantine.
  **简** 预览构建使用临时签名。标签发布须通过更新包验签。CI 在更新 Homebrew 前核对发布资产，Cask 现在保留 macOS 隔离标记。
  **繁** 預覽建置使用臨時簽署。標籤發佈須通過更新套件驗證。CI 在更新 Homebrew 前核對發佈檔案，Cask 現在保留 macOS 隔離標記。

- **First-run search**
  **EN** Name and metadata search is available as soon as the first committed rows arrive during the first scan. Text extraction, OCR and semantic indexing remain separate background passes.
  **简** 首扫期间，首批记录提交后即可按名称和元数据搜索。正文提取、OCR 和语义索引继续作为独立后台阶段运行。
  **繁** 首次掃描期間，首批記錄提交後即可按名稱和中繼資料搜尋。正文擷取、OCR 和語意索引繼續作為獨立背景階段執行。

- **Partial scans and scope changes**
  **EN** A selected-folder scan uses its own scope and generation. It reconciles only that scope, preserves unrelated indexed files and disables automatic cloud and external roots for the single-folder onboarding choice.
  **简** 选择文件夹扫描时使用独立的范围和代次，只校准该范围，保留其他已索引文件。首扫只选一个文件夹时会关闭自动加入云盘和外置卷。
  **繁** 選擇資料夾掃描時使用獨立的範圍和代次，只校準該範圍並保留其他已索引檔案。首次掃描只選一個資料夾時會關閉自動加入雲端和外接卷宗。

- **One search language across surfaces**
  **EN** The app, CLI, Quick Search panel, URL links and integrations use the same core parser for free text, pinyin, `kind:`, `name:`, `ext:`, `in:`, `cloud:`, size and date filters.
  **简** 应用、CLI、快速搜索小窗、URL 链接和集成都使用同一个核心解析器，统一支持普通词、拼音、`kind:`、`name:`、`ext:`、`in:`、`cloud:`、大小和日期筛选。
  **繁** 應用程式、CLI、快速搜尋小窗、URL 連結和整合功能都使用同一個核心解析器，統一支援普通詞、拼音、`kind:`、`name:`、`ext:`、`in:`、`cloud:`、大小和日期篩選。

### Fixed · 修复

- **Duplicate cleanup safety**
  **EN** Duplicate cleanup now uses a single-use review, rejects stale or replayed choices, detects aliases and symbolic-link paths, rechecks metadata and full content before each move, and reports a reason when a file is missing, offline, changed or unavailable. Long duplicate scans can be stopped while completed hashes remain reusable.
  **简** 重复清理现在使用一次性复核，拒绝过期或重复提交的选择，检测别名和符号链接路径，在每次移动前复核元数据和完整内容，并在文件缺失、未连接、已变化或不可用时报告原因。较长的重复扫描可以停止，已完成的哈希仍可复用。
  **繁** 重複清理現在使用一次性複核，拒絕過期或重複提交的選擇，檢測別名和符號連結路徑，在每次移動前複核中繼資料和完整內容，並在檔案遺失、未連線、已變更或無法使用時回報原因。較長的重複掃描可以停止，已完成的雜湊仍可重用。

- **Index consistency and recovery**
  **EN** Scan generations, watcher writes and index resets keep committed rows aligned with the selected scope. Overlapping roots, deleted files, unreadable paths, ID reuse, interrupted CJK backfills and damaged SQLite files have regression coverage. A corrupt index is set aside before a fresh scan, while a busy or permission error is not mislabeled as corruption.
  **简** 扫描代次、监听写入和索引重建会保持已提交记录与扫描范围一致。重叠根目录、删除文件、不可读路径、ID 复用、中断的 CJK 补建和损坏 SQLite 文件都有回归覆盖。损坏索引会先隔离再重新扫描，忙碌或权限错误不会被误判为损坏。
  **繁** 掃描代次、監聽寫入和索引重建會保持已提交記錄與掃描範圍一致。重疊根目錄、刪除檔案、無法讀取的路徑、ID 重用、中斷的 CJK 補建和損壞 SQLite 檔案都有回歸覆蓋。損壞索引會先隔離再重新掃描，忙碌或權限錯誤不會被誤判為損壞。

- **Background task behavior**
  **EN** First-scan search, document reading, OCR, semantic indexing and watcher updates use separate cancellable tasks. Background reading observes Pause, battery and Low Power Mode settings.
  **简** 首扫搜索、正文读取、OCR、语义索引和文件监听更新使用可取消的独立任务。后台读取会遵守暂停、电池和低电量模式设置。
  **繁** 首次掃描搜尋、正文讀取、OCR、語意索引和檔案監聽更新使用可取消的獨立工作。背景讀取會遵守暫停、電池和低耗電模式設定。

### Performance · 性能

- **Résumé collection / 简历合集 / 履歷合集**
  **EN** The résumé collection can now look up names that start with `CV` in a small index. Lumen builds it once when it first opens an existing library after the update.
  **简** 简历合集现在可以通过专用索引查找以 `CV` 开头的文件名。更新后首次打开已有文件库时，Lumen 会构建一次该索引。
  **繁** 履歷合集現在可以透過專用索引查找以 `CV` 開頭的檔名。更新後首次開啟現有檔案庫時，Lumen 會建立一次該索引。

- **ASCII text extraction / ASCII 正文抽取 / ASCII 內文擷取**
  **EN** Lumen checks eight ASCII bytes at a time when folding whitespace and control characters. Single spaces between words stay in place, and the text limit remains 120,000 characters.
  **简** 抽取纯 ASCII 正文时，Lumen 每次检查 8 个字节，合并连续的空白和控制符。词间的单个空格原样保留，正文上限仍为 12 万字符。
  **繁** 擷取純 ASCII 內文時，Lumen 每次檢查 8 個位元組，合併連續的空白和控制字元。詞間的單一空格原樣保留，內文上限仍為 12 萬字元。

- **Memory after index summaries refresh / 索引统计刷新后的内存占用 / 索引統計重新整理後的記憶體用量**
  **EN** After refreshing the overview, smart collections or timeline, Lumen asks SQLite to release idle pages while keeping the results ready to reopen.
  **简** 刷新概览、智能合集或时间线后，Lumen 会请求 SQLite 释放闲置页，并保留统计结果供下次打开时使用。
  **繁** 重新整理概覽、智慧型合集或時間軸後，Lumen 會請求 SQLite 釋放閒置頁面，並保留統計結果供下次開啟時使用。

- **Smart collections during name updates / 文件名更新期间的智能合集 / 檔名更新期間的智慧型合集**
  **EN** After a batch rename, smart collection counts and pages can now use the name indexes while up to half the files await CJK indexing. Each matching file still counts once.
  **简** 批量改名后，即使有一半文件等待更新中日韩短词索引，智能合集统计和详情页仍可使用名称索引。每个命中文件仍只计一次。
  **繁** 批次重新命名後，即使有一半檔案等待更新中日韓短詞索引，智慧型合集統計與詳細頁面仍可使用名稱索引。每個符合條件的檔案仍只計一次。

- **Post-scan memory / 扫描后内存 / 掃描後記憶體**
  **EN** After counting files by folder, Lumen releases unused database pages and keeps a smaller cache for the overview, smart collections and timeline. Search and indexing keep their existing cache sizes.
  **简** 按目录统计文件后，Lumen 会释放闲置的数据库页，并为概览、智能合集和时间线保留较小的缓存。搜索和索引写入的缓存大小不变。
  **繁** 按資料夾統計檔案後，Lumen 會釋放閒置的資料庫頁面，並為概覽、智慧型合集與時間軸保留較小的快取。搜尋和索引寫入的快取大小不變。

- **Smart collection memory / 智能合集内存 / 智慧型合集記憶體**
  **EN** Smart collections reuse identical filename searches. On large indexes, counts use exact matches for short lists of English word endings to reduce peak memory while still finding words such as “numbers” for “number”.
  **简** 智能合集会复用相同的文件名候选查询。在大型索引中，如果英文词尾变化较少，统计时会逐个匹配这些词形，降低内存峰值。搜索“number”仍能找到“numbers”。
  **繁** 智慧型合集會重用相同的檔名候選查詢。在大型索引中，如果英文詞尾變化較少，統計時會逐一比對這些詞形，降低記憶體峰值。搜尋「number」仍能找到「numbers」。

- **Ranked search pages / 排名分页 / 排名分頁**
  **EN** Lumen keeps up to 16 recent result pages. Even after you skip 32 full pages, you can now scroll through up to 32 pages from where you land without repeating the ranking. When title matches and open history tie across a deep result window, Lumen can select and sort those results using only modification times and file IDs. When both values fit in 32 unsigned bits for every file in the group, Lumen compares them as a single 64-bit key. For a single search term with no matching document text, Lumen can read file matches directly from the index. When open history is sparse, Lumen can skip repeated lookups for files with no recorded opens. As you scroll, Lumen requests file details in rank order and skips reordering when the returned IDs match. Even when long paths make a page too large to cache, Lumen can keep its ranking and load details and snippets on demand. Index updates invalidate the ranking.
  **简** Lumen 最多保留最近 16 个结果页。即使跳过至少 32 个整页，从当前页算起也最多可连续浏览 32 页而无需重新排名。如果深页窗口内的标题匹配得分和打开记录都相同，Lumen 可以只按修改时间和文件 ID 筛选并排序。若同组每个文件的这两个值都能用 32 位无符号整数表示，Lumen 就将它们合成一个 64 位排序键进行比较。只搜一个词且正文没有命中时，Lumen 可以直接从文件索引读取匹配结果。打开记录稀疏时，Lumen 无需逐个查询已确认没有打开记录的文件。Lumen 按排名顺序请求文件详情，返回的 ID 顺序一致时可省去重排。即使文件路径过长，整页无法缓存，也能保留排名，按需读取详情和正文片段。索引更新后排名失效。
  **繁** Lumen 最多保留最近 16 個結果頁。即使跳過至少 32 個整頁，從目前頁面算起也最多可連續瀏覽 32 頁而無須重新排名。如果深頁視窗內的標題符合分數和開啟記錄都相同，Lumen 可以只按修改時間和檔案 ID 篩選並排序。若同組每個檔案的這兩個值都能用 32 位元無號整數表示，Lumen 就將它們合成一個 64 位元排序鍵進行比較。只搜尋一個詞且內文沒有符合項目時，Lumen 可以直接從檔案索引讀取符合的結果。開啟記錄稀疏時，Lumen 無須逐一查詢已確認沒有開啟記錄的檔案。Lumen 按排名順序請求檔案詳細資料，傳回的 ID 順序一致時可省去重新排序。即使檔案路徑過長，整頁無法快取，也能保留排名，按需讀取詳細資料與內文片段。索引更新後排名失效。

- **Live updates for accented names / 重音文件名的增量更新 / 重音檔名的即時更新**
  **EN** Lumen can update large batches of accented filenames faster when every event matches the spelling on disk. When up to four notifications in a batch use different Unicode spellings from those on disk, Lumen can check likely matches in a large folder without building a full index of equivalent names. When building that index, Lumen copies the ASCII suffix unchanged. Only the last character of the ASCII prefix participates in normalization so a letter like `e` can combine with a following accent. Exact matches still take priority, and files with distinct spellings still update separately. When the index has no records under an old spelling, Lumen skips redundant disk checks.
  **简** 批量更新重音文件名时，如果事件中的拼写都与磁盘一致，Lumen 可以更快地更新索引。在大目录中，如果一批通知里最多有四条的 Unicode 拼写与磁盘不同，Lumen 可以先核对可能匹配的名称，省去为整个目录建立等价拼写索引的开销。建立该索引时，Lumen 会原样保留 ASCII 后缀。ASCII 前缀中只有最后一个字符参与规范化，让 `e` 等字母能与后面的重音符号一起处理。精确匹配仍然优先，不同拼写的文件仍会分别更新。旧拼写下没有索引记录时，Lumen 会跳过多余的磁盘复查。
  **繁** 批次更新重音檔名時，如果事件中的拼法都與磁碟一致，Lumen 可以更快更新索引。在大型資料夾中，如果一批通知裡最多有四則的 Unicode 拼法與磁碟不同，Lumen 可以先核對可能相符的名稱，省去為整個資料夾建立等價拼法索引的負擔。建立該索引時，Lumen 會原樣保留 ASCII 尾碼。ASCII 前綴中只有最後一個字元參與正規化，讓 `e` 等字母能與後面的重音符號一起處理。精確比對仍然優先，不同拼法的檔案仍會分別更新。舊拼法下沒有索引記錄時，Lumen 會略過多餘的磁碟複查。

- **Incremental watcher path checks / 增量监听路径检查 / 增量監聽路徑檢查**
  **EN** Live indexing reuses the configured ancestor decision for files sharing a parent and selected root within one batch. It delays canonicalizing linked roots until an event falls outside the configured roots and reuses the root availability check during prefiltering. The writer still rechecks metadata, symlinks and offline state before changing rows.
  **简** 增量索引在同一批次中复用共享父目录和所选根目录的祖先规则判断。只有事件路径不在配置根目录下时才解析链接根，并在预筛选时复用根目录可用性检查。写入前仍会重新核对元数据、符号链接和离线状态。
  **繁** 增量索引在同一批次中重用共用上層資料夾和所選根目錄的祖先規則判斷。只有事件路徑不在設定根目錄下時才解析連結根，並在預篩選時重用根目錄可用性檢查。寫入前仍會重新核對中繼資料、符號連結和離線狀態。

- **Document text extraction / 正文抽取 / 正文擷取**
  **EN** Lumen now combines Korean letters into syllables as it reads, including syllables with a final consonant. It can copy longer runs of text containing Chinese characters, Japanese kana, extended Latin letters, Greek, Cyrillic and emoji. It still preserves single spaces between words, combines common Latin accents directly and applies the 120,000-character limit after normalization and whitespace cleanup. It now processes decomposed Japanese kana and Latin letters with two combining marks faster, including the accents in Vietnamese words such as “Việt”.
  **简** Lumen 现在可以直接把韩文字母合成音节，包括带收音的音节。除了汉字、日文假名和表情符号，整段复制也支持更多扩展拉丁字母、希腊字母和西里尔字母。仍保留词间的单个空格，直接合成常见的拉丁字母和重音符号，并在规范化和合并空白后按 12 万个字符截断。读取分解形式的日文假名和带两个组合标记的拉丁字母（如越南语“Việt”中的“ệ”）时，处理速度也有所提升。
  **繁** Lumen 現在可以直接把韓文字母合成音節，包括帶收音的音節。除了漢字、日文假名和表情符號，整段複製也支援更多擴充拉丁字母、希臘字母和西里爾字母。仍保留詞間的單一空格，直接合成常見的拉丁字母和重音符號，並在正規化和合併空白後以 12 萬個字元為上限。讀取分解形式的日文假名和帶兩個組合標記的拉丁字母（如越南語「Việt」中的「ệ」）時，處理速度也有所提升。

- **Keyboard navigation and result lists / 键盘导航与结果列表 / 鍵盤導覽與結果清單**
  **EN** The main window now uses the digit you press with ⌘1–9 to look up the sidebar view directly. It builds the shortcut list once at startup, skipping separators to match the displayed numbers.
  **简** 在主窗口按下 ⌘1–9 时，Lumen 直接用按下的数字键查找对应的侧栏页面。快捷键表仍在启动时生成一次，编号跳过分隔线，与侧栏显示一致。
  **繁** 在主視窗按下 ⌘1–9 時，Lumen 直接用按下的數字鍵查找對應的側邊欄頁面。快速鍵表仍在啟動時產生一次，編號略過分隔線，與側邊欄顯示一致。

  **EN** When the selected search result has focus in the main window, Enter, Command+Enter and Space now use that result directly to open it, reveal it in Finder or preview it. Buttons within the row keep their own keyboard controls.
  **简** 在主窗口中，焦点位于选中的搜索结果行时，按回车、⌘回车或空格会直接使用该结果打开文件、在访达中显示或预览。行内按钮保留各自的按键操作。
  **繁** 在主視窗中，焦點位於選取的搜尋結果列時，按 Enter、⌘Enter 或空白鍵會直接使用該結果開啟檔案、在 Finder 中顯示或預覽。列內按鈕保留各自的按鍵操作。

  **EN** Both windows read fewer key event properties when you type a space, open a result with Enter or preview it with Shift+Space. Escape still clears the query first. Quick Search treats a query containing only whitespace as empty.
  **简** 在两个窗口中输入空格、按回车打开结果或按 Shift+空格预览时，都会减少对按键事件属性的读取。按 Escape 仍会优先清空查询。快捷搜索仍将纯空白查询视为空。
  **繁** 在兩個視窗中輸入空白、按 Enter 開啟結果或按 Shift+空白鍵預覽時，都會減少讀取按鍵事件屬性的次數。按 Escape 仍會優先清空查詢。若查詢只有空白字元，快速搜尋仍會視為未輸入內容。

  **EN** Both windows now use the focused search field or selected row from native Home, End and Space events to avoid extra focus checks. Home and End still move the caret in the search field and jump to the first or last result when a row has focus.
  **简** 两个窗口处理 Home、End 和空格键时，会从原生按键事件识别已聚焦的搜索框或选中行，减少重复焦点查询。Home 和 End 在搜索框中仍移动光标，在结果行上仍跳到首条或末条。
  **繁** 兩個視窗處理 Home、End 和空白鍵時，會從原生按鍵事件辨識已聚焦的搜尋欄或選取列，減少重複焦點查詢。Home 和 End 在搜尋欄中仍移動游標，在結果列上仍跳到第一筆或最後一筆。

  **EN** Keyboard movement now reuses the focused field or row already carried by the key event, avoiding a duplicate active-element lookup while preserving focus repair for mouse and programmatic moves.
  **简** 键盘移动现在会复用按键事件已携带的搜索框或结果行，避免重复读取活动元素，同时保留鼠标和程序化移动的焦点修复。
  **繁** 鍵盤移動現在會重用按鍵事件已帶上的搜尋欄或結果列，避免重複讀取活動元素，同時保留滑鼠和程式化移動的焦點修復。

  **EN** When you hold Down or Ctrl+N in the main window, Lumen skips repeated loading work while the next page is on its way. New results are appended without copying the entire list each time.
  **简** 在主窗口长按下方向键或 Ctrl+N 时，Lumen 会在等待下一页期间跳过重复的加载操作。追加新结果时也无需每次复制整个列表。
  **繁** 在主視窗長按向下鍵或 Ctrl+N 時，Lumen 會在等候下一頁期間略過重複的載入作業。加入新結果時也無須每次複製整份清單。

  **EN** When you use the keyboard to open a file, show it in Finder, preview it or copy its path, the main window reads the offline status directly from the selected result. Both windows skip reading the query when Shift+Space or Space at the start of the search field triggers a preview.
  **简** 在主窗口用键盘打开文件、在访达中显示、预览或复制路径时，会直接使用选中文件的离线状态。两个窗口用 Shift+空格或在搜索框开头按空格预览时，都会跳过读取查询文本。
  **繁** 在主視窗用鍵盤打開檔案、在 Finder 中顯示、預覽或複製路徑時，會直接使用所選檔案的離線狀態。兩個視窗用 Shift+空白鍵或在搜尋欄開頭按空白鍵預覽時，都會略過讀取查詢文字。

  **EN** The main window reuses the selection marker's position when you revisit a result in the first 1,024 rows. Both windows do less work when you move the text cursor with the left and right arrow keys.
  **简** 主窗口会记住前 1,024 条结果中已访问行的选中标记位置，返回该行时直接复用。在两个窗口的搜索框中按左右方向键移动光标时，按键处理开销也更低。
  **繁** 主視窗會記住前 1,024 筆結果中已瀏覽列的選取標記位置，回到該列時直接沿用。在兩個視窗的搜尋框中按左右方向鍵移動游標時，按鍵處理的負擔也更低。

  **EN** With a result focused, repeated Home and End presses reuse the first and last rows in both windows. End follows new results as the main window loads more. In the search field, both keys still move the text cursor.
  **简** 结果行获得焦点后，主窗口和快捷面板会在反复按 Home 和 End 时复用首尾行。主窗口加载更多结果后，End 会跳到新的末行。在搜索框中，这两个键仍用于移动光标。
  **繁** 結果列取得焦點後，主視窗和快捷面板會在重複按下 Home 和 End 時重用首尾列。主視窗載入更多結果後，End 會跳到新的最後一列。在搜尋框中，這兩個鍵仍用於移動游標。

  **EN** In both windows, the arrow keys and Ctrl+N/P now move directly between neighboring results. The main window keeps the focused row selected when more results load. Holding an arrow key at the edge still brings the row into view without moving the selection marker again.
  **简** 在主窗口和快捷面板中，方向键和 Ctrl+N/P 现在可直接切换到相邻结果。主窗口追加结果时会保留当前行的焦点和选中状态。在首尾行长按方向键，仍会将该行滚入视野，同时省去重复移动指示条的开销。
  **繁** 在主視窗和快捷面板中，方向鍵和 Ctrl+N/P 現在可直接切換到相鄰結果。主視窗載入更多結果時會保留目前列的焦點和選取狀態。在首尾列長按方向鍵，仍會將該列捲入可見範圍，同時省去重複移動指示條的開銷。

- **Settings and preferences / 设置与偏好 / 設定與偏好**
  **EN** Lumen now saves compact JSON and skips rewriting an identical settings file. Reading existing settings avoids rebuilding the default folder list and exclusion rules when the file already contains them. Older settings remain readable. Changes still use a synced temporary file and atomic replacement.
  **简** 设置改用紧凑的 JSON 保存，文件内容完全相同时跳过写盘。读取时，若文件中已有扫描目录和排除规则，就不再构造对应的默认列表。旧版设置仍可读取。实际修改仍会先同步临时文件，再原子替换原文件。
  **繁** 設定改用精簡的 JSON 儲存，檔案內容完全相同時略過寫入。讀取時，若檔案中已有掃描資料夾和排除規則，就不再建立對應的預設清單。舊版設定仍可讀取。實際修改仍會先同步暫存檔，再以原子操作取代原檔。

- **Settings recovery and pause / 设置恢复与暂停 / 設定復原與暫停**
  **EN** When a preference is damaged, Lumen recovers saved searches and collections independently without copying both lists for validation. Pausing or resuming background work now keeps only the previous switch value for rollback. Changed settings still use a synced temporary file and atomic replacement.
  **简** 个别偏好损坏时，Lumen 分别恢复保存的搜索和合集，校验时省去两份列表的复制。暂停或恢复后台任务时，只保留开关原值供写入失败时回滚。实际修改仍会先同步临时文件，再原子替换原文件。
  **繁** 個別偏好損壞時，Lumen 分別復原已儲存的搜尋和合集，驗證時省去兩份清單的複製。暫停或恢復背景工作時，只保留開關原值供寫入失敗時回復。實際修改仍會先同步暫存檔，再原子取代原檔。

- **CLI query responses**
  **EN** `search`, `s` and `ask` write compact, single-line JSON with `--json` and emit fixed field names directly. For `ask --json`, this now includes the `semantic` and `keyword` keys inside `evidence`. Both output formats reserve space per page and reuse the escaped file name when it exactly matches the end of the path. JSON also reuses the encoded parent directory when the path exactly matches the parent, a slash and the file name. Both formats scan full blocks in pairs, look up two-byte JSON escapes and copy the text between them directly. When all 32 bytes in a pair need escaping, the encoder writes them in order without checking for gaps. Alfred shares each encoded path across four fields. It also reuses long parent directories in subtitles when the directory matches the path exactly and the home directory needs no escaping. Result order and output fields are unchanged.
  **简** `search`、`s` 和 `ask` 使用 `--json` 时输出紧凑的单行 JSON，直接写入固定字段名，包括 `ask --json` 输出中 `evidence` 下的 `semantic` 和 `keyword`。两种格式都按页预留空间，文件名与路径末尾完全一致时复用已转义的文件名。当路径与父目录、斜杠和文件名拼接的结果完全一致时，JSON 也会复用已转义的父目录。两种格式都成对扫描完整的文本块，查表写入双字节 JSON 转义序列，并直接复制转义字符之间的文字。如果一对文本块中的 32 个字节都需要转义，编码器会依次写入转义序列，跳过间隔检查。Alfred 的四个字段共用同一份已编码的路径。当较长的父目录与路径完全匹配且主目录无需转义时，副标题也会复用已编码的父目录。结果顺序和输出字段保持不变。
  **繁** `search`、`s` 和 `ask` 使用 `--json` 時輸出精簡的單行 JSON，直接寫入固定欄位名稱，包括 `ask --json` 輸出中 `evidence` 下的 `semantic` 和 `keyword`。兩種格式都按頁預留空間，檔名與路徑尾端完全一致時重用已跳脫的檔名。當路徑與上層目錄、斜線和檔名串接的結果完全一致時，JSON 也會重用已跳脫的上層目錄。兩種格式都成對掃描完整的文字區塊，查表寫入兩個位元組的 JSON 跳脫序列，並直接複製跳脫字元之間的文字。如果一對文字區塊中的 32 個位元組都需要跳脫，編碼器會依序寫入跳脫序列，略過間隔檢查。Alfred 的四個欄位共用同一份已編碼的路徑。當較長的上層目錄與路徑完全相符且家目錄無需跳脫時，副標題也會重用已編碼的上層目錄。結果順序和輸出欄位維持不變。

- **Office files and templates / Office 文件与模板 / Office 檔案與範本**
  **EN** Search text in 14 more file extensions, including XLSM, DOCM, PPSX and OpenDocument templates. Excel search now includes inline cell text alongside shared strings. Small archives need fewer disk seeks, especially for slide decks. Checking every worksheet adds work for shared-string-only files. Lumen never runs macros.
  **简** 正文搜索新增 14 种扩展名，包括 XLSM、DOCM、PPSX 和 OpenDocument 模板。Excel 现在能同时搜索共享字符串和单元格内联文字。小型压缩文档减少了磁盘寻址，多页演示文稿尤其受益。逐张检查工作表会增加纯共享字符串文件的读取开销。Lumen 不执行宏。
  **繁** 內文搜尋新增 14 種副檔名，包括 XLSM、DOCM、PPSX 和 OpenDocument 範本。Excel 現在能同時搜尋共用字串和儲存格內嵌文字。小型壓縮文件減少了磁碟定址，多頁簡報尤其受益。逐張檢查工作表會增加純共用字串檔案的讀取成本。Lumen 不執行巨集。

- **Search ranking**
  **EN** When matches otherwise tie, Lumen prefers complete words in file names before comparing open history. Searching for `plan` now puts `Plan-Q3.pdf` ahead of `Planet-Q3.pdf`. Fully indexed multiword queries merge matching file IDs in order.
  **简** 原有匹配得分相同时，Lumen 先比较文件名中的完整词，再比较打开记录。搜索 `plan` 时，`Plan-Q3.pdf` 会排在 `Planet-Q3.pdf` 前面。多词查询的各个词都有索引时，按顺序合并命中的文件 ID。
  **繁** 原有比對分數相同時，Lumen 先比較檔名中的完整詞，再比較開啟紀錄。搜尋 `plan` 時，`Plan-Q3.pdf` 會排在 `Planet-Q3.pdf` 前面。多詞查詢的各個詞都有索引時，依序合併符合的檔案 ID。

- **Preview rendering and highlighting / 预览渲染与高亮 / 預覽算繪與醒目標示**
  **EN** The main window and quick panel now prepare search terms once per result list. README previews reuse backgrounds and screenshots, and send repeated frames directly to FFmpeg. All 17 generated files matched the previous renderer byte for byte in the Linux comparison.
  **简** 主窗口和快捷面板每批结果只处理一次高亮词。README 预览复用背景和截图，重复帧直接送入 FFmpeg。Linux 对照中，生成的 17 个文件与原版逐字节一致。
  **繁** 主視窗和快速搜尋面板每批結果只處理一次醒目標示的搜尋詞。README 預覽重用背景和螢幕截圖，重複影格直接送入 FFmpeg。Linux 比對中，產生的 17 個檔案與原版逐位元組一致。

- **OCR queue / OCR 队列 / OCR 佇列**
  **EN** When indexing images and scanned PDFs, each worker reuses the bundled Vision helper to reduce startup time between files. Cancellation and the 60-second timeout still apply to each file. Custom single-file helpers keep their existing behavior.
  **简** 索引图片和扫描版 PDF 时，每个工作线程复用随应用提供的 Vision 助手，减少文件之间的启动等待。每个文件仍可取消，超时上限为 60 秒。自定义单文件助手的调用方式不变。
  **繁** 索引圖片和掃描版 PDF 時，每個工作執行緒重複使用隨應用程式提供的 Vision 輔助程式，縮短檔案之間的啟動等待。每個檔案仍可取消，逾時上限為 60 秒。自訂單檔輔助程式的呼叫方式不變。

- **OCR file filtering / OCR 文件筛选 / OCR 檔案篩選**
  **EN** When a full OCR scan checks file types first and finds one or two extensions in its sample, Lumen classifies each once. Files matching an unsupported extension such as ZIP can skip the size check. Other extensions still follow the usual rules.
  **简** 全库 OCR 扫描先筛选文件类型时，若样本中只有一两种扩展名，就对每种扩展名只分类一次。文件扩展名若与样本中不支持的扩展名（如 zip）完全匹配，即可跳过大小检查。其他扩展名仍按原规则筛选。
  **繁** 全庫 OCR 掃描先篩選檔案類型時，若樣本中只有一兩種副檔名，就對每種副檔名只分類一次。檔案副檔名若與樣本中不支援的副檔名（如 zip）完全相符，即可略過大小檢查。其他副檔名仍按原規則篩選。

- **OCR after index changes / 索引变更后的 OCR / 索引變更後的 OCR**
  **EN** On large indexes, full OCR scans can use SQLite memory mapping to recheck the queue faster after another connection updates the index.
  **简** 索引较大时，全库 OCR 扫描可使用 SQLite 内存映射，加快其他连接更新索引后的队列复查。
  **繁** 索引較大時，全庫 OCR 掃描可使用 SQLite 記憶體映射，加快其他連線更新索引後的佇列複查。

- **OCR queue rechecks / OCR 队列复查 / OCR 佇列複查**
  **EN** Once a full OCR pass has saved all pending results, another pass can report an empty queue immediately if the index is unchanged. New or changed files and incomplete writes still trigger a fresh check. Turning off OCR or content search releases the idle connection.
  **简** 全库 OCR 已写入所有待处理结果且索引未变时，再次扫描可直接报告队列为空。新增或修改文件、上轮写入未完成时，仍会重新检查。关闭 OCR 或正文搜索会释放空闲连接。
  **繁** 全庫 OCR 已寫入所有待處理結果且索引未變時，再次掃描可直接回報佇列為空。新增或修改檔案、上輪寫入未完成時，仍會重新檢查。關閉 OCR 或內文搜尋會釋放閒置連線。

- **OCR queue selection / OCR 队列筛选 / OCR 佇列篩選**
  **EN** The OCR queue skips unsupported extensions with fewer SQLite operations. When most sampled files have current text, the background pass checks timestamps and sizes by file ID before checking extensions. The three sampling probes share one query, and extension filters are built once per process. The watcher still reserves a slot for an image when documents fill a batch.
  **简** OCR 队列跳过不支持的扩展名时，SQLite 执行的步骤更少。若抽样文件中超过半数的正文仍为最新，后台扫描会先按文件 ID 核对时间戳和大小，再检查扩展名。三个抽样探针共用一次查询，扩展名条件在每个进程中只构建一次。文件监听批次被文档占满时，仍会为图片预留一个位置。
  **繁** OCR 佇列略過不支援的副檔名時，SQLite 執行的步驟更少。若抽樣檔案中超過半數的內文仍為最新，背景掃描會先依檔案 ID 核對時間戳記和大小，再檢查副檔名。三個抽樣探針共用一次查詢，副檔名條件在每個程序中只建立一次。檔案監看的批次被文件占滿時，仍會為圖片保留一個位置。

- **Semantic retrieval / 语义检索 / 語意檢索**
  **EN** Semantic search keeps only the requested top results while comparing vectors. It reuses unchanged vector counts and reads large indexes through a separate small SQLite page cache. Equal scores still use title, pinyin and folder matches, then modification time and file ID.
  **简** 语义检索在比较向量时只保留请求数量的最佳结果。索引未变时复用向量计数，大索引通过独立的小型 SQLite 页缓存读取。同分时仍按标题、拼音和目录匹配情况排序，再比较修改时间和文件 ID。
  **繁** 語意檢索在比較向量時只保留所要求數量的最佳結果。索引未變時重用向量計數，大型索引透過獨立的小型 SQLite 頁面快取讀取。同分時仍依標題、拼音及資料夾的符合程度排序，再比較修改時間與檔案 ID。

- **Live indexing / 增量索引 / 即時索引**
  **EN** Lumen waits for 25 ms of quiet when events concern a single path and 100 ms for multiple paths. A batch still spans at most 700 ms. Repeated notifications for unchanged files skip redundant index writes and still schedule any pending text extraction. When an editor saves by renaming a temporary file, Lumen skips the delete if the index has no entry for that temporary path or its children.
  **简** 只有一条路径发生变化时，Lumen 在连续 25 毫秒没有新事件后开始更新索引。涉及多条路径时仍等待 100 毫秒，每批最多收集 700 毫秒。文件未变化时，重复通知会跳过多余的索引写入，仍会安排待处理的正文抽取。编辑器通过重命名临时文件保存时，若索引中没有临时路径及其子路径的记录，Lumen 会跳过这次删除。
  **繁** 只有一條路徑發生變化時，Lumen 在連續 25 毫秒沒有新事件後開始更新索引。涉及多條路徑時仍等待 100 毫秒，每批最多收集 700 毫秒。檔案未變更時，重複通知會略過多餘的索引寫入，仍會安排待處理的內文擷取。編輯器透過重新命名暫存檔來儲存時，若索引中沒有暫存路徑及其子路徑的記錄，Lumen 會略過這次刪除。

- **Document text extraction / 正文抽取 / 內文擷取**
  **EN** Text extraction is faster for documents with isolated stacks of accents or Japanese kana stored separately from their voicing marks. Lumen can normalize a short sequence and resume copying the surrounding text. It still reuses the UTF-8 read buffer, avoids temporary strings for each HTML or Office tag, skips cloud-only files and limits each document to 120,000 characters.
  **简** 文档中偶尔出现叠加重音，或日文假名与浊音、半浊音符号分开存储时，正文抽取更快。Lumen 可以只对短片段做规范化，再继续成段复制后文。仍复用 UTF-8 读取缓冲区，避免为每个 HTML 或 Office 标签创建临时字符串，跳过仅在线文件，并保留每份文档 12 万字符的上限。
  **繁** 文件中偶爾出現疊加重音，或日文假名與濁音、半濁音符號分開儲存時，內文擷取更快。Lumen 可以只對短片段做正規化，再繼續成段複製後文。仍重複使用 UTF-8 讀取緩衝區，避免為每個 HTML 或 Office 標籤建立暫存字串，略過僅在線上的檔案，並保留每份文件 12 萬字元的上限。

- **Reusing search results / 复用搜索结果 / 重用搜尋結果**
  **EN** When you scroll through overlapping pages of the same search, Lumen can share cached file records across pages. Each page still checks whether its drives are available.
  **简** 在同一次搜索中滚动时，重叠的结果页可以共享缓存中的文件记录。每次显示结果时仍会检查磁盘是否可用。
  **繁** 在同一次搜尋中捲動時，重疊的結果頁可以共用快取中的檔案記錄。每次顯示結果時仍會檢查磁碟是否可用。

  **EN** When a search reuses a page or its ranking, Lumen checks each external drive once for that page. The next search checks again, even if the index has stayed the same. Narrowing a size or date range also takes less work to update the file type counts.
  **简** 搜索复用结果页或排名时，Lumen 对这一页中的每块外接盘只检查一次。即使索引没有变化，下次搜索也会重新检查。收窄大小或日期范围时，更新文件类型计数的开销也更低。
  **繁** 搜尋重用結果頁或排名時，Lumen 對這一頁中的每個外接磁碟只檢查一次。即使索引沒有變化，下次搜尋也會重新檢查。縮小大小或日期範圍時，更新檔案類型計數的負擔也更低。

- **Expanding and refining searches / 展开与细化查询 / 展開與細化查詢**
  **EN** After you choose “See all” in the quick panel, Lumen can reuse the ranking for up to 32 pages of 80 results, even when many matches were opened recently. When recently opened matches cluster near the top, the panel can leave more results to sort as you scroll. If the remaining results share a title rank and open history, Lumen can keep just the modification time and file ID for sorting. When a size or date filter narrows, Lumen can reuse a complete ranking of up to 1,024 matches and recount each file type. Both use the existing page memory budget. If you narrow the range again, Lumen can reuse matching records and text snippets from the previous first page. As you scroll, Lumen can reuse records and snippets from earlier pages even after the first page has scrolled out of view. It rechecks drive availability and loads only the missing rows.
  **简** 在快捷面板选择“查看全部”后，即使命中大量最近打开的文件，Lumen 也能复用最多 32 页的排名，每页 80 条。当最近打开的文件集中在前几页时，面板可将更多排序工作推迟到滚动时。若剩余结果的标题排名和打开加权相同，Lumen 可以只保存修改时间和文件 ID 用于排序。收窄大小或日期范围时，Lumen 可复用最多 1,024 条匹配记录的完整排名，并重新统计各文件类型的数量。两者均计入原有的页面缓存内存上限。再次收窄范围时，Lumen 还能复用上次查询首页中仍然匹配的文件记录和正文片段。连续滚动时，即使首屏已移出视野，Lumen 仍可复用之前页面里的文件记录和片段，重新检查磁盘是否在线，只补读缺少的记录。
  **繁** 在快速面板選擇「檢視全部」後，即使搜尋結果中有許多最近開啟的檔案，Lumen 也能重用最多 32 頁的排名，每頁 80 筆。當最近開啟的檔案集中在前幾頁時，面板可將更多排序工作延至捲動時。若剩餘結果的標題排名和開啟加權相同，Lumen 可以只保留修改時間與檔案 ID 來排序。縮小大小或日期範圍時，Lumen 可重用最多 1,024 筆相符記錄的完整排名，並重新統計各檔案類型的數量。兩者均計入原有的頁面快取記憶體上限。再次縮小範圍時，Lumen 還能重用上次查詢首頁中仍然相符的檔案記錄與內文片段。連續捲動時，即使第一頁已捲出畫面，Lumen 仍可重用先前頁面中的檔案記錄與片段，重新檢查磁碟是否在線，僅補讀缺少的記錄。

- **Repeated searches / 重复查询 / 重複查詢**
  **EN** Lumen keeps up to 16 recent result pages in memory per index. The quick panel can reuse a matching page from the main window. Searches refresh after index changes, changes to content search or expiration of a file's 30-day ranking boost. Each lookup rechecks external drive availability.
  **简** 每个索引在内存中最多保留 16 个最近使用的结果页。快捷面板可复用主窗口中匹配的页面。索引变化、正文搜索开关切换或文件打开后的 30 天排序加权到期时，查询会重新计算。每次查询都会复核外接盘的在线状态。
  **繁** 每個索引在記憶體中最多保留 16 個最近使用的結果頁。快捷面板可重用主視窗中相符的頁面。索引變更、內文搜尋開關切換或檔案開啟後的 30 天排序加權到期時，查詢會重新計算。每次查詢都會複查外接磁碟的連線狀態。

- **Large indexes / 大型索引 / 大型索引**
  **EN** After a scan, the overview, smart collections and timeline share a separate small page cache. The overview counts files by kind and folder in one pass, keeping only the eight busiest folders. The timeline updates monthly totals as it reads each file record, avoiding a large in-memory sort.
  **简** 扫描后，概览、智能集合和时间线共用独立的小型页缓存。概览一次读取就能按分类和文件夹统计文件，只保留文件数最多的八个文件夹。时间线每读一条文件记录就更新对应月份的统计，省去对大量记录的内存排序。
  **繁** 掃描後，概覽、智慧型集合與時間軸共用獨立的小型頁面快取。概覽只需讀取一次即可依分類和資料夾統計檔案，僅保留檔案數最多的八個資料夾。時間軸每讀取一筆檔案記錄就更新對應月份的統計，省去在記憶體中排序大量記錄的步驟。

- **Cold startup / 冷启动 / 冷啟動**
  **EN** On macOS and Linux, Lumen can ask the system to load cold index pages in 256 KiB chunks before reading them in order. An open taking at least 2 ms skips the random sample. Faster opens still sample if the system cannot confirm any uncached pages. Read-ahead stays within the first 32 MiB, and SQLite checks the entire index before migration. During read-ahead, Lumen times only the random samples. Sequential reads no longer query the clock for each block.
  **简** 在 macOS 和 Linux 上，Lumen 可在顺序读取前提示系统按 256 KiB 分块预取未缓存的索引页。打开耗时达到 2 毫秒时跳过随机抽读，打开较快且系统未能确认有缺页时仍会抽样。预读仍限于前 32 MiB，迁移前仍由 SQLite 完整校验索引。预读期间只对随机抽读计时，顺序读取时无需逐块查询时钟。
  **繁** 在 macOS 和 Linux 上，Lumen 可在循序讀取前提示系統以 256 KiB 為單位分批預取尚未快取的索引頁。開啟耗時達到 2 毫秒時略過隨機抽讀，開啟較快且系統未能確認有缺頁時仍會抽樣。預讀仍限於前 32 MiB，移轉前仍由 SQLite 完整驗證索引。預讀期間只對隨機抽讀計時，循序讀取時無需逐區塊查詢時鐘。

- **Startup and search / 启动与搜索 / 啟動與搜尋**
  **EN** Startup checks the last completed scan without recounting files. The main window and quick panel share counts until the index or content search setting changes. Startup statistics and the background integrity check use small, separate page caches. SQLite still runs `PRAGMA quick_check` before migration. Rebuilding the index preserves the OCR setting.
  **简** 启动时直接读取上次完成的扫描记录，省去重复统计。主窗口和快捷面板共享统计结果，索引或正文搜索设置变更后重新统计。启动统计和后台完整性复检各用独立的小型页面缓存。迁移前仍执行 SQLite 的 `PRAGMA quick_check`。重建索引时保留 OCR 设置。
  **繁** 啟動時直接讀取上次完成的掃描記錄，省去重複統計。主視窗和快捷面板共用統計結果，索引或內文搜尋設定變更後重新統計。啟動統計和背景完整性複查各用獨立的小型頁面快取。移轉前仍執行 SQLite 的 `PRAGMA quick_check`。重建索引時保留 OCR 設定。

- **Rescans after a run of changes / 连续变更后的重扫 / 連續變更後的重新掃描**
  **EN** When a run of changed files ends, the indexer resumes lightweight updates on the first unchanged file. It keeps the size and time indexes intact for that file. A file type change alone also preserves the cached hash, text and vectors. The `index_clustered_refresh` benchmark compares three ways of distributing 800 size changes across 4,000 files.
  **简** 批量重扫时，连续变更后的首个未改动文件即可恢复轻量更新，保留原有的大小和时间索引项。仅改变文件类型时，也会保留缓存的哈希、正文和向量。`index_clustered_refresh` 短基准比较 4,000 个文件中 800 次大小变化的三种分布。
  **繁** 批次重新掃描時，連續變更後的第一個未變動檔案即可恢復輕量更新，保留原有的大小和時間索引項目。僅變更檔案類型時，也會保留快取的雜湊、內文和向量。`index_clustered_refresh` 短基準比較 4,000 個檔案中 800 次大小變化的三種分布。

- **Mixed index batches / 新旧路径混合写入 / 新舊路徑混合寫入**
  **EN** When new and changed files alternate, Lumen uses recent writes in the same batch to decide whether to try an insert or a metadata update first. This saves SQLite calls and keeps version checks for existing paths. The `index_interleaved_rescan` and `index_interleaved_refresh` benchmarks cover batches with unchanged and resized files.
  **简** 批量扫描时，如果新增文件和有改动的文件交替出现，Lumen 会根据本批最近的写入结果决定先尝试插入还是更新元数据，减少 SQLite 调用。已有路径仍会核对版本。`index_interleaved_rescan` 和 `index_interleaved_refresh` 短基准覆盖混有未改动文件和大小变化文件的批次。
  **繁** 批次掃描時，如果新增檔案和有變更的檔案交替出現，Lumen 會根據同一批次最近的寫入結果決定先嘗試插入還是更新中繼資料，減少 SQLite 呼叫。既有路徑仍會核對版本。`index_interleaved_rescan` 和 `index_interleaved_refresh` 短基準測試涵蓋混有未變更檔案和大小變更檔案的批次。

- **Smaller rescan writes / 减少重扫写入 / 減少重新掃描寫入**
  **EN** When the file type stays the same and only one of size or modification time changes, bulk rescans can leave the other field’s index entries untouched. This also works after new paths appear in the batch. The Unix benchmark `index_partial_refresh` measures both cases on 1,024 files each. `index_append_then_rescan` covers 16 new paths followed by 3,984 unchanged files.
  **简** 批量重扫时，如果文件类型不变，大小和修改时间中仅一项发生变化，就可以保留另一项的索引记录。同批出现新路径后仍可这样更新。Unix 短基准 `index_partial_refresh` 分别用 1,024 个文件测量两种情况。`index_append_then_rescan` 测量同一批中先新增 16 条路径、再重扫 3,984 个未变文件的耗时。
  **繁** 批次重新掃描時，如果檔案類型不變，大小和修改時間中僅一項發生變化，就可以保留另一項的索引記錄。同一批出現新路徑後仍可這樣更新。Unix 短基準 `index_partial_refresh` 分別用 1,024 個檔案量測兩種情況。`index_append_then_rescan` 量測同一批先新增 16 筆路徑、再重新掃描 3,984 個未變檔案的時間。

- **Replaced files / 文件替换 / 檔案替換**
  **EN** When a replacement keeps its size, modification time and type, a bulk rescan can record the new version without rewriting those index entries. Stale hashes, text and vectors still expire together. The Unix benchmark `index_stamp_refresh` replaces 1,024 files and reports commit time, total time including the checkpoint and WAL frames.
  **简** 替换后的文件大小、修改时间和类型都没变时，批量重扫可以直接记录新版本，省去这些索引项的重写。旧哈希、正文和向量仍会同时失效。Unix 短基准 `index_stamp_refresh` 替换 1,024 个文件，分别报告写入提交耗时、含回写的总耗时和 WAL 帧数。
  **繁** 替換後的檔案大小、修改時間和類型都沒變時，批次重新掃描可以直接記錄新版本，省去這些索引項目的重寫。舊雜湊、內文和向量仍會同時失效。Unix 短基準 `index_stamp_refresh` 替換 1,024 個檔案，分別列出寫入提交時間、含寫回的總時間和 WAL 幀數。

- **Index rescans / 索引重扫 / 索引重新掃描**
  **EN** Bulk rescans keep the insert triggers in place until a new path arrives. When size, modification time, file type, cloud status and version stamp match, the writer updates only the scan generation and creation time. The short CJK index reuses separate buffers for names and folders. The `index_metadata_refresh` benchmark measures creation time changes and dense or sparse size and modification time changes on independent copies of a 10,000-row index.
  **简** 批量重扫遇到新路径时才暂停插入触发器。大小、修改时间、文件类型、云端状态和版本指纹一致时，只写入扫描代次和创建时间。中日韩短词索引分别复用文件名和目录的分词缓冲区。`index_metadata_refresh` 短基准使用同一个含 1 万条记录的索引的独立副本，分别测量仅创建时间变化、全部或部分文件的大小和修改时间变化。
  **繁** 批次重新掃描遇到新路徑時才暫停插入觸發器。大小、修改時間、檔案類型、雲端狀態和版本指紋一致時，只寫入掃描代次和建立時間。中日韓短詞索引分別重複使用檔名和資料夾的斷詞緩衝區。`index_metadata_refresh` 短基準使用同一個含 1 萬筆記錄的索引的獨立副本，分別測量僅建立時間變動、全部或部分檔案的大小和修改時間變動。

- **Search index writes / 搜索索引写入 / 搜尋索引寫入**
  **EN** New rows enter the search indexes in row ID order. With default settings, the trigram index uses a 2 MiB write buffer and an automatic merge threshold of eight segments. The `index_write_and_merge` benchmark reports outstanding FTS merges and final WAL checkpoints separately.
  **简** 新增记录按行 ID 顺序写入搜索索引。采用默认设置时，三元组索引使用 2 MiB 写入缓冲区，自动合并阈值为 8 段。`index_write_and_merge` 短基准单独报告剩余的全文索引合并耗时和各阶段末尾的 WAL 回写耗时。
  **繁** 新增記錄依列 ID 順序寫入搜尋索引。採用預設設定時，三元組索引使用 2 MiB 寫入緩衝區，自動合併門檻為 8 段。`index_write_and_merge` 短基準單獨列出剩餘的全文索引合併時間和各階段結束時的 WAL 寫回時間。

- **First-scan batch writes / 首扫批量写入 / 首次掃描批次寫入**
  **EN** When adding new paths, scan batches of four or more rows suspend only the two insert triggers, bulk-fill the name and CJK indexes, then restore the triggers. Update, delete and file-version triggers stay active, and the old path remains in place at the integer row-id boundary. In an isolated SQLite 20,000-row write-path run, the median fell from 0.589 s to 0.131 s (77.7% lower). This models index writing and does not measure a physical file walk.
  **简** 首扫批次达到 4 行并有新路径时，只暂时停用两条新增触发器，批量填充文件名和 CJK 索引，再恢复触发器。更新、删除和文件版本触发器继续生效，整数行 ID 接近边界时回退原路径。在隔离 SQLite 2 万行写入路径短测中，中位数从 0.589 秒降至 0.131 秒（降低 77.7%）。该测试只模拟索引写入，不测物理文件遍历。
  **繁** 首次掃描批次達到 4 筆且有新路徑時，只暫時停用兩條新增觸發器，批次填入檔名和 CJK 索引，再恢復觸發器。更新、刪除和檔案版本觸發器繼續生效，整數列 ID 接近邊界時回退原路徑。在隔離 SQLite 2 萬筆寫入路徑短測中，中位數從 0.589 秒降至 0.131 秒（降低 77.7%）。此測試只模擬索引寫入，不測量實體檔案遍歷。

- **Preview asset generation / 预览资产生成 / 預覽資產產生**
  **EN** The Pillow renderer caches repeated font objects while producing the README preview assets. Five `--covers-only` runs moved from a 1.054 s median to 0.916 s, 13.1% lower, with the same output paths and text.
  **简** Pillow 渲染器在生成 README 预览资产时缓存重复字体对象。`--covers-only` 运行 5 次的中位数从 1.054 秒降至 0.916 秒，降低 13.1%，输出路径和文案保持不变。
  **繁** Pillow 渲染器在產生 README 預覽資產時快取重複字型物件。`--covers-only` 執行 5 次的中位數從 1.054 秒降至 0.916 秒，降低 13.1%，輸出路徑和文案保持不變。

- **Short CJK query path**
  **EN** Names and folders now have a contentless FTS5 table for single CJK characters and adjacent pairs. The writer updates it transactionally and old indexes backfill in bounded, resumable batches. The existing trigram and content indexes continue to serve longer terms and document text.
  **简** 文件名和文件夹现在使用无正文 FTS5 表索引单个 CJK 字符和相邻双字。写入会在事务中同步更新，旧索引以有上限、可恢复的批次补建。较长词和文档正文继续使用原有 trigram 与正文索引。
  **繁** 檔名和資料夾現在使用無正文 FTS5 表索引單個 CJK 字元和相鄰雙字。寫入會在交易中同步更新，舊索引以有上限、可恢復的批次補建。較長詞和文件內文繼續使用原有 trigram 與正文索引。

- **Bounded evidence**
  **EN** In the isolated Linux benchmark, all 11 queries stayed under the 120 ms warm P95 target at 10,000 rows and in three 50,000-row trials. The slowest recorded first call was 1,111 ms. The benchmark uses synthetic database rows, does not measure a physical file walk and does not validate the 300,000-row target or a real Mac.
  **简** 在隔离 Linux 基准中，11 项查询在 1 万行规模和三轮 5 万行测试中都低于 120 ms 预热 P95 目标。记录到的最慢首次查询为 1,111 ms。基准使用合成数据库记录，不测物理文件扫描，也没有验证 30 万行目标或真实 Mac。
  **繁** 在隔離 Linux 基準中，11 項查詢在 1 萬筆規模和三輪 5 萬筆測試中都低於 120 ms 預熱 P95 目標。記錄到的最慢首次查詢為 1,111 ms。基準使用合成資料庫記錄，不測量實體檔案掃描，也沒有驗證 30 萬筆目標或真實 Mac。

### Verification status · 验证状态

- **EN** The repository still needs formal Cargo dependency resolution and final real-macOS verification for the v0.9.2 release candidate. Apple Developer ID signing and notarization are also incomplete.
  **简** v0.9.2 候选版本仍需完成正式 Cargo 依赖解析和真实 macOS 验证，Apple Developer ID 签名与公证也尚未完成。
  **繁** v0.9.2 候選版本仍需完成正式 Cargo 依賴解析和真實 macOS 驗證，Apple Developer ID 簽名與公證也尚未完成。

## [0.9.0] — 2026-11-21

Cloud sync folders, accent-insensitive names, and the bug-fix rounds since 0.8.1.

- **Cloud sync folders**: every folder in `~/Library/CloudStorage` (where macOS 12.3+ keeps File Provider apps: Dropbox, OneDrive, Google Drive, Box, Nutstore's new 云桥, and any other) is scanned as its own root while the rest of ~/Library stays skipped (Settings → Search powers → Cloud sync folders, `include_cloud_storage`, on by default). Live updates follow them like any root. To leave one service out, exclude its folder (Settings → Excluded folders).
- **Provider badges**: every result in iCloud Drive or a sync folder carries its service (`provider: { id, name }` on each record), worked out from where it lies: iCloud Drive, `~/Library/CloudStorage/<Service>…`, or a known client's own folder in home (`~/Dropbox`, `~/OneDrive`, `~/Google Drive`, `~/Box`, `~/BaiduNetdisk` for 百度网盘, `~/Nutstore Files` for 坚果云). Not downloaded: a cloud badge with the service's name; downloaded: a quiet name tag. Paths read "Dropbox › 工作" instead of `~/Library/CloudStorage/…`. CLI and Alfred name the service too. No schema change.
- **`cloud:` filter**: `cloud:dropbox`, `cloud:onedrive`, `cloud:gdrive`, `cloud:box`, `cloud:icloud`, `cloud:baidu` (`云盘:百度网盘`), `cloud:nutstore` (`云盘:坚果云`), the start of any other CloudStorage folder name (`cloud:pcloud`), `cloud:any`, `cloud:none`.
- **Never downloads to read**: files not on this Mac (dataless File Provider files, iCloud placeholders) were already skipped by the index's `cloud` flag; now every background read (text, OCR, duplicate fingerprints and full hashes) also checks the file itself right before opening it, so a file evicted since the last scan is not pulled back down. `lumen_core::content::extract` refuses such files.
- **Accents don't matter in names**: `resume` finds `Résumé.png`, `cafe` finds `Café` (also stored decomposed), `strasse` finds `Straße`, and `résumé` finds `resume.pdf`. Only Latin letters are folded: kana, Hangul and Chinese keep every mark, pinyin is unchanged. Folded names live in `files.name_py` before the pinyin; a one-time background migration (`fold_v1`, batched and resumable, run by the next scan) adds them to existing indexes. Accented names rank as name matches, and highlighting maps back to the original characters.
- **Fixes**: `lumen … | head` ends quietly (SIGPIPE, status 141) instead of panicking with "Broken pipe"; scanned PDFs OCR'd before `content.ocr` existed are found and labelled "in image" once (`ocr_flag_v1`: re-parses only the PDF text layer, never OCRs again, background pace, resumable); the first full hashing of many huge same-size files can be stopped (duplicates view → Stop; `Index::duplicates_cancellable`; finished hashes stay cached; Rebuild stops it too).
- **Space views are about this Mac**: Large files, Forgotten and the overview's forgotten count leave out files only in the cloud (online-only Dropbox/OneDrive/Google Drive files keep their full size, so they topped "files to clear out", and trashing one deleted it from the service). Totals, the timeline and search still include them.
- **Every provider id is a filter**: a service Lumen does not know is named by its folder without spaces, dots or underscores (`pCloud Drive` → `pclouddrive`), and `cloud:pclouddrive` now finds its files (it found nothing). `cloud:%` or `cloud:.` matches no service instead of guessing.
- **Sync folders added while running**: signing in to (or out of) a service adds (or removes) its folder in `~/Library/CloudStorage`; that now asks for a rescan like a drive plugged in, also when home is not a scanned folder (Lumen watches `~/Library/CloudStorage` itself then). Hidden and excluded folders are ignored.
- **A setting that fails to save does not take effect**: a change is applied to a copy and becomes the running setting only once saved, so a failed save no longer leaves it running and written by the next save. OCR, battery pause, semantic search and launch at login change only after the save (launch at login is set back if the save fails), and a rescan that cannot start is logged instead of reporting the saved change as failed.
- **Launch polish**: filter keys in Traditional Chinese (`類型:` `檔名:` `副檔名:` `後綴:` `資料夾:` `雲端:` `之後:`) and Traditional kind names (`影片` `圖片` `簡報` `試算表` `壓縮檔` `音訊` `文件`…); a **?** button in the search bar lists every filter; the empty search shows examples in your language; Settings → Log file → Show Log in Finder; the menu bar menu speaks Traditional Chinese and follows your first preferred language only; macOS permission prompts (Finder for Trash, Desktop, Documents, Downloads, external and network drives) explain why Lumen asks, and the app is signed with the Apple Events entitlement which the hardened runtime requires before Lumen may ask Finder to move files to the Trash (Put Back); the first-run privacy line now says plainly that Lumen goes online only to check for updates.
- **坚果云 in English**: its sync folder's path reads "Nutstore › …" in the English UI, as its badge does, instead of "坚果云 › …".

Bug-fix rounds since 0.8.1 — ten rounds of test → fix → retest (about 75 fixes, tests 30 → 93). Highlights:

- **Index safety**: no text or vectors landing on the wrong file after a rebuild; deleted, unreadable, ejected and symlinked roots handled correctly; overlapping roots indexed once; permission errors never delete files from the index.
- **Unicode**: file names, folders, text and queries normalized (NFC), so accented and Korean names are found whichever form macOS reports; existing indexes migrate in the background.
- **Reading**: HTML is now actually read; RTF accents and GB18030 files read correctly; scanned-PDF matches are labelled “in image”; moved and renamed documents stay searchable without a rescan.
- **Search**: quoted filter values (`in:"Application Support"`), `_`/`%` literal, FTS syntax in queries can no longer error, highlighting no longer breaks names.
- **Duplicates**: same-size files are hashed in full before they are called copies.
- **App**: commands run off the main thread, scans requested mid-scan are queued, watcher stops promptly, drives that come back are rescanned, Dock/tray always show the window, events reach only the window they are for, Settings errors revert switches, collection/month views show real totals.
- **CLI**: `scan` refuses a missing folder and stores absolute paths, `--json` prints one document, Alfred shows errors, exit codes fixed.

## [0.8.1] — 2026-11-18

Fixes from the first real-Mac test of 0.8.0.

- **Full Disk Access**: Lumen now tries to read a protected file before opening Settings, which is what makes macOS list it under Full Disk Access (it used to be missing from the list). The pane opens at the right address on macOS 13+ (System Settings) and earlier. A guide stays on screen with the steps, “Show Lumen in Finder” to drag it into the list if needed, live detection of the grant, and “Reopen Lumen”.
- **Lumen would not open again after the first run**: launch no longer runs a full integrity check of the index before the window appears (slow on big indexes, and a busy file — a Lumen still quitting — was mistaken for damage). Opening the index writes nothing unless the schema changed, retries while another process holds it, and only a file SQLite reports as corrupt or not a database is set aside. The full check runs 20 s after launch in the background and offers Rebuild if it fails.
- **One Lumen at a time** (single-instance): a second launch, e.g. the copy still on the DMG, brings up the running window instead of opening the index twice. Reopen and in-app updates quit first and open Lumen a second later, so the new process never meets the old one.
- **Dock icon always shows the window** (it used to toggle, hiding a window that was already open).
- **Log file**: `~/Library/Logs/app.lumen.desktop/Lumen.log` (launch, index state, panics).
- CI verifies the bundle signature and launches the built app: first launch, relaunch on the existing index, and a second instance.

## [0.8.0] — 2026-11-18

Polish: first launch, background work, errors with a fix, ranking, custom skips, and a 300 000-file load test.

- **Search while the first scan runs**: once 2 000 files are found, "Start searching now" leaves the scan running in the background (every batch is already committed); a toast says when it finishes. The done screen offers searches built from the user's own files (pinyin initials such as `nzzj → 2024年终总结.key`, plus `kind:pdf >10mb`). Engine: `Index::suggestions()`.
- **Background work stays out of the way** (`lumen_core::pace`): content reading, OCR and embedding run at macOS background priority (`PRIO_DARWIN_BG`, helpers included), and pause on battery (Settings → Background work, on by default), in Low Power Mode, or when the user presses Pause. They resume on their own. The live indicator says why it is paused (`pace://hold` event). The watcher only reads files changed in the last hour, so it never competes with the paused backlog.
- **Errors come with a fix**: Full Disk Access missing or revoked → a banner with "Grant access"; a scan that fails → "Retry"; a failed update → "Retry". A damaged index (failed `quick_check`) is set aside as `*.damaged-<ts>.db` and rebuilt on launch, with a note; Settings → Rebuild index does it on demand (`rebuild_index`).
- **Ranking**: within each relevance tier, files opened from Lumen in the last 30 days come first (most opened, then most recent). An exact name still wins. Schema adds an `opens` table in place.
- **Custom skips**: Settings → "Skip by folder name or type" — folder names skipped anywhere, and `*.ext` patterns for file types (`excluded_names`).
- **Faster on big indexes** (300 000 synthetic files, Linux aarch64 sandbox, slower than Apple silicon): searches with words now scan once instead of three times (page, total and chip counts from one pass, ranked in memory): `合同` 719 → 70 ms, `年终总结` 121 → 52 ms, `nzzj` 125 → 56 ms, `合同 >10mb after:2024` 1 343 → 63 ms. Words with 汉字 skip the pinyin column. Insights, Timeline and collections are cached until the index changes and warmed after each scan. `cargo test -p lumen-core --release --test scale -- --ignored`.

## [0.7.0] — 2026-11-18

- **Raycast extension** (`integrations/raycast`): Search Files and Search Files by Meaning, backed by `lumen --json`. Open, reveal, Quick Look, copy path, open with; iCloud / offline / relevance accessories.
- **Alfred workflow** (`integrations/alfred`, attached to each release as `Lumen.alfredworkflow`): `lf` and `la` keywords via the new `lumen --alfred search|ask` Script Filter output. ⌘↵ reveals.
- **`lumen://` URL scheme**: `search`, `ask` (meaning) and `quick` (the quick panel), each with `?q=`. Links that arrive while Lumen is launching are kept until the window is ready.
- **The `lumen` CLI is bundled** at `Lumen.app/Contents/MacOS/lumen` and finds the embedding helper next to itself; the Homebrew cask links it onto PATH.
- **iCloud Drive**: `~/Library/Mobile Documents/com~apple~CloudDocs` is scanned (Settings → Search powers → iCloud Drive) while the rest of ~/Library stays skipped. Files not on this Mac — `.name.icloud` placeholders (macOS ≤ 13) and dataless files (`SF_DATALESS`, macOS 14+, including Desktop & Documents in iCloud) — are indexed under their real name, marked “iCloud”, and never opened for content, OCR or duplicate fingerprints, so Lumen never triggers a download. Schema adds `files.cloud` in place.
- CI builds the CLI for both architectures and checks that it and the `lumen` URL scheme are inside the bundle.

## [0.6.1] — 2026-11-16

- **Chinese search by meaning**: when this Mac has no Chinese embedding model, the helper now asks macOS for Apple's on-demand Chinese language assets (NLContextualEmbedding, macOS 14+) and waits up to 3 minutes. Only Apple's model is downloaded; no file content leaves the Mac. Set `LUMEN_NO_ASSET_REQUEST=1` to opt out.
- Lumen checks `lumen-ocr embed-info` before every embedding pass and remembers which model each language used; when it changes (a model arrived, or macOS switched models), only that language's vectors are rebuilt.
- Privacy copy names the one-time model download.
- This release is also the first real-Mac test of in-app updates (0.6.0 → 0.6.1).

## [0.6.0] — 2026-11-15

- **Search by meaning (beta)**: describe a file instead of remembering its name ("北海道的雪景视频", "the lease I signed last year"). Every file gets one sentence vector built from its name, folder and first lines of text, from Apple's NaturalLanguage sentence embeddings via the bundled helper (`lumen-ocr embed`): on device, nothing to download. Chinese text uses the Chinese model, everything else the English one; queries are embedded with both. Vectors are stored as i8 (~0.5 KB per file) and searched by brute force in memory. Toggle with the ✦ button in the search bar or ⌘J; a keyword search with no results offers to retry by meaning. Settings → Search powers → Search by meaning. CLI: `lumen ask …`.
- Each language uses the best model the Mac already has: sentence embedding, else contextual embedding (macOS 14+, only if its assets are on disk; Lumen never requests a download), else averaged word vectors. If a Mac has no Chinese model at all, Chinese files simply stay out of meaning search; keyword search is unaffected. `lumen-ocr embed-info` shows what this Mac uses.
- Vectors are built after content reading, newest files first, and kept up to date on every scan (schema adds a `vectors` table; no rescan needed).
- **Homebrew**: `brew tap lyinet/lumen-finder https://github.com/lyinet/lumen-finder && brew install --cask lumen-finder`. CI updates the cask's version and checksum after each release; the cask clears the quarantine flag until releases are notarized.
- CI smoke-tests the embedding helper (related sentences must score closer than unrelated ones).

## [0.5.0] — 2026-11-15

- **Timeline** (sidebar, ⌘4): files grouped by the month they last changed, in local time, with the top kinds per month as a coloured bar; a month opens as a list with kind chips. Engine: `Index::timeline()` / `Index::month()`.
- **Share card**: Insights → Share card draws a 1080×1440 PNG (file count, total size, kind mix, most scattered kind, forgotten files, files touched this week) and saves it to the Desktop.
- **In-app updates** via tauri-plugin-updater: checks `latest.json` on GitHub Releases a minute after launch (Settings → Check for updates, on by default), shows a banner, downloads and verifies the minisign signature, then relaunches. Installs only on click.
- CI signs the update bundle (`TAURI_SIGNING_PRIVATE_KEY` secret) and publishes `Lumen_universal.app.tar.gz`, its `.sig` and `latest.json` with each tagged release.
- Navigation shortcuts are now ⌘1–9. Privacy copy updated: the update check is the only network request.

## [0.4.0] — 2026-11-15

- **Smart collections** (new sidebar page, ⌘3): invoices & receipts, contracts, IDs, screenshots, résumés. Each is a rule over the file name and the words inside documents, PDFs and images; counts, size and last change per collection, and a full list on click.
- **OCR**: a small Swift helper (`lumen-ocr`, Apple Vision + PDFKit, bundled as a sidecar) reads text in JPEG/PNG/HEIC/TIFF/WebP images (20 KB–40 MB) and in PDFs whose text layer is empty, up to 30 pages. Simplified/Traditional Chinese, English, plus Japanese and Korean on macOS 13+. Images are read after documents, newest first, 60 s limit per file. Settings → Search powers → Read text in images. Snippets from images are labelled "In image".
- Scanned PDFs read by v0.3 (empty text) are re-read once through OCR.
- **繁體中文** UI, chosen automatically for zh-TW / zh-HK / zh-MO / zh-Hant.
- CI builds the helper for arm64 + x86_64 and smoke-tests it on a screenshot before packaging.

## [0.3.0] — 2026-11-15

- **Quick panel**: the summon shortcut (and the menu bar icon) opens a Spotlight-style search box centered on the screen with the cursor. ↵ open · ⌘↵ reveal · ⌘Y Quick Look · ⌘C copy path · ⌘O / Tab show all in the main window · Esc or clicking away hides it. Empty query shows recent files. Can be turned off in Settings to summon the main window instead.
- **CJK text index rewritten** (schema v3): document text is indexed as overlapping two-character pieces in a contentless FTS5 table. Two-character Chinese searches 71 → 7.8 ms, index 163 → 98 MB, first read 11.2 → 8.5 s on the 4,000-document benchmark. v2 indexes re-read their documents once after upgrading.
- **Open at login** (LaunchAgent, starts hidden in the menu bar).
- **Appearance**: follow the system, or pin light or dark; applies to both windows and the native vibrancy.
- Changing appearance or panel options no longer triggers a rescan.

## [0.2.0] — 2026-11-15

**正文搜索 / Full-text search**
- Reads the words inside txt, md, org, rst, tex, csv, tsv, rtf, html, docx, pptx, xlsx, odt, odp, ods, epub and pdf (text layer). Pure Rust, on-device.
- Encodings: UTF-8, UTF-16 (BOM), GB18030/GBK for old Chinese text files.
- Every search word matches the name, pinyin, folder **or** the document text; name hits still rank first. Results that matched inside a file show the matching sentence.
- `name:` filter to search names only. Two-character Chinese words search text by substring; 3+ characters use a trigram FTS5 index.
- Runs after each scan and after live changes, only on files whose size/mtime moved. Files over 80 MB are skipped; up to 120k characters kept per file.
- Schema v2 (additive; v1 indexes upgrade in place).

**External drives**
- Mounted volumes under /Volumes are indexed (boot volume, Time Machine and installer images skipped). Files on an unplugged drive are kept and marked offline; plugging or ejecting a drive triggers a rescan.

**App**
- Duplicates: choose the copy to keep, move the rest to the Trash per group or all at once (two-click confirm).
- Menu bar icon (click to summon; Open / Rescan / Quit).
- Summon shortcut is configurable in Settings, with conflict detection.
- Full Disk Access detection with a deep link to System Settings, in onboarding and Settings.
- Live status shows document reading progress.

**CLI**
- `lumen content` reads document text; `lumen scan` does it automatically. Search output shows snippets and offline files.

**Build**
- CI moved to `macos-latest` (macOS 14 runners retired); tagging `v*` publishes the DMG to GitHub Releases.

## [0.1.0] — 2026-11-15
- First version: scan + live incremental index, pinyin search, filter language, insights, duplicates, Tauri shell, CLI.
