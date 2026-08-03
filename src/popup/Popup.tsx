import { useEffect, useState } from 'react'
import { stitchCaptures, type Capture } from '../lib/stitch'

type Status = 'idle' | 'working' | 'done' | 'error'

function stamp(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

export function Popup() {
  const [status, setStatus] = useState<Status>('idle')
  const [progress, setProgress] = useState<{ current: number; total: number } | null>(null)
  const [resultUrls, setResultUrls] = useState<string[] | null>(null)
  const [current, setCurrent] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)

  useEffect(() => {
    const listener = (msg: unknown) => {
      if (msg && typeof msg === 'object' && 'type' in msg && (msg as { type: string }).type === 'captureProgress') {
        const m = msg as unknown as { current: number; total: number }
        setProgress({ current: m.current, total: m.total })
      }
    }
    chrome.runtime.onMessage.addListener(listener)
    return () => chrome.runtime.onMessage.removeListener(listener)
  }, [])

  const flash = (t: string) => {
    setToast(t)
    window.setTimeout(() => setToast(null), 1800)
  }

  const onVisible = async () => {
    setStatus('working')
    setProgress({ current: 1, total: 1 })
    setError(null)
    try {
      const res = await chrome.runtime.sendMessage({ type: 'captureVisible' })
      if (!res?.ok) throw new Error(res?.error || '截图失败')
      setResultUrls([res.dataUrl as string])
      setCurrent(0)
      setStatus('done')
    } catch (e: unknown) {
      setError(String(e instanceof Error ? e.message : e))
      setStatus('error')
    }
  }

  const onFullPage = async () => {
    setStatus('working')
    setProgress({ current: 0, total: 0 })
    setError(null)
    try {
      const res = await chrome.runtime.sendMessage({ type: 'captureFullPage' })
      if (!res?.ok) throw new Error(res?.error || '截图失败')
      const frames = res.frames as Capture[]
      const r = await stitchCaptures(
        frames,
        res.scrollHeight as number,
        res.scrollWidth as number,
        res.clientHeight as number,
        res.clientWidth as number,
        res.headerTile as string | null,
      )
      setResultUrls(r.dataUrls)
      setCurrent(0)
      setStatus('done')
    } catch (e: unknown) {
      setError(String(e instanceof Error ? e.message : e))
      setStatus('error')
    }
  }

  const downloadOne = (url: string, idx: number) => {
    const multi = resultUrls && resultUrls.length > 1
    const suffix = multi ? `-${String(idx + 1).padStart(2, '0')}` : ''
    chrome.downloads.download({ url, filename: `screenshot-${stamp()}${suffix}.png`, saveAs: true })
  }

  const downloadAll = () => {
    if (!resultUrls) return
    resultUrls.forEach((u, i) => downloadOne(u, i))
  }

  const copy = async () => {
    if (!resultUrls || resultUrls.length === 0) return
    try {
      const blob = await (await fetch(resultUrls[current])).blob()
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
      flash(resultUrls.length > 1 ? `已复制第 ${current + 1} 张到剪贴板` : '已复制到剪贴板')
    } catch (e: unknown) {
      flash('复制失败：' + String(e instanceof Error ? e.message : e))
    }
  }

  // 在新标签页打开完整大图预览（同步开窗口以避免被弹出拦截，再写入图片）
  const openPreview = (idx: number) => {
    const url = resultUrls?.[idx]
    if (!url) return
    const w = window.open('', '_blank')
    if (!w) {
      flash('预览被拦截，请允许弹出窗口后重试')
      return
    }
    w.document.title = '截图预览'
    fetch(url)
      .then((r) => r.blob())
      .then((blob) => {
        const objUrl = URL.createObjectURL(blob)
        w.location.href = objUrl
        setTimeout(() => URL.revokeObjectURL(objUrl), 60000)
      })
      .catch(() => {
        w.close()
        flash('预览失败')
      })
  }

  const reset = () => {
    setStatus('idle')
    setResultUrls(null)
    setError(null)
    setProgress(null)
  }

  return (
    <div className="app">
      <header className="hdr">
        <div className="logo">截</div>
        <h1>网页截屏工具</h1>
      </header>

      {status === 'idle' && (
        <div className="actions">
          <button className="btn primary" onClick={onVisible}>
            截取可视区域
          </button>
          <button className="btn" onClick={onFullPage}>
            截取整页（长截图）
          </button>
          <p className="tip">
            长截图会自动滚动页面并拼接成一整张图；超宽页支持横向滚动截取，超大页会自动拆分为多张。顶部导航栏与悬浮菜单只会显示在长图第一屏，正文区域绝不被重复导航遮挡。
          </p>
        </div>
      )}

      {status === 'working' && (
        <div className="working">
          <div className="spinner" />
          <div className="wtxt">
            {progress && progress.total > 1
              ? `正在滚动截图… ${progress.current}/${progress.total}`
              : '正在截取…'}
          </div>
          <div className="wsub">请保持此窗口打开，勿切换标签页</div>
        </div>
      )}

      {status === 'done' && resultUrls && (
        <div className="result">
          <div className="preview">
            <img src={resultUrls[current]} alt={`截图预览 ${current + 1}`} />
          </div>

          {resultUrls.length > 1 && (
            <div className="nav">
              <button
                className="navbtn"
                onClick={() => setCurrent((c) => Math.max(0, c - 1))}
                disabled={current === 0}
              >
                ‹ 上一张
              </button>
              <span className="navinfo">
                {current + 1} / {resultUrls.length}
              </span>
              <button
                className="navbtn"
                onClick={() => setCurrent((c) => Math.min(resultUrls.length - 1, c + 1))}
                disabled={current === resultUrls.length - 1}
              >
                下一张 ›
              </button>
            </div>
          )}

          <div className="rbtns">
            <button className="btn primary" onClick={() => downloadOne(resultUrls[current], current)}>
              {resultUrls.length > 1 ? `下载第 ${current + 1} 张` : '下载 PNG'}
            </button>
            <button className="btn" onClick={() => openPreview(current)}>
              预览原图
            </button>
            <button className="btn" onClick={copy}>
              复制
            </button>
          </div>

          {resultUrls.length > 1 && (
            <button className="link" onClick={downloadAll}>
              下载全部（{resultUrls.length} 张）
            </button>
          )}

          <button className="link" onClick={reset}>
            重新截取
          </button>
        </div>
      )}

      {status === 'error' && (
        <div className="errorbox">
          <div className="etxt">截图失败</div>
          <pre className="emsg">{error}</pre>
          <button className="link" onClick={reset}>
            返回重试
          </button>
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}
