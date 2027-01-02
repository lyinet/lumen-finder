// Offline regression for the actual dialog. All paths, metadata and clipboard writes are synthetic.
import assert from 'node:assert/strict'
import { mock } from 'node:test'
import { megabyte } from '../app/ui/file-collections.js'
import { recentNameInitial, normalizeRecentFiles } from '../app/ui/recent-files.js'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'

assert.equal(LANG, 'en')
const groups = { a_f: 'ABCDEF', g_l: 'GHIJKL', m_r: 'MNOPQR', s_z: 'STUVWXYZ', digit: '0123456789' }
for (const [group, chars] of Object.entries(groups)) {
  for (const first of new Set(chars + chars.toLowerCase())) assert.equal(recentNameInitial('/9/中/' + first + '.txt'), group)
}
for (const first of '中📷 .#@[９١éßſıK\u0301') {
  assert.equal(recentNameInitial('/A/' + first + 'A.txt'), 'other', first)
}
assert.equal(recentNameInitial('/A/E\u0301.txt'), 'a_f')
const now = new Date(2027, 0, 31, 12).getTime()
const invalid = ['', '/', '/A/', null, undefined].map(path => ({ path, openCount: 1, lastOpened: now }))
assert.deepEqual(normalizeRecentFiles(invalid), [])
assert.equal(recentNameInitial(''), 'other')
assert.equal(recentNameInitial('/A/'), 'other')

const work = '/virtual/Tag', archive = '/virtual/Archive'
// The first nine pass all eleven filters. Each later row isolates a condition.
// A second folder establishes repeated names even when the copies are hidden.
const samples = [
  ['a_f', 'Foxtag.pdf', { opens: 4, size: 4 }], ['a_f', 'appletag.pdf'],
  ['a_f', 'Batag.pdf', { opens: 3, size: 6, days: 1 }],
  ['g_l', 'Gtag1.pdf'], ['m_r', 'mtag1.pdf'], ['s_z', 'Ztag1.pdf'],
  ['digit', '0tag1.pdf'], ['other', '文tag1.pdf'], ['other', '.tag1.pdf'],
  ['a_f', 'aelse.pdf'], ['a_f', 'Atag22.md'], ['a_f', 'Atag3.jpg'],
  ['a_f', 'Atag4.pdf', { size: 0.5 }], ['a_f', 'Atag5.pdf', { modified: 40 }],
  ['a_f', 'Atag6.pdf', { days: 40 }], ['a_f', 'Atag7.pdf', { opens: 1 }],
  ['a_f', 'Atag8.pdf', { dir: archive }], ['a_f', 'Atag9.pdf', { state: 'missing' }],
  ['a_f', 'Atag0.pdf', { unique: true }], ['a_f', 'Atag.pdf'],
  ['digit', '9tag2.pdf', { noMetadata: true }],
]
for (const [group, name, options] of [...samples]) {
  if (!options?.unique) samples.push([group, name.toLowerCase(), { dir: '/virtual/Backup', state: 'unknown' }])
}
const rows = samples.map(([, name, { dir = work, opens = 2, days = 0 } = {}], i) =>
  Object.freeze({ path: dir + '/' + name, openCount: opens, lastOpened: now - days * 86400000 - i * 1000 }))
const metadata = samples.flatMap(([, , { size = 2, modified = 0, noMetadata } = {}], i) =>
  noMetadata ? [] : [{ path: rows[i].path, size: size * megabyte, mtime: now / 1000 - modified * 86400 }])
const states = new Map(samples.map(([, , { state = 'present' } = {}], i) => [rows[i].path, state]))
const clipboard = [], writes = []
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = { getItem: () => null, setItem: key => writes.push(key) }
Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async text => clipboard.push(text) } } })
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { ui } = fixture
const click = button => button.onclick({ stopPropagation() {} })
const choose = (field, value) => { field.value = value; field.onchange() }
const counts = field => Object.fromEntries(Array.from(
  field.innerHTML.matchAll(/<option value="([^"]*)"[^>]*>.*? · (\d+|…|—)<\/option>/g),
  ([, value, total]) => [value, Number.isNaN(Number(total)) ? total : Number(total)],
))
const paths = indices => indices.map(i => rows[i].path)
const keys = ['all', ...Object.keys(groups), 'other']
let switches = 0

