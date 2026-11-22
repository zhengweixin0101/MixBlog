/**
 * 自建 API 缓存时间统一配置
 *
 * 时间单位统一用毫秒。
 * 只放自建 API（siteConfig.apiUrl）的缓存参数；
 * 第三方接口的缓存由各自模块自行管理，不在这里配置。
 */

const minute = 60 * 1000
const day = 24 * 60 * minute

export const cacheConfig = {
    storageKey: 'blog_api_cache',
    keepMaxAge: 7 * day,       // 缓存条目最长保留时间，超时在写入时清理
    defaultMaxAge: minute,     // 未显式指定时的默认新鲜期

    articles: 10 * minute,          // 文章列表 / 详情
    talks: 10 * minute,             // 说说列表 / 分页
    shares: 10 * minute,        // 资源分享
    postSlugs: 10 * minute      // 随机文章 slug 列表
}
