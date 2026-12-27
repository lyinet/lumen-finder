# Lumen v0.9.2 Release Notes / Lumen v0.9.2 发布说明 / Lumen v0.9.2 發布說明

> **Status / 状态 / 狀態**: Unreleased. The release date will be filled in after final verification and publication. / 尚未发布，完成最终验证并发布后填写日期。 / 尚未發佈，完成最終驗證並發佈後填寫日期。

## Highlights / 亮点 / 亮點

### English

- **English-first release**. New installations start with an English interface. Simplified Chinese and Traditional Chinese remain available in Settings, and a saved language choice continues to take priority.
- **Search during the first scan**. Name and metadata search becomes available after the first committed rows arrive. Text extraction, OCR and semantic indexing continue as separate background work, so this does not claim that every file is searchable immediately.
- **One search language across surfaces**. The main app, Quick Search panel, CLI, URL links and integrations share the same parser for free text, pinyin and supported filters.
- **Measured search improvements**. The short-CJK path uses a bounded auxiliary index. In the isolated Linux benchmark, the recorded warm P95 for 11 queries stayed below 120 ms at 10,000 rows and in three 50,000-row trials. These results use synthetic database rows and do not represent a physical file walk or a real Mac.
- **Accessibility improvements**. Keyboard navigation, roving focus, active-result semantics, VoiceOver labels, visible focus styles, reduced-motion handling and higher-contrast states were added to the main window and Quick Search panel.
- **Security and safety fixes**. Duplicate cleanup now rejects stale or replayed choices and rechecks file identity, metadata and content before moving files. Online-only files are checked again before background reads, and release/update checks verify version and artifact relationships. This is a set of defensive fixes, not a security audit.

### 简体中文

- **英文首发**。新安装默认使用英文界面。设置中仍可切换简体中文和繁體中文，已保存的语言选择会优先于默认值。
- **首扫期间即可搜索**。首批记录提交后即可搜索文件名和元数据。正文提取、OCR 和语义索引仍是独立的后台任务，因此这不表示所有文件会立即可搜。
- **各入口统一搜索语言**。主应用、快速搜索小窗、命令行、URL 链接和集成都共用同一个解析器，支持普通文本、拼音和现有筛选条件。
- **有边界的搜索性能改进**。短中文查询使用有上限的辅助索引。在隔离 Linux 基准中，11 项查询在 1 万条记录和三轮 5 万条合成记录测试中的预热 P95 均低于 120 毫秒。这些结果来自合成数据库记录，不代表实际文件遍历或真实 Mac。
- **无障碍改进**。主窗口和快速搜索小窗新增键盘导航、循环焦点、活动结果语义、VoiceOver 标签、可见焦点样式、减少动效处理和更高对比度状态。
- **安全与操作安全修复**。重复文件清理会拒绝过期或重复提交的选择，并在移动文件前重新检查文件身份、元数据和内容。后台读取前也会再次确认仅在线文件状态，发布和更新检查会核对版本与构建产物的关系。这是一组防御性修复，不是完整的安全审计。

### 繁體中文

- **英文首發**。新安裝預設使用英文介面。設定中仍可切換簡體中文和繁體中文，已儲存的語言選擇會優先於預設值。
- **首次掃描期間即可搜尋**。首批記錄提交後即可搜尋檔名和中繼資料。正文擷取、OCR 和語意索引仍是獨立的背景工作，因此這不表示所有檔案會立即可搜尋。
- **各入口統一搜尋語言**。主應用程式、快速搜尋小窗、命令列、URL 連結和整合功能都共用同一個解析器，支援普通文字、拼音和現有篩選條件。
- **有邊界的搜尋效能改進**。短中文查詢使用有上限的輔助索引。在隔離 Linux 基準中，11 項查詢在 1 萬筆記錄和三輪 5 萬筆合成記錄測試中的預熱 P95 都低於 120 毫秒。這些結果來自合成資料庫記錄，不代表實際檔案遍歷或真實 Mac。
- **無障礙改進**。主視窗和快速搜尋小窗新增鍵盤導覽、循環焦點、活動結果語意、VoiceOver 標籤、可見焦點樣式、減少動效處理和更高對比度狀態。
- **安全與操作安全修復**。重複檔案清理會拒絕過期或重複提交的選擇，並在移動檔案前重新檢查檔案身分、中繼資料和內容。背景讀取前也會再次確認僅在線檔案狀態，發佈和更新檢查會核對版本與建置產物的關係。這是一組防禦性修復，不是完整的安全稽核。

