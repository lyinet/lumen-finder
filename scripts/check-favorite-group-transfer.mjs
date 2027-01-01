// All names and paths are synthetic. The transfer layer does no filesystem I/O.
import assert from 'node:assert/strict'
import { FAVORITES_LIMIT, normalizeFavoriteGroups } from '../app/ui/favorites.js'
import {
  favoriteGroupExport, mergeFavoriteGroups, parseFavoriteGroupImport,
} from '../app/ui/favorite-group-transfer.js'

const a = '/virtual/照片🌅.jpg', b = '/virtual/a\nb "c" #1.pdf', c = '/virtual/old', d = '/virtual/new '
const group = (name, ...paths) => ({ name, paths })
const backup = groups => JSON.stringify({ format: 'lumen-finder.favorite-groups', version: 1, groups })
const initial = [group('Café', a, b), group('Empty')]
const text = favoriteGroupExport([{ ...initial[0], id: 'local', selected: true }, initial[1]])
assert.deepEqual(JSON.parse(text), JSON.parse(backup(initial)))
assert.ok(text.endsWith('\n'))
const parsed = parseFavoriteGroupImport('\uFEFF' + text)
assert.deepEqual(parsed, { groups: initial, invalid: 0, duplicate: 0, error: null })
assert.deepEqual(mergeFavoriteGroups([], [], parsed.groups), {
  paths: [a, b], groups: initial, assigned: 2, skipped: 0, overLimit: 0,
})
assert.deepEqual(parseFavoriteGroupImport(backup([])), { groups: [], invalid: 0, duplicate: 0, error: null })

for (const bad of ['', '{', '[] trailing', '[,]']) assert.equal(parseFavoriteGroupImport(bad).error, 'invalid_json')
const schema = JSON.parse(text)
for (const bad of [null, 1, 'x', [], {}, initial, { groups: initial }, { ...schema, format: 'lumen-finder.saved-searches' },
  { ...schema, format: 'lumen-finder.smart-collections' }, { ...schema, groups: {} }, { ...schema, groups: null },
  { ...schema, version: true }, { ...schema, version: '1' }, { ...schema, version: 2 }, { ...schema, version: undefined }]) {
  assert.deepEqual(parseFavoriteGroupImport(JSON.stringify(bad)),
    { groups: [], invalid: 0, duplicate: 0, error: 'invalid_format' })
}

const invalid = [null, false, 42, [], {}, { name: 'OK' }, { name: 'OK', paths: a }, { name: 'OK', paths: null },
  ...[false, 1, {}, null, ['X'], '', ' \t ', 'x\n', '\uFEFF', 'A\u0085', 'A\uDFFF'].map(name => group(name, a)),
  ...[null, 12, [a], {}, '', 'relative', 'file:///x', '/', '/x/', '//x', '/./x', '/x/../y',
    '/x\0y', '/bad\uD800'].map(path => group('OK', '/virtual/must-not-leak', path))]
const oldGroups = [group(' Café ', c)]
const mixed = parseFavoriteGroupImport(backup([...invalid, group('Cafe\u0301', d), group(' café ', b),
  { ...group('  OK  ', a), extra: 'ignored' }, group('OK', d), group(' Te\u0301 '), group('Té', c)]), oldGroups)
assert.deepEqual(mixed, {
  groups: [group('café', b), group('OK', a), group('Té')], invalid: invalid.length, duplicate: 3, error: null,
})
assert.deepEqual(parseFavoriteGroupImport(text, initial), { groups: [], invalid: 0, duplicate: 2, error: null })

// Ungrouped pins can be claimed without moving. A prior assignment, whether
// local or from an earlier row, always wins. Keep empty groups in both cases.
const current = Object.freeze([c, a])
const groups = Object.freeze([group('Local', c)])
const incoming = [group('One', a, c, b, b), group('Two', a, b, d), group('Three', c)]
const merged = mergeFavoriteGroups(current, groups, incoming)
assert.deepEqual(merged, {
  paths: [c, a, b, d], groups: [...groups, group('One', a, b), group('Two', d), group('Three')],
  assigned: 3, skipped: 5, overLimit: 0,
})
assert.deepEqual(normalizeFavoriteGroups(merged.groups, merged.paths), merged.groups)
assert.deepEqual(incoming[0], group('One', a, c, b, b))
assert.deepEqual(groups, [group('Local', c)])
const pins = Array.from({ length: FAVORITES_LIMIT - 1 }, (_, i) => '/virtual/' + i)
const full = mergeFavoriteGroups(pins, [], [group('A', b, a, a), group('B', pins[0], d, b)])
assert.deepEqual(full, {
  paths: [...pins, b], groups: [group('A', b), group('B', pins[0])],
  assigned: 2, skipped: 2, overLimit: 2,
})
assert.deepEqual(mergeFavoriteGroups(full.paths, full.groups, [group('C', pins[1], a)]), {
  paths: full.paths, groups: [...full.groups, group('C', pins[1])], assigned: 1, skipped: 0, overLimit: 1,
})
// Vary the number of free slots independently from the incoming list size.
// Half the old pins are already assigned. A second group requests the same
// paths in reverse, so it must end up empty even at the capacity boundary.
let scenarios = 0
for (let count = 0; count <= FAVORITES_LIMIT; count++) {
  const pinned = Array.from({ length: count }, (_, i) => '/virtual/p' + i)
  const local = group('Local', ...pinned.filter((_, i) => i % 2 === 0))
  for (const size of [0, 1, 2, 5, 17, 50, 99, 100, 101, 155]) {
    const incoming = Array.from({ length: size }, (_, i) => '/virtual/n' + i)
    const members = [...pinned, ...incoming]
    const batch = favoriteGroupExport([group('A', ...members), group('B', ...members.toReversed())])
    const parsed = parseFavoriteGroupImport(batch, [local])
    const result = mergeFavoriteGroups(pinned, [local], parsed.groups)
    const appended = incoming.slice(0, FAVORITES_LIMIT - count)
    const expected = [...pinned.filter((_, i) => i % 2 === 1), ...appended]
    assert.deepEqual(result, {
      paths: [...pinned, ...appended], groups: [local, group('A', ...expected), group('B')],
      assigned: expected.length, skipped: members.length + local.paths.length, overLimit: size - appended.length,
    })
    assert.deepEqual(normalizeFavoriteGroups(result.groups, result.paths), result.groups)
    assert.deepEqual(parseFavoriteGroupImport(favoriteGroupExport(result.groups), result.groups),
      { groups: [], invalid: 0, duplicate: 3, error: null })
    scenarios++
  }
}
console.log('Favorite group JSON v1 OK — round trip, envelope, rows, name conflicts, membership, order and', scenarios, 'capacity scenarios')
