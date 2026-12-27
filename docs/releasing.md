# Lumen releases · 发布 · 發佈

[Workflow · 工作流 · 工作流程](../.github/workflows/build.yml) · [Signing · 签名 · 簽署](../scripts/ci/bundle.sh) · [Assets · 发布资产 · 發佈檔案](../scripts/ci/release.py) · [Homebrew](../Casks/lumen-finder.rb)

| GitHub Actions secrets | English | 简体中文 | 繁體中文 |
| --- | --- | --- | --- |
| `TAURI_SIGNING_PRIVATE_KEY` | Required for tags. Must match the updater public key in `tauri.conf.json`. | 发布标签必需，必须与 `tauri.conf.json` 中的更新公钥配对。 | 發佈標籤必需，必須與 `tauri.conf.json` 中的更新公鑰配對。 |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Password if the key is encrypted. | 更新私钥加密时填写密码。 | 更新私鑰加密時填寫密碼。 |
| `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY` | Optional Developer ID Application certificate (base64 P12), its password and identity. | 可选的 Developer ID Application 证书（Base64 编码的 P12）、密码和签名身份。 | 選用的 Developer ID Application 憑證（Base64 編碼的 P12）、密碼和簽署身分。 |
| `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID` | With a certificate, supply all three for notarization. Use an app-specific password. | 有证书时，公证需同时配置三项，使用 App 专用密码。 | 有憑證時，公證需同時設定三項，使用 App 專用密碼。 |

## English

1. For a preview, use **Actions → build → Run workflow** on `main`. Pull requests and main pushes use the same read-only build. A manual tag run also stays a preview. Download **Lumen-macos-universal** for the DMG and Alfred workflow. No signing secrets are needed.
2. For a stable release, align the root and desktop Cargo versions, both lockfiles and [tauri.conf.json](../app/src-tauri/tauri.conf.json). Only a matching `vX.Y.Z` tag push to `lyinet/lumen-finder` enables publishing. Restrict tag creation to trusted maintainers. A missing updater key stops publication. CI uses minisign to check the update archive before generating `latest.json` for Apple silicon and Intel.
3. Without an Apple certificate, the app is ad-hoc signed and has no Apple notarization. A Developer ID alone also skips notarization. CI reports notarization only after validating the stapled ticket on `Lumen.app`. The cask preserves macOS quarantine. On first launch, review the source before choosing **Open Anyway** in Privacy & Security.
4. Only the publish job gets `contents: write`. Before publishing, it checks the five downloaded files against the macOS job’s digest and confirms that the tag still points to the triggering revision. It downloads the published DMG, Alfred workflow, update archive, signature and manifest again and compares their SHA-256 values before editing the cask on `main`. If branch protection blocks that edit, the Release may already be live. Check its files and retry **only the failed job** with the same artifact after resolving the write restriction, or update the cask through the normal review process. CI refuses to overwrite a published asset or downgrade the cask.

## 简体中文

1. 在 **Actions → build → Run workflow** 选择 `main` 运行预览。拉取请求和向主分支推送使用相同的只读构建。手动选择标签也只生成预览。从 **Lumen-macos-universal** 下载 DMG 和 Alfred 工作流，无需签名密钥。
2. 正式发布前，对齐根目录与桌面端 Cargo 版本、两份锁文件和 [tauri.conf.json](../app/src-tauri/tauri.conf.json)。仅向 `lyinet/lumen-finder` 推送版本一致的 `vX.Y.Z` 标签才能发布。应仅允许可信维护者创建发布标签。缺少更新私钥会中止发布。CI 用 minisign 验证更新包后，为 Apple 芯片与 Intel 生成 `latest.json`。
3. 没有 Apple 证书时，应用使用 ad-hoc 临时签名，未经 Apple 公证。仅提供 Developer ID 也会跳过公证。CI 只有在验证 `Lumen.app` 随附的公证票据后才会标注已公证。Cask 保留 macOS 隔离标记。首次打开时，请先确认来源，再决定是否在“隐私与安全性”中选择**仍要打开**。
4. 仅发布作业拥有 `contents: write`。发布前会比对五个文件与 macOS 作业生成的摘要，并确认标签仍指向触发构建的版本。作业会重新下载已发布的 DMG、Alfred 工作流、更新包、签名和清单，逐一比对 SHA-256 后才更新 `main` 上的 Cask。若分支保护阻止写入，Release 可能已上线。核对资产并解决写入限制后，使用原构建产物**仅重试失败作业**，或走正常评审流程更新 Cask。CI 拒绝覆盖已发布资产或回退 Cask 版本。

## 繁體中文

1. 在 **Actions → build → Run workflow** 選擇 `main` 執行預覽。拉取請求與推送至主分支使用相同的唯讀建置。手動選擇標籤也只產生預覽。從 **Lumen-macos-universal** 下載 DMG 和 Alfred 工作流程，無需簽署金鑰。
2. 正式發佈前，確認根目錄與桌面端 Cargo 版本、兩份鎖定檔和 [tauri.conf.json](../app/src-tauri/tauri.conf.json) 一致。僅推送版本相符的 `vX.Y.Z` 標籤至 `lyinet/lumen-finder` 才能發佈。應僅允許可信任的維護者建立發佈標籤。缺少更新私鑰會中止發佈。CI 使用 minisign 驗證更新套件後，為 Apple 晶片與 Intel 產生 `latest.json`。
3. 沒有 Apple 憑證時，應用程式使用 ad-hoc 臨時簽署，未經 Apple 公證。只提供 Developer ID 也會略過公證。CI 只有在驗證 `Lumen.app` 隨附的公證票據後才會標示已公證。Cask 保留 macOS 隔離標記。首次開啟時，請先確認來源，再決定是否在「隱私權與安全性」中選擇**強制打開**。
4. 僅發佈作業擁有 `contents: write`。發佈前會比對五個檔案與 macOS 作業產生的摘要，並確認標籤仍指向觸發建置的版本。作業會重新下載已發佈的 DMG、Alfred 工作流程、更新套件、簽章與清單，逐一比對 SHA-256 後才更新 `main` 上的 Cask。若分支保護阻止寫入，Release 可能已上線。核對檔案並解決寫入限制後，使用原建置產物**僅重試失敗的作業**，或透過正常審查流程更新 Cask。CI 拒絕覆寫已發佈檔案或降級 Cask。
