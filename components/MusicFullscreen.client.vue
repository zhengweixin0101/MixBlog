<template>
  <transition name="fullscreen">
    <div
      v-if="visible && currentItem"
      class="fixed inset-0 z-600 flex overflow-hidden select-none 2xl:px-80 bg-black outline-none"
      tabindex="0"
      ref="containerEl"
    >
    <!-- 背景 -->
    <div class="absolute inset-0">
      <img
        v-if="currentItem?.coverBlobUrl"
        :src="currentItem.coverBlobUrl"
        class="absolute inset-0 w-full h-full object-cover blur-[20px] scale-105 fade-in-image"
        alt=""
        loading="lazy"
        draggable="false"
      />
      <div class="absolute inset-0 bg-black/75"></div>
    </div>

    <div class="relative z-10 w-2/5 flex flex-col items-center justify-center p-6 gap-6 text-center text-white">
      <!-- 封面 -->
      <div class="cover-wrap w-50 h-50 lg:w-60 lg:h-60 2xl:w-78 2xl:h-78 rounded-full overflow-hidden shadow-2xl shadow-[0_0_40px_rgba(255,255,255,0.25)] flex items-center justify-center">
        <div v-if="isLoadingSong" class="w-full h-full rounded-full skeleton skeleton-on-dark"></div>
        <img
          v-else-if="currentItem?.coverBlobUrl"
          :src="currentItem.coverBlobUrl"
          :alt="currentItem.title || 'cover'"
          class="w-full h-full object-cover animate-spin fade-in-image"
          :style="{ animationPlayState: isPlaying ? 'running' : 'paused', animationDuration: '35s' }"
          loading="lazy"
          draggable="false"
        />
        <div v-else class="w-full h-full flex items-center justify-center text-gray-300">
          无封面
        </div>
      </div>

      <!-- 歌曲信息 -->
      <div class="text-center">
        <template v-if="isLoadingSong">
          <div class="w-48 h-8.5 rounded skeleton skeleton-on-dark mx-auto"></div>
          <div class="w-32 h-4 rounded skeleton skeleton-on-dark mx-auto mt-1"></div>
        </template>
        <template v-else>
          <div class="text-3xl 2xl:text-4xl font-bold truncate">{{ currentItem?.title }}</div>
          <div class="text-base 2xl:text-xl opacity-80 truncate mt-1">{{ currentItem?.artist }}</div>
        </template>
      </div>

      <!-- 播放控件 -->
      <div class="flex items-center gap-6 mt-4">
        <button @click="prev" class="text-white hover:text-accent appearance-none bg-transparent border-none cursor-pointer transition-color">
          <AppIcon name="skip-back-solid" class="text-4.5" />
        </button>
        <button @click="togglePlay" class="text-white hover:text-accent appearance-none bg-transparent border-none cursor-pointer transition-color">
          <AppIcon :name="isPlaying ? 'pause-solid' : 'play-solid'" class="text-6" />
        </button>
        <button @click="next" class="text-white hover:text-accent appearance-none bg-transparent border-none cursor-pointer transition-color">
          <AppIcon name="skip-forward-solid" class="text-4.5" />
        </button>
      </div>
    </div>

    <!-- 歌词 -->
    <div class="lyrics flex-1 overflow-hidden px-6 py-78 text-center outline-none" ref="lyricsEl" tabindex="-1">
      <div v-if="isLoadingSong" class="mt-8 space-y-5 flex flex-col items-center">
        <div v-for="n in 12" :key="n" class="skeleton-text text-4 lg:text-5 2xl:text-6 flex items-center justify-center">
          <div class="h-4.5 rounded skeleton skeleton-on-dark"
            :class="n === 1 || n === 7 ? 'w-48' : n === 4 || n === 10 ? 'w-56' : 'w-64'"></div>
        </div>
      </div>
      <div v-else-if="!lyrics?.length" class="mt-20">暂无歌词</div>
      <div v-else class="space-y-5 fade-in-content">
        <div
          v-for="(line, i) in lyrics"
          :key="i"
          v-memo="[line, currentLyricIndices.includes(i), currentLyricIndices.includes(i) ? smoothTime : 0]"
          :class="[
            'lyric-line text-4 lg:text-5 2xl:text-6',
            currentLyricIndices.includes(i)
              ? 'current font-semibold'
              : 'text-white',
            currentLyricIndices.includes(i) && !hasWords(line) ? 'text-gradient' : '',
            hasWords(line) ? 'lyric-wordline' : ''
          ]"
          :style="lineStyle(line, i)"
        >
          <template v-if="hasWords(line)">
            <span
              v-for="(w, wi) in line.words"
              :key="wi"
              class="lyric-word"
              :class="wordClass(line, wi, i)"
              :style="wordStyle(line, wi, i)"
            >{{ w.text }}</span>
          </template>
          <template v-else-if="Array.isArray(line.text)">
            <div v-for="(text, textIndex) in line.text" :key="textIndex" class="py-1">{{ text }}</div>
          </template>
          <template v-else>{{ line.text }}</template>
          <div
            v-for="(t, ti) in (line.translations || [])"
            :key="'t' + ti"
            class="lyric-translation text-3 lg:text-4 py-1 font-normal text-white opacity-70 [-webkit-text-fill-color:currentColor]"
          >{{ t }}</div>
        </div>
      </div>
    </div>
  </div>
  </transition>
