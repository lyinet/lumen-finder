// Offline only. Exercise local Date arithmetic and the real shared dialog.
import assert from 'node:assert/strict'
import { mock } from 'node:test'
import { recentFileHeadings } from '../app/ui/recent-files.js'
import { largeBytes } from '../app/ui/file-collections.js'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'

// Inject the zone used by local Date constructors. The reference instants
// are UTC, independent of the implementation's calculation of midnight.
function boundaries(zone, today, yesterday, week) {
  process.env.TZ = zone
  const now = new Date(today)
  const files = [today, today - 1, yesterday, yesterday - 1, week, week - 1]
    .map(lastOpened => Object.freeze({ lastOpened }))
  assert.deepEqual([...recentFileHeadings(Object.freeze(files), now)], [
    [0, { period: 'today', count: 1 }],
    [1, { period: 'yesterday', count: 2 }],
    [3, { period: 'week', count: 2 }],
    [5, { period: 'earlier', count: 1 }],
  ], zone)
  assert.equal(now.getTime(), today)
  assert.equal(recentFileHeadings([], now).size, 0)
}
const originalZone = process.env.TZ
try {
  // Monday spans a year boundary. New York's preceding Sundays last 23 and 25 hours.
  boundaries('UTC', Date.UTC(2027, 0, 4), Date.UTC(2027, 0, 3), Date.UTC(2026, 11, 29))
  boundaries('America/New_York', Date.UTC(2026, 2, 9, 4), Date.UTC(2026, 2, 8, 5), Date.UTC(2026, 2, 3, 5))
  boundaries('America/New_York', Date.UTC(2026, 10, 2, 5), Date.UTC(2026, 10, 1, 4), Date.UTC(2026, 9, 27, 4))
  boundaries('Asia/Kathmandu', Date.UTC(2024, 1, 29, 18, 15), Date.UTC(2024, 1, 28, 18, 15), Date.UTC(2024, 1, 23, 18, 15))
  const now = new Date('2027-01-04T01:00:00Z')
  const sameOpen = [{ lastOpened: Date.parse('2027-01-03T23:00:00Z') }]
  for (const [zone, period] of [['UTC', 'yesterday'], ['Asia/Shanghai', 'today']]) {
    process.env.TZ = zone
    assert.equal(recentFileHeadings(sameOpen, now).get(0).period, period)
  }
} finally {
  if (originalZone === undefined) delete process.env.TZ
  else process.env.TZ = originalZone
}

assert.equal(LANG, 'en')
const storage = new Map(), recent = 'lumen.preview.recent_files'
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
}
globalThis.addEventListener = () => {}
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { ui } = fixture
const at = (daysAgo, hour = 12) => new Date(2027, 0, 4 - daysAgo, hour).getTime()
const paths = ['Report.pdf', 'Report.png', 'Report-Y.pdf', 'Report-W.pdf', 'Report-6.pdf', 'Report-7.pdf', 'Notes.txt']
  .map(name => '/virtual/' + name)
