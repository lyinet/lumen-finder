// The real dialog and native bridge, with synthetic File objects and in-memory IPC.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'
import { maxFileBytes, maxLines } from '../app/ui/text-diff.js'

assert.equal(LANG, 'en')
const commands = []
let pending
async function invoke(command, args) {
  commands.push({ command, args })
  return pending?.promise ?? 'lumen-text-diff-2.txt'
}
globalThis.window = { __TAURI__: { core: { invoke }, event: {} } }
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
const fixture = await import('./file-list-fixture.mjs')
const { showTextCompare } = await import('../app/ui/text-compare-dialog.js')
const opener = fixture.element()
const el = id => {
  assert.ok(fixture.modal.html.includes(`id="tc-${id}"`), id)
  return fixture.modal.querySelector('#tc-' + id)
}
function choose(side, file) {
  const input = el('file-' + side)
  input.files = file ? [file] : []
  return input.onchange()
}
const text = (value, name = 'sample.txt') => new File([value], name)
function toggle(id, checked) {
  el(id).checked = checked
  el(id).onchange()
}
function open() {
  showTextCompare(opener, () => assert.fail('Unexpected browser download'))
  assert.equal(fixture.modal.html.match(/type="file"/g).length, 2)
  assert.equal(el('status').textContent, T.text_compare.chooseBoth)
  assert.equal(el('save').disabled, true)
  for (const side of ['left', 'right']) {
    let picked = 0
    el('file-' + side).click = () => picked++
    el('pick-' + side).onclick()
    assert.equal(picked, 1)
  }
}
open()
await wait(1)
assert.equal(document.activeElement, el('pick-left'))
const t = T.text_compare
for (const label of ['Compare text files', 'Choose original', 'Choose revision', 'Ignore whitespace', 'Save comparison report']) {
  assert.ok(fixture.modal.html.includes(label), label)
}
await choose('left', text('start\ndelete\nmatch\nold\nend\n', '<old>.txt'))
assert.equal(el('save').disabled, true)
await choose('right', text('start\nmatch\nnew\n<script>\nend\n', 'revision.txt'))
assert.equal(el('summary').textContent, '+ 1 added  ·  − 1 removed  ·  ~ 1 changed')
assert.equal(el('name-left').textContent, '<old>.txt')
const html = el('rows').innerHTML
assert.match(html, /tc-changed.*tc-number">4<\/span><code>old.*tc-number">3<\/span><code>new/)
assert.ok(html.includes('&lt;script&gt;') && !html.includes('<script>'))
assert.equal(el('save').disabled, false)
await choose('left', null)
assert.equal(el('rows').innerHTML, html)
toggle('changes', true)
assert.ok(!el('rows').innerHTML.includes('tc-equal'))
await el('save').onclick()
assert.equal(el('status').textContent, 'Saved lumen-text-diff-2.txt in Downloads.')
assert.equal(commands[0].command, 'download_text_diff')
assert.deepEqual(Object.keys(commands[0].args), ['text'])
const report = commands[0].args.text
for (const part of ['"<old>.txt"', '"revision.txt"', '= 3 → 2 | match', '~- 4 | old', '~+ 3 | new', '+ 4 | <script>']) {
  assert.ok(report.includes(part), part)
}

// Changing either file invalidates the previous report before any read completes.
const delayed = Promise.withResolvers()
const slow = choose('right', { name: 'slow.txt', size: 0, arrayBuffer: () => delayed.promise })
assert.equal(el('save').disabled, true)
assert.equal(el('rows').innerHTML, '')
assert.equal(el('summary').textContent, '')
assert.equal(el('status').textContent, t.reading)
await choose('right', text('start\ndelete\nmatch\no ld\nend\n', 'newest.txt'))
delayed.reject(new Error('superseded'))
await slow
assert.equal(el('name-right').textContent, 'newest.txt')
assert.equal(el('status').textContent, '')
assert.equal(el('summary').textContent, '+ 0 added  ·  − 0 removed  ·  ~ 1 changed')
toggle('ignore', true)
assert.equal(el('status').textContent, t.noChanges)
assert.equal(el('results').hidden, true)
await el('save').onclick()
assert.ok(commands.at(-1).args.text.includes(t.ignored))
assert.ok(commands.at(-1).args.text.includes('=+ 4 | o ld'))
toggle('changes', false)

pending = Promise.withResolvers()
const saving = el('save').onclick()
assert.equal(el('save').disabled, true)
await el('save').onclick()
assert.equal(commands.length, 3)
await choose('right', text(Uint8Array.of(0xff), 'broken.txt'))
pending.resolve('earlier.txt')
await saving
assert.equal(el('status').textContent, t.fileError('broken.txt', t.invalidText))
assert.equal(el('save').disabled, true)
pending = null

