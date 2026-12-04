import { createWorker, PSM, type Worker } from 'tesseract.js'
import * as pdfjs from 'pdfjs-dist'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { parseMrz } from './mrz'

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl

/* ---------- 识别引擎池 ----------
 * 双池结构：
 * - mrzPool：纯英文引擎（护照/海员证机读区只有 ASCII），体积小、识别快一个量级
 * - fullPool：中英混合引擎，只有整页识别（无 MRZ 的证书类）或补扫中文姓名时才懒加载
 * 两个池并行上限都按 CPU 核数取 2~4 个。 */

const POOL_SIZE = (() => {
  const hc = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4
  return Math.min(4, Math.max(2, Math.floor(hc / 2)))
})()

let statusHook: ((msg: string) => void) | undefined

interface Pool {
  acquire(): Promise<Worker>
  release(w: Worker): void
}

function makePool(size: number, langs: string[]): Pool {
  const idle: Worker[] = []
  const waiters: ((w: Worker) => void)[] = []
  let spawned = 0
  return {
    async acquire() {
      const w = idle.pop()
      if (w) return w
      if (spawned < size) {
        spawned++
        try {
          // 首次使用会下载语言包（之后走浏览器缓存；同语言多引擎共享缓存）
          return await createWorker(langs, 1, {
            logger: (m: { status?: string; progress?: number }) => {
              if (m.status?.includes('loading') || m.status?.includes('downloading')) {
                statusHook?.(`正在加载识别引擎：${m.status} ${Math.round((m.progress ?? 0) * 100)}%`)
              }
            },
          })
        } catch (e) {
          spawned--
          throw e
        }
      }
      return new Promise<Worker>((resolve) => waiters.push(resolve))
    },
    release(w) {
      const next = waiters.shift()
      if (next) next(w)
      else idle.push(w)
    },
  }
}

const mrzPool = makePool(POOL_SIZE, ['eng'])
const fullPool = makePool(POOL_SIZE, ['chi_sim', 'eng'])

async function runOn<T>(pool: Pool, fn: (worker: Worker) => Promise<T>): Promise<T> {
  const w = await pool.acquire()
  try {
    return await fn(w)
  } finally {
    pool.release(w)
  }
}

/* ---------- 页面识别 ---------- */

export interface OcrPageResult {
  page: number
  /** OCR 文本。fastPath 时只有上半页（中文姓名等字段区），否则为整页 */
  text: string
  /** 底部机读区（MRZ）识别文本 */
  mrzText: string
  /** MRZ 快速通道：机读区校验位全过，跳过了整页识别 */
  fastPath: boolean
  /** 台胞证等证件的中文姓名锚点补识别结果（整页识别读不出姓名区时兜底） */
  cnNameHint?: string
}

const MRZ_WHITELIST = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<'

function cropCanvas(canvas: HTMLCanvasElement, x: number, y: number, w: number, h: number): HTMLCanvasElement {
  const out = document.createElement('canvas')
  out.width = w
  out.height = h
  out.getContext('2d')!.drawImage(canvas, x, y, w, h, 0, 0, w, h)
  return out
}

/** 底部 1/4 区域识别机读区（纯英文引擎 + 字符白名单） */
async function ocrMrzZone(worker: Worker, canvas: HTMLCanvasElement): Promise<string> {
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

export type OcrInput = File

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
  return cropCanvas(canvas, mx, my, w, h)
}

