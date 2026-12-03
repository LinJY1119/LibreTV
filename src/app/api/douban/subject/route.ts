import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { fetchDoubanSubject, isDoubanSubjectId } from '@/lib/douban-subject';

export const runtime = 'nodejs';

/** 豆瓣条目详情（简介 + 热门短评），首页推荐卡片的详情弹窗用 */
export async function GET(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  const id = new URL(req.url).searchParams.get('id') || '';
  if (!isDoubanSubjectId(id)) return NextResponse.json({ error: '无效的豆瓣条目' }, { status: 400 });

  try {
    return NextResponse.json(await fetchDoubanSubject(id));
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : '豆瓣详情获取失败' }, { status: 502 });
  }
}
