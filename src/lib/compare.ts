import type { CrewMember, FieldKey } from './types'
import { FIELD_LABELS, normalizeDocNumber } from './types'

export interface FieldDiff {
  field: FieldKey
  label: string
  a: string
  b: string
}

export interface MatchedPair {
  a: CrewMember
  b: CrewMember
  diffs: FieldDiff[]
}

export interface CompareResult {
  matched: MatchedPair[]
  onlyA: CrewMember[] // 仅识别清单有
  onlyB: CrewMember[] // 仅单窗清单有
  /** 参与比对的字段（两份清单共有的列） */
  comparedFields: FieldKey[]
  /** A 或 B 缺少证件号、按姓名兜底匹配的对数 */
  fallbackMatched: number
}

function keyOf(m: CrewMember): string {
  const doc = normalizeDocNumber(m.fields.docNumber)
  if (doc) return `doc:${doc}`
  return `nb:${m.fields.name.trim()}|${m.fields.birthDate.trim()}`
}

/** 判断某字段在两份清单中是否有列（fieldSources 含 excel/ocr/mrz 即视为有数据列） */
function hasColumn(members: CrewMember[], field: FieldKey): boolean {
  return members.some((m) => m.fields[field].trim() !== '' || m.fieldSources[field] !== undefined)
}

function valuesEqual(field: FieldKey, a: string, b: string): boolean {
  const na = a.trim()
  const nb = b.trim()
  if (na === nb) return true
  if (field === 'docNumber') return normalizeDocNumber(na) === normalizeDocNumber(nb)
  if (field === 'birthDate' || field === 'issueDate' || field === 'expiryDate') {
    return na.replace(/[年月.\/]/g, '-').replace(/日/g, '') === nb.replace(/[年月.\/]/g, '-').replace(/日/g, '')
  }
  return na.toLowerCase() === nb.toLowerCase()
}

export function compareCrew(listA: CrewMember[], listB: CrewMember[]): CompareResult {
  const comparedFields = (Object.keys(FIELD_LABELS) as FieldKey[]).filter(
    (f) => hasColumn(listA, f) && hasColumn(listB, f),
  )

  const bByKey = new Map<string, CrewMember>()
  for (const m of listB) bByKey.set(keyOf(m), m)

  const matched: MatchedPair[] = []
  const onlyA: CrewMember[] = []
  const usedB = new Set<string>()
  let fallbackMatched = 0

  for (const a of listA) {
    let k = keyOf(a)
    let b = bByKey.get(k)
    if (!b && k.startsWith('nb:')) {
      // 兜底：仅按姓名匹配
      b = listB.find((x) => !usedB.has(x.id) && x.fields.name.trim() === a.fields.name.trim() && x.fields.name.trim() !== '')
      if (b) fallbackMatched++
    }
    if (b && !usedB.has(b.id)) {
      usedB.add(b.id)
      const diffs: FieldDiff[] = []
      for (const f of comparedFields) {
        if (f === 'docNumber') continue // 匹配键不参与差异
        const va = a.fields[f]
        const vb = b.fields[f]
        if ((va || vb) && !valuesEqual(f, va, vb)) {
          diffs.push({ field: f, label: FIELD_LABELS[f], a: va, b: vb })
        }
      }
      matched.push({ a, b, diffs })
    } else {
      onlyA.push(a)
    }
  }

  const onlyB = listB.filter((m) => !usedB.has(m.id))
  return { matched, onlyA, onlyB, comparedFields, fallbackMatched }
}

export function summarize(r: CompareResult) {
  const clean = r.matched.filter((p) => p.diffs.length === 0).length
  const diff = r.matched.length - clean
  return {
    clean,
    diff,
    onlyA: r.onlyA.length,
    onlyB: r.onlyB.length,
    total: r.matched.length + r.onlyA.length + r.onlyB.length,
  }
}
