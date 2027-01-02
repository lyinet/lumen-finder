function sameVersion(a, b) {
  return a.id === b.id && a.mtime === b.mtime && a.size === b.size &&
    !!a.cloud === !!b.cloud && !!a.offline === !!b.offline
}

// Pages can overlap while a search is changing. Don't let page order decide
// which version to hash. Snapshot only the fields used to validate replies.
export function duplicateCandidates(hits, conflicts = new Set()) {
  const scope = new Map(), sizes = new Map()
  for (const { path, id, size, mtime, cloud, offline } of hits) {
    if (typeof path !== 'string' || !path || conflicts.has(path)) continue
    const version = { id, size, mtime, cloud, offline }
    if (scope.has(path) && !sameVersion(scope.get(path), version)) {
      conflicts.add(path)
      scope.delete(path)
    } else scope.set(path, version)
  }
  for (const [path, hit] of scope) {
    if (hit.cloud || hit.offline || !Number.isSafeInteger(hit.size) || hit.size <= 0 ||
        !Number.isSafeInteger(hit.id) || !Number.isSafeInteger(hit.mtime)) {
      scope.delete(path)
      continue
    }
    sizes.set(hit.size, (sizes.get(hit.size) || 0) + 1)
  }
  for (const [path, hit] of scope) if (sizes.get(hit.size) < 2) scope.delete(path)
  return scope
}

// The native index confirms content. Never merge equal-size digest groups.
// Resolve conflicting memberships before calculating waste or numbering.
export function duplicateGroups(scope, matches, conflicts = new Set()) {
  const seenPaths = new Set(), seenGroups = new Set(), buckets = []
  for (const { size, files } of matches) {
    const members = new Map()
    for (const file of files) {
      const hit = scope.get(file.path)
      if (!hit || hit.size !== size || !sameVersion(hit, file)) {
        conflicts.add(file.path)
        continue
      }
      members.set(file.path, file)
    }
    if (!members.size) continue
    // Repeated replies are harmless. A path in two different groups is
    // ambiguous, so exclude it from both, regardless of response order.
    const signature = JSON.stringify([...members.keys()].sort())
    if (seenGroups.has(signature)) continue
    seenGroups.add(signature)
    for (const path of members.keys()) {
      if (seenPaths.has(path)) conflicts.add(path)
      seenPaths.add(path)
    }
    buckets.push({ size, members })
  }
  const groups = []
  for (const { size, members } of buckets) {
    const files = [...members.values()].filter(file => !conflicts.has(file.path))
    if (files.length < 2) continue
    const number = groups.length + 1
    groups.push({
      number, size, wasted: size * (files.length - 1),
      files: files.map(file => ({ ...file, duplicateGroup: number })),
    })
  }
  return groups
}

export function duplicateSummary(groups) {
  let extra = 0, wasted = 0
  for (const group of groups) {
    extra += group.files.length - 1
    wasted += group.wasted
  }
  return { extra, wasted }
}

// Always keep one. Full paths break ties without depending on the current
// search order or language. Changing the keeper never changes logical bytes.
export function keeperPath(files, rule = 'path', folder = '') {
  const prefix = folder.replace(/\/+$/, '') + '/'
  return files.reduce((best, file) => {
    if (rule === 'folder' && folder && file.path.startsWith(prefix) !== best.path.startsWith(prefix)) {
      return file.path.startsWith(prefix) ? file : best
    }
    if (rule === 'largest' && file.size !== best.size) return file.size > best.size ? file : best
    if (file.mtime !== best.mtime) {
      if (rule === 'newest') return file.mtime > best.mtime ? file : best
      if (rule === 'oldest') return file.mtime < best.mtime ? file : best
    }
    return file.path < best.path ? file : best
  }).path
}
