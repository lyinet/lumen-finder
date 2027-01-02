// Exercise the actual editor and preview bridge with an in-memory store and clock.
import assert from 'node:assert/strict'
import { mock } from 'node:test'
import { setImmediate as settle } from 'node:timers/promises'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'

assert.equal(LANG, 'en')
const storage = new Map(), writes = [], requests = []
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem(key, value) { writes.push(key); storage.set(key, String(value)) },
}
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { ui } = fixture
const { append } = document.body
document.body.append = modal => {
  append(modal)
  const field = key => modal.querySelector('#preset-' + key)
  const kinds = []
  for (const [tag] of modal.html.matchAll(/<input [^>]+>/g)) {
    const value = tag.match(/value="([^"]*)"/)[1]
    if (tag.includes('name="kind"')) kinds.push({ value, checked: tag.includes(' checked') })
    else field(tag.match(/id="preset-(\w+)"/)[1]).value = value
  }
  field('sort').value = modal.html.match(/<option value="(\w+)" selected>/)?.[1] || 'relevance'
  field('destination').value = 'search'
  modal.kinds = kinds
  modal.querySelector('form').querySelectorAll = selector => {
    assert.equal(selector, 'input[name="kind"]:checked')
    return kinds.filter(k => k.checked)
  }
}
api.search = request => {
  const gate = Promise.withResolvers()
  requests.push({ request, ...gate })
  return gate.promise
}
const tick = async ms => { mock.timers.tick(ms); await settle() }
const hits = ['/Work/A.pdf', '/Home/A.pdf', '/<b>&.pdf', '/fourth.pdf'].map(path => ({
  path: '/virtual' + path, name: path.split('/').at(-1),
}))
function open(type, existing) {
  ui.presetDialog(type, existing)
  const modal = fixture.modal
  const get = key => modal.querySelector('#preset-' + key)
  const form = modal.querySelector('form')
  const panel = modal.querySelector('.collection-preview')
  assert.ok(modal.html.includes(T.collection_preview_title))
  assert.match(modal.html, /id="preview-status" role="status" aria-live="polite"/)
  return {
    modal, panel, form, get, status: panel.querySelector('.preview-status'),
    samples: panel.querySelector('.preview-samples'), retry: panel.querySelector('button'),
    change(key, value, isComposing = false) {
      get(key).value = value
      form.oninput({ target: get(key), isComposing })
    },
    save: () => form.onsubmit({ preventDefault() {} }),
    cancel: () => modal.querySelector('[data-a="cancel"]').onclick(),
  }
}

