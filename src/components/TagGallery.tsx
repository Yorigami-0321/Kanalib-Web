import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { tierUrl } from '../lib/assetUrl';
import { displayTag, formatCount } from '../lib/format';
import type { TierPaths } from '../source/types';
import './taggallery.css';

export interface TagEntry {
  name: string;
  category: string;
  categoryKey: string;
  count: number;
  coverId?: string;
  /** 最多 3 张代表封面，悬停时平滑轮播窥视。 */
  coverIds?: string[];
}

export interface TagGalleryProps {
  entries: TagEntry[];
  paths: TierPaths;
  loading: boolean;
  onOpenTag: (tag: string) => void;
}

interface Section {
  key: string;
  label: string;
  entries: TagEntry[];
}

type TagSort = 'count' | 'name';

const CATEGORY_ORDER = ['general', 'character', 'copyright', 'artist', 'manual', 'style', 'meta', 'rating'];
const PAGE_BATCH = 72;

function categoryRank(key: string): number {
  const index = CATEGORY_ORDER.indexOf(key);
  return index < 0 ? CATEGORY_ORDER.length : index;
}

function groupByCategory(entries: TagEntry[], sortMode: TagSort): Section[] {
  const map = new Map<string, Section>();
  for (const entry of entries) {
    const key = entry.categoryKey || 'other';
    const existing = map.get(key);
    if (existing) existing.entries.push(entry);
    else map.set(key, { key, label: entry.category || '其他', entries: [entry] });
  }
  const sections = [...map.values()];
  for (const section of sections) {
    section.entries.sort((left, right) =>
      sortMode === 'name'
        ? left.name.localeCompare(right.name, 'zh-Hans-CN')
        : right.count - left.count || left.name.localeCompare(right.name, 'zh-Hans-CN'),
    );
  }
  return sections.sort(
    (left, right) =>
      categoryRank(left.key) - categoryRank(right.key) || right.entries.length - left.entries.length,
  );
}

/** 标签卡的 roving 焦点：方向键交给网格里几何上最近的卡。 */
function focusTagNeighbor(event: ReactKeyboardEvent<HTMLButtonElement>): boolean {
  const key = event.key;
  if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'ArrowUp' && key !== 'ArrowDown') {
    return false;
  }
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  const current = event.currentTarget;
  const rect = current.getBoundingClientRect();
  const centerX = rect.left + rect.width / 2;
  const centerY = rect.top + rect.height / 2;
  const cards = Array.from(document.querySelectorAll<HTMLElement>('.tagcard'));
  let best: { card: HTMLElement; score: number } | null = null;

  for (const card of cards) {
    if (card === current) continue;
    const box = card.getBoundingClientRect();
    if (box.width === 0 && box.height === 0) continue;
    const cardX = box.left + box.width / 2;
    const cardY = box.top + box.height / 2;
    const dx = cardX - centerX;
    const dy = cardY - centerY;
    let primary = 0;
    let secondary = 0;
    switch (key) {
      case 'ArrowRight':
        if (dx <= 4) continue;
        primary = dx;
        secondary = Math.abs(dy);
        break;
      case 'ArrowLeft':
        if (dx >= -4) continue;
        primary = -dx;
        secondary = Math.abs(dy);
        break;
      case 'ArrowDown':
        if (dy <= 4) continue;
        primary = dy;
        secondary = Math.abs(dx);
        break;
      case 'ArrowUp':
        if (dy >= -4) continue;
        primary = -dy;
        secondary = Math.abs(dx);
        break;
    }
    const score = primary + secondary * 0.6;
    if (!best || score < best.score) best = { card, score };
  }

  if (!best) return false;
  event.preventDefault();
  event.stopPropagation();
  best.card.focus({ preventScroll: true });
  return true;
}

interface CoverCardProps {
  id: string;
  label: string;
  count: number;
  coverId?: string;
  coverIds?: string[];
  paths: TierPaths;
  animate: boolean;
  delayMs: number;
  tabIndex: number;
  onFocus: () => void;
  onKeyDown?: (event: ReactKeyboardEvent<HTMLButtonElement>) => void;
  onClick: () => void;
}

