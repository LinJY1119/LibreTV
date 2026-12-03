import type { DoubanItem } from './types';
import { fetchUpstream, getCache, setCache } from './fetch-utils';
import { fetchHotList } from './douban-weekly';

/**
 * 豆瓣推荐数据获取（服务端直连，带内存缓存与降级链）。
 * 旧版在浏览器里经公共 CORS 代理请求豆瓣（隐私差且不稳定），
 * 重构后由服务端直连，仅在直连被拒时降级到公共代理。
 *
 * 上游现状（2026-12 实测）：
 * - movie.douban.com/j/search_subjects 的 type=tv 已被豆瓣下线，所有剧集标签都返回空；
 *   type=movie 的「热门 / 最新」也只剩 4~6 条，其余静态标签正常返回 20 条。
 * - 这两个接口单页上限都是 20，page_start 按 20 递增，超过库存即返回空。
 * 因此剧集改走 m.douban.com 的 rexxar 合集接口，电影的动态标签用「正在上映」合集补齐，
 * 最后再兜一层 60s 周榜。首页前端以 50 为一页推进，这里换算成上游的 20 条步长。
 */

const DOUBAN_API = 'https://movie.douban.com/j/search_subjects';
const REXXAR_API = 'https://m.douban.com/rexxar/api/v2/subject_collection';
const CACHE_TTL = 10 * 60 * 1000;
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

/** 前端首页推荐每次推进 50，豆瓣上游单页实际只有 20 */
const FRONTEND_PAGE_SIZE = 50;
const UPSTREAM_PAGE_SIZE = 20;

/** 剧集标签 → rexxar 合集（老接口的 type=tv 已完全失效） */
const TV_COLLECTIONS: Record<string, string> = {
  热门: 'tv_real_time_hotest',
  美剧: 'tv_american',
  英剧: 'tv_american',
  韩剧: 'tv_korean',
  日剧: 'tv_japanese',
  国产剧: 'tv_domestic',
  港剧: 'tv_domestic',
  日本动画: 'tv_animation',
  综艺: 'tv_variety_show',
  纪录片: 'tv_documentary',
};

/** 电影动态标签在老接口只剩几条，用「正在上映」合集补齐（库存 60，分页正常） */
const MOVIE_COLLECTIONS: Record<string, string> = {
  热门: 'movie_showing',
  最新: 'movie_showing',
};

interface DoubanRawSubject {
  id: string;
  title: string;
  cover: string;
  rate: string;
  url?: string;
}

interface RexxarRawItem {
  id?: string;
  title?: string;
  /** 实时热门 / 正在上映用 cover.url，剧集合集用 pic.normal */
  cover?: { url?: string } | null;
  pic?: { normal?: string; large?: string } | null;
  rating?: { value?: number } | null;
}

interface RexxarResponse {
  subject_collection_items?: RexxarRawItem[];
}

function fallbackProxies(): string[] {
  const proxies: string[] = [];
  if (process.env.FALLBACK_CORS_PROXY) proxies.push(process.env.FALLBACK_CORS_PROXY);
  return proxies;
}

/** 老版 j/search_subjects 直连 + 可选的公共代理降级 */
async function fetchLegacy(
  type: 'movie' | 'tv',
  tag: string,
  pageStart: number,
  pageSize: number
): Promise<DoubanItem[]> {
  const target = `${DOUBAN_API}?type=${type}&tag=${encodeURIComponent(tag)}&sort=recommend&page_limit=${pageSize}&page_start=${pageStart}`;

  let raw: DoubanRawSubject[] | undefined;

  try {
    const res = await fetchUpstream(target, {
      timeoutMs: 8000,
      headers: { 'User-Agent': UA, Referer: 'https://movie.douban.com/', Accept: 'application/json' },
    });
    if (res.ok) {
      const data = (await res.json()) as { subjects?: DoubanRawSubject[] };
      raw = data.subjects;
    }
  } catch {
    // 忽略，走降级
  }

  if (!raw) {
    for (const proxy of fallbackProxies()) {
      try {
        const res = await fetchUpstream(proxy + encodeURIComponent(target), {
          timeoutMs: 8000,
          headers: { Accept: 'application/json' },
        });
        if (res.ok) {
          const data = (await res.json()) as { subjects?: DoubanRawSubject[] };
          raw = data.subjects;
          if (raw) break;
        }
      } catch {
        // 继续尝试下一个
      }
    }
  }

  if (!raw) throw new Error('豆瓣推荐获取失败');

  return raw
    .filter((s) => s.id && s.title && s.cover)
    .map((s) => ({
      id: s.id,
      title: s.title,
      cover: s.cover,
      rating: s.rate && s.rate !== '0' ? s.rate : undefined,
      isTv: type === 'tv',
    }));
}

