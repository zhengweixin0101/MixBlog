import { ref } from 'vue'
import { musicConfig } from '../siteConfig/music'
import { useNotification } from './useNotification'
import { parseMbin, convertLyricsJson, bytesToDataUrl } from '../utils/musicMeta'
import {
  installMediaSessionHandlers,
  setMediaSessionMetadata,
  setMediaSessionPlaybackState,
  setMediaSessionPosition,
  clearMediaSession,
} from '../utils/mediaSession'

const notification = useNotification()

function joinUrl(base, path) {
  if (!base) return path || ''
  if (!path) return base || ''
  const b = String(base).replace(/\/+$/, '')
  const p = String(path).replace(/^\/+/, '')
  return b + '/' + p
}

function safeName(s) {
  return s.replace(/\//g, '_').replace(/\\/g, '_').trim()
}

function parseLRC(text) {
  if (!text) return []
  const lines = text.split(/\r?\n/)
  const res = []
  const timeTagRe = /\[(\d{1,2}):(\d{2}(?:\.\d{1,3})?)\]/g

  for (const line of lines) {
    let match
    let lastIndex = 0
    const texts = line.replace(/\uFEFF/g, '')
    timeTagRe.lastIndex = 0
    const times = []
    while ((match = timeTagRe.exec(texts)) !== null) {
      const mm = parseInt(match[1], 10)
      const ss = parseFloat(match[2])
      times.push(mm * 60 + ss)
      lastIndex = timeTagRe.lastIndex
    }
    const content = texts.slice(lastIndex).trim()
    if (content) {
      for (const t of times) res.push({ time: t, text: content })
    }
  }

  const sorted = res.sort((a, b) => a.time - b.time)
  const merged = []
  for (let i = 0; i < sorted.length; i++) {
    const current = sorted[i]
    const sameTimeLyrics = [current.text]
    while (i + 1 < sorted.length && Math.abs(sorted[i + 1].time - current.time) < 0.01) {
      i++
      const nextText = sorted[i].text
      if (!sameTimeLyrics.includes(nextText)) {
        sameTimeLyrics.push(nextText)
      }
    }
    merged.push({ time: current.time, text: sameTimeLyrics })
  }
  return merged
}

const list = ref([])
const isLoadingList = ref(true)
const error = ref('')
const currentIndex = ref(-1)
const currentItem = ref(null)
const isPlaying = ref(false)
const isLoadingSong = ref(false)
const duration = ref(0)
const currentTime = ref(0)
// 逐字平滑：requestAnimationFrame 每帧读 audio.currentTime
const smoothTime = ref(0)
let _smoothRaf = null
const lyrics = ref([])
const groupedLyrics = ref([])
const currentLyricIndex = ref(-1)
const currentLyricIndices = ref([])
const playMode = ref('loop')
const muted = ref(false)
const shuffleList = ref([])
const shuffleIndex = ref(0)
const pausedOnMusicPage = ref(false)
// 用户主动暂停标记，用于区分用户手动暂停与系统/页面切换导致的暂停，只有前者才禁止进入音乐页时自动恢复播放
const isUserPaused = ref(false)
const capsuleClosing = ref(false)

// 歌词封面解析结果缓存：key = 文件 key + updatedAt
const META_CACHE_MAX = 40
const _metaCache = new Map()
let _audio = null
let _permanentListenersAttached = false
let _pageListenersAttached = false
let _onLyricChange = null
let _playGeneration = 0
let _targetIndex = -1
let _lyricsAbort = null
let _lastPositionSync = 0
// 切歌限流：3 秒内最多切 3 次
const SWITCH_WINDOW = 3000
const SWITCH_LIMIT = 3
const SWITCH_LOCK = 8000
let _recentSwitches = []
let _switchLockedUntil = 0

function getAudio() {
  if (typeof document === 'undefined') return null
  if (!_audio) {
    _audio = document.createElement('audio')
    _audio.preload = 'metadata'
    _audio.autoplay = false
  }
  return _audio
}

function syncMediaSessionMetadata() {
  const item = currentItem.value
  if (!item) {
    clearMediaSession()
    return
  }
  const audioEl = getAudio()
  if (audioEl && item.title) audioEl.title = item.title
  setMediaSessionMetadata({
    title: item.title,
    artist: item.artist,
    album: item.album,
    artwork: item.coverDataUrl || '',
  })
}

function syncMediaSessionPosition(force = false) {
  const audioEl = getAudio()
  if (!audioEl || !currentItem.value) return
  const now = Date.now()
  if (!force && now - _lastPositionSync < 1000) return
  _lastPositionSync = now
  setMediaSessionPosition({
    duration: Number.isFinite(audioEl.duration) ? audioEl.duration : duration.value,
    position: audioEl.currentTime,
    playbackRate: audioEl.playbackRate,
  })
}

// 与后台一致的 key 派生：artist 存在则 `${title}-${artist}`，再替换斜杠并 trim
function deriveKey(item) {
  const title = safeName(String(item?.title || ''))
  const artist = safeName(String(item?.artist || ''))
  return artist ? `${title}-${artist}` : title
}

function derivePaths(item) {
  const key = deriveKey(item)
  // updatedAt 作为版本参数刷新缓存
  const version = item.updatedAt ? `?v=${encodeURIComponent(item.updatedAt)}` : ''
  return {
    musicFull: joinUrl(musicConfig.basic, `audio/${key}.flac`) + version,
    binFull: joinUrl(musicConfig.basic, `lyric/${key}.bin`) + version,
  }
}

async function loadList() {
  isLoadingList.value = true
  error.value = ''
  try {
    const listUrl = joinUrl(musicConfig.basic, 'list.json')
    const res = await fetch(listUrl, { cache: 'no-cache' })
    // list.json 不存在时按空列表处理
    if (res.status === 404) {
      list.value = []
      return
    }
    if (!res.ok) throw new Error(`fetch failed: ${res.status} ${res.statusText}`)
    const remote = await res.json()
    if (!Array.isArray(remote)) throw new Error('music list json should be an array')
    list.value = remote.map(item => ({
      title: String(item?.title || ''),
      artist: String(item?.artist || ''),
      album: String(item?.album || ''),
      updatedAt: item?.updatedAt || '',
      coverBlobUrl: '',
      coverDataUrl: '',
    }))
  } catch (e) {
    error.value = e.message || String(e)
    list.value = []
  } finally {
    isLoadingList.value = false
  }
}

async function ensureInfo(item) {
  if (item.musicFull) return
  const paths = derivePaths(item)
  item.musicFull = paths.musicFull
  item.binFull = paths.binFull
}

function metaCacheKey(item) {
  return `${deriveKey(item)}@${item.updatedAt || ''}`
}

// LRU 命中即刷新顺序
function getCachedMeta(item) {
  const key = metaCacheKey(item)
  const hit = _metaCache.get(key)
  if (!hit) return null
  _metaCache.delete(key)
  _metaCache.set(key, hit)
  return hit
}

function setCachedMeta(item, meta) {
  const key = metaCacheKey(item)
  const old = _metaCache.get(key)
  if (old && old.coverBlobUrl && old.coverBlobUrl !== meta.coverBlobUrl) {
    try { URL.revokeObjectURL(old.coverBlobUrl) } catch {}
  }
  _metaCache.delete(key)
  _metaCache.set(key, meta)
  // 超出上限淘汰最久未用的，正在显示的那条不 revoke
  while (_metaCache.size > META_CACHE_MAX) {
    const oldestKey = _metaCache.keys().next().value
    const oldest = _metaCache.get(oldestKey)
    _metaCache.delete(oldestKey)
    if (oldest?.coverBlobUrl && oldest.coverBlobUrl !== currentItem.value?.coverBlobUrl) {
      try { URL.revokeObjectURL(oldest.coverBlobUrl) } catch {}
    }
  }
}

function applyCachedMeta(item, meta) {
  lyrics.value = meta.lyrics
  buildGroupedLyrics()
  item.coverBlobUrl = meta.coverBlobUrl || ''
  item.coverDataUrl = meta.coverDataUrl || ''
  if (currentItem.value === item) syncMediaSessionMetadata()
}

// 读取 BIN 并解析成 { lyrics, coverBlobUrl }
async function fetchBinMeta(item, signal) {
  if (!item.binFull) return null
  try {
    const res = await fetch(item.binFull, { signal })
    if (!res.ok) return null
    const ab = await res.arrayBuffer()
    const parsed = await parseMbin(ab)
    // JSON 歌词为空/无效时回落 LRC 文本
    const jsonLyrics = parsed.lyric ? convertLyricsJson(parsed.lyric) : []
    const lyrics = jsonLyrics.length ? jsonLyrics : parseLRC(parsed.lyricText)
    let coverBlobUrl = ''
    let coverDataUrl = ''
    if (parsed.cover?.bytes?.length) {
      const mime = parsed.cover.mime || 'image/jpeg'
      const blob = new Blob([parsed.cover.bytes], { type: mime })
      coverBlobUrl = URL.createObjectURL(blob)
      coverDataUrl = bytesToDataUrl(parsed.cover.bytes, mime)
    }
    return { lyrics, coverBlobUrl, coverDataUrl }
  } catch {
    return null
  }
}

async function loadLyrics(item, gen = null) {
  if (!item) return false

  // 命中缓存不请求网络
  const cached = getCachedMeta(item)
  if (cached) {
    applyCachedMeta(item, cached)
    return true
  }

  if (_lyricsAbort) _lyricsAbort.abort()
  const ctrl = new AbortController()
  _lyricsAbort = ctrl
  const isStale = () => ctrl.signal.aborted || (gen !== null && gen !== _playGeneration)

  const meta = await fetchBinMeta(item, ctrl.signal)
  if (isStale()) {
    if (meta?.coverBlobUrl) { try { URL.revokeObjectURL(meta.coverBlobUrl) } catch {} }
    return false
  }
  if (!meta) {
    // BIN 不存在/损坏：清空当前歌词与封面
    lyrics.value = []
    buildGroupedLyrics()
    item.coverBlobUrl = ''
    item.coverDataUrl = ''
    if (currentItem.value === item) syncMediaSessionMetadata()
    return false
  }

  setCachedMeta(item, meta)
  applyCachedMeta(item, meta)
  return true
}

function buildGroupedLyrics() {
  const result = []
  let i = 0
  while (i < lyrics.value.length) {
    const t = lyrics.value[i].time
    const indices = []
    while (i < lyrics.value.length && Math.abs(lyrics.value[i].time - t) < 0.01) {
      indices.push(i)
      i++
    }
    result.push({ time: t, indices })
  }
  groupedLyrics.value = result
}

function lineIndexAt(time) {
  const groups = groupedLyrics.value
  if (!groups.length) return -1
  let lo = 0, hi = groups.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (groups[mid].time <= time) lo = mid + 1
    else hi = mid - 1
  }
  return hi >= 0 ? hi : 0
}

