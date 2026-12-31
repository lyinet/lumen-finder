// Keep the scope tied to a single snapshot of loaded hits. The native index
// rechecks eligibility and content. Size alone never establishes a match.
export function duplicateCandidates(hits) {
  const scope = new Map(), sizes = new Map()
  for (const hit of hits) {
    if (!hit.path || scope.has(hit.path) || hit.cloud || hit.offline ||
        !Number.isSafeInteger(hit.size) || hit.size <= 0) continue
    scope.set(hit.path, hit)
    sizes.set(hit.size, (sizes.get(hit.size) || 0) + 1)
  }
  for (const [path, hit] of scope) if (sizes.get(hit.size) < 2) scope.delete(path)
  return scope
}

// Preserve the engine's content groups, even when several have the same
// size. Ignore stale members and repeated paths before assigning numbers.
export function duplicateGroups(scope, matches) {
  const groups = [], seen = new Set()
  for (const { size, files } of matches) {
    const members = new Map()
    for (const file of files) {
      const hit = scope.get(file.path)
      if (!hit || seen.has(file.path) || file.offline || file.cloud ||
          hit.size !== size || file.size !== size || hit.id !== file.id || hit.mtime !== file.mtime) continue
      members.set(file.path, file)
    }
    if (members.size < 2) continue
    const number = groups.length + 1
    for (const path of members.keys()) seen.add(path)
    groups.push({ number, size, files: [...members.values()].map(file => ({ ...file, duplicateGroup: number })) })
  }
  return groups
}
