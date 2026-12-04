import { createWorker, type Worker } from 'tesseract.js'
import * as pdfjs from 'pdfjs-dist'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { parseMrz } from './mrz'
import { paddleRecognize, type PaddleLine } from './paddle'

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl

/* ---------- 识别架构 ----------
 * 主力引擎：PaddleOCR（PP-OCRv5 mobile，中英混排强、自带方向分类，单页约 2 秒）
 * 机读区校验：parseMrz 对 PaddleOCR 文本做校验位验证，通过的字段权威采用
 * 兜底：机读区磨损导致 PaddleOCR 校验失败时，用 Tesseract 纯英文引擎 + 字符白名单
 *       补扫底部机读区（实测对污损机读区各有胜负，互补）
 */

export interface OcrPageResult {
  page: number
  /** 整页识别文本 */
  text: string
  /** 机读区相关文本（PaddleOCR 全文或 Tesseract 兜底扫描结果） */
  mrzText: string
  /** 逐词识别结果（含置信度），用于低置信度字段标黄 */
  lines: PaddleLine[]
  /** 全页平均置信度 0~1 */
  confidence: number
  /** 页面缩略图 dataURL（结果表格悬停核对原图用） */
  thumb: string
}

let statusHook: ((msg: string) => void) | undefined

/* ---------- Tesseract 兜底引擎（仅机读区补扫，懒加载） ---------- */

let engWorker: Promise<Worker> | null = null
let mixedWorker: Promise<Worker> | null = null

function getWorker(langs: string[], which: 'eng' | 'mixed'): Promise<Worker> {
  const cached = which === 'eng' ? engWorker : mixedWorker
  if (cached) return cached
  const p = createWorker(langs, 1, {
    logger: (m: { status?: string; progress?: number }) => {
      if (m.status?.includes('loading') || m.status?.includes('downloading')) {
        statusHook?.(`正在加载机读区兜底引擎：${m.status} ${Math.round((m.progress ?? 0) * 100)}%`)
      }
    },
  }).catch((e) => {
    if (which === 'eng') engWorker = null
    else mixedWorker = null
    throw e
  })
  if (which === 'eng') engWorker = p
  else mixedWorker = p
  return p
}

const MRZ_WHITELIST = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<'

function cropCanvas(canvas: HTMLCanvasElement, x: number, y: number, w: number, h: number): HTMLCanvasElement {
  const out = document.createElement('canvas')
  out.width = w
  out.height = h
  out.getContext('2d')!.drawImage(canvas, x, y, w, h, 0, 0, w, h)
  return out
}

/** 底部 1/4 区域识别机读区（字符白名单）；磨损机读区 PaddleOCR 与 Tesseract 各有胜负 */
async function ocrMrzZone(canvas: HTMLCanvasElement, langs: string[] = ['eng']): Promise<string> {
  const worker = await getWorker(langs, langs.length > 1 ? 'mixed' : 'eng')
  const h = Math.round(canvas.height * 0.25)
  const crop = cropCanvas(canvas, 0, canvas.height - h, canvas.width, h)
  await worker.setParameters({ tessedit_char_whitelist: MRZ_WHITELIST })
  try {
    const res = await worker.recognize(crop)
    return res.data.text
  } finally {
    await worker.setParameters({ tessedit_char_whitelist: '' })
  }
}

/** 文本里疑似有机读区（P< 开头行或大段含 < 的字符流），值得用兜底引擎再扫一次 */
function looksLikeMrz(text: string): boolean {
  const cleaned = text.toUpperCase().replace(/\s+/g, '')
  return /P<[A-Z]/.test(cleaned) || /[A-Z0-9]<{3,}[A-Z0-9]/.test(cleaned)
}

/* ---------- 页面处理 ---------- */

/** 生成缩略图（宽 360px JPEG，用于结果表格悬停核对原图；仅存内存不持久化） */
function makeThumb(canvas: HTMLCanvasElement): string {
  const w = 360
  const h = Math.round((canvas.height / canvas.width) * w)
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  c.getContext('2d')!.drawImage(canvas, 0, 0, w, h)
  return c.toDataURL('image/jpeg', 0.6)
}

