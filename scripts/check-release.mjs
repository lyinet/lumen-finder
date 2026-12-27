// Offline checks for an unreleased candidate. release.py check validates the
// complete TOML files, lockfiles, tag and updater settings separately.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n')
const markdown = file => read(file).replace(/<!--[\s\S]*?-->/g, '')
const fail = message => { throw new Error(message) }
const requireText = (source, text, label) => {
  if (!source.includes(text)) fail(`${label} is missing ${JSON.stringify(text)}`)
}
const exactlyOne = (matches, label) => {
  if (matches.length !== 1) fail(`${label} must occur exactly once, got ${matches.length}`)
  return matches[0]
}

// Stop at the next peer heading so a field or translation in a different
// section cannot satisfy the check.
function section(source, heading, boundary) {
  const matches = source.split(boundary).filter(block => block.startsWith(heading + '\n'))
  const body = exactlyOne(matches, heading).slice(heading.length).trim()
  if (!body) fail(`${heading} is empty`)
  return body
}

const tauri = JSON.parse(read('app/src-tauri/tauri.conf.json'))
const { version, bundle } = tauri
if (typeof version !== 'string' || !/^(0|[1-9]\d*)(\.(0|[1-9]\d*)){2}$/.test(version)) {
  fail('Expected a stable X.Y.Z version in tauri.conf.json')
}
for (const [file, table] of [['Cargo.toml', '[workspace.package]'], ['app/src-tauri/Cargo.toml', '[package]']]) {
  const body = section(read(file), table, /(?=^[ \t]*\[)/m)
  const line = exactlyOne(body.split('\n').filter(line => /^\s*version\s*=/.test(line)), `${file} ${table} version`)
  if (line.match(/^\s*version\s*=\s*"([^"]+)"\s*(?:#.*)?$/)?.[1] !== version) {
    fail(`${file} ${table} version does not match Tauri ${version}`)
  }
}
if (tauri.productName !== 'Lumen' || !bundle?.active || !bundle.targets?.includes('dmg') ||
    !bundle.externalBin?.includes('binaries/lumen') || bundle.macOS?.minimumSystemVersion !== '11.0') {
  fail('Tauri must bundle the Lumen DMG and CLI for the macOS Big Sur Cask')
}

function checkCask(cask) {
  // Match active directives, including malformed duplicates. The nested
  // livecheck URL refers back to the download URL and is not a second download.
  const lines = cask.split('\n').filter((line, index, all) =>
    line !== '    url :url' || all[index - 1] !== '  livecheck do')
  function directive(key) {
    const matches = lines.filter(line => line.match(/^\s*(\w+)/)?.[1] === key)
    return exactlyOne(matches, `Cask ${key}`)
  }
  for (const expected of [
    'cask "lumen-finder" do',
    `  version "${version}"`,
    '  url "https://github.com/lyinet/lumen-finder/releases/download/v#{version}/Lumen_#{version}_universal.dmg"',
    '  auto_updates true',
    '  depends_on macos: ">= :big_sur"',
    '  app "Lumen.app"',
    '  binary "#{appdir}/Lumen.app/Contents/MacOS/lumen"',
  ]) {
    const key = expected.trim().split(' ')[0]
    if (directive(key) !== expected) fail(`Expected Cask directive: ${expected.trim()}`)
  }
  const digest = directive('sha256')
  if (!/^  sha256 "[0-9a-f]{64}"$/.test(digest)) fail('Cask SHA-256 must have 64 lowercase hex characters')
  const staging = [
    '  # Pre-release staging. This digest belongs to the last published DMG.',
    `  # Release CI must replace it after verifying the ${version} DMG.`,
    digest,
  ]
  requireText(cask, staging.join('\n'), 'Homebrew Cask staging disclosure')
}

const releaseNotesCopy = {
  English: [
    `Cask version is ${version},`,
    'SHA-256 remains the last published DMG digest',
    `verifies the ${version} DMG`,
    `The pre-release Cask is not evidence that a ${version} artifact has been published`,
  ],
  '简体中文': [
    `Cask 版本已写为 ${version}，`,
    'SHA-256 仍是上一份已发布 DMG 的摘要',
    `验证 ${version} DMG 后替换`,
    `当前预发布 Cask 不代表 ${version} 构建产物已经发布`,
  ],
  '繁體中文': [
    `Cask 版本已寫為 ${version}，`,
    'SHA-256 仍是上一份已發佈 DMG 的摘要',
    `驗證 ${version} DMG 後替換`,
    `目前的預發佈 Cask 不代表 ${version} 建置產物已經發佈`,
  ],
}