async function exercise(locale, label, all, digit, other) {
  setLanguage(locale)
  let current = [...rows, ...invalid], reads = 0, batches = 0, probes = 0
  api.recentFiles = async () => { reads++; return current }
  api.fileListMetadata = async () => { batches++; return metadata }
  api.checkRecentPaths = async files => { probes++; return files.map(({ path }) => states.get(path) ?? 'present') }
  const open = () => click(ui.searchHistoryView().querySelector('.recent-files-trigger'))
  open()
  const { modal } = fixture
  const get = id => modal.querySelector('#' + id)
  const initial = get('recent-files-name-initial'), length = get('recent-files-name-length')
  const frequency = get('recent-files-name-frequency'), reset = get('recent-files-reset')
  const scope = get('recent-files-scope'), input = get('file-list-filter')
  const kind = get('file-list-collection'), modified = get('file-list-modified'), size = get('file-list-size')
  const folder = get('recent-files-folder'), status = get('recent-files-availability')
  const time = get('recent-files-time'), opens = get('recent-files-open-count'), ext = get('recent-files-extension')
  const [recent, frequent, name, bySize] = modal.querySelectorAll('[data-order]')
  const list = modal.querySelector('.recent-files-list')
  const visible = () => fixture.visibleFilePaths(list)
  const search = value => { input.value = value; input.oninput() }
  const escape = () => modal.handlers.keydown({ key: 'Escape', preventDefault() {}, stopPropagation() {} })
  const copies = ['json', 'tsv', 'markdown'].map(format => get('recent-files-copy-' + format))
  const copied = [T.recent_files_json_copied, T.recent_files_tsv_copied, T.file_list_copied]
  const copyStatus = get('recent-files-copy-status')

  function checkOptions(indices) {
    const saved = initial.value
    const sorted = [...indices].sort((a, b) => rows[b].lastOpened - rows[a].lastOpened)
    const expected = key => sorted.filter(i => key === 'all' || samples[i][0] === key)
    const totals = Object.fromEntries(keys.map(key => [key, expected(key).length]))
    for (const key of keys) {
      choose(initial, key)
      assert.equal(initial.value, key)
      assert.deepEqual(counts(initial), totals, key)
      assert.deepEqual(visible(), paths(expected(key)), key)
      assert.equal(get('file-list-count').textContent, T.file_list_count(String(totals[key]), String(rows.length)))
      for (const button of copies) assert.equal(button.disabled, totals[key] === 0)
      if (!totals[key]) {
        assert.equal(copyStatus.textContent, T.recent_files_copy_no_matches)
        const label = T.recent_files_name_initial_options[key]
        if (key !== 'all') assert.ok(list.innerHTML.includes(T.recent_files_name_initial_empty(label)))
      }
      switches++
    }
    choose(initial, saved)
  }
  async function checkCopies(expected, { markdown, tsvFields } = {}) {
    assert.deepEqual(visible(), expected)
    // Snapshot the original spelling before clicking. Only the extension is normalized.
    const records = expected.map(path => {
      const { openCount, lastOpened } = current.find(row => row.path === path)
      const name = path.split('/').at(-1)
      const dot = name.lastIndexOf('.')
      const extension = dot > 0 && dot < name.length - 1 ? name.slice(dot).normalize('NFC').toLowerCase() : ''
      return { name, path, extension, openCount, utc: new Date(lastOpened).toISOString() }
    })
    const before = clipboard.length
    for (const [i, button] of copies.entries()) {
      assert.equal(button.disabled, !expected.length)
      await click(button)
      assert.equal(clipboard.length, before + (expected.length ? i + 1 : 0))
      if (expected.length) assert.equal(copyStatus.textContent, copied[i](expected.length))
    }
    if (!expected.length) return
    const [json, tsv, md] = clipboard.slice(before)
    assert.ok(json.endsWith('\n'))
    assert.deepEqual(JSON.parse(json), records.map(({ name, path, extension, utc }) =>
      ({ name, path, extension, lastUsed: utc })))
    // Compare the actual spreadsheet cells. JSON decoding would hide a literal
    // "\u0301" in place of a combining accent in an otherwise unchanged name.
    assert.doesNotMatch(tsv, /[\r\u0085\u2028\u2029]/u)
    const [header, ...lines] = tsv.split('\n')
    assert.equal(header, 'name\tpath\topenCount\tlastOpenedUtc')
    assert.equal(lines.pop(), '')
    assert.deepEqual(lines.map(line => line.split('\t')), records.map(({ name, path, openCount, utc }, i) =>
      [...(tsvFields?.[i] ?? [name, path]), String(openCount), utc]))
    assert.deepEqual(md.split('\n'), markdown ?? records.map(({ name, path }) =>
      ('- ' + name + ' — ' + path).replaceAll('.', '\\.')))
  }

  assert.ok(modal.html.includes('id="recent-files-name-initial" class="tagin" aria-label="' + label + '"'))
  assert.ok(modal.html.includes('aria-describedby="recent-files-initial-note recent-files-extension-note"'))
  assert.ok(modal.html.includes(T.recent_files_name_initial_hint) && T.recent_files_extension_hint.includes(all))
  assert.equal(counts(initial).all, '…')
  await new Promise(resolve => setImmediate(resolve))
  const tabs = modal.querySelectorAll('input:not(:disabled), select:not(:disabled)')
  assert.equal(tabs[tabs.indexOf(length) + 1], initial)
  assert.deepEqual(Array.from(initial.innerHTML.matchAll(/<option [^>]+>([^<]+) · /g), m => m[1]),
    [all, 'A–F', 'G–L', 'M–R', 'S–Z', digit, other])
  assert.equal(initial.value, 'all')
  checkOptions(rows.keys())
  choose(initial, 'a_f')
  assert.ok(!reset.hidden && get('file-rule-save').disabled && !get('recent-files-extension-note').hidden)
  assert.ok(get('recent-files-clear').hidden && get('recent-files-cleanup').hidden)
  choose(initial, 'all')
  assert.ok(reset.hidden && !get('file-rule-save').disabled && get('recent-files-extension-note').hidden)
  choose(initial, 'a_f')
  search('tag')
  choose(scope, 'name')
  choose(kind, 'document')
  choose(ext, '.pdf')
  choose(size, 'one_to_10mb')
  choose(modified, 'today')
  choose(time, 'last_7_days')
  choose(opens, 'two_to_four')
  choose(folder, work)
  choose(status, 'present')
  choose(frequency, 'repeated')
  choose(length, 'medium')
  const joint = [0, 1, 3, 4, 5, 6, 7, 8, 2] // Batag.pdf was opened yesterday.
  checkOptions(joint)
  for (const key of keys) {
    choose(initial, key)
    await checkCopies(paths(joint.filter(i => key === 'all' || samples[i][0] === key)))
  }
  choose(initial, 'a_f')
  choose(scope, 'folder')
  checkOptions([...joint, 9])
  choose(scope, 'name')
  for (const [field, alternative, i] of [
    [ext, '.md', 10], [size, 'under_1mb', 12], [modified, 'earlier', 13], [time, 'older', 14],
    [opens, 'once', 15], [folder, archive, 16], [status, 'missing', 17], [frequency, 'unique', 18], [length, 'short', 19],
  ]) {
    const selected = field.value
    assert.equal(counts(field).all, 4, alternative)
    assert.equal(counts(field)[alternative], 1, alternative)
    choose(field, alternative)
    checkOptions([i])
    choose(field, selected)
  }
  choose(ext, 'all')
  assert.equal(counts(kind).image, 1)
  assert.equal(counts(kind).all, 5)
  choose(kind, 'image')
  checkOptions([11])
  choose(kind, 'document')
  choose(ext, '.pdf')
  choose(size, 'all')
  checkOptions([...joint, 12])
  choose(modified, 'all')
  checkOptions([...joint, 12, 13, 20])
  choose(size, 'one_to_10mb')
  checkOptions([...joint, 13])
  choose(modified, 'today')
  assert.deepEqual([reads, batches, probes], [1, 1, 1])

  click(frequent)
  await checkCopies(paths([0, 2, 1]))
  click(name)
  await checkCopies(paths([1, 2, 0]))
  click(bySize)
  await checkCopies(paths([2, 0, 1]))
  click(get('recent-files-group-date'))
  for (const [order, indices] of [[bySize, [0, 1, 2]], [name, [1, 0, 2]]]) {
    click(order)
    choose(initial, 'digit')
    await checkCopies(paths([6]))
    choose(initial, 'a_f')
    assert.equal(get('recent-files-group-date').getAttribute('aria-pressed'), 'true')
    assert.equal(list.innerHTML.match(/class="recent-file-group"/g).length, 2)
    await checkCopies(paths(indices))
  }
  click(recent)
  choose(status, 'missing')
  choose(initial, 'digit')
  assert.ok(list.innerHTML.includes(T.recent_files_name_initial_empty(digit)))
  await checkCopies([])
  choose(initial, 'all')
  assert.equal(input.value, 'tag')
  await checkCopies(paths([17]))
  choose(initial, 'digit')
  escape()
  assert.equal(input.value, '')
  assert.equal(initial.value, 'digit')
  escape()
  assert.ok(reset.hidden && !get('file-rule-save').disabled)
  assert.equal(initial.value, 'all')
  checkOptions(rows.keys())

  // While sizes load, a category without candidates is already known to be empty.
  choose(kind, 'image')
  choose(initial, 'digit')
  choose(size, 'one_to_10mb')
  const batch = Promise.withResolvers()
  const readMetadata = api.fileListMetadata
  api.fileListMetadata = () => batch.promise
  const loading = ui.fileListDialog.refreshMetadata(true)
  assert.deepEqual(counts(initial), { all: '…', a_f: '…', g_l: 0, m_r: 0, s_z: 0, digit: 0, other: 0 })
  assert.equal(list.getAttribute('aria-busy'), 'false')
  assert.ok(list.innerHTML.includes(T.recent_files_name_initial_empty(digit)))
  choose(initial, 'a_f')
  assert.equal(list.getAttribute('aria-busy'), 'true')
  await checkCopies([])
  batch.resolve(metadata)
  await loading
  api.fileListMetadata = readMetadata
  assert.equal(counts(initial).a_f, 2)
  choose(status, 'present')
  const checkPaths = api.checkRecentPaths
  api.checkRecentPaths = async () => { throw new Error('synthetic check failure') }
  await ui.fileListDialog.recentChanged()
  assert.deepEqual(counts(initial), Object.fromEntries(keys.map(key => [key, '—'])))
  await checkCopies([])
  api.checkRecentPaths = checkPaths
  click(reset)
  assert.equal(initial.value, 'all')
  assert.equal(visible().length, rows.length)

  // Two equivalent filenames can have different first characters in their original spelling.
  const special = '=A&B<"Q"> [x]\\\tY\r\nZ\u0085a\u2028b\u2029c.E\u0301XT'
  current = ['/virtual/A/É.txt', '/virtual/B/E\u0301.txt', '/virtual/A/' + special]
    .map((path, i) => ({ path, lastOpened: now - i, openCount: 1 }))
  await ui.fileListDialog.recentChanged()
  choose(frequency, 'repeated')
  assert.deepEqual(counts(initial), { all: 2, a_f: 1, g_l: 0, m_r: 0, s_z: 0, digit: 0, other: 1 })
  await checkCopies([current[0].path, current[1].path])
  choose(initial, 'a_f')
  await checkCopies([current[1].path])
  choose(initial, 'other')
  await checkCopies([current[0].path])
  choose(frequency, 'unique')
  const escaped = '=A&amp;B&lt;&quot;Q&quot;&gt; [x]\\\tY&#13;\nZ\u0085a\u2028b\u2029c.E\u0301XT'
  assert.ok(list.innerHTML.includes('<b>' + escaped + '</b>'))
  assert.ok(list.innerHTML.includes('title="/virtual/A/' + escaped + '"'))
  const md = '\\=A&amp;B\\<\\"Q\\"\\> \\[x\\]\\\\&#9;Y<br>Z<br>a<br>b<br>c\\.E\u0301XT'
  const tsv = String.raw`=A&B<\"Q\"> [x]\\\tY\r\nZ\u0085a\u2028b\u2029c.` + 'E\u0301XT'
  await checkCopies([current[2].path], {
    markdown: ['- ' + md + ' — /virtual/A/' + md],
    tsvFields: [["'" + tsv, '/virtual/A/' + tsv]],
  })
  choose(frequency, 'all')
  current = [current[1]]
  await ui.fileListDialog.recentChanged()
  assert.equal(initial.value, 'other')
  assert.ok(list.innerHTML.includes(T.recent_files_name_initial_empty(other)))
  await checkCopies([])

  // Trimming or folding full-width digits would move both names to a different group.
  const edgePaths = [' apple.pdf', '９days.txt', 'apple.pdf', '9days.txt'].map(name => '/virtual/A/' + name)
  current = edgePaths.map((path, i) => ({ path, lastOpened: now - i, openCount: 1 }))
  await ui.fileListDialog.recentChanged()
  assert.deepEqual(counts(initial), { all: 4, a_f: 1, g_l: 0, m_r: 0, s_z: 0, digit: 1, other: 2 })
  await checkCopies(edgePaths.slice(0, 2), { markdown: [
    '- &#32;apple\\.pdf — /virtual/A/ apple\\.pdf',
    '- ９days\\.txt — /virtual/A/９days\\.txt',
  ] })
  choose(initial, 'a_f')
  await checkCopies([edgePaths[2]])
  choose(initial, 'digit')
  await checkCopies([edgePaths[3]])

  // An all-invalid snapshot is empty too. A later valid row must not stay hidden.
  const beforeEmpty = [batches, probes]
  current = invalid
  await ui.fileListDialog.recentChanged()
  assert.deepEqual([batches, probes], beforeEmpty)
  assert.ok(list.innerHTML.includes(T.recent_files_empty))
  assert.equal(initial.value, 'all')
  assert.ok(reset.hidden && !get('file-rule-save').disabled)
  await checkCopies([])
  current = [{ path: '/virtual/A/7', lastOpened: now, openCount: 2 }]
  await ui.fileListDialog.recentChanged()
  await checkCopies([current[0].path])
  choose(initial, 'digit')
  current = []
  await ui.fileListDialog.recentChanged()
  assert.equal(initial.value, 'all')
  assert.ok(list.innerHTML.includes(T.recent_files_empty))
  assert.deepEqual(counts(initial), Object.fromEntries(keys.map(key => [key, 0])))
  await checkCopies([])
  current = rows
  await ui.fileListDialog.recentChanged()
  choose(initial, 'other')
  ui.fileListDialog.close()
  open()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(fixture.modal.querySelector('#recent-files-name-initial').value, 'all')
  ui.fileListDialog.close()
  api.checkFavoritePaths = async () => []
  click(ui.searchHistoryView().querySelector('.favorites-trigger'))
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(!fixture.modal.html.includes('recent-files-name-initial'))
  assert.ok(!fixture.modal.html.includes('recent-files-initial-note'))
  assert.deepEqual(writes, [])
}

for (const args of [
  ['en', 'Filename starts with', 'All first characters', 'Digits (0–9)', 'Other characters'],
  ['zh', '文件名首字符', '全部首字符', '数字开头（0–9）', '其他字符开头'],
  ['zh-TW', '檔名首字元', '全部首字元', '數字開頭（0–9）', '其他字元開頭'],
]) {
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  try { await exercise(...args) }
  finally { ui.fileListDialog?.close(); mock.timers.reset() }
}
console.log('Recent filename initial OK — 3 locales, %d option checks, %d clipboard writes, escaping, metadata and recovery', switches, clipboard.length)