// 立即把当前歌词行同步到指定时间
function syncCurrentLyric(time) {
  const groups = groupedLyrics.value
  if (!groups.length) return
  const found = lineIndexAt(time)
  if (found !== currentLyricIndex.value) {
    currentLyricIndex.value = found
    currentLyricIndices.value = groups[found].indices
    if (_onLyricChange) _onLyricChange()
  }
}

function onPlay() {
  startSmoothTime()
  syncMediaSessionMetadata()
  setMediaSessionPlaybackState('playing')
  syncMediaSessionPosition(true)
}

function onPause() {
  stopSmoothTime()
  setMediaSessionPlaybackState('paused')
  syncMediaSessionPosition(true)
}

function onTimeUpdate() {
  const audioEl = getAudio()
  if (!audioEl) return
  if (isLoadingSong.value) return
  currentTime.value = audioEl.currentTime
  syncMediaSessionPosition()
  // seek 进行中 timeupdate 可能带旧时间，会把刚同步的行号拉回去
  if (audioEl.seeking) return
  syncCurrentLyric(audioEl.currentTime)
}

function onLoadedMetadata() {
  const audioEl = getAudio()
  if (!audioEl) return
  duration.value = audioEl.duration || 0
}

function onMediaSessionLoadedMetadata() {
  syncMediaSessionPosition(true)
}

