import { useState } from 'react'
import { Check, Filter, Trash2 } from 'lucide-react'
import type { CrewMember, FieldKey } from '@/lib/types'
import { FIELD_KEYS, FIELD_LABELS, KEY_FIELDS, isExpired, isExpiringSoon } from '@/lib/types'
import { getMemberFieldBox, getMemberThumb, removeCrewMember, updateCrewMember } from '@/lib/store'
import { StatusChip } from './StatusChip'
import { ImageViewer } from './ImageViewer'
import { cn } from '@/lib/utils'

const hasIssue = (m: CrewMember) => m.pendingReview || KEY_FIELDS.some((k) => !m.fields[k]) || FIELD_KEYS.some((k) => m.lowConf?.[k])

type ReviewState = { memberId: string; key: FieldKey; fullSrc: string; cropSrc?: string; showFull: boolean }

/** 可编辑名单：黄底字段可直接打开局部原图、切换候选值并连续复核。 */
export function CrewTable({ crew, editable = true }: { crew: CrewMember[]; editable?: boolean }) {
  const [preview, setPreview] = useState<{ src: string; top: number; right: number } | null>(null)
  const [viewer, setViewer] = useState<{ src: string; caption: string } | null>(null)
  const [onlyIssues, setOnlyIssues] = useState(false)
  const [review, setReview] = useState<ReviewState | null>(null)
  const visibleCrew = onlyIssues ? crew.filter(hasIssue) : crew
  const issueCount = crew.filter(hasIssue).length
  const reviewItems = crew.flatMap((m) => FIELD_KEYS.filter((k) => m.lowConf?.[k] || (KEY_FIELDS.includes(k) && !m.fields[k])).map((key) => ({ m, key })))
  if (crew.length === 0) return null

  const openReview = async (m: CrewMember, key: FieldKey, showFull = false) => {
    const fullSrc = getMemberThumb(m.id)
    if (!fullSrc) return
    const box = getMemberFieldBox(m.id, key)
    let cropSrc: string | undefined
    try {
      if (box) {
        const image = new Image()
        image.src = fullSrc
        await image.decode()
        const sx = image.naturalWidth / box.imageWidth
        const sy = image.naturalHeight / box.imageHeight
        // 保留字段标签和左右上下文，避免只截到几位数字，无法确认栏位。
        const cropW = Math.max(box.width * 2.4, 320)
        const cropH = Math.max(box.height * 5, 140)
        const x = Math.max(0, (box.x + box.width / 2 - cropW / 2) * sx)
        const y = Math.max(0, (box.y + box.height / 2 - cropH / 2) * sy)
        const w = Math.min(image.naturalWidth - x, cropW * sx)
        const h = Math.min(image.naturalHeight - y, cropH * sy)
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(w * 2))
        canvas.height = Math.max(1, Math.round(h * 2))
        canvas.getContext('2d')!.drawImage(image, x, y, w, h, 0, 0, canvas.width, canvas.height)
        cropSrc = canvas.toDataURL('image/jpeg', 0.9)
      }
    } catch {
      // 局部裁图失败时仍打开整页，避免核对流程被图片解码问题中断。
    }
    setReview({ memberId: m.id, key, fullSrc, cropSrc, showFull })
  }

  const confirmAndNext = (value: string) => {
    if (!review) return
    const current = crew.find((m) => m.id === review.memberId)
    if (!current) return setReview(null)
    const key = review.key
    const index = reviewItems.findIndex((r) => r.m.id === review.memberId && r.key === key)
    updateCrewMember(current.id, {
      fields: { ...current.fields, [key]: value },
      fieldSources: { ...current.fieldSources, [key]: 'manual' },
      lowConf: { ...current.lowConf, [key]: false },
      pendingReview: false,
    })
    const next = reviewItems[index + 1]
    setReview(null)
    if (next) void openReview(next.m, next.key)
  }

  const reviewMember = review && crew.find((m) => m.id === review.memberId)

  return (
    <div className="overflow-x-auto rounded-lg border bg-card">
      {editable && (
        <div className="flex items-center gap-2 border-b bg-muted/30 px-3 py-2">
          <button
            type="button"
            onClick={() => setOnlyIssues((v) => !v)}
            className={cn('flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs', onlyIssues ? 'border-primary bg-accent text-accent-foreground' : 'bg-card')}
            aria-pressed={onlyIssues}
          >
            <Filter className="h-3.5 w-3.5" />只看异常（{issueCount}）
          </button>
          <span className="text-[11px] text-muted-foreground">点击黄底或缺失字段核对局部原图，确认后自动跳到下一项</span>
        </div>
      )}
      <table className="w-full min-w-[1240px] border-collapse text-sm">
        <thead>
          <tr className="border-b bg-muted/60">
            <th className="micro-label sticky left-0 z-10 bg-muted/95 px-3 py-2.5 text-left font-medium">#</th>
            {FIELD_KEYS.map((k) => (
              <th key={k} className="micro-label px-2 py-2.5 text-left font-medium">
                {FIELD_LABELS[k]}{KEY_FIELDS.includes(k) && <span className="ml-0.5 text-primary">*</span>}
              </th>
            ))}
            <th className="micro-label px-2 py-2.5 text-left font-medium">来源文件</th>
            {editable && <th className="w-10 px-2 py-2.5" />}
          </tr>
        </thead>
        <tbody>
          {visibleCrew.map((m) => {
            const idx = crew.indexOf(m)
            const missingKey = KEY_FIELDS.some((k) => m.fields[k].trim() === '')
            return (
              <tr key={m.id} className={cn('border-b last:border-0', missingKey && 'bg-warning-soft/40')}>
                <td className="data-cell sticky left-0 z-10 bg-card px-3 py-1.5 text-muted-foreground">{idx + 1}</td>
                {FIELD_KEYS.map((k) => {
                  const src = m.fieldSources[k]
                  const lowConf = !!m.lowConf?.[k]
                  const needsReview = lowConf || (!m.fields[k] && KEY_FIELDS.includes(k))
                  const expiryState = k === 'expiryDate' ? (isExpired(m.fields[k]) ? 'expired' : isExpiringSoon(m.fields[k]) ? 'soon' : null) : null
                  return (
                    <td key={k} className="px-1 py-1">
                      {editable ? (
                        <div className="relative">
                          <input
                            value={m.fields[k]}
                            onChange={(e) => updateCrewMember(m.id, {
                              fields: { ...m.fields, [k]: e.target.value },
                              fieldSources: { ...m.fieldSources, [k]: 'manual' },
                              pendingReview: false,
                              lowConf: { ...m.lowConf, [k]: false },
                            })}
                            onClick={() => { if (needsReview && getMemberThumb(m.id)) void openReview(m, k) }}
                            title={needsReview ? '点击打开对应原图核对' : undefined}
                            className={cn(
                              'data-cell w-full min-w-[72px] rounded-md border border-transparent bg-transparent px-1.5 py-1 tabular-nums transition-colors',
                              (k === 'birthDate' || k === 'issueDate' || k === 'expiryDate') && 'min-w-[108px]',
                              'hover:border-input focus:border-primary focus:bg-background focus:outline-none',
                              needsReview && 'cursor-pointer',
                              !m.fields[k] && KEY_FIELDS.includes(k) && 'border-dashed border-warning',
                              lowConf && 'bg-warning-soft/70',
                              expiryState === 'expired' && 'font-semibold text-danger',
                              expiryState === 'soon' && 'font-semibold text-warning',
                            )}
                            aria-label={`${m.fields.name || `第${idx + 1}行`}的${FIELD_LABELS[k]}`}
                          />
                          {src === 'mrz' && <span className="pointer-events-none absolute -top-1.5 right-1 rounded-sm bg-accent px-1 text-[9px] font-medium text-accent-foreground">机读</span>}
                          {expiryState && (
                            <span className={cn('pointer-events-none absolute -top-1.5 right-1 rounded-sm px-1 text-[9px] font-medium', expiryState === 'expired' ? 'bg-danger-soft text-danger' : 'bg-warning-soft text-warning', src === 'mrz' && 'right-9')}>
                              {expiryState === 'expired' ? '已过期' : '临期'}
                            </span>
                          )}
                        </div>
                      ) : (
                        <span className={cn('data-cell block px-1.5 py-1', expiryState === 'expired' && 'font-semibold text-danger', expiryState === 'soon' && 'font-semibold text-warning')}>
                          {m.fields[k] || <span className="text-muted-foreground/50">—</span>}
                          {expiryState && <span className="ml-1 text-[11px]">{expiryState === 'expired' ? '已过期' : '临期'}</span>}
                        </span>
                      )}
                    </td>
                  )
                })}
                <td
                  className={cn('max-w-[140px] truncate px-2 py-1.5 text-xs text-muted-foreground', getMemberThumb(m.id) && 'cursor-zoom-in underline-offset-2 hover:text-foreground hover:underline')}
                  title={getMemberThumb(m.id) ? '悬停预览 · 点击放大核对' : m.source}
                  onMouseEnter={(e) => {
                    const thumb = getMemberThumb(m.id)
                    if (!thumb) return
                    const r = e.currentTarget.getBoundingClientRect()
                    setPreview({ src: thumb, top: Math.min(r.top, window.innerHeight - 320), right: window.innerWidth - r.left + 8 })
                  }}
                  onMouseLeave={() => setPreview(null)}
                  onClick={() => { const thumb = getMemberThumb(m.id); if (thumb) setViewer({ src: thumb, caption: m.source }) }}
                >
                  {m.pendingReview && <span className="mr-1 rounded-sm bg-warning-soft px-1 py-0.5 font-medium text-warning">待补录</span>}
                  {m.source || '—'}
                </td>
                {editable && (
                  <td className="px-1 py-1">
                    <button type="button" onClick={() => removeCrewMember(m.id)} className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-danger-soft hover:text-danger" aria-label={`删除 ${m.fields.name || `第${idx + 1}行`}`}>
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </td>
                )}
              </tr>
            )
          })}
        </tbody>
      </table>
      <div className="flex items-center gap-2 border-t bg-muted/40 px-3 py-2">
        <StatusChip tone="muted">{visibleCrew.length} / {crew.length} 人</StatusChip>
        <StatusChip tone={issueCount === 0 ? 'success' : 'warning'}>{issueCount === 0 ? '无待核异常' : `${issueCount} 人需核对`}</StatusChip>
        <span className="ml-auto text-[11px] text-muted-foreground">「机读」字段有校验位背书；人工修改和候选值确认会保留</span>
      </div>
      {preview && <img src={preview.src} alt="证件原图" className="pointer-events-none fixed z-50 w-[28rem] max-w-[90vw] rounded-md border bg-card shadow-xl" style={{ top: preview.top, right: preview.right }} />}
      {viewer && <ImageViewer src={viewer.src} caption={viewer.caption} onClose={() => setViewer(null)} />}
      {review && reviewMember && (
        <ImageViewer src={review.showFull || !review.cropSrc ? review.fullSrc : review.cropSrc} caption={`${reviewMember.fields.name || reviewMember.fields.nameEn || '待补录'} · ${FIELD_LABELS[review.key]}`} onClose={() => setReview(null)}>
          <div className="space-y-2 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium">候选值（当前：{reviewMember.fields[review.key] || '空白'}）</span>
              {review.cropSrc && <button type="button" className="rounded border px-2 py-1" onClick={() => setReview({ ...review, showFull: !review.showFull })}>{review.showFull ? '查看局部' : '查看整页'}</button>}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(reviewMember.fieldCandidates?.[review.key] ?? []).map((value) => (
                <button key={value} type="button" onClick={() => confirmAndNext(value)} className={cn('rounded-md border px-2 py-1.5 text-left', value === reviewMember.fields[review.key] && 'border-primary bg-accent')}>{value}</button>
              ))}
            </div>
            <button type="button" disabled={!reviewMember.fields[review.key]} onClick={() => confirmAndNext(reviewMember.fields[review.key])} className="flex w-full items-center justify-center gap-1.5 rounded-md bg-primary px-3 py-2 font-medium text-primary-foreground disabled:opacity-40">
              <Check className="h-3.5 w-3.5" />确认当前值，核对下一项
            </button>
          </div>
        </ImageViewer>
      )}
    </div>
  )
}
