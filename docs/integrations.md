# Lumen integrations / Lumen 集成 / Lumen 整合

## English

Raycast and Alfred use the `lumen` executable bundled in `Lumen.app`. The CLI, Raycast and Alfred therefore share the same query parser and relevance order. This guide targets Lumen `0.9.2+`.

### Install and verify

1. Install `Lumen.app` in `/Applications`, launch it once, and let the first scan create the local index.
2. Install an integration.
   - Raycast: `cd integrations/raycast`, run `npm install`, then `npm run typecheck` and `npm run dev`. If Lumen is elsewhere, set the extension's **lumen binary** preference.
   - Alfred: open the `Lumen.alfredworkflow` asset from a release. For a local build, run `cd integrations/alfred && zip -r ../../Lumen.alfredworkflow info.plist`, then open the archive in Alfred. Alfred Powerpack is required for Script Filters.
3. From the repository root, run `node scripts/verify-install.mjs`. Set `LUMEN_BIN` when the binary is outside the default application path.

The self-check verifies `lumen --version`, `lumen --help`, one JSON search response and one Alfred Script Filter response. It uses a temporary empty index and removes it when finished. Meaning search additionally needs the bundled `lumen-ocr` helper and an available macOS language model.

### Query and error contract

- `Search Files`, `lf` and `lumen search` use the same keyword query. `Search Files by Meaning`, `la` and `lumen ask` use the same meaning query.
- `--` preserves a query that begins with `--` and keeps flags out of the query.
- Results preserve the CLI's relevance order. Raycast uses `--json`, while Alfred uses `--alfred` Script Filter JSON.
- With `--json`, `search`, `s` and `ask` write one compact JSON document followed by a newline. Parse the document as JSON. Line breaks within file names and snippets are escaped.
- Empty results are shown as **No matches** with a suggestion to try fewer words or use meaning search.
- A failed command uses the `lumen: ...` prefix. Raycast displays the command error, Alfred returns an invalid Script Filter item, and the terminal exits non-zero.

## 简体中文

Raycast 和 Alfred 使用 `Lumen.app` 中打包的 `lumen` 可执行文件。因此 CLI、Raycast 和 Alfred 共用同一个查询解析器和相关性排序。本指南适用于 Lumen `0.9.2+`。

### 安装和自检

1. 把 `Lumen.app` 安装到 `/Applications`，启动一次，让首轮扫描创建本地索引。
2. 安装集成工具。
   - Raycast：进入 `integrations/raycast`，运行 `npm install`，再运行 `npm run typecheck` 和 `npm run dev`。如果 Lumen 在其他位置，在扩展设置中填写 **lumen binary**。
   - Alfred：打开 Release 资产中的 `Lumen.alfredworkflow`。本地构建时运行 `cd integrations/alfred && zip -r ../../Lumen.alfredworkflow info.plist`，然后在 Alfred 中打开压缩包。Script Filter 需要 Alfred Powerpack。
3. 在仓库根目录运行 `node scripts/verify-install.mjs`。CLI 不在默认应用路径时设置 `LUMEN_BIN`。

自检会验证 `lumen --version`、`lumen --help`、一次 JSON 搜索响应和一次 Alfred Script Filter 响应。它使用临时空索引，结束后会删除。按意思搜索还需要打包的 `lumen-ocr` 辅助程序和可用的 macOS 语言模型。

### 查询和错误协议

- `Search Files`、`lf` 和 `lumen search` 使用相同的关键词查询。`Search Files by Meaning`、`la` 和 `lumen ask` 使用相同的意思查询。
- `--` 会保留以 `--` 开头的查询，并避免把查询内容当成选项。
- 结果保留 CLI 的相关性顺序。Raycast 使用 `--json`，Alfred 使用 `--alfred` Script Filter JSON。
- `search`、`s` 和 `ask` 使用 `--json` 时输出一个紧凑的 JSON 文档，末尾附加换行符。请按 JSON 解析，文件名和片段中的换行符会被转义。
- 没有结果时显示 **No matches**，并建议减少词语或使用按意思搜索。
- 命令失败时使用 `lumen: ...` 前缀。Raycast 显示命令错误，Alfred 返回无效的 Script Filter 项目，终端以非零状态退出。

## 繁體中文

Raycast 和 Alfred 使用 `Lumen.app` 中打包的 `lumen` 可執行檔。因此 CLI、Raycast 和 Alfred 共用同一個查詢解析器和相關性排序。本指南適用於 Lumen `0.9.2+`。

### 安裝和自檢

1. 將 `Lumen.app` 安裝到 `/Applications`，啟動一次，讓首次掃描建立本機索引。
2. 安裝整合工具。
   - Raycast：進入 `integrations/raycast`，執行 `npm install`，再執行 `npm run typecheck` 和 `npm run dev`。如果 Lumen 位於其他位置，請在擴充功能設定填寫 **lumen binary**。
   - Alfred：開啟 Release 資產中的 `Lumen.alfredworkflow`。本機建置時執行 `cd integrations/alfred && zip -r ../../Lumen.alfredworkflow info.plist`，再在 Alfred 中開啟壓縮檔。Script Filter 需要 Alfred Powerpack。
3. 在倉庫根目錄執行 `node scripts/verify-install.mjs`。CLI 不在預設應用程式路徑時設定 `LUMEN_BIN`。

自檢會驗證 `lumen --version`、`lumen --help`、一次 JSON 搜尋回應和一次 Alfred Script Filter 回應。它使用臨時空索引，結束後會刪除。按意義搜尋還需要打包的 `lumen-ocr` 輔助程式和可用的 macOS 語言模型。

### 查詢和錯誤協議

- `Search Files`、`lf` 和 `lumen search` 使用相同的關鍵字查詢。`Search Files by Meaning`、`la` 和 `lumen ask` 使用相同的意義查詢。
- `--` 會保留以 `--` 開頭的查詢，並避免把查詢內容當成選項。
- 結果保留 CLI 的相關性順序。Raycast 使用 `--json`，Alfred 使用 `--alfred` Script Filter JSON。
- `search`、`s` 和 `ask` 使用 `--json` 時輸出一份精簡的 JSON 文件，結尾附加換行字元。請依 JSON 格式解析，檔名和片段中的換行字元會經過跳脫處理。
- 沒有結果時顯示 **No matches**，並建議減少詞語或使用按意義搜尋。
- 命令失敗時使用 `lumen: ...` 前綴。Raycast 顯示命令錯誤，Alfred 返回無效的 Script Filter 項目，終端以非零狀態退出。
