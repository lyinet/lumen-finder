// Browser-only fixture search. Native windows always use lumen-core.
import { isExpression, parseExpression } from './query-expression.js'
import { taggedPaths } from './file-tags-preview.js'
import { documentExcerpt } from './content-search.js'
import { fold } from './common.js'
import { conditionFilter, groupIssue, isSetGroup, previewBuiltins } from './collection-conditions.js'
import { readFilter, tokensFor } from './query-syntax.js'

const plain = text => Array.from(text.normalize('NFC'), fold).join('')
// Only the Han characters used in sample titles. The native index gets
// full syllables and initials from the Rust pinyin crate.
const syllables = new Map(`
一yi 三san 业ye 个ge 书shu 事shi 产chan 京jing 人ren 件jian 价jia 份fen 会hui 伦lun 体ti 保bao 健jian 全quan 典dian 内nei 册ce
冬dong 准zhun 划hua 则ze 初chu 务wu 动dong 劳lao 包bao 北bei 协xie 单dan 历li 原yuan 发fa 史shi 合he 同tong 名ming 告gao 周zhou 咖ka
品pin 售shou 啡fei 备bei 复fu 夜ye 天tian 婚hun 字zi 季ji 定ding 宝bao 审shen 客ke 家jia 小xiao 屋wu 屏ping 幌huang 年nian 底di 度du
庭ting 归gui 录lu 总zong 截jie 户hu 房fang 扫sao 护hu 报bao 据ju 描miao 提ti 播bo 收shou 数shu 文wen 旅lu 明ming 景jing 晴qing 曲qu
最zui 月yue 服fu 期qi 札zha 材cai 杰jie 板ban 案an 档dang 检jian 模mo 樱ying 樽zun 次ci 毕bi 求qiu 汇hui 河he 海hai 清qing 演yan
照zhao 片pian 版ban 牌pai 白bai 盘pan 目mu 相xiang 礼li 票piao 祭ji 福fu 租zu 程cheng 稿gao 笔bi 第di 答da 签qian 简jian 算suan
类lei 素su 絮xu 终zhong 结jie 置zhi 花hua 融rong 行xing 计ji 议yi 记ji 论lun 设she 证zheng 试shi 说shuo 读du 赁lin 资zi 走zou 路lu
身shen 辩bian 运yun 道dao 都dou 销xiao 险xian 雪xue 需xu 面mian 音yin 项xiang 预yu
`.trim().split(/\s+/).map(pair => [pair[0], pair.slice(1)]))
const keys = new WeakMap()
function fields(f) {
  if (keys.get(f)?.sourceName !== f.name) {
    const name = plain(f.name), stem = name.replace(/\.[^.]+$/, '')
    const py = Array.from(stem.replace(/[^\p{L}\p{N}]/gu, ''), c => syllables.get(c) || c)
    const pinyin = /\p{Script=Han}/u.test(stem) ? py.join('') + ' ' + py.map(p => p[0]).join('') : ''
    keys.set(f, { sourceName: f.name, name, stem, pinyin, parent: f.parent.normalize('NFC').toLowerCase() })
  }
  return keys.get(f)
}

// Match the separators and overlapping occurrences in lumen-core.
const separator = /[\p{White_Space}_.()\[\]{}–—（）【】-]/u
function wholeComponent(name, word) {
  if (!word) return false
  for (let start = name.indexOf(word); start !== -1; start = name.indexOf(word, start + 1)) {
    const end = start + word.length
    if ((!start || separator.test(name[start - 1])) && (end === name.length || separator.test(name[end]))) return true
  }
  return false
}

function setFilter(group, nowMs) {
  if (groupIssue(group)) return () => false
  const [left, right] = group.conditions.map(row => {
    if (row.field === 'builtin') return file => previewBuiltins.get(row.id).test(file.name)
    const rule = previewSearch(row, nowMs)
    return (file, content) => rule.matchKind(file) && rule.matchFilters(file) && rule.matchText(file, content)
  })
  if (group.mode === 'union') return (f, c) => left(f, c) || right(f, c)
  if (group.mode === 'difference') return (f, c) => left(f, c) && !right(f, c)
  return (f, c) => left(f, c) && right(f, c)
}

