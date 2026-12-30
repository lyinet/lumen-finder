// Node 24: node --single-threaded scripts/bench-navigation.mjs [baseline/app/ui] [--keys-only]
// Exercise the real keydown handlers and list templates. The DOM stand-in
// captures HTML and attribute writes, excluding parsing, layout, paint and IPC.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const dirs = [new URL('../app/ui/', import.meta.url)]
const warmups = 6, batches = 9
const keysOnly = process.argv.includes('--keys-only')
const baseline = process.argv.slice(2).find(arg => arg !== '--keys-only')
if (baseline) dirs.unshift(pathToFileURL(resolve(baseline) + '/'))
Date.now = () => 1800000000000
const files = Array.from({ length: 800 }, (_, i) => {
  const parent = ['/Home/Documents', '/Volumes/A&B', '/Home/Library/CloudStorage/OneDrive-Personal/合同', '/Home/資料'][i % 4]
  const name = ['Invoice & Café', '合同 條款 "📄"', 'Résumé <draft>', '新資料'][i % 4] + i + '.pdf'
  return {
    parent, name, path: parent + '/' + name, ext: 'pdf', kind: 'pdf', size: i * 5000,
    mtime: Date.now() / 1000 - (i % 4 ? (i + 32) * 86400 : 600),
    snippet: i % 3 ? '…Invoice & 合同 / 條款 <📄>' : undefined,
    offline: i % 12 === 1, ocr: i % 5 === 0, cloud: i % 8 === 2,
  }
})

class Element {
  constructor(id) {
    this.id = id
    this.attrs = new Map([['role', 'option']])
    this.classList = new Set()
    this.classList.remove = this.classList.delete
    this.classList.contains = this.classList.has
    this.handlers = {}
    this.style = {}
    this.hidden = true
    this.writes = 0
    this.replacements = 0
  }
  addEventListener(type, fn) { this.handlers[type] = fn }
  closest(selector) { return selector === this.rowSelector ? this : null }
  contains(row) { return row.container === this }
  focus() {
    document.activeElement = this
    this.container?.handlers.focusin?.({ target: this })
  }
  setAttribute(key, value) { this.attrs.set(key, String(value)); this.writes++ }
  removeAttribute(key) { this.attrs.delete(key) }
  getAttribute(key) { return this.attrs.get(key) ?? null }
  querySelectorAll() { return document.rows }
  getBoundingClientRect() { return { height: 400 } }
  scrollIntoView() {}
  set innerHTML(value) { this.html = value; this.replacements++ }
  insertAdjacentHTML(_, value) { this.html += value }
}

// Skip window startup only. Bind test data to the same module variables used
// by the renderer, without exposing a test API in the shipping application.
async function loadUI(dir, quick) {
  const entry = new URL(quick ? 'quick.js' : 'app.js', dir)
  const bridge = new URL('bridge.js', dir)
  const hooks = registerHooks({
    load(url, context, next) {
      const module = source => ({ format: 'module', shortCircuit: true, source })
      if (url === bridge.href) return module('export const isApp = false, api = {}')
      if (url !== entry.href) return next(url, context)
      const source = readFileSync(entry, 'utf8')
      const end = source.indexOf(quick ? '\n;(async () => {' : '\nstartupFrame()')
      assert.ok(end > 0, entry.href)
      const setup = quick
        ? `export { api, draw, mergeTaskSnapshot, snapshot }
           export function seed(rows) {
             hits = rows; sel = 0; total = rows.length; home = "/Home"
             snapshot = { status: { files: 0, content_files: 0 } }
           }`
        : `export { api, T, state, runSearch, renderRows as draw, bindRows }
           export const notices = []
           toast = text => notices.push(text)
           export function seed(rows) {
             Object.assign(state, { view: "search", sel: 0, hits: rows, total: rows.length, home: "/Home", query: document.activeElement.value })
           }
           export function recent(rows) {
             state.view = "recent"
             // Older versions inlined this map in viewList.
             return typeof listHTML === "function" ? listHTML(rows) : rows.map((f, i) => rowHTML(f, i)).join("")
           }`
      return module(source.slice(0, end) + '\n' + setup)
    },
  })
  try { return await import(entry) } finally { hooks.deregister() }
}