/** 整页识别（含版面失败时的内缩重试），在中英混合引擎上跑；返回最优一遍的词框及其相对整页的偏移 */
async function ocrFullPage(
  worker: Worker,
  prepared: HTMLCanvasElement,
): Promise<{ text: string; words: OcrWord[]; offsetX: number; offsetY: number }> {
  const passes: { canvas: HTMLCanvasElement; offX: number; offY: number }[] = [{ canvas: prepared, offX: 0, offY: 0 }]
  for (const trim of [0.04, 0.08]) {
    const mx = Math.round(prepared.width * trim)
    const my = Math.round(prepared.height * trim)
    if (prepared.width - mx * 2 >= 200 && prepared.height - my * 2 >= 200) {
      passes.push({ canvas: trimCanvas(prepared, trim), offX: mx, offY: my })
    }
  }
  let best: { text: string; words: OcrWord[]; offX: number; offY: number } | null = null
  for (const p of passes) {
    const res = await worker.recognize(p.canvas, {}, { blocks: true })
    const text = res.data.text
    if (!best || wordCharCount(text) > wordCharCount(best.text)) {
      best = { text, words: toWords(res.data), offX: p.offX, offY: p.offY }
    }
    if (best && wordCharCount(best.text) >= 30) break
  }
  return { text: best?.text ?? '', words: best?.words ?? [], offsetX: best?.offX ?? 0, offsetY: best?.offY ?? 0 }
}

interface OcrWord {
  text: string
  bbox: { x0: number; y0: number; x1: number; y1: number }
}

/** 从 tesseract 结果的 blocks 层级摊平出词框（需 recognize 时传 output.blocks=true） */
function toWords(data: { blocks?: unknown }): OcrWord[] {
  const blocks = (data.blocks ?? []) as {
    paragraphs?: { lines?: { words?: { text: string; bbox: { x0: number; y0: number; x1: number; y1: number } }[] }[] }[]
  }[]
  return blocks
    .flatMap((b) => (b.paragraphs ?? []).flatMap((p) => (p.lines ?? []).flatMap((l) => l.words ?? [])))
    .filter((w) => w && w.text && w.bbox)
    .map((w) => ({ text: w.text, bbox: { x0: w.bbox.x0, y0: w.bbox.y0, x1: w.bbox.x1, y1: w.bbox.y1 } }))
}

/** 姓名候选词黑名单：证件版面上的印刷词不能当姓名 */
const NAME_BLACKLIST = /台湾|居民|来往|大陆|通行|中华|人民|共和|签发|机关|出生|日期|性别|号码|证件|管理|出入|姓名|国家|次数/

/**
 * 台胞证中文姓名锚点识别：整页 OCR 常把姓名区大字读成乱码，
 * 但拼音行（CHU, CHIA-SHYUNG）几乎总能读出——用拼音行的词框定位，裁其上方区域单独再识别。
 */
