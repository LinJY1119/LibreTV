/**
 * 弹幕纯函数：片名清洗、匹配打分、格式转换与抽样。
 *
 * 数据来自 vendor 的 danmu_api（/api/v2/search/anime → /api/v2/bangumi/:id
 * → /api/v2/comment/:id?format=json）。这一层不发起任何网络请求，便于单独测试。
 */

export interface DanmakuComment {
  text: string;
  /** 视频时间，秒 */
  time: number;
  /** #RRGGBB */
  color: string;
  /** ArtPlayer 弹幕模式：0 滚动 / 1 顶部 / 2 底部 */
  mode: 0 | 1 | 2;
}

export interface AnimeItem {
  animeId: number;
  bangumiId?: string | number;
  animeTitle?: string;
  type?: string;
  episodeCount?: number;
  source?: string;
}

export interface EpisodeItem {
  episodeId: number;
  episodeTitle?: string;
  episodeNumber?: string | number;
  url?: string;
}

export interface RawComment {
  cid?: number;
  /** "时间,模式,颜色(十进制),来源" */
  p?: string;
  m?: string;
  t?: number;
  like?: number;
}

/**
 * 三次重试的片名候选：完整片名 → 去掉年份/季数/清晰度尾巴 → 只留中文。
 * 采集站片名常带「(2023)」「第2季」「HD」「更新至24集」等噪声，
 * 逐层剥掉能显著提高上游平台的匹配率。
 */
