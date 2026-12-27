// Run with node scripts/bench-preview.mjs [path/to/baseline/app/ui/common.js].
// Measures query preparation and HTML for names/snippets, excluding DOM layout.
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { pathToFileURL } from 'node:url'
import * as current from '../app/ui/common.js'

const baseline = process.argv[2] && await import(pathToFileURL(process.argv[2]))
const cases = [
  ['Recent / 最近 / 最近', '', 'Holiday photos & notes', ''],
  ['English / 英文 / 英文', 'invoice', 'Invoice & receipts', 'The attached invoice covers the quarterly consulting services.'],
  ['Chinese / 简繁 / 簡繁', '合同 条款 條款 kind:pdf', '房屋租赁合同', '…合同条款及合約條款，承租方应在签字后支付首期租金。'],
  ['Accents / 重音 / 重音', 'resume strasse cafe', 'Résumé — Straße', '…Cafe\u0301 & résumé 💡 <notes>'],
  ['No match / 未命中 / 未命中', 'in:Work budget', 'Project plan', 'Quarterly figures and forecasts for the finance department.'],
  ['Mixed / 混排 / 混排', 'report 資料', '📁 資料 Report', '…資料整理 🗂️ report № 3 — 2026年12月の更新分。'],
  ['Repeated / 重复 / 重複', 'ab bc', 'abc & abc', 'abc abbc ab abc bc abc abcabc'],
]

function render(api, query, rows) {
  let mark
  if (api.highlighterForQuery) mark = api.highlighterForQuery(query)
  else {
    const terms = api.termsForHighlight(query)
    mark = s => api.highlight(s, terms)
  }
  return rows.map(([name, snippet]) => mark(name) + (snippet ? mark(snippet) : '')).join('')
}

function measure(run, expected) {
  const start = performance.now()
  let length = 0
  for (let i = 0; i < 20; i++) length += run().length
  const elapsed = performance.now() - start
  assert.equal(length, 20 * expected.length)
  return elapsed * 1000 / 20
}

console.log('80 rows · µs/page · median / 80 行 · 微秒/页 · 中位数 / 80 列 · 微秒/頁 · 中位數 (9 × 20)')
for (const [label, query, stem, snippet] of cases) {
  const rows = Array.from({ length: 80 }, (_, i) => [`${stem} ${i}.pdf`, snippet])
  const run = api => () => render(api, query, rows)
  const expected = run(baseline || current)()
  const versions = baseline ? [run(baseline), run(current)] : [run(current)]
  const samples = versions.map(() => [])
  for (const renderPage of versions) {
    assert.equal(renderPage(), expected)
    measure(renderPage, expected)
  }
  for (let round = 0; round < 9; round++) {
    const order = versions.map((_, i) => i)
    if (round % 2) order.reverse()
    for (const i of order) samples[i].push(measure(versions[i], expected))
  }
  const times = samples.map(list => list.sort((a, b) => a - b)[4])
  const ratio = baseline ? ` (${(times[0] / times[1]).toFixed(2)}×)` : ''
  console.log(`${label}  ${times.map(t => t.toFixed(1)).join(' → ')}${ratio}`)
}