/** m.douban.com 的合集接口：剧集的主要来源，电影动态标签的补充来源 */
async function fetchRexxarCollection(
  collection: string,
  start: number,
  count: number
): Promise<DoubanItem[]> {
  const url = `${REXXAR_API}/${collection}/items?start=${start}&count=${count}&items_only=1`;
  const res = await fetchUpstream(url, {
    timeoutMs: 8000,
    headers: {
      'User-Agent': UA,
      Referer: `https://m.douban.com/subject_collection/${collection}`,
      Accept: 'application/json',
    },
  });
  if (!res.ok) throw new Error(`豆瓣合集响应异常 (${res.status})`);
  const data = (await res.json()) as RexxarResponse;
  return (data.subject_collection_items ?? [])
    .map((s) => ({
      id: s.id ?? '',
      title: s.title ?? '',
      cover: s.cover?.url ?? s.pic?.normal ?? s.pic?.large ?? '',
      rating: s.rating?.value && s.rating.value > 0 ? String(s.rating.value) : undefined,
    }))
    .filter((s) => s.id && s.title && s.cover);
}

export async function fetchDoubanRecommend(
  type: 'movie' | 'tv',
  tag: string,
  pageStart: number,
  pageSize: number
): Promise<DoubanItem[]> {
  const cacheKey = `douban:${type}:${tag}:${pageStart}:${pageSize}`;
  const cached = getCache<DoubanItem[]>(cacheKey);
  if (cached) return cached;

  // 前端 cursor 以 50 递增，换算成豆瓣真实的 20 条步长；否则第二页直接越过库存返回空
  const upstreamStart = Math.floor(pageStart / FRONTEND_PAGE_SIZE) * UPSTREAM_PAGE_SIZE;
  const upstreamSize = Math.min(Math.max(pageSize, 1), UPSTREAM_PAGE_SIZE);

  const items: DoubanItem[] = [];
  const seen = new Set<string>();
  const push = (list: DoubanItem[]) => {
    for (const item of list) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
  };

  // 1) 合集接口：剧集全量走这里；电影仅「热门 / 最新」等动态标签走这里补齐
  const collections: string[] = [];
  if (type === 'tv') {
    collections.push(TV_COLLECTIONS[tag] ?? 'tv_real_time_hotest');
    // 实时热门只有 10 条，再补一份国产剧榜凑满一屏
    if (tag === '热门' && upstreamStart === 0) collections.push('tv_domestic');
  } else if (MOVIE_COLLECTIONS[tag]) {
    collections.push(MOVIE_COLLECTIONS[tag]);
  }
  for (const collection of collections) {
    if (items.length >= upstreamSize) break;
    try {
      push(await fetchRexxarCollection(collection, upstreamStart, upstreamSize));
    } catch {
      // 单个合集失败不影响其它来源
    }
  }

  // 2) 老接口：仅电影需要（type=tv 已被豆瓣下线），承担静态/自定义标签与结果补充
  if (type === 'movie' && items.length < upstreamSize) {
    try {
      push(await fetchLegacy(type, tag, upstreamStart, upstreamSize));
    } catch {
      // 忽略，走兜底
    }
  }

  // 3) 60s 周榜兜底：上游全部不可用时至少给出一屏内容
  if (items.length === 0 && upstreamStart === 0) {
    try {
      push(await fetchHotList(type === 'tv' ? 'douban_tv_chinese' : 'douban_movie_weekly'));
    } catch {
      // 忽略，统一在下面抛出
    }
  }

  if (items.length === 0) throw new Error('豆瓣推荐获取失败');

  const result = items.slice(0, upstreamSize).map((item) => ({ ...item, isTv: type === 'tv' }));
  setCache(cacheKey, result, CACHE_TTL);
  return result;
}