async function ocrCnNameAbovePinyin(
  prepared: HTMLCanvasElement,
  words: OcrWord[],
  debugPage = 0,
  offX = 0,
  offY = 0,
): Promise<string> {
  const dbg = (info: Record<string, unknown>) => {
    if (typeof window !== 'undefined') {
      const w = window as unknown as { __nameDebug?: Record<number, unknown> }
      w.__nameDebug = { ...(w.__nameDebug ?? {}), [debugPage]: info }
    }
  }
  // 找拼音行：优先带「姓, 名」签名（CHU, CHIA-SHYUNG）的水平带；否则取最上方含 ≥2 个大写拉丁词的带
  const latin = words.filter((w) => /^[A-Z][A-Z\-,.]{2,}$/.test(w.text))
  const bands: OcrWord[][] = []
  for (const w of latin) {
    const cy = (w.bbox.y0 + w.bbox.y1) / 2
    if (bands.some((band) => Math.abs((band[0].bbox.y0 + band[0].bbox.y1) / 2 - cy) < 14)) continue
    const band = latin.filter((o) => Math.abs((o.bbox.y0 + o.bbox.y1) / 2 - cy) < 14)
    if (band.length >= 2) bands.push(band)
  }
  const hasPinyinSignature = (band: OcrWord[]) => {
    const sorted = [...band].sort((a, b) => a.bbox.x0 - b.bbox.x0)
    return sorted.some((w, i) => i < sorted.length - 1 && /,$/.test(w.text) && /^[A-Z][A-Z\-]{2,}$/.test(sorted[i + 1].text))
  }
  const line = bands.find(hasPinyinSignature) ?? bands.sort((a, b) => a[0].bbox.y0 - b[0].bbox.y0)[0] ?? []
  if (line.length === 0) {
    dbg({ fail: 'no-pinyin-line', words: words.length, latin: latin.slice(0, 8).map((w) => w.text) })
    return ''
  }
  const x0 = Math.min(...line.map((w) => w.bbox.x0)) + offX
  const x1 = Math.max(...line.map((w) => w.bbox.x1)) + offX
  const y0 = Math.min(...line.map((w) => w.bbox.y0)) + offY
  const lineH = Math.max(...line.map((w) => w.bbox.y1)) - Math.min(...line.map((w) => w.bbox.y0))
  // 中文姓名在拼音行上方约 1 行高处，字符更宽，左右各留余量
  const cx0 = Math.max(0, x0 - 24)
  const cx1 = Math.min(prepared.width, Math.max(x1 + 24, x0 + 320))
  const cy1 = Math.max(0, Math.round(y0 - lineH * 0.25))
  const cy0 = Math.max(0, Math.round(y0 - lineH * 2.6))
  if (cy1 - cy0 < 24) {
    dbg({ fail: 'crop-too-small', lineY0: y0, lineH })
    return ''
  }
  const crop = cropCanvas(prepared, cx0, cy0, cx1 - cx0, cy1 - cy0)
  // 防伪底纹干扰：二值化版本（深色笔画保留，浅色底纹抹掉）作为备选输入
  const binarized = (() => {
    const c = document.createElement('canvas')
    c.width = crop.width
    c.height = crop.height
    const ctx = c.getContext('2d')!
    ctx.drawImage(crop, 0, 0)
    const img = ctx.getImageData(0, 0, c.width, c.height)
    const d = img.data
    for (let i = 0; i < d.length; i += 4) {
      const lum = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114
      const v = lum < 150 ? 0 : 255
      d[i] = d[i + 1] = d[i + 2] = v
    }
    ctx.putImageData(img, 0, 0)
    return c
  })()
  // 原始/二值化 × 整块/单行 四种组合依次尝试，取第一个有效候选
  const tryMode = async (img: HTMLCanvasElement, psm: PSM): Promise<{ candidate: string; raw: string }> => {
    const text = await runOn(fullPool, async (w) => {
      await w.setParameters({ tessedit_pageseg_mode: psm })
      try {
        const r = await w.recognize(img)
        return r.data.text
      } finally {
        await w.setParameters({ tessedit_pageseg_mode: PSM.AUTO })
      }
    })
    const candidates = text.replace(/\s+/g, '').match(/[一-鿿·]{2,6}/g) ?? []
    return { candidate: candidates.find((c) => !NAME_BLACKLIST.test(c)) ?? '', raw: text.slice(0, 60) }
  }
  const attempts: [HTMLCanvasElement, PSM][] = [
    [crop, PSM.SINGLE_BLOCK],
    [binarized, PSM.SINGLE_BLOCK],
    [crop, PSM.SINGLE_LINE],
    [binarized, PSM.SINGLE_LINE],
  ]
  const raws: string[] = []
  for (const [img, psm] of attempts) {
    const r = await tryMode(img, psm)
    raws.push(r.raw)
    if (r.candidate) {
      dbg({ found: r.candidate, raws, crop: [cx0, cy0, cx1 - cx0, cy1 - cy0] })
      return r.candidate
    }
  }
  dbg({ found: '', raws, crop: [cx0, cy0, cx1 - cx0, cy1 - cy0] })
  return ''
}

