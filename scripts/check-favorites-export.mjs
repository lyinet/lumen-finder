// Exercise the actual dialog handlers without a system clipboard, downloads or file access.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { LANG, T, setLanguage, translations } from '../app/ui/i18n.js'

assert.equal(LANG, 'en')
const pins = 'lumen.preview.favorites', storage = new Map()
const copies = [], downloads = [], blobs = new Map(), anchors = new Set()
let writes = 0, rejectCopy = false, rejectDownload = false, pendingCopy
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem(key, value) { writes++; storage.set(key, String(value)) },
}
globalThis.addEventListener = () => {}
Object.defineProperty(globalThis, 'navigator', { value: { clipboard: {
  async writeText(text) {
    if (rejectCopy) throw new Error('synthetic clipboard failure')
    copies.push(text)
    await pendingCopy
  },
} } })

const fixture = await import('./file-list-fixture.mjs')
const { ui } = fixture
const { createElement } = document, { append } = document.body
let nextUrl = 0
URL.createObjectURL = blob => {
  const url = 'blob:fixture-' + nextUrl++
  blobs.set(url, blob)
  return url
}
URL.revokeObjectURL = url => blobs.delete(url)
document.createElement = tag => tag !== 'a' ? createElement(tag) : {
  tag,
  click() {
    assert.ok(anchors.has(this))
    if (rejectDownload) throw new Error('synthetic download failure')
    downloads.push({ name: this.download, blob: blobs.get(this.href) })
  },
  remove() { anchors.delete(this) },
}
document.body.append = node => node.tag === 'a' ? anchors.add(node) : append(node)

const name = 'a [x](50%)?&_.md'
const first = '/virtual/Café #1/' + name, second = '/virtual/Cafe\u0301 #2/' + name
const hidden = '/virtual/hidden/資料.txt', special = "/virtual/special/<i>\\*'!\r\nnext.md"
const literal = special.replace('\r\n', '\\r\\n')
const paths = [hidden, first, special, literal, second]
const label = 'a \\[x\\](50%)?&amp;\\_.md'
const suffix = '/a%20%5Bx%5D%2850%25%29%3F%26_.md'
const links = ['- [' + label + '](file:///virtual/Caf%C3%A9%20%231' + suffix + ')',
  '- [' + label + '](file:///virtual/Cafe%CC%81%20%232' + suffix + ')']
const click = button => button.onclick({ stopPropagation() {} })

