// Lumen — the macOS shell around lumen-core.
//
// Responsibilities: own the index and config, run scans and content reading
// off the main thread and stream progress to the UI, keep the FSEvents watcher
// alive, expose Finder actions (open, reveal, Quick Look, move to Trash), the
// menu bar icon and the configurable summon hotkey.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod batch_rename;
mod collection_actions;
mod directory_snapshots;
mod subscriptions;
mod file_ops;
mod file_relations;
mod file_tags;
mod integrity;
mod permission_audit;
mod recent_download;
mod settings;
mod tasks;
mod zip_browser;
use recent_download::Format as RecentFormat;
use settings::{PresetList, RunningConfig, SettingsEdit, SettingsPatch, SnapshotConfig, SnapshotView};
use tasks::{Job, Progress, Report, Tasks};

use lumen_core::config::collection_actions::CollectionAction;
use lumen_core::cleanup::{DuplicateChoice, DuplicateReview};
use lumen_core::config::{
    prepare_excluded_names, volume_offline, Config as CoreConfig, FavoriteGroup, FileCollection,
    IndexExclusion, IndexScope, ScopePreset, UiLanguage,
};
use lumen_core::content::set_ocr_queue_helper;
use lumen_core::index_repair::{RepairReview, RepairUndo, Restore};
use lumen_core::large_files::{Estimate, LargeReview};
use lumen_core::pace::{self, Hold};
use lumen_core::watcher::queue::{ChangeQueue, Outcome, QueueStatus};
use lumen_core::{
    index_content, index_semantic, set_embed_helper, CollectionStat, Config,
    DuplicateGroup, FileRecord, Index, IndexDiagnostics, IndexRecovery, IndexStatus, Kind,
    MonthStat, Overview, RecentFile, RecoveryReason, SavedSearch, SearchHistory, SearchRequest, SearchResponse,
    SemanticRequest, SemanticResponse, Suggestion, UserCollection, Watcher,
};
use serde::Serialize;
use std::collections::VecDeque;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use file_ops::transfer::journal::{transfer_view, Journal};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, State, Theme, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};
use tauri_plugin_updater::UpdaterExt;

struct AppState {
    index: Arc<Index>,
    config: Mutex<RunningConfig>,
    system_language: UiLanguage,
    config_path: PathBuf,
    tasks: Mutex<Tasks>,
    watcher: Mutex<Option<Watcher>>,
    change_queue: ChangeQueue,
    /// Stops the duplicates view's hashing (v0.9): hashing many huge
    /// same-size files in full the first time could not be stopped.
    dup_cancel: Mutex<Option<Arc<AtomicBool>>>,
    dup_review: Arc<Mutex<DuplicateReview>>,
    rename_review: Mutex<batch_rename::Review>,
    transfers: Mutex<file_ops::transfer::Transfers<RepairUndo>>,
    operation_log: Mutex<Journal>,
    cold_archive: Mutex<file_ops::transfer::cold_archive::Planner>,
    organize: Mutex<file_ops::transfer::organize::Planner>,
    folder_sync: Mutex<file_ops::transfer::folder_sync::Planner>,
    integrity_store: Mutex<()>,
    permission_scan: Mutex<()>,
    directory_snapshots: Mutex<()>,
    zip_browser: Mutex<()>,
    archives: Mutex<zip_browser::workbench::Workbench>,
    repair_review: Mutex<RepairReview>,
    large_review: Mutex<LargeReview>,
    storage_review: Mutex<()>,
    /// rebuild_index is stopping work and wiping the index: nothing may start
    /// a watcher or a reading pass on the old rows until it has.
    rebuilding: AtomicBool,
    /// The index file was damaged at launch and has been started over (v0.8).
    rebuilt: AtomicBool,
    /// The launch recovery reason is shown once in the main window.
    recovery: Mutex<Option<IndexRecovery>>,
    /// Prevents multiple webview frame callbacks from starting the diagnostic pass.
    integrity_recheck_scheduled: AtomicBool,
    /// A bounded, privacy-safe error trail for support exports.
    recent_errors: Mutex<VecDeque<DiagnosticError>>,
    /// Invalidates a delayed background update check when its setting changes.
    update_check_generation: AtomicU64,
}

type Res<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    status: IndexStatus,
    config: Option<SnapshotConfig>,
    #[serde(skip_serializing_if = "Option::is_none")]
    settings_revision: Option<u64>,
    system_language: UiLanguage,
    tasks: Tasks,
    scanning: bool,
    first_run: bool,
    home: String,
    reading: bool,
    /// Full Disk Access granted (macOS). Without it every protected folder
    /// asks separately and some (Mail downloads, iCloud) stay hidden.
    full_disk_access: bool,
    version: String,
    /// Semantic search can run here (helper present and switched on).
    semantic_ready: bool,
    /// Files with a vector.
    semantic_files: i64,
    /// Why background reading is holding still, if it is (v0.8).
    hold: Option<Hold>,
    /// The index was damaged and is being rebuilt: say so once, skip onboarding.
    index_rebuilt: bool,
    /// Why the cache was isolated, if launch recovery happened.
    index_recovery: Option<IndexRecovery>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DiagnosticError {
    occurred_at: i64,
    operation: String,
    kind: &'static str,
    message: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DiagnosticsExport {
    format_version: u8,
    app_version: String,
    exported_at: i64,
    index: IndexDiagnostics,
    recent_errors: Vec<DiagnosticError>,
}

fn unix_now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn classify_error(error: &str) -> (&'static str, &'static str) {
    let text = error.to_ascii_lowercase();
    if text.contains("no space") || text.contains("disk full") || text.contains("database or disk is full") {
        ("disk-full", "The index could not write because storage was full.")
    } else if text.contains("permission denied") || text.contains("read-only") || text.contains("readonly") || text.contains("operation not permitted") {
        ("permission", "The index location is not writable.")
    } else if text.contains("busy") || text.contains("locked") {
        ("busy", "The index was busy or locked by another process.")
    } else if text.contains("corrupt") || text.contains("not a database") {
        ("corrupt", "The index failed an integrity check.")
    } else if text.contains("version-mismatch") {
        ("version-mismatch", "The index schema was not supported by this app version.")
    } else {
        ("operation-failed", "The indexing operation failed.")
    }
}

fn remember_error(app: &AppHandle, operation: impl Into<String>, error: impl std::fmt::Display) {
    let error = error.to_string();
    let (kind, message) = classify_error(&error);
    let state = app.state::<AppState>();
    let mut recent = state.recent_errors.lock().unwrap();
    if recent.len() >= 20 {
        recent.pop_front();
    }
    recent.push_back(DiagnosticError { occurred_at: unix_now(), operation: operation.into(), kind, message });
}

#[tauri::command(async)]
fn snapshot(
    app: AppHandle,
    window: tauri::Window,
    state: State<AppState>,
    view: Option<SnapshotView>,
    known_settings: Option<u64>,
) -> Res<Snapshot> {
    // A newer event can supersede this copy while the database is queried.
    let tasks = state.tasks.lock().unwrap().clone();
    let (status, semantic_files) = state.index.snapshot_status().map_err(err)?;
    let (config, settings_revision) = state.config.lock().unwrap().snapshot(view, known_settings);
    Ok(Snapshot {
        first_run: status.generation == 0,
        status,
        config,
        settings_revision,
        system_language: state.system_language,
        scanning: tasks.scan.active(),
        home: lumen_home(),
        reading: tasks.content.active(),
        tasks,
        full_disk_access: has_full_disk_access(),
        version: app.package_info().version.to_string(),
        semantic_ready: lumen_core::semantic::available(),
        semantic_files,
        hold: pace::hold(),
        // Only the main window says so (and clears it): the hidden quick panel
        // also asks for a snapshot at launch and would otherwise swallow it.
        index_rebuilt: if window.label() == "main" { state.rebuilt.swap(false, Ordering::Relaxed) } else { state.rebuilt.load(Ordering::Relaxed) },
        index_recovery: if window.label() == "main" {
            state.recovery.lock().unwrap().take()
        } else {
            state.recovery.lock().unwrap().clone()
        },
    })
}

fn lumen_home() -> String {
    std::env::var("HOME").unwrap_or_default()
}

#[tauri::command(async)]
fn file_tags(state: State<AppState>, request: file_tags::Request) -> Result<file_tags::Reply, file_tags::Error> {
    let data = state.config_path.parent().ok_or(file_tags::Error::Storage)?;
    file_tags::run(data, request)
}

#[tauri::command(async)]
fn file_relations(
    state: State<AppState>,
    request: file_relations::Request,
) -> Res<file_relations::Reply> {
    file_relations::query(state.index.path(), request, volume_offline)
}

#[tauri::command(async)]
fn metadata_board(
    state: State<AppState>,
    request: file_tags::board::Request,
) -> Result<file_tags::board::Reply, file_tags::Error> {
    let data = state.config_path.parent().ok_or(file_tags::Error::Storage)?;
    file_tags::board::query(data, state.index.path(), request)
}

#[tauri::command(async)]
fn preview_metadata(state: State<AppState>, edit: file_tags::metadata::Edit) -> Result<serde_json::Value, file_tags::Error> {
    let data = state.config_path.parent().ok_or(file_tags::Error::Storage)?;
    state.transfers.lock().unwrap().preview_metadata(data, edit)
}

#[tauri::command(async)]
fn discard_metadata(state: State<AppState>, ticket: u64) {
    state.transfers.lock().unwrap().discard_metadata(ticket);
}

#[tauri::command(async)]
fn commit_metadata(state: State<AppState>, ticket: u64) -> Result<serde_json::Value, file_tags::Error> {
    let data = state.config_path.parent().ok_or(file_tags::Error::Storage)?;
    let mut transfers = state.transfers.lock().unwrap();
    let batch = transfers.commit_metadata(data, ticket)?;
    Ok(publish_batch(&state, batch))
}

#[tauri::command(async)]
fn undo_metadata(state: State<AppState>, revision: u64) -> Result<serde_json::Value, file_tags::Error> {
    let data = state.config_path.parent().ok_or(file_tags::Error::Storage)?;
    let mut transfers = state.transfers.lock().unwrap();
    let batch = transfers.undo_metadata(data, revision)?;
    Ok(publish_batch(&state, batch))
}

#[tauri::command(async)]
fn tag_rules(
    state: State<AppState>,
    request: file_tags::rules::Request,
) -> Result<file_tags::rules::Reply, file_tags::Error> {
    let data = state.config_path.parent().ok_or(file_tags::Error::Storage)?;
    file_tags::rules::run(data, request, |rule| rule.matches(&state.index.conn()))
}

fn tagged_paths(state: &AppState, tag: Option<String>) -> Res<Option<Vec<String>>> {
    tag.map(|tag| {
        let data = state.config_path.parent().ok_or("storage")?;
        file_tags::matching_paths(data, &tag).map_err(|_| String::from("storage"))
    }).transpose()
}

#[tauri::command(async)]
fn search(
    state: State<AppState>,
    req: SearchRequest,
    result_type: Option<lumen_core::search::ResultType>,
    parent: Option<String>,
    tag: Option<String>,
    modified: Option<lumen_core::search::ModifiedRange>,
) -> Res<SearchResponse> {
    use lumen_core::search::ResultType;
    let paths = tagged_paths(&state, tag)?;
    match (result_type, parent.as_deref(), paths.as_deref()) {
        (None, None, None) if modified.is_none() => state.index.search(&req),
        (filter, parent, paths) => state.index.search_results_during(&req, filter.unwrap_or(ResultType::All), parent, paths, modified),
    }.map_err(err)
}

#[tauri::command(async)]
fn search_folders(
    state: State<AppState>,
    req: SearchRequest,
    result_type: lumen_core::search::ResultType,
    tag: Option<String>,
    modified: Option<lumen_core::search::ModifiedRange>,
) -> Res<Vec<lumen_core::search::FolderSummary>> {
    let paths = tagged_paths(&state, tag)?;
    state.index.search_folders_during(&req, result_type, paths.as_deref(), modified).map_err(err)
}

#[tauri::command(async)]
fn search_timeline(
    state: State<AppState>,
    req: SearchRequest,
    result_type: lumen_core::search::ResultType,
    parent: Option<String>,
    tag: Option<String>,
) -> Res<Vec<lumen_core::search::DaySummary>> {
    let paths = tagged_paths(&state, tag)?;
    state.index.search_timeline(&req, result_type, parent.as_deref(), paths.as_deref()).map_err(err)
}

/// Find files by what they are about (v0.6 beta).
#[tauri::command]
async fn semantic(app: AppHandle, req: SemanticRequest, tag: Option<String>) -> Res<SemanticResponse> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let paths = tagged_paths(&state, tag)?;
        lumen_core::semantic::semantic_search_scoped(&state.index, &req, paths.as_deref()).map_err(err)
    }).await.map_err(err)?
}

#[tauri::command(async)]
fn overview(state: State<AppState>) -> Res<Overview> {
    state.index.overview().map_err(err)
}

#[tauri::command(async)]
fn recent(state: State<AppState>, limit: Option<usize>) -> Res<Vec<FileRecord>> {
    state.index.recent(limit.unwrap_or(40)).map_err(err)
}

#[tauri::command(async)]
fn largest(state: State<AppState>, limit: Option<usize>) -> Res<Vec<FileRecord>> {
    state.index.largest(limit.unwrap_or(40)).map_err(err)
}

#[tauri::command]
async fn storage_analysis(app: AppHandle, root: Option<String>, minimum_mib: u32) -> Res<lumen_core::storage::Report> {
    tauri::async_runtime::spawn_blocking(move || -> Res<_> {
        let state = app.state::<AppState>();
        let _guard = state.storage_review.try_lock().map_err(|_| "busy")?;
        if state.rebuilding.load(Ordering::SeqCst) { return Err("busy".into()); }
        let cfg = state.config.lock().map_err(err)?.clone();
        let report = lumen_core::storage::analyze(state.index.path(), &cfg, root.as_deref(), minimum_mib)?;
        let current = state.config.lock().map_err(err)?;
        if state.rebuilding.load(Ordering::SeqCst) || current.scope_needs_review
            || current.roots != cfg.roots || current.excluded_paths != cfg.excluded_paths
            || current.excluded_names != cfg.excluded_names || current.index_exclusions != cfg.index_exclusions
            || current.include_hidden != cfg.include_hidden || current.min_size != cfg.min_size
            || current.include_external != cfg.include_external || current.include_icloud != cfg.include_icloud
            || current.include_cloud_storage != cfg.include_cloud_storage {
            return Err("scope".into());
        }
        Ok(report)
    }).await.map_err(err)?
}

#[tauri::command(async)]
fn forgotten(state: State<AppState>, limit: Option<usize>) -> Res<Vec<FileRecord>> {
    state.index.forgotten(limit.unwrap_or(40)).map_err(err)
}

