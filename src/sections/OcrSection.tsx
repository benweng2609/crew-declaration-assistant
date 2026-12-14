import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, Download, FileImage, Loader2, Plus, RotateCcw, ShieldCheck, Trash2, UserPlus } from 'lucide-react'
import { toast } from 'sonner'
import { FileDrop } from '@/components/FileDrop'
import { CrewTable } from '@/components/CrewTable'
import { StatusChip } from '@/components/StatusChip'
import { ImageViewer } from '@/components/ImageViewer'
import { Button } from '@/components/ui/button'
import { parseMrz } from '@/lib/mrz'
import { isLowMemoryMode, setLowMemoryMode } from '@/lib/paddle'
import { extractFields } from '@/lib/extract'
import {
  addCrew,
  addUnresolvedPages,
  clearUnresolvedPages,
  ignoreUnresolvedPage,
  mergeCrew,
  removeUnresolvedPage,
  setCrew,
  setMemberThumb,
  setMemberFieldBox,
  useCrew,
  useUnresolvedPages,
  type UnresolvedPage,
} from '@/lib/store'
import { createCrewMember, emptyFields, calcConfidence, FIELD_KEYS, FIELD_LABELS, normalizeDate, type CrewMember, type FieldKey } from '@/lib/types'
import { exportWorkbook } from '@/lib/excel'
import { cn } from '@/lib/utils'

interface QueueItem {
  id: string
  file: File
  status: 'pending' | 'processing' | 'done' | 'error'
  message: string
  startedAt: number
}