function onEnded() {
  next(true)
}

function attachPermanentListeners() {
  const audioEl = getAudio()
  if (!audioEl) return
  if (!_permanentListenersAttached) {
    _permanentListenersAttached = true
    audioEl.addEventListener('timeupdate', onTimeUpdate)
    audioEl.addEventListener('loadedmetadata', onMediaSessionLoadedMetadata)
    audioEl.addEventListener('ended', onEnded)
    audioEl.addEventListener('play', onPlay)
    audioEl.addEventListener('pause', onPause)
    audioEl.addEventListener('ended', stopSmoothTime)
    installMediaSessionHandlers({
      play: resumePlay,
      pause: pauseSilently,
      previoustrack: prev,
      nexttrack: () => next(),
      seekto: (details) => {
        if (Number.isFinite(details?.seekTime)) seek(details.seekTime)
      },
      seekbackward: (details) => seekByOffset(-(Number(details?.seekOffset) || 10)),
      seekforward: (details) => seekByOffset(Number(details?.seekOffset) || 10),
    })
  }
  // 页面重挂载时若仍在播放，恢复逐字进度循环
  if (!audioEl.paused) startSmoothTime()
}

function smoothLoop() {
  const audioEl = getAudio()
  // seek 进行中 currentTime 可能短暂回跳，跳过以免进度抖动
  if (audioEl && !audioEl.seeking) smoothTime.value = audioEl.currentTime
  if (_smoothRaf != null) _smoothRaf = requestAnimationFrame(smoothLoop)
}

