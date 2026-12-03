'use client';

/**
 * 首页推荐卡片的详情弹窗：海报、评分、基本信息、简介、豆瓣热门短评，底部「搜索播放」。
 * 手机上是底部抽屉，电脑上是右侧抽屉。豆瓣数据由 /api/douban/subject 服务端获取。
 */
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Drawer } from './drawer';
import { SmartImage } from './smart-image';
import { Spinner } from './states';
import { api } from '@/lib/client-api';
import { useAppStore } from '@/lib/store';
import { cn } from '@/lib/utils';
import type { DoubanItem } from '@/lib/types';

export function DoubanDetail({
  item,
  onClose,
  onPick,
}: {
  item: DoubanItem | null;
  onClose: () => void;
  onPick: (title: string) => void;
}) {
  const imageProxyMode = useAppStore((s) => s.imageProxyMode);
  const customImageProxy = useAppStore((s) => s.customImageProxy);
  const [expanded, setExpanded] = useState(false);
  const [coverFailed, setCoverFailed] = useState(false);
  const id = item?.id ?? '';

  useEffect(() => {
    setExpanded(false);
    setCoverFailed(false);
  }, [id]);

  const query = useQuery({
    queryKey: ['douban-subject', id],
    queryFn: ({ signal }) => api.doubanSubject(id, signal),
    enabled: Boolean(item),
    staleTime: 60 * 60 * 1000,
    retry: 1,
  });
  const d = query.data;
  const title = d?.title ?? item?.title ?? '';
  const cover = d?.cover || item?.cover;
  const rating = d?.rating ?? item?.rating;

  const meta = d
    ? [
        d.year,
        d.countries.join(' / '),
        d.genres.join(' / '),
        d.episodes ? `${d.episodes} 集` : d.duration,
      ].filter(Boolean)
    : [];

  return (
    <Drawer
      open={Boolean(item)}
      onClose={onClose}
      title={title || '详情'}
      width="max-w-lg"
      mobileFull
      resetScrollKey={id}
      footer={
        <div className="flex items-center justify-between gap-3">
          <a
            href={`https://movie.douban.com/subject/${id}/`}
            target="_blank"
            rel="noreferrer"
            className="text-xs text-faint hover:text-accent"
          >
            在豆瓣查看
          </a>
          <button
            type="button"
            className="btn-primary btn-sm"
            onClick={() => {
              onClose();
              onPick(title);
            }}
          >
            搜索播放
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="flex gap-3">
          <div className="w-24 shrink-0 aspect-[2/3] rounded-lg overflow-hidden bg-chip">
            {cover && !coverFailed && (
              <SmartImage
                url={cover}
                mode={imageProxyMode}
                customProxy={customImageProxy}
                alt={title}
                className="w-full h-full object-cover"
                loading="eager"
                onExhausted={() => setCoverFailed(true)}
              />
            )}
          </div>
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex items-baseline gap-2">
              {rating ? (
                <span className="text-2xl font-semibold text-warning">{rating}</span>
              ) : (
                <span className="text-sm text-faint">暂无评分</span>
              )}
              {d?.ratingCount ? <span className="text-xs text-faint">{d.ratingCount.toLocaleString()} 人评价</span> : null}
            </div>
            {meta.length > 0 && <p className="text-xs text-muted">{meta.join(' · ')}</p>}
            {d && d.directors.length > 0 && (
              <p className="text-xs text-faint line-clamp-1">导演：{d.directors.join(' / ')}</p>
            )}
            {d && d.actors.length > 0 && <p className="text-xs text-faint line-clamp-2">主演：{d.actors.join(' / ')}</p>}
          </div>
        </div>

        {query.isLoading ? (
          <div className="py-8 flex justify-center">
            <Spinner />
          </div>
        ) : query.isError || !d ? (
          <div className="text-center text-sm text-faint py-6">
            <p>豆瓣详情加载失败</p>
            <button type="button" className="btn-ghost btn-sm mt-2" onClick={() => void query.refetch()}>
              重试
            </button>
          </div>
        ) : (
          <>
            <section>
              <h3 className="text-sm font-medium text-content mb-1.5">简介</h3>
              {d.intro ? (
                <>
                  <p className={cn('text-sm text-muted leading-relaxed whitespace-pre-line', !expanded && 'line-clamp-5')}>
                    {d.intro}
                  </p>
                  {d.intro.length > 120 && (
                    <button
                      type="button"
                      className="text-xs text-accent mt-1"
                      onClick={() => setExpanded((v) => !v)}
                    >
                      {expanded ? '收起' : '展开'}
                    </button>
                  )}
                </>
              ) : (
                <p className="text-sm text-faint">暂无简介</p>
              )}
            </section>

            <section>
              <h3 className="text-sm font-medium text-content mb-1.5">豆瓣热门短评</h3>
              {d.comments.length === 0 ? (
                <p className="text-sm text-faint">暂无短评</p>
              ) : (
                <ul className="space-y-2.5">
                  {d.comments.map((c, i) => (
                    <li key={i} className="rounded-lg bg-chip p-2.5">
                      <div className="flex items-center gap-2 text-xs text-faint">
                        <span className="text-muted truncate">{c.user}</span>
                        {c.stars ? (
                          <span className="text-warning" aria-label={`${c.stars} 星`}>
                            {'★'.repeat(c.stars)}
                            <span className="text-faint/50">{'★'.repeat(5 - c.stars)}</span>
                          </span>
                        ) : null}
                        <span className="ml-auto shrink-0">{c.votes.toLocaleString()} 有用</span>
                      </div>
                      <p className="text-sm text-content mt-1 leading-relaxed break-words">{c.text}</p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </div>
    </Drawer>
  );
}