for (const [file, error] of [
  [text('x'.repeat(maxFileBytes + 1)), t.tooLarge],
  [text('x\0y'), t.invalidText],
  [text('\n'.repeat(maxLines + 1)), t.tooManyLines],
  [{ name: 'missing', size: 0, arrayBuffer: async () => { throw new Error('fixture') } }, t.readError],
]) {
  await choose('left', text(''))
  await choose('right', file)
  assert.ok(el('status').textContent.includes(error), error)
  assert.equal(el('results').hidden, true)
  assert.equal(el('save').disabled, true)
  assert.equal(el('summary').textContent, '')
}
await choose('right', text(''))
assert.equal(el('status').textContent, t.noChanges)
assert.equal(el('save').disabled, false)
await choose('left', text('tail'))
await choose('right', text('tail\r\n'))
assert.equal(el('rows').innerHTML.split(t.noNewline).length - 1, 1)
assert.ok(el('summary').textContent.includes('1 changed'))

const prefix = '🌒'.repeat(5000) + 'x'
await choose('left', text(prefix + 'ONE'))
await choose('right', text(prefix + 'TWO'))
assert.equal(el('clipped').hidden, false)
assert.ok(el('rows').innerHTML.length < 2000)
assert.ok(el('rows').innerHTML.includes('ONE') && el('rows').innerHTML.includes('TWO'))
assert.ok(el('rows').innerHTML.isWellFormed())
await el('save').onclick()
assert.ok(commands.at(-1).args.text.includes(prefix + 'TWO'))

// Extra whitespace in the middle moves the edit to different offsets.
// A long shared suffix rules out simply displaying the end of each line.
const padding = '\t\u3000'.repeat(460)
const middle = '🌒'.repeat(650), suffix = '🌕'.repeat(650)
const oldLine = 'header' + padding + middle + 'OLD' + suffix
const newLine = 'header ' + middle + 'NEW' + suffix
await choose('left', text(oldLine))
await choose('right', text(newLine))
toggle('ignore', false)
assert.ok(el('rows').innerHTML.includes('header') && !el('rows').innerHTML.includes('OLD'))
toggle('ignore', true)
const excerpts = [...el('rows').innerHTML.matchAll(/<code>(.*?)<\/code>/gu)].map(match => match[1])
assert.deepEqual(excerpts.map((value, i) => value.includes(i ? 'NEW' : 'OLD')), [true, true],
  'each excerpt must show its edit after unequal internal whitespace')
assert.ok(excerpts.every(value => value.startsWith('…') && value.endsWith('…') && value.isWellFormed()))
await el('save').onclick()
assert.ok(commands.at(-1).args.text.includes(oldLine) && commands.at(-1).args.text.includes(newLine))

// Ignored indentation must not hide the real change outside the preview.
await choose('left', text(prefix + 'ONE'))
await choose('right', text(' '.repeat(700) + prefix + 'TWO'))
assert.equal(el('summary').textContent, '+ 0 added  ·  − 0 removed  ·  ~ 1 changed')
assert.ok(el('rows').innerHTML.includes('ONE') && el('rows').innerHTML.includes('TWO'),
  'show both differing tails even when ignored indentation shifts their offsets')

const page = 'line\n'.repeat(180)
await choose('left', text(page))
await choose('right', text(page + 'last\n'))
assert.equal(el('clipped').hidden, true)
assert.equal(el('page').textContent, 'Page 1 of 3')
el('next').onclick()
el('next').onclick()
assert.equal(el('next').disabled, true)
assert.ok(el('rows').innerHTML.includes('181</span><code>last'))
el('prev').onclick()
assert.equal(el('page').textContent, 'Page 2 of 3')
toggle('changes', true)
assert.equal(el('pages').hidden, true)
assert.equal(el('rows').innerHTML.match(/<tr /g).length, 1)
await el('save').onclick()
assert.ok(commands.at(-1).args.text.includes('= 1 → 1 | line'))

pending = Promise.withResolvers()
const failed = el('save').onclick()
pending.reject(new Error('mock save failure'))
await failed
pending = null
assert.equal(el('status').textContent, t.saveError)
assert.equal(el('save').disabled, false)
fixture.modal.handlers.keydown({ key: 'Escape', stopPropagation() {}, preventDefault() {} })
assert.equal(fixture.modal, null)
assert.equal(document.activeElement, opener)

for (const lang of ['zh', 'zh-TW', 'en']) {
  setLanguage(lang)
  open()
  const labels = T.text_compare
  assert.ok(fixture.modal.html.includes(labels.title) && fixture.modal.html.includes(labels.save))
  await choose('left', text('合成'))
  await choose('right', text('修訂'))
  assert.equal(el('summary').textContent, labels.summary({ added: 0, removed: 0, changed: 1 }))
  await el('save').onclick()
  assert.ok(commands.at(-1).args.text.startsWith(labels.title + '\n'))
  assert.equal(el('status').textContent, labels.saved('lumen-text-diff-2.txt'))
  el('close').onclick()
}
assert.ok(commands.every(call => call.command === 'download_text_diff'))
console.log('Text comparison UI OK — default English, two pickers, line numbers, counts, whitespace, paging, EOF, long lines, size and encoding errors, stale reads and saves, three locales, simulated native downloads')
