import { useSyncExternalStore } from 'react'
import type { CrewMember } from './types'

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

export function updateCrewMember(id: string, patch: Partial<CrewMember>) {
  crew = crew.map((m) => (m.id === id ? { ...m, ...patch } : m))
  emit()
}

export function removeCrewMember(id: string) {
  crew = crew.filter((m) => m.id !== id)
  emit()
}

export function subscribeCrew(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useCrew(): CrewMember[] {
  return useSyncExternalStore(subscribeCrew, getCrew)
}
