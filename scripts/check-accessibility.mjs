// Run from the repository root with Node.js 22.7+.
// This is a deterministic keyboard and markup simulation. It deliberately has
// no DOM dependency, so it remains useful in CI without a WebKit window.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { keyboardAction, moveSelection, rovingTabIndex, searchKeyAction } from '../app/ui/keyboard.js'
import { initOptionSelection, optionAt, selectOption } from '../app/ui/common.js'
import { translations } from '../app/ui/i18n.js'

const main = readFileSync(new URL('../app/ui/app.js', import.meta.url), 'utf8')
const quick = readFileSync(new URL('../app/ui/quick.js', import.meta.url), 'utf8')
const quickMarkup = readFileSync(new URL('../app/ui/quick.html', import.meta.url), 'utf8')
const common = readFileSync(new URL('../app/ui/common.js', import.meta.url), 'utf8')
const styles = readFileSync(new URL('../app/ui/styles.css', import.meta.url), 'utf8')
const quickStyles = readFileSync(new URL('../app/ui/quick.css', import.meta.url), 'utf8')

const event = (key, extra = {}) => ({ key, ...extra })
const mainOptions = (hasQuery = true, targetIsSearch = false, cursorAtStart = false) => ({
  hasSelection: true, hasQuery, targetIsSearch, cursorAtStart,
})

// Main window sequence. Search starts at the first hit, moves twice, opens,
// previews, reveals, clears its query, then closes on the next Escape.
let selection = 0
const mainSequence = [
  keyboardAction(event('ArrowDown'), mainOptions()),
  keyboardAction(event('ArrowDown'), mainOptions()),
  keyboardAction(event('Enter'), mainOptions()),
  keyboardAction(event(' '), mainOptions(true, false)),
  keyboardAction(event('Enter', { metaKey: true }), mainOptions()),
  keyboardAction(event('Escape'), mainOptions()),
  keyboardAction(event('Escape'), mainOptions(false)),
]
selection = moveSelection(selection, 4, 1)
selection = moveSelection(selection, 4, 1)
assert.equal(selection, 2)
assert.deepEqual(mainSequence, ['next', 'next', 'open', 'preview', 'reveal', 'clear-query', 'close'])
assert.equal(keyboardAction(event('Home'), { hasSelection: true, targetIsSearch: false }), 'first')
assert.equal(keyboardAction(event('End'), { hasSelection: true, targetIsSearch: false }), 'last')
assert.equal(keyboardAction(event('Home'), { hasSelection: true, targetIsSearch: true }), null)
assert.equal(keyboardAction(event('Enter'), { hasSelection: true, targetIsControl: true }), null)
assert.equal(keyboardAction(event(' '), { hasSelection: true, targetIsControl: true }), null)

// Quick panel sequence. Tab is intentionally absent from the action table so
// it can move from the search field to the selected result.
assert.deepEqual(rovingTabIndex(4, 2), [-1, -1, 0, -1])
const quickSequence = [
  keyboardAction(event('ArrowDown'), { hasSelection: true, quick: true }),
  keyboardAction(event(' '), { hasSelection: true, quick: true, targetIsSearch: false }),
  keyboardAction(event('Enter'), { hasSelection: true, quick: true }),
  keyboardAction(event('Enter', { metaKey: true }), { hasSelection: true, quick: true }),
  keyboardAction(event('o', { metaKey: true }), { hasSelection: true, hasQuery: true, quick: true }),
  keyboardAction(event('Tab'), { hasSelection: true, hasQuery: true, quick: true }),
]
assert.deepEqual(quickSequence, ['next', 'preview', 'open', 'reveal', 'show-all', null])

// The text field retains normal spaces at the end of a query. Shift+Space or
// a focused result invokes Quick Look instead.
assert.equal(keyboardAction(event(' '), { hasSelection: true, hasQuery: true, targetIsSearch: true, cursorAtStart: false }), null)
assert.equal(keyboardAction(event(' ', { shiftKey: true }), { hasSelection: true, hasQuery: true, targetIsSearch: true }), 'preview')

// Every new accessibility label exists in all three locales and has localized
// content. The i18n checker covers the complete dictionary shape separately.
const labels = ['aria_nav', 'aria_status', 'aria_rescan', 'aria_search', 'aria_clear', 'aria_results',
  'aria_filter', 'aria_sort', 'aria_quick_search', 'aria_quick_results', 'aria_file_result',
  'aria_menu', 'aria_filter_menu', 'aria_back', 'aria_remove', 'aria_dialog_share', 'aria_dialog_fda', 'aria_switch']