for (const locale of Object.keys(translations)) {
  setLanguage(locale)
  storage.set(pins, JSON.stringify(paths))
  const before = new Map(storage), saved = writes
  const section = ui.searchHistoryView()
  click(section.querySelector('.favorites-trigger'))
  await wait(0)
  const { modal } = fixture
  const copy = modal.querySelector('#favorites-copy-markdown'), text = modal.querySelector('#favorites-export-text')
  const status = modal.querySelector('#favorites-export-status'), input = modal.querySelector('#file-list-filter')
  const clear = modal.querySelector('#recent-files-clear')
  const filter = value => { input.value = value; input.oninput() }
  assert.ok(modal.html.includes('aria-label="' + T.favorites_export + '"'))
  assert.ok(modal.html.includes('id="favorites-copy-markdown" disabled>' + T.favorites_copy_markdown))
  assert.ok(modal.html.includes('id="favorites-export-text" disabled>' + T.favorites_export_text))
  assert.match(modal.html, /id="favorites-export-status" aria-live="polite" aria-atomic="true"/)
  assert.deepEqual(modal.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled)').slice(1, 13),
    [input, modal.querySelector('#file-rule-save'), modal.querySelector('#file-list-collection'),
      modal.querySelector('#file-list-modified'), modal.querySelector('#file-list-size'), modal.querySelector('#favorites-group'), modal.querySelector('#favorites-group-new'),
      modal.querySelector('#favorites-group-import'), ...modal.querySelectorAll('[data-order]'), copy, text])

  function available() {
    assert.equal(copy.disabled, false)
    assert.equal(text.disabled, false)
    assert.equal(status.textContent, '')
  }
  async function empty() {
    assert.equal(copy.disabled, true)
    assert.equal(text.disabled, true)
    assert.equal(status.textContent, T.favorites_export_empty)
    const counts = [copies.length, downloads.length, nextUrl]
    await click(copy)
    await click(text)
    assert.deepEqual([copies.length, downloads.length, nextUrl], counts)
  }
  async function download(expected) {
    const count = downloads.length
    await click(text)
    assert.equal(downloads.length, count + 1)
    const { name, blob } = downloads.at(-1)
    assert.equal(name, 'lumen-favorites.txt')
    assert.equal(blob.type, 'text/plain;charset=utf-8')
    assert.equal(await blob.text(), expected)
    assert.equal(anchors.size, 0)
    assert.equal(status.textContent, T.selection_exported('TXT'))
  }

  const collection = modal.querySelector('#file-list-collection')
  collection.value = 'code'
  collection.onchange()
  await empty()
  assert.ok(clear.hidden)
  collection.value = 'all'
  collection.onchange()
  available()
  await click(clear)
  await click(copy)
  assert.ok(!clear.classList.contains('armed'))
  assert.equal(status.textContent, T.favorites_copied(paths.length))
  const lines = copies.at(-1).split('\n')
  assert.equal(lines.length, paths.length)
  assert.ok(!copies.at(-1).includes('<i>'))
  assert.deepEqual(lines.map(line => {
    const [, target] = line.match(/^- \[.*\]\((file:\/\/\/[^\s()?#]+)\)$/)
    return decodeURIComponent(new URL(target).pathname)
  }), paths)
  await download([hidden, first, JSON.stringify(special), literal, second, ''].join('\n'))
  const exported = (await downloads.at(-1).blob.text()).split('\n').slice(0, -1)
  assert.deepEqual(exported.map(line => line.startsWith('"') ? JSON.parse(line) : line), paths)

  filter('CAFÉ ')
  available()
  await click(copy)
  assert.equal(copies.at(-1), links.join('\n'))
  assert.equal(status.textContent, T.favorites_copied(2))
  await download(first + '\n' + second + '\n')
  assert.equal(input.value, 'CAFÉ ')
  assert.ok(clear.hidden)
  assert.deepEqual(storage, before)
  assert.deepEqual([...ui.state.favorites], paths)

  rejectCopy = true
  await click(copy)
  rejectCopy = false
  assert.equal(status.textContent, T.favorites_copy_failed)
  rejectDownload = true
  await click(text)
  rejectDownload = false
  assert.equal(status.textContent, T.favorites_export_failed)
  assert.equal(anchors.size, 0)

  // A slow clipboard must use the clicked list and leave newer feedback alone.
  let finish
  pendingCopy = new Promise(resolve => { finish = resolve })
  const earlier = click(copy)
  await download(first + '\n' + second + '\n')
  finish()
  await earlier
  assert.equal(status.textContent, T.selection_exported('TXT'))

  pendingCopy = new Promise(resolve => { finish = resolve })
  const copying = click(copy)
  filter('missing')
  await empty()
  finish()
  await copying
  pendingCopy = null
  assert.equal(copies.at(-1), links.join('\n'))
  await empty()

  filter('café')
  storage.set(pins, JSON.stringify([second, hidden]))
  await ui.refreshFavorites()
  available()
  await click(copy)
  assert.equal(copies.at(-1), links[1])
  assert.equal(status.textContent, T.favorites_copied(1))
  await download(second + '\n')
  text.focus()
  storage.set(pins, '[]')
  await ui.refreshFavorites()
  assert.equal(document.activeElement, input)
  filter('')
  await empty()
  assert.equal(writes, saved)
  assert.deepEqual([...ui.state.favorites], [])
  assert.equal(storage.get(pins), '[]')
  click(modal.querySelector('#recent-files-close'))
  click(section.querySelector('.recent-files-trigger'))
  await wait(0)
  assert.doesNotMatch(fixture.modal.html, /id="favorites-(copy|export)-/)
  click(fixture.modal.querySelector('#recent-files-close'))
}

await wait(1050)
assert.equal(blobs.size, 0)
console.log('Favorites export OK — 3 locales, exact links and TXT, filtering, empty states, refresh, failures, cleanup and unchanged stars')
