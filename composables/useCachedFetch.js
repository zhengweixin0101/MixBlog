import { computed, onMounted } from 'vue'
import { readCache, writeCache } from '~/utils/apiCache'
import { cacheConfig } from '@/siteConfig/cache.js'

/**
 * useAsyncData + 本地缓存的 stale-while-revalidate 封装
 *
 * - 首屏 SSR：payload 优先，缓存不参与渲染，避免 hydration 不一致；
 * - SPA 跳转：命中本地缓存立即出数据，status 直接为 success，不闪骨架；
 * - 过期/无缓存：挂载后后台静默刷新，刷新期间继续展示旧数据；
 * - 刷新失败：保留旧数据，不把界面清成空。
 *
 * @param {string} key 同时作为 useAsyncData key 与缓存 key
 * @param {() => any} fetcher 真正的取数函数
 * @param {object} options { maxAge, server, lazy, default, deep }
 */
export function useCachedFetch(key, fetcher, options = {}) {
    const {
        maxAge = cacheConfig.defaultMaxAge,
        server = true,
        lazy = true,
        default: defaultValue = null,
        deep = false
    } = options

    let forceFetch = false
    let fromCache = false

    const wrappedFetcher = async (...args) => {
        try {
            const result = await fetcher(...args)
            if (result !== undefined && result !== null) writeCache(key, result)
            return result
        } catch (err) {
            // 浏览器端有旧数据就继续用，后台刷新失败不该清空界面
            if (import.meta.client) {
                const cached = readCache(key)
                if (cached) return cached.d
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
                    // 首屏数据是刚取的，顺手刷新本地缓存时间戳
                    if (import.meta.client) writeCache(key, payload)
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
        onMounted(() => {
            const cached = readCache(key)
            if (!cached || Date.now() - cached.t >= maxAge) {
                refresh()
            }
        })
    }

    async function refresh() {
        forceFetch = true
        try {
            return await asyncData.execute({ cause: 'refresh:manual' })
        } finally {
            forceFetch = false
        }
    }

    // SWR 语义：已有数据就算成功，后台刷新不闪骨架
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