function startSmoothTime() {
  if (_smoothRaf != null) return
  if (typeof requestAnimationFrame !== 'function') return
  _smoothRaf = requestAnimationFrame(smoothLoop)
}

function stopSmoothTime() {
  if (_smoothRaf != null) cancelAnimationFrame(_smoothRaf)
  _smoothRaf = null
  // 暂停时把进度对齐到真实时间，避免停在上一帧
  const audioEl = getAudio()
  if (audioEl) smoothTime.value = audioEl.currentTime
}

function attachPageListeners() {
  const audioEl = getAudio()
  if (!audioEl || _pageListenersAttached) return
  _pageListenersAttached = true
  audioEl.addEventListener('loadedmetadata', onLoadedMetadata)
}

function detachPageListeners() {
  const audioEl = getAudio()
  if (!audioEl || !_pageListenersAttached) return
  _pageListenersAttached = false
  audioEl.removeEventListener('loadedmetadata', onLoadedMetadata)
}

function resetTrackState({ keepTrack = false } = {}) {
  currentTime.value = 0
  duration.value = 0
  currentLyricIndex.value = -1
  currentLyricIndices.value = []
  lyrics.value = []
  groupedLyrics.value = []
  if (!keepTrack) {
    currentItem.value = null
    currentIndex.value = -1
    clearMediaSession()
  }
}

// 切歌骨架最短展示时长
const MIN_SKELETON_MS = 300

async function loadSong(item, audioEl, gen) {
  audioEl.pause()
  capsuleClosing.value = false
  currentIndex.value = list.value.indexOf(item)
  currentItem.value = item
  resetTrackState({ keepTrack: true })
  syncMediaSessionMetadata()
  setMediaSessionPlaybackState('paused')
  const startedAt = Date.now()
  isLoadingSong.value = true
  try {
    await loadLyrics(item, gen)
    if (gen !== _playGeneration) return false
    if (groupedLyrics.value.length) {
      currentLyricIndex.value = 0
      currentLyricIndices.value = groupedLyrics.value[0].indices
    } else {
      currentLyricIndex.value = -1
      currentLyricIndices.value = []
    }
  } finally {
    if (gen === _playGeneration) {
      const rest = MIN_SKELETON_MS - (Date.now() - startedAt)
      if (rest > 0) await new Promise(resolve => setTimeout(resolve, rest))
      if (gen === _playGeneration) isLoadingSong.value = false
    }
  }
  if (gen !== _playGeneration) return false
  audioEl.src = item.musicFull
  return true
}


