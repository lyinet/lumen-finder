// Synthetic text only. Run with node --single-threaded scripts/check-text-diff.mjs.
import assert from 'node:assert/strict'
import { LANG, T, translations } from '../app/ui/i18n.js'
import { compareText, comparisonReport, maxFileBytes, maxLines, readTextFile, TextDiffError } from '../app/ui/text-diff.js'

assert.equal(LANG, 'en')
const errorIs = code => error => error instanceof TextDiffError && error.message === code
const counts = (left, right, ignore = false) => compareText(left, right, ignore).counts
const none = { added: 0, removed: 0, changed: 0 }
assert.deepEqual(compareText('', '').rows, [])
assert.deepEqual(counts('', '\n'), { ...none, added: 1 })
assert.deepEqual(counts('last', ''), { ...none, removed: 1 })
assert.deepEqual(counts('one\r\ntwo\r', 'one\ntwo\n'), none)
assert.deepEqual(counts('one\n', 'one', true), { ...none, changed: 1 })
assert.deepEqual(counts('one\n\n', 'one\n'), { ...none, removed: 1 })
assert.deepEqual(counts('a b\tc \n', 'abc\n'), { ...none, changed: 1 })
assert.deepEqual(counts('a b\tc \n', 'abc\n', true), none)
assert.deepEqual(counts('a\n \nb\n', 'a\nb\n', true), { ...none, removed: 1 })

const original = 'top\nremove\nanchor\nbefore\nend\n'
const revised = 'top\nanchor\nafter\nextra\nend\n'
const result = compareText(original, revised)
assert.deepEqual(result.counts, { added: 1, removed: 1, changed: 1 })
assert.deepEqual(result.rows.map(({ kind, left, right }) => [kind, left?.number, right?.number]), [
  ['equal', 1, 1], ['removed', 2, undefined], ['equal', 3, 2],
  ['changed', 4, 3], ['added', undefined, 4], ['equal', 5, 5],
])
assert.deepEqual(counts('a\nb\nc\n', 'x\n'), { added: 0, removed: 2, changed: 1 })
assert.deepEqual(counts('a\n', 'x\ny\nz\n'), { added: 2, removed: 0, changed: 1 })

// Exhaustively check short sequences with duplicate anchors against an
// independent dynamic-programming longest common subsequence oracle.
function lcs(a, b) {
  const lengths = new Array(b.length + 1).fill(0)
  for (const x of a) {
    let diagonal = 0
    for (let j = 1; j <= b.length; j++) {
      const top = lengths[j]
      lengths[j] = x === b[j - 1] ? diagonal + 1 : Math.max(top, lengths[j - 1])
      diagonal = top
    }
  }
  return lengths[b.length]
}
const inputs = ['']
for (let i = 0; inputs[i].length < 4; i++) {
  for (const letter of 'abc') inputs.push(inputs[i] + letter)
}
const asLines = s => [...s].map(x => x + '\n').join('')
for (const a of inputs) {
  for (const b of inputs) {
    const { rows, counts } = compareText(asLines(a), asLines(b))
    const matched = lcs(a, b)
    assert.equal(rows.filter(row => row.kind === 'equal').length, matched, `${a} / ${b}`)
    assert.equal(counts.removed + counts.changed, a.length - matched)
    assert.equal(counts.added + counts.changed, b.length - matched)
    let left = 0, right = 0
    for (const row of rows) {
      if (row.left) {
        assert.equal(row.left.text, a[left])
        assert.equal(row.left.number, ++left)
      }
      if (row.right) {
        assert.equal(row.right.text, b[right])
        assert.equal(row.right.number, ++right)
      }
      if (row.kind === 'equal') assert.equal(row.left.text, row.right.text)
    }
    assert.equal(left, a.length)
    assert.equal(right, b.length)
  }
}

assert.equal(await readTextFile(new File(['\uFEFF資料🌙'], 'bom.txt')), '資料🌙')
assert.equal(await readTextFile(new File([], 'empty')), '')
for (const data of [Uint8Array.of(0xc3, 0x28), 'A\0B', Uint8Array.of(0xff, 0xfe, 0x41, 0)]) {
  await assert.rejects(readTextFile(new File([data], 'invalid')), errorIs('invalidText'))
}
let read = false
await assert.rejects(readTextFile({ size: maxFileBytes + 1, arrayBuffer() { read = true } }), errorIs('tooLarge'))
assert.equal(read, false)
await assert.rejects(readTextFile({ size: 1, arrayBuffer: () => new ArrayBuffer(maxFileBytes + 1) }), errorIs('tooLarge'))
const long = 'a'.repeat(maxFileBytes - 1)
const full = await readTextFile(new File([long, 'X'], 'long.txt'))
assert.equal(full.length, maxFileBytes)
const longDiff = compareText(full, long + 'Y')
assert.deepEqual(longDiff.counts, { ...none, changed: 1 })
assert.ok(comparisonReport(longDiff, 'a', 'b', T.text_compare).includes(long + 'Y\n'))
assert.deepEqual(counts('\n'.repeat(maxLines), ''), { ...none, removed: maxLines })
assert.throws(() => compareText('', '\n'.repeat(maxLines) + 'x'), errorIs('tooManyLines'))
assert.throws(() => compareText('\n'.repeat(maxLines + 1), ''), errorIs('tooManyLines'))
assert.deepEqual(counts('a\n'.repeat(4000), 'b\n'.repeat(4000)), { ...none, changed: 4000 })
const block = 'x\n'.repeat(1600), other = 'y\n'.repeat(1600)
assert.throws(() => compareText(block + other, other + block), errorIs('tooComplex'))

for (const dictionary of Object.values(translations)) {
  const t = dictionary.text_compare
  const report = comparisonReport(result, 'old\nname', '新版.txt', t)
  for (const part of [t.title, t.summary(result.counts), t.exact, '"old\\nname"', '"新版.txt"',
    '- 2 | remove', '= 3 → 2 | anchor', '~- 4 | before', '~+ 3 | after', '+ 4 | extra']) {
    assert.ok(report.includes(part), part)
  }
  const ignored = comparisonReport(compareText('x y', 'xy', true), 'a', 'b', t)
  assert.ok(ignored.includes(t.ignored) && ignored.includes('=- 1 | x y') && ignored.includes('=+ 1 | xy'))
  assert.equal(ignored.split(t.noNewline).length - 1, 2)
  assert.ok(comparisonReport(compareText('', ''), 'a', 'b', t).includes(t.summary(none)))
}
console.log(`Text diff OK — ${inputs.length ** 2} LCS pairs, counts, numbering, whitespace, EOF, UTF-8, limits and lossless line previews in three report languages`)