for (const key of labels) {
  for (const locale of ['en', 'zh', 'zh-TW']) {
    const value = translations[locale][key]
    assert.ok(value, `${locale}.${key} is missing`)
    if (typeof value === 'string') assert.ok(value.trim(), `${locale}.${key} is empty`)
  }
}
assert.notEqual(translations.en.aria_nav, translations.zh.aria_nav)
assert.notEqual(translations.en.aria_nav, translations['zh-TW'].aria_nav)
assert.equal(translations.en.aria_file_result('Report.pdf', '~/Documents'), 'Report.pdf, ~/Documents')

// Movement and activation need no query text, caret or focus lookup.
// A control in the list keeps its own arrow behavior in either window.
for (const quick of [false, true]) {
  const input = {
    get value() { assert.fail('unexpected query read') },
    get selectionStart() { assert.fail('unexpected caret read') },
    get ownerDocument() { assert.fail('unexpected focus lookup') },
    closest() { assert.fail('unexpected ancestor lookup') },
  }
  const row = { closest: () => null }, button = { closest: () => button }
  const selected = { closest() { assert.fail('checked ancestors of the selected option') } }
  const selection = { row: selected }
  for (const [key, action, ctrlKey = false] of [
    ['ArrowDown', 'next'], ['ArrowUp', 'previous'], ['Enter', 'open'], ['Tab', null],
    ['n', 'next', true], ['N', 'next', true], ['p', 'previous', true], ['P', 'previous', true],
  ]) {
    for (const target of [input, row, button]) {
      assert.equal(searchKeyAction({ key, target, ctrlKey }, input, true, quick), target === button ? null : action)
    }
    assert.equal(searchKeyAction({ key, target: selected, ctrlKey }, input, true, quick, selection), action)
    assert.equal(searchKeyAction({ key, target: button, ctrlKey }, input, true, quick, selection), null)
  }
  for (const [key, ctrlKey] of [['ArrowDown', false], ['N', true]]) {
    const move = {
      target: input, key, ctrlKey,
      get metaKey() { assert.fail('movement checked a command modifier') },
      get shiftKey() { assert.fail('movement checked the preview modifier') },
    }
    assert.equal(searchKeyAction(move, input, false, quick), 'next')
    assert.equal(keyboardAction(move, { targetIsControl: true, quick }), null)
  }
  for (const key of ['ArrowLeft', 'ArrowRight', 'Tab', 'Backspace', 'a', '文']) {
    const edit = {
      key, target: input,
      get shiftKey() { assert.fail('editing key checked the preview modifier') },
    }
    assert.equal(searchKeyAction(edit, input, true, quick, selection), null)
  }
  // Decide preview shortcuts before touching the search field. A Space
  // in the middle of the query still depends on its contents.
  const space = { key: ' ', target: input }
  assert.equal(searchKeyAction(space, input, false, quick), null)
  assert.equal(searchKeyAction({ ...space, shiftKey: true }, input, true, quick), 'preview')
  assert.equal(searchKeyAction({ ...space, target: button, shiftKey: true }, input, true, quick), null)
  const guarded = {
    ownerDocument: { activeElement: selected },
    get value() { assert.fail('preview read the query') },
    get selectionStart() { assert.fail('row preview read the text caret') },
  }
  assert.equal(searchKeyAction({ key: ' ', target: selected }, guarded, true, quick, selection), 'preview')
  const start = { ownerDocument: {}, selectionStart: 0, get value() { assert.fail('start preview read the query') } }
  start.ownerDocument.activeElement = start
  assert.equal(searchKeyAction({ key: ' ', target: start }, start, true, quick), 'preview')
  const field = { value: '  ', selectionStart: 1, ownerDocument: {} }
  field.ownerDocument.activeElement = field
  const press = (key, opts) => searchKeyAction({ key, target: field, ...opts }, field, true, quick)
  assert.equal(press('Escape'), quick ? 'close' : 'clear-query')
  assert.equal(press(' '), quick ? 'preview' : null)
  assert.equal(press('Home'), null)
  assert.equal(press('End'), null)
  for (const [key, action] of [['Home', 'first'], ['End', 'last']]) {
    const jump = {
      key, target: selected,
      get metaKey() { assert.fail('jump checked a command modifier') },
      get ctrlKey() { assert.fail('jump checked a movement modifier') },
    }
    // Native field and current-row events need no DOM lookup. With no
    // results, even a synthetic jump must leave the caret alone.
    assert.equal(searchKeyAction({ key, target: input, isTrusted: true }, input, true, quick, selection), null)
    assert.equal(searchKeyAction({ key, target: selected, isTrusted: true }, input, true, quick, selection), action)
    assert.equal(searchKeyAction({ key, target: input }, input, false, quick), null)
    assert.equal(searchKeyAction({ key, target: button, isTrusted: true }, input, true, quick, selection), null)
    // An inner element or a synthetic event may not identify the focus.
    assert.equal(searchKeyAction({ key, target: row, isTrusted: true }, field, true, quick, selection), null)
    assert.equal(searchKeyAction(jump, field, true, quick, selection), null)
    field.ownerDocument.activeElement = selected
    assert.equal(searchKeyAction({ key, target: row, isTrusted: true }, field, true, quick, selection), action)
    assert.equal(searchKeyAction(jump, field, true, quick, selection), action)
    assert.equal(searchKeyAction(jump, field, false, quick, selection), null)
    assert.equal(searchKeyAction({ key, target: button }, field, true, quick, selection), null)
    field.ownerDocument.activeElement = field
  }
  assert.equal(press('n', { ctrlKey: true }), 'next')
  field.value = 'invoice'
  assert.equal(press(' '), null)
  assert.equal(press(' ', { shiftKey: true }), 'preview')
  const typing = { value: 'invoice', selectionStart: 1, get ownerDocument() { assert.fail('unexpected focus lookup') } }
  const nativeSpace = { key: ' ', isTrusted: true, target: typing }
  assert.equal(searchKeyAction(nativeSpace, typing, true, quick, selection), null)
  typing.selectionStart = 0
  assert.equal(searchKeyAction(nativeSpace, typing, true, quick, selection), 'preview')
  assert.equal(searchKeyAction({ ...nativeSpace, target: selected }, input, true, quick, selection), 'preview')
  assert.equal(press('o', { metaKey: true }), quick ? 'show-all' : null)
  // Read only modifiers that affect the command. Keep the pure decision
  // table and the DOM adapter in sync, including whitespace-only queries.
  for (const [key, meta, shift, expected] of [
    ['Enter', false, false, 'open'], ['Enter', true, false, 'reveal'],
    ['Escape', false, false, 'clear-query'], [' ', false, false, null],
    [' ', false, true, 'preview'], ['C', true, false, 'copy'],
    ['O', true, false, quick ? 'show-all' : null], ['Y', true, false, quick ? 'preview' : null],
    ['K', true, false, quick ? 'actions' : null],
  ]) {
    let keys = 0, metas = 0, shifts = 0
    const command = {
      target: field, isTrusted: true,
      get key() { keys++; return key },
      get metaKey() { metas++; return meta },
      get shiftKey() { shifts++; return shift },
    }
    assert.equal(searchKeyAction(command, field, true, quick, selection), expected)
    assert.deepEqual([keys, metas, shifts], [1, Number(key !== ' ' && key !== 'Escape'), Number(key === ' ')])
    assert.equal(keyboardAction(command, { hasSelection: true, quick, targetIsSearch: true, hasQuery: true }), expected)
  }
  field.value = '　\t'
  assert.equal(press('O', { metaKey: true }), null)
  assert.equal(press(' '), quick ? 'preview' : null)
  assert.equal(press('Escape'), quick ? 'close' : 'clear-query')
  field.selectionStart = 0
  assert.equal(press(' '), 'preview')
}

