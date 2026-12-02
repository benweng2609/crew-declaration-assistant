import { useRef, useState } from 'react'
import { Download, FilePlus2, Info, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { StatusChip } from '@/components/StatusChip'
import {
  BUILTIN_TEMPLATES,
  deleteCustomTemplate,
  guessField,
  loadCustomTemplates,
  saveCustomTemplate,
  type PortTemplate,
} from '@/lib/templates'
import { downloadTemplate, readSheet } from '@/lib/excel'
import { FIELD_KEYS, FIELD_LABELS, type FieldKey } from '@/lib/types'

type MappingValue = FieldKey | 'seq' | null

interface DraftTemplate {
  fileName: string
  columns: string[]
  mapping: Record<string, MappingValue>
}

export function TemplatesSection() {
  const [custom, setCustom] = useState<PortTemplate[]>(() => loadCustomTemplates())
  const [draft, setDraft] = useState<DraftTemplate | null>(null)
  const [draftName, setDraftName] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  const pickFile = async (file: File) => {
    try {
      const sheet = await readSheet(file)
      if (sheet.headers.length === 0) {
        toast.error('没有读到表头行')
        return
      }
      const mapping: Record<string, MappingValue> = {}
      sheet.headers.forEach((h) => {
        mapping[h] = guessField(h)
      })
      setDraft({ fileName: file.name, columns: sheet.headers, mapping })
      setDraftName(file.name.replace(/\.(xlsx|xls|csv)$/i, ''))
    } catch {
      toast.error('Excel 读取失败，请确认文件格式')
    }
  }

  const saveDraft = () => {
    if (!draft) return
    if (!draftName.trim()) {
      toast.warning('请填写模板名称')
      return
    }
    const tpl = saveCustomTemplate({ name: draftName.trim(), columns: draft.columns, mapping: draft.mapping })
    setCustom(loadCustomTemplates())
    setDraft(null)
    toast.success(`模板「${tpl.name}」已保存，可在「生成申报表」中选用`)
  }

  const all = [...BUILTIN_TEMPLATES, ...custom]

  return (
    <div className="space-y-6">
      <header>
        <p className="micro-label mb-1">04 · 模板管理</p>
        <h2 className="text-2xl font-semibold tracking-tight">单一窗口导入清单模板</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          下载模板样表与实际单窗导入页核对；如格式不一致，上传官方模板即可新增或替代。
        </p>
      </header>

      {/* 模板列表 */}
      <div className="overflow-hidden rounded-lg border bg-card">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b bg-muted/60">
              <th className="micro-label px-4 py-2.5 text-left font-medium">模板名称</th>
              <th className="micro-label px-4 py-2.5 text-left font-medium">列数</th>
              <th className="micro-label px-4 py-2.5 text-left font-medium">来源</th>
              <th className="micro-label px-4 py-2.5 text-right font-medium">操作</th>
            </tr>
          </thead>
          <tbody>
            {all.map((t) => (
              <tr key={t.id} className="border-b last:border-0">
                <td className="px-4 py-2.5 font-medium">{t.name}</td>
                <td className="data-cell px-4 py-2.5 text-muted-foreground">{t.columns.length} 列</td>
                <td className="px-4 py-2.5">
                  <StatusChip tone={t.builtin ? 'muted' : 'accent'}>{t.builtin ? '内置参考' : '自定义'}</StatusChip>
                </td>
                <td className="px-4 py-2.5">
                  <div className="flex justify-end gap-1">
                    <Button variant="ghost" size="sm" onClick={() => downloadTemplate(t)}>
                      <Download className="mr-1 h-3.5 w-3.5" /> 下载样表
                    </Button>
                    {!t.builtin && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-danger hover:bg-danger-soft hover:text-danger"
                        onClick={() => {
                          deleteCustomTemplate(t.id)
                          setCustom(loadCustomTemplates())
                          toast.info('模板已删除')
                        }}
                      >
                        <Trash2 className="mr-1 h-3.5 w-3.5" /> 删除
                      </Button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* 上传新模板 */}
      <div className="rounded-lg border bg-card p-4">
        <div className="flex flex-wrap items-center gap-3">
          <FilePlus2 className="h-5 w-5 text-muted-foreground" />
          <div className="mr-auto">
            <p className="text-sm font-medium">新增 / 更新模板</p>
            <p className="text-xs text-muted-foreground">上传单窗官方导入模板 Excel，自动识别表头并映射字段</p>
          </div>
          <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()}>
            选择模板 Excel
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void pickFile(f)
              e.target.value = ''
            }}
          />
        </div>

        {draft && (
          <div className="mt-4 space-y-3 border-t pt-4">
            <div className="flex flex-wrap items-center gap-3">
              <label className="text-sm font-medium" htmlFor="tpl-name">
                模板名称
              </label>
              <input
                id="tpl-name"
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                placeholder="例如：深圳口岸 2026 版"
                className="h-9 min-w-[220px] rounded-md border border-input bg-background px-3 text-sm transition-colors focus:border-primary focus:outline-none"
              />
              <span className="text-xs text-muted-foreground">来自 {draft.fileName}</span>
            </div>
            <p className="micro-label">列字段映射（自动识别，可修正）</p>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {draft.columns.map((col) => (
                <div key={col} className="flex items-center gap-2 rounded-md border bg-background px-2.5 py-1.5">
                  <span className="min-w-0 flex-1 truncate text-sm font-medium" title={col}>
                    {col}
                  </span>
                  <select
                    value={draft.mapping[col] ?? ''}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        mapping: { ...draft.mapping, [col]: (e.target.value || null) as MappingValue },
                      })
                    }
                    className="h-7 rounded-md border border-input bg-card px-1.5 text-xs transition-colors focus:border-primary focus:outline-none"
                    aria-label={`列 ${col} 的字段映射`}
                  >
                    <option value="">留空</option>
                    <option value="seq">自动序号</option>
                    {FIELD_KEYS.map((k) => (
                      <option key={k} value={k}>
                        {FIELD_LABELS[k]}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>
            <div className="flex gap-2">
              <Button size="sm" onClick={saveDraft}>
                保存模板
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setDraft(null)}>
                取消
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* 官方模板获取指引 */}
      <div className="rounded-lg border bg-card p-4">
        <p className="micro-label mb-2">如何获取官方模板（验证口岸格式）</p>
        <ol className="list-decimal space-y-1.5 pl-5 text-sm text-muted-foreground">
          <li>
            登录对应口岸的单一窗口：中国国际贸易单一窗口（chinaport.gov.cn）标准版，或地方单一窗口（如上海、深圳、浙江等地方平台）。
          </li>
          <li>进入「船舶运输工具申报」→「进境（港）单证申报」→ 打开「船员清单」页签。</li>
          <li>点击页面上的「导入」按钮，在弹出窗口中「下载模板」——这就是该口岸当前生效的官方格式。</li>
          <li>回到本页，点「选择模板 Excel」上传刚下载的官方模板，系统自动识别表头并保存为自定义模板，之后申报直接选用。</li>
        </ol>
        <p className="mt-3 text-xs text-muted-foreground">
          同一省份的口岸模板通常接近（如深圳与广州、泉州与厦门），但地方平台字段可能随政策微调；内置模板名标注「参照 ×× 版式」的为同省通用版式，正式申报前建议按上述步骤核对一次。
        </p>
      </div>

      <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        内置模板为按常见版式整理的参考模板，各口岸单一窗口的导入格式可能随政策调整。正式申报前请下载样表与单窗实际导入页核对；不一致时上传官方模板覆盖使用。
      </p>
    </div>
  )
}
