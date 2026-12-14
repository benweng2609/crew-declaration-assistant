/**
 * PaddleOCR（PP-OCRv5 mobile 多语言）浏览器端引擎。
 *
 * - 模型约 22MB，首次加载走国内可达镜像，之后由浏览器缓存
 * - WebGPU 可用时自动加速（首次推理需编译着色器，空闲时后台预热）
 * - 所有识别调用（含预热）走同一条串行队列：onnxruntime 会话并发访问会产生
 *   难以排查的错误结果（实测预热与首页识别并发导致证件号错位、姓名丢失）
 */

export interface PaddleLine {
  text: string
  confidence: number
  /** 文本框坐标（原始图像像素） */
  box?: { x: number; y: number; width: number; height: number }
}

export interface PaddleResult {
  text: string
  lines: PaddleLine[]
  /** 全页平均置信度 0~1 */
  confidence: number
  timing: { queueMs: number; initMs: number; inferenceMs: number }
}

interface PaddleService {
  initialize(): Promise<void>
  recognize(image: HTMLCanvasElement): Promise<unknown>
  destroy(): Promise<void>
}

let servicePromise: Promise<PaddleService> | null = null
let queue: Promise<unknown> = Promise.resolve()
let statusHook: ((msg: string) => void) | undefined

/** 小内存或少核设备默认使用 WASM，避免 WebGPU 与系统内存叠加占用。 */
export function isLowMemoryMode(): boolean {
  try {
    const saved = localStorage.getItem('crew-low-memory')
    if (saved !== null) return saved === '1'
  } catch {
    /* 隐私模式下使用自动检测 */
  }
  const nav = navigator as Navigator & { deviceMemory?: number }
  return (nav.deviceMemory !== undefined && nav.deviceMemory <= 4) || (nav.hardwareConcurrency > 0 && nav.hardwareConcurrency <= 4)
}

export function setLowMemoryMode(enabled: boolean) {
  if (enabled === isLowMemoryMode()) return
  try {
    localStorage.setItem('crew-low-memory', enabled ? '1' : '0')
  } catch {
    /* 当前页面仍然生效 */
  }
  if (servicePromise) {
    void servicePromise.then((svc) => svc.destroy()).catch(() => {})
    servicePromise = null
  }
}

/** 模型源：官方仓库托管在 HuggingFace（国内不通），hf-mirror 为首选镜像 */
const MODEL_BASES = [
  'https://hf-mirror.com/snowfluke/ppu-paddle-ocr-models/resolve/main',
  'https://huggingface.co/snowfluke/ppu-paddle-ocr-models/resolve/main',
]

const MODEL_FILES = {
  detection: '/detection/PP-OCRv5_mobile_det_infer.onnx',
  recognition: '/recognition/PP-OCRv5_mobile_rec_infer.onnx',
  charactersDictionary: '/recognition/ppocrv5_dict.txt',
} as const

const MODEL_TOTAL_MB = 22

/** 回归评测钩子：评测脚本可在首次加载前注入自建模型源（如 v6 对比测试），不影响正常用户 */
interface ModelOverride {
  bases: string[]
  files: { detection: string; recognition: string; charactersDictionary: string }
}
function modelOverride(): ModelOverride | undefined {
  const w = (window as unknown as { __PADDLE_MODEL_OVERRIDE?: ModelOverride }).__PADDLE_MODEL_OVERRIDE
  if (w) return w
  // 页面加载即预热，注入可能晚于预热：同时支持 localStorage 标记（reload 后仍生效，仅本机评测用）
  try {
    const tag = localStorage.getItem('paddle-eval-models')
    if (tag === 'v6' || tag === 'v6m') {
      const dir = tag === 'v6' ? '/models-v6' : '/models-v6m'
      return {
        bases: [''],
        files: { detection: `${dir}/det.onnx`, recognition: `${dir}/rec.onnx`, charactersDictionary: '/models-v6/dict.txt' },
      }
    }
  } catch {
    /* ignore */
  }
  return undefined
}

/** 带进度与超时的模型下载；完整下载后写入持久缓存，第二次打开无需重新联网 */
async function fetchModel(url: string, onBytes: (n: number) => void, timeoutMs = 180_000): Promise<ArrayBuffer> {
  const persistent = !modelOverride() && url.startsWith('https://') && 'caches' in window
  if (persistent) {
    try {
      const cached = await (await caches.open('crew-ocr-v5')).match(url)
      if (cached) {
        statusHook?.('正在从本机缓存加载识别模型…')
        return await cached.arrayBuffer()
      }
    } catch {
      /* Cache Storage 不可用时退回普通下载 */
    }
  }
  // AbortSignal.timeout 需要较新的浏览器；AbortController 可覆盖旧版 Edge / Firefox。
  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, { signal: controller.signal, referrerPolicy: 'no-referrer' })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    if (!res.body) return res.arrayBuffer()
    const reader = res.body.getReader()
    const chunks: Uint8Array[] = []
    let got = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
      got += value.length
      onBytes(value.length)
    }
    const out = new Uint8Array(got)
    let o = 0
    for (const c of chunks) {
      out.set(c, o)
      o += c.length
    }
    if (persistent) {
      try {
        await (await caches.open('crew-ocr-v5')).put(url, new Response(out.slice().buffer))
      } catch {
        /* 存储配额不足不影响本次识别 */
      }
    }
    return out.buffer
  } finally {
    window.clearTimeout(timeout)
  }
}

