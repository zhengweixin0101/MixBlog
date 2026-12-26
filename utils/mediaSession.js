// 系统媒体控制适配（Windows SMTC / macOS 正在播放 / 锁屏通知）
// 仅浏览器端生效，SSR 下直接忽略

function getSession() {
  if (typeof navigator === 'undefined') return null
  return navigator.mediaSession || null
}

let _handlersInstalled = false

export function installMediaSessionHandlers(handlers) {
  const session = getSession()
  if (!session || typeof session.setActionHandler !== 'function' || _handlersInstalled) return
  _handlersInstalled = true
  for (const [action, handler] of Object.entries(handlers)) {
    if (typeof handler !== 'function') continue
    try { session.setActionHandler(action, handler) } catch {}
  }
}

export function setMediaSessionMetadata({ title, artist, album, artwork }) {
  const session = getSession()
  if (!session || typeof MediaMetadata === 'undefined') return
  try {
    session.metadata = new MediaMetadata({
      title: title || '',
      artist: artist || '',
      album: album || '',
      artwork: artwork ? [{ src: artwork }] : [],
    })
  } catch {}
}

export function setMediaSessionPlaybackState(state) {
  const session = getSession()
  if (!session) return
  try { session.playbackState = state } catch {}
}

export function setMediaSessionPosition({ duration, position, playbackRate }) {
  const session = getSession()
  if (!session || typeof session.setPositionState !== 'function') return
  const d = Number(duration)
  if (!Number.isFinite(d) || d <= 0) return
  const p = Math.max(0, Math.min(Number(position) || 0, d))
  const rate = Number(playbackRate) > 0 ? Number(playbackRate) : 1
  try { session.setPositionState({ duration: d, position: p, playbackRate: rate }) } catch {}
}

export function clearMediaSession() {
  const session = getSession()
  if (!session) return
  try { session.metadata = null } catch {}
  try { session.playbackState = 'none' } catch {}
  try { session.setPositionState?.({ duration: 0, position: 0, playbackRate: 1 }) } catch {}
}
