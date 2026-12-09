// pdf.js 在主线程和 Worker 中都会使用 Promise.withResolvers。
// 两边分别导入此模块，避免旧浏览器在导入 PDF 模块时直接报错。
const PromiseEx = Promise as unknown as {
  withResolvers?: <T>() => { promise: Promise<T>; resolve: (v: T | PromiseLike<T>) => void; reject: (e?: unknown) => void }
}

if (typeof PromiseEx.withResolvers !== 'function') {
  PromiseEx.withResolvers = function withResolvers<T>() {
    let resolve!: (v: T | PromiseLike<T>) => void
    let reject!: (e?: unknown) => void
    const promise = new Promise<T>((res, rej) => {
      resolve = res
      reject = rej
    })
    return { promise, resolve, reject }
  }
}
