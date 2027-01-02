<p align="center">
  <img src="docs/assets/cover-en.jpg" alt="Lumen Finder v0.9.2 for macOS — every file you own, one keystroke away. A Quick Search mockup shows three results for Hokkaido." width="100%">
</p>

<p align="center">
  <b>English</b> · <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <img alt="platform" src="https://img.shields.io/badge/macOS-11%2B-111?logo=apple&logoColor=white">
  <img alt="rust" src="https://img.shields.io/badge/Rust-engine-b7410e?logo=rust&logoColor=white">
  <img alt="tauri" src="https://img.shields.io/badge/Tauri-2-24c8db?logo=tauri&logoColor=white">
  <img alt="sqlite" src="https://img.shields.io/badge/SQLite-FTS5-003b57?logo=sqlite&logoColor=white">
  <a href="LICENSE"><img alt="license" src="https://img.shields.io/badge/license-MIT-8b7bff"></a>
  <img alt="privacy" src="https://img.shields.io/badge/index-on--device-ff9a76">
</p>

<h3 align="center">Find the file you remember, even when you only remember a few letters or a sentence from it.</h3>

Lumen is a keyboard-first macOS file finder for the files you create, download and keep. It builds a local index of names, folders and supported document text, then keeps that index current as files change. Chinese names can match full pinyin and pinyin initials.

## Release status