export function previewSearch(req, nowMs = Date.now()) {
  const terms = [], names = [], filters = [], exts = new Set(), kinds = new Set(req.kinds)
  const combined = isSetGroup(req.group) && setFilter(req.group, nowMs)
  if (req.group !== undefined && !combined) filters.push(conditionFilter(req.group))
  const expression = isExpression(req.query)
  for (const token of expression ? [] : tokensFor(req.query)) {
    const filter = readFilter(token, nowMs)
    if (!filter || filter.error) {
      if (token.value) terms.push(req.text_match ? token.value : token.value.toLowerCase())
      continue
    }
    const { field, value: v, range } = filter
    if (field === 'kind') kinds.add(v)
    else if (field === 'name') names.push(v.toLowerCase())
    else if (field === 'ext') exts.add(v)
    else if (field === 'folder') filters.push(f => fields(f).parent.includes(v))
    else if (field === 'size') filters.push(f => f.size >= range[0] && f.size <= range[1])
    else if (field === 'date') filters.push(f => f.mtime >= range[0] && f.mtime < range[1])
    else if (field === 'cloud') {
      const id = /^(any|all|yes|全部|任意|是)$/.test(v) ? 'any' : /^(none|no|否|无|無)$/.test(v) ? 'none'
        : /^(google|google[- ]?drive|谷歌)$/.test(v) ? 'gdrive' : v
      filters.push(f => {
        const service = f.provider?.id || (f.parent.startsWith('/Users/lin/Dropbox/') ? 'dropbox' : '')
        return id === 'none' ? !service : id === 'any' ? !!service : service === id
      })
    }
  }
  const excerpt = req.text_match && documentExcerpt(terms, req.text_match)
  const words = [...terms, ...names].map(plain), phrase = words.join(' ')
  if (words.some(w => !w || w.includes('\0'))) filters.push(() => false)
  function tier(f, word) {
    const { name, pinyin, parent } = fields(f)
    if (name.startsWith(word)) return 1
    if (name.includes(word)) return 2
    if (pinyin.includes(word)) {
      const forms = pinyin.split(' ')
      return forms.includes(word) ? 3 : forms.some(s => s.startsWith(word)) ? 4 : 5
    }
    return parent.includes(word) ? 6 : 7
  }
  function compile(node) {
    if (node.items) {
      const children = node.items.map(compile)
      if (node.op === 'OR') return (f, c) => children.some(test => test(f, c))
      return (f, c) => children.every(test => test(f, c)) !== (node.op === 'NOT')
    }
    const { field, value } = node
    if (field === 'tag') {
      const paths = taggedPaths(value.trim())
      return f => paths.has(f.path)
    }
    const normal = value.normalize('NFC')
    if (field === 'content') {
      const match = documentExcerpt([normal], {})
      return (f, c) => c && !!match(f)
    }
    if (field === 'word' || field === 'name') {
      const word = plain(normal)
      return (f, c) => !!word && (field === 'name' ? tier(f, word) <= 5
        : tier(f, word) < 7 || c && plain(f.text || '').includes(word))
    }
    const rule = readFilter({ value: field + ':' + normal, closed: true }, nowMs)
    if (field === 'ext') return f => f.ext === rule.value
    const [min, max] = rule.range
    return field === 'size' ? f => f.size >= min && f.size <= max : f => f.mtime >= min && f.mtime < max
  }
  let evaluate
  if (expression) {
    let root
    try { root = parseExpression(req.query) } catch { filters.push(() => false) }
    if (root) evaluate = compile(root)
  }
  const ranks = new WeakMap()
  function rank(f) {
    if (ranks.has(f)) return ranks.get(f)
    const { name, stem } = fields(f)
    let worst = 0, sum = 0, components = 0
    if (name !== phrase && stem !== phrase) {
      for (const word of words) {
        const t = tier(f, word)
        worst = Math.max(worst, t)
        sum += t
        if (t <= 2 && wholeComponent(name, word)) components++
      }
    }
    const result = { worst, sum, components }
    ranks.set(f, result)
    return result
  }
  return {
    terms, excerpt,
    matchKind: f => !kinds.size || kinds.has(f.kind),
    matchFilters: f => (!exts.size || exts.has(f.ext)) && filters.every(test => test(f)) && names.every(n => tier(f, plain(n)) <= 5),
    matchText: (f, content) => (!evaluate || evaluate(f, content)) && (!combined || combined(f, content)) &&
      (excerpt ? content && !!excerpt(f) : terms.every(t => tier(f, plain(t)) < 7 || (content && plain(f.text || '').includes(plain(t))))),
    compare(a, b) {
      const x = rank(a), y = rank(b)
      return x.worst - y.worst || x.sum - y.sum || y.components - x.components || b.mtime - a.mtime || a.id - b.id
    },
  }
}