</template>

<script setup>
import { ref, watch, nextTick, onMounted, onBeforeUnmount } from 'vue'
import { useScrollLock } from '~/composables/useScrollLock'

const {
  currentItem, isPlaying, isLoadingSong, lyrics, currentLyricIndices, currentLyricIndex, smoothTime,
  togglePlay, prev, next, seekForward, seekBackward,
} = useMusicPlayer()

const visible = useState('showMusicFullscreen', () => false)
useScrollLock(visible)
const containerEl = ref(null)
const lyricsEl = ref(null)

function close() {
  visible.value = false
  if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {})
  }
  const hideHeader = useState('hideHeader')
  hideHeader.value = false
}

// 歌词滚动
let scrollTimer = null

function hasWords(line) {
  return Array.isArray(line?.words) && line.words.length > 0
}

function lineStyle(line, i) {
  const current = currentLyricIndices.value.includes(i)
  if (!current) return { filter: 'blur(1.5px)' }
  return { filter: 'none', transform: 'scale(1.12)' }
}

function wordClass(line, wi, lineIndex) {
  if (!currentLyricIndices.value.includes(lineIndex)) return ''
  const w = line.words[wi]
  const now = smoothTime.value
  if (now >= w.end) return 'word-past'
  if (now >= w.time) return 'word-active'
  return 'word-future'
}

// 单字内按进度逐渐高亮，已唱保持高亮
function wordStyle(line, wi, lineIndex) {
  const accent = 'var(--accent-2)'
  const base = 'var(--on-status)'
  if (!currentLyricIndices.value.includes(lineIndex)) {
    return { backgroundImage: `linear-gradient(90deg, ${base} 0%, ${base} 100%)` }
  }
  const w = line.words[wi]
  const now = smoothTime.value
  let p
  if (now >= w.end) p = 1
  else if (now <= w.time) p = 0
  else p = (now - w.time) / Math.max(w.duration, 0.001)
  p = Math.min(Math.max(p, 0), 1)
  const pct = (p * 100).toFixed(2) + '%'
  return {
    backgroundImage: `linear-gradient(90deg, ${accent} 0%, ${accent} ${pct}, ${base} ${pct}, ${base} 100%)`,
  }
}

