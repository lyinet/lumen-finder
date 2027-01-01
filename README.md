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

Lumen is a macOS file finder for the files you create, download and keep. It indexes names, folders and supported document text on your Mac, then lets you search from a small keyboard-first panel or the full app. Chinese names also work with pinyin and initials.

## Release status

Version `0.9.2` is in preparation. See the [changelog](CHANGELOG.md) and [candidate release notes](docs/release-notes-v0.9.2.md).

**v1.0 planning** · [Milestones and known limitations](docs/v1.0-plan.md#english) · [Real Mac checklist](docs/v1.0-qa.md#english) · [Upgrade paths](docs/v1.0-upgrade.md#english)

## Known limitations

- **Real Mac testing is pending.** The menu bar, live file updates, external drives, Vision OCR, Search by Meaning, VoiceOver and in-app updates still need testing on macOS. Meaning search may need a language model from Apple.
- **Performance data covers [synthetic Linux tests](docs/search-performance.md).** A physical file walk and the 300,000-row target remain unverified.
- **Installation is pending verification.** Developer ID signing and Apple notarization are incomplete. macOS may block the first launch from a DMG or Homebrew. The [staged cask](Casks/lumen-finder.rb) lists `0.9.2` with the previous DMG’s SHA-256. Wait for release CI to verify the new DMG and update the checksum before installing via Homebrew.

**Real Mac QA checklist** · [English](docs/qa-checklist.md#english) · [简体中文](docs/qa-checklist.md#简体中文) · [繁體中文](docs/qa-checklist.md#繁體中文)

## What Lumen does

- **Search names and folders** with substrings, English text, Chinese text, full pinyin or pinyin initials.
- **Search during the first scan**. Name and metadata results appear as soon as the first committed rows arrive. Text extraction, OCR, semantic indexing and watcher updates continue as separate cancellable background tasks that respect Pause, battery and Low Power Mode.
- **Search supported document text and images** after the background reading pass. Text extraction covers plain text, RTF, HTML, Office Open XML, OpenDocument, EPUB and PDF text layers. Apple Vision reads images and scanned PDFs when OCR is enabled.
- **Search by meaning with hybrid ranking** in the beta feature. A local language model supplies the meaning score while keyword evidence keeps exact and strong name matches near the top. macOS may request a language asset for a missing language.
- **Use the app with the keyboard and assistive technology**. Main Search and Quick Search expose roving focus, active-result semantics, VoiceOver labels, visible focus, reduced-motion handling and higher-contrast states.
- **Select and export result lists**. Click a result checkbox, use `⌘`/`Ctrl`-click or `Shift`-click, or focus a row and press `Space`. The toolbar shows how many files you selected. Copy their paths or export a Markdown or CSV list with file names, paths, sizes in bytes and ISO 8601 modification times.
- **Group Search results by file type**. Choose **Group by type** to arrange loaded results under Documents, Images, Audio, Video, Code or Other. Each heading shows its count and can be collapsed or expanded with the mouse or keyboard. Collapsing a group keeps its selected files in the batch count and in both exports.
- **Find duplicates in Search**. Choose **Find duplicates** to compare the currently loaded results, including earlier pages. Load more results first to widen the check. Lumen groups nonempty local files by size and full-content BLAKE3 hash, even when names differ. It skips offline, online-only and unverifiable files. Check files or entire groups, use `Shift`-click for a range or `⌘A`/`Ctrl+A` for all groups, then copy paths with `⌘C`/`Ctrl+C` or export Markdown or CSV with group numbers. This dialog has no delete action. Closing it preserves your original search selection.
- **Keep the index current** with incremental scans and a live file watcher. New files become searchable by name as committed rows arrive during the first scan. Text, OCR and meaning indexing continue in the background.
- **Include iCloud Drive, cloud sync folders and external drives** when enabled. Files that are online-only remain listed with a cloud or offline marker. Lumen does not open them for text, OCR or duplicate hashing.
- **Review duplicates safely and export diagnostics**. Lumen rechecks file identity, timestamps and content before moving selected copies to the Trash. The duplicate scan can be stopped and resumed with completed hashes cached. Diagnostics include app version, index size and recent error categories without file contents, names or paths.
- **Configure the app in Settings**. Choose language, scan locations, exclusions, search powers, background-work rules, appearance, the Quick Search shortcut and update checks. Updates are checked and installed only after you choose.
- **Use the three integration entries** through the bundled `lumen` CLI, the Raycast source in `integrations/raycast` and the Alfred workflow packaged by CI. They share the same parser and relevance order. The `lumen://` URL scheme is also available for search, meaning search and Quick Search.

The default scan starts at your home folder and skips system locations, most of `~/Library`, applications, packages, common development caches and hidden files. You can add roots, choose a single folder for a first scan, exclude folders, and exclude file types such as `*.log` in Settings.

## Privacy

The file index, settings and logs stay on this Mac. Lumen has no telemetry or analytics code and does not upload file names, file contents, OCR results or the index.

The app has two expected network-related paths.

1. The update check reads the small `latest.json` manifest from GitHub Releases. It runs when update checks are enabled. Installing an update happens only after you choose it.
2. Search by meaning can ask macOS to download an Apple language model when that model is missing. The model download is handled by macOS. File content stays on this Mac.

Opening an online-only iCloud or cloud-provider file in Finder can make macOS download it. Lumen avoids opening that file for indexing. See the full statement in [docs/PRIVACY.md](docs/PRIVACY.md).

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
<td><img src="docs/assets/hero-en.jpg" alt="Search results for “contract” with Contract — Northwind.pdf selected and a snippet of its text visible"><p align="center"><sub>File search with text snippets</sub></p></td>
</tr>
</table>

Screenshots and the animation use the `app/ui` browser-preview fixture with fictional sample files. No real file paths are included.
Preview the [English and Chinese covers](docs/assets/cover-preview.jpg) or the [screenshot contact sheet](docs/assets/preview-sheet.jpg).

## Search syntax

Free-text terms match the file name, parent folders and pinyin fields. When full-text indexing has read a supported file, the same terms can match its text and show a snippet. Combine filters with free text.

| Write | Meaning |
|---|---|
| `invoice` `合同` `hetong` `ht` | Name or folder substring. Chinese names also match full pinyin and initials. Latin letters in names are accent-insensitive, so `resume` finds `Résumé`. |
| `name:invoice` | File name only. It excludes document text and folder names. |
| `kind:pdf` | File type. Values include `document`, `spreadsheet`, `presentation`, `pdf`, `ebook`, `audio`, `video`, `image`, `archive` and `design`. Friendly aliases such as `doc`, `sheet`, `slides`, `music`, `photo` and `zip` are accepted. |
| `ext:key` | File extension, without the leading dot. |
| `in:Downloads` | Folder path contains the value. Use `in:"Application Support"` for a value with spaces. `folder:` is an alias. |
| `cloud:dropbox` | Provider filter. Known values include `icloud`, `dropbox`, `onedrive`, `gdrive`, `box`, `baidu` and `nutstore`. A CloudStorage folder name also works. Use `cloud:any` for all cloud providers or `cloud:none` to exclude them. |
| `>100mb` `<=2gb` | File size. Units include `b`, `kb`, `mb`, `gb` and `tb`. `>` and `<` exclude the boundary. `>=` and `<=` include it. |
| `after:2024-03` `before:2025` | Modification date. The parser accepts `YYYY`, `YYYY-MM` and `YYYY-MM-DD`, with `/` and `.` separators. |
| `"meeting notes"` | Exact phrase. A colon inside a quoted phrase such as `"meeting: 10:30"` is literal. A filter can also have a quoted value, as in `name:"meeting notes"`. |

Aliases include `type:` and `is:` for `kind:`, `since:` for `after:`, and `until:` for `before:`. Simplified and Traditional Chinese filter keys are supported, including `类型:`, `檔名:`, `副檔名:`, `資料夾:`, `雲端:` and `之後:`. The **?** button in the search bar lists the forms available in the UI language.

## Saved searches and smart collections

In **Search**, enter a query, select file types or do both. For example, search for `invoice after:2025`, select **PDF** and sort by **Newest**. Choose **Save search**, name the rule and check its filters and sort order.

- Leave **Save to** on **Saved searches** to reopen the rule with one click below the search bar. **By meaning** searches are saved here and require a query.
- In **Search** or with the **Quick Search** field empty, press `⌘1`–`⌘9` or `Ctrl+1`–`Ctrl+9` to run one of the first nine pinned searches. Each shows its shortcut beside its name. Pin, unpin or move a search to change the numbers. **Recently used** and **Most used** keep the same numbers.
- Under **Saved searches**, choose **Export visible list as JSON** to download `lumen-saved-searches-visible.json`. It includes every search matching the current filters in the order shown, including rows you need to scroll to see. If the list is empty or no searches match, Lumen shows a message and creates no file.
- Choose **Export all as JSON** to back up every saved search in storage order to `lumen-saved-searches.json`, regardless of filters or sorting. This button is disabled when there are no saved searches.
- Both files use UTF-8 and the same `lumen-finder.saved-searches` v1 format. They contain only names, queries, file types, sort order, **By meaning** and pin status. Local IDs, pin order, run counts, last-used times, history and results stay on this device. Check the names and queries before sharing.
- Choose **Import JSON** and select either file to add copies with new IDs, no pins and zero usage. Older v1 files without `pinned`, version 0 and unversioned backups are supported, including a plain array of rules. Lumen rejects unreadable files, malformed JSON, invalid file structures and unsupported versions before writing. It saves the accepted entries together. If saving fails, none are added.
- Lumen processes entries in file order. It numbers matching names, including repeats within the file, as `Invoices (2)`, `Invoices (3)` and so on. Existing searches stay intact, including changes made in other windows. Names are trimmed and compared using Unicode NFC, with case preserved. Manual saves and renames still require a unique name.
- You can save, duplicate or import up to 1,000 searches in total. Larger existing lists stay intact and can still be edited. After import, the list refreshes and shows separate counts for added searches, invalid entries skipped and valid entries that exceeded the limit. If the list fails to refresh, the counts still show what was saved. Check your searches before importing again.
- In the main window, click **Duplicate** on a saved search to keep its query, file types, sort order and **By meaning** setting in a new, unpinned search. Lumen picks the first available name, such as `Invoices copy` or `Invoices copy 2`. If another window changes, renames or deletes the original first, Lumen shows a message and creates no copy.
- Running a saved search from the main window or Quick Search updates its local run count and last-used time. Older searches start at zero. Renaming a search keeps its usage. Duplicates and imports start fresh, and JSON exports omit usage. If another window edits or deletes the rule before the update, the old shortcut adds no run.
- In the main window, **Original order (pinned first)** is the default. Use the arrows to reorder pins within their group. The first and last pins disable the corresponding arrow, and their order survives restarts. Choose **Recently used** for the latest runs first, or **Most used** for the highest counts first, breaking ties by last use. Both views label pins without moving them to the front. Switching views leaves storage and full backup order unchanged.
- Use **Filter by name** or **Filter by query** to find part of a saved name or query. Both ignore case and surrounding spaces. The query filter searches only the saved query text. For example, enter `Invoices` in the name field and `after:2025` in the query field, then select **Pinned only** to see pinned searches that match both.
- Filter by run count with **All run counts**, **Never used (0 runs)**, **1–5 runs** or **6+ runs**.
- Filter by last use with **Any time**, **Used today**, **This week**, **This month** or **Never used**. The day starts at local midnight, the week on Monday and the month on the first day. A search you ran today counts toward all three periods. **Never used** includes older searches without a recorded last use. The list updates at midnight or when you return to the window after a date change.
- All five filters work together (AND). The header shows how many searches would match each run count and last-use range with the other filters still applied. **Clear filters** resets both text fields, **Pinned only** and both ranges to show the full list. Separate messages explain when the list is empty and when no searches match. Filtering preserves the selected sort, pin order, usage details, row actions and `⌘/Ctrl+1–9` pinned-search shortcuts.
- **Pin visible** and **Unpin visible** apply to every matching search, including those below the scroll area. Each button shows how many searches would change. Click once to apply the change and see the count. If the list is empty or all matches already have the requested pin status, Lumen explains why nothing changed.
- New pins follow existing pins in the order shown. Unpinning keeps the remaining pins in order and closes gaps in the shortcut numbers. Your filters and sort stay active, so unpinned searches disappear from **Pinned only**.
- Choose **Copy visible list as Markdown** to copy all matching searches in the order shown. Each bullet includes the name, a summary of the search conditions, a pin label when pinned and the run count. Lumen confirms how many searches it copied. If the list is empty or no searches match, Lumen shows a message and leaves the clipboard unchanged.
- Choose **Smart Collections · My collections** for a keyword search or a file type filter alone. Click its card in **Collections** to see current matches. **Open in Search** restores the query, types and sort order in the search bar and toolbar.
- In **Collections**, choose **Export collections JSON** to download every named smart collection as a portable backup. The file contains each name, query, file-type filter and sort order, without a local ID. Choose **Import collections JSON** to restore it on another device. Lumen checks the versioned JSON shape and skips invalid entries. A name already present is skipped and the existing collection is never overwritten. The export button is disabled when there are no named collections.
- Open a built-in collection or one of **My collections** and choose **Copy Markdown list**. Each bullet contains the filename and full path (`- filename — /full/path`), with Markdown characters escaped in both fields. The list follows the current filters and display order and includes only the files shown (up to 300). When the list is empty, the button is disabled and a message explains why.
- The **Recent searches** section below the search bar keeps up to 20 recent conditions locally. When the empty search box is focused, it also offers clickable suggestions. It removes duplicates, moves a repeated condition to the front, and lets you run, delete one, or clear all. It restores the keyword, file types, sort order and meaning-search mode after a restart.
- Select **Recent & Frequent** beside **Recent searches** to reopen files. Lumen stores the path, open count, last open time and Quick Search pin status for up to 50 distinct files in the local configuration. **Recently opened** shows the newest first. **Most opened** sorts by count, then by recency. Only successful opens count, including those from the quick panel. Missing files and disconnected drives show a message when you try to reopen them. Remove one entry or clear this list without deleting files or changing search history or sidebar activity.
- **Recently opened** groups files by the date you last opened them in your local time zone. Of the last seven calendar days, **Today** and **Yesterday** each have their own group. **This week** covers the remaining five days (2–6 days ago), even across a Monday. **Earlier** covers 7 or more days ago. Each heading counts only files that match your search and filters. Empty groups disappear. **Most opened** stays ungrouped.
- In **Recently opened** or **Most opened**, choose **Copy Markdown list** to copy every file matching the current search and filters in display order. Each bullet includes the filename and full path (`- filename — /full/path`), with Markdown characters escaped. Group headings are omitted. When no files are visible, the button is disabled and a message explains why.
- Select the star beside a search result or a file in **Recent & Frequent** to pin or unpin it. You can also focus a result and press `Shift+F10` to use its menu. Open **Favorites** beside **Recent & Frequent** to reopen files or remove a pin. Lumen stores up to 100 distinct paths in local settings, newest pin first. At the limit, remove a pin before adding another. Missing and offline files stay pinned until you remove them.
- Open **Favorites** or **Recent & Frequent** below the search bar or from **Collections** in the sidebar. Combine type, date modified and size under **Smart Collections**. Each option counts files matching the other filters, including the path text and any favorite group. Choose **All types**, **Any date modified** or **Any size** to reset one filter.
- Choose **Save collection**, enter a unique name and select **Save**. Lumen saves the rules on this device, including spaces in the path filter. For example, save documents modified this week that are at least 100 MiB. New matches appear automatically, even after a restart.
- Under **Saved file collections** in the sidebar, click a name to reopen the original list. Click the star or clock count to see matching favorites or recent files. Only favorites use the saved group, including **Ungrouped**. A group that was renamed or removed matches no favorites until a group with that name exists again.
- Open a saved collection and choose **Rename collection**, or click **Delete collection** twice within three seconds. Deleting a collection leaves files, pins and history intact. If another window changed the saved collections, review the refreshed list before retrying.
- The modification date filters **Today**, **This week** (from Monday) and **This month** use local calendar dates and can overlap. **Before this month** covers older files. **Large files** starts at 100 MiB. The list reads modification times and sizes without opening file contents. If metadata is unavailable, for example on a disconnected drive, the filename still determines the type. Missing values are skipped in date or size filters.
- In **Favorites**, choose **New group**, enter a name and choose **Save**. Use the menu beside a favorite to move it to one group or back to **Ungrouped**. Group names and assignments are saved on this device. Existing pins without a group, new pins and paths imported from TXT or Markdown start in **Ungrouped**.
- In **Favorites → Export groups**, save `lumen-favorite-groups.json` (UTF-8, `lumen-finder.favorite-groups` v1). The `groups` array stores each group’s `name` and full `paths`, including empty groups and groups hidden by filters. It excludes **Ungrouped** and file contents. Export is disabled until a named group exists.
- Choose **Import groups** to merge a backup. Lumen rejects unreadable files, invalid JSON and unsupported formats or versions. A blank name, a control character in a name or a malformed path invalidates the whole group. Paths must be absolute and cannot contain empty, `.` or `..` segments. Names are trimmed and compared case-sensitively after Unicode NFC normalization. Lumen skips the whole incoming group if its name already exists locally or matches an earlier valid group in the file.
- Existing pins keep their order and group. Ungrouped pins can join a group. New paths are appended in backup order up to 100 total favorites. The first group to claim a path keeps it. Groups can remain empty. The summary counts added, duplicate and invalid groups, then assigned, skipped and over-limit paths. Each distinct path over the limit counts once.
- Each click on **Import groups** accepts one file selection. After you cancel, choose a file or start another group import or export, Lumen ignores any further selection from the old picker. After a refresh, you can retry immediately, even while the old file or list is still loading.
- From the moment you choose **Export groups** or **Import groups**, including time in the file picker, a refresh of Favorites in this window cancels the pending transfer. This applies even if the list looks the same or a change was undone. Before downloading or merging, Lumen also checks the full list and groups against the saved data. If you see “Favorites refreshed” or “Favorites changed,” review the list and try again.
- Closing **Favorites** while choosing a file, reading it or checking the list cancels the transfer. Once a save has started, closing the window cannot undo it.
- In the browser preview, tabs use Web Locks to take turns saving favorites. Without Web Locks, Lumen checks for an overwrite immediately after saving. It cannot catch every conflict, so edit favorites in one tab at a time.
- Choose **All**, **Ungrouped** or a named group above the list. You can also filter by filename or path and export just the visible files. Select a named group to **Rename** it or choose **Delete group** twice within three seconds. Deleting a group moves its favorites to **Ungrouped** and preserves their pin order. To clear favorites or remove missing pins, clear the group, all three collection filters and the text filter.
- If another window changes the groups while you rename a group or confirm its deletion, Lumen cancels the action and shows “Favorites changed.” Select the group again and check its contents before retrying.
- **Order added** keeps the saved order, with new pins first. Choose **Name A–Z** to sort by filename. Lumen remembers this choice on this device. Switching back restores the original order, including for imported lists.
- Opening **Favorites** checks whether the paths exist without reading file contents. With all filters cleared, choose **Remove missing favorites** and click again within three seconds. Lumen rechecks the paths before removing the pins marked **Missing path**. Offline drives are skipped. If the check fails or the missing paths change, nothing is removed. Choose **Undo cleanup** before closing the dialog or changing the list to restore the pins in their original positions and groups. If another window adds a favorite after the cleanup succeeds, Lumen keeps the new list and disables undo. This never deletes files.
- In **Favorites**, choose **Clear all favorites** and click again within three seconds to confirm. To cancel, wait for the confirmation to expire or close the dialog. Choose **Undo clear** to restore the original order and group assignments. Closing the dialog, adding favorites or changing groups ends the undo period. If another window adds a favorite after clearing succeeds, Lumen keeps the new list and disables undo. Clearing favorites leaves files and history intact, and clearing history keeps your favorites.
- Open **Favorites** or **Recent & Frequent** and type any part of a filename or path. The filter ignores case but matches spaces, including leading and trailing spaces. The count shows matches and total files. Use `Tab` to reach the file actions. Press `Esc` to clear active filters one at a time, starting with text, then the collection and finally the group. Press it again to close the dialog. Clear all filters to show the button for clearing the entire list.
- In **Favorites**, choose **Copy Markdown links** for a list of filenames linked to local `file:///` URLs, or **Export as text** for `lumen-favorites.txt` (UTF-8, one full path per line). Paths containing line breaks are quoted as JSON strings. Both actions use only the files shown, in the order shown. With no files to export, a message appears and both buttons are disabled. Filtering and exporting leave saved order and stars unchanged.
- In **Favorites → Import list**, paste either export or use **Choose file** to load a local UTF-8 TXT or Markdown list. Review or edit the text, then select **Add to Favorites**. Lumen keeps all existing favorites in order, even with a filter active, and appends new paths in list order. The summary counts additions, skipped entries (invalid lines or exact duplicates) and distinct paths over the 100-file limit. Blank lines are ignored. Importing never opens the listed files or changes **Recent & Frequent**.

Choose **Edit** on a saved search or inside a collection to rename it or change its conditions. Click **Delete** twice to confirm removal. Lumen stores these rules locally across restarts and runs them against the current index. Removing a rule leaves your files untouched.

If another window changes a saved search, even just by pinning or unpinning it, Lumen cancels any pending deletion from the list or an open edit dialog. Review the updated search before confirming again.

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `⌥ Space` | Open Quick Search globally. The shortcut can be changed in Settings. |
| `↑` `↓` | Move through results. |
| `Return` | Run the selected saved search in Quick Search or open the selected file. |
| `⌘ Return` | Show the selected file in Finder. |
| `Space` | Toggle the focused row in main search. In Quick Search, preview the focused result. |
| `⇧ Space` | Quick Look from the search field or a result. |
| `⇧ ↑` `⇧ ↓` | Add a range to the selection in main search. |
| `⌘`/`Ctrl`-click, `Shift`-click | Toggle a result or add a result range to the selection. |
| `⌘A` / `Ctrl+A` | Select all loaded results while a main search row has focus. |
| `⌘C` | Copy selected paths in result order, one per line. With no selection, copy the focused path. Selected text in the search field takes priority. `Ctrl+C` also works on a focused main search row. |
| `⌘K` | Focus search in the main window. In Quick Search, toggle **Actions** for the selected saved search or file. |
| `⌘1`–`⌘9` or `Ctrl+1`–`Ctrl+9` | Run the numbered pin in Search or when Quick Search shows saved searches. |
| `⌘1`–`⌘9` | Switch views in the main window. In Search, pinned searches take priority for their assigned numbers. |
| `⌘1`–`⌘7` | In Quick Search, select a result type from left to right. Visible numbered pins take priority. Click a type to select it at any time. |
| `⌘Y` | Quick Look from the Quick Search panel. |
| `⌘O` | Show a typed Quick Search query in the main window. |
| `Esc` | Close the Actions menu, return from a search, or close Quick Search from the empty field. |

Open **Quick Search** (`⌥ Space`) with an empty field to see **Saved searches** above **Recently opened**. Use `↑` / `↓` to select a search and press `Return`, or click its name. The panel runs the saved query with its file types and sort order, including rules with only a file type. **By meaning** searches use the saved file types and rank results by meaning. If the list is empty, choose **Save search** in the main window to add your first shortcut.

To pin a saved search, select it, press `⌘K`, press `↓` to choose **Pin search**, then press `Return`. Repeat with **Unpin search** to undo it. You can also right-click the search or click **Actions**. Quick Search and the main window show **Pinned** searches first. Use the main window arrows to reorder the pinned group. Unpinned searches retain their saved order. Pins and their order survive restarts and renames. JSON exports include pin status, but pin order stays on this device. Imported copies start unpinned.

Press `Esc` or click **Back to saved searches** to return to the selected shortcut, even when the rule has no text. Editing the field starts a regular keyword search. `⌘O` is available for typed queries. Shortcuts don't count toward the eight recent files or the file type totals.

In **Quick Search** (`⌥ Space`), leave the search field empty to see up to eight **Recently opened** files. Select a file and choose **Actions → Pin** (`⌘K` or right-click). **Pinned** comes first, followed by **Today**, **Yesterday** and **Earlier**. Pinned files count toward the same eight slots. For example, two pins leave room for six other files. Within each date group, the most recently opened files come first. Quick Search fills the eight slots before applying the type filter.

Select a pinned file and press `Alt+↑` or `Alt+↓` (`⌥↑` or `⌥↓` on Mac) to move it one place. You can also choose **Move up** or **Move down** in **Actions**. The file stays selected. With a type filter active, the two adjacent visible pins swap places and hidden pins keep their positions. Reopening a file or restarting Lumen preserves the pin order.

Choose **Actions → Unpin** to return a file to its original date group if it still fits in the list. Pin it again to put it at the end of **Pinned**. Pinning and reordering preserve the last open time and open count. Pins are saved in the local **Recent & Frequent** history and are independent of **Favorites**. Removing a record, clearing the list or falling out of the 50-file history also removes the pin. When Quick Search confirms a file is missing, it clears the pin and keeps the history entry. Disconnecting a drive keeps its pins.

Dates use your current time zone and update at local midnight. Empty groups disappear. Headings don’t count toward the eight files, and `↑` and `↓` skip them.

Press `Return` to open the selected file or click it. Clear a typed query to return to saved searches and recent files. Click a type above the results. When the saved searches are hidden, press `⌘1` through `⌘7` for **All**, **Folders**, **Documents**, **Images**, **Audio & video**, **Code** or **Other**. You can also press `Tab` to focus the selected type and use `←` / `→` to switch. The selection stays active when you change the query or clear it. If the filter hides every result, choose **Show all current results** to clear the filter and keep the query.

Counts update with each batch of up to 8 search results or 8 recently opened files. Switching types keeps the original order and sends no search request. `⌘O` opens the full query in the main window without the Quick Search filter. Items marked as folders stay under **Folders** regardless of extension. The current native index returns files only, so this count is usually zero. File extensions are case-insensitive. Archives, design files and unknown types go under **Other**.

In Quick Search, press `⌘K`, click **Actions**, or right-click a file. Choose Open, Show in Finder, Copy Path or Quick Look with the arrow keys, then press `Return` or `Space`. `Esc` closes the menu and keeps your query. Copy Path also works for disconnected drives.

With the search field empty, select a file in **Recently opened** and press `Delete` or `Backspace`, or choose **Actions → Remove from Recents**. Both keys also work while the menu has focus. Press either key without modifiers. Holding it down removes only one entry.

Removal affects only that entry in **Recent & Frequent**. The file, search history and sidebar activity stay intact. The next matching row takes its place, or the previous row becomes selected if you removed the last one. When you type a query, the keys edit the text and the removal action disappears.

The main result toolbar shows the selected count. An empty selection disables batch actions. **Group by type** keeps the same result order inside each type heading, and its keyboard-focusable headings expose expanded or collapsed state. **Copy selected paths**, **Export Markdown**, **Export CSV** and **Clear selection** apply to one or more selected results. In both list and grouped views, loading more results keeps keyboard focus on the same file and preserves your selection. Changing the query, filters, sort order or search mode clears the selection.

Both formats list each selected path once in result order, with localized column headings and UTC timestamps. CSV adds a leading apostrophe to names that could be read as spreadsheet formulas. Copy paths to get the original text.

The app starts in English. Settings can switch to 简体中文, 繁體中文 or **Auto**. The selected preference is saved and used by the main window, Quick Search and menu bar.

## Install

### Homebrew

Check the [cask status](#known-limitations) before installing. The project tap uses the DMG from a tagged GitHub Release. The cask preserves macOS quarantine, so the first-launch guidance below also applies to Homebrew.

```bash
brew tap lyinet/lumen-finder https://github.com/lyinet/lumen-finder
brew install --cask lumen-finder
```

### DMG

Download a DMG from [GitHub Releases](https://github.com/lyinet/lumen-finder/releases) when a release asset is published, then move `Lumen.app` to Applications. Current builds are not notarized by Apple. If macOS blocks the first launch, open **System Settings → Privacy & Security** and choose **Open Anyway** for Lumen.

Lumen needs macOS 11 or later. Full Disk Access is optional for a smaller scan and recommended when you want Desktop, Documents, Downloads, iCloud Drive or external-drive coverage without separate permission prompts.

### Build from source

The engine and CLI use Cargo. The macOS app also needs Xcode Command Line Tools, the Tauri CLI and the Swift helper. The helper binaries are generated during the build and are intentionally absent from the repository.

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

The [build workflow](.github/workflows/build.yml) uses `lipo` to combine the arm64 and Intel helpers and CLI. Pull requests, pushes to `main` and manual runs produce a universal DMG and Alfred workflow under **Lumen-macos-universal**. These previews use an ad-hoc signature for the app inside the DMG and skip Apple notarization and updater signing.

Only a matching version tag pushed to the upstream repository can publish. A release needs a verified updater signature even when the app uses ad-hoc signing. See the [release guide](docs/releasing.md) for secrets, asset checks and Homebrew retries.

Run the cross-platform checks from the repository root with Node.js 24, Python 3.11+ and Rust.

```bash
for check in scripts/check-*.mjs; do node "$check" || exit 1; done
python3 -B -m unittest discover -s scripts/ci -v
cargo test --locked --workspace -- --test-threads=1
```

The app build and OCR helper require macOS. Cargo must be able to download the locked dependencies on the first build.

## CLI and integrations

The app bundle contains `Lumen.app/Contents/MacOS/lumen`. The CLI commands are:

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

`lumen ask` needs the bundled `lumen-ocr` helper and a usable macOS language model. `--json` is intended for automation. The Raycast source and Alfred workflow call the same CLI. The app also handles `lumen://search?q=…`, `lumen://ask?q=…` and `lumen://quick?q=…` links.

Raycast and Alfred integrations are compatible with Lumen `0.9.2+`. They send the original query to the same CLI parser, so name, pinyin, folder, content, type, size and date filters keep the CLI's result order. A failed query uses the `lumen: ...` error prefix on the terminal and in integration diagnostics. See the [integration guide](docs/integrations.md) for setup and troubleshooting.

After installing Lumen, run the three-entry smoke check from this repository. It checks the installed CLI version, `--json` output and Alfred Script Filter output without scanning a folder.

```bash
node scripts/verify-install.mjs
# or: LUMEN_BIN=/Applications/Lumen.app/Contents/MacOS/lumen node scripts/verify-install.mjs
```

## FAQ

<details>
<summary><b>Can I search before the first scan finishes?</b></summary>

Yes. The first committed file rows can be searched by name and metadata while the scan continues. Text extraction, OCR and meaning indexing are separate background passes and can finish later.
</details>

<details>
<summary><b>Why is a cloud-only file listed without searchable text?</b></summary>

Lumen can keep the name and metadata of online-only iCloud and provider files without opening them. Opening such a file in Finder may download it because of macOS behavior. Once a file is local, a later scan can read it when the relevant search option is enabled.
</details>

<details>
<summary><b>Why is Full Disk Access useful?</b></summary>

macOS can protect Desktop, Documents, Downloads, iCloud Drive and mounted volumes. Open **System Settings → Privacy & Security → Full Disk Access**, enable Lumen, then reopen it when macOS asks. Lumen's Settings has a button that opens the relevant pane and a guide.
</details>

<details>
<summary><b>Does Lumen send my files anywhere?</b></summary>

No file data or index is uploaded. The update check and the optional Apple language-model asset request are the network-related paths described in [Privacy](docs/PRIVACY.md). You can turn off update checks in Settings.
</details>

<details>
<summary><b>Where does Lumen store its data?</b></summary>

| Path | Contents |
|---|---|
| `~/Library/Application Support/app.lumen.desktop` | SQLite index and saved settings |
| `~/Library/Logs/app.lumen.desktop/Lumen.log` | Local log file |
| `~/Library/Caches/app.lumen.desktop` | Caches |
| `~/Library/WebKit/app.lumen.desktop` | Web view data |
| `~/Library/Preferences/app.lumen.desktop.plist` | macOS preferences |
| `~/Library/LaunchAgents/Lumen.plist` | Login item when enabled |

The log can include file and folder paths. Review it before sharing an issue report.
</details>

<details>
<summary><b>How do I uninstall it?</b></summary>

With Homebrew, run `brew uninstall --zap --cask lumen-finder`. For a manual uninstall, quit Lumen, remove the app from Applications, turn off **Open at login**, and remove the directories in the table above if you want to delete the index and local settings.
</details>

## Performance evidence

The current bounded benchmark uses a synthetic SQLite index and an isolated Linux runner. At 50,000 rows, 11 queries met the warm P95 target of 120 ms in three trials. The slowest recorded first call was 1,111 ms. The test does not represent a real Mac, a physical file walk, a large OCR queue or a 300,000-row result. The 300,000-row target and final macOS measurements remain open. Full conditions and raw data are in [docs/search-performance.md](docs/search-performance.md).

## Architecture

```text
app/ui              vanilla JavaScript and CSS with a browser preview
app/src-tauri       Tauri 2 shell, windows, tray, hotkey and Finder actions
crates/lumen-core   scanner, watcher, SQLite WAL, FTS5, pinyin, content and OCR queues
crates/lumen-cli    command-line and integration surface
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for design details and [docs/PRODUCT.md](docs/PRODUCT.md) for the product plan.

## Contributing

Issues and pull requests are welcome. The engine is MIT-licensed and its tests run on Linux and macOS. Please include the command you ran and the platform when reporting a behavior or performance result.

## License

Lumen is licensed under the MIT License. See [LICENSE](LICENSE). Major third-party dependencies and the limits of this offline license snapshot are listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

<p align="center"><sub>MIT License · Made with Rust 🦀</sub></p>