#[derive(Serialize)]
struct DuplicateScan {
    revision: u64,
    groups: Vec<DuplicateGroup>,
}

fn begin_duplicate_scan(state: &AppState) -> Arc<AtomicBool> {
    // Both views share Stop and rebuild cancellation, but only the cleanup
    // view can create a review revision.
    let cancel = Arc::new(AtomicBool::new(false));
    if let Some(old) = state.dup_cancel.lock().unwrap().replace(cancel.clone()) {
        old.store(true, Ordering::Relaxed);
    }
    cancel
}

#[tauri::command(async)]
fn rename_regex(stems: Vec<String>, find: String, replacement: String) -> Res<Vec<String>> {
    batch_rename::replace_stems(stems, &find, &replacement).map_err(String::from)
}

#[tauri::command(async)]
fn preview_rename(state: State<AppState>, items: Vec<batch_rename::Proposal>) -> Res<batch_rename::Report> {
    let mut review = state.rename_review.lock().unwrap();
    let conflicts = state.config.lock().unwrap().rename_conflicts();
    Ok(review.preview(
        items,
        |id, path| state.index.current_local_file(id, path).unwrap_or(false),
        conflicts,
    ))
}

#[tauri::command(async)]
fn commit_rename(app: AppHandle, state: State<AppState>, revision: u64, undo: bool) -> Res<batch_rename::Report> {
    let mut transfers = state.transfers.lock().map_err(err)?;
    let mut review = state.rename_review.lock().unwrap();
    if state.rebuilding.load(Ordering::SeqCst) {
        return Err("cancelled".into());
    }
    // Exclude missing-pin cleanup between the disk move and path updates.
    let mut config = state.config.lock().unwrap();
    let (mut report, changed) = review.commit(revision, undo, config.rename_conflicts())?;
    if !changed.is_empty() {
        let lists = config.follow_renames(&state.config_path, &changed);
        let cfg = config.clone();
        drop(config);
        report.lists_failed = lists.is_err();
        let (recent, favorites) = lists.unwrap_or_default();
        if recent { let _ = app.emit("app://recent-files", ()); }
        if favorites { let _ = app.emit("app://favorites", ()); }
        let result = lumen_core::scanner::refresh_renames(&state.index, &cfg, &changed);
        report.delayed = result.is_err();
        let (upserted, removed) = result.unwrap_or_default();
        let _ = app.emit("index://changed", serde_json::json!({ "upserted": upserted, "removed": removed }));
    }
    let rows = std::mem::take(&mut report.log_rows);
    if let Some(batch) = transfers.record_rename(revision, undo, rows) {
        batch.lists_failed = report.lists_failed;
        batch.delayed = report.delayed;
        publish_batch(&state, batch);
    }
    Ok(report)
}

// Call only after execution while the transfers lock is held. Previews
// use transfer_view directly and never enter the persistent history.
fn publish_batch(state: &AppState, batch: &file_ops::transfer::Batch<RepairUndo>) -> serde_json::Value {
    state.operation_log.lock().unwrap().publish(batch)
}

fn repair_roots(state: &AppState) -> Res<Vec<PathBuf>> {
    let config = state.config.lock().map_err(err)?;
    if config.scope_needs_review || state.rebuilding.load(Ordering::SeqCst) {
        return Err("staleRepair".into());
    }
    let cfg = config.clone();
    drop(config);
    // Retain missing configured roots as boundaries. A deeper unavailable
    // root must not be mistaken for a deleted folder in an online ancestor.
    let mut roots = cfg.effective_roots();
    roots.extend(cfg.roots);
    Ok(roots)
}

#[tauri::command(async)]
fn scan_index_repair(state: State<AppState>) -> Res<lumen_core::index_repair::Report> {
    let mut review = state.repair_review.lock().map_err(err)?;
    Ok(review.scan(&state.index, &repair_roots(&state)?)?)
}

#[tauri::command(async)]
fn preview_index_maintenance(
    state: State<AppState>, revision: u64, scope: Option<PathBuf>,
) -> Res<serde_json::Value> {
    let mut review = state.repair_review.lock().map_err(err)?;
    if state.rebuilding.load(Ordering::SeqCst) { return Err("staleRepair".into()); }
    let cfg = state.config.lock().map_err(err)?.clone();
    Ok(serde_json::json!(review.preview(&state.index, &cfg, revision, scope)?))
}

#[tauri::command(async)]
fn apply_index_maintenance(app: AppHandle, state: State<AppState>, ticket: u64) -> Res<serde_json::Value> {
    let mut review = state.repair_review.lock().map_err(err)?;
    let config = state.config.lock().map_err(err)?;
    if state.rebuilding.load(Ordering::SeqCst) { return Err("staleRepair".into()); }
    let (upserted, removed) = review.apply(&state.index, &config, ticket)?;
    drop(config);
    let result = serde_json::json!({ "upserted": upserted, "removed": removed });
    let _ = app.emit("index://changed", result.clone());
    Ok(result)
}

#[tauri::command(async)]
fn export_index_summary(app: AppHandle, state: State<AppState>, revision: u64) -> Res<String> {
    let review = state.repair_review.lock().map_err(err)?;
    let json = serde_json::to_string_pretty(review.summary(revision)?).map_err(err)?;
    drop(review);
    let downloads = app.path().download_dir().map_err(err)?;
    recent_download::save(&downloads, &json, RecentFormat::Health).map_err(err)
}

#[tauri::command(async)]
fn clean_index_entries(app: AppHandle, state: State<AppState>, revision: u64, keys: Vec<usize>) -> Res<serde_json::Value> {
    let mut review = state.repair_review.lock().map_err(err)?;
    let mut transfers = state.transfers.lock().map_err(err)?;
    let snapshot = review.clean(&state.index, &repair_roots(&state)?, revision, &keys)?;
    let paths = snapshot.paths().map(PathBuf::from).collect();
    let batch = transfers.record_repair(paths, snapshot);
    let _ = app.emit("index://changed", serde_json::json!({ "upserted": 0, "removed": batch.rows.len() }));
    Ok(publish_batch(&state, batch))
}

fn undo_index_repair(app: &AppHandle, state: &AppState, batch: &mut file_ops::transfer::Batch<RepairUndo>) -> Res<serde_json::Value> {
    let undo = batch.repair.as_mut().ok_or("staleTransfer")?;
    let results = undo.restore(&state.index, &repair_roots(state)?)?;
    let mut restored = 0;
    for (row, result) in batch.rows.iter_mut().zip(results) {
        if !row.undoable { continue; }
        row.undoable = result == Restore::Conflict;
        row.status = match result {
            Restore::Restored => { restored += 1; "restored" }
            Restore::Conflict => "repairConflict",
            Restore::Expired => "repairExpired",
        };
    }
    batch.undo_attempted = true;
    if !batch.rows.iter().any(|row| row.undoable) {
        batch.repair = None;
    }
    if restored > 0 {
        let _ = app.emit("index://changed", serde_json::json!({ "upserted": restored, "removed": 0 }));
    }
    Ok(publish_batch(state, batch))
}

#[tauri::command(async)]
fn scan_large_files(state: State<AppState>, minimum_mib: u32) -> Res<serde_json::Value> {
    let mut review = state.large_review.lock().map_err(err)?;
    let scan = review.scan(&state.index, minimum_mib)?;
    serde_json::to_value(scan).map_err(err)
}

#[tauri::command(async)]
fn preview_large_cleanup(state: State<AppState>, revision: u64, keys: Vec<usize>) -> Res<Estimate> {
    Ok(state.large_review.lock().map_err(err)?.preview(revision, &keys)?)
}

#[tauri::command(async)]
fn trash_large_files(app: AppHandle, state: State<AppState>, ticket: u64) -> Res<serde_json::Value> {
    let mut transfers = state.transfers.lock().map_err(err)?;
    if state.rebuilding.load(Ordering::SeqCst) {
        return Err("cancelled".into());
    }
    let files = state.large_review.lock().map_err(err)?.take(ticket)?;
    // Validate each item just before its move, including edits already
    // reflected in the live index since this scan was displayed.
    let items = files.into_iter().map(|file| {
        let path = PathBuf::from(&file.path);
        let source = file_ops::identity(&path).filter(|_| {
            state.index.current_local_file(file.id, &file.path).unwrap_or(false) && file.unchanged()
        });
        (file.id, path, source)
    });
    let (batch, changed) = transfers.trash(items, file_ops::move_to_trash);
    refresh_transfer(&app, &state, batch, &changed);
    Ok(publish_batch(&state, batch))
}

fn refresh_transfer(app: &AppHandle, state: &AppState, batch: &mut file_ops::transfer::Batch<RepairUndo>, changed: &[PathBuf]) {
    if changed.is_empty() {
        return;
    }
    let cfg = state.config.lock().unwrap().clone();
    let result = lumen_core::scanner::refresh_paths(&state.index, &cfg, changed);
    batch.delayed = result.is_err();
    let (upserted, removed) = result.unwrap_or_default();
    let _ = app.emit("index://changed", serde_json::json!({ "upserted": upserted, "removed": removed }));
}

#[tauri::command(async)]
fn preview_transfer(
    state: State<AppState>, items: Vec<(i64, String)>, target: String, operation: String, policy: String,
) -> Res<serde_json::Value> {
    let mut transfers = state.transfers.lock().unwrap();
    let conflicts = state.config.lock().unwrap().rename_conflicts();
    let batch = transfers.preview(items, target, &operation, &policy,
        |id, path| state.index.current_local_file(id, path).unwrap_or(false),
        conflicts, batch_rename::target_key)?;
    Ok(transfer_view(batch))
}

#[tauri::command(async)]
fn transfer_log(state: State<AppState>) -> Res<Vec<serde_json::Value>> {
    let transfers = state.transfers.lock().map_err(err)?;
    state.operation_log.lock().map_err(err)?.entries(&transfers).map_err(err)
}

#[tauri::command]
async fn cold_archive(
    app: AppHandle, request: file_ops::transfer::cold_archive::Request,
) -> Result<serde_json::Value, &'static str> {
    use file_ops::transfer::cold_archive::{IndexReview, Request};
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let mut planner = state.cold_archive.try_lock().map_err(|_| "busy")?;
        let data = state.config_path.parent().ok_or("storage")?;
        if let Request::Preview { source, target, .. } = &request {
            if volume_offline(source) || volume_offline(target) { return Err("invalidFolder"); }
        }
        let writing = matches!(request, Request::Commit { .. } | Request::Restore { .. });
        let mut transfers = if writing { Some(state.transfers.lock().map_err(|_| "busy")?) } else { None };
        if state.rebuilding.load(Ordering::SeqCst) { return Err("busy"); }
        let mut changed = Vec::new();
        let current = |id, path: &str| !volume_offline(Path::new(path))
            && state.index.current_local_file(id, path).unwrap_or(false);
        let index = IndexReview { path: state.index.path(), current: &current };
        if !writing {
            let conflicts = state.config.lock().map_err(|_| "busy")?.rename_conflicts();
            return planner.run(request, data, index, transfers.as_deref_mut(), &mut changed, conflicts);
        }
        let mut config = state.config.lock().map_err(|_| "busy")?;
        let mut reply = planner.run(request, data, index, transfers.as_deref_mut(), &mut changed, config.rename_conflicts());
        if !changed.is_empty() {
            let lists = config.follow_renames(&state.config_path, &changed);
            let cfg = config.clone();
            drop(config);
            let failed = lists.is_err();
            let (recent, favorites) = lists.unwrap_or_default();
            if recent { let _ = app.emit("app://recent-files", ()); }
            if favorites { let _ = app.emit("app://favorites", ()); }
            let result = lumen_core::scanner::refresh_renames(&state.index, &cfg, &changed);
            if let Ok(report) = &mut reply {
                report["listsFailed"] = failed.into();
                report["delayed"] = result.is_err().into();
            }
            let (upserted, removed) = result.unwrap_or_default();
            let _ = app.emit("index://changed", serde_json::json!({ "upserted": upserted, "removed": removed }));
        }
        if let (Ok(report), Some(batch)) = (&reply, transfers.as_deref_mut().and_then(|t| t.history.front_mut())) {
            batch.lists_failed = report["listsFailed"].as_bool().unwrap_or(false);
            batch.delayed = report["delayed"].as_bool().unwrap_or(false);
            publish_batch(&state, batch);
        }
        reply
    }).await.map_err(|_| "failed")?
}

fn finish_transfer(app: &AppHandle, state: &AppState, batch: &mut file_ops::transfer::Batch<RepairUndo>,
    changed: &[PathBuf], mut config: Option<std::sync::MutexGuard<'_, RunningConfig>>) {
    if !changed.is_empty() {
        let (recent, favorites) = if let Some(cfg) = config.as_mut() {
            let result = cfg.follow_renames(&state.config_path, changed);
            batch.lists_failed |= result.is_err();
            result.unwrap_or_default()
        } else { (false, false) };
        drop(config);
        if recent { let _ = app.emit("app://recent-files", ()); }
        if favorites { let _ = app.emit("app://favorites", ()); }
        refresh_transfer(app, state, batch, changed);
    }
}

#[tauri::command]
async fn organize(
    app: AppHandle, request: file_ops::transfer::organize::Request,
) -> Result<serde_json::Value, &'static str> {
    use file_ops::transfer::organize::{load, Request};
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let mut planner = state.organize.try_lock().map_err(|_| "busy")?;
        let data = state.config_path.parent().ok_or("storage")?;
        match request {
            Request::Load => Ok(serde_json::json!(load(data)?)),
            Request::Save { rules } => {
                planner.save(data, &rules)?;
                Ok(serde_json::Value::Null)
            }
            Request::Preview { source, rules } => {
                if volume_offline(&source) { return Err("invalidFolder"); }
                let conflicts = state.config.lock().map_err(|_| "busy")?.rename_conflicts();
                Ok(serde_json::json!(planner.preview(source, &rules, conflicts)?))
            }
            Request::Commit { revision } => {
                let mut transfers = state.transfers.lock().map_err(|_| "busy")?;
                if state.rebuilding.load(Ordering::SeqCst) { return Err("busy"); }
                let config = state.config.lock().map_err(|_| "busy")?;
                let (batch, changed) = planner.commit(revision, &mut transfers, config.rename_conflicts())?;
                finish_transfer(&app, &state, batch, &changed, Some(config));
                Ok(publish_batch(&state, batch))
            }
        }
    }).await.map_err(|_| "failed")?
}

