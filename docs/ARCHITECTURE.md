# Architecture

```
┌──────────────────────────── Lumen.app ────────────────────────────┐
│  app/ui  (HTML/CSS/JS, no build step)                              │
│    bridge.js ── invoke / listen ──┐      mock index in a browser   │
│                                   ▼                                │
│  app/src-tauri  (Rust, Tauri 2)                                    │
│    commands: snapshot search overview recent largest forgotten     │
│              duplicates start_scan cancel_scan set_roots           │
│              set_excluded open_path reveal quick_look              │
│              scan_large_files preview_large_cleanup               │
│              trash_large_files transfer_log commit_transfer       │
│    events:   tasks://changed  pace://hold                          │
│              index://changed  app://summon                         │
│    ⌥Space global shortcut · close = hide · Dock click = show       │
│                                   │                                │
│  crates/lumen-core  (pure Rust, platform-neutral, tested)          │
│    config ─ PathFilter (the one gate for every path)               │
│    scanner ─ ignore::WalkParallel → channel → batched UPSERT       │
│    watcher ─ notify (FSEvents) → 25/100 ms quiet → apply_paths     │
│    index  ─ SQLite WAL, files + files_fts + files_cjk              │
│    search ─ query language → SQL, facets, relevance                │
│    large_files ─ indexed candidates, groups, estimate, review     │
│    insights ─ overview, recent, largest, forgotten, duplicates     │
└────────────────────────────────────────────────────────────────────┘
        index.db + config.json in ~/Library/Application Support/app.lumen.desktop
```

## Key decisions

**Tauri 2 over a pure-Rust GUI.** The product's edge is feel: blur, springs,
staggered lists, a live radar. WebKit renders that at 120 Hz with tiny
binaries (~8 MB) while every byte of logic stays in Rust. The engine has no
UI dependency, so a native SwiftUI/GPUI shell or a menu-bar extra can reuse it.

**SQLite + FTS5 trigram over Tantivy.** File names are short; what users need
is *substring* matching in any script (`合同` inside `劳动合同扫描件`), which
trigram gives natively. One file, transactional, inspectable, and migrations
are trivial: the index is a cache of the disk, so the fallback for any schema
change is "drop and rescan".

**Generations for incremental scans.** Each scan stamps rows with
`seen_gen`; size/mtime changes bump `changed_gen` and clear the cached hash.
Rows not seen are deleted — except under roots that are configured but not
mounted (unplugged drive). The FTS trigger only fires on name/parent
changes, so rescans don't churn the full-text index.

- **EN** A bulk scan with room for new row IDs normally tries updates first. With an empty index or after two consecutive additions, it tries `INSERT … ON CONFLICT(path) DO NOTHING` first. Watchers, small batches and batches near the row ID limit keep their original UPSERTs and insert triggers.
- **简** 行号空间充足时，批量扫描通常先尝试更新。索引为空或连续新增两条记录后，优先执行 `INSERT … ON CONFLICT(path) DO NOTHING`。监听器、小批次和接近行号上限的批次沿用原有 UPSERT 和插入触发器。
- **繁** 列識別碼空間充足時，批次掃描通常先嘗試更新。索引為空或連續新增兩筆記錄後，優先執行 `INSERT … ON CONFLICT(path) DO NOTHING`。監聽器、小批次與接近列識別碼上限的批次沿用原有 UPSERT 和插入觸發器。

- **EN** On the first miss of the lightweight update in a batch with a positive row ID watermark, the writer checks the unique path index once. A missing path goes straight to insertion in the same immediate transaction. An existing path still goes through version and type checks.
- **简** 批次开始时最大行号为正，且轻量更新首次未命中时，写入器会查一次路径唯一索引。路径不存在就直接在同一立即事务内插入，已存在则继续检查版本和类型。
- **繁** 批次開始時最大列識別碼為正，且輕量更新首次未命中時，寫入器會查一次路徑唯一索引。路徑不存在就直接在同一立即交易內插入，已存在則繼續檢查版本和類型。

- **EN** Scans can use separate version checks and inserts from four rows up. At the first insert attempt, the writer counts the current row and the maximum number still to come. With fewer than six rows, it keeps both insert triggers. They update the trigram index and queue CJK work for batch end. With six or more, it temporarily drops both triggers. The `index_short_batches` benchmark compares 32 batches of 16 files with all new paths, one to eight additions at the end or one size change.
- **简** 扫描批次达到四行就可以分开检查版本和插入文件。首次尝试插入时，写入器把当前行计入剩余行数上限。不足六行就保留两条插入触发器，由它们更新三元索引并将中日韩短词任务排入队列，批末处理。达到六行则暂时移除这两条触发器。`index_short_batches` 基准每组写入 32 批，每批 16 个文件，对比全部新增、末尾新增一至八条和仅更改一个文件大小。
- **繁** 掃描批次達到四筆就可以分開檢查版本和插入檔案。首次嘗試插入時，寫入器把目前這筆計入剩餘筆數上限。不足六筆就保留兩個插入觸發器，由它們更新三元索引並將中日韓短詞任務排入佇列，批次結束時處理。達到六筆則暫時移除這兩個觸發器。`index_short_batches` 基準每組寫入 32 批，每批 16 個檔案，比較全部新增、末尾新增一至八筆和僅變更一個檔案大小。

- **EN** With the insert triggers disabled, the writer reads each new row ID on the same connection and indexes short CJK terms directly from the name and parent. ASCII-only rows and path conflicts skip this step. The trigram index and pending CJK rows are still processed at batch end in the same transaction.
- **简** 停用插入触发器时，写入器在同一连接上读取每个新增行号，直接从文件名和父目录提取中日韩短词并写入索引。两者均为 ASCII 或路径冲突时跳过这一步。三元索引和待处理的中日韩短词仍在同一事务的批次末尾处理。
- **繁** 停用插入觸發器時，寫入器在同一連線上讀取每個新增列識別碼，直接從檔名和上層目錄擷取中日韓短詞並寫入索引。兩者皆為 ASCII 或路徑衝突時略過這一步。三元索引與待處理的中日韓短詞仍在同一交易的批次結尾處理。

- **EN** If the update that only sets `seen_gen` and `ctime` misses, the batch can reuse an already prepared insert before trying other updates. By default, eight consecutive misses switch the order back to updates until the next hit. Each row gets at most one insert attempt. A path conflict still goes through version checks in the same immediate transaction.
- **简** 若只写入 `seen_gen` 和 `ctime` 的更新未命中，批内可先复用已准备的插入语句，再尝试其他更新。默认连续八次未命中后恢复更新优先，直到该更新再次命中。每条记录最多尝试插入一次。路径冲突时，仍在同一个立即事务中核对版本。
- **繁** 若只寫入 `seen_gen` 和 `ctime` 的更新未命中，批次內可先重用已準備的插入陳述式，再嘗試其他更新。預設連續八次未命中後恢復更新優先，直到該更新再次命中。每筆記錄最多嘗試插入一次。路徑衝突時，仍在同一個立即交易中核對版本。

- **EN** `InsertOrder` can override that default within a batch. It skips rows handled by the lightweight update and tracks what follows an insert separately from what follows an update. If the last four outcomes after the same operation agree, it tries that outcome first next time. A different outcome resets just that run.
- **简** `InsertOrder` 可在批内调整上述默认顺序。它跳过已由轻量更新处理的行，分别记录插入后和更新后的下一次写入结果。若同一种操作之后最近四次结果一致，下次就先尝试对应的写入。结果变化时，只重置这一组计数。
- **繁** `InsertOrder` 可在批次內調整上述預設順序。它略過已由輕量更新處理的資料列，分別記錄插入後和更新後的下一次寫入結果。若同一種操作之後最近四次結果一致，下次就先嘗試對應的寫入。結果改變時，只重設這一組計數。

- **EN** Bulk scans can update existing paths even after appending new ones. For a file of the same type, a size change alone leaves both time indexes intact. A modification time change alone leaves the size index intact. A new stamp or cloud state alone leaves all three intact. These updates clear the hash and trigger invalidation of text and both vector caches. Each specialized update backs off independently after eight misses and retries after 64, then 128, then every 256 eligible rows until a hit. The general update and UPSERT still compare versions.
- **简** 批量扫描在追加新路径后仍可局部更新已有路径。文件类型不变时，仅大小变化可保留两个时间索引，仅修改时间变化可保留大小索引，仅指纹或云端状态变化可保留这三个索引。更新时一并清除哈希，触发器使正文和两种向量缓存失效。各条局部更新语句独立计数，连续未命中八次后，先隔 64 条、再隔 128 条、之后每 256 条符合条件的记录重试一次，命中后恢复逐条尝试。常规更新和 UPSERT 仍会比较版本。
- **繁** 批次掃描在新增路徑後仍可局部更新既有路徑。檔案類型不變時，僅大小變動可保留兩個時間索引，僅修改時間變動可保留大小索引，僅指紋或雲端狀態變動可保留這三個索引。更新時一併清除雜湊，觸發器使內文和兩種向量快取失效。各條局部更新陳述式獨立計數，連續未命中八次後，先隔 64 筆、再隔 128 筆、之後每 256 筆符合條件的記錄重試一次，命中後恢復逐筆嘗試。一般更新和 UPSERT 仍會比較版本。

- **EN** The general version update only matches changes to size, modification time, cloud state or stamp. It clears the hash in the same write. If it misses while the lightweight update is paused, the writer retries that update immediately. A hit resets the wait. A type-only change writes just `kind`, `ctime` and `seen_gen`. An already prepared insert can handle a new path before these two checks.
- **简** 通用版本更新只匹配大小、修改时间、云端状态或指纹有变化的行，并在同一次写入中清空哈希。若未命中且轻量更新处于退避期，写入器会立即重试轻量更新，命中即结束退避。仅类型变化时只写入 `kind`、`ctime` 和 `seen_gen`。已有的插入语句可在这两项检查前处理新路径。
- **繁** 一般版本更新只比對大小、修改時間、雲端狀態或指紋有變化的資料列，並在同一次寫入中清空雜湊。若未命中且輕量更新處於退避期，寫入器會立即重試輕量更新，命中即結束退避。僅類型變更時只寫入 `kind`、`ctime` 和 `seen_gen`。已準備的插入陳述式可在這兩項檢查前處理新路徑。

**First search and progress.** The walker counts discoveries in `files_found`.
The writer increments `files_indexed` only after SQLite commits. The first
batch flushes at 256 rows or roughly 300 ms and later batches at 4,000 rows
or roughly one second. These thresholds trigger a flush. Slow drives can take longer. A
separate reader can search by name as soon as the first rows commit. The
single-folder onboarding action disables automatic cloud and drive roots
in the same settings write.

**Background work.** The main window reads `snapshot.tasks` and subscribes
to `tasks://changed`. Each event carries the full state with a monotonically
increasing revision. A pass has its own cancellation token and one queued
rerun at most. Stop cancels all three stages and drops queued passes.
An explicit rescan continues from committed data. Manual Pause persists
in `background_paused`. The desktop watcher hands extraction to the same
scheduler. Image OCR counts form a subset of the text queue. Scanned PDFs
remain in the document count because they are identified during extraction.

**OCR queue / OCR 队列 / OCR 佇列**

- **EN** With OCR enabled and a helper registered, each index can keep one idle SQLite writer with an 8 MiB page cache target. A full pass takes the writer out of its slot before database work or callbacks. Concurrent passes can open their own connections. Cancellation or an error discards the writer. Resetting the index or disabling OCR or content search releases the idle writer. Folder scans and the watcher use separate connections.
- **简** 启用 OCR 且已注册助手时，每个索引可保留一个空闲的 SQLite 写连接，页缓存目标为 8 MiB。全库扫描先取出连接并释放锁，再操作数据库或调用进度回调。重叠的扫描可自行打开连接。取消或出错时丢弃本轮连接。重置索引、关闭 OCR 或正文搜索会释放空闲连接。目录扫描和文件监听各用独立连接。
- **繁** 啟用 OCR 且已註冊輔助程式時，每個索引可保留一個閒置的 SQLite 寫入連線，頁面快取目標為 8 MiB。全庫掃描先取出連線並釋放鎖，再操作資料庫或呼叫進度回呼。重疊的掃描可自行開啟連線。取消或發生錯誤時會捨棄該輪連線。重設索引、關閉 OCR 或內文搜尋會釋放閒置連線。資料夾掃描與監看器各用獨立連線。

- **EN** When the highest and lowest file IDs differ by at least 2,047, the full OCR writer asks SQLite to map up to 8 MiB of the main database file. This can reduce page reads after another connection commits. The limit applies only to `main` on this writer. Attached databases, other connections and the page cache keep their own settings. Sparse IDs can trigger the request early. SQLite still checks the WAL for newer pages and can use ordinary reads if mapping is unavailable.
- **简** 当文件 ID 的最大值与最小值相差至少 2,047 时，全库 OCR 写连接请求 SQLite 映射主数据库文件开头最多 8 MiB，以减少其他连接提交后的页面读取。映射上限仅对该写连接的 `main` 生效，附加数据库、其他连接及页缓存的设置保持不变。ID 稀疏时可能提前请求映射。SQLite 仍会检查 WAL 中的更新页，映射不可用时可按常规方式读取。
- **繁** 當檔案 ID 的最大值與最小值相差至少 2,047 時，全庫 OCR 寫入連線會請求 SQLite 映射主資料庫檔案開頭最多 8 MiB，以減少其他連線提交後的頁面讀取。映射上限僅對該寫入連線的 `main` 生效，附加資料庫、其他連線及頁面快取的設定保持不變。ID 稀疏時可能提早請求映射。SQLite 仍會檢查 WAL 中較新的頁面，無法映射時可按一般方式讀取。

- **EN** A full OCR pass records SQLite `data_version` before selecting jobs and the same writer’s `total_changes` after migrations and writes. This preserves invalidation by other connections even during progress callbacks. Only an empty queue or a commit for every selected job qualifies. If both counters still match, the next full pass sends one finished progress event with zero jobs and skips the scan. Otherwise it rebuilds the queue from current file and content versions using prepared statements. The writer retains no jobs or read transaction.
- **简** 全库 OCR 在筛选任务前记录 SQLite 的 `data_version`，迁移和写入完成后再记录同一连接的 `total_changes`。即使其他连接在进度回调期间提交更改，也会使记录失效。只有队列本来就为空或所有入选任务均已提交，才保留这两个值。下次全库扫描时两者仍一致，就只发送一次任务数为零的完成进度。否则用预编译语句按当前文件与正文版本重建队列。连接不保留任务或读事务。
- **繁** 全庫 OCR 在篩選工作前記錄 SQLite 的 `data_version`，移轉與寫入完成後再記錄同一連線的 `total_changes`。即使其他連線在進度回呼期間提交變更，也會使記錄失效。只有佇列原本就為空或所有選取的工作均已提交，才保留這兩個值。下次全庫掃描時兩者仍一致，就只傳送一次工作數為零的完成進度。否則以預先編譯的陳述式依目前檔案與內文版本重建佇列。連線不保留工作或讀取交易。

- **EN** Each indexing worker starts the bundled Vision helper on demand and sends one path at a time. The reply carries the request ID and UTF-8 byte count. Zero bytes means no text. A dash means the file failed and can be retried. Cancellation, a 60-second timeout or a broken reply discards the session. The worker releases it on pause or completion. Direct reads, paths with line breaks and single-file helpers still require a successful exit. The short benchmark checks stored text and OCR flags with a local script and excludes Vision inference.
- **简** 每个索引工作线程按需启动随应用提供的 Vision 助手，每次发送一个路径。回复包含请求编号和 UTF-8 字节数。零字节表示没有文字，短横线表示该文件失败，可重试。取消、单文件超时 60 秒或回复损坏时丢弃会话，暂停或结束时释放助手。直接读取、含换行的路径和单文件助手仍须成功退出才接收结果。短基准用本地脚本核对入库文字和 OCR 标记，不含 Vision 推理。
- **繁** 每個索引工作執行緒按需啟動隨應用程式提供的 Vision 輔助程式，每次傳送一個路徑。回覆包含請求編號和 UTF-8 位元組數。零位元組表示沒有文字，短橫線表示該檔案失敗，可重試。取消、單檔逾時 60 秒或回覆損壞時捨棄工作階段，暫停或結束時釋放輔助程式。直接讀取、含換行的路徑和單檔輔助程式仍須成功結束才接收結果。短基準用本機指令碼核對寫入的文字和 OCR 標記，不含 Vision 推論。

- **EN** When a full OCR scan checks types first, SQLite counts distinct extensions in the sample. For one or two extensions, the minimum and maximum identify every sampled extension. Lumen classifies each once and binds the names as SQL parameters. For unsupported extensions, the query places an exact exclusion before the size and type checks. Only exact matches reuse a classification. Images still need to be 20 KiB–40 MiB. Unmatched rows and samples with more than two extensions use the full filter.
- **简** 全库 OCR 先筛选类型时，SQLite 统计样本中不同扩展名的数量。若只有一两种，取字典序最小值和最大值就能得到全部样本扩展名。Lumen 对每种只分类一次，并将名称绑定为 SQL 参数。查询在大小和类型检查前先排除与样本中不支持的扩展名完全匹配的行。只有完全匹配才复用分类，图片仍须在 20 KiB 至 40 MiB 之间。未匹配的行或超过两种扩展名的样本沿用完整筛选。
- **繁** 全庫 OCR 先篩選類型時，SQLite 統計樣本中不同副檔名的數量。若只有一兩種，取字典序最小值和最大值就能得到全部樣本副檔名。Lumen 對每種只分類一次，並將名稱繫結為 SQL 參數。查詢在大小和類型檢查前先排除與樣本中不支援的副檔名完全相符的資料列。只有完全相符才沿用分類，圖片仍須在 20 KiB 至 40 MiB 之間。未相符的資料列或超過兩種副檔名的樣本沿用完整篩選。

- **EN** In `ocr_queue_throughput`, combine `LUMEN_OCR_ARCHIVES=5000` and `LUMEN_OCR_THUMBNAILS=5000` to seed equal numbers of ZIPs and small PNGs. Use `LUMEN_OCR_ARCHIVE_SIZES=small` for ZIPs below 20 KiB or `mixed` for sizes on both sides of that boundary. The default is `regular`. Neither fixture should reach the helper.
- **简** 在 `ocr_queue_throughput` 中同时设置 `LUMEN_OCR_ARCHIVES=5000` 和 `LUMEN_OCR_THUMBNAILS=5000`，可预填等量 ZIP 和小型 PNG。用 `LUMEN_OCR_ARCHIVE_SIZES=small` 生成小于 20 KiB 的 ZIP，或用 `mixed` 生成大小分布在此界限两侧的 ZIP，默认值为 `regular`。两类文件均不应交给助手。
- **繁** 在 `ocr_queue_throughput` 中同時設定 `LUMEN_OCR_ARCHIVES=5000` 和 `LUMEN_OCR_THUMBNAILS=5000`，可預填等量 ZIP 和小型 PNG。用 `LUMEN_OCR_ARCHIVE_SIZES=small` 產生小於 20 KiB 的 ZIP，或用 `mixed` 產生大小分布在此界限兩側的 ZIP，預設值為 `regular`。兩類檔案均不應交給輔助程式。

- **EN** With OCR enabled, files over 80 MiB are skipped and images must be 20 KiB–40 MiB. On a full background pass, Lumen samples up to eight rows at each quarter point of the file ID range if the range spans at least 256 IDs. The three probes share one SQLite query. If more than half of the sampled rows have matching content timestamps and sizes (at least 13 for a full sample of 24), SQLite joins by file ID and compares versions before checking extensions. A missing or stale version still needs a type check. Otherwise SQLite checks extensions first and joins only matching versions. Both orders check every candidate, and the extension predicates are built once per process. Folder scans and the watcher skip sampling. The watcher checks separately for an image only when all 501 candidates are documents and keeps at most 500 jobs.
- **简** 启用 OCR 后，队列跳过超过 80 MiB 的文件，图片须在 20 KiB 至 40 MiB 之间。全库后台扫描时，若文件 ID 最大值与最小值之差至少为 256，Lumen 会从 ID 范围的三个四分点各抽取最多 8 行，三个探针共用一次 SQLite 查询。若实际抽到的行中，正文时间戳和大小与文件一致的超过半数（抽满 24 行时至少 13 行），SQLite 按文件 ID 关联，先核对版本，仅在正文缺失或过期时检查扩展名。否则先筛扩展名，再仅关联版本匹配的正文。两种顺序都会核对每个候选项，扩展名条件在每个进程中只构建一次。指定文件夹扫描和监听器不抽样。仅当 501 个候选项全是文档时，监听器才另查一张图片，每批最多保留 500 项。
- **繁** 啟用 OCR 後，佇列略過超過 80 MiB 的檔案，圖片須在 20 KiB 至 40 MiB 之間。全庫背景掃描時，若檔案 ID 最大值與最小值之差至少為 256，Lumen 會從 ID 範圍的三個四分點各抽取最多 8 列，三個探針共用一次 SQLite 查詢。若實際抽到的列中，內文時間戳記和大小與檔案一致的超過半數（抽滿 24 列時至少 13 列），SQLite 依檔案 ID 關聯，先核對版本，僅在內文缺失或過期時檢查副檔名。否則先篩選副檔名，再僅關聯版本相符的內文。兩種順序都會核對每個候選項，副檔名條件在每個程序中只建立一次。指定資料夾掃描和監看器不抽樣。僅當 501 個候選項全是文件時，監看器才另查一張圖片，每批最多保留 500 項。

- **EN** In `ocr_queue_throughput`, set `LUMEN_OCR_FILES=8` and `LUMEN_OCR_CACHED=10000` to time eight additions and a second pass with no pending files. Set `LUMEN_OCR_ARCHIVES` to add a chosen number of ZIP entries without cached text. Both seed counts default to zero.
- **简** 运行 `ocr_queue_throughput` 时，设置 `LUMEN_OCR_FILES=8` 和 `LUMEN_OCR_CACHED=10000`，可测量新增 8 张图片和无待处理文件时的复查耗时。设置 `LUMEN_OCR_ARCHIVES` 可加入指定数量的无正文缓存 ZIP 记录。两种预填数量均默认为零。
- **繁** 執行 `ocr_queue_throughput` 時，設定 `LUMEN_OCR_FILES=8` 和 `LUMEN_OCR_CACHED=10000`，可測量新增 8 張圖片和無待處理檔案時的複查耗時。設定 `LUMEN_OCR_ARCHIVES` 可加入指定數量的無內文快取 ZIP 記錄。兩種預填數量均預設為零。

- **EN** The benchmark reports an unchanged pass (`recheck_ms`), a pass after a separate connection updates one `seen_gen` value (`refresh_ms`), and a pass after a WAL checkpoint and another such update (`post_checkpoint_ms`). Timers exclude the updates and checkpoint. Each pass must finish with zero jobs and one progress event.
- **简** 基准分别报告索引未变时的复查（`recheck_ms`）、另一连接更新一行 `seen_gen` 后的复查（`refresh_ms`），以及完成 WAL 检查点并再次更新一行后的复查（`post_checkpoint_ms`）。更新和检查点不计时。每次复查均须有零个任务，且仅上报一次完成进度。
- **繁** 基準分別回報索引未變時的複查（`recheck_ms`）、另一連線更新一列 `seen_gen` 後的複查（`refresh_ms`），以及完成 WAL 檢查點並再次更新一列後的複查（`post_checkpoint_ms`）。更新和檢查點不計時。每次複查均須有零個工作，且僅回報一次完成進度。

**Live indexing / 增量索引 / 即時索引**

- **EN** The watcher reads each parent directory once per batch and keeps names that need Unicode spelling checks in directory order. After 64 exact hits, the next lookup indexes the original spellings and their positions. For each of the first four exact misses, the watcher scans the listing once to collect candidate references. It rules out names with different ASCII initials or a mismatch within the two trailing ASCII runs. The four lookups share a limit of 64 candidates per directory per batch. Each miss counts even if no candidates remain. Within the limit, the watcher compares NFC forms and chooses the first equivalent in directory order. Exceeding the limit or missing a fifth time triggers the full NFC index. For each key, the watcher normalizes the span from the first through the last non-ASCII character, including the preceding ASCII character if present. This keeps a base letter with any combining marks. The rest of the name stays unchanged. Exact matches always take priority. A partial listing cannot establish that a path is an alias.
- **简** 监听器每批只读取一次各父目录，按列出顺序保留需要核对 Unicode 拼写的名称。精确命中 64 次后，下次查找时为原始拼写及其位置建立索引。前四次精确匹配失败时，每次只遍历一遍目录名单，保留候选名称的引用。若两边的首字符都是 ASCII 且不同，或从末尾逐位比较时发现两个不同的 ASCII 字符，就排除该名称。遇到非 ASCII 字符即停止比较后缀。每批每个目录的四次查找合计最多比较 64 个候选，没有候选也算一次查找。在此范围内，监听器比较 NFC 形式并选取目录中最先列出的等价拼写。超过上限或第五次精确匹配失败时，建立完整的 NFC 索引。生成索引键时，只对首个到最后一个非 ASCII 字符之间的整段做规范化。若前面还有 ASCII 字符，则把紧邻的那一个也纳入，确保基字符能与后面的组合标记一起处理。其余部分原样保留。始终优先选择精确拼写。目录读取不完整时，不能据此认定路径是别名。
- **繁** 監聽器每批只讀取一次各上層資料夾，依列出順序保留需要核對 Unicode 拼法的名稱。精確命中 64 次後，下次查找時為原始拼法及其位置建立索引。前四次精確比對失敗時，每次只走訪一次資料夾清單，保留候選名稱的參照。若兩邊的首字元都是 ASCII 且不同，或從末尾逐一比對時發現兩個不同的 ASCII 字元，就排除該名稱。遇到非 ASCII 字元即停止比對尾碼。每批每個資料夾的四次查詢合計最多比對 64 個候選，沒有候選也算一次查詢。在此範圍內，監聽器比對 NFC 形式並選取資料夾中最先列出的等價拼法。超過上限或第五次精確比對失敗時，建立完整的 NFC 索引。建立索引鍵時，只將首個到最後一個非 ASCII 字元之間的整段正規化。若前面還有 ASCII 字元，則把緊鄰的那一個也納入，確保基底字元能與後面的組合標記一起處理。其餘部分原樣保留。始終優先選擇精確拼法。資料夾讀取不完整時，不能據此認定路徑是別名。