async function check(locale) {
  setLanguage(locale)
  const initialWrites = writes.length
  const before = requests.length
  const draft = open('collection')
  assert.equal(draft.status.textContent, T.conditions.empty)
  draft.change('name', 'Demo ' + locale)
  draft.change('query', '報', true)
  await tick(500)
  assert.equal(requests.length, before)
  draft.get('query').oncompositionend()
  await tick(100)
  draft.change('query', '報告')
  draft.change('sort', 'recent')
  const pdf = draft.modal.kinds.find(k => k.value === 'pdf')
  pdf.checked = true
  draft.form.onchange({ target: pdf })
  await tick(249)
  assert.equal(requests.length, before)
  await tick(1)
  assert.equal(requests.length, before + 1)
  assert.deepEqual(requests.at(-1).request, { query: '報告', kinds: ['pdf'], sort: 'recent', limit: 3, offset: 0 })
  requests.at(-1).resolve({ total: 47, hits })
  await settle()
  assert.equal(draft.status.textContent, T.collection_preview_count('47'))
  assert.equal(draft.samples.innerHTML.match(/<li>/g).length, 3)
  assert.match(draft.samples.innerHTML, /\/Work\/A\.pdf.*\/Home\/A\.pdf/)
  assert.match(draft.samples.innerHTML, /&lt;b&gt;&amp;\.pdf/)
  assert.doesNotMatch(draft.samples.innerHTML, /fourth|<b>/)
  draft.change('name', 'Saved ' + locale)
  await tick(500)
  assert.equal(requests.length, before + 1)

  for (const bad of ['date:2025..2024', 'size:>bad', 'type:nope', 'after:2027-02-29', 'kind:wrong', 'ext:a.b', 'in:', '>ten', 'typo:pdf', '"unclosed']) {
    draft.change('query', 'report ' + bad)
    assert.equal(draft.samples.innerHTML, '')
    assert.ok(draft.status.textContent.includes(bad.replace('"', '')), bad)
    await draft.save()
    assert.equal(draft.modal.querySelector('.preset-error').textContent, draft.status.textContent)
    assert.equal(document.activeElement, draft.get('query'))
    await tick(300)
  }
  draft.change('query', 'report folder:"   "')
  assert.equal(draft.status.textContent, T.collection_preview_missing('folder:'))
  await tick(300)
  draft.change('query', '""')
  assert.equal(draft.status.textContent, T.collection_preview_blank)
  await tick(300)
  assert.equal(requests.length, before + 1)
  assert.equal(writes.length, initialWrites)
  draft.change('query', '')
  await tick(250)
  const slow = requests.at(-1)
  assert.deepEqual(slow.request.kinds, ['pdf'])
  assert.equal(slow.request.query, '')
  draft.change('query', 'future')
  slow.resolve({ total: 4, hits })
  await settle()
  assert.equal(draft.status.textContent, T.collection_preview_loading)
  assert.equal(draft.samples.innerHTML, '')
  await tick(250)
  requests.at(-1).resolve({ total: 0, hits: [] })
  await settle()
  assert.equal(draft.status.textContent, T.collection_preview_zero)
  assert.equal(draft.modal.querySelector('[type="submit"]').disabled, false)
  assert.equal(writes.length, initialWrites)
  await draft.save()
  assert.equal(fixture.modal, null)
  const saved = await api.userCollections()
  const item = saved.find(c => c.name === 'Saved ' + locale)
  assert.equal(item.query, 'future')
  assert.deepEqual(item.kinds, ['pdf'])
  assert.equal(item.sort, 'recent')
  const committed = writes.length

  const edit = open('collection', item)
  await tick(250)
  assert.equal(requests.at(-1).request.query, 'future')
  requests.at(-1).reject(new Error('synthetic read error'))
  await settle()
  assert.equal(edit.status.textContent, T.collection_preview_failed)
  assert.equal(edit.retry.hidden, false)
  edit.retry.onclick()
  await tick(250)
  const older = requests.at(-1)
  edit.change('query', '"typo:pdf"')
  await tick(250)
  requests.at(-1).resolve({ total: 1, hits: [hits[0]] })
  await settle()
  older.reject(new Error('stale failure'))
  await settle()
  assert.equal(edit.status.textContent, T.collection_preview_count('1'))
  assert.equal(edit.retry.hidden, true)
  edit.change('query', 'cancelled')
  const count = requests.length
  edit.cancel()
  await tick(500)
  assert.equal(requests.length, count)
  assert.deepEqual(await api.userCollections(), saved)
  assert.deepEqual(ui.state.userCollections, saved)

  const fromSearch = open('search')
  fromSearch.change('query', 'tax')
  assert.ok(fromSearch.panel.hidden)
  await tick(300)
  assert.equal(requests.length, count)
  fromSearch.change('destination', 'collection')
  await tick(250)
  assert.equal(requests.length, count + 1)
  fromSearch.change('destination', 'search')
  requests.at(-1).resolve({ total: 4, hits })
  await settle()
  assert.ok(fromSearch.panel.hidden)
  assert.equal(fromSearch.samples.innerHTML, '')
  fromSearch.cancel()
  assert.equal(writes.length, committed)
  assert.equal(ui.state.query, '')

  // Submitting a corrected rule before the debounce expires must use the
  // draft, never the previous request or its later response.
  const update = open('collection', item)
  await tick(250)
  const delayed = requests.at(-1)
  update.change('query', 'after:2028-02-29')
  update.change('sort', 'largest')
  await update.save()
  assert.equal(fixture.modal, null)
  delayed.resolve({ total: 47, hits })
  await tick(500)
  assert.equal(requests.at(-1), delayed)
  assert.equal(update.samples.innerHTML, '')
  const revised = await api.userCollections()
  assert.equal(revised.length, saved.length)
  assert.deepEqual(revised.find(c => c.id === item.id), { ...item, query: 'after:2028-02-29', sort: 'largest' })
}

mock.timers.enable({ apis: ['setTimeout'] })
try {
  for (const locale of ['en', 'zh', 'zh-TW']) await check(locale)
} finally {
  mock.timers.reset()
}
console.log('Smart collection preview OK — 3 locales, debounce, 3 samples, validation, zero-match saves, stale replies and isolated edits')
