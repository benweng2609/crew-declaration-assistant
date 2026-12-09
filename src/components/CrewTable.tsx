import { useState } from 'react'
import { Trash2 } from 'lucide-react'
import type { CrewMember } from '@/lib/types'
import { FIELD_KEYS, FIELD_LABELS, KEY_FIELDS, isExpired, isExpiringSoon } from '@/lib/types'
import { getMemberThumb, removeCrewMember, updateCrewMember } from '@/lib/store'
import { StatusChip } from './StatusChip'
import { ImageViewer } from './ImageViewer'
import { cn } from '@/lib/utils'

/**
 * 可编辑船员名单表格。
 * editable=true 时单元格为输入框；否则只读展示。
 * 来源列悬停快速预览，点击打开全屏查看器（缩放 / 平移 / 旋转）逐字核对。
 */
export function CrewTable({ crew, editable = true }: { crew: CrewMember[]; editable?: boolean }) {
  const [preview, setPreview] = useState<{ src: string; top: number; right: number } | null>(null)
  const [viewer, setViewer] = useState<{ src: string; caption: string } | null>(null)
  if (crew.length === 0) return null

  return (
    <div className="overflow-x-auto rounded-lg border bg-card">
      <table className="w-full min-w-[1080px] border-collapse text-sm">
        <thead>
          <tr className="border-b bg-muted/60">
            <th className="micro-label sticky left-0 z-10 bg-muted/95 px-3 py-2.5 text-left font-medium">#</th>
            {FIELD_KEYS.map((k) => (
              <th key={k} className="micro-label px-2 py-2.5 text-left font-medium">
                {FIELD_LABELS[k]}
                {KEY_FIELDS.includes(k) && <span className="ml-0.5 text-primary">*</span>}
              </th>
            ))}
            <th className="micro-label px-2 py-2.5 text-left font-medium">来源文件</th>
            {editable && <th className="w-10 px-2 py-2.5" />}
          </tr>
        </thead>
        <tbody>
          {crew.map((m, idx) => {
            const missingKey = KEY_FIELDS.some((k) => m.fields[k].trim() === '')
            return (
              <tr key={m.id} className={cn('border-b last:border-0', missingKey && 'bg-warning-soft/40')}>
                <td className="data-cell sticky left-0 z-10 bg-card px-3 py-1.5 text-muted-foreground">
                  {idx + 1}
                </td>
                {FIELD_KEYS.map((k) => {
                  const src = m.fieldSources[k]
                  const lowConf = !!m.lowConf?.[k]
                  const expiryState =
                    k === 'expiryDate'
                      ? isExpired(m.fields[k])
                        ? 'expired'
                        : isExpiringSoon(m.fields[k])
                          ? 'soon'
                          : null
                      : null
                  return (
                    <td key={k} className="px-1 py-1">
                      {editable ? (
                        <div className="relative">
                          <input
                            value={m.fields[k]}
                            onChange={(e) =>
                              updateCrewMember(m.id, {
                                fields: { ...m.fields, [k]: e.target.value },
                                fieldSources: { ...m.fieldSources, [k]: 'manual' },
                                pendingReview: false,
                                // 人工修改过即视为已核对，摘掉低置信度标记
                                lowConf: { ...m.lowConf, [k]: false },
                              })
                            }
                            title={lowConf ? '识别置信度低，请对照原证核对' : undefined}
                            className={cn(
                              'data-cell w-full min-w-[72px] rounded-md border border-transparent bg-transparent px-1.5 py-1 transition-colors',
                              'hover:border-input focus:border-primary focus:bg-background focus:outline-none',
                              !m.fields[k] && KEY_FIELDS.includes(k) && 'border-dashed border-warning',
                              lowConf && 'bg-warning-soft/70',
                              expiryState === 'expired' && 'font-semibold text-danger',
                              expiryState === 'soon' && 'font-semibold text-warning',
                            )}
                            aria-label={`${m.fields.name || `第${idx + 1}行`}的${FIELD_LABELS[k]}`}
                          />
                          {src === 'mrz' && (
                            <span className="pointer-events-none absolute -top-1.5 right-1 rounded-sm bg-accent px-1 text-[9px] font-medium text-accent-foreground">
                              机读
                            </span>
                          )}
                          {expiryState && (
                            <span
                              className={cn(
                                'pointer-events-none absolute -top-1.5 right-1 rounded-sm px-1 text-[9px] font-medium',
                                expiryState === 'expired' ? 'bg-danger-soft text-danger' : 'bg-warning-soft text-warning',
                                src === 'mrz' && 'right-9',
                              )}
                            >
                              {expiryState === 'expired' ? '已过期' : '临期'}
                            </span>
                          )}
                        </div>
                      ) : (
                        <span
                          className={cn(
                            'data-cell block px-1.5 py-1',
                            expiryState === 'expired' && 'font-semibold text-danger',
                            expiryState === 'soon' && 'font-semibold text-warning',
                          )}
                        >
                          {m.fields[k] || <span className="text-muted-foreground/50">—</span>}
                          {expiryState && <span className="ml-1 text-[11px]">{expiryState === 'expired' ? '已过期' : '临期'}</span>}
                        </span>
                      )}
                    </td>
                  )
                })}
                <td
                  className={cn(
                    'max-w-[140px] truncate px-2 py-1.5 text-xs text-muted-foreground',
                    getMemberThumb(m.id) && 'cursor-zoom-in underline-offset-2 hover:text-foreground hover:underline',
                  )}
                  title={getMemberThumb(m.id) ? '悬停预览 · 点击放大核对' : m.source}
                  onMouseEnter={(e) => {
                    const thumb = getMemberThumb(m.id)
                    if (!thumb) return
                    const r = e.currentTarget.getBoundingClientRect()
                    setPreview({ src: thumb, top: Math.min(r.top, window.innerHeight - 320), right: window.innerWidth - r.left + 8 })
                  }}
                  onMouseLeave={() => setPreview(null)}
                  onClick={() => {
                    const thumb = getMemberThumb(m.id)
                    if (thumb) setViewer({ src: thumb, caption: m.source })
                  }}
                >
                  {m.pendingReview && <span className="mr-1 rounded-sm bg-warning-soft px-1 py-0.5 font-medium text-warning">待补录</span>}
                  {m.source || '—'}
                </td>
                {editable && (
                  <td className="px-1 py-1">
                    <button
                      type="button"
                      onClick={() => removeCrewMember(m.id)}
                      className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-danger-soft hover:text-danger"
                      aria-label={`删除 ${m.fields.name || `第${idx + 1}行`}`}
                    >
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
        <StatusChip tone="muted">{crew.length} 人</StatusChip>
        <StatusChip tone={crew.every((m) => KEY_FIELDS.every((k) => m.fields[k])) ? 'success' : 'warning'}>
          {crew.every((m) => KEY_FIELDS.every((k) => m.fields[k])) ? '关键字段齐全' : '有记录缺关键字段（标黄行）'}
        </StatusChip>
        <span className="ml-auto text-[11px] text-muted-foreground">
          带「机读」标的字段来自证件机读区，准确率高；黄底字段识别置信度低，请对照原证核对（来源列悬停预览，点击放大）
        </span>
      </div>
      {preview && (
        <img
          src={preview.src}
          alt="证件原图"
          className="pointer-events-none fixed z-50 w-[28rem] max-w-[90vw] rounded-md border bg-card shadow-xl"
          style={{ top: preview.top, right: preview.right }}
        />
      )}
      {viewer && <ImageViewer src={viewer.src} caption={viewer.caption} onClose={() => setViewer(null)} />}
    </div>
  )
}
