/**
 * 自建 API（siteConfig.apiUrl）数据本地缓存（stale-while-revalidate）
 *
 * 第三方接口不接入这里，各自管理自己的缓存。
 *
 * 只在浏览器端工作：持久化到 localStorage 的 blog_api_cache，结构：
 *   { [key]: { etag: 内容版本 key（HTTP ETag）| null, t: 写入时间, d: 数据, s: 序列化尺寸 } }
 *
 * 约定：
 * - 命中数据直接渲染，不阻塞；同 key 后台按 ETag 条件请求回源（If-None-Match）；
 * - 服务端 304 → 内容未变保留本地，只把 t 顶到当前；
 *   200 → 更新缓存 + 保存新 ETag；
 * - 后台校验只更新缓存，不改变当前已展示内容，下次加载才用新内容；
 *   需要「拿到的就是服务端当前内容」的场景传 `{ fresh: true }` 调 swrFetch；
 * - 请求自带 cache:'no-cache'，绕过浏览器 HTTP 缓存，由本层自己判定；
 * - 超过 3 天没被写入/校验过的条目视为过旧：下次请求不再直接用旧数据；
 * - 同 key 并发请求共享同一个 Promise，避免重复请求
 */

const STORAGE_KEY = 'blog_api_cache'
// 缓存条目数上限，超出按最久未写入先删
const MAX_ENTRIES = 100
// 序列化后的字符数预算
const MAX_STORE_CHARS = 2400000
// 过期时间：3 天未被写入/校验的缓存，下次不直接渲染
const MAX_CACHE_AGE_MS = 3 * 24 * 60 * 60 * 1000

let memoryStore = null
let storageListenerBound = false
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

// 条目序列化后的字符数（含 key）
function measureEntry(key, entry) {
    try {
        return key.length + JSON.stringify(entry).length + 4
    } catch {
        return 0
    }
}

// 按写入时间（t）从旧到新排序的 key 列表
function sortedKeys(store) {
    return Object.keys(store).sort((a, b) => (store[a]?.t ?? 0) - (store[b]?.t ?? 0))
}

// 超条数 / 超字符预算时，按最久未写入淘汰
function pruneStore() {
    const store = memoryStore
    const keys = Object.keys(store)
    if (!keys.length) return

    let total = 0
    for (const k of keys) {
        const entry = store[k]
        if (!entry) continue
        total += entry.s
    }
    if (keys.length <= MAX_ENTRIES && total <= MAX_STORE_CHARS) return

    const order = sortedKeys(store)
    let count = keys.length
    for (const k of order.slice(0, -1)) {
        if (count <= MAX_ENTRIES && total <= MAX_STORE_CHARS) break
        total -= store[k]?.s ?? 0
        count--
        delete store[k]
    }
}

// 配额超限兜底，砍掉最旧的一半，返回是否真的删掉了东西
function evictOldestHalf() {
    const store = memoryStore
    const order = sortedKeys(store).slice(0, -1)
    const victims = order.slice(0, Math.floor(order.length / 2) || 1)
    for (const k of victims) delete store[k]
    return victims.length > 0
}

function loadStore() {
    if (isClient() && !storageListenerBound) {
        storageListenerBound = true
        // 另一个标签页写入时丢掉内存副本，下次访问重新解析，
        // 否则两个标签页各持一份旧 store，互相把对方刚缓存的条目覆盖掉
        window.addEventListener('storage', (e) => {
            if (e.key === STORAGE_KEY || e.key === null) memoryStore = null
        })
    }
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
    try {
        pruneStore()
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(memoryStore))
        return
    } catch {
        // 多半是配额超限：下面按最旧一半再淘汰一轮重试
    }
    for (let i = 0; i < 2; i++) {
        if (!evictOldestHalf()) break
        try {
            window.localStorage.setItem(STORAGE_KEY, JSON.stringify(memoryStore))
            return
        } catch {
            // 继续淘汰
        }
    }
    // 仍然写不进去就放弃本次持久化，内存缓存照常可用
}

// 读取缓存条目：{ etag, t, d } | null
export function readCache(key) {
    if (!isClient()) return null
    const store = loadStore()
    const entry = store?.[key]
    if (!entry) return null
    return { etag: entry.etag ?? null, t: entry.t ?? 0, d: clone(entry.d) }
}

// 过旧的缓存必须先等一次条件请求
export function isStaleCache(cached) {
    return !cached || Date.now() - (cached.t ?? 0) > MAX_CACHE_AGE_MS
}

// 写入缓存；etag 为内容版本 key，t 是最近一次写入时间，s 是序列化尺寸，三者都用于淘汰
export function writeCache(key, data, etag = null) {
    if (!isClient()) return
    const store = loadStore()
    if (!store) return
    // 必须存副本：调用方拿到的 data 之后可能被改，
    // 共用引用会把脏数据留在缓存里
    const entry = { etag: etag ?? null, t: Date.now(), d: clone(data) }
    entry.s = measureEntry(key, entry)
    store[key] = entry
    saveStore()
}