#[tauri::command]
async fn folder_sync(
    app: AppHandle, request: file_ops::transfer::folder_sync::Request,
) -> Result<serde_json::Value, &'static str> {
    use file_ops::transfer::folder_sync::Request;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let mut planner = state.folder_sync.try_lock().map_err(|_| "busy")?;
        if state.rebuilding.load(Ordering::SeqCst) { return Err("busy"); }
        match request {
            Request::Preview { source, target } => {
                if volume_offline(&source) || volume_offline(&target) { return Err("invalidFolder"); }
                Ok(serde_json::json!(planner.preview(source, target)?))
            }
            Request::Commit { revision } => {
                let mut transfers = state.transfers.lock().map_err(|_| "busy")?;
                let (batch, changed) = planner.commit(revision, &mut transfers)?;
                refresh_transfer(&app, &state, batch, &changed);
                Ok(publish_batch(&state, batch))
            }
        }
    }).await.map_err(|_| "failed")?
}

#[tauri::command]
async fn archive_batch(
    app: AppHandle, request: zip_browser::workbench::Request,
) -> Result<serde_json::Value, zip_browser::Error> {
    use zip_browser::Error;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        if state.rebuilding.load(Ordering::SeqCst) { return Err(Error::Busy); }
        let mut changed = Vec::new();
        let mut workbench = state.archives.try_lock().map_err(|_| Error::Busy)?;
        let committing = matches!(request, zip_browser::workbench::Request::Commit { .. });
        let batch = workbench.run(
            request, |id, path| !volume_offline(Path::new(path))
                && state.index.current_local_file(id, path).unwrap_or(false), &mut changed,
        )?;
        let mut reply = serde_json::json!({ "batch":batch });
        if committing {
            let mut transfers = state.transfers.lock().unwrap();
            let logged = batch.record(&mut transfers);
            refresh_transfer(&app, &state, logged, &changed);
            reply["delayed"] = serde_json::json!(logged.delayed);
            reply["record"] = publish_batch(&state, logged);
        }
        Ok(reply)
    }).await.map_err(|_| Error::Write)?
}

#[tauri::command]
async fn browse_zip(app: AppHandle, request: zip_browser::Request) -> Result<zip_browser::Reply, zip_browser::Error> {
    use zip_browser::Error;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let _guard = state.zip_browser.try_lock().map_err(|_| Error::Busy)?;
        if volume_offline(Path::new(&request.path))
            || !state.index.current_local_file(request.id, &request.path).unwrap_or(false) {
            return Err(Error::Unavailable);
        }
        zip_browser::run(request)
    }).await.map_err(|_| Error::Invalid)?
}

#[tauri::command]
async fn index_subscriptions(
    app: AppHandle, request: subscriptions::Request,
) -> Result<subscriptions::Reply, subscriptions::Error> {
    use subscriptions::Error;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        if state.rebuilding.load(Ordering::SeqCst) { return Err(Error::Busy); }
        if let subscriptions::Request::Add { root } = &request {
            let cfg = state.config.lock().unwrap().clone();
            let path = Path::new(root);
            let roots = cfg.effective_roots();
            let filter = cfg.filter();
            if cfg.scope_needs_review || !lumen_core::Config::valid_scope_path(path)
                || path.components().collect::<std::path::PathBuf>().as_os_str() != path.as_os_str()
                || !path.is_dir() || !filter.allow_path_chain(path, &roots)
                || (!roots.iter().any(|r| r == path) && !filter.allow_dir(path)) {
                return Err(Error::Scope);
            }
        }
        subscriptions::run(state.index.path(), request)
    }).await.map_err(|_| Error::Storage)?
}

#[tauri::command]
async fn permission_audit(
    app: AppHandle, root: Option<String>, items: Vec<(i64, String)>,
) -> Res<serde_json::Value> {
    tauri::async_runtime::spawn_blocking(move || -> Res<serde_json::Value> {
        let state = app.state::<AppState>();
        let _guard = state.permission_scan.try_lock().map_err(|_| "busy")?;
        let data = state.config_path.parent().ok_or("unavailable")?;
        let report = match root {
            Some(path) if items.is_empty() => permission_audit::folder(&path, data, volume_offline)?,
            None if !items.is_empty() && items.len() <= permission_audit::LIMIT =>
                permission_audit::results(items, data, |id, path| {
                    state.index.get(id).ok().flatten().is_some_and(|file| file.path == path)
                }, volume_offline),
            _ => return Err("unavailable".into()),
        };
        let entries: Vec<_> = report.entries.into_iter().map(|row| serde_json::json!({
            "path": row.path, "kind": row.kind, "mode": row.mode,
            "uid": row.uid, "gid": row.gid, "links": row.links,
        })).collect();
        // SAFETY: geteuid takes no arguments and has no preconditions.
        let viewer = unsafe { libc::geteuid() };
        Ok(serde_json::json!({
            "entries": entries, "viewerUid": viewer,
            "truncated": report.truncated, "incomplete": report.incomplete,
        }))
    }).await.map_err(err)?
}

#[tauri::command]
async fn directory_snapshot(
    app: AppHandle, request: directory_snapshots::Request,
) -> Result<directory_snapshots::Reply, directory_snapshots::Error> {
    use directory_snapshots::Error;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let _guard = state.directory_snapshots.try_lock().map_err(|_| Error::Busy)?;
        let data = state.config_path.parent().ok_or(Error::Storage)?;
        directory_snapshots::run(data, request, volume_offline)
    }).await.map_err(|_| Error::Storage)?
}

#[tauri::command]
async fn file_integrity(app: AppHandle, request: integrity::Request) -> Res<serde_json::Value> {
    tauri::async_runtime::spawn_blocking(move || -> Res<serde_json::Value> {
        let state = app.state::<AppState>();
        let _guard = state.integrity_store.try_lock().map_err(|_| "busy")?;
        let (reply, activity) = integrity::run(
            state.config_path.parent().ok_or("storage")?, request,
            |id, path| state.index.current_local_file(id, path).unwrap_or(false),
            volume_offline,
            |path, meta| !lumen_core::index::is_cloud(path, meta),
            || app.path().download_dir().map_err(|_| "storage"),
        )?;
        if let Some(event) = activity {
            let mut transfers = state.transfers.lock().map_err(err)?;
            let batch = transfers.record_integrity(event.operation, event.name, event.rows);
            publish_batch(&state, batch);
        }
        Ok(reply)
    }).await.map_err(err)?
}

#[tauri::command(async)]
fn commit_transfer(app: AppHandle, state: State<AppState>, revision: u64, undo: bool) -> Res<serde_json::Value> {
    let mut transfers = state.transfers.lock().unwrap();
    if state.rebuilding.load(Ordering::SeqCst) {
        return Err("cancelled".into());
    }
    if undo {
        if let Some(batch) = transfers.history.iter_mut().find(|b| b.revision == revision && b.operation == "repair") {
            return undo_index_repair(&app, &state, batch);
        }
    }
    // Serialize path changes with pin edits. Copies may stream large files
    // and never change the original lists, so leave settings available.
    let moving = transfers.is_move(revision, undo);
    let pending = transfers.pending_collection(revision).filter(|_| !undo);
    let mut config = (moving || pending.is_some()).then(|| state.config.lock().unwrap());
    if let Some(batch) = pending {
        collection_actions::check_pending(config.as_ref().unwrap(), batch)?;
        if !moving { config = None; }
    }
    let conflicts = config.as_ref().map(|cfg| cfg.rename_conflicts());
    let (batch, changed) = transfers.commit(revision, undo,
        |id, path| state.index.current_local_file(id, path).unwrap_or(false),
        |from, to| conflicts.as_ref().is_some_and(|check| check(from, to)),
        |path| trash::delete(path).map_err(|_| "failed"))?;
    finish_transfer(&app, &state, batch, &changed, config);
    Ok(publish_batch(&state, batch))
}

#[tauri::command]
async fn result_duplicates(state: State<'_, AppState>, paths: Vec<String>) -> Res<Vec<DuplicateGroup>> {
    let index = state.index.clone();
    let cancel = begin_duplicate_scan(&state);
    // Register first so a rebuild starting after this check can stop us.
    if state.rebuilding.load(Ordering::SeqCst) {
        return Err("cancelled".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let groups = index.duplicates_for_paths(&paths, &cancel).map_err(err)?;
        if cancel.load(Ordering::Relaxed) {
            return Err("cancelled".into());
        }
        Ok(groups)
    })
    .await
    .map_err(err)?
}

#[tauri::command]
async fn duplicates(state: State<'_, AppState>) -> Res<DuplicateScan> {
    let index = state.index.clone();
    let review = state.dup_review.clone();
    let cancel = begin_duplicate_scan(&state);
    tauri::async_runtime::spawn_blocking(move || {
        let groups = index.duplicates_cancellable(1024 * 1024, 40, &cancel).map_err(err)?;
        let mut review = review.lock().map_err(err)?;
        if cancel.load(Ordering::Relaxed) {
            return Err("cancelled".into());
        }
        let revision = review.replace(&groups);
        Ok(DuplicateScan { revision, groups })
    })
    .await
    .map_err(err)?
}

/// Stop the duplicates view's hashing; finished hashes stay cached.
#[tauri::command]
fn cancel_duplicates(state: State<AppState>) {
    if let Some(c) = state.dup_cancel.lock().unwrap().as_ref() {
        c.store(true, Ordering::Relaxed);
    }
}

#[tauri::command(async)]
fn index_health(state: State<AppState>) -> Res<lumen_core::index_health::IndexHealth> {
    let mut health = state.index.index_health().map_err(err)?;
    let recent = state.recent_errors.lock().unwrap();
    health.include_failures(recent.iter().rev().map(|e| (e.occurred_at, e.operation.as_str(), e.kind)));
    Ok(health)
}

fn queue_view(status: QueueStatus) -> serde_json::Value {
    let last = status.last.map(|result| {
        let outcome = match result.outcome {
            Outcome::Applied => "applied",
            Outcome::Rescan => "rescan",
            Outcome::Failed => "failed",
        };
        serde_json::json!({
            "at": result.at, "paths": result.paths, "outcome": outcome,
            "upserted": result.upserted, "removed": result.removed,
        })
    });
    serde_json::json!({
        "revision": status.revision, "paused": status.paused,
        "pending": status.pending, "folders": status.folders,
        "processing": status.processing, "needs_rescan": status.needs_rescan,
        "last": last,
    })
}

#[tauri::command]
fn index_queue(state: State<AppState>) -> serde_json::Value {
    queue_view(state.change_queue.status())
}

#[tauri::command]
fn set_queue_paused(app: AppHandle, paused: bool) -> serde_json::Value {
    let view = queue_view(app.state::<AppState>().change_queue.set_paused(paused));
    let _ = app.emit("index://queue", &view);
    view
}

#[tauri::command]
fn start_scan(app: AppHandle) {
    schedule(&app, Job::Scan, false, true);
}

/// Retry only the failed background stage. A scan retry still rebuilds the
/// scope first, while content and semantic retries reuse the current rows.
#[tauri::command]
fn retry_indexing(app: AppHandle, stage: String) {
    let job = match stage.as_str() {
        "content" => Job::Content,
        "semantic" => Job::Semantic,
        _ => Job::Scan,
    };
    schedule(&app, job, true, true);
}

// Do not hold the scheduler lock during IPC, disk I/O or model inference.
// Consumers ignore a snapshot if a more recent revision arrived first.
fn change_tasks<T>(app: &AppHandle, change: impl FnOnce(&mut Tasks) -> T) -> T {
    let state = app.state::<AppState>();
    let (value, snapshot) = {
        let mut tasks = state.tasks.lock().unwrap();
        let value = change(&mut tasks);
        tasks.revision += 1;
        (value, tasks.clone())
    };
    if let Err(e) = app.emit("tasks://changed", snapshot) {
        log::warn!("could not deliver indexing status: {e:?}");
    }
    value
}

#[tauri::command]
fn cancel_scan(app: AppHandle) {
    change_tasks(&app, Tasks::stop);
}

fn schedule(app: &AppHandle, job: Job, fresh: bool, manual: bool) {
    let state = app.state::<AppState>();
    if state.config.lock().unwrap().scope_needs_review {
        return;
    }
    let token = change_tasks(app, |tasks| {
        if state.rebuilding.load(Ordering::SeqCst)
            // A scan will schedule a pass over all newly committed rows.
            // A watcher burst during enumeration need not start one per batch.
            || (job != Job::Scan && tasks.scan.active())
            || (job == Job::Content && !state.index.content_search_enabled())
            || (job == Job::Semantic && !lumen_core::semantic::available())
        {
            return None;
        }
        tasks.request(job, fresh, manual)
    });
    let Some(mut cancel) = token else { return };
    let handle = app.clone();
    let spawn = std::thread::Builder::new().name(format!("lumen-{job:?}")).spawn(move || {
        let state = handle.state::<AppState>();
        loop {
            let work = || -> anyhow::Result<Report> {
                let progress = |p| change_tasks(&handle, |tasks| tasks.task(job).progress = Some(p));
                match job {
                    Job::Scan => {
                        restart_watcher(&handle);
                        lumen_core::scanner::scan_configured(
                            &state.index,
                            || state.config.lock().unwrap().clone(),
                            cancel.clone(),
                            |p| progress(Progress::Scan(p.clone())),
                        ).map(Report::Scan)
                    }
                    Job::Content => {
                        pace::background_thread();
                        index_content(&state.index, cancel.clone(), |p| progress(Progress::Content(p.clone())))
                            .map(Report::Content)
                    }
                    Job::Semantic => {
                        pace::background_thread();
                        index_semantic(&state.index, cancel.clone(), |p| progress(Progress::Semantic(p.clone())))
                            .map(Report::Semantic)
                    }
                }
            };
            let report = match std::panic::catch_unwind(std::panic::AssertUnwindSafe(work)) {
                Ok(Ok(report)) => Some(report),
                Ok(Err(e)) => {
                    remember_error(&handle, format!("{job:?} indexing"), &e);
                    log::warn!("{job:?} indexing failed: {e}");
                    None
                }
                Err(_) => {
                    remember_error(&handle, format!("{job:?} indexing"), "worker panicked");
                    log::error!("{job:?} worker panicked");
                    None
                }
            };
            let next = change_tasks(&handle, |tasks| tasks.task(job).finish(report.clone()));
            if let Some(token) = next {
                cancel = token;
                continue;
            }
            if cancel.load(Ordering::Acquire) {
                return;
            }
            match report {
                Some(Report::Scan(r)) if !r.cancelled => {
                    let warm = state.index.clone();
                    let _ = std::thread::Builder::new().name("lumen-warm".into()).spawn(move || {
                        pace::background_thread();
                        let _ = warm.overview();
                        let _ = warm.collections();
                        let _ = warm.timeline(1);
                    });
                    if state.index.content_search_enabled() {
                        schedule(&handle, Job::Content, true, false);
                        // Start name/folder embeddings while slow document or
                        // OCR extraction runs. Content completion queues a
                        // second semantic pass when its text changes a vector.
                        schedule(&handle, Job::Semantic, true, false);
                    } else {
                        schedule(&handle, Job::Semantic, true, false);
                    }
                }
                Some(Report::Content(r)) if !r.cancelled => schedule(&handle, Job::Semantic, true, false),
                _ => {}
            }
            return;
        }
    });
    if let Err(e) = spawn {
        remember_error(app, format!("{job:?} worker"), &e);
        log::error!("cannot start {job:?}: {e}");
        change_tasks(app, |tasks| tasks.task(job).spawn_failed());
    }
}