// A move only updates the two options. A list replacement may remove the
// old option entirely, even while the input keeps its active descendant.
{
  const writes = []
  const option = id => ({
    id, tabIndex: -1, selected: 'false',
    setAttribute(key, value) {
      assert.equal(key, 'aria-selected')
      this.selected = value
      writes.push(id)
    },
  })
  const rows = new Map(['a', 'b', 'c'].map(id => [id, option(id)]))
  const input = {
    ownerDocument: { getElementById: id => rows.get(id) },
    getAttribute(key) { return this[key] },
    setAttribute(key, value) { this[key] = value },
  }
  for (const id of ['a', 'c', 'c', 'b']) {
    selectOption(input, rows.get(id))
    assert.equal(input['aria-activedescendant'], id)
    for (const row of rows.values()) {
      assert.equal(row.tabIndex, row.id === id ? 0 : -1)
      assert.equal(row.selected, String(row.id === id))
    }
  }
  assert.deepEqual(writes, ['a', 'a', 'c', 'c', 'b'])
  rows.delete('b')
  selectOption(input, rows.get('a'))
  assert.equal(input['aria-activedescendant'], 'a')

  // The optional Quick Search heading precedes the first option. Adjacent
  // movements never select it or look up the old ID.
  const first = option('result-0'), second = option('result-1'), last = option('result-2')
  first.tabIndex = 0
  first.selected = 'true'
  first.previousElementSibling = { setAttribute() { assert.fail('heading changed') } }
  first.nextElementSibling = second
  second.previousElementSibling = first
  input.getAttribute = () => assert.fail('unexpected active descendant read')
  input.ownerDocument.getElementById = id => {
    assert.equal(id, 'result-0')
    return first
  }
  const selection = initOptionSelection(input, 'result-', 0, 3)
  assert.equal(input['aria-activedescendant'], 'result-0')
  input.ownerDocument.getElementById = () => assert.fail('unexpected ID lookup')
  assert.equal(optionAt(selection, 0, 0, 3), first)
  assert.equal(optionAt(selection, 0, 1, 3), second)
  selectOption(input, second, first)
  selection.row = second
  assert.deepEqual([first.tabIndex, second.tabIndex, input['aria-activedescendant']], [-1, 0, second.id])
  // Missing siblings fall back to ID. A failed lookup must be retried.
  input.ownerDocument.getElementById = () => null
  assert.equal(optionAt(selection, 1, 2, 3), null)
  input.ownerDocument.getElementById = id => {
    assert.equal(id, 'result-2')
    return last
  }
  assert.equal(optionAt(selection, 1, 2, 3), last)
  input.ownerDocument.getElementById = () => assert.fail('repeated endpoint lookup')
  assert.equal(optionAt(selection, 1, 0, 3), first)
  selectOption(input, first, second)
  assert.deepEqual([first.selected, second.selected, input['aria-activedescendant']], ['true', 'false', first.id])

  selection.row = first
  assert.equal(optionAt(selection, 0, 2, 3), last)
  selectOption(input, last, first)
  selection.row = last
  assert.equal(optionAt(selection, 2, 0, 3), first)
  assert.deepEqual([first.selected, last.selected, input['aria-activedescendant']], ['false', 'true', last.id])
}