export function CoverCard({
  id,
  label,
  count,
  coverId,
  coverIds,
  paths,
  animate,
  delayMs,
  tabIndex,
  onFocus,
  onKeyDown,
  onClick,
}: CoverCardProps) {
  const pool = useMemo(() => {
    const list = coverIds && coverIds.length > 0 ? coverIds : coverId ? [coverId] : [];
    return list.slice(0, 3);
  }, [coverId, coverIds]);
  const [peekIndex, setPeekIndex] = useState(0);
  const [hovering, setHovering] = useState(false);

  useEffect(() => {
    if (!hovering || pool.length <= 1) {
      setPeekIndex(0);
      return;
    }
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const timer = window.setInterval(() => {
      setPeekIndex((idx) => (idx + 1) % pool.length);
    }, 1150);
    return () => window.clearInterval(timer);
  }, [hovering, pool.length]);

  const activeCover = pool[peekIndex] ?? pool[0];

  return (
    <button
      type="button"
      className={'tagcard' + (animate ? ' tagcard--enter' : '')}
      style={animate ? { animationDelay: delayMs + 'ms' } : undefined}
      data-tag={id}
      onClick={onClick}
      onFocus={onFocus}
      onKeyDown={onKeyDown}
      onMouseEnter={() => setHovering(true)}
      onMouseLeave={() => setHovering(false)}
      tabIndex={tabIndex}
      title={label + ' · ' + formatCount(count) + ' 张'}
    >
      {activeCover ? (
        <img
          className="tagcard__img"
          src={tierUrl(paths, 't256', activeCover)}
          alt={label}
          loading="lazy"
          decoding="async"
          draggable={false}
        />
      ) : (
        <span className="tagcard__blank" aria-hidden="true" />
      )}
      {pool.length > 1 ? (
        <span className="tagcard__pips" aria-hidden="true">
          {pool.map((cid, idx) => (
            <i key={cid} className={idx === peekIndex ? 'is-on' : undefined} />
          ))}
        </span>
      ) : null}
      <span className="tagcard__shade" aria-hidden="true" />
      <span className="tagcard__body">
        <span className="tagcard__name">{label}</span>
        <span className="tagcard__meta">{formatCount(count)} 张</span>
      </span>
    </button>
  );
}

/**
 * 第一层：标签总览。支持真分类筛选、按数量/字母排序、渐进分批挂载与多图悬停窥视。
 */