async function scrollLyrics() {
  const el = lyricsEl.value
  if (!el) return
  await nextTick()
  const currentLines = el.querySelectorAll('.lyric-line.current')
  if (!currentLines || currentLines.length === 0) return
  const cur = currentLines[0]
  const elRect = el.getBoundingClientRect()
  const curRect = cur.getBoundingClientRect()
  const rawTarget = el.scrollTop + (curRect.top - elRect.top) - (el.clientHeight / 2 - cur.offsetHeight / 2)
  const max = Math.max(el.scrollHeight - el.clientHeight, 0)
  const target = Math.min(Math.max(rawTarget, 0), max)
  const start = el.scrollTop
  const distance = target - start
  if (Math.abs(distance) < 1) return
  const dur = 380   // 与 .lyric-line 的缩放过渡同步
  const startTime = performance.now()
  if (scrollTimer) cancelAnimationFrame(scrollTimer)
  function animate(now) {
    const progress = Math.min((now - startTime) / dur, 1)
    const ease = 1 - Math.pow(1 - progress, 3)
    el.scrollTop = start + distance * ease
    if (progress < 1) scrollTimer = requestAnimationFrame(animate)
  }
  scrollTimer = requestAnimationFrame(animate)
}

watch(currentLyricIndex, () => {
  if (visible.value) scrollLyrics()
})

watch(visible, (val) => {
  if (val) {
    nextTick(() => {
      containerEl.value?.focus()
      if (lyrics.value?.length && currentLyricIndex.value >= 0) scrollLyrics()
    })
    document.documentElement.requestFullscreen().catch(() => {})
  } else {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {})
    }
  }
})

function handleKeydown(e) {
  if (!visible.value) return
  if (e.code === 'F11') { close(); return }
  if (e.code === 'Space') { e.preventDefault(); togglePlay(); return }
  if (e.code === 'ArrowLeft') { e.preventDefault(); if (!e.repeat) prev(); return }
  if (e.code === 'ArrowRight') { e.preventDefault(); if (!e.repeat) next(); return }
  if (e.code === 'ArrowUp') { e.preventDefault(); seekBackward(); return }
  if (e.code === 'ArrowDown') { e.preventDefault(); seekForward(); return }
}

function handleFullscreenChange() {
  if (visible.value && !document.fullscreenElement) {
    close()
  }
}

onMounted(() => {
  document.addEventListener('keydown', handleKeydown)
  document.addEventListener('fullscreenchange', handleFullscreenChange)
})

onBeforeUnmount(() => {
  document.removeEventListener('keydown', handleKeydown)
  document.removeEventListener('fullscreenchange', handleFullscreenChange)
  if (scrollTimer) cancelAnimationFrame(scrollTimer)
})
</script>

<style scoped>
.cover-wrap img {
  -webkit-user-drag: none;
  user-select: none;
}

.lyrics {
  /* 上下边缘渐隐 */
  -webkit-mask-image: linear-gradient(to bottom, transparent 0, #000 32px, #000 calc(100% - 32px), transparent 100%);
  mask-image: linear-gradient(to bottom, transparent 0, #000 32px, #000 calc(100% - 32px), transparent 100%);
  overflow: hidden;
  scrollbar-width: none;
  -ms-overflow-style: none;
  overscroll-behavior: contain;
}

.lyrics::-webkit-scrollbar {
  display: none;
}

.lyric-line {
  transform-origin: center;
  transition:
    transform 380ms var(--ease-out),
    filter 140ms var(--ease-out),
    color var(--dur-base) var(--ease-out);
}

/* 常驻合成层，避免缩放动画结束、图层销毁时文字重新栅格化跳动 */
.lyric-line.current {
  will-change: transform;
}

/* 逐字歌词 */
.lyric-word {
  color: transparent;
  -webkit-text-fill-color: transparent;
  background-clip: text;
  -webkit-background-clip: text;
  background-size: 100% 100%;
}
.lyric-wordline {
  background-image: none;
}

.fullscreen-enter-active {
  transition: opacity 0.3s ease;
}

.fullscreen-leave-active {
  transition: opacity 0.2s ease;
}

.fullscreen-enter-from,
.fullscreen-leave-to {
  opacity: 0;
}
</style>