- **EN** The watcher waits for 25 ms of quiet for one distinct path, including repeated events for that path. The second distinct path extends the quiet period to 100 ms. Collection stops at 700 ms from the first event or 8,192 distinct paths. Idle checks stay at 700 ms. Each transaction covers up to 256 input paths. The watcher commits pending changes and checks for symlinks again before walking a directory in separate transactions.
- **简** 监听器收到单条路径的事件后，等待 25 毫秒没有新事件就结束收集，同一路径的重复通知也适用。出现第二条不同路径后，等待时间延长到 100 毫秒。距首个事件满 700 毫秒或收集到 8,192 条不同路径时立即结束本批。空闲检查仍为每 700 毫秒一次。每次事务最多处理 256 条输入路径。遍历目录前先提交待处理变更，再复查符号链接。目录遍历使用独立事务。
- **繁** 監聽器收到單一路徑的事件後，等待 25 毫秒沒有新事件就結束收集，同一路徑的重複通知也適用。出現第二條不同路徑後，等待時間延長到 100 毫秒。距首個事件滿 700 毫秒或收集到 8,192 條不同路徑時立即結束本批。閒置檢查仍為每 700 毫秒一次。每次交易最多處理 256 條輸入路徑。走訪資料夾前先提交待處理變更，再複查符號連結。走訪資料夾使用獨立交易。

- **EN** Under the writer lock, the watcher rechecks file metadata and the version stamp. A matching row in the same scan generation skips the update, preserving cached search pages when the batch leaves the index unchanged. The watcher still records the file for text extraction, checks for stale descendants and processes pending CJK names.
- **简** 监听器持有写锁时重新核对文件元数据和版本指纹。同一扫描代次内完全匹配的记录会跳过更新，整批索引没有变化时可保留搜索结果缓存。监听器仍会登记待抽取正文的文件、检查残留的子路径并处理待索引的中日韩名称。
- **繁** 監聽器持有寫入鎖時重新核對檔案中繼資料和版本指紋。同一掃描代次內完全符合的記錄會略過更新，整批索引沒有變化時可保留搜尋結果快取。監聽器仍會登記待擷取內文的檔案、檢查殘留的子路徑並處理待索引的中日韓名稱。

- **EN** For missing paths and spellings absent from the directory listing, the watcher checks the exact name and the range of descendants in the index for each possible spelling. An empty range with no exact match needs no further disk check. Before deleting any matching rows, it rechecks the root, symlinks and whether the path is still missing or an alias of the listed name. Interleaved saves and deletions share one scan generation and prepared statements per transaction. Changes stay in event order. A deletion clears the pending CJK entry, so the final pass before commit indexes only surviving names even when SQLite reuses an ID.
- **简** 路径缺失或目录中未列出某种拼写时，监听器逐一检查每种可能的拼写在索引中的精确记录和子路径范围。两者都为空时无需再访问磁盘。删除匹配记录前，仍会复查根目录、符号链接以及路径是否仍然缺失或仍是已列出名称的别名。保存与删除交替发生时，同一事务复用扫描代次和预编译语句，按事件顺序处理。删除会清除对应的中日韩短词待处理项，即使 SQLite 复用 ID，提交前也只为保留的名称建立短词索引。
- **繁** 路徑缺失或資料夾中未列出某種拼法時，監聽器逐一檢查每種可能的拼寫在索引中的精確記錄與子路徑範圍。兩者皆空時無需再次存取磁碟。刪除符合的記錄前，仍會複查根目錄、符號連結以及路徑是否仍然缺失或仍是已列出名稱的別名。儲存與刪除交替發生時，同一交易重用掃描代次與預編譯陳述式，依事件順序處理。刪除會清除對應的中日韓短詞待處理項目，即使 SQLite 重用 ID，提交前也只為保留的名稱建立短詞索引。

**One filter for scanner and watcher.** `PathFilter` decides directories
(system paths, `~/Library`, packages like `.app` / `.photoslibrary`, dev
junk, hidden) and files (known personal extensions, no Office lock files).
The watcher checks the whole ancestor chain, so an event deep inside
`node_modules` never sneaks in. A root the user picks explicitly overrides
the system list (`/Volumes/Archive`, `/opt/media`).

**Pinyin column.** `name_py` holds full pinyin + initials for names with
Chinese characters. It costs a few bytes per row and is the feature Chinese
users notice first.

## Performance notes

The 120,701-file and 93k-row figures below are a historical 2-core Linux
sandbox baseline. They predate the v0.9.2 short-CJK index and are not release
acceptance numbers. See the [bounded search benchmark](search-performance.md)
for the current synthetic 10k and 50k measurements, their first-call latency,
and their limits.

A separate contentless FTS5 table now indexes single CJK characters and
adjacent pairs for names and folders. Chip counts and totals stay exact. The
existing trigram, pinyin and document indexes continue to serve longer terms,
Latin text and document text.

## Smart collections and CI · 智能合集与 CI · 智慧型合集與 CI

### English

Smart collections store a validated search rule and optional display scope. `collectionCards` batches ordinary rules through `collection_summaries` and uses a scoped search when result filters must be applied, so each card can show a current total and latest match time. The list keeps storage order for conditional writes, while `orderedCollections` moves pinned cards to the display front. A card click or Enter/Space calls the same preset restoration path as **Open in Search**. Rename, delete and undo use the expected collection snapshot and retain the original position on restoration.

The sidebar is the canonical entry for Search, Recent & Frequent, Collections and Saved searches. Search retains result actions and saving, while saved-search management has one dedicated navigation view. On every `index://changed` event, the Collections landing page and an open collection detail re-read their counts and rows. Synthetic regression data checks ordinary and scoped count parity after incremental additions and removals, plus a versioned collection export/import round-trip.

The engine CI check runs `node scripts/check-*.mjs`, `bash -n scripts/ci/*.sh` and `python3 -B -m unittest discover -s scripts/ci`. The macOS job depends on the engine job. Local equivalents help identify the first failure, while the latest post-push GitHub Actions run determines workflow status.

### 简体中文

智能合集保存经过校验的搜索规则和可选显示范围。`collectionCards` 让普通规则批量调用 `collection_summaries`，需要应用结果筛选时改用带范围的搜索，因此每张卡片都能显示当前总数和最新命中时间。列表保留存储顺序用于条件写入，`orderedCollections` 只把置顶卡片移到显示前端。点击卡片或按 Enter/Space 会调用与「在搜索中打开」相同的规则恢复路径。重命名、删除和撤销都会核对预期合集快照，撤销时保留原位置。

侧栏统一承载搜索、最近与常用、合集和已保存搜索入口。搜索页保留结果动作和保存操作，已保存搜索管理集中在独立导航页。每次收到 `index://changed` 后，合集首页和已打开的合集详情都会重新读取计数与文件行。合成回归数据检查增量添加、删除后的普通与带范围合集计数一致，并检查版本化合集导出导入往返。

engine CI 检查依次运行 `node scripts/check-*.mjs`、`bash -n scripts/ci/*.sh` 和 `python3 -B -m unittest discover -s scripts/ci`。macOS job 依赖 engine job。本地等价命令用于定位首个失败项，工作流状态仍以推送后的最新 GitHub Actions run 为准。

### 繁體中文

智慧型合集會儲存經過驗證的搜尋規則和選用的顯示範圍。`collectionCards` 讓一般規則批次呼叫 `collection_summaries`，需要套用結果篩選時改用帶範圍的搜尋，因此每張卡片都能顯示目前總數和最新命中時間。列表保留儲存順序供條件寫入，`orderedCollections` 只將置頂卡片移到顯示前端。點擊卡片或按 Enter/Space 會呼叫與「在搜尋中開啟」相同的規則復原路徑。重新命名、刪除和復原都會核對預期合集快照，復原時保留原位置。

側欄統一承載搜尋、最近與常用、合集和已儲存搜尋入口。搜尋頁保留結果動作與儲存操作，已儲存搜尋管理集中在獨立導覽頁。每次收到 `index://changed` 後，合集首頁和已開啟的合集詳細頁都會重新讀取計數與檔案列。合成回歸資料檢查增量新增、刪除後的一般與帶範圍合集計數一致，也檢查版本化合集匯出匯入往返。

engine CI 檢查依序執行 `node scripts/check-*.mjs`、`bash -n scripts/ci/*.sh` 和 `python3 -B -m unittest discover -s scripts/ci`。macOS job 依賴 engine job。本機等價命令用於定位第一個失敗項，工作流程狀態仍以推送後最新的 GitHub Actions run 為準。

## Text comparison and permission audit · 文本对比与权限审计 · 文字比較與權限稽核

### English

- **Compare text files** uses two user-selected File objects. `app/ui/text-diff.js` rejects NULs, invalid UTF-8 and inputs over 2 MiB or 50,000 lines each. It normalizes CRLF and CR to LF and tracks the final newline. Bounded Myers alignment pairs replacements within each edit run. Excessive complexity returns an error. `text-compare-dialog.js` pages 80 rows and clips long lines. `comparisonReport` uses the complete comparison, including unchanged rows. `download_text_diff` writes via `recent_download.rs` with exclusive creation. Browser downloads use a Blob.
- **Permission audit** uses `auditScope` in `app/ui/permission-audit.js` for selected paths or loaded hits. `permission_audit` checks indexed IDs and paths or scans a chosen directory, including its root. `app/src-tauri/src/permission_audit.rs` uses link metadata and caps scans at 5,000 entries. `permission-audit-preview.js` supplies synthetic metadata. `permission-audit-dialog.js` displays 60 rows per page. Mode bits describe POSIX permissions without ACL evaluation. `auditSession` previews eligible single-link regular files owned by the current user with no special bits. Undo restores the entire snapshot. No chmod command is exposed.

### 简体中文

- 「文本文件对比」读取用户选择的两个 File 对象。`text-diff.js` 拒绝空字符、非法 UTF-8 和单个超过 2 MiB 或 50,000 行的文件。CRLF 与 CR 归一为 LF，保留末尾换行状态。设有上限的 Myers 算法在同一段编辑中配对修改，超出复杂度上限时报错。`text-compare-dialog.js` 每页显示 80 行，长行仅预览片段。`comparisonReport` 使用完整结果，含未修改行。`download_text_diff` 通过 `recent_download.rs` 独占新建文件，浏览器使用 Blob 下载。
- 「文件权限审计」由 `permission-audit.js` 的 `auditScope` 选择勾选路径或已加载结果。`permission_audit` 校验索引 ID 与路径，或扫描所选目录及其子项。`permission_audit.rs` 读取链接本身的元数据，最多 5,000 项。`permission-audit-preview.js` 提供合成元数据。`permission-audit-dialog.js` 每页显示 60 行。POSIX 权限位不含 ACL 判断。`auditSession` 仅对本人拥有、单一硬链接且无特殊位的合条件普通文件预演，撤销恢复整批快照。没有修改磁盘权限的命令。

### 繁體中文

- 「比較文字檔」讀取使用者選取的兩個 File 物件。`text-diff.js` 拒絕空字元、無效 UTF-8 和單一超過 2 MiB 或 50,000 行的檔案。CRLF 與 CR 統一為 LF，保留結尾換行狀態。設有上限的 Myers 演算法在同一段編輯中配對修改，超出複雜度上限時回報錯誤。`text-compare-dialog.js` 每頁顯示 80 行，長行僅預覽片段。`comparisonReport` 使用完整結果，含未修改行。`download_text_diff` 透過 `recent_download.rs` 以獨佔方式建立新檔，瀏覽器使用 Blob 下載。
- 「檔案權限稽核」由 `permission-audit.js` 的 `auditScope` 選取勾選路徑或已載入結果。`permission_audit` 核對索引 ID 與路徑，或掃描所選資料夾及其子項目。`permission_audit.rs` 讀取連結本身的中繼資料，最多 5,000 項。`permission-audit-preview.js` 提供合成中繼資料。`permission-audit-dialog.js` 每頁顯示 60 行。POSIX 權限位元不含 ACL 判斷。`auditSession` 僅對自己擁有、單一硬連結且無特殊位元的合格一般檔案預演，復原時還原整批快照。沒有修改磁碟權限的命令。

### Targeted checks · 定向检查 · 定向檢查

```sh
node --single-threaded scripts/check-text-diff.mjs
node --single-threaded scripts/check-text-compare.mjs
node --single-threaded scripts/check-permission-audit.mjs
node --single-threaded scripts/check-result-interactions.mjs
node --single-threaded scripts/check-i18n.mjs
```

## Query builder and triage · 查询构建与分诊 · 查詢建構與分診

### English

**Query builder** stores the expression as ordinary saved-search text. `query-expression.js` and `search/query/expression.rs` parse nested groups and infix operators in order of precedence `NOT`, `AND`, `OR`. The editor limits a query to 64 nodes, 12 nested levels and 2,000 characters. A malformed group invalidates the whole expression, even under negation. `query-builder.js` requests one hit and displays the full count, discarding superseded replies. Rust binds values before pagination and aggregation. Tag membership comes from the read-only annotation database beside the index. Expression searches bypass the page cache because tags can change independently.

**Triage board** takes a separate copy of the selected paths. `result-triage.js` checks page boundaries and totals. `openTriageBoard` checks the search scope and sequence before and after each page request. `triage-board.js` shows 30 cards per column page. Local storage keeps non-default statuses by path under `lumen.result-triage.v1`. Archive never invokes file operations. A window retains up to 20 batches for undo. Status changes use one storage write after checking all affected paths. Tags use the metadata preview, commit and undo commands. A conflict aborts the whole batch.

### 简体中文

「查询构建器」把表达式作为普通已保存搜索的查询文本。`query-expression.js` 和 `search/query/expression.rs` 解析嵌套分组，中缀运算优先级依次为 `NOT`、`AND`、`OR`。编辑器上限为 64 个节点、12 层嵌套和 2000 个字符。非法分组使整条表达式失效，即使位于否定组内也一样。`query-builder.js` 请求一条结果并显示总数，丢弃过期响应。Rust 在分页和汇总前绑定条件参数，从索引旁的只读标注库查询标签。标签可以独立变化，因此表达式查询跳过分页缓存。

「结果分诊看板」单独复制勾选路径。`result-triage.js` 校验页边界及总数，`openTriageBoard` 在每次请求前后校验查询范围和序号。`triage-board.js` 每列每页显示 30 张卡片。浏览器本地存储的 `lumen.result-triage.v1` 按路径保存非默认状态。归档不调用文件操作。每个窗口最多保留 20 批撤销记录。状态变更先核对全部受影响路径，再一次写入。标签复用元数据预览、确认和撤销命令，遇冲突整批停止。

### 繁體中文

「查詢建構器」把運算式存為一般已儲存搜尋的查詢文字。`query-expression.js` 和 `search/query/expression.rs` 解析巢狀群組，中綴運算優先順序依次為 `NOT`、`AND`、`OR`。編輯器上限為 64 個節點、12 層巢狀群組和 2000 個字元。無效群組會使整條運算式失效，即使位於否定群組內也一樣。`query-builder.js` 只要求一筆結果並顯示總數，捨棄過期回應。Rust 在分頁和彙總前繫結條件參數，從索引旁的唯讀註記資料庫查詢標籤。標籤可以獨立變更，因此運算式查詢略過分頁快取。

「結果分診看板」另行複製勾選路徑。`result-triage.js` 檢查頁面邊界及總數，`openTriageBoard` 在每次請求前後檢查查詢範圍和序號。`triage-board.js` 每欄每頁顯示 30 張卡片。瀏覽器本機儲存空間的 `lumen.result-triage.v1` 依路徑儲存非預設狀態。封存不會呼叫檔案操作。每個視窗最多保留 20 批復原記錄。變更狀態前會核對所有受影響路徑，再一次寫入。標籤沿用中繼資料預覽、確認及復原命令，遇到衝突時整批停止。

### Targeted checks · 定向检查 · 定向檢查

```sh
node --single-threaded scripts/check-query-builder.mjs
node --single-threaded scripts/check-result-triage.mjs
node --single-threaded scripts/check-result-interactions.mjs
node --single-threaded scripts/check-i18n.mjs
cargo test -p lumen-core -j1 --lib -- visual_query --test-threads=1
```

## Workspace sessions, batch metadata and the tag board · 工作区会话、批量元数据与看板 · 工作區工作階段、批次中繼資料與看板

### English

- **Workspace sessions** uses `app/ui/workspace-sessions.js` and `session-dialog.js`. The main window keeps named snapshots and the automatic resume point in separate localStorage keys. It saves search and layout fields and full paths, excluding result contents. Changes are coalesced for 200 ms and flushed on blur, page hide or departure from Search. A startup link takes precedence. A same-query refresh can finish a pending restore. Changing the query cancels it.
- **Batch metadata** uses `metadata-dialog.js` and `file_ops/transfer/metadata.rs`. The host keeps one pending review. Confirmation accepts only its ticket. The immediate SQLite transaction in `file_tags/metadata.rs` checks every previewed path before commit. The live batch retains only changed rows for atomic undo. A conflict rolls back the entire transaction. The operation journal stores paths and outcomes without annotation values or undo snapshots. **Tags & notes** still saves directly and preserves colors.
- **Search → Batch metadata** and the board both call `showMetadataEditor`. The bridge uses `preview_metadata`, `discard_metadata` and `commit_metadata`. Only changed paths enter **Operation log**. The current session can restore those paths with `undo_metadata`. The persistent log excludes annotation values and undo snapshots.
- **Tag & color board** opens from **Search** or **Collections**. The `metadata_board` command runs `file_tags/board.rs` against the full index and attached annotation database in one read transaction. Combined filters apply before the group totals. Each path contributes once to the overall count and size and once to each matching tag. The query returns the selected paths still in the filtered index as `retained` before restricting the 50-row page to its group. The board repeats this check before opening the editor. A smaller selection requires another click. Rows include note presence only. The browser preview uses the visible virtual index. `metadata-board.js` discards late responses, deduplicates selected paths and reloads after a confirmed edit.

### 简体中文

- 「工作区会话」由 `app/ui/workspace-sessions.js` 和 `session-dialog.js` 实现。主窗口在 localStorage 中分别保存命名快照与自动恢复点，只记录搜索条件、布局与完整路径，不保存结果内容。变更合并 200 毫秒，窗口失焦、页面隐藏或离开搜索页时写入。启动链接优先。同一查询刷新时继续恢复，改动查询时取消。
- 「批量元数据」通过 `metadata-dialog.js` 和 `file_ops/transfer/metadata.rs` 接入。原生端保留一份待确认预览，执行只接收票据。`file_tags/metadata.rs` 在 SQLite 立即事务中核对全部预览路径。内存批次只保留实际变更行供整批撤销，冲突时整笔事务回滚。操作日志记录路径与结果，不保存标注值或撤销快照。「标签与备注」仍直接保存并保留颜色。
- 「搜索 → 批量元数据」和看板共用 `showMetadataEditor`。桥接层通过 `preview_metadata`、`discard_metadata` 和 `commit_metadata` 预览、放弃和确认。只有实际变更的路径进入「操作日志」，本次会话通过 `undo_metadata` 整批撤销。持久日志不含标注值或撤销快照。
- 从「搜索」或「合集」打开「标签颜色看板」。`metadata_board` 调用 `file_tags/board.rs`，在同一只读事务内关联完整索引与标注库。先应用组合筛选，再统计分组。总数与总大小按路径去重，每个标签组内分别计数。查询先用 `retained` 返回筛选后仍在索引中的已选路径，再按当前组分页。进入编辑器前再次核验，选择减少时需重新点击。每页最多 50 项，只返回有无备注。浏览器预览使用可见虚拟索引。`metadata-board.js` 丢弃过期响应，按路径去重多选，确认编辑后重新查询。

### 繁體中文

- 「工作區工作階段」由 `app/ui/workspace-sessions.js` 和 `session-dialog.js` 實作。主視窗以不同的 localStorage 鍵儲存已命名快照與自動還原點，只記錄搜尋條件、配置與完整路徑，不儲存結果內容。變更合併 200 毫秒，視窗失焦、頁面隱藏或離開搜尋頁時寫入。啟動連結優先。相同查詢重新整理時繼續還原，變更查詢時取消。
- 「批次中繼資料」透過 `metadata-dialog.js` 與 `file_ops/transfer/metadata.rs` 串接。原生端保留一份待確認的預覽，執行時只接收票據。`file_tags/metadata.rs` 在 SQLite 立即交易中核對所有預覽路徑。記憶體內的批次只保留實際變更的項目供整批復原，衝突時回復整筆交易。操作記錄僅記載路徑與結果，不儲存標註值或復原快照。「標籤與備註」仍直接儲存並保留顏色。
- 「搜尋 → 批次中繼資料」和看板共用 `showMetadataEditor`。橋接層透過 `preview_metadata`、`discard_metadata` 和 `commit_metadata` 預覽、放棄及確認。只有實際變更的路徑會進入「操作記錄」，本次工作階段透過 `undo_metadata` 復原整批。持久記錄不含標註值或復原快照。
- 從「搜尋」或「合集」開啟「標籤顏色看板」。`metadata_board` 呼叫 `file_tags/board.rs`，在同一個唯讀交易內關聯完整索引與標註資料庫。先套用組合篩選，再統計群組。總數與總大小依路徑去除重複項目，每個標籤群組內分別計數。查詢先以 `retained` 回傳篩選後仍在索引中的已選路徑，再依目前群組分頁。開啟編輯器前再次核對，選取項目減少時須再按一次。每頁最多 50 項，只回傳有無備註。瀏覽器預覽使用可見的虛擬索引。`metadata-board.js` 捨棄過期回應，依路徑去除重複選取的項目，確認編輯後重新查詢。

### Targeted checks

```sh
node --single-threaded scripts/check-workspace-sessions.mjs
node --single-threaded scripts/check-metadata.mjs
node --single-threaded scripts/check-metadata-board.mjs
node --single-threaded scripts/check-result-interactions.mjs
node --single-threaded scripts/check-i18n.mjs
cargo test -j1 --manifest-path app/src-tauri/Cargo.toml -- file_tags::tests::metadata_ file_tags::board::tests:: metadata_tickets_and_log_ --test-threads=1
```

## Operation log and storage analysis · 操作日志与存储空间分析 · 操作記錄與儲存空間分析

### English

- **Operation log** uses `publish_batch` after execution. `file_ops/transfer/journal.rs` stores paths, times, counts and row outcomes in the app data file `operations.sqlite3`. A transaction updates the same session and revision on undo and retains the 20 newest batches by insertion order. Previews write nothing. `transfer_log` combines live entries with read-only snapshots from earlier launches. Only live native state can authorize undo. Renames use `commit_rename` and the latest successful rename slot. Metadata batches use `undo_metadata`. Other eligible operations use `commit_transfer`. A packed ZIP counts its source files and has one undoable output. The UI filters by action and inclusive local calendar dates.
- **Storage analysis** runs `storage_analysis` on a blocking worker with a dedicated read-only SQLite connection. `crates/lumen-core/src/storage.rs` checks effective roots and exclusions, groups indexed local sizes by direct parent and kind, then releases the reader before checking access metadata. Each ranking returns at most 100 files. The oldest-access ranking includes all qualifying sizes, starting at 50 MiB by default. It uses the latest valid system access time or `opens.last`, excludes unknown dates and breaks ties by descending size then path. `app/ui/storage-analysis.js` discards late responses after navigation. Its candidate map is page-local and has no deletion action.

### 简体中文

- 「操作日志」在执行后通过 `publish_batch` 记录。应用数据目录的 `operations.sqlite3` 保存路径、时间、数量和逐项结果。撤销按会话及批次编号更新原记录，同一事务按写入顺序只保留最近 20 批。预览不写入。再次启动后旧记录只读。重命名使用 `commit_rename`，只允许撤销最近一批成功操作。元数据批次使用 `undo_metadata`。其他可撤销操作使用 `commit_transfer`，依据当前会话的原生状态核验。打包 ZIP 统计源文件数，撤销针对一个输出文件。界面按操作和当地日期筛选，包含首尾两天。
- 「存储空间分析」由 `storage_analysis` 在后台使用独立只读 SQLite 连接。按有效索引根目录与排除规则筛选，将本地文件逻辑大小按直属目录和类型汇总，释放连接后再检查访问元数据。两榜各最多 100 个文件。未访问排行独立覆盖达到阈值的全部文件，默认至少 50 MiB。系统访问时间与 `opens.last` 取最新有效值，跳过未知日期。同一时间按大小降序、路径升序排列。离开页面后忽略迟到的响应，候选只在页面内预览，不提供删除操作。

### 繁體中文

- 「操作記錄」在執行後透過 `publish_batch` 記錄。應用程式資料目錄的 `operations.sqlite3` 儲存路徑、時間、數量與逐項結果。復原依工作階段及批次編號更新原記錄，同一交易依寫入順序只保留最近 20 批。預覽不寫入。重新啟動後舊記錄唯讀。重新命名使用 `commit_rename`，僅可復原最近一批成功操作。中繼資料批次使用 `undo_metadata`。其他可復原操作使用 `commit_transfer`，依目前工作階段的原生狀態核驗。建立 ZIP 時計算來源檔案數，復原針對一個輸出檔案。介面依操作和當地日期篩選，包含首尾兩天。
- 「儲存空間分析」由 `storage_analysis` 在背景使用獨立唯讀 SQLite 連線。依有效索引根目錄與排除規則篩選，將本機檔案邏輯大小依直屬資料夾和類型彙總，釋放連線後再檢查存取中繼資料。兩份排行各最多 100 個檔案。未存取排行獨立涵蓋達到門檻的所有檔案，預設至少 50 MiB。系統存取時間與 `opens.last` 取最新有效值，略過未知日期。相同時間依大小遞減、路徑遞增排序。離開頁面後忽略延遲回應，候選僅在頁面內預覽，不提供刪除操作。

## Cleanup and search filters · 清理与搜索筛选 · 清理與搜尋篩選

### English

**Collection actions** use a separate local setting keyed by collection ID and built-in status. Saving checks the rule and previous settings. `preview_collection_action` reads the current index again and rejects incomplete results or more than 2,048 matches. `Transfers::preview_scoped` skips the destination subtree and reserves nonconflicting names without writing files. The detail page displays 300 rows. That display limit does not truncate the preview.