fn restart_watcher(app: &AppHandle) {
    let state = app.state::<AppState>();
    if state.rebuilding.load(Ordering::SeqCst) {
        return;
    }
    let cfg = state.config.lock().unwrap().clone();
    let emitter = app.clone();
    let mut slot = state.watcher.lock().unwrap();
    *slot = None;
    // Subscribe before enumeration. The desktop owns all text/OCR work so
    // even a file arriving via FSEvents respects Pause and Stop.
    let queue_emitter = app.clone();
    let publish = move |status| {
        let _ = queue_emitter.emit("index://queue", queue_view(status));
    };
    match Watcher::start_queued(&state.index, &cfg, state.change_queue.clone(), publish, move |batch| {
        let rescan = batch.volumes_changed || batch.needs_rescan;
        let changed = batch.upserted > 0;
        let left = batch.content_left;
        let failed = batch.content_failed;
        let _ = emitter.emit("index://changed", batch);
        if rescan {
            let handle = emitter.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(2));
                schedule(&handle, Job::Scan, true, false);
            });
        } else if changed {
            if left || failed > 0 {
                schedule(&emitter, Job::Content, true, false);
            }
            // Do not make semantic search wait for a slow PDF/OCR read. The
            // first pass uses the current title and folders. Content's
            // committed body invalidates that row and the completion path
            // above schedules the enriched pass.
            schedule(&emitter, Job::Semantic, true, false);
        }
    }) {
        Ok(w) => *slot = Some(w),
        Err(e) => {
            remember_error(app, "file watcher", &e);
            log::warn!("watcher failed to start: {e}")
        }
    }
    change_tasks(app, |tasks| tasks.watch_failed = slot.is_none());
}

fn save_settings(state: &AppState, edit: SettingsEdit) -> Res<SettingsPatch> {
    let mut running = state.config.lock().unwrap();
    let previous = running.apply(&state.config_path, edit)?;
    Ok(running.patch(&previous))
}

#[tauri::command(async)]
fn set_roots(app: AppHandle, state: State<AppState>, roots: Vec<String>, only: Option<bool>) -> Res<SettingsPatch> {
    let mut roots: Vec<PathBuf> = roots.into_iter().map(PathBuf::from).collect();
    if roots.is_empty() {
        return Err("scope_empty".into());
    }
    if roots.iter().any(|p| !CoreConfig::valid_scope_path(p)) {
        return Err("invalid_scope".into());
    }
    roots.sort();
    roots.dedup();
    let disable_others = (only == Some(true)).then_some(false);
    let cfg = save_settings(&state, SettingsEdit {
        roots: Some(roots),
        scope_needs_review: Some(false),
        include_icloud: disable_others,
        include_cloud_storage: disable_others,
        include_external: disable_others,
        ..Default::default()
    })?;
    schedule(&app, Job::Scan, true, true);
    Ok(cfg)
}

#[tauri::command(async)]
fn scope_presets(state: State<AppState>) -> Vec<ScopePreset> {
    state.config.lock().unwrap().scope_presets.clone()
}

#[tauri::command(async)]
fn edit_scope_preset(state: State<AppState>, preset: ScopePreset, remove: bool) -> Res<Vec<ScopePreset>> {
    state.config.lock().unwrap().edit_scope_preset(&state.config_path, preset, remove)
}

#[tauri::command(async)]
fn preview_scope_preset(
    state: State<AppState>,
    expected: IndexScope,
    preset: ScopePreset,
) -> Res<settings::ScopePreview> {
    settings::preview_scope_preset(&state.config, &state.index, expected, preset)
}

#[tauri::command(async)]
fn apply_scope_preset(app: AppHandle, state: State<AppState>, ticket: u64) -> Res<SettingsPatch> {
    let patch = settings::apply_scope_preset(&state.config, &state.config_path, &state.index, ticket)?;
    schedule(&app, Job::Scan, true, true);
    Ok(patch)
}

#[tauri::command(async)]
fn preview_index_exclusions(
    state: State<AppState>,
    expected: Vec<IndexExclusion>,
    rules: Vec<IndexExclusion>,
) -> Res<settings::ExclusionImpact> {
    let rules = IndexExclusion::prepare(&rules)?;
    let count = state.index.exclusion_impact(&rules).map_err(err)?;
    state.config.lock().unwrap().review_exclusions(expected, rules, count)
}

#[tauri::command(async)]
fn apply_index_exclusions(app: AppHandle, state: State<AppState>, ticket: u64) -> Res<SettingsPatch> {
    // Never hold the settings lock while enumerating indexed paths.
    let rules = state.config.lock().unwrap().reviewed_rules(ticket)?;
    let count = state.index.exclusion_impact(&rules).map_err(err)?;
    let patch = state.config.lock().unwrap().confirm_exclusions(&state.config_path, ticket, count)?;
    schedule(&app, Job::Scan, true, true);
    Ok(patch)
}

#[tauri::command(async)]
fn set_excluded(app: AppHandle, state: State<AppState>, paths: Vec<String>) -> Res<SettingsPatch> {
    let mut paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    if paths.iter().any(|p| !CoreConfig::valid_scope_path(p)) {
        return Err("invalid_scope".into());
    }
    paths.sort();
    paths.dedup();
    let cfg = save_settings(&state, SettingsEdit {
        excluded_paths: Some(paths),
        ..Default::default()
    })?;
    schedule(&app, Job::Scan, true, true);
    Ok(cfg)
}

#[tauri::command(async)]
fn set_excluded_names(app: AppHandle, state: State<AppState>, names: Vec<String>) -> Res<SettingsPatch> {
    let normalized = prepare_excluded_names(names).ok_or("invalid_exclusion")?;
    let cfg = save_settings(&state, SettingsEdit {
        excluded_names: Some(normalized),
        ..Default::default()
    })?;
    schedule(&app, Job::Scan, true, true);
    Ok(cfg)
}

#[tauri::command(async)]
fn set_paused(app: AppHandle, state: State<AppState>, on: bool) -> Res<Option<Hold>> {
    state
        .config
        .lock()
        .unwrap()
        .save_paused(&state.config_path, on)?;
    pace::set_paused(on);
    let h = pace::hold();
    let _ = app.emit("pace://hold", h);
    Ok(h)
}

/// Searches to try after the first scan, from the user's own files.
#[tauri::command(async)]
fn suggestions(state: State<AppState>) -> Res<Vec<Suggestion>> {
    state.index.suggestions(3).map_err(err)
}

#[tauri::command(async)]
fn recently_opened(state: State<AppState>, limit: Option<usize>) -> Res<Vec<FileRecord>> {
    state.index.recently_opened(limit.unwrap_or(20)).map_err(err)
}

#[tauri::command]
fn file_activity(state: State<AppState>) -> Res<lumen_core::activity::FileActivity> {
    state.index.file_activity().map_err(err)
}

#[tauri::command]
fn record_search_result(app: AppHandle, state: State<AppState>, path: String) -> Res<()> {
    state.index.record_search_result(&path).map_err(err)?;
    let _ = app.emit("app://activity", "changed");
    Ok(())
}

#[tauri::command]
fn clear_file_activity(app: AppHandle, state: State<AppState>) -> Res<()> {
    state.index.clear_file_activity().map_err(err)?;
    let _ = app.emit("app://activity", "cleared");
    Ok(())
}

/// Start the index over from nothing: stop all work, forget every row, scan.
#[tauri::command]
async fn rebuild_index(app: AppHandle) -> Res<()> {
    if app.state::<AppState>().config.lock().unwrap().scope_needs_review {
        return Err("scope_needs_review".into());
    }
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = handle.state::<AppState>();
        state.rebuilding.store(true, Ordering::SeqCst);
        change_tasks(&handle, Tasks::stop);
        if let Some(c) = state.dup_cancel.lock().unwrap().as_ref() {
            c.store(true, Ordering::Relaxed);
        }
        *state.watcher.lock().unwrap() = None;
        // Let running passes notice the cancel and let go of the database.
        for _ in 0..200 {
            if !state.tasks.lock().unwrap().active() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        // A scan that finished just as the cancel landed may have started
        // the watcher again before it saw `rebuilding`.
        *state.watcher.lock().unwrap() = None;
        let reset = state.index.reset().map_err(err);
        state.rebuilding.store(false, Ordering::SeqCst);
        reset?;
        // A scan still running (it did not stop in time) is followed by a
        // fresh one; before, the rebuild then scanned nothing at all.
        schedule(&handle, Job::Scan, true, true);
        Ok(())
    })
    .await
    .map_err(err)?
}

/// Smart collections and how many files each holds.
#[tauri::command(async)]
fn collections(state: State<AppState>) -> Res<Vec<CollectionStat>> {
    state.index.collections().map_err(err)
}

#[tauri::command(async)]
fn collection_search(state: State<AppState>, mut req: SearchRequest) -> Res<SearchResponse> {
    req.offset = 0;
    state.index.collection_search(&req).map_err(err)
}

#[tauri::command(async)]
fn collection_action(state: State<AppState>, id: String, expected: Option<UserCollection>) -> Res<Option<CollectionAction>> {
    Ok(state.config.lock().map_err(err)?.collection_action(&id, expected.as_ref())?.cloned())
}

#[tauri::command(async)]
fn save_collection_action(
    state: State<AppState>, id: String, expected: Option<UserCollection>,
    previous: Option<CollectionAction>, next: Option<CollectionAction>,
) -> Res<()> {
    state.config.lock().map_err(err)?.save_collection_action(
        &state.config_path, &id, expected.as_ref(), previous.as_ref(), next,
    )
}

#[tauri::command(async)]
fn preview_collection_action(
    state: State<AppState>, action: CollectionAction, expected: Option<UserCollection>,
    added: Option<Vec<(i64, String)>>, target_stamp: Option<String>,
) -> Res<serde_json::Value> {
    collection_actions::preview(&state, action, expected, added, target_stamp)
}

#[tauri::command(async)]
fn collection_history(
    state: State<AppState>,
    id: String,
    expected: Option<UserCollection>,
    observation: Option<settings::MatchObservation>,
) -> Res<settings::MatchHistory> {
    state.config.lock().unwrap().collection_history(
        &state.config_path, &id, expected.as_ref(), observation,
    )
}

#[tauri::command(async)]
fn collection_summaries(
    state: State<AppState>,
    requests: Vec<SearchRequest>,
) -> Res<Vec<Option<lumen_core::search::CollectionSummary>>> {
    state.index.collection_summaries(&requests).map_err(err)
}

#[tauri::command(async)]
fn collection(state: State<AppState>, id: String, limit: Option<usize>, offset: Option<usize>) -> Res<Vec<FileRecord>> {
    state.index.collection(&id, limit.unwrap_or(200), offset.unwrap_or(0)).map_err(err)
}

fn normalize_preset(
    id: String, name: String, query: String, kinds: Vec<String>, sort: String, semantic: bool, has_group: bool,
) -> Res<(String, String, String, Vec<String>, String)> {
    let id = id.trim().to_string();
    if id.len() > 160 || (!id.is_empty() && !id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))) {
        return Err("invalid_preset_id".into());
    }
    let name = settings::trim_preset_name(&name).to_string();
    let query = query.trim().to_string();
    if name.is_empty() || name.chars().count() > 120 || query.chars().count() > 2000 {
        return Err("invalid_preset".into());
    }
    let mut kinds = kinds
        .into_iter()
        .filter_map(|kind| Kind::parse(kind.trim()).map(|k| k.slug().to_string()))
        .collect::<Vec<_>>();
    kinds.sort();
    kinds.dedup();
    // Validate after dropping unknown kinds so an empty rule cannot match everything.
    if query.is_empty() && ((kinds.is_empty() && !has_group) || semantic) {
        return Err("invalid_preset".into());
    }
    if !matches!(sort.as_str(), "relevance" | "recent" | "oldest" | "largest" | "name") {
        return Err("invalid_preset_sort".into());
    }
    Ok((id, name, query, kinds, sort))
}

#[test]
fn preset_requires_text_or_a_valid_keyword_filter() {
    let rule = |query: &str, filters: &[&str], semantic| {
        normalize_preset(
            "search-1".into(), " Example ".into(), query.into(),
            filters.iter().map(|s| s.to_string()).collect(), "recent".into(), semantic, false,
        )
    };
    let (_, name, query, kinds, sort) = rule("  ", &["pdf", "PDF", "image"], false).unwrap();
    assert_eq!(name, "Example");
    assert_eq!(query, "");
    assert_eq!(kinds, ["image", "pdf"]);
    assert_eq!(sort, "recent");
    assert!(rule("", &[], false).is_err());
    assert!(rule("", &["obsolete"], false).is_err());
    assert!(rule("", &["pdf"], true).is_err());
    assert!(rule("example", &["pdf"], true).is_ok());
}

fn next_preset_id(prefix: &str) -> String {
    static NEXT_PRESET_ID: AtomicU64 = AtomicU64::new(0);
    format!("{prefix}-{}-{}-{}", unix_now(), std::process::id(), NEXT_PRESET_ID.fetch_add(1, Ordering::Relaxed))
}

fn changed_presets(app: &AppHandle, window: &tauri::Window, kind: &str) {
    let _ = app.emit(
        "app://presets",
        serde_json::json!({
            "kind": kind,
            "source": window.label(),
        }),
    );
}

fn changed_search_history(app: &AppHandle, window: &tauri::Window) {
    let _ = app.emit(
        "app://search-history",
        serde_json::json!({ "source": window.label() }),
    );
}

fn normalize_search_history(mut entry: SearchHistory) -> Res<SearchHistory> {
    entry.query = entry.query.trim().to_string();
    entry.name = SearchHistory::clean_name(&entry.name).unwrap_or_default();
    if entry.query.chars().count() > 2000 {
        return Err("invalid_search_history".into());
    }
    let mut kinds = entry
        .kinds
        .into_iter()
        .filter_map(|kind| Kind::parse(kind.trim()).map(|k| k.slug().to_string()))
        .collect::<Vec<_>>();
    kinds.sort();
    kinds.dedup();
    entry.kinds = kinds;
    if !matches!(entry.sort.as_str(), "relevance" | "recent" | "oldest" | "largest" | "name")
        || (entry.query.is_empty() && (entry.kinds.is_empty() || entry.semantic))
    {
        return Err("invalid_search_history".into());
    }
    Ok(entry)
}

#[tauri::command(async)]
fn workspace_snapshot(state: State<AppState>) -> settings::Workspace {
    state.config.lock().unwrap().workspace()
}

