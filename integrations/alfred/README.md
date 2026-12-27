# Lumen for Alfred / Lumen 的 Alfred 集成 / Lumen 的 Alfred 整合

## English

The workflow provides `lf` for keyword search and `la` for meaning search. It calls the bundled `lumen` CLI and is compatible with Lumen `0.9.2+`.

Install Lumen in `/Applications`, then open `Lumen.alfredworkflow` from a release. For a local archive, run `cd integrations/alfred && zip -r ../../Lumen.alfredworkflow info.plist`, then open it in Alfred. Alfred Powerpack is required for Script Filters. The workflow uses `/Applications/Lumen.app/Contents/MacOS/lumen` by default. Set the workflow variable `LUMEN` when the app is elsewhere.

From the repository root, `node scripts/verify-install.mjs` checks the installed CLI version and both machine-readable output formats. `lf` and `lumen search` share keyword parsing. `la` and `lumen ask` share meaning parsing. Results keep the CLI relevance order. Errors use the `lumen: ...` prefix. Alfred returns an invalid Script Filter item for a failure and **No matches** for an empty result.

↵ open · ⌘↵ reveal in Finder · ⇧ Quick Look.

## 简体中文

此工作流提供用于关键词搜索的 `lf` 和用于按意思搜索的 `la`。它调用随应用打包的 `lumen` CLI，兼容 Lumen `0.9.2+`。

先把 Lumen 安装到 `/Applications`，然后打开 Release 中的 `Lumen.alfredworkflow`。本地打包时运行 `cd integrations/alfred && zip -r ../../Lumen.alfredworkflow info.plist`，再在 Alfred 中打开。Script Filter 需要 Alfred Powerpack。工作流默认使用 `/Applications/Lumen.app/Contents/MacOS/lumen`。如果应用在其他位置，设置工作流变量 `LUMEN`。

在仓库根目录运行 `node scripts/verify-install.mjs`，可检查已安装的 CLI 版本和两种机器可读输出格式。`lf` 与 `lumen search` 共用关键词解析，`la` 与 `lumen ask` 共用意思解析。结果保留 CLI 的相关性顺序。错误使用 `lumen: ...` 前缀。失败时 Alfred 返回无效的 Script Filter 项目，没有结果时显示 **No matches**。

↵ 打开 · ⌘↵ 在 Finder 中显示 · ⇧ 快速查看。

## 繁體中文

此工作流程提供用於關鍵字搜尋的 `lf` 和用於按意義搜尋的 `la`。它呼叫隨應用程式打包的 `lumen` CLI，支援 Lumen `0.9.2+`。

先將 Lumen 安裝到 `/Applications`，然後開啟 Release 中的 `Lumen.alfredworkflow`。本機打包時執行 `cd integrations/alfred && zip -r ../../Lumen.alfredworkflow info.plist`，再在 Alfred 中開啟。Script Filter 需要 Alfred Powerpack。工作流程預設使用 `/Applications/Lumen.app/Contents/MacOS/lumen`。如果應用程式位於其他位置，請設定工作流程變數 `LUMEN`。

在倉庫根目錄執行 `node scripts/verify-install.mjs`，即可檢查已安裝的 CLI 版本和兩種機器可讀輸出格式。`lf` 與 `lumen search` 共用關鍵字解析，`la` 與 `lumen ask` 共用意義解析。結果保留 CLI 的相關性順序。錯誤使用 `lumen: ...` 前綴。失敗時 Alfred 返回無效的 Script Filter 項目，沒有結果時顯示 **No matches**。

↵ 開啟 · ⌘↵ 在 Finder 中顯示 · ⇧ 快速查看。
