import type { FieldKey } from './types'
import { normalizeDate } from './types'
import { normalizeCommonPlace } from './places'

/**
 * 从 OCR 全文中按中文标签启发式提取字段。
 * 覆盖海员证、护照资料页、适任证书、健康证等常见版式。
 */

interface Rule {
  key: FieldKey
  patterns: RegExp[]
  post?: (v: string) => string
}

const CN = '[\\u4e00-\\u9fff·]{2,6}'

/** 日期字段：归一化后必须是合法 YYYY-MM-DD（月/日范围校验，防止 "2024-14-03" 这类错位），否则视为识别噪声丢弃 */
const asDate = (v: string): string => {
  const n = normalizeDate(v)
  const m = n.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!m) return ''
  const mo = Number(m[2])
  const d = Number(m[3])
  const date = new Date(Number(m[1]), mo - 1, d)
  return date.getFullYear() === Number(m[1]) && date.getMonth() === mo - 1 && date.getDate() === d ? n : ''
}

const RULES: Rule[] = [
  {
    key: 'name',
    patterns: [
      new RegExp(`姓名[:：\\s]*(${CN})`),
      new RegExp(`持证人[:：\\s]*(${CN})`),
    ],
    // 过滤误抓的印刷词（如「签名」「予以通行证」被 OCR 串行后抓进姓名栏）
    post: (v) => (/签名|通行|证件|共和|有效|签发|海事|护照|海员|出生|国籍/.test(v) ? '' : v),
  },
  {
    key: 'nameEn',
    patterns: [
      /(?:拼音|英文姓名|姓名拼音|Name)[:：\s]*([A-Z][A-Z\s,\/]{2,40})/,
      /\b([A-Z]{2,12}\/[A-Z]{2,20})\b/,
    ],
    // 双语标签带斜杠（"JENIS/TYPE"、"BERLAKU/DATEOFEXPIRY"）会被斜杠规则误抓成姓名，按标签词拒绝
    post: (v) => {
      const t = v.replace(/\//g, ' ').replace(/\s+/g, ' ').trim()
      return /JENIS|TYPE|LENGKAP|FULLNAME|BERLAKU|EXPIRY|DATEOF|KELAMIN|SEX|NAMA|PASPOR|PASSPORT|NEGARA|COUNTRY|WARGA/i.test(t) ? '' : t
    },
  },
  {
    key: 'gender',
    patterns: [/性别[:：\s]*(男|女)/, /\b(男|女)\s*[\/|]\s*[MF]\b/, /Sex[:：\s]*(M|F)\b/i],
    post: (v) => (v === 'M' ? '男' : v === 'F' ? '女' : v),
  },
  {
    key: 'birthDate',
    patterns: [
      /出生日期[:：\s]*([0-9年月日\-./\s]{6,24})/,
      /(?:Date of Birth|DOB)[:：\s]*([0-9A-Za-z\-./\s]{6,24})/i,
    ],
    post: asDate,
  },
  {
    key: 'nationality',
    patterns: [/国籍[:：\s]*([\u4e00-\u9fff]{2,6})/, /Nationality[:：\s]*([A-Z]{2,20})/i],
    post: (v) => (v.toUpperCase() === 'CHINESE' ? '中国' : v),
  },
  {
    key: 'docType',
    patterns: [
      /(台湾居民来往大陆通行证|台胞证|港澳居民来往内地通行证|回乡证|海员证|普通护照|公务护照|外交护照|护照|适任证书|培训合格证|健康证明)/,
    ],
  },
  {
    key: 'docNumber',
    patterns: [
      /(?:证件号码|证件号|护照号码|护照号|海员证号码|海员证号|证书编号|证书号码|号码)[:：\s]*([A-Z0-9][A-Z0-9-]{4,17})/i,
      /(?:Passport No|Document No|Book No|No\.)[:：\s]*([A-Z0-9][A-Z0-9-]{4,17})/i,
    ],
    // 证件号必然含数字；纯字母（如 OCR 把花纹读成 DAAMOMSON）是噪声，拒绝以让兜底规则接管
    post: (v) => (/\d/.test(v) ? v.toUpperCase() : ''),
  },
  {
    key: 'rank',
    patterns: [
      /(?:拟任职务|申请职务|职务|船上职务|职名)[:：\s]*([A-Za-z\u4e00-\u9fff]{2,12})/,
      /Rank[:：\s]*([A-Za-z\s]{2,15})/i,
    ],
  },
  {
    key: 'issueDate',
    patterns: [
      /签发日期[:：\s]*([0-9年月日\-./\s]{6,24})/,
      /(?:Date of Issue|Issued on)[:：\s]*([0-9A-Za-z\-./\s]{6,24})/i,
    ],
    post: asDate,
  },
  {
    key: 'expiryDate',
    patterns: [
      /有效期(?:至|限)[:：\s]*([0-9年月日\-./\s]{6,24})/,
      /(?:Date of Expiry|Valid until|Expiry)[:：\s]*([0-9A-Za-z\-./\s]{6,24})/i,
    ],
    post: asDate,
  },
  {
    key: 'issuingAuthority',
    patterns: [
      /签发(?:机关|机构|单位)[:：\s]*([^\n]{2,30})/,
      /(?:Issuing Authority|Authority)[:：\s]*([^\n]{2,40})/i,
    ],
    post: (v) => v.trim(),
  },
  {
    key: 'birthPlace',
    patterns: [
      /出生(?:地|地点)[:：\s]*([^\n]{2,20})/,
      /(?:Place of Birth)[:：\s]*([^\n]{2,30})/i,
    ],
    // 含数字说明吞并了相邻的出生日期行（如 "06 JUL 1984 LM PEMALANG"），宁可留空不可填错；
    // 纯标签值（"Placeof birth"）同样拒绝，交给空间对齐兜底
    post: (v) => {
      const t = v.trim()
      if (/\d/.test(t) || isLabelLine(t)) return ''
      return t
    },
  },
]

/** OCR 文本归一化：
 * 1. 中文 OCR 常在字间插入空格（"证 件 号 码"、"1985 年 03 月"），消除行内空格（保留换行）
 * 2. 同一行排布的多个字段（"姓名：张三 性别：男"），在标签前补换行，防止值跨字段吞并
 */
const KNOWN_LABELS = ['姓名', '持证人', '拼音', '英文姓名', '性别', '出生日期', '国籍', '证件类型', '证件号码', '证件号', '护照号码', '海员证号码', '证书编号', '职务', '拟任职务', '申请职务', '签发日期', '有效期至', '有效期', '签发机关', '签发机构', '签发地点', '出生地']

function normalizeOcrText(text: string): string {
  let t = text
    .replace(/(?<=[\u4e00-\u9fff])[ \t]+(?=[\u4e00-\u9fff·])/g, '')
    .replace(/(?<=[0-9年月日])[ \t]+(?=[0-9年月日])/g, '')
  t = t.replace(new RegExp(`(${KNOWN_LABELS.join('|')})(?=[ \\t]*[:：])`, 'g'), '\n$1')
  return t.replace(/[ \t]+/g, ' ')
}

// 调试钩子：逐层排查版式修正
;(window as unknown as { __dbg?: unknown }).__dbg = { valueLineBelow, isLabelLine, asDate }

export function extractFields(
  text: string,
  lines?: { text: string; box?: { x: number; y: number; width: number; height: number } }[],
): Partial<Record<FieldKey, string>> {
  const out: Partial<Record<FieldKey, string>> = {}
  const flat = normalizeOcrText(text)
  for (const rule of RULES) {
    for (const p of rule.patterns) {
      const m = flat.match(p)
      if (m && m[1]) {
        const v = (rule.post ? rule.post(m[1]) : m[1]).trim()
        if (v) {
          out[rule.key] = v
          break
        }
      }
    }
  }
  fixupTravelPermit(flat, out)
  // 中国护照两栏版式：标签与值分行，纯文本正则会错取相邻字段的值（签发机关/出生地常错位），
  // 有坐标数据时用空间对齐修正
  if (lines?.some((l) => l.box)) {
    const compact = flat.replace(/\s+/g, '')
    if (/台胞证|通行证|回乡证/.test(compact)) fixupByLayout(lines, out, false)
    else if (/护照|海员证|SEAFARER/i.test(compact)) fixupByLayout(lines, out, true)
    else if (/PASPOR|PASSPORT/i.test(compact)) fixupForeignLayout(lines, out)
  }
  if (out.birthPlace) out.birthPlace = normalizeCommonPlace(out.birthPlace)
  if (out.issuingAuthority) out.issuingAuthority = normalizeCommonPlace(out.issuingAuthority)
  return out
}

/* ---------- 两栏版式（中国护照/台胞证）：按坐标空间对齐修正字段 ---------- */

/** 全部中文标签（含护照独有的「签发地点」——它不是签发机关，必须区分开） */
const ALL_CN_LABELS = [...KNOWN_LABELS, '签发地点', '持证人签名', '类型', '国家码']

function isLabelLine(t: string): boolean {
  const c = t.replace(/\s+/g, '')
  if (ALL_CN_LABELS.some((k) => c.includes(k))) return true
  // 标签残片（OCR 把「签发机关」读成「签发机」）：纯中文且是某标签的前缀，也按标签处理
  if (/^[一-鿿·]{2,7}$/.test(c) && ALL_CN_LABELS.some((k) => k.startsWith(c))) return true
  // 英文标签：OCR 常丢空格、I/l 形近误读，压缩成纯大写字母后按前缀判断
  const en = t.toUpperCase().replace(/[^A-Z]/g, '')
  if (/^(TYPE|COUNTRY|PASSPORT|NAME|SEX|NATIO|DATE|PLACE|AUTHO|HOLDER|SIGNAT|SURNAME|GIVEN|BEARER|KELAMIN|XELAMIN|TGL|TEMPAT|NAMA|KEWARGA|KANTOR|NGAY|GIOI|SSUNG|SSIING|ISSU|PASPOR)/.test(en)) return true
  // 强标签词（机关/办公室类），前缀被读烂时也认（"SSUNNGOFFICE"）
  return /(OFFICE|OFFLCE|OFFIC|AUTHORITY|MENGELUAR|KANTOR|BERLAKU)/.test(en)
}

interface LayoutLine {
  text: string
  box?: { x: number; y: number; width: number; height: number }
}

/**
 * 取标签对应的值所在的文本行：优先同一行标签右侧的剩余文字；否则取标签正下方
 * （水平重叠、垂直最近）的第一个非标签行。模拟「标签在上、值在下」的固定版式。
 * 中文标签可能被 OCR 读烂（"月 0 Date of ssue"），此时用英文标签 enRe 兜底定位。
 */
function valueLineBelow(
  lines: LayoutLine[],
  labelRe: RegExp,
  opts: { enRe?: RegExp; allowSameLine?: boolean; skipCaps?: boolean; valueRe?: RegExp; lastLabel?: boolean } = {},
): LayoutLine | null {
  const { enRe, allowSameLine = true, skipCaps = true, valueRe, lastLabel = false } = opts
  const withBox = lines.filter((l) => l.box) as (LayoutLine & { box: NonNullable<LayoutLine['box']> })[]
  // 双语标签常被 OCR 劈成同一行的左右两片（"EMPATCAHIR" + "PIACEOEGFRTH"），值在右片正下方；
  // lastLabel=true 时取同一行最右侧的标签碎片，保证「正下方同列」命中真值而非左列字段
  const findLabel = (re: RegExp, compact: boolean) => {
    const hits = withBox.filter((l) => l.text.trim() !== '' && re.test(compact ? l.text.replace(/\s+/g, '') : l.text.toUpperCase()))
    if (!lastLabel || hits.length < 2) return hits[0]
    const firstY = hits[0].box.y
    const sameRow = hits.filter((h) => Math.abs(h.box.y - firstY) < hits[0].box.height * 1.5)
    return sameRow.sort((a, b) => b.box.x - a.box.x)[0]
  }
  const compactOf = (s: string) => s.replace(/\s+/g, '')
  const label =
    // 空文本行不参与标签匹配（/$^/ 这类"永不匹配"正则对空串反而成立，会误锚定到空行）
    findLabel(labelRe, true) ?? (enRe ? findLabel(enRe, false) : undefined)
  if (!label) return null
  // 同一行内标签后还有内容 → 是「标签 值」粘连行（在压缩文本上剥标签，OCR 插入的空格不影响）
  if (allowSameLine) {
    const sameLine = compactOf(label.text).replace(labelRe, '').replace(/^[：:]+/, '').trim()
    // 标签同行右侧的纯拉丁串多半是对应的英文标签（"姓名Name"→"Name"），不是值
    const latinOnly = (sameLine.match(/[A-Za-z]/g) ?? []).length >= 3 && !/[一-鿿]/.test(sameLine) && !/\d/.test(sameLine)
    if (sameLine && !isLabelLine(sameLine) && !latinOnly && sameLine.length >= 2) return { text: sameLine, box: label.box }
  }
  const lb = label.box
  const below = withBox
    .filter((l) => {
      if (l === label) return false
      const b = l.box
      if (b.y < lb.y + lb.height * 0.5) return false // 必须在标签下方
      const overlap = Math.min(lb.x + lb.width, b.x + b.width) - Math.max(lb.x, b.x)
      const xOk = overlap > 0.25 * Math.min(lb.width, b.width) || Math.abs(b.x - lb.x) < Math.max(lb.width * 1.6, 60)
      return xOk
    })
    .sort((a, b) => {
      // 与标签真实同列（水平重叠）的候选优先；左栏签名等干扰行只在同列无候选时才兜底
      const ov = (x: NonNullable<LayoutLine['box']>) =>
        Math.min(lb.x + lb.width, x.x + x.width) - Math.max(lb.x, x.x) > 0.25 * Math.min(lb.width, x.width)
      const d = Number(ov(b.box)) - Number(ov(a.box))
      return d !== 0 ? d : a.box.y - b.box.y
    })
  for (const c of below) {
    const t = c.text.trim()
    if (!t) continue
    if (isLabelLine(t)) continue // 跳过英文标签行和下一个字段的中文标签
    // 紧贴中文标签下方的全大写行是英文标签（OCR 严重误读时 isLabelLine 会漏判，如 DATEOFISSUE→Daae0FlSSUE）；
    // 外国证件的值本身就是全大写拉丁文（PEMALANG），此时 skipCaps=false 不能跳
    if (skipCaps) {
      const letters = (t.match(/[A-Za-z]/g) || []).length
      const digits = (t.match(/\d/g) || []).length
      const nearBelow = c.box.y - (lb.y + lb.height) < lb.height * 1.6
      if (nearBelow && letters >= 3 && letters > digits * 2 && !/[一-鿿]/.test(t)) continue
    }
    // 值形状约束（如日期字段）：标签被劈成两行时，残片（"OFIS"）会被跳过，继续向下找真正的值
    if (valueRe && !valueRe.test(t)) continue
    return c
  }
  return null
}

/** 两栏版式字段空间修正（中国护照全量字段；台胞证只修签发机关，其余字段有专属逻辑） */
function fixupByLayout(lines: LayoutLine[], out: Partial<Record<FieldKey, string>>, full: boolean) {
  const take = (labelRe: RegExp, opts?: { enRe?: RegExp; allowSameLine?: boolean }): string =>
    valueLineBelow(lines, labelRe, opts)?.text.trim() ?? ''

  // 签发机关：正则版常把「签发地点」标签本身或地点值抓进来，空间对齐最可靠
  // 海员证的标签常被误读（"签发机 Authonily" 丢了「关」），放宽到「签发机」前缀
  const auth = take(/签发机[关构]?|签发机构|发机关/, { enRe: /AUTH|AUHO/ })
  if (auth && !isLabelLine(auth)) {
    // 台胞证的机关与签发地点可能粘成一行；暗光扫描偶发「管理局」漏「局」，按法定机关全称容错
    const m = auth.match(/.*?(?:管理局|公安局|移民管理局|海事局|出入境管理)/)
    out.issuingAuthority = (m ? m[0] : auth).replace(/出入境管理$/, '出入境管理局').trim()
  }

  if (!full) return

  // 护照/海员证的值固定印在标签正下方，跳过同行取值（剥标签残留会误判）；
  // 中文标签可能被 OCR 读烂（"月 0 Date of ssue"、"盒发日期"），每个字段都带英文锚点兜底
  const below = (labelRe: RegExp, enRe?: RegExp): string =>
    valueLineBelow(lines, labelRe, { enRe, allowSameLine: false })?.text.trim() ?? ''

  const birth = below(/出生[日白]?期/, /^(?!.*PLACE).*(BIRTH|BITH)/)
  if (birth && asDate(birth)) out.birthDate = asDate(birth)
  const issue = below(/[签盛盒]?发[日白]期/, /^(?!.*PLACE).*(SSUE\b|ISUE\b)/)
  if (issue && asDate(issue)) out.issueDate = asDate(issue)
  const expiry = below(/有效期/, /EXP/)
  if (expiry && asDate(expiry)) out.expiryDate = asDate(expiry)

  const bpRaw = below(/出[生主]地/, /PLACE/)
  // 海员证的出生地值为「广东/GUANGDONG」中英粘连，优先取中文部分
  const bpCjk = bpRaw.match(/[一-鿿]{2,6}/)
  if (bpCjk && !isLabelLine(bpCjk[0])) out.birthPlace = bpCjk[0]
  else if (bpRaw && !/\d/.test(bpRaw) && !isLabelLine(bpRaw)) out.birthPlace = bpRaw

  const gender = below(/性别/)
  const gm = gender.match(/[男女MF]/)
  if (gm) out.gender = gm[0] === 'M' ? '男' : gm[0] === 'F' ? '女' : gm[0]

  const nat = below(/国籍/)
  if (nat && !isLabelLine(nat)) {
    const cn = nat.replace(/[^一-鿿]/g, '')
    if (cn.length >= 2 && cn.length <= 6) out.nationality = cn
  }

  const doc = below(/海员证号码|护照号码|护照号/)
  const dm = doc.toUpperCase().match(/[A-Z0-9]{7,12}/)
  if (dm && /\d/.test(dm[0])) out.docNumber = dm[0]

  // 姓名：标签下方首个纯中文行；再下一行纯拉丁字母的是拼音名（海员证为 "WU,ZHUYUAN" 带逗号）
  const nameLine = valueLineBelow(lines, /姓名/, { allowSameLine: false })
  if (nameLine?.box) {
    const pure = nameLine.text.replace(/[^一-鿿·]/g, '')
    if (pure.length >= 2 && pure.length <= 6 && !isLabelLine(nameLine.text)) out.name = pure
    if (!out.nameEn) {
      const nb = nameLine.box
      const latin = lines
        .filter((l) => l.box && l.box.y > nb.y + nb.height * 0.5 && Math.abs(l.box.x - nb.x) < 60)
        .sort((a, b) => a.box!.y - b.box!.y)
        .map((l) => l.text.trim())
        .find((t) => /^[A-Z][A-Z\s,]{2,30}$/.test(t) && !isLabelLine(t))
      if (latin) out.nameEn = latin.replace(/[,，]/g, ' ').replace(/\s+/g, ' ').trim()
    }
  }
  // 姓名标签整行读丢（"姓名/Name"→"[la"）时：姓名版式固定为「整行纯中文名 + 正下方拼音行」，
  // 扫这个相邻对兜底（不依赖机读区，extractFields 阶段机读区结果还没合并进来）
  if (!out.name) {
    const withBox = lines.filter((l) => l.box) as (LayoutLine & { box: NonNullable<LayoutLine['box']> })[]
    for (const cn of withBox) {
      if (!/^[\s一-鿿·]+$/.test(cn.text)) continue // 必须整行纯中文
      const pure = cn.text.replace(/[^一-鿿·]/g, '')
      if (pure.length < 2 || pure.length > 4 || isLabelLine(cn.text)) continue
      const cb = cn.box
      const latin = withBox.find(
        (l) =>
          l.box.y > cb.y &&
          l.box.y - (cb.y + cb.height) < cb.height * 1.8 &&
          Math.abs(l.box.x - cb.x) < 80 &&
          /^[A-Z][A-Z,·\s]{3,29}$/.test(l.text.trim()) &&
          !isLabelLine(l.text),
      )
      if (latin) {
        out.name = pure
        if (!out.nameEn) out.nameEn = latin.text.trim().replace(/[,，]/g, ' ').replace(/\s+/g, ' ')
        break
      }
    }
  }
}

/**
 * 外国护照（东南亚专项：印尼/越南/缅甸/泰国/菲律宾等）版式修正：
 * 标签为本国语+英语双语且 OCR 误读率高，用放宽的多语种锚点定位，取标签正下方的值。
 * 锚点来自真实误读语料，如：
 * - 签发日期：DATEOFSSUE / DATEOF ISSLE / TGLPENGELUARA（截断）/ Ngay cap（越南语）
 * - 出生日期：DATEOF BIRTW / BATEOFRIRFH / ZOAEOFBRTH / TGL LAHIR（印尼语）/ Ngay sinh（越南语）
 * - 有效期：TGL HABIS BERLAKU（印尼语）/ DATE OFEAPIRC / Ngay hét hạn（越南语）
 * - 出生地：TEMPAT LAHIR（印尼语，常被读成 EMEPATLAHRI / EMPATCAHIR / XPTaceofbirth）
 * - 签发机关：KANTOR YANG MENGELUARKAN（印尼语，常被读碎成 NGEISNRKAN 等）
 * 原则：只补空字段——机读区与通用正则已取到的值不覆盖。
 */
function fixupForeignLayout(lines: LayoutLine[], out: Partial<Record<FieldKey, string>>) {
  // 外国护照的值多为全大写拉丁文（PEMALANG），关掉「全大写=英文标签」的跳过规则
  const below = (enRe: RegExp, valueRe?: RegExp, lastLabel = false): string =>
    valueLineBelow(lines, /(?!)/, { enRe, allowSameLine: false, skipCaps: false, valueRe, lastLabel })?.text.trim() ?? ''
  // 日期值形状：23JAN2024 / 16 JUN 2023 / 14/03/2024 / 2024-09-04
  const DATE_VALUE = /(\d{1,2}\s*[.\-/]?\s*[A-Z0-9]{2,4}\s*[.\-/]?\s*\d{2,4}|\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}|\d{4}[.\-\/]\d{1,2}[.\-\/]\d{1,2})/i
  // 「出生地」标签护卫：出生日期/签发日期的锚点不能吃到 PLACE/TEMPAT/EMEPAT/NOI 行
  const NOT_PLACE = /^(?!.*(PLACE|PIACE|TEMPAT|EMEPAT|EMPAT|NOI))/

  if (!out.issueDate) {
    const v = below(new RegExp(NOT_PLACE.source + '.*((SSUE|ISSLE|ISSE|ISUE|SSLE|SSUF)\\b|PENGEL|NGAY ?CAP)', 'i'), DATE_VALUE)
    if (v && asDate(v)) out.issueDate = asDate(v)
  }
  if (!out.expiryDate) {
    const v = below(/EXP|EXH|AXP|BERAKU|BERANKU|BERLAKU|HABIS|LHASIS|HET ?HAN|VALID/i, DATE_VALUE)
    if (v && asDate(v)) out.expiryDate = asDate(v)
  }
  if (!out.birthDate) {
    const v = below(new RegExp(NOT_PLACE.source + '.*(BIRTH|BIRH|BIRFH|BIRT\\b|BRTH|SIRTR|RIRFH|LAHIR|LAHTR|SINH)', 'i'), DATE_VALUE)
    if (v && asDate(v)) out.birthDate = asDate(v)
  }
  // 地名/机关值形状：纯拉丁词（PEMALANG、CUC QUAN LY...）；性别值（L/M、P/F）、机读区行、注册号都不符合
  const LATIN_VALUE = /^(?![LMFP]\s*[\/|]?\s*[LMFP]?$)[A-Za-z][A-Za-z\s.'-]{2,40}$/
  // 值列里可能混入其他字段的标签残片（如有效期标签 TGL HABIS 误读成 LHASIS 落在出生地列下方），
  // 值必须不像任何字段标签，否则会把邻列标签当值吃掉（p19 出生地→LHASIS 的回归）
  const LABELISH =
    /LHASIS|HABIS|BERAKU|BERANKU|BERLAKU|\bEXP|EXH\b|SSUE|ISSLE|ISSE\b|ISUE|SSLE|SSUF|PENGE|NGAY ?CAP|BIRTH|BIRH|BIRFH|BRTH|SIRTR|RIRFH|LAHIR|LAHTR|SINH|SEX|KELAMIN|PLACE|PIACE|XPTACE|PTACE|TEMPAT|EMEPAT|EMPAT|NOI ?SIN|NOREG|MENGELUARK|NGELUARK|NGEISNRK|KANTOR|SSUNGOFF|SSIING|ISSUING|AUTH|COQUAN|VALID|HET ?HAN/i
  // 注意：否定预查必须把整个分支组包起来 (?!.*(?:A|B))，写成 (?!.*A|B) 时 .* 只绑第一个分支，其余分支退化成「行首匹配」而失效
  const LATIN_NOT_LABEL = new RegExp('^(?!.*(?:' + LABELISH.source + '))' + LATIN_VALUE.source.slice(1), 'i')

  if (!out.birthPlace) {
    const v = below(/PLACE ?OF ?B|PIACE|XPTACE|PTACE ?OF|LACE ?OF ?B|TEMPAT ?LAH|EMEPAT|EMPAT ?CAH|NOI ?SIN/i, LATIN_NOT_LABEL, true)
    const t = v.replace(/[/|].*$/, '').trim()
    if (t && !/\d/.test(t) && !isLabelLine(t)) out.birthPlace = t
  }
  if (!out.issuingAuthority) {
    const v = below(/MENGELUARK|NGELUARK|NGEISNRK|KANTOR|SSUNGOFF|SSIING|ISSUING|AUTH|COQUAN/i, LATIN_NOT_LABEL)
    if (v && !/\d/.test(v) && !isLabelLine(v)) out.issuingAuthority = v.trim()
  }

  /* ---------- 几何兜底：东南亚护照字段网格固定，不依赖标签文字（标签可能整行读烂） ----------
   * 印尼/马来网格（实测 11 页一致）：出生日期 | 性别 | 出生地 同一行三栏；
   * 下一行 签发日期 | 有效期；最底行 注册号 | 签发机关（右栏最低拉丁值）。
   * 越南网格：出生地在出生日期值正下方同列；签发机关在页首 ISSUING AUTHORITY 下（锚点已覆盖）。
   * 行定位基准日期取自机读区（最可靠），机读区不可用时退回锚点已取到的日期。 */
  const geo = lines.filter((l) => l.box) as (LayoutLine & { box: NonNullable<LayoutLine['box']> })[]
  if (geo.length && (!out.birthPlace || !out.issuingAuthority || !out.issueDate)) {
    const yc = (l: (typeof geo)[number]) => l.box.y + l.box.height / 2
    const pageW = Math.max(...geo.map((l) => l.box.x + l.box.width))
    // 机读区第二行：国籍码(3字母) + 出生日期(6位) + 校验位 + 性别 + 有效期(6位)
    const mrzLine = geo.map((l) => l.text.replace(/\s/g, '')).find((t) => /[A-Z]{3}\d{6}\d[MF<]\d{6}/.test(t))
    const mm = mrzLine?.match(/[A-Z]{3}(\d{6})\d[MF<](\d{6})/)
    const ymd6 = (s: string, isBirth: boolean) => {
      const yy = +s.slice(0, 2)
      // 出生日期按 25 年阈值猜世纪（船员 1960s-2000s），有效期必为未来年份
      const yyyy = isBirth ? (yy > 25 ? 1900 + yy : 2000 + yy) : yy > 50 ? 1900 + yy : 2000 + yy
      return `${yyyy}-${s.slice(2, 4)}-${s.slice(4, 6)}`
    }
    const visualDates = geo.filter((l) => asDate(l.text)).sort((a, b) => yc(a) - yc(b))
    // 小图可能只读到第一行 MRZ：出生地取首行日期；有效期取最晚日期，避免同一行基线抖动影响排序
    const birthYmd = out.birthDate ?? (mm ? ymd6(mm[1], true) : visualDates[0] ? asDate(visualDates[0].text) : undefined)
    const visualYmd = visualDates.map((l) => asDate(l.text)).filter(Boolean).sort()
    const expiryYmd = out.expiryDate ?? (mm ? ymd6(mm[2], false) : visualYmd[visualYmd.length - 1])
    const dateLineOf = (ymd?: string) =>
      ymd ? geo.filter((l) => DATE_VALUE.test(l.text)).find((l) => asDate(l.text) === ymd) : undefined
    const latinOk = (t: string) => LATIN_NOT_LABEL.test(t.trim()) && !/\d/.test(t) && !isLabelLine(t)

    // 印尼护照的签发日期与有效期固定同一行；即使标签整行漏读，也能凭 MRZ 有效期定位左栏签发日期
    if (!out.issueDate && expiryYmd) {
      const paired = geo
        .map((l) => l.text.match(/\d{1,2}\s*[A-Z]{3}\s*\d{4}/gi))
        .find((d) => d?.length === 2 && asDate(d[1]) === expiryYmd)
      if (paired) out.issueDate = asDate(paired[0])
      const ev = dateLineOf(expiryYmd)
      const issue = ev && geo
        .filter((l) => l.box.x + l.box.width < ev.box.x && Math.abs(yc(l) - yc(ev)) < ev.box.height && asDate(l.text))
        .sort((a, b) => b.box.x - a.box.x)[0]
      if (issue) out.issueDate = asDate(issue.text)
    }

    // 小图会被检测器合并成整行，坐标分栏失效；仅按印尼护照固定的值序列拆分，不猜缺失值
    if (!out.birthPlace) {
      const m = geo.map((l) => l.text.match(/\d{1,2}\s*[A-Z]{3}\s*\d{4}\s+[LMFP]\s*[\/|]\s*[LMFP]\s+([A-Z][A-Z ]{1,30})/i)).find(Boolean)
      if (m) out.birthPlace = m[1].trim()
    }
    if (!out.issuingAuthority) {
      const m = geo.map((l) => l.text.match(/\b1A[A-Z0-9-]{6,}\s+([A-Z][A-Z ]{2,30})/i)).find(Boolean)
      if (m) out.issuingAuthority = m[1].trim()
    }

    if (!out.birthPlace) {
      const bv = dateLineOf(birthYmd)
      if (bv) {
        // 印尼网格：出生地 = 出生日期值同一行、右栏（>82% 页宽，实测出生/签发地值列在 0.85-0.94，
        // 性别标签残片在 0.6-0.8）最靠左的拉丁值
        const row = geo
          .filter(
            (l) =>
              l !== bv &&
              // 值行只允许轻微偏上（基线抖动）；明显在出生日期值上方的是标签行碎片
              yc(l) - yc(bv) > -bv.box.height * 0.6 &&
              yc(l) - yc(bv) < bv.box.height * 1.3 &&
              l.box.x > bv.box.x + bv.box.width * 0.5 &&
              l.box.x + l.box.width / 2 > pageW * 0.82 &&
              latinOk(l.text),
          )
          .sort((a, b) => a.box.x - b.box.x)[0]
        // 越南网格：出生地 = 出生日期值正下方同列的第一个拉丁值
        const col = geo
          .filter((l) => yc(l) > yc(bv) + bv.box.height && Math.abs(l.box.x - bv.box.x) < Math.max(bv.box.width * 0.6, 50) && latinOk(l.text))
          .sort((a, b) => yc(a) - yc(b))[0]
        const v = (row ?? col)?.text.trim()
        if (v) out.birthPlace = v
      }
    }
    if (!out.issuingAuthority) {
      // 印尼网格：签发机关 = 有效期值行以下、页面右栏（>62% 页宽）最低的拉丁值；
      // 距离上限 6 倍行高，防止吃到页脚国名等游离文本
      const anchor = dateLineOf(expiryYmd) ?? dateLineOf(out.issueDate)
      if (anchor) {
        const v = geo
          .filter(
            (l) =>
              l.box.x + l.box.width / 2 > pageW * 0.62 &&
              yc(l) > yc(anchor) + anchor.box.height * 0.5 &&
              yc(l) < yc(anchor) + anchor.box.height * 6 &&
              !l.text.includes('<') &&
              latinOk(l.text),
          )
          .sort((a, b) => yc(b) - yc(a))[0]
        if (v) out.issuingAuthority = v.text.trim()
      }
    }
  }
}

/**
 * 台胞证 / 通行证版式修正（这类证件与护照版式差异大）：
 * - 有效期印刷为「签发日 - 到期日」区间，直接取首日期会错，区间末日期才是有效期
 * - 中文姓名没有「姓名」标签，位于拼音姓名（CHU, CHIA-SHYUNG）相邻行
 * - 证件号码为 8 位数字，标签 OCR 识别率差
 */
function fixupTravelPermit(flat: string, out: Partial<Record<FieldKey, string>>) {
  // 触发条件：红色标题底纹干扰下整行可能丢失，页脚英文标语每张台胞证都有且 OCR 友好，作为兜底
  if (!/通行证|台胞证|回乡证|来往大陆/.test(flat) && !/(?:IN)?TENDED\s+FOR\s+I[T4]S\s+HOLDER/i.test(flat)) return

  // 日期区间 → 签发日期 + 有效期至
  // OCR 常把分隔点读丢（"2024 09.04"）或被空格归一化粘连（"202409.04"），年月间分隔符允许缺失；
  // 区间分隔横杠可能被读丢成纯空格，两个完整日期相邻即视为区间
  const range = flat.match(
    /(\d{4})[.\-/\s]?(\d{2})[.\-/](\d{2})\s*[-–—~至一]+\s*(\d{4})[.\-/\s]?(\d{2})[.\-/](\d{2})|(\d{4})[.\-/](\d{2})[.\-/](\d{2})\s+(\d{4})[.\-/](\d{2})[.\-/](\d{2})/,
  )
  if (range) {
    const g = range[1] ? range.slice(1, 7) : range.slice(7, 13)
    if (!out.issueDate) out.issueDate = `${g[0]}-${g[1].padStart(2, '0')}-${g[2].padStart(2, '0')}`
    out.expiryDate = `${g[3]}-${g[4].padStart(2, '0')}-${g[5].padStart(2, '0')}`
  }

  // 拼音姓名：CHU, CHIA-SHYUNG（OCR 可能把逗号读丢或读成句点、空格读成连字符）
  const pinyinRe = /\b([A-Z]{2,15})[,.,，]\s*-?\s*([A-Z]{2,15}(?:-[A-Z]{2,15})+)\b/
  if (!out.nameEn) {
    const m =
      flat.match(pinyinRe) ??
      // 逗号丢失："HSUEH YU-LUN"、"WU ECGHAO-HSUAN"
      flat.match(/\b([A-Z]{2,15})\s+([A-Z]{2,15}(?:-[A-Z]{2,15})+)\b/)
    if (m) out.nameEn = `${m[1]} ${m[2].replace(/-/g, ' ')}`
    else {
      // 空格也丢失、整体粘连："CHENMIN-SHENG"（两段都 ≥4 个字母，避免误吃 YU-LUN 这类短音节）
      const m2 = flat.match(/\b([A-Z]{4,15})-([A-Z]{4,15})\b/)
      if (m2) out.nameEn = `${m2[1]} ${m2[2]}`
    }
  }

  // 中文姓名：拼音行相邻的纯中文行（台胞证姓名无「姓名」标签，剔除标点再判断）
  if (!out.name) {
    const lines = flat.split('\n').map((l) => l.trim()).filter(Boolean)
    const idx = lines.findIndex(
      (l) => /[A-Z]{2,15}[,.,，\s]\s*-?\s*[A-Z]{2,}/.test(l) && !/INTENDED|TENDED|HOLDER|MAINLAND|TRAVEL/i.test(l),
    )
    if (idx >= 0) {
      for (const l of [lines[idx - 1], lines[idx + 1]]) {
        const pure = (l ?? '').replace(/[^\u4e00-\u9fff]/g, '')
        if (pure.length >= 2 && pure.length <= 4 && !KNOWN_LABELS.some((k) => pure.includes(k))) {
          out.name = pure
          break
        }
      }
    }
  }
  // 姓名兜底：台胞证姓名是标题行「台湾居民来往大陆通行证」下方首个 2~4 字纯中文行
  // （拼音行污损读不出时，上面的相邻行定位会失效）
  if (!out.name) {
    const lines = flat.split('\n').map((l) => l.trim()).filter(Boolean)
    const titleIdx = lines.findIndex((l) => /通行证|台胞证|回乡证/.test(l.replace(/\s+/g, '')))
    const isBlack = (s: string) => /台湾|居民|来往|大陆|通行|中华|人民|共和|签发|机关|出生|日期|性别|号码|证件|管理|出入|姓名|国家|次数|有效|期限|地点/.test(s)
    for (const l of lines.slice(titleIdx >= 0 ? titleIdx + 1 : 0, (titleIdx >= 0 ? titleIdx + 1 : 0) + 4)) {
      const pure = l.replace(/[^\u4e00-\u9fff]/g, '')
      if (pure.length >= 2 && pure.length <= 4 && !isBlack(pure)) {
        out.name = pure
        break
      }
    }
  }

  // 出生日期：证件上唯一一个 19xx 开头的日期（签发/有效期都是 20xx）
  if (!out.birthDate) {
    const bm = flat.match(/\b(19\d{2})[.\-/](\d{1,2})[.\-/](\d{1,2})\b/)
    if (bm) out.birthDate = `${bm[1]}-${bm[2].padStart(2, '0')}-${bm[3].padStart(2, '0')}`
  }

  // 性别：「性别」标签常被读丢，但性别总是和出生日期印在同一行
  if (!out.gender) {
    const gLine = flat.split('\n').find((l) => /(19|20)\d{2}/.test(l) && /[男女]/.test(l))
    const gm = gLine?.match(/(男|女)/)
    if (gm) out.gender = gm[1]
  }

  // 证件号码：8 位数字独立成行。OCR 归一化会把「号码 + 签发次数」粘连成 9-10 位
  // （"05041864 05" → "0504186405"），此时前 8 位是号码、后 2 位是签发次数；
  // 必须先匹配粘连形态再匹配纯 8 位，否则 \b 会从粘连串中间错位截取
  if (!out.docNumber) {
    const glued = flat.match(/证件号码[\s\S]{0,24}?\b(\d{9,10})\b/) ?? flat.match(/\b(\d{9,10})\b/)
    if (glued) out.docNumber = glued[1].slice(0, 8)
    else {
      const m = flat.match(/证件号码[\s\S]{0,24}?(\d{8})\b/) ?? flat.match(/\b(\d{8})\b/)
      if (m) out.docNumber = m[1]
    }
  }
}
