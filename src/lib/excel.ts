import * as XLSX from 'xlsx'
import type { CrewMember, FieldKey } from './types'
import { createCrewMember, emptyFields, calcConfidence } from './types'
import { guessField, type PortTemplate } from './templates'

export interface SheetData {
  headers: string[]
  rows: string[][]
}

/** 读取 Excel 第一个工作表 → 表头 + 数据行（全部按字符串） */
export async function readSheet(file: File): Promise<SheetData> {
  const buf = await file.arrayBuffer()
  const wb = XLSX.read(buf, { type: 'array' })
  const ws = wb.Sheets[wb.SheetNames[0]]
  const aoa = XLSX.utils.sheet_to_json<string[]>(ws, { header: 1, raw: false, defval: '' })
  // 找到第一个非空单元格数 ≥ 2 的行作为表头
  let headerIdx = 0
  for (let i = 0; i < Math.min(aoa.length, 20); i++) {
    const nonEmpty = aoa[i].filter((c) => String(c).trim() !== '').length
    if (nonEmpty >= 2) {
      headerIdx = i
      break
    }
  }
  const headers = (aoa[headerIdx] ?? []).map((h) => String(h).trim())
  const rows = aoa
    .slice(headerIdx + 1)
    .map((r) => headers.map((_, i) => String(r[i] ?? '').trim()))
    .filter((r) => r.some((c) => c !== ''))
  return { headers, rows }
}

/** Excel 名单 → CrewMember[]（自动识别列含义） */
export function sheetToCrew(sheet: SheetData, source: string): CrewMember[] {
  const colMap = sheet.headers.map((h) => guessField(h))
  return sheet.rows.map((row) => {
    const fields = emptyFields()
    const fieldSources: CrewMember['fieldSources'] = {}
    colMap.forEach((key, i) => {
      if (key && key !== 'seq' && row[i]) {
        fields[key] = row[i]
        fieldSources[key] = 'excel'
      }
    })
    return createCrewMember({ fields, fieldSources, source, confidence: calcConfidence(fields) })
  })
}

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}

export function exportWorkbook(sheets: { name: string; aoa: (string | number)[][] }[], filename: string) {
  const wb = XLSX.utils.book_new()
  for (const s of sheets) {
    const ws = XLSX.utils.aoa_to_sheet(s.aoa)
    ws['!cols'] = s.aoa[0]?.map((_, i) => ({
      wch: Math.max(10, ...s.aoa.slice(0, 50).map((r) => String(r[i] ?? '').length + 2)),
    }))
    XLSX.utils.book_append_sheet(wb, ws, s.name.slice(0, 31))
  }
  const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' })
  download(new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), filename)
}

/** 按口岸模板生成申报清单并下载 */
export function exportByTemplate(crew: CrewMember[], tpl: PortTemplate) {
  const aoa: (string | number)[][] = [tpl.columns]
  crew.forEach((m, idx) => {
    aoa.push(
      tpl.columns.map((col) => {
        const map = tpl.mapping[col]
        if (map === 'seq') return idx + 1
        if (!map) return ''
        return m.fields[map]
      }),
    )
  })
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, '')
  exportWorkbook([{ name: '船员名单', aoa }], `${tpl.name}_船员名单_${date}.xlsx`)
}

/** 下载模板空白样表 */
export function downloadTemplate(tpl: PortTemplate) {
  exportWorkbook([{ name: '模板', aoa: [tpl.columns] }], `${tpl.name}_导入模板.xlsx`)
}

export type { FieldKey }
