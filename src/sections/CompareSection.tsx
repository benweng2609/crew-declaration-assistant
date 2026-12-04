import { useEffect, useRef, useState } from 'react'
import { ArrowLeftRight, Download, GitCompareArrows, Info, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { StatusChip } from '@/components/StatusChip'
import { readSheet, sheetToCrew, exportWorkbook } from '@/lib/excel'
import { parseImoFile, type ImoMeta } from '@/lib/imo'
import { compareCrew, summarize, type CompareResult } from '@/lib/compare'
import { consumeComparePrefill, useCrew } from '@/lib/store'
import { FIELD_LABELS, type CrewMember, type FieldKey } from '@/lib/types'
import { cn } from '@/lib/utils'

interface SideState {
  fileName: string
  members: CrewMember[]
  usingCurrentList: boolean
  /** IMO CREW LIST 解析出的船舶信息（非 IMO 格式为空） */
  imoMeta?: ImoMeta
}

export function CompareSection() {
  const crew = useCrew()
  const [sideA, setSideA] = useState<SideState | null>(null)
  const [sideB, setSideB] = useState<SideState | null>(null)
  const [result, setResult] = useState<CompareResult | null>(null)
  const refA = useRef<HTMLInputElement>(null)
  const refB = useRef<HTMLInputElement>(null)

  // 从「生成申报表」跳入时，自动把生成名单填入识别清单侧（仅生效一次）
  useEffect(() => {
    const p = consumeComparePrefill()
    if (p) {
      setSideA({ fileName: p.fileName, members: p.members, usingCurrentList: false })
    }
  }, [])

  const loadSide = async (file: File, set: (s: SideState) => void) => {
    try {
      // 优先按 IMO CREW LIST 版式解析（复合单元格拆分、船名/港口信息提取）
      const imo = await parseImoFile(file)
      if (imo) {
        set({ fileName: file.name, members: imo.members, usingCurrentList: false, imoMeta: imo.meta })
        setResult(null)
        toast.success(
          `已识别 IMO CREW LIST：${imo.meta.shipName || file.name}，${imo.members.length} 名船员`,
        )
        return
      }
      const sheet = await readSheet(file)
      const members = sheetToCrew(sheet, file.name)
      if (members.length === 0) {
        toast.error(`「${file.name}」中没有读到名单数据`)
        return
      }
      set({ fileName: file.name, members, usingCurrentList: false })
      setResult(null)
      toast.success(`已读取 ${members.length} 条记录`)
    } catch {
      toast.error('Excel 读取失败，请确认文件格式')
    }
  }

  const runCompare = () => {
    if (!sideA || !sideB) return
    setResult(compareCrew(sideA.members, sideB.members))
  }

  const exportReport = () => {
    if (!result || !sideA || !sideB) return
    const s = summarize(result)
    const date = new Date().toISOString().slice(0, 10).replace(/-/g, '')
    const diffAoa: (string | number)[][] = [['姓名', '证件号码', '字段', '识别清单值', '单窗清单值']]
    for (const p of result.matched) {
      for (const d of p.diffs) {
        diffAoa.push([p.a.fields.name, p.a.fields.docNumber, d.label, d.a, d.b])
      }
    }
    const listAoa = (list: CrewMember[]) => [
      ['姓名', '证件号码', '出生日期', '来源'],
      ...list.map((m) => [m.fields.name, m.fields.docNumber, m.fields.birthDate, m.source]),
    ]
    exportWorkbook(
      [
        {
          name: '汇总',
          aoa: [
            ['比对时间', new Date().toLocaleString('zh-CN')],
            ['识别清单', sideA.fileName],
            ['单窗清单', sideB.fileName],
            [],
            ['完全一致', s.clean],
            ['字段不一致', s.diff],
            ['仅识别清单有', s.onlyA],
            ['仅单窗清单有', s.onlyB],
          ],
        },
        { name: '字段差异', aoa: diffAoa },
        { name: '仅识别清单有', aoa: listAoa(result.onlyA) },
        { name: '仅单窗清单有', aoa: listAoa(result.onlyB) },
      ],
      `清单比对报告_${date}.xlsx`,
    )
    toast.success('比对报告已导出')
  }

  const SideCard = ({
    title,
    hint,
    side,
    onPick,
    inputRef,
    setSide,
    allowCurrent,
  }: {
    title: string
    hint: string
    side: SideState | null
    onPick: () => void
    inputRef: React.RefObject<HTMLInputElement | null>
    setSide: (s: SideState) => void
    allowCurrent?: boolean
  }) => (
    <div className="flex-1 rounded-lg border bg-card p-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-sm font-medium">{title}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>
        </div>
        {side && (
          <StatusChip tone="success" className="shrink-0">
            {side.members.length} 条
          </StatusChip>
        )}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={onPick}>
          <Upload className="mr-1 h-3.5 w-3.5" /> {side ? '重新选择' : '选择 Excel'}
        </Button>
        {allowCurrent && crew.length > 0 && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setSideA({ fileName: '当前识别名单', members: crew, usingCurrentList: true })
              setResult(null)
            }}
          >
            使用当前识别名单（{crew.length} 条）
          </Button>
        )}
        {side && (
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="max-w-[220px] truncate text-xs text-muted-foreground">{side.fileName}</span>
            {side.imoMeta && (
              <span className="max-w-[260px] truncate text-xs text-accent">
                IMO · {[side.imoMeta.shipName, side.imoMeta.port, side.imoMeta.arrivalDate].filter(Boolean).join(' → ') || '已识别'}
              </span>
            )}
          </div>
        )}
        <input
          ref={inputRef}
          type="file"
          accept=".xlsx,.xls,.csv"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (f) void loadSide(f, setSide)
            e.target.value = ''
          }}
        />
      </div>
    </div>
  )

  const s = result ? summarize(result) : null

  return (
    <div className="space-y-6">
      <header>
        <p className="micro-label mb-1">03 · 清单比对</p>
        <h2 className="text-2xl font-semibold tracking-tight">识别清单 × IMO / 单窗清单，逐字段核对</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          按证件号码自动匹配船员（同时认护照号与海员证号），逐字段比对差异；支持直接上传 IMO CREW LIST
          作为基准名单，姓名词序、国籍代码（IDN/INDONESIAN）等写法差异自动兼容，导入单一窗口前先过一遍，避免退单。
        </p>
      </header>

      <div className="flex flex-col gap-3 md:flex-row">
        <SideCard
          title="识别清单"
          hint="证件识别导出的 Excel，或直接使用当前识别名单"
          side={sideA}
          onPick={() => refA.current?.click()}
          inputRef={refA}
          setSide={setSideA}
          allowCurrent
        />
        <div className="flex items-center justify-center text-muted-foreground">
          <ArrowLeftRight className="h-5 w-5" />
        </div>
        <SideCard
          title="IMO / 单窗清单"
          hint="IMO CREW LIST（自动识别版式），或准备导入单一窗口的 Excel 清单"
          side={sideB}
          onPick={() => refB.current?.click()}
          inputRef={refB}
          setSide={setSideB}
        />
      </div>

      <div className="flex items-center gap-3">
        <Button onClick={runCompare} disabled={!sideA || !sideB}>
          <GitCompareArrows className="mr-1.5 h-4 w-4" /> 开始比对
        </Button>
        {result && (
          <Button variant="outline" onClick={exportReport}>
            <Download className="mr-1.5 h-4 w-4" /> 导出比对报告
          </Button>
        )}
      </div>

      {result && s && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <StatusChip tone="success">完全一致 {s.clean}</StatusChip>
            <StatusChip tone={s.diff > 0 ? 'danger' : 'muted'}>字段不一致 {s.diff}</StatusChip>
            <StatusChip tone={s.onlyA > 0 ? 'warning' : 'muted'}>仅识别清单有 {s.onlyA}</StatusChip>
            <StatusChip tone={s.onlyB > 0 ? 'warning' : 'muted'}>仅单窗清单有 {s.onlyB}</StatusChip>
            {result.fallbackMatched > 0 && (
              <StatusChip tone="accent">按姓名兜底匹配 {result.fallbackMatched} 对</StatusChip>
            )}
          </div>

          {result.comparedFields.length > 0 ? (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Info className="h-3.5 w-3.5" />
              参与比对的字段：{result.comparedFields.map((f: FieldKey) => FIELD_LABELS[f]).join('、')}
            </p>
          ) : (
            <p className="flex items-center gap-1.5 text-xs text-warning">
              <Info className="h-3.5 w-3.5" />
              两份清单没有可对应的同名字段，仅按人员名单做了存在性核对。
            </p>
          )}

          {/* 差异明细 */}
          {result.matched.some((p) => p.diffs.length > 0) && (
            <div className="overflow-x-auto rounded-lg border bg-card">
              <table className="w-full min-w-[720px] border-collapse text-sm">
                <thead>
                  <tr className="border-b bg-muted/60">
                    {['姓名', '证件号码', '字段', '识别清单值', '单窗清单值'].map((h) => (
                      <th key={h} className="micro-label px-3 py-2.5 text-left font-medium">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {result.matched.flatMap((p) =>
                    p.diffs.map((d, i) => (
                      <tr key={`${p.a.id}-${d.field}`} className="border-b last:border-0">
                        {i === 0 && (
                          <>
                            <td rowSpan={p.diffs.length} className="border-r px-3 py-1.5 font-medium">
                              {p.a.fields.name || '—'}
                            </td>
                            <td rowSpan={p.diffs.length} className="data-cell border-r px-3 py-1.5">
                              {p.a.fields.docNumber || '—'}
                            </td>
                          </>
                        )}
                        <td className="px-3 py-1.5">{d.label}</td>
                        <td className={cn('data-cell px-3 py-1.5', 'bg-danger-soft/60')}>{d.a || <span className="text-muted-foreground">（空）</span>}</td>
                        <td className="data-cell bg-warning-soft/60 px-3 py-1.5">{d.b || <span className="text-muted-foreground">（空）</span>}</td>
                      </tr>
                    )),
                  )}
                </tbody>
              </table>
            </div>
          )}

          {/* 人员差异 */}
          {(result.onlyA.length > 0 || result.onlyB.length > 0) && (
            <div className="grid gap-3 md:grid-cols-2">
              {[
                { title: '仅识别清单有', list: result.onlyA, tone: 'bg-warning-soft/50' },
                { title: '仅单窗清单有', list: result.onlyB, tone: 'bg-accent/50' },
              ].map((g) =>
                g.list.length > 0 ? (
                  <div key={g.title} className="rounded-lg border bg-card p-3">
                    <p className="micro-label mb-2">{g.title}</p>
                    <ul className="space-y-1">
                      {g.list.map((m) => (
                        <li key={m.id} className={cn('flex items-center justify-between rounded-md px-2 py-1 text-sm', g.tone)}>
                          <span className="font-medium">{m.fields.name || '（未填姓名）'}</span>
                          <span className="data-cell text-muted-foreground">{m.fields.docNumber || '—'}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null,
              )}
            </div>
          )}

          {s.diff === 0 && s.onlyA === 0 && s.onlyB === 0 && (
            <div className="rounded-lg border border-success/30 bg-success-soft/50 px-4 py-3 text-sm text-success">
              两份清单完全一致，可以放心导入单一窗口。
            </div>
          )}
        </div>
      )}
    </div>
  )
}
