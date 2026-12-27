// Verify an installed Lumen CLI. Set LUMEN_BIN to override the default path.
// Run from the repository root with Node.js 22.7+.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

const source = readFileSync(new URL('../Cargo.toml', import.meta.url), 'utf8')
const expected = source.match(/\[workspace\.package\][\s\S]*?^version\s*=\s*"([^"]+)"/m)?.[1]
const candidates = [
  process.env.LUMEN_BIN,
  '/Applications/Lumen.app/Contents/MacOS/lumen',
].filter(Boolean)
if (!process.env.LUMEN_BIN) {
  const path = spawnSync('which', ['lumen'], { encoding: 'utf8' }).stdout?.trim()
  if (path) candidates.push(path)
}
const binary = candidates.find(existsSync)
const fail = message => { throw new Error(message) }
const run = (args, timeout = 15000) => {
  const result = spawnSync(binary, args, { encoding: 'utf8', timeout })
  if (result.error) fail(`${args.join(' ')}: ${result.error.message}`)
  return result
}

let scratch
try {
  if (!binary) fail('No Lumen CLI found. Install Lumen.app in /Applications or set LUMEN_BIN.')
  const version = run(['--version'])
  if (version.status !== 0 || version.stdout.trim() !== `lumen ${expected}`) {
    fail(`version check returned ${JSON.stringify(version.stdout.trim())}, expected lumen ${expected}`)
  }
  const help = run(['--help'])
  if (help.status !== 0 || !help.stdout.includes('lumen --version')) fail('--help did not return the CLI usage')

  scratch = mkdtempSync(join(tmpdir(), 'lumen-install-check-'))
  const db = join(scratch, 'index.db')
  const query = 'lumen-install-self-check'
  const json = run(['--db', db, '--json', 'search', '--', query])
  const response = JSON.parse(json.stdout)
  if (json.status !== 0 || !Array.isArray(response.hits) || typeof response.total !== 'number') {
    fail('--json search did not return the documented response shape')
  }
  const alfred = run(['--db', db, '--alfred', 'search', '--', query])
  const scriptFilter = JSON.parse(alfred.stdout)
  if (alfred.status !== 0 || scriptFilter.skipknowledge !== true || !Array.isArray(scriptFilter.items)) {
    fail('--alfred search did not return a valid Script Filter response')
  }
  console.log(`Lumen install self-check / Lumen 安装自检 / Lumen 安裝自檢 OK — ${binary}`)
  console.log(`version / 版本 / 版本 ${expected}; JSON search / JSON 搜索 / JSON 搜尋; Alfred Script Filter / Alfred 脚本过滤器 / Alfred 指令碼篩選器`)
} catch (error) {
  console.error(`Lumen install self-check failed / Lumen 安装自检失败 / Lumen 安裝自檢失敗: ${error.message}`)
  process.exitCode = 1
} finally {
  if (scratch) rmSync(scratch, { recursive: true, force: true })
}