After explicit opt-in, `bindCollectionAction` remembers the current paths for this session. Opening or refreshing the detail checks new paths against the current matches and the original destination directory identity. Attempted paths stay remembered after undo. `commit_transfer` validates the saved action before execution. The operation log identifies the collection, policy and manual or automatic run. Undo remains available after action removal. Local actions do not travel in rule exports.

**Duplicate cleanup** in the sidebar reuses the reviewed scan. The wizard keeps native group and file positions when applying a rule or changing one keeper. Preview lists full paths locally. Confirmation sends only the revision and keeper positions to `trash_duplicates`. `DuplicateReview::cleanup` rechecks the keeper and extra copies before each move. `TrashMoves` records the system destinations as one `duplicates` batch, including completed moves when a later file fails. Undo uses `commit_transfer` and never overwrites another file. A move without a verified destination requires manual recovery in Finder.

**Large Files → Cleanup assistant** opens `app/ui/large-cleanup.js`. **Scan index** calls `scan_large_files` with a positive whole number of MiB (default 100). In `crates/lumen-core/src/large_files.rs`, `LargeReview` queries the full index with an inclusive threshold, releases the SQLite lock and checks local metadata. It skips stale versions, offline volumes, cloud placeholders, symbolic links, multiple hard links and Trash paths. Groups are ordered by total size, files by size then path. The estimate sums logical sizes. Space may be reclaimed only after emptying the Trash.

**Review selection** sends a revision and distinct row keys to `preview_large_cleanup`. An empty, repeated or unknown selection fails. **Confirm move to Trash** sends only the single-use ticket to `trash_large_files`. A new scan invalidates earlier confirmations. The shell checks each original again and records the destination returned by Foundation in `app/src-tauri/src/file_ops/trash.m`. If verification fails after a move, use Finder to restore it manually.

**Operation log** in **Large Files**, **Search** or **Settings → Index health** reads `transfer_log`. Large file cleanup, index cleanup, copies and moves share the last 20 local log entries. For these four actions, **Undo batch → Confirm undo** calls `commit_transfer` with `undo=true`. For files in the Trash, restore checks file and directory identity, never overwrites an occupied path and can retry conflicts. `refresh_transfer` reconciles the original paths with the index.

**Search → ? → Search filters** inserts examples. Both search fields accept `film type:video ext:.MP4 size:>100MB date:7d`. In `crates/lumen-core/src/search/query.rs`, `parse` accumulates inclusive byte bounds and an exclusive upper timestamp. `size:100MB` matches exactly 100 MiB. `date:2024-02..2024-03` includes all of February and March. `date:7d` includes today and the previous six UTC dates. **Save search** and **Collections → New collection** preserve the query string, so the dates are resolved on each run. The existing `kind:pdf >10mb after:2024` form still works.

`query_issue` reports the first error as a half-open UTF-16 span in the original input. The UI mirrors the rules locally in `app/ui/query-syntax.js`. In `film date:0d`, **Select error at character 6** selects the invalid token. Invalid tokens remain search text. Quoting a whole token makes it literal. Smart collection validation rejects a malformed filter.

### 简体中文

**合集动作**按合集 ID 和是否内置单独保存在本机。保存时核对规则和旧配置。`preview_collection_action` 重新读取索引，拒绝不完整或超过 2048 项的清单。`Transfers::preview_scoped` 跳过目标目录树并预留无冲突的文件名，不写入文件。详情页只显示前 300 项，预览不受这一显示上限影响。

用户明确启用后，`bindCollectionAction` 在本次会话记住当前路径。打开或刷新详情时，程序核对新路径是否仍然命中，以及目标目录身份是否保持不变。已尝试的路径在撤销后仍保留在记录中。`commit_transfer` 在执行前复核已保存的动作。操作日志标明合集、策略和手动或自动执行方式。移除动作后仍可撤销。导出规则不含本机动作。

侧栏的「重复文件清理」复用原生扫描快照。应用规则或手动改选时保留原始组号和文件序号。预览在本地列出完整路径，确认后只将扫描版本和保留位置传给 `trash_duplicates`。`DuplicateReview::cleanup` 在每次移动前复核保留项和多余副本。`TrashMoves` 将系统返回的位置记入同一批 `duplicates` 日志，后续失败仍可撤销已完成的移动。`commit_transfer` 撤销时不会覆盖其他文件。无法核实废纸篓位置时需在访达中手动恢复。

「大文件 → 清理助手」打开 `app/ui/large-cleanup.js`。「扫描索引」调用 `scan_large_files`，最小大小为正整数，默认 100 MiB。`crates/lumen-core/src/large_files.rs` 的 `LargeReview` 按包含等值的阈值查询整个索引，释放 SQLite 锁后核对本地元数据。跳过过期记录、离线卷、云端占位文件、符号链接、多重硬链接和废纸篓路径。分组按总大小降序，组内按大小降序、路径升序排列。预估值为所选文件的逻辑大小之和，清空废纸篓后才可能释放空间。

「核对所选文件」将扫描版本和所选行的键传给 `preview_large_cleanup`，拒绝空集、重复键和未知键。「确认移入废纸篓」只向 `trash_large_files` 发送一次性票据。重新扫描会使旧票据失效。命令层逐项复核原文件，通过 `app/src-tauri/src/file_ops/trash.m` 取得 Foundation 返回的实际路径。移入后若无法验证目标，请在访达中手动恢复。

「大文件」「搜索」和「设置 → 索引健康」的「操作日志」调用 `transfer_log`，大文件清理、索引清理、复制和移动共用最近 20 批记录。这四类操作的「撤销本批 → 确认撤销」调用 `commit_transfer`，传入 `undo=true`。从废纸篓恢复时核对文件和目录身份，避免覆盖被占用的路径，解决冲突后可重试。`refresh_transfer` 将原路径的变更同步到索引。

「搜索 → ? → 筛选写法」可以插入示例。两个搜索框都支持 `film type:video ext:.MP4 size:>100MB date:7d`。`crates/lumen-core/src/search/query.rs` 中的 `parse` 合并大小上下限，按字节包含边界，修改日期的上限时间戳不包含在内。`size:100MB` 精确匹配 100 MiB。`date:2024-02..2024-03` 包含二月和三月整月。`date:7d` 包含今天和之前 6 个 UTC 日历日。「保存搜索」与「合集 → 新建合集」保留查询原文，每次执行时重新计算日期。旧写法 `kind:pdf >10mb after:2024` 仍然有效。

`query_issue` 返回首个错误在原输入中的 UTF-16 左闭右开区间。界面通过 `app/ui/query-syntax.js` 在本地执行同样的检查。输入 `film date:0d` 后，点击「选中第 6 个字符处的错误」可选中无效条件。搜索时无效条件保留为普通文字。给整个条件加引号可按字面搜索。智能合集校验会拒绝格式错误的条件。

### 繁體中文

<a id="cleanup-actions-tw"></a>

**重複檔案與合集動作操作說明**

從側欄開啟「重複檔案」，比對至少 1 MiB 的檔案，最多顯示 40 組。選擇「清理此組…」或清理本頁所有剩餘組。可依「修改時間最新」、「檔案最大」保留，或選擇「優先保留指定資料夾中的副本…」，範圍包含子資料夾。條件相同或指定資料夾沒有相符項目時，保留完整路徑排序最前的一份。同組檔案大小相同，因此依大小選擇也會依路徑決定。逐組改選後按「預覽垃圾桶清單」，核對保留與移至垃圾桶的完整路徑。「修改選擇」可返回上一步，取消不會變更檔案。確認後逐組複查內容，再移至垃圾桶。

在「合集」開啟內建或自訂合集，按「設定動作」。選擇「複製」或「移動」，再按「選擇目標資料夾」。「略過同名」保留現有檔案，「保留兩份」在副檔名前加上編號。按「儲存動作」及「模擬執行」，核對原路徑、目標路徑和略過原因。這兩步都不會複製或移動檔案。要立即處理清單，按「執行複製」或「執行移動」。跨卷宗請用「複製」。

按「對新路徑啟用自動執行」不會處理目前清單。啟用後，`bindCollectionAction` 在本次工作階段記住目前路徑。每次開啟或重新整理合集時，程式會核對新路徑是否仍符合規則及目標資料夾身分，自動處理首次出現的相符路徑，不再詢問。復原後同一路徑不會再次觸發。「停止自動執行」可切回手動模式。重新啟動後須再次啟用。按「移除動作」可清除本機設定。

在「操作記錄」中選擇「重複檔案清理」或依合集名稱、策略及執行方式找到批次，按「復原本批」和「確認復原」。本機記錄保留最近 20 批。復原會將未變更的副本移至垃圾桶，或將未變更的檔案移回原路徑，不會覆寫其他檔案。清空垃圾桶前可排除衝突後重試。

合集動作依合集 ID 和是否內建分別儲存在本機，不隨規則匯出。儲存時核對規則和舊設定。`preview_collection_action` 重新讀取索引，拒絕不完整或超過 2048 項的清單。詳情頁只顯示前 300 項，預覽不受此限制。`Transfers::preview_scoped` 略過目標資料夾及子資料夾，預留不衝突的檔名，不寫入檔案。`commit_transfer` 在執行前複查動作設定。移除動作後仍可復原。

側欄的「重複檔案清理」沿用原生掃描快照。套用規則或手動改選時保留原始組號和檔案序號。預覽在本機列出完整路徑，確認後只將掃描版本和保留位置傳給 `trash_duplicates`。`DuplicateReview::cleanup` 在每次移動前複查保留項目和多餘副本。`TrashMoves` 將系統傳回的位置記入同一批 `duplicates` 記錄，後續失敗仍可復原已完成的移動。`commit_transfer` 復原時不會覆寫其他檔案。無法核實垃圾桶位置時需在 Finder 中手動復原。

「大檔案 → 清理助理」開啟 `app/ui/large-cleanup.js`。「掃描索引」呼叫 `scan_large_files`，最小大小為正整數，預設 100 MiB。`crates/lumen-core/src/large_files.rs` 的 `LargeReview` 查詢整個索引，包含剛好達到門檻的檔案，釋放 SQLite 鎖後核對本機中繼資料。略過過期記錄、離線卷宗、雲端佔位檔、符號連結、多重硬連結和垃圾桶路徑。群組依總大小由大到小排列，群組內依大小遞減、路徑遞增排列。預估值為所選檔案的邏輯大小總和，清空垃圾桶後才可能釋出空間。

「核對所選檔案」將掃描版本與所選項目的鍵傳給 `preview_large_cleanup`，拒絕空集合、重複鍵和未知鍵。「確認移至垃圾桶」只向 `trash_large_files` 傳送一次性票據。重新掃描會使舊票據失效。命令層逐項核對原始檔案，透過 `app/src-tauri/src/file_ops/trash.m` 取得 Foundation 傳回的實際路徑。移動後若無法驗證目的地，請在 Finder 中手動復原。

「大檔案」「搜尋」和「設定 → 索引健康」的「操作記錄」呼叫 `transfer_log`，大檔案清理、索引清理、複製和移動共用最近 20 批記錄。這四類操作的「復原本批 → 確認復原」呼叫 `commit_transfer`，傳入 `undo=true`。從垃圾桶復原時核對檔案和資料夾身分，避免覆寫已佔用的路徑，解決衝突後可重試。`refresh_transfer` 將原始路徑的變更同步到索引。

「搜尋 → ? → 篩選寫法」可以插入範例。兩個搜尋欄都支援 `film type:video ext:.MP4 size:>100MB date:7d`。`crates/lumen-core/src/search/query.rs` 中的 `parse` 合併大小上下限，以位元組計算並包含邊界，修改日期的上限時間戳記不包含在內。`size:100MB` 精確比對 100 MiB。`date:2024-02..2024-03` 包含二月和三月整月。`date:7d` 包含今天和之前 6 個 UTC 日曆日。「儲存搜尋」與「合集 → 新增合集」保留查詢原文，每次執行時重新計算日期。舊寫法 `kind:pdf >10mb after:2024` 仍然有效。

`query_issue` 傳回第一個錯誤在原始輸入中的 UTF-16 區間，包含起點並排除終點。介面透過 `app/ui/query-syntax.js` 在本機執行相同檢查。輸入 `film date:0d` 後，按一下「選取第 6 個字元的錯誤」即可選取無效條件。搜尋時無效條件保留為一般文字。以引號括住整個條件可依字面搜尋。智慧合集驗證會拒絕格式錯誤的條件。

### Targeted checks · 定向测试 · 定向測試

Run from the project root with the locked dependencies available. 使用合成数据，在项目根目录运行。使用合成資料，在專案根目錄執行。

```sh
mkdir -p target/cleanup-query/tmp
export TMPDIR="$PWD/target/cleanup-query/tmp"
cargo test --locked --jobs 1 -p lumen-core --lib large_files:: -- --test-threads=1
cargo test --locked --jobs 1 -p lumen-core --lib search::query:: -- --test-threads=1
rustc --edition=2021 --test app/src-tauri/src/file_ops/mod.rs -o target/cleanup-query/file-ops
target/cleanup-query/file-ops --test-threads=1
node --single-threaded scripts/check-duplicates.mjs
node --single-threaded scripts/check-duplicate-cleanup.mjs
node --single-threaded scripts/check-collection-action.mjs
node --single-threaded scripts/check-large-cleanup.mjs
node --single-threaded scripts/check-search-operators.mjs
node --single-threaded scripts/check-quick-saved-searches.mjs
node --single-threaded scripts/check-smart-collection-preview.mjs
node --single-threaded scripts/check-i18n.mjs
```

