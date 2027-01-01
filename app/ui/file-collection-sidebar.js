import { esc, ICON } from './common.js'
import { LANG, T } from './i18n.js'
import {
  collectFiles, filterFileList, needsMetadata, normalizeFileCollections, sameFileCollections,
} from './file-collections.js'

// Keep saved list rules separate from keyword collections and their index counts.
export function fileCollectionSidebar(api, open, changed) {
  let rules = [], read = 0, applied = 0, batch = 0, midnight, indexTimer
  const root = () => document.querySelector('#saved-file-collections')
  const button = (i, list) => root()?.querySelector(`[data-list="${list}"][data-rule="${i}"]`)

  function render() {
    const panel = root()
    if (!panel) return
    panel.hidden = !rules.length
    panel.setAttribute('aria-label', T.file_saved)
    panel.innerHTML = rules.length ? `<h3>${esc(T.file_saved)}</h3>` + rules.map(({ name, favorites }, i) => {
      const label = esc(name + ' · ' + (favorites ? T.favorites_title : T.recent_files_title))
      return `<div class="file-rule">
        <button class="file-rule-name" data-list="default" data-rule="${i}" title="${label}">${esc(name)}</button>
        <button data-list="pins" data-rule="${i}">★ <span>…</span></button>
        <button data-list="recent" data-rule="${i}">${ICON.recent}<span>…</span></button>
      </div>`
    }).join('') : ''
    rules.forEach((rule, i) => {
      showCount(i, true, '…')
      showCount(i, false, '…')
      for (const list of ['default', 'pins', 'recent']) {
        const target = button(i, list)
        target.onclick = () => open(target, list === 'default' ? rule.favorites : list === 'pins', rule)
      }
    })
    return recount()
  }

  function showCount(i, favorites, count) {
    const target = button(i, favorites ? 'pins' : 'recent')
    if (!target) return
    target.querySelector('span').textContent = count
    const label = favorites ? T.favorites_title : T.recent_files_title
    target.title = [rules[i].name, label, count].join(' · ')
    target.setAttribute('aria-label', target.title)
  }

  // Read only when there are saved rules. All rules share one metadata batch
  // per list, and a late reply cannot update a newer set of buttons.
  async function recount() {
    const token = ++batch
    clearTimeout(midnight)
    if (!rules.length || !root()) return
    if (rules.some(rule => rule.modified !== 'all')) {
      const next = new Date()
      next.setHours(24, 0, 0, 0)
      midnight = setTimeout(recount, next - Date.now())
    }
    for (const favorites of [true, false]) {
      let files, groups
      try {
        if (favorites) {
          const snapshot = await api.favorites({ withGroups: true })
          files = snapshot.paths.map(path => ({ path }))
          groups = snapshot.groups
        } else files = await api.recentFiles()
      } catch {
        if (token !== batch) return
        rules.forEach((_, i) => showCount(i, favorites, '—'))
        continue
      }
      if (token !== batch) return
      const bases = rules.map(rule => filterFileList(files, rule, groups))
      const pending = [], metadata = new Map()
      function update(i) {
        const total = collectFiles(bases[i], metadata, rules[i]).matches.length
        showCount(i, favorites, total.toLocaleString(LANG))
      }
      rules.forEach((rule, i) => {
        if (bases[i].length && needsMetadata(rule)) pending.push(i)
        else update(i)
      })
      if (!pending.length) continue
      try {
        for (const row of await api.fileListMetadata(favorites)) metadata.set(row.path, row)
      } catch { /* As in the dialog, unavailable attributes do not match. */ }
      if (token !== batch) return
      pending.forEach(update)
    }
  }

  function apply(values) {
    const next = normalizeFileCollections(values)
    if (sameFileCollections(rules, next)) return recount()
    rules = next
    changed()
    return render()
  }

  async function refresh() {
    const token = ++read
    const next = await api.fileCollections()
    if (token !== read) return
    applied = token
    return apply(next)
  }

  async function replace(expected, next) {
    if (!sameFileCollections(expected, rules)) throw new Error('file_collections_changed')
    await api.replaceFileCollectionsIfUnchanged(expected, next)
    // A local write must work when its notification is missed. A concurrent
    // refresh may already have installed a newer snapshot.
    if (sameFileCollections(expected, rules)) {
      apply(next)
      // A read in flight could have captured the snapshot before this write.
      if (read !== applied) refresh().catch(() => {})
    }
  }

  return {
    get rules() { return rules },
    initialize(values) { if (!read) rules = normalizeFileCollections(values) },
    opener(id) {
      const index = rules.findIndex(rule => rule.id === id)
      return index < 0 ? null : button(index, 'default')
    },
    render, refresh, replace, recount,
    indexChanged() {
      clearTimeout(indexTimer)
      if (rules.some(needsMetadata)) indexTimer = setTimeout(recount, 300)
    },
  }
}
