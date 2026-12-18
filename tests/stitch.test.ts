import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  MAX_DIM,
  computeScale,
  computeTotalSize,
  isHeaderChunk,
  planChunks,
  tileDrawInChunk,
  tileGeometry,
} from '../src/lib/stitch.ts'

test('computeScale: 由参考帧像素与视口 CSS 尺寸推导 DPR', () => {
  assert.equal(computeScale(1600, 1200, 800, 600), 2)
  assert.equal(computeScale(800, 600, 800, 600), 1)
  // 横纵比例不一致时取平均（亚像素误差下更稳健）
  assert.equal(computeScale(1600, 900, 800, 600), 1.75)
})

test('computeTotalSize: 滚动尺寸乘 scale 并四舍五入，且不小于参考帧', () => {
  assert.deepEqual(computeTotalSize(800, 3000, 2, 1600, 1200), { width: 1600, height: 6000 })
  assert.deepEqual(computeTotalSize(801, 1001, 1.5, 1200, 900), { width: 1202, height: 1502 })
  // 页面比视口还小时，整图至少是一帧的大小
  assert.deepEqual(computeTotalSize(400, 300, 1, 800, 600), { width: 800, height: 600 })
})

test('tileGeometry: 滚动坐标按 scale 换算并四舍五入', () => {
  assert.deepEqual(tileGeometry({ x: 0, y: 500 }, 1600, 1200, 2), {
    xDev: 0,
    yDev: 1000,
    wDev: 1600,
    hDev: 1200,
  })
  assert.deepEqual(tileGeometry({ x: 333, y: 777 }, 1000, 750, 1.5), {
    xDev: 500,
    yDev: 1166,
    wDev: 1000,
    hDev: 750,
  })
})

test('planChunks: 上限内整图只有一块', () => {
  assert.deepEqual(planChunks(1600, 6000), [{ x: 0, y: 0, width: 1600, height: 6000 }])
  assert.deepEqual(planChunks(MAX_DIM, 100), [{ x: 0, y: 0, width: MAX_DIM, height: 100 }])
})

test('planChunks: 超高页按 MAX_DIM 纵向拆分，末块为余数', () => {
  assert.deepEqual(planChunks(1000, MAX_DIM + 500), [
    { x: 0, y: 0, width: 1000, height: MAX_DIM },
    { x: 0, y: MAX_DIM, width: 1000, height: 500 },
  ])
})

test('planChunks: 超宽超高页按网格拆分（行优先）', () => {
  assert.deepEqual(planChunks(MAX_DIM + 10, MAX_DIM + 20), [
    { x: 0, y: 0, width: MAX_DIM, height: MAX_DIM },
    { x: MAX_DIM, y: 0, width: 10, height: MAX_DIM },
    { x: 0, y: MAX_DIM, width: MAX_DIM, height: 20 },
    { x: MAX_DIM, y: MAX_DIM, width: 10, height: 20 },
  ])
})

test('tileDrawInChunk: 帧完全在块内时整帧绘制', () => {
  const tile = { xDev: 0, yDev: 1000, wDev: 1600, hDev: 1200 }
  assert.deepEqual(tileDrawInChunk(tile, { x: 0, y: 0, width: 1600, height: 6000 }), {
    sx: 0,
    sy: 0,
    width: 1600,
    height: 1200,
    dx: 0,
    dy: 1000,
  })
})

test('tileDrawInChunk: 帧跨分片边界时只绘制交集，源偏移正确', () => {
  const tile = { xDev: 0, yDev: MAX_DIM - 200, wDev: 1000, hDev: 1200 }
  // 上一块只画帧的前 200px
  assert.deepEqual(tileDrawInChunk(tile, { x: 0, y: 0, width: 1000, height: MAX_DIM }), {
    sx: 0,
    sy: 0,
    width: 1000,
    height: 200,
    dx: 0,
    dy: MAX_DIM - 200,
  })
  // 下一块从帧的第 200px 起画满剩余 1000px
  assert.deepEqual(tileDrawInChunk(tile, { x: 0, y: MAX_DIM, width: 1000, height: 5000 }), {
    sx: 0,
    sy: 200,
    width: 1000,
    height: 1000,
    dx: 0,
    dy: 0,
  })
})

test('tileDrawInChunk: 帧与块不相交（或仅贴边）时返回 null', () => {
  const tile = { xDev: 0, yDev: 0, wDev: 800, hDev: 600 }
  assert.equal(tileDrawInChunk(tile, { x: 0, y: 1000, width: 800, height: 600 }), null)
  assert.equal(tileDrawInChunk(tile, { x: 800, y: 0, width: 800, height: 600 }), null)
})

test('isHeaderChunk: 顶部帧只画在左上角一块（超宽拆分不横向重复）', () => {
  const chunks = planChunks(MAX_DIM + 10, MAX_DIM + 20)
  assert.deepEqual(
    chunks.map(isHeaderChunk),
    [true, false, false, false],
  )
})
