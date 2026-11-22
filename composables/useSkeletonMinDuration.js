import { ref, watch } from 'vue'

/**
 * 骨架最短展示时长
 * instant=true 时不强制最短时长
 */
export function useSkeletonMinDuration(dataReady, ms = 1000, instant = false) {
  const elapsed = ref(import.meta.server || instant || dataReady.value)
  const startedAt = Date.now()

  watch(dataReady, (ready) => {
    if (!ready || elapsed.value) return
    if (instant) {
      elapsed.value = true
      return
    }
    const rest = ms - (Date.now() - startedAt)
    if (rest <= 0) {
      elapsed.value = true
    } else {
      setTimeout(() => { elapsed.value = true }, rest)
    }
  }, { immediate: true })

  return elapsed
}
