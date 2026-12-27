// Deterministic Chinese ranking evaluation. It uses fixed concept vectors so
// weight changes are reproducible without a macOS NaturalLanguage model.
// 固定概念向量让中文排序权重可以在没有 macOS 语言模型时复现。
// 固定概念向量讓中文排序權重可在沒有 macOS 語言模型時重現。

import assert from 'node:assert/strict'

const files = [
  ['labor-contract', '劳动合同-2024.pdf', [0.98, 0.05, 0.02, 0.00, 0.00, 0.00, 0.00, 0.00]],
  ['lease-contract', '房屋租赁合同.pdf', [0.93, 0.22, 0.00, 0.00, 0.00, 0.00, 0.00, 0.00]],
  ['purchase-contract', '采购合同模板.docx', [0.84, 0.12, 0.00, 0.00, 0.00, 0.00, 0.00, 0.00]],
  ['invoice-nov', '发票-11月.pdf', [0.04, 0.98, 0.03, 0.00, 0.00, 0.00, 0.00, 0.00]],
  ['reimbursement', '差旅报销发票.xlsx', [0.06, 0.90, 0.05, 0.00, 0.00, 0.00, 0.00, 0.00]],
  ['client-quote', '客户报价单.xlsx', [0.08, 0.45, 0.03, 0.02, 0.00, 0.00, 0.00, 0.00]],
  ['annual-summary', '2025年终总结.key', [0.03, 0.03, 0.99, 0.00, 0.00, 0.00, 0.00, 0.00]],
  ['annual-review', '年度工作总结.docx', [0.03, 0.02, 0.91, 0.04, 0.00, 0.00, 0.00, 0.00]],
  ['budget', '家庭预算2025.xlsx', [0.00, 0.12, 0.20, 0.95, 0.00, 0.00, 0.00, 0.00]],
  ['snow-video', '北海道雪景视频.mov', [0.00, 0.00, 0.00, 0.00, 0.98, 0.86, 0.00, 0.00]],
  ['graduation-photo', '毕业典礼照片.jpg', [0.00, 0.00, 0.00, 0.00, 0.02, 0.05, 0.98, 0.00]],
  ['travel-plan', '北海道旅行计划.md', [0.00, 0.00, 0.00, 0.00, 0.56, 0.90, 0.03, 0.00]],
  ['meeting-notes', '客户会议记录.md', [0.02, 0.08, 0.03, 0.00, 0.00, 0.02, 0.00, 0.95]],
]

const queries = [
  ['房屋租赁合同', ['lease-contract', 'labor-contract']],
  ['11月收到的发票', ['invoice-nov', 'reimbursement']],
  ['公司年终总结', ['annual-summary', 'annual-review']],
  ['给客户的报价单', ['client-quote']],
  ['家庭开销预算', ['budget']],
  ['北海道雪景视频', ['snow-video']],
  ['毕业典礼照片', ['graduation-photo']],
  ['客户会议记录', ['meeting-notes']],
]

const queryVectors = [
  [0.96, 0.08, 0.00, 0.00, 0.00, 0.00, 0.00, 0.00],
  [0.05, 0.98, 0.04, 0.00, 0.00, 0.00, 0.00, 0.00],
  [0.02, 0.02, 0.99, 0.01, 0.00, 0.00, 0.00, 0.00],
  [0.05, 0.82, 0.02, 0.00, 0.00, 0.00, 0.00, 0.35],
  [0.00, 0.10, 0.22, 0.98, 0.00, 0.00, 0.00, 0.00],
  [0.00, 0.00, 0.00, 0.00, 0.96, 0.90, 0.00, 0.00],
  [0.00, 0.00, 0.00, 0.00, 0.00, 0.02, 0.98, 0.00],
  [0.02, 0.08, 0.02, 0.00, 0.00, 0.02, 0.00, 0.98],
]

const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0)
const norm = a => Math.sqrt(dot(a, a))
const cosine = (a, b) => dot(a, b) / (norm(a) * norm(b))

// Mirrors the production evidence shape in Relevance::semantic_rank. The
// harness deliberately has no folder or pinyin fields, so those signals are 0.
function keywordScore(query, name) {
  const cjkOnly = [...query].every(char => {
    const code = char.codePointAt(0)
    return (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0x20000 && code <= 0x2fa1f)
  })
  const title = cjkOnly ? name : name.toLowerCase()
  const stem = title.includes('.') ? title.slice(0, title.lastIndexOf('.')) : title
  if (title === query || stem === query) return 1
  const chars = [...query]
  const terms = [[query, 1]]
  if (cjkOnly && chars.length > 2) {
    for (let i = 0; i + 1 < chars.length; i++) terms.push([chars.slice(i, i + 2).join(''), 0.55])
  }
  let best = 0, weighted = 0, total = 0
  for (const [term, weight] of terms) {
    const evidence = stem.startsWith(term) ? 0.92 : title.includes(term) ? 0.82 : 0
    best = Math.max(best, evidence)
    weighted += evidence * weight
    total += weight
  }
  return best * 0.65 + (total ? weighted / total : 0) * 0.35
}

function rank(queryIndex, hybrid) {
  const query = queries[queryIndex][0]
  const qv = queryVectors[queryIndex]
  return files.map(([id, name, vector]) => {
    const semantic = cosine(qv, vector)
    const keyword = keywordScore(query, name)
    const score = hybrid ? semantic * 0.75 + keyword * 0.25 : semantic
    return { id, score }
  }).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
}

function metrics(results, relevant) {
  const top = results.slice(0, 5)
  const ranks = relevant.map(id => top.findIndex(hit => hit.id === id)).filter(i => i >= 0)
  return {
    recall: ranks.length / relevant.length,
    mrr: ranks.length ? 1 / (ranks[0] + 1) : 0,
    first: top[0].id,
  }
}

const before = queries.map(([, relevant], i) => metrics(rank(i, false), relevant))
const after = queries.map(([, relevant], i) => metrics(rank(i, true), relevant))
const mean = key => values => values.reduce((sum, value) => sum + value[key], 0) / values.length
const beforeRecall = mean('recall')(before), afterRecall = mean('recall')(after)
const beforeMrr = mean('mrr')(before), afterMrr = mean('mrr')(after)

assert.equal(queries.length, 8)
assert.ok(afterRecall >= beforeRecall)
assert.ok(afterMrr >= beforeMrr)

console.log('Chinese semantic ranking evaluation / 中文语义排序评测 / 中文語意排序評測')
console.log(`queries=${queries.length}, candidates=${files.length}, k=5, weights=semantic 0.75 + keyword 0.25`)
console.log(`before semantic-only Recall@5=${(beforeRecall * 100).toFixed(1)}% MRR@5=${beforeMrr.toFixed(3)}`)
console.log(`after hybrid        Recall@5=${(afterRecall * 100).toFixed(1)}% MRR@5=${afterMrr.toFixed(3)}`)
for (let i = 0; i < queries.length; i++) {
  console.log(`${queries[i][0]} | ${before[i].first} -> ${after[i].first} | recall ${(before[i].recall * 100).toFixed(0)}% -> ${(after[i].recall * 100).toFixed(0)}%`)
}