export function OcrSection() {
  const crew = useCrew()
  const unresolvedPages = useUnresolvedPages()
  const [queue, setQueue] = useState<QueueItem[]>([])
  const [viewer, setViewer] = useState<{ src: string; caption: string } | null>(null)
  const [lowMemory, setLowMemory] = useState(isLowMemoryMode)
  const processingRef = useRef(false)
  const waitingFilesRef = useRef<QueueItem[]>([])

  const patchQueue = (id: string, patch: Partial<QueueItem>) =>
    setQueue((q) => q.map((it) => (it.id === id ? { ...it, ...patch } : it)))

  /** 手工补录：空白行已在识别时自动保留，这里只关闭提示，避免重复计人 */
  const reenterPage = (p: UnresolvedPage) => {
    removeUnresolvedPage(p.id)
    toast.success('该页已在名单中保留待补录行，请对照原图填写（点击来源列可放大）')
  }

  const recognizeOne = async (item: QueueItem): Promise<{ members: CrewMember[]; unresolved: UnresolvedPage[]; timingText: string }> => {
    // 原生 import() 遇到网络请求悬置时可能永远不 reject，必须主动限时，
    // 否则界面会只显示「识别中」，连 PDF 读取和模型下载阶段都进不去。
    let ocrModule: typeof import('@/lib/ocr') | null = null
    let lastErr: unknown
    for (let attempt = 0; attempt < 3 && !ocrModule; attempt++) {
      patchQueue(item.id, { message: attempt === 0 ? '正在加载识别组件…' : `识别组件加载超时，正在重试（第 ${attempt + 1}/3 次）…` })
      let importTimer = 0
      try {
        ocrModule = await Promise.race([
          import('@/lib/ocr'),
          new Promise<never>((_, reject) => {
            importTimer = window.setTimeout(() => reject(new Error('识别组件加载超时，请刷新页面后重试')), 20_000)
          }),
        ])
      } catch (e) {
        lastErr = e
        await new Promise((r) => setTimeout(r, 800 * (attempt + 1)))
      } finally {
        window.clearTimeout(importTimer)
      }
    }
    if (!ocrModule) throw new Error('识别组件加载失败，请刷新页面并确认网络可访问 GitHub 后再试', { cause: lastErr })
    let rawPages: Awaited<ReturnType<typeof ocrModule.ocrFile>>
    let fileTimer = 0
    try {
      rawPages = await Promise.race([
        ocrModule.ocrFile(item.file, (msg) => patchQueue(item.id, { message: msg })),
        new Promise<never>((_, reject) => {
          fileTimer = window.setTimeout(() => reject(new Error('文件处理超过 15 分钟，请拆分为较小文件后重试')), 15 * 60_000)
        }),
      ])
    } finally {
      window.clearTimeout(fileTimer)
    }
    // JPEG2000 一页可能拆成背景、注意事项、资料页多图；按物理页合并，避免重复计人或漏人
    const pageGroups = new Map<number, typeof rawPages>()
    for (const page of rawPages) {
      const key = Math.floor(page.page)
      pageGroups.set(key, [...(pageGroups.get(key) ?? []), page])
    }
    const pages = [...pageGroups.values()].map((group) => {
      const primary = [...group].sort((a, b) => {
        const score = (p: (typeof group)[number]) =>
          (parseMrz(p.text)?.checksOk ? 1000 : 0) + (p.text.match(/\d{1,2}\s*[A-Z]{3}\s*\d{4}/gi)?.length ?? 0) * 20 + p.lines.length
        return score(b) - score(a)
      })[0]
      return {
        ...primary,
        page: Math.floor(primary.page),
        text: group.map((p) => p.text).filter(Boolean).join('\n'),
        mrzText: group.map((p) => p.mrzText).filter(Boolean).join('\n'),
      }
    })
    const members: CrewMember[] = []
    const emptyPages: typeof pages = []
    for (const page of pages) {
      const text = page.text
      if (!text.trim() && !page.mrzText.trim()) {
        emptyPages.push(page)
        continue
      }

      // 主文本与机读区兜底结果合并；同字段优先保留主文本中已通过校验的值，兜底补齐缺失字段（尤其姓名）
      const mrzMain = parseMrz(text)
      const mrzAlt = parseMrz(page.mrzText)
      const mrzFields: Partial<Record<FieldKey, string>> = { ...mrzAlt?.fields, ...mrzMain?.fields }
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

      const travelDocument = /PASPOR|PASSPORT|TGLHABIS|DATEOFEXPIRY/i.test(text)
      if (!fields.docNumber && travelDocument) {
        const candidate = text.match(/^\s*[A-Z]\d{7,8}\s*$/im)?.[0].trim()
        if (candidate) {
          fields.docNumber = candidate
          fieldSources.docNumber = 'ocr'
        }
      }

      // 外籍船员没有中文姓名，申报名单的姓名栏填护照拉丁名；国籍漏读不应阻碍姓名入库
      if (!fields.name && fields.nameEn && fields.nationality !== '中国' && (fields.nationality || travelDocument)) {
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
      // 日期逻辑交叉校验：不自动猜改，矛盾字段标黄要求人工核对。
      if (fieldSources.docNumber === 'ocr' && (norm(fields.docNumber).length < 7 || /[-–—]/.test(fields.docNumber))) {
        lowConf.docNumber = true
      }
      for (const k of ['docNumber', 'birthDate', 'expiryDate'] as const) {
        const main = mrzMain?.fields[k]
        const alt = mrzAlt?.fields[k]
        if (main && alt && main !== alt) lowConf[k] = true
      }
      if (fields.issueDate && fields.expiryDate && fields.issueDate > fields.expiryDate) {
        lowConf.issueDate = lowConf.expiryDate = true
      }
      if (fields.birthDate && fields.issueDate && fields.birthDate >= fields.issueDate) {
        lowConf.birthDate = lowConf.issueDate = true
      }

      const hasPersonData = /\b\d{1,2}\s*[A-Z]{3}\s*\d{4}\b/i.test(text) || (fields.issueDate && fields.expiryDate)
      const additionalNameLabel = /^(TAMBAHAN\s+)?ADDITIONAL$/i.test(fields.nameEn)
      const meaningful = fields.name || fields.docNumber || (fields.nameEn && !additionalNameLabel) || (travelDocument && hasPersonData)
      if (!meaningful) {
        if (members.length > 0 && pages.length === 1) {
          // 单页证件的局部结果可把空白字段补到已识别人员；多页文件不能跨页吞掉漏读人员
          const prev = members[members.length - 1]
          for (const k of FIELD_KEYS) {
            if (!prev.fields[k] && fields[k]) {
              prev.fields[k] = fields[k]
              prev.fieldSources[k] = fieldSources[k]
              if (lowConf[k]) prev.lowConf = { ...prev.lowConf, [k]: true }
            }
          }
          prev.confidence = calcConfidence(prev.fields)
        } else {
          emptyPages.push(page)
        }
        continue
      }

      const fieldCandidates: CrewMember['fieldCandidates'] = {}
      for (const k of FIELD_KEYS) {
        const values = [mrzMain?.fields[k], mrzAlt?.fields[k], ocrFields[k], fields[k]].filter((v): v is string => !!v)
        fieldCandidates[k] = [...new Set(values)]
      }
      const member = createCrewMember({
        fields,
        fieldSources,
        fieldCandidates,
        lowConf,
        source: pages.length > 1 ? `${item.file.name} · 第${page.page}页` : item.file.name,
        confidence: calcConfidence(fields),
      })
      // 缩略图与字段坐标登记（仅内存），供黄底字段直接打开局部原图
      if (page.thumb) {
        setMemberThumb(member.id, page.thumb)
        for (const k of FIELD_KEYS) {
          const v = norm(fields[k])
          if (!v) continue
          const isDate = k === 'birthDate' || k === 'issueDate' || k === 'expiryDate'
          const hits = page.lines.flatMap((l) => {
            if (!l.box) return []
            const nl = norm(l.text)
            // 短行、杂点和单个数字不能反向匹配字段，否则照片会被当成日期框。
            const exactDate = isDate && normalizeDate(l.text) === fields[k]
            const exact = nl === v
            const containsField = nl.length > v.length && nl.includes(v)
            const partial = !isDate && nl.length >= Math.max(3, Math.ceil(v.length * 0.7)) && v.includes(nl)
            if (!exactDate && !exact && !containsField && !partial) return []
            return [{ line: l, score: exactDate || exact ? 3 : containsField ? 2 : 1 }]
          })
          const hit = hits.sort((a, b) => b.score - a.score || b.line.text.length - a.line.text.length)[0]?.line
          if (hit?.box) setMemberFieldBox(member.id, k, { ...hit.box, imageWidth: page.imageWidth, imageHeight: page.imageHeight })
        }
      }
      members.push(member)
    }
    // 未读出页也先保留一条名单记录：宁可待补录，也不能静默漏掉整名船员。
    // 空白页、签注页可在下方「忽略」，会连同占位记录一起删除。
    const unresolved = emptyPages.map((page) => {
      const member = createCrewMember({
        pendingReview: true,
        source: `${item.file.name} · 第${page.page}页（待补录）`,
      })
      if (page.thumb) setMemberThumb(member.id, page.thumb)
      members.push(member)
      return {
        id: `u_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        fileName: item.file.name,
        page: page.page,
        image: page.thumb,
        memberId: member.id,
      }
    })
    const sum = (key: 'renderMs' | 'queueMs' | 'initMs' | 'paddleMs' | 'mrzMs') => rawPages.reduce((n, p) => n + (p.timing[key] ?? 0), 0) / 1000
    const timingText = `渲染 ${sum('renderMs').toFixed(1)} 秒 · 排队 ${sum('queueMs').toFixed(1)} 秒 · 初始化 ${sum('initMs').toFixed(1)} 秒 · 首扫 ${sum('paddleMs').toFixed(1)} 秒 · 机读补扫 ${sum('mrzMs').toFixed(1)} 秒`
    return { members, unresolved, timingText }
  }

  const processQueue = useCallback(async (newItems: QueueItem[]) => {
    if (processingRef.current) {
      waitingFilesRef.current.push(...newItems)
      return
    }
    processingRef.current = true
    const batchStartedAt = Date.now()
    let totalAdded = 0
    let totalMerged = 0
    let totalFailed = 0
    let totalUnresolved = 0
    let totalFiles = 0
    const elapsed = (startedAt: number) => `${((Date.now() - startedAt) / 1000).toFixed(1)} 秒`
    let items = newItems
    while (items.length > 0) {
      totalFiles += items.length
      // 每次只渲染一个文件；否则多个 PDF 会在等待 OCR 时同时驻留高清画布。
      for (const item of items) {
        patchQueue(item.id, { status: 'processing', message: '识别中…' })
        try {
          const { members, unresolved, timingText } = await recognizeOne(item)
          const recognized = members.filter((m) => !m.pendingReview).length
          addUnresolvedPages(unresolved)
          totalUnresolved += unresolved.length
          if (members.length > 0) {
            const { added, merged } = mergeCrew(members)
            const addedRecognized = Math.max(0, added - unresolved.length)
            totalAdded += addedRecognized
            totalMerged += merged
            const fastPages = members.filter((m) => m.fieldSources.docNumber === 'mrz').length
            patchQueue(item.id, {
              status: 'done',
              message: `识出 ${recognized} 名船员 · 新增 ${addedRecognized} 人${merged > 0 ? ` · 合并 ${merged} 份证件` : ''}${fastPages > 0 ? ` · ${fastPages} 人机读区校验通过` : ''}${unresolved.length > 0 ? ` · ${unresolved.length} 页已保留待补录` : ''} · 总耗时 ${elapsed(item.startedAt)}（${timingText}）`,
            })
          } else {
            totalFailed++
            patchQueue(item.id, {
              status: 'error',
              message: `未提取到有效信息，请检查文件内容 · 耗时 ${elapsed(item.startedAt)}`,
            })
          }
        } catch (e) {
          totalFailed++
          const raw = e instanceof Error ? e.message : ''
          patchQueue(item.id, {
            status: 'error',
            message: /dynamically imported|fetch/i.test(raw) ? '识别引擎加载失败，请刷新页面后重试' : raw || '识别失败',
          })
        }
      }
      items = waitingFilesRef.current.splice(0)
    }
    processingRef.current = false
    if (totalFiles > 1) {
      if (totalAdded + totalMerged + totalUnresolved > 0) {
        toast.success(
          `批量处理完成：识出并新增 ${totalAdded} 人${totalMerged > 0 ? `，按人合并 ${totalMerged} 份证件` : ''}${totalFailed > 0 ? `，${totalFailed} 个文件失败` : ''}${totalUnresolved > 0 ? `，${totalUnresolved} 页已保留待补录` : ''} · 总耗时 ${elapsed(batchStartedAt)}`,
        )
      } else {
        toast.error(`${totalFailed} 个文件均未识别出有效信息`)
      }
    } else if (totalUnresolved > 0) {
      toast.warning(`已保留 ${totalUnresolved} 条待补录记录，请核对原页；无关页面可忽略`)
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
        startedAt: Date.now(),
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
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!busy) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [busy])
  const pendingCount = crew.filter((m) => m.pendingReview).length
  const recognizedCount = crew.length - pendingCount
  const reviewCount = crew.filter((m) => FIELD_KEYS.some((k) => !m.fields[k] || m.lowConf?.[k])).length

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

      <label className={cn('flex w-fit items-start gap-2 text-sm', busy ? 'cursor-not-allowed opacity-60' : 'cursor-pointer')}>
        <input
          type="checkbox"
          className="mt-0.5 h-4 w-4 accent-primary"
          checked={lowMemory}
          disabled={busy}
          onChange={(e) => {
            setLowMemoryMode(e.target.checked)
            setLowMemory(e.target.checked)
            toast.info(e.target.checked ? '已启用低内存模式：使用 WASM，逐文件处理' : '已恢复自动硬件加速')
          }}
        />
        <span>
          <span className="font-medium">低内存模式</span>
          <span className="ml-2 text-xs text-muted-foreground">核显、小内存电脑推荐；自动检测可在此处调整，识别中不可切换</span>
        </span>
      </label>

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
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{it.file.name}</p>
                  <p className="mt-0.5 whitespace-normal break-words text-xs text-muted-foreground">
                    {it.message}
                    {(it.status === 'processing' || it.status === 'pending') && ` · 已等待 ${Math.floor((now - it.startedAt) / 1000)} 秒`}
                  </p>
                </div>
                <StatusChip tone={it.status === 'done' ? 'success' : it.status === 'error' ? 'danger' : 'accent'}>
                  {it.status === 'done' ? '完成' : it.status === 'error' ? '失败' : '识别中'}
                </StatusChip>
              </li>
            ))}
          </ul>
        </div>
      )}

      {(crew.length > 0 || unresolvedPages.length > 0) && (
        <div className="rounded-lg border bg-card px-4 py-3" aria-live="polite">
          <p className="text-sm font-medium">
            已识别 <span className="text-lg font-semibold text-success">{recognizedCount}</span> 名船员
            <span className="mx-2 text-muted-foreground">·</span>
            <span className={cn(pendingCount > 0 && 'text-warning')}>{pendingCount} 人已留行待补录</span>
            <span className="mx-2 text-muted-foreground">·</span>
            <span className={cn(reviewCount > 0 && 'text-warning')}>{reviewCount} 人字段待核对</span>
          </p>
          {unresolvedPages.length > 0 && (
            <p className="mt-1 text-xs text-muted-foreground">未读出页按每页 1 人核对补录；空白页、签注页等无关页面可忽略。</p>
          )}
        </div>
      )}

      {unresolvedPages.length > 0 && (
        <div className="space-y-3 rounded-lg border border-warning/60 bg-warning-soft/40 p-4">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">有 {unresolvedPages.length} 页未识别出人员信息，可能需要补录</p>
              <p className="mt-1 text-xs text-muted-foreground">
                这些页面可能是空白页、证书背面，也可能是识别失败的证件页。点击缩略图放大核对：确属证件页的，点「补录」对照原图手工录入；无关页面点「忽略」。
              </p>
            </div>
            <button
              type="button"
              onClick={clearUnresolvedPages}
              className="shrink-0 text-xs text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline"
            >
              全部忽略
            </button>
          </div>
          <ul className="flex gap-3 overflow-x-auto pb-1">
            {unresolvedPages.map((p) => (
              <li key={p.id} className="w-32 shrink-0 space-y-1.5">
                <button
                  type="button"
                  onClick={() => setViewer({ src: p.image, caption: `${p.fileName} · 第${Math.floor(p.page)}页` })}
                  className="block h-36 w-full cursor-zoom-in overflow-hidden rounded-md border bg-card transition-colors hover:border-primary"
                  title="点击放大核对"
                >
                  <img src={p.image} alt={`${p.fileName} 第${Math.floor(p.page)}页`} className="h-full w-full object-contain" />
                </button>
                <p className="truncate text-[11px] text-muted-foreground" title={p.fileName}>
                  {p.fileName} · 第{Math.floor(p.page)}页
                </p>
                <div className="flex gap-1">
                  <Button size="sm" variant="outline" className="h-7 flex-1 px-1 text-xs" onClick={() => reenterPage(p)}>
                    <UserPlus className="mr-0.5 h-3 w-3" /> 补录
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs text-muted-foreground"
                    onClick={() => ignoreUnresolvedPage(p.id)}
                  >
                    忽略
                  </Button>
                </div>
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
                clearUnresolvedPages()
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

      {viewer && <ImageViewer src={viewer.src} caption={viewer.caption} onClose={() => setViewer(null)} />}
    </div>
  )
}
