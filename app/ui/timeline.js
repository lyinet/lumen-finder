export const PAGE_SIZE = 100

export function timelineScale(months) {
  const years = new Map()
  let max = 1
  for (const { month, files } of months) {
    const year = month.slice(0, 4)
    years.set(year, (years.get(year) || 0) + files)
    max = Math.max(max, files)
  }
  return { years, max }
}

// Reuse the complete kind counts across pages. A scan can commit between
// the summary and the page, so retry an inconsistent page once with fresh counts.
export async function monthPage(api, month, kind, offset, stat) {
  for (let attempt = 0; attempt < 2; attempt++) {
    stat ??= (await api.timeline()).find(m => m.month === month)
    if (!stat?.files) return { stat: null }
    const selected = stat.kinds.find(k => k.kind === kind)
    const total = selected?.files ?? stat.files
    const start = Math.min(Math.max(0, offset), Math.floor((total - 1) / PAGE_SIZE) * PAGE_SIZE)
    const filter = selected?.kind ?? null
    const items = await api.month(month, filter, PAGE_SIZE, start)
    if (items.length === Math.min(PAGE_SIZE, total - start)) {
      return { stat, kind: filter, offset: start, items, total }
    }
    stat = null
  }
  throw new Error('Month changed while loading')
}
