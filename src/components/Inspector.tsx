import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { paletteOf } from '../lib/accent';
import { originalUrl, tierUrl } from '../lib/assetUrl';
import {
  categoryLabel,
  displayGroup,
  displayTag,
  formatCount,
  formatDateTime,
  formatSize,
  formatStars,
  ratingLabel,
} from '../lib/format';
import { detailHref } from '../lib/router';
import { groupTags, heroTitleOf, relatedOf } from '../lib/itemDetail';
import type { TierPaths, WallItem } from '../source/types';
import './inspector.css';

const COLLAPSED_TAGS = 18;
const COLLAPSED_PER_GROUP = 6;
const TAGS_EXPANDED_KEY = 'kanalib.inspector.tags-expanded';
const PRIMARY_TAG_CATEGORIES = new Set(['general', 'character', 'copyright', 'artist', 'manual']);

export interface InspectorProps {
  item: WallItem;
  items: readonly WallItem[];
  paths: TierPaths;
  /** API 模式：原图不能走静态 `data/o/`。 */
  apiMode?: boolean;
  /** API 模式且服务端开启签名回源时，原图入口指向 `/api/items/{id}/original`。 */
  originalProxy?: boolean;
  /** 关闭抽屉：scrim 点击、右上角 ✕、Esc 都走这里。 */
  onClose: () => void;
  onBack?: () => void;
  onTagClick: (tag: string) => void;
  onRatingClick?: (rating: string) => void;
  onGroupClick?: (group: string) => void;
  onSimilar: (id: string) => void;
  /** 退出窗口：收起时先播 200ms 离场动画再卸载（Sidebar 驱动）。 */
  leaving?: boolean;
}

/**
 * 信息抽屉：默认收起，打开时覆盖在图上（桌面右侧 / 窄屏底部）。
 * 标题用 Hero 标题，原始文件名降级成副标题；scrim 点击即收起。
 */
