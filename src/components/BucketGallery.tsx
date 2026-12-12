import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { formatCount } from '../lib/format';
import type { TierPaths } from '../source/types';
import { CoverCard } from './TagGallery';
import './taggallery.css';

export interface BucketEntry {
  key: string;
  label: string;
  count: number;
  coverId?: string;
  coverIds?: string[];
  href: string;
}

export interface BucketGalleryProps {
  title: string;
  subtitle?: string;
  entries: BucketEntry[];
  paths: TierPaths;
  loading: boolean;
  emptyText: string;
  /** 空态动作（回首页等）；由 App 给出，保持按钮可键盘触发。 */
  emptyAction?: ReactNode;
  onOpen: (href: string) => void;
}

/**
 * 收藏 / 分级 / 分组的第一层：与标签总览同一套排版（大名字压在封面上 + 多封面悬停窥视），
 * 超过 12 项时提供轻量即时过滤。
 */
export function BucketGallery({
  title,
  subtitle,
  entries,
  paths,
  loading,
  emptyText,
  emptyAction,
  onOpen,
}: BucketGalleryProps) {
  const [query, setQuery] = useState('');
  // 跨视图时不能继承上一个桶的筛选词（App 侧还会用 key 兜底）。
  useEffect(() => {
    setQuery('');
  }, [title]);
  const term = query.trim().toLowerCase();
  // 只要有筛选词就保留搜索/清除入口，即使当前只剩 ≤12 项，用户也不会被困在空过滤态。
  const showTools = entries.length > 12 || term.length > 0;
  const visibleEntries = useMemo(() => {
    if (!term) return entries;
    return entries.filter(
      (entry) => entry.label.toLowerCase().includes(term) || entry.key.toLowerCase().includes(term),
    );
  }, [entries, term]);

  return (
    <section className={loading ? 'tags buckets tags--loading' : 'tags buckets'} aria-busy={loading || undefined}>
      <header className="tags__head">
        <h1 className="tags__title">{title}</h1>
        <p className="tags__sub">
          {loading ? '正在整理整个库…' : subtitle ?? formatCount(entries.length) + ' 项'}
        </p>
      </header>

      {showTools ? (
        <div className="tags__tools">
          <label className="tags__search">
            <span className="sr-only">筛选{title}</span>
            <input
              type="search"
              value={query}
              placeholder={`筛选${title}…`}
              aria-label={`筛选${title}`}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <p className="tags__filter-count" aria-live="polite">
            {term ? `匹配 ${formatCount(visibleEntries.length)} 项` : `共 ${formatCount(entries.length)} 项`}
          </p>
          {term ? (
            <button type="button" className="ghost tags__clear" onClick={() => setQuery('')}>
              清除
            </button>
          ) : null}
        </div>
      ) : null}

      {loading ? (
        <p className="tags__empty" role="status">
          正在整理整个库…
        </p>
      ) : visibleEntries.length > 0 ? (
        <div className="tags__grid">
          {visibleEntries.map((entry, index) => (
            <CoverCard
              key={entry.key}
              id={entry.key}
              label={entry.label}
              count={entry.count}
              coverId={entry.coverId}
              coverIds={entry.coverIds}
              paths={paths}
              animate={index < 36}
              delayMs={Math.min(280, index * 18)}
              tabIndex={0}
              onFocus={() => undefined}
              onClick={() => onOpen(entry.href)}
            />
          ))}
        </div>
      ) : (
        <>
          <p className="tags__empty">{term ? `没有匹配的${title}。` : emptyText}</p>
          {term ? (
            <div className="tags__empty-actions">
              <button type="button" className="ghost" onClick={() => setQuery('')}>
                清除筛选
              </button>
            </div>
          ) : emptyAction ? (
            <div className="tags__empty-actions">{emptyAction}</div>
          ) : null}
        </>
      )}
    </section>
  );
}
