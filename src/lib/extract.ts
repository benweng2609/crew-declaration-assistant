import type { FieldKey } from './types'
import { normalizeDate } from './types'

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

const RULES: Rule[] = [
  {
    key: 'name',
    patterns: [
      new RegExp(`姓名[:：\\s]*(${CN})`),
      new RegExp(`持证人[:：\\s]*(${CN})`),
    ],
  },
  {
    key: 'nameEn',
    patterns: [
      /(?:拼音|英文姓名|姓名拼音|Name)[:：\s]*([A-Z][A-Z\s,\/]{2,40})/,
      /\b([A-Z]{2,12}\/[A-Z]{2,20})\b/,
    ],
    post: (v) => v.replace(/\//g, ' ').replace(/\s+/g, ' ').trim(),
  },
  {
    key: 'gender',
    patterns: [/性别[:：\s]*(男|女)/, /\b(男|女)\s*[\/|]\s*[MF]\b/, /Sex[:：\s]*(M|F)\b/i],
    post: (v) => (v === 'M' ? '男' : v === 'F' ? '女' : v),
  },
  {
    key: 'birthDate',
    patterns: [
      /出生日期[:：\s]*([0-9年月日\-./\s]{6,14})/,
      /(?:Date of Birth|DOB)[:：\s]*([0-9A-Za-z\-./\s]{6,14})/i,
    ],
    post: normalizeDate,
  },
  {
    key: 'nationality',
    patterns: [/国籍[:：\s]*([\u4e00-\u9fff]{2,6})/, /Nationality[:：\s]*([A-Z]{2,20})/i],
    post: (v) => (v.toUpperCase() === 'CHINESE' ? '中国' : v),
  },
  {
    key: 'docType',
    patterns: [/(海员证|普通护照|公务护照|外交护照|护照|适任证书|培训合格证|健康证明)/],
  },
  {
    key: 'docNumber',
    patterns: [
      /(?:证件号码|证件号|护照号码|护照号|海员证号码|海员证号|证书编号|证书号码|号码)[:：\s]*([A-Z0-9]{5,18})/i,
      /(?:Passport No|Document No|Book No|No\.)[:：\s]*([A-Z0-9]{5,18})/i,
    ],
    post: (v) => v.toUpperCase(),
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
      /签发日期[:：\s]*([0-9年月日\-./\s]{6,14})/,
      /(?:Date of Issue|Issued on)[:：\s]*([0-9A-Za-z\-./\s]{6,14})/i,
    ],
    post: normalizeDate,
  },
  {
    key: 'expiryDate',
    patterns: [
      /有效期(?:至|限)[:：\s]*([0-9年月日\-./\s]{6,14})/,
      /(?:Date of Expiry|Valid until|Expiry)[:：\s]*([0-9A-Za-z\-./\s]{6,14})/i,
    ],
    post: normalizeDate,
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
    post: (v) => v.trim(),
  },
]

/** OCR 文本归一化：
 * 1. 中文 OCR 常在字间插入空格（"证 件 号 码"、"1985 年 03 月"），消除行内空格（保留换行）
 * 2. 同一行排布的多个字段（"姓名：张三 性别：男"），在标签前补换行，防止值跨字段吞并
 */
const KNOWN_LABELS = ['姓名', '持证人', '拼音', '英文姓名', '性别', '出生日期', '国籍', '证件类型', '证件号码', '证件号', '护照号码', '海员证号码', '证书编号', '职务', '拟任职务', '申请职务', '签发日期', '有效期至', '有效期', '签发机关', '签发机构', '出生地']

function normalizeOcrText(text: string): string {
  let t = text
    .replace(/(?<=[\u4e00-\u9fff])[ \t]+(?=[\u4e00-\u9fff·])/g, '')
    .replace(/(?<=[0-9年月日])[ \t]+(?=[0-9年月日])/g, '')
  t = t.replace(new RegExp(`(${KNOWN_LABELS.join('|')})(?=[ \\t]*[:：])`, 'g'), '\n$1')
  return t.replace(/[ \t]+/g, ' ')
}

export function extractFields(text: string): Partial<Record<FieldKey, string>> {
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
  return out
}