#[tauri::command(async)]
fn import_workspace(
    app: AppHandle,
    state: State<AppState>,
    expected: settings::Workspace,
    next: settings::Workspace,
) -> Res<()> {
    state.config.lock().unwrap().import_workspace(&state.config_path, expected, next)?;
    // Every window, including the importing one, refreshes after publication.
    for kind in ["saved_searches", "user_collections"] {
        let _ = app.emit("app://presets", serde_json::json!({ "kind": kind }));
    }
    let _ = app.emit("app://search-history", serde_json::json!({}));
    let _ = app.emit("app://favorites", ());
    Ok(())
}

#[tauri::command(async)]
fn download_workspace(app: AppHandle, json: String) -> Res<String> {
    let downloads = app.path().download_dir().map_err(err)?;
    recent_download::save(&downloads, &json, RecentFormat::Workspace).map_err(err)
}

#[tauri::command(async)]
fn quick_actions(
    state: State<AppState>,
    action: Option<String>,
    expected: Option<Vec<String>>,
) -> Res<Vec<String>> {
    state.config.lock().unwrap().quick_actions(&state.config_path, action, expected)
}

#[tauri::command(async)]
fn search_history(state: State<AppState>) -> Res<Vec<SearchHistory>> {
    Ok(state.config.lock().unwrap().search_history())
}

#[tauri::command(async)]
fn save_search_history(
    app: AppHandle,
    window: tauri::Window,
    state: State<AppState>,
    entry: SearchHistory,
) -> Res<Vec<SearchHistory>> {
    let entry = normalize_search_history(entry)?;
    let history = state
        .config
        .lock()
        .unwrap()
        .remember_search_history(&state.config_path, entry)?;
    changed_search_history(&app, &window);
    Ok(history)
}

#[tauri::command(async)]
fn update_search_history(
    app: AppHandle,
    window: tauri::Window,
    state: State<AppState>,
    entry: SearchHistory,
    pinned: Option<bool>,
    name: Option<String>,
) -> Res<Vec<SearchHistory>> {
    let entry = normalize_search_history(entry)?;
    let history = state.config.lock().unwrap().update_search_history(
        &state.config_path,
        &entry,
        pinned,
        name,
    )?;
    changed_search_history(&app, &window);
    Ok(history)
}

#[tauri::command(async)]
fn delete_search_history(
    app: AppHandle,
    window: tauri::Window,
    state: State<AppState>,
    entry: SearchHistory,
) -> Res<Vec<SearchHistory>> {
    let entry = normalize_search_history(entry)?;
    let mut config = state.config.lock().unwrap();
    let mut next = config.search_history();
    let index = next
        .iter()
        .position(|old| old == &entry)
        .ok_or("search_history_changed")?;
    next.remove(index);
    let history = config.replace_search_history(&state.config_path, next)?;
    changed_search_history(&app, &window);
    Ok(history)
}

#[tauri::command(async)]
fn clear_search_history(
    app: AppHandle,
    window: tauri::Window,
    state: State<AppState>,
    expected: Option<Vec<SearchHistory>>,
) -> Res<Vec<SearchHistory>> {
    let expected = expected
        .map(|rows| {
            rows.into_iter()
                .map(normalize_search_history)
                .collect::<Res<Vec<_>>>()
        })
        .transpose()?;
    let mut config = state.config.lock().unwrap();
    let current = config.search_history();
    if expected.map_or_else(
        || current.iter().any(|row| row.pinned),
        |rows| rows != current,
    ) {
        return Err("search_history_changed".into());
    }
    let history = config.replace_search_history(&state.config_path, Vec::new())?;
    changed_search_history(&app, &window);
    Ok(history)
}

#[tauri::command(async)]
fn saved_searches(state: State<AppState>) -> Res<PresetList<SavedSearch>> {
    Ok(state.config.lock().unwrap().presets())
}

#[tauri::command(async)]
fn save_saved_search(
    app: AppHandle,
    window: tauri::Window,
    state: State<AppState>,
    mut search: SavedSearch,
) -> Res<settings::SavedSearchWrite> {
    let (id, name, query, kinds, sort) = normalize_preset(search.id, search.name, search.query, search.kinds, search.sort, search.semantic, false)?;
    search.id = if id.is_empty() { next_preset_id("search") } else { id };
    search.name = name;
    search.query = query;
    search.kinds = kinds;
    search.sort = sort;
    let result = state.config.lock().unwrap().save_saved_search(&state.config_path, search)?;
    if matches!(result, settings::SavedSearchWrite::Saved(_)) {
        changed_presets(&app, &window, "saved_searches");
    }
    Ok(result)
}

#[tauri::command(async)]
fn import_saved_searches(
    app: AppHandle,
    window: tauri::Window,
    state: State<AppState>,
    searches: Vec<serde_json::Value>,
) -> Res<settings::SavedSearchImport> {
    let result = state.config.lock().unwrap().import_saved_searches(
        &state.config_path,
        searches,
    )?;
    if result.added > 0 {
        changed_presets(&app, &window, "saved_searches");
    }
    Ok(result)
}

#[tauri::command(async)]
fn saved_search_folders(
    state: State<AppState>,
    expected: SavedSearch,
) -> Res<std::collections::BTreeMap<String, settings::PathState>> {
    if state.config.lock().unwrap().saved_search_index(&expected).is_none() {
        return Err("saved_search_changed".into());
    }
    // Do not hold the settings lock while reading directory metadata.
    Ok(settings::folder_states(lumen_core::search::folder_filters(&expected.query)))
}

#[tauri::command(async)]
fn repair_saved_search(
    app: AppHandle,
    window: tauri::Window,
    state: State<AppState>,
    expected: SavedSearch,
    query: String,
    kinds: Vec<String>,
) -> Res<settings::SavedSearchWrite> {
    let result = state.config.lock().unwrap().repair_saved_search(
        &state.config_path, &expected, query, kinds,
    )?;
    if matches!(result, settings::SavedSearchWrite::Saved(_)) {
        changed_presets(&app, &window, "saved_searches");
    }
    Ok(result)
}

#[tauri::command(async)]
fn record_saved_search_use(
    app: AppHandle,
    window: tauri::Window,
    state: State<AppState>,
    expected: SavedSearch,
) -> Res<settings::SavedSearchWrite> {
    let result = {
        let mut config = state.config.lock().unwrap();
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        config.record_saved_search_use(&state.config_path, &expected, now_ms)?
    };
    if matches!(result, settings::SavedSearchWrite::Saved(_)) {
        changed_presets(&app, &window, "saved_searches");
    }
    Ok(result)
}

#[tauri::command(async)]
fn duplicate_saved_search(
    app: AppHandle,
    window: tauri::Window,
    state: State<AppState>,
    expected: SavedSearch,
    suffix: String,
) -> Res<settings::SavedSearchWrite> {
    let result = state.config.lock().unwrap().duplicate_saved_search(
        &state.config_path,
        &expected,
        &suffix,
    )?;
    if matches!(result, settings::SavedSearchWrite::Saved(_)) {
        changed_presets(&app, &window, "saved_searches");
    }
    Ok(result)
}

#[tauri::command(async)]
fn set_saved_search_pinned(
    app: AppHandle,
    window: tauri::Window,
    state: State<AppState>,
    expected: SavedSearch,
    pinned: bool,
) -> Res<bool> {
    let changed = state.config.lock().unwrap().set_saved_search_pinned(
        &state.config_path,
        &expected,
        pinned,
    )?;
    if changed {
        changed_presets(&app, &window, "saved_searches");
    }
    Ok(changed)
}

#[tauri::command(async)]
fn set_saved_search_pins(
    app: AppHandle,
    window: tauri::Window,
    state: State<AppState>,
    expected: Vec<SavedSearch>,
    pinned: bool,
) -> Res<settings::SavedSearchWrite> {
    let result = state.config.lock().unwrap().set_saved_search_pins(
        &state.config_path,
        &expected,
        pinned,
    )?;
    if matches!(result, settings::SavedSearchWrite::Saved(_)) {
        changed_presets(&app, &window, "saved_searches");
    }
    Ok(result)
}

#[tauri::command(async)]
fn move_saved_search_pin(
    app: AppHandle,
    window: tauri::Window,
    state: State<AppState>,
    expected: SavedSearch,
    neighbor: SavedSearch,
) -> Res<settings::SavedSearchMove> {
    let (moved, searches) = {
        let mut config = state.config.lock().unwrap();
        let moved = config.move_saved_search_pin(
            &state.config_path,
            &expected,
            &neighbor,
        )?;
        (moved, config.presets::<SavedSearch>())
    };
    if moved {
        changed_presets(&app, &window, "saved_searches");
        Ok(settings::SavedSearchMove::Moved(searches))
    } else {
        Ok(settings::SavedSearchMove::Stale(searches))
    }
}

#[tauri::command(async)]
fn delete_saved_search(
    app: AppHandle,
    window: tauri::Window,
    state: State<AppState>,
    id: String,
    expected: Option<SavedSearch>,
) -> Res<PresetList<SavedSearch>> {
    let searches = state.config.lock().unwrap().delete_saved_search(
        &state.config_path,
        &id,
        expected.as_ref(),
    )?;
    changed_presets(&app, &window, "saved_searches");
    Ok(searches)
}

#[tauri::command(async)]
fn delete_saved_searches(
    app: AppHandle,
    window: tauri::Window,
    state: State<AppState>,
    expected: Vec<SavedSearch>,
) -> Res<settings::SavedSearchDeletion> {
    let result = state.config.lock().unwrap().delete_saved_searches(
        &state.config_path,
        &expected,
    )?;
    if result.deleted > 0 {
        changed_presets(&app, &window, "saved_searches");
    }
    Ok(result)
}

#[tauri::command(async)]
fn user_collections(state: State<AppState>) -> Res<PresetList<UserCollection>> {
    Ok(state.config.lock().unwrap().presets())
}

#[tauri::command(async)]
fn save_user_collection(
    app: AppHandle,
    window: tauri::Window,
    state: State<AppState>,
    mut collection: UserCollection,
    expected: Option<Vec<UserCollection>>,
    insert_at: Option<usize>,
    expected_searches: Option<Vec<SavedSearch>>,
) -> Res<PresetList<UserCollection>> {
    if collection.group.as_ref().is_some_and(|g| !lumen_core::search::valid_condition_group(g)) {
        return Err("invalid_preset".into());
    }
    let (id, name, query, kinds, sort) = normalize_preset(collection.id, collection.name, collection.query, collection.kinds, collection.sort, false, collection.group.is_some())?;
    collection.id = if id.is_empty() { next_preset_id("collection") } else { id };
    collection.name = name;
    collection.query = query;
    collection.kinds = kinds;
    collection.sort = sort;
    // Collections are materialized by the keyword index. Meaning-search
    // presets remain supported as saved searches, while a collection must
    // stay countable and browsable across every index refresh.
    collection.semantic = false;
    let collections = {
        let mut config = state.config.lock().unwrap();
        if let Some(sources) = expected_searches {
            if !sources.iter().all(|s| s.matches_collection_source(&config.saved_searches)) {
                return Err("set_sources_changed".into());
            }
        }
        config.save_user_collection(&state.config_path, collection, expected.as_deref(), insert_at)?
    };
    changed_presets(&app, &window, "user_collections");
    Ok(collections)
}

#[tauri::command(async)]
fn delete_user_collection(
    app: AppHandle,
    window: tauri::Window,
    state: State<AppState>,
    id: String,
    expected: Option<Vec<UserCollection>>,
) -> Res<PresetList<UserCollection>> {
    let collections = state.config.lock().unwrap().delete_user_collection(
        &state.config_path,
        id.trim(),
        expected.as_deref(),
    )?;
    changed_presets(&app, &window, "user_collections");
    Ok(collections)
}

/// Months that have files, newest first.
#[tauri::command(async)]
fn timeline(state: State<AppState>) -> Res<Vec<MonthStat>> {
    // The date window already bounds the number of months. Truncating at
    // 240 can split a year and silently undercount its files.
    state.index.timeline(usize::MAX).map_err(err)
}

#[tauri::command(async)]
fn month(state: State<AppState>, month: String, kind: Option<Kind>, limit: Option<usize>, offset: Option<usize>) -> Res<Vec<FileRecord>> {
    state.index.month(&month, kind, limit.unwrap_or(300), offset.unwrap_or(0)).map_err(err)
}

/// Save the share card PNG to the Desktop and show it in Finder.
#[tauri::command(async)]
fn save_share_card(png: Vec<u8>) -> Res<String> {
    if png.len() < 8 || &png[..8] != b"\x89PNG\r\n\x1a\n" || png.len() > 20 << 20 {
        return Err("not a PNG".into());
    }
    let home = std::env::var("HOME").map_err(err)?;
    let desk = Path::new(&home).join("Desktop");
    let dir = if desk.is_dir() { desk } else { PathBuf::from(&home) };
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    // Never over an earlier card: two saves in the same second used to
    // share a name, and the second silently replaced the first.
    let mut n = 0;
    let path = loop {
        let p = dir.join(if n == 0 { format!("Lumen-{stamp}.png") } else { format!("Lumen-{stamp}-{n}.png") });
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&p) {
            Ok(mut f) => {
                use std::io::Write;
                if let Err(e) = f.write_all(&png) {
                    let _ = std::fs::remove_file(&p);
                    return Err(err(e));
                }
                break p;
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists && n < 1000 => n += 1,
            Err(e) => return Err(err(e)),
        }
    };
    let _ = Command::new("open").arg("-R").arg(&path).spawn();
    Ok(path.to_string_lossy().into_owned())
}

#[derive(Serialize, Clone)]
struct UpdateInfo {
    version: String,
    current: String,
    notes: String,
    signed: bool,
}

fn update_error(error: impl std::fmt::Display) -> String {
    let message = error.to_string();
    let lower = message.to_ascii_lowercase();
    if lower.contains("signature") || lower.contains("public key") || lower.contains("pubkey") || lower.contains("unsigned") {
        "update-unverified".into()
    } else {
        "update-unavailable".into()
    }
}

/// Ask GitHub Releases whether a newer Lumen exists (signed latest.json).
#[tauri::command]
async fn check_update(app: AppHandle) -> Res<Option<UpdateInfo>> {
    let update = app.updater().map_err(update_error)?.check().await.map_err(update_error)?;
    Ok(update.map(|u| UpdateInfo { version: u.version.clone(), current: u.current_version.clone(), notes: u.body.clone().unwrap_or_default(), signed: true }))
}

/// Download, verify the signature, replace the app and relaunch.
#[tauri::command]
async fn install_update(app: AppHandle) -> Res<()> {
    let Some(update) = app.updater().map_err(update_error)?.check().await.map_err(update_error)? else { return Ok(()) };
    let app2 = app.clone();
    let mut got: usize = 0;
    update
        .download_and_install(
            move |chunk, total| {
                got += chunk;
                if let Some(t) = total {
                    let _ = app2.emit("update-progress", (got as f64 / t as f64).min(1.0));
                }
            },
            || {},
        )
        .await
        .map_err(update_error)?;
    relaunch_soon(&app);
    Ok(())
}