export function TagGallery({ entries, paths, loading, onOpenTag }: TagGalleryProps) {
  const [query, setQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<string>('all');
  const [sortMode, setSortMode] = useState<TagSort>('count');
  const [activeName, setActiveName] = useState<string | null>(null);
  const [limit, setLimit] = useState(PAGE_BATCH);
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  const normalizedQuery = query.trim().toLowerCase();
  const allSections = useMemo(() => groupByCategory(entries, sortMode), [entries, sortMode]);

  const sections = useMemo(() => {
    let source = entries;
    if (activeCategory !== 'all') {
      source = source.filter((entry) => (entry.categoryKey || 'other') === activeCategory);
    }
    if (normalizedQuery) {
      source = source.filter((entry) => {
        const label = displayTag(entry.name).toLowerCase();
        return (
          label.includes(normalizedQuery) ||
          entry.name.toLowerCase().includes(normalizedQuery) ||
          entry.category.toLowerCase().includes(normalizedQuery) ||
          entry.categoryKey.toLowerCase().includes(normalizedQuery)
        );
      });
    }
    return groupByCategory(source, sortMode);
  }, [entries, activeCategory, normalizedQuery, sortMode]);

  const filteredCount = useMemo(
    () => sections.reduce((sum, section) => sum + section.entries.length, 0),
    [sections],
  );

  // 切换筛选条件时回到首屏批次数，保证瞬间响应。
  useEffect(() => {
    setLimit(PAGE_BATCH);
  }, [activeCategory, normalizedQuery, sortMode]);

  // 视口渐进加载剩余标签卡，避免 2,000+ DOM 一次全量挂载。
  useEffect(() => {
    if (limit >= filteredCount) return;
    const node = sentinelRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (hits) => {
        if (hits.some((entry) => entry.isIntersecting)) {
          setLimit((cur) => Math.min(filteredCount, cur + PAGE_BATCH));
        }
      },
      { rootMargin: '600px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [limit, filteredCount]);

  // 将各段按全局预算 limit 切片渲染
  const visibleSections = useMemo(() => {
    let remaining = limit;
    const out: Section[] = [];
    for (const section of sections) {
      if (remaining <= 0) break;
      const sliced = section.entries.slice(0, remaining);
      remaining -= sliced.length;
      out.push({ ...section, entries: sliced });
    }
    return out;
  }, [sections, limit]);

  const flatNames = useMemo(
    () => visibleSections.flatMap((section) => section.entries.map((entry) => entry.name)),
    [visibleSections],
  );
  const rovingName = activeName && flatNames.includes(activeName) ? activeName : flatNames[0] ?? null;

  return (
    <section className={loading ? 'tags tags--loading' : 'tags'} aria-busy={loading || undefined}>
      <header className="tags__head">
        <h1 className="tags__title">标签</h1>
        <p className="tags__sub">
          {loading ? '正在整理整个库…' : formatCount(entries.length) + ' 个标签'}
        </p>
      </header>

      <div className="tags__tools">
        <label className="tags__search">
          <span className="sr-only">筛选标签</span>
          <input
            type="search"
            value={query}
            placeholder="筛选标签、角色、作品…"
            aria-label="筛选标签"
            disabled={loading}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <div className="tags__sort" role="group" aria-label="标签排序">
          <button
            type="button"
            className={'tags__sort-btn' + (sortMode === 'count' ? ' is-on' : '')}
            onClick={() => setSortMode('count')}
          >
            按张数
          </button>
          <button
            type="button"
            className={'tags__sort-btn' + (sortMode === 'name' ? ' is-on' : '')}
            onClick={() => setSortMode('name')}
          >
            按名称
          </button>
        </div>
        <p className="tags__filter-count" aria-live="polite">
          {normalizedQuery || activeCategory !== 'all'
            ? `匹配 ${formatCount(filteredCount)} 个`
            : `共 ${formatCount(entries.length)} 个`}
        </p>
        {normalizedQuery || activeCategory !== 'all' ? (
          <button
            type="button"
            className="ghost tags__clear"
            onClick={() => {
              setQuery('');
              setActiveCategory('all');
            }}
          >
            重置
          </button>
        ) : null}
        {allSections.length > 1 ? (
          <div className="tags__anchors" role="tablist" aria-label="标签类别筛选">
            <button
              type="button"
              role="tab"
              aria-selected={activeCategory === 'all'}
              className={'tags__anchor' + (activeCategory === 'all' ? ' is-on' : '')}
              onClick={() => setActiveCategory('all')}
            >
              全部
              <span>{formatCount(entries.length)}</span>
            </button>
            {allSections.map((section) => (
              <button
                key={section.key}
                type="button"
                role="tab"
                aria-selected={activeCategory === section.key}
                className={'tags__anchor' + (activeCategory === section.key ? ' is-on' : '')}
                onClick={() =>
                  setActiveCategory((cur) => (cur === section.key ? 'all' : section.key))
                }
              >
                {section.label}
                <span>{formatCount(section.entries.length)}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {visibleSections.map((section, sectionIndex) => {
        const headingId = 'tags-group-' + section.key;
        return (
          <section className="tags__group" key={section.key} aria-labelledby={headingId}>
            <div className="tags__group-head">
              <h2 className="tags__group-title" id={headingId}>
                {section.label}
              </h2>
              <span className="tags__group-rule" aria-hidden="true" />
              <span className="tags__group-count">
                {formatCount(
                  sections.find((s) => s.key === section.key)?.entries.length ?? section.entries.length,
                )}{' '}
                个
              </span>
            </div>
            <div className="tags__grid">
              {section.entries.map((entry, index) => {
                const animate = sectionIndex === 0 && index < 36;
                return (
                  <CoverCard
                    key={entry.name}
                    id={entry.name}
                    label={displayTag(entry.name)}
                    count={entry.count}
                    coverId={entry.coverId}
                    coverIds={entry.coverIds}
                    paths={paths}
                    animate={animate}
                    delayMs={Math.min(280, index * 18)}
                    tabIndex={entry.name === rovingName ? 0 : -1}
                    onFocus={() => setActiveName(entry.name)}
                    onKeyDown={focusTagNeighbor}
                    onClick={() => onOpenTag(entry.name)}
                  />
                );
              })}
            </div>
          </section>
        );
      })}

      {limit < filteredCount ? (
        <div className="tags__more" ref={sentinelRef}>
          <button
            type="button"
            className="ghost"
            onClick={() => setLimit((cur) => Math.min(filteredCount, cur + PAGE_BATCH))}
          >
            加载更多（已显示 {formatCount(limit)} / {formatCount(filteredCount)}）
          </button>
        </div>
      ) : null}

      {!loading && entries.length > 0 && sections.length === 0 ? (
        <div className="tags__empty">
          没有匹配的标签。
          <div className="tags__empty-actions">
            <button
              type="button"
              className="ghost"
              onClick={() => {
                setQuery('');
                setActiveCategory('all');
              }}
            >
              清除筛选
            </button>
          </div>
        </div>
      ) : null}

      {!loading && entries.length === 0 ? <p className="tags__empty">这个库里还没有标签。</p> : null}
    </section>
  );
}
