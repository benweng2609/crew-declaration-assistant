import { createWorker, type Worker } from 'tesseract.js'
import './promise-with-resolvers'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import PdfWorker from './pdf-worker?worker'
import j2kFactory from '@cornerstonejs/codec-openjpeg/decodewasmjs'
import j2kWasmUrl from '@cornerstonejs/codec-openjpeg/decodewasm?url'
import { parseMrz } from './mrz'
import { paddleRecognize, type PaddleLine } from './paddle'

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
  /** 原图尺寸，供字段局部裁切 */
  imageWidth: number
  imageHeight: number
  timing: { renderMs?: number; queueMs: number; initMs: number; paddleMs: number; mrzMs: number }
}

let statusHook: ((msg: string) => void) | undefined

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(message)), ms)
    promise.then(
      (value) => { window.clearTimeout(timer); resolve(value) },
      (error) => { window.clearTimeout(timer); reject(error) },
    )
  })
}

/* ---------- Tesseract 兜底引擎（仅机读区补扫，懒加载） ---------- */

let engWorker: Promise<Worker> | null = null
let mixedWorker: Promise<Worker> | null = null

function getWorker(langs: string[], which: 'eng' | 'mixed'): Promise<Worker> {
  const cached = which === 'eng' ? engWorker : mixedWorker
  if (cached) return cached
  const p = withTimeout(createWorker(langs, 1, {
    logger: (m: { status?: string; progress?: number }) => {
      if (m.status?.includes('loading') || m.status?.includes('downloading')) {
        statusHook?.(`正在加载机读区兜底引擎：${m.status} ${Math.round((m.progress ?? 0) * 100)}%`)
      }
    },
  }), 90_000, '机读区补扫引擎加载超时').catch((e) => {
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

/** 底部机读区识别（字符白名单）；先去掉扫描件白边，避免小图的机读区落出裁剪范围 */
async function ocrMrzZone(canvas: HTMLCanvasElement, langs: string[] = ['eng']): Promise<string> {
  const worker = await getWorker(langs, langs.length > 1 ? 'mixed' : 'eng')
  const ctx = canvas.getContext('2d')!
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data
  const ink = (x: number, y: number) => {
    const i = (y * canvas.width + x) * 4
    return pixels[i] + pixels[i + 1] + pixels[i + 2] < 690
  }
  let left = 0
  let right = canvas.width - 1
  let bottom = canvas.height - 1
  const rowHasInk = (y: number) => {
    let n = 0
    for (let x = 0; x < canvas.width; x += 8) if (ink(x, y)) n++
    return n > canvas.width / 800
  }
  const colHasInk = (x: number) => {
    let n = 0
    for (let y = 0; y < canvas.height; y += 8) if (ink(x, y)) n++
    return n > canvas.height / 800
  }
  while (bottom > canvas.height * 0.5 && !rowHasInk(bottom)) bottom--
  while (left < canvas.width * 0.3 && !colHasInk(left)) left++
  while (right > canvas.width * 0.7 && !colHasInk(right)) right--
  const w = right - left + 1
  const h = Math.round(bottom * 0.3)
  const crop = enhanceContrast(cropCanvas(canvas, left, bottom - h + 1, w, h))
  await worker.setParameters({ tessedit_char_whitelist: MRZ_WHITELIST })
  try {
    const res = await withTimeout(worker.recognize(crop), 60_000, '机读区补扫超时')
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

/* ---------- JPEG2000 兜底解码 ----------
 * 部分扫描件（CamScanner 等）把页面存成 JPEG2000 码流（/JPXDecode），
 * pdf.js 的 JPX 解码器对这类原始码流渲染为空白页 → OCR 必然 0 行。
 * 此时直接从 PDF 字节里抠出码流，用 OpenJPEG WASM 解码成位图再送识别。 */

type J2KModule = {
  J2KDecoder: new () => {
    getEncodedBuffer(len: number): Uint8Array
    getDecodedBuffer(): ArrayBuffer
    decode(): void
    getFrameInfo(): { width: number; height: number; bitsPerSample: number; componentCount: number; isSigned: boolean }
  }
}

let j2kModule: Promise<J2KModule> | null = null

function getJ2K(): Promise<J2KModule> {
  if (!j2kModule) {
    j2kModule = Promise.resolve(
      (j2kFactory as (opts: { locateFile: () => string }) => Promise<J2KModule>)({ locateFile: () => j2kWasmUrl }),
    )
    j2kModule.catch(() => (j2kModule = null))
  }
  return j2kModule
}

interface JpxStream {
  objectId: number
  data: Uint8Array
}

/** 在 PDF 原始字节中定位 /JPXDecode 图像流，并保留对象号以对应到具体页面 */
function extractJpxStreams(buf: ArrayBuffer): JpxStream[] {
  const bytes = new Uint8Array(buf)
  const raw = new TextDecoder('latin1').decode(bytes)
  const streamKw = new TextEncoder().encode('stream')
  const endKw = new TextEncoder().encode('endstream')
  const find = (kw: Uint8Array, from: number, to: number): number => {
    outer: for (let i = from; i + kw.length <= to; i++) {
      for (let j = 0; j < kw.length; j++) if (bytes[i + j] !== kw[j]) continue outer
      return i
    }
    return -1
  }
  const out: JpxStream[] = []
  const seen = new Set<string>()
  for (const match of raw.matchAll(/\/(?:JPX|DCT)Decode/g)) {
    const hit = match.index
    if (hit === undefined) continue
    const objectMatches = [...raw.slice(Math.max(0, hit - 2000), hit).matchAll(/(\d+)\s+\d+\s+obj\s*<</g)]
    const objectId = Number(objectMatches[objectMatches.length - 1]?.[1])
    const s = find(streamKw, hit, Math.min(hit + 2000, bytes.length))
    if (s < 0) continue
    let start = s + streamKw.length
    if (bytes[start] === 13 && bytes[start + 1] === 10) start += 2
    else if (bytes[start] === 10 || bytes[start] === 13) start += 1
    const e = find(endKw, start, bytes.length)
    if (e < 0) continue
    let end = e
    while (end > start && (bytes[end - 1] === 10 || bytes[end - 1] === 13)) end--
    const data = bytes.slice(start, end)
    const isJp2 = data[0] === 0 && data[1] === 0 && data[2] === 0 && data[3] === 0x0c
    const isJ2k = data[0] === 0xff && data[1] === 0x4f && data[2] === 0xff && data[3] === 0x51
    const isJpeg = data[0] === 0xff && data[1] === 0xd8
    if (!objectId || (!isJpeg && !isJp2 && !isJ2k)) continue
    let h = 0
    for (let i = 0; i < data.length; i += 4096) h = (h * 31 + data[i]) | 0
    const key = `${data.length}:${h}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ objectId, data })
  }
  return out
}

/** 页面对象通过 Resources 间接引用图片；只取本页引用的对象，避免跨页漏人/重复 */
function pageImageObjectIds(raw: string, pageObjectId: number): Set<number> {
  const getObject = (id: number | string) =>
    raw.match(new RegExp(`(?:^|\\s)${id}\\s+\\d+\\s+obj\\b([^]*?)endobj`))?.[1] ?? ''
  const page = getObject(pageObjectId)
  const resourceId = page.match(/\/Resources\s+(\d+)\s+\d+\s+R/)?.[1]
  const resources = resourceId ? getObject(resourceId) : page
  const xobjectId = resources.match(/\/XObject\s+(\d+)\s+\d+\s+R/)?.[1]
  const xobjects = xobjectId ? getObject(xobjectId) : resources.match(/\/XObject\s*<<([^]*?)>>/)?.[1] ?? ''
  const ids = new Set<number>()
  for (const m of xobjects.matchAll(/\/[A-Za-z0-9]+\s+(\d+)\s+\d+\s+R/g)) ids.add(Number(m[1]))
  return ids
}

function orientCanvas(src: HTMLCanvasElement, rotation = 0): HTMLCanvasElement {
  const angle = ((rotation % 360) + 360) % 360
  if (angle === 0) return src
  const out = document.createElement('canvas')
  out.width = angle % 180 === 0 ? src.width : src.height
  out.height = angle % 180 === 0 ? src.height : src.width
  const ctx = out.getContext('2d')!
  ctx.translate(out.width / 2, out.height / 2)
  ctx.rotate((angle * Math.PI) / 180)
  ctx.drawImage(src, -src.width / 2, -src.height / 2)
  return out
}

/** OpenJPEG WASM 解码 JPEG2000 码流为画布；失败返回 null（不阻断主流程） */
async function decodeJ2K(data: Uint8Array, rotation = 0): Promise<HTMLCanvasElement | null> {
  try {
    if (data[0] === 0xff && data[1] === 0xd8) {
      const bitmap = await createImageBitmap(new Blob([data.slice().buffer], { type: 'image/jpeg' }))
      const canvas = document.createElement('canvas')
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      canvas.getContext('2d')!.drawImage(bitmap, 0, 0)
      bitmap.close()
      return orientCanvas(canvas, rotation)
    }
    const mod = await getJ2K()
    const decoder = new mod.J2KDecoder()
    decoder.getEncodedBuffer(data.length).set(data)
    decoder.decode()
    const info = decoder.getFrameInfo()
    if (info.bitsPerSample !== 8 || info.isSigned) return null
    const { width: w, height: h, componentCount: nc } = info
    if (!w || !h || nc < 1 || nc > 4) return null
    const src = new Uint8Array(decoder.getDecodedBuffer())
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')!
    const img = ctx.createImageData(w, h)
    const d = img.data
    for (let i = 0, j = 0; i < w * h; i++, j += 4) {
      if (nc === 1) {
        d[j] = d[j + 1] = d[j + 2] = src[i]
      } else {
        d[j] = src[i * nc]
        d[j + 1] = src[i * nc + 1]
        d[j + 2] = src[i * nc + 2]
      }
      d[j + 3] = 255
    }
    ctx.putImageData(img, 0, 0)
    return orientCanvas(canvas, rotation)
  } catch {
    return null
  }
}

/* ---------- 页面处理 ---------- */

function releaseCanvas(canvas: HTMLCanvasElement) {
  canvas.width = canvas.height = 1
}

/** 生成页面预览图（宽 1440px JPEG：悬停预览由浏览器缩小展示，点击放大后可逐字核对；仅存内存不持久化） */
function makeThumb(canvas: HTMLCanvasElement): string {
  const w = Math.min(1440, canvas.width)
  const h = Math.round((canvas.height / canvas.width) * w)
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  c.getContext('2d')!.drawImage(canvas, 0, 0, w, h)
  const thumb = c.toDataURL('image/jpeg', 0.75)
  releaseCanvas(c)
  return thumb
}

async function ocrPageCanvas(canvas: HTMLCanvasElement, page: number, mrzSource = canvas): Promise<OcrPageResult> {
  // 注意：不做白边裁剪预处理——那是旧 Tesseract 版面分析的变通；
  // PaddleOCR 是神经网络检测器，裁剪会改变检测缩放比，实测反而降低姓名区等难点位置的准确率
  const thumb = makeThumb(canvas)

  let paddle = await paddleRecognize(canvas, statusHook)
  const timing = { ...paddle.timing, paddleMs: paddle.timing.inferenceMs, mrzMs: 0 }
  const travelScore = (r: typeof paddle) =>
    (r.text.match(/\d{4}[.\-/]\d{1,2}[.\-/]\d{1,2}/g) ?? []).length * 20 +
    (/[男女性别]/.test(r.text) ? 5 : 0) + (/[A-Z]{2,}[,，]\s*[A-Z-]{2,}/.test(r.text) ? 5 : 0) + r.lines.length / 20
  // 暗光台胞证常有文字但字段大面积漏读；只对低置信度且日期不全的页面增强重扫
  if (paddle.confidence < 0.82 && /通行证|台胞证|INTENDED\s+FOR\s+I[T4]S\s+HOLDER/i.test(paddle.text) && travelScore(paddle) < 65) {
    statusHook?.('证件较暗，正在增强对比度重扫…')
    const enhanced = await paddleRecognize(enhanceContrast(canvas), statusHook)
    timing.paddleMs += enhanced.timing.inferenceMs
    timing.queueMs += enhanced.timing.queueMs
    timing.initMs += enhanced.timing.initMs
    if (travelScore(enhanced) > travelScore(paddle)) paddle = enhanced
  }
  // 第二引擎只负责机读区；缺出生地、签发日期或机关不再触发无效补扫。
  let text = paddle.text
  let mrzText = paddle.text
  const mrzScore = (m: ReturnType<typeof parseMrz>) =>
    (m ? Object.keys(m.fields).length + (m.checksOk ? 100 : 0) : -1) + (m?.fields.nameEn ? 10 : 0)
  let mrz = parseMrz(paddle.text)
  const foreign = /PASPOR|PASSPORT|REPUBLI[KC]/i.test(paddle.text)
  const mrzStartedAt = performance.now()
  if ((foreign || looksLikeMrz(paddle.text)) && !mrz?.checksOk) {
    try {
      const zone = await ocrMrzZone(mrzSource)
      const zoneMrz = parseMrz(`${paddle.text}\n${zone}`)
      if (mrzScore(zoneMrz) > mrzScore(mrz)) {
        mrzText = zone
        mrz = zoneMrz
      }
      // 过曝页的签发机关可能在主引擎漏读、却在区域兜底中清晰可读；仅接受不含邻栏标签的纯机关值
      const authority = zone.match(/\b1A[A-Z0-9-]{6,}\s+([A-Z][A-Z ]{2,30})/i)?.[1]?.trim()
      if (!/\b1A[A-Z0-9-]{6,}\s+[A-Z]/i.test(text) && authority && !/NORE|KANTOR|MENGELUARKAN|OFFICE/i.test(authority)) {
        text += `\nISSUING AUTHORITY: ${authority}`
      }
    } catch {
      /* 兜底引擎加载失败不影响主流程 */
    }
  }
  // 校验全过但姓名被当作垃圾丢弃（机读区污损，如读成 HTEINAVINAAAAA）：
  // 换中英混合引擎再扫一次机读区，实测对磨损姓名恢复率更高
  if (mrz?.checksOk && !mrz.fields.nameEn) {
    try {
      const zone = await ocrMrzZone(mrzSource, ['chi_sim', 'eng'])
      const zoneMrz = parseMrz(zone)
      if (mrzScore(zoneMrz) > mrzScore(mrz)) mrzText = zone
    } catch {
      /* 同上 */
    }
  }
  timing.mrzMs = performance.now() - mrzStartedAt
  return { page, text, mrzText, lines: paddle.lines, confidence: paddle.confidence, thumb, imageWidth: canvas.width, imageHeight: canvas.height, timing }
}

/** 空页救援预处理①：直方图 2%~98% 分位线性拉伸，救回严重过曝发白 / 灰暗的扫描页 */
function enhanceContrast(src: HTMLCanvasElement): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = src.width
  c.height = src.height
  const ctx = c.getContext('2d')!
  ctx.drawImage(src, 0, 0)
  const img = ctx.getImageData(0, 0, c.width, c.height)
  const d = img.data
  const hist = new Array<number>(256).fill(0)
  for (let i = 0; i < d.length; i += 4) {
    hist[((d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000) | 0]++
  }
  const total = d.length / 4
  let lo = 0
  let hi = 255
  let acc = 0
  for (let i = 0; i < 256; i++) {
    acc += hist[i]
    if (acc > total * 0.02) {
      lo = i
      break
    }
  }
  acc = 0
  for (let i = 255; i >= 0; i--) {
    acc += hist[i]
    if (acc > total * 0.02) {
      hi = i
      break
    }
  }
  const range = Math.max(hi - lo, 1)
  const lut = new Uint8Array(256)
  for (let i = 0; i < 256; i++) lut[i] = Math.min(255, Math.max(0, Math.round(((i - lo) * 255) / range)))
  for (let i = 0; i < d.length; i += 4) {
    d[i] = lut[d[i]]
    d[i + 1] = lut[d[i + 1]]
    d[i + 2] = lut[d[i + 2]]
  }
  ctx.putImageData(img, 0, 0)
  return c
}

/** 空页救援预处理②：整页旋转 90°（证件条带竖放时，OCR 检测不到横排文字） */
function rotate90(src: HTMLCanvasElement, clockwise: boolean): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = src.height
  c.height = src.width
  const ctx = c.getContext('2d')!
  ctx.translate(clockwise ? c.width : 0, clockwise ? 0 : c.height)
  ctx.rotate(clockwise ? Math.PI / 2 : -Math.PI / 2)
  ctx.drawImage(src, 0, 0)
  return c
}

/** 空页救援：对比度增强 + 两个方向旋转各试一次，返回识别行数最多的结果 */
async function rescueEmptyPage(canvas: HTMLCanvasElement, page: number, prev: OcrPageResult): Promise<OcrPageResult> {
  statusHook?.(`第 ${page} 页未识别到文字，尝试增强重扫…`)
  let best = prev
  const timing = { ...prev.timing }
  const enhanced = enhanceContrast(canvas)
  try {
    // 旋转图按需创建，成功即停止；不要预先生成三张高清画布。
    for (const makeVariant of [() => enhanced, () => rotate90(enhanced, true), () => rotate90(enhanced, false)]) {
      const variant = makeVariant()
      try {
        const r = await ocrPageCanvas(variant, page)
        timing.queueMs += r.timing.queueMs
        timing.initMs += r.timing.initMs
        timing.paddleMs += r.timing.paddleMs
        timing.mrzMs += r.timing.mrzMs
        if (r.lines.length > best.lines.length) best = r
        if (best.lines.length >= 6) break // 已经读出像样内容，不再浪费识别时长
      } finally {
        if (variant !== enhanced) releaseCanvas(variant)
      }
    }
  } finally {
    releaseCanvas(enhanced)
  }
  return { ...best, timing }
}

async function ocrImageFile(file: File): Promise<OcrPageResult[]> {
  const bitmap = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0)
    let r = await ocrPageCanvas(canvas, 1)
    if (r.lines.length < 2) r = await rescueEmptyPage(canvas, 1, r)
    return [r]
  } finally {
    bitmap.close()
  }
}

async function ocrPdfFile(file: File): Promise<OcrPageResult[]> {
  statusHook?.('正在读取 PDF 文件数据…')
  const buf = await file.arrayBuffer()
  statusHook?.('正在检查 PDF 扫描图…')
  // 必须先于 getDocument 抠出 JPEG2000 码流：pdf.js 会 detach（转移）buf，
  // 之后再读会抛 "Cannot perform Construct on a detached ArrayBuffer"
  const jpxStreams = extractJpxStreams(buf)
  const rawPdf = jpxStreams.length ? new TextDecoder('latin1').decode(buf) : ''
  statusHook?.('正在解析 PDF 文件…')
  // 每份文件使用独立 Worker：task.destroy() 会终止 Worker，不能复用上一个文件的线程。
  pdfjs.GlobalWorkerOptions.workerPort = new PdfWorker()
  const task = pdfjs.getDocument({ data: buf })
  try {
  const pdf = await withTimeout(task.promise, 60_000, 'PDF 打开超过 1 分钟，请重新导出或拆分文件后重试')
  const maxPages = pdf.numPages
  // 逐页渲染并识别，避免一次保留几十张高清画布导致 Edge/Chrome 内存耗尽。
  const pages: OcrPageResult[] = []
  for (let p = 1; p <= maxPages; p++) {
    statusHook?.(`正在读取 PDF：第 ${p}/${maxPages} 页…`)
    const page = await withTimeout(pdf.getPage(p), 30_000, `第 ${p} 页读取超时`)
    const pageObjectId = (page as unknown as { ref?: { num?: number } }).ref?.num
    const imageIds = pageObjectId ? pageImageObjectIds(rawPdf, pageObjectId) : new Set<number>()
    const directStreams = jpxStreams.filter((s) => imageIds.has(s.objectId)).sort((a, b) => b.data.length - a.data.length).slice(0, 1)
    const viewport = page.getViewport({ scale: 2 })
    const canvas = document.createElement('canvas')
    canvas.width = viewport.width
    canvas.height = viewport.height
    statusHook?.(`正在渲染 PDF：第 ${p}/${maxPages} 页…`)
    let rendered = true
    const renderStartedAt = performance.now()
    try {
      await withTimeout(page.render({ canvasContext: canvas.getContext('2d')!, viewport }).promise, 60_000, `第 ${p} 页渲染超时`)
    } catch {
      rendered = false
    }
    const renderMs = performance.now() - renderStartedAt
    if (!rendered && directStreams.length > 0) {
      statusHook?.(`正在解码 PDF 扫描图：第 ${p}/${maxPages} 页…`)
      let decodedAny = false
      let idx = 0
      for (const stream of directStreams) {
        const decoded = await decodeJ2K(stream.data, page.rotate)
        if (!decoded || decoded.width * decoded.height < 100_000) continue
        decodedAny = true
        idx++
        let canvas = decoded
        if (decoded.width !== 1200) {
          canvas = document.createElement('canvas')
          canvas.width = 1200
          canvas.height = Math.round((decoded.height / decoded.width) * 1200)
          canvas.getContext('2d')!.drawImage(decoded, 0, 0, canvas.width, canvas.height)
        }
        let result = await ocrPageCanvas(canvas, p + idx / 100, decoded)
        result.timing.renderMs = renderMs
        if (result.lines.length < 2) result = await rescueEmptyPage(canvas, result.page, result)
        pages.push(result)
      }
      if (decodedAny) {
        page.cleanup()
        statusHook?.(`正在识别文字：第 ${p}/${maxPages} 页…`)
        continue
      }
    }
    if (rendered) {
      page.cleanup()
      const result = await ocrPageCanvas(canvas, p)
      result.timing.renderMs = renderMs
      pages.push(result)
      statusHook?.(`正在识别文字：第 ${p}/${maxPages} 页…`)
      continue
    }
    throw new Error(`第 ${p} 页渲染超时，且无法直接读取内嵌扫描图，请拆分文件后重试`)
  }
  // 空页救援：一页多证拼贴、过曝、竖放 MRZ 条、JPEG2000 渲染空白等首页识别为空的页面。
  // 先试 JPEG2000 直接解码（pdf.js 对这类码流渲染空白），失败再 4 倍渲染 + 增强 + 旋转
  const out: OcrPageResult[] = []
  let fallbackJpxHandled = false
  for (const r of pages) {
    if (r.lines.length >= 2 || !Number.isInteger(r.page)) {
      out.push(r)
      continue
    }
    const page = await pdf.getPage(r.page)
    const pageObjectId = (page as unknown as { ref?: { num?: number } }).ref?.num
    const imageIds = pageObjectId ? pageImageObjectIds(rawPdf, pageObjectId) : new Set<number>()
    let streams = jpxStreams.filter((s) => imageIds.has(s.objectId))
    // 老版/异常 PDF 取不到页对象时保留原兜底，但整份文件只尝试一次
    if (streams.length === 0 && imageIds.size === 0 && !fallbackJpxHandled) streams = jpxStreams
    if (streams.length > 0) {
      fallbackJpxHandled = true
      statusHook?.(`第 ${r.page} 页检测到 JPEG2000 扫描图，正在解码补救…`)
      let decodedAny = false
      let idx = 0
      for (const stream of streams) {
        const decoded = await decodeJ2K(stream.data, page.rotate)
        if (!decoded || decoded.width * decoded.height < 100_000) continue
        idx++
        decodedAny = true
        let canvas = decoded
        if (decoded.width !== 1200) {
          canvas = document.createElement('canvas')
          canvas.width = 1200
          canvas.height = Math.round((decoded.height / decoded.width) * 1200)
          canvas.getContext('2d')!.drawImage(decoded, 0, 0, canvas.width, canvas.height)
        }
        let pr = await ocrPageCanvas(canvas, r.page + idx / 100, decoded)
        if (pr.lines.length < 2) pr = await rescueEmptyPage(canvas, pr.page, pr)
        out.push(pr)
      }
      if (decodedAny) {
        page.cleanup()
        continue
      }
    }
    const viewport = page.getViewport({ scale: 4 })
    const canvas = document.createElement('canvas')
    canvas.width = viewport.width
    canvas.height = viewport.height
    await page.render({ canvasContext: canvas.getContext('2d')!, viewport }).promise
    page.cleanup()
    out.push(await rescueEmptyPage(canvas, r.page, r))
  }
  return out.sort((a, b) => a.page - b.page)
  } finally {
    // 超时和渲染失败也要关闭文档及 Worker，避免残留任务继续占用内存。
    await task.destroy()
  }
}

/** 识别单个文件（图片或 PDF），返回逐页结果 */
export async function ocrFile(file: File, onStatus?: (msg: string) => void): Promise<OcrPageResult[]> {
  statusHook = onStatus
  onStatus?.('正在准备识别文件…')
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
    return ocrPdfFile(file)
  }
  return ocrImageFile(file)
}

// 调试钩子：控制台/自动化可直接调用 window.__ocrFile(file) 查看逐页原始识别文本、window.__extract 查看字段抽取
;(window as unknown as { __ocrFile?: typeof ocrFile }).__ocrFile = ocrFile
import { extractFields } from './extract'
;(window as unknown as { __extract?: typeof extractFields }).__extract = extractFields
import { normalizeDate } from './types'
;(window as unknown as { __normalizeDate?: typeof normalizeDate }).__normalizeDate = normalizeDate
;(window as unknown as { __mrz?: typeof parseMrz }).__mrz = parseMrz
;(window as unknown as { __mrzZone?: typeof ocrMrzZone }).__mrzZone = ocrMrzZone
;(window as unknown as { __jpx?: unknown }).__jpx = { extractJpxStreams, decodeJ2K, pageImageObjectIds }
