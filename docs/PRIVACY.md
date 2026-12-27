# Lumen Privacy

This statement describes the behavior implemented in the repository. It is provided in English, Simplified Chinese and Traditional Chinese so the release documentation uses the same privacy wording in all supported UI languages.

## English

Lumen builds a searchable index on your Mac. The index can contain file names, folder paths, file metadata, extracted document text, OCR text and local search vectors, depending on the options you enable. The index, settings and logs are stored in the app's local macOS data directories.

Lumen does not include telemetry or analytics code. It does not upload file names, file contents, OCR results, search queries or the index.

The app has two expected network-related paths.

- **Update checks** read a small `latest.json` manifest from the project's GitHub Releases endpoint when update checks are enabled. Lumen downloads and installs an update only after you choose the install action.
- **Search by meaning** can ask macOS to request an Apple language model when the required local language asset is missing. This request is made by the bundled macOS helper through Apple's NaturalLanguage APIs. The model asset is downloaded by macOS. Lumen sends no file content to a Lumen server.

Lumen indexes the names and metadata of online-only iCloud and cloud-provider files without opening them for text extraction, OCR or duplicate hashing. Opening one of these files in Finder can cause macOS or the provider to download it. That is an operating-system or provider action after the user opens the file.

The application may ask macOS for access to Desktop, Documents, Downloads, iCloud Drive, external volumes or network volumes. Those permissions let Lumen read the locations selected for indexing. Duplicate cleanup asks Finder to move the copies you choose to the Trash so the files can be restored with Put Back.

## 简体中文

Lumen 在你的 Mac 上建立可搜索的索引。根据你开启的选项，索引可能包含文件名、文件夹路径、文件元数据、提取出的文档正文、OCR 文字和本地搜索向量。索引、设置和日志都保存在 macOS 的应用本地数据目录中。

Lumen 没有遥测或分析代码，不会上传文件名、文件内容、OCR 结果、搜索词或索引数据库。

应用有两类预期的联网路径。

- **更新检查**在开启后从项目的 GitHub Releases 地址读取较小的 `latest.json` 清单。只有你选择安装操作后，Lumen 才会下载并安装更新。
- **按意思搜索**在本机缺少所需语言资源时，可能通过打包的 macOS 辅助程序和 Apple NaturalLanguage API 请求 Apple 语言模型。模型资源由 macOS 下载，Lumen 不会把文件内容发送到 Lumen 服务器。

对于仅在线的 iCloud 和云盘文件，Lumen 可以只读取文件名和元数据，不打开它们来提取正文、做 OCR 或计算重复文件哈希。你在 Finder 中打开此类文件时，macOS 或云盘服务可能下载文件。这是用户打开文件后由操作系统或服务执行的动作。

应用可能请求访问桌面、文稿、下载、iCloud 云盘、外置卷或网络卷。这些权限用于读取你选择加入索引的位置。清理重复文件时，Lumen 会请求 Finder 把你选择的副本移到废纸篓，之后可以使用“放回原处”恢复。

## 繁體中文

Lumen 在你的 Mac 上建立可搜尋的索引。依照你開啟的選項，索引可能包含檔名、資料夾路徑、檔案中繼資料、擷取出的文件內容、OCR 文字和本機搜尋向量。索引、設定和日誌都儲存在 macOS 的應用程式本機資料目錄中。

Lumen 沒有遙測或分析程式碼，不會上傳檔名、檔案內容、OCR 結果、搜尋詞或索引資料庫。

應用程式有兩類預期的網路路徑。

- **更新檢查**在開啟後從專案的 GitHub Releases 位址讀取小型 `latest.json` 清單。只有你選擇安裝後，Lumen 才會下載並安裝更新。
- **按語意搜尋**在本機缺少所需語言資源時，可能透過內建的 macOS 輔助程式和 Apple NaturalLanguage API 請求 Apple 語言模型。模型資源由 macOS 下載，Lumen 不會把檔案內容傳送到 Lumen 伺服器。

對於僅在線上的 iCloud 和雲端檔案，Lumen 可以只讀取檔名和中繼資料，不開啟它們來擷取內文、做 OCR 或計算重複檔案雜湊。你在 Finder 中開啟這類檔案時，macOS 或雲端服務可能下載檔案。這是使用者開啟檔案後由作業系統或服務執行的動作。

應用程式可能要求存取桌面、文件、下載項目、iCloud 雲碟、外接卷宗或網路卷宗。這些權限用來讀取你選擇加入索引的位置。清理重複檔案時，Lumen 會請 Finder 將你選擇的副本移到垃圾桶，之後可以使用「放回原處」復原。