export function Inspector({
  item,
  items,
  paths,
  apiMode = false,
  originalProxy = false,
  onClose,
  onBack,
  onTagClick,
  onRatingClick,
  onGroupClick,
  onSimilar,
  leaving = false,
}: InspectorProps) {
  const [expanded, setExpanded] = useState(() => {
    try {
      return localStorage.getItem(TAGS_EXPANDED_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [copied, setCopied] = useState(false);
  const [copiedTags, setCopiedTags] = useState(false);
  const [copiedHex, setCopiedHex] = useState<string | null>(null);
  // 色板与 item.id 绑定：切图时旧图的颜色不能在首帧冒充新图。
  const [palette, setPalette] = useState<{ id: string; colors: string[] }>({ id: '', colors: [] });
  const copyTimer = useRef(0);
  const tagsCopyTimer = useRef(0);
  const hexCopyTimer = useRef(0);
  const shellRef = useRef<HTMLElement | null>(null);
  const restoreFocus = useRef<HTMLElement | null>(null);
  useEffect(
    () => () => {
      window.clearTimeout(copyTimer.current);
      window.clearTimeout(tagsCopyTimer.current);
      window.clearTimeout(hexCopyTimer.current);
    },
    [],
  );
  useEffect(() => {
    let alive = true;
    const id = item.id;
    setCopiedHex(null);
    setPalette({ id, colors: [] });
    void paletteOf(id, tierUrl(paths, 't256', id)).then((colors) => {
      if (alive) setPalette({ id, colors });
    });
    return () => {
      alive = false;
    };
  }, [item.id, paths]);
  useEffect(() => {
    restoreFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    shellRef.current?.querySelector<HTMLElement>('.inspector__close')?.focus({ preventScroll: true });
    return () => {
      const previous = restoreFocus.current;
      if (previous && document.contains(previous)) previous.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem(TAGS_EXPANDED_KEY, String(expanded));
    } catch {
      /* localStorage 不可用时只保留本次会话状态 */
    }
  }, [expanded]);

  const copyHex = async (hex: string) => {
    try {
      await navigator.clipboard.writeText(hex.toUpperCase());
      setCopiedHex(hex);
      window.clearTimeout(hexCopyTimer.current);
      hexCopyTimer.current = window.setTimeout(() => setCopiedHex(null), 1500);
    } catch {
      setCopiedHex(null);
    }
  };

  const copyAllTags = async () => {
    try {
      const text = item.tags
        .filter((tag) => tag[1] !== 'rating')
        .map((tag) => tag[0])
        .join(', ');
      if (!text) return;
      await navigator.clipboard.writeText(text);
      setCopiedTags(true);
      window.clearTimeout(tagsCopyTimer.current);
      tagsCopyTimer.current = window.setTimeout(() => setCopiedTags(false), 1600);
    } catch {
      setCopiedTags(false);
    }
  };

  const copyLink = async () => {
    try {
      const link = new URL(detailHref(item.id), window.location.href).href;
      await navigator.clipboard.writeText(link);
      setCopied(true);
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      /* 浏览器拒绝（非用户手势/权限）时保持原状 */
    }
  };

  // 抽屉视觉上是遮罩层：Tab 在抽屉内环回，关闭后把焦点还给打开它的控件。
  const trapFocus = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Tab') return;
    const node = shellRef.current;
    if (!node) return;
    const focusables = [
      ...node.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])'),
    ].filter((el) => el.offsetParent !== null);
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  // 分级已经在元信息行展示，`rating:g` chip 不再重复；其余分组按类别展示。
  const groups = groupTags(item).filter((group) => group.category !== 'rating');
  const primaryGroups = groups.filter((group) => PRIMARY_TAG_CATEGORIES.has(group.category));
  const moreGroups = groups.filter((group) => !PRIMARY_TAG_CATEGORIES.has(group.category));
  // 先 pHash，没有 ≤12 的邻居时回退同标签/同分组；null 时整块不渲染。
  const related = useMemo(() => relatedOf(item, items), [item, items]);
  const relatedLabel = !related
    ? ''
    : related.kind === 'tag'
      ? '相关作品'
      : related.kind === 'group'
        ? '同分组'
        : '相似';
  const original = originalUrl(paths, item, apiMode, originalProxy);
  const totalTags = groups.reduce((sum, group) => sum + group.tags.length, 0);
  const primaryTotal = primaryGroups.reduce((sum, group) => sum + group.tags.length, 0);
  const moreTotal = moreGroups.reduce((sum, group) => sum + group.tags.length, 0);

  let remaining = COLLAPSED_TAGS;
  const collapsedGroups = primaryGroups
    .map((group) => {
      const take = Math.min(COLLAPSED_PER_GROUP, remaining, group.tags.length);
      remaining -= take;
      return {
        ...group,
        tags: group.tags.slice(0, Math.max(0, take)),
        hidden: Math.max(0, group.tags.length - take),
      };
    })
    .filter((group) => group.tags.length > 0);
  const visibleGroups: (typeof primaryGroups[number] & { hidden?: number })[] = expanded
    ? primaryGroups
    : collapsedGroups;

  // 色板只在 id 匹配时展示，避免切图首帧闪出上一张的颜色。
  const paletteColors = palette.id === item.id ? palette.colors : [];
  const activeCopiedHex = palette.id === item.id ? copiedHex : null;

  return (
    <>
      {/* 覆盖遮罩：盖住图面，点一下就收起抽屉。抽屉本身浮在遮罩之上。 */}
      <div
        className={'inspector__scrim' + (leaving ? ' is-leaving' : '')}
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        className={'inspector' + (leaving ? ' inspector--leave' : '')}
        aria-label="图片信息"
        role="dialog"
        aria-modal="true"
        aria-labelledby="inspector-title"
        ref={shellRef}
        onKeyDown={trapFocus}
      >
      <div className="inspector__scroll" id="inspector-body">
        <header className="inspector__head">
          <div>
            <p className="inspector__eyebrow">详情</p>
            <h2 className="inspector__title" id="inspector-title">{heroTitleOf(item)}</h2>
            <p className="inspector__filename" title={item.n}>{item.n}</p>
          </div>
          <button type="button" className="inspector__close" onClick={onClose} title="关闭信息" aria-label="关闭信息">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12" />
              <path d="M18 6 6 18" />
            </svg>
          </button>
        </header>

        <dl className="inspector__meta">
          <dt>尺寸</dt>
          <dd>{formatSize(item.w, item.h)}</dd>
          <dt>日期</dt>
          <dd>{formatDateTime(item.mtime)}</dd>
          <dt>分级</dt>
          <dd>
            {onRatingClick && item.rt ? (
              <button
                type="button"
                className="inspector__meta-link"
                onClick={() => onRatingClick(item.rt)}
              >
                {ratingLabel(item.rt)}
              </button>
            ) : (
              ratingLabel(item.rt)
            )}
          </dd>
          <dt>星级</dt>
          <dd>{formatStars(item.st)}</dd>
          <dt>分组</dt>
          <dd>
            {onGroupClick && item.group ? (
              <button
                type="button"
                className="inspector__meta-link"
                onClick={() => onGroupClick(item.group!)}
              >
                {displayGroup(item.group)}
              </button>
            ) : (
              displayGroup(item.group ?? '')
            )}
          </dd>
          <dt>标签</dt>
          <dd>{formatCount(totalTags)} 个</dd>
        </dl>

        {paletteColors.length > 0 ? (
          <section className="inspector__section" aria-labelledby="inspector-palette">
            <div className="inspector__section-head">
              <h3 id="inspector-palette">色调构成</h3>
              <span className="inspector__palette-hint">
                {activeCopiedHex ? `已复制 ${activeCopiedHex.toUpperCase()}` : '点击色块复制'}
              </span>
            </div>
            <div className="inspector__palette" role="group" aria-label="作品代表色板">
              {paletteColors.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  className={'inspector__swatch' + (activeCopiedHex === hex ? ' is-copied' : '')}
                  style={{ backgroundColor: hex }}
                  title={`复制色值 ${hex.toUpperCase()}`}
                  aria-label={`复制色值 ${hex.toUpperCase()}`}
                  onClick={() => void copyHex(hex)}
                >
                  <span>{hex.toUpperCase()}</span>
                </button>
              ))}
            </div>
          </section>
        ) : null}

        <section className="inspector__section" aria-labelledby="inspector-tags">
          <div className="inspector__section-head">
            <h3 id="inspector-tags">标签</h3>
            {totalTags > 0 ? (
              <button
                type="button"
                className="inspector__copy-tags"
                onClick={() => void copyAllTags()}
              >
                {copiedTags ? '✓ 已复制' : '复制标签'}
              </button>
            ) : null}
          </div>
          {visibleGroups.length > 0 ? (
            <div className="inspector__tags">
              {visibleGroups.map((group) => (
                <div className="inspector__taggroup" key={group.category}>
                  <span className="inspector__taggroup-label">{group.label}</span>
                  <div className="inspector__chips">
                    {group.tags.map((tag) => (
                      <button
                        key={tag.name + '|' + group.category}
                        type="button"
                        className="inspector__chip"
                        title={
                          tag.score > 0
                            ? `${categoryLabel(group.category)} · 置信度 ${Math.round(tag.score * 100)}%`
                            : categoryLabel(group.category)
                        }
                        onClick={() => onTagClick(tag.name)}
                      >
                        {displayTag(tag.name)}
                        {tag.score > 0 ? (
                          <span
                            className="inspector__chip-bar"
                            style={{ transform: `scaleX(${Math.min(1, Math.max(0.1, tag.score))})` }}
                            aria-hidden="true"
                          />
                        ) : null}
                      </button>
                    ))}
                    {!expanded && (group.hidden ?? 0) > 0 ? (
                      <button
                        type="button"
                        className="inspector__chip inspector__chip--more"
                        style={{ cursor: 'pointer' }}
                        aria-label={`展开其余 ${group.hidden ?? 0} 个标签`}
                        onClick={() => setExpanded(true)}
                      >
                        +{group.hidden ?? 0}
                      </button>
                    ) : null}
                  </div>
                </div>
              ))}
              {collapsedGroups.some((group) => (group.hidden ?? 0) > 0) || primaryTotal > COLLAPSED_TAGS ? (
                <button type="button" className="inspector__toggle" onClick={() => setExpanded((value) => !value)}>
                  {expanded ? '收起标签' : `展开 ${primaryTotal} 个标签`}
                </button>
              ) : null}
            </div>
          ) : moreGroups.length === 0 ? (
            <p className="inspector__hint">这张图还没有标签。</p>
          ) : null}
          {moreGroups.length > 0 ? (
            <details className="inspector__more">
              <summary>
                更多标签 <span>{moreTotal} 个</span>
              </summary>
              <div className="inspector__tags">
                {moreGroups.map((group) => (
                  <div className="inspector__taggroup" key={group.category}>
                    <span className="inspector__taggroup-label">{group.label}</span>
                    <div className="inspector__chips">
                      {group.tags.map((tag) => (
                        <button
                          key={tag.name + '|' + group.category}
                          type="button"
                          className="inspector__chip"
                          title={categoryLabel(group.category)}
                          onClick={() => onTagClick(tag.name)}
                        >
                          {displayTag(tag.name)}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </details>
          ) : null}
        </section>

        {related ? (
          <section className="inspector__section" aria-labelledby="inspector-similar">
            <h3 id="inspector-similar">{relatedLabel}</h3>
            {related.kind !== 'phash' ? (
              <p className="inspector__hint">没有足够相近的图片，以下为{relatedLabel}。</p>
            ) : null}
            <div className="inspector__similar">
              {related.items.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className="inspector__similar-item"
                  title={entry.n}
                  aria-label={entry.n}
                  onClick={() => onSimilar(entry.id)}
                >
                  <img
                    src={tierUrl(paths, 't256', entry.id)}
                    alt=""
                    decoding="async"
                    loading="lazy"
                    fetchPriority="low"
                  />
                </button>
              ))}
            </div>
          </section>
        ) : null}
      </div>

      <div className="inspector__actions">
        {onBack ? (
          <button type="button" className="inspector__primary" onClick={onBack}>
            返回列表
          </button>
        ) : null}
        <div className="inspector__secondary">
          <button
            type="button"
            className={'inspector__link inspector__link--button' + (copied ? ' is-done' : '')}
            onClick={copyLink}
            aria-live="polite"
          >
            {copied ? '✓ 已复制链接' : '复制链接'}
          </button>
          <button type="button" className="inspector__link inspector__link--button" onClick={toggleFullscreen}>
            全屏（F）
          </button>
          {original ? (
            <a className="inspector__link" href={original} target="_blank" rel="noreferrer">
              原图
            </a>
          ) : null}
        </div>
      </div>
      </aside>
    </>
  );
}
