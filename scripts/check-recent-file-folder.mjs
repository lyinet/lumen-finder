// Offline Recent & Frequent dialog. All history, metadata, storage and clipboard writes are synthetic.
import assert from 'node:assert/strict'
import { mock } from 'node:test'
import { megabyte } from '../app/ui/file-collections.js'
import { recentFileFolder } from '../app/ui/recent-files.js'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'

assert.equal(LANG, 'en')
const team = '/virtual/Team', child = team + '/Archive', lower = '/virtual/team', other = '/other/Team'
const now = new Date(2027, 0, 31, 12)
const ago = (days, minute = 0) => new Date(2027, 0, 31 - days, 11, minute).getTime()
// Each extra file in Team fails just one of the stacked filters below.
const samples = [
  [team + '/zReport.pdf', 2, 0, 2],
  [team + '/mReport.PDF', 4, 0, 4],
  [team + '/aReport.pdf', 3, 1, 6],
  [team + '/other.pdf', 2, 1, 2],
  [team + '/Report.md', 2, 1, 2],
  [team + '/tinyReport.pdf', 2, 1, 0.5],
  [team + '/oldReport.pdf', 2, 40, 2],
  [team + '/onceReport.pdf', 1, 1, 2],
  [team + '/unchangedReport.pdf', 2, 1, 2, 40],
  [child + '/bReport.pdf', 2, 1, 2],
  [lower + '/cReport.pdf', 2, 1, 2],
  [other + '/dReport.jpg', 2, 1, 2],
  ['/root.txt', 2, 1, 2],
]
const rows = samples.map(([path, openCount, days], i) => ({ path, openCount, lastOpened: ago(days, 59 - i) }))
const metadata = samples.map(([path, , , size, days = 0]) => ({ path, size: size * megabyte, mtime: ago(days) / 1000 }))
const writes = [], clipboard = []
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = { getItem: () => null, setItem: key => writes.push(key) }
Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async text => clipboard.push(text) } } })
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { ui } = fixture
let history
api.recentFiles = async () => history
api.fileListMetadata = async () => metadata
api.checkRecentPaths = async files => files.map(() => 'present')

const click = button => button.onclick({ stopPropagation() {} })
const choose = (field, value) => { field.value = value; field.onchange() }
const options = field => Object.fromEntries(Array.from(
  field.innerHTML.matchAll(/<option value="([^"]*)"[^>]*>[^<]* · (\d+|…)<\/option>/g),
  ([, value, n]) => [value, n === '…' ? n : Number(n)],
))

