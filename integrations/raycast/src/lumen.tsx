import { Action, ActionPanel, Icon, List, getPreferenceValues } from "@raycast/api";
import { useExec } from "@raycast/utils";
import { homedir } from "os";
import { useState } from "react";

/** One file as `lumen --json search|ask` prints it. */
interface Hit {
  path: string;
  name: string;
  parent: string;
  kind: string;
  size: number;
  mtime: number;
  offline: boolean;
  cloud?: boolean;
  provider?: { id: string; name: string };
  snippet?: string;
  score?: number;
}

const KIND_ICON: Record<string, Icon> = {
  document: Icon.Document,
  pdf: Icon.Document,
  spreadsheet: Icon.BarChart,
  presentation: Icon.AppWindowGrid3x3,
  image: Icon.Image,
  video: Icon.Video,
  audio: Icon.Music,
  archive: Icon.Box,
  code: Icon.Code,
  ebook: Icon.Book,
  design: Icon.Brush,
};

const EMPTY_TEXT = (() => {
  const locale = Intl.DateTimeFormat().resolvedOptions().locale.toLowerCase();
  if (locale.startsWith("zh-tw") || locale.startsWith("zh-hant")) {
    return { failed: "Lumen 搜尋失敗", noMatches: "沒有符合項目", hint: "請減少詞語，或使用「la」按意義搜尋。" };
  }
  if (locale.startsWith("zh")) {
    return { failed: "Lumen 搜索失败", noMatches: "没有匹配结果", hint: "请减少关键词，或使用“la”按意思搜索。" };
  }
  return { failed: "Lumen search failed", noMatches: "No matches", hint: 'Try fewer words, or search by meaning with “la”.' };
})();

function human(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return i === 0 ? `${bytes} B` : `${v.toFixed(1)} ${units[i]}`;
}

/** "/Users/a/Documents" → "~/Documents"; only a whole leading home folder ("/Users/ab" stays). */
function tilde(p: string): string {
  const home = homedir().replace(/\/+$/, "");
  if (!home) return p;
  return p === home || p.startsWith(home + "/") ? "~" + p.slice(home.length) : p;
}

/** The search list shared by both commands; `mode` picks the CLI subcommand. */
export function LumenSearch({ mode }: { mode: "search" | "ask" }) {
  const { lumenPath } = getPreferenceValues<{ lumenPath?: string }>();
  const bin = lumenPath?.trim() || "/Applications/Lumen.app/Contents/MacOS/lumen";
  const [query, setQuery] = useState("");
  const { data, isLoading, error } = useExec(bin, ["--json", mode, "--", query.trim()], {
    execute: query.trim().length > 0,
    keepPreviousData: false,
    parseOutput: ({ stdout }) => (stdout.trim() ? (JSON.parse(stdout).hits as Hit[]) : []),
  });

  const placeholder = mode === "ask" ? "Describe the file: 北海道的雪景视频, the lease I signed…" : "Name, pinyin (nzzj), folder or words inside…";
  return (
    <List filtering={false} isLoading={isLoading} onSearchTextChange={setQuery} searchBarPlaceholder={placeholder} throttle>
      {error ? (
        <List.EmptyView
          icon={Icon.ExclamationMark}
          title={EMPTY_TEXT.failed}
          description={error.message}
        />
      ) : (
        <List.EmptyView
          icon={Icon.MagnifyingGlass}
          title={query ? EMPTY_TEXT.noMatches : "Type to search your Mac"}
          description={query ? EMPTY_TEXT.hint : undefined}
        />
      )}
      {(query.trim() ? (data ?? []) : []).map((h) => (
        <List.Item
          key={h.path}
          icon={{ fileIcon: h.path }}
          title={h.name}
          subtitle={h.snippet ?? tilde(h.parent)}
          accessories={[
            ...(h.cloud
              ? [{ icon: Icon.Cloud, tooltip: `In ${h.provider?.name ?? "iCloud"}, not downloaded` }]
              : h.provider
                ? [{ text: h.provider.name, tooltip: `Synced by ${h.provider.name}` }]
                : []),
            ...(h.offline ? [{ icon: Icon.HardDrive, tooltip: "On a drive that is not connected" }] : []),
            ...(h.score !== undefined ? [{ text: `${Math.round(h.score * 100)}%` }] : []),
            { text: human(h.size), icon: KIND_ICON[h.kind] },
            { date: new Date(h.mtime * 1000) },
          ]}
          actions={
            <ActionPanel>
              <Action.Open title="Open" target={h.path} />
              <Action.ShowInFinder path={h.path} />
              <Action.ToggleQuickLook shortcut={{ modifiers: ["cmd"], key: "y" }} />
              <Action.CopyToClipboard title="Copy Path" content={h.path} shortcut={{ modifiers: ["cmd"], key: "c" }} />
              <Action.OpenWith path={h.path} shortcut={{ modifiers: ["cmd"], key: "o" }} />
            </ActionPanel>
          }
          quickLook={{ path: h.path, name: h.name }}
        />
      ))}
    </List>
  );
}
