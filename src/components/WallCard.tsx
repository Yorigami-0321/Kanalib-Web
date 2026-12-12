import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { gridImageAttrs, gridSources, spotlightSources } from '../lib/assetUrl';
import type { Rect } from '../lib/expand';
import {
  displayTag,
  displayTitle,
  formatCount,
  formatDateTime,
  formatSize,
  isOpaqueName,
  ratingLabel,
} from '../lib/format';
import { heroTitleOf } from '../lib/itemDetail';
import { titleSizeForWidth } from '../lib/world';
import type { TagTriple, TierPaths, WallItem } from '../source/types';
import type { TileRect } from '../lib/world';

export interface WallCardProps {
  item: WallItem;
  index: number;
  /** 唯一实例键（含格子坐标）：同一张图出现多次时用来区分被操作的那一张。 */
  tileKey: string;
  paths: TierPaths;
  rect: TileRect;
  /** 画布相机缩放；用于按屏幕实际宽度选缩略档（srcset）。 */
  displayScale?: number;
  dense?: boolean;
  /** 单击聚焦：浮雕式原位抬升放大（非破坏性，邻图不产生空洞）。 */
  spotlight?: boolean;
  /** 指针按压瞬态反馈。 */
  pressed?: boolean;
  /** 这张卡是不是"当前项"（刚点开 / 刚右键看概要的那一张）。 */
  current?: boolean;
  /**
   * 入场动效（§2.5）：只在页面刚进入的窗口内为 true。
   * 虚拟化会在滚动时不断挂载新卡，动画必须靠这个开关关掉，否则滚一下就闪一片。
   */
  enter?: boolean;
  /** 对角线波次的延迟（ms）；首载不走波次时传 0。 */
  enterDelay?: number;
  /** 标签 → 该标签的张数，用来拼角标；拿不到就只显示标签名。 */
  tagCounts?: ReadonlyMap<string, number>;
  /** 当前标签墙的标签；卡面不再重复它。 */
  excludeTag?: string;
  /** 画布 roving tabindex：只有当前卡是 0，其余为 -1。 */
  tabIndex?: number;
  onFocusIndex?: (index: number, tileKey: string) => void;
  /** 右键 / 长按概要：大卡直接叠在卡内，小卡由外层 Quick-Peek 浮卡承接。 */
  summary?: boolean;
  onCloseSummary?: () => void;
  onTagClick?: (tag: string) => void;
  /**
   * 双击 / Enter 展开全屏。origin 是卡片矩形，详情页用它做"图片从卡片长到全屏"的
   * 共享元素动画；键盘路径没有矩形，传 undefined 就直接切。
   */
  onOpen: (item: WallItem, index: number, origin?: Rect, src?: string, tileKey?: string) => void;
  onSummary: (item: WallItem, anchor?: Rect, tileKey?: string) => void;
  /** 键盘 Space = 聚焦（指针单击的键盘等价物）；已经聚焦时再按 = 退出聚焦。 */
  onSpotlight?: (item: WallItem, index: number, tile: HTMLElement) => void;
}

/** 角标主标签的分类优先级：角色/作品/画师比通用词更能说明这张图。 */
const CHIP_CATEGORY_ORDER = ['character', 'copyright', 'artist', 'general', 'manual'];
/** 概要标签只展示内容类，避免 rating:/style 之类内部键直接上屏。 */
const SUMMARY_EXCLUDED_CATEGORIES = new Set(['rating', 'style', 'meta']);

/** 角标文案：优先角色/作品/画师；通用词取低频项，避免整墙都是 1girl。 */
function chipTextOf(
  item: WallItem,
  tagCounts?: ReadonlyMap<string, number>,
  excludeTag?: string,
): string {
  let primary: TagTriple | null = null;
  let primaryScore = Number.POSITIVE_INFINITY;
  for (const tag of item.tags) {
    const rank = CHIP_CATEGORY_ORDER.indexOf(tag[1]);
    if (rank < 0) continue;
    if (excludeTag && tag[0] === excludeTag) continue;
    const count = tagCounts?.get(tag[0]) ?? 0;
    const score = rank * 1e9 + (tag[1] === 'general' ? count : -count);
    if (score < primaryScore) {
      primary = tag;
      primaryScore = score;
    }
  }
  if (primary) {
    const count = tagCounts?.get(primary[0]);
    const label = displayTag(primary[0]);
    return count && count <= 200 ? label + ' · ' + formatCount(count) : label;
  }
  if (item.w > 0 && item.h > 0) return Math.round(item.w) + '×' + Math.round(item.h);
  return '—';
}