const [a, b, c, d, e, f, g] = paths
const records = paths.map((path, i) => ({
  path, lastOpened: at([0, 0, 1, 2, 6, 7, 9][i], 18 - i), openCount: [2, 6, 3, 4, 4, 7, 1][i],
}))
// On Monday the modification filter excludes Sunday, even though the open
// dates for both d and e fall in the rolling seven-day window.
api.fileListMetadata = async () => paths.map(path => ({
  path, size: path === c ? largeBytes - 1 : largeBytes + 1, mtime: at(path === d ? 1 : 0) / 1000,
}))
let opened
api.open = async path => { opened = path; return true }
const click = button => button.onclick({ stopPropagation() {} })
async function openList(trigger) {
  click(ui.searchHistoryView().querySelector(trigger))
  await new Promise(resolve => setImmediate(resolve))
  mock.timers.tick(0)
  return fixture.modal
}
function contents(list) {
  return Array.from(list.innerHTML.matchAll(/<h4 class="recent-file-group">(.*?)<\/h4>|<code>([^<]+)<\/code>/g),
    ([, heading, path]) => heading?.replace(/<\/?small>/g, '') ?? path)
}
const labels = {
  en: ['Today', 'Yesterday', 'This week', 'Earlier'],
  zh: ['今天', '昨天', '本周', '更早'],
  'zh-TW': ['今天', '昨天', '本週', '更早'],
}
for (const [locale, titles] of Object.entries(labels)) {
  setLanguage(locale)
  storage.clear()
  storage.set(recent, JSON.stringify(records.toReversed()))
  await ui.refreshFavorites()
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: at(0, 24) - 1000 })
  try {
    const modal = await openList('.recent-files-trigger')
    const list = modal.querySelector('.recent-files-list')
    const input = modal.querySelector('#file-list-filter')
    function view(groups, total = records.length) {
      const results = fixture.modal.querySelector('.recent-files-list')
      const count = fixture.modal.querySelector('#file-list-count')
      const expected = groups.flatMap((rows, i) => {
        const range = i === 2 ? ' ' + T.recent_files_week_range : ''
        return rows.length ? [titles[i] + ' · ' + rows.length + range, ...rows] : []
      })
      assert.deepEqual(contents(results), expected)
      const visible = groups.flat()
      assert.deepEqual(Array.from(results.innerHTML.matchAll(/data-i="(\d+)"/g), m => Number(m[1])), [...visible.keys()])
      assert.equal(count.textContent, T.file_list_count(String(visible.length), String(total)))
    }
    function filter(value) { input.value = value; input.oninput() }
    function select(id, value) {
      const control = modal.querySelector('#file-list-' + id)
      control.value = value
      control.onchange()
    }
    const [byDate, byCount] = modal.querySelectorAll('[data-order]')
    view([[a, b], [c], [d, e], [f, g]])
    click(byCount)
    assert.deepEqual(contents(list), [f, b, d, e, c, a, g])
    click(byDate)
    filter('no such path')
    view([])
    assert.ok(list.innerHTML.includes(T.file_list_no_matches))
    filter('rEpOrT')
    view([[a, b], [c], [d, e], [f]])
    select('collection', 'document')
    select('size', 'over_100mb')
    view([[a], [], [d, e], [f]])
    select('modified', 'week')
    view([[a], [], [e], [f]])
    assert.deepEqual(await api.recentFiles(), records)

    // The second visible file was originally fifth. Headings are never action targets.
    const button = action => list.querySelector('[data-i="1"] [data-a="' + action + '"]')
    async function act(action) {
      const target = button(action)
      target.dataset.a = action
      target.closest = selector => selector === '[data-a]' ? target : { dataset: { i: '1' } }
      target.focus()
      await list.onclick({ target })
    }
    opened = null
    await act('open')
    assert.equal(opened, e)
    await act('favorite')
    assert.deepEqual(await api.favorites(), [e])
    assert.equal(document.activeElement, button('favorite'))
    await act('remove')
    view([[a], [], [], [f]], 6)
    // Re-reading metadata temporarily empties a size/date-filtered list.
    assert.equal(document.activeElement, input)
    assert.deepEqual((await api.recentFiles()).map(file => file.path), [a, b, c, d, f, g])
    ui.fileListDialog.close()

    const pins = await openList('.favorites-trigger')
    const pinned = pins.querySelector('.recent-files-list').innerHTML
    assert.ok(pinned.includes(e))
    assert.doesNotMatch(pinned, /recent-file-group/)
    ui.fileListDialog.close()

    storage.set(recent, JSON.stringify(records))
    const reopened = await openList('.recent-files-trigger')
    const results = reopened.querySelector('.recent-files-list')
    const active = fixture.element()
    active.dataset.a = 'open'
    active.closest = () => ({ dataset: { i: '4' } })
    active.focus()
    mock.timers.tick(999)
    view([[a, b], [c], [d, e], [f, g]])
    mock.timers.tick(1)
    view([[], [a, b], [c, d], [e, f, g]])
    assert.equal(document.activeElement, results.querySelector('[data-i="4"] [data-a="open"]'))
    storage.set(recent, '[]')
    await ui.fileListDialog.refresh()
    assert.equal(results.innerHTML, '<div class="saved-empty">' + T.recent_files_empty + '</div>')
  } finally {
    ui.fileListDialog?.close()
    mock.timers.reset()
  }
}
console.log('Recent file groups OK — local midnight, rolling week, DST, counts, filters, orders, actions, empty states and 3 locales')
