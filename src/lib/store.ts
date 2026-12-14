import { useSyncExternalStore } from 'react'
import { calcConfidence, FIELD_KEYS, normalizeDocNumber, type CrewMember, type FieldKey } from './types'

const STORAGE_KEY = 'crew-list-v1'

let crew: CrewMember[] = load()
const listeners = new Set<() => void>()

function load(): CrewMember[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    return raw ? (JSON.parse(raw) as CrewMember[]) : []
  } catch {
    return []
  }
}

function persist() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(crew))
  } catch {
    /* 存储满时静默失败，内存态仍可用 */
  }
}

function emit() {
  persist()
  listeners.forEach((l) => l())
}

export function getCrew(): CrewMember[] {
  return crew
}

export function setCrew(next: CrewMember[]) {
  crew = next
  emit()
}

export function addCrew(members: CrewMember[]) {
  crew = [...crew, ...members]
  emit()
}

/* ---------- 批量识别：同一名船员的多个证件合并为一行 ---------- */

/** 主证件优先级：海员证 > 护照 > 其他（适任证书等仅补充字段） */
function docPriority(docType: string): number {
  if (/海员证/.test(docType)) return 3
  if (/护照/.test(docType)) return 2
  if (docType.trim()) return 1
  return 0
}

/** 证件字段：主证件升级时整组替换，避免出现「海员证的号码 + 证书的有效期」混搭 */
const DOC_FIELDS: FieldKey[] = ['docType', 'docNumber', 'issueDate', 'expiryDate', 'issuingAuthority']

function normalizePinyin(s: string): string {
  return s.toUpperCase().replace(/[^A-Z]/g, '')
}

function samePerson(a: CrewMember, b: CrewMember): boolean {
  const da = normalizeDocNumber(a.fields.docNumber)
  const db = normalizeDocNumber(b.fields.docNumber)
  // 同类证件号码不同必须分开；护照与海员证号码天然不同，可继续按姓名和生日确认是同一人。
  if (da && db && da !== db && a.fields.docType === b.fields.docType) return false
  // 两人出生日期都有且不同 → 视为重名的两个人，不合并
  const ba = a.fields.birthDate.trim()
  const bb = b.fields.birthDate.trim()
  if (ba && bb && ba !== bb) return false
  const na = a.fields.name.trim()
  const nb = b.fields.name.trim()
  if (na && nb && na === nb) return true
  const ea = normalizePinyin(a.fields.nameEn)
  const eb = normalizePinyin(b.fields.nameEn)
  if (ea && eb && ea === eb) return true
  return false
}

/**
 * 将批量识别出的证件记录合并进名单：
 * 同证件号 / 同姓名 / 同拼音的视为同一人，合并为一行。
 * 返回新增人数与被合并的证件份数。
 */
export function mergeCrew(members: CrewMember[]): { added: number; merged: number } {
  let added = 0
  let merged = 0
  const next = [...crew]
  for (const m of members) {
    const dn = normalizeDocNumber(m.fields.docNumber)
    let idx = dn ? next.findIndex((c) => c.fields.docNumber && normalizeDocNumber(c.fields.docNumber) === dn) : -1
    if (idx < 0) idx = next.findIndex((c) => samePerson(c, m))
    if (idx < 0) {
      next.push(m)
      added++
      continue
    }
    merged++
    const prev = next[idx]
    const fields = { ...prev.fields }
    const fieldSources = { ...prev.fieldSources }
    const lowConf = { ...prev.lowConf, ...m.lowConf }
    if (dn && normalizeDocNumber(prev.fields.docNumber) === dn) {
      for (const k of ['name', 'nameEn', 'birthDate'] as const) {
        if (prev.fields[k] && m.fields[k] && prev.fields[k] !== m.fields[k]) lowConf[k] = true
      }
    }
    // 主证件升级必须整组替换：新证件缺有效期就留空待核，不能沿用旧护照的有效期。
    if (docPriority(m.fields.docType) > docPriority(prev.fields.docType)) {
      for (const k of DOC_FIELDS) {
        fields[k] = m.fields[k]
        if (m.fields[k]) fieldSources[k] = m.fieldSources[k] ?? 'ocr'
        else delete fieldSources[k]
        if (!m.fields[k]) delete lowConf[k]
      }
    }
    // 其余字段只补空白；证件号、日期等只能由同类证件互补，避免低优先级护照给海员证补旧日期。
    for (const k of FIELD_KEYS) {
      if (!fields[k] && m.fields[k] && (!DOC_FIELDS.includes(k) || m.fields.docType === prev.fields.docType)) {
        fields[k] = m.fields[k]
        fieldSources[k] = m.fieldSources[k] ?? 'ocr'
      }
    }
    const fieldCandidates = { ...prev.fieldCandidates }
    for (const k of FIELD_KEYS) {
      fieldCandidates[k] = [...new Set([...(prev.fieldCandidates?.[k] ?? []), ...(m.fieldCandidates?.[k] ?? [])])]
    }
    next[idx] = {
      ...prev,
      fields,
      fieldSources,
      fieldCandidates,
      lowConf,
      source: prev.source ? `${prev.source}；${m.source}` : m.source,
      confidence: calcConfidence(fields),
    }
    // 只有原记录没有图片时才继承新记录的整组媒体；不能把另一本证件的坐标套到当前图片上。
    if (!thumbs.has(prev.id)) {
      const thumb = thumbs.get(m.id)
      if (thumb) {
        thumbs.set(prev.id, thumb)
        for (const k of FIELD_KEYS) {
          const box = fieldBoxes.get(`${m.id}:${k}`)
          if (box) fieldBoxes.set(`${prev.id}:${k}`, box)
        }
      }
    }
    thumbs.delete(m.id)
    for (const k of FIELD_KEYS) fieldBoxes.delete(`${m.id}:${k}`)
  }
  crew = next
  emit()
  return { added, merged }
}

