import { createWorker, type Worker } from 'tesseract.js'
import * as pdfjs from 'pdfjs-dist'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl

let workerPromise: Promise<Worker> | null = null

/** Tesseract worker 单例：首次使用会下载中英文语言包（约几十 MB，之后走缓存） */
export function getOcrWorker(onStatus?: (msg: string) => void): Promise<Worker> {
  if (!workerPromise) {
    workerPromise = createWorker(['chi_sim', 'eng'], 1, {
      logger: (m: { status?: string; progress?: number }) => {
        if (m.status?.includes('loading') || m.status?.includes('downloading')) {
          onStatus?.(`正在加载识别引擎：${m.status} ${Math.round((m.progress ?? 0) * 100)}%`)
        }
      },
    })
  }
  return workerPromise
}

export interface OcrPageResult {
  page: number
  text: string
  /** 底部机读区（MRZ）二次识别文本：eng + 字符白名单，免中文模型干扰 */
  mrzText: string
}

const MRZ_WHITELIST = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<'

/** 整页没有 MRZ 特征行时，对底部 1/4 区域用白名单再识别一遍 */
async function ocrMrzZone(worker: Worker, canvas: HTMLCanvasElement): Promise<string> {
  const h = Math.round(canvas.height * 0.25)
  const crop = document.createElement('canvas')
  crop.width = canvas.width
  crop.height = h
  crop.getContext('2d')!.drawImage(canvas, 0, canvas.height - h, canvas.width, h, 0, 0, canvas.width, h)
  try {
    await worker.setParameters({ tessedit_char_whitelist: MRZ_WHITELIST })
    const res = await worker.recognize(crop)
    return res.data.text
  } finally {
    await worker.setParameters({ tessedit_char_whitelist: '' })
  }
}

export type OcrInput = File

async function ocrCanvas(worker: Worker, canvas: HTMLCanvasElement): Promise<OcrPageResult['text']> {
  const res = await worker.recognize(canvas)
  return res.data.text
}

/** 文字内容密度：用于判断版面分析是否失败（只识别出几根竖线说明被边框/底纹干扰） */
function wordCharCount(t: string): number {
  const m = t.match(/[一-鿿A-Za-z0-9]/g)
  return m ? m.length : 0
}

/** 四边各内缩 trim 比例裁掉边框（证件放在桌面/底纹上扫描时，边缘纹理会让 Tesseract 整页放弃识别） */
function trimCanvas(canvas: HTMLCanvasElement, trim: number): HTMLCanvasElement {
  const mx = Math.round(canvas.width * trim)
  const my = Math.round(canvas.height * trim)
  const w = canvas.width - mx * 2
  const h = canvas.height - my * 2
  if (w < 200 || h < 200) return canvas
  const out = document.createElement('canvas')
  out.width = w
  out.height = h
  out.getContext('2d')!.drawImage(canvas, mx, my, w, h, 0, 0, w, h)
  return out
}

async function ocrPageCanvas(worker: Worker, canvas: HTMLCanvasElement, page: number): Promise<OcrPageResult> {
  const prepared = prepareCanvas(canvas)
  let bestText = await ocrCanvas(worker, prepared)
  let bestCanvas = prepared
  // 版面分析失败兜底：整页几乎没字时，逐步内缩边缘去掉边框干扰后重试
  for (const trim of [0.04, 0.08]) {
    if (wordCharCount(bestText) >= 30) break
    const trimmed = trimCanvas(prepared, trim)
    const t = await ocrCanvas(worker, trimmed)
    if (wordCharCount(t) > wordCharCount(bestText)) {
      bestText = t
      bestCanvas = trimmed
    }
  }
  const text = bestText
  const { parseMrz } = await import('./mrz')
  const mrzText = parseMrz(text)?.checksOk ? text : await ocrMrzZone(worker, bestCanvas)
  return { page, text, mrzText }
}

/**
 * 扫描件预处理：证件常只贴在 A4 纸一角，整页留白会让 Tesseract 版面分析失败（整页返回空）→ 裁掉空白边
 */
function prepareCanvas(canvas: HTMLCanvasElement): HTMLCanvasElement {
  const ctx = canvas.getContext('2d')!
  const { width, height } = canvas
  const data = ctx.getImageData(0, 0, width, height).data
  let minX = width, minY = height, maxX = 0, maxY = 0
  const step = 4
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const i = (y * width + x) * 4
      if (data[i] < 235 || data[i + 1] < 235 || data[i + 2] < 235) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }
  if (maxX <= minX || maxY <= minY) return canvas
  const pad = 16
  minX = Math.max(0, minX - pad)
  minY = Math.max(0, minY - pad)
  maxX = Math.min(width, maxX + pad)
  maxY = Math.min(height, maxY + pad)
  const w = maxX - minX
  const h = maxY - minY
  if (w * h >= 0.92 * width * height) return canvas
  const cropped = document.createElement('canvas')
  cropped.width = w
  cropped.height = h
  cropped.getContext('2d')!.drawImage(canvas, minX, minY, w, h, 0, 0, w, h)
  return cropped
}

async function ocrImageFile(worker: Worker, file: File): Promise<OcrPageResult[]> {
  const bitmap = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0)
    return [await ocrPageCanvas(worker, canvas, 1)]
  } finally {
    bitmap.close()
  }
}

async function ocrPdfFile(worker: Worker, file: File): Promise<OcrPageResult[]> {
  const buf = await file.arrayBuffer()
  const task = pdfjs.getDocument({ data: buf })
  const pdf = await task.promise
  const pages: OcrPageResult[] = []
  const maxPages = Math.min(pdf.numPages, 60)
  for (let p = 1; p <= maxPages; p++) {
    const page = await pdf.getPage(p)
    const viewport = page.getViewport({ scale: 2 })
    const canvas = document.createElement('canvas')
    canvas.width = viewport.width
    canvas.height = viewport.height
    await page.render({ canvasContext: canvas.getContext('2d')!, viewport, canvas }).promise
    pages.push(await ocrPageCanvas(worker, canvas, p))
    page.cleanup()
  }
  await task.destroy()
  return pages
}

/** 识别单个文件（图片或 PDF），返回逐页文本 */
export async function ocrFile(file: File, onStatus?: (msg: string) => void): Promise<OcrPageResult[]> {
  const worker = await getOcrWorker(onStatus)
  onStatus?.('正在识别文字…')
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
    return ocrPdfFile(worker, file)
  }
  return ocrImageFile(worker, file)
}
