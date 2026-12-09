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
    // 主证件升级（如先有适任证书、后识别出海员证）：整组替换证件字段
    if (docPriority(m.fields.docType) > docPriority(prev.fields.docType)) {
      for (const k of DOC_FIELDS) {
        if (m.fields[k]) {
          fields[k] = m.fields[k]
          fieldSources[k] = m.fieldSources[k] ?? 'ocr'
        }
      }
    }
    // 其余字段只补空白（如从证书补职务、从护照补出生地）
    for (const k of FIELD_KEYS) {
      if (!fields[k] && m.fields[k]) {
        fields[k] = m.fields[k]
        fieldSources[k] = m.fieldSources[k] ?? 'ocr'
      }
    }
    next[idx] = {
      ...prev,
      fields,
      fieldSources,
      source: prev.source ? `${prev.source}；${m.source}` : m.source,
      confidence: calcConfidence(fields),
    }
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
