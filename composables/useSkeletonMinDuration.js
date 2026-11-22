import { ref, watch } from 'vue'

/**
 * 骨架最短展示时长
 */
export function useSkeletonMinDuration(dataReady, ms = 1000) {
  const elapsed = ref(import.meta.server || dataReady.value)
  const startedAt = Date.now()

  watch(dataReady, (ready) => {
    if (!ready || elapsed.value) return
    const rest = ms - (Date.now() - startedAt)
    if (rest <= 0) {
      elapsed.value = true
    } else {
      setTimeout(() => { elapsed.value = true }, rest)
    }
  }, { immediate: true })

  return elapsed
}
