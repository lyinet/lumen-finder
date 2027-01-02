# Lumen 0.9.2 · Real Mac QA · Mac 真机验证 · Mac 實機驗證

[English](#english) · [简体中文](#简体中文) · [繁體中文](#繁體中文) · [Commands · 命令 · 指令](#commands)

**v1.0** · [Planned Mac checks](v1.0-qa.md#english) · [真机验收计划](v1.0-qa.md#简体中文) · [實機驗收計畫](v1.0-qa.md#繁體中文)

## English

[README — Known limitations](../README.md#known-limitations) · [Release process](releasing.md#english) · [Release notes](release-notes-v0.9.2.md)

**All cases are pending.** Use the installed Tauri/WebKit app on a real Mac running macOS 11 or later. Keep separate results for Apple silicon and Intel. A CI run, browser preview or watcher simulation cannot close these cases.

Keep one copy per build. Record `date / build or commit / macOS / CPU / language / case ID / result / observation / redacted evidence`. Check a box only after observing the expected result. Mark a mismatch **Failed** and missing hardware, models or release assets **Blocked**. Omit personal paths, file contents and credentials.

### Install and launch

Use a clean test account with Chinese as the system language and no other Lumen installation. Observe M1 during D2. Run commands from the matching checkout with Node.js 22.7+ and the macOS developer tools. Keep the download quarantine intact.

- [ ] **D1 · DMG** Download the candidate to `~/Downloads`, run [D1](#d1) and compare SHA-256 with the trusted build record. Stop if either check fails. Open the DMG in Finder, copy `Lumen.app` to `/Applications` and eject the image.
  - **Pass** when the digest matches, image verification succeeds and the installed copy remains accessible after ejecting the DMG.
- [ ] **S1 · Bundle** Run [S1](#s1) on the installed copy.
  - **Pass** when the app, CLI and OCR helper are executable, each contains arm64 and x86_64, strict verification succeeds and the signing identity matches the build record. Record ad hoc separately.
- [ ] **S2 · Developer ID and notarization** Check the S1 identity and run [S2](#s2).
  - **Pass** only with the expected Developer ID Application identity, a valid stapled ticket on the app and Gatekeeper acceptance. An ad hoc build or a manual override cannot pass S2.
- [ ] **D2 · First launch** Open the installed app in Finder, quit and reopen it, then run [CLI](#cli).
  - **Pass** when a normal launch shows a working window without an override, relaunch leaves one instance and the version, help, JSON and Alfred checks pass. Record any macOS block separately.

### Menu and live indexing

Create `~/Lumen-QA/Files` as the sole scan root. Disable automatic external, iCloud and cloud sync sources. Plug in power, turn off Low Power Mode, resume background tasks and wait for the first scan. Use non-empty test files. Place the O1 and E1 samples in this folder too.

- [ ] **M1 · Language** Start with no saved preferences on a Mac set to Chinese. Switch in Settings to 简体中文, 繁體中文 and English, quitting and reopening after each choice.
  - **Pass** when first launch is English and the main window, Quick Search and all four menu bar items follow each choice and retain it.
- [ ] **M2 · Menu actions** With Quick Search enabled, try a left click and `⌥ Space` from Finder. Press Esc with an empty query to dismiss the panel. Right-click the icon and try Quick Search, Open Lumen twice, Rescan Now and Quit Lumen.
  - **Pass** when the panel takes focus, the main window stays open on the second command, a scan runs and Quit exits. Reopen for W1.
- [ ] **W1 · FSEvents** Create `Café.txt`, change its size, rename it and move it to the Trash. Search after each change without rescanning.
  - **Pass** when size and name follow Finder, only one current path appears and the deleted result disappears.
- [ ] **W2 · Event burst** Run [W2](#w2) once. After activity settles, search `name:lfburst`, then rescan and compare.
  - **Pass** when the UI stays responsive and both totals are 10,000 with the first and last files present. Record any automatic rescan. A burst alone cannot prove native event loss. Move the generated `burst` folder outside the scan root before continuing.
- [ ] **W3 · Wake** Note the last scan, put the Mac to sleep for at least 45 seconds, wake it and add `awake.txt`.
  - **Pass** when scan activity or a newer last-scan time confirms automatic reconciliation and the file appears without a manual refresh.
- [ ] **W4 · Watch failure** Index a test file. Temporarily deny the test account access to the dedicated parent `~/Lumen-QA` and rescan. Restore access and rescan again.
  - **Pass** when zero registered watches produce “Live updates unavailable” (`watch_failed`), existing rows survive, the warning clears on recovery and a new file appears automatically. If a watch still registers, record the failure case as blocked.
- [ ] **V1 · Same mount path** Enable External drives, attach a spare volume and index `return.txt`. Eject safely, rescan while disconnected and try opening the result. Reconnect at the same path and add `back.txt`.
  - **Pass** when the old result stays searchable as disconnected, opening prompts for reconnection, then both files appear online once without a manual scan.
- [ ] **V2 · Changed mount path** With External drives off, explicitly add a folder on the test volume. Eject it and relaunch Lumen while it is offline. Rename the volume on another Mac and reconnect. Then enable External drives.
  - **Pass** when the old configured path stays offline, the new path is found only after it enters scope and opening it reaches the correct file. Restore the volume name and settings.

### Search and accessibility

- [ ] **F7 · Workspace sessions** Use a fresh English profile and synthetic files on two pages. Save a filtered, sorted, grouped search with both panels open and a selection on each page. Rename and restore it, verify the paths, then change the selection and restart. Check that the latest selection returns and the named snapshot stays intact. Disable startup restore, confirm deletion of the named session and restart again.

Automated checks passed for the F8 and F9 edit flows, selection changes, Unicode ordering and focus at page boundaries. Both items still need verification on macOS.

- [ ] **F8 · Batch metadata** In **Search**, select two synthetic files with different tags, notes and colors. Open **Batch metadata**, add and remove tags, append a note and set a color. Choose **Preview changes** and verify both paths and original values. Cancel and check that the annotations and log are unchanged. Repeat and choose **Confirm changes**. In **Operation log**, choose **Undo batch** then **Confirm undo**. Check that both original records return. A stale preview or a conflict on one changed file must block the entire operation. Later edits to skipped files must survive. Verify that **Tags & notes** preserves colors and that the persistent log excludes notes and undo snapshots. Past sessions must be read-only.

- [ ] **F9 · Tag & color board** Open **Tag & color board** from **Search** and **Collections** with no selection. Use 51 or more synthetic files including one with two tags and one without annotations. Check the empty index, then compare file counts and sizes under each **Group by** option with the unique totals in **All matches**. Combine a tag, color and note status. Check no matches and **Reset filters**. Select across groups and pages, open **Batch metadata** and check each path appears once. Cancel to keep the selection, then confirm an edit that empties a group. Check the refreshed board, search markers and undo. Remove one selection from the synthetic index and change another file’s color so it no longer matches. Check that both are deselected and other pages retain valid selections. Compare Unicode path ordering with the native index and check keyboard focus at page boundaries.

- [ ] **D1 · Duplicate cleanup** In an isolated index create three identical 2 MiB files in separate folders. Prefer one folder, check the keeper and two Trash paths, cancel, then confirm a new preview. In the Operation log undo with one original path occupied. Check that it survives, clear the conflict and retry.

- [ ] **C1 · Collection action** Use a synthetic collection with 301 matches and a name conflict. Dry run both policies, verify no writes, execute copy and move separately, then undo each batch. Enable new paths, add one matching file, reopen, undo and reopen again. Verify no replay. Restart and check that the saved action remains manual.

- [ ] **I2 · Index health and scoped repair** Use a synthetic index with the watcher stopped. Seed five rows in one folder, in order. Use an outdated `live.txt`, a missing file, a read-denied file, `./live.txt` and a cloud placeholder. **Check index** must show one each for outdated, missing, unreadable, duplicate and skipped, with zero orphans. Export twice. Verify seven counts, no paths or names, and a distinct second filename. Cancel the cleanup preview once, then review and confirm.
  - **Pass** The automatic recheck shows zero missing and outdated entries and four files. Other counts stay unchanged. Grant read access, then create an unindexed text file in the folder and another in a sibling. **Rebuild by folder…** must preview only the selected tree. Confirm and verify the new in-scope hit, one record for `live.txt`, zero unreadable or duplicate rows and unchanged sibling results. Check all disk bytes. In a separate run change a reviewed file before confirmation and verify full rollback. Repeat in English and both Chinese locales.
  - **Missing aliases** Seed `gone.txt` and `./gone.txt` for one absent file. Expect one missing path and one duplicate. Bulk cleanup must preview both records and leave zero after one confirmation. Manual cleanup must affect only the selected spelling.

- [ ] **I1 · Index repair** Use an isolated synthetic index with a missing file, a cloud row, a path outside the roots, an orphaned supporting row and two spellings of the same path. In **Settings → Index health → Check and repair index**, choose **Check index**. Check **Missing paths**, **Orphan entries** and **Duplicate records**. Only missing paths have checkboxes. Choose **Review entries**, cancel once, then **Confirm index cleanup**. Verify unchanged disk contents and a lower index count. In **Operation log → Index cleanup**, use **Undo batch → Confirm undo**. Verify conflict retry and restored search hits. A missing nested root must be skipped. Simulate a sibling `.report.pdf.icloud` after review and verify the whole cleanup rolls back. Repeat after cleanup and verify undo restores the other entries. Remove the synthetic placeholder and retry the conflict.

- [ ] **T1 · Tags & notes** Give two synthetic files different notes. Add a shared tag, restart, filter by it and confirm both notes survived. Remove it from one file. Simulate an offline volume, reconnect and verify its annotations. Check that a blank bulk replacement clears notes only when replacement is enabled.
- [ ] **T2 · Activity timeline** Use over 80 synthetic hits with known sizes across midnight, Monday and a month boundary, including a daylight saving change. Compare each period and day with the expected count and byte sum. Drill down with type and tag filters, test an empty intersection, then clear just the date.
- [ ] **T3 · Tag rules** Combine extensions, exact byte limits, path and name. Include a pre-tagged file with a note. Disable and re-enable the rule. Replace one match after preview and verify confirmation stops. Preview again, apply and compare every path. Delete the rule, restart with the volume offline and undo. Verify original tags and notes survive.
- [ ] **F3 · Change subscriptions** Start offline with a fresh English profile. Subscribe to an indexed synthetic folder containing `sub/a.txt` and `b.pdf`. Edit the text, delete the PDF and add `sub/c.png`. Make another change in a sibling folder. Wait for indexing, refresh and reopen.
  - **Pass** Exactly those three paths appear as modified, deleted and added. Filter to images in `sub`. Mark all as seen and restart. The whole subscription is clear. Edit `a.txt` again and verify that only this edit appears. Repeat in both Chinese locales.
- [ ] **F5 · Smart organize** Check that a fresh profile starts in English on a Chinese system. Put `bill-A.pdf`, `bill-B.pdf`, `bill-C.pdf` and `note.txt` in a synthetic folder. Give the PDFs 3, 3 and 4 bytes and the same local modification date. Put different bytes in `Exact/bill-B.pdf`. Rule 1 targets `Exact` for type PDF, extension `pdf`, 3–3 bytes, that date at both ends and name containing `BILL-`. Rule 2 uses only the regex `^bill-[A-C][.]pdf$` and targets `Other`. Disable or demote rule 1 and verify all three PDFs switch to rule 2. Restore priority, enable, save and reopen.
  - **Pass** Preview writes nothing. A targets `Exact`, B conflicts under rule 1, C targets `Other` and the note has no match. Confirm exactly two moves. Both B files and the note retain their bytes. Undo from the log and verify every original path and byte. In a fresh run occupy C’s destination after preview and verify it is skipped. Repeat in both Chinese locales.
- [ ] **F4 · Compare folders** Start offline with a fresh profile and verify English. In two synthetic trees create one example each of source-only `sub/a.txt`, newer source, newer destination, equal time with unequal sizes, matching size and time, and destination-only. Compare, confirm and undo through the operation log.
  - **Pass** Preview writes nothing and classifies all six paths correctly. Only the first two are copied. Both conflicts and the destination-only file keep their bytes. Undo restores the original tree. Repeat with a later edit and verify that undo skips it. Check both Chinese locales.
- [ ] **C2 · Archive cold files** Index two synthetic documents of 4 and 5 bytes last modified 181 days ago. Include a recent document, an old image and an unindexed file. Choose 180 days, 4–5 bytes and documents. Preview, confirm, restart and reopen `manifest.json`.
  - **Pass** Preview shows two files, 9 bytes and the correct destination. Match paths, sizes and times against `plan.json`, the manifest and both moved files. Occupy one original path before restoring. Check that the other returns, the conflict is logged and both versions survive. Move the blocker aside and retry. Only one more file returns. Keep the manifest and verify both log entries and all three languages.
- [ ] **Z2 · ZIP workbench** Preview two synthetic files with distinct names. Confirm and compare ZIP size, member names and extracted bytes with the preview and sources. Try duplicate basenames, an occupied ZIP name and an archive with a safe entry followed by `../outside.txt`.
  - **Pass** Preview writes nothing. All three conflicts or unsafe inputs leave the destination and its parent unchanged. Extract two ZIPs with `x/a.txt` and `y/a.txt` into a folder containing `a.txt`. Skip leaves the original alone. Automatic renaming creates `a (2).txt` and `a (3).txt`. Undo extraction and packing from the shared log. Compare the original tree and bytes. In a separate run, edit an output before undo and verify the edit survives.
- [ ] **Z1 · Browse ZIP** Open a synthetic ZIP with over 50 entries. Verify names, sizes and ratios. Filter to a later entry, cancel the picker, then extract into an empty folder. Verify its bytes and filename. Repeat and check that the first file stays intact. Confirm traversal, absolute paths, links and oversized entries cannot be extracted.
- [ ] **H2 · SHA-256 checks** Save a folder with three synthetic files. Export outside the folder. Change one byte, delete a second file, leave the third intact and add a nested file. Verify again after restarting the app and after importing the JSON.
  - **Pass** when each of the four categories contains exactly one expected path. Check the operation log and verify that a selected-file manifest ignores new siblings.
- [ ] **F2 · Folder snapshots** Save a named snapshot in an isolated synthetic folder. Add, remove and resize separate files, then compare twice. Change only a fourth file’s modification time and compare again.
  - **Pass** when repeated comparisons preserve the baseline, the time-only edit appears as modified and Finder reveals existing files or a surviving parent. Rename and delete the snapshot and confirm the folder stays unchanged.

- [ ] **F1 · Folder totals** In **Search**, reopen a saved `report ext:pdf size:>=1KB` query with more than 80 synthetic hits across two folders of the same name and a subfolder. Open **Folder totals** before loading more. Verify **Matches**, **Total size**, **Last modified** and **Folder path** sorting. Counts must sum to all matches, including later pages. Check the bars against each folder’s fraction of the count. Select a path, page through its direct results, then choose **Back to all folders**. Verify the original query, type filters and saved rule. Repeat in semantic mode using only returned suggestions.

- [ ] **F6 · Operation log** Start a fresh English profile with an isolated synthetic index. Copy two files, rename one and preview a move without applying it. Open **Search → Operation log** with no selection. Filter by **Action** and set both dates to today. Choose **Undo batch → Confirm undo** for the rename. Restart, then complete 21 small copy batches with distinct destinations.
  - **Pass** when the canceled preview is absent, paths and counts match, undo updates the same batch and the previous session is read only. Only the newest 20 batches remain after another restart.
- [ ] **L2 · Storage analysis** In an isolated indexed root, use synthetic files `one/a.pdf` (60 MiB), `one/b.mp4` (90 MiB) and `two/c.pdf` (10 MiB). Give the first PDF an earlier access time than the video after indexing, with no prior Lumen opens. Open **Storage analysis** from **Search** and **Large Files**. Select that root and the 50 MiB threshold. Compare rankings before revealing a file. Add both large files to **Cleanup candidates**, remove one and clear the list. Refresh and switch to Search while analysis is running.
  - **Pass** when the total is 160 MiB, folders show 150 and 10 MiB, PDF totals 70 MiB, the video leads by size and the 60 MiB PDF leads by oldest access. The preview totals 150 MiB. Finder reveals the selected path, search stays usable and no file is moved or deleted.
- [ ] **L1 · Large Files** On a build with **Cleanup assistant**, index two synthetic files in an isolated test folder, `film.mp4` at exactly 1 MiB and `notes.pdf` at 2 MiB. Choose **Large Files → Cleanup assistant**, set the minimum to 1 MiB and choose **Scan index**. Select only those files, choose **Review selection**, check both paths and choose **Confirm move to Trash**. Keep the Trash intact. Put a new test file at the original video path. Open **Operation log**, choose **Undo batch → Confirm undo**, rename the new file and retry undo.
  - **Pass** when both groups appear, the estimate totals 3 MiB, review alone moves nothing, the first undo restores only the PDF and the retry restores the video without overwriting either file.
- [ ] **Q1 · Search filters** After L1, open **Search → ?**. In both windows try `film type:video ext:.MP4 size:>1MB date:7d`, then change `>` to `>=`. Try `film date:0d` and **Select error at character 6**. Save the valid inclusive query as a search and a smart collection. Reopen both and a legacy `film kind:video >=1mb` rule.
  - **Pass** when the newly created 1 MiB sample matches only the inclusive bound, the error button selects exactly `date:0d`, and all three reopened rules find the sample.
- [ ] **Q2 · Contents only** In an isolated folder index `note.txt` containing `CAT catfish cat_2 cat`, `cat.txt` containing `sky` and `binary.txt` containing `cat` followed by a NUL byte. Disconnect the network. Search `cat ext:txt` with both switches on.
  - **Pass** Only `note.txt` appears. The excerpt equals the full line and highlights only the final word. **Names and folders** finds `cat.txt` without a snippet. Use a parent folder whose name does not contain `cat`.
- [ ] **Q3 · Query builder** Index synthetic `Orbit.docx`, `Orbit.pdf` and `Orbit.txt`. In **Query builder**, enter `AND(name:"Orbit", OR(ext:"docx", ext:"pdf"), NOT(tag:"Done"))`. Choose **Save and search**, reopen with **Edit** and remove the PDF condition. Choose **Update and search**.
  - **Pass** The count drops from two to one. The same saved entry reopens with the edited group. An empty group blocks running.
- [ ] **F10 · Triage board** Restore the two matches from Q3. In **Triage board**, check both, use `2` for **Keep** and move one to **Archive**. Reopen, filter each column, select both and use **Add tags** with `Demo`. Choose **Undo tag batch**, then **Undo batch**.
  - **Pass** Both decisions persist across reopening. Undo restores original tags and then both cards to Keep. File paths and contents stay unchanged.
- [ ] **F11 · Compare text files** Compare synthetic `a b\nold\n` and `ab\nnew` with **Ignore whitespace** and **Changes only**. Use **Save comparison report**. Repeat with a long line ending in a changed word and 700 extra leading spaces on one side.
  - **Pass** Only line 2 changes in the first pair. The final newline marker is visible. The report retains both first lines. The long previews show both changed words and the report retains the full lines.
- [ ] **F12 · Permission audit** Select three owned single-link files with modes `0444`, `0666`, `0000`. Repeat via **Choose folder…** with a link to another synthetic directory. Use **Review repair plan**, **Preview batch fixes** and **Undo batch**.
  - **Pass** The link is skipped. Proposed modes are `0644`, `0664`, `0600`. Undo restores the three original rows. Disk modes remain unchanged throughout.

- [ ] **R1 · Batch rename** Select synthetic `Memo_A.txt` and `Memo_B.txt` in that order. Replace `Memo` with `draft`, uppercase, start at 7 with three digits and use prefix `run-`. Try an invalid slash, then remove it. Create a separate file named `run-DRAFT_A-007.txt` before preview.
  - **Pass** The slash is flagged. The occupied file stays intact and the second row keeps `008`. Confirm the eligible row, close the dialog and undo from the toolbar. Compare both original names and bytes. On a case-insensitive volume also check a case-only change and undo for duplicate index rows.
- [ ] **R2 · Batch rename** Select `Art/Img_12-A.JPG` and `Art/Img_34-B.JPG` in order, both modified locally on February 29, 2024. Enable **Regular expression**, find `^Img_([0-9]+)-([A-Z])$`, replace with `$2_$1`, choose lowercase, `YYYYMMDD` and start at 9 with two digits. Set **Name template (optional)** to `{parent}_{modified}_{seq}_{name}`. Verify the preview, choose **Apply rename**, close and reopen **Undo rename** to restore both.
  - **Pass** The originals stay untouched until confirmation. Preview and disk agree on `Art_20240229_09_a_12.JPG` and `Art_20240229_10_b_34.JPG`. Undo restores both names and bytes. An invalid group such as `$3` blocks confirmation.
- [ ] **G1 · Related files** Index synthetic `Orbit brief.docx`, `Orbit brief.pdf` and `Agenda.md` together, with `Orbit brief-export.png` elsewhere. Check only the DOCX. In **Related files**, try **Other formats**, **Derivatives and exports** and **Same folder**. Use **Show in Finder** and **Explore** on the PDF, then **Back**. Use **Open** on the PNG.
  - **Pass** Three distinct paths appear with filter counts 1, 2 and 2. The PDF links back to the possible source. Back restores the filter. Finder selects the PDF and the PNG opens. Closing preserves the DOCX selection.
- [ ] **O1 · Vision OCR** Enable Full-text search and turn off Read text in images. Add a small local `sample.png` and an image-only `sample.pdf`, each showing `ORCHID` in large type. Once `name:sample` finds both, search `ORCHID`. Enable OCR, wait for reading to finish and repeat.
  - **Pass** when neither matches by text at first, both match after OCR and `name:ORCHID` still returns zero.
- [ ] **E1 · Search by Meaning (Beta)** Create the four [E1](#e1) files. Enable meaning search, allow any macOS model download, check `embed-info` and wait for indexing. Try `housing lease` and `租房合同` separately.
  - **Pass** when each query finds the rental file for its language ahead of any matching recipe and `name:stay` finds both rentals with meaning search off. Mark a language reporting `none` as blocked.
- [ ] **A1 · VoiceOver** Enable VoiceOver. In each language, search `name:stay` in both windows. Use ↑/↓, Tab and Shift-Tab. In Quick Search, repeat the query for each test with `⌘ Return`, `⌘O` and two presses of `Esc`.
  - **Pass** when the field and selected file are announced, speech tracks selection and Tab moves focus freely. `⌘ Return` reveals the file in Finder and `⌘O` shows the query in the main window. The first `Esc` clears the query and the second dismisses the panel.
- [ ] **A2 · Display** Enable Reduce Motion and Increase Contrast, then repeat keyboard navigation in both windows.
  - **Pass** when focus and selection remain distinguishable, transitions are reduced and controls stay readable. Restore accessibility settings.

### Updates and Homebrew

Use separate clean installations for the upgrade and Homebrew tests. Wait for a matching published release. A preview DMG alone cannot establish either result.

- [ ] **U1 · Check only** On the current release, try Check Now offline, then online.
  - **Pass** when the manual check reports the connection error and then the current version, and neither check changes the installation.
- [ ] **U2 · Upgrade** On the previous release save a language and index a sample. Confirm `latest.json` points to the tagged `Lumen_universal.app.tar.gz` for both Mac architectures and its signature matches the published `.sig`. Disable automatic checks, relaunch and wait over a minute. Enable checks, wait for the banner, choose Later, then Check Now and Update and Restart.
  - **Pass** when the banner appears only after enabling checks, Later keeps the old version, only explicit approval starts installation, and relaunch shows the target version, saved language and sample result. Rerun [CLI](#cli).
- [ ] **B1 · Homebrew** The [cask](../Casks/lumen-finder.rb) currently lists 0.9.2 with the previous DMG digest. **Blocked** until the published version and SHA-256 match D1. Then run [B1](#b1) on a clean Mac and repeat D2.
  - **Pass** when Homebrew verifies the download, the app launches and the command on `PATH` passes the same CLI checks.

## 简体中文

[README 已知限制](../README.zh-CN.md#已知限制) · [发布流程](releasing.md#简体中文) · [版本说明](release-notes-v0.9.2.md)

**全部用例待验。** 在 macOS 11 或更高版本的真机上安装并运行 Tauri/WebKit 应用。Apple 芯片和 Intel 分开记录。CI、浏览器预览和监听模拟均不能替代真机结果。

每个构建保留一份记录，填写 `日期 / 构建或提交 / macOS / 芯片 / 语言 / 用例编号 / 结果 / 实际现象 / 脱敏证据`。只有观察到预期结果才勾选。结果不符记为**失败**，缺少硬件、模型或发布产物记为**阻塞**。隐去个人路径、文件内容和凭据。

### 安装与启动

使用系统语言为中文的全新测试账户，确保机上没有其他 Lumen 安装。做 D2 时同时观察 M1。在与构建匹配的仓库根目录运行命令，准备 Node.js 22.7+ 和 macOS 开发工具。保留下载文件的隔离标记。

- [ ] **D1 · DMG** 将候选包下载到 `~/Downloads`，执行 [D1](#d1) 并与可信构建记录比对 SHA-256。任一检查失败就停止。用 Finder 打开 DMG，将 `Lumen.app` 拖入 `/Applications` 后推出镜像。
  - **通过条件**为摘要一致、镜像校验成功，推出 DMG 后仍能访问安装副本。
- [ ] **S1 · 应用包** 对安装副本执行 [S1](#s1)。
  - **通过条件**为主程序、CLI 和 OCR 辅助程序均可执行且包含 arm64 和 x86_64，严格验签成功，签名身份与构建记录一致。临时签名需单独注明。
- [ ] **S2 · Developer ID 与公证** 核对 S1 的身份并运行 [S2](#s2)。
  - **通过条件**为 Developer ID Application 身份符合预期、应用附带的公证票据有效且 Gatekeeper 接受。临时签名或手动放行不能算通过 S2。
- [ ] **D2 · 首次启动** 在 Finder 中打开已安装的应用，退出后重新打开，再执行 [CLI](#cli)。
  - **通过条件**为无需手动放行即可打开可操作的窗口，重启后只有一个实例，版本、帮助、JSON 和 Alfred 检查均通过。单独记录 macOS 拦截提示。

### 菜单与实时索引

新建 `~/Lumen-QA/Files` 并只扫描这个目录。关闭自动收录外置硬盘、iCloud 和云同步文件夹的选项。接通电源，关闭低电量模式，恢复后台任务，等待首轮扫描结束。只使用非空测试文件，O1 和 E1 的样本也放在此目录内。

- [ ] **M1 · 语言** 在中文系统上无历史设置首次启动，在设置中依次切换简体中文、繁體中文和 English，每次都退出并重开。
  - **通过条件**为首次界面是英文，主窗口、快速搜索和菜单栏四个菜单项随选择切换，重启后保留。
- [ ] **M2 · 菜单操作** 启用“快捷键打开小窗”，在 Finder 中分别左击菜单栏图标、按 `⌥ Space`，在查询为空时按 Esc 收起小窗。右击图标，依次试用快速搜索、连续两次打开 Lumen、立即重新扫描、退出 Lumen。
  - **通过条件**为小窗获得焦点，第二次打开时主窗口仍显示，扫描启动且退出生效。重开后继续 W1。
- [ ] **W1 · FSEvents** 新建 `Café.txt`，改变大小，重命名，再移入废纸篓。每步后搜索，不手动重扫。
  - **通过条件**为大小和名称与 Finder 一致，只有一条当前路径，删除后结果消失。
- [ ] **W2 · 事件风暴** 执行一次 [W2](#w2)，待活动结束搜索 `name:lfburst`，再手动重扫比对。
  - **通过条件**为界面可响应，前后总数均为 10,000，首尾文件都在。记录有无自动重扫。大量写入本身无法证明系统丢失了事件。继续之前将生成的 `burst` 文件夹移出扫描范围。
- [ ] **W3 · 睡眠唤醒** 记下上次扫描时间，让 Mac 睡眠至少 45 秒，唤醒后添加 `awake.txt`。
  - **通过条件**为可观察到自动扫描或上次扫描时间更新，且无需手动刷新即可搜到新文件。
- [ ] **W4 · 监听失败** 收录一个测试文件。暂时禁止测试账户访问专用父目录 `~/Lumen-QA` 并重扫，恢复权限后再重扫。
  - **通过条件**为所有监听均未注册时显示“无法监听文件变化”（`watch_failed`），已有记录保留，恢复后警告消失且新增文件自动出现。若仍有监听注册成功，失败场景记为阻塞。
- [ ] **V1 · 同名重挂** 开启外置硬盘选项，接入测试卷并收录 `return.txt`。安全推出，离线重扫并尝试打开结果。按原路径重挂，新增 `back.txt`。
  - **通过条件**为离线时仍能搜到旧文件，标注“未连接”且打开时提示重连，重挂后无需手动重扫即可看到两个在线文件，各一条。
- [ ] **V2 · 异名重挂** 关闭外置硬盘选项，手动添加测试卷上的文件夹。推出后在卷离线时重启 Lumen。在另一台 Mac 上给卷改名，接回后再开启外置硬盘选项。
  - **通过条件**为原配置路径保持离线，新路径只在纳入范围后出现，打开的是正确文件。恢复卷名和设置。

### 搜索与辅助功能

- [ ] **F7 · 工作区会话** 用全新配置确认默认英文，切换简体中文。用两页合成文件，在两页各选一项，设置筛选、排序、分组并展开两个面板。保存、重命名、恢复并核对路径。修改选择后重启，确认恢复最新选择且命名快照不变。关闭启动恢复，确认删除命名会话后再次重启。

F8 和 F9 的编辑流程、选择变化、Unicode 排序与翻页边界焦点已通过自动化验证。两项均待 macOS 真机验收。

- [ ] **F8 · 批量元数据** 在「搜索」中选中两个标签、备注和颜色不同的合成文件。打开「批量元数据」，增删标签、追加备注并设置颜色。点击「预览变更」核对两个路径与原值，取消后确认标注和日志均未变化。重复操作并点击「确认执行」。在「操作日志」中依次点击「撤销本批」「确认撤销」，核对两个文件的原值。预览过期或任一变更行有冲突时必须整批停止。跳过行的后续修改应保留。「标签与备注」应保留颜色，持久日志不得含备注正文或撤销快照，重启后历史只读。

- [ ] **F9 · 标签颜色看板** 无选择时分别从「搜索」「合集」打开「标签颜色看板」。准备至少 51 个合成文件，包含多标签文件及无标注文件。先验证空索引，再切换各项「分组方式」，核对每组数量、大小及「全部匹配文件」的去重总计。组合标签、颜色与备注状态，检查无匹配提示及「重置筛选」。跨组跨页多选，进入「批量元数据」确认每条路径只出现一次。取消应保留选择，再确认一次使当前组变空的编辑。核对看板刷新、搜索颜色标记及整批撤销。将一个已选项移出合成索引，再更改另一项的颜色使其不再匹配。确认两项取消选择，其他页有效选择保留。对比原生索引的 Unicode 路径顺序，检查翻页边界的键盘焦点。

- [ ] **D1 · 重复文件清理** 在隔离索引的不同文件夹创建三份相同的 2 MiB 文件。指定优先文件夹，核对保留项和两条废纸篓路径，先取消，再重新预览并确认。占用一个原路径，从操作日志撤销，确认未覆盖，解决冲突后重试。

- [ ] **C1 · 合集动作** 用 301 个合成命中和一个重名冲突，分别模拟两种策略，确认未写入文件。分别执行复制和移动并撤销。启用新路径自动执行后，新增一个匹配文件，重新打开合集，撤销后再打开，确认未重复处理。重启后确认动作保留且处于手动模式。

- [ ] **I2 · 索引健康与范围修复** 暂停合成索引的文件监听。在同一目录依次准备五条记录，分别是已过期的 `live.txt`、已消失的文件、无读取权限的文件、`./live.txt` 和云端占位项。「检查索引」应显示过期、失效、不可读、重复、跳过各 1 条，孤儿条目 0 条。导出两次，核对七项计数、无路径和文件名、第二份另存。先取消一次清理预览，再核对并确认。
  - **通过** 自动复检显示失效、过期均为 0，文件总数为 4，其余计数不变。恢复读取权限，在该目录及其同级目录各新增一份未索引文本文件。「按目录重建…」只预览选定目录树。确认后应能搜到范围内的新文件，`live.txt` 仅 1 条，不可读和重复均为 0，同级目录结果不变。核对所有磁盘文件的字节。另用一组合成数据在确认前修改已预览文件，验证整批回滚。英、简、繁分别复测。
  - **失效路径的重复记录** 同一个已消失文件用 `gone.txt` 和 `./gone.txt` 各建一条索引。报告应为失效 1 条、重复 1 条。批量清理应预览两条记录，确认一次后复检均为 0。手选清理只影响所选写法。

- [ ] **I1 · 索引修复** 使用隔离的合成索引，包含缺失文件、云端记录、根目录外路径、缺少主记录的关联行及同一路径的两种写法。在「设置 → 索引健康 → 检查与修复索引」点击「检查索引」。核对「失效路径」「孤儿条目」「重复记录」，只有失效路径可勾选。点击「核对选择」，先取消一次，再核对并点击「确认清理索引」。核实磁盘内容不变，索引计数减少。在「操作日志 → 索引清理」点击「撤销本批 → 确认撤销」，核对冲突重试和搜索命中恢复。缺失的嵌套根目录本身应被跳过。核对后在同目录模拟 `.report.pdf.icloud`，确认清理整批回滚。改在清理后模拟，确认撤销能恢复其他条目，移除合成占位文件后可重试冲突项。

- [ ] **T1 · 标签与备注** 给两个合成文件写不同备注。批量添加同一标签，重启后按标签筛选，确认原备注均保留。移除一个文件的标签。模拟卷离线再连接，确认记录仍在。验证多选时仅勾选替换并留空保存才会清空备注。
- [ ] **T2 · 修改时间线** 准备超过 80 条大小已知的合成命中，覆盖午夜、周一、月界和夏令时切换。逐时段、逐日核对文件数与字节总数。叠加类型和标签筛选后下钻，验证空交集，再仅清除日期。
- [ ] **T3 · 标签规则** 组合扩展名、字节上下限端点、路径和名称。给其中一项预置标签及备注。停用再启用规则。预览后替换一个命中项，确认应用被阻止。重新预览并应用，逐路径核对。删除规则，模拟卷离线并重启，撤销后核对原有标签与备注。
- [ ] **F3 · 变更订阅** 用全新配置离线启动，确认默认英文。订阅含 `sub/a.txt`、`b.pdf` 的合成索引目录。修改文本、删除 PDF、新增 `sub/c.png`，另在相邻目录改动一次。等索引更新后刷新并重新打开。
  - **通过** 只列出上述三条路径，分别为修改、删除、新增。筛选 `sub` 中的图片，全部标记已看后重启，整个订阅应清空。再改一次 `a.txt`，应只显示本次修改。切换简体和繁体分别复核。
- [ ] **F5 · 智能整理** 在中文系统用全新配置确认默认英文。合成目录中放入 `bill-A.pdf`、`bill-B.pdf`、`bill-C.pdf` 和 `note.txt`。三个 PDF 分别为 3、3、4 字节，修改日期为本地同一天。预先在 `Exact/bill-B.pdf` 放入不同内容。规则 1 设为类型 PDF、扩展名 `pdf`、3–3 字节、起止日期均为当天、文件名包含 `BILL-`，目标为 `Exact`。规则 2 只用正则 `^bill-[A-C][.]pdf$`，目标为 `Other`。停用规则 1 或将其下移，验证三个 PDF 均改用规则 2。恢复顺序并启用，保存后重新打开。
  - **通过** 预览不写入。A 指向 `Exact`，B 命中规则 1 并标记冲突，C 指向 `Other`，文本文件未命中。确认只移动两项，B 的两份文件和文本文件内容不变。从操作日志撤销，逐项核对原路径和字节。另用一组合成数据在预览后占用 C 的目标，确认跳过该项。切换简体、繁体复测。
- [ ] **F4 · 文件夹对比** 用全新配置离线启动并确认默认英文。在两棵合成目录树各准备一组样本，覆盖仅源有的 `sub/a.txt`、源较新、目标较新、同时间不同大小、同大小同时间、仅目标有。对比并确认，再从操作日志撤销。
  - **通过** 预览不写入，六条路径分类准确。只复制前两项，两项冲突和目标独有文件的字节不变。撤销后恢复原树。再次同步后编辑副本，确认撤销跳过该项。切换简体、繁体核对界面。
- [ ] **C2 · 冷文件归档** 索引两份 181 天前修改的合成文档，分别为 4 和 5 字节。另备近期文档、旧图片和未索引文件。选择 180 天、4–5 字节和文档类型。预览、确认、重启并重新打开 `manifest.json`。
  - **通过** 预览显示 2 个文件、9 字节及正确目标。逐项核对 `plan.json`、清单和两个已移动文件的路径、大小、时间。还原前占用一个原路径，确认另一项回到原位，冲突记入日志且两份文件都保留。移开占用文件再试，仅新增还原 1 项。保留清单，核对归档与还原日志及三语界面。
- [ ] **Z2 · ZIP 工作台** 预览两个不同名的合成文件，确认执行后将 ZIP 大小、条目名称及解压字节与预览和源文件核对。分别尝试同名源文件、已占用的 ZIP 文件名，以及安全项后跟 `../outside.txt` 的压缩包。
  - **通过** 预览不写入，三种拒绝场景均保持目标和上级目录不变。把分别含 `x/a.txt`、`y/a.txt` 的两个 ZIP 解压到已有 `a.txt` 的目录。跳过时只保留原件，自动改名生成 `a (2).txt` 和 `a (3).txt`。从共享日志依次撤销解压与打包，核对原目录树和字节。另测撤销前编辑一个输出文件，确认该编辑保留。
- [ ] **Z1 · 浏览 ZIP** 打开超过 50 项的合成 ZIP，核对名称、大小与压缩比。筛选到后续页的条目，取消选择目录，再提取到空目录。核对文件名和内容，重复提取确认不覆盖。检查穿越、绝对路径、链接和超限项均不可提取。
- [ ] **H2 · SHA-256 校验** 为含三个合成文件的目录保存清单并导出到目录外。改一个字节，删除第二个文件，保留第三个文件，再在子目录新增文件。重启应用和导入 JSON 后分别复验。
  - **通过条件**为四类结果各有一条正确路径，操作日志可回看。仅针对选中文件的清单忽略同级新增文件。
- [ ] **F2 · 目录快照** 为隔离合成目录命名并保存快照。分别新增、删除、改变文件大小，连续对比两次，再只修改第四个文件的修改时间并对比。
  - **通过条件**为重复对比保留基线，仅时间变化也列为修改。访达能定位现存文件或仍存在的上级目录。重命名和删除快照后目录不变。

- [ ] **F1 · 文件夹汇总** 在「搜索」重新打开已保存的 `report ext:pdf size:>=1KB`，准备两个同名目录和一个子目录，共超过 80 条合成命中。加载下一页前打开「文件夹汇总」，核对「命中数」「总大小」「最近修改」「目录路径」排序。计数之和应覆盖全部页，按命中数核对占比条。点击目录，翻页确认只显示该层命中，再点「返回全部文件夹」。核对原查询、类型筛选及已保存规则。语义模式按本次返回的建议复核。

- [ ] **F6 · 操作日志** 用隔离合成索引和全新配置确认默认英文。复制两个文件，重命名其中一个，再预览移动但不执行。无需勾选文件，打开「搜索 → 操作日志」。按「操作」筛选，起止日期均选今天。对重命名批次点击「撤销本批 → 确认撤销」。重启后再向不同目录完成 21 批小文件复制。
  - **通过** 取消的预览未入账，路径与数量准确，撤销更新原批次。重启后旧记录只读，再次重启仅保留最近 20 批。
- [ ] **L2 · 存储空间分析** 在隔离索引根目录准备合成文件 `one/a.pdf`（60 MiB）、`one/b.mp4`（90 MiB）和 `two/c.pdf`（10 MiB）。索引完成后将第一个 PDF 的访问时间设为早于视频，确保没有 Lumen 打开记录。分别从「搜索」与「大文件」打开「存储空间分析」，选该根目录和 50 MiB 阈值。定位文件前核对两榜。把两个大文件加入「清理候选」，移出一个后清空候选列表。刷新期间切回搜索。
  - **通过** 总计 160 MiB，文件夹分别为 150 和 10 MiB，PDF 共 70 MiB。最大文件是视频，最久未访问的是 60 MiB 的 PDF。候选预览共 150 MiB。访达定位正确，搜索可用，无文件被移动或删除。
- [ ] **L1 · 大文件** 在带有「清理助手」的构建中，为隔离测试目录中的两个合成文件建立索引。让 `film.mp4` 恰好为 1 MiB，`notes.pdf` 为 2 MiB。打开「大文件 → 清理助手」，设为 1 MiB 后点击「扫描索引」。只勾选这两个文件，点击「核对所选文件」，检查两条路径后点击「确认移入废纸篓」。保留废纸篓内容。在视频原路径新建一个测试文件。打开「操作日志」，点击「撤销本批 → 确认撤销」，重命名新文件后重试撤销。
  - **通过条件**为出现两个类型分组，预估共 3 MiB，核对时文件未移动，首次撤销只恢复 PDF，重试后视频恢复且未覆盖任何文件。
- [ ] **Q1 · 筛选写法** 完成 L1 后打开「搜索 → ?」。在两个窗口分别输入 `film type:video ext:.MP4 size:>1MB date:7d`，再把 `>` 改为 `>=`。输入 `film date:0d`，点击「选中第 6 个字符处的错误」。将包含等值的有效查询分别保存为搜索和智能合集。重新打开两者和旧规则 `film kind:video >=1mb`。
  - **通过条件**为新建的 1 MiB 样本仅在包含等值时命中，错误按钮准确选中 `date:0d`，重开的三条规则都能找到样本。
- [ ] **Q2 · 仅正文** 在路径不含 `cat` 的隔离目录索引三个合成文件。`note.txt` 写入 `CAT catfish cat_2 cat`，`cat.txt` 写入 `sky`，`binary.txt` 写入 `cat` 后跟一个空字节。断网，开启两个开关，搜索 `cat ext:txt`。
  - **通过条件** 仅返回 `note.txt`，片段等于整行且只高亮末词。切到「名称与文件夹」只返回 `cat.txt` 且无正文片段。
- [ ] **Q3 · 查询构建器** 索引合成文件 `Orbit.docx`、`Orbit.pdf` 和 `Orbit.txt`。在「查询构建器」输入 `AND(name:"Orbit", OR(ext:"docx", ext:"pdf"), NOT(tag:"Done"))`，点击「保存并搜索」。用「编辑」重开，删除 PDF 条件，点击「更新并搜索」。
  - **通过** 命中数从两项变成一项。原保存条目重开后保留修改，空分组不能运行。
- [ ] **F10 · 结果分诊看板** 恢复 Q3 的两条结果。在「结果分诊看板」勾选两项，按 `2` 标为「保留」，再将一项标为「归档」。重开后分别筛选两列，选中两项，用「添加标签」添加 `Demo`。依次点击「撤销整批标签」和「撤销整批」。
  - **通过** 重开保留两项状态。撤销先恢复原有标签，再让两张卡片回到保留列。文件路径及内容不变。
- [ ] **F11 · 文本文件对比** 对比合成文本 `a b\nold\n` 与 `ab\nnew`，勾选「忽略空白」「只看差异」，点击「保存对比报告」。再用末词不同、单侧多 700 个前导空格的超长行复测。
  - **通过** 第一组只有第 2 行计为修改，显示末尾无换行标记，报告保留双方首行。长行预览显示两侧不同的末词，报告保留全文。
- [ ] **F12 · 文件权限审计** 勾选本人拥有、单一硬链接的三个合成文件，权限分别为 `0444`、`0666`、`0000`。再用「选择目录…」扫描包含这些文件和指向其他合成目录的符号链接的目录。依次点击「查看修复计划」「预演整批修复」「整批撤销」。
  - **通过** 不跟随链接。建议权限依次为 `0644`、`0664`、`0600`，撤销后恢复三项原始显示。磁盘权限全程不变。

- [ ] **R1 · 批量重命名** 预先创建占名文件 `run-DRAFT_A-007.txt`。依次勾选合成文件 `Memo_A.txt`、`Memo_B.txt`，将 `Memo` 替换为 `draft`，转大写，序号从 7 开始补足三位，前缀设为 `run-`。试加非法斜杠再删除。
  - **通过条件** 斜杠有明确提示。占名文件未动，第二行保留 `008`。确认可执行项，关闭对话框，从工具栏撤销。比对原名和字节。在不区分大小写的卷上另测仅改大小写及撤销，索引不应重复。
- [ ] **R2 · 批量重命名** 依次勾选本地修改日期均为 2024 年 2 月 29 日的 `Art/Img_12-A.JPG` 和 `Art/Img_34-B.JPG`。开启「正则表达式」，查找 `^Img_([0-9]+)-([A-Z])$`，替换为 `$2_$1`，选择小写、`YYYYMMDD`，从 9 开始补足两位。「名称模板（可选）」填 `{parent}_{modified}_{seq}_{name}`。检查预览，点击「应用重命名」，关闭后重新打开「撤销重命名」恢复两项。
  - **通过条件** 确认前原件未动。预览与磁盘名称均为 `Art_20240229_09_a_12.JPG` 和 `Art_20240229_10_b_34.JPG`。撤销后名称和字节均恢复。无效组号 `$3` 会阻止确认。
- [ ] **G1 · 关联文件** 在同一目录索引合成文件 `Orbit brief.docx`、`Orbit brief.pdf` 和 `Agenda.md`，另一个目录放 `Orbit brief-export.png`。只勾选 DOCX，在「关联文件」切换「同名不同格式」「派生与导出」「同一目录」。对 PDF 点击「在访达中显示」「查看关联」，再点「返回」。对 PNG 点击「打开」。
  - **通过条件** 共 3 条不同路径，三类计数为 1、2、2。从 PDF 能看到可能的来源，返回恢复筛选。访达选中 PDF，PNG 成功打开，关闭面板后仍选中 DOCX。
- [ ] **O1 · Vision OCR** 开启正文搜索，关闭“识别图片里的文字”。放入小型本地图片 `sample.png` 和无文字层的 `sample.pdf`，画面都用大字写 `ORCHID`。等 `name:sample` 搜到两者后，搜索 `ORCHID`。开启 OCR，等读取结束后复查。
  - **通过条件**为起初两者都不命中正文，识别后都命中，`name:ORCHID` 仍为零条。
- [ ] **E1 · 按意思搜索（测试版）** 创建 [E1](#e1) 的四个样本。开启按意思搜索，允许 macOS 按需下载模型，查看 `embed-info`，等索引完成后分别搜索 `housing lease` 和 `租房合同`。
  - **通过条件**为每次都能找到同语种租房文件，且排在任何命中的食谱之前。关闭语义搜索后 `name:stay` 应找到两个租房文件。显示 `none` 的语种记为阻塞。
- [ ] **A1 · VoiceOver** 开启 VoiceOver，在三种语言下分别用两个窗口搜索 `name:stay`，用 ↑/↓、Tab 和 Shift-Tab 导航。在快速搜索中分三次输入同一查询，分别测试 `⌘ Return`、`⌘O` 和连按两次 `Esc`。
  - **通过条件**为能听到搜索框和选中文件的名称，朗读跟随选择，Tab 可自由移动焦点。`⌘ Return` 在 Finder 中定位文件，`⌘O` 在主窗口显示查询。第一次按 `Esc` 清空查询，第二次关闭小窗。
- [ ] **A2 · 显示** 开启减少动态效果和增强对比度，在两个窗口重复键盘导航。
  - **通过条件**为焦点和选中状态可区分，过渡动效减少，控件仍可读。恢复辅助功能设置。

### 更新与 Homebrew

升级和 Homebrew 分别使用独立、干净的安装环境。等对应版本发布后再测，仅有预览 DMG 时两项均不能判为通过。

- [ ] **U1 · 仅检查** 在当前发布版先断网再联网，各点一次“立即检查”。
  - **通过条件**为手动检查先提示连接错误，随后提示已是最新版本，两次都不改变安装版本。
- [ ] **U2 · 升级** 在上一发布版保存语言并收录样本。确认 `latest.json` 中两种 Mac 架构均指向对应标签的 `Lumen_universal.app.tar.gz`，签名与发布的 `.sig` 一致。关闭自动检查，重启后观察超过一分钟。开启自动检查，等提示出现后点“稍后”，再点“立即检查”和“更新并重启”。
  - **通过条件**为仅在开启检查后自动提示，点“稍后”保留旧版本，仅明确确认后才安装，重启后版本正确、语言保留且样本仍可搜。再跑 [CLI](#cli)。
- [ ] **B1 · Homebrew** 当前 [Cask](../Casks/lumen-finder.rb) 标为 0.9.2，摘要仍属于上一版 DMG。发布版本和 SHA-256 与 D1 一致前记为**阻塞**。之后在干净的 Mac 上运行 [B1](#b1) 并复测 D2。
  - **通过条件**为 Homebrew 校验下载成功，应用能启动，`PATH` 中的命令也通过同一套 CLI 检查。

## 繁體中文

[README 已知限制](../README.zh-CN.md#已知限制) · [發佈流程](releasing.md#繁體中文) · [版本說明](release-notes-v0.9.2.md)

**全部案例待驗。** 在執行 macOS 11 或以上版本的實機安裝並執行 Tauri/WebKit App。Apple 晶片和 Intel 分開記錄。CI、瀏覽器預覽和檔案監看模擬均無法取代實機結果。

每個建置保留一份記錄，填寫 `日期 / 建置或提交 / macOS / 晶片 / 語言 / 案例編號 / 結果 / 實際現象 / 去識別化證據`。只有觀察到預期結果才勾選。結果不符記為**失敗**，缺少硬體、模型或發佈檔案記為**受阻**。隱去個人路徑、檔案內容和憑證。

### 安裝與啟動

使用系統語言為中文的全新測試帳號，確認這台 Mac 沒有安裝其他 Lumen 版本。執行 D2 時一併觀察 M1。在對應建置版本的儲存庫根目錄執行指令，準備 Node.js 22.7+ 和 macOS 開發工具。保留下載檔案的隔離標記。

- [ ] **D1 · DMG** 將候選版本下載到 `~/Downloads`，執行 [D1](#d1) 並與可信任的建置記錄比對 SHA-256。任一檢查失敗就停止。用 Finder 開啟 DMG，將 `Lumen.app` 拖入 `/Applications` 後退出映像檔。
  - **通過條件**為摘要一致、映像檔驗證成功，退出 DMG 後仍能存取安裝副本。
- [ ] **S1 · App 套件** 對已安裝的副本執行 [S1](#s1)。
  - **通過條件**為主程式、CLI 和 OCR 輔助程式均可執行且包含 arm64 和 x86_64，嚴格驗證簽章成功，簽署身分與建置記錄一致。臨時簽署需單獨註明。
- [ ] **S2 · Developer ID 與公證** 核對 S1 的身分並執行 [S2](#s2)。
  - **通過條件**為 Developer ID Application 身分符合預期、App 隨附的公證票證有效且 Gatekeeper 接受。臨時簽署或手動放行不能算通過 S2。
- [ ] **D2 · 首次啟動** 在 Finder 中開啟已安裝的 App，結束後重新開啟，再執行 [CLI](#cli)。
  - **通過條件**為無須手動放行即可開啟可操作的視窗，重新啟動後只有一個執行個體，版本、說明、JSON 和 Alfred 檢查均通過。單獨記錄 macOS 攔截提示。

### 選單與即時索引

新增 `~/Lumen-QA/Files` 並只掃描這個資料夾。關閉自動收錄外接硬碟、iCloud 和雲端同步資料夾的選項。接上電源，關閉低耗電模式，繼續背景工作，等待首次掃描結束。只使用非空白的測試檔案，O1 和 E1 的樣本也放在此資料夾。

- [ ] **M1 · 語言** 在中文系統上沒有已存設定時首次啟動，在設定中依序切換简体中文、繁體中文和 English，每次都結束並重新開啟。
  - **通過條件**為首次介面是英文，主視窗、快速搜尋和選單列四個選單項目隨選擇切換，重新啟動後保留。
- [ ] **M2 · 選單操作** 啟用「快捷鍵開啟小窗」，在 Finder 中分別按一下選單列圖像、按 `⌥ Space`，在查詢為空時按 Esc 收起小窗。在圖像上按右鍵，依序試用快速搜尋、連續兩次開啟 Lumen、立即重新掃描、結束 Lumen。
  - **通過條件**為小窗取得焦點，第二次開啟時主視窗仍顯示，掃描啟動且 App 能結束。重新開啟後繼續 W1。
- [ ] **W1 · FSEvents** 新增 `Café.txt`，變更大小，重新命名，再移到垃圾桶。每個步驟後搜尋，不手動重新掃描。
  - **通過條件**為大小和名稱與 Finder 一致，只有一筆目前的路徑，刪除後結果消失。
- [ ] **W2 · 事件風暴** 執行一次 [W2](#w2)，待活動結束搜尋 `name:lfburst`，再手動重新掃描比對。
  - **通過條件**為介面可回應，前後總數均為 10,000，首尾檔案都在。記錄有無自動重新掃描。大量寫入本身無法證明系統遺失了事件。繼續之前將產生的 `burst` 資料夾移出掃描範圍。
- [ ] **W3 · 睡眠喚醒** 記下上次掃描時間，讓 Mac 睡眠至少 45 秒，喚醒後新增 `awake.txt`。
  - **通過條件**為可觀察到自動掃描或上次掃描時間更新，且無須手動重新整理即可搜到新檔案。
- [ ] **W4 · 監看失敗** 收錄一個測試檔案。暫時禁止測試帳號存取專用上層資料夾 `~/Lumen-QA` 並重新掃描，恢復權限後再重新掃描。
  - **通過條件**為所有監看均未註冊時顯示「無法監看檔案變化」（`watch_failed`），已有記錄保留，恢復後警告消失且新增檔案自動出現。若仍有監看註冊成功，失敗情境記為受阻。
- [ ] **V1 · 同名重新掛載** 開啟外接硬碟選項，接上測試卷宗並收錄 `return.txt`。安全退出，離線重新掃描並嘗試開啟結果。以原路徑重新掛載，新增 `back.txt`。
  - **通過條件**為離線時仍能搜到舊檔案，標示「未連線」且開啟時提示重新連接，掛載後無須手動重新掃描即可看到兩個線上檔案，各一筆。
- [ ] **V2 · 異名重新掛載** 關閉外接硬碟選項，手動加入測試卷宗上的資料夾。退出後在卷宗離線時重新啟動 Lumen。在另一台 Mac 上為卷宗重新命名，接回後再開啟外接硬碟選項。
  - **通過條件**為原設定路徑保持離線，新路徑只在納入範圍後出現，開啟的是正確檔案。恢復卷宗名稱和設定。

### 搜尋與輔助使用

- [ ] **F7 · 工作區工作階段** 用全新設定確認預設英文，切換繁體中文。使用兩頁合成檔案，每頁各選一項，設定篩選、排序、分組並展開兩個面板。儲存、重新命名、還原並核對路徑。變更選取項目後重啟，確認還原最新選取項目且已命名快照不變。關閉啟動還原，確認刪除已命名工作階段後再次重啟。

F8 和 F9 的編輯流程、選取項目變更、Unicode 排序與換頁邊界焦點已通過自動化驗證。兩項均待 macOS 實機驗收。

- [ ] **F8 · 批次中繼資料** 在「搜尋」中選取兩個標籤、備註與顏色不同的合成檔案。開啟「批次中繼資料」，增刪標籤、附加備註並設定顏色。按「預覽變更」核對兩個路徑與原值，取消後確認標註與記錄均未改變。重複操作並按「確認執行」。在「操作記錄」中依序按「復原本批」「確認復原」，核對兩個檔案的原值。預覽過期或任一變更項目有衝突時必須整批停止。略過項目的後續修改應保留。「標籤與備註」應保留顏色，持久記錄不得含備註內容或復原快照，重新啟動後歷史記錄唯讀。

- [ ] **F9 · 標籤顏色看板** 未選取檔案時分別從「搜尋」「合集」開啟「標籤顏色看板」。準備至少 51 個合成檔案，包含多標籤檔案及無標註檔案。先驗證空索引，再切換各項「分組方式」，核對每組數量、大小及「所有符合的檔案」去除重複後的總計。搭配標籤、顏色與備註狀態，檢查無符合項目的提示及「重設篩選」。跨組跨頁多選，進入「批次中繼資料」確認每個路徑只出現一次。取消應保留選取項目，再確認一次使目前群組清空的編輯。核對看板重新整理、搜尋顏色標記及整批復原。將一個已選項目移出合成索引，再變更另一項的顏色使其不再符合條件。確認兩項均已取消選取，其他頁仍符合條件的選取項目保留。比對原生索引的 Unicode 路徑順序，檢查換頁邊界的鍵盤焦點。

- [ ] **D1 · 重複檔案清理** 在隔離索引的不同資料夾建立三份相同的 2 MiB 檔案。指定優先資料夾，核對保留項目和兩條垃圾桶路徑，先取消，再重新預覽並確認。佔用一個原路徑，從操作記錄復原，確認未覆寫，排除衝突後重試。

- [ ] **C1 · 合集動作** 用 301 個合成相符項目和一個同名衝突，分別模擬兩種策略，確認未寫入檔案。分別執行複製和移動並復原。啟用新路徑自動執行後，新增一個相符檔案，重新開啟合集，復原後再開啟，確認未重複處理。重新啟動後確認動作保留且處於手動模式。

- [ ] **I2 · 索引健康與範圍修復** 暫停合成索引的檔案監看。在同一資料夾依序準備五筆記錄，分別是已過期的 `live.txt`、已遺失的檔案、無讀取權限的檔案、`./live.txt` 和雲端佔位項目。「檢查索引」應顯示過期、失效、無讀取權限、重複、略過各 1 筆，孤兒項目 0 筆。匯出兩次，核對七項計數、無路徑和檔名、第二份另存。先取消一次清理預覽，再核對並確認。
  - **通過** 自動複檢顯示失效、過期均為 0，檔案總數為 4，其餘計數不變。恢復讀取權限，在該資料夾及其同層資料夾各新增一份未索引文字檔。「依資料夾重建…」只預覽選定資料夾樹。確認後應能找到範圍內的新檔案，`live.txt` 僅 1 筆，無讀取權限和重複均為 0，同層資料夾結果不變。核對所有磁碟檔案的位元組。另用一組合成資料在確認前修改已預覽檔案，驗證整批回復。英、簡、繁分別複測。
  - **失效路徑的重複記錄** 同一個已遺失檔案用 `gone.txt` 和 `./gone.txt` 各建一筆索引。報告應為失效 1 筆、重複 1 筆。批次清理應預覽兩筆記錄，確認一次後複檢均為 0。手動選取清理只影響所選寫法。

- [ ] **I1 · 索引修復** 使用隔離的合成索引，包含遺失檔案、雲端記錄、根目錄外的路徑、缺少主記錄的關聯資料及同一路徑的兩種寫法。在「設定 → 索引健康 → 檢查與修復索引」按「檢查索引」。核對「失效路徑」「孤兒項目」「重複記錄」，只有失效路徑可勾選。按「核對選取項目」，先取消一次，再核對並按「確認清理索引」。確認磁碟內容不變，索引筆數減少。在「操作記錄 → 索引清理」按「復原本批 → 確認復原」，確認衝突可重試且搜尋結果已復原。遺失的巢狀根目錄本身應略過。核對後在同一資料夾模擬 `.report.pdf.icloud`，確認清理時整批回復。改在清理後模擬，確認復原可處理其他項目，移除合成佔位檔案後可重試衝突項目。

- [ ] **T1 · 標籤與備註** 為兩個合成檔案寫入不同備註。批次新增同一標籤，重新啟動後依標籤篩選，確認原備註均保留。移除其中一個檔案的標籤。模擬卷宗離線再連接，確認記錄仍在。驗證多選時僅勾選取代並留空儲存才會清空備註。
- [ ] **T2 · 修改時間軸** 準備超過 80 筆大小已知的合成結果，涵蓋午夜、週一、月界與日光節約時間切換。逐時段、逐日核對檔案數與位元組總數。搭配類型和標籤篩選後點選群組，驗證空交集，再只清除日期。
- [ ] **T3 · 標籤規則** 組合副檔名、位元組上下限端點、路徑和名稱。為其中一項預設標籤與備註。停用再啟用規則。預覽後替換一筆符合的項目，確認無法套用。重新預覽並套用，逐一路徑核對。刪除規則，模擬磁碟區離線並重新啟動，復原後核對原有標籤與備註。
- [ ] **F3 · 變更訂閱** 使用全新設定離線啟動，確認預設英文。訂閱含 `sub/a.txt`、`b.pdf` 的合成索引目錄。修改文字、刪除 PDF、新增 `sub/c.png`，另在相鄰目錄變更一次。等索引更新後重新整理並重新開啟。
  - **通過** 只列出上述三條路徑，分別為修改、刪除、新增。篩選 `sub` 中的圖片，全部標記已讀後重新啟動，整個訂閱應清空。再改一次 `a.txt`，應只顯示本次修改。切換簡體和繁體分別複核。
- [ ] **F5 · 智慧整理** 在中文系統用全新設定確認預設英文。合成資料夾中放入 `bill-A.pdf`、`bill-B.pdf`、`bill-C.pdf` 和 `note.txt`。三個 PDF 分別為 3、3、4 位元組，修改日期為本機同一天。預先在 `Exact/bill-B.pdf` 放入不同內容。規則 1 設為類型 PDF、副檔名 `pdf`、3–3 位元組、起訖日期均為當天、檔名包含 `BILL-`，目標為 `Exact`。規則 2 只用規則運算式 `^bill-[A-C][.]pdf$`，目標為 `Other`。停用規則 1 或將其下移，驗證三個 PDF 均改用規則 2。還原順序並啟用，儲存後重新開啟。
  - **通過** 預覽不寫入。A 指向 `Exact`，B 符合規則 1 並標示衝突，C 指向 `Other`，文字檔未符合。確認只移動兩項，B 的兩份檔案和文字檔內容不變。從操作記錄復原，逐項核對原路徑和位元組。另用一組合成資料在預覽後佔用 C 的目標，確認略過該項。切換簡體、繁體複測。
- [ ] **F4 · 資料夾比對** 用全新設定離線啟動並確認預設英文。在兩棵合成目錄樹各準備一組樣本，涵蓋僅來源有的 `sub/a.txt`、來源較新、目標較新、時間相同但大小不同、大小和時間相同、僅目標有。比對並確認，再從操作記錄復原。
  - **通過** 預覽不寫入，六條路徑分類準確。只複製前兩項，兩項衝突和目標獨有檔案的位元組不變。復原後還原原目錄樹。再次同步後編輯副本，確認復原略過該項。切換簡體、繁體核對介面。
- [ ] **C2 · 冷檔案封存** 索引兩份 181 天前修改的合成文件，分別為 4 和 5 位元組。另備近期文件、舊圖片和未索引檔案。選擇 180 天、4–5 位元組和文件類型。預覽、確認、重新啟動並重新開啟 `manifest.json`。
  - **通過** 預覽顯示 2 個檔案、9 位元組及正確目標。逐項核對 `plan.json`、清單和兩個已移動檔案的路徑、大小、時間。還原前佔用一個原路徑，確認另一項回到原位，衝突寫入記錄且兩份檔案都保留。移開佔用檔案再試，僅新增還原 1 項。保留清單，核對封存與還原記錄及三語介面。
- [ ] **Z2 · ZIP 工作台** 預覽兩個不同名的合成檔案，確認執行後將 ZIP 大小、項目名稱及解壓縮位元組與預覽和來源檔案核對。分別嘗試同名來源檔案、已占用的 ZIP 檔名，以及安全項目後接 `../outside.txt` 的壓縮檔。
  - **通過** 預覽不寫入，三種拒絕情境均保持目標和上層目錄不變。把分別含 `x/a.txt`、`y/a.txt` 的兩個 ZIP 解壓縮到已有 `a.txt` 的目錄。略過時只保留原件，自動重新命名產生 `a (2).txt` 和 `a (3).txt`。從共用記錄依序復原解壓縮與打包，核對原目錄樹和位元組。另測復原前編輯一個輸出檔案，確認該編輯保留。
- [ ] **Z1 · 瀏覽 ZIP** 開啟超過 50 項的合成 ZIP，核對名稱、大小與壓縮比。篩選到後續頁面的項目，取消選擇資料夾，再解壓縮至空資料夾。核對檔名與內容，重複操作確認不覆寫。檢查路徑穿越、絕對路徑、連結與超限項目均無法解壓縮。
- [ ] **H2 · SHA-256 校驗** 為含三個合成檔案的資料夾儲存清單，匯出到資料夾外。改一個位元組，刪除第二個檔案，保留第三個檔案，再於子資料夾新增檔案。重新啟動應用程式及匯入 JSON 後分別複驗。
  - **通過條件**為四類結果各有一筆正確路徑，操作記錄可供查閱。只針對所選檔案的清單忽略同層新增檔案。
- [ ] **F2 · 資料夾快照** 為隔離的合成資料夾命名並儲存快照。分別新增、刪除、改變檔案大小，連續比對兩次，再只變更第四個檔案的修改時間並比對。
  - **通過條件**為重複比對保留基準，只變更時間也列為修改。Finder 能定位現有檔案或仍存在的上層資料夾。重新命名及刪除快照後資料夾不變。

- [ ] **F1 · 資料夾彙總** 在「搜尋」重新開啟已儲存的 `report ext:pdf size:>=1KB`，準備兩個同名資料夾與一個子資料夾，共超過 80 筆合成結果。載入下一頁前開啟「資料夾彙總」，核對「符合筆數」「總大小」「最近修改」「資料夾路徑」排序。筆數總和應涵蓋所有頁面，依符合筆數核對占比條。點選資料夾，翻頁確認只顯示該層結果，再按「返回所有資料夾」。核對原查詢、類型篩選與已儲存規則。語意模式依本次傳回的建議複驗。

- [ ] **F6 · 操作記錄** 使用隔離合成索引和全新設定確認預設英文。複製兩個檔案，重新命名其中一個，再預覽移動但不執行。無須勾選檔案，開啟「搜尋 → 操作記錄」。依「操作」篩選，開始與結束日期均選今天。對重新命名批次按「復原本批 → 確認復原」。重新啟動後再向不同資料夾完成 21 批小檔案複製。
  - **通過** 取消的預覽未寫入，路徑與數量正確，復原更新原批次。重新啟動後舊記錄唯讀，再次啟動僅保留最近 20 批。
- [ ] **L2 · 儲存空間分析** 在隔離索引根目錄準備合成檔案 `one/a.pdf`（60 MiB）、`one/b.mp4`（90 MiB）及 `two/c.pdf`（10 MiB）。索引完成後將第一個 PDF 的存取時間設為早於影片，確認沒有 Lumen 開啟記錄。分別從「搜尋」與「大檔案」開啟「儲存空間分析」，選取該根目錄與 50 MiB 門檻。定位檔案前核對兩份排行。將兩個大檔案加入「清理候選」，移出一個後清空候選清單。重新分析期間切回搜尋。
  - **通過** 合計 160 MiB，資料夾分別為 150 與 10 MiB，PDF 共 70 MiB。最大檔案是影片，最久未存取的是 60 MiB 的 PDF。候選預覽共 150 MiB。Finder 定位正確，搜尋可用，沒有檔案被移動或刪除。
- [ ] **L1 · 大檔案** 在具有「清理助理」的版本中，為隔離測試資料夾中的兩個合成檔案建立索引。讓 `film.mp4` 剛好為 1 MiB，`notes.pdf` 為 2 MiB。開啟「大檔案 → 清理助理」，設為 1 MiB 後按一下「掃描索引」。只勾選這兩個檔案，按一下「核對所選檔案」，檢查兩條路徑後按一下「確認移至垃圾桶」。保留垃圾桶內容。在影片原始路徑新增測試檔案。開啟「操作記錄」，按一下「復原本批 → 確認復原」，重新命名新檔案後再試一次。
  - **通過條件**為出現兩個類型群組，預估共 3 MiB，核對時檔案尚未移動，第一次只復原 PDF，重試後影片復原且未覆寫任何檔案。
- [ ] **Q1 · 篩選寫法** 完成 L1 後開啟「搜尋 → ?」。在兩個視窗分別輸入 `film type:video ext:.MP4 size:>1MB date:7d`，再把 `>` 改成 `>=`。輸入 `film date:0d`，按一下「選取第 6 個字元的錯誤」。將包含等值的有效查詢分別儲存為搜尋和智慧合集。重新開啟兩者與舊規則 `film kind:video >=1mb`。
  - **通過條件**為新建的 1 MiB 樣本僅在包含等值時符合條件，錯誤按鈕準確選取 `date:0d`，重新開啟的三條規則都能找到樣本。
- [ ] **Q2 · 僅內文** 在路徑不含 `cat` 的隔離資料夾索引三個合成檔案。`note.txt` 寫入 `CAT catfish cat_2 cat`，`cat.txt` 寫入 `sky`，`binary.txt` 寫入 `cat` 後接一個空位元組。中斷網路，開啟兩個選項，搜尋 `cat ext:txt`。
  - **通過條件** 只列出 `note.txt`，片段等於整行且只有最後一個字醒目顯示。切到「名稱與資料夾」只列出 `cat.txt` 且無內文片段。
- [ ] **Q3 · 查詢建構器** 為合成檔案 `Orbit.docx`、`Orbit.pdf` 和 `Orbit.txt` 建立索引。在「查詢建構器」輸入 `AND(name:"Orbit", OR(ext:"docx", ext:"pdf"), NOT(tag:"Done"))`，按一下「儲存並搜尋」。用「編輯」重新開啟，移除 PDF 條件，按一下「更新並搜尋」。
  - **通過** 符合筆數從兩筆變成一筆。重新開啟原儲存項目後保留變更，空群組無法執行。
- [ ] **F10 · 結果分診看板** 還原 Q3 的兩筆結果。在「結果分診看板」勾選兩項，按 `2` 標為「保留」，再將一項標為「封存」。重新開啟後分別篩選兩欄，選取兩項，用「新增標籤」加入 `Demo`。依序按一下「復原整批標籤」和「復原整批」。
  - **通過** 重新開啟後保留兩項狀態。復原時先還原原有標籤，再讓兩張卡片回到保留欄。檔案路徑及內容不變。
- [ ] **F11 · 比較文字檔** 比較合成文字 `a b\nold\n` 與 `ab\nnew`，勾選「忽略空白」「只顯示差異」，按「儲存比較報告」。再用末詞不同、單側多 700 個前置空格的超長行複測。
  - **通過** 第一組只有第 2 行計為修改，顯示結尾沒有換行的標記，報告保留雙方首行。長行預覽顯示兩側不同的末詞，報告保留全文。
- [ ] **F12 · 檔案權限稽核** 勾選自己擁有、單一硬連結的三個合成檔案，權限依序為 `0444`、`0666`、`0000`。再用「選擇資料夾…」掃描包含這些檔案及指向其他合成資料夾之符號連結的資料夾。依序按「檢視修復計畫」「預演整批修復」「整批復原」。
  - **通過** 不跟隨連結。建議權限依序為 `0644`、`0664`、`0600`，復原後還原三項原始顯示。磁碟權限全程不變。

- [ ] **R1 · 批次重新命名** 預先建立占用名稱的檔案 `run-DRAFT_A-007.txt`。依序勾選合成檔案 `Memo_A.txt`、`Memo_B.txt`，將 `Memo` 取代為 `draft`，轉大寫，序號從 7 開始補足三位，前綴設為 `run-`。試加無效斜線再刪除。
  - **通過條件** 斜線有明確提示。占用名稱的檔案未變更，第二列保留 `008`。確認可執行項目，關閉對話框，從工具列復原。比對原名與位元組。在不區分大小寫的卷宗另測只改大小寫及復原，索引不應重複。
- [ ] **R2 · 批次重新命名** 依序勾選本機修改日期均為 2024 年 2 月 29 日的 `Art/Img_12-A.JPG` 和 `Art/Img_34-B.JPG`。開啟「正規表示式」，尋找 `^Img_([0-9]+)-([A-Z])$`，取代為 `$2_$1`，選擇小寫、`YYYYMMDD`，從 9 開始補足兩位。「名稱範本（選填）」填入 `{parent}_{modified}_{seq}_{name}`。檢查預覽，按一下「套用重新命名」，關閉後重新開啟「復原重新命名」還原兩項。
  - **通過條件** 確認前原檔未變動。預覽與磁碟名稱均為 `Art_20240229_09_a_12.JPG` 和 `Art_20240229_10_b_34.JPG`。復原後名稱及位元組均還原。無效群組編號 `$3` 會阻止確認。
- [ ] **G1 · 關聯檔案** 在同一資料夾索引合成檔案 `Orbit brief.docx`、`Orbit brief.pdf` 和 `Agenda.md`，另一資料夾放 `Orbit brief-export.png`。只勾選 DOCX，在「關聯檔案」切換「同名不同格式」「衍生與匯出」「同一資料夾」。對 PDF 按一下「在 Finder 中顯示」「檢視關聯」，再按「返回」。對 PNG 按一下「開啟」。
  - **通過條件** 共 3 條不同路徑，三類計數為 1、2、2。從 PDF 能看到可能的來源，返回後還原篩選條件。Finder 選取 PDF，PNG 成功開啟，關閉面板後仍選取 DOCX。
- [ ] **O1 · Vision OCR** 開啟正文搜尋，關閉「識別圖片裡的文字」。放入小型本機圖片 `sample.png` 和沒有文字層的 `sample.pdf`，畫面都用大字寫 `ORCHID`。等 `name:sample` 搜到兩者後，搜尋 `ORCHID`。開啟 OCR，等讀取結束後複查。
  - **通過條件**為起初兩者都不符合正文搜尋，辨識後都符合，`name:ORCHID` 仍為零筆。
- [ ] **E1 · 按意思搜尋（測試版）** 建立 [E1](#e1) 的四個樣本。開啟按意思搜尋，允許 macOS 視需要下載模型，查看 `embed-info`，等索引完成後分別搜尋 `housing lease` 和 `租房合同`。
  - **通過條件**為每次都能找到同語言的租屋檔案，且排在任何符合的食譜之前。關閉語意搜尋後 `name:stay` 應找到兩個租屋檔案。顯示 `none` 的語言記為受阻。
- [ ] **A1 · VoiceOver** 開啟 VoiceOver，在三種語言下分別用兩個視窗搜尋 `name:stay`，用 ↑/↓、Tab 和 Shift-Tab 導覽。在快速搜尋中分三次輸入同一查詢，分別測試 `⌘ Return`、`⌘O` 和連按兩次 `Esc`。
  - **通過條件**為能聽到搜尋欄和所選檔案的名稱，朗讀跟隨選取項目，Tab 可自由移動焦點。`⌘ Return` 在 Finder 中定位檔案，`⌘O` 在主視窗顯示查詢。第一次按 `Esc` 清空查詢，第二次關閉小窗。
- [ ] **A2 · 顯示** 開啟減少動態效果和增加對比，在兩個視窗重複鍵盤導覽。
  - **通過條件**為焦點和選取狀態可區分，過渡動態效果減少，控制項仍可讀。恢復輔助使用設定。

### 更新與 Homebrew

升級和 Homebrew 分別使用獨立、乾淨的安裝環境。等對應版本發佈後再測，僅有預覽 DMG 時兩項均不能判為通過。

- [ ] **U1 · 僅檢查** 在目前發佈版先離線再連線，各按一次「立即檢查」。
  - **通過條件**為手動檢查先提示連線錯誤，隨後提示已是最新版本，兩次都不改變安裝版本。
- [ ] **U2 · 升級** 在上一發佈版儲存語言並收錄樣本。確認 `latest.json` 中兩種 Mac 架構均指向對應標籤的 `Lumen_universal.app.tar.gz`，簽章與發佈的 `.sig` 一致。關閉自動檢查，重新啟動後觀察超過一分鐘。開啟自動檢查，等提示出現後按「稍後」，再按「立即檢查」和「更新並重新啟動」。
  - **通過條件**為僅在開啟檢查後自動提示，按「稍後」保留舊版本，僅明確確認後才安裝，重新啟動後版本正確、語言保留且樣本仍可搜到。再執行 [CLI](#cli)。
- [ ] **B1 · Homebrew** 目前 [Cask](../Casks/lumen-finder.rb) 標示為 0.9.2，摘要仍屬於上一版 DMG。發佈版本和 SHA-256 與 D1 一致前記為**受阻**。之後在乾淨的 Mac 上執行 [B1](#b1) 並複測 D2。
  - **通過條件**為 Homebrew 驗證下載成功，App 能啟動，`PATH` 中的指令也通過同一套 CLI 檢查。

## Commands

Run each block only at its matching step. · 仅在对应步骤执行各组命令。 · 僅在對應步驟執行各組指令。

### D1

```sh
dmg="$HOME/Downloads/Lumen_0.9.2_universal.dmg"
shasum -a 256 "$dmg" && hdiutil verify "$dmg"
```

### S1

```sh
(
  set -eu
  app=/Applications/Lumen.app
  main=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$app/Contents/Info.plist")
  for exe in "$main" lumen lumen-ocr; do
    executable="$app/Contents/MacOS/$exe"
    test -x "$executable"
    lipo "$executable" -verify_arch arm64 x86_64
  done
  codesign --verify --deep --strict --verbose=2 "$app"
  codesign -dv --verbose=4 "$app"
)
```

### S2

```sh
xcrun stapler validate /Applications/Lumen.app &&
  spctl --assess --type execute --verbose=4 /Applications/Lumen.app
```

### CLI

```sh
LUMEN_BIN=/Applications/Lumen.app/Contents/MacOS/lumen node scripts/verify-install.mjs
```

### W2

```sh
node --input-type=module <<'JS'
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
const dir = join(homedir(), 'Lumen-QA', 'Files', 'burst')
mkdirSync(dir)
for (let i = 1; i <= 10000; i++) {
  writeFileSync(join(dir, `lfburst${i}.txt`), 'test\n', { flag: 'wx' })
}
JS
```

### E1

| File · 文件 · 檔案 | UTF-8 text · 正文 · 內文 |
| --- | --- |
| `stay-en.txt` | The apartment rental agreement sets the monthly rent for one year. |
| `meal-en.txt` | Simmer tomatoes and water over low heat to make soup. |
| `stay-zh.txt` | 公寓租金按月支付，租期一年。 |
| `meal-zh.txt` | 把番茄放入水中，用小火煮熟。 |

```sh
/Applications/Lumen.app/Contents/MacOS/lumen-ocr embed-info
```

### B1

```sh
(
  set -eu
  brew tap lyinet/lumen-finder https://github.com/lyinet/lumen-finder
  brew install --cask lumen-finder
  brew list --cask --versions lumen-finder
  cli=$(command -v lumen)
  test -x "$cli"
  LUMEN_BIN="$cli" node scripts/verify-install.mjs
)
```

[English](#english) · [简体中文](#简体中文) · [繁體中文](#繁體中文)