/** 从文件名提取常见时间戳；无法提取时，纯数字/哈希名回退为"文件日期"（mtime）。 */
function extractTimestampFromFilename(filename: string): string | null {
  // Pattern: YYYYMMDD_HHMMSS (e.g., 20230820_141506, Pixiv illust format)
  const ymdhmsMatch = filename.match(/(?<!\d)(\d{4})(\d{2})(\d{2})[_ ](\d{2})(\d{2})(\d{2})(?!\d)/);
  if (ymdhmsMatch) {
    const [, year, month, day, hour, minute] = ymdhmsMatch;
    const yearNum = parseInt(year, 10);
    const monthNum = parseInt(month, 10);
    const dayNum = parseInt(day, 10);
    const hourNum = parseInt(hour, 10);
    const minuteNum = parseInt(minute, 10);
    if (
      yearNum >= 1990 && yearNum <= 2099 &&
      monthNum >= 1 && monthNum <= 12 &&
      dayNum >= 1 && dayNum <= 31 &&
      hourNum >= 0 && hourNum <= 23 &&
      minuteNum >= 0 && minuteNum <= 59
    ) {
      return `${year}-${month}-${day} ${hour}:${minute}`;
    }
  }

  // Pattern: YYYYMMDD (e.g., 20230820 without time)
  const ymdMatch = filename.match(/(?<!\d)(\d{4})(\d{2})(\d{2})(?!\d)/);
  if (ymdMatch) {
    const [, year, month, day] = ymdMatch;
    const yearNum = parseInt(year, 10);
    const monthNum = parseInt(month, 10);
    const dayNum = parseInt(day, 10);
    if (yearNum >= 1990 && yearNum <= 2099 && monthNum >= 1 && monthNum <= 12 && dayNum >= 1 && dayNum <= 31) {
      return `${year}-${month}-${day}`;
    }
  }

  // Pattern: YYYY-MM-DD_HH-MM-SS or similar with dashes/colons
  const dashMatch = filename.match(/(?<!\d)(\d{4})[-/](\d{2})[-/](\d{2})[_ ](\d{2})[:-](\d{2})[:-](\d{2})(?!\d)/);
  if (dashMatch) {
    const [, year, month, day, hour, minute] = dashMatch;
    const yearNum = parseInt(year, 10);
    const monthNum = parseInt(month, 10);
    const dayNum = parseInt(day, 10);
    const hourNum = parseInt(hour, 10);
    const minuteNum = parseInt(minute, 10);
    if (
      yearNum >= 1990 && yearNum <= 2099 &&
      monthNum >= 1 && monthNum <= 12 &&
      dayNum >= 1 && dayNum <= 31 &&
      hourNum >= 0 && hourNum <= 23 &&
      minuteNum >= 0 && minuteNum <= 59
    ) {
      return `${year}-${month}-${day} ${hour}:${minute}`;
    }
  }

  return null;
}

/**
 * 卡面标题（DQ-02 方案 A）：纯数字/哈希文件名没有可读语义，
 * 不再把「文件日期」顶成最大字号主标题（整屏重复日期像文件管理器），
 * 而是降级为次级 meta 行；标题位留空。
 */
const CARD_TITLE_CACHE = new WeakMap<WallItem, { title: string; meta: string | null }>();
function computeCardTitle(item: WallItem): { title: string; meta: string | null } {
  const base = item.n.replace(/\.[^.]+$/, '');
  // 先从文件名提取常见时间戳（如 Pixiv illust_106877856_20230820_141506.png）。
  const tsFromName = extractTimestampFromFilename(base);
  if (tsFromName) return { title: tsFromName, meta: null };
  const opaque = isOpaqueName(base);
  if (opaque && item.mtime) {
    return { title: '', meta: `文件日期 ${formatDateTime(item.mtime).slice(0, 10)}` };
  }
  if (opaque) return { title: '', meta: null };
  return { title: displayTitle(item.n), meta: null };
}
function cardTitleOf(item: WallItem): { title: string; meta: string | null } {
  const cached = CARD_TITLE_CACHE.get(item);
  if (cached) return cached;
  const result = computeCardTitle(item);
  CARD_TITLE_CACHE.set(item, result);
  return result;
}

