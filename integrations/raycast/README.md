# Lumen for Raycast / Lumen 的 Raycast 集成 / Lumen 的 Raycast 整合

## English

The extension provides **Search Files** and **Search Files by Meaning**. Both call the bundled `lumen` CLI and are compatible with Lumen `0.9.2+`.

Install Lumen in `/Applications`, then run this from the repository checkout.

```sh
cd integrations/raycast
npm install
npm run typecheck
npm run dev
```

If Lumen is elsewhere, set the extension's **lumen binary** preference to the executable path. From the repository root, `node scripts/verify-install.mjs` checks the installed CLI version and both machine-readable output formats.

The extension sends the original query with `--` to the same parser used by `lumen search` and `lumen ask`. Name, pinyin, folder, content and filter syntax keep the CLI relevance order. A failed command is shown as **Lumen search failed** with the `lumen: ...` diagnostic. Empty results show **No matches** and suggest meaning search with `la`.

↵ open · ⌘↵ show in Finder · ⌘Y Quick Look · ⌘C copy path · ⌘O open with.

## 简体中文

此扩展提供 **Search Files** 和 **Search Files by Meaning**。两者都调用随应用打包的 `lumen` CLI，兼容 Lumen `0.9.2+`。

先把 Lumen 安装到 `/Applications`，然后在仓库副本中运行。

```sh
cd integrations/raycast
npm install
npm run typecheck
npm run dev
```

如果 Lumen 在其他位置，在扩展设置的 **lumen binary** 中填写可执行文件路径。在仓库根目录运行 `node scripts/verify-install.mjs`，可检查已安装的 CLI 版本和两种机器可读输出格式。

扩展使用 `--` 发送原始查询，并与 `lumen search` 和 `lumen ask` 共用同一解析器。名称、拼音、文件夹、正文和筛选语法都会保留 CLI 的相关性顺序。命令失败时显示 **Lumen search failed** 和 `lumen: ...` 诊断。没有结果时显示 **No matches**，并建议使用 `la` 按意思搜索。

↵ 打开 · ⌘↵ 在 Finder 中显示 · ⌘Y 快速查看 · ⌘C 复制路径 · ⌘O 选择打开方式。

## 繁體中文

此擴充功能提供 **Search Files** 和 **Search Files by Meaning**。兩者都呼叫隨應用程式打包的 `lumen` CLI，支援 Lumen `0.9.2+`。

先將 Lumen 安裝到 `/Applications`，然後在倉庫副本中執行。

```sh
cd integrations/raycast
npm install
npm run typecheck
npm run dev
```

如果 Lumen 位於其他位置，請在擴充功能設定的 **lumen binary** 填寫可執行檔路徑。在倉庫根目錄執行 `node scripts/verify-install.mjs`，即可檢查已安裝的 CLI 版本和兩種機器可讀輸出格式。

擴充功能使用 `--` 傳送原始查詢，並與 `lumen search` 和 `lumen ask` 共用同一解析器。名稱、拼音、資料夾、正文和篩選語法都會保留 CLI 的相關性順序。命令失敗時顯示 **Lumen search failed** 和 `lumen: ...` 診斷。沒有結果時顯示 **No matches**，並建議使用 `la` 按意義搜尋。

↵ 開啟 · ⌘↵ 在 Finder 中顯示 · ⌘Y 快速查看 · ⌘C 複製路徑 · ⌘O 選擇開啟方式。