async function exercise(locale, label, allLabel) {
  setLanguage(locale)
  history = rows
  click(ui.searchHistoryView().querySelector('.recent-files-trigger'))
  await new Promise(resolve => setImmediate(resolve))
  mock.timers.tick(0)
  const { modal } = fixture
  const get = id => modal.querySelector('#' + id)
  const list = modal.querySelector('.recent-files-list'), input = get('file-list-filter')
  const folder = get('recent-files-folder'), reset = get('recent-files-reset'), save = get('file-rule-save')
  const scope = get('recent-files-scope'), ext = get('recent-files-extension'), size = get('file-list-size')
  const time = get('recent-files-time'), opens = get('recent-files-open-count'), modified = get('file-list-modified')
  const [recent, frequent, name, bySize] = modal.querySelectorAll('[data-order]')
  const copies = ['json', 'markdown', 'tsv'].map(format => get('recent-files-copy-' + format))
  const search = value => { input.value = value; input.oninput() }
  const escape = () => modal.handlers.keydown({ key: 'Escape', preventDefault() {}, stopPropagation() {} })
  const visible = () => Array.from(list.innerHTML.matchAll(/<code>([^<]+)<\/code>/g), match => match[1])
  const expectRows = indices => assert.deepEqual(visible(), indices.map(i => rows[i].path))
  function checkCounts(counts) {
    assert.deepEqual(options(folder), counts)
    for (const [value, n] of Object.entries(counts)) {
      choose(folder, value)
      assert.equal(visible().length, n, value)
      assert.equal(get('file-list-count').textContent, T.file_list_count(String(n), String(history.length)))
      assert.deepEqual(options(folder), counts, 'switching folders must preserve peer counts')
    }
  }
  async function checkEmpty(message) {
    assert.equal(list.innerHTML, '<div class="saved-empty">' + message + '</div>')
    const before = clipboard.length
    for (const button of copies) {
      assert.ok(button.disabled)
      await click(button)
    }
    assert.equal(clipboard.length, before)
  }

  assert.ok(modal.html.includes('id="recent-files-folder" class="tagin" aria-label="' + label + '"'))
  assert.ok(folder.innerHTML.includes(allLabel + ' · 13'))
  assert.ok(T.recent_files_extension_hint.includes(allLabel))
  assert.equal(folder.value, 'all')
  assert.ok(reset.hidden && !save.disabled)
  const tabs = modal.querySelectorAll('input:not(:disabled), select:not(:disabled)')
  assert.equal(tabs[tabs.indexOf(opens) + 1], folder)
  checkCounts({ all: 13, [team]: 9, [child]: 1, [lower]: 1, [other]: 1, '/': 1 })
  expectRows([12])
  choose(folder, team)
  assert.ok(!reset.hidden && save.disabled && !get('recent-files-extension-note').hidden)
  assert.ok(get('recent-files-clear').hidden && get('recent-files-cleanup').hidden)
  list.scrollTop = 80
  choose(folder, team)
  assert.equal(list.scrollTop, 80)
  choose(scope, 'folder')
  search('TEAM/')
  assert.deepEqual(options(folder), { all: 12, [team]: 9, [child]: 1, [lower]: 1, [other]: 1, '/': 0 })
  escape()
  assert.equal(folder.value, team)
  assert.equal(input.value, '')
  escape()
  assert.equal(folder.value, 'all')
  assert.ok(reset.hidden && !save.disabled)

  choose(scope, 'name')
  search('REPORT')
  choose(ext, '.pdf')
  choose(size, 'one_to_10mb')
  choose(modified, 'today')
  choose(time, 'last_7_days')
  choose(opens, 'two_to_four')
  checkCounts({ all: 5, [team]: 3, [child]: 1, [lower]: 1, [other]: 0, '/': 0 })
  await checkEmpty(T.recent_files_folder_empty)
  choose(folder, team)
  expectRows([0, 1, 2])
  for (const [field, alternative] of [[ext, '.md'], [size, 'under_1mb'], [modified, 'earlier'], [time, 'older'], [opens, 'once']]) {
    assert.equal(options(field).all, 4)
    assert.equal(options(field)[alternative], 1)
  }
  assert.equal(options(get('file-list-collection')).document, 3)
  click(frequent)
  expectRows([1, 2, 0])
  click(name)
  expectRows([2, 1, 0])
  click(get('recent-files-group-date'))
  expectRows([1, 0, 2])
  assert.equal((list.innerHTML.match(/class="recent-file-group"/g) ?? []).length, 2)
  click(bySize)
  expectRows([1, 0, 2])
  const expected = visible()
  for (const button of copies) await click(button)
  assert.deepEqual(JSON.parse(clipboard.at(-3)).map(file => file.path), expected)
  assert.deepEqual(clipboard.at(-2).split('\n').map(line => line.split(' — ')[1].replaceAll('\\.', '.')), expected)
  assert.deepEqual(clipboard.at(-1).trimEnd().split('\n').slice(1).map(line => line.split('\t')[1]), expected)
  click(recent)

  // During a metadata refresh, skip false zeroes and reject older replies.
  const batch = Promise.withResolvers()
  api.fileListMetadata = () => batch.promise
  const loading = ui.fileListDialog.refreshMetadata(true)
  assert.equal(options(folder)[team], '…')
  assert.equal(options(folder)[other], 0)
  assert.ok(copies.every(button => button.disabled))
  choose(folder, child)
  api.fileListMetadata = async () => metadata
  await ui.fileListDialog.refreshMetadata()
  batch.resolve([])
  await loading
  expectRows([9])
  choose(folder, 'all')
  assert.equal(visible().length, 5)
  choose(folder, team)
  search('absent')
  await checkEmpty(T.recent_files_folder_empty)
  assert.equal(folder.value, team)
  click(reset)
  assert.equal(visible().length, 13)
  assert.ok([folder, scope, ext, size, modified, time, opens].every(field => field.value === 'all'))
  assert.equal(document.activeElement, input)

  // A new history supplies all its own options. Keep original Unicode, spaces and escaped attributes.
  choose(folder, team)
  const long = '/synthetic/' + '📂'.repeat(54)
  const sameEnds = ['east', 'west'].map(name => '/virtual/Archive/' + name + '/shared'.repeat(6))
  const parents = [long + '/one', long + '/two', '/Café', '/Cafe\u0301', '/Café ', '/A<&"\rB', ...sameEnds]
  history = parents.map((path, i) => ({ ...rows[0], path: path + '/entry' + i }))
  await ui.fileListDialog.recentChanged()
  assert.equal(folder.value, 'all')
  assert.ok(!folder.innerHTML.includes(team))
  assert.equal((folder.innerHTML.match(/<option /g) ?? []).length, parents.length + 1)
  assert.ok(folder.innerHTML.includes('value="/A&lt;&amp;&quot;&#13;B"'))
  assert.ok(folder.innerHTML.includes('…') && !folder.innerHTML.includes('>' + long))
  for (const path of sameEnds) assert.ok(folder.innerHTML.includes('>' + path + ' · 1</option>'))
  for (const [i, parent] of parents.entries()) {
    assert.equal(recentFileFolder(history[i].path), parent)
    choose(folder, parent)
    assert.equal(folder.title, parent)
    await click(copies[0])
    assert.deepEqual(JSON.parse(clipboard.at(-1)).map(file => file.path), [history[i].path])
  }

  history = []
  await ui.fileListDialog.recentChanged()
  assert.deepEqual(options(folder), { all: 0 })
  assert.equal(folder.value, 'all')
  assert.notEqual(T.recent_files_folder_empty, T.recent_files_empty)
  await checkEmpty(T.recent_files_empty)
  search('report')
  await checkEmpty(T.recent_files_empty)
  click(reset)
  assert.ok(reset.hidden && !save.disabled)
  history = [rows[0]]
  await ui.fileListDialog.recentChanged()
  expectRows([0])
  assert.deepEqual(options(folder), { all: 1, [team]: 1 })
  assert.deepEqual(writes, [])
}

for (const args of [['en', 'Containing folder', 'All folders'], ['zh', '所在文件夹', '全部文件夹'], ['zh-TW', '所在資料夾', '全部資料夾']]) {
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: now.getTime() })
  try { await exercise(...args) }
  finally { ui.fileListDialog?.close(); mock.timers.reset() }
}
console.log('Recent folder filter OK — exact parents, cross-counts, sorting, grouped copies, refresh, empty states, reset, no writes and 3 locales')