async function fixture(dir, quick) {
  const ids = new Map()
  for (const id of ['q', 'qq', 'rows', 'ql', 'sel', 'stage', 'meta', 'count', 'qp', 'qfoot', 'qall', 'qerror', 'quick-empty-action']) {
    ids.set(id, new Element(id))
  }
  const input = ids.get(quick ? 'qq' : 'q'), list = ids.get(quick ? 'ql' : 'rows')
  const doc = {
    body: new Element('body'), activeElement: input, rows: [],
    getElementById: id => ids.get(id),
    querySelector(s) {
      if (s.startsWith('#rows .row')) return this.rows[Number(s.split('"')[1])]
      return ids.get(s.slice(1))
    },
  }
  input.value = 'invoice 合同'
  input.ownerDocument = doc
  globalThis.document = doc
  let keydown, resizes = 0
  globalThis.addEventListener = (type, fn) => { if (type === 'keydown') keydown = fn }
  const ui = await loadUI(dir, quick)
  const results = quick ? list : new Element('results')
  if (!quick) {
    results.classList.add('results')
    ui.bindRows(results)
  }
  ui.api.quickResize = async () => { resizes++ }
  const draw = () => ui.draw(0)
  const press = i => keydown({ key: i % 2 ? 'ArrowUp' : 'ArrowDown', target: input, preventDefault() {} })
  const ctrl = i => keydown({ key: i % 2 ? 'p' : 'n', ctrlKey: true, target: input, preventDefault() {} })
  const caret = i => keydown({
    key: i % 2 ? 'ArrowLeft' : 'ArrowRight', target: input,
    preventDefault() { assert.fail('caret movement intercepted') },
  })
  const space = () => keydown({
    key: ' ', target: input, isTrusted: true,
    preventDefault() { assert.fail('space inside the query intercepted') },
  })
  const fieldJump = i => keydown({
    key: i % 2 ? 'Home' : 'End', target: input, isTrusted: true,
    preventDefault() { assert.fail('field Home/End intercepted') },
  })
  const edge = () => keydown({ key: 'ArrowUp', repeat: true, target: input, preventDefault() {} })
  function focused(key, target = doc.activeElement, isTrusted = true) {
    const event = { key, target, isTrusted, preventDefault() { this.defaultPrevented = true }, stopPropagation() {} }
    results.handlers.keydown?.(event)
    keydown(event)
    return event.defaultPrevented
  }
  function makeRow(i) {
    const row = new Element((quick ? 'quick-result-' : 'result-') + i)
    row.container = results
    row.rowSelector = quick ? '.qr' : '.row'
    row.tabIndex = i ? -1 : 0
    row.attrs.set('aria-selected', String(!i))
    row.dataset = { i: String(i) }; row.offsetTop = i * 56
    ids.set(row.id, row)
    return row
  }
  function seed(rows) {
    globalThis.document = doc
    doc.activeElement = input
    for (const row of doc.rows) ids.delete(row.id)
    doc.rows = rows.map((_, i) => makeRow(i))
    for (const [i, row] of doc.rows.entries()) {
      row.previousElementSibling = doc.rows[i - 1] ?? null
      row.nextElementSibling = doc.rows[i + 1] ?? null
    }
    ui.seed(rows)
    draw()
    const writes = doc.rows.map(r => r.writes), replacements = list.replacements, sizes = resizes
    press(0)
    assert.equal(input.getAttribute('aria-activedescendant'), doc.rows[1].id)
    if (dir === dirs.at(-1)) {
      assert.equal(doc.rows.filter((r, i) => r.writes !== writes[i]).length, 2)
      assert.equal(list.replacements, replacements)
      assert.equal(resizes, sizes)
    }
    press(1)
    ctrl(0)
    assert.equal(input.getAttribute('aria-activedescendant'), doc.rows[1].id)
    ctrl(1)
    edge()
    assert.equal(input.getAttribute('aria-activedescendant'), doc.rows[0].id)
    const before = input.writes
    caret(0)
    caret(1)
    assert.equal(input.writes, before)
    assert.equal(doc.activeElement, input)
    return list.html
  }
  // Count only handler lookups. Supplying the target explicitly avoids
  // charging the fixture's own focus inspection to the application.
  function checkFocusReads() {
    seed(files.slice(0, quick ? 8 : 80))
    input.selectionStart = 1
    let active = input, reads = 0
    Object.defineProperty(doc, 'activeElement', {
      configurable: true,
      get() { reads++; return active },
      set(value) { active = value },
    })
    try {
      fieldJump(0)
      fieldJump(1)
      space()
      assert.ok(!focused('a', input))
      assert.equal(active, input)
      const field = reads
      doc.rows[0].focus()
      reads = 0
      assert.ok(focused('End', active))
      assert.equal(active, doc.rows.at(-1))
      assert.ok(focused('Home', active))
      assert.equal(active, doc.rows[0])
      const jumps = reads
      if (dir === dirs.at(-1)) assert.deepEqual([field, jumps], [0, 0])
      // A scripted row event must not take Home/End away from the field.
      input.focus()
      assert.ok(!focused('End', doc.rows[0], false))
      assert.equal(active, input)
      assert.equal(input.getAttribute('aria-activedescendant'), doc.rows[0].id)
      // A descendant still needs the DOM fallback to move row focus.
      const child = new Element('child')
      child.closest = selector => selector === doc.rows[0].rowSelector ? doc.rows[0] : null
      child.focus()
      assert.ok(focused('End', child))
      assert.equal(active, doc.rows.at(-1))
      assert.equal(input.getAttribute('aria-activedescendant'), active.id)
      if (!quick) {
        assert.ok(!focused('a', active))
        assert.equal(active, input)
      }
      return [field, jumps].join('/')
    } finally {
      Object.defineProperty(doc, 'activeElement', { configurable: true, writable: true, value: active })
    }
  }
  function jump(key, index) {
    assert.ok(focused(key))
    const row = doc.rows[index]
    assert.equal(doc.activeElement, row)
    assert.equal(input.getAttribute('aria-activedescendant'), row.id)
    if (!quick && dir === dirs.at(-1)) assert.equal(ids.get('sel').style.transform, `translateY(${index * 100}%)`)
    assert.deepEqual(doc.rows.filter(r => r.tabIndex === 0), [row])
    assert.deepEqual(doc.rows.filter(r => r.getAttribute('aria-selected') === 'true'), [row])
  }
  // Hold Down while the real pagination handler waits for a short final page.
  async function pendingPage() {
    const n = 80, total = n + 2
    const page = hits => ({ hits: Object.freeze(hits), total, kind_counts: { pdf: total }, took_us: 10 })
    seed(files.slice(0, n))
    ui.api.search = async () => page(files.slice(0, n))
    await ui.runSearch(true)
    const previous = ui.state.hits, replacements = list.replacements
    doc.rows[0].focus()
    jump('End', n - 1)
    input.focus()
    const pending = Promise.withResolvers(), requests = []
    ui.api.search = ({ offset, limit }) => {
      requests.push([offset, limit])
      return pending.promise
    }
    const repeat = () => keydown({ key: 'ArrowDown', repeat: true, target: input, preventDefault() {} })
    repeat()
    assert.deepEqual(requests, [[n, 80]])
    async function finish() {
      globalThis.document = doc
      assert.deepEqual(requests, [[n, 80]])
      for (let i = n; i < total; i++) {
        const row = makeRow(i)
        row.previousElementSibling = doc.rows.at(-1)
        row.previousElementSibling.nextElementSibling = row
        doc.rows.push(row)
      }
      pending.resolve(page(files.slice(n, total)))
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(ui.state.loading, false)
      assert.equal(ui.state.more, false)
      assert.equal(ui.state.sel, n - 1)
      assert.equal(doc.activeElement, input)
      assert.equal(list.replacements, replacements)
      assert.equal(list.html.match(/role="option"/g).length, total)
      assert.deepEqual(ui.state.hits, files.slice(0, total))
      if (dir === dirs.at(-1)) assert.ok(ui.state.hits === previous, 'copied earlier pages')
      doc.rows[n - 1].focus()
      jump('End', total - 1)
      jump('Home', 0)
    }
    return { doc, input, repeat, finish }
  }
  // Check cold and repeated jumps outside the timing loop. A redraw reuses
  // IDs with different elements, whereas an append keeps the original rows.
  function checkJumps() {
    const n = quick ? 8 : 80
    for (let redraw = 0; redraw < 2; redraw++) {
      seed(files.slice(0, n))
      doc.rows[0].focus()
      const get = doc.getElementById, lookups = []
      doc.getElementById = id => { lookups.push(id); return get(id) }
      jump('End', n - 1)
      jump('Home', 0)
      jump('End', n - 1)
      jump('ArrowDown', n - 1)
      jump('Home', 0)
      jump('ArrowUp', 0)
      doc.getElementById = get
      if (dir === dirs.at(-1)) assert.deepEqual(lookups, [doc.rows[n - 1].id])
    }
    if (!quick) {
      // Cross the marker cache limit in both directions, then replace the list.
      seed(files.concat(files))
      doc.rows[1023].focus()
      jump('ArrowDown', 1024)
      jump('ArrowDown', 1025)
      jump('ArrowUp', 1024)
      jump('ArrowUp', 1023)
      jump('End', doc.rows.length - 1)
      jump('Home', 0)
      seed(files.slice(0, n))
      doc.rows[0].focus()
      jump('End', n - 1)
      jump('Home', 0)
    }
  }
  function progress() {
    globalThis.document = doc
    const foot = ids.get('qfoot')
    const before = [list.replacements, foot.replacements, resizes]
    ui.mergeTaskSnapshot({ scan: { status: 'running', progress: { files_indexed: 42 } } })
    assert.equal(ui.snapshot.status.files, 42)
    const writes = [list.replacements, foot.replacements, resizes].map((n, i) => n - before[i])
    if (dir === dirs.at(-1)) assert.deepEqual(writes, [0, 0, 0])
    return writes.join('/')
  }
  function checkEmpty() {
    globalThis.document = doc
    ui.seed([])
    draw()
    const html = list.html
    ui.mergeTaskSnapshot({ scan: { status: 'running' } })
    assert.notEqual(list.html, html)
    assert.equal(input.getAttribute('aria-activedescendant'), null)
    let opened
    ui.api.showInMain = async query => { opened = query }
    input.value = '  invoice 資料  '
    ids.get('quick-empty-action').onclick()
    assert.equal(opened, 'invoice 資料')
  }
  let calls = 0, lastAction, lastPath
  function prepareCommands(last) {
    globalThis.document = doc
    if (last) {
      doc.rows[0].focus()
      assert.ok(focused('End'))
      assert.equal(doc.activeElement, doc.rows.at(-1))
      input.focus()
    }
    // Stop at the first await. A fresh pending promise avoids queuing a
    // continuation for every key in the synchronous timing loop.
    calls = 0
    for (const action of ['open', 'reveal', 'quickLook']) {
      ui.api[action] = path => {
        calls++
        lastAction = action
        lastPath = path
        return new Promise(() => {})
      }
    }
  }
  function command(i) {
    const preview = i % 3 === 2
    keydown({ key: preview ? ' ' : 'Enter', metaKey: i % 3 === 1, shiftKey: preview, target: input, preventDefault() {} })
  }
  // Count event property accesses outside the timed loops. Check both
  // native text insertion and the three commands against the selected path.
  function checkCommandReads() {
    seed(files.slice(0, quick ? 8 : 80))
    input.selectionStart = 1
    prepareCommands(false)
    let keys = 0, metas = 0, shifts = 0
    for (const [i, action] of [null, 'open', 'reveal', 'quickLook'].entries()) {
      let prevented = false
      keydown({
        target: input, isTrusted: true, preventDefault() { prevented = true },
        get key() { keys++; return i === 0 || i === 3 ? ' ' : 'Enter' },
        get metaKey() { metas++; return i === 2 },
        get shiftKey() { shifts++; return i === 3 },
      })
      assert.equal(prevented, !!action)
      assert.equal(calls, i)
      if (action) assert.deepEqual([lastAction, lastPath], [action, files[0].path])
    }
    if (dir === dirs.at(-1)) {
      assert.ok(keys <= (quick ? 4 : 8))
      assert.ok(metas <= (quick ? 2 : 6))
      assert.ok(shifts <= 2)
    }
    return [keys, metas, shifts].join('/')
  }
  function checkCommands() {
    const rows = files.slice(0, 80)
    let reads = 0
    rows[0] = { ...rows[0], get path() { reads++; return files[0].path } }
    seed(rows)
    prepareCommands(true)
    // Reading the first path here means dispatch scanned the list again.
    reads = 0
    for (const [i, action] of ['open', 'reveal', 'quickLook'].entries()) {
      command(i)
      assert.deepEqual([calls, lastAction, lastPath], [i + 1, action, rows.at(-1).path])
    }
    doc.rows.at(-1).dataset.path = rows.at(-1).path
    doc.rows.at(-1).focus()
    assert.ok(focused('Enter'))
    assert.deepEqual([calls, lastAction, lastPath], [4, 'open', rows.at(-1).path])
    assert.ok(focused(' '))
    assert.deepEqual([calls, lastAction, lastPath], [5, 'quickLook', rows.at(-1).path])
    if (dir === dirs.at(-1)) assert.equal(reads, 0, 'scanned earlier results')
    // The offline flag must follow the requested path even when another
    // row is selected. Exercise both a different path and the selected one.
    doc.rows[1].dataset.path = rows[1].path
    assert.ok(focused('Enter', doc.rows[1]))
    assert.deepEqual(ui.notices, [ui.T.offline_action])
    doc.rows[1].focus()
    input.focus()
    command(2)
    assert.deepEqual(ui.notices, [ui.T.offline_action, ui.T.offline_preview])
    assert.equal(calls, 5)
  }
  return {
    doc, input, seed, press, ctrl, caret, edge, focused, fieldJump, checkFocusReads, draw, progress, checkEmpty, checkJumps, recent: ui.recent,
    space, command, prepareCommands, checkCommandReads, checkCommands, pendingPage, get calls() { return calls },
  }
}

