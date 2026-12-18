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
export const MAX_DIM = 16384
export const MAX_AREA = 268_000_000 // ≈ 16384^2，保守值

/** 一帧在设备像素画布上的几何信息 */
export interface TileGeometry {
  xDev: number
  yDev: number
  wDev: number
  hDev: number
}

/** 一块输出画布在整图中的位置与尺寸（设备像素） */
export interface ChunkGeometry {
  x: number
  y: number
  width: number
  height: number
}

/** 一帧在某块画布内实际绘制的源区域与目标位置（设备像素） */
export interface TileDraw {
  sx: number
  sy: number
  width: number
  height: number
  dx: number
  dy: number
}

/** 由参考帧的实际像素尺寸与视口 CSS 尺寸推导设备像素比例（DPR / 页面缩放） */
export function computeScale(
  refNaturalWidth: number,
  refNaturalHeight: number,
  clientWidth: number,
  clientHeight: number,
): number {
  const scaleX = refNaturalWidth / clientWidth
  const scaleY = refNaturalHeight / clientHeight
  return (scaleX + scaleY) / 2
}

/** 整图设备像素尺寸：滚动尺寸 × scale，且不小于参考帧本身 */
export function computeTotalSize(
  scrollWidth: number,
  scrollHeight: number,
  scale: number,
  refNaturalWidth: number,
  refNaturalHeight: number,
): { width: number; height: number } {
  return {
    width: Math.max(refNaturalWidth, Math.round(scrollWidth * scale)),
    height: Math.max(refNaturalHeight, Math.round(scrollHeight * scale)),
  }
}

/** 一帧按滚动坐标 (x, y) 换算到设备像素画布上的位置 */
export function tileGeometry(
  capture: Pick<Capture, 'x' | 'y'>,
  naturalWidth: number,
  naturalHeight: number,
  scale: number,
): TileGeometry {
  return {
    xDev: Math.round(capture.x * scale),
    yDev: Math.round(capture.y * scale),
    wDev: naturalWidth,
    hDev: naturalHeight,
  }
}

/**
 * 规划输出画布分片：整图在画布上限内时只有一块；
 * 超限时按 MAX_DIM 网格拆分（行优先：先横向一排，再下一排）。
 */
export function planChunks(totalWidth: number, totalHeight: number): ChunkGeometry[] {
  const fits = totalWidth <= MAX_DIM && totalHeight <= MAX_DIM && totalWidth * totalHeight <= MAX_AREA
  if (fits) return [{ x: 0, y: 0, width: totalWidth, height: totalHeight }]
  const chunks: ChunkGeometry[] = []
  for (let y = 0; y < totalHeight; y += MAX_DIM) {
    const height = Math.min(MAX_DIM, totalHeight - y)
    for (let x = 0; x < totalWidth; x += MAX_DIM) {
      const width = Math.min(MAX_DIM, totalWidth - x)
      chunks.push({ x, y, width, height })
    }
  }
  return chunks
}

/**
 * 计算一帧与某块画布的交集绘制参数；不相交返回 null。
 * 与相邻帧重叠的部分由后绘制者覆盖 → 无缝。
 */
export function tileDrawInChunk(tile: TileGeometry, chunk: ChunkGeometry): TileDraw | null {
  const ix = Math.max(tile.xDev, chunk.x)
  const iy = Math.max(tile.yDev, chunk.y)
  const ix2 = Math.min(tile.xDev + tile.wDev, chunk.x + chunk.width)
  const iy2 = Math.min(tile.yDev + tile.hDev, chunk.y + chunk.height)
  if (ix2 <= ix || iy2 <= iy) return null
  return {
    sx: ix - tile.xDev,
    sy: iy - tile.yDev,
    width: ix2 - ix,
    height: iy2 - iy,
    dx: ix - chunk.x,
    dy: iy - chunk.y,
  }
}

/** 顶部帧（含导航栏）只画在整图左上角那一块，避免超宽拆分时横向重复 */
export function isHeaderChunk(chunk: ChunkGeometry): boolean {
  return chunk.x === 0 && chunk.y === 0
}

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
  const scale = computeScale(ref.naturalWidth, ref.naturalHeight, clientWidth, clientHeight)
  const { width: totalW, height: totalH } = computeTotalSize(
    scrollWidth,
    scrollHeight,
    scale,
    ref.naturalWidth,
    ref.naturalHeight,
  )

  // 预计算每帧在设备像素画布上的几何信息
  const tiles = imgs.map((img, i) => ({
    img,
    geometry: tileGeometry(captures[i], img.naturalWidth, img.naturalHeight, scale),
  }))

  const dataUrls: string[] = []
  for (const chunk of planChunks(totalW, totalH)) {
    const canvas = document.createElement('canvas')
    canvas.width = chunk.width
    canvas.height = chunk.height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('无法创建 2D 画布上下文')
    for (const t of tiles) {
      const draw = tileDrawInChunk(t.geometry, chunk)
      if (!draw) continue
      // 绘制整帧的可见子区域；与相邻帧重叠的部分由后绘制者覆盖 → 无缝
      ctx.drawImage(t.img, draw.sx, draw.sy, draw.width, draw.height, draw.dx, draw.dy, draw.width, draw.height)
    }
    // 顶部帧（含导航栏）最后画到整图左上角一次 → 导航栏只在第一屏出现
    if (headerImg && isHeaderChunk(chunk)) ctx.drawImage(headerImg, 0, 0)
    dataUrls.push(canvas.toDataURL('image/png'))
  }
  return { dataUrls, width: totalW, height: totalH, chunks: dataUrls.length }
}