export function buildTitleCandidates(raw: string): string[] {
  const full = (raw || '').trim();
  if (!full) return [];

  const stripped = full
    // 年份：(2023)、【2024】、 2025
    .replace(/[（(【\[\s]*[12][0-9]{3}[）)】\]\s]*/g, ' ')
    // 季 / Season / 第N部
    .replace(/第[一二三四五六七八九十百\d]+[季部篇]\s*/g, ' ')
    .replace(/Season\s*\d+\s*/gi, ' ')
    // 集数 / 更新状态 / 清晰度 / 版本标记
    .replace(/(更新至|全|共)\s*\d+\s*集[^ ]*/g, ' ')
    .replace(/\b(1080P|720P|4K|HD|BD|TC|TS|WEB-DL|BluRay|国语|中字|完整版|高清|超清)\b/gi, ' ')
    // 常见的资源站后缀
    .replace(/[-—_·•].{0,12}(资源|影院|影视|在线|播放|合集|抢先|未删减)\s*$/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const cn = (stripped.match(/[\u4e00-\u9fff]+/g) || []).join('');
  const en = stripped.replace(/[\u4e00-\u9fff]+/g, ' ').replace(/\s+/g, ' ').trim();

  const out: string[] = [];
  for (const c of [full, stripped, cn || en]) {
    const v = (c || '').trim();
    // 太短的候选（如纯「第」「部」）会污染搜索，跳过
    if (v.length >= 2 && !out.includes(v)) out.push(v);
  }
  return out;
}

/** 去掉平台/年份/类型装饰，得到用于相似度比较的主体标题 */
function coreTitle(name: string): string {
  return (name || '')
    .replace(/[（(].*?[）)]/g, '')
    .replace(/【.*?】/g, '')
    .replace(/from\s+\w+/gi, '')
    .replace(/[\[].*?[\]]/g, '')
    .replace(/[\s·•\-—_:：]+/g, '')
    .trim()
    .toLowerCase();
}

/**
 * 从上游搜索结果里挑最可能是「这一部」的番剧。
 * count 为采集站给出的总集数：>1 时优先电视剧/动漫且集数够用，=1 时优先电影。
 */
export function pickAnimeId(animes: AnimeItem[], query: string, count: number): number | null {
  if (!Array.isArray(animes) || animes.length === 0) return null;
  const q = coreTitle(query);
  if (!q) return null;

  let best: { id: number; score: number } | null = null;
  for (const a of animes) {
    const id = Number(a?.animeId);
    if (!Number.isFinite(id)) continue;
    const name = coreTitle(a.animeTitle || '');
    let score = 0;

    if (name === q) score += 120;
    else if (name && q && (name.includes(q) || q.includes(name))) score += 60;
    else if (!name) score -= 20;
    else score -= 15; // 标题完全不搭

    const ec = Number(a.episodeCount) || 0;
    const type = a.type || '';
    if (count > 1) {
      if (ec >= count) score += 25;
      else if (ec > 0) score -= 25;
      if (/电视剧|国产剧|动漫|番剧|连续剧/.test(type)) score += 18;
      if (/电影/.test(type)) score -= 30;
    } else if (count === 1) {
      if (/电影/.test(type)) score += 20;
      if (ec > 1) score -= 10;
    }
    // 有明确平台来源的结果通常比聚合站结果更稳
    if (a.source) score += 5;

    if (!best || score > best.score) best = { id, score };
  }
  // 分数过低说明搜出来的基本都不是同一部，宁可不显示也不要错弹幕
  return best && best.score >= 40 ? best.id : null;
}

/** 从分集列表里定位第 index 集（1-based），综艺/特别篇可用集名兜底 */
export function pickEpisodeId(
  detail: { bangumi?: { episodes?: EpisodeItem[] } } | null,
  index: number,
  name?: string
): number | null {
  const eps = detail?.bangumi?.episodes;
  if (!Array.isArray(eps) || eps.length === 0) return null;

  let ep: EpisodeItem | undefined;
  if (name) {
    const n = name.trim();
    ep = eps.find((e) => (e.episodeTitle || '').includes(n) || n.includes(e.episodeTitle || ''));
  }
  if (!ep) ep = eps.find((e) => Number(e.episodeNumber) === index);
  if (!ep) ep = eps[index - 1];
  const id = Number(ep?.episodeId);
  return Number.isFinite(id) ? id : null;
}

function parseOne(c: RawComment): (DanmakuComment & { like: number }) | null {
  const text = String(c?.m ?? '').trim().slice(0, 120);
  if (!text) return null;
  const parts = String(c?.p ?? '').split(',');
  const time = Number(parts[0]);
  const t = Number.isFinite(time) && time >= 0 ? time : Number(c?.t) || 0;

  // 弹弹play / B站 p 字段的模式：1 滚动、4 底部、5 顶部
  const rawMode = Number(parts[1]);
  const mode: 0 | 1 | 2 = rawMode === 4 ? 2 : rawMode === 5 ? 1 : 0;

  const colorNum = Number(parts[2]);
  const color =
    Number.isFinite(colorNum) && colorNum >= 0
      ? `#${(colorNum >>> 0).toString(16).padStart(6, '0').slice(-6).toUpperCase()}`
      : '#FFFFFF';

  return { text, time: t, color, mode, like: Number(c?.like) || 0 };
}

/**
 * 把上游 {count, comments:[{p,m,t,like}]} 转成 ArtPlayer 弹幕数组并抽样。
 *
 * 热门剧一集常有 3~5 万条（实测《三体》第 1 集 43510 条 / 3.4MB），
 * 全量塞给浏览器会卡死，所以按时间分桶均匀抽样：每个时间桶保留点赞靠前的若干条，
 * 保证整集都有弹幕、又不会在开头堆成一坨。
 */
export function convertComments(
  raw: { count?: number; comments?: RawComment[] } | null,
  limit = 4000
): DanmakuComment[] {
  const list = Array.isArray(raw?.comments) ? raw!.comments! : [];
  const parsed: (DanmakuComment & { like: number })[] = [];
  for (const c of list) {
    const one = parseOne(c);
    if (one) parsed.push(one);
  }
  if (parsed.length === 0) return [];

  parsed.sort((a, b) => a.time - b.time || b.like - a.like);
  if (parsed.length <= limit) {
    return parsed.map(({ text, time, color, mode }) => ({ text, time, color, mode }));
  }

  const maxTime = Math.max(parsed[parsed.length - 1].time, 1);
  const buckets = Math.min(400, Math.max(1, Math.floor(limit / 4)));
  const perBucket = Math.max(1, Math.floor(limit / buckets));
  const counts = new Array<number>(buckets).fill(0);
  const out: DanmakuComment[] = [];

  for (const c of parsed) {
    const b = Math.min(buckets - 1, Math.floor((c.time / maxTime) * buckets));
    if (counts[b] >= perBucket) continue;
    counts[b] += 1;
    out.push({ text: c.text, time: c.time, color: c.color, mode: c.mode });
    if (out.length >= limit) break;
  }
  return out;
}