export function updateCrewMember(id: string, patch: Partial<CrewMember>) {
  crew = crew.map((m) => (m.id === id ? { ...m, ...patch } : m))
  emit()
}

export function removeCrewMember(id: string) {
  crew = crew.filter((m) => m.id !== id)
  thumbs.delete(id)
  emit()
}

/* ---------- 待补录页（仅提示状态不持久化；对应空白船员记录会持久化，刷新也不丢） ---------- */

export interface UnresolvedPage {
  id: string
  fileName: string
  /** 页码（JPEG2000 伪页带小数，展示时取整） */
  page: number
  /** 页面大图 dataURL */
  image: string
  /** 为防止漏人自动保留的名单记录 */
  memberId: string
}

let unresolvedPages: UnresolvedPage[] = []

export function getUnresolvedPages(): UnresolvedPage[] {
  return unresolvedPages
}

export function addUnresolvedPages(pages: UnresolvedPage[]) {
  if (pages.length === 0) return
  unresolvedPages = [...unresolvedPages, ...pages]
  emit()
}

/** 开始补录：保留已建立的空白行，仅移除待补录提示 */
export function removeUnresolvedPage(id: string) {
  unresolvedPages = unresolvedPages.filter((p) => p.id !== id)
  emit()
}

/** 忽略无关页：同时删除自动生成的空白记录，避免空白页混入申报名单 */
export function ignoreUnresolvedPage(id: string) {
  const page = unresolvedPages.find((p) => p.id === id)
  if (page) {
    removeCrewMember(page.memberId)
    removeUnresolvedPage(id)
  }
}

export function clearUnresolvedPages() {
  if (unresolvedPages.length === 0) return
  const ids = new Set(unresolvedPages.map((p) => p.memberId))
  crew = crew.filter((m) => !ids.has(m.id))
  unresolvedPages = []
  emit()
}

export function useUnresolvedPages(): UnresolvedPage[] {
  return useSyncExternalStore(subscribeCrew, getUnresolvedPages)
}

/* ---------- 识别页缩略图（仅内存，不持久化；页面刷新后丢失） ---------- */

const thumbs = new Map<string, string>()
export type MemberFieldBox = { x: number; y: number; width: number; height: number; imageWidth: number; imageHeight: number }
const fieldBoxes = new Map<string, MemberFieldBox>()

export function setMemberFieldBox(id: string, key: string, box: MemberFieldBox) {
  fieldBoxes.set(`${id}:${key}`, box)
}

export function getMemberFieldBox(id: string, key: string): MemberFieldBox | undefined {
  return fieldBoxes.get(`${id}:${key}`)
}

export function setMemberThumb(id: string, dataUrl: string) {
  thumbs.set(id, dataUrl)
}

export function getMemberThumb(id: string): string | undefined {
  return thumbs.get(id)
}

export function subscribeCrew(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useCrew(): CrewMember[] {
  return useSyncExternalStore(subscribeCrew, getCrew)
}

/* ---------- 跨模块桥接：页面跳转 + 生成页预填比对 ---------- */

export type SectionId = 'ocr' | 'generate' | 'compare' | 'templates'

let navFn: ((s: SectionId) => void) | null = null

/** App 挂载时注册导航回调 */
export function registerNav(fn: (s: SectionId) => void): () => void {
  navFn = fn
  return () => {
    if (navFn === fn) navFn = null
  }
}

export function navTo(section: SectionId) {
  navFn?.(section)
}

let comparePrefill: { members: CrewMember[]; fileName: string } | null = null

/** 生成页把名单预填到比对页（识别清单侧） */
export function setComparePrefill(members: CrewMember[], fileName: string) {
  comparePrefill = { members, fileName }
}

/** 比对页挂载时取走预填数据（仅生效一次） */
export function consumeComparePrefill(): { members: CrewMember[]; fileName: string } | null {
  const p = comparePrefill
  comparePrefill = null
  return p
}