## Known limitations / 已知限制 / 已知限制

### English

- The current build is not Apple-notarized. macOS may require the user to verify the source and choose **Open Anyway** in Privacy & Security.
- Real-device verification is still pending. Node-based regression checks and isolated Linux benchmarks do not replace testing the Tauri/WebKit window, macOS permissions, Apple Vision OCR, VoiceOver and update flow on a real Mac.
- The 300,000-row target and a physical file-walk benchmark have not been validated for this release candidate.
- **Homebrew Cask staging**. The Cask version is 0.9.2, while its SHA-256 remains the last published DMG digest until release CI builds and verifies the 0.9.2 DMG. The pre-release Cask is not evidence that a 0.9.2 artifact has been published.

### 简体中文

- 当前构建尚未完成 Apple 公证。macOS 可能要求用户确认来源，并在“隐私与安全性”中选择“仍要打开”。
- 真机验证仍待完成。基于 Node 的回归检查和隔离 Linux 基准不能替代在真实 Mac 上测试 Tauri/WebKit 窗口、macOS 权限、Apple Vision OCR、VoiceOver 和更新流程。
- 本候选版本尚未验证 30 万条记录目标，也未验证实际文件遍历基准。
- **Homebrew Cask 暂存状态**。Cask 版本已写为 0.9.2，但 SHA-256 仍是上一份已发布 DMG 的摘要，等发布 CI 构建并验证 0.9.2 DMG 后替换。当前预发布 Cask 不代表 0.9.2 构建产物已经发布。

### 繁體中文

- 目前建置尚未完成 Apple 公證。macOS 可能要求使用者確認來源，並在「隱私權與安全性」中選擇「強制打開」。
- 真機驗證仍待完成。基於 Node 的回歸檢查和隔離 Linux 基準不能取代在真實 Mac 上測試 Tauri/WebKit 視窗、macOS 權限、Apple Vision OCR、VoiceOver 和更新流程。
- 本候選版本尚未驗證 30 萬筆記錄目標，也未驗證實際檔案遍歷基準。
- **Homebrew Cask 暫存狀態**。Cask 版本已寫為 0.9.2，但 SHA-256 仍是上一份已發佈 DMG 的摘要，待發佈 CI 建置並驗證 0.9.2 DMG 後替換。目前的預發佈 Cask 不代表 0.9.2 建置產物已經發佈。

## Upgrade / 升级说明 / 升級說明

### English

1. Close Lumen before replacing the app.
2. When the 0.9.2 DMG is published, install `Lumen_0.9.2_universal.dmg` and launch `Lumen.app`. The existing local index and settings are intended to remain in place. Background text, OCR or semantic work may continue after launch.
3. If macOS shows an unidentified-developer warning, verify the download and use **Open Anyway** only if the source is trusted. The current build is not notarized.
4. Check that Settings reports version `0.9.2`. If the index needs to catch up, leave Lumen running until the background work completes.

### 简体中文

1. 替换应用前先退出 Lumen。
2. 0.9.2 DMG 发布后，安装 `Lumen_0.9.2_universal.dmg` 并启动 `Lumen.app`。现有本地索引和设置按设计会保留，正文、OCR 或语义后台任务可能在启动后继续运行。
3. 如果 macOS 显示“无法验证开发者”，请先确认下载来源可信，再选择“仍要打开”。当前构建尚未公证。
4. 检查设置中显示的版本是否为 `0.9.2`。如果索引需要追赶进度，请保持 Lumen 运行，直到后台任务完成。

### 繁體中文

1. 替換應用程式前先退出 Lumen。
2. 0.9.2 DMG 發佈後，安裝 `Lumen_0.9.2_universal.dmg` 並啟動 `Lumen.app`。現有本機索引和設定按設計會保留，正文、OCR 或語意背景工作可能在啟動後繼續執行。
3. 如果 macOS 顯示「無法驗證開發者」，請先確認下載來源可信，再選擇「強制打開」。目前建置尚未公證。
4. 檢查設定中顯示的版本是否為 `0.9.2`。如果索引需要追趕進度，請保持 Lumen 執行，直到背景工作完成。