/// The Vision OCR helper ships next to the app binary (Contents/MacOS).
fn use_ocr(on: bool) {
    let helper = std::env::current_exe().ok().and_then(|p| p.parent().map(|d| d.join("lumen-ocr")));
    set_ocr_queue_helper(if on { helper } else { None });
}

/// The same helper embeds sentences (NaturalLanguage) for semantic search.
fn use_semantic(on: bool) {
    let helper = std::env::current_exe().ok().and_then(|p| p.parent().map(|d| d.join("lumen-ocr")));
    set_embed_helper(if on { helper } else { None });
}

fn schedule_update_check(app: &AppHandle) {
    let state = app.state::<AppState>();
    let generation = state.update_check_generation.fetch_add(1, Ordering::SeqCst) + 1;
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(60));
        let state = handle.state::<AppState>();
        if state.update_check_generation.load(Ordering::SeqCst) != generation || !state.config.lock().unwrap().auto_update {
            return;
        }
        let result = tauri::async_runtime::block_on(check_update(handle.clone()));
        // The request may have crossed a settings change while it was in
        // flight. Do not publish a banner after the user disabled checks or
        // replaced this scheduled check with a newer generation.
        if state.update_check_generation.load(Ordering::SeqCst) != generation || !state.config.lock().unwrap().auto_update {
            return;
        }
        match result {
            Ok(Some(info)) => {
                let _ = handle.emit("update-available", info);
            }
            Ok(None) => {}
            Err(error) => log::debug!("background update check skipped: {error}"),
        }
    });
}

/// Recheck the cache after the window can paint. The synchronous check in
/// `Index::open_or_recover` remains the launch safety gate. This second pass
/// is diagnostic only, so a slow disk cannot delay the first frame and a
/// finding is surfaced through the existing rebuild action.
fn spawn_integrity_recheck(app: &AppHandle, index: Arc<Index>) {
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(250));
        let started = std::time::Instant::now();
        match index.check_integrity() {
            Ok(true) => log::info!("index integrity recheck passed in {} ms", started.elapsed().as_millis()),
            Ok(false) => {
                log::error!("index integrity recheck found corruption after launch");
                remember_error(&handle, "index integrity recheck", "corrupt index");
                let _ = handle.emit("index://damaged", ());
            }
            Err(e) if e.to_string().to_ascii_lowercase().contains("corrupt") => {
                log::error!("index integrity recheck failed: {e:#}");
                remember_error(&handle, "index integrity recheck", e);
                let _ = handle.emit("index://damaged", ());
            }
            Err(e) => log::warn!("index integrity recheck skipped: {e:#}"),
        }
    });
}

/// Start the diagnostic pass after the main webview has painted its first frame.
/// The synchronous startup check remains the only recovery safety gate.
#[tauri::command]
fn schedule_integrity_recheck(app: AppHandle, state: State<AppState>) {
    if state.integrity_recheck_scheduled.swap(true, Ordering::AcqRel) {
        return;
    }
    spawn_integrity_recheck(&app, state.index.clone());
}

/// Content search and external drives on or off.
#[tauri::command(async)]
fn set_options(
    app: AppHandle,
    state: State<AppState>,
    content_search: Option<bool>,
    include_external: Option<bool>,
    ocr: Option<bool>,
    quick_panel: Option<bool>,
    launch_at_login: Option<bool>,
    theme: Option<String>,
    language: Option<UiLanguage>,
    auto_update: Option<bool>,
    semantic: Option<bool>,
    include_icloud: Option<bool>,
    include_cloud_storage: Option<bool>,
    pause_on_battery: Option<bool>,
) -> Res<SettingsPatch> {
    let (settings, previous) = {
        let mut running = state.config.lock().unwrap();
        if running.scope_needs_review
            && [content_search, ocr, semantic, include_external, include_icloud, include_cloud_storage].contains(&Some(true))
        {
            return Err("scope_needs_review".into());
        }
        if let Some(value) = &theme {
            if !matches!(value.as_str(), "auto" | "light" | "dark") {
                return Err("invalid_theme".into());
            }
        }
        let edit = SettingsEdit {
            content_search,
            include_external,
            ocr,
            quick_panel,
            launch_at_login,
            theme: theme.clone(),
            language,
            auto_update,
            semantic,
            include_icloud,
            include_cloud_storage,
            pause_on_battery,
            ..Default::default()
        };
        // Launch at login is set before saving, so a refusal from macOS saves
        // nothing; it is set back if the save then fails.
        let login_before = match launch_at_login {
            Some(on) => {
                let al = app.autolaunch();
                let before = al.is_enabled().unwrap_or(running.launch_at_login);
                if on { al.enable() } else { al.disable() }.map_err(err)?;
                Some(before)
            }
            None => None,
        };
        let previous = running.apply(&state.config_path, edit).inspect_err(|_| {
            if let Some(before) = login_before {
                let al = app.autolaunch();
                if let Err(e) = if before { al.enable() } else { al.disable() } {
                    log::warn!("could not set launch at login back: {e}");
                }
            }
        })?;
        if previous.content_search.is_some_and(|old| old != running.content_search) {
            state.index.set_content_search(running.content_search);
            change_tasks(&app, |tasks| {
                if !running.content_search {
                    tasks.content.stop();
                }
                tasks.semantic.stop();
            });
            let _ = app.emit("app://content-search", running.content_search);
        }
        (running.patch(&previous), previous)
    };
    // Saved: now the changes take effect.
    if let Some(v) = ocr {
        change_tasks(&app, |tasks| {
            tasks.content.stop();
            tasks.semantic.stop();
        });
        if let Err(e) = state.index.set_ocr_enabled(v) {
            if let Err(rollback) = state.config.lock().unwrap().apply(&state.config_path, previous) {
                log::error!("could not roll back OCR preference after index failure: {rollback}");
            }
            return Err(err(e));
        }
        use_ocr(v);
    }
    if let Some(v) = pause_on_battery {
        pace::set_pause_on_battery(v);
        let _ = app.emit("pace://hold", pace::hold());
    }
    if let Some(v) = semantic {
        use_semantic(v);
        if !v {
            change_tasks(&app, |tasks| tasks.semantic.stop());
            if let Err(e) = lumen_core::semantic::clear_vectors(&state.index) {
                if let Some(enabled) = previous.semantic {
                    use_semantic(enabled);
                }
                if let Err(rollback) = state.config.lock().unwrap().apply(&state.config_path, previous) {
                    log::error!("could not roll back semantic preference after vector cleanup failure: {rollback}");
                }
                return Err(err(e));
            }
        }
    }
    if let Some(theme) = theme {
        apply_theme(&app, &theme);
    }
    if let Some(language) = language {
        // The main window applies the saved config returned by this command.
        let _ = app.emit_to("quick", "app://language", language);
        if let Some(items) = app.try_state::<TrayItems>() {
            let labels = tray_labels(language, state.system_language);
            for (item, label) in items.inner().0.iter().zip(labels) {
                if let Err(e) = item.set_text(label) {
                    log::warn!("could not update menu item: {e}");
                }
            }
        }
    }
    if let Some(enabled) = auto_update {
        // Cancel an old delayed check when the preference changes. Enabling it
        // schedules the same quiet check used at launch without downloading.
        state.update_check_generation.fetch_add(1, Ordering::SeqCst);
        if enabled {
            schedule_update_check(&app);
        }
    }
    // Only the options that change what is indexed need a scan.
    if content_search.is_some()
        || include_external.is_some()
        || include_icloud.is_some()
        || include_cloud_storage.is_some()
        || ocr.is_some()
        || semantic == Some(true)
    {
        schedule(&app, Job::Scan, true, true);
    }
    Ok(settings)
}

fn apply_theme(app: &AppHandle, theme: &str) {
    let t = match theme {
        "light" => Some(Theme::Light),
        "dark" => Some(Theme::Dark),
        _ => None,
    };
    for w in app.webview_windows().values() {
        let _ = w.set_theme(t);
    }
    let _ = app.emit("app://theme", theme);
}

// ------------------------------------------------------------ quick panel --

const QUICK_WIDTH: f64 = 680.0;

/// The shortcut and the menu bar icon: the quick panel, or the main window
/// when the user turned the panel off.
fn summon(app: &AppHandle) {
    let quick = app.state::<AppState>().config.lock().unwrap().quick_panel;
    if quick {
        toggle_quick(app)
    } else {
        toggle_main(app)
    }
}

fn toggle_quick(app: &AppHandle) {
    let Some(w) = app.get_webview_window("quick") else { return toggle_main(app) };
    if w.is_visible().unwrap_or(false) {
        let _ = w.hide();
        return;
    }
    // Centered, a fifth of the way down the screen the cursor is on, like Spotlight.
    let monitor = app
        .cursor_position()
        .ok()
        .and_then(|p| app.monitor_from_point(p.x, p.y).ok().flatten())
        .or_else(|| w.current_monitor().ok().flatten());
    if let Some(m) = monitor {
        let scale = m.scale_factor();
        let (mp, ms) = (m.position(), m.size());
        let x = mp.x + ((ms.width as f64 - QUICK_WIDTH * scale) / 2.0) as i32;
        let y = mp.y + (ms.height as f64 * 0.2) as i32;
        let _ = w.set_position(PhysicalPosition::new(x, y));
    }
    let _ = w.show();
    let _ = w.set_focus();
    let _ = w.emit("quick://show", ());
}

/// The panel's page measures itself after every render.
#[tauri::command]
fn quick_resize(app: AppHandle, height: f64) {
    if let Some(w) = app.get_webview_window("quick") {
        let _ = w.set_size(LogicalSize::new(QUICK_WIDTH, height.clamp(62.0, 640.0)));
    }
}

#[tauri::command]
fn quick_hide(app: AppHandle) {
    if let Some(w) = app.get_webview_window("quick") {
        let _ = w.hide();
    }
}

/// "See all in Lumen": hand the query to the main window.
#[tauri::command]
fn show_in_main(app: AppHandle, query: String) {
    quick_hide(app.clone());
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
        // To this window only: `emit` goes to every window, and the panel
        // (which also listens for app://query) re-ran the query behind it.
        let _ = w.emit_to("main", "app://query", query);
    }
}

/// A lumen:// link that arrived before the window was ready to hear it.
static PENDING_LINK: Mutex<Option<Link>> = Mutex::new(None);

#[derive(Clone, Serialize)]
struct Link {
    /// "search" or "ask"
    mode: String,
    query: String,
}

/// lumen://search?q=… · lumen://ask?q=… · lumen://quick?q=… (Raycast,
/// Alfred, Shortcuts' "Open URL", or a link in a note).
fn open_link(app: &AppHandle, url: &tauri::Url) {
    if url.scheme() != "lumen" {
        return;
    }
    let host = url.host_str().unwrap_or("search").to_ascii_lowercase();
    let query = url.query_pairs().find(|(k, _)| k == "q").map(|(_, v)| v.into_owned()).unwrap_or_default();
    if host == "quick" {
        if !app.get_webview_window("quick").map(|w| w.is_visible().unwrap_or(false)).unwrap_or(false) {
            toggle_quick(app);
        }
        // To the panel only: `emit` reaches every window, and the main
        // window switched to search with the panel's query, losing its view.
        let _ = app.emit_to("quick", "app://query", query);
        return;
    }
    let link = Link { mode: if host == "ask" { "ask".into() } else { "search".into() }, query };
    *PENDING_LINK.lock().unwrap() = Some(link.clone());
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
        // A running window takes it now (and clears it via take_link); a
        // window still loading asks for it with take_link once it is ready.
        let _ = w.emit("app://link", &link);
    }
}

#[tauri::command]
fn take_link() -> Option<Link> {
    PENDING_LINK.lock().unwrap().take()
}

/// Change the summon shortcut. The old one stays if the new one is taken.
#[tauri::command]
fn set_hotkey(app: AppHandle, state: State<AppState>, hotkey: String) -> Res<SettingsPatch> {
    let new: Shortcut = hotkey.parse().map_err(|_| "invalid".to_string())?;
    let mut running = state.config.lock().unwrap();
    let gs = app.global_shortcut();
    let previous = running.hotkey.parse::<Shortcut>();
    let restore = || {
        if let Ok(o) = previous {
            let _ = gs.register(o);
        }
    };
    gs.unregister_all().map_err(err)?;
    if gs.register(new).is_err() {
        restore();
        return Err("taken".into());
    }
    let edit = SettingsEdit { hotkey: Some(hotkey), ..Default::default() };
    let previous = match running.apply(&state.config_path, edit) {
        Ok(previous) => previous,
        Err(e) => {
            let _ = gs.unregister_all();
            restore();
            return Err(e);
        }
    };
    Ok(running.patch(&previous))
}

/// Serialize verification and Trash moves across all windows. The webview
/// cannot supply paths or fingerprints, even for a single group.
#[tauri::command]
async fn trash_duplicates(app: AppHandle, revision: u64, choices: Vec<DuplicateChoice>) -> Res<serde_json::Value> {
    // Whole-file verification and the system Trash call can both block.
    tauri::async_runtime::spawn_blocking(move || -> Res<serde_json::Value> {
        let state = app.state::<AppState>();
        let mut transfers = state.transfers.lock().map_err(err)?;
        let mut review = state.dup_review.lock().map_err(err)?;
        if state.rebuilding.load(Ordering::SeqCst) {
            return Err("cancelled".into());
        }
        let mut moves = file_ops::transfer::TrashMoves::default();
        let results = review.cleanup(revision, &choices, |path| {
            moves.duplicate(path, file_ops::move_to_trash)
        });
        drop(review);
        let batch = transfers.record_duplicates(moves).map(|(batch, changed)| {
            refresh_transfer(&app, &state, batch, &changed);
            publish_batch(&state, batch)
        });
        Ok(serde_json::json!({ "results": results, "batch": batch }))
    })
    .await
    .map_err(err)?
}

/// Probe a file only readable with Full Disk Access. Not found anywhere means
/// we cannot tell, which we treat as granted rather than nag.
fn has_full_disk_access() -> bool {
    if !cfg!(target_os = "macos") {
        return true;
    }
    let home = PathBuf::from(lumen_home());
    let probes = [
        home.join("Library/Safari/Bookmarks.plist"),
        home.join("Library/Application Support/com.apple.TCC/TCC.db"),
        PathBuf::from("/Library/Application Support/com.apple.TCC/TCC.db"),
    ];
    for p in probes {
        match std::fs::File::open(&p) {
            Ok(_) => return true,
            Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => return false,
            Err(_) => continue,
        }
    }
    true
}

