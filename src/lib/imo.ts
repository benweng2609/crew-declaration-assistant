import * as XLSX from 'xlsx'
import type { CrewMember } from './types'
import { createCrewMember, emptyFields, calcConfidence, normalizeDate } from './types'

/** IMO 名单头部船舶信息 */
export interface ImoMeta {
  shipName: string
  port: string
  arrivalDate: string
  flag: string
  lastPort: string
}

export interface ImoParseResult {
  members: CrewMember[]
  meta: ImoMeta
}

const normHead = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '')

/** 复合单元格拆分：IMO 名单习惯把两行信息塞进一个格子（"E7154577\n21 MAR 2034"） */
function splitLines(v: string): string[] {
  return v
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
}

/** 「日期\n地点」复合格 → { date, place } */
function splitDatePlace(v: string): { date: string; place: string } {
  let date = ''
  let place = ''
  for (const part of splitLines(v)) {
    const d = normalizeDate(part)
    if (!date && /^\d{4}-\d{2}-\d{2}$/.test(d)) date = d
    else if (!place) place = part
  }
  return { date, place }
}

/** 「证件号\n有效期」复合格 → { no, expiry } */
function splitDocExpiry(v: string): { no: string; expiry: string } {
  const parts = splitLines(v)
  const no = (parts[0] ?? '').replace(/\s+/g, ' ').trim()
  const expiry = parts.length > 1 ? normalizeDate(parts.slice(1).join(' ')) : ''
  return { no, expiry: /^\d{4}-\d{2}-\d{2}$/.test(expiry) ? expiry : '' }
}

/**
 * 判断并解析 IMO FAL Form 5 船员名单（IMO CREW LIST）。
 * 特征：表头行含 Rank + Nationality，且某列为 Pass Port No. / Seaman's Book。
 * 不是 IMO 格式返回 null，调用方回退到通用列头识别。
 */
export async function parseImoFile(file: File): Promise<ImoParseResult | null> {
  const buf = await file.arrayBuffer()
  const wb = XLSX.read(buf, { type: 'array' })
  const ws = wb.Sheets[wb.SheetNames[0]]
  const aoa = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: false, defval: '' })
  const rows = aoa.map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? '').trim()) : []))

  // 找表头行：含 rank + nationality（归一化后）
  let headerIdx = -1
  for (let i = 0; i < Math.min(rows.length, 30); i++) {
    const cells = rows[i].map(normHead)
    if (cells.includes('rank') && cells.includes('nationality') && cells.some((c) => c.includes('name'))) {
      headerIdx = i
      break
    }
  }
  if (headerIdx < 0) return null
  const heads = rows[headerIdx].map(normHead)

  // 列定位
  const col = {
    seq: heads.findIndex((h) => h === 'no' || h === 'number'),
    name: heads.findIndex((h) => h.includes('name')),
    rank: heads.findIndex((h) => h === 'rank' || h === 'capacity' || h === 'position'),
    sex: heads.findIndex((h) => h === 'sex' || h === 'gender'),
    birth: heads.findIndex((h) => h.includes('birth')),
    passport: heads.findIndex((h) => h.includes('passport')),
    book: heads.findIndex((h) => h.includes('seaman') || h.includes('book')),
    nationality: heads.findIndex((h) => h === 'nationality'),
  }
  if (col.name < 0) return null

  // 表头之上的船舶信息：「Label :」下面一格是值
  const meta: ImoMeta = { shipName: '', port: '', arrivalDate: '', flag: '', lastPort: '' }
  for (let i = 0; i < headerIdx; i++) {
    for (let j = 0; j < rows[i].length; j++) {
      const label = normHead(rows[i][j])
      const value = (rows[i + 1]?.[j] ?? '').trim()
      if (!value) continue
      if (label === 'nameofship') meta.shipName = value
      else if (label === 'portofarrival' || label === 'portofdeparture') meta.port = value
      else if (label === 'dateofarrival' || label === 'dateofdeparture') meta.arrivalDate = value
      else if (label === 'flag') meta.flag = value
      else if (label === 'lastportofcall') meta.lastPort = value
    }
  }

  const members: CrewMember[] = []
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const r = rows[i]
    const get = (idx: number) => (idx >= 0 ? (r[idx] ?? '').trim() : '')
    const name = get(col.name).replace(/\s+/g, ' ')
    // 数据行判定：有序号，或同时有姓名和职务（滤掉页脚的船名行等）
    const seqOk = /^\d+$/.test(get(col.seq))
    if (!name || (!seqOk && !get(col.rank))) continue

    const fields = emptyFields()
    fields.name = name
    fields.nameEn = name
    fields.rank = get(col.rank)
    const sex = get(col.sex).toUpperCase()
    fields.gender = sex.startsWith('M') ? '男' : sex.startsWith('F') ? '女' : ''
    fields.nationality = get(col.nationality)

    const birth = splitDatePlace(get(col.birth))
    fields.birthDate = birth.date
    fields.birthPlace = birth.place

    const altDocNumbers: string[] = []
    if (col.passport >= 0) {
      const p = splitDocExpiry(get(col.passport))
      if (p.no) {
        fields.docNumber = p.no
        fields.docType = '护照'
      }
      if (p.expiry) fields.expiryDate = p.expiry
    }
    if (col.book >= 0) {
      const b = splitDocExpiry(get(col.book))
      // 护照号为空时海员证号顶上作为主证件号；否则作为备用匹配键
      if (b.no) {
        if (!fields.docNumber) {
          fields.docNumber = b.no
          fields.docType = '海员证'
          if (b.expiry && !fields.expiryDate) fields.expiryDate = b.expiry
        } else {
          altDocNumbers.push(b.no)
        }
      }
    }

    const fieldSources: CrewMember['fieldSources'] = {}
    for (const k of Object.keys(fields) as (keyof typeof fields)[]) {
      if (fields[k]) fieldSources[k] = 'excel'
    }
    members.push(
      createCrewMember({
        fields,
        fieldSources,
        altDocNumbers,
        source: file.name,
        confidence: calcConfidence(fields),
      }),
    )
  }

  if (members.length === 0) return null
  return { members, meta }
}
