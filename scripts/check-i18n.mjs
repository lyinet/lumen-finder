// Run from the repository root with Node.js 22.7+ (no dependencies).
import { readFileSync } from 'node:fs'
import { LANG, T, languagePreference, resolveLanguage, translations } from '../app/ui/i18n.js'

const locales = ['zh', 'en', 'zh-TW']
const issues = []
const paths = new Map()

// A Chinese system must not override the initial English UI or a manual choice.
if (LANG !== 'en' || T !== translations.en) issues.push('The initial language must be English')
for (const [system, auto] of [['zh-CN', 'zh'], ['zh-HK', 'zh-TW'], ['zh-Hans-HK', 'zh'], ['fr', 'en']]) {
  for (const preference of [undefined, null, '', 'invalid', 'auto', ...locales]) {
    const saved = preference === 'auto' || locales.includes(preference) ? preference : 'en'
    const expected = saved === 'auto' ? auto : saved
    if (languagePreference(preference) !== saved || resolveLanguage(preference, system) !== expected) {
      issues.push(`Wrong language for ${preference} on ${system}, expected ${expected}`)
    }
  }
}

// Compare the union, so a missing key in any language (including zh) fails.
// Walk array entries too, including each pair in the filter help and collections.
function visit(locale, value, path = '') {
  const type = Array.isArray(value) ? 'array' : typeof value
  const signature = type === 'function' ? `function(${value.length})` : type
  if (!paths.has(path)) paths.set(path, new Map())
  paths.get(path).set(locale, signature)
  if (type === 'array' || (type === 'object' && value)) {
    for (const [key, child] of Object.entries(value)) {
      visit(locale, child, path ? `${path}.${key}` : key)
    }
  } else if (type !== 'function' && !(type === 'string' && value.trim())) {
    issues.push(`${locale}.${path} is empty or invalid`)
  }
}

for (const locale of locales) visit(locale, translations[locale])
for (const [path, types] of paths) {
  for (const locale of locales) {
    if (!types.has(locale)) issues.push(`Missing ${locale}.${path}`)
  }
  if (new Set(types.values()).size > 1) {
    issues.push(`Type mismatch at ${path}: ${[...types].map(([k, v]) => k + '=' + v).join(', ')}`)
  }
}

// Also catch a typo shared by all three dictionaries or a new, untranslated use.
for (const file of ['app.js', 'quick.js', 'common.js', 'tasks.js', 'file-collection-sidebar.js']) {
  const source = readFileSync(new URL('../app/ui/' + file, import.meta.url), 'utf8')
  for (const [, path] of source.matchAll(/\bT\.(\w+(?:\.\w+)*)/g)) {
    let key = ''
    for (const part of path.split('.')) {
      if (paths.get(key)?.get('zh') !== 'object') break // e.g. T.syntax.map
      key = key ? key + '.' + part : part
      if (!paths.has(key)) issues.push(`${file} references unknown T.${key}`)
    }
  }
}

if (issues.length) {
  console.error([...new Set(issues)].join('\n'))
  process.exitCode = 1
} else {
  const leaves = [...paths.values()].filter(t => !['array', 'object'].includes(t.get('zh')))
  console.log(`${locales.join(', ')} OK — ${Object.keys(translations.zh).length} keys, ${leaves.length} leaves per locale. UI references OK.`)
}
