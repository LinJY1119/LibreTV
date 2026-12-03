import fs from 'node:fs';
import { guardRequest } from '@/lib/api-guard';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  buildTitleCandidates,
  pickAnimeId,
  pickEpisodeId,
  convertComments,
  type AnimeItem,
  type EpisodeItem,
  type DanmakuComment,
} from '@/lib/danmaku';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
/** 冷启动 + 多平台检索可能较慢，给足 60s（EdgeOne 函数上限 120s） */
export const maxDuration = 60;

// danmu_api 自带「1 分钟 3 次」限流；本接口一次请求内要连调 search / bangumi / comment，
// 片名重试还会再调几轮，必须关掉。模块加载时先写 process.env，调用时再显式传一份 env。
if (process.env.RATE_LIMIT_MAX_REQUESTS == null) {
  process.env.RATE_LIMIT_MAX_REQUESTS = '0';
}

/** 预打包的单文件引擎：内联了 danmu_api 及其全部 npm 依赖，不依赖产物里的 node_modules */
function resolveWorkerUrl(): string {
  const rel = 'vendor/danmu-api/worker.bundle.mjs';
  const relNm = 'node_modules/danmu-api-vendor/worker.bundle.mjs';
  const candidates: string[] = [
    path.join(process.cwd(), rel),
    path.join(process.cwd(), relNm),
  ];
  // EdgeOne 函数的 cwd 不保证是产物根目录；编译后的 route.js 位于
  // <root>/.next/server/app/api/danmaku/，从模块目录逐层向上找 <root>/vendor。
  let dir = __dirname;
  for (let i = 0; i < 8; i += 1) {
    candidates.push(path.join(dir, rel), path.join(dir, relNm));
    dir = path.dirname(dir);
  }
  for (const p of candidates) {
    if (fs.existsSync(p)) return pathToFileURL(p).href;
  }
  throw new Error(
    `弹幕引擎文件缺失 cwd=${process.cwd()} dirname=${__dirname} tried=${candidates.slice(0, 6).join(',')}`
  );
}
type EngineModule = {
  handleRequestWithTrace: (
    req: Request,
    env: Record<string, string | undefined>,
    deployPlatform: string,
    clientIp: string
  ) => Promise<Response>;
};

let enginePromise: Promise<EngineModule> | null = null;
let engineError = '';
function getEngine(): Promise<EngineModule> {
  if (!enginePromise) {
    enginePromise = (async () => {
      const url = resolveWorkerUrl();
      return (await import(/* webpackIgnore: true */ url)) as EngineModule;
    })().catch((e: unknown) => {
      engineError = e instanceof Error ? e.message : String(e);
      throw e;
    });
  }
  return enginePromise;
}

/** 进程内调用 danmu_api 的接口；单次请求里多次调用共享其内存缓存，不依赖外部 Redis */
async function callEngine<T>(apiPath: string, timeoutMs = 20000): Promise<T | null> {
  const { handleRequestWithTrace } = await getEngine();
  const env: Record<string, string | undefined> = {
    ...process.env,
    RATE_LIMIT_MAX_REQUESTS: '0',
  };
  const req = new Request(`https://localhost${apiPath}`, { method: 'GET' });

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const res = await Promise.race([
      handleRequestWithTrace(req, env, 'edgeone', '0.0.0.0'),
      new Promise<Response>((_, reject) => {
        timer = setTimeout(() => reject(new Error('engine timeout')), timeoutMs);
      }),
    ]);
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch (e) {
    engineError = e instanceof Error ? e.message : String(e);
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

interface DanmakuPayload {
  comments: DanmakuComment[];
  matched: boolean;
  title?: string;
  animeId?: number;
  episodeId?: number;
  total?: number;
  reason?: string;
}

/** 命中结果由 CDN 共享缓存一天；未命中只缓存 5 分钟，方便上游恢复后重试 */
function jsonResponse(payload: DanmakuPayload, matched: boolean): Response {
  const cc = matched
    ? 'public, s-maxage=86400, stale-while-revalidate=3600'
    : 'public, s-maxage=300, stale-while-revalidate=60';
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': cc,
      'CDN-Cache-Control': cc,
    },
  });
}

export async function GET(request: Request): Promise<Response> {
  // 与其余业务接口同一把尺子：未登录不得触发这条最长 60s、内部多轮上游检索的调用
  const guarded = guardRequest(request);
  if (guarded) return guarded;
  const sp = new URL(request.url).searchParams;
  const title = (sp.get('title') || '').trim();
  const index = Math.max(1, Math.min(1000, Number.parseInt(sp.get('index') || '1', 10) || 1));
  const count = Math.max(0, Number.parseInt(sp.get('count') || '0', 10) || 0);
  const name = (sp.get('name') || '').trim();
  const limit = Math.max(200, Math.min(8000, Number.parseInt(sp.get('limit') || '4000', 10) || 4000));

  if (!title) {
    return jsonResponse({ comments: [], matched: false, reason: '缺少片名' }, false);
  }

  // 引擎加载失败时把原因带出来，避免出现「静默返回空弹幕」无从排查
  try {
    await getEngine();
  } catch {
    return jsonResponse(
      { comments: [], matched: false, reason: `引擎加载失败: ${engineError}` },
      false
    );
  }

  // 片名三次重试（完整 → 去年份/季数 → 只留中文），是匹配率的关键
  for (const candidate of buildTitleCandidates(title)) {
    try {
      const search = await callEngine<{ animes?: AnimeItem[] }>(
        `/api/v2/search/anime?keyword=${encodeURIComponent(candidate)}`
      );
      const animes = Array.isArray(search?.animes) ? search!.animes! : [];
      if (animes.length === 0) continue;

      const animeId = pickAnimeId(animes, candidate, count);
      if (animeId == null) continue;

      const detail = await callEngine<{ bangumi?: { episodes?: EpisodeItem[] } }>(
        `/api/v2/bangumi/${animeId}`
      );
      const episodeId = pickEpisodeId(detail, index, name);
      if (episodeId == null) continue;

      const raw = await callEngine<{ count?: number; comments?: unknown[] }>(
        `/api/v2/comment/${episodeId}?format=json`
      );
      const comments = convertComments(raw as Parameters<typeof convertComments>[0], limit);
      if (comments.length === 0) continue;

      return jsonResponse(
        {
          comments,
          matched: true,
          title: candidate,
          animeId,
          episodeId,
          total: raw?.count ?? comments.length,
        },
        true
      );
    } catch {
      // 单个候选失败继续下一个，整轮都失败也不影响播放
      continue;
    }
  }

  return jsonResponse(
    {
      comments: [],
      matched: false,
      reason: engineError ? `未匹配到弹幕: ${engineError}` : '未匹配到弹幕',
    },
    false
  );
}