/** 卡片内方向键：把焦点交给几何上最近的同层卡片。 */
function focusCardNeighbor(event: React.KeyboardEvent<HTMLElement>): boolean {
  const key = event.key;
  if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'ArrowUp' && key !== 'ArrowDown') {
    return false;
  }
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  const current = event.currentTarget;
  const rect = current.getBoundingClientRect();
  const centerX = rect.left + rect.width / 2;
  const centerY = rect.top + rect.height / 2;
  const tiles = Array.from(document.querySelectorAll<HTMLElement>('.tile'));
  let best: { tile: HTMLElement; score: number } | null = null;

  for (const tile of tiles) {
    if (tile === current) continue;
    const box = tile.getBoundingClientRect();
    if (box.width === 0 && box.height === 0) continue;
    const tileX = box.left + box.width / 2;
    const tileY = box.top + box.height / 2;
    const dx = tileX - centerX;
    const dy = tileY - centerY;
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
    if (!best || score < best.score) best = { tile, score };
  }

  if (!best) return false;
  event.preventDefault();
  event.stopPropagation();
  best.tile.focus({ preventScroll: true });
  return true;
}

/**
 * 画布上的一张卡片：绝对定位，标题与角标默认隐藏，hover / 键盘焦点 / 当前项 /
 * 聚焦卡时淡入（硬规则 4）。
 * 单击选中（内描边高亮）、双击展开全屏由画布统一判定；这里处理右键概要叠层与键盘激活。
 * 标题字号按卡宽分级（world.titleSizeForWidth），最多两行收尾（photo-wall-v3.md §2.2）。
 * memo：相机平移只改 .world transform，卡片 props 不变时必须跳过重渲染。
 */
