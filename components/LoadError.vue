<script setup>
defineProps({
    message: { type: String, default: '加载失败，请稍后重试' },
    compact: { type: Boolean, default: false }
})
</script>

<template>
    <div class="text-center text-sm text-ink-muted" :class="compact ? 'py-4' : 'py-10'">
        {{ message }}
    </div>
</template>
