/// <reference types="chrome" />

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

interface PrepareResult {
  scrollHeight: number
  scrollWidth: number
  clientHeight: number
  clientWidth: number
  dpr: number
  origX: number
  origY: number
}

async function getActiveTab(): Promise<chrome.tabs.Tab> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
  if (!tab) throw new Error('找不到当前活动标签页')
  return tab
}

/**
 * 测量页面尺寸并隐藏滚动条。
 * - 注入样式而非改 overflow，避免触发滚动位置重置或布局回流。
 * - 不在此隐藏 fixed/sticky：整页截图时由 captureFullPage 控制（仅非首屏隐藏）。
 * 注意：clientWidth/clientHeight 在隐藏滚动条「之后」测量，保证与 captureVisibleTab 返回宽度一致。
 */
async function prepare(tabId: number): Promise<PrepareResult> {
  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      const de = document.documentElement
      const body = document.body
      const origX = window.scrollX
      const origY = window.scrollY

      // 隐藏滚动条（不影响 overflow / 滚动位置）
      const style = document.createElement('style')
      style.setAttribute('data-ss-noscroll', '1')
      style.textContent =
        'html,body{scrollbar-width:none!important}' +
        'html::-webkit-scrollbar,body::-webkit-scrollbar{display:none!important;width:0!important;height:0!important}'
      document.head.appendChild(style)

      const scrollHeight = Math.max(de.scrollHeight, body ? body.scrollHeight : 0)
      const scrollWidth = Math.max(de.scrollWidth, body ? body.scrollWidth : 0, de.clientWidth)
      const clientHeight = de.clientHeight
      const clientWidth = de.clientWidth
      const dpr = window.devicePixelRatio || 1

      return { scrollHeight, scrollWidth, clientHeight, clientWidth, dpr, origX, origY }
    },
  })
  return res.result as PrepareResult
}

/**
 * 让所有 fixed 元素「从 DOM 中移除」+ sticky 元素「取消吸附」。
 *
 * 核心原理（参考 GoFullPage / StackOverflow 验证）：
 *   1) 对 <html>/<body> 施加 `transform: translateZ(0)` + `filter: blur(0)`，
 *      它们就成了所有 position:fixed 后代元素的 containing block（不再是 viewport）。
 *      → 滚动时，fixed 元素跟着 body 一起移出视口。
 *   2) 但底部/侧边 fixed 元素（悬浮通知、悬浮按钮）的 HTML 原始位置通常就在
 *      footer 附近，containing block trick 会让它们滚到 footer 区域再次出现。
 *      → 解决方案：把所有 fixed 元素移出 DOM 到隐藏 trash 容器（视口外），
 *      → scroll 监听器既看不见也操作不到 → 彻底失效。
 *   3) restore 时再 append 回 body（fixed 元素脱离文档流，DOM 位置不影响视觉）。
 *
 * 对 position:sticky 元素，临时改为 position:static —— sticky 行为本质依赖
 * position 类型，static 后自然不再吸附，按正常文档流出现在原位置一次。
 */
async function neutralizeFixed(tabId: number): Promise<{ fixed: number; sticky: number }> {
  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      const html = document.documentElement
      const body = document.body

      // ── 1) containing block trick（防御性，确保 fixed 元素不占视口顶部）──
      if (!html.hasAttribute('data-ss-cb-orig')) {
        html.setAttribute('data-ss-cb-orig', html.style.cssText)
      }
      html.style.setProperty('transform', 'translateZ(0)', 'important')
      html.style.setProperty('filter', 'blur(0)', 'important')
      // perspective 备用（部分老内核仅认 perspective）
      html.style.setProperty('perspective', '1px', 'important')

      if (body) {
        if (!body.hasAttribute('data-ss-cb-orig')) {
          body.setAttribute('data-ss-cb-orig', body.style.cssText)
        }
        body.style.setProperty('transform', 'translateZ(0)', 'important')
        body.style.setProperty('filter', 'blur(0)', 'important')
        body.style.setProperty('perspective', '1px', 'important')
      }

      // ── 2) 把所有 fixed 元素移出 DOM 到 trash 容器 ─────────────
      // trash 在视口外（-99999px），scroll 监听器既看不见也操作不了 → 彻底失效
      let trash = document.querySelector('[data-ss-fixed-trash]') as HTMLDivElement | null
      if (!trash) {
        trash = document.createElement('div')
        trash.setAttribute('data-ss-fixed-trash', '1')
        trash.style.cssText =
          'position:absolute!important;left:-99999px!important;top:-99999px!important;' +
          'width:1px!important;height:1px!important;overflow:hidden!important;' +
          'pointer-events:none!important;visibility:hidden!important'
        ;(body || html).appendChild(trash)
      }

      const liveRoot = body || html
      const all = Array.from(liveRoot.getElementsByTagName('*'))
      let fixedCount = 0
      for (const el of all) {
        // 跳过 trash 自身及其内部（防止迭代中受 trash 干扰）
        if (el === trash || (trash && trash.contains(el))) continue
        if (!el.parentElement) continue // 已 detached
        const cs = getComputedStyle(el)
        if (cs.position === 'fixed') {
          trash.appendChild(el) // 移出 DOM 到 trash（视口外）
          fixedCount++
        }
      }

      // ── 3) sticky 元素 → static（取消吸附） ─────────────────
      let sticky = 0
      // 重新查询（已 detached 的元素已不在 liveRoot 返回中）
      const liveAll = Array.from(liveRoot.getElementsByTagName('*'))
      for (const el of liveAll) {
        if (el === trash || (trash && trash.contains(el))) continue
        const cs = getComputedStyle(el)
        if (cs.position === 'sticky') {
          if (el.hasAttribute('data-ss-sticky-orig')) continue
          el.setAttribute(
            'data-ss-sticky-orig',
            `${cs.position}|${cs.top}|${cs.bottom}|${cs.left}|${cs.right}|${cs.zIndex}`,
          )
          const style = (el as HTMLElement).style
          style.setProperty('position', 'static', 'important')
          style.setProperty('top', 'auto', 'important')
          style.setProperty('bottom', 'auto', 'important')
          style.setProperty('left', 'auto', 'important')
          style.setProperty('right', 'auto', 'important')
          style.setProperty('z-index', 'auto', 'important')
          sticky++
        }
      }

      return { fixed: fixedCount, sticky }
    },
  })
  return (res.result as { fixed: number; sticky: number }) || { fixed: 0, sticky: 0 }
}

