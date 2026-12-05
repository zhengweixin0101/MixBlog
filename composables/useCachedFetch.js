import { computed, nextTick, onMounted, onScopeDispose } from 'vue'
import { readCache, writeCache, invalidateCache, isGoneStatus, isStaleCache, normalizeResult, revalidate, touchCache } from '~/utils/apiCache'

// 自动刷新时骨架最短展示时长，避免 304 秒回只闪一帧
const MIN_REFRESH_SKELETON_MS = 1000

/**
 * useAsyncData + 本地缓存封装
 *
 * - 首屏 SSR：payload 优先，缓存不参与渲染，避免 hydration 不一致；
 * - SPA 跳转：命中本地缓存立即出数据，status 直接为 success，不闪骨架；
 * - 挂载后后台按 ETag 条件请求回源：304 只顶时间戳，200 更新缓存并刷新当前视图；
 *   `autoRefreshOnUpdate: false` 时后台发现新内容只静默更新缓存，保持当前画面不替换；
 * - 超过 3 天没校验过的缓存不直接渲染，先等条件请求回来；
 * - 刷新失败：保留旧数据，不把界面清成空；
 * - 显式 `refresh()` / 自动刷新都会先挂骨架再淡入新内容。
 *
 * @param {string} key 同时作为 useAsyncData key 与缓存 key
 * @param {(ctx:{etag,key,cachedData}, ...args:any[])=>any} fetcher 真正的取数函数；
 *   推荐传 `apiFetcher(url, options)`，自动带 If-None-Match + cache:'no-cache' + 处理 304
 * @param {object} options { server, lazy, default, deep, onUpdateRefresh, autoRefreshOnUpdate }
 *   onUpdateRefresh：后台发现内容更新时执行的刷新回调；默认走 refresh()
 *   autoRefreshOnUpdate：后台发现内容更新时是否自动刷新当前视图；
 *     默认 true（直接替换），传 false 时只更新本地缓存，保持当前已展示内容不变
 */
