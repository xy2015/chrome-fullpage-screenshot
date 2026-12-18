# 网页截屏 · 长截屏 Chrome 扩展

一款轻量的 Chrome 扩展，支持**可视区域截图**与**整页长截图**（滚动拼接），并提供下载 PNG 和复制到剪贴板两种获取方式。

## 功能

- **截取可视区域**：一键抓取当前页面可见区域（已隐藏滚动条，截图更干净）。
- **截取整页（长截图）**：自动滚动页面并逐帧拼接，生成一张完整的长图。
- **超宽页支持**：当页面存在横向滚动时，自动按列横向截取并拼接（参考 GoFullPage 网格方案）。
- **超大页自动拆分**：页面超过浏览器单张画布上限时，自动拆成多张 PNG，避免拼接失败。
- **下载 PNG**：保存到本地（弹出保存对话框），多张时支持「下载全部」。
- **复制到剪贴板**：直接粘贴到聊天软件、文档等任何位置。
- **预览截图**：弹窗内可滚动预览长图；「预览原图」一键在新标签页打开完整大图。超大页拆分为多张时，支持上一张/下一张切换逐张预览。
- 整页截图时，**顶部导航栏、悬浮菜单等 `fixed/sticky` 元素只在长图「第一屏（页面顶部）」出现一次**；正文区域绝不会被重复导航遮挡。实现方式（复刻 GoFullPage）：先抓一帧含悬浮元素的顶部画面作为基准，再隐藏悬浮元素逐格滚动截拼，最后把顶部帧画到最上方一次（详见下方「长截屏细节」）。可视区域模式始终原样保留这些元素（符合预期）。

## 安装

项目已构建好，扩展可直接加载 `dist/` 目录（已解压扩展）。

1. 打开 Chrome / Edge / Brave，访问 `chrome://extensions`（Edge 为 `edge://extensions`）。
2. 打开右上角 **"开发者模式"** 开关。
3. 点击左上角 **"加载已解压的扩展程序"**。
4. 选择本项目的 **`dist/`** 文件夹（`dist/manifest.json` 所在目录）。
5. 工具栏出现"网页截屏"图标后，点击即可使用。

> 💡 修改源码后，回到 `chrome://extensions` 点击扩展卡片上的 **"重新加载"** 按钮即可应用最新版本。

## 打包为 CRX 安装包

除了加载已解压的 `dist/`，你也可以打包成单个 `.crx` 文件方便分发。

本项目提供了一个**纯 Node、零依赖**的打包脚本（`scripts/build-crx.mjs`），无需 Chrome 或 openssl 即可生成标准 CRX3 安装包；其产物结构已与 Chrome 自带 `--pack-extension` 逐字节对齐并通过签名自检。

```bash
npm run build:crx    # 仅打包（需先有 dist/）
npm run pack         # 先 vite build 再打包，一步到位
```

打包完成后在项目根目录得到 **`dist.crx`**。脚本会在首次运行时自动生成私钥 `key.pem`（2048-bit RSA，PKCS#8）。

### 安装 CRX

1. 打开 `chrome://extensions`，开启 **"开发者模式"**。
2. 将 `dist.crx` **拖拽**到扩展管理页面，按提示确认安装。
   - 或在开发者模式下点击 **"加载已解压的扩展程序"** 选择 `dist/`（二者选其一即可）。
3. 注意：从本地 CRX 安装的扩展在 Chrome 中可能被标记为"已停用/未由 Chrome 网上应用店验证"，在开发者模式下可正常启用使用；正式发布请走 Chrome Web Store。

### 关于 `key.pem` 与扩展 ID（重要）

- `key.pem` 决定扩展的**唯一 ID**。务必妥善保存，切勿提交到公开仓库（已在 `.gitignore` 中忽略）。
- 使用**同一把 `key.pem`** 打包，扩展 ID 才保持不变；一旦丢失/更换私钥，扩展 ID 会变，已安装用户将无法自动更新。
- 可通过 `chrome://extensions` 卡片上的 `ID:` 字段查看当前扩展 ID（本仓库默认打包出的 ID 见每次 `npm run build:crx` 的输出）。

> 该 `key.pem` 为 PKCS#8 格式，也兼容 Chrome 自带的命令行打包：
> `chrome --pack-extension=dist --pack-extension-key=key.pem`