async function scrollToPos(tabId: number, x: number, y: number): Promise<void> {
  await chrome.scripting.executeScript({
    target: { tabId },
    func: (xx: number, yy: number) => window.scrollTo(xx, yy),
    args: [x, y],
  })
}

async function restore(tabId: number, origX: number, origY: number): Promise<void> {
  await chrome.scripting.executeScript({
    target: { tabId },
    func: (ox: number, oy: number) => {
      // ── 还原 html/body 的 containing-block 改动 ────────────
      const html = document.documentElement
      const body = document.body
      if (html.hasAttribute('data-ss-cb-orig')) {
        html.style.cssText = html.getAttribute('data-ss-cb-orig') || ''
        html.removeAttribute('data-ss-cb-orig')
      }
      if (body && body.hasAttribute('data-ss-cb-orig')) {
        body.style.cssText = body.getAttribute('data-ss-cb-orig') || ''
        body.removeAttribute('data-ss-cb-orig')
      }

      // ── 把 trash 里的 fixed 元素 append 回 body ─────────────
      // fixed 元素脱离文档流，DOM 位置不影响视觉表现，简单 append 即可
      const trash = document.querySelector('[data-ss-fixed-trash]') as HTMLDivElement | null
      if (trash) {
        while (trash.firstChild) {
          (body || html).appendChild(trash.firstChild)
        }
        trash.remove()
      }

      // ── 还原所有被改 static 的 sticky 元素 ─────────────────
      document.querySelectorAll('[data-ss-sticky-orig]').forEach((node) => {
        const el = node as HTMLElement
        const orig = el.getAttribute('data-ss-sticky-orig') || ''
        const [position, top, bottom, left, right, zIndex] = orig.split('|')
        el.style.setProperty('position', position, 'important')
        el.style.setProperty('top', top, 'important')
        el.style.setProperty('bottom', bottom, 'important')
        el.style.setProperty('left', left, 'important')
        el.style.setProperty('right', right, 'important')
        el.style.setProperty('z-index', zIndex, 'important')
        el.removeAttribute('data-ss-sticky-orig')
      })

      // ── 还原滚动条隐藏 ────────────────────────────────────
      const s = document.querySelector('style[data-ss-noscroll="1"]')
      if (s) s.remove()

      // ── 滚回原位 ──────────────────────────────────────────
      window.scrollTo(ox, oy)
    },
    args: [origX, origY],
  })
}

/** captureVisibleTab 有频率限制（约 2 次/秒），超限会抛错，这里自动退避重试。 */
async function safeCapture(windowId: number): Promise<string> {
  let lastErr: unknown
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      return await chrome.tabs.captureVisibleTab(windowId, { format: 'png' })
    } catch (e: unknown) {
      lastErr = e
      const msg = String(e)
      if (msg.includes('MAX_CAPTURE_VISIBLE_TAB') || msg.includes('rate') || msg.includes('busy')) {
        await delay(700)
        continue
      }
      throw e
    }
  }
  throw new Error('截图失败（触发频率限制）：' + String(lastErr))
}

interface Grid {
  stepsX: number[]
  stepsY: number[]
}

/**
 * 计算滚动网格（参考 GoFullPage）：
 *  - 纵向按 clientHeight 步进；
 *  - 横向仅在 scrollWidth > clientWidth 时按 clientWidth 步进（支持超宽页）。
 */
