import type { FieldKey } from './types'
import { normalizeDate } from './types'

/** TD3 机读区（护照 / 海员证，两行 44 字符）解析结果 */
export interface MrzResult {
  fields: Partial<Record<FieldKey, string>>
  checksOk: boolean
}

/** 机读区三字国籍码 → 中文国名（船员常见来源国） */
const COUNTRY_NAMES: Record<string, string> = {
  CHN: '中国',
  IDN: '印度尼西亚',
  VNM: '越南',
  PHL: '菲律宾',
  MMR: '缅甸',
  THA: '泰国',
  MYS: '马来西亚',
  BGD: '孟加拉国',
  IND: '印度',
  PAK: '巴基斯坦',
  LKA: '斯里兰卡',
  KOR: '韩国',
  JPN: '日本',
  TWN: '中国台湾',
  HKG: '中国香港',
  MAC: '中国澳门',
}

function mrzChecksum(s: string): number {
  const weights = [7, 3, 1]
  let sum = 0
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    let v: number
    if (c >= '0' && c <= '9') v = c.charCodeAt(0) - 48
    else if (c >= 'A' && c <= 'Z') v = c.charCodeAt(0) - 55
    else v = 0 // '<' 及其他填充
    sum += v * weights[i % 3]
  }
  return sum % 10
}

/** OCR 常见误读修正（仅用于机读区行） */
function cleanMrzLine(line: string): string {
  return line
    .toUpperCase()
    .replace(/\s+/g, '')
    .replace(/[«‹〈<]/g, '<')
    .replace(/[|]/g, '<')
    .replace(/<[A-Z]</g, '<<') // Tesseract 常把姓名分隔符 << 读成 <S< / <K<
    .replace(/L{3,}/g, (m) => '<'.repeat(m.length)) // 行尾填充符常被读成连续 L
}

/** OCR 常见形近字符（机读区校验位不通过时逐个尝试替换） */
const CONFUSABLES: Record<string, string[]> = {
  O: ['0'], '0': ['O'], Q: ['0'], D: ['0'],
  I: ['1'], L: ['1'], '1': ['I'],
  S: ['5'], '5': ['S'],
  B: ['8'], '8': ['B'],
  Z: ['2'], '2': ['Z'],
  G: ['6'], '6': ['G'],
}

/**
 * 校验位自纠错：OCR 把 0 认成 O、把 1 认成 I 是机读区最常见错误。
 * 每次替换一个形近字符，直到校验位通过；全部尝试失败返回 null。
 */
function fixByChecksum(segment: string, checkChar: string, digitsOnly: boolean): string | null {
  const target = Number(checkChar)
  if (Number.isNaN(target)) return null
  if (mrzChecksum(segment) === target) return segment
  for (let i = 0; i < segment.length; i++) {
    for (const alt of CONFUSABLES[segment[i]] ?? []) {
      if (digitsOnly && !/\d/.test(alt)) continue
      const fixed = segment.slice(0, i) + alt + segment.slice(i + 1)
      if (mrzChecksum(fixed) === target) return fixed
    }
  }
  return null
}

/** 从 OCR 全文中寻找并解析 TD3 机读区（两行各 44 字符）。
 *  OCR 可能在 MRZ 行中混入误读字符（如中文模型把 '<' 认成汉字），
 *  这里先剔除非机读区字符再按长度筛选候选行。
 *  遍历全部候选行对，优先返回校验位（含自纠错后）通过的结果。
 */
