<script setup>
defineProps({
  post: { type: Object, required: true },
  skeleton: { type: Boolean, default: false },
  lines: { type: Number, default: 2 },
})
</script>

<template>
  <article
    :data-post-id="post.slug"
    class="card-base bg-surface transition-all duration-base"
    :class="skeleton ? '' : 'hover:shadow-md hover:border-accent-line'"
    :aria-hidden="skeleton || undefined"
  >
    <!-- 骨架态 -->
    <div v-if="skeleton" class="block p-4">
      <div class="flex h-[25px] items-center">
        <div class="skeleton h-[18px] w-3/5 rounded"></div>
      </div>
      <div v-if="lines === 2" class="mt-2.5 flex h-[45.5px] flex-col justify-between py-[3.5px]">
        <div class="skeleton h-[13px] w-full rounded"></div>
        <div class="skeleton h-[13px] w-4/5 rounded"></div>
      </div>
      <div v-else-if="lines === 3" class="mt-2.5 flex h-[68.25px] flex-col justify-between py-[3.5px]">
        <div class="skeleton h-[13px] w-full rounded"></div>
        <div class="skeleton h-[13px] w-4/5 rounded"></div>
        <div class="skeleton h-[13px] w-3/5 rounded"></div>
      </div>
      <div v-else class="mt-2.5 flex h-[22.75px] items-center">
        <div class="skeleton h-[13px] w-3/4 rounded"></div>
      </div>
      <div class="mt-3.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-t border-dashed border-line pt-2.5">
        <div class="skeleton h-[14px] w-24 rounded"></div>
        <div class="skeleton h-[14px] w-14 rounded"></div>
      </div>
    </div>

    <NuxtLink
      v-else
      :to="`/posts/${post.slug}`"
      class="block p-4 no-underline cursor-pointer"
    >
      <h4 class="text-ink text-lg font-semibold leading-snug break-words transition-colors duration-base">
        {{ post.title }}
      </h4>
      <p class="mt-2.5 text-ink-muted text-sm leading-relaxed break-words transition-colors duration-base">
        {{ post.description || '暂无描述' }}
      </p>

      <!-- 卡片底栏 -->
      <div class="mt-3.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-t border-dashed border-line pt-2.5 text-sm text-ink-subtle">
        <time :datetime="post.date || null">{{ '发布于 ' + (post.date) || '未知日期' }}</time>

        <span v-if="post.tags?.length" class="flex flex-wrap gap-x-2.5 gap-y-1 text-xs">
          <span
            v-for="tag in post.tags"
            :key="tag"
            class="text-ink-subtle"
          >
            #{{ tag }}
          </span>
        </span>
      </div>
    </NuxtLink>
  </article>
</template>