`0.9.2` is an unreleased candidate. The repository contains source code, preview assets and a staged Homebrew cask. It does not currently provide a verified, notarized release download. See the [changelog](CHANGELOG.md), [candidate release notes](docs/release-notes-v0.9.2.md) and [known limitations](#known-limitations).

**Planning documents** · [v1.0 milestones and limitations](docs/v1.0-plan.md#english) · [real Mac checklist](docs/v1.0-qa.md#english) · [upgrade paths](docs/v1.0-upgrade.md#english)

## Known limitations

- **Real Mac verification is pending.** The menu bar, live file updates, external drives, Vision OCR, Search by Meaning, VoiceOver and in-app updates still need testing on macOS.
- **Performance evidence is bounded.** The published numbers come from synthetic Linux SQLite tests. A physical file walk and the 300,000-row target remain unverified. See [the benchmark notes](docs/search-performance.md).
- **Installation is staged.** Developer ID signing and Apple notarization are incomplete. The cask is versioned `0.9.2`, but its SHA-256 still belongs to the previous DMG. Wait for release CI to verify the matching DMG before using Homebrew.
- **Search by Meaning is beta.** It may ask macOS to download an Apple language model, and it requires the bundled macOS helper in the app build.

**Real Mac QA** · [English](docs/qa-checklist.md#english) · [简体中文](docs/qa-checklist.md#简体中文) · [繁體中文](docs/qa-checklist.md#繁體中文)

## Find something quickly

### Search while indexing continues

- Search file names and parent folders with substrings, English text, Chinese text, full pinyin or pinyin initials. Latin letters in names are accent-insensitive.
- Search starts working as soon as the first scan rows are committed. Text extraction, OCR, semantic indexing and watcher updates continue as cancellable background work.
- Search supported document text after the background reading pass. The reader covers plain text, RTF, HTML, Office Open XML, OpenDocument, EPUB and PDF text layers. Optional Apple Vision OCR reads supported images and scanned PDFs.
- Use **Search by Meaning** for a beta local semantic pass. Hybrid ranking keeps strong keyword and exact-name evidence near the top.

### Use Quick Search for the next action

Press `⌥ Space` to open the global Quick Search panel. With an empty field it shows pinned or saved searches and up to eight recently opened files. Type a query to search, choose a file type, or use `⌘O` to open the query in the main window.

Select a file and open **Actions** with `⌘K`, right-click or the Actions button. The menu can **Open**, **Show in Finder**, **Copy Path** or **Quick Look**. A disconnected drive can still provide its stored path. Recent files can be pinned, moved up or down, unpinned and removed from recents. Select a saved search to run it or pin and unpin it.

The sidebar is the canonical navigation for **Search**, **Recent & Frequent**, **Collections** and **Saved searches**. Search keeps result-specific actions and the Save button. Saved-search management lives under **Saved searches**, while Quick Search and the command palette remain keyboard launchers. Recent files and Favorites no longer have duplicate buttons inside search history or the Collections landing page.

On a search result, **Actions** also offers **Add to Favorites** and **Batch rename**. Use the arrow keys, Home or End to navigate and Enter or Space to run a command. Favorites and rename use the checked files when selecting multiple results. Quick Look uses the focused row. Review conflicts before applying a rename and undo it in the same dialog.

The three most recently used search actions appear first, marked **Recent**. Only command names are saved locally. Use **Clear recent actions** at the end of the menu to reset the order. The menu is unavailable without a result or with an empty selection.

For several search results, click **Select** or press `Shift+↑/↓` to select a range. With a result focused, `Shift+Space` starts selection too. Use the arrows to move and `Space` or a click to toggle individual files. In the search field, `Shift+Space` still opens Quick Look.

The footer shows the count. Use **Open** (`Return`), **Show in Finder** (`⌘Return`) or **Copy paths** (`⌘C`, one path per line in result order). Failed and offline files stay selected for retry or copying. **Clear selection** or `Esc` leaves selection mode and keeps your query. Changing the query or file type clears the selection.

Quick Search keeps the selected type and result focus while filtering. `⌘1`–`⌘7` selects the visible type filters when saved-search shortcuts are not using those numbers. `Esc` closes the action menu, returns from a saved search or closes the empty panel.

Above the results in the main window, **Documents**, **Images**, **Audio**, **Video**, **Code** and **Other** show counts after your query and file filters. Counts include all keyword pages or up to 60 results from Search by Meaning. Choose a type to filter and choose it again to clear. Keyboard users can press Tab, then Enter or Space. If a type is empty, choose **Show all current results**. A dash means the count is unavailable. This temporary filter leaves saved criteria unchanged. Code includes indexed HTML, TS and CMakeLists.txt files. Archives and design files appear under Other.

### Search inside documents

Enable **Full-text search** in Settings and let Lumen read the documents. In the main window, switch off **By meaning** and use **Search in**. **Names and contents** is the default. **Names and folders** skips document text. **Contents only** requires every keyword in the indexed text, even if the name matches. These scope changes are temporary. Switch back to the default to save a search.

Try `cat ext:txt` on a file containing `CAT catfish cat_2 cat`. **Match case** excludes `CAT`. **Whole words** excludes `catfish` and `cat_2`. Turn on both to highlight only the final `cat`. The excerpt surrounds the first qualifying match. To find adjacent words, use `"blue sky"`. To find part of a continuous Chinese phrase, leave **Whole words** off. You can combine a keyword with filters such as `name:notes` or `size:<1MB`.

**Contents only** works offline using locally indexed text. It covers supported files up to 80 MiB, including plain text, Markdown, CSV, Office documents and PDFs with a text layer. Lumen keeps up to 120,000 normalized characters per file. It skips detected binary payloads in text files and excludes OCR results in this mode. If a document is missing, check its type, size and indexing progress. [繁體中文操作說明](README.zh-CN.md#content-search-tw)

### Search with filters

Try `film type:video ext:.MP4 size:>100MB date:7d` in **Search** or Quick Search. It finds matching MP4 videos larger than 100 MiB modified in the last seven UTC calendar days. In the main window, open **?** (**Search filters**) to insert a filter or try a complete example.

| Write | Meaning |
|---|---|
| `invoice` `合同` `hetong` `ht` | Match a name, parent folder or pinyin field. |
| `name:invoice` | Match the file name only. |
| `kind:pdf` | Filter by type, such as `document`, `spreadsheet`, `presentation`, `pdf`, `ebook`, `audio`, `video`, `image`, `archive` or `design`. Aliases such as `doc`, `sheet`, `slides`, `music`, `photo` and `zip` are accepted. |
| `ext:key` `ext:.MP4` | Match one extension per filter. The leading dot is optional. Repeating `ext:` accepts any of the listed extensions. |
| `in:Downloads` | Match a folder path. Quote values with spaces. `folder:` is an alias. |
| `cloud:dropbox` | Filter a cloud provider. Use `cloud:any` or `cloud:none` for broad cloud filtering. |
| `size:>100MB` `size:<=2GB` | Combine bounds to narrow the range. Use `>=` or `<=` to include the limit. Units use powers of 1024 and ignore case. The short forms `>100mb` and `<=2gb` still work. |
| `size:1.5KB` `size:=1536` | Match exactly 1,536 bytes. Bare numbers are bytes. Supported units are `B`, `KB`, `MB`, `GB` and `TB`. |
| `date:2024-02` `date:2024-02-29..2024-03-01` | Match a modification period or a range including both ends. Use a year from 1970 to 2100, a year and month, or a full date. |
| `date:7d` `date:-7d` | Include today and the previous six UTC dates. The day count must be a positive integer. |
| `after:2024-03` `before:2025` | Filter modification dates. `YYYY`, `YYYY-MM` and `YYYY-MM-DD` are accepted with `/` or `.` separators. |
| `"meeting notes"` | Match an exact phrase. Filter values can also be quoted, as in `name:"meeting notes"`. |

`type:` and `is:` alias `kind:`, `since:` aliases `after:` and `until:` aliases `before:`. Simplified and Traditional Chinese filter keys are supported.

For `film date:0d`, choose **Select error at character 6** to select `date:0d` in either search field. The first invalid filter is flagged and remains search text. To match the literal text of a valid filter, quote the whole token, such as `"date:7d"`.

Use **Save search** or enter the query in **Collections → New collection**. Saved searches and smart collections keep the query text and recalculate relative dates each time they run. Existing rules keep their format. [繁體中文](docs/ARCHITECTURE.md#繁體中文)

### Build and save a query

In the main keyword search, open **Query builder**. Use **+ Condition** and **+ Group** to combine a file name, extension, size, modification date, exact tag or content keyword. Use ↑ and ↓ to reorder items, → to move into an adjacent group and ← to move out. Edit the generated text directly to rebuild the groups. The count updates as you edit.

Try `AND(name:"Orbit", OR(ext:"docx", ext:"pdf"), NOT(tag:"Done"))`. This finds Orbit documents in either format without the exact tag `Done`. A multi-item `NOT` excludes files matching **all** its items. Use `NOT(OR(...))` to exclude any of them. In quoted values, write `\"` for a quote and `\\` for a backslash. Dates use UTC. Content keywords match indexed document text. Fill every group and correct invalid sizes or dates before running.

Choose **Run search**, or enter a name and choose **Save and search**. Use **Edit** on the saved entry to reopen the groups, then **Update and search**. Running keeps file types and sort order and clears temporary result filters.

### Triage search results

Open **Triage board**. **Load all results** brings in the remaining pages of the same search. Each column has a name or path filter and shows matching and total counts when filtered. **Select matches** includes the column's other pages. Filtering clears selections it hides.

- Use a card’s menu for one file. For a batch, select cards with a click or Space and choose **To review**, **Keep**, **Archive** or **Later**. Keys `1`–`4` follow that order. On an unselected card the shortcut changes only that card.
- **Archive** only marks a status. Files stay in place. Reopening restores decisions by full path on this device. A renamed file has a new path.
- Enter comma-separated tags and choose **Add tags**. **Undo tag batch** restores previous tags. **Undo batch** restores previous columns. You can also press ⌘Z or Ctrl+Z with a card focused. Undo requires the affected cards to be loaded in the same app session.

### Compare two versions of a text file

Open **Compare text files** on the search toolbar. Use **Choose original** and **Choose revision** to select two UTF-8 files, each up to 2 MiB and 50,000 lines. The columns show each file’s line numbers. A replacement counts as one change. **Ignore whitespace** skips whitespace within a line. Blank lines and a missing final newline still count.

**Changes only** filters the view. **Save comparison report** includes all pages and full lines, even where the preview shows an ellipsis. The plain-text report contains the file names and text of both versions. The desktop app saves `lumen-text-diff.txt` in Downloads and adds a number if needed. The browser starts a download.

### Audit file permissions

Open **Permission audit** to check selected hits or, with nothing checked, the loaded results. **Choose folder…** checks the folder and its descendants. Scans stop at 5,000 entries. Check for an incomplete scan warning. Read the owner and group IDs, octal mode and owner read, write and execute bits. ACLs and mount restrictions can affect actual access.

Filter for **Read-only for owner**, **World-writable** or **No access bits**. Unknown permissions are separate from `0000`. Links are listed without following them. **Review repair plan** shows possible changes such as `0444 → 0644` on eligible files you own. **Preview batch fixes** simulates every page in memory. **Undo batch** restores the original view. Closing or rescanning clears the preview. Disk permissions stay unchanged.

The reliability regression uses synthetic POSIX metadata to cover missing entries, links, hard-link counts, directory scope, the 5,000-entry limit and complete preview undo. It never reads file contents or changes disk permissions.

### Copy or move selected files

Select files in the main search window and choose **Copy or move**. Select **Copy** or **Move**, then **Choose destination**. The dry run shows each source, proposed destination and status. Changing the action or conflict policy refreshes the preview. Files stay unchanged until you choose **Copy files** or **Move files**.

Under **Name conflicts**, **Skip conflicts** leaves occupied names alone. If several files need the same free name, the first eligible file in result order gets it. **Keep both** adds a number before the final extension, for example `notes (2).txt`. Existing files are never overwritten. If a name becomes occupied after the preview, that item fails. Check the per-file results for skipped and failed items. Moves require the same volume. Choose Copy for another volume.

Open **Operation log** in the search toolbar with or without a selection. Lumen keeps the last 20 batches locally, including full paths. Filter by **Action**, **From date** and **Through date**. Both dates include the entire local day. Choose a batch to see the file count, paths, any destinations and individual results. **Batch metadata** has no destination. Undo restores the changed annotations together. For eligible actions in this session, choose **Undo batch** and **Confirm undo**. Undo sends unchanged copies to the Trash or returns moved files to their original paths. Only the most recent successful rename can be undone. Resolve occupied paths and retry any remaining items. After restarting, previous sessions are read only. Cold archives can still be restored through their manifests.

### Storage analysis

Open **Storage analysis** from **Search** or **Large Files**. Leave **All indexed folders** selected or choose an indexed root. **Containing folders** counts each file in its immediate parent. **File types** groups the same files by category. The totals use indexed logical sizes, exclude cloud-only files and can differ from the space you could reclaim.

**Largest files** shows up to 100 files by size. **Least recently accessed** independently ranks up to 100 files at or above the minimum size (50 MiB by default). The app uses the later of the system access time and the last open recorded by Lumen, including reveals in Finder. Unknown dates are left out of that ranking. Choose **Refresh analysis** to read the current index again. You can return to Search while analysis runs.

Use **Show in Finder** to locate a file, or click a folder path to reveal it. **Add to candidates** builds a **Cleanup candidates** preview with a count and total size. Removing entries or clearing the list leaves files untouched. Refresh keeps unchanged candidates still present in either ranking. Leaving the page clears the preview.

### Clean up large files

Open **Large Files** → **Cleanup assistant**, enter a positive whole number of MiB (default 100) and choose **Scan index**. Select files in the type groups, choose **Review selection**, check the paths and choose **Confirm move to Trash**. Changing the threshold clears the selection.

The assistant scans the entire index, beyond the 60 files shown on the page. At 100 MiB it includes files exactly that size, like `size:>=100MB`. It skips unavailable files, cloud placeholders, symbolic links, files with multiple hard links and entries whose metadata no longer matches the index.

The estimate adds up selected file sizes. Moving files to the Trash keeps them on disk. After emptying it, the space reclaimed may be lower than the estimate.

Check each result. Before emptying the Trash, choose **Undo batch** and **Confirm undo** on the result screen or reopen **Operation log** from **Large Files**, **Duplicates** or **Search**. Large file cleanup, duplicate cleanup, index cleanup, copies and moves share the last 20 batches. Undo skips changed files and occupied paths. Resolve a name conflict and retry to restore the remaining files. If Lumen cannot verify the Trash destination, restore the file manually in Finder.

### Batch rename search results

Select results in the main window and choose **Batch rename**. The preview updates as you edit. Nothing moves until you confirm.

1. By default, **Find** replaces every case-sensitive literal match in the name before the final extension. Leave **Replace with** empty to remove matches. **Letter case** can then uppercase, lowercase or capitalize words.
   Turn on **Regular expression** to use a pattern. Use `$0` for the full match, `$1` and `$2` for captured groups and `$$` for a dollar sign. Desktop patterns do not support lookaround or backreferences. An invalid pattern or group number blocks confirmation.

   In **Name template (optional)**, click to insert `{parent}` (immediate folder), `{seq}` (sequence), `{name}` (stem after replacement and case changes), `{date}` (local date when the dialog opened) or `{modified}` (local modification date). A template controls where dates and numbers appear. Leave it blank to use the append controls below.

   For a file `Art/Img_12-A.JPG` modified on February 29, 2024, find `^Img_([0-9]+)-([A-Z])$` and replace with `$2_$1`. Choose lowercase, `YYYYMMDD`, start at 9 with two digits and enter `{parent}_{modified}_{seq}_{name}`. The preview shows `Art_20240229_09_a_12.JPG`.

2. **Append date** uses the local date when you opened the dialog or the file’s local modification date. Choose `YYYY-MM-DD` or `YYYYMMDD`. **Add sequence** numbers rows in preview order. Set **Start at** and a minimum width of 1–9 digits. Values can range from 0 to 999999999. Skipped rows keep their numbers.
3. The prefix and suffix go around the result. For example, replace `Memo` with `draft` in `Memo_A.txt`, choose uppercase, use March 5, 2026 in compact format and start at 7 with three digits. With prefix `run-` and suffix `-final`, the preview shows `run-DRAFT_A-20260305-007-final.txt`.

Check each path and proposed name. Red rows show forbidden characters, empty or reserved names, names over 255 UTF-8 bytes, unavailable files and duplicate or occupied targets. Fix the rules or choose **Skip conflicts and rename** to apply only the eligible rows. Otherwise choose **Apply rename**. Unchanged files stay in place.

**Undo rename** restores the successful moves in the latest batch during this session. Reopen it from the main search toolbar after closing the dialog. In Quick Search, undo before closing the dialog. A new successful batch replaces the previous record. Quitting clears it. Neither action overwrites files. If an original name is taken, free it and retry undo. Recent files, favorites and group memberships follow successful renames and undo without changing pin order, open counts or timestamps. If both paths already appear in the same list, the move is flagged as a conflict. [繁體中文操作說明](README.zh-CN.md#rename-rules-tw)

### Related files

Check one search result and choose **Related files**, or right-click a result and choose the same action. The graph searches the whole index and shows 40 files per page. **All** counts each path once, even when several filters match.

- **Other formats** finds the same stem with a different extension, including in another folder.
- **Derivatives and exports** uses naming clues such as `-export` or `-v2` and common conversions such as DOCX to PDF. These are estimates. Check the paths before relying on a suggested source.
- **Same folder** includes direct siblings only.

Choose **Explore** to make a related file the center. **Back** restores the previous file, filter and page. **Open** launches a file and **Show in Finder** reveals it. Offline files can still be explored. Reconnect the drive and choose **Refresh** to enable file actions. Closing the graph keeps the search selection. [繁體中文操作說明](README.zh-CN.md#related-files-tw)

## Keep useful searches and collections

### Recent searches

**Recent searches** keeps up to 20 searches on this Mac. Choose **Pin** to show an entry first in the panel and in suggestions for an empty search box. **Unpin** returns it to its place by last use. Running the same search again keeps its pin and name. New searches replace the oldest unpinned entry. If all 20 are pinned, unpin one to make room.

Use **Name** or **Rename** to give an entry a nonblank name. **Filter by name or query** matches either text. Selecting a match reruns the original query with its file types, sort order and search mode. Deleting a pinned entry requires confirmation. **Clear all** includes entries hidden by the filter and asks for confirmation if any search is pinned.

### Saved searches for repeat work

Save a query, file-type selection, sort order and optional **Search by Meaning** mode as a named search. Saved searches remain on this Mac across restarts and can be edited, duplicated or deleted.

Select a name under **Saved searches** in the main window or in Quick Search with an empty field. Lumen checks absolute folder conditions such as `in:"/Volumes/Media/Old Photos"`. For an offline or unreadable folder, reconnect the drive or check access, then select **Retry**. If a folder exists but has no indexed matches, it may be empty or outside the scan scope. An empty result can also point to a restrictive filter, a syntax issue or indexing in progress.

Use **Remove saved condition** to drop the indicated filter or **Replace saved folder…** to choose a directory. Depending on the cause, you may also see **Close quote and save** or **Remove saved type filters**. Each repair saves the change and runs the search again, preserving pins and usage counts. You can also use **Edit** in the main window. The last condition cannot be removed. If another window changed or deleted the search, the repair stops. Check **Saved searches** and reopen the entry if it still exists.

- Open a saved search from the main window or Quick Search. Running it records local usage, so the list can be sorted by original order, recently used or most used.
- Pin searches and run the first nine pins with `⌘1`–`⌘9` or `Ctrl+1`–`Ctrl+9`. Reorder the pinned group with the arrows. Pins keep their assigned shortcut numbers when the list is sorted by usage.
- Filter the list by name, query text, pinned status, run count or last-used range. The filters work together and retain row actions and shortcut behavior.
- Pin or unpin every matching row with the visible-list batch actions. Copy the visible list as Markdown, export the visible list or export all searches as JSON, and import compatible JSON backups. Imported copies receive new IDs and start unpinned with no local usage history.
- **Delete visible (n)** includes all matches, even those below the scroll area. With no filters it covers all saved searches. Check the count and click again within 3 seconds to confirm. Changing filters or sorting cancels confirmation. If a selected search changes in another window, the whole batch is canceled. Deletion leaves files, filters and sorting intact and renumbers the remaining pinned shortcuts.
- Up to 1,000 saved searches can be added. Existing lists above that limit remain editable.

### Run a collection action

In **Collections**, open a built-in or custom collection and choose **Configure action**. Select **Copy** or **Move**, then **Choose destination**. **Skip conflicts** leaves existing files untouched. **Keep both** adds a number before the extension. Choose **Save action**, then **Dry run** to review source paths, destinations and skipped files. Neither step copies or moves files.

The preview checks all matches, including those beyond the 300 displayed rows. If the list is incomplete or exceeds 2,048 matches, narrow the rule first. Files inside the destination or its subfolders are skipped. Use **Copy** across volumes. To process the preview now, choose **Copy files** or **Move files**.

**Enable for new paths** leaves the current list untouched. During this session, opening or refreshing the collection automatically runs the saved action on newly seen paths without another prompt. Undoing a move does not trigger it again. Choose **Stop automation** to return to manual runs. The destination and conflict policy stay on this Mac across restarts. Automatic execution requires a new opt-in after restart. **Remove action** clears the settings. Rule exports omit actions.

In **Operation log**, find the collection name, operation and policy. Choose **Undo batch**, then **Confirm undo**. Undo sends unchanged copies to the Trash or moves unchanged files back without replacing existing files. The log retains the last 20 batches. [繁體中文操作說明](docs/ARCHITECTURE.md#cleanup-actions-tw)

### Smart collections for changing sets of files

A keyword or file-type rule can be saved as a named smart collection. Open it from **Collections** to see current matches, copy the visible file list as Markdown, edit or delete it, or use **Open in Search** to restore the rule in the search bar. Named smart collections can be exported to or imported from versioned JSON.

Cards under **My collections** show the current hit count and can be pinned to the front of the list. Pinning preserves the stored rule order. Click a card, or focus it and press **Enter** or **Space**, to restore its rule in Search. Rename, delete and **Undo delete** use conditional workspace writes so a concurrent edit is surfaced instead of overwritten.

After an incremental index update, both the collection cards and an already open collection detail refresh from the new index snapshot. Ordinary and scoped cards keep the same count semantics. Versioned collection JSON exports round-trip through import without dropping the saved scope.

In **Collections → Combine searches**, select two different sources. Each can be a saved keyword search, a custom smart collection or a built-in collection. **Intersection** keeps files in both sources. **Union** includes each matching file once. **Difference** keeps files in A that are absent from B. Choose **Swap A and B** to reverse the difference. The preview shows the full match count and up to 3 files, most recently modified first.

Enter a unique name and choose **Save as new collection**, even if the result is empty. The collection copies both rules and updates with the index. Editing or deleting a source later leaves the copy intact. You can change the operation and add filters. Sets can be nested up to 3 levels. Searches using **By meaning** return a limited ranking and are excluded. If a source changes before you save, reopen the dialog and check the preview again.

Open a collection under **My collections** and choose **Duplicate** to create an independent rule. The copy opens with a unique name ending in “copy”, “copy 2” and so on. **Rename** changes only the name. Blank names and names already in use are rejected. To remove a collection, click **Delete collection** and confirm. Choose **Undo delete** in the collection list to restore the last deleted rule to its original position before making another change. Files stay untouched.

Open any built-in or named collection to see **Match history**. The first visit saves a baseline, even for an empty collection. Later visits compare full paths. Expand **Last change** for the time, counts and lists of added and removed files. Unchanged visits keep the previous change. A rename counts as one removal and one addition.

History covers up to 2,048 matches and 256 KiB of path text per snapshot, including matches beyond the 300 visible rows. If a snapshot is too large or incomplete, the previous one stays in place. The app keeps the 16 most recently created or changed snapshots locally. Deleting a collection clears its history, even if you undo the deletion. Exports omit match history.

In **Collections**, choose **New collection**, or open one under **My collections** and choose **Edit conditions**. Under **Combined conditions**, choose **Add condition** to combine extensions, file sizes in bytes, UTC modification dates, folder path text and file name text. **Match all (AND)** requires every row. **Match any (OR)** requires at least one. The query and file types still apply to the entire group. Ranges include both ends and accept one open end. A single legacy `ext:pdf` rule becomes an editable extension when opened for editing. Other legacy queries keep their original syntax. JSON exports use version 2 and version 1 imports still work.

**Rule preview** shows the total number of matches and the first three files in the selected order, with full paths. It updates after you pause typing or change a file type or sort option. In Search, choose **Smart Collections · My collections** under **Save to** to preview a rule. The editor points out invalid filters before saving. To search for literal text, use double quotes as in `"draft:2027"`. You can save a rule with no matches for future files. Previewing or cancelling leaves saved collections unchanged.

**Favorites** and **Recent & Frequent** also support saved file collections. Combine a path or filename filter with file type, modification date, size and, for Favorites, a group. New matching files appear after the index refreshes. Open a saved rule from the sidebar to duplicate, rename or delete it. Undo a deletion in the same dialog to restore the rule in its original order while keeping your current filters.

### Reopen recent work

**Recent & Frequent** records successful opens for up to 50 distinct files, including opens from Quick Search. In the full list, use **Pin** or **Unpin** beside a file to keep pinned files at the top across recent, frequent, name and size views. Pins are stored locally and also appear first in Quick Search. You can remove one record or clear the history.

Under **Clean up history**, choose **Before the last 7 days**, **Before the last 30 days**, **All entries** or a folder. The time ranges keep today and the preceding 6 or 29 local calendar days. Folder cleanup includes subfolders. Review the total and pinned counts, then confirm removal. Cleanup covers the full history, including entries hidden by filters. Files stay on disk. Use **Undo cleanup** in the same dialog before history changes to restore the original order, open counts, dates and pins.

In the full list, **Search in** defaults to **Filename or path**. It finds a literal substring anywhere in the path, ignoring case. Choose **Filename only** or **Folder path only** to narrow the search. For example, `report` matches `/Reports/April.pdf` in the folder search and `/April/Report.pdf` in the filename search. A count of `3 / 12` means that three of the twelve recent files match all active filters.

When the search box contains text, **Clear search** (×) or Esc clears just the keyword. The scope, other filters, sort order and grouping stay in place. **Clear filters** also resets the scope and other filters. To save a collection, choose **Filename or path**, **All extensions**, **All statuses**, **All filenames**, **All name lengths**, **All first characters**, **All time**, **All open counts** and **All folders**. Searching leaves history untouched.

The full list opens in **Recently used** order, grouped by local date. **Most opened** sorts by open count. Changing the order leaves history untouched. Reopening the list restores the default.

**Name A–Z** sorts by filename, so `file2.pdf` comes before `file10.pdf`. **Size (largest first)** puts files with unknown sizes after zero-byte files. Both options sort all visible files unless you turn on **Group by date** to sort within each date group. Ties keep the most recently opened file first.

Copy and download actions use only the visible files, in display order. They respect the current search, first character of the filename, filename length, filename frequency, file availability, containing folder, file type, extension, size, modification date, recent open time and open-count range, including the sort order within each date group. An empty history and a filter with no matches show different messages. Both disable copying and downloading without changing the clipboard or creating a file. Successful actions report the file count and leave the source files, favorites and history untouched.

- **Copy plain text list** puts one file per line, without a header or date group titles. Each line shows the name, full path, open count and last open time in UTC, for example `Notes.txt — /Demo/Notes.txt · Opened 2 times · 2027-01-01T12:00:00.000Z`. Tabs, carriage returns, line feeds and backslashes appear as `\t`, `\r`, `\n` and `\\`.
- **Download TXT file** saves the same text as `lumen-recent-files.txt`.
- **Copy Markdown list** puts each filename and full path on one bullet line. It escapes Markdown punctuation, represents tabs as `&#9;` and replaces line breaks with `<br>`. Select **Include open count and last opened time (UTC)** to add both fields to each item, for example `` - Notes\.txt — /Demo/Notes\.txt · Opened 2 times · `2027-01-01T12:00:00.000Z` ``.
- **Download Markdown file** saves the same list as `lumen-recent-files.md`. The checkbox applies only to the two Markdown actions and starts unchecked each time you open the dialog.
- **Copy JSON list** includes `name`, `path`, `extension` and UTC ISO 8601 `lastUsed` fields.
- **Download JSON file** saves the same array as `lumen-recent-files.json`, with one object per visible file.
- Use **Copy TSV list** to paste into a spreadsheet. The header is `name`, `path` (full path), `openCount` and `lastOpenedUtc` (ISO 8601 in UTC). Each file occupies one row. Tabs, carriage returns, line feeds, backslashes and double quotes appear as `\t`, `\r`, `\n`, `\\` and `\"`. Filenames that could be read as formulas get a leading apostrophe.
- **Download TSV file** saves the same header and rows as `lumen-recent-files.tsv`. The file count excludes the header.
- **Copy CSV list** uses the same `name`, `path`, `openCount` and `lastOpenedUtc` columns and visible order as TSV. Fields are quoted with doubled inner quotes, preserving commas and line breaks. Filenames and paths that could be read as formulas get a leading apostrophe.
- **Download CSV file** saves the same rows as **Copy CSV list** in `lumen-recent-files.csv`.

Markdown, JSON, TSV, TXT and CSV downloads match the corresponding copy action byte for byte in UTF-8, without a BOM. Downloading never accesses the clipboard. The desktop app saves to Downloads and adds a numeric suffix such as `-1` if the name is taken. The browser preview suggests a unique filename for each download and uses your browser’s download settings.

In the full list, open **All extensions** to see file counts by extension with the other filters applied. `.PDF` and `.pdf` share a count, `archive.tar.gz` appears under `.gz`, and names like `README` and `.profile` appear under **No extension**.

**All types** shows counts for **Documents**, **Images**, **Audio**, **Video**, **Archives**, **Code**, **Design** and **Other** with the other filters applied. Unrecognized formats appear under **Other**.

Under **Filename frequency**, choose **Repeated names** to find files that share a name across different paths in your full recent history. Choose **Unique names** to see names that occur once. For example, `/Work/Report.PDF` and `/Archive/report.pdf` share a name even when you filter down to `/Work`.

The filter compares full filenames, including extensions, without reading file contents. It ignores case and treats equivalent Unicode spellings alike. For example, `Straße.txt` and `STRASSE.TXT` count as two files with the same name. The list and clipboard keep each path’s original spelling.

Each option counts the files you would see with all other filters unchanged. Even with zero matches, you can choose **All filenames** to keep your other filters or **Clear filters** to show the full list. The choice resets when you close the list.

**Filename length** defaults to **All name lengths**. Choose **Short (1–8)**, **Medium (9–20)** or **Long (21+)**. Length counts Unicode code points in the original filename, including spaces, dots and the extension. Folder paths are excluded. For example, `/Work/📷123.jpg` has an 8-character filename. The emoji counts as one character, and a separate combining accent counts as another.

Each count shows how many files you would see after switching to that range with all other filters, including **Filename frequency**, unchanged. Zero-count ranges stay selectable. Choose **All name lengths** to remove just this filter or **Clear filters** to restore the full list. The choice resets when you close the list and is never saved in a collection.

**Filename starts with** defaults to **All first characters**. The letter groups **A–F**, **G–L**, **M–R** and **S–Z** ignore case. Only the first character of the original filename counts, with no trimming or Unicode normalization. For example, `/Work/apple.pdf` and `Fox.txt` fall under **A–F** and `7days.txt` under **Digits (0–9)**. Names like `报告.pdf`, `Été.txt` and `.profile` or names starting with a space fall under **Other characters**.

Each count shows how many files you would see with the search and all other filters, including filename frequency and length, unchanged. You can select a group with zero matches. Choose **All first characters** to remove just this filter or **Clear filters** to restore the full list. Closing the list resets the choice. Collections do not store it.

The **Size** filter shows counts for `<1 MB`, `1–10 MB`, `10–100 MB` and `>100 MB` after the other filters are applied. The ranges use binary MiB boundaries, and the 10 and 100 MiB boundary values belong to the adjacent lower range. A zero-count range stays selectable so an empty result is clear. Choose **Any size** or **Clear filters** to restore all visible files. Size filtering is temporary and does not write recent history.

The **Recent open time** filter shows **All time** by default, then **Today**, **Last 7 days**, **Last 30 days** and **Older**. Counts use the same active search, extension, modification-date and size conditions as the visible list. The ranges use local calendar boundaries, so Today starts at local midnight, Last 7 days includes today and the previous six local dates, and Last 30 days includes today and the previous 29 local dates. The choice is temporary, is not saved in a collection and does not write recent history. Empty history and a time range with zero matches keep different messages.

The **Open count** filter shows **All open counts**, **1 time**, **2–4 times** and **5+ times**. Counts use the same active search, extension, size, modification-date and recent-open-time conditions as the visible list. The choice is temporary, is not saved in a collection and does not write recent history. Empty history and an open-count range with zero matches keep different messages, and **Clear filters** restores all recent files.

**Containing folder** lists the direct parent folders in your current history. For example, choosing `/Reports` includes `/Reports/April.pdf` and excludes `/Reports/Archive/March.pdf`. Long labels may be shortened. Hover over the selected folder to see the full path used for exact matching.

Each count shows how many files you would see after choosing that folder with all other filters unchanged. Folders with zero matches stay selectable. **All folders** removes just the folder filter. If a refresh removes the last file in the selected folder, the list returns to **All folders**.

**File availability** uses the full list’s existing path check. **All statuses** includes **Present**, **Missing**, **Drive offline** and **Unverified**. Only a confirmed missing path counts as **Missing**. An unreadable path stays **Unverified**, and a file on a disconnected drive stays **Drive offline**. Missing size or date information alone says nothing about availability.

Each status count shows how many files would be visible with all other filters unchanged. Switching statuses updates the other counts without checking the disk again or changing history. The choice lasts only in this list. Choose **All statuses** to keep your other filters, or **Clear filters** to restore the full list even after zero matches.

The list tells you when paths haven’t been checked, a check is running or a check failed. Status choices are unavailable until results arrive. If a check fails, reopen the list to retry. You can still use **All statuses**.

If the selected extension has zero matches, it stays selected. **Clear filters** shows all recent files without changing your history. To keep the other filters, switch back to **All extensions**. Both the extension and folder choices apply only to the current view.

With all filters cleared, **Remove missing** shows how many entries point to files that no longer exist. Review the marked rows, then click the button and confirm within three seconds. Lumen rechecks the paths and shows how many records it removed. It keeps entries on disconnected drives and paths it can’t verify. If the history or the set of missing paths changes before confirmation, review the refreshed list and confirm again.

### Keep a small favorites list

Star a search result or a recent file to add it to **Favorites**. Up to 100 paths are stored locally. Create groups, move pins between groups, filter by group or path and choose added order or name order. Export groups as versioned JSON, import groups, export visible paths as text or copy local `file:///` Markdown links. Missing-path cleanup shows the missing count, reports how many were removed and how many offline favorites were retained, then provides an undo step. Clear-all also provides undo, and neither action deletes the underlying files.

## Work with results

- Select results with checkboxes, `⌘`/`Ctrl`-click, `Shift`-click or `Space`. Copy selected paths or export Markdown and CSV with names, paths, byte sizes and UTC ISO 8601 modification times.
- Group loaded results by their complete parent folder path while preserving the original search order inside each group. The folder header shows its path and count. Switch between grouped and flat results, and collapsing a group keeps its selected files in the batch. With no matches, Search keeps its clear empty-state message.

### Save a workspace session

Open **Workspace sessions** in the Search toolbar, enter a name and choose **Save current session**. Select a saved session to **Restore**, **Rename** or **Delete** it. Choose **Confirm delete** to finish. No file selection is required.

Restoring runs the query with its filters and sort order, reopens the timeline and folder panels, and restores the list or grouped layout. Lumen matches selected files by full path in the previously loaded range and checks up to 80 extra results for displaced files. It reports skipped selections.

**Restore last session on startup** is on by default. Turn it off to clear the automatic snapshot and keep named sessions. Search terms, filters and paths stay on this device, separate from the workspace export. Opening a search link takes priority over automatic restore.

### Tag files and leave notes

Right-click a search result and choose **Tags & notes**, or select several files and use the same button in the toolbar. Enter tags separated by commas. Click an existing tag to mark it for removal and click again to undo that choice. **Save** applies the changes to the selection. Other tags stay in place.

For one file, edit or clear **Note** directly. For multiple files, each keeps its note unless you check **Replace notes on all selected files**. Leave the replacement blank to clear them all. Each tag can have up to 64 characters and each note up to 4,000.

Choose a tag from **All tags** to narrow the current search across pages. Choose **All tags** again to clear the filter. Tag names are case-sensitive. Lumen stores tags and notes locally by full path. They survive a restart or a disconnected volume. Moving or renaming a file leaves its annotations at the old path.

### Review and undo batch metadata changes

In **Search**, select files and choose **Batch metadata**. Add or remove tags, append a line to each note, replace or clear notes, and set or clear a color marker. **Preview changes** shows each path and its original and proposed values. Choose **Back to editing** to revise the batch or **Confirm changes** to apply it. A stale preview requires a fresh review. **Tags & notes** still saves directly and preserves colors.

In the same session, open **Operation log** from **Search**, select the batch, then choose **Undo batch** and **Confirm undo**. A conflict on any changed file blocks the entire undo. Files skipped as unchanged keep any later edits. The last 20 batches share a local log of paths, times, counts and outcomes. It excludes note text and undo snapshots. After restart, earlier entries are read-only.

### Browse the tag and color board

Open **Tag & color board** from **Search** or **Collections** without selecting files. The board covers the whole index, independent of the current search. Use **Group by** to browse tags, color markers or note status. Each group shows its file count and total size. A file with two tags appears in both groups and counts once in **All matches**.

Combine all three filters to narrow the list. For example, select a tag, a blue marker and **Without notes**. Use **Reset filters** if nothing matches. Check individual files or use **Select page** for up to 50 files. Selections carry across groups and pages. Changing a filter or choosing **Refresh** clears the selection.

The board rechecks selected paths when you change groups, turn a page or open **Batch metadata**. It deselects files that left the index or no longer match the filters. If the selection shrinks when you open the editor, review it and choose **Batch metadata** again. Each selected path appears once in the preview. Cancel to return to the selection. Confirm to refresh the board and clear the selection. If an edit removes the last member of a group, choose another group or **All matches**.

### Filter search results by modification date

Open **Activity timeline** in **Search**. Each row shows a file count and total size across all matching keyword pages. Semantic search covers the current suggestions, up to 60 files. **Show days** lists individual dates, newest first. **Show periods** switches back.

Lumen uses local calendar days, including daylight saving changes. **Today** starts at local midnight. **This week** starts on Monday and excludes today. **This month** contains the remaining days of this month. A week crossing into a new month still counts as **This week**. Older files appear under **Earlier**, and dates from tomorrow onward under **Future**. Each file counts once. Empty groups are hidden. An empty search result shows a message.

Choose a row to filter by that period or day. You can combine it with a file type, tag or folder. **Clear date filter** keeps those other filters, even if the selection returned no files. Editing the query clears the temporary date filter. Saved searches omit it.

### Preview and apply tag rules

1. In **Search**, choose **Tag rules** → **New rule**. Rules check the entire index, including entries on disconnected volumes. The current search and selection do not limit a rule.
2. Name the rule, enter one or more comma-separated tags and fill in at least one condition. For example, use `pdf, txt`, a path containing `/Reports/`, a name containing `draft` and a minimum of `1024` bytes. Either extension qualifies. All other supplied conditions must match. Text matching ignores case and treats punctuation literally. Both size limits are inclusive.
3. Choose **Save rule**, then **Preview**. Check the paths and count before choosing **Confirm and tag**. Saving or enabling a rule alone leaves tags unchanged. If the rule is unavailable or the matched paths change, choose **Retry** and preview again.
4. **Batch history** shows the file count and the number of new tag assignments. **Undo batch** removes only assignments added by that batch. Existing tags, notes and manually re-added tags survive. A batch that added nothing needs no undo.

**Disable** pauses a rule. **Enable** makes it available again. Deleting a rule keeps its tags and batch history. Rules and history persist locally across restarts, and you can undo a batch while a volume is offline. [繁體中文操作說明](README.zh-CN.md#timeline-rules-tw)

### Browse a ZIP and extract one file

Right-click a downloaded `.zip` in Search or select just that file and choose **Browse ZIP**. Search by name or path across all pages of 50 entries. **Ratio** is the original size divided by the compressed size. Choose **Extract to…** on a file and pick a folder. For example, `docs/report.txt` becomes `report.txt` directly in that folder. If the name is taken, choose a different folder. The existing file stays intact.

Extraction supports ordinary files with UTF-8 names in classic, single-volume ZIPs using Stored or Deflate. Encrypted files, links, absolute paths and paths containing `..` are blocked. Limits are 2 GiB per archive, 10,000 entries, an 8 MiB central directory, 64 MiB per file both compressed and expanded, and a 200× ratio.

### Compare folders and open one folder’s matches

In **Search**, open **Folder totals** above the results. The panel includes every matching file across all keyword result pages. **Group by folder** groups only the rows already loaded. Sort the panel by **Matches**, **Total size**, **Last modified** or **Folder path**. The bar and percentage show the folder’s share of matching files. Select a path to see only its direct matches. **Back to all folders** removes that filter while keeping the query and type filters.

The temporary folder choice stays out of saved searches. Editing the query or reopening a saved search clears it. In semantic mode the panel summarizes the current suggestions, up to 60 results.

### Verify files with SHA-256

In **Search → SHA-256 checks**, enter an optional name and choose **Save selection** for selected files or **Choose folder and save…** for a folder and its subfolders. Open the same panel later, even with no selection. Pick the manifest and click **Verify**. Filter by **Intact**, **Damaged**, **Missing** or **Added**. Only folder manifests track new files. A same-size edit changes the digest even if the modification time stays the same.

**Export JSON** writes full paths and hashes to Downloads. Use **Import JSON…** to restore a manifest. Check its source and paths before verifying. A manifest uses the original absolute paths. The limit is 10,000 files and 4 MiB per manifest, with 16 MiB total. **Operation log** shows the last 20 operation batches, including verification results. Deleting a manifest leaves the files in place.

### Compare a folder with a saved snapshot

In **Search → Folder snapshots → New snapshot…**, choose a folder, enter a name and click **Save**. Select a snapshot and click **Compare with now**. Filter **Added**, **Deleted** and **Modified** to see paths, byte counts and modification times. **Show in Finder** locates an existing file. **Show parent folder** locates the nearest surviving ancestor of a deleted file. You can rename or delete a snapshot without changing the folder.

Both folder tools scan regular files recursively, skipping symlinks and Lumen app data. Snapshots compare metadata only. A move appears as a deletion and an addition. Use SHA-256 checks when a change could leave both size and time unchanged. [繁體中文操作說明](README.zh-CN.md#snapshot-checks-tw)

### Follow changes in an indexed folder

Open **Search → Change subscriptions → Subscribe to folder…** and choose an indexed folder. Lumen saves a local baseline for that folder and its subfolders. After the index queue catches up, choose **Refresh** to see net additions, modifications and deletions. A rename appears as a deletion and an addition. Narrow the list by change, file type and containing folder. The summary works offline using the last indexed state.

Reopening or refreshing preserves the baseline. **Mark all as seen** advances it for the entire selected subscription, including hidden rows. If the index changed during review, refresh and check the new summary first. **Unsubscribe** removes the saved baseline after confirmation and leaves the files in place.

### Create and extract ZIP files

Select downloaded search results and open **ZIP workbench**. Choose **Create ZIP**, enter a filename ending in `.zip`, choose a destination and click **Preview**. Check the names and estimated output size before **Confirm and run**. The archive uses the original filenames. Duplicate names and an existing output ZIP block creation.

Select one or more ZIPs for **Batch extract**. All files go directly into the chosen folder. Use **Skip conflicts** or **Rename automatically** for existing names and collisions within the batch. Review the proposed names. Unsafe paths and links block the entire batch. Limits are 10,000 entries, 64 MiB per file, 2 GiB of output and a 200× extraction ratio.

Use **Review and undo…** or open **Operation log** and confirm undo. The log holds the last 20 batches. Only unchanged outputs go to the Trash. Source and skipped files stay in place. [简体中文](README.zh-CN.md#subscriptions-zip-zh) · [繁體中文](README.zh-CN.md#subscriptions-zip-tw)

### Organize files with rules

Open **Search → Smart organize** and choose a folder. Lumen checks up to 50,000 regular files directly inside it, including files outside the index. It skips links and subfolders. Give each rule a name and a single destination subfolder name, such as `Receipts`.

Use **Add rule** to set up to 100 rules. For example, put a rule for PDFs whose names contain `receipt` above a general PDF rule. Use **Move up**, **Move down** and **Enabled** to control priority. The first enabled rule matching every filled condition wins. Leave a condition blank to ignore it. Extensions accept comma-separated values. File type, byte limits and local modification dates can be combined, with both endpoints included. **Name contains** checks the full filename, ignoring case. Enable **Use regular expression** for patterns such as `^receipt-[0-9]+[.]pdf$`. Choose **Save rules** to keep the order and settings for future sessions.

Select **Preview plan** and check each file’s rule, destination and status. **Confirm moves** creates needed subfolders and moves eligible files on the same volume. Unmatched files, changed sources and conflicts stay in place. Existing files are never replaced. Use **Operation log → Undo batch → Confirm undo** to return unchanged files to free original paths. Move any blockers aside and retry. Empty subfolders remain. The log holds the last 20 batches. [简体中文](README.zh-CN.md#organize-zh) · [繁體中文](README.zh-CN.md#organize-tw)

### Compare folders and sync in one direction

Open **Search → Compare folders**, choose a source and a destination outside each other, then select **Compare and preview**. Check the relative paths and the arrow direction. **Confirm one-way sync** copies only **Source only** and **Source newer** files. A newer destination, equal modification times with different sizes, links and path conflicts are skipped. Destination-only files stay in place. **Same** means matching size and modification time. Contents are not compared.

Open **Operation log → Undo batch → Confirm undo** to put the previous versions back. Later edits are skipped. The log holds the last 20 batches. Keep the hidden `.lumen-sync-*` folder beside the destination. It holds previous versions and undone copies, so the destination needs a writable parent on the same volume.

### Archive cold files and restore them

Open **Search → Archive cold files**. Choose an indexed folder and a separate archive folder on the same volume. Set the minimum days since modification (default 180), inclusive byte limits and file type. **Preview archive plan** shows the count, total size and paths for downloaded, indexed files. Check them before **Confirm and move files**.

Each `Lumen-Cold-*` batch keeps `plan.json`, the files under `files/` in their original relative layout, and `manifest.json` with the original paths, sizes, modification times and outcomes. Use **Restore from manifest** directly or **Open manifest…** from the log. After restarting, select the original `manifest.json` in **Archive cold files**. Keep the batch and this installation’s local receipt intact. Restore skips changed files and occupied paths. Resolve a conflict and reopen the manifest to retry.

### Duplicate workbench · Preview only

In **Search**, load at least two results and choose **Find duplicates**. The workbench compares all loaded results by size and full-content BLAKE3 hash. The checkboxes select paths for copying or exporting to Markdown and CSV. Empty, offline, online-only and unverifiable files are skipped. If no groups appear, load more results and try again. If a path has conflicting versions or group assignments, Lumen skips it and prompts you to refresh the search.

Each group starts with one **Keep** mark on the first full path in sort order. Use the radio buttons to change one group. To replace all marks, choose **First by path**, **Most recently modified** or **Least recently modified** from the **Keep** menu and click **Apply to all groups**. Ties use the first path. The workbench shows extra copies and their estimated size per group and overall. Three identical 4 MB files count as two extra copies totaling 8 MB. Actual disk usage can differ for linked or shared data.

Closing the preview or refreshing the search clears the marks. **The workbench never moves or deletes files.** The separate **Duplicates** sidebar view has its own cleanup controls and rechecks identity, metadata and content before moving copies to the Trash. You can stop a comparison and reuse completed hashes later.

### Duplicate cleanup

Open **Duplicates** in the sidebar. It compares indexed files of at least 1 MiB and shows up to 40 groups. Choose **Clean up group…** or clean up all remaining groups in this view. Keep the current selections, choose **Most recently modified** or **Largest file**, or use **Prefer a folder…** to favor paths inside a folder and its subfolders. Ties and groups with no folder match use the first full path. Identical copies always tie on size. Adjust individual selections and choose **Preview Trash list**.

Read the full paths marked **Keep** and **Trash**. **Edit choices** returns to the rules. Canceling leaves the files untouched. Confirm to recheck each group and move the extra copies to the macOS Trash. If a group stops partway through, review the completed moves in **Operation log** under **Duplicate cleanup**. Before emptying the Trash, choose **Undo batch** and **Confirm undo**. The log holds the last 20 batches. Undo skips changed files and occupied paths. Resolve a conflict and retry, or use Finder if the system could not verify the Trash location. [繁體中文操作說明](docs/ARCHITECTURE.md#cleanup-actions-tw)

## Configure scope, privacy and integrations

The default scan starts at your home folder and skips system locations, most of `~/Library`, applications, packages, common development caches and hidden files. Settings can add roots, choose a first-scan folder, exclude folders or exclude file patterns such as `*.log`. iCloud Drive, cloud-sync folders and external drives can be included. Online-only files remain listed with a cloud or offline marker and are not opened for text, OCR or duplicate hashing.

Open **Settings → Index health** to see **Indexed files**, **Last completed scan** in local time and **Exclusion rule hits**. Each file or folder skipped by index exclusion rules counts once even when rules overlap. A skipped folder counts as one without reading its contents. Partial and canceled scans preserve the time and hit count of the last completed scan of all roots. **No completed scan** means the initial scan has yet to finish. Older indexes show **Not recorded** for hits until the next completed scan.

<a id="index-maintenance"></a>

In **Settings → Index health**, open **Check and repair index** and choose **Check index**. Review counts for **Missing paths**, **Outdated entries**, **Permission denied**, **Duplicate records** and **Orphan entries**. For **undoable cleanup**, select individual **Missing paths**, choose **Review entries**, verify the paths and choose **Confirm index cleanup**. In **Operation log**, select **Index cleanup**, then **Undo batch → Confirm undo** to restore entries. You can retry conflicts.

Outdated means the size, modification time or file version differs. Duplicates are alternate spellings of a path. Check permissions separately. Offline paths, cloud placeholders and unverifiable files are skipped.

- **Clean outdated entries** shows which missing records will be removed and which changed files will be refreshed.
- **Rebuild by folder…** checks an included local folder and its descendants. It can add files, refresh entries, remove missing records and resolve duplicate path spellings. Other folders keep their index data.
- Review the paths and actions before **Confirm index repair**. Each batch supports up to 50,000 entries. Both operations update only the index, run a new check automatically and **cannot be undone**. Compare the new counts. **Export diagnostic summary** saves seven counts in `lumen-index-health.json` in Downloads, without paths or filenames. A name collision adds a numeric suffix. [简体中文](README.zh-CN.md#index-maintenance-zh) · [繁體中文](README.zh-CN.md#index-maintenance-tw)

The check skips configured roots themselves and missing paths with an iCloud placeholder. If a placeholder appears before confirmation, the whole batch is cancelled. Check again before selecting entries. If one appears before undo, that entry stays available for retry while other entries can be restored. No files on disk are moved or deleted.

Undo is available for the latest 20 shared batches in this session. A full index reset, clearing file activity or changing OCR settings invalidates earlier index cleanup snapshots. If the undo data is too large, repeat the check and select fewer entries.

Under **Settings → Index health**, the **Index change queue** shows **Pending changes** as counts of distinct paths and parent folders. **Last batch** shows the local time and result. Choose **Pause queue** to finish the current batch and keep collecting changes. Repeated events for the same path count once while waiting. **Resume queue** checks the latest disk state, including changed directory trees. Manual scans and background reading have separate controls.

The queue stays in memory for this app session. If the watcher misses events or exceeds 8,192 pending paths, processing requests a scan of all configured roots. A failed write pauses the queue for retry and requests a rescan. The usual startup scan reconciles changes after a restart.

**Recent scan errors** lists up to ten entries, newest first, with a time, category and count. The index retains grouped errors for unavailable roots, folder traversal and file metadata. Scan worker failures come from the current app session. The panel shows no file names or paths. Use **Refresh diagnostics** to read the latest figures or **Rescan Now** to scan the configured roots. Confirm the scan scope first if prompted.

In **Settings → Index scope presets**, enter a unique name and choose **Save current scope**. A preset captures **Scan locations**, **Excluded folders**, **Skip by folder name or type** and **Index exclusion rules**. Cloud and external drive switches stay global. **Current preset** shows the matching name or **Custom scope** if no saved preset matches. Finish or discard pending edits before saving or switching.

Select a preset to see which locations and rules would be added or removed, any unavailable locations and an estimate of how many indexed files would fall outside the new scope. Choose **Switch to preset** to apply all four lists together and schedule one scan. The scan determines new matches. If the preview expires, choose **Reload settings** and select the preset again. To remove a saved copy, choose **Delete preset** and then **Confirm deletion**. The active scope and files on disk stay unchanged.

Open **Settings → Index exclusion rules** to add, edit or remove a **Path prefix**, **Folder name** or **Extension**. A path covers that exact file or folder and its descendants. Folder names match whole folders anywhere, including inside a nested scan root. Extensions accept `pdf`, `.pdf` or `*.pdf` regardless of case. These additional rules start empty and leave existing exclusions in place.

Choose **Preview impact** to count currently indexed matches once, even when rules overlap. Only **Confirm and apply** saves the draft and schedules a scan. The next scan removes matching index entries and skips new matches. Files on disk stay untouched. Preview again after editing or if the count changes. **Discard changes** restores the saved rules.

New installations start with an English interface. Settings can switch to English, 简体中文, 繁體中文 or **Auto**. The selected preference is saved and applies to the main window, Quick Search and the menu bar. Settings also control content search, OCR, Search by Meaning, background work, appearance, the Quick Search shortcut and update checks.

The index, settings and logs stay on this Mac. Lumen has no telemetry or analytics code and does not upload file names, file contents, OCR results or the index. The expected network paths are an optional update check that reads `latest.json` from GitHub Releases and an optional Apple language-model request for Search by Meaning. See the full [privacy statement](docs/PRIVACY.md).

The app bundle includes the `lumen` CLI. Raycast and Alfred use the same parser and relevance order, and the app accepts `lumen://search`, `lumen://ask` and `lumen://quick` links.

### Move a workspace between Macs

Open **Settings → Workspace package**. **Export workspace** writes `lumen-workspace.json` in Downloads with a numbered suffix if needed. The package contains smart collections and their condition groups, saved searches with pins, named and pinned search history, and favorites with groups. It contains full paths and queries. Keep it private. File contents, the index, recent files, usage counters and app preferences stay on the original Mac.

Choose **Import workspace…** and select a full workspace JSON file. Individual collection or saved-search exports use their own import buttons. Review the counts and conflicting names. Choose **Skip conflicts** or **Rename imported copies** to preview numbered copies, then click **Import package**. Matching history keeps local names and gains missing names and pins. Favorites merge by exact path and keep local group assignments.

The package is applied in one write. Invalid data, an exceeded limit (1,000 searches, 20 history entries or 100 favorites), changes since preview or a write failure leave the workspace unchanged. Review a fresh preview after a conflicting edit.

## Screenshots

<p align="center">
  <img src="docs/assets/demo.gif" alt="Type a query, move the active result with the keyboard and open Quick Look" width="88%">
</p>

<table>
<tr>
<td width="50%"><img src="docs/screenshots/v092-first-en.jpg" alt="First scan with name search available while background indexing continues"><p align="center"><sub>First scan with background work</sub></p></td>
<td width="50%"><img src="docs/screenshots/v092-semantic-en.jpg" alt="Meaning search with hybrid relevance scores for a Hokkaido snow trip"><p align="center"><sub>Meaning search with hybrid ranking</sub></p></td>
</tr>
<tr>
<td><img src="docs/screenshots/v092-settings-en.jpg" alt="Settings with search options, update checks and privacy diagnostics"><p align="center"><sub>Settings, updates and diagnostics</sub></p></td>
<td><img src="docs/screenshots/v092-empty-en.jpg" alt="Empty search state with clear next-step actions"><p align="center"><sub>Empty state with next steps</sub></p></td>
</tr>
<tr>
<td><img src="docs/screenshots/v092-quick-en.jpg" alt="Keyboard-first Quick Search panel with an active result"><p align="center"><sub>Quick Search with keyboard selection</sub></p></td>
<td><img src="docs/assets/hero-en.jpg" alt="Search results for contract with a selected PDF and a text snippet"><p align="center"><sub>File search with text snippets</sub></p></td>
</tr>
</table>

Screenshots and the animation use the `app/ui` browser-preview fixture with fictional sample files. No real file paths are included.

## Command palette

Click **Commands** in the main sidebar or press `⇧⌘P` or `Ctrl+Shift+P`. Type parts of an action, saved search name or query. For example, `stgs` finds **Settings**. You can combine a word from a saved name with one from its query. Use ↑ and ↓ to select, then Enter to run. Click a result to run it directly. Esc closes the palette and returns focus to where you started.

With the field empty, recently used actions and saved searches appear first. When you type, closer matches take priority and recent use breaks ties. Actions keep only their IDs and timestamps on this device. Saved searches use their existing usage history and run with their saved filters. If the selected search changes or disappears, the palette clears the selection. If that leaves no matches, shorten or clear the text to see other choices. Enter runs nothing until an item is selected. Conflicting IDs and invalid searches are skipped.

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `⌥ Space` | Open Quick Search. Change the shortcut in Settings. |
| `↑` `↓` | Move through results or menu items. |
| `Return` | Open a file or run the selected saved search. |
| `⌘ Return` | Show the selected file in Finder. |
| `Space` | Select a main-window result or preview the focused Quick Search result. |
| `⇧ Space` | Quick Look from the search field or a result. |
| `⌘K` | Focus main search or open Quick Search Actions. |
| `⇧⌘P` / `Ctrl+Shift+P` | Open the main window command palette. |
| `⌘C` / `Ctrl+C` | Copy selected paths. With no selection, copy the focused path. |
| `⌘1`–`⌘9` or `Ctrl+1`–`Ctrl+9` | Run a numbered pinned saved search in Search or Quick Search. |
| `⌘O` | Open a typed Quick Search query in the main window. |
| `Esc` | Close Actions, return from a saved search or close Quick Search. |

## Install and build

### Homebrew

The project cask is staged but its checksum is not yet matched to a verified `0.9.2` DMG. Wait for release CI and the [cask status](Casks/lumen-finder.rb) to be updated before installing.

```bash
brew tap lyinet/lumen-finder https://github.com/lyinet/lumen-finder
brew install --cask lumen-finder
```

### Verified DMG releases

When a matching tagged release is published, download its DMG from [GitHub Releases](https://github.com/lyinet/lumen-finder/releases), move `Lumen.app` to Applications and follow the first-launch guidance in [Known limitations](#known-limitations). Current candidate builds are not notarized by Apple. Lumen requires macOS 11 or later. Full Disk Access is optional and helps when scanning protected folders or external volumes.

### Build from source

The engine and CLI use Cargo. The macOS app also needs Xcode Command Line Tools, the Tauri CLI and a Swift OCR helper. The helper binaries are generated during the build and are absent from the repository.

```bash
xcode-select --install
curl https://sh.rustup.rs -sSf | sh
cargo install tauri-cli --version "^2" --locked
git clone https://github.com/lyinet/lumen-finder.git
cd lumen-finder
```

Build a single-architecture app for the current Mac.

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

The [build workflow](.github/workflows/build.yml) combines arm64 and Intel helpers and the CLI with `lipo`. Pull requests, pushes to `main` and manual runs produce preview artifacts under **Lumen-macos-universal**. These previews use an ad-hoc app signature and skip Apple notarization and updater signing.

Run repository checks with Node.js 24, Python 3.11+ and Rust. The engine job reproduces its translation, UI and release-tooling step with the same Node checks, shell syntax checks and Python CI tests. A macOS job that needs the engine job may be skipped when that step fails, so diagnose the first engine failure before treating the workflow as healthy.

```bash
for check in scripts/check-*.mjs; do node "$check" || exit 1; done
bash -n scripts/ci/*.sh
python3 -B -m unittest discover -s scripts/ci -v
cargo test --locked --workspace -- --test-threads=1
```

The focused synthetic reliability regression is `node --single-threaded scripts/check-index-collection-reliability.mjs`.

The current CI state is defined by the latest GitHub Actions run after a push. Local checks provide the equivalent failure signal and do not establish that Actions is green.

The app build and OCR helper require macOS. The first build needs access to the locked Cargo dependencies.

## CLI and integrations

The app bundle contains `Lumen.app/Contents/MacOS/lumen`.

```bash
lumen scan [ROOT ...]
lumen search "合同" kind:pdf
lumen content
lumen ask "snow videos from the Hokkaido trip"
lumen stats
lumen dupes
lumen --json search invoice
lumen --version
```

`lumen ask` needs the bundled `lumen-ocr` helper and a usable macOS language model. `--json` is suitable for automation. The [Raycast source](integrations/raycast) and [Alfred workflow](integrations/alfred) call the same CLI. See the [integration guide](docs/integrations.md) for setup and troubleshooting.

After installing Lumen, `node scripts/verify-install.mjs` checks the installed CLI version, JSON output and Alfred Script Filter output without scanning a folder.

## FAQ

<details>
<summary><b>Can I search before the first scan finishes?</b></summary>

Yes. Name and metadata results appear after the first committed rows. Text extraction, OCR and Search by Meaning continue in separate background passes.
</details>

<details>
<summary><b>Why is a cloud-only file listed without searchable text?</b></summary>

Lumen can keep its name and metadata without opening the file. Opening it in Finder may make macOS download it. After it is local, a later scan can read it when the relevant option is enabled.
</details>

<details>
<summary><b>Does Lumen send my files anywhere?</b></summary>

No. File data and the index stay local. The update check and optional Apple language-model request are described in [Privacy](docs/PRIVACY.md).
</details>

<details>
<summary><b>Where does Lumen store its data?</b></summary>

The SQLite index, settings, caches and WebKit data live under `~/Library` in the app's `app.lumen.desktop` directories. The local log can include file and folder paths, so review it before sharing a report.
</details>

<details>
<summary><b>How do I uninstall it?</b></summary>

With Homebrew, run `brew uninstall --zap --cask lumen-finder`. For a manual uninstall, quit Lumen, remove the app from Applications, turn off **Open at login** and remove the app's `app.lumen.desktop` directories if you also want to delete local index and settings data.
</details>

## Performance evidence

The current bounded benchmark uses a synthetic SQLite index and an isolated Linux runner. At 50,000 rows, 11 queries met the warm P95 target of 120 ms in three trials. The slowest recorded first call was 1,111 ms. This does not represent a real Mac, a physical file walk, a large OCR queue or a 300,000-row result. Full conditions and raw data are in [docs/search-performance.md](docs/search-performance.md).

## Architecture

```text
app/ui              vanilla JavaScript and CSS with a browser preview
app/src-tauri       Tauri 2 shell, windows, tray, hotkey and Finder actions
crates/lumen-core   scanner, watcher, SQLite WAL, FTS5, pinyin, content and OCR queues
crates/lumen-cli    command-line and integration surface
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for design details and [docs/PRODUCT.md](docs/PRODUCT.md) for the product plan.

## Contributing

Issues and pull requests are welcome. The engine is MIT-licensed and its tests run on Linux and macOS. Include the command you ran and the platform when reporting behavior or performance results.

## License

Lumen is licensed under the MIT License. See [LICENSE](LICENSE). Major third-party dependencies and the limits of this offline license snapshot are listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

<p align="center"><sub>MIT License · Made with Rust 🦀</sub></p>