/// macOS lists an app under Full Disk Access only after it has tried to
/// read something that needs it, so try (and fail) first; then Lumen is in
/// the list, switched off, and the user only flips the switch. Then open the
/// pane: System Settings (macOS 13+) and System Preferences use different
/// addresses. v0.8.0 skipped the first step, so the list had no Lumen in it.
#[tauri::command(async)]
fn open_fda_settings() -> Res<()> {
    touch_protected();
    let pane = if macos_major() >= 13 {
        "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_AllFiles"
    } else {
        "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"
    };
    let ok = Command::new("open").arg(pane).status().map(|s| s.success()).unwrap_or(false);
    if !ok {
        // An address this macOS does not know: at least open Privacy & Security.
        Command::new("open").arg("x-apple.systempreferences:com.apple.preference.security").spawn().map_err(err)?;
    }
    Ok(())
}

/// Read a few files only Full Disk Access may read. Each denied attempt is
/// what makes macOS add Lumen to the Full Disk Access list.
fn touch_protected() {
    let home = PathBuf::from(lumen_home());
    for p in [
        home.join("Library/Application Support/com.apple.TCC/TCC.db"),
        home.join("Library/Safari/Bookmarks.plist"),
        home.join("Library/Safari/History.db"),
        home.join("Library/Mail"),
        home.join("Library/Messages"),
        PathBuf::from("/Library/Application Support/com.apple.TCC/TCC.db"),
    ] {
        let _ = std::fs::File::open(&p);
        let _ = std::fs::read_dir(&p);
    }
}

fn macos_major() -> u32 {
    Command::new("sw_vers")
        .arg("-productVersion")
        .output()
        .ok()
        .and_then(|o| String::from_utf8_lossy(&o.stdout).trim().split('.').next().and_then(|v| v.parse().ok()))
        .unwrap_or(13)
}

/// Lumen.app itself, selected in Finder, for dragging into the Full Disk
/// Access list when it does not show up there on its own.
#[tauri::command]
fn reveal_app() -> Res<()> {
    Command::new("open").arg("-R").arg(app_bundle().map_err(err)?).spawn().map_err(err)?;
    Ok(())
}

/// Lumen.log selected in Finder (~/Library/Logs/app.lumen.desktop), so a
/// bug report can attach it. Opens the folder when there is no log yet.
#[tauri::command]
fn show_log(app: AppHandle) -> Res<()> {
    let dir = app.path().app_log_dir().map_err(err)?;
    let file = dir.join("Lumen.log");
    if file.exists() {
        Command::new("open").arg("-R").arg(&file).spawn().map_err(err)?;
    } else {
        std::fs::create_dir_all(&dir).map_err(err)?;
        Command::new("open").arg(&dir).spawn().map_err(err)?;
    }
    Ok(())
}

fn app_bundle() -> std::io::Result<PathBuf> {
    let exe = std::env::current_exe()?;
    Ok(exe.ancestors().find(|p| p.extension().map(|e| e == "app").unwrap_or(false)).unwrap_or(&exe).to_path_buf())
}

/// Quit, then open Lumen again a second later. Not `app.restart()`: with one
/// instance enforced, the new process could start while this one still holds
/// the lock, see "already running" and exit, leaving no Lumen at all.
fn relaunch_soon(app: &AppHandle) {
    match app_bundle() {
        Ok(bundle) if bundle.extension().map(|e| e == "app").unwrap_or(false) => {
            let spawned = Command::new("/bin/sh")
                .args(["-c", "sleep 1; /usr/bin/open \"$0\""])
                .arg(&bundle)
                .spawn();
            if spawned.is_ok() {
                app.exit(0);
                return;
            }
            app.restart();
        }
        _ => app.restart(),
    }
}

/// Polled by the UI while the user is in System Settings.
#[tauri::command(async)]
fn full_disk_access() -> bool {
    has_full_disk_access()
}

/// Export only operational facts. The JSON contains no indexed paths, names,
/// snippets, document contents or configured roots.
#[tauri::command(async)]
fn export_diagnostics(app: AppHandle, state: State<AppState>) -> Res<String> {
    let index = match state.index.diagnostics() {
        Ok(index) => index,
        Err(e) => {
            remember_error(&app, "diagnostic export", &e);
            return Err(err(e));
        }
    };
    let recent_errors = state.recent_errors.lock().unwrap().iter().cloned().collect();
    let payload = DiagnosticsExport {
        format_version: 1,
        app_version: app.package_info().version.to_string(),
        exported_at: unix_now(),
        index,
        recent_errors,
    };
    let home = std::env::var("HOME").map_err(err)?;
    let home = PathBuf::from(home);
    let desktop = home.join("Desktop");
    let dir = if desktop.is_dir() { desktop } else { home };
    let stamp = unix_now();
    let path = (0..1000)
        .map(|n| {
            let suffix = if n == 0 { String::new() } else { format!("-{n}") };
            dir.join(format!("Lumen-Diagnostics-{stamp}{suffix}.json"))
        })
        .find(|path| !path.exists())
        .ok_or_else(|| "could not choose a diagnostics filename".to_string())?;
    let bytes = serde_json::to_vec_pretty(&payload).map_err(err)?;
    let mut file = std::fs::OpenOptions::new().write(true).create_new(true).open(&path).map_err(err)?;
    file.write_all(&bytes).map_err(err)?;
    file.sync_all().map_err(err)?;
    Ok(path.to_string_lossy().into_owned())
}

/// Quit and start again, so a new grant applies to every part of Lumen.
#[tauri::command]
fn relaunch(app: AppHandle) {
    relaunch_soon(&app);
}

/// Every Finder action first checks the file is still there; a file that
/// moved while Lumen was closed is dropped from the index so it never shows
/// up again, and the UI is told why the action did nothing.
fn existing(state: &AppState, path: &str) -> Res<()> {
    // An ejected external volume is an indexed, searchable file state. Do not
    // pass it through the moved-file cleanup path, which would delete the row
    // just because Quick Look or Finder cannot reach it right now.
    if volume_offline(Path::new(path)) {
        return Err("offline".into());
    }
    if Path::new(path).exists() {
        Ok(())
    } else {
        let _ = state.index.remove_path(path);
        Err("moved".into())
    }
}

#[tauri::command(async)]
fn favorites(state: State<AppState>) -> Res<Vec<String>> {
    Ok(state.config.lock().unwrap().favorites.clone())
}

#[tauri::command(async)]
fn favorite_snapshot(state: State<AppState>) -> Res<settings::FavoriteSnapshot> {
    let config = state.config.lock().unwrap();
    Ok(settings::FavoriteSnapshot {
        paths: config.favorites.clone(),
        groups: config.favorite_groups.clone(),
    })
}

#[tauri::command(async)]
fn file_collections(state: State<AppState>) -> Res<Vec<FileCollection>> {
    Ok(state.config.lock().unwrap().file_collections.clone())
}

#[tauri::command(async)]
fn replace_file_collections_if_unchanged(
    app: AppHandle,
    state: State<AppState>,
    expected: Vec<FileCollection>,
    next: Vec<FileCollection>,
) -> Res<()> {
    let changed = state
        .config
        .lock()
        .unwrap()
        .replace_file_collections_if_unchanged(&state.config_path, &expected, next)?;
    if changed {
        let _ = app.emit("app://file-collections", ());
    }
    Ok(())
}

#[tauri::command(async)]
fn file_list_metadata(
    state: State<AppState>,
    favorites: bool,
) -> Res<Vec<settings::FileListMetadata>> {
    // Only inspect paths from the selected saved list, outside the config lock.
    let paths = {
        let config = state.config.lock().unwrap();
        if favorites {
            config.favorites.clone()
        } else {
            config
                .recent_files
                .iter()
                .map(|file| file.path.clone())
                .collect()
        }
    };
    Ok(settings::file_list_metadata(paths))
}

#[tauri::command(async)]
fn check_favorite_paths(
    state: State<AppState>,
    paths: Vec<String>,
) -> Res<Vec<settings::PathState>> {
    // Only probe saved pins. Release the lock before touching any volume.
    if state.config.lock().unwrap().favorites != paths {
        return Err("favorites_changed".into());
    }
    settings::check_favorite_paths(&paths)
}

#[tauri::command(async)]
fn replace_favorites_if_unchanged(
    app: AppHandle,
    state: State<AppState>,
    expected: Vec<String>,
    paths: Vec<String>,
    group_edit: Option<settings::FavoriteGroupEdit>,
) -> Res<()> {
    let changed = state
        .config
        .lock()
        .unwrap()
        .replace_favorites_if_unchanged(&state.config_path, &expected, paths, group_edit)?;
    if changed {
        let _ = app.emit("app://favorites", ());
    }
    Ok(())
}

#[tauri::command(async)]
fn set_favorite(app: AppHandle, state: State<AppState>, path: String, pinned: bool) -> Res<()> {
    let changed = state
        .config
        .lock()
        .unwrap()
        .set_favorite(&state.config_path, path, pinned)?;
    if changed {
        let _ = app.emit("app://favorites", ());
    }
    Ok(())
}

#[tauri::command(async)]
fn import_favorites(
    app: AppHandle,
    state: State<AppState>,
    paths: Vec<String>,
    only_if_empty: Option<bool>,
) -> Res<settings::FavoritesImport> {
    let counts = state.config.lock().unwrap().import_favorites(
        &state.config_path,
        paths,
        only_if_empty.unwrap_or(false),
    )?;
    if counts.added > 0 {
        let _ = app.emit("app://favorites", ());
    }
    Ok(counts)
}

#[tauri::command(async)]
fn clear_favorites(
    app: AppHandle,
    state: State<AppState>,
    expected_groups: Option<Vec<FavoriteGroup>>,
) -> Res<Vec<String>> {
    let previous = {
        let mut config = state.config.lock().unwrap();
        if expected_groups.is_some_and(|groups| groups != config.favorite_groups) {
            return Err("favorites_changed".into());
        }
        config.clear_favorites(&state.config_path)?
    };
    if !previous.is_empty() {
        let _ = app.emit("app://favorites", ());
    }
    Ok(previous)
}

#[tauri::command(async)]
fn download_recent_csv(app: AppHandle, csv: String) -> Res<String> {
    let downloads = app.path().download_dir().map_err(err)?;
    recent_download::save(&downloads, &csv, RecentFormat::Csv).map_err(err)
}

#[tauri::command(async)]
fn download_recent_json(app: AppHandle, json: String) -> Res<String> {
    let downloads = app.path().download_dir().map_err(err)?;
    recent_download::save(&downloads, &json, RecentFormat::Json).map_err(err)
}

#[tauri::command(async)]
fn download_recent_markdown(app: AppHandle, markdown: String) -> Res<String> {
    let downloads = app.path().download_dir().map_err(err)?;
    recent_download::save(&downloads, &markdown, RecentFormat::Markdown).map_err(err)
}

#[tauri::command(async)]
fn download_recent_text(app: AppHandle, text: String) -> Res<String> {
    let downloads = app.path().download_dir().map_err(err)?;
    recent_download::save(&downloads, &text, RecentFormat::Text).map_err(err)
}

#[tauri::command(async)]
fn download_text_diff(app: AppHandle, text: String) -> Res<String> {
    let downloads = app.path().download_dir().map_err(err)?;
    recent_download::save(&downloads, &text, RecentFormat::TextDiff).map_err(err)
}

#[tauri::command(async)]
fn download_recent_tsv(app: AppHandle, tsv: String) -> Res<String> {
    let downloads = app.path().download_dir().map_err(err)?;
    recent_download::save(&downloads, &tsv, RecentFormat::Tsv).map_err(err)
}

#[tauri::command(async)]
fn recent_files(state: State<AppState>) -> Res<Vec<RecentFile>> {
    let saved = state.config.lock().unwrap().recent_files.clone();
    let missing: Vec<_> = saved
        .iter()
        .filter(|file| file.pinned && settings::recent_path_missing(&file.path))
        .cloned()
        .collect();
    if missing.is_empty() {
        return Ok(saved);
    }
    state
        .config
        .lock()
        .unwrap()
        .clear_missing_recent_pins(&state.config_path, &missing)
}

#[tauri::command(async)]
fn set_recent_file_pinned(
    app: AppHandle,
    state: State<AppState>,
    path: String,
    pinned: bool,
) -> Res<Vec<RecentFile>> {
    if pinned {
        let saved = state
            .config
            .lock()
            .unwrap()
            .recent_files
            .iter()
            .any(|file| file.path == path);
        if saved && settings::recent_path_missing(&path) {
            return Err("moved".into());
        }
    }
    let files =
        state
            .config
            .lock()
            .unwrap()
            .set_recent_file_pinned(&state.config_path, &path, pinned)?;
    let _ = app.emit("app://recent-files", ());
    Ok(files)
}

#[tauri::command(async)]
fn move_recent_file_pin(
    app: AppHandle,
    state: State<AppState>,
    path: String,
    neighbor: String,
    expected_order: u32,
    expected_neighbor_order: u32,
) -> Res<Vec<RecentFile>> {
    let (files, moved) = {
        let mut config = state.config.lock().unwrap();
        let moved = config.move_recent_file_pin(
            &state.config_path,
            &path,
            &neighbor,
            expected_order,
            expected_neighbor_order,
        )?;
        (config.recent_files.clone(), moved)
    };
    if moved {
        let _ = app.emit("app://recent-files", ());
    }
    Ok(files)
}

fn edit_recent_files(
    app: &AppHandle,
    state: &AppState,
    edit: impl FnOnce(&mut Vec<RecentFile>),
) -> Res<()> {
    state
        .config
        .lock()
        .unwrap()
        .edit_recent_files(&state.config_path, edit)?;
    let _ = app.emit("app://recent-files", ());
    Ok(())
}

#[tauri::command(async)]
fn delete_recent_file(app: AppHandle, state: State<AppState>, path: String) -> Res<()> {
    edit_recent_files(&app, &state, |files| files.retain(|file| file.path != path))
}

#[tauri::command(async)]
fn check_recent_paths(
    state: State<AppState>,
    expected: Vec<RecentFile>,
) -> Res<Vec<settings::PathState>> {
    settings::check_recent_paths(&state.config, &expected)
}

#[tauri::command(async)]
fn remove_missing_recent_files(
    app: AppHandle,
    state: State<AppState>,
    expected: Vec<RecentFile>,
    missing: Vec<String>,
) -> Res<usize> {
    let removed = settings::remove_missing_recent_files(
        &state.config,
        &state.config_path,
        &expected,
        &missing,
    )?;
    if removed > 0 {
        let _ = app.emit("app://recent-files", ());
    }
    Ok(removed)
}

#[tauri::command(async)]
fn replace_recent_files_if_unchanged(
    app: AppHandle,
    state: State<AppState>,
    expected: Vec<RecentFile>,
    next: Vec<RecentFile>,
) -> Res<()> {
    let changed = state
        .config
        .lock()
        .unwrap()
        .replace_recent_files_if_unchanged(&state.config_path, &expected, next)?;
    if changed {
        let _ = app.emit("app://recent-files", ());
    }
    Ok(())
}