export function parseMrz(text: string): MrzResult | null {
  const lines = text
    .split(/\r?\n/)
    .map(cleanMrzLine)
    .map((l) => l.replace(/[^A-Z0-9<]/g, ''))
    .filter((l) => l.length >= 28 && l.length <= 50)

  let fallback: MrzResult | null = null
  const visualDocs = text.toUpperCase().match(/\b(?=[A-Z0-9]{7,12}\b)(?=[A-Z0-9]*\d)[A-Z0-9]+\b/g) ?? []

  for (let i = 0; i < lines.length - 1; i++) {
    const l1 = lines[i]
    let l2 = lines[i + 1]
    // 扫描件左侧反光会吃掉证件号首字符，后续字段全部左移。仅在视读区证件号与其余字符完全吻合时补回，不猜字符。
    if (/^[A-Z0-9<]{9}[A-Z]{3}\d{6}/.test(l2)) {
      const doc = visualDocs.find((d) => l2.startsWith(d.slice(1)))
      if (doc) l2 = doc + l2.slice(doc.length - 1)
    }
    // 第一行以证件类型字母开头（P 普通护照 / S 海员证，含 PS/PM/PO）；
    // 台胞证底部的英文标语（THIS CARD…）恰好 T 开头也带长数字串，收紧到 P/S 防止误当机读区
    if (!/^[PS][A-Z<][A-Z]{3}/.test(l1)) continue
    if (!/^[A-Z0-9<]{9}[A-Z0-9]/.test(l2)) continue
    // 真机读区第二行含证件号校验位 + 出生日期 + 有效期等至少 10 个数字；
    // 证件上的英文标语行（THIS CARD IS INTENDED…）几乎没数字，不卡这条会被校验位自纠错强行"修正"出假证件号
    if ((l2.match(/\d/g) ?? []).length < 10) continue

    const pad = (s: string, n: number) => (s + '<'.repeat(n)).slice(0, n)
    const line1 = pad(l1, 44)
    const line2 = pad(l2, 44)

    const docTypeRaw = line1.slice(0, 2).replace(/</g, '')
    const nameRaw = line1.slice(5, 44)
    const nationalityCode = line2.slice(10, 13).replace(/</g, '')
    const sex = line2[20]

    // 校验位自纠错：证件号允许字母，出生日期 / 有效期只允许数字
    const docNumberFixed = fixByChecksum(line2.slice(0, 9), line2[9], false)
    const birthFixed = fixByChecksum(line2.slice(13, 19), line2[19], true)
    const expiryFixed = fixByChecksum(line2.slice(21, 27), line2[27], true)
    const checksOk = docNumberFixed !== null && birthFixed !== null && expiryFixed !== null

    // 逐字段把关：只有通过校验位的字段才采用。
    // 海员证等页面的英文印刷文字（如 THE PEOPLE'S REPUBLIC OF CHINA）可能被误匹配为机读区，
    // 不逐字段校验就会把垃圾文本填进证件号/姓名栏。
    const fields: Partial<Record<FieldKey, string>> = {}
    if (docNumberFixed) fields.docNumber = docNumberFixed.replace(/</g, '')
    if (birthFixed) fields.birthDate = normalizeDate(birthFixed)
    if (expiryFixed) fields.expiryDate = normalizeDate(expiryFixed)
    if (checksOk) {
      // 姓名：SURNAME<<GIVEN<NAMES（无法校验，三项校验全过才采信）
      const [surname = '', given = ''] = nameRaw.split('<<')
      const nameEn = [surname.replace(/</g, ' ').trim(), given.replace(/</g, ' ').trim()]
        .filter(Boolean)
        .join(' ')
      // 同一字符连续 5 次以上（如 LLLLLLL）是机读区污损导致的识别垃圾，丢弃让视读区 OCR 兜底；
      // 姓名不可能含数字（PIAN LA 0DE 的 0 是 O 的误读），同样丢弃
      if (nameEn && !/(.)\1{4,}/.test(nameEn) && !/\d/.test(nameEn)) fields.nameEn = nameEn
      if (sex === 'M') fields.gender = '男'
      else if (sex === 'F') fields.gender = '女'
      if (nationalityCode) fields.nationality = COUNTRY_NAMES[nationalityCode] ?? nationalityCode
      // S 开头为海员证；P 开头（含 PS，如缅甸护照 Type PS）一律按护照处理
      fields.docType = docTypeRaw.startsWith('S') ? '海员证' : docTypeRaw.startsWith('P') ? '护照' : docTypeRaw
    }

    // 一个字段都没通过校验 → 这不是机读区，继续找下一对候选行
    if (Object.keys(fields).length === 0) continue

    const result: MrzResult = { fields, checksOk }
    if (checksOk) return result
    if (!fallback) fallback = result
  }
  return fallback
}
