import { favoriteGroupName, mergeFavorites, validFavoriteImportPath } from './favorites.js'
import { parseNamedImport } from './named-transfer.js'

export const FAVORITE_GROUP_FORMAT = 'lumen-finder.favorite-groups'
export const FAVORITE_GROUP_VERSION = 1

export function favoriteGroupExport(groups) {
  return JSON.stringify({
    format: FAVORITE_GROUP_FORMAT,
    version: FAVORITE_GROUP_VERSION,
    groups: groups.map(({ name, paths }) => ({ name, paths })),
  }, null, 2) + '\n'
}

function importedGroup(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const name = favoriteGroupName(value.name).normalize('NFC')
  // Empty groups are intentional. A malformed member invalidates the row
  // before it can claim a name or add any of its other paths.
  if (!name || !Array.isArray(value.paths) || !value.paths.every(validFavoriteImportPath)) return
  return { name, paths: value.paths }
}

export function parseFavoriteGroupImport(text, existing = []) {
  return parseNamedImport(text, existing, {
    format: FAVORITE_GROUP_FORMAT, version: FAVORITE_GROUP_VERSION, key: 'groups',
  }, importedGroup)
}

// Prepare one conditional write for both lists. Only ungrouped pins and
// newly appended paths are available, in first-claim order across groups.
export function mergeFavoriteGroups(paths, groups, imported) {
  const members = imported.flatMap(group => group.paths)
  const { paths: next, overLimit } = mergeFavorites(paths, members)
  const available = new Set(next)
  for (const group of groups) {
    for (const path of group.paths) available.delete(path)
  }
  const additions = imported.map(({ name, paths }) => ({
    name, paths: paths.filter(path => available.delete(path)),
  }))
  const assigned = additions.reduce((sum, group) => sum + group.paths.length, 0)
  return {
    paths: next, groups: [...groups, ...additions],
    assigned, skipped: members.length - assigned - overLimit, overLimit,
  }
}