function computeGrid(
  scrollHeight: number,
  scrollWidth: number,
  clientHeight: number,
  clientWidth: number,
): Grid {
  const stepsX: number[] = []
  if (scrollWidth > clientWidth) {
    for (let x = 0; x + clientWidth < scrollWidth; x += clientWidth) stepsX.push(x)
    stepsX.push(scrollWidth - clientWidth)
  } else {
    stepsX.push(0)
  }

  // 纵向带重叠（参考 GoFullPage 的 scrollPad）：相邻切片重叠一段，
  // 拼接时后一帧覆盖前一帧的重叠区 → 抵消 captureVisibleTab 的亚像素误差，长图无缝。
  const maxScrollY = Math.max(0, scrollHeight - clientHeight)
  const stepsY: number[] = []
  if (maxScrollY === 0) {
    stepsY.push(0)
  } else {
    const scrollPad = Math.min(200, Math.floor(clientHeight / 2))
    const step = clientHeight - scrollPad
    for (let y = 0; y < maxScrollY; y += step) stepsY.push(y)
    if (stepsY[stepsY.length - 1] !== maxScrollY) stepsY.push(maxScrollY)
  }
  return { stepsX, stepsY }
}

interface Frame {
  x: number
  y: number
  dataUrl: string
}

interface FullPageResult {
  frames: Frame[]
  headerTile: string | null
  scrollHeight: number
  scrollWidth: number
  clientHeight: number
  clientWidth: number
}

/**
 * 整页截图（复刻 GoFullPage 效果：滚动网格 + 绝对坐标拼接 + 悬浮元素仅第一屏出现）：
 *  1) 先抓顶部一帧 headerTile（页面自然状态、悬浮元素可见）—— 作为长图最上方的基准；
 *  2) neutralizeFixed()：把 html/body 设为 fixed 后代的 containing block，
 *     把所有 sticky 改 static —— 滚动后所有 fixed/sticky 自然滚出视口，
 *     captureVisibleTab 抓不到，scroll 监听器也改不了（CSS 底层机制）；
 *     网格纵向带 scrollPad 重叠（参考 GoFullPage），拼接时后一帧覆盖前一帧的重叠区 → 无缝、无错位；
 *  3) 拼接时先画全部内容帧，再把 headerTile 画在最上方一次 → 导航栏/菜单只在第一屏出现。
 */
async function captureFullPage(tabId: number, windowId: number): Promise<FullPageResult> {
  const info = await prepare(tabId)
  await scrollToPos(tabId, 0, 0)
  await delay(150) // 滚动到顶部，确保第一屏处于初始视角

  const { stepsX, stepsY } = computeGrid(
    info.scrollHeight,
    info.scrollWidth,
    info.clientHeight,
    info.clientWidth,
  )

  // 1) 顶部基准帧（悬浮元素可见，页面自然状态）—— 提供长图最上方的头部
  const headerTile = await safeCapture(windowId)

  // 2) 中和 fixed/sticky：移出 fixed 元素到 trash 容器 + 改 sticky 为 static
  const { fixed, sticky } = await neutralizeFixed(tabId)
  console.log(`[LongScreenshot] 移出 ${fixed} 个 fixed 元素 + 改 static ${sticky} 个 sticky 元素`)
  await delay(300) // 等 transform/filter 应用到布局
  const frames: Frame[] = []
  const total = stepsX.length * stepsY.length
  let idx = 0
  for (const y of stepsY) {
    for (const x of stepsX) {
      chrome.runtime.sendMessage({ type: 'captureProgress', current: ++idx, total }).catch(() => {})
      await scrollToPos(tabId, x, y)
      await delay(360) // 等渲染 + 懒加载图片
      const dataUrl = await safeCapture(windowId)
      if (x === 0 && y === 0) continue // 顶部由 headerTile 提供（含悬浮元素）
      frames.push({ x, y, dataUrl })
    }
  }

  await restore(tabId, info.origX, info.origY)
  return {
    frames,
    headerTile,
    scrollHeight: info.scrollHeight,
    scrollWidth: info.scrollWidth,
    clientHeight: info.clientHeight,
    clientWidth: info.clientWidth,
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && (msg.type === 'captureVisible' || msg.type === 'captureFullPage')) {
    ;(async () => {
      try {
        const tab = await getActiveTab()
        if (msg.type === 'captureVisible') {
          const info = await prepare(tab.id as number) // 仅隐藏滚动条，保留 fixed（头部正常入图）
          await delay(150) // 等布局稳定（滚动条宽度回收）
          const dataUrl = await safeCapture(tab.windowId as number)
          await restore(tab.id as number, info.origX, info.origY)
          sendResponse({ ok: true, dataUrl })
        } else {
          const r = await captureFullPage(tab.id as number, tab.windowId as number)
          sendResponse({ ok: true, frames: r.frames, headerTile: r.headerTile, scrollHeight: r.scrollHeight, scrollWidth: r.scrollWidth, clientHeight: r.clientHeight, clientWidth: r.clientWidth })
        }
      } catch (e: unknown) {
        sendResponse({ ok: false, error: String(e instanceof Error ? e.message : e) })
      }
    })()
    return true // 异步响应
  }
  return false
})
