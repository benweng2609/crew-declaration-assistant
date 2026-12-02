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

async function ocrPageCanvas(worker: Worker, canvas: HTMLCanvasElement, page: number): Promise<OcrPageResult> {
  const text = await ocrCanvas(worker, canvas)
  const { parseMrz } = await import('./mrz')
  const mrzText = parseMrz(text)?.checksOk ? text : await ocrMrzZone(worker, canvas)
  return { page, text, mrzText }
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