[Real Mac checks](qa-checklist.md#english) · [Mac 真机检查](qa-checklist.md#简体中文) · [Mac 實機檢查](qa-checklist.md#繁體中文)

## Index repair and folder totals · 索引修复与文件夹汇总 · 索引修復與資料夾彙總

### English

**Settings → Index health → Check and repair index → Check index** calls `scan_index_repair`. In `crates/lumen-core/src/index_repair.rs`, `RepairReview::scan` reads one SQLite snapshot and checks filesystem metadata. **Missing paths** are candidates. **Orphan entries** include out-of-root paths and supporting rows without owners. **Duplicate records** show repeated path spellings after path-component comparison, including repeated separators and `.`. Only missing paths have checkboxes. Offline volumes, rows flagged as cloud files and unverifiable paths are skipped. The report shows 100 entries per page.

`probe` classifies denied file or parent access separately. `outdated` compares size, modification time and the disk version stamp. A missing stamp also requires a refresh. `export_index_summary` checks the report revision and saves only `files`, `skipped`, `missing`, `outdated`, `unreadable`, `duplicates` and `orphans` as counts. Supporting orphans can make the categories sum to more than the file count.

`preview_index_maintenance` calls `RepairReview::preview` in `index_repair/reconcile.rs`. Cleanup plans removal of verified missing rows and refresh of eligible outdated files. A folder rebuild walks the included subtree, adds eligible files and removes redundant spellings only when the plan writes their owner. Plans hold up to 50,000 actions. `apply_index_maintenance` takes a single-use ticket, checks scope, index snapshots and disk versions, then uses `FileBatch` and row removals in one SQLite transaction. A mismatch rolls back the batch. The UI requests a fresh scan after success and reports recheck failures separately. Only the manual selection below captures undo data.

**Review entries** freezes the selection in `app/ui/index-repair.js`. **Confirm index cleanup** sends the revision and distinct missing-row keys to `clean_index_entries`. An empty selection or unknown key fails. A changed row, changed path status or undo estimate above 16 MiB rolls back the batch. The command deletes only selected SQLite rows and their dependent data, then emits `index://changed`. **Operation log → Index cleanup → Undo batch → Confirm undo** routes `commit_transfer` to `undo_index_repair`. The native snapshot restores file records, metadata and search indexes. Occupied IDs and returned files are retryable conflicts. A reset, clearing file activity or an OCR preference change invalidates the snapshot via `repair_epoch`.

`probe` stops at the configured root, including the root itself. When a non-hidden file is missing, it checks the sibling `.name.icloud` with `symlink_metadata`. The parent chain must be accessible up to the first absent directory. A sibling placeholder blocks a missing-file decision. An unverified path is skipped during scanning, aborts cleanup with `staleRepair` at confirmation, and leaves a retryable conflict for that entry during undo. Regression cases in `index_repair/tests.rs` cover all three paths.

**Search → Folder totals** opens `app/ui/folder-summary.js`. The `search_folders` command calls `Index::search_folders` in `crates/lumen-core/src/search/folders.rs`. It applies the parsed query, conditions and type filters before grouping all hits by `files.parent`, independent of file pagination. Sort 50 folders per page by **Matches**, **Total size**, **Last modified** or **Folder path**. The bar shows a folder’s count divided by all matching files. **Group by folder** still groups only loaded rows. In semantic mode the panel uses the current suggestions, up to 60 files.

A click passes the exact parent separately to `search`. `search_results_in` binds `f.parent = ?` before ranking, facet counts and pagination. Cache refinement and selection identity include the parent. **Back to all folders** clears only this filter. Editing the query or reopening a saved search drops it. The saved query and history format stay unchanged.

### 简体中文

「设置 → 索引健康 → 检查与修复索引 → 检查索引」调用 `scan_index_repair`。`crates/lumen-core/src/index_repair.rs` 中的 `RepairReview::scan` 在同一个 SQLite 快照中读取记录并检查文件系统元数据。「失效路径」是候选项。「孤儿条目」包含根目录外的路径和找不到主记录的关联行。「重复记录」按路径组件识别多余分隔符、`.` 等不同写法。只有失效路径可勾选。离线卷、带云端标记的记录和无法核实的路径会跳过。报告每页 100 条。

`probe` 单列文件或上级目录权限不足的条目。`outdated` 比较大小、修改时间和磁盘版本戳，缺少版本戳也需要刷新。`export_index_summary` 核对报告版本，只保存 `files`、`skipped`、`missing`、`outdated`、`unreadable`、`duplicates` 和 `orphans` 的计数。孤立的关联行可能使分类合计超过文件数。

`preview_index_maintenance` 调用 `index_repair/reconcile.rs` 的 `RepairReview::preview`。清理计划移除已核实的失效记录，刷新仍符合条件的过期文件。按目录重建遍历允许的子树，补录合格文件，只在计划写入主路径时移除冗余写法。计划最多 50,000 项。`apply_index_maintenance` 接收一次性编号，复核范围、索引快照和磁盘版本，在同一 SQLite 事务内用 `FileBatch` 写入并移除相应记录。不一致时整批回滚。成功后界面重新扫描，单独提示复检失败。只有下述手选清理会保存撤销数据。

「核对选择」在 `app/ui/index-repair.js` 固定所选项。「确认清理索引」向 `clean_index_entries` 发送扫描版本和不重复的失效行键。空集和未知键会被拒绝。记录变化、路径状态变化或撤销数据估算超过 16 MiB 时整批回滚。命令只删除选中的 SQLite 记录及其关联数据，随后发送 `index://changed`。「操作日志 → 索引清理 → 撤销本批 → 确认撤销」通过 `commit_transfer` 转入 `undo_index_repair`，用原生快照恢复文件记录、元数据和搜索索引。编号被占用、文件已回到原路径等冲突可重试。重置整个索引、清空文件活动或更改 OCR 设置会通过 `repair_epoch` 使快照失效。

`probe` 的检查范围止于配置的根目录，根目录本身也会跳过。非隐藏文件缺失时，用 `symlink_metadata` 检查同目录的 `.name.icloud`。从根目录到首个缺失目录之前的各级目录必须可访问。同级占位文件会阻止判定为失效。无法确认时，扫描跳过该路径，确认清理时返回 `staleRepair` 并回滚整批，撤销时则保留该项为可重试冲突。`index_repair/tests.rs` 覆盖这三个阶段。

「搜索 → 文件夹汇总」打开 `app/ui/folder-summary.js`。`search_folders` 调用 `crates/lumen-core/src/search/folders.rs` 的 `Index::search_folders`，先应用查询语法、组合条件和类型筛选，再按 `files.parent` 汇总全部命中，不受文件分页限制。每页显示 50 个目录，可按「命中数」「总大小」「最近修改」或「目录路径」排序。占比条为目录命中数除以全部命中数。「按文件夹分组」只整理已加载的行。语义模式只汇总当前建议，最多 60 条。

点击目录后，界面将完整父目录作为单独参数传给 `search`。`search_results_in` 在排名、分类计数和分页前绑定 `f.parent = ?`。缓存复用和选择状态都区分父目录。「返回全部文件夹」只清除该目录限制。修改查询或重新打开保存搜索也会清除它。保存搜索与历史格式不变。

### 繁體中文

「設定 → 索引健康 → 檢查與修復索引 → 檢查索引」呼叫 `scan_index_repair`。`crates/lumen-core/src/index_repair.rs` 的 `RepairReview::scan` 在同一個 SQLite 快照中讀取記錄並檢查檔案系統中繼資料。「失效路徑」是候選項目。「孤兒項目」包含根目錄外的路徑與找不到主記錄的關聯資料。「重複記錄」依路徑組成辨識多餘分隔符號和 `.` 等不同寫法。只有失效路徑可勾選。離線磁碟區、具有雲端標記的記錄和無法確認的路徑會略過。報告每頁 100 筆。

`probe` 單列檔案或上層資料夾權限不足的項目。`outdated` 比較大小、修改時間和磁碟版本戳記，缺少版本戳記也需要更新。`export_index_summary` 核對報告版本，只儲存 `files`、`skipped`、`missing`、`outdated`、`unreadable`、`duplicates` 和 `orphans` 的計數。孤立的關聯資料可能使分類合計超過檔案數。

`preview_index_maintenance` 呼叫 `index_repair/reconcile.rs` 的 `RepairReview::preview`。清理計畫移除已確認的失效記錄，更新仍符合條件的過期檔案。依資料夾重建會走訪允許的子樹，補入合格檔案，只在計畫寫入主路徑時移除多餘寫法。計畫最多 50,000 項。`apply_index_maintenance` 接收一次性編號，複核範圍、索引快照和磁碟版本，在同一個 SQLite 交易內以 `FileBatch` 寫入並移除對應記錄。不一致時回復整批變更。成功後介面重新掃描，另行提示複檢失敗。只有下述手動選取清理會儲存復原資料。

「核對選取項目」在 `app/ui/index-repair.js` 固定選取範圍。「確認清理索引」向 `clean_index_entries` 傳送掃描版本和不重複的失效項目鍵。空集合與未知鍵會遭拒絕。記錄改變、路徑狀態改變或復原資料估計超過 16 MiB 時會回復整批變更。命令只移除選取的 SQLite 記錄與關聯資料，隨後發出 `index://changed`。「操作記錄 → 索引清理 → 復原本批 → 確認復原」透過 `commit_transfer` 轉入 `undo_index_repair`，以原生快照復原檔案記錄、中繼資料和搜尋索引。編號已使用、檔案已回到原路徑等衝突可重試。重設整個索引、清空檔案活動或變更 OCR 設定會透過 `repair_epoch` 使快照失效。

`probe` 的檢查範圍止於已設定的根目錄，根目錄本身也會略過。非隱藏檔案遺失時，使用 `symlink_metadata` 檢查同資料夾的 `.name.icloud`。從根目錄到第一個遺失資料夾之前的各層資料夾必須可存取。同層佔位檔案會阻止判定為失效。無法確認時，掃描略過該路徑，確認清理時傳回 `staleRepair` 並回復整批變更，復原時則保留該項目為可重試的衝突。`index_repair/tests.rs` 涵蓋這三個階段。

「搜尋 → 資料夾彙總」開啟 `app/ui/folder-summary.js`。`search_folders` 呼叫 `crates/lumen-core/src/search/folders.rs` 的 `Index::search_folders`，先套用查詢語法、組合條件與類型篩選，再依 `files.parent` 彙總所有符合的檔案，不受檔案分頁限制。每頁顯示 50 個資料夾，可依「符合筆數」「總大小」「最近修改」或「資料夾路徑」排序。占比條為資料夾符合筆數除以全部符合筆數。「依資料夾分組」只整理已載入的項目。語意模式只統計目前的建議，最多 60 筆。

點選資料夾後，介面將完整上層路徑作為獨立參數傳給 `search`。`search_results_in` 在排名、分類計數與分頁前繫結 `f.parent = ?`。快取重用與選取狀態都區分上層路徑。「返回所有資料夾」只清除此限制。修改查詢或重新開啟已儲存的搜尋也會清除它。已儲存的搜尋與歷史記錄格式不變。

### Focused tests · 定向测试 · 定向測試

Use synthetic fixtures and a local dependency cache. 仅使用合成数据和本地依赖缓存。僅使用合成資料與本機相依套件快取。

```sh
mkdir -p target/index-folder-check/tmp
export TMPDIR="$PWD/target/index-folder-check/tmp"
cargo test --offline --locked --jobs 1 -p lumen-core --lib index_repair:: -- --test-threads=1
cargo test --offline --locked --jobs 1 -p lumen-core --lib search::folders:: -- --test-threads=1
node --single-threaded scripts/check-index-repair.mjs
node --single-threaded scripts/check-index-maintenance.mjs
node --single-threaded scripts/check-index-health.mjs
node --single-threaded scripts/check-folder-summary.mjs
node --single-threaded scripts/check-result-interactions.mjs
node --single-threaded scripts/check-i18n.mjs
```

## Document keywords and batch rename · 正文关键词与批量重命名 · 內文關鍵字與批次重新命名

### English

- The main window sends `names_only` for names and folders or `SearchRequest.text_match` for document text. With neither override the existing mixed search applies. The temporary scopes are excluded from saved searches and search history. Disabling full-text search excludes stored text.
- In `crates/lumen-core/src/search/text.rs`, the SQLite function `lumen_text` checks all free terms against the same normalized body before paging, facets, folder totals and timeline grouping. The query requires a free term and a supported document with matching size and modification time. It excludes OCR. Short terms and punctuation work because this path reads stored text directly. The cache distinguishes case and whole-word settings.
- Whole words exclude adjacent letters, numbers, combining marks and underscores. The excerpt keeps up to 28 characters before and 56 after the earliest eligible occurrence. `app/ui/content-search.js` escapes the original text before adding highlights. At extraction, `content.rs` rechecks the 80 MiB limit, rejects common binary signatures and checks decoded text for NUL and excessive controls. This preserves BOM-marked UTF-16.
- `app/ui/rename-rules.js` builds proposals once per preview. `batch_rename::Review` keeps the paths and file identities in memory. Confirmation supplies a revision and an undo flag. Each row is rechecked and moved exclusively. Partial success is possible. Undo retains unresolved moves for retry. A later successful batch replaces the undo record.
- On case-insensitive volumes, `spelling.rs` can move through a temporary sibling. If the second move and rollback both fail, the report carries the recovery path. `scanner::refresh_renames` checks the directory listing and file identity before pruning stale aliases. Hard links keep distinct paths.

### 简体中文

- 主窗口用 `names_only` 限定名称与文件夹，用 `SearchRequest.text_match` 限定文档正文。两者都未指定时沿用混合搜索。临时范围不写入保存的搜索或搜索历史。关闭正文搜索后不再匹配已存正文。
- `crates/lumen-core/src/search/text.rs` 中的 SQLite 函数 `lumen_text` 在分页、类型计数、文件夹汇总和时间线分组前，核对全部自由关键词是否命中同一份规范化正文。查询至少需要一个关键词，只接受类型受支持、大小及修改时间一致的非 OCR 文档。直接读取索引正文可匹配短词和标点。缓存区分大小写与整词选项。
- 整词前后不能紧邻字母、数字、组合标记或下划线。首处有效命中前后分别保留最多 28 和 56 个字符。`app/ui/content-search.js` 转义原文后再添加高亮。提取时 `content.rs` 复查 80 MiB 上限，排除常见二进制文件头，解码后检测空字符和过多控制字符，保留带字节序标记的 UTF-16。
- `app/ui/rename-rules.js` 每次预览生成一份提案。`batch_rename::Review` 在内存中保留路径和文件身份，确认时只提交版本号及撤销标记。逐项复核并独占移动，允许部分成功。撤销时保留失败项供重试，下一批成功操作会替换记录。
- 在不区分大小写的卷上，`spelling.rs` 可通过同目录临时名中转。第二次移动和回滚都失败时，报告会提供恢复路径。`scanner::refresh_renames` 核对目录清单和文件身份后才清理旧拼写索引，保留各个硬链接路径。

### 繁體中文

- 主視窗用 `names_only` 限定名稱與資料夾，用 `SearchRequest.text_match` 限定文件內文。兩者皆未指定時沿用混合搜尋。暫時範圍不會寫入已儲存的搜尋或搜尋記錄。關閉正文搜尋後不再比對已儲存的內文。
- `crates/lumen-core/src/search/text.rs` 中的 SQLite 函式 `lumen_text` 在分頁、類型計數、資料夾彙總與時間軸分組前，核對所有自由關鍵字是否符合同一份正規化內文。查詢至少需要一個關鍵字，只接受類型受支援、大小與修改時間一致的非 OCR 文件。直接讀取索引內文可比對短字詞與標點。快取會區分大小寫與全字比對選項。
- 全字比對時前後不能緊鄰字母、數字、組合標記或底線。第一處相符文字前後分別保留最多 28 與 56 個字元。`app/ui/content-search.js` 先將原文轉義，再醒目顯示。擷取時 `content.rs` 會複查 80 MiB 上限，排除常見二進位檔頭，解碼後檢查空字元與過多控制字元，保留帶有位元組順序記號的 UTF-16。
- `app/ui/rename-rules.js` 每次預覽產生一份提案。`batch_rename::Review` 在記憶體中保留路徑與檔案識別資訊，確認時只傳送版本號與復原標記。逐項複查並以獨占方式移動，允許部分成功。復原時保留失敗項目供重試，下一批成功操作會取代紀錄。
- 在不區分大小寫的卷宗上，`spelling.rs` 可透過同一資料夾中的暫存名稱中轉。第二次移動與回復原狀都失敗時，報告會提供復原路徑。`scanner::refresh_renames` 核對資料夾清單與檔案識別資訊後才清除舊拼法的索引，保留各個硬連結路徑。

## Rename rules and file relationships · 重命名规则与文件关系 · 重新命名規則與檔案關係

### English

- **Batch rename** sends stems and the pattern to `rename_regex`. The Rust regex compiler limits compiled size to 512 KiB. The browser fixture uses JavaScript on synthetic names, so syntax and Unicode classes can differ. `rename-rules.js` changes case and expands the template once. The final extension stays intact. Only `preview_rename` creates a review. Its row reasons distinguish repeated sources, duplicate targets, occupied paths and list conflicts.
- **Related files** calls `file_relations` with the center path, filter and page. One read-only SQLite transaction checks membership and computes all counts. When available, `files_fts` narrows name candidates using a shared ASCII alphanumeric run of at least three characters, plus all direct siblings. Otherwise the query scans indexed names. NFC and lowercase comparisons, suffixes and format pairs determine the links without reading file contents. Paths are unique across the 40-row pages of a snapshot. Filters overlap. `file-relations.js` keeps navigation history in the dialog and calls `act` for explicit open and reveal actions.

### 简体中文

- 「批量重命名」将主名和模式交给 `rename_regex`。Rust 正则编译结果上限为 512 KiB。浏览器对合成名称使用 JavaScript，语法和 Unicode 字符类可能不同。`rename-rules.js` 转换大小写后只展开一次模板，保留最后一个扩展名。只有 `preview_rename` 生成待确认批次，逐行区分重复来源、批内重名、已有目标和列表冲突。
- 「关联文件」向 `file_relations` 发送中心路径、筛选类型和页码。在同一 SQLite 只读事务内核对索引成员并统计。若可用，`files_fts` 按至少三个连续的 ASCII 字母或数字缩小候选范围，并合入同目录文件，否则扫描索引名称。以 NFC 规范化、小写比较、后缀和格式组合推断关系，不读取文件内容。每份快照按路径去重，每页 40 项，各筛选可重叠。`file-relations.js` 在面板内维护导航历史，用户主动打开或定位文件时调用 `act`。

### 繁體中文

- 「批次重新命名」將主名與模式交給 `rename_regex`。Rust 正規表示式編譯結果上限為 512 KiB。瀏覽器對合成名稱使用 JavaScript，語法及 Unicode 字元類別可能不同。`rename-rules.js` 轉換大小寫後只展開一次範本，保留最後一個副檔名。只有 `preview_rename` 產生待確認批次，逐列區分重複來源、批次內重名、既有目標及清單衝突。
- 「關聯檔案」向 `file_relations` 傳送中心路徑、篩選類型及頁碼。在同一 SQLite 唯讀交易內核對索引成員並統計。若可用，`files_fts` 依至少三個連續的 ASCII 字母或數字縮小候選範圍，並納入同一資料夾的檔案，否則掃描索引名稱。依 NFC 正規化、小寫比對、後綴及格式組合推測關係，不讀取檔案內容。每份快照依路徑去重，每頁 40 項，各篩選可重疊。`file-relations.js` 在面板內維護導覽記錄，使用者主動開啟或定位檔案時呼叫 `act`。

### Targeted checks · 定向检查 · 定向檢查

```sh
node --single-threaded scripts/check-rename-engine.mjs
node --single-threaded scripts/check-file-relations.mjs
node --single-threaded scripts/check-result-interactions.mjs
node --single-threaded scripts/check-i18n.mjs
```

## Activity timeline and tag rules · 修改时间线与标签规则 · 修改時間軸與標籤規則

### English

- `search_timeline` in `crates/lumen-core/src/search/timeline.rs` reuses keyword search criteria, type, exact parent and tagged paths in one SQLite read transaction. It groups by local modification day before pagination. `app/ui/result-timeline.js` checks the first and last timestamps against local midnight boundaries and rejects a row spanning two browser days. It assigns each day to one period. Semantic search groups only its returned suggestions.
- `ModifiedRange::intersect` combines the temporary half-open epoch interval with query dates before ranking, facet counts and folder totals. Each midnight is calculated independently for daylight saving changes. Clearing the interval preserves the other filters.
- `tag_rules` calls `app/src-tauri/src/file_tags/rules.rs`. Preview reads indexed metadata. Confirmation checks the enabled rule and the complete ordered path list again. A mismatch returns `stale` before writing. NFC and lowercase comparisons preserve the original path as the annotation key.
- `file-tags.sqlite3` keeps rules, batch history and newly inserted path/tag pairs together. Applying or undoing a batch is transactional. A manual removal cascades to its undo entry so later manual additions survive. Deleting a rule leaves its batches available for offline undo. The browser preview writes annotations and history in one local storage update.

### 简体中文

- `crates/lumen-core/src/search/timeline.rs` 的 `search_timeline` 在同一 SQLite 读事务内复用关键词条件、类型、精确父目录及标签路径，分页前按本地修改日聚合。`app/ui/result-timeline.js` 用本地午夜校验每组首尾时间，拒绝跨越前端日界的分组，再将每天归入唯一时段。语义搜索仅统计已返回的建议。
- `ModifiedRange::intersect` 在排序、筛选计数和文件夹汇总前，将临时左闭右开时间戳区间与查询日期取交集。分别计算两端午夜以适应夏令时。清除日期范围保留其他筛选。
- `tag_rules` 调用 `app/src-tauri/src/file_tags/rules.rs`。预览仅查索引元数据，确认时复核启用状态及完整有序路径列表。若不一致，写入前返回 `stale`。NFC 规范化和转小写仅用于匹配，标签保留原始路径。
- `file-tags.sqlite3` 同库存储规则、批次记录与本批新增的路径和标签关联。应用和撤销各自使用事务。手动删除标签会级联移除对应撤销明细，保护后来手动重加的标签。删除规则后仍可离线撤销。浏览器预览一次写入本地标签和历史。

### 繁體中文

- `crates/lumen-core/src/search/timeline.rs` 的 `search_timeline` 在同一 SQLite 讀取交易中沿用關鍵字條件、類型、精確上層目錄及標籤路徑，分頁前依本機修改日彙總。`app/ui/result-timeline.js` 以本機午夜核對每組首尾時間，拒絕跨越前端日期界線的群組，再將每天歸入單一時段。語意搜尋僅統計已傳回的建議。
- `ModifiedRange::intersect` 在排序、篩選計數與資料夾彙總前，將暫時的左閉右開時間戳記區間與查詢日期取交集。分別計算兩端午夜以適應日光節約時間。清除日期範圍會保留其他篩選。
- `tag_rules` 呼叫 `app/src-tauri/src/file_tags/rules.rs`。預覽僅查詢索引中繼資料，確認時核對啟用狀態及完整有序的路徑清單。若不一致，寫入前傳回 `stale`。NFC 正規化與轉小寫僅用於比對，標籤保留原始路徑。
- `file-tags.sqlite3` 儲存規則、批次記錄及本批新增的路徑與標籤關聯。套用及復原各自使用交易。手動移除標籤會一併移除對應的復原明細，保護後來手動重新新增的標籤。刪除規則後仍可離線復原。瀏覽器預覽一次寫入本機標籤及歷程記錄。

### Targeted checks · 定向验证 · 定向驗證

On a Mac with the app build dependencies · 具备应用构建依赖的 Mac · 已備妥應用程式建置相依套件的 Mac

```sh
cargo test -j1 -p lumen-core --lib timeline_covers_pages -- --test-threads=1
cargo test -j1 --manifest-path app/src-tauri/Cargo.toml -- file_tags::rules::tests:: --test-threads=1
node --single-threaded scripts/check-result-timeline.mjs
node --single-threaded scripts/check-tag-rules.mjs
node --single-threaded scripts/check-i18n.mjs
```

## File tags and ZIP browsing · 文件标签与 ZIP 浏览 · 檔案標籤與 ZIP 瀏覽

### English

- `file_tags` stores path-to-tag pairs and notes in `file-tags.sqlite3` under app data. One transaction applies the selected additions, removals and optional note change. A missing note field keeps each note. An empty string clears it. The store never checks whether annotated paths exist. The active tag restricts keyword counts, folder totals and semantic candidates before paging or ranking. An empty set of paths matches nothing.
- `browse_zip` checks the current local index record and reads a bounded central directory. The UI keeps original entry indices across filtering and paging. Extraction checks the archive revision, path components, type and local header again. It streams a single Stored or Deflate entry to a private temporary file in the chosen directory. Only the final filename is used. Size, ratio and CRC checks precede exclusive publication. Destination traversal uses directory descriptors and rejects symlinks.

### 简体中文

- `file_tags` 在应用数据目录的 `file-tags.sqlite3` 中按路径存储标签与备注。批量增删标签和可选的备注修改在同一事务中完成。省略备注字段时保留原值，空字符串表示清除。存储层不探测文件是否存在。标签限定在分页或排序前生效，覆盖关键词计数、文件夹汇总和语义候选。路径集合为空时不返回结果。
- `browse_zip` 核对本地索引记录并限量读取中央目录。界面在筛选和翻页时保留原始条目序号。提取前复查压缩包版本、路径段、类型与本地文件头。单个 Stored 或 Deflate 条目以流式方式写入所选目录的私有临时文件。仅使用文件名，大小、压缩比和 CRC 校验通过后才独占更名。目标目录按文件描述符逐级打开，拒绝符号链接。

### 繁體中文

- `file_tags` 在應用程式資料目錄的 `file-tags.sqlite3` 中依路徑儲存標籤與備註。批次增刪標籤與選用的備註變更在同一交易中完成。省略備註欄位會保留原值，空字串代表清除。儲存層不檢查檔案是否存在。標籤限制在分頁或排序前生效，涵蓋關鍵字計數、資料夾彙總與語意候選。路徑集合為空時不會傳回結果。
- `browse_zip` 核對本機索引記錄並限量讀取中央目錄。介面在篩選與翻頁時保留原始項目序號。解壓縮前重新檢查壓縮檔版本、路徑區段、類型與本機檔案標頭。單一 Stored 或 Deflate 項目以串流方式寫入所選資料夾的私有暫存檔。僅使用檔名，大小、壓縮比及 CRC 驗證通過後才以不覆寫的方式重新命名。目的資料夾使用檔案描述元逐層開啟，拒絕符號連結。

### Targeted checks · 定向验证 · 定向驗證

On a Mac with the app build dependencies · 具备应用构建依赖的 Mac · 已備妥應用程式建置相依套件的 Mac

```sh
cargo test -j1 -p lumen-core --lib tagged_paths_apply_before -- --test-threads=1
cargo test -j1 --manifest-path app/src-tauri/Cargo.toml -- file_tags::tests:: zip_browser::tests:: --test-threads=1
node --single-threaded scripts/check-file-tags.mjs
node --single-threaded scripts/check-zip-browser.mjs
node --single-threaded scripts/check-i18n.mjs
```

## Change subscriptions and ZIP workbench · 变更订阅与 ZIP 工作台 · 變更訂閱與 ZIP 工作台

### English

- `index_subscriptions` checks the configured roots and exclusions on subscribe. In the index database, `subscriptions` holds each scope and version, and `subscription_files` holds its checkpoint. `subscriptions.rs` compares paths and metadata, including the file stamp, against committed `files` rows from scans and the watcher. Pending events appear after indexing. The dialog filters the returned changes locally. Marking seen rechecks the revision inside a write transaction before replacing that scope’s entire checkpoint. A stale review or failed write leaves the old baseline intact.
- `archive_batch` checks indexed local inputs. `zip_browser/workbench/plan.rs` measures Deflate, falls back to Stored when needed and includes ZIP headers in the estimate. Extraction reuses the browser’s directory parser and member checks. The native preview reserves flat destination names. Commit accepts only its revision, rechecks identities, verifies extraction size and CRC, then publishes each file exclusively in the opened destination directory. On failure it attempts to roll back verified outputs. `Transfers::record_archive` records one row per destination in the shared operation log. Undo checks the folder and file identities before moving outputs to the Trash.

### 简体中文

- `index_subscriptions` 在订阅时核对索引根目录和排除规则。索引库中的 `subscriptions` 保存范围和版本，`subscription_files` 保存各自的基线。`subscriptions.rs` 按路径和包含文件版本标记的元数据，对比扫描与监听器已提交的 `files` 行。排队中的事件在索引更新后可见。界面在本地筛选。标记已看时，在写事务内复核版本，再替换该范围的完整基线。摘要过期或写入失败会保留原基线。
- `archive_batch` 核对本地索引文件。`zip_browser/workbench/plan.rs` 实测 Deflate 大小，必要时改用 Stored，预计大小包含 ZIP 头。解压复用浏览器的目录解析和条目检查。原生预览预留平铺后的目标名称。执行只接受预览版本，复核文件身份，解压时校验大小和 CRC，在已打开的目标目录中逐项独占写入。失败时尝试回滚身份可核实的产物。`Transfers::record_archive` 在共享操作日志中按目标逐项记录，撤销前核对目录和文件身份，再移到废纸篓。

### 繁體中文

- `index_subscriptions` 在訂閱時核對索引根目錄和排除規則。索引資料庫中的 `subscriptions` 儲存範圍和版本，`subscription_files` 儲存各自的基準。`subscriptions.rs` 依路徑和含檔案版本標記的中繼資料，比對掃描與監聽器已提交的 `files` 記錄。佇列中的事件在索引更新後可見。介面在本機篩選。標記已讀時，在寫入交易內複核版本，再替換該範圍的完整基準。摘要過期或寫入失敗會保留原基準。
- `archive_batch` 核對本機索引檔案。`zip_browser/workbench/plan.rs` 實測 Deflate 大小，必要時改用 Stored，預計大小包含 ZIP 標頭。解壓縮沿用瀏覽器的目錄解析和項目檢查。原生預覽保留同一資料夾內的目標名稱。執行只接受預覽版本，複核檔案身分，解壓縮時驗證大小和 CRC，在已開啟的目標目錄中逐項獨佔寫入。失敗時嘗試回復身分可核實的輸出。`Transfers::record_archive` 在共用操作記錄中按目標逐項記錄，復原前核對目錄和檔案身分，再移到垃圾桶。

### Targeted checks · 定向验证 · 定向驗證

```sh
node --single-threaded scripts/check-subscriptions.mjs
node --single-threaded scripts/check-archive-workbench.mjs
node --single-threaded scripts/check-i18n.mjs
# macOS with Tauri dependencies · 需 macOS 与 Tauri 依赖 · 需 macOS 與 Tauri 相依套件
cargo test --manifest-path app/src-tauri/Cargo.toml -j1 -- subscriptions::tests:: zip_browser::tests::workbench:: --test-threads=1
```

## Smart organize · 智能整理 · 智慧整理

### English

- `app/ui/organize-dialog.js` sends ordered rules to the `organize` command. `app/src-tauri/src/file_ops/transfer/organize.rs` validates up to 100 rules, compiles literal names or regular expressions once per preview and uses `Kind::from_ext` for types. The UI converts local date bounds to inclusive epoch seconds. Explicit saves replace the rule list in `organize.sqlite`, separate from the search index.
- `Planner::preview` checks up to 50,000 direct regular files. The first enabled match fixes a single child folder, even if the target conflicts. Rows are sorted by source path. The UI displays 50 per page. File and directory identities stay native.
- `Planner::commit` consumes the revision, checks identities and creates missing folders through `Tree::ensure`. Shared `Transfers::apply_rows` uses exclusive renames. The `organize` batch records per-file outcomes. `finish_transfer` updates recent files, favorites and the index for successful moves and undo. Undo checks the written version and leaves occupied paths retryable. See `organize/tests.rs` and `scripts/check-organize.mjs`.

### 简体中文

- `app/ui/organize-dialog.js` 按优先级把规则传给 `organize` 命令。`app/src-tauri/src/file_ops/transfer/organize.rs` 校验最多 100 条规则，每次预览为每条规则编译一次名称文本或正则表达式，用 `Kind::from_ext` 判断类型。界面把本地日期转换为包含首尾的时间戳秒数。主动保存时，规则列表写入独立于搜索索引的 `organize.sqlite`。
- `Planner::preview` 最多检查 50,000 个直属普通文件。首条命中的启用规则确定单层子目录，目标冲突时也不会改用下一条规则。按源路径排序，每页显示 50 项。原生侧保留文件和目录身份。
- `Planner::commit` 消耗预览版本号，核验身份，经 `Tree::ensure` 创建缺失目录。`Transfers::apply_rows` 通过排他重命名移动文件，`organize` 批次逐项记录结果。`finish_transfer` 根据成功移动或撤销的路径更新最近文件、收藏和索引。撤销时核验写入版本，原路径被占用时可重试。测试见 `organize/tests.rs` 和 `scripts/check-organize.mjs`。

### 繁體中文

- `app/ui/organize-dialog.js` 依優先順序將規則傳給 `organize` 命令。`app/src-tauri/src/file_ops/transfer/organize.rs` 驗證最多 100 條規則，每次預覽為每條規則編譯一次檔名文字或規則運算式，用 `Kind::from_ext` 判斷類型。介面將本機日期轉換為包含首尾的時間戳記秒數。手動儲存時，規則清單寫入獨立於搜尋索引的 `organize.sqlite`。
- `Planner::preview` 最多檢查 50,000 個直屬一般檔案。第一條符合的啟用規則決定單層子資料夾，目標衝突時也不會改用下一條規則。依來源路徑排序，每頁顯示 50 項。原生端保留檔案與資料夾身分。
- `Planner::commit` 耗用預覽版本號，核對身分，透過 `Tree::ensure` 建立缺少的資料夾。`Transfers::apply_rows` 以排他重新命名移動檔案，`organize` 批次逐項記錄結果。`finish_transfer` 依成功移動或復原的路徑更新最近檔案、喜好項目和索引。復原時核對寫入版本，原路徑被佔用時可重試。測試見 `organize/tests.rs` 和 `scripts/check-organize.mjs`。

## One-way sync and cold archives · 单向同步与冷文件归档 · 單向同步與冷檔案封存

### English

- `folder_sync` compares the union of relative paths from two non-overlapping disk trees, up to 50,000 entries per tree. The native planner holds the directory identities and file versions. Size and nanosecond modification time determine equality. Commit consumes a preview revision, verifies parents and files again, stages copies with the source timestamp and uses exclusive renames. The hidden sibling `.lumen-sync-*` holds originals and undone copies. `Transfers` routes undo through `Recovery::undo` and refreshes changed paths.
- `cold_archive/indexed.rs` reads a bounded path range in SQLite `files`, applying age, inclusive byte limits and type. `current_local_file` verifies downloaded candidates at preview and commit. The same-volume batch saves `plan.json` before moving files and writes the outcomes to `manifest.json` and an installation-local receipt. Failure to verify the saved manifest triggers rollback. Check `plan.json` if a file cannot move back.
- `coldArchive` and `coldRestore` log entries open the manifest. Restore compares the saved bytes, checks the path mapping, parent identities and archived file versions, then moves only to unoccupied paths. Successful pairs update recent files, favorites and the index. The immutable manifest outlives the 20-batch operation log.

### 简体中文

- `folder_sync` 对互不包含的两棵磁盘目录树取相对路径并集，每树最多 50,000 项。原生计划保存目录身份和文件版本。大小和纳秒级修改时间均相同就归为相同。执行消耗一次预览版本号，再核验父目录和文件，暂存副本时保留源修改时间，以排他重命名写入。目标旁的隐藏目录 `.lumen-sync-*` 保留原件与撤销移出的副本。共享日志 `Transfers` 调用 `Recovery::undo` 撤销，随后刷新变更路径。
- `cold_archive/indexed.rs` 在 SQLite 的 `files` 表按路径范围、未修改时长、字节上下限（含端点）和类型查询。`current_local_file` 在预览和执行时核验已下载候选项。同卷移动前先保存 `plan.json`，移动结果写入 `manifest.json` 和本机核对副本。清单写入后校验失败会触发回滚，无法移回时按 `plan.json` 核对。
- `coldArchive` 和 `coldRestore` 日志项可打开清单。还原时逐字节核对清单，检查路径映射、父目录身份和归档文件版本，原路径空闲才移回。成功移动的路径对用于更新最近文件、收藏和索引。清单保持原样，可在最近 20 批日志过期后继续使用。

### 繁體中文

- `folder_sync` 對互不包含的兩棵磁碟目錄樹取相對路徑聯集，每樹最多 50,000 項。原生計畫保留資料夾身分和檔案版本。大小和奈秒級修改時間均相同就歸為相同。執行耗用一次預覽版本號，再核對上層資料夾和檔案，暫存副本時保留來源修改時間，以排他重新命名寫入。目標旁的隱藏資料夾 `.lumen-sync-*` 保留原件與復原移出的副本。共用記錄 `Transfers` 呼叫 `Recovery::undo` 復原，隨後重新整理變更路徑。
- `cold_archive/indexed.rs` 在 SQLite 的 `files` 表依路徑範圍、未修改時間、位元組上下限（含端點）和類型查詢。`current_local_file` 在預覽及執行時核對已下載候選項。同卷移動前先儲存 `plan.json`，移動結果寫入 `manifest.json` 和本機核對副本。清單寫入後驗證失敗會觸發回復，無法移回時依 `plan.json` 核對。
- `coldArchive` 和 `coldRestore` 記錄項目可開啟清單。還原時逐位元組核對清單，檢查路徑對應、上層資料夾身分和封存檔案版本，原路徑未被佔用才移回。成功移動的路徑配對用於更新最近檔案、喜好項目和索引。清單保持原樣，可在最近 20 批記錄過期後繼續使用。

### Targeted checks · 定向验证 · 定向驗證

```sh
node --single-threaded scripts/check-folder-sync.mjs
node --single-threaded scripts/check-cold-archive.mjs
node --single-threaded scripts/check-i18n.mjs
# macOS with Tauri dependencies · 需 macOS 与 Tauri 依赖 · 需 macOS 與 Tauri 相依套件
cargo test --manifest-path app/src-tauri/Cargo.toml -j1 -- folder_sync::tests:: cold_archive::tests:: --test-threads=1
```

## File integrity and directory snapshots · 文件校验与目录快照 · 檔案校驗與資料夾快照

### English

Both tools start in the Search toolbar. The Tauri commands run on blocking workers, each with its own cross-window lock. Folder scans use the chosen directory directly, independent of the search query and index. They skip symlinks and the app data directory. Choose a quiet folder for repeatable results. A recursive walk observes files at different instants.

- `file_integrity` routes requests to `integrity.rs`. Selected paths must match current local index records. The native reader streams SHA-256 and checks file identity around the read. It atomically replaces `integrity.json` in app data on save, import or deletion. Version 1 JSON contains `algorithm`, `version`, `name`, optional `folder` and `files` with absolute paths and SHA-256 digests. Import validates structure and scope without reading targets. Verification uses a saved ID. The operation log records outcomes without undo. Treat exported manifests as sensitive path lists and verify their source separately.
- `directory_snapshot` routes to `directory_snapshots.rs`. A SQLite transaction stores one header and relative paths with size, seconds and nanoseconds in `directory-snapshots.sqlite3`. Compare matches paths against a fresh walk and returns changed rows with old and new metadata. Unavailable roots abort comparison. Deleted paths target the closest remaining ancestor for Finder. Renaming updates only the header. Deleting a header cascades to its entries. Neither store is part of the search index.

### 简体中文

搜索工具栏的两个命令分别使用跨窗口互斥锁，在后台执行阻塞任务。目录扫描直接遍历所选目录，独立于查询和索引，跳过符号链接和应用数据目录。遍历期间各文件的观测时刻不同，建议在目录稳定时保存。

- `file_integrity` 调用 `integrity.rs`，核对选中文件的本地索引记录，流式计算 SHA-256 并检查读取前后的文件身份。保存、导入、删除时原子替换应用数据目录的 `integrity.json`。版本 1 包含算法、版本、名称、可选目录、绝对路径和摘要。导入只检查格式和范围，复验使用已保存的 ID。操作日志只记录结果，不能撤销。导出包含完整路径，请另行核实清单来源。
- `directory_snapshot` 调用 `directory_snapshots.rs`，在 `directory-snapshots.sqlite3` 的同一事务内保存快照头、相对路径、大小和秒、纳秒时间。重新遍历后按路径匹配并返回变化前后的元数据。根目录不可用会中止对比，删除项定位到仍存在的最近上级目录。重命名只更新快照头，删除会级联清理明细。两类存储均独立于搜索索引。

### 繁體中文

搜尋工具列的兩個指令分別使用跨視窗互斥鎖，在背景執行阻塞工作。掃描直接走訪所選資料夾，獨立於查詢和索引，略過符號連結及應用程式資料目錄。各檔案的觀測時間不同，建議在資料夾穩定時儲存。

- `file_integrity` 呼叫 `integrity.rs`，核對所選檔案的本機索引記錄，以串流計算 SHA-256 並檢查讀取前後的檔案身分。儲存、匯入、刪除時以原子操作替換應用程式資料目錄中的 `integrity.json`。版本 1 包含演算法、版本、名稱、選用的資料夾、絕對路徑及雜湊值。匯入只檢查格式及範圍，複驗使用已儲存的 ID。操作記錄只供查閱，無法復原。匯出包含完整路徑，請另行確認清單來源。
- `directory_snapshot` 呼叫 `directory_snapshots.rs`，在 `directory-snapshots.sqlite3` 的同一交易內儲存快照主記錄、相對路徑、大小以及秒、奈秒時間。重新走訪後依路徑比對並傳回變更前後的中繼資料。根目錄無法使用時會中止比對，刪除項目定位到仍存在的最近一層資料夾。重新命名只更新主記錄，刪除時連帶清除明細。兩種儲存均獨立於搜尋索引。

### Targeted checks · 定向验证 · 定向驗證

On a Mac with the app build dependencies · 具备应用构建依赖的 Mac · 已備妥應用程式建置相依套件的 Mac

```sh
cargo test --manifest-path app/src-tauri/Cargo.toml -j1 -- integrity::tests:: directory_snapshots::tests:: --test-threads=1
node --single-threaded scripts/check-integrity.mjs
node --single-threaded scripts/check-directory-snapshots.mjs
node --single-threaded scripts/check-i18n.mjs
```

## Testing

`cargo test --workspace` runs unit tests plus `tests/engine.rs`, which
builds a fake home folder (with Library, node_modules, a Photos library,
dotfiles, lock files) and checks exclusion, Chinese/pinyin search, filters,
relevance, facets, duplicates, incremental add/change/delete and the live
watcher.

## Full-text search (v0.2)

- `content(id, mtime, size, body)` holds up to 120k characters per readable
  document, keyed by the file's id, for literal matching and snippets. `content_fts` (v3) is a
  contentless FTS5 `unicode61` index over the same text rewritten by
  `cjk::index_text`: every CJK run becomes its overlapping two-character
  pieces, so 北海道雪景 is indexed as 北海 海道 道雪 雪景. Rows are written from
  Rust next to `content`; deleting a file deletes both.
- `index_content` selects files whose extension is readable and whose
  size/mtime differ from the stored text, extracts on up to 6 worker threads
  (PDF parsing is CPU-bound) and writes in batches of 64 on one connection. A
  panicking PDF parser is caught per file.
- Default mixed search evaluates `(name/pinyin/folder match) OR (content match)` for each word. The
  content side is `cjk::match_expr`: CJK becomes a phrase of adjacent pieces
  (违约金 → "违约 约金"), a trailing Latin word or lone CJK character is a
  prefix (report → reports). A single CJK character or 1–2 Latin letters stay
  name-only (they would match nearly every document). Name hits rank above text-only hits. Snippets are cut in
  Rust around the first matching word for hits whose name does not explain the
  match.
- Extraction is pure Rust for documents: zip + markup stripping for
  Office/OpenDocument/EPUB, `pdf-extract` for PDF text layers, a small RTF
  reader, and UTF-8 / UTF-16 / GB18030 detection for plain text. In the
  packaged macOS app, the bundled Swift helper uses Apple Vision for supported
  images and scanned PDFs when OCR is enabled. The helper and its real-macOS
  behavior are separate from the cross-platform engine tests.

### Text normalization · 正文规范化 · 內文正規化

**EN** For ASCII input, the reader checks eight bytes at a time. It records whether the previous block ended with a separator so a run spanning two blocks produces only one space. It replaces separators with spaces and removes repeated spaces from right to left before counting the output bytes. A space in the last slot still counts toward the limit even when trimmed.

**简** 对纯 ASCII 输入，读取器每次检查 8 个字节。它会记住上一块是否以分隔符结尾，让跨块的连续分隔符只产生一个空格。读取器将分隔符替换为空格，在块内从右向左删除重复空格，再统计输出字节数。最后一位的空格即使被去掉，也计入字符上限。

**繁** 對純 ASCII 輸入，讀取器每次檢查 8 個位元組。它會記住上一區塊是否以分隔符號結尾，讓跨區塊的連續分隔符號只產生一個空格。讀取器將分隔符號替換為空格，在區塊內從右向左刪除重複空格，再統計輸出位元組數。最後一位的空格即使被移除，也計入字元上限。

**EN** The reader copies runs of characters that are already in NFC and cannot combine with a preceding character. When it encounters a combining mark, it keeps the previous starter available, even in the last slot of the 120,000-character budget. It can compose a pair directly or normalize a short sequence and resume copying at a known starter. If no suitable run follows, it normalizes the remaining text in one streaming pass. The limit counts characters after composition and separator folding, before trimming a final space.

**简** 读取器成段复制已符合 NFC 且不会与前一个字符组合的文本。遇到组合标记时，即使前一个起始字符已经占用 12 万字符额度的最后一位，也会保留它参与组合。读取器可以直接合并一对字符，或规范化短片段后从确定的起始字符继续复制。若紧接着没有适合复制的连续文本，就流式处理剩余部分。字符数在组合字符、折叠分隔符之后计算，最后才去掉末尾空格。

**繁** 讀取器成段複製已符合 NFC 且不會與前一個字元組合的文字。遇到組合標記時，即使前一個起始字元已經占用 12 萬字元額度的最後一位，也會保留它參與組合。讀取器可以直接合併一對字元，或正規化短片段後從確定的起始字元繼續複製。若緊接著沒有適合複製的連續文字，就以串流方式處理剩餘部分。字元數在組合字元、合併分隔符號之後計算，最後才去掉末尾空格。

**EN** The reader checks Latin text and common combining marks directly. For the rest of the Basic Multilingual Plane, a 2.5 KiB table built at compile time distinguishes text that can be copied, separators and characters that need normalization checks. Blocks of 128 code points share entries when all characters can be copied or all need checking. Hiragana voicing marks still require a check.

**简** 读取器直接判断常用拉丁字符和组合标记。基本多文种平面内的其他字符通过编译时生成的 2.5 KiB 表区分为可直接复制的文本、分隔符和需要检查规范化的字符。每 128 个码点为一块，全部可复制或全部需检查的块各自共用一份表项。平假名的组合浊点和半浊点仍需检查。

**繁** 讀取器直接判斷常用拉丁字元和組合標記。基本多文種平面內的其他字元透過編譯時產生的 2.5 KiB 表區分為可直接複製的文字、分隔符號和需要檢查正規化的字元。每 128 個碼點為一個區塊，全部可複製或全部需檢查的區塊各自共用一份表格項目。平假名的組合濁點和半濁點仍需檢查。

**EN** In valid UTF-8, the lead byte `0xCC` covers exactly U+0300–U+033F. When two such marks follow an ASCII letter, the reader uses the low six bits of each continuation byte to look up the mark and its canonical combining class. It builds the 64 entries once from the Unicode normalization library on first use.

**简** 在有效的 UTF-8 文本中，首字节 `0xCC` 恰好对应 U+0300–U+033F。ASCII 字母后连续出现两个这类标记时，读取器用每个续字节的低六位查出标记及其规范组合类。首次使用时，读取器从 Unicode 规范化库生成这 64 个表项，之后重复使用。

**繁** 在有效的 UTF-8 文字中，首位元組 `0xCC` 恰好對應 U+0300–U+033F。ASCII 字母後連續出現兩個這類標記時，讀取器用每個接續位元組的低六位元查出標記及其正規組合類別。首次使用時，讀取器從 Unicode 正規化函式庫產生這 64 筆資料，之後重複使用。

**EN** For an ASCII letter followed by two to four marks in U+0300–U+033F, the reader stores each mark and its canonical combining class together. It sorts the marks by class, preserving their order within a class. A mark that stays separate blocks later marks of the same class. A higher class can still combine with the letter, even if the first mark stayed separate. The reader finishes composition before counting the letter and each remaining mark against the character limit. A fifth mark or an uncertain boundary sends the entire sequence through full NFC normalization.

**简** 当 ASCII 字母后有两到四个 U+0300–U+033F 范围内的标记时，读取器会同时记录每个标记及其规范组合类，按类排序，同类标记保持原顺序。未合成的标记会阻止后续同类标记与字母合成。即使第一个标记未合成，组合类值更高的标记仍可与字母合成。读取器先完成合成，再将字母和剩余标记逐个计入字符上限。遇到第五个标记或无法确认边界时，整个序列交给完整的 NFC 规范化流程。

**繁** 當 ASCII 字母後有兩到四個 U+0300–U+033F 範圍內的標記時，讀取器會同時記錄每個標記及其正規組合類別，依類別排序，同類標記維持原順序。未合成的標記會阻止後續同類標記與字母合成。即使第一個標記未合成，組合類別值較高的標記仍可與字母合成。讀取器先完成合成，再將字母和其餘標記逐一計入字元上限。遇到第五個標記或無法確認邊界時，整個序列交給完整的 NFC 正規化流程。

**EN** For decomposed Korean, the reader combines a leading consonant and a vowel, then checks for a final consonant. It commits the syllable only at the end of the input or before a known starter. If another mark follows, the full sequence goes through NFC normalization. A test checks this path for all 11,172 modern Hangul syllables.

**简** 读取分解形式的韩文时，读取器先合并初声和元音，再检查是否有收音。只有到达文末或确认下一个字符是新的起始字符时，才写入合成的音节。若后面还有组合标记，就对整个序列做 NFC 规范化。测试覆盖全部 11,172 个现代韩文音节。

**繁** 讀取分解形式的韓文時，讀取器先合併初聲和母音，再檢查是否有收音。只有到達文末或確認下一個字元是新的起始字元時，才寫入合成的音節。若後面還有組合標記，就對整個序列做 NFC 正規化。測試涵蓋全部 11,172 個現代韓文音節。

### Office text extraction · Office 正文抽取 · Office 內文擷取

| Format / 格式 | Extensions / 扩展名 / 副檔名 |
| --- | --- |
| Word | DOCX, DOCM, DOTX, DOTM |
| Excel | XLSX, XLSM, XLTX, XLTM |
| PowerPoint | PPTX, PPTM, POTX, POTM, PPSX, PPSM |
| OpenDocument | ODT, OTT, ODS, OTS, ODP, OTP |

**EN** The HTML and XML reader tracks the last colon as it scans a tag name. It matches only the local name, ignoring ASCII case. If the name ends at `>`, the reader can resume immediately. Otherwise it skips the attributes or trailing slash through the first `>`. An incomplete ordinary tag stays in the text.

**简** HTML 和 XML 读取器在扫描标签名时记录最后一个冒号的位置，只用本地名匹配，忽略 ASCII 大小写。如果名称后紧跟 `>`，就直接继续读取。否则会跳过属性或末尾斜杠，直到第一个 `>`。未闭合的普通标签保留在正文中。

**繁** HTML 和 XML 讀取器在掃描標籤名稱時記錄最後一個冒號的位置，只用區域名稱比對，忽略 ASCII 大小寫。如果名稱後緊接 `>`，就直接繼續讀取。否則會略過屬性或尾端斜線，直到第一個 `>`。未閉合的一般標籤保留在內文中。

**EN** The reader buffers archives up to 256 KiB and seeks within larger files. Each XML part is limited to 32 MiB. Excel shared strings come first, followed by inline text in numeric worksheet filename order. In `xl/sharedStrings.xml` only, the reader consumes adjacent plain run and item tags after `</t>`. Only `</si>` adds a newline between entries. The regular parser resumes at the first unfamiliar tag. Plain Word and PowerPoint run and text tags are recognized by their exact bytes. Tags with attributes still use the regular parser. Every worksheet is still decompressed within the part limit. The byte scanner looks for `<is` or a namespace prefix followed by `:is` and skips comments and CDATA outside cells. Within an inline string it decodes only visible text runs, including literal CDATA but not phonetic annotations. The reader handles adjacent plain `<t>` elements directly, including those wrapped in `<r>` or marked with `xml:space="preserve"`. It decodes entities only when the text contains `&`. At the first unrecognized tag, the general parser resumes at that tag. After each cell, even one with rich text, it resumes scanning for the next inline string. Formulas, numeric values and macros are excluded. The first full content pass marks cached XLSX sizes as unknown (−1) so the normal queue can refresh them. Existing text remains searchable until replacement succeeds.

**简** 抽取器对不超过 256 KiB 的压缩文件使用内存缓冲，较大文件按需定位。每个 XML 部件最多读取 32 MiB。Excel 先读取共享字符串，再按工作表文件名中的数字顺序读取单元格内联文字。仅在 `xl/sharedStrings.xml` 中，抽取器在 `</t>` 后连续读取相邻的简单片段和条目标签，只有 `</si>` 在条目之间添加换行。遇到无法直接处理的标签时，由通用解析器从该处继续读取。对于 Word 和 PowerPoint 的文本片段和文字标签，抽取器直接按字节识别完整的无属性标签，带属性的标签仍由通用解析器处理。每张工作表仍在部件上限内解压。抽取器按字节查找 `<is` 或带命名空间前缀的 `:is`，跳过单元格外的注释和 CDATA。内联字符串中只解码可见的文字片段，保留其中的 CDATA 原文，排除注音。抽取器直接读取相邻的简单 `<t>` 元素，包括由 `<r>` 包裹或带有 `xml:space="preserve"` 的文本。只有文字中出现 `&` 时才解码实体。遇到无法直接处理的标签时，通用解析器从该标签继续读取。每个单元格结束后都继续扫描下一个内联字符串，富文本单元格也不例外。不索引公式、数值或宏。首次完整正文扫描将缓存的 XLSX 抽取大小标为未知（−1），交给原队列补读，成功写入前仍可搜索旧正文。

**繁** 擷取器對不超過 256 KiB 的壓縮檔使用記憶體緩衝，較大的檔案按需定位。每個 XML 部件最多讀取 32 MiB。Excel 先讀取共用字串，再按工作表檔名中的數字順序讀取儲存格內嵌文字。僅在 `xl/sharedStrings.xml` 中，擷取器在 `</t>` 後連續讀取相鄰的簡單片段和項目標籤，只有 `</si>` 在項目之間加入換行。遇到無法直接處理的標籤時，由通用解析器從該處繼續讀取。對於 Word 和 PowerPoint 的文字片段和文字標籤，擷取器直接按位元組辨識完整的無屬性標籤，帶屬性的標籤仍由通用解析器處理。每張工作表仍在部件上限內解壓縮。擷取器逐位元組尋找 `<is` 或帶有命名空間前綴的 `:is`，略過儲存格外的註解和 CDATA。內嵌字串中只解碼可見的文字片段，保留其中的 CDATA 原文，排除注音。擷取器直接讀取相鄰的簡單 `<t>` 元素，包括由 `<r>` 包住或帶有 `xml:space="preserve"` 的文字。只有文字中出現 `&` 時才解碼實體。遇到無法直接處理的標籤時，通用解析器從該標籤繼續讀取。每個儲存格結束後都繼續掃描下一個內嵌字串，富文字儲存格也不例外。不索引公式、數值或巨集。首次完整內文掃描將已快取的 XLSX 擷取大小標為未知（−1），交由原佇列重新讀取，成功寫入前仍可搜尋舊內文。

**EN** The worksheet reader copies a complete `<is><t>…</t></is>` value in one step when the text contains neither `<` nor `&`. The same shortcut handles `<x:is><x:t>…</x:t></x:is>` when all four tags share a nonempty ASCII alphanumeric prefix. The prefixed form also accepts the exact opening tag `<x:t xml:space="preserve">` and copies leading and trailing spaces. Mismatched prefixes, other attributes, entities and incomplete tags leave the original input for the run parser. In Excel shared strings, the reader recognizes the exact `<t xml:space="preserve">` tag and decodes `&amp;` once. Adjacent text runs within one item stay together. Both `</t></si><si><t>` and `</t></r></si><si><r><t>` produce one newline. Other tag attributes and entities follow the general markup rules. The markup reader checks each `>` in a comment for the two preceding dashes and skips exact `</script>` and `</style>` tags case-insensitively after hidden content. Other closing forms go through the usual tag parser.

**简** 工作表读取器遇到完整的 `<is><t>…</t></is>`，且文本中没有 `<` 或 `&` 时，一次复制整个值。对于 `<x:is><x:t>…</x:t></x:is>`，四个标签使用相同的非空前缀且前缀仅含 ASCII 字母或数字时，也可一次复制。带前缀的文本起始标签还可精确匹配 `<x:t xml:space="preserve">`，复制时保留首尾空格。前缀不一致、有其他属性、含实体或标签不完整时，片段解析器从原标签开始处理。读取 Excel 共享字符串时，解析器直接识别完整的 `<t xml:space="preserve">` 标签，对 `&amp;` 只解码一次。同一条目内相邻的文字片段保持连写，`</t></si><si><t>` 和 `</t></r></si><si><r><t>` 均产生一个换行。其他标签属性和实体按通用标记规则处理。标记解析器检查注释中每个 `>` 前是否有两个连字符。跳过隐藏内容后，解析器忽略大小写，直接跳过完整的 `</script>` 和 `</style>`，其他形式的结束标签仍按常规处理。

**繁** 工作表讀取器遇到完整的 `<is><t>…</t></is>`，且文字中沒有 `<` 或 `&` 時，一次複製整個值。對於 `<x:is><x:t>…</x:t></x:is>`，四個標籤使用相同的非空前綴且前綴僅含 ASCII 字母或數字時，也可一次複製。帶前綴的文字起始標籤還可精確比對 `<x:t xml:space="preserve">`，複製時保留首尾空格。前綴不一致、有其他屬性、含實體或標籤不完整時，片段解析器從原標籤開始處理。讀取 Excel 共用字串時，解析器直接辨識完整的 `<t xml:space="preserve">` 標籤，對 `&amp;` 只解碼一次。同一項目內相鄰的文字片段保持連寫，`</t></si><si><t>` 和 `</t></r></si><si><r><t>` 均產生一個換行。其他標籤屬性和實體依通用標記規則處理。標記解析器檢查註解中每個 `>` 前是否有兩個連字號。略過隱藏內容後，解析器會忽略大小寫，直接略過完整的 `</script>` 和 `</style>`，其他形式的結束標籤仍按一般規則處理。

**EN** For inline Excel runs, the reader checks for a closing `</t>` before appending a single unescaped ASCII byte directly. It still decodes entities and uses lossy UTF-8 decoding for invalid bytes. Adjacent runs share the same word boundary rules.

**简** 读取 Excel 内联文本段时，抽取器确认 `</t>` 闭合后，直接写入仅含一个未转义 ASCII 字符的值。实体仍需解码，无效的 UTF-8 字节仍按原规则替换。相邻文本段的分词边界规则不变。

**繁** 讀取 Excel 行內文字片段時，擷取器確認 `</t>` 閉合後，直接寫入僅含一個未跳脫 ASCII 字元的值。實體仍需解碼，無效的 UTF-8 位元組仍按原規則替換。相鄰文字片段的斷詞邊界規則不變。

**EN** For worksheet XML larger than 256 KiB after decompression, the reader processes 32 KiB windows. It appends complete inline cells and keeps the last possible tag prefix, including its namespace. If a cell, comment or CDATA section crosses a window boundary, the reader rolls back any text from that unfinished item and retries it with more bytes. When more than half a window must be retained, it buffers the remainder. All reads share the 32 MiB limit for that part. The regular parser handles the final bytes, including truncated input.

**简** 解压后超过 256 KiB 的工作表 XML 按 32 KiB 分窗读取。读取器写入完整内联单元格的文字，并保留末尾可能跨窗的标签及其命名空间前缀。单元格、注释或 CDATA 段跨窗时，读取器撤回该未完成项已经写入的文字，补齐数据后从该项起点重新解析。需要保留的内容超过半窗时，读取器改为缓冲余下内容。所有读取共用该部件的 32 MiB 上限，末段及截断内容由常规解析器处理。

**繁** 解壓縮後超過 256 KiB 的工作表 XML 以 32 KiB 為視窗分段讀取。讀取器寫入完整內嵌文字儲存格的內容，並保留末尾可能跨視窗的標籤及其命名空間前綴。儲存格、註解或 CDATA 區段跨視窗時，讀取器撤回該未完成項目已寫入的文字，補齊資料後從該項目的起點重新解析。需要保留的內容超過半個視窗時，讀取器改為緩衝剩餘內容。所有讀取共用該部件的 32 MiB 上限，末段及截斷內容由一般解析器處理。

**EN** Each full window starts parsing at the first possible tag, including its namespace prefix. Within a worksheet, if the first 4 KiB of a search contain more than 32 candidate `i` or `!` bytes, the reader switches to searching for `<is`, `:is` and `<!` in growing blocks. It takes the earliest match so comments and CDATA take precedence over tags inside them. Adjacent blocks overlap by two bytes to catch split markers.

**简** 每个完整窗口从首个可能相关的标签开始解析，保留命名空间前缀。在工作表中查找下一个标签时，如果搜索起点后的前 4 KiB 内有超过 32 个候选字节 `i` 或 `!`，读取器就改用逐步扩大的块查找 `<is`、`:is` 和 `<!`。读取器先处理最早的匹配项，避免把注释和 CDATA 中的标签当成单元格。相邻块重叠两个字节，以识别跨块标记。

**繁** 每個完整視窗從首個可能相關的標籤開始解析，保留命名空間前綴。在工作表中尋找下一個標籤時，如果搜尋起點後的前 4 KiB 內有超過 32 個候選位元組 `i` 或 `!`，讀取器就改用逐步擴大的區塊尋找 `<is`、`:is` 和 `<!`。讀取器先處理最早的符合項目，避免把註解和 CDATA 中的標籤當作儲存格。相鄰區塊重疊兩個位元組，以辨識跨區塊標記。

**EN** The window and block scans reuse two byte searchers. The first looks for `is` and checks whether the preceding byte is `<` or `:`. On a false match such as `This!A1`, the reader searches the rest of that block for the full markers `<is` and `:is`. The second searcher looks for `<!` before the earliest candidate, or across the whole block if there is no candidate.

**简** 窗口和分块扫描复用两个字节查找器。第一个查找 `is`，并检查前一个字节是否为 `<` 或 `:`。若命中的是 `This!A1` 等无关内容，读取器会在当前块的剩余部分查找完整的 `<is` 和 `:is`。第二个在最早的候选标记之前查找 `<!`，没有候选时则查找整个块。

**繁** 視窗和分塊掃描重複使用兩個位元組搜尋器。第一個搜尋 `is`，並檢查前一個位元組是否為 `<` 或 `:`。若找到的是 `This!A1` 等無關內容，讀取器會在目前區塊的剩餘部分搜尋完整的 `<is` 和 `:is`。第二個在最早的候選標記之前搜尋 `<!`，沒有候選時則搜尋整個區塊。

## External drives (v0.2)

`/Volumes/*` directories are added as roots when `include_external` is on,
skipping the boot volume (a symlink), Time Machine targets and mounted
installer images. At the end of a scan, rows under a `/Volumes/<name>` that is
not mounted are kept instead of deleted, and `FileRecord.offline` marks them.
The watcher also watches `/Volumes` itself (non-recursively) so a mount or eject
triggers a rescan.

### Measured (Linux sandbox, release build, 4,000 Markdown/TXT files, 30 MB, mostly Chinese)

| | |
|---|---|
| name scan | 0.13 s |
| | v0.2 trigram | v0.3 bigram |
|---|---|---|
| reading all document text (first time) | 11.2 s | 8.5 s |
| `违约金` | 5.8 ms | 7.0 ms |
| `合同` (two characters) | 71 ms | 7.8 ms |
| `北海道雪景` | 0.9 ms | 0.8 ms |
| index size | 163 MB | 98 MB |

The short-token table is limited to CJK characters and adjacent CJK pairs in
names and folders. Latin name matching continues to use the trigram and folded
name paths, so this CJK optimization does not redefine ordinary Latin
substring search.

## Integrations and iCloud (v0.7)

- **CLI as the integration surface.** Raycast and Alfred shell out to the bundled `lumen` binary (`--json`, `--alfred`) rather than talking to the app: it opens the same SQLite index read-mostly (WAL), works when the app is not running, and keeps the integrations tiny. Semantic queries spawn the helper next to the binary.
- **URL scheme** without a plugin: `CFBundleURLTypes` from `app/src-tauri/Info.plist` (merged by tauri build) and `RunEvent::Opened`. A cold-start link is parked in `PENDING_LINK` and fetched by the UI with `take_link` once it has listeners.
- **iCloud.** The iCloud Drive root is an extra root inside a skipped location; `PathFilter.root_exceptions` lets the walk and the watcher enter it and nothing else under ~/Library, and `dedup_roots` keeps it even though the home root contains it. A file is “cloud” when it is a `.name.icloud` placeholder or has `SF_DATALESS` in `st_flags`; reading either would make `fileproviderd` download it, so content, OCR and duplicate queries all filter `cloud = 0`. Once downloaded, the placeholder path disappears (or the flag clears with an mtime/size-preserving rescan row) and the file joins the reading queue because it has no `content` row yet.

## Semantic search (v0.6, beta)

- **Model**: the bundled Swift helper calls Apple's NaturalLanguage APIs through
  `lumen-ocr embed` (stdin `zh|en<TAB>text` lines, stdout one comma-separated
  vector per line). It uses the best available local backend. A missing
  contextual language asset may be requested from macOS once, so semantic
  search is on-device while its setup can involve an Apple model download.
  Apple has one model per language, so vectors are only compared within a
  model.
- **What gets embedded**: one sentence per file: the name split into words (`_ - .` and camelCase), the last two folder names, and the first 240 characters of its text when content search read it. Han characters → Chinese model, otherwise English. Queries are embedded with both models; a match through the other language's model is weighted ×0.85.
- **Storage**: `vectors(id, mtime, size, model, vec)`; `vec` is a 4-byte f32 scale + one i8 per dimension (~0.5 KB per file at 512 dims). Rows are refreshed when a file's size/mtime change and deleted with the file. Empty vectors remain visible in the failure report and are included by the next semantic pass, so a transient model failure is recoverable.
- **Search / 检索 / 檢索**
  **EN** Semantic search uses a private read-only connection with a 192 KiB SQLite page cache target. Each query reads one WAL snapshot. The process keeps one vector and metadata cache with a 32 MiB budget. Reuse requires the same connection, `data_version`, `vec_rev` and content mode. Larger indexes stream rows or fetch them by ID for filters matching at most 200 files. Both paths keep up to 200 results. The score combines 75% semantic similarity with 25% title, pinyin and folder evidence. Scores below 0.30 are dropped.
  **简** 语义检索使用独立的只读连接，SQLite 页缓存目标为 192 KiB。每次查询读取一份 WAL 快照。进程共用一份预算为 32 MiB 的向量和元数据缓存，仅在连接、`data_version`、`vec_rev` 和正文模式均未变化时复用。超出预算时逐行读取，若筛选后不超过 200 个文件则按 ID 读取。两条路径均最多保留 200 个结果。语义相似度占 75%，标题、拼音和目录匹配占 25%，丢弃低于 0.30 的结果。
  **繁** 語意搜尋使用獨立的唯讀連線，SQLite 頁面快取目標為 192 KiB。每次查詢讀取一份 WAL 快照。程序共用一份預算為 32 MiB 的向量及中繼資料快取，僅在連線、`data_version`、`vec_rev` 和內文模式均未變更時重用。超出預算時逐列讀取，若篩選後不超過 200 個檔案則依 ID 讀取。兩條路徑均最多保留 200 個結果。語意相似度佔 75%，標題、拼音及資料夾符合程度佔 25%，捨棄低於 0.30 的結果。
- **Cache loading / 缓存装载 / 快取載入**
  **EN** The loader reserves space using the span of vector IDs and the larger of the two endpoint vector sizes. A left join counts every nonempty vector and checks its width before filtering. Missing files and unknown models still count toward the total and the byte budget. Only usable files enter the ranking. Gaps and empty vectors need no second scan when the reservation fits. A wider vector or insufficient space triggers an exact size check in the same snapshot. For `semantic_latency`, set `LUMEN_SEMANTIC_HOLES=1` to empty every 71st vector except the last, and `LUMEN_SEMANTIC_RELOAD=1` to report the median of five additional cache rebuilds.
  **简** 装载时按向量 ID 跨度和两端向量中较大的字节数预留空间。左联接逐条统计非空向量，筛选前先核对宽度。文件缺失或模型未知的向量仍计入总数和字节预算，只有可用文件参与排序。预留空间足够时，ID 缺口和空向量不再触发二次扫描。遇到更宽的向量或空间不足时，在同一快照中精确统计。运行 `semantic_latency` 时，设置 `LUMEN_SEMANTIC_HOLES=1` 可将序号为 71 的倍数的向量置空，末条除外。设置 `LUMEN_SEMANTIC_RELOAD=1` 可查看额外五次重建缓存的耗时中位数。
  **繁** 載入時按向量 ID 跨度和兩端向量中較大的位元組數預留空間。左外部聯結逐筆統計非空向量，篩選前先核對寬度。檔案缺失或模型未知的向量仍計入總數和位元組預算，只有可用檔案參與排序。預留空間足夠時，ID 缺口和空向量不再觸發二次掃描。遇到更寬的向量或空間不足時，在同一快照中精確統計。執行 `semantic_latency` 時，設定 `LUMEN_SEMANTIC_HOLES=1` 可將序號為 71 的倍數的向量清空，末筆除外。設定 `LUMEN_SEMANTIC_RELOAD=1` 可查看額外五次重建快取的耗時中位數。
- **Cached vectors / 缓存向量 / 快取向量**
  **EN** Cache admission counts all original vector bytes. Consecutive identical blobs within each model share a single copy. A scan resolves those references before filtering and scores the query’s own model first. On x86-64 with AVX2, the scorer processes full batches of 16 vectors together. The portable path processes groups of eight, then pairs and a final single vector as needed. On CPUs that also support AVX-512F, the scorer transposes 16 × 16 byte tiles during computation so each lane accumulates one vector. The cache layout stays unchanged. The AVX2 fallback processes 16 vectors at a time and the portable path groups eight. Both read four bytes per vector at each step. All paths add products in dimension order, including the tail, then apply each vector’s scale. Each file retains its own title, folder and timestamp.
  **简** 判断能否缓存时计入全部原始向量字节。同一模型中连续相同的向量只存一份。扫描先解析引用再筛选，优先给查询语言对应的模型打分。支持 AVX2 的 x86-64 处理器可一次计算满批的 16 条向量。通用路径每组计算 8 条，余下的成对计算，落单时单独计算。同时支持 AVX-512F 时，计算过程中临时转置 16 × 16 字节块，每个通道累加一条向量，缓存布局不变。AVX2 回退路径每组 16 条，通用路径每个完整分组 8 条。两者每次都从每条向量读取 4 字节。所有路径均按维度顺序逐项累加乘积，处理完尾部再乘以各向量的缩放系数。每个文件仍使用自己的标题、目录和时间戳。
  **繁** 判斷能否快取時會計入全部原始向量位元組。同一模型中連續相同的向量只存一份。掃描時先解析參照再篩選，優先為查詢語言對應的模型評分。支援 AVX2 的 x86-64 處理器可一次計算滿批的 16 筆向量。通用路徑每組計算 8 筆，其餘成對計算，落單時單獨計算。同時支援 AVX-512F 時，計算過程中暫時轉置 16 × 16 位元組區塊，每個通道累加一筆向量，快取配置不變。AVX2 備援路徑每組 16 筆，通用路徑每個完整分組 8 筆。兩者每次都從每筆向量讀取 4 個位元組。所有路徑均依維度順序逐項累加乘積，處理完尾端再乘以各向量的縮放係數。每個檔案仍使用自己的標題、資料夾和時間戳記。
- **Repeated vectors / 重复向量 / 重複向量**
  **EN** With at least 1,024 cached files, the scorer skips file buffering if the combined packed vectors of both models occupy fewer bytes than 16 vectors of the current query width. It computes one dot product per surviving run and checks each file in order. Otherwise, after filtering, a batch closes at 16 vector runs or 1,024 files, whichever comes first. The fixed array holds up to 24 KiB of file references, keyword groups and lane indices on 64-bit targets. A run that spans batches reuses its dot product. The scorer checks each file in order against the current cutoff. Set `LUMEN_SEMANTIC_REPEAT=65` in `semantic_latency` to test long runs of identical vectors.
  **简** 缓存至少含 1,024 个文件时，若两个模型去重后的向量总字节数不足以容纳 16 个与当前查询等宽的向量，评分器就跳过文件暂存，对筛选后每组连续相同的向量只算一次点积，并按顺序逐个检查文件。其他情况下，筛选后每批收齐 16 组连续向量或 1,024 个文件就开始计算，以先达到的上限为准。在 64 位平台上，存放文件引用、关键词组和点积槽位的固定数组占用 24 KiB。同组文件跨批时仍复用点积结果，评分器按顺序逐个核对当前入选门槛。在 `semantic_latency` 中设置 `LUMEN_SEMANTIC_REPEAT=65` 可测试相同向量连续重复 65 次的情况。
  **繁** 快取至少含 1,024 個檔案時，若兩個模型去除重複後的向量總位元組數不足以容納 16 個與目前查詢等寬的向量，評分器就跳過檔案暫存，對篩選後每組連續相同的向量只算一次內積，並依序逐一檢查檔案。其他情況下，篩選後每批收齊 16 組連續向量或 1,024 個檔案就開始計算，以先達到的上限為準。在 64 位元平台上，存放檔案參照、關鍵字群組和內積槽位的固定陣列占用 24 KiB。同組檔案跨批次時仍重用內積結果，評分器依序逐一核對目前的入選門檻。在 `semantic_latency` 中設定 `LUMEN_SEMANTIC_REPEAT=65` 可測試相同向量連續重複 65 次的情況。
- **Text scoring for numbered files / 编号文件的文本评分 / 編號檔案的文字評分**
  **EN** Each model tracks the latest cached file in each of 32 slots so interleaved series can form groups. A file joins the previous group in its slot only if the name, search key and parent folder each have the same byte length and differ only by ASCII digit substitutions. The comparison skips identical 32-byte blocks. A mismatch starts a new group. The scan records each group's first file ID before filtering. If the folded terms, including `name:` terms, contain no ASCII digits, the group can reuse the first scored file's title rank and keyword score for this query. Each file retains its own vector score, timestamp and ID. Set `LUMEN_SEMANTIC_INTERLEAVED=1` in `semantic_latency` to alternate plain and zero-padded numbers.
  **简** 每个模型用 32 个槽分别记录最近的缓存文件，让交错出现的系列也能分组。只有文件名、检索键和父目录各自的字节长度相同，且差异仅为 ASCII 数字替换时，文件才加入同槽的上一组。比较时跳过完全相同的 32 字节块，不匹配就新建一组。扫描在筛选前记录每组首个文件的 ID。若折叠后的查询词（包括 `name:` 条件）不含 ASCII 数字，组内可在本次查询中复用首个参与评分文件的标题排名和关键词分。每个文件仍保留自己的向量分、时间戳和 ID。运行 `semantic_latency` 时设置 `LUMEN_SEMANTIC_INTERLEAVED=1`，可交替使用普通编号和前缀补零的编号。
  **繁** 每個模型用 32 個槽分別記錄最近的快取檔案，讓交錯出現的系列也能分組。只有檔名、檢索鍵和上層資料夾各自的位元組長度相同，且差異僅為 ASCII 數字替換時，檔案才加入同槽的上一組。比對時跳過完全相同的 32 位元組區塊，不符合就另開一組。掃描會在篩選前記錄每組第一個檔案的 ID。若折疊後的查詢詞（包括 `name:` 條件）不含 ASCII 數字，組內可在本次查詢中重用第一個參與評分檔案的標題排名和關鍵字分數。每個檔案仍保留自己的向量分數、時間戳記和 ID。執行 `semantic_latency` 時設定 `LUMEN_SEMANTIC_INTERLEAVED=1`，可交替使用一般編號和前面補零的編號。
- **Sibling folders / 同级目录 / 同層資料夾**
  **EN** Slot selection uses field lengths and the first and last bytes of the combined text. ASCII digits at either end count as zero. This lets folders such as `album-a` and `album-b` use separate slots. Collisions still require the full comparison above. The cache also records which models supplied nonempty vectors so a query can skip an absent model's scan. Run `semantic_latency` with `LUMEN_SEMANTIC_FILES=10000` and `LUMEN_SEMANTIC_SIBLINGS=1` to cycle through 26 folders.
  **简** 选槽时使用字段长度和拼接文本的首尾字节，首尾的 ASCII 数字按零计算。这样 `album-a` 和 `album-b` 等目录可以分占不同的槽。发生冲突时仍需按上文规则完整比较。缓存还会记录哪些模型有非空向量，查询时可跳过没有向量的模型。运行 `semantic_latency` 时设置 `LUMEN_SEMANTIC_FILES=10000` 和 `LUMEN_SEMANTIC_SIBLINGS=1`，即可让文件轮流分布在 26 个目录中。
  **繁** 選槽時使用欄位長度和串接文字的首尾位元組，首尾的 ASCII 數字以零計算。這樣 `album-a` 和 `album-b` 等資料夾可分佔不同的槽。發生衝突時仍須依上述規則完整比對。快取也會記錄哪些模型有非空向量，查詢時可略過沒有向量的模型。執行 `semantic_latency` 時設定 `LUMEN_SEMANTIC_FILES=10000` 和 `LUMEN_SEMANTIC_SIBLINGS=1`，即可讓檔案輪流分布於 26 個資料夾。
- **Cached keyword matching / 缓存关键词匹配 / 快取關鍵字比對**
  **EN** Each file stores its name, search key and parent folder in one allocation, plus a 64-bit mask of adjacent UTF-8 byte pairs. The mask covers the original and lowercase text. If every full term and every overlapping CJK pair lacks a required bit, the file gets the ordinary unmatched title rank and zero keyword evidence. Possible matches, including collisions and single-byte terms, use the full comparison. Set `LUMEN_SEMANTIC_NO_TITLE=1` in `semantic_latency` to test an unrelated query with the same mock vector.
  **简** 每个文件的名称、检索键和父目录共用一次分配，另用 64 位掩码记录原文和小写文本中的相邻 UTF-8 字节对。只有每个完整查询词和每个中日韩重叠双字片段都缺少必要的位时，才按标题未命中、关键词分为零处理。可能命中、掩码碰撞和单字节词仍走完整比较。在 `semantic_latency` 中设置 `LUMEN_SEMANTIC_NO_TITLE=1`，可用同一模拟向量测试与文件名无关的查询。
  **繁** 每個檔案的名稱、檢索鍵和上層資料夾共用一次配置，另用 64 位元遮罩記錄原文和小寫文字中的相鄰 UTF-8 位元組對。只有每個完整查詢詞和每個中日韓重疊雙字片段都缺少必要的位元時，才依標題未命中、關鍵字分數為零處理。可能命中、遮罩碰撞和單位元組詞仍做完整比對。在 `semantic_latency` 中設定 `LUMEN_SEMANTIC_NO_TITLE=1`，可用同一模擬向量測試與檔名無關的查詢。
- **Pipeline**: after a scan, content reading and semantic embedding can run together. Desktop FSEvents changes start a name/folder embedding immediately, while slow document or OCR extraction continues. A completed text write invalidates the interim vector and queues the enriched pass.
- **中文评测 / Chinese evaluation / 中文評測**: `scripts/evaluate-search-quality.mjs` contains eight fixed queries covering contracts, invoices, annual summaries, quotes, budgets, snow videos, graduation photos and meeting notes. The deterministic set records Recall@5 and MRR@5 before and after the 75/25 blend. `semantic_search_finds_by_meaning` and the hybrid Chinese title test exercise the Rust path with stand-in embedders.

## Polish and scale (v0.8)

- **Background pace** (`lumen_core::pace`): one process-wide answer to "may background work run now?" — `hold()` is `User` (Pause pressed), else `LowPower`, else `Battery` (when `pause_on_battery`), from `pmset -g batt` / `pmset -g` cached for 20 s. Content reading, OCR and embedding call `pace::wait(&cancel)` before each file (2 s polls; cancel still wins), run on `PRIO_DARWIN_BG` threads, and spawn helpers with the same priority. The desktop watcher defers text and image reads to the paced worker. The shell polls `hold()` every 10 s and emits `pace://hold` on change.
- **Index safety**: `Index::open_or_recover` reads the schema version and runs `PRAGMA quick_check` before the shell manages the index. A corrupt database or an unsupported future schema is moved, together with its WAL/SHM sidecars, to a timestamped `index.damaged-<ts>.db` backup before a clean cache is created. Direct `Index::open` refuses an unsupported future version without changing it. Supported legacy versions migrate in place. Busy, permission, read-only and disk-full errors are returned without isolation or deletion. The shell reports the recovery reason once, rescans, and exposes a diagnostics export containing only the app version, schema/index scale and bounded privacy-safe error categories. `reset()` remains the explicit Settings → Rebuild index action.
- **Index recovery / 索引恢复 / 索引復原**
  - **EN** Backup names use a timestamp in seconds. After the plain name and `-1` are taken, Lumen checks `-999`, `-2`, `-998`, and so on. Each of the 1,000 candidates needs three free names for the database, WAL and SHM. If a long suffix exceeds the filesystem limit, the search continues with shorter suffixes.
  - **简** 备份名带有秒级时间戳。无编号和 `-1` 的名字都被占用后，Lumen 依次检查 `-999`、`-2`、`-998`，从两端向中间查找。共 1,000 组候选名，每组的主库、WAL 和 SHM 文件名都必须空闲。长后缀超出文件系统限制时，继续尝试较短的后缀。
  - **繁** 備份名稱含有秒級時間戳記。無編號和 `-1` 的名稱都被占用後，Lumen 依序檢查 `-999`、`-2`、`-998`，從兩端往中間尋找。共 1,000 組候選名稱，每組的主資料庫、WAL 和 SHM 檔名都必須可用。長尾碼超出檔案系統限制時，會繼續嘗試較短的尾碼。
  - **EN** Each search replaces the original extension once and stores the path through the timestamp. It copies those bytes into a reusable buffer before appending an optional number and `.db`. The directory scan matches the same prefix and accepts only ASCII numbers 1–999 without leading zeros followed by `.db`, `.db-wal` or `.db-shm`. The `shared_wal` and `shared_shm` benchmarks add orphan sidecars after 3,000 unrelated files.
  - **简** 每次选名只替换一次原扩展名，保存截至时间戳的路径。每个候选名都把这段原始字节复制到可复用的缓冲区，再追加可选编号和 `.db`。读取目录时匹配同一前缀，只接受不带前导零的 ASCII 编号 1–999，后面须紧跟 `.db`、`.db-wal` 或 `.db-shm`。`shared_wal` 和 `shared_shm` 基准先创建 3,000 个无关文件，再添加没有对应主库的旁文件。
  - **繁** 每次選名只替換一次原副檔名，儲存截至時間戳記的路徑。每個候選名稱都將這段原始位元組複製到可重用的緩衝區，再附加選用編號與 `.db`。讀取目錄時比對同一前綴，只接受不帶前置零的 ASCII 編號 1–999，後面須緊接 `.db`、`.db-wal` 或 `.db-shm`。`shared_wal` 和 `shared_shm` 基準先建立 3,000 個無關檔案，再加入沒有對應主資料庫的附屬檔案。
  - **EN** Lumen tries the plain name and four low/high pairs before opening the directory once. If the directory reports at least 64 KiB, it tries sixteen pairs first. Each batch starts with an allowance of 32 unrelated entries. Each newly discovered occupied number restores up to 12, capped at 32. When the allowance runs out, Lumen pauses and checks another 2 candidates directly, or 32 for a large directory. Each unrelated entry beyond the first 32 in that batch adds one more check. If collisions continue, enumeration resumes where it paused. All batches together read at most 3,000 entries.
  - **简** Lumen 先试无编号名称和 4 对高低编号，再打开目录一次。若目录报告的大小至少为 64 KiB，则先试 16 对。每批起初允许读取 32 个无关条目。每发现一个新的已占用编号，最多补回 12 个，剩余额度上限为 32。额度用完后暂停读取，直接探测 2 个候选名，大目录则探测 32 个。这一批无关条目超过 32 个的部分，每多一个就多探测一次。若仍然重名，从暂停处续读。所有批次合计最多读取 3,000 项。
  - **繁** Lumen 先試無編號名稱和 4 對高低編號，再開啟目錄一次。若目錄回報的大小至少為 64 KiB，則先試 16 對。每批起初允許讀取 32 個無關項目。每發現一個新的已占用編號，最多補回 12 個，剩餘額度上限為 32。額度用完後暫停讀取，直接檢查 2 個候選名稱，大型目錄則檢查 32 個。這一批無關項目超過 32 個的部分，每多一個就多檢查一次。若仍然重名，從暫停處繼續讀取。所有批次合計最多讀取 3,000 項。
  - **EN** A database, WAL or SHM entry can rule out a number. Lumen still checks all three paths before selecting a name. If a read fails, Lumen discards all batches and checks the remaining candidates in order. The `backup_selection_latency` benchmark covers low numbers, both ends, shared directories and older files placed before or between backups.
  - **简** 主库、WAL 或 SHM 任一文件都能占用编号。选定名称前仍须检查三条路径。目录读取失败时丢弃所有批次的结果，按原顺序检查剩余候选名。`backup_selection_latency` 基准覆盖仅低编号占用、两端占用、共享目录，以及旧文件集中在备份之前或与备份交错的情况。
  - **繁** 主資料庫、WAL 或 SHM 任一檔案都能占用編號。選定名稱前仍須檢查三條路徑。目錄讀取失敗時捨棄所有批次的結果，按原順序檢查剩餘候選名稱。`backup_selection_latency` 基準涵蓋僅低編號占用、兩端占用、共用目錄，以及舊檔案集中在備份之前或與備份交錯的情況。
  - **EN** One startup connection checks the version before running `PRAGMA quick_check(1)`. The limit applies to errors. Healthy databases still get a full check, and the validated connection is reused for schema setup instead of being opened again. A connection is closed without checkpointing the WAL before isolation or recovery. Only an empty database uses `synchronous=NORMAL` for the initial switch to WAL. Version-zero databases install the schema and publish the version in one transaction. The `recovery_latency` benchmark reports two medians. The first covers detection, isolation and opening the new index. The second adds the time to insert one file per trial. Both exclude the rescan.
  - **简** 启动时用同一连接先读版本，再执行 `PRAGMA quick_check(1)`。参数只限制报错数量，健康库仍做完整检查，并复用已经验证的连接完成架构初始化，不再重复打开。索引隔离或恢复前会关闭连接且不触发 WAL 检查点。仅空库在首次切换到 WAL 时提前应用 `synchronous=NORMAL`。版本为零的库在同一事务内建表并写入版本号。`recovery_latency` 报告两个中位数。第一项包含检测、隔离和打开新索引，第二项在每次测量中加上写入首个文件记录的耗时。两项均不含重新扫描。
  - **繁** 啟動時用同一連線先讀取版本，再執行 `PRAGMA quick_check(1)`。參數只限制錯誤數量，正常資料庫仍做完整檢查，並重用已驗證的連線完成結構初始化，不再重複開啟。索引隔離或復原前會關閉連線且不觸發 WAL 檢查點。僅空資料庫在首次切換到 WAL 時提前套用 `synchronous=NORMAL`。版本為零的資料庫在同一交易內建立結構並寫入版本號。`recovery_latency` 報告兩個中位數。第一項包含偵測、隔離和開啟新索引，第二項在每次測量中加上寫入首筆檔案記錄的時間。兩項均不含重新掃描。
  - **EN** On macOS and Linux, Lumen tries an exclusive rename for each backup and rollback move. If unavailable, it rechecks the destination immediately before an ordinary rename. This fallback cannot make the check and move atomic. A competing file or dangling link at the original path stops recovery before header preparation.
  - **简** 在 macOS 和 Linux 上，Lumen 备份和回滚每个文件时优先使用排他改名。不支持时，会在常规改名前再次检查目标，检查与移动无法保证原子性。若隔离后原路径已被文件或悬空符号链接占用，恢复会在准备页头前停止。
  - **繁** 在 macOS 和 Linux 上，Lumen 備份及復原每個檔案時優先使用排他重新命名。不支援時，會在一般重新命名前再次檢查目標，檢查與移動無法保證原子性。若隔離後原路徑已被檔案或懸空符號連結占用，復原會在準備頁首前停止。
  - **EN** Lumen creates a private sibling directory and retries a name collision once with a time suffix. If the main backup required ordinary rename on macOS or Linux, Lumen tests a hard link inside that directory before syncing a header. Lumen closes the prepared database before publishing it by exclusive rename or hard link.
  - **简** Lumen 在同级创建私有目录，重名时加上时间后缀重试一次。在 macOS 或 Linux 上，若主库备份只能用常规改名，Lumen 会在同步页头前先在该目录内试建硬链接。准备好页头后，Lumen 先关闭数据库，再通过排他改名或硬链接放到目标路径。
  - **繁** Lumen 在同層建立私有目錄，同名時加上時間尾碼重試一次。在 macOS 或 Linux 上，若主資料庫備份只能用一般重新命名，Lumen 會在同步頁首前先在該目錄內試建硬連結。準備好頁首後，Lumen 先關閉資料庫，再透過排他重新命名或硬連結放到目標路徑。
  - **EN** If staging or publication is unavailable, Lumen exclusively creates the replacement file. A short-lived SQLite connection uses `locking_mode=EXCLUSIVE` to retain the read lock from `page_count` until the header write. A nonzero page count stops recovery. Only the empty header uses a memory rollback journal. The connection closes before normal WAL access with NORMAL synchronization. Version-zero databases skip migration probes only if the transaction sees an empty `sqlite_schema`, including committed WAL changes.
  - **简** 无法暂存或发布页头时，Lumen 排他创建替代文件。短连接使用 `locking_mode=EXCLUSIVE`，从读取 `page_count` 起持有读锁，直到写页头时升级。页数非零就停止恢复。只有空库页头使用内存回滚日志。短连接关闭后，正式库使用 WAL 和 NORMAL 同步。版本为零时，仅当事务读到的 `sqlite_schema` 为空才跳过迁移探测，判断包含 WAL 中已提交的变更。
  - **繁** 無法暫存或發布頁首時，Lumen 排他建立替代檔案。短連線使用 `locking_mode=EXCLUSIVE`，從讀取 `page_count` 起持有讀鎖，直到寫入頁首時升級。頁數非零就停止復原。只有空資料庫頁首使用記憶體回復日誌。短連線關閉後，正式資料庫使用 WAL 和 NORMAL 同步。版本為零時，僅當交易讀到的 `sqlite_schema` 為空才略過移轉探測，判斷包含 WAL 中已提交的變更。
- **Cold startup / 冷启动 / 冷啟動**
  - **EN** After the version check, main files of at least 260 KiB qualify for read-ahead. If opening the SQLite connection takes at least 2 ms (including the header read, excluding the version query), Lumen starts read-ahead immediately. On faster opens, macOS and Linux can use `mincore` to check complete 128 KiB blocks before sampling. A single missing page triggers read-ahead. If the snapshot fails or shows no gaps, Lumen samples 4 KiB at 256 KiB and then every MiB. This also tests sample offsets in the uncovered tail. A sample taking at least 100 µs triggers read-ahead.
  - **简** 通过版本检查后，至少 260 KiB 的主库可预读。若 SQLite 打开连接耗时达到 2 毫秒（含读取文件头，不含版本查询），Lumen 直接开始预读。打开较快时，macOS 和 Linux 可在抽读前用 `mincore` 检查完整的 128 KiB 块。只要有一页未驻留，就开始预读。若查询失败或未发现缺页，Lumen 从 256 KiB 处开始，每隔 1 MiB 抽读 4 KiB，尾部未覆盖的采样点也会检查。任一次抽读耗时达到 100 微秒就开始预读。
  - **繁** 通過版本檢查後，至少 260 KiB 的主資料庫可預讀。若 SQLite 開啟連線耗時達到 2 毫秒（含讀取檔頭，不含版本查詢），Lumen 直接開始預讀。開啟較快時，macOS 和 Linux 可在抽讀前用 `mincore` 檢查完整的 128 KiB 區塊。只要有一頁未駐留，就開始預讀。若查詢失敗或未發現缺頁，Lumen 從 256 KiB 處開始，每隔 1 MiB 抽讀 4 KiB，尾端未涵蓋的取樣點也會檢查。任一次抽讀耗時達到 100 微秒就開始預讀。
  - **EN** Sampling and sequential reads use SQLite’s existing VFS handle to preserve Unix locks. The sweep uses a 128 KiB buffer within the first 32 MiB and stops on a read error. SQLite still runs `PRAGMA quick_check(1)` including committed WAL pages. Linux cold and partially cached benchmarks verify the fixture’s page cache before each run, with up to three attempts. `cold_startup_to_search` requires zero resident pages and `startup_with_cached_header` requires only the first 128 KiB to be resident.
  - **简** 抽读与顺序预读都复用 SQLite 的 VFS 句柄，保留 Unix 文件锁。顺序预读使用 128 KiB 缓冲区，限于前 32 MiB，读取失败即停止。SQLite 仍执行 `PRAGMA quick_check(1)`，包括已提交的 WAL 页。Linux 全冷和部分缓存基准在每轮前核对测试库的页缓存，最多尝试三次。`cold_startup_to_search` 要求零页驻留，`startup_with_cached_header` 要求仅前 128 KiB 驻留。
  - **繁** 抽讀與循序預讀都沿用 SQLite 的 VFS 控制代碼，保留 Unix 檔案鎖。循序預讀使用 128 KiB 緩衝區，限於前 32 MiB，讀取失敗即停止。SQLite 仍執行 `PRAGMA quick_check(1)`，包括已提交的 WAL 頁。Linux 全冷和部分快取基準在每輪前核對測試資料庫的頁面快取，最多嘗試三次。`cold_startup_to_search` 要求零頁駐留，`startup_with_cached_header` 要求僅前 128 KiB 駐留。
- **Read-ahead hints / 预读提示 / 預讀提示**
  - **EN** For cold files on macOS and Linux, Lumen uses the built-in Unix VFS to request `MADV_WILLNEED` in chunks of up to 256 KiB. It only borrows a mapping when the handle’s mapping limit is zero. Lumen leaves 4 KiB of padding for the VFS, never dereferences the mapping and releases it before the sequential read. Unsupported or failed hints still follow the same read and integrity checks.
  - **简** 在 macOS 和 Linux 上检测到冷库后，仅当句柄的映射上限为零时，Lumen 才通过内置 Unix VFS 临时映射文件，按每块最多 256 KiB 发送 `MADV_WILLNEED` 提示。末尾为 VFS 预留 4 KiB。Lumen 不读取映射内容，在顺序读取前释放映射。提示不受支持或失败时，顺序读取和完整性检查照常执行。
  - **繁** 在 macOS 和 Linux 上偵測到冷資料庫後，僅當控制代碼的映射上限為零時，Lumen 才透過內建 Unix VFS 暫時映射檔案，每次送出最多 256 KiB 的 `MADV_WILLNEED` 提示。結尾為 VFS 預留 4 KiB。Lumen 不讀取映射內容，並在循序讀取前釋放映射。提示不受支援或失敗時，循序讀取與完整性檢查照常執行。
  - **EN** Files of at least 4 MiB qualify for a second snapshot. Smaller files qualify only if the first snapshot finds gaps and at least two fully cached 128 KiB blocks, which need not be adjacent. For eligible files, Lumen omits cached halves from complete 256 KiB hints, keeps cold pairs together and leaves short tails intact. After successful hints and SQLite cache setup, Lumen takes a fresh snapshot. The sweep skips fully resident blocks. In each partially resident block it reads once from the first missing page through the last, including any cached pages between them. It reads the entire uncovered tail. Other files and failed hints or refreshes keep the full sweep. SQLite validation and WAL handling stay unchanged. On Linux, `startup_with_cached_prefix` warms just the first 256 KiB, `startup_with_cached_windows` the first 512 KiB of each MiB and `startup_with_cached_halves` the first 128 KiB of each 256 KiB window. `startup_with_split_blocks` warms the first 256 KiB and then the first 64 KiB of each subsequent 128 KiB block.
  - **简** 主库至少为 4 MiB 时可再次查询驻留状态。更小的库仅在首次快照发现缺页且至少两个完整的 128 KiB 块已缓存时才可复查，两个块无需相邻。满足条件时，Lumen 在完整的 256 KiB 提示范围内跳过已缓存的半块，两个冷块仍共用一条提示，短尾保持原样。提示成功并设置 SQLite 缓存后，Lumen 重新获取快照。顺读时跳过已全部驻留的块。若块内只有部分页驻留，则从第一个缺页一次读到最后一个缺页，包含中间已缓存的页。快照未覆盖的尾部仍完整读取。未达条件、提示失败或复查失败时仍完整顺读。SQLite 校验和 WAL 处理不变。Linux 基准 `startup_with_cached_prefix` 仅预热开头 256 KiB，`startup_with_cached_windows` 预热每 MiB 的前 512 KiB，`startup_with_cached_halves` 预热每 256 KiB 的前 128 KiB。`startup_with_split_blocks` 预热开头 256 KiB 和此后每个 128 KiB 块的前 64 KiB。
  - **繁** 主資料庫至少為 4 MiB 時可再次查詢駐留狀態。較小的資料庫僅在首次快照發現缺頁且至少兩個完整的 128 KiB 區塊已快取時才可複查，兩個區塊無需相鄰。符合條件時，Lumen 在完整的 256 KiB 提示範圍內略過已快取的半個區塊，兩個冷區塊仍共用一條提示，短尾維持原樣。提示成功並設定 SQLite 快取後，Lumen 重新取得快照。循序讀取時略過已全部駐留的區塊。若區塊內只有部分頁面駐留，則從第一個缺頁一次讀到最後一個缺頁，包含中間已快取的頁面。快照未涵蓋的尾端仍完整讀取。未達條件、提示失敗或複查失敗時仍完整循序讀取。SQLite 驗證及 WAL 處理不變。Linux 基準 `startup_with_cached_prefix` 僅預熱開頭 256 KiB，`startup_with_cached_windows` 預熱每 MiB 的前 512 KiB，`startup_with_cached_halves` 預熱每 256 KiB 的前 128 KiB。`startup_with_split_blocks` 預熱開頭 256 KiB 和此後每個 128 KiB 區塊的前 64 KiB。
- **Keyword ranking**
  - **EN** Exact titles and stems still win. For ties on the weakest term and the sum of term ranks, prefer more query terms bounded by the ends of the name, whitespace, dots, dashes, underscores or brackets. Open history follows this comparison. A single FTS source yields unique IDs directly. With multiple fully indexed words, SQLite merges ordered row IDs across words and looks up each matching file once. A word can still match different fields or the body.
  - **简** 完整文件名或去掉扩展名后完全匹配仍优先。最弱词的匹配等级与各词等级总和均相同时，优先显示完整词更多的文件，再比较打开记录。文件名首尾、空白、点、短横线、下划线和括号均可分隔词。单个全文索引来源直接给出唯一 ID。多词均有索引时，SQLite 按行号有序求交，每个命中文件只查一次。各词仍可分别匹配不同字段或正文。
  - **繁** 完整檔名或去掉副檔名後完全符合仍優先。最弱詞的比對等級與各詞等級總和均相同時，優先顯示完整詞較多的檔案，再比較開啟紀錄。檔名首尾、空白、點、短橫線、底線和括號均可分隔詞。單一全文索引來源直接提供唯一 ID。多詞均有索引時，SQLite 依資料列編號循序取交集，每個符合的檔案只查一次。各詞仍可分別符合不同欄位或內文。
- **Opens**: `opens(id, count, last)` is written by `open_path`/`reveal` (`record_open`); relevance ranks within a tier by opens in the last 30 days, then recency, then mtime. Deleted with its file by trigger.
- **Ranked search pages / 排名分页 / 排名分頁**
  - **EN** On a miss, one pass counts all matching kinds before applying the kind filter. Cacheable rankings with an end position of at most 8,192 use batched selection, except for name sorting. Each batch holds at most twice that position in candidates. Larger positions, name sorting and cache bypass use a heap. File IDs break ties. With up to 80 rows per page, a ranking can cover 32 pages starting at the requested offset, including the current page, while the LRU retains 16 recent result pages. For an initial relevance request of up to 8 rows, the quick panel loads only the requested records. It sorts up to 80 IDs first and reserves up to 32 KiB for IDs and remaining keys. If every remaining row has the same title rank, open count and last open time, Lumen can pack the descending modification time and ascending file ID into one 8-byte key. Both values must fit in unsigned 32 bits. Including the sorted IDs, this uses 20,480 bytes for 2,560 results. Otherwise, when the remaining rows have no open boost, Lumen can use 12-byte keys. File IDs and modification times must fit in 32 bits, the sum of title match tiers in 16 bits and the number of whole component matches in 8 bits, all unsigned. The ranking can then cover 2,560 results (32 pages) in 30,400 bytes. If the wide keys would require sorting more than 640 IDs, Lumen sorts the first 640 and checks the entire remainder for 8-byte keys, then 12-byte keys. With 12-byte keys the full window including the sorted IDs uses 28,160 bytes. If neither format fits, Lumen continues sorting from that boundary to fit the wide keys. A full window of 2,080 sorted IDs and 480 pending 32-byte keys uses 32,000 bytes and covers the same 32 pages. Scrolling past the sorted portion doubles it, up to the end of the window. A jump can extend it farther in one step. Lumen replaces each newly sorted key with its ID. Lumen finishes sorting early if records need more space or a wide key requires more than 16 unsigned bits for a title or open count. In the latter case it uses the original full-width keys. A page outside the window requires a fresh ranking. A page shares its 64 KiB budget with the ranking. Lumen shortens the ID window to fit alongside the rows. When the rows alone exceed the budget, it can retain the ranking and counts alone. Reusing an ID window requires the same query, sort, filters and content mode, full coverage, a current revision and a valid open-history window. A complete ranking of up to 1,024 matches also supports narrower ranges and kind filters. For an unchanged query, a complete ranking supplies counts directly. Narrower filters require a recount. In both cases, Lumen looks for the longest consecutive run starting at the requested offset among pages with the same key and open-history window. When filtering, it can also reuse records at their original positions in the complete ranking. Lumen rechecks drive availability for those records and reads records and snippets only for the remaining IDs. A derived page counts as a page miss. Size and date predicates use unary `+` so SQLite can start with the text matches. Queries without words use indexed ordering except for Unicode name sorting.
  - **简** 未命中缓存时，单次扫描先统计所有命中类型，再应用类型筛选。排名范围的结束位置不超过 8,192 时，可缓存的查询除名称排序外都分批筛选候选项，每批最多保留结束位置两倍的候选项。更深的分页、名称排序或绕过缓存时使用堆。同分按文件 ID 排序。每页不超过 80 条时，从请求偏移起最多保留 32 页 ID，含当前页，同时保留最近 16 个结果页。快捷面板首次按相关性请求不超过 8 条时，只加载请求的记录，先排好最多 80 个 ID。已排序的 ID 和剩余排序键合计不超过 32 KiB。若剩余记录的标题排名、打开加权次数和上次打开时间都相同，且修改时间和文件 ID 均能用 32 位无符号整数表示，Lumen 会将两者按修改时间降序、ID 升序合为一个 8 字节键。连同已排序的 ID，2,560 条排名共占 20,480 字节。若不满足上述条件，但剩余记录的打开加权次数和时间均为零，且 ID 和修改时间、标题匹配等级之和、完整词段命中数分别能用 32、16、8 位无符号整数表示，每个键只占 12 字节。这时 30,400 字节可保留 2,560 条排名（32 页）。如果使用宽键需要预排超过 640 个 ID，Lumen 会先排好前 640 个，再检查所有剩余键能否用 8 字节表示，若不行则尝试 12 字节。使用 12 字节键时，满窗口连同已排序的 ID 共占 28,160 字节。两种格式都不适用时，从该边界继续排序，直到能存下剩余宽键。满窗口的 2,080 个已排序 ID 和 480 个待排序的 32 字节键共占 32,000 字节，同样覆盖 32 页。滚动超出已排序部分时，已排序条数翻倍，最多排到窗口末尾。跳页时可以一次排到更远的位置。新排好的部分只保留 ID。记录需要更多空间时会提前排序。若宽键中的标题匹配计数或打开次数超出 16 位无符号整数范围，则立即用原始排序键完成排序。超出保留范围的页面需要重新排名。ID 与页面共用 64 KiB 预算。优先保存整页记录，按剩余空间缩短 ID 列表。记录本身超出预算时，可只保留排名和计数。只有查询、排序、筛选和正文模式相同，范围完全覆盖，索引版本和打开加权期限仍有效时，才复用这段排名。最多包含 1,024 条命中的完整排名还支持收窄范围和按类型筛选。查询条件不变时可直接沿用完整排名的计数，收窄筛选范围时则重新统计。两种情况下，Lumen 都会在查询键和打开记录有效期相同的缓存页中，找出从请求偏移量开始的最长连续记录。筛选时还可按完整排名中的原始位置复用记录。Lumen 重新检查这些记录所在的磁盘是否在线，只为剩余 ID 读取记录和片段。这样生成的页面仍计为整页未命中。大小和日期条件使用一元 `+`，让 SQLite 优先从文本命中开始查询。无关键词时，除 Unicode 名称排序外均使用索引排序。
  - **繁** 未命中快取時，單次掃描先統計所有符合的類型，再套用類型篩選。排名範圍的結束位置不超過 8,192 時，可快取的查詢除名稱排序外都分批篩選候選項，每批最多保留結束位置兩倍的候選項。更深的分頁、名稱排序或略過快取時使用堆積。同分依檔案 ID 排序。每頁不超過 80 筆時，從請求位移起最多保留 32 頁 ID，含目前頁面，同時保留最近 16 個結果頁。快速面板首次依相關性要求不超過 8 筆時，只載入要求的記錄，先排好最多 80 個 ID。已排序的 ID 和剩餘排序鍵合計不超過 32 KiB。若剩餘記錄的標題排名、開啟加權次數和上次開啟時間都相同，且修改時間和檔案 ID 均能用 32 位元無號整數表示，Lumen 會將兩者依修改時間遞減、ID 遞增的順序合為一個 8 位元組的鍵。連同已排序的 ID，2,560 筆排名共佔 20,480 位元組。若不符合上述條件，但剩餘記錄的開啟加權次數和時間均為零，且 ID 和修改時間、標題符合等級總和、完整詞段命中數分別能用 32、16、8 位元無號整數表示，每個鍵只佔 12 位元組。這時 30,400 位元組可保留 2,560 筆排名（32 頁）。如果使用寬鍵需要預排超過 640 個 ID，Lumen 會先排好前 640 個，再檢查所有剩餘的鍵能否用 8 位元組表示，若不行則嘗試 12 位元組。使用 12 位元組的鍵時，完整視窗連同已排序的 ID 共佔 28,160 位元組。兩種格式都不適用時，從該邊界繼續排序，直到能存下剩餘的寬鍵。完整視窗的 2,080 個已排序 ID 和 480 個待排序的 32 位元組鍵共佔 32,000 位元組，同樣涵蓋 32 頁。捲動超出已排序部分時，已排序筆數加倍，最多排到視窗末尾。跳頁時可以一次排到更遠的位置。新排好的部分只保留 ID。記錄需要更多空間時會提前排序。若寬鍵中的標題比對計數或開啟次數超出 16 位元無號整數範圍，則立即使用原始排序鍵完成排序。超出保留範圍的頁面需要重新排名。ID 與頁面共用 64 KiB 預算。優先保留整頁記錄，依剩餘空間縮短 ID 清單。記錄本身超出預算時，可只保留排名與計數。只有查詢、排序、篩選和內文模式相同，範圍完整涵蓋，索引版本和開啟加權期限仍有效時，才沿用這段排名。最多包含 1,024 筆結果的完整排名也支援縮小範圍與依類型篩選。查詢條件不變時可直接沿用完整排名的計數，縮小篩選範圍時則重新統計。兩種情況下，Lumen 都會在查詢鍵和開啟記錄有效期相同的快取頁中，找出從請求位移量開始的最長連續記錄。篩選時還可依完整排名中的原始位置重用記錄。Lumen 重新檢查這些記錄所在的磁碟是否在線，僅為剩餘 ID 讀取記錄與片段。這樣產生的頁面仍計為整頁未命中。大小和日期條件使用一元 `+`，讓 SQLite 優先從文字比對結果開始查詢。無關鍵字時，除 Unicode 名稱排序外均使用索引排序。
- **Open history in ranked searches / 排名时的打开记录 / 排名時的開啟記錄**
  - **EN** For cacheable relevance searches, Lumen checks the first and seventeenth IDs in `opens` within the search snapshot. An empty history needs no join. With fewer than 17 records or a mean gap of at least eight IDs, a seek reads at most two records and identifies a range with no opens. Only IDs inside that range skip the next lookup. Only a matching open can affect rank or cache expiry. Denser samples and cache bypass keep the left join for nonempty histories.
  - **简** 对可缓存的相关度查询，Lumen 在同一搜索快照中检查 `opens` 的第 1 和第 17 个 ID。没有打开记录时无需联表。记录不足 17 条或 ID 平均间距至少为 8 时，每次定位最多读取两条记录，找出没有打开记录的区间。只有区间内的 ID 可以跳过查询。只有当前文件的打开记录能影响排名或缓存到期时间。样本更密集或绕过缓存时，非空历史仍使用左连接。
  - **繁** 對可快取的相關性查詢，Lumen 在同一搜尋快照中檢查 `opens` 的第 1 和第 17 個 ID。沒有開啟記錄時無須聯結資料表。記錄不足 17 筆或 ID 平均間距至少為 8 時，每次定位最多讀取兩筆記錄，找出沒有開啟記錄的區間。只有區間內的 ID 可以略過查詢。只有目前檔案的開啟記錄能影響名次或快取到期時間。樣本更密集或略過快取時，非空歷史仍使用左外部聯結。
- **Single-term ranking / 单词排名 / 單詞排名**
  - **EN** When a cacheable query searches document text and has just one free term with a single trigram source, Lumen checks for a body match in the same read transaction. With no body match, it streams unique file IDs directly from the file index. A body hit keeps the usual `IN` query to deduplicate IDs. Cache bypass skips the check. Snippet selection skips folding a filename when its prefix already matches the only folded ASCII term, ignoring ASCII case.
  - **简** 可缓存的查询开启正文搜索、只有一个自由搜索词且仅对应一个三元组索引来源时，Lumen 在同一读事务中检查正文是否命中。正文未命中时，直接从文件索引逐个读取唯一的文件 ID。正文命中时，继续用原有的 `IN` 查询去重。绕过缓存时不做这项检查。判断是否需要正文片段时，如果唯一的搜索词折叠后为 ASCII，且忽略 ASCII 大小写后与文件名前缀匹配，就省去整个文件名的折叠。
  - **繁** 可快取的查詢開啟內文搜尋、只有一個自由搜尋詞且僅對應一個三元組索引來源時，Lumen 在同一讀取交易中檢查內文是否符合。內文未命中時，直接從檔案索引逐一讀取唯一的檔案 ID。內文命中時，繼續用原有的 `IN` 查詢去除重複項目。略過快取時不做這項檢查。判斷是否需要內文片段時，如果唯一的搜尋詞折疊後為 ASCII，且忽略 ASCII 大小寫後與檔名前綴相符，就省去整個檔名的折疊。
- **Tied relevance scores / 相关度同分排序 / 關聯度同分排序**
  - **EN** After at least 32 full pages, `tied_batch` checks whether a batch window of more than 80 rows fits within one group with the same title rank, open count and last open time. Before the first partition, two adjacent candidates at the offset must agree to justify this check. Lumen counts every row ahead of or behind the proposed group. If either count exceeds the available space, Lumen partitions the original candidates as usual. Otherwise it selects and sorts the slice by modification time descending, then ID ascending. If every time and ID in the group fits in an unsigned 32-bit integer, Lumen combines each pair into the same 64-bit key used by `tied_ids`. A single negative or larger value keeps the entire group at full signed 64-bit precision.
  - **简** 跳过至少 32 个整页后，如果分批筛选的窗口超过 80 条，`tied_batch` 会选取一组标题排名、打开次数和最近打开时间相同的候选。若尚未分区，先要求偏移处相邻两条候选同组。随后逐条统计排在该组之前和之后的条数。若任一侧条数超出窗口外的空间，仍按原候选项分区。否则按修改时间降序、ID 升序筛选并排序。若组内所有修改时间和 ID 都能用 32 位无符号整数表示，就将每对值合成与 `tied_ids` 相同的 64 位排序键。只要有一个值为负或过大，整组就保留两个有符号 64 位整数进行比较。
  - **繁** 跳過至少 32 個整頁後，如果分批篩選的視窗超過 80 筆，`tied_batch` 會選取一組標題排名、開啟次數和最近開啟時間相同的候選。若尚未分割，先要求偏移處相鄰兩筆候選同組。接著逐筆統計排在該組之前和之後的筆數。若任一側筆數超出視窗外的空間，仍按原候選項分割。否則按修改時間降冪、ID 升冪篩選並排序。若組內所有修改時間和 ID 都能用 32 位元無號整數表示，就將每對值合成與 `tied_ids` 相同的 64 位元排序鍵。只要有一個值為負或過大，整組就保留兩個有號 64 位元整數進行比較。
  - **EN** After partitioning, `tied_ids` can sort a reusable window of more than 80 results by a single 64-bit key per file. All rows must share the full title rank, open count and last open time used for ranking. The high 32 bits hold the inverted modification time and the low 32 bits hold the file ID. Unsigned order gives newest first, then lowest ID. If either value falls outside the unsigned 32-bit range or any rank differs, Lumen sorts the original candidates. The cache retains only the ordered IDs for this window.
  - **简** 分区后，若可复用的窗口超过 80 条，且所有结果的完整标题排名、参与排名的打开次数及最近打开时间都相同，`tied_ids` 可用每个文件一个 64 位整数排序。高 32 位存放按位取反的修改时间，低 32 位存放文件 ID。按无符号数升序排列时，新文件在前，时间相同则 ID 小的在前。任一数值超出无符号 32 位范围或排名条件不同，就按原始候选项排序。此窗口只缓存排好序的 ID。
  - **繁** 分割後，若可重用的視窗超過 80 筆，且所有結果的完整標題排名、參與排名的開啟次數及最近開啟時間都相同，`tied_ids` 可用每個檔案一個 64 位元整數排序。高 32 位元存放逐位反轉的修改時間，低 32 位元存放檔案 ID。按無號整數遞增排列時，新檔案在前，時間相同則 ID 小的在前。任一數值超出無號 32 位元範圍或排名條件不同，就按原始候選項排序。此視窗只快取排好序的 ID。
- **Loading ranked records / 按排名读取记录 / 按排名讀取記錄**
  - **EN** `append_records` supplies the requested IDs in rank order through a `VALUES` table and looks up each file by primary key. SQLite does not guarantee row order, so Lumen checks the returned IDs. If any row is missing, unreadable or out of order, Lumen rebuilds only the newly loaded part in rank order, preserving the cached prefix. For cacheable rankings with up to 80 rows per page, the deep ID window starts at an offset of 32 full pages (2,560 rows at 80 per page). The window starts at 8 pages including the current page. Batched selection extends it to as many as 32 whole pages without exceeding position 8,192. Heap selection keeps 8 pages. Each reuse promotes the page holding the ranking in the 16-page LRU. For snippet checks, `add_snippets` folds the query terms once per batch and uses the original terms to extract excerpts.
  - **简** `append_records` 用 `VALUES` 表按排名顺序传入所需 ID，按主键查找文件。SQLite 不保证行序，因此 Lumen 会核对返回的 ID。若有缺行、记录无法解码或顺序不符，Lumen 只按排名重排新读出的记录，保留已缓存的前缀。对于每页不超过 80 条的可缓存排名，偏移达到 32 个整页（每页 80 条时为 2,560 条）即启用深页 ID 窗口。基础窗口含当前页共 8 页。分批筛选时，在结束位置不超过 8,192 的前提下，按整页扩展到最多 32 页。使用堆时仍保留 8 页。每次复用排名时，保存该排名的页面都会移到 16 页 LRU 队首。判断是否需要正文片段时，`add_snippets` 每批只对查询词做一次折叠，提取片段时仍使用原词。
  - **繁** `append_records` 用 `VALUES` 表按排名順序傳入所需 ID，依主鍵查找檔案。SQLite 不保證資料列順序，因此 Lumen 會核對傳回的 ID。若有資料列缺漏、記錄無法解碼或順序不符，Lumen 只按排名重排新讀出的記錄，保留已快取的前綴。對於每頁不超過 80 筆的可快取排名，偏移達到 32 個整頁（每頁 80 筆時為 2,560 筆）即啟用深頁 ID 視窗。基本視窗含目前頁面共 8 頁。分批篩選時，在結束位置不超過 8,192 的前提下，按整頁擴充至最多 32 頁。使用堆積時仍保留 8 頁。每次沿用排名時，保存該排名的頁面都會移到 16 頁 LRU 佇列前端。判斷是否需要內文片段時，`add_snippets` 每批只對查詢詞做一次折疊，擷取片段時仍使用原詞。
- **Reusing a search page / 复用搜索页 / 重用搜尋頁**
  - **EN** A scroll page without its own ranking can share immutable records with an overlapping page that has the same query key and open-history window. The first overlap stores records in `Arc`s. Later pages can reuse those references when the IDs match in order. Each page counts the full records, pointers and reference counts against its 64 KiB limit. Pages that cannot fit the extra cost keep the original layout. Callers receive independent copies.
  - **简** 没有独立排名的滚动页可以与查询键和打开历史时间窗相同的重叠页共享只读记录。首次重叠时用 `Arc` 保存记录，后续页在 ID 顺序一致时复用引用。每页的 64 KiB 限额计入完整记录、指针和引用计数。空间不足时沿用原有存储方式。调用方收到独立副本。
  - **繁** 沒有獨立排名的捲動頁可以與查詢鍵和開啟歷程時間窗相同的重疊頁共用唯讀記錄。首次重疊時用 `Arc` 儲存記錄，後續頁在 ID 順序一致時重用參照。每頁的 64 KiB 限額計入完整記錄、指標和參照計數。空間不足時沿用原有儲存方式。呼叫端收到獨立副本。
  - **EN** When a filter narrows again, the complete ranking still determines the order, total and counts by type. If the new first page has no cached prefix for its exact query, Lumen can extend the prefix from the original page with matching records from the most recently used page. That page must start at zero, cover the new query and share the same index revision and ranking validity window. Lumen checks file IDs in order and loads the remaining records and snippets from SQLite at the first gap.
  - **简** 再次收窄筛选范围时，仍由完整排名决定顺序、总数和各类型数量。如果新查询的首页没有可直接复用的连续记录，Lumen 可在原首页能提供的记录之后，接着复用最近使用页面中的匹配记录。该页必须从第零项开始，覆盖新查询，且索引版本和排名有效时间段均相同。Lumen 按顺序核对文件 ID，从第一个缺口起向 SQLite 补读剩余记录和正文片段。
  - **繁** 再次縮小篩選範圍時，仍由完整排名決定順序、總數與各類型數量。如果新查詢的首頁沒有可直接重用的連續記錄，Lumen 可在原首頁能提供的記錄之後，接著重用最近使用頁面中的相符記錄。該頁必須從第零項開始，涵蓋新查詢，且索引版本與排名有效時段均相同。Lumen 依序核對檔案 ID，從第一個缺口起向 SQLite 補讀剩餘記錄與內文片段。
  - **EN** On a page hit or a reused ranking, `page_offline` checks each distinct volume under `/Volumes` once. Cached records and newly loaded rows share the result only within that request. A drive can disconnect without changing the index revision. When narrowing a complete ranking, `Page::refine` counts known file types in a fixed array before applying type filters. Unknown types still contribute to the unfiltered total.
  - **简** 命中结果页或复用排名时，`page_offline` 对 `/Volumes` 下的每个卷只检查一次。缓存记录与新读取的记录只在本次请求中共用检查结果，因为磁盘断开时索引版本可能不变。收窄完整排名时，`Page::refine` 在应用类型筛选前，用定长数组统计已知文件类型。未按类型筛选时，未知类型仍计入总数。
  - **繁** 命中結果頁或重用排名時，`page_offline` 對 `/Volumes` 下的每個卷宗只檢查一次。快取記錄與新讀取的記錄只在本次請求中共用檢查結果，因為磁碟中斷連線時索引版本可能不變。縮小完整排名的範圍時，`Page::refine` 在套用類型篩選前，以固定長度的陣列統計已知檔案類型。未依類型篩選時，未知類型仍計入總數。
- **Custom collections and saved searches / 自定义合集与保存搜索 / 自訂合集與儲存搜尋**
  - **EN** The grid requests custom card counts and latest modification times in one transaction. Each rule uses the keyword search filters, skipping ranking, snippets and file records. In batches of up to 32 cards, uncached rules with the same text, name and folder terms and content mode share a scan. SQLite filters each aggregate separately. If the combined query fails, the rules run individually. Up to 64 summaries share the search revision and have their own eviction queue. Opening a card still runs its saved sort. The initial snapshot supplies both preset lists. Writes update the affected list locally and notify other windows to reload that list. Single saved-search edits reuse unchanged rows. Bulk changes and empty states rebuild the list.
  - **简** 自定义合集在同一事务中按关键词搜索条件汇总文件数和最近修改时间，跳过排名、片段和文件记录加载。每批最多 32 张卡片。缓存未命中时，搜索词、名称词、文件夹词和正文模式相同的规则共用一次扫描。SQLite 分别筛选每项统计，合并查询失败时逐条重试。最多缓存 64 项统计，与搜索页共用版本判断，独立淘汰。打开合集仍按保存的顺序排序。启动快照提供两类列表。写入后本窗口直接更新对应列表，其他窗口收到通知后仅重读该列表。单条保存搜索变更复用未变化的行，批量变更和空列表切换时重建列表。
  - **繁** 自訂合集在同一交易中依關鍵字搜尋條件彙總檔案數和最近修改時間，略過排名、片段和檔案記錄載入。每批最多 32 張卡片。快取未命中時，搜尋詞、名稱詞、資料夾詞和內文模式相同的規則共用一次掃描。SQLite 分別篩選每項統計，合併查詢失敗時逐條重試。最多快取 64 筆統計，與搜尋頁共用版本判斷，分開淘汰。開啟合集時仍依儲存的順序排序。啟動快照提供兩種清單。寫入後本視窗直接更新對應清單，其他視窗收到通知後只重讀該清單。單筆儲存搜尋變更沿用未變動的列，批次變更和空清單切換時重建清單。
- **Post-scan summaries / 扫描后统计 / 掃描後統計**
  - **EN** Startup snapshots and diagnostic exports share a private read-only connection with a 16 KiB SQLite page cache target. For pages smaller than 4 KiB the target stays at 64 KiB to reduce eviction of search pages in a shared pool. Each count scans one tree at a time. SQLite can exceed the target to keep active pages in memory. After a scan commits or rolls back, `SQLITE_FCNTL_RESET_CACHE` clears the reader’s main database pages. This avoids asking `shrink_memory` to reclaim pages from other connections in a shared page pool. Cache hits skip the reset.
  - **简** 启动快照和诊断导出共用一个只读连接，其独立的 SQLite 页缓存目标为 16 KiB。页大小不足 4 KiB 时沿用 64 KiB 目标，减少共享页池中搜索页被淘汰的情况。每项统计一次只扫描一棵树。SQLite 可以超出该目标以保留正在使用的页。扫描事务提交或回滚后，`SQLITE_FCNTL_RESET_CACHE` 清理该连接的主库缓存页，避免调用可能回收共享页池中其他连接缓存页的 `shrink_memory`。缓存命中时跳过清理。
  - **繁** 啟動快照和診斷匯出共用一個唯讀連線，其獨立的 SQLite 頁面快取目標為 16 KiB。頁面大小小於 4 KiB 時沿用 64 KiB 目標，減少共用頁面集區中搜尋頁面遭淘汰的情況。每項統計一次只掃描一棵樹。SQLite 可以超出該目標以保留使用中的頁面。掃描交易提交或回復後，`SQLITE_FCNTL_RESET_CACHE` 清理該連線的主資料庫快取頁面，避免呼叫可能回收共用頁面集區中其他連線快取頁面的 `shrink_memory`。快取命中時略過清理。
  - **EN** Each private reader for snapshots, summaries, semantic search or bulk reads requests a 12,000-byte SQLite lookaside buffer (1,200 × 10) before setting `cache_size`, which can load the schema. Bulk readers keep a 256 KiB page cache target for integrity checks and for reading OCR preferences when the main connection is busy. SQLite can use the heap when the buffer fills. The main connection and writers keep the default lookaside settings.
  - **简** 设置 `cache_size` 可能触发数据库结构加载，因此快照、汇总、语义检索和批量读取的私有只读连接会在此之前各申请 12,000 字节（1,200 × 10）的 SQLite 小对象缓冲区（lookaside）。批量读取连接用于完整性检查和主连接忙时的 OCR 设置回读，页缓存目标仍为 256 KiB。缓冲区满时，SQLite 可从堆分配。主连接和写入连接沿用默认的缓冲区设置。
  - **繁** 設定 `cache_size` 可能觸發資料庫結構載入，因此快照、彙總、語意搜尋和批次讀取的私有唯讀連線會在此之前各申請 12,000 位元組（1,200 × 10）的 SQLite 小物件緩衝區（lookaside）。批次讀取連線用於完整性檢查和主連線忙碌時的 OCR 設定讀取，頁面快取目標仍為 256 KiB。緩衝區滿時，SQLite 可從堆積配置記憶體。主連線和寫入連線沿用預設的緩衝區設定。
  - **EN** Counts are reusable while `data_version` and the content search setting match. A reset can advance the version. The reader uses `SQLITE_FCNTL_DATA_VERSION` to record its counter without starting another read, so a concurrent WAL commit invalidates the counts on the next request.
  - **简** 仅当 `data_version` 和正文搜索设置均未变化时复用统计。清理缓存可能使版本号递增。只读连接通过 `SQLITE_FCNTL_DATA_VERSION` 直接读取计数器，无需开启新的读取事务。若此时有其他连接提交 WAL 写入，下一次请求会使旧统计失效。
  - **繁** 僅當 `data_version` 和內文搜尋設定均未變更時沿用統計。清理快取可能使版本號遞增。唯讀連線透過 `SQLITE_FCNTL_DATA_VERSION` 直接讀取計數器，無須開啟新的讀取交易。若此時有其他連線提交 WAL 寫入，下一次請求會使舊統計失效。
  - **EN** If diagnostics run first, the next startup request reads only the missing vector count. A failed count remains eligible for retry. Each export measures the database, WAL and shared memory files again because a checkpoint can resize them.
  - **简** 若先导出诊断信息，下一次启动请求只补读向量数，计数失败后仍可重试。检查点可能改变文件大小，因此每次导出都重新统计数据库、WAL 和共享内存文件。
  - **繁** 若先匯出診斷資訊，下一次啟動請求只補讀向量數，計數失敗後仍可重試。檢查點可能改變檔案大小，因此每次匯出都重新統計資料庫、WAL 和共享記憶體檔案。
  - **EN** The overview, smart collections and timeline share a lazy read-only connection with a 128 KiB SQLite page cache target. The overview temporarily raises the target to 256 KiB while counting files by folder because entries from one folder can span many table pages. After that pass it restores the smaller target and asks SQLite to release unused memory on this connection. Each summary reads its `data_version` and data in one WAL snapshot. After a cache miss, the reader asks SQLite to release idle pages once the transaction commits or rolls back. This keeps the connection and cached results available. Cache hits skip the request. The overview walks the parent index once for folder and kind totals, retaining the top eight folders in path order for ties.
  - **简** 概览、智能合集和时间线共用按需打开的只读连接，SQLite 页缓存目标为 128 KiB。同一目录的文件记录可能分散在多个数据页，概览按目录统计时会临时将目标调至 256 KiB。统计结束后恢复较小的目标，并请求 SQLite 释放此连接的闲置内存。每项统计在同一份 WAL 快照中读取 `data_version` 和数据。缓存未命中时，事务提交或回滚后，统计连接会请求 SQLite 释放闲置页，保留连接和已缓存的结果。命中缓存时跳过该请求。概览按父目录索引一次汇总文件夹和分类，保留前八个文件夹，同数按路径排序。
  - **繁** 概覽、智慧型合集與時間軸共用按需開啟的唯讀連線，SQLite 頁面快取目標為 128 KiB。同一資料夾的檔案記錄可能分散在多個資料頁，概覽按資料夾統計時會暫時將目標調至 256 KiB。統計結束後恢復較小的目標，並請 SQLite 釋放此連線的閒置記憶體。每項統計在同一份 WAL 快照中讀取 `data_version` 和資料。快取未命中時，交易提交或回復後，統計連線會請求 SQLite 釋放閒置頁面，保留連線與已快取的結果。命中快取時略過該請求。概覽依父資料夾索引一次彙總資料夾與分類，保留前八個資料夾，同數依路徑排序。
  - **EN** To plan a refresh, Lumen reads the library size and probes the kind index only for types used by the rules. The cutoff is 10% of all files rounded down, or the pending queue size if the name indexes are usable and the queue is larger. For each type, a row beyond the cutoff is enough. Otherwise SQLite counts that type exactly. Rules share these counts within the snapshot and stop adding types once the sum exceeds the cutoff. These estimates never limit the final results. Use `LUMEN_COLLECTION_CASE=audio` to benchmark a library with no eligible types.
  - **简** 刷新统计前，Lumen 先读取全库文件数，只对规则涉及的类型查询类型索引。门槛为全库文件数的 10% 向下取整。若文件名索引可用且待处理队列更长，则以队列长度为准。每种类型只需确认门槛之后是否还有一条记录，否则由 SQLite 精确计数。各规则在同一快照内复用计数，累计超过门槛就停止检查后续类型。估算值不限制最终结果。用 `LUMEN_COLLECTION_CASE=audio` 可测试全库都不符合类型条件的情况。
  - **繁** 重新整理統計前，Lumen 先讀取全庫檔案數，只對規則涉及的類型查詢類型索引。門檻為全庫檔案數的 10% 無條件捨去小數。若檔名索引可用且待處理佇列更長，則以佇列長度為準。每種類型只需確認門檻之後是否還有一筆記錄，否則由 SQLite 精確計數。各項規則在同一快照內共用計數，累計超過門檻就停止檢查後續類型。估算值不限制最終結果。用 `LUMEN_COLLECTION_CASE=audio` 可測試全庫都不符合類型條件的情況。
  - **EN** Smart collection counts use the kind index when eligible kinds cover at most 10% of files. For more common kinds, the name indexes require at least 1,024 files, a completed CJK backfill (`cjk_v1=1`) and a queue (`cjk_pending`) no larger than 50% of the library and smaller than the eligible file count. If these checks fail, Lumen scans names. For literal runs of six or more characters it probes the first and last trigrams. Lumen merges candidate IDs, removes duplicates and checks the full `LIKE` patterns. With text search on, a second branch streams only text hits whose names failed those patterns. `UNION ALL` counts each file once without building a list of matching body IDs.
  - **简** 智能合集统计在适用分类占文件总数不超过 10% 时使用分类索引。对于更常见的分类，使用名称索引需要至少 1,024 个文件、中日韩短词首次回填完成（`cjk_v1=1`），且待更新队列（`cjk_pending`）不超过全库的 50% 并少于适用文件数。条件不满足时扫描文件名。连续字面量达到六个字符时探查首尾两个三字符片段。合并候选 ID 并去重后，用完整的 `LIKE` 模式核对。开启正文搜索时，第二个分支只逐条读取文件名未命中的正文结果。两个分支通过 `UNION ALL` 合并，每个文件只计一次，无需保存全部正文命中的 ID。
  - **繁** 智慧型合集統計在適用分類占檔案總數不超過 10% 時使用分類索引。對於更常見的分類，使用名稱索引需要至少 1,024 個檔案、中日韓短詞首次回填完成（`cjk_v1=1`），且待更新佇列（`cjk_pending`）不超過全庫的 50% 並少於適用檔案數。條件不符時掃描檔名。連續字面值達六個字元時探查首尾兩個三字元片段。合併候選 ID 並去重後，用完整的 `LIKE` 模式核對。開啟內文搜尋時，第二個分支只逐筆讀取檔名未命中的內文結果。兩個分支透過 `UNION ALL` 合併，每個檔案只計一次，無須儲存全部內文命中的 ID。
  - **EN** With at least 1,024 files, if the name indexes are unavailable and a summary needs a full scan, Lumen divides the file ID span into 16 ranges. It uses an odd stride to vary the sample for alternating names. Each nonempty range contributes its first name. If a majority are ASCII, full scans try ASCII patterns first. Only names with equal byte and character counts skip patterns containing non-ASCII literals. Sampling changes the matching order and preserves every result. It reduces bias from batches at either end, but a pattern that repeats at the sampling interval can still skew the choice. Use `LUMEN_COLLECTION_CASE=ends9` or `inverse` to test both directions of end bias, and `backfill` or `backfill_cjk` for the controls.
  - **简** 文件数达到 1,024、名称索引不可用且有合集统计需要全表扫描时，Lumen 将文件 ID 范围分成 16 段。使用奇数步长，避免文件名交替出现时总是抽到同一类。每个非空段取第一个名称。若超过一半的样本只含 ASCII 字符，全表扫描就先匹配 ASCII 模式。仅当文件名的字节数与字符数相等时，才跳过含非 ASCII 字面量的模式。抽样只改变匹配顺序，保留全部结果。分段能减少首尾批次带来的偏差，但若命名规律的周期恰好等于抽样间隔，仍可能误判。用 `LUMEN_COLLECTION_CASE=ends9` 或 `inverse` 测试两种方向的首尾偏样，用 `backfill` 或 `backfill_cjk` 作对照。
  - **繁** 檔案數達到 1,024、名稱索引無法使用且有合集統計需要掃描全表時，Lumen 將檔案 ID 範圍分成 16 段。採用奇數步長，避免檔名交替出現時總是抽到同一類。每個非空區段取第一個檔名。若超過一半的樣本只含 ASCII 字元，掃描全表時就先比對 ASCII 模式。只有檔名的位元組數與字元數相等時，才會略過含非 ASCII 字面值的模式。抽樣只改變比對順序，保留全部結果。分段能減少首尾批次帶來的偏差，但若命名規律的週期恰好等於抽樣間隔，仍可能誤判。用 `LUMEN_COLLECTION_CASE=ends9` 或 `inverse` 測試兩種方向的首尾偏差，用 `backfill` 或 `backfill_cjk` 作對照。
  - **EN** Smart collections merge all queued IDs only when fewer than 256 files await CJK indexing and they account for at most 10% of the library. For other eligible queues, Lumen skips ASCII names and ineligible file types, then checks only the `LIKE` patterns that need short CJK tokens before merging IDs. The trigram index and literal scans cover the other patterns. When the queue exceeds 10% of the library, summaries also probe raw name hits first and switch to a scan if those hits exceed 10% of the library.
  - **简** 仅当等待更新中日韩短词索引的文件少于 256 个且不超过全库的 10% 时，智能合集才直接合并全部待更新 ID。对于其他符合条件的队列，先跳过纯 ASCII 文件名和不适用的文件类型，再只检查依赖中日韩短词的 `LIKE` 模式，合并命中的 ID。三字符索引和字面扫描覆盖其余模式。队列超过全库的 10% 时，统计还会先探查文件名的原始命中数，若命中数也超过全库的 10%，则改用扫描。
  - **繁** 僅當等待更新中日韓短詞索引的檔案少於 256 個且不超過全庫的 10% 時，智慧型合集才直接合併所有待更新 ID。對於其他符合條件的佇列，先略過純 ASCII 檔名和不適用的檔案類型，再只檢查依賴中日韓短詞的 `LIKE` 模式，合併符合條件的 ID。三字元索引和字面掃描涵蓋其餘模式。佇列超過全庫的 10% 時，統計還會先探查檔名的原始命中數，若命中數也超過全庫的 10%，則改用掃描。
  - **EN** The two letters in `CV%` are too short for trigrams. The SQLite partial index `files_cv` stores IDs for names matching `GLOB '[Cc][Vv]*'`. The density probe and the candidate query use the same predicate. The final `LIKE` checks and kind filters still apply. The first open of an older library scans names once to build the index. SQLite maintains it on inserts, renames and deletes.
  - **简** `CV%` 的两个字母不足以构成三字符片段。SQLite 部分索引 `files_cv` 只保存文件名符合 `GLOB '[Cc][Vv]*'` 的 ID。密度探查与候选查询使用同一条件，最终仍检查完整的 `LIKE` 模式和文件分类。首次打开旧库时扫描一次文件名以建立索引，之后由 SQLite 在新增、改名和删除时维护。
  - **繁** `CV%` 的兩個字母不足以構成三字元片段。SQLite 部分索引 `files_cv` 只儲存檔名符合 `GLOB '[Cc][Vv]*'` 的 ID。密度探查與候選查詢使用相同條件，最後仍檢查完整的 `LIKE` 模式和檔案分類。首次開啟舊庫時掃描一次檔名以建立索引，之後由 SQLite 在新增、改名和刪除時維護。
  - **EN** Identical name probes share one FTS query term. Each full `LIKE` pattern still applies. From 1,024 files, summaries skip empty text indexes and use a temporary `fts5vocab` instance table in the same read snapshot. For an English phrase, the reader seeks up to four distinct completions of its final word and matches each exact phrase. A fifth completion, a token outside ASCII letters and digits or longer than 64 bytes, or an unavailable vocabulary keeps the original prefix query. The temporary schema can retain some memory on the summary connection.
  - **简** 相同的文件名候选条件只生成一个全文检索词，仍逐一核对完整的 `LIKE` 模式。从 1,024 个文件起，统计会跳过空正文索引，在同一读取快照中使用 `fts5vocab` 的临时 instance 表。对于英文短语，按末词前缀查找至多四种不同词形，逐个精确匹配完整短语。出现第五种词形、词中含 ASCII 字母与数字以外的字符、长度超过 64 字节或词表不可用时，沿用原前缀查询。临时表结构会在统计连接上保留少量内存。
  - **繁** 相同的檔名候選條件只產生一個全文檢索詞，仍逐一核對完整的 `LIKE` 模式。從 1,024 個檔案起，統計會略過空白的內文索引，在同一讀取快照中使用 `fts5vocab` 的暫存 instance 表。對於英文片語，依末詞前綴尋找至多四種不同詞形，逐一精確比對完整片語。出現第五種詞形、詞中含 ASCII 字母與數字以外的字元、長度超過 64 位元組或詞表無法使用時，沿用原前綴查詢。暫存表結構會在統計連線上保留少量記憶體。
  - **EN** A smart collection page checks index readiness and reads files in one SQLite snapshot. When the same size, backfill, queue and kind conditions allow the name indexes, it probes raw name and optional text hits before adding pending names. If hits exceed 10% of files, it uses the original kind and name filters with optional text search. Otherwise it reuses the summary’s candidate and match checks. Overlaps affect only the choice of query. Unbounded requests skip the probe. Both paths sort by modification time descending, then kind and file ID ascending, before applying the offset and limit.
  - **简** 智能合集详情页在同一份 SQLite 快照中检查索引状态并读取文件。文件数、回填状态、队列大小和分类数量满足上述名称索引条件时，先探查文件名和可选正文的原始命中，再补入待更新文件。原始命中超过文件总数的 10% 时，沿用原有分类、文件名和可选正文过滤，否则复用统计的候选筛选与匹配检查。重复命中只影响查询方式。不限条数时跳过探查。两条路径都先按修改时间降序，再按分类和文件 ID 升序排序，最后应用偏移和条数限制。
  - **繁** 智慧型合集詳細頁面在同一份 SQLite 快照中檢查索引狀態並讀取檔案。檔案數、回填狀態、佇列大小和分類數量符合上述名稱索引條件時，先探查檔名和選用內文的原始命中，再補入待更新檔案。原始命中超過檔案總數的 10% 時，沿用原有分類、檔名和選用內文篩選，否則重用統計的候選篩選與比對檢查。重複命中只影響查詢方式。不限筆數時跳過探查。兩條路徑都先按修改時間遞減，再按分類和檔案 ID 遞增排序，最後套用偏移量和筆數限制。
  - **EN** In `summary_warmup`, `LUMEN_SUMMARY_BODY=1` gives every file the same matching text. Set it to `mixed` for different endings, or omit it for an empty text index. Each isolated process reports peak RSS and the change in SQLite allocations from just before the collection refresh, both at the peak and on return. The counters include allocations outside the page cache.
  - **简** 在 `summary_warmup` 中，`LUMEN_SUMMARY_BODY=1` 让每份文件使用相同的命中正文。设为 `mixed` 可测试不同词尾，省略时正文索引为空。每个独立进程报告 RSS 峰值，并以合集刷新前为基准，分别记录 SQLite 分配量在峰值和刷新结束时的变化，含页面缓存以外的分配。
  - **繁** 在 `summary_warmup` 中，`LUMEN_SUMMARY_BODY=1` 讓每份檔案使用相同的命中內文。設為 `mixed` 可測試不同詞尾，省略時內文索引為空。每個獨立行程回報 RSS 峰值，並以合集重新整理前為基準，分別記錄 SQLite 配置量在峰值和重新整理結束時的變化，含頁面快取以外的配置。
  - **EN** SQLite computes the same local month for the timeline and its detail pages. A sequential scan updates one byte total and a fixed set of kind counts per month. Working memory for grouping grows with the number of distinct months. Months appear newest first, with ties in file counts resolved by kind ID. The `summary_warmup` benchmark reports peak RSS before and after the timeline query.
  - **简** 时间线与详情页都由 SQLite 按本地时间计算月份。顺序扫描时，每个月只累计字节总数和固定数量的分类计数。分组所需内存随不同月份数增长。月份从新到旧排列，文件数相同的分类按分类 ID 升序排列。`summary_warmup` 短基准分别记录时间线查询前后的峰值 RSS。
  - **繁** 時間軸與詳細資料頁都由 SQLite 依本機時間計算月份。循序掃描時，每個月只累計位元組總數和固定數量的分類計數。分組所需記憶體隨不同月份數增加。月份由新到舊排列，檔案數相同的分類依分類 ID 遞增排列。`summary_warmup` 短基準分別記錄時間軸查詢前後的峰值 RSS。
- **Load test status**: an earlier v0.8 baseline used `tests/scale.rs` (ignored)
  with 300,000 synthetic rows. The current v0.9.2 short-CJK change has bounded
  10k and 50k isolation evidence documented in `search-performance.md`. The
  300,000-row target and final macOS measurements remain unverified for the
  current code.