## 使用方法

1. 打开任意网页，**聚焦到你要截图的标签页**。
2. 点击工具栏的「网页截屏」图标，弹出 PopUp。
3. 选择 **"截取可视区域"** 或 **"截取整页（长截图）"**。
4. 等待处理完成（长截屏期间请勿切换标签页、保持弹窗打开）。
5. 在预览区下方点击 **"下载 PNG"** 或 **"复制剪贴板"**。

## 技术架构

```
┌─────────────┐   chrome.runtime.sendMessage   ┌──────────────────┐
│  Popup(React)│ ────────────────────────────▶ │ Background SW    │
│  - 按钮      │ ◀──────────────────────────── │ (MV3 service w.) │
│  - 预览/下载 │  {ok, frames, ...} / progress  │  编排截图         │
└──────┬───────┘                                └────┬─────────┬───┘
       │ stitch(canvas)                                │         │
       │                                               │         │
       ▼                                       chrome.scripting   chrome.tabs
┌─────────────┐                               .executeScript    .captureVisibleTab
│  Canvas 拼接 │                               (注入并执行函数)    (抓取可见区)
│  (整页长截图) │                                       │
└─────────────┘                                       ▼
                                              ┌──────────────┐
                                              │  当前活动页面  │
                                              │ (测量/滚动/   │
                                              │  隐藏fixed)   │
                                              └──────────────┘
```

**核心技术要点**

| 模块 | 实现 |
|---|---|
| MV3 框架 | `@crxjs/vite-plugin` + Vite 8 + React 19 |
| 抓取帧 | `chrome.tabs.captureVisibleTab` (PNG) |
| 滚动控制 | `chrome.scripting.executeScript` 注入 `window.scrollTo` |
| 隐藏滚动条 | 注入 `<style>`（`scrollbar-width:none` + `::-webkit-scrollbar{display:none}`），**不改 overflow**，避免触发滚动位置重置或布局回流；截图后移除 |
| 隐藏悬浮元素 | 整页模式：**先抓一帧顶部画面（含悬浮元素、页面自然状态）作基准**，随后**全程隐藏** `position:fixed/sticky`（统一 `visibility:hidden`：不再绘制、不触发回流）。悬浮元素绝不在正文中重复出现。可视区域模式始终保留 |
| 拼接 | popup 内 `<canvas>` 按每帧自身 `naturalWidth/Height` 推导 DPR，按绝对 `(x,y)` 坐标 `drawImage`；**网格纵向带 scrollPad 重叠**（参考 GoFullPage），后一帧覆盖前一帧重叠区 → 长图无缝；**顶部帧最后画到最上方一次**（导航栏只在第一屏）；超限自动拆多张 |
| 下载 | `chrome.downloads.download` (data:URL) |
| 复制 | `navigator.clipboard.write([new ClipboardItem({'image/png': blob})])` |

**长截屏细节**

- 页面尺寸：`documentElement.scrollHeight/Width`（含 `body` 取最大值），并在**隐藏滚动条之后**测量 `clientWidth/Height`，保证与 `captureVisibleTab` 返回宽度一致。
- 滚动网格（参考 GoFullPage）：纵向按 `clientHeight - scrollPad` 步进（scrollPad 默认 200px，且不超过视口一半），相邻切片纵向重叠一段；横向仅在 `scrollWidth > clientWidth` 时按 `clientWidth` 逐列截取（超宽页）。
- **悬浮元素仅出现在第一屏（解决"顶部导航栏/悬浮菜单重复 + 遮挡正文"）**：整页截图时**先抓一帧顶部画面（含悬浮元素、页面处于自然状态）**，随后**全程隐藏** `position:fixed/sticky`（统一 `visibility:hidden`：元素不再绘制、不触发回流），逐格截拼正文。拼接时先画全部内容帧，再把顶部帧**最后画到长图最上方一次**——导航栏/菜单只在第一屏出现，其余屏为纯净正文。截完自动还原。
- 逐帧 DPR 修正：每帧用自身 `naturalWidth/clientWidth`（及高）推导缩放比，对页面缩放 / 高 DPR 更稳健，不再依赖首帧假设。
- 拼接定位：每帧在 `Canvas` 上的坐标 = `(x, y) * scale`；相邻帧纵向重叠区由后绘制的一帧覆盖，抵消 `captureVisibleTab` 的亚像素误差，长图**无缝、无横向接缝**。
- 超大页拆分：总尺寸超过画布安全上限（单维 > 16384 或面积 > 2.68 亿）时，按网格拆成多张 `Canvas` 分别导出。
- 限流保护：`captureVisibleTab` 约 2 次/秒上限，触发后自动 700ms 退避重试。
- 帧间延时 360ms：等待图片懒加载与渲染稳定。

