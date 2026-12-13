<template>
  <div
    class="lyric-line"
    :class="[
      active ? 'current font-semibold' : '',
      active && !hasWords ? 'text-gradient' : '',
      hasWords ? 'lyric-wordline' : ''
    ]"
    :style="lineStyle"
  >
    <template v-if="hasWords">
      <span
        v-for="(w, wi) in line.words"
        :key="wi"
        class="lyric-word"
        :class="wordClass(wi)"
        :style="wordStyle(wi)"
      >{{ w.text }}</span>
    </template>
    <template v-else-if="Array.isArray(line.text)">
      <div v-for="(text, textIndex) in line.text" :key="textIndex" :class="textClass">{{ text }}</div>
    </template>
    <template v-else>{{ line.text }}</template>
    <div
      v-for="(t, ti) in (line.translations || [])"
      :key="'t' + ti"
      class="lyric-translation font-normal opacity-70 [-webkit-text-fill-color:currentColor]"
      :class="translationClass"
    >{{ t }}</div>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { useMusicPlayer } from '~/composables/useMusicPlayer'

const props = defineProps({
  line: { type: Object, required: true },
  active: { type: Boolean, default: false },
  // 当前行放大倍数
  scale: { type: Number, default: 1.1 },
  // line.text 多行文本的内边距等
  textClass: { type: String, default: '' },
  // 翻译行字号/颜色
  translationClass: { type: String, default: '' },
})

const { smoothTime } = useMusicPlayer()

const hasWords = computed(() => Array.isArray(props.line?.words) && props.line.words.length > 0)

const lineStyle = computed(() => props.active
  ? { filter: 'none', transform: `scale(${props.scale})` }
  : { filter: 'blur(1.5px)' })

function wordClass(wi) {
  if (!props.active) return ''
  const w = props.line.words[wi]
  const now = smoothTime.value
  if (now >= w.end) return 'word-past'
  if (now >= w.time) return 'word-active'
  return 'word-future'
}

// 单字内按进度逐渐高亮，已唱保持高亮
function wordStyle(wi) {
  const accent = 'var(--lyric-accent)'
  const base = 'var(--lyric-base)'
  if (!props.active) {
    return { backgroundImage: `linear-gradient(90deg, ${base} 0%, ${base} 100%)` }
  }
  const w = props.line.words[wi]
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
</script>

<style scoped>
.lyric-line {
  transform-origin: center;
  transition:
    transform 380ms var(--ease-out),
    filter 140ms var(--ease-out),
    color var(--dur-base) var(--ease-out);
}

/* 非当前行颜色由父级 --lyric-base 提供 */
.lyric-line:not(.current) {
  color: var(--lyric-base);
}

/* 只有当前行需要常驻合成层，避免缩放动画结束、图层销毁时文字重新栅格化跳动 */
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
</style>
