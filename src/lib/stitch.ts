export interface Capture {
  x: number
  y: number
  dataUrl: string
}

export interface StitchResult {
  /** 拼接结果：1 张（普通页）或多张（超大页自动拆分） */
  dataUrls: string[]
  width: number
  height: number
  chunks: number
}

// Chrome 画布安全上限（任一维度 / 面积超过则拆成多张）
const MAX_DIM = 16384
const MAX_AREA = 268_000_000 // ≈ 16384^2，保守值

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('截图帧加载失败'))
    img.src = src
  })
}

/**
 * 将多张（可能含横向多列）可视区域截图按滚动坐标拼接成长截图。
 *
 * 复刻 GoFullPage 的核心思路：
 *  - 逐帧用自身 naturalWidth/naturalHeight 推导设备像素比例（scale），对缩放 / 高 DPR 更稳健；
 *  - 每帧按 (x, y) 绝对坐标 drawImage；相邻帧带重叠区，绘制顺序自上而下，后一帧覆盖前一帧的
 *    重叠区 → 抵消 captureVisibleTab 的亚像素误差，长图无缝、无横向接缝；
 *  - 超大页（超过画布上限）按 MAX_DIM 网格拆成多张 Canvas，绕开 Chrome 单图限制（约 16384px）。
 *
 * 悬浮元素（导航栏 / 菜单）：后台在「内容帧」中全程隐藏（绝不在正文中重复或遮挡），
 * 另抓一帧顶部「headerTile」（悬浮元素可见）在拼接阶段**最后画到最上方一次**，
 * 从而做到「导航栏只出现在第一屏、其余屏为纯净正文」。
 */
export async function stitchCaptures(
  captures: Capture[],
  scrollHeight: number,
  scrollWidth: number,
  clientHeight: number,
  clientWidth: number,
  headerTileUrl?: string | null,
): Promise<StitchResult> {
  const imgs = captures && captures.length > 0 ? await Promise.all(captures.map((c) => loadImage(c.dataUrl))) : []
  const headerImg = headerTileUrl ? await loadImage(headerTileUrl) : null
  if (imgs.length === 0 && !headerImg) throw new Error('没有可拼接的截图帧')

  // 以内容帧（或顶部帧）首帧推导 DPR。多帧逐个尺寸一致，用首帧代表即可。
  const ref = imgs[0] || headerImg!
  const scaleX = ref.naturalWidth / clientWidth
  const scaleY = ref.naturalHeight / clientHeight
  const scale = (scaleX + scaleY) / 2

  const totalW = Math.max(ref.naturalWidth, Math.round(scrollWidth * scale))
  const totalH = Math.max(ref.naturalHeight, Math.round(scrollHeight * scale))

  // 预计算每帧在设备像素画布上的几何信息
  const tiles = imgs.map((img, i) => ({
    img,
    xDev: Math.round(captures[i].x * scale),
    yDev: Math.round(captures[i].y * scale),
    wDev: img.naturalWidth,
    hDev: img.naturalHeight,
  }))

  const drawTiles = (ctx: CanvasRenderingContext2D, cx0: number, cy0: number) => {
    for (const t of tiles) {
      const ix = Math.max(t.xDev, cx0)
      const iy = Math.max(t.yDev, cy0)
      const ix2 = Math.min(t.xDev + t.wDev, cx0 + ctx.canvas.width)
      const iy2 = Math.min(t.yDev + t.hDev, cy0 + ctx.canvas.height)
      if (ix2 <= ix || iy2 <= iy) continue
      const sx = ix - t.xDev
      const sy = iy - t.yDev
      // 绘制整帧的可见子区域；与相邻帧重叠的部分由后绘制者覆盖 → 无缝
      ctx.drawImage(t.img, sx, sy, ix2 - ix, iy2 - iy, ix - cx0, iy - cy0, ix2 - ix, iy2 - iy)
    }
  }

  const fits = totalW <= MAX_DIM && totalH <= MAX_DIM && totalW * totalH <= MAX_AREA
  if (fits) {
    const canvas = document.createElement('canvas')
    canvas.width = totalW
    canvas.height = totalH
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('无法创建 2D 画布上下文')
    drawTiles(ctx, 0, 0)
    // 顶部帧（含导航栏）最后画到最上方一次 → 导航栏只在第一屏出现
    if (headerImg) ctx.drawImage(headerImg, 0, 0)
    return { dataUrls: [canvas.toDataURL('image/png')], width: totalW, height: totalH, chunks: 1 }
  }

  // 超大页：按 MAX_DIM 网格拆分
  const dataUrls: string[] = []
  for (let cy0 = 0; cy0 < totalH; cy0 += MAX_DIM) {
    const ch = Math.min(MAX_DIM, totalH - cy0)
    for (let cx0 = 0; cx0 < totalW; cx0 += MAX_DIM) {
      const cw = Math.min(MAX_DIM, totalW - cx0)
      const canvas = document.createElement('canvas')
      canvas.width = cw
      canvas.height = ch
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('无法创建 2D 画布上下文')
      drawTiles(ctx, cx0, cy0)
      // 顶部帧只画在覆盖长图顶部的第一块（cy0===0）上
      if (headerImg && cy0 === 0) ctx.drawImage(headerImg, 0, 0)
      dataUrls.push(canvas.toDataURL('image/png'))
    }
  }
  return { dataUrls, width: totalW, height: totalH, chunks: dataUrls.length }
}