## 权限说明

| 权限 | 用途 |
|---|---|
| `activeTab` | 点击扩展图标时获得当前标签页临时访问权（无需 `<all_urls>`） |
| `scripting` | `chrome.scripting.executeScript` 执行测量/滚动/隐藏逻辑 |
| `downloads` | `chrome.downloads.download` 保存 PNG |

> 注意：扩展**不会**声明 `<all_urls>`，因此安装时不会出现"读取所有网站数据"的警告。仅在用户点击图标后，才对当前标签页生效。

## 已知限制

- **超大页面**：已支持自动拆分为多张，但单张上限约为 16384×16384；超过仍会分片，需手动拼接多张。
- **特殊页面**：`chrome://` 页面、Chrome Web Store 出于安全限制无法截取。
- **iframe 内的公共头部/菜单**：`chrome.tabs.captureVisibleTab` 只能截主框架，放在 `iframe` 子框架里的导航栏、菜单等**无法被截取**（这是 Chrome API 的硬限制，代码层面无法绕过；企业后台、老站点常把公共头部放进 iframe）。若你看到的"公共部分"正是 iframe，需改由该 iframe 自身 URL 打开后再截图，或改用其他整页方案。
- **懒加载图**：通过延时 + 滚动触发，部分页面若懒加载触发时机较晚，仍可能缺失。
- **横向滚动条回收导致的微重排**：隐藏滚动条会让视口略变宽，极少数「断点型」响应式布局可能在截取瞬间发生细微变化。
- **online 视频**：逐帧抓取静态影像不会捕捉视频播放中的瞬时帧（也不在设计目标内）。
- **频率限制**：若连续多次截取整页，Chrome 的 `captureVisibleTab` 限流可能让操作变慢（自动退避）。

## 开发命令

```bash
npm install          # 安装依赖
npm run gen:icons    # 单独生成图标（可选）
npm run build        # 生成图标 + 构建到 dist/
npm run build:crx    # 将 dist/ 打包为 dist.crx（首次自动生成 key.pem）
npm run pack         # build + build:crx 一步到位
npm run dev          # Vite 开发模式（带 HMR，仍需在 chrome://extensions "重新加载"）
npm run typecheck    # tsc 类型检查（CI 推荐）
npm test             # 拼接几何逻辑单元测试（Node 内置 test，需 Node ≥ 22.6）
```

## 后续可扩展方向

- [ ] 区域框选截图（拖拽选择）
- [ ] 截图标注：矩形、马赛克、箭头、文字、序号
- [ ] 滚动元素仅截取（如某个 `<div>` 长截图）
- [ ] 历史记录面板（最近 10 张）
- [ ] 上传到云盘 / 自定义 webhook
- [ ] 快捷键支持（如 `Alt+Shift+S`）
- [ ] 录制 GIF / 视频

## 目录结构

```
.
├── manifest.config.ts        # MV3 清单（crxjs 读取）
├── vite.config.ts            # Vite + React + crxjs 配置
├── tsconfig.json
├── package.json
├── scripts/
│   ├── gen-icons.mjs         # 纯 JS 生成 PNG 图标（无三方依赖）
│   └── build-crx.mjs         # 纯 Node 生成 CRX3 安装包（无三方依赖）
├── src/
│   ├── background/index.ts   # 后台 Service Worker：编排放抓 + 注入脚本
│   ├── popup/
│   │   ├── index.html
│   │   ├── main.tsx
│   │   ├── Popup.tsx         # React UI
│   │   └── popup.css
│   ├── lib/stitch.ts         # Canvas 拼接工具
│   └── assets/icons/         # 生成的图标 PNG
├── key.pem                   # 签名私钥（自动生成，已 gitignore；决定扩展 ID）
├── dist.crx                  # 打包好的 CRX3 安装包
└── dist/                     # 构建产物，加载已解压扩展时选择此目录
```
