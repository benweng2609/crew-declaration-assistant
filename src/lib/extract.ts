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

/** 日期字段：归一化后必须是合法 YYYY-MM-DD，否则视为识别噪声丢弃 */
const asDate = (v: string): string => {
  const n = normalizeDate(v)
  return /^\d{4}-\d{2}-\d{2}$/.test(n) ? n : ''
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
      /(?:证件号码|证件号|护照号码|护照号|海员证号码|海员证号|证书编号|证书号码|号码)[:：\s]*([A-Z0-9]{5,18})/i,
      /(?:Passport No|Document No|Book No|No\.)[:：\s]*([A-Z0-9]{5,18})/i,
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
      /签发日期[:：\s]*([0-9年月日\-./\s]{6,14})/,
      /(?:Date of Issue|Issued on)[:：\s]*([0-9A-Za-z\-./\s]{6,14})/i,
    ],
    post: asDate,
  },
  {
    key: 'expiryDate',
    patterns: [
      /有效期(?:至|限)[:：\s]*([0-9年月日\-./\s]{6,14})/,
      /(?:Date of Expiry|Valid until|Expiry)[:：\s]*([0-9A-Za-z\-./\s]{6,14})/i,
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
    // 含数字说明吞并了相邻的出生日期行（如 "06 JUL 1984 LM PEMALANG"），宁可留空不可填错
    post: (v) => (/\d/.test(v) ? '' : v.trim()),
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
  fixupTravelPermit(flat, out)
  return out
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