function checkNotes(notes) {
  const heading = `# Lumen v${version} Release Notes / Lumen v${version} 发布说明 / Lumen v${version} 發布說明`
  if (!notes.startsWith(heading + '\n')) fail(`Expected release notes for Lumen ${version}`)
  const statuses = notes.split('\n').filter(line => line.startsWith('> **Status / 状态 / 狀態**: '))
  const status = exactlyOne(statuses, 'Release notes status')
  if (!status.startsWith('> **Status / 状态 / 狀態**: Unreleased.') ||
      !status.includes(' / 尚未发布，') || !status.includes(' / 尚未發佈，')) {
    fail('Release notes status must be unreleased in all three languages')
  }

  const highlights = section(notes, '## Highlights / 亮点 / 亮點', /(?=^## )/m)
  const limitations = section(notes, '## Known limitations / 已知限制 / 已知限制', /(?=^## )/m)
  const upgrade = section(notes, '## Upgrade / 升级说明 / 升級說明', /(?=^## )/m)
  const headings = notes.split('\n').filter(line => line.startsWith('### '))
  for (const [locale, copy] of Object.entries(releaseNotesCopy)) {
    const title = `### ${locale}`
    if (headings.filter(line => line === title).length !== 3) fail(`Expected three ${locale} sections`)
    const localized = chapter => section(chapter, title, /(?=^### )/m)
    localized(highlights)
    const label = `${locale} Homebrew staging disclosure`
    const staging = exactlyOne(localized(limitations).split('\n').filter(line => line.startsWith('- **Homebrew Cask ')), label)
    for (const text of copy) requireText(staging, text, label)
    const steps = localized(upgrade)
    if (steps.match(/\d+\.\d+\.\d+ DMG/)?.[0] !== `${version} DMG`) {
      fail(`${locale} upgrade must name the ${version} DMG`)
    }
    requireText(steps, `\`Lumen_${version}_universal.dmg\``, `${locale} upgrade`)
    requireText(steps, `\`${version}\``, `${locale} upgrade`)
  }
}

function checkGuide(guide) {
  for (const text of [
    '[Assets · 发布资产 · 發佈檔案](../scripts/ci/release.py)',
    '[Homebrew](../Casks/lumen-finder.rb)',
  ]) {
    requireText(guide, text, 'Release guide contract')
  }
  for (const locale of Object.keys(releaseNotesCopy)) section(guide, `## ${locale}`, /(?=^## )/m)
  const rehearsal = section(guide, '## Local rehearsal · 本地演练 · 本機演練', /(?=^## )/m)
  for (const text of ['**unreleased**', '**尚未发布**', '**尚未發佈**']) {
    requireText(rehearsal, text, 'Local rehearsal')
  }
  const commands = [
    'python3 scripts/ci/release.py check',
    "python3 -B -m unittest discover -s scripts/ci -p 'test_*.py' -q",
    'node scripts/check-release.mjs',
  ]
  requireText(rehearsal, '```sh\n' + commands.join(' &&\n') + '\n```', 'Local rehearsal commands')
}

const cask = read('Casks/lumen-finder.rb')
const notes = markdown(`docs/release-notes-v${version}.md`)
const guide = markdown('docs/releasing.md')
checkCask(cask)
checkNotes(notes)
checkGuide(guide)

// Regression cases use in-memory edits only. Each must fail for the intended reason.
assert.throws(() => checkCask(cask.replace(/^  url "/m, '  # url "')), /Cask url/)
assert.throws(() => checkCask(cask + '\n  url :url'), /Cask url/)
assert.throws(() => checkCask(cask.replace(/^  sha256 /m, '  sha256 :no_check\n  sha256 ')), /Cask sha256/)
assert.throws(() => checkCask(cask.replace(`verifying the ${version}`, 'verifying the previous')), /staging disclosure/)
assert.throws(() => checkNotes(notes.replace('尚未发布', '已发布')), /Release notes status/)
assert.throws(() => checkNotes(notes.replace('尚未發佈', '已發佈')), /Release notes status/)
assert.throws(() => checkNotes(notes.replace('SHA-256 remains', 'SHA-256 was')), /English Homebrew/)
assert.throws(() => checkNotes(notes + '\n## Extra\n### English\n'), /three English sections/)
const staleUpgrade = notes.replace(/(## Upgrade[\s\S]*?### English[\s\S]*?)\d+\.\d+\.\d+ DMG/, '$1old DMG')
assert.throws(() => checkNotes(staleUpgrade), /English upgrade/)
const skippedCheck = guide.replace(/^node scripts\/check-release/m, '# node scripts/check-release')
assert.throws(() => checkGuide(skippedCheck), /rehearsal commands/)

console.log(`Release dry-run OK — Lumen ${version}, Cask staging notice and unreleased en/zh/zh-TW notes agree. SHA-256 format only. No real DMG verified.`)