// 内容没变但刚被校验过：只把 t 顶到当前，避免被 LRU 当成最久未写入淘汰
export function touchCache(key) {
    if (!isClient()) return
    const store = loadStore()
    const entry = store?.[key]
    if (!entry) return
    entry.t = Date.now()
    saveStore()
}

// 删除单个缓存条目
export function invalidateCache(key) {
    if (!isClient()) return
    const store = loadStore()
    if (!store) return
    delete store[key]
    saveStore()
}

// 404/410 资源不存在，删除缓存
export function isGoneStatus(err) {
    const status = err?.statusCode ?? err?.status ?? err?.response?.status
    return status === 404 || status === 410
}

// 清空全部接口缓存
export function clearApiCache() {
    if (!isClient()) return
    memoryStore = {}
    saveStore()
}

// 归一化 fetcher 返回：只认 apiFetcher 的显式标记，避免业务响应自带 etag 字段时被误判
export function normalizeResult(result) {
    if (result && typeof result === 'object' && result.__apiCacheResult === true) {
        return {
            data: result.data,
            etag: result.etag ?? null,
            notModified: !!result.notModified
        }
    }
    return { data: result, etag: null, notModified: false }
}

/**
 * 构造一个支持条件请求（ETag）的 fetcher，交给 swrFetch / useCachedFetch。
 *
 * 返回 `(ctx) => Promise<{ __apiCacheResult, data, etag } | { __apiCacheResult, notModified }>`：
 * - ctx = { etag, key, cachedData }，etag 为本地缓存的 If-None-Match；
 * - 请求带 `If-None-Match` + `cache: 'no-cache'`；
 * - 304 Not Modified → `{ notModified: true }`（ofetch 对 304 不抛错）；
 * - 200 → `{ data: <响应体>, etag: <ETag 响应头> }`（CORS 已暴露 ETag）；
 * - `__apiCacheResult` 是给 normalizeResult 的显式标记，别删。
 *
 * @param {string} url 完整 URL
 * @param {object} options 透传给 $fetch.raw 的选项（query/headers/method 等）
 */
export function apiFetcher(url, options = {}) {
    return async (ctx = {}) => {
        const etag = ctx?.etag ?? null
        const headers = { ...(options.headers || {}) }
        if (etag) headers['If-None-Match'] = etag

        const response = await $fetch.raw(url, {
            ...options,
            headers,
            cache: 'no-cache'
        })

        if (response?.status === 304) {
            return { __apiCacheResult: true, notModified: true }
        }

        const responseEtag =
            (typeof response?.headers?.get === 'function' && response.headers.get('etag')) ||
            response?.headers?.etag ||
            null

        return { __apiCacheResult: true, data: response?._data, etag: responseEtag }
    }
}

// 后台条件请求：只更新缓存，不改变调用方当前展示内容（下次加载才用新内容）
export function revalidate(key, fetcher, { swallow = true } = {}) {
    if (inflight.has(key)) return inflight.get(key)
    const task = (async () => {
        const cached = readCache(key)
        try {
            const result = await fetcher({ etag: cached?.etag ?? null, key, cachedData: cached?.d ?? null })
            const { data, etag, notModified } = normalizeResult(result)
            // 服务端 304：内容未变，保留原数据与 ETag
            if (notModified) {
                touchCache(key)
                return cached?.d ?? null
            }
            if (data !== undefined && data !== null) {
                writeCache(key, data, etag ?? cached?.etag ?? null)
            }
            return data ?? null
        } catch (err) {
            if (isGoneStatus(err)) invalidateCache(key)
            if (!swallow) throw err
            console.warn('[apiCache] 后台刷新失败:', key, err)
            return null
        }
    })().finally(() => {
        inflight.delete(key)
    })
    task.catch(() => {})
    inflight.set(key, task)
    return task
}

/**
 * 一次性取数（右键菜单、分享弹窗、加载更多等浏览器端场景）
 *
 * 默认（SWR）：有缓存立即返回旧值，后台按 ETag 条件校验、只更新缓存（下次调用才用新数据）。
 *   文章、列表这类高频内容适用 —— 内容旧一拍无所谓，刷新一下就过来了。
 *
 * `{ fresh: true }`：必等一次条件请求再返回 —— 304 用本地副本、200 用新数据
 *   缓存超过 3 天没被校验过时自动走这条路（过旧数据不直接渲染）
 *
 * @param {string} key
 * @param {(ctx) => any} fetcher
 * @param {{ fresh?: boolean }} [options]
 */
export async function swrFetch(key, fetcher, options = {}) {
    const { fresh = false } = options
    const cached = readCache(key)
    if (!fresh && !cached) return await revalidate(key, fetcher)
    // 过旧的缓存和 fresh 走同一条路：先等条件请求，304 用本地副本、200 用新数据
    if (!fresh && !isStaleCache(cached)) {
        revalidate(key, fetcher)
        return cached.d
    }
    try {
        return await revalidate(key, fetcher, { swallow: false })
    } catch (err) {
        if (isGoneStatus(err)) return null
        if (cached) return cached.d
        throw err
    }
}
