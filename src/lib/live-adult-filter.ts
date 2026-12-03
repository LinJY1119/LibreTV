/**
 * 直播频道成人内容过滤。
 *
 * 直播源的成人频道通常写在频道名或 group-title 上（分类标识），
 * 与点播侧按影片分类过滤的词表不完全通用，所以单独做一层，
 * 只使用「分类级」标识，避免把「社会福利」「cosplay」这类正常频道误杀。
 *
 * 生效位置：m3u 解析时（src/lib/m3u-parser.ts）直接丢弃命中项，
 * 以及直播页聚合列表时（src/app/live/page.tsx）再做一次兜底，
 * 保证无论来自订阅配置还是缓存的旧列表，频道都不会出现在界面上。
 */

/** 中英文分类标识，统一小写后做子串匹配 */
const LIVE_MARKERS = [
  '成人', '18+', '18禁', '限制级', '情色', '伦理片', '福利片',
  '里番', '无码', '有码', 'xxx', 'adult', 'erotic', 'hentai',
];

/** 英文标识用词边界匹配，避免地名等被误伤 */
const LIVE_EN_RE = /\b(?:adult|adults|xxx|18\+|erotic|hentai)\b/i;

export interface AdultCheckable {
  name?: string;
  group?: string;
  tvgId?: string;
  rawName?: string;
}

/** 命中任一成人分类标识即判定为需要过滤的频道 */
export function isAdultLiveChannel(channel: AdultCheckable): boolean {
  const text = [channel.name, channel.group, channel.tvgId, channel.rawName]
    .filter((v): v is string => Boolean(v))
    .join(' ')
    .toLowerCase();
  if (!text) return false;
  if (LIVE_MARKERS.some((k) => text.includes(k))) return true;
  return LIVE_EN_RE.test(text);
}

export function filterAdultLiveChannels<T extends AdultCheckable>(list: T[]): T[] {
  return list.filter((item) => !isAdultLiveChannel(item));
}
