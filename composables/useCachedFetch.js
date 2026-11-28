import { computed, onMounted } from 'vue'
import { readCache, writeCache, invalidateCache, isGoneStatus, normalizeResult, revalidate, touchCache } from '~/utils/apiCache'

/**
 * useAsyncData + 本地缓存封装
 *
 * - 首屏 SSR：payload 优先，缓存不参与渲染，避免 hydration 不一致；
 * - SPA 跳转：命中本地缓存立即出数据，status 直接为 success，不闪骨架；
 * - 挂载后后台按 ETag 条件请求回源，只更新缓存，不替换当前已展示内容（下次加载才生效）；
 * - 刷新失败：保留旧数据，不把界面清成空；
 * - 显式 `refresh()` 仍可立即刷新当前视图。
 *
 * @param {string} key 同时作为 useAsyncData key 与缓存 key
 * @param {(ctx:{etag,key,cachedData}, ...args:any[])=>any} fetcher 真正的取数函数；
 *   推荐传 `apiFetcher(url, options)`，自动带 If-None-Match + cache:'no-cache' + 处理 304
 * @param {object} options { server, lazy, default, deep }
 */
export function useCachedFetch(key, fetcher, options = {}) {
    const {
        server = true,
        lazy = true,
        default: defaultValue = null,
        deep = false
    } = options

    const nuxtApp = useNuxtApp()

    let forceFetch = false
    let fromCache = false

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
            // 本地缓存
            const cached = readCache(key)
            if (cached) fromCache = true
            return cached ? cached.d : undefined
        }
    })

    if (import.meta.client) {
        // 挂载后后台条件校验：只更新缓存，不替换当前已渲染内容（下次加载才生效）
        onMounted(() => {
            if (!readCache(key)) return   // 无缓存时由 useAsyncData 首次取数负责，无需重复
            revalidate(key, fetcher)
        })
    }

    // 显式立即刷新当前视图
    async function refresh() {
        forceFetch = true
        try {
            return await asyncData.execute({ cause: 'refresh:manual' })
        } finally {
            forceFetch = false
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
