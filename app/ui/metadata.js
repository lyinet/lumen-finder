export const metadataColors = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'gray']

// SQLite BINARY with UTF-8 and Rust strings order by Unicode scalar value.
// JavaScript's default sort compares UTF-16 code units instead.
export function compareMetadataText(a, b) {
  for (let i = 0; i < a.length && i < b.length;) {
    const left = a.codePointAt(i), right = b.codePointAt(i)
    if (left !== right) return left - right
    i += left > 0xffff ? 2 : 1
  }
  return a.length - b.length
}
