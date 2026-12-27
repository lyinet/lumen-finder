# Third-party notices / 第三方许可声明

Lumen itself is released under the MIT License. The complete project license is in [LICENSE](LICENSE), with copyright `Copyright (c) 2026 lyinet`.

Lumen 本身采用 MIT 许可证，完整项目许可证见 [LICENSE](LICENSE)，版权声明为 `Copyright (c) 2026 lyinet`。

## Scope and evidence / 范围与依据

This is an offline dependency snapshot generated from the direct dependencies listed by the root `Cargo.lock` and `app/src-tauri/Cargo.lock`. It records the resolved Cargo version for the main direct dependencies. `Cargo.lock` does not contain license metadata. An SPDX expression is included only when the exact version's Cargo manifest was available in the local Cargo source cache during this review. `Not stated in local Cargo.lock` means the license was not verified here and must be checked from the dependency's own published source before redistribution.

这是一份离线依赖快照，依据根目录 `Cargo.lock` 和 `app/src-tauri/Cargo.lock` 中列出的直接依赖生成。表中记录主要 Cargo 直接依赖的锁定版本。`Cargo.lock` 不包含许可证元数据。只有在本机 Cargo 源码缓存中存在对应精确版本的 Cargo manifest 时，才填写 SPDX 表达式。`Not stated in local Cargo.lock` 表示本次未能核实许可证，重新分发前必须查阅该依赖自己的发布源码。

The table intentionally covers direct, shipped, build and test dependencies. It does not reproduce all transitive packages. Both Cargo lockfiles remain the authoritative resolved package lists for their respective workspaces.

表格有意覆盖直接依赖、随应用发布的依赖、构建依赖和测试依赖，不重复列出所有传递依赖。两个 Cargo 锁文件仍分别是各自 workspace 的权威解析包清单。

## Cargo dependencies / Cargo 依赖

| Package | Locked version | Used by | SPDX license evidence |
| --- | --- | --- | --- |
| anyhow | 1.0.104 | core, CLI, app | Not stated in local Cargo.lock |
| blake3 | 1.8.7 | core | Not stated in local Cargo.lock |
| crossbeam-channel | 0.5.17 | core | Not stated in local Cargo.lock |
| dirs | 5.0.1 | core, CLI | Not stated in local Cargo.lock |
| encoding_rs | 0.8.44 | core | `(Apache-2.0 OR MIT) AND BSD-3-Clause` |
| ignore | 0.4.34 | core | Not stated in local Cargo.lock |
| libc | 0.2.191 | core, CLI | `MIT OR Apache-2.0` |
| log | 0.4.35 | core, app | `MIT OR Apache-2.0` |
| notify | 6.1.1 | core | Not stated in local Cargo.lock |
| pdf-extract | 0.7.12 | core | Not stated in local Cargo.lock |
| pinyin | 0.10.0 | core | Not stated in local Cargo.lock |
| rusqlite | 0.32.1 | core | `MIT` |
| serde | 1.0.229 | core, app | `MIT OR Apache-2.0` |
| serde_json | 1.0.154 | core, CLI, app | `MIT OR Apache-2.0` |
| tempfile | 3.27.0 | core tests | Not stated in local Cargo.lock |
| tauri | 2.12.5 | app | Not stated in local Cargo.lock |
| tauri-build | 2.7.4 | app build | Not stated in local Cargo.lock |
| tauri-plugin-autostart | 2.7.0 | app | Not stated in local Cargo.lock |
| tauri-plugin-dialog | 2.8.4 | app | Not stated in local Cargo.lock |
| tauri-plugin-global-shortcut | 2.4.1 | app | Not stated in local Cargo.lock |
| tauri-plugin-log | 2.10.2 | app | Not stated in local Cargo.lock |
| tauri-plugin-single-instance | 2.5.5 | app | Not stated in local Cargo.lock |
| tauri-plugin-updater | 2.14.1 | app | Not stated in local Cargo.lock |
| trash | 5.3.0 | app | Not stated in local Cargo.lock |
| unicode-normalization | 0.1.26 | core | `(MIT OR Apache-2.0) AND Unicode-3.0` |
| zip | 2.6.1 | core | `MIT` |

The SPDX expressions above were read from the exact cached Cargo manifests for the listed versions. The remaining rows are intentionally left unclassified because the local lockfiles do not provide that information and this review did not use the network.

上表中已填写的 SPDX 表达式来自本机缓存中对应精确版本的 Cargo manifest。其余条目有意保留未分类状态，因为本地锁文件不提供许可证信息，且本次核查未联网。

## Raycast dependencies / Raycast 依赖

`integrations/raycast/package.json` declares these npm dependencies. There is no npm lockfile in this worktree, so the ranges below are declarations rather than resolved versions. Their license metadata was not verified offline.

`integrations/raycast/package.json` 声明了以下 npm 依赖。本 worktree 没有 npm 锁文件，因此下列范围是声明版本而非解析版本。本次离线核查未验证它们的许可证元数据。

| Package | Declared range | SPDX license evidence |
| --- | --- | --- |
| `@raycast/api` | `^2.12.1` | Not stated in local package metadata |
| `@raycast/utils` | `^2.2.0` | Not stated in local package metadata |
| `@types/node` | `^22.19.17` | Not stated in local package metadata |
| `@types/react` | `^19.3.0` | Not stated in local package metadata |
| `typescript` | `^5.4.0` | Not stated in local package metadata |

## Redistribution reminder / 再分发提醒

Before publishing a release artifact or a complete compliance bundle, refresh this document from the exact dependency source metadata and include any required third-party license texts. This file records the limits of the offline review and does not claim that the unclassified rows are MIT-licensed.

发布版本产物或完整合规包之前，应根据精确依赖源码元数据刷新本文档，并纳入依赖要求的第三方许可证全文。本文件记录了离线核查的限制，不声称未分类条目采用 MIT 许可证。
