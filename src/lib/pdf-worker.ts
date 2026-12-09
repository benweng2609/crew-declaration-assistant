// 补丁必须先于 pdf.js 执行：Worker 不继承主线程 window 上的补丁。
import './promise-with-resolvers'
import 'pdfjs-dist/legacy/build/pdf.worker.min.mjs'
