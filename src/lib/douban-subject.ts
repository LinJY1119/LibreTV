/**
 * 豆瓣条目详情：简介 + 基本信息 + 热门短评（首页点推荐卡片时弹出）。
 * 走 rexxar 移动端接口：subject/{id} 不用事先知道是电影还是剧集，返回里带 type；
 * 短评在 {type}/{id}/interests?order_by=hot，按「有用」数排序。短评失败不影响简介。
 */
import { fetchUpstream, getCache, setCache } from './fetch-utils';

const REXXAR = 'https://m.douban.com/rexxar/api/v2';
const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const CACHE_TTL = 60 * 60 * 1000;
const COMMENT_COUNT = 6;
const INTRO_MAX = 1200;
const COMMENT_MAX = 300;

export interface DoubanComment {
  user: string;
  /** 1～5 星；没打分为 undefined */
  stars?: number;
  votes: number;
  text: string;
  /** 2024-05-01 */
  date?: string;
}

export interface DoubanSubject {
  id: string;
  title: string;
  isTv: boolean;
  year?: string;
  cover?: string;
  rating?: string;
  ratingCount?: number;
  genres: string[];
  countries: string[];
  directors: string[];
  actors: string[];
  /** 剧集集数 */
  episodes?: number;
  /** 电影片长，如「142分钟」 */
  duration?: string;
  intro: string;
  comments: DoubanComment[];
}

export function isDoubanSubjectId(id: string): boolean {
  return /^\d{4,12}$/.test(id);
}

interface RawPerson {
  name?: string;
}
interface RawSubject {
  id?: string;
  title?: string;
  type?: string;
  year?: string;
  pic?: { normal?: string; large?: string };
  rating?: { value?: number; count?: number } | null;
  genres?: string[];
  countries?: string[];
  directors?: RawPerson[];
  actors?: RawPerson[];
  episodes_count?: number;
  durations?: string[];
  intro?: string;
}
interface RawInterest {
  comment?: string;
  rating?: { value?: number } | null;
  vote_count?: number;
  create_time?: string;
  user?: { name?: string };
}

const names = (list: RawPerson[] | undefined, max: number) =>
  (list ?? []).map((p) => p.name?.trim()).filter((n): n is string => Boolean(n)).slice(0, max);

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

export function toDoubanSubject(raw: RawSubject, interests: RawInterest[]): DoubanSubject | undefined {
  if (!raw.id || !raw.title) return undefined;
  const score = raw.rating?.value;
  return {
    id: String(raw.id),
    title: raw.title,
    isTv: raw.type === 'tv',
    year: raw.year || undefined,
    cover: raw.pic?.normal || raw.pic?.large,
    rating: score && score > 0 ? score.toFixed(1) : undefined,
    ratingCount: raw.rating?.count || undefined,
    genres: (raw.genres ?? []).slice(0, 4),
    countries: (raw.countries ?? []).slice(0, 3),
    directors: names(raw.directors, 3),
    actors: names(raw.actors, 6),
    episodes: raw.type === 'tv' && raw.episodes_count ? raw.episodes_count : undefined,
    duration: raw.type !== 'tv' ? raw.durations?.[0] : undefined,
    intro: clip((raw.intro ?? '').trim(), INTRO_MAX),
    comments: interests
      .filter((i) => i.comment?.trim())
      .slice(0, COMMENT_COUNT)
      .map((i) => ({
        user: i.user?.name?.trim() || '豆瓣用户',
        stars: i.rating?.value && i.rating.value > 0 ? Math.min(5, Math.round(i.rating.value)) : undefined,
        votes: i.vote_count ?? 0,
        text: clip(i.comment!.trim(), COMMENT_MAX),
        date: i.create_time?.slice(0, 10),
      })),
  };
}

async function rexxar<T>(path: string): Promise<T> {
  const res = await fetchUpstream(`${REXXAR}/${path}`, {
    timeoutMs: 8000,
    headers: { 'User-Agent': MOBILE_UA, Referer: 'https://m.douban.com/', Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`豆瓣响应异常 (${res.status})`);
  return (await res.json()) as T;
}

export async function fetchDoubanSubject(id: string): Promise<DoubanSubject> {
  if (!isDoubanSubjectId(id)) throw new Error('无效的豆瓣条目');
  const cacheKey = `douban-subject:${id}`;
  const cached = getCache<DoubanSubject>(cacheKey);
  if (cached) return cached;

  const raw = await rexxar<RawSubject>(`subject/${id}`);
  const kind = raw.type === 'tv' ? 'tv' : 'movie';
  let interests: RawInterest[] = [];
  try {
    const data = await rexxar<{ interests?: RawInterest[] }>(
      `${kind}/${id}/interests?start=0&count=${COMMENT_COUNT + 4}&order_by=hot`
    );
    interests = data.interests ?? [];
  } catch {
    // 短评拿不到就只显示简介
  }
  const subject = toDoubanSubject(raw, interests);
  if (!subject) throw new Error('豆瓣条目不存在');
  setCache(cacheKey, subject, CACHE_TTL);
  return subject;
}