function measure(label, fixtures, iterations, run, selected = 0) {
  const samples = fixtures.map(() => [])
  for (let round = -warmups; round < batches; round++) {
    const order = [...fixtures.keys()]
    for (const index of round % 2 ? order.reverse() : order) {
      const f = fixtures[index]
      globalThis.document = f.doc
      const start = performance.now()
      for (let i = 0; i < iterations; i++) run(f, i)
      const us = 1000 * (performance.now() - start) / iterations
      if (round >= 0) samples[index].push(us)
      assert.equal(f.input.getAttribute('aria-activedescendant'), f.doc.rows.at(selected).id)
    }
  }
  const times = samples.map(a => a.toSorted((a, b) => a - b)[Math.floor(batches / 2)])
  const wins = samples.at(-1).filter((x, i) => x < samples[0][i]).length
  const ratio = times.length === 2 ? '  ' + (times[0] / times[1]).toFixed(2) + '×  ' + wins + '/' + batches : ''
  console.log(label, times.map(t => t.toFixed(3)).join(' → ') + ratio)
}

console.log('JS µs · P50 · 9 batches / 微秒 · 9 批中位数 / 微秒 · 9 批中位數')
const windows = []
for (const quick of [false, true]) {
  const fixtures = []
  for (const dir of dirs) fixtures.push(await fixture(dir, quick))
  const prefix = quick ? 'Quick / 快捷 / 快捷 ' : 'Main / 主窗口 / 主視窗 '
  windows.push({ fixtures, prefix, quick })
  for (const n of quick ? [8] : [80, 800]) {
    const label = prefix + n
    const seed = rows => {
      const html = fixtures.map(f => f.seed(rows))
      // The previous quick panel duplicated aria-selected with an "on" class.
      if (quick && html.length === 2) {
        html[0] = html[0].replace(/class="qr (?:on)? (off)?"/g, (_, off) => off ? 'class="qr off"' : 'class="qr"')
      }
      assert.ok(html[0].length && html[0] === html.at(-1), label)
    }
    seed(files.slice(0, n))
    measure(label + ' key / 按键 / 按鍵', fixtures, 4096, (f, i) => f.press(i))
    // Finish a whole number of down/up traversals, at least 4096 keys.
    const span = n - 1
    measure(label + ' sweep / 往返 / 往返', fixtures, 2 * span * Math.ceil(2048 / span),
      (f, i) => f.press(i % (2 * span) < span ? 0 : 1))
    if (n !== 800) {
      measure(label + ' Ctrl+N/P', fixtures, 4096, (f, i) => f.ctrl(i))
      measure(label + ' caret / 左右键 / 左右鍵', fixtures, 4096, (f, i) => f.caret(i))
      measure(label + ' field Home/End / 搜索框 / 搜尋欄', fixtures, 4096, (f, i) => f.fieldJump(i))
      measure(label + ' edge / 首行长按 / 首列長按', fixtures, 4096, f => f.edge())
    }
    for (const { doc, focused } of fixtures) {
      globalThis.document = doc
      doc.rows[0].focus()
      for (const [key, index] of [['ArrowDown', 1], ['ArrowUp', 0], ['End', n - 1], ['Home', 0]]) {
        assert.ok(focused(key))
        assert.equal(doc.activeElement, doc.rows[index])
        assert.equal(doc.rows[index].tabIndex, 0)
        assert.equal(doc.rows[index].getAttribute('aria-selected'), 'true')
      }
    }
    measure(label + ' focused / 行焦点 / 列焦點', fixtures, 4096, (f, i) => f.focused(i % 2 ? 'ArrowUp' : 'ArrowDown'))
    measure(label + ' Home/End', fixtures, 4096, (f, i) => f.focused(i % 2 ? 'Home' : 'End'))
    for (const { doc, input } of fixtures) {
      assert.equal(doc.activeElement, doc.rows[0])
      doc.activeElement = input
      assert.deepEqual(doc.rows.filter(r => r.tabIndex === 0).map(r => r.id), [doc.rows[0].id])
      assert.deepEqual(doc.rows.filter(r => r.getAttribute('aria-selected') === 'true').map(r => r.id), [doc.rows[0].id])
    }
    if (n === 800 || keysOnly) continue
    if (quick) console.log('Progress list/footer/resize · 进度 列表/页脚/调高 · 進度 清單/頁尾/調高', fixtures.map(f => f.progress()).join(' → '))
    measure(label + ' HTML mixed / 混合 / 混合', fixtures, quick ? 32 : 6, f => f.draw())
    seed(files.slice(0, n).map(f => ({ ...f, mtime: Date.now() / 1000 - 600 })))
    measure(label + ' HTML recent / 近期 / 近期', fixtures, quick ? 48 : 10, f => f.draw())
  }
  if (quick) {
    for (const f of fixtures) f.checkEmpty()
  } else if (!keysOnly) {
    const rows = files.slice(0, 60).map(f => ({ ...f, snippet: undefined }))
    const html = fixtures.map(f => f.recent(rows))
    assert.ok(html[0].length && html[0] === html.at(-1))
    measure('List 60 HTML mixed / 列表混合 / 清單混合', fixtures, 3, f => f.recent(rows))
  }
}
// Time typing and activation separately from movement. The command mix
// repeats Enter, Command+Enter and Shift+Space from the search field.
for (const { fixtures, prefix, quick } of windows) {
  for (const n of quick ? [8] : [80, 800]) {
    for (const f of fixtures) {
      f.seed(files.slice(0, n))
      f.input.selectionStart = 1
    }
    if (n !== 800) measure(prefix + n + ' space / 输入空格 / 輸入空格', fixtures, 4096, f => f.space())
    // Keep complete command triples and give both windows time to warm up.
    const iterations = 3072
    for (const [index, label] of [[0, 'first / 首行命令 / 首列命令'], [-1, 'last / 末行命令 / 末列命令']]) {
      for (const f of fixtures) f.prepareCommands(index === -1)
      measure(prefix + n + ' ' + label, fixtures, iterations, (f, i) => f.command(i), index)
      for (const f of fixtures) assert.equal(f.calls, iterations * (warmups + batches))
    }
  }
}
const main = windows.find(w => !w.quick), pending = []
for (const f of main.fixtures) pending.push(await f.pendingPage())
measure(main.prefix + '80 pending / 翻页等待 / 翻頁等待', pending, 4096, f => f.repeat(), -1)
for (const page of pending) await page.finish()
// Keep the large redraws out of the interval between the two windows' timings.
for (const { fixtures, quick, prefix } of windows) {
  for (const f of fixtures) {
    if (!quick) f.checkCommands()
    f.checkJumps()
  }
  console.log(prefix + 'activeElement reads (field/row) / 焦点读取（框/行） / 焦點讀取（欄/列）',
    fixtures.map(f => f.checkFocusReads()).join(' → '))
  console.log(prefix + 'key/metaKey/shiftKey reads / 按键属性读取 / 按鍵屬性讀取',
    fixtures.map(f => f.checkCommandReads()).join(' → '))
}