#[tauri::command(async)]
fn clear_recent_files(app: AppHandle, state: State<AppState>) -> Res<()> {
    edit_recent_files(&app, &state, Vec::clear)
}

// Wait for the macOS launcher off the UI thread. A successful launch and a
// failed config save are different outcomes: never invite a second launch.
#[tauri::command(async)]
fn open_path(app: AppHandle, state: State<AppState>, path: String) -> Res<bool> {
    existing(&state, &path)?;
    if !Command::new("open")
        .arg(&path)
        .status()
        .map_err(err)?
        .success()
    {
        existing(&state, &path)?;
        return Err("open_failed".into());
    }
    if state.index.record_open(&path).is_ok() {
        let _ = app.emit("app://activity", "changed");
    }
    Ok(edit_recent_files(&app, &state, |files| {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        RecentFile::record(files, path, now);
    })
    .is_ok())
}

#[tauri::command]
fn reveal(app: AppHandle, state: State<AppState>, path: String) -> Res<()> {
    existing(&state, &path)?;
    Command::new("open").args(["-R", &path]).spawn().map_err(err)?;
    if state.index.record_open(&path).is_ok() {
        let _ = app.emit("app://activity", "changed");
    }
    Ok(())
}

#[tauri::command]
fn quick_look(state: State<AppState>, path: String) -> Res<()> {
    existing(&state, &path)?;
    Command::new("qlmanage")
        .args(["-p", &path])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(err)?;
    Ok(())
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn toggle_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let visible = w.is_visible().unwrap_or(false);
        let focused = w.is_focused().unwrap_or(false);
        if visible && focused {
            let _ = w.hide();
        } else {
            let _ = w.show();
            let _ = w.unminimize();
            let _ = w.set_focus();
            let _ = w.emit("app://summon", ());
        }
    }
}

// Keep handles in menu order so a language change preserves the tray and its actions.
struct TrayItems([MenuItem<tauri::Wry>; 4]);

fn tray_labels(preference: UiLanguage, system: UiLanguage) -> [&'static str; 4] {
    let language = if preference == UiLanguage::Auto { system } else { preference };
    match language {
        UiLanguage::Simplified => ["快速搜索…", "打开 Lumen", "立即重新扫描", "退出 Lumen"],
        UiLanguage::Traditional => ["快速搜尋…", "開啟 Lumen", "立即重新掃描", "結束 Lumen"],
        UiLanguage::English | UiLanguage::Auto => ["Quick Search…", "Open Lumen", "Rescan Now", "Quit Lumen"],
    }
}

/// The menu bar icon: click to summon, menu for the rest.
fn build_tray(app: &tauri::App) -> tauri::Result<()> {
    let state = app.state::<AppState>();
    let language = state.config.lock().unwrap().language;
    let [quick, show, rescan, quit] = tray_labels(language, state.system_language);
    let quick = MenuItem::with_id(app, "quick", quick, true, None::<&str>)?;
    let show = MenuItem::with_id(app, "show", show, true, None::<&str>)?;
    let rescan = MenuItem::with_id(app, "rescan", rescan, true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", quit, true, Some("CmdOrCtrl+Q"))?;
    let menu = Menu::with_items(app, &[&quick, &show, &rescan, &PredefinedMenuItem::separator(app)?, &quit])?;
    let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png"))?;
    TrayIconBuilder::with_id("lumen")
        .icon(icon)
        .icon_as_template(true)
        .tooltip("Lumen")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id.as_ref() {
            // "Open Lumen" always opens: toggling hid a window already in front.
            "show" => show_main(app),
            "quick" => toggle_quick(app),
            "rescan" => {
                schedule(app, Job::Scan, false, true);
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, ev| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev {
                summon(tray.app_handle());
            }
        })
        .build(app)?;
    app.manage(TrayItems([quick, show, rescan, quit]));
    Ok(())
}

/// First entry of `defaults read -g AppleLanguages`, which prints
/// `(\n    "zh-Hant-TW",\n    "en-US"\n)`.
fn first_preferred_language() -> Option<String> {
    let out = Command::new("defaults").args(["read", "-g", "AppleLanguages"]).output().ok()?;
    first_language(&String::from_utf8_lossy(&out.stdout))
}

fn first_language(list: &str) -> Option<String> {
    list.split(|c: char| c == ',' || c == '\n' || c == '(' || c == ')')
        .map(|s| s.trim().trim_matches('"').trim())
        .find(|s| !s.is_empty())
        .map(str::to_string)
}

fn main() {
    tauri::Builder::default()
        // One Lumen at a time: a second launch (say, a copy still on the
        // DMG next to the one in Applications) shows the running one's window
        // instead of opening the same index from two processes.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        // ~/Library/Logs/app.lumen.desktop/Lumen.log, for when something goes
        // wrong on a Mac we cannot see.
        .plugin(
            tauri_plugin_log::Builder::new()
                .clear_targets()
                .target(tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout))
                .level(log::LevelFilter::Info)
                .max_file_size(2_000_000)
                .target(tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::LogDir { file_name: Some("Lumen".into()) }))
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec!["--hidden"])))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, _shortcut, event| {
                    // Lumen registers exactly one shortcut: the summon key.
                    if event.state() == ShortcutState::Pressed {
                        summon(app);
                    }
                })
                .build(),
        )
        .setup(move |app| {
            let startup_started = std::time::Instant::now();
            let default_hook = std::panic::take_hook();
            std::panic::set_hook(Box::new(move |info| {
                log::error!("panic: {info}");
                default_hook(info);
            }));
            log::info!("Lumen {} starting", app.package_info().version);
            let data = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data)?;
            let config_path = data.join("config.json");
            let config = Config::load(&config_path);
            use_ocr(config.ocr);
            use_semantic(config.semantic);
            pace::set_pause_on_battery(config.pause_on_battery);
            pace::set_paused(config.background_paused);
            // Check the complete SQLite file before the UI and isolate only
            // corruption or an unsupported future schema. Other I/O failures
            // remain visible launch errors and never cause data loss.
            let mut tries = 0;
            let (index, recovery) = loop {
                match Index::open_or_recover(data.join("index.db")) {
                    Ok(v) => break v,
                    Err(e) if tries < 3 => {
                        log::warn!("index not ready ({e:#}); retrying");
                        tries += 1;
                        std::thread::sleep(std::time::Duration::from_secs(2));
                    }
                    Err(e) => {
                        log::error!("cannot open the index: {e:#}");
                        return Err(e.into());
                    }
                }
            };
            log::info!("index ready in {} ms (recovered: {})", startup_started.elapsed().as_millis(), recovery.is_some());
            index.set_content_search(config.content_search);
            // Index::open already read the persisted OCR preference. Avoid a
            // second startup query when it agrees with the config file, while
            // still applying a changed preference before workers can start.
            if index.ocr_enabled() != config.ocr {
                index.set_ocr_enabled(config.ocr)?;
            }
            if !config.semantic {
                // A crash between saving the preference and the cleanup must
                // not leave semantic vectors in the local index while the
                // feature is disabled.
                lumen_core::semantic::clear_vectors(&index)?;
            }
            let index = Arc::new(index);
            let had_index = recovery.is_some() || index.has_completed_scan().unwrap_or(false);

            // Resolve Auto once for both webviews and the menu bar.
            let locale = first_preferred_language()
                .or_else(|| std::env::var("LANG").ok())
                .unwrap_or_default();
            app.manage(AppState {
                index,
                config: Mutex::new(RunningConfig::new(config)),
                system_language: UiLanguage::from_locale(&locale),
                config_path,
                tasks: Mutex::new(Tasks::default()),
                watcher: Mutex::new(None),
                change_queue: ChangeQueue::default(),
                dup_cancel: Mutex::new(None),
                dup_review: Arc::new(Mutex::new(DuplicateReview::default())),
                rename_review: Mutex::new(batch_rename::Review::default()),
                transfers: Mutex::new(file_ops::transfer::Transfers::default()),
                operation_log: Mutex::new(Journal::new(&data)),
                storage_review: Mutex::new(()),
                cold_archive: Mutex::default(),
                organize: Mutex::default(),
                folder_sync: Mutex::default(),
                integrity_store: Mutex::new(()),
                directory_snapshots: Mutex::new(()),
                permission_scan: Mutex::new(()),
                zip_browser: Mutex::new(()),
                archives: Mutex::default(),
                repair_review: Mutex::new(RepairReview::default()),
                large_review: Mutex::new(LargeReview::default()),
                rebuilding: AtomicBool::new(false),
                rebuilt: AtomicBool::new(recovery.is_some()),
                recovery: Mutex::new(recovery),
                integrity_recheck_scheduled: AtomicBool::new(false),
                recent_errors: Mutex::new(VecDeque::new()),
                update_check_generation: AtomicU64::new(0),
            });
            if let Some(recovery) = recovery {
                let kind = match recovery.reason {
                    RecoveryReason::Corrupt => "corrupt",
                    RecoveryReason::VersionMismatch => "version-mismatch",
                };
                remember_error(app.handle(), "index startup recovery", kind);
            }

            // Tell the UI when background reading starts or stops holding
            // (power cable, Low Power Mode, Pause).
            {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    let mut last = pace::hold();
                    loop {
                        std::thread::sleep(std::time::Duration::from_secs(10));
                        let now = pace::hold();
                        if now != last {
                            last = now;
                            let _ = handle.emit("pace://hold", now);
                        }
                    }
                });
            }

            let hotkey = app.state::<AppState>().config.lock().unwrap().hotkey.clone();
            match hotkey.parse::<Shortcut>() {
                Ok(sc) => {
                    if let Err(e) = app.global_shortcut().register(sc) {
                        log::warn!("{hotkey} is taken by another app: {e}");
                    }
                }
                Err(_) => log::warn!("invalid hotkey in config: {hotkey}"),
            }
            let theme = app.state::<AppState>().config.lock().unwrap().theme.clone();
            apply_theme(app.handle(), &theme);
            // Started at login: stay in the menu bar until summoned.
            if std::env::args().any(|a| a == "--hidden") {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.hide();
                }
            }
            if let Err(e) = build_tray(app) {
                log::warn!("menu bar icon unavailable: {e}");
            }

            // Quietly look for a new version a minute after launch; the UI
            // shows a banner, nothing installs without a click.
            if app.state::<AppState>().config.lock().unwrap().auto_update {
                schedule_update_check(app.handle());
            }

            if had_index {
                // Returning user: watch live, and catch up on whatever changed
                // while Lumen was closed with a quiet incremental scan.
                let handle = app.handle().clone();
                schedule(&handle, Job::Scan, false, false);
            }
            log::info!("startup setup ready for first frame in {} ms", startup_started.elapsed().as_millis());
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window keeps Lumen one keystroke away (⌥Space).
            match event {
                WindowEvent::CloseRequested { api, .. } if window.label() == "main" => {
                    api.prevent_close();
                    let _ = window.hide();
                }
                // The quick panel goes away the moment you click elsewhere.
                WindowEvent::Focused(false) if window.label() == "quick" => {
                    let _ = window.hide();
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            snapshot,
            schedule_integrity_recheck,
            search,
            search_folders,
            search_timeline,
            semantic,
            overview,
            recent,
            largest,
            forgotten,
            storage_analysis,
            duplicates,
            result_duplicates,
            rename_regex,
            preview_rename,
            commit_rename,
            preview_transfer,
            organize,
            folder_sync,
            cold_archive,
            scan_index_repair,
            preview_index_maintenance,
            apply_index_maintenance,
            export_index_summary,
            clean_index_entries,
            scan_large_files,
            preview_large_cleanup,
            trash_large_files,
            commit_transfer,
            transfer_log,
            file_integrity,
            file_tags,
            file_relations,
            metadata_board,
            preview_metadata,
            discard_metadata,
            commit_metadata,
            undo_metadata,
            tag_rules,
            directory_snapshot,
            permission_audit,
            index_subscriptions,
            browse_zip,
            archive_batch,
            cancel_duplicates,
            index_health,
            index_queue,
            set_queue_paused,
            start_scan,
            retry_indexing,
            cancel_scan,
            set_roots,
            set_excluded,
            scope_presets,
            edit_scope_preset,
            preview_scope_preset,
            apply_scope_preset,
            preview_index_exclusions,
            apply_index_exclusions,
            set_excluded_names,
            set_paused,
            suggestions,
            recently_opened,
            file_activity,
            record_search_result,
            clear_file_activity,
            rebuild_index,
            set_options,
            set_hotkey,
            trash_duplicates,
            open_fda_settings,
            reveal_app,
            show_log,
            full_disk_access,
            relaunch,
            export_diagnostics,
            quick_resize,
            collections,
            collection_summaries,
            collection_search,
            collection_history,
            collection_action,
            save_collection_action,
            preview_collection_action,
            collection,
            saved_searches,
            save_saved_search,
            import_saved_searches,
            saved_search_folders,
            repair_saved_search,
            record_saved_search_use,
            duplicate_saved_search,
            set_saved_search_pinned,
            set_saved_search_pins,
            move_saved_search_pin,
            delete_saved_search,
            delete_saved_searches,
            search_history,
            quick_actions,
            save_search_history,
            update_search_history,
            delete_search_history,
            clear_search_history,
            user_collections,
            save_user_collection,
            delete_user_collection,
            timeline,
            month,
            save_share_card,
            check_update,
            install_update,
            quick_hide,
            show_in_main,
            take_link,
            favorites,
            favorite_snapshot,
            workspace_snapshot,
            import_workspace,
            download_workspace,
            file_collections,
            replace_file_collections_if_unchanged,
            file_list_metadata,
            check_favorite_paths,
            replace_favorites_if_unchanged,
            set_favorite,
            import_favorites,
            clear_favorites,
            download_recent_csv,
            download_recent_json,
            download_recent_markdown,
            download_recent_text,
            download_text_diff,
            download_recent_tsv,
            recent_files,
            set_recent_file_pinned,
            move_recent_file_pin,
            delete_recent_file,
            check_recent_paths,
            remove_missing_recent_files,
            replace_recent_files_if_unchanged,
            clear_recent_files,
            open_path,
            reveal,
            quick_look
        ])
        .build(tauri::generate_context!())
        .expect("error while building Lumen")
        .run(|_app, _event| {
            // Clicking the Dock icon brings the hidden window back.
            #[cfg(target_os = "macos")]
            // Clicking the Dock icon (or opening Lumen again from Finder)
            // always brings the window up. It used to toggle, and since the
            // click focuses the app first, a window already open was hidden.
            if let tauri::RunEvent::Reopen { .. } = _event {
                show_main(_app);
            }
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = &_event {
                for u in urls {
                    open_link(_app, u);
                }
            }
        });
}