async function loadModelBuffers(): Promise<{ detection: ArrayBuffer; recognition: ArrayBuffer; charactersDictionary: ArrayBuffer }> {
  const override = modelOverride()
  const bases = override?.bases ?? MODEL_BASES
  const files = override?.files ?? MODEL_FILES
  let lastErr: unknown
  for (const base of bases) {
    let got = 0
    let lastReport = 0
    const onBytes = (n: number) => {
      got += n
      if (got - lastReport > 1024 * 1024) {
        lastReport = got
        statusHook?.(`正在下载识别模型：${(got / 1048576).toFixed(1)} / 约 ${MODEL_TOTAL_MB} MB（仅首次，之后走浏览器缓存）…`)
      }
    }
    try {
      statusHook?.(`正在下载识别模型（共约 ${MODEL_TOTAL_MB} MB，仅首次）…`)
      const [detection, recognition, charactersDictionary] = await Promise.all([
        fetchModel(base + files.detection, onBytes),
        fetchModel(base + files.recognition, onBytes),
        fetchModel(base + files.charactersDictionary, onBytes),
      ])
      return { detection, recognition, charactersDictionary }
    } catch (e) {
      lastErr = e
      statusHook?.('模型源连接失败，正在切换镜像重试…')
    }
  }
  throw lastErr
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(message)), ms)
    promise.then(
      (value) => { window.clearTimeout(timer); resolve(value) },
      (error) => { window.clearTimeout(timer); reject(error) },
    )
  })
}

async function createService(): Promise<PaddleService> {
  const mod = await withTimeout(import('ppu-paddle-ocr/web'), 60_000, '识别引擎加载超时，请刷新页面后重试')
  const model = await loadModelBuffers()
  const lowMemory = isLowMemoryMode()
  statusHook?.(lowMemory ? '低内存模式：正在初始化 WASM 推理引擎…' : '模型下载完成，正在初始化推理引擎（首次约需 1~2 分钟）…')
  const svc = new mod.PaddleOcrService({
    model,
    session: lowMemory
      ? { executionProviders: ['wasm'], enableCpuMemArena: false, enableMemPattern: false, executionMode: 'sequential', intraOpNumThreads: 1, interOpNumThreads: 1 }
      : undefined,
    // 每批 2 行即可控制峰值内存；逐行识别会增加约三分之一推理开销。
    // 保留 10ms 让出主线程，避免 WASM 推理期间页面无法绘制进度。
    recognition: lowMemory ? { charactersDictionary: [], recBatchSize: 2, mainThreadYieldMs: 10 } : undefined,
  })
  try {
    await withTimeout(svc.initialize(), 180_000, '模型初始化超时，请关闭其他占用内存的页面后刷新重试')
    return svc as unknown as PaddleService
  } catch (e) {
    void svc.destroy().catch(() => {})
    throw e
  }
}

function ensureService(): Promise<PaddleService> {
  servicePromise ??= createService().catch((e) => {
    servicePromise = null // 失败允许下次重试
    throw e
  })
  return servicePromise
}

/** 所有推理调用经同一队列串行执行 */
function enqueue<T>(fn: (svc: PaddleService) => Promise<T>): Promise<T> {
  const run = queue.then(async () => fn(await ensureService()))
  queue = run.catch(() => {})
  return run
}

/** 空闲时预加载模型（App 挂载后调用）。
 *  注意：不要用任何「预热小图」——实测 SDK 首次推理后内部状态会影响后续识别质量 */
export function prewarmPaddle() {
  try {
    ensureService()
  } catch {
    /* 预热失败无碍，上传时会带重试再加载 */
  }
}

/** 识别一页（串行排队，避免并发使用 onnx 会话） */
export function paddleRecognize(canvas: HTMLCanvasElement, onStatus?: (msg: string) => void): Promise<PaddleResult> {
  statusHook = statusHook ?? onStatus
  const queuedAt = performance.now()
  const alreadyLoaded = servicePromise !== null
  return enqueue(async (svc) => {
    const startedAt = performance.now()
    const initMs = alreadyLoaded ? 0 : startedAt - queuedAt
    const inferenceStartedAt = performance.now()
    let res: unknown
    try {
      res = await withTimeout(svc.recognize(canvas), 120_000, '单页识别超过 2 分钟，已停止本次任务；请刷新后减少文件页数重试')
    } catch (e) {
      servicePromise = null
      void svc.destroy().catch(() => {})
      throw e
    }
    const grouped = res as {
      text: string
      confidence: number
      lines: { text: string; confidence: number; box?: { x: number; y: number; width: number; height: number } }[][]
    }
    return {
      text: grouped.text,
      confidence: grouped.confidence,
      lines: grouped.lines.flat().map((l) => ({ text: l.text, confidence: l.confidence, box: l.box })),
      timing: { queueMs: startedAt - queuedAt - initMs, initMs, inferenceMs: performance.now() - inferenceStartedAt },
    }
  })
}
