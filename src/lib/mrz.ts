import type { FieldKey } from './types'
import { normalizeDate } from './types'

/** TD3 机读区（护照 / 海员证，两行 44 字符）解析结果 */
export interface MrzResult {
  fields: Partial<Record<FieldKey, string>>
  checksOk: boolean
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
}

/** 从 OCR 全文中寻找并解析 TD3 机读区（两行各 44 字符）。
 *  OCR 可能在 MRZ 行中混入误读字符（如中文模型把 '<' 认成汉字），
 *  这里先剔除非机读区字符再按长度筛选候选行。
 */
export function parseMrz(text: string): MrzResult | null {
  const lines = text
    .split(/\r?\n/)
    .map(cleanMrzLine)
    .map((l) => l.replace(/[^A-Z0-9<]/g, ''))
    .filter((l) => l.length >= 28 && l.length <= 50)

  for (let i = 0; i < lines.length - 1; i++) {
    const l1 = lines[i]
    const l2 = lines[i + 1]
    // 第一行以证件类型字母开头（P 普通护照 / S 或 PM 公务、海员证常见 PS/PM/PO）
    if (!/^[A-Z][A-Z<][A-Z]{3}/.test(l1)) continue
    if (!/^[A-Z0-9<]{9}\d/.test(l2)) continue

    const pad = (s: string, n: number) => (s + '<'.repeat(n)).slice(0, n)
    const line1 = pad(l1, 44)
    const line2 = pad(l2, 44)

    const docTypeRaw = line1.slice(0, 2).replace(/</g, '')
    const nameRaw = line1.slice(5, 44)
    const docNumber = line2.slice(0, 9).replace(/</g, '')
    const docNumberCheck = line2[9]
    const nationalityCode = line2.slice(10, 13).replace(/</g, '')
    const birth = line2.slice(13, 19)
    const birthCheck = line2[19]
    const sex = line2[20]
    const expiry = line2.slice(21, 27)
    const expiryCheck = line2[27]

    const checksOk =
      mrzChecksum(line2.slice(0, 9)) === Number(docNumberCheck) &&
      mrzChecksum(birth) === Number(birthCheck) &&
      mrzChecksum(expiry) === Number(expiryCheck)

    // 姓名：SURNAME<<GIVEN<NAMES
    const [surname = '', given = ''] = nameRaw.split('<<')
    const nameEn = [surname.replace(/</g, ' ').trim(), given.replace(/</g, ' ').trim()]
      .filter(Boolean)
      .join(' ')

    const fields: Partial<Record<FieldKey, string>> = {
      nameEn,
      docNumber,
      birthDate: normalizeDate(birth),
      expiryDate: normalizeDate(expiry),
      gender: sex === 'M' ? '男' : sex === 'F' ? '女' : '',
      nationality: nationalityCode === 'CHN' ? '中国' : nationalityCode,
      docType: docTypeRaw === 'PS' || docTypeRaw.startsWith('S') ? '海员证' : docTypeRaw.startsWith('P') ? '护照' : docTypeRaw,
    }
    return { fields, checksOk }
  }
  return null
}