export const WallCard = memo(function WallCard({
  item,
  index,
  tileKey,
  paths,
  rect,
  displayScale = 1,
  dense = false,
  spotlight = false,
  pressed = false,
  current,
  enter = false,
  enterDelay = 0,
  tagCounts,
  excludeTag,
  tabIndex = 0,
  onFocusIndex,
  summary = false,
  onCloseSummary,
  onTagClick,
  onOpen,
  onSummary,
  onSpotlight,
}: WallCardProps) {
  // 网格用 t256/t512；聚焦时按 sharp 声明换锐利档（t2048/t1024 → t512）。
  const sources = useMemo(
    () => (spotlight ? spotlightSources(paths, item) : gridSources(paths, item)),
    [spotlight, paths, item],
  );
  const [tierIndex, setTierIndex] = useState(0);
  const [failed, setFailed] = useState(false);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const mediaRef = useRef<HTMLDivElement | null>(null);
  const loadedRef = useRef(false);
  const markLoaded = useCallback(() => {
    loadedRef.current = true;
    const img = imgRef.current;
    img?.classList.add('is-loaded');
    (mediaRef.current ?? img?.closest<HTMLDivElement>('.tile__media'))?.classList.remove(
      'is-loading',
    );
  }, []);
  const attachImg = useCallback((node: HTMLImageElement | null) => {
    imgRef.current = node;
    if (node?.complete && node.naturalWidth > 0) markLoaded();
  }, [markLoaded]);
  const failedSrc = useRef<string | null>(null);
  /** 聚焦换图窗口：锐利档解码完成前继续显示旧画面（holdSrc），避免基线 JPEG 半解码白带。 */
  const [spotReady, setSpotReady] = useState(false);
  const [holdSrc, setHoldSrc] = useState<{ id: string; src: string } | null>(null);
  const imageSrc =
    spotlight && !spotReady && holdSrc?.id === item.id
      ? holdSrc.src
      : sources[tierIndex] ?? sources[0];
  useLayoutEffect(() => {
    const img = imgRef.current;
    if (img?.complete && img.naturalWidth > 0) markLoaded();
  }, [imageSrc, markLoaded]);

  // 聚焦切换时换一套 sources，失败档归零；加载态不重置——已经显示的图继续可见。
  // 锐利档先离屏 decode()，整帧解码完才替换 src：data/t1024 是基线 JPEG，
  // 直接换 src 会把未解码的行渲染成白色（聚焦下半白带，反馈文档 §5）。
  useEffect(() => {
    failedSrc.current = null;
    setTierIndex(0);
    setFailed(false);
    if (!spotlight) {
      setSpotReady(false);
      setHoldSrc(null);
      return;
    }
    const currentSrc = imgRef.current?.currentSrc;
    setHoldSrc(currentSrc ? { id: item.id, src: currentSrc } : null);
    setSpotReady(false);
    let alive = true;
    const tryTier = (index: number) => {
      if (index >= sources.length) {
        if (alive) setFailed(true);
        return;
      }
      const probe = new Image();
      probe.setAttribute('fetchpriority', 'high');
      probe.src = sources[index];
      probe.decode().then(
        () => {
          if (!alive) return;
          setTierIndex(index);
          setSpotReady(true);
        },
        () => {
          if (alive) tryTier(index + 1);
        },
      );
    };
    tryTier(0);
    return () => {
      alive = false;
    };
  }, [spotlight, item.id, sources]);

  // updater 必须是纯函数（StrictMode 下会跑两次），降级判定放在外面。
  const handleError = useCallback(
    (event: React.SyntheticEvent<HTMLImageElement>) => {
      const img = event.currentTarget;
      const actual = img.currentSrc || img.src || sources[tierIndex] || '';
      const same = (left: string, right: string) => {
        if (!left || !right) return left === right;
        try {
          return new URL(left, document.baseURI).href === new URL(right, document.baseURI).href;
        } catch {
          return left === right;
        }
      };
      if (failedSrc.current && same(failedSrc.current, actual)) return;
      failedSrc.current = actual;
      const failedIndex = sources.findIndex((source) => same(source, actual));
      const next = failedIndex >= 0 ? failedIndex + 1 : tierIndex + 1;
      if (next < sources.length) setTierIndex(next);
      else setFailed(true);
    },
    [sources, tierIndex],
  );

  const handleContextMenu = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.stopPropagation();
      // 概要已开时再次右键 = 退出；大卡在卡内叠层，小卡由外层 Quick-Peek 浮卡承接。
      if (summary) {
        onCloseSummary?.();
      } else {
        const box = event.currentTarget.getBoundingClientRect();
        onSummary(item, { x: box.left, y: box.top, w: box.width, h: box.height }, tileKey);
      }
    },
    [item, summary, onSummary, onCloseSummary, tileKey],
  );

  // 概要退出：summary 变 false 后停留 160ms 播淡出再卸载（动画衔接，问题 6）。
  // wasSummary 防止没开过概要的卡在挂载时空跑一轮停留。
  const wasSummary = useRef(summary);
  const [infoLingering, setInfoLingering] = useState(false);
  useEffect(() => {
    if (summary) {
      wasSummary.current = true;
      setInfoLingering(false);
      return;
    }
    if (!wasSummary.current) return;
    wasSummary.current = false;
    setInfoLingering(true);
    const timer = window.setTimeout(() => setInfoLingering(false), 160);
    return () => window.clearTimeout(timer);
  }, [summary]);
  const infoMounted = summary || infoLingering;
  const pruned = dense && !spotlight && !infoMounted;
  const [spotAnim, setSpotAnim] = useState(false);
  const wasSpotlight = useRef(spotlight);
  useLayoutEffect(() => {
    if (spotlight) {
      wasSpotlight.current = true;
      setSpotAnim(false);
      return;
    }
    if (!wasSpotlight.current) return;
    wasSpotlight.current = false;
    setSpotAnim(true);
    const timer = window.setTimeout(() => setSpotAnim(false), 420);
    return () => window.clearTimeout(timer);
  }, [spotlight]);

  const chip = useMemo(
    () => (pruned ? '' : chipTextOf(item, tagCounts, excludeTag)),
    [pruned, item, tagCounts, excludeTag],
  );
  const titleInfo = useMemo(() => (pruned ? null : cardTitleOf(item)), [pruned, item]);
  const title = titleInfo?.title ?? '' ;
  const titleMeta = titleInfo?.meta ?? null;
  // 可访问名与图片 alt 仍要有意义：无标题时用 meta 兜底。
  const titleForA11y = title || titleMeta || '未命名作品';
  const chipLabel = chip === '—' || chip.includes('×') ? '' : chip.split(' · ')[0];
  const ariaLabel = [titleForA11y, ratingLabel(item.rt), chipLabel].filter(Boolean).join('，');
  const summaryTags = useMemo(
    () =>
      infoMounted
        ? item.tags
            .filter((tag) => !SUMMARY_EXCLUDED_CATEGORIES.has(tag[1]))
            .slice(0, 6)
            .map((tag) => ({ raw: tag[0], label: displayTag(tag[0]) }))
        : [],
    [item, infoMounted],
  );
  const heroName = useMemo(() => (infoMounted ? heroTitleOf(item) : '' ), [item, infoMounted]);
  // 没有回退到 t512 时才让浏览器按显示宽度选档；一旦降级就固定用 src，避免再次 404。
  const gridAttrs = useMemo(
    () => (!spotlight && tierIndex === 0 ? gridImageAttrs(paths, item, rect.w * displayScale) : null),
    [spotlight, tierIndex, paths, item, rect.w, displayScale],
  );
  const titleSize = pruned ? 0 : titleSizeForWidth(rect.w);
  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.target !== event.currentTarget) return;
      if (focusCardNeighbor(event)) return;
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === ' ') onSpotlight?.(item, index, event.currentTarget);
      else
        onOpen(
          item,
          index,
          undefined,
          (imgRef.current?.currentSrc || sources[tierIndex]) ?? sources[0],
          tileKey,
        );
    },
    [item, index, onOpen, onSpotlight, sources, tierIndex, tileKey],
  );
  const handleFocus = useCallback(() => {
    onFocusIndex?.(index, tileKey);
  }, [index, onFocusIndex, tileKey]);

  return (
    <div
      className={
        'tile' +
        (enter ? ' tile--enter' : '') +
        (spotlight ? ' tile--spotlight' : '') +
        (pressed ? ' is-pressed' : '') +
        (infoMounted ? ' is-info-mounted' : '') +
        (spotAnim ? ' is-spotlight-anim' : '')
      }
      data-tile-key={tileKey}
      data-index={index}
      data-id={item.id}
      data-current={current || spotlight ? 'true' : undefined}
      data-summary={summary ? 'true' : undefined}
      style={{
        left: rect.x,
        top: rect.y,
        width: rect.w,
        height: rect.h,
        animationDelay: enter && enterDelay > 0 ? enterDelay + 'ms' : undefined,
      }}
      onContextMenu={handleContextMenu}
      onKeyDown={handleKeyDown}
      // 聚焦 / 概要态里卡内有真正的 button，卡片本身退成容器（role=group），
      // 否则「button 里嵌 button」在可访问树里是非法嵌套。
      role={spotlight || infoMounted ? 'group' : 'button'}
      aria-keyshortcuts="Enter Space"
      tabIndex={tabIndex}
      aria-label={ariaLabel}
      title={titleForA11y}
      onFocus={handleFocus}
    >
      {/* 圆角裁切层：卡片本体不裁切，概要遮罩要越过边界铺满最外像素（见样式注释）。 */}
      <div
        ref={mediaRef}
        className={failed || loadedRef.current ? 'tile__media' : 'tile__media is-loading'}
      >
        {failed ? (
          <span className="tile__fallback">缩略图缺失</span>
        ) : (
          <img
            ref={attachImg}
            className={loadedRef.current ? 'tile__img is-loaded' : 'tile__img'}
            src={imageSrc}
            srcSet={gridAttrs?.srcSet}
            sizes={gridAttrs?.sizes}
            alt={titleForA11y}
            // 画布本身已经把 DOM 限制在视口附近，再叠加浏览器懒加载会因为 .world 的
            // translate 只触发左上角一小撮，其余卡一直是空的。这里全量即时加载。
            loading="eager"
            fetchPriority={spotlight ? 'high' : 'auto'}
            decoding="async"
            draggable={false}
            onLoad={markLoaded}
            onError={handleError}
          />
        )}
      </div>

      {/* 压暗覆盖层放在 .tile__media（overflow:hidden）之外并微扩 -1px：
          防止 hover 放大图（GPU 合成层 EnclosingIntRect）在小数缩放/高 DPI 下比裁切框多出 1px 漏边。 */}
      <span className="tile__shade" aria-hidden="true" />

      {!pruned ? (
        <>
      <span className="tile__chip">
        {item.fav ? '♥ ' : ''}
        {chip}
      </span>

      <span className="tile__copy">
        {title ? <strong style={{ fontSize: titleSize }}>{title}</strong> : null}
        <small>
          {titleMeta ? titleMeta + (ratingLabel(item.rt) ? ' · ' : '') : null}
          {ratingLabel(item.rt)}
          {item.st > 0 ? ' · ' + '★'.repeat(Math.min(5, Math.round(item.st))) : ''}
        </small>
      </span>
        </>
      ) : null}

      {infoMounted ? (
        <div
          className={'tile__info' + (summary ? '' : ' tile__info--leave')}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          onPointerUp={(event) => event.stopPropagation()}
        >
          <div className="tile__info-bar">
            <button
              type="button"
              className="icon-btn"
              onClick={() => {
                onCloseSummary?.();
                onOpen(
                  item,
                  index,
                  undefined,
                  (imgRef.current?.currentSrc || sources[tierIndex]) ?? sources[0],
                  tileKey,
                );
              }}
              title="打开详情"
              aria-label="打开详情"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M7 17 17 7" />
                <path d="M8 7h9v9" />
              </svg>
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={(event) => {
                onCloseSummary?.();
                event.currentTarget.closest<HTMLElement>('.tile')?.focus({ preventScroll: true });
              }}
              title="关闭（Esc 或点别处）"
              aria-label="关闭概要"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
                <path d="M6 6l12 12" />
                <path d="M18 6 6 18" />
              </svg>
            </button>
          </div>
          <div className="tile__info-body">
            <strong className="tile__info-name">{heroName}</strong>
            <span className="tile__info-meta">
              {formatSize(item.w, item.h)}
              {item.mtime ? ' · ' + formatDateTime(item.mtime).slice(0, 10) : ''}
              {' · ' + ratingLabel(item.rt)}
            </span>
            {summaryTags.length > 0 ? (
              <div className="tile__info-chips">
                {summaryTags.slice(0, 4).map((tag) =>
                  onTagClick ? (
                    <button
                      key={tag.raw}
                      type="button"
                      className="tile__info-chip"
                      onClick={(event) => {
                        event.stopPropagation();
                        onCloseSummary?.();
                        onTagClick(tag.raw);
                      }}
                    >
                      {tag.label}
                    </button>
                  ) : (
                    <span key={tag.raw} className="tile__info-chip">
                      {tag.label}
                    </span>
                  ),
                )}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
      {/* 反馈描边层：在概要遮罩之上画统一的 2px 环，避免从裁切边漏成亮线。 */}
      <span className="tile__ring" aria-hidden="true" />
    </div>
  );
}, areWallCardPropsEqual);

function areWallCardPropsEqual(prev: WallCardProps, next: WallCardProps): boolean {
  const a = prev.rect;
  const b = next.rect;
  return (
    prev.item === next.item &&
    prev.index === next.index &&
    prev.tileKey === next.tileKey &&
    prev.paths === next.paths &&
    a.x === b.x &&
    a.y === b.y &&
    a.w === b.w &&
    a.h === b.h &&
    prev.displayScale === next.displayScale &&
    prev.dense === next.dense &&
    prev.spotlight === next.spotlight &&
    prev.pressed === next.pressed &&
    prev.current === next.current &&
    prev.enter === next.enter &&
    prev.enterDelay === next.enterDelay &&
    prev.tagCounts === next.tagCounts &&
    prev.excludeTag === next.excludeTag &&
    prev.tabIndex === next.tabIndex &&
    prev.onFocusIndex === next.onFocusIndex &&
    prev.summary === next.summary &&
    prev.onCloseSummary === next.onCloseSummary &&
    prev.onTagClick === next.onTagClick &&
    prev.onOpen === next.onOpen &&
    prev.onSummary === next.onSummary &&
    prev.onSpotlight === next.onSpotlight
  );
}
