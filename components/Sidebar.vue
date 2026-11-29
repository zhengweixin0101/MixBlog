<template>
  <aside
    v-if="toc.length"
    class="card-base hidden lg:block w-60 p-4 bg-surface transition-colors duration-base"
  >
    <section>
      <div class="text-lg font-display font-semibold mb-3 text-ink">
        目录
      </div>
      <ul class="list-none p-0 m-0 mt-1">
        <li v-for="(item, index) in toc" :key="index" class="mb-1.5">
          <a
            href="javascript:void(0)"
            class="block relative no-underline text-sm leading-tight"
            :class="[
              {
                'pl-3 before:left-0': item.tag === 'H2',
                'pl-6 before:left-2': item.tag === 'H3',
                'pl-9 before:left-4': item.tag === 'H4',
                'pl-12 before:left-6': item.tag === 'H5',
                'pl-15 before:left-8': item.tag === 'H6',
              },
              currentId === item.id ? 'text-accent-text font-semibold' : 'text-ink-subtle hover:text-accent-text'
            ]"
            @click.prevent="scrollTo(item.id)"
          >
            {{ item.text }}
          </a>
        </li>
      </ul>
    </section>
  </aside>
</template>

<script setup>
import { ref, onMounted, onBeforeUnmount } from 'vue'

const props = defineProps({
  toc: { type: Array, default: () => [] },
})

const currentId = ref('')

// 当前标题判定线
const ACTIVE_LINE = 120

const updateCurrent = () => {
  if (!props.toc.length) return
  // 用视口坐标判断当前标题
  let active = props.toc[0].id
  for (const item of props.toc) {
    const el = document.getElementById(item.id)
    if (!el) continue
    if (el.getBoundingClientRect().top <= ACTIVE_LINE) active = item.id
    else break
  }
  if (active !== currentId.value) currentId.value = active
}

const scrollTo = (id) => {
  const el = document.getElementById(id)
  if (!el) return
  el.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

onMounted(() => {
  window.addEventListener('scroll', updateCurrent, { passive: true })
  window.addEventListener('scrollend', updateCurrent)
  updateCurrent()
})

onBeforeUnmount(() => {
  window.removeEventListener('scroll', updateCurrent)
  window.removeEventListener('scrollend', updateCurrent)
})
</script>

<style scoped>
a {
  transition: color var(--dur-base) var(--ease-out);
}
</style>