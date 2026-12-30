// Run with node scripts/bench-preview.mjs [path/to/baseline/app/ui/common.js].
// Measures query preparation and HTML for names/snippets, excluding DOM layout.
// A comparison reports baseline/current time and how often current was faster.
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
  ['Latin / 拉丁字母 / 拉丁字母', 'resume cafe', 'Résumé final', 'Notes du Café de Montréal, édition révisée.'],
  ['Latin miss / 拉丁字母未命中 / 拉丁字母未命中', 'invoice', 'Plan de rénovation', 'Coût estimé & durée des travaux à Montréal.'],
  ['No match / 未命中 / 未命中', 'in:Work budget', 'Project plan', 'Quarterly figures and forecasts for the finance department.'],
  ['Mixed / 混排 / 混排', 'report 資料', '📁 資料 Report', '…資料整理 🗂️ report № 3 — 2026年12月の更新分。'],
  ['Mixed miss / 混排未命中 / 混排未命中', 'report 資料', '📁 合同 <draft>', '…本季度支出 & 收入 🗂️ 2026年12月の更新分。'],
  ['Emoji / 表情 / 表情', '📄', '📄 合同 & invoice', '…see 📄 appendix <1> and 📄 appendix <2>.'],
  ['Repeated / 重复 / 重複', 'ab bc', 'abc & abc', 'abc abbc ab abc bc abc abcabc'],
  ['Duplicate pair / 重复双词 / 重複雙詞', 'report report', 'report — report', 'report archive report draft report'],
  ['Duplicate terms / 重复词 / 重複詞', 'report '.repeat(8), 'report — report', 'report archive report draft report'],
  ['Three hits / 三处命中 / 三處命中', 'report', 'report — archive — report — draft — report', ''],
  ['Many hits / 多处命中 / 多處命中', 'log', 'Log — log — log — log', 'LOG: read log, write log, rotate log, keep log.'],
  ['Folded runs / 折叠后连续命中 / 折疊後連續命中', 's', 'Straße & Maße', 'ßs/SS/ẞ/s\u0301s/ß <sample>'],
  ['Spaced / 间隔命中 / 間隔命中', 'invoice', 'Invoice — invoice', 'Invoice ' + 'order details & dates '.repeat(4) + 'invoice.'],
  ['Han / 单个汉字词 / 單個漢字詞', '合同', '合同评审 & 问题', '…关于《合同》修订的意见，技术服务合同已签署。'],
  ['Han pair / 两个汉字词 / 兩個漢字詞', '報價 單據', 'Résumé 報價單據 🗂️', '已簽署的報價 <單據> 和款項。'],
  ['Han miss / 汉字未命中 / 漢字未命中', '简报', '📁 Plan & Résumé', 'Résumé – Noël 2025, Straße, coûts & notes.'],
  ['Date / 数字日期 / 數字日期', '2026-12', 'Invoice 2026-12', 'Budget for 2026-12 — Révision 2026-12.'],
  ['Combining / 组合符号 / 組合符號', '合同', 'Cafe\u0301 & 合同', '…已签署合\u0301同\u0300 <原件>。'],
  ['NFD pair / 分解重音双词 / 分解重音雙詞', '📄 2026-12', 'Re\u0301sume\u0301 📄 2026-12', 'E\u0301dition re\u0301vise\u0301e du 2026-12 — 📄 <copie>'],
  ['NFD miss / 分解重音未命中 / 分解重音未命中', '條款', 'Cafe\u0301 de Montre\u0301al', '…Re\u0301union & budget de de\u0301cembre 📁'],
  ['NFD Han / 分解重音与汉字 / 分解重音與漢字', '合同', 'Cafe\u0301 合同', '…關於 Cafe\u0301 的合同，附 Re\u0301sume\u0301 & 合同副本。'],
  ['NFD emoji / 分解重音与表情 / 分解重音與表情', '📄', '📄 Re\u0301sume\u0301', '…📄 E\u0301dition re\u0301vise\u0301e <Cafe\u0301> & notes.'],
  ['NFD kana / 分解重音与假名 / 分解重音與假名', 'レポート', 'Cafe\u0301 レポート', '…Cafe\u0301 の月次レポートと次回の打ち合わせ。'],
  ['CJK accents / 混排重音 / 混排重音', 'cafe 合同', '合作方 Café 采购合同', '…关于 Café 新店开业的采购合同，双方须在签字后支付首期租金并核对收款凭证。'],
  ['CJK NFD / 混排分解重音 / 混排分解重音', 'resume 條款', '會議紀錄 & Re\u0301sume\u0301', '…會議紀錄包括 Re\u0301sume\u0301 的修訂內容、條款和付款安排，附件列出核對項目。'],
  ['CJK miss / 混排重音未命中 / 混排重音未命中', 'report', '📄 合同與報價 Café', '…签署前应当核对收款单据、原始凭证与对方提交的 Straße 地址及其他相关信息。'],
  ['Kana / 日文混排 / 日文混排', 'cafe', '東京での Café の打ち合わせ', '打ち合わせの内容をまとめました。開催場所は駅前の Café です。詳細は添付資料をご覧ください。'],
  ['Cyrillic / 西里尔字母混排 / 西里爾字母混排', 'отчёт cafe', 'Отчёт о встрече в Café', '…В отчёт включены расходы на встречу в Café и планы на следующий квартал.'],
  ['Greek / 希腊文混排 / 希臘文混排', 'ΚΌΣΜΟΣ cafe', 'ΚΌΣΜΟΣ & Café', '…Το πρόγραμμα του συνεδρίου περιλαμβάνει συνάντηση στο Café μετά την ομιλία.'],
  ['Arabic NFD / 阿拉伯文与分解重音 / 阿拉伯文與分解重音', 'cafe خطة', 'خطة العمل في Cafe\u0301', '…تتضمن خطة العمل تفاصيل الاجتماع القادم في Cafe\u0301 ومواعيد تسليم المشروع.'],
  ['Thai miss / 泰文未命中 / 泰文未命中', 'invoice', 'รายงานการประชุม Café', '…รายละเอียดการประชุมที่ Café และแผนการดำเนินงานสำหรับเดือนถัดไป'],
  ['Hiragana / 平假名 / 平假名', '打ち合わせ', '東京での Café の打ち合わせ', '打ち合わせの内容をまとめました。開催場所は駅前の Café です。詳細は添付資料をご覧ください。'],
  ['Katakana pair / 片假名双词 / 片假名雙詞', 'レポート 予算', '月次レポート & 予算', '…予算と実績を比較したレポートを添付しました。来月の見通しもご確認ください。'],
  ['Hangul / 韩文 / 韓文', '회의록', 'Café 회의록', '…이번 회의록에는 Café 지점의 매출과 다음 분기 예산이 포함되어 있습니다.'],
  ['Hangul miss / 韩文未命中 / 韓文未命中', '영수증', '📁 회의 자료 & Cafe\u0301', '…다음 회의는 역 앞 Cafe\u0301에서 열립니다. 첨부된 자료를 확인해 주세요.'],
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
  for (const renderPage of versions) assert.equal(renderPage(), expected)
  for (let round = -2; round < 9; round++) {
    const order = versions.map((_, i) => i)
    if (round % 2) order.reverse()
    for (const i of order) {
      const elapsed = measure(versions[i], expected)
      if (round >= 0) samples[i].push(elapsed)
    }
  }
  const times = samples.map(list => list.slice().sort((a, b) => a - b)[4])
  const wins = baseline && samples[1].filter((t, i) => t < samples[0][i]).length
  const ratio = baseline ? ` (${(times[0] / times[1]).toFixed(2)}× · ${wins}/9)` : ''
  console.log(`${label}  ${times.map(t => t.toFixed(1)).join(' → ')}${ratio}`)
}