// Static DOM contracts that are important to VoiceOver and keyboard users.
for (const [source, name] of [[main, 'main'], [quick, 'quick']]) {
  assert.match(source, /role=.*listbox/us, `${name} listbox missing`)
  assert.match(source, /role=.*option/u, `${name} option missing`)
  assert.match(source, /aria-selected=/u, `${name} selection state missing`)
  assert.match(source, /aria-label=/u, `${name} label missing`)
}
assert.match(main, /trapFocus\(/u)
assert.match(main, /aria-modal="true"/u)
assert.match(main, /RESERVED_HOTKEYS/u)
assert.match(main, /e\.defaultPrevented \|\| e\.isComposing/u)
assert.match(main, /role="combobox".*aria-controls="results"/u)
assert.match(main, /#q.*aria-activedescendant/u)
assert.match(main, /moveSel\(moveSelection\(state\.sel, state\.hits\.length, delta\), true, e\.target\)/u)
assert.match(quickMarkup, /role="combobox".*aria-controls="ql"/u)
assert.match(quickMarkup, /id="qerror" role="alert"/u)
assert.match(quickMarkup, /id="qstatus" role="status"/u)
assert.match(quickMarkup, /id="qactions" role="menu" aria-orientation="horizontal" hidden/u)
assert.match(quick, /aria-haspopup="menu" aria-controls="qactions" aria-expanded="false" aria-keyshortcuts="Meta\+k"/u)
assert.match(quick, /role="menuitem" tabindex="-1"/u)
assert.match(quick, /aria-activedescendant/u)
assert.match(quick, /setSelection\(sel \+ 1, true, e\.target\)/u)
assert.match(quick, /role="alert"/u)
assert.match(quickMarkup, /qp-preview-error/u)
assert.match(quickStyles, /\.qp-preview-error/u)
assert.doesNotMatch(quick, /e\.key === ['"]Tab['"]/u, 'Quick Search must leave Tab available for focus order')
assert.match(common, /aria-hidden="true" focusable="false"/u)
assert.match(styles, /:focus-visible/u)
assert.match(styles, /prefers-reduced-motion: reduce/u)
assert.match(styles, /prefers-contrast: more/u)
assert.match(quickStyles, /\.qr\[aria-selected="true"\]/u)
assert.match(quickStyles, /\.qr:focus-visible/u)
assert.match(main, /if \(!reducedMotion\(\)\) requestAnimationFrame/u)

console.log('Accessibility keyboard sequences, roving focus, VoiceOver labels, conflicts, contrast and reduced motion OK')
