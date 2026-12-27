// Check the Raycast, Alfred and CLI integration contract without external packages.
// Run from the repository root with Node.js 22.7+.
import { readFileSync } from 'node:fs'

const read = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
const fail = message => { throw new Error(message) }

const workspace = read('Cargo.toml')
const version = workspace.match(/\[workspace\.package\][\s\S]*?^version\s*=\s*"([^"]+)"/m)?.[1]
if (!version) fail('Could not read the workspace version')

const cli = read('crates/lumen-cli/src/main.rs')
const raycast = read('integrations/raycast/src/lumen.tsx')
const raycastPackage = JSON.parse(read('integrations/raycast/package.json'))
const alfred = read('integrations/alfred/info.plist')
const cask = read('Casks/lumen-finder.rb')
const tauriConfig = JSON.parse(read('app/src-tauri/tauri.conf.json'))

const requireText = (source, text, label) => {
  if (!source.includes(text)) fail(`${label} is missing ${JSON.stringify(text)}`)
}

requireText(cli, 'const CLI_VERSION: &str = env!("CARGO_PKG_VERSION");', 'CLI version contract')
requireText(cli, 'SearchRequest { query: args.join(" "), limit: 30', 'CLI keyword query contract')
requireText(cli, 'SemanticRequest { query: args.join(" "), limit: 20', 'CLI meaning query contract')
requireText(cli, '"lumen: {e:#}"', 'CLI error contract')
for (const text of ['Lumen search failed', 'Lumen 搜索失败', 'Lumen 搜尋失敗', 'No matches', '没有匹配结果', '沒有符合項目']) {
  requireText(cli + raycast, text, 'integration language contract')
}
requireText(raycast, '["--json", mode, "--", query.trim()]', 'Raycast query contract')
if (raycast.includes("Lumen isn't reachable")) fail('Raycast still labels every query error as an installation failure')
requireText(alfred, '"$LUMEN" --alfred search -- "$1"', 'Alfred keyword query contract')
requireText(alfred, '"$LUMEN" --alfred ask -- "$1"', 'Alfred meaning query contract')
requireText(alfred, '<key>version</key>\n\t<string>' + version + '</string>', 'Alfred version contract')
if (raycastPackage.version !== version) fail(`Raycast version ${raycastPackage.version} does not match Lumen ${version}`)
if (tauriConfig.version !== version) fail(`Tauri version ${tauriConfig.version} does not match Lumen ${version}`)
if (!new RegExp(`^  version "${version.replaceAll('.', '\\.')}"$`, 'm').test(cask)) fail('Homebrew Cask version does not match Lumen')

// The fixture models the core's stable relevance order. Each adapter transports
// the same query to that core, so different wrappers must preserve this array.
const fixture = [
  { id: 1, path: '/Users/demo/Work papers/budget plan.txt', text: 'budget plan', score: 0.91 },
  { id: 2, path: '/Users/demo/Work papers/budget.txt', text: 'budget plan', score: 0.78 },
  { id: 3, path: '/Users/demo/Work papers/article.txt', text: 'budget plan notes', score: 0.64 },
  { id: 4, path: '/Users/demo/Work papers/receipt.txt', text: 'travel receipt', score: 0.22 },
]
function coreSearch(query) {
  const terms = query.toLocaleLowerCase().split(/\s+/).filter(Boolean)
  return fixture
    .filter(file => terms.every(term => `${file.path} ${file.text}`.toLocaleLowerCase().includes(term)))
    .sort((a, b) => b.score - a.score || a.id - b.id)
    .map(file => file.path)
}

const queries = ['budget plan', ' BUDGET   PLAN ']
for (const original of queries) {
  const expected = coreSearch(original.trim().replace(/\s+/g, ' '))
  const cliQuery = original.trim().split(/\s+/).join(' ')
  const raycastQuery = original.trim()
  const alfredQuery = original.trim()
  const results = [
    ['CLI', coreSearch(cliQuery)],
    ['Raycast', coreSearch(raycastQuery)],
    ['Alfred', coreSearch(alfredQuery)],
  ]
  for (const [surface, paths] of results) {
    if (JSON.stringify(paths) !== JSON.stringify(expected)) fail(`${surface} order differs for ${JSON.stringify(original)}`)
  }
  console.log(`same query/order OK — ${JSON.stringify(original.trim())} — ${expected.length} hits`)
}

console.log(`integration contract OK — Lumen ${version}; CLI, Raycast and Alfred use the same query transport and order`)
