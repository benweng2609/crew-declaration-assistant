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
}

export interface PaddleResult {
  text: string
  lines: PaddleLine[]
  /** 全页平均置信度 0~1 */
  confidence: number
}

interface PaddleService {
  initialize(): Promise<void>
  recognize(image: HTMLCanvasElement): Promise<unknown>
  destroy(): Promise<void>
}

let servicePromise: Promise<PaddleService> | null = null
let queue: Promise<unknown> = Promise.resolve()
let statusHook: ((msg: string) => void) | undefined

/** 模型源：官方仓库托管在 HuggingFace（国内不通），hf-mirror 为首选镜像 */
const MODEL_BASES = [
  'https://hf-mirror.com/snowfluke/ppu-paddle-ocr-models/resolve/main',
  'https://huggingface.co/snowfluke/ppu-paddle-ocr-models/resolve/main',
]

async function createService(): Promise<PaddleService> {
  const mod = await import('ppu-paddle-ocr/web')
  let lastErr: unknown
  for (const base of MODEL_BASES) {
    try {
      statusHook?.(`正在加载 PaddleOCR 模型（约 22MB，首次需下载，之后走浏览器缓存）…`)
      const svc = new mod.PaddleOcrService({
        model: {
          detection: `${base}/detection/PP-OCRv5_mobile_det_infer.onnx`,
          recognition: `${base}/recognition/PP-OCRv5_mobile_rec_infer.onnx`,
          charactersDictionary: `${base}/recognition/ppocrv5_dict.txt`,
        },
      })
      await svc.initialize()
      return svc as unknown as PaddleService
    } catch (e) {
      lastErr = e
    }
  }
  throw lastErr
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
  return enqueue(async (svc) => {
    const res = await svc.recognize(canvas)
    const grouped = res as {
      text: string
      confidence: number
      lines: { text: string; confidence: number }[][]
    }
    return {
      text: grouped.text,
      confidence: grouped.confidence,
      lines: grouped.lines.flat().map((l) => ({ text: l.text, confidence: l.confidence })),
    }
  })
}