async function playIndex(i, forcePlay = false) {
  const audioEl = getAudio()
  if (!audioEl) return false
  const item = list.value?.[i]
  if (!item) return false

  const isSameTrack = currentIndex.value === i && currentItem.value === item
  if (!isSameTrack && !forcePlay) {
    const now = Date.now()
    if (now < _switchLockedUntil) return false
    _recentSwitches = _recentSwitches.filter(t => now - t < SWITCH_WINDOW)
    if (_recentSwitches.length >= SWITCH_LIMIT) {
      _switchLockedUntil = now + SWITCH_LOCK
      notification.show('不要频繁切歌，请稍后再试', 'warning', SWITCH_LOCK)
      return false
    }
    _recentSwitches.push(now)
  }
  _targetIndex = i
  await ensureInfo(item)
  if (!item.musicFull) return false

  attachPermanentListeners()
  attachPageListeners()

  if (currentIndex.value === i && currentItem.value === item) {
    if (isLoadingSong.value) return false
    if (audioEl.paused) {
      try { await audioEl.play(); isPlaying.value = true; isUserPaused.value = false } catch {}
    } else { audioEl.pause(); isPlaying.value = false; isUserPaused.value = true }
    return false
  }

  const gen = ++_playGeneration
  const loaded = await loadSong(item, audioEl, gen)
  if (!loaded || gen !== _playGeneration) return false
  try { await audioEl.play() } catch {}
  if (gen !== _playGeneration) { audioEl.pause(); return false }
  isPlaying.value = true
  isUserPaused.value = false
  return true
}

function resumePlay() {
  const audioEl = getAudio()
  if (!audioEl || !currentItem.value) return
  if (audioEl.paused) {
    audioEl.play().then(() => { isPlaying.value = true; isUserPaused.value = false }).catch(() => {})
  }
}

function togglePlay() {
  const audioEl = getAudio()
  if (!audioEl) return
  if (audioEl.paused) {
    resumePlay()
  } else {
    audioEl.pause()
    isPlaying.value = false
    isUserPaused.value = true
  }
}

// 系统级暂停不标记为用户主动暂停
function pauseSilently() {
  const audioEl = getAudio()
  if (!audioEl) return
  audioEl.pause()
  isPlaying.value = false
}

function prev() {
  if (!list.value?.length) return
  const base = _targetIndex >= 0 ? _targetIndex : currentIndex.value
  let idx = base
  if (playMode.value === 'single') {
    idx = base > 0 ? base - 1 : list.value.length - 1
  } else if (playMode.value === 'shuffle') {
    if (!shuffleList.value.length) generateShuffleList()
    shuffleIndex.value = (shuffleIndex.value - 1 + shuffleList.value.length) % shuffleList.value.length
    idx = shuffleList.value[shuffleIndex.value]
  } else {
    idx = base > 0 ? base - 1 : list.value.length - 1
  }
  playIndex(idx)
}

function next(auto = false) {
  if (!list.value?.length) return
  const base = _targetIndex >= 0 ? _targetIndex : currentIndex.value
  let idx = base
  if (playMode.value === 'single') {
    idx = auto ? base : (base + 1) % list.value.length
  } else if (playMode.value === 'shuffle') {
    if (!shuffleList.value.length) generateShuffleList()
    shuffleIndex.value = (shuffleIndex.value + 1) % shuffleList.value.length
    idx = shuffleList.value[shuffleIndex.value]
  } else {
    idx = (base + 1) % list.value.length
  }
  // 自动切歌不受手动切歌限流影响
  playIndex(idx, auto)
}

function togglePlayMode() {
  if (playMode.value === 'loop') {
    playMode.value = 'shuffle'
    generateShuffleList()
    notification.show('已切换到随机播放模式')
  } else if (playMode.value === 'shuffle') {
    playMode.value = 'single'
    notification.show('已切换到单曲循环模式')
  } else {
    playMode.value = 'loop'
    notification.show('已切换到循环播放模式')
  }
}

function generateShuffleList() {
  if (!list.value?.length) return
  const indices = list.value.map((_, i) => i)
  for (let i = indices.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [indices[i], indices[j]] = [indices[j], indices[i]]
  }
  const base = _targetIndex >= 0 ? _targetIndex : currentIndex.value
  shuffleIndex.value = base >= 0 ? indices.indexOf(base) : 0
  shuffleList.value = indices
}