async function ocrPageCanvas(canvas: HTMLCanvasElement, page: number): Promise<OcrPageResult> {
  const prepared = prepareCanvas(canvas)

  // MRZ 优先：先扫底部机读区（纯英文引擎小图，比整页快一个量级，且校验位可数学验证）。
  // 校验全过 → 证件号/出生日期/有效期/国籍/性别/拼音名已由 MRZ 权威给出，
  // 只需中英引擎补扫上半页字段区取中文姓名等 MRZ 没有的字段，跳过整页识别。
  let bestZone = await runOn(mrzPool, (w) => ocrMrzZone(w, prepared))
  let zoneMrz = parseMrz(bestZone)
  let triedMixed = false
  // 中英混合引擎补扫机读区：英文引擎读不动（校验失败）或姓名区读成垃圾（被 mrz 层丢弃）时触发一次
  const tryMixedZone = async () => {
    if (triedMixed) return
    triedMixed = true
    const retry = await runOn(fullPool, (w) => ocrMrzZone(w, prepared))
    const retryMrz = parseMrz(retry)
    const score = (m: typeof zoneMrz) =>
      (m ? Object.keys(m.fields).length + (m.checksOk ? 100 : 0) : -1) + (m?.fields.nameEn ? 10 : 0)
    if (score(retryMrz) > score(zoneMrz)) {
      bestZone = retry
      zoneMrz = retryMrz
    }
  }
  if (!zoneMrz?.checksOk) await tryMixedZone()
  if (zoneMrz?.checksOk && !zoneMrz.fields.nameEn) await tryMixedZone()
  if (zoneMrz?.checksOk) {
    const topH = Math.round(prepared.height * 0.55)
    const top = cropCanvas(prepared, 0, 0, prepared.width, topH)
    const topRes = await runOn(fullPool, async (w) => {
      const r = await w.recognize(top, {}, { blocks: true })
      return { text: r.data.text, words: toWords(r.data) }
    })
    // 中国证件（护照/海员证）：中文姓名大字容易读丢，用拼音行锚点补识别兜底
    let cnNameHint = ''
    if ((zoneMrz.fields.nationality ?? '') === '中国' || /姓名|护照|海员/.test(topRes.text)) {
      cnNameHint = await ocrCnNameAbovePinyin(prepared, topRes.words)
    }
    return { page, text: topRes.text, mrzText: bestZone, fastPath: true, cnNameHint }
  }

  // 无 MRZ（适任证书等）或机读区校验失败 → 整页识别
  const full = await runOn(fullPool, (w) => ocrFullPage(w, prepared))
  const bestText = full.text
  // 整页文本里若已有校验通过的 MRZ，直接复用；否则用底部区域的识别结果
  const mrzText = parseMrz(bestText)?.checksOk ? bestText : bestZone

  // 台胞证/通行证：中文姓名区整页识别常变乱码，用拼音行锚点裁块补识别
  // （OCR 常在中文字间插空格，触发判断先去掉空白）
  let cnNameHint = ''
  const compactText = bestText.replace(/\s+/g, '')
  if (/通行证|台胞证|回乡证/.test(compactText) || /INTENDED\s+FOR/i.test(bestText)) {
    cnNameHint = await ocrCnNameAbovePinyin(prepared, full.words, page, full.offsetX, full.offsetY)
  }
  return { page, text: bestText, mrzText, fastPath: false, cnNameHint }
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
  return cropCanvas(canvas, minX, minY, w, h)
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
  // 渲染一页就立刻把识别任务丢进引擎池，渲染与识别流水线并行
  const tasks: Promise<OcrPageResult>[] = []
  for (let p = 1; p <= maxPages; p++) {
    const page = await pdf.getPage(p)
    const viewport = page.getViewport({ scale: 2 })
    const canvas = document.createElement('canvas')
    canvas.width = viewport.width
    canvas.height = viewport.height
    await page.render({ canvasContext: canvas.getContext('2d')!, viewport, canvas }).promise
    page.cleanup()
    tasks.push(ocrPageCanvas(canvas, p))
  }
  await task.destroy()
  const pages = await Promise.all(tasks)
  return pages.sort((a, b) => a.page - b.page)
}

/** 识别单个文件（图片或 PDF），返回逐页文本；多个 ocrFile 可并行调用，共享引擎池 */
export async function ocrFile(file: File, onStatus?: (msg: string) => void): Promise<OcrPageResult[]> {
  statusHook = statusHook ?? onStatus
  onStatus?.(`正在识别文字（${POOL_SIZE} 个引擎并行）…`)
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
    return ocrPdfFile(file)
  }
  return ocrImageFile(file)
}
