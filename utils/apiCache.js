/**
 * 自建 API（siteConfig.apiUrl）数据本地缓存（stale-while-revalidate）
 *
 * 第三方接口不接入这里，各自管理自己的缓存。
 *
 * 只在浏览器端工作：持久化到 localStorage 的 blog_api_cache，结构：
 *   { [key]: { t: 写入时间戳, d: 数据 } }
 * 服务端不缓存，读写均为空操作。
 *
 * 约定：
 * - 命中未过期数据直接返回，不发请求；
 * - 命中过期数据也立即返回，同时后台静默刷新（swrFetch）；
 * - 同 key 并发请求共享同一个 Promise，避免重复请求；
 * - 刷新失败保留旧数据，不清空界面；
 * - 超过 keepMaxAge 的条目在写入时清理，避免 localStorage 无限膨胀。
 */

import { cacheConfig } from '@/siteConfig/cache.js'

const STORAGE_KEY = cacheConfig.storageKey
const KEEP_MAX_AGE = cacheConfig.keepMaxAge

let memoryStore = null
const inflight = new Map()

function isClient() {
    return typeof window !== 'undefined'
}

function clone(data) {
    if (data === null || typeof data !== 'object') return data
    try {
        return structuredClone(data)
    } catch {
        try {
            return JSON.parse(JSON.stringify(data))
        } catch {
            return data
        }
    }
}

function loadStore() {
    if (memoryStore) return memoryStore
    try {
        const raw = window.localStorage.getItem(STORAGE_KEY)
        memoryStore = raw ? JSON.parse(raw) : {}
    } catch {
        memoryStore = {}
    }
    if (!memoryStore || typeof memoryStore !== 'object' || Array.isArray(memoryStore)) {
        memoryStore = {}
    }
    return memoryStore
}

function saveStore() {
    if (!memoryStore) return
    const now = Date.now()
    for (const key of Object.keys(memoryStore)) {
        const entry = memoryStore[key]
        if (!entry || typeof entry.t !== 'number' || now - entry.t > KEEP_MAX_AGE) {
            delete memoryStore[key]
        }
    }
    try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(memoryStore))
    } catch {
        // 配额超限等情况下放弃持久化，内存缓存仍可用
    }
}

/** 读取缓存条目：{ t, d } | null */
export function readCache(key) {
    if (!isClient()) return null
    const store = loadStore()
    const entry = store?.[key]
    if (!entry || typeof entry.t !== 'number') return null
    return { t: entry.t, d: clone(entry.d) }
}

/** 写入缓存并刷新时间戳 */
export function writeCache(key, data) {
    if (!isClient()) return
    const store = loadStore()
    if (!store) return
    store[key] = { t: Date.now(), d: data }
    saveStore()
}

/** 删除单个缓存条目 */
export function invalidateCache(key) {
    if (!isClient()) return
    const store = loadStore()
    if (!store) return
    delete store[key]
    saveStore()
}

/** 清空全部接口缓存 */
export function clearApiCache() {
    if (!isClient()) return
    memoryStore = {}
    saveStore()
}

function revalidate(key, fetcher, onUpdate) {
    if (inflight.has(key)) return inflight.get(key)
    const task = Promise.resolve()
        .then(() => fetcher())
        .then((data) => {
            if (data !== undefined && data !== null) writeCache(key, data)
            onUpdate?.(data)
            return data
        })
        .catch((err) => {
            console.warn('[apiCache] 后台刷新失败:', key, err)
            return null
        })
        .finally(() => {
            inflight.delete(key)
        })
    inflight.set(key, task)
    return task
}

/**
 * 一次性取数（右键菜单、分享弹窗、加载更多等浏览器端场景）
 *
 * - 有缓存：立即返回旧数据，过期则后台刷新；
 * - 无缓存：等待请求返回后再交数据，并写入缓存；
 * - onUpdate(data) 在后台刷新成功后调用，供调用方更新界面。
 */
export async function swrFetch(key, fetcher, options = {}) {
    const { maxAge = cacheConfig.defaultMaxAge, onUpdate } = options
    const cached = readCache(key)
    if (cached) {
        if (Date.now() - cached.t >= maxAge) {
            revalidate(key, fetcher, onUpdate)
        }
        return cached.d
    }
    return await revalidate(key, fetcher, onUpdate)
}
