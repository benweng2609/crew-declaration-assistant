# 船员名单申报助手

提高船员名单申报准确率与效率的纯前端工具：证件 OCR 识别 → 按各口岸单一窗口模板生成申报清单 → 识别清单与单窗清单逐字段比对 → 模板维护。

**🔒 隐私优先：全部识别与数据处理均在本地浏览器完成，证件图片与名单不上传任何服务器，可断网使用（首次 OCR 需联网下载识别语言包）。**

## 功能模块

1. **证件识别** — 批量上传海员证 / 护照 / 适任证书等图片（JPG/PNG）或 PDF；Tesseract.js 中英文识别，含机读区（MRZ，TD3）的证件按 ICAO 9303 校验位解码；结果可逐单元格修正，导出识别清单 Excel。
2. **批量按人合并** — 十几名船员的多份证件可一次性混合拖入，同一个人的海员证、护照、证书自动合并为一行（海员证优先作为主证件，其余证件补全职务、出生地等字段）。
3. **生成申报表** — 选择口岸模板（内置 14 个常见口岸参考模板 + 自定义模板），名单数据自动映射列并导出单窗导入 Excel；名单也可直接从 Excel 导入。
3. **有效期预警** — 根据当前日期自动判断证件状态：已过期红色标记、90 天内到期黄色「临期」提醒，生成申报表时同步告警，导出 Excel 中对应单元格标色。
4. **清单比对** — 识别清单 × 单窗导入清单，按证件号码自动匹配（无证件号按姓名兜底），逐字段比对差异，导出比对报告 Excel（汇总 / 字段差异 / 单边名单）。
5. **模板管理** — 下载模板样表核对；上传单窗官方模板 Excel，自动识别表头并映射字段，保存为自定义模板。

## 在线使用

部署到 GitHub Pages 后，直接访问 `https://<你的用户名>.github.io/<仓库名>/` 即可使用，无需安装。

## 本地运行

```bash
npm install
npm run dev      # 开发（默认 http://localhost:3000）
npm run build    # 构建到 dist/
npm run preview  # 预览构建产物
```

要求 Node.js ≥ 18。首次使用 OCR 需联网下载识别引擎语言包（约 40MB），之后走浏览器缓存。

## 浏览器兼容性

| 浏览器 | 支持情况 |
|---|---|
| Chrome / Edge（119+，2023 年底后版本） | ✅ 推荐，识别速度与稳定性最佳 |
| Firefox 121+ / Safari 17.4+ | ⚠️ 可用，识别速度较慢 |
| 旧版 Edge（非 Chromium）、IE | ❌ 不支持 |

工具内置兼容性检测：缺少关键能力时显示红色横幅，非推荐浏览器显示黄色提示。旧版浏览器已内置 `Promise.withResolvers` polyfill，PDF 识别可向下兼容。

## 部署到 GitHub Pages

本仓库已内置 GitHub Actions 工作流（`.github/workflows/deploy.yml`），以本目录为仓库根目录 push 到 GitHub 后：

1. 仓库 **Settings → Pages → Build and deployment → Source** 选择 **GitHub Actions**。
2. push 到 `main` 分支（或在 Actions 页手动触发），工作流自动构建并发布。
3. 完成后访问 `https://<你的用户名>.github.io/<仓库名>/`。

构建使用相对路径（`base: './'`），部署到任意子路径均可正常工作；同样的 `dist/` 产物也可直接放到 Vercel / Netlify / 任意静态服务器。

## 技术栈

- React 19 + TypeScript + Vite 7 + Tailwind CSS 3 + shadcn/ui
- [Tesseract.js](https://github.com/naptha/tesseract.js)（chi_sim + eng，MRZ 区域 eng 白名单二次识别）
- [SheetJS (xlsx)](https://sheetjs.com/) Excel 读写
- [pdfjs-dist](https://mozilla.github.io/pdf.js/) PDF 渲染为图像后识别
- 名单与自定义模板持久化在浏览器 localStorage

## 免责声明

- 本工具为申报辅助工具，OCR 识别结果可能存在误差，**生成申报表前请务必人工核对**全部字段（特别是姓名、证件号码、有效期）。
- 各口岸模板格式以[中国国际贸易单一窗口](https://www.chinaport.gov.cn/)及各口岸单一窗口官方网站公布的最新版本为准。内置模板为公开格式整理，如对格式有疑问，请以单一窗口官网下载的模板为准，并可通过「模板管理」上传官方模板覆盖。
- 本工具与任何政府机构、单一窗口运营方无关。

## 贡献

欢迎提交 Issue 和 Pull Request：新增口岸模板、改进 OCR 识别规则、修复问题等。

## License

[MIT](LICENSE)
