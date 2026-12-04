import { useCallback, useRef, useState } from 'react'
import { Download, FileImage, Loader2, Plus, RotateCcw, ShieldCheck, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { FileDrop } from '@/components/FileDrop'
import { CrewTable } from '@/components/CrewTable'
import { StatusChip } from '@/components/StatusChip'
import { Button } from '@/components/ui/button'
import { parseMrz } from '@/lib/mrz'
import { extractFields } from '@/lib/extract'
import { addCrew, mergeCrew, setCrew, setMemberThumb, useCrew } from '@/lib/store'
import { createCrewMember, emptyFields, calcConfidence, FIELD_KEYS, FIELD_LABELS, type CrewMember, type FieldKey } from '@/lib/types'
import { exportWorkbook } from '@/lib/excel'
import { cn } from '@/lib/utils'

interface QueueItem {
  id: string
  file: File
  status: 'pending' | 'processing' | 'done' | 'error'
  message: string
}

export function OcrSection() {
  const crew = useCrew()
  const [queue, setQueue] = useState<QueueItem[]>([])
  const processingRef = useRef(false)

  const patchQueue = (id: string, patch: Partial<QueueItem>) =>
    setQueue((q) => q.map((it) => (it.id === id ? { ...it, ...patch } : it)))

  const recognizeOne = async (item: QueueItem): Promise<CrewMember[]> => {
    // 懒加载识别引擎：github.io 国内访问不稳定，失败时递增间隔重试 4 次
    let ocrModule: typeof import('@/lib/ocr') | null = null
    let lastErr: unknown
    for (let attempt = 0; attempt < 4 && !ocrModule; attempt++) {
      try {
        ocrModule = await import('@/lib/ocr')
      } catch (e) {
        lastErr = e
        patchQueue(item.id, { message: `识别引擎加载中（第 ${attempt + 1} 次重试）…` })
        await new Promise((r) => setTimeout(r, 800 * (attempt + 1)))
      }
    }
    if (!ocrModule) throw lastErr
    const pages = await ocrModule.ocrFile(item.file, (msg) => patchQueue(item.id, { message: msg }))
    const members: CrewMember[] = []
    for (const page of pages) {
      const text = page.text
      if (!text.trim() && !page.mrzText.trim()) continue

      // 主文本 MRZ 校验位全对才直接采用；否则与机读区兜底识别结果按字段合并（兜底识别优先）
      const mrzMain = parseMrz(text)
      const mrzAlt = mrzMain?.checksOk ? null : parseMrz(page.mrzText)
      const mrzFields: Partial<Record<FieldKey, string>> = { ...mrzMain?.fields, ...mrzAlt?.fields }
      const ocrFields = extractFields(text, page.lines)

      const fields = emptyFields()
      const fieldSources: CrewMember['fieldSources'] = {}
      for (const k of FIELD_KEYS) {
        if (mrzFields[k]) {
          fields[k] = mrzFields[k]!
          fieldSources[k] = 'mrz'
        } else if (ocrFields[k]) {
          fields[k] = ocrFields[k]!
          fieldSources[k] = 'ocr'
        }
      }

      // 外籍船员没有中文姓名，申报名单的姓名栏填护照拉丁名
      if (!fields.name && fields.nameEn && fields.nationality && fields.nationality !== '中国') {
        fields.name = fields.nameEn
        fieldSources.name = fieldSources.nameEn
      }

      // 低置信度标记：字段值在识别行中找到且行置信度 ≥ 阈值才放心；找不到或低分都标黄待核对。
      // 机读区（MRZ）字段有校验位背书，不标。
      const lowConf: Partial<Record<FieldKey, boolean>> = {}
      const norm = (s: string) => s.toUpperCase().replace(/[^0-9A-Z一-鿿]/g, '')
      for (const k of FIELD_KEYS) {
        const v = norm(fields[k])
        if (v.length < 2 || fieldSources[k] === 'mrz') continue
        const hits = page.lines.filter((l) => {
          const nl = norm(l.text)
          return nl.length >= 2 && (nl.includes(v) || v.includes(nl))
        })
        if (hits.length === 0 || Math.max(...hits.map((l) => l.confidence)) < 0.85) lowConf[k] = true
      }

      const meaningful = fields.name || fields.docNumber || fields.nameEn
      if (!meaningful && members.length > 0) {
        // 本页没有提取到关键信息（可能是证书背面/附加页），把空白字段补到上一条
        const prev = members[members.length - 1]
        for (const k of FIELD_KEYS) {
          if (!prev.fields[k] && fields[k]) {
            prev.fields[k] = fields[k]
            prev.fieldSources[k] = fieldSources[k]
            if (lowConf[k]) prev.lowConf = { ...prev.lowConf, [k]: true }
          }
        }
        prev.confidence = calcConfidence(prev.fields)
        continue
      }

      const member = createCrewMember({
        fields,
        fieldSources,
        lowConf,
        source: pages.length > 1 ? `${item.file.name} · 第${page.page}页` : item.file.name,
        confidence: calcConfidence(fields),
      })
      // 缩略图登记（仅内存），结果表格悬停「来源文件」可核对原图
      if (page.thumb) setMemberThumb(member.id, page.thumb)
      members.push(member)
    }
    return members
  }

  const processQueue = useCallback(async (items: QueueItem[]) => {
    if (processingRef.current) return
    processingRef.current = true
    let totalAdded = 0
    let totalMerged = 0
    let totalFailed = 0
    // 多文件并行：识别引擎池在 ocr 层限流（2~4 个 worker），这里全部同时启动
    await Promise.all(
      items.map(async (item) => {
        patchQueue(item.id, { status: 'processing', message: '识别中…' })
        try {
          const members = await recognizeOne(item)
          if (members.length > 0) {
            const { added, merged } = mergeCrew(members)
            totalAdded += added
            totalMerged += merged
            const fastPages = members.filter((m) => m.fieldSources.docNumber === 'mrz').length
            patchQueue(item.id, {
              status: 'done',
              message: `识别 ${members.length} 份证件 · 新增 ${added} 人${merged > 0 ? ` · 合并到已有 ${merged} 份` : ''}${fastPages > 0 ? ` · ${fastPages} 人机读区校验通过` : ''}`,
            })
          } else {
            totalFailed++
            patchQueue(item.id, { status: 'error', message: '未提取到有效信息，请检查图片清晰度' })
          }
        } catch (e) {
          totalFailed++
          const raw = e instanceof Error ? e.message : ''
          patchQueue(item.id, {
            status: 'error',
            message: /dynamically imported|fetch/i.test(raw) ? '识别引擎加载失败，请刷新页面后重试' : raw || '识别失败',
          })
        }
      }),
    )
    processingRef.current = false
    if (items.length > 1) {
      if (totalAdded + totalMerged > 0) {
        toast.success(
          `批量识别完成：新增 ${totalAdded} 人${totalMerged > 0 ? `，按人合并 ${totalMerged} 份证件` : ''}${totalFailed > 0 ? `，${totalFailed} 个文件失败` : ''}`,
        )
      } else {
        toast.error(`${totalFailed} 个文件均未识别出有效信息`)
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const onFiles = useCallback(
    (files: File[]) => {
      const valid = files.filter((f) => f.type.startsWith('image/') || /\.pdf$/i.test(f.name))
      if (valid.length < files.length) toast.warning('已跳过不支持的文件（仅支持图片和 PDF）')
      if (valid.length === 0) return
      const items: QueueItem[] = valid.map((f) => ({
        id: `q_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        file: f,
        status: 'pending',
        message: '等待识别',
      }))
      setQueue((q) => [...items, ...q])
      void processQueue(items)
    },
    [processQueue],
  )

  const exportRecognition = () => {
    const headers = ['序号', ...FIELD_KEYS.map((k) => FIELD_LABELS[k]), '来源文件']
    const aoa: (string | number)[][] = [headers]
    crew.forEach((m, i) => {
      aoa.push([i + 1, ...FIELD_KEYS.map((k) => m.fields[k]), m.source])
    })
    const date = new Date().toISOString().slice(0, 10).replace(/-/g, '')
    exportWorkbook([{ name: '证件识别清单', aoa }], `证件识别清单_${date}.xlsx`)
    toast.success('识别清单已导出')
  }

  const busy = queue.some((q) => q.status === 'processing' || q.status === 'pending')

  return (
    <div className="space-y-6">
      <header>
        <p className="micro-label mb-1">01 · 证件识别</p>
        <h2 className="text-2xl font-semibold tracking-tight">批量上传证件，自动按人汇总</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          十几名船员的海员证、护照、适任证书（图片或 PDF）可一次性混合拖入；同一个人的多份证件自动合并为一行，
          海员证优先作为主证件，其余证件自动补全职务、出生地等字段。
        </p>
      </header>

      <FileDrop
        accept="image/*,.pdf"
        onFiles={onFiles}
        title="点击选择或拖入证件图片 / PDF，支持整批多选"
        hint="同一船员的多个证件自动按人合并 · 建议图片清晰、四角完整 · 首次使用需下载识别模型（约 22MB）"
      />

      {queue.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <p className="micro-label">识别队列</p>
            <button
              type="button"
              onClick={() => setQueue((q) => q.filter((it) => it.status === 'processing' || it.status === 'pending'))}
              className="text-xs text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline"
            >
              清除已完成
            </button>
          </div>
          <ul className="space-y-1.5">
            {queue.map((it) => (
              <li
                key={it.id}
                className={cn(
                  'flex items-center gap-3 rounded-md border bg-card px-3 py-2 text-sm',
                  it.status === 'processing' && 'shimmer',
                )}
              >
                {it.status === 'processing' || it.status === 'pending' ? (
                  <Loader2 className="h-4 w-4 animate-spin text-primary" />
                ) : (
                  <FileImage className="h-4 w-4 text-muted-foreground" />
                )}
                <span className="min-w-0 flex-1 truncate font-medium">{it.file.name}</span>
                <span className="hidden max-w-[320px] truncate text-xs text-muted-foreground md:block">{it.message}</span>
                <StatusChip tone={it.status === 'done' ? 'success' : it.status === 'error' ? 'danger' : 'accent'}>
                  {it.status === 'done' ? '完成' : it.status === 'error' ? '失败' : '识别中'}
                </StatusChip>
              </li>
            ))}
          </ul>
        </div>
      )}

      {crew.length > 0 && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <p className="micro-label mr-auto">识别结果 · 可直接点击单元格修正</p>
            <Button variant="outline" size="sm" onClick={() => addCrew([createCrewMember({ source: '手工添加' })])}>
              <Plus className="mr-1 h-3.5 w-3.5" /> 添加一行
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setCrew([])
                toast.info('名单已清空')
              }}
            >
              <Trash2 className="mr-1 h-3.5 w-3.5" /> 清空
            </Button>
            <Button size="sm" onClick={exportRecognition} disabled={busy}>
              <Download className="mr-1 h-3.5 w-3.5" /> 导出识别清单 Excel
            </Button>
          </div>
          <CrewTable crew={crew} editable />
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <ShieldCheck className="h-3.5 w-3.5 text-success" />
            全部识别与解析均在本地浏览器完成，证件图片不会上传到任何服务器。
            <RotateCcw className="ml-2 h-3 w-3" />
            识别结果请逐条核对后再用于申报。
          </p>
        </div>
      )}
    </div>
  )
}
