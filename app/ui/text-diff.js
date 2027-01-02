// The picker reads only the two File objects provided by the user.
export const maxFileBytes = 2 * 1024 * 1024
export const maxLines = 50_000
export class TextDiffError extends Error {}

export async function readTextFile(file) {
  if (file.size > maxFileBytes) throw new TextDiffError('tooLarge')
  const bytes = await file.arrayBuffer()
  if (bytes.byteLength > maxFileBytes) throw new TextDiffError('tooLarge')
  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new TextDiffError('invalidText')
  }
  if (text.includes('\0')) throw new TextDiffError('invalidText')
  return text
}

function linesOf(text) {
  if (!text) return []
  const normalized = text.replace(/\r\n?/g, '\n')
  const parts = normalized.split('\n', maxLines + 2)
  const finalBreak = parts.at(-1) === ''
  if (finalBreak) parts.pop()
  if (parts.length > maxLines) throw new TextDiffError('tooManyLines')
  return parts.map((text, i) => ({ number: i + 1, text, terminated: finalBreak || i < parts.length - 1 }))
}

// Myers' shortest edit path. Entry j at distance d is the furthest x on
// diagonal 2*j-d. Use the same tie break when retracing the path.
function fromAbove(previous, j) {
  return j === 0 || (j < previous.length && previous[j - 1] < previous[j])
}

function retrace(trace, x, y) {
  const matches = []
  for (let d = trace.length; d > 0; d--) {
    const previous = trace[d - 1], j = (x - y + d) / 2
    const k = fromAbove(previous, j) ? j : j - 1
    const px = previous[k], py = px - (2 * k - (d - 1))
    while (x > px && y > py) matches.push([--x, --y])
    x = px
    y = py
  }
  while (x > 0) matches.push([--x, --y])
  return matches.reverse()
}

function matchingPairs(a, b) {
  if (!a.length || !b.length) return []
  const trace = []
  // Bound the trace (~8 MiB) and work on highly repetitive, divergent
  // inputs. Never present approximate counts as an exact comparison.
  let budget = 8_000_000
  for (let d = 0; d <= 2048; d++) {
    const previous = trace[d - 1], frontier = new Int32Array(d + 1)
    for (let j = 0; j <= d; j++) {
      let x = d === 0 ? 0 : fromAbove(previous, j) ? previous[j] : previous[j - 1] + 1
      let y = x - (2 * j - d)
      while (x < a.length && y < b.length && a[x].id === b[y].id) {
        if (--budget < 0) throw new TextDiffError('tooComplex')
        x++
        y++
      }
      if (x >= a.length && y >= b.length) return retrace(trace, a.length, b.length)
      frontier[j] = x
    }
    trace.push(frontier)
  }
  throw new TextDiffError('tooComplex')
}

export function compareText(original, revised, ignoreWhitespace = false) {
  const left = linesOf(original), right = linesOf(revised)
  const ids = new Map()
  function key(line) {
    const text = ignoreWhitespace ? line.text.replace(/\s+/gu, '') : line.text
    const value = line.terminated ? text + '\n' : text
    if (!ids.has(value)) ids.set(value, ids.size)
    return ids.get(value)
  }
  const a = left.map(key), b = right.map(key)
  const rows = [], counts = { added: 0, removed: 0, changed: 0 }
  let i = 0, j = 0
  function equal() {
    rows.push({ kind: 'equal', left: left[i++], right: right[j++] })
  }
  // Pair replacements only within one edit run, never across a matching line.
  function edits(endLeft, endRight) {
    while (i < endLeft || j < endRight) {
      const kind = i === endLeft ? 'added' : j === endRight ? 'removed' : 'changed'
      counts[kind]++
      rows.push({ kind, left: i < endLeft ? left[i++] : null, right: j < endRight ? right[j++] : null })
    }
  }
  while (i < a.length && a[i] === b[j]) equal()
  let endLeft = a.length, endRight = b.length
  while (endLeft > i && endRight > j && a[endLeft - 1] === b[endRight - 1]) {
    endLeft--
    endRight--
  }
  // Lines absent from the other side cannot be anchors. Exclude them
  // from the search, keeping original indices to reconstruct each run.
  const oldIds = new Set(a.slice(i, endLeft)), newIds = new Set(b.slice(j, endRight))
  const candidates = (keys, start, end, other) => {
    const list = []
    for (let index = start; index < end; index++) {
      if (other.has(keys[index])) list.push({ index, id: keys[index] })
    }
    return list
  }
  const oldLines = candidates(a, i, endLeft, newIds), newLines = candidates(b, j, endRight, oldIds)
  for (const [x, y] of matchingPairs(oldLines, newLines)) {
    edits(oldLines[x].index, newLines[y].index)
    equal()
  }
  edits(endLeft, endRight)
  while (i < a.length) equal()
  return { rows, counts, ignoreWhitespace }
}

// Keep both verbatim versions even when only ignored whitespace differs.
export function comparisonReport(result, originalName, revisedName, t) {
  const { rows, counts, ignoreWhitespace } = result
  const output = [
    t.title, '- ' + t.original + ' ' + JSON.stringify(originalName),
    '+ ' + t.revised + ' ' + JSON.stringify(revisedName),
    ignoreWhitespace ? t.ignored : t.exact, t.summary(counts), t.legend, '',
  ]
  function write(prefix, line) {
    output.push(prefix + ' | ' + line.text)
    if (!line.terminated) output.push('\\ ' + t.noNewline)
  }
  for (const { kind, left, right } of rows) {
    if (kind === 'equal' && left.text === right.text) {
      write('= ' + left.number + ' → ' + right.number, left)
    } else {
      const mark = kind === 'changed' ? '~' : kind === 'equal' ? '=' : ''
      if (left) write(mark + '- ' + left.number, left)
      if (right) write(mark + '+ ' + right.number, right)
    }
  }
  return output.join('\n') + '\n'
}
