import { useMemo, useRef, useState } from 'react'
import { ArrowRight, Download, FileSpreadsheet, GitCompareArrows, Info, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { StatusChip } from '@/components/StatusChip'
import { BUILTIN_TEMPLATES, loadCustomTemplates, type PortTemplate } from '@/lib/templates'
import { addCrew, navTo, setComparePrefill, useCrew } from '@/lib/store'
import { exportByTemplate, readSheet, sheetToCrew } from '@/lib/excel'
import { FIELD_LABELS, KEY_FIELDS, daysUntilExpiry, isExpired, isExpiringSoon, EXPIRING_SOON_DAYS, type CrewMember, type FieldKey } from '@/lib/types'
import { cn } from '@/lib/utils'

export function GenerateSection() {
  const crew = useCrew()
  const customTemplates = useMemo(() => loadCustomTemplates(), [])
  const allTemplates = useMemo(() => [...BUILTIN_TEMPLATES, ...customTemplates], [customTemplates])
  const [tplId, setTplId] = useState(allTemplates[0]?.id ?? '')
  const fileRef = useRef<HTMLInputElement>(null)

  const tpl: PortTemplate | undefined = allTemplates.find((t) => t.id === tplId) ?? allTemplates[0]

  const unmappedCols = tpl ? tpl.columns.filter((c) => !tpl.mapping[c]) : []
  const missingRows = crew.filter((m) => KEY_FIELDS.some((k) => m.fields[k].trim() === '')).length
  const expired = crew.filter((m) => isExpired(m.fields.expiryDate))
  const expiringSoon = crew.filter((m) => isExpiringSoon(m.fields.expiryDate))
  const todayStr = new Date().toLocaleDateString('zh-CN')

  const importExcel = async (file: File) => {
    try {
      const sheet = await readSheet(file)
      const members = sheetToCrew(sheet, file.name)
      if (members.length === 0) {
        toast.error('没有从该 Excel 中读到名单数据')
        return
      }
      addCrew(members)
      toast.success(`已导入 ${members.length} 条名单记录`)
    } catch {
      toast.error('Excel 读取失败，请确认文件格式')
    }
  }

  const generate = () => {
    if (!tpl) return
    if (crew.length === 0) {
      toast.warning('名单为空：请先在「证件识别」模块识别，或从 Excel 导入名单')
      return
    }
    exportByTemplate(crew, tpl)
    const alerts: string[] = []
    if (expired.length > 0) {
      alerts.push(`${expired.map((m) => m.fields.name || '（未填姓名）').join('、')} 的证件已过期`)
    }
    if (expiringSoon.length > 0) {
      alerts.push(`${expiringSoon.map((m) => m.fields.name || '（未填姓名）').join('、')} 的证件 ${EXPIRING_SOON_DAYS} 天内到期`)
    }
    if (alerts.length > 0) {
      toast.warning(`已按「${tpl.name}」模板生成，但${alerts.join('；')}，请核实后再申报`)
    } else {
      toast.success(`已按「${tpl.name}」模板生成申报清单`)
    }
  }

  /** 预览单元格取值：与 exportByTemplate 的映射口径完全一致 */
  const previewCell = (m: CrewMember, idx: number, col: string): string | number => {
    const map = tpl?.mapping[col]
    if (map === 'seq') return idx + 1
    if (!map) return ''
    return m.fields[map]
  }

  /** 有效期列按到期状态着色：过期红字、临期黄字 */
  const expiryTone = (m: CrewMember, col: string): string => {
    if (tpl?.mapping[col] !== 'expiryDate') return ''
    if (isExpired(m.fields.expiryDate)) return 'font-semibold text-danger'
    if (isExpiringSoon(m.fields.expiryDate)) return 'font-semibold text-warning'
    return ''
  }

  const sendToCompare = () => {
    if (crew.length === 0) return
    setComparePrefill(crew, `生成清单（${tpl?.name ?? '当前模板'}）`)
    navTo('compare')
    toast.info('已把当前名单带入「清单比对」的识别清单侧，上传 IMO / 单窗清单后即可比对')
  }

  return (
    <div className="space-y-6">
      <header>
        <p className="micro-label mb-1">02 · 生成申报表</p>
        <h2 className="text-2xl font-semibold tracking-tight">按口岸模板生成单一窗口导入清单</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          选择目标口岸的导入模板，名单数据会自动映射到对应列；名单来自证件识别结果或 Excel 导入。
        </p>
      </header>

      {/* 模板选择 */}
      <div className="rounded-lg border bg-card p-4">
        <p className="micro-label mb-3">选择口岸模板</p>
        <div className="flex flex-wrap gap-2">
          {allTemplates.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTplId(t.id)}
              className={
                t.id === tpl?.id
                  ? 'rounded-full border border-primary bg-primary px-3.5 py-1.5 text-sm font-medium text-primary-foreground transition-colors'
                  : 'rounded-full border bg-background px-3.5 py-1.5 text-sm transition-colors hover:border-primary hover:text-primary'
              }
            >
              {t.name}
              {!t.builtin && <span className="ml-1 text-[10px] opacity-70">自定义</span>}
            </button>
          ))}
        </div>

        {tpl && (
          <div className="mt-4 space-y-2">
            <p className="micro-label">列映射预览</p>
            <div className="flex flex-wrap gap-x-4 gap-y-1.5">
              {tpl.columns.map((col) => {
                const map = tpl.mapping[col]
                return (
                  <span key={col} className="inline-flex items-center gap-1 text-xs">
                    <span className="font-medium">{col}</span>
                    <ArrowRight className="h-3 w-3 text-muted-foreground" />
                    <span className={map ? 'data-cell text-muted-foreground' : 'text-warning'}>
                      {map === 'seq' ? '自动序号' : map ? FIELD_LABELS[map as FieldKey] : '留空'}
                    </span>
                  </span>
                )
              })}
            </div>
            {unmappedCols.length > 0 && (
              <p className="flex items-center gap-1.5 text-xs text-warning">
                <Info className="h-3.5 w-3.5" />
                {unmappedCols.join('、')} 等列无对应数据，将留空，导出后请手工补充。
              </p>
            )}
          </div>
        )}
      </div>

      {/* 名单状态与操作 */}
      <div className="rounded-lg border bg-card p-4">
        <div className="flex flex-wrap items-center gap-3">
          <FileSpreadsheet className="h-5 w-5 text-muted-foreground" />
          <div className="mr-auto">
            <p className="text-sm font-medium">当前名单：{crew.length} 人</p>
            <p className="text-xs text-muted-foreground">
              {crew.length === 0
                ? '还没有名单数据'
                : expired.length > 0
                  ? `${expired.length} 人证件已过期，${expiringSoon.length} 人临期，另有 ${missingRows} 条记录缺关键字段`
                  : expiringSoon.length > 0
                    ? `${expiringSoon.length} 人证件 ${EXPIRING_SOON_DAYS} 天内到期，建议提前安排换证`
                    : missingRows > 0
                      ? `${missingRows} 条记录缺关键字段（姓名/证件号/出生日期/有效期），建议先回「证件识别」修正`
                      : '关键字段齐全'}
            </p>
          </div>
          <StatusChip
            tone={crew.length === 0 ? 'muted' : expired.length > 0 ? 'danger' : expiringSoon.length > 0 || missingRows > 0 ? 'warning' : 'success'}
          >
            {crew.length === 0
              ? '空'
              : expired.length > 0
                ? `过期 ${expired.length} 人`
                : expiringSoon.length > 0
                  ? `临期 ${expiringSoon.length} 人`
                  : missingRows > 0
                    ? '待完善'
                    : '可生成'}
          </StatusChip>
          <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()}>
            <Upload className="mr-1 h-3.5 w-3.5" /> 从 Excel 导入名单
          </Button>
          <Button variant="outline" size="sm" onClick={sendToCompare} disabled={crew.length === 0}>
            <GitCompareArrows className="mr-1 h-3.5 w-3.5" /> 送去清单比对
          </Button>
          <Button size="sm" onClick={generate} disabled={crew.length === 0}>
            <Download className="mr-1 h-3.5 w-3.5" /> 生成并下载申报表
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void importExcel(f)
              e.target.value = ''
            }}
          />
        </div>
      </div>

      {/* 生成结果预览：列与导出文件完全一致 */}
      {tpl && crew.length > 0 && (
        <div className="rounded-lg border bg-card">
          <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
            <p className="mr-auto text-sm font-medium">
              生成预览 · <span className="text-muted-foreground">{tpl.name}</span>
            </p>
            <StatusChip tone="muted">{crew.length} 行 × {tpl.columns.length} 列</StatusChip>
            <Button variant="outline" size="sm" onClick={sendToCompare}>
              <GitCompareArrows className="mr-1 h-3.5 w-3.5" /> 送去清单比对
            </Button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] border-collapse text-sm">
              <thead>
                <tr className="border-b bg-muted/60">
                  {tpl.columns.map((col) => (
                    <th key={col} className="micro-label whitespace-nowrap px-3 py-2.5 text-left font-medium">
                      {col}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {crew.map((m, idx) => (
                  <tr key={m.id} className="border-b last:border-0">
                    {tpl.columns.map((col) => {
                      const v = previewCell(m, idx, col)
                      return (
                        <td
                          key={col}
                          className={cn('data-cell whitespace-nowrap px-3 py-1.5', expiryTone(m, col))}
                        >
                          {v === '' ? <span className="text-muted-foreground">—</span> : v}
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="border-t px-4 py-2 text-xs text-muted-foreground">
            预览即导出内容；有效期列过期显示红字、{EXPIRING_SOON_DAYS} 天内到期显示黄字。修改数据请回「证件识别」页。
          </p>
        </div>
      )}

      {/* 证件过期红字提示 */}
      {expired.length > 0 && (
        <div className="rounded-lg border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger" role="alert">
          <p className="font-semibold">
            以下 {expired.length} 人证件已过期（按当前日期 {todayStr} 判断），请先更新证件再申报：
          </p>
          <ul className="mt-1.5 space-y-0.5">
            {expired.map((m) => (
              <li key={m.id} className="flex flex-wrap items-baseline gap-x-3">
                <span className="font-medium">{m.fields.name || '（未填姓名）'}</span>
                <span className="data-cell">{m.fields.docNumber || '无证件号'}</span>
                <span className="data-cell font-semibold">有效期至 {m.fields.expiryDate} · 已过期</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* 证件临期黄色预警 */}
      {expiringSoon.length > 0 && (
        <div className="rounded-lg border border-warning/30 bg-warning-soft px-4 py-3 text-sm text-warning" role="alert">
          <p className="font-semibold">
            {expired.length > 0
              ? `另有 ${expiringSoon.length} 人证件临期：`
              : `以下 ${expiringSoon.length} 人证件在 ${EXPIRING_SOON_DAYS} 天内到期（按当前日期 ${todayStr} 判断），建议提前安排换证：`}
          </p>
          <ul className="mt-1.5 space-y-0.5">
            {expiringSoon.map((m) => (
              <li key={m.id} className="flex flex-wrap items-baseline gap-x-3">
                <span className="font-medium">{m.fields.name || '（未填姓名）'}</span>
                <span className="data-cell">{m.fields.docNumber || '无证件号'}</span>
                <span className="data-cell font-semibold">
                  有效期至 {m.fields.expiryDate} · 剩余 {daysUntilExpiry(m.fields.expiryDate)} 天
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <p className="text-xs text-muted-foreground">
        内置模板按各地单一窗口常见版式整理。申报要求会调整，建议在「模板管理」中下载样表与实际单窗导入页核对，或上传官方模板后使用。
      </p>
    </div>
  )
}