export function useCachedFetch(key, fetcher, options = {}) {
    const {
        server = true,
        lazy = true,
        default: defaultValue = null,
        deep = false,
        onUpdateRefresh,
        autoRefreshOnUpdate = true
    } = options

    const nuxtApp = useNuxtApp()

    let forceFetch = false
    let fromCache = false
    let active = true

    // 离开页面后不再改动已经卸载的组件状态
    onScopeDispose(() => {
        active = false
    })

    // 供 useAsyncData 渲染的取数：成功写缓存并返回（SSR / 首次 / 显式 refresh）
    const wrappedFetcher = async (...args) => {
        const cached = readCache(key)
        try {
            const result = await fetcher(
                { etag: cached?.etag ?? null, key, cachedData: cached?.d ?? null },
                ...args
            )
            const { data, etag, notModified } = normalizeResult(result)
            // 服务端 304：内容未变，保留原数据与 ETag，不重渲染
            if (notModified) {
                touchCache(key)
                return cached?.d ?? undefined
            }
            if (data !== undefined && data !== null) {
                writeCache(key, data, etag ?? cached?.etag ?? null)
            }
            // SSR 取到的 ETag 随 payload 一起下发
            // 挂载后的后台校验才能直接拿到 304，而不是把同一份数据再整包下载一次
            if (import.meta.server && etag) {
                const bag = (nuxtApp.payload.apiCacheEtag ||= {})
                bag[key] = etag
            }
            return data
        } catch (err) {
            // 内容已不存在清掉缓存
            if (isGoneStatus(err)) {
                invalidateCache(key)
                throw err
            }
            // 浏览器端有旧数据就继续用，后台刷新失败不该清空界面
            if (import.meta.client) {
                const cachedFallback = readCache(key)
                if (cachedFallback) return cachedFallback.d
            }
            throw err
        }
    }

    const asyncData = useAsyncData(key, wrappedFetcher, {
        server,
        lazy,
        default: defaultValue,
        deep,
        getCachedData: (cacheKey, nuxtApp, ctx) => {
            // SSR/hydration payload 优先，保证服务端渲染与客户端首帧一致
            if (nuxtApp.isHydrating) {
                const payload = nuxtApp.payload.data[cacheKey]
                if (payload !== undefined) {
                    // 首屏数据是刚取的，顺手播种本地缓存；优先用这次 SSR 一起下发的 ETag
                    if (import.meta.client) {
                        const existing = readCache(key)
                        const seedEtag = nuxtApp.payload.apiCacheEtag?.[cacheKey] ?? existing?.etag ?? null
                        writeCache(key, payload, seedEtag)
                    }
                    return payload
                }
                // SSR 取数失败时首屏渲染的是空状态，此时不能再拿本地缓存覆盖，
                // 否则客户端首帧与服务端 HTML 不一致
                if (nuxtApp.payload._errors?.[cacheKey]) return undefined
            }
            if (ctx?.cause !== 'refresh:manual' && ctx?.cause !== 'refresh:hook') {
                const staticData = nuxtApp.static?.data?.[cacheKey]
                if (staticData !== undefined) return staticData
            }
            // 强制刷新时跳过缓存
            if (forceFetch || import.meta.server) return undefined
            // 本地缓存；超过 3 天没校验过的先交给 wrappedFetcher 条件请求
            const cached = readCache(key)
            if (cached && !isStaleCache(cached)) {
                fromCache = true
                return cached.d
            }
            return undefined
        }
    })

    if (import.meta.client) {
        // 挂载后后台条件校验：304 只顶时间戳；200 发现内容更新就刷新当前视图
        onMounted(async () => {
            const cached = readCache(key)
            if (!cached) return   // 无缓存时由 useAsyncData 首次取数负责，无需重复
            const etagBefore = cached.etag
            await revalidate(key, fetcher)
            if (!active) return
            // 只更新缓存，不替换当前已展示内容（下次加载才用新内容）
            if (!autoRefreshOnUpdate) return
            const updated = readCache(key)
            if (updated?.etag && updated.etag !== etagBefore && updated.d != null) {
                try {
                    await (onUpdateRefresh ?? refresh)()
                } catch (err) {
                    console.warn('[useCachedFetch] 自动刷新失败:', key, err)
                }
            }
        })
    }

    // 刷新当前视图：先清空数据让页面挂骨架，条件请求回来后再恢复，
    // 复用各页面已有的 data-fade 动画；最短展示一小会儿，避免 304 秒回时闪一下
    async function refresh() {
        if (!active) return
        const startedAt = Date.now()
        // 滚过页面时先回到顶部，骨架才能从标题开始完整显示；刷新完再回原位置，不丢阅读进度
        const scrollY = import.meta.client ? window.scrollY : 0
        const scrollBack = scrollY > 120
        const restoreScroll = async () => {
            if (!scrollBack || !active) return
            await nextTick()
            window.scrollTo({ top: scrollY, behavior: 'instant' })
        }
        if (scrollBack) window.scrollTo({ top: 0, behavior: 'instant' })
        asyncData.data.value = null
        asyncData.error.value = null
        // 骨架插入后重放浮现动画
        await nextTick()
        document.querySelectorAll('[aria-busy="true"] [data-fade]').forEach((el, i) => {
            el.removeAttribute('data-fade-done')
            el.removeAttribute('data-fade-await')
            el.style.animationDelay = i > 0 ? `${(i * 0.14).toFixed(3)}s` : ''
            el.setAttribute('data-fade-anim', '')
        })

        const finish = async (result) => {
            const rest = MIN_REFRESH_SKELETON_MS - (Date.now() - startedAt)
            if (rest > 0) await new Promise(resolve => setTimeout(resolve, rest))
            if (active) asyncData.data.value = result
            await restoreScroll()
            return result
        }

        try {
            let result = await wrappedFetcher()
            if (result == null) {
                const cachedFallback = readCache(key)
                if (cachedFallback) result = cachedFallback.d
            }
            return await finish(result)
        } catch (err) {
            const cachedFallback = readCache(key)
            if (!cachedFallback && active) asyncData.error.value = err
            await finish(cachedFallback?.d ?? null)
            throw err
        }
    }

    // 已有数据就算成功，后台刷新不闪骨架
    const status = computed(() => {
        if (asyncData.error.value) return 'error'
        if (asyncData.data.value !== null && asyncData.data.value !== undefined) return 'success'
        return 'pending'
    })

    return {
        data: asyncData.data,
        error: asyncData.error,
        status,
        fromCache,
        pending: asyncData.pending,
        refresh,
        clear: asyncData.clear,
        execute: asyncData.execute,
        then: asyncData.then?.bind(asyncData),
        catch: asyncData.catch?.bind(asyncData),
        finally: asyncData.finally?.bind(asyncData)
    }
}