async function ocrPageCanvas(canvas: HTMLCanvasElement, page: number): Promise<OcrPageResult> {
  // 注意：不做白边裁剪预处理——那是旧 Tesseract 版面分析的变通；
  // PaddleOCR 是神经网络检测器，裁剪会改变检测缩放比，实测反而降低姓名区等难点位置的准确率
  const thumb = makeThumb(canvas)

  const paddle = await paddleRecognize(canvas, statusHook)

  // 机读区校验：PaddleOCR 文本校验不过但疑似有机读区 → Tesseract 白名单兜底补扫
  let mrzText = paddle.text
  const mrzScore = (m: ReturnType<typeof parseMrz>) =>
    (m ? Object.keys(m.fields).length + (m.checksOk ? 100 : 0) : -1) + (m?.fields.nameEn ? 10 : 0)
  let mrz = parseMrz(paddle.text)
  if (!mrz?.checksOk && looksLikeMrz(paddle.text)) {
    try {
      const zone = await ocrMrzZone(canvas)
      const zoneMrz = parseMrz(zone)
      if (mrzScore(zoneMrz) > mrzScore(mrz)) {
        mrzText = zone
        mrz = zoneMrz
      }
    } catch {
      /* 兜底引擎加载失败不影响主流程 */
    }
  }
  // 校验全过但姓名被当作垃圾丢弃（机读区污损，如读成 HTEINAVINAAAAA）：
  // 换中英混合引擎再扫一次机读区，实测对磨损姓名恢复率更高
  if (mrz?.checksOk && !mrz.fields.nameEn) {
    try {
      const zone = await ocrMrzZone(canvas, ['chi_sim', 'eng'])
      const zoneMrz = parseMrz(zone)
      if (mrzScore(zoneMrz) > mrzScore(mrz)) mrzText = zone
    } catch {
      /* 同上 */
    }
  }

  return { page, text: paddle.text, mrzText, lines: paddle.lines, confidence: paddle.confidence, thumb }
}

async function ocrImageFile(file: File): Promise<OcrPageResult[]> {
  const bitmap = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0)
    return [await ocrPageCanvas(canvas, 1)]
  } finally {
    bitmap.close()
  }
}

async function ocrPdfFile(file: File): Promise<OcrPageResult[]> {
  const buf = await file.arrayBuffer()
  const task = pdfjs.getDocument({ data: buf })
  const pdf = await task.promise
  const maxPages = Math.min(pdf.numPages, 60)
  // 渲染一页就立刻送识别（识别层内部串行排队），渲染与识别流水线并行
  const tasks: Promise<OcrPageResult>[] = []
  let donePages = 0
  for (let p = 1; p <= maxPages; p++) {
    const page = await pdf.getPage(p)
    const viewport = page.getViewport({ scale: 2 })
    const canvas = document.createElement('canvas')
    canvas.width = viewport.width
    canvas.height = viewport.height
    await page.render({ canvasContext: canvas.getContext('2d')!, viewport, canvas }).promise
    page.cleanup()
    tasks.push(
      ocrPageCanvas(canvas, p).then((r) => {
        donePages++
        statusHook?.(`正在识别文字：第 ${donePages}/${maxPages} 页…`)
        return r
      }),
    )
  }
  await task.destroy()
  const pages = await Promise.all(tasks)
  return pages.sort((a, b) => a.page - b.page)
}

/** 识别单个文件（图片或 PDF），返回逐页结果 */
export async function ocrFile(file: File, onStatus?: (msg: string) => void): Promise<OcrPageResult[]> {
  statusHook = statusHook ?? onStatus
  onStatus?.('正在识别文字（PaddleOCR 引擎）…')
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
    return ocrPdfFile(file)
  }
  return ocrImageFile(file)
}

// 调试钩子：控制台/自动化可直接调用 window.__ocrFile(file) 查看逐页原始识别文本、window.__extract 查看字段抽取
;(window as unknown as { __ocrFile?: typeof ocrFile }).__ocrFile = ocrFile
import { extractFields } from './extract'
;(window as unknown as { __extract?: typeof extractFields }).__extract = extractFields