function toggleMute() {
  const audioEl = getAudio()
  if (audioEl) audioEl.muted = muted.value = !muted.value
}

function seek(time) {
  const audioEl = getAudio()
  if (audioEl) {
    audioEl.currentTime = time
    currentTime.value = time
    smoothTime.value = time
    // 立即同步行号，长按上下句切歌时每次按键基于新行号前进
    syncCurrentLyric(time)
    syncMediaSessionPosition(true)
  }
}

function seekByOffset(delta) {
  const audioEl = getAudio()
  if (!audioEl || !currentItem.value) return
  const max = Number.isFinite(audioEl.duration) ? audioEl.duration : (duration.value || Infinity)
  seek(Math.max(0, Math.min(audioEl.currentTime + delta, max)))
}

// 落在句首前一点会因音频帧对齐回到上一句，加一点偏移确保落进目标句内
const SEEK_LINE_EPSILON = 0.1

// 下一句歌词
function seekForward() {
  const audioEl = getAudio()
  if (!audioEl || !duration.value) return
  const groups = groupedLyrics.value
  let newTime
  if (groups.length) {
    const nextIdx = currentLyricIndex.value + 1
    newTime = nextIdx < groups.length
      ? Math.min(groups[nextIdx].time + SEEK_LINE_EPSILON, duration.value)
      : duration.value
  } else {
    newTime = Math.min(audioEl.currentTime + 5, duration.value)
  }
  seek(newTime)
}

// 上一句歌词
function seekBackward() {
  const audioEl = getAudio()
  if (!audioEl) return
  const groups = groupedLyrics.value
  let newTime
  if (groups.length) {
    const prevIdx = currentLyricIndex.value - 1
    newTime = prevIdx >= 0 ? groups[prevIdx].time + SEEK_LINE_EPSILON : 0
  } else {
    newTime = Math.max(audioEl.currentTime - 5, 0)
  }
  seek(newTime)
}

function downloadMusic() {
  if (typeof window === 'undefined') return
  const item = currentItem.value
  if (!item?.musicFull) return
  const win = window.open(item.musicFull, '_blank')
  if (!win) {
    const link = document.createElement('a')
    link.href = item.musicFull
    link.target = '_blank'
    link.rel = 'noopener'
    document.body.appendChild(link)
    link.click()
    link.remove()
  }
  notification.show('已尝试下载，请注意查看！')
}

function closeCapsule() {
  const audioEl = getAudio()
  if (audioEl) {
    audioEl.pause()
    audioEl.src = ''
    isPlaying.value = false
  }
  isUserPaused.value = false
  cancelPendingPlay()
  if (_lyricsAbort) { _lyricsAbort.abort(); _lyricsAbort = null }
  capsuleClosing.value = true
  resetTrackState()
  smoothTime.value = 0
}

function cancelPendingPlay() {
  _playGeneration++
  _targetIndex = -1
  _recentSwitches = []
  _switchLockedUntil = 0
  isLoadingSong.value = false
}

function cleanup() {
  detachPageListeners()
  stopSmoothTime()
}

export function useMusicPlayer() {
  return {
    list,
    isLoadingList,
    error,
    currentIndex,
    currentItem,
    isPlaying,
    isLoadingSong,
    duration,
    currentTime,
    smoothTime,
    lyrics,
    groupedLyrics,
    currentLyricIndex,
    currentLyricIndices,
    playMode,
    muted,
    shuffleList,
    shuffleIndex,
    pausedOnMusicPage,
    isUserPaused,
    capsuleClosing,
    loadList,
    ensureInfo,
    loadLyrics,
    buildGroupedLyrics,
    playIndex,
    togglePlay,
    pauseSilently,
    prev,
    next,
    togglePlayMode,
    toggleMute,
    seek,
    seekForward,
    seekBackward,
    downloadMusic,
    closeCapsule,
    cancelPendingPlay,
    cleanup,
    getAudio,
    attachPermanentListeners,
    setOnLyricChange(fn) { _onLyricChange = fn },
  }
}
