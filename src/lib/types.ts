export const FIELD_KEYS = [
  'name',
  'nameEn',
  'gender',
  'birthDate',
  'nationality',
  'docType',
  'docNumber',
  'rank',
  'issueDate',
  'expiryDate',
  'issuingAuthority',
  'birthPlace',
] as const

export type FieldKey = (typeof FIELD_KEYS)[number]

export const FIELD_LABELS: Record<FieldKey, string> = {
  name: '姓名',
  nameEn: '拼音/英文姓名',
  gender: '性别',
  birthDate: '出生日期',
  nationality: '国籍',
  docType: '证件类型',
  docNumber: '证件号码',
  rank: '职务',
  issueDate: '签发日期',
  expiryDate: '有效期至',
  issuingAuthority: '签发机关',
  birthPlace: '出生地',
}

/** 关键字段：用于识别完整度评估 */
export const KEY_FIELDS: FieldKey[] = ['name', 'docNumber', 'birthDate', 'expiryDate']

export type FieldSource = 'mrz' | 'ocr' | 'manual' | 'excel'

export interface CrewMember {
  id: string
  fields: Record<FieldKey, string>
  /** 来源文件名 */
  source: string
  /** 各字段来源（机读区 / OCR 文本 / 手工 / Excel 导入） */
  fieldSources: Partial<Record<FieldKey, FieldSource>>
  /** 识别完整度 0~1 */
  confidence: number
  /** 低置信度字段：识别引擎对来源文本行的把握不足，需人工重点核对 */
  lowConf?: Partial<Record<FieldKey, boolean>>
  /** 识别失败但为防漏人保留的空白记录，需人工补录 */
  pendingReview?: boolean
  /** 同一字段的可信候选值（机读区、首扫、补扫），供人工复核切换 */
  fieldCandidates?: Partial<Record<FieldKey, string[]>>
  /** 备用证件号（如 IMO 名单同时列出护照号与海员证号，另一个进这里用于跨表匹配） */
  altDocNumbers?: string[]
}

export function emptyFields(): Record<FieldKey, string> {
  return Object.fromEntries(FIELD_KEYS.map((k) => [k, ''])) as Record<FieldKey, string>
}

export function createCrewMember(partial?: Partial<CrewMember>): CrewMember {
  return {
    id: `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    fields: emptyFields(),
    source: '',
    fieldSources: {},
    confidence: 0,
    ...partial,
  }
}

export function calcConfidence(fields: Record<FieldKey, string>): number {
  const filled = KEY_FIELDS.filter((k) => fields[k].trim() !== '').length
  const total = FIELD_KEYS.filter((k) => fields[k].trim() !== '').length
  return Math.round(((filled / KEY_FIELDS.length) * 0.7 + (total / FIELD_KEYS.length) * 0.3) * 100) / 100
}

/** 归一化日期：识别 2024年1月5日 / 2024-01-05 / 20240105 / 05 JAN 2024 等写法 → YYYY-MM-DD */
export function normalizeDate(raw: string): string {
  if (!raw) return ''
  const s = raw.trim()
  let m = s.match(/(\d{4})\s*[年\-./]\s*(\d{1,2})\s*[月\-./]\s*(\d{1,2})\s*日?/)
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`
  m = s.match(/(\d{4})(\d{2})(\d{2})/)
  if (m) return `${m[1]}-${m[2]}-${m[3]}`
  m = s.match(/(\d{2})(\d{2})(\d{2})/)
  if (m && s.length === 6) {
    const yy = Number(m[1])
    const full = yy <= 40 ? 2000 + yy : 1900 + yy
    return `${full}-${m[2]}-${m[3]}`
  }
  const months: Record<string, string> = {
    JAN: '01', FEB: '02', MAR: '03', APR: '04', MAY: '05', JUN: '06',
    JUL: '07', AUG: '08', SEP: '09', OCT: '10', NOV: '11', DEC: '12',
  }
  m = s.toUpperCase().match(/(\d{1,2})\s*[.\-/]?\s*([A-Z]{3})\s*[.\-/]?\s*(\d{2,4})/)
  if (m && months[m[2]]) {
    const y = m[3].length === 2 ? (Number(m[3]) <= 40 ? `20${m[3]}` : `19${m[3]}`) : m[3]
    return `${y}-${months[m[2]]}-${m[1].padStart(2, '0')}`
  }
  // 月份含 OCR 形近误读（"200GT1991" 即 20OCT1991）：数字归字母后按 2/3 字符匹配，
  // 唯一命中才采信（如 JUH 同时近似 JUN/JUL，拒绝）
  m = s.toUpperCase().match(/(\d{1,2})\s*[.\-/]?\s*([A-Z0-9]{3})\s*[.\-/]?\s*(\d{2,4})/)
  if (m && /\d/.test(m[2])) {
    const token = m[2].replace(/0/g, 'O').replace(/1/g, 'I').replace(/5/g, 'S').replace(/8/g, 'B')
    const cands = Object.keys(months).filter((k) => [...k].filter((ch, i) => token[i] === ch).length >= 2)
    if (cands.length === 1) {
      const y = m[3].length === 2 ? (Number(m[3]) <= 40 ? `20${m[3]}` : `19${m[3]}`) : m[3]
      return `${y}-${months[cands[0]]}-${m[1].padStart(2, '0')}`
    }
  }
  // DD/MM/YYYY 或 MM/DD/YYYY：一方 >12 可唯一确定；都 ≤12 时按国际航海文件惯例取 DD/MM
  m = s.match(/(\d{1,2})\s*[-/]\s*(\d{1,2})\s*[-/]\s*(\d{4})/)
  if (m) {
    const a = Number(m[1])
    const b = Number(m[2])
    const [day, mon] = a > 12 ? [a, b] : b > 12 ? [b, a] : [a, b]
    return `${m[3]}-${String(mon).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  }
  return s
}

/** 归一化证件号：用于跨表匹配 */
export function normalizeDocNumber(s: string): string {
  return s.toUpperCase().replace(/[^A-Z0-9]/g, '')
}

/** 距有效期截止的天数（负数 = 已过期；空值或无法解析返回 null，避免误报） */
export function daysUntilExpiry(dateStr: string): number | null {
  if (!dateStr.trim()) return null
  const norm = normalizeDate(dateStr)
  const m = norm.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!m) return null
  const expiry = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  return Math.round((expiry.getTime() - today.getTime()) / 86400000)
}

/** 临期阈值：剩余 ≤ 90 天提醒安排换证 */
export const EXPIRING_SOON_DAYS = 90

/** 判断证件有效期是否已过期（按本地当前日期） */
export function isExpired(dateStr: string): boolean {
  const d = daysUntilExpiry(dateStr)
  return d !== null && d < 0
}

/** 判断证件是否临期（未过期但剩余天数 ≤ within） */
export function isExpiringSoon(dateStr: string, within = EXPIRING_SOON_DAYS): boolean {
  const d = daysUntilExpiry(dateStr)
  return d !== null && d >= 0 && d <= within
}
