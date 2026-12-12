import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { detailSharpSources, originalUrl, tierUrl } from '../lib/assetUrl';
import { expanding, expandRevealDelay } from '../lib/expand';
import { formatDateTime, ratingLabel } from '../lib/format';
import { heroTitleOf } from '../lib/itemDetail';
import type { TierPaths, WallItem } from '../source/types';
import './detail.css';

interface ZoomState {
  scale: number;
  x: number;
  y: number;
}

const NO_ZOOM: ZoomState = { scale: 1, x: 0, y: 0 };
const MAX_ZOOM = 4;
const WHEEL_NAV_THRESHOLD = 80;
const WHEEL_NAV_COOLDOWN = 450;
/** 静止多久后把图上 chrome 与侧栏一起隐没（ms）；任意输入立即唤回。 */
const CHROME_IDLE_MS = 3000;
/** 底部胶卷：以当前图为中心，左右各取 8 张相邻图，可横向流畅滚动。 */
const FILMSTRIP_RADIUS = 8;

/** 详情预加载窗口：正中那张前后各预取几张 t512 占位。 */
const PRELOAD_RADIUS = 3;
/** 预取名单上限：连续翻很多张时别把内存/带宽无上限地攒着。 */
const PRELOAD_LIMIT = 120;
/** 同一个 t512 URL 只预取一次；邻屏挂载时直接命中缓存，不重复拉档。 */
const prefetchedPreviews = new Set<string>();

/**
 * 中心图前后各 PRELOAD_RADIUS 张的 t512 占位。
 * 只拉占位档：锐利档仍由居中屏独占（"居中才升档"不变）。
 */
function prefetchPreviewWindow(items: readonly WallItem[], index: number, paths: TierPaths): void {
  if (index < 0) return;
  for (let distance = 2; distance <= PRELOAD_RADIUS; distance += 1) {
    for (const offset of [distance, -distance]) {
      const target = items[index + offset];
      if (!target) continue;
      const url = tierUrl(paths, 't512', target.id);
      if (prefetchedPreviews.has(url)) continue;
      prefetchedPreviews.add(url);
      if (prefetchedPreviews.size > PRELOAD_LIMIT) {
        const oldest = prefetchedPreviews.values().next().value;
        if (oldest) prefetchedPreviews.delete(oldest);
      }
      const image = new Image();
      image.decoding = 'async';
      image.fetchPriority = 'low';
      image.src = url;
    }
  }
}

function clampZoom(
  scale: number,
  x: number,
  y: number,
  pane?: HTMLElement | null,
  item?: Pick<WallItem, 'w' | 'h'> | null,
): ZoomState {
  const nextScale = Math.min(MAX_ZOOM, Math.max(1, scale));
  if (nextScale <= 1.001) return NO_ZOOM;
  // 按 pane 的 contain 实际显示尺寸算平移边界：竖图/小图放大后不会被拖出视野，
  // 桌面打开 Inspector 时 pane 变窄，边界也随之自然收紧。
  let maxX = 0;
  let maxY = 0;
  if (pane && item && item.w > 0 && item.h > 0) {
    const paneW = pane.clientWidth;
    const paneH = pane.clientHeight;
    if (paneW > 0 && paneH > 0) {
      const fit = Math.min(paneW / item.w, paneH / item.h);
      const displayW = item.w * fit;
      const displayH = item.h * fit;
      maxX = Math.max(0, (displayW * nextScale - paneW) / 2);
      maxY = Math.max(0, (displayH * nextScale - paneH) / 2);
    }
  }
  return {
    scale: nextScale,
    x: Math.min(maxX, Math.max(-maxX, x)),
    y: Math.min(maxY, Math.max(-maxY, y)),
  };
}

function wheelUnit(event: WheelEvent, viewportHeight: number): number {
  if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) return 16;
  if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) return viewportHeight;
  return 1;
}

/** 省流/弱网下不做后台 2048 升级：第一屏的 1024 已经够看，别用带宽换边缘细节。 */
function slowNetwork(): boolean {
  const connection = (
    navigator as Navigator & {
      connection?: { saveData?: boolean; effectiveType?: string };
    }
  ).connection;
  if (!connection) return false;
  if (connection.saveData) return true;
  const type = connection.effectiveType;
  return type === 'slow-2g' || type === '2g' || type === '3g';
}

export interface DetailProps {
  item: WallItem;
  items: readonly WallItem[];
  paths: TierPaths;
  /** 信息检查器是否展开（桌面会让出 300px，窄屏是底部 sheet）。 */
  infoOpen: boolean;
  /** API 模式：原图不能走静态 `data/o/`。 */
  apiMode?: boolean;
  /** API 模式且服务端开启签名回源时，原图入口指向 `/api/items/{id}/original`。 */
  originalProxy?: boolean;
  /** 自动放映中：每张停留 4.2s，侧栏 ▶ 切成 ❚❚。 */
  playing: boolean;
  /** 留白视图：图片收进画框，环境层压暗；收起信息时底部出现极简图注。 */
  matte: boolean;
  /** 沉浸模式：隐藏导航、检查器和图注，只留画面与退出提示。 */
  immersive: boolean;
  /** 单色预览状态与切换回调。 */
  mono?: boolean;
  onToggleMono?: () => void;
  onBack: () => void;
  onOpenDetail: (id: string) => void;
  onToggleInfo: () => void;
  onTogglePlay: () => void;
  onToggleMatte: () => void;
  onToggleImmersive: () => void;
}

interface PaneProps {
  item: WallItem;
  paths: TierPaths;
  apiMode: boolean;
  originalProxy: boolean;
  /** 只有正中那一屏接手势；滑动中的两屏只是视觉副本。 */
  interactive: boolean;
  /** 是否允许加载/保留锐利层：滑动期间 outgoing 与 incoming 都保持。 */
  showSharp: boolean;
  onNavigate: (direction: -1 | 1) => void;
  onClose: () => void;
}

/**
 * 一屏 = 一张图。信息不在这里——标题/元数据/标签/相似条在左侧检查器。
 * 图片自己支持：双指/Ctrl+滚轮缩放、放大后拖拽平移、双击复位；未放大时左右拖拽换图。
 */
function Pane({
  item,
  paths,
  apiMode,
  originalProxy,
  interactive,
  showSharp,
  onNavigate,
  onClose,
}: PaneProps) {
  // 底色永远是 t512：邻屏只拉这一档做占位，居中后才沿锐利档升档。
  // 环境层用的也是同一个 t512 URL，缓存里只有一份。
  const preview = tierUrl(paths, 't512', item.id);
  const sharpLadder = detailSharpSources(paths, item);

  // 重试计数跟 item.id 绑定：换图后旧 nonce 立即失效，
  // 新图的首个请求不会被无意义地加上 ?r=N。
  const [reload, setReload] = useState<{ id: string; nonce: number }>({ id: '', nonce: 0 });
  const reloadNonce = reload.id === item.id ? reload.nonce : 0;
  // 浏览器可能把上一轮的加载失败留在内存缓存里，只换 <img> 节点、不改 URL
  // 会立刻再次失败（实测），重试时给 URL 加一次性参数。
  const retrySuffix = reloadNonce > 0 ? '?r=' + reloadNonce : '';

  // 底色加载态与 id 绑定：缓存图可能在 effect 之前就触发 onLoad，
  // 用 effect 重置会把 is-loaded 永久清掉（v4 实测过一次）。
  const [baseState, setBaseState] = useState<{ id: string; loaded: boolean; failed: boolean }>({
    id: '',
    loaded: false,
    failed: false,
  });
  const base = baseState.id === item.id ? baseState : { id: item.id, loaded: false, failed: false };

  // 锐利档逐级升：index 前进到下一档；全部失败就保持 t512，不再盖错误卡片。
  const [sharpState, setSharpState] = useState<{ id: string; index: number; loaded: boolean; failed: boolean }>({
    id: '',
    index: 0,
    loaded: false,
    failed: false,
  });
  const sharp = sharpState.id === item.id ? sharpState : { id: item.id, index: 0, loaded: false, failed: false };
  const sharpIndex = sharpLadder.length === 0 ? 0 : Math.min(sharp.index, sharpLadder.length - 1);
  // 邻屏不拉锐利档；但滑动中的 incoming/outgoing 要继续保留锐利层，不能退回 t512。
  const sharpSrc = showSharp && sharpLadder.length > 0 ? sharpLadder[sharpIndex] : '';
  const sharpLoaded = sharp.loaded && sharp.index === sharpIndex;
  // 升档时旧锐利层继续兜底，等新档加载完成再交接，避免中间闪回 t512。
  const [lastSharp, setLastSharp] = useState<{ id: string; src: string }>({ id: '', src: '' });
  const keepSharp =
    showSharp && lastSharp.id === item.id && lastSharp.src !== '' && lastSharp.src !== sharpSrc
      ? lastSharp.src
      : '';

  // 首屏先给 1024，加载完成后再等一拍升 2048：不和首屏、也不和相邻图抢带宽。
  useEffect(() => {
    if (!showSharp || !sharp.loaded || sharpIndex + 1 >= sharpLadder.length) return;
    if (slowNetwork()) return;
    const timer = window.setTimeout(() => {
      setSharpState({ id: item.id, index: sharpIndex + 1, loaded: false, failed: false });
    }, 700);
    return () => window.clearTimeout(timer);
  }, [showSharp, item.id, sharpIndex, sharp.loaded, sharpLadder.length]);

  // 只有底色和锐利档都失败才是真的看不到图；锐利档失败还有 t512 兜底。
  const failed = interactive && base.failed && (sharpLadder.length === 0 || sharp.failed);
  const original = originalUrl(paths, item, apiMode, originalProxy);

  const retry = () => {
    setBaseState({ id: item.id, loaded: false, failed: false });
    setSharpState({ id: item.id, index: 0, loaded: false, failed: false });
    setReload((prev) => ({ id: item.id, nonce: (prev.id === item.id ? prev.nonce : 0) + 1 }));
  };

  const [zoom, setZoom] = useState<ZoomState>(NO_ZOOM);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const paneRef = useRef<HTMLDivElement | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{
    dist: number;
    scale: number;
    panX: number;
    panY: number;
    mx: number;
    my: number;
  } | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; panX: number; panY: number } | null>(null);
  // 双指抬起一指后，剩余手指的第一次抬手不再按“滑动翻页”判定。
  const suppressSwipe = useRef(false);
  const wheelDx = useRef(0);
  const wheelReset = useRef(0);
  const lastNav = useRef(0);

  // 屏幕交出手势（开始滑动）时清掉未完成的手指状态，避免回落后误判双指/拖拽。
  useEffect(() => {
    if (interactive) return;
    pointers.current.clear();
    pinchRef.current = null;
    dragRef.current = null;
    suppressSwipe.current = false;
  }, [interactive]);

  // 详情键盘缩放：+ / - / 0（仅作用于当前活跃屏）。
  useEffect(() => {
    if (!interactive) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (document.querySelector('.cmdk')) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as Element | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (event.key === '+' || event.key === '=') {
        event.preventDefault();
        setZoom((cur) => clampZoom(cur.scale * 1.35, cur.x, cur.y, paneRef.current, item));
      } else if (event.key === '-' || event.key === '_') {
        event.preventDefault();
        setZoom((cur) => clampZoom(cur.scale / 1.35, cur.x, cur.y, paneRef.current, item));
      } else if (event.key === '0' && zoomRef.current.scale > 1) {
        event.preventDefault();
        setZoom(NO_ZOOM);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [interactive, item]);

  // 滚轮：Ctrl/⌘ = 缩放；放大后 = 平移图片；1× 时横向 wheel = 上/下一张。
  // 触控板双指横滑在 Chrome/Edge 里就是带 deltaX 的 wheel，不能只处理 ctrlKey。
  useEffect(() => {
    const node = paneRef.current;
    if (!node || !interactive) return;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const box = node.getBoundingClientRect();
        const px = event.clientX - (box.left + box.width / 2);
        const py = event.clientY - (box.top + box.height / 2);
        const current = zoomRef.current;
        const nextScale = Math.min(
          MAX_ZOOM,
          Math.max(1, current.scale * Math.exp(-event.deltaY * 0.002)),
        );
        const ratio = nextScale / current.scale;
        setZoom(
          clampZoom(
            nextScale,
            px - (px - current.x) * ratio,
            py - (py - current.y) * ratio,
            node,
            item,
          ),
        );
        return;
      }

      const unit = wheelUnit(event, node.clientHeight);
      const dx = event.deltaX * unit;
      const dy = event.deltaY * unit;
      const horizontal = event.shiftKey && Math.abs(dx) < 0.5 ? dy : dx;
      const vertical = event.shiftKey && Math.abs(dx) < 0.5 ? 0 : dy;
      if (Math.abs(horizontal) + Math.abs(vertical) < 0.2) return;
      event.preventDefault();

      if (zoomRef.current.scale > 1) {
        const current = zoomRef.current;
        // 与画布自然滚动一致：滚轮向右/下，内容向左/上移动。
        setZoom(
          clampZoom(current.scale, current.x - horizontal, current.y - vertical, node, item),
        );
        return;
      }

      if (Math.abs(horizontal) < Math.abs(vertical) * 0.8) return;
      wheelDx.current += horizontal;
      window.clearTimeout(wheelReset.current);
      wheelReset.current = window.setTimeout(() => {
        wheelDx.current = 0;
      }, 260);
      const now = performance.now();
      if (Math.abs(wheelDx.current) >= WHEEL_NAV_THRESHOLD && now - lastNav.current > WHEEL_NAV_COOLDOWN) {
        lastNav.current = now;
        const direction = wheelDx.current > 0 ? 1 : -1;
        wheelDx.current = 0;
        onNavigate(direction);
      }
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      node.removeEventListener('wheel', onWheel);
      window.clearTimeout(wheelReset.current);
    };
  }, [interactive, item, onNavigate]);

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!interactive) return;
      // 只接管左键拖拽/缩放；右键与中键留给浏览器菜单和手势。
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      const node = event.currentTarget;
      node.setPointerCapture?.(event.pointerId);
      pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.current.size >= 2) {
        const [first, second] = [...pointers.current.values()];
        const box = node.getBoundingClientRect();
        const current = zoomRef.current;
        pinchRef.current = {
          dist: Math.max(1, Math.hypot(first.x - second.x, first.y - second.y)),
          scale: current.scale,
          panX: current.x,
          panY: current.y,
          // 双指中点相对 pane 中心的坐标：缩放围绕真实捏合点，而不是屏幕中心。
          mx: (first.x + second.x) / 2 - (box.left + box.width / 2),
          my: (first.y + second.y) / 2 - (box.top + box.height / 2),
        };
        dragRef.current = null;
        suppressSwipe.current = false;
        return;
      }
      dragRef.current = {
        startX: event.clientX,
        startY: event.clientY,
        panX: zoomRef.current.x,
        panY: zoomRef.current.y,
      };
    },
    [interactive],
  );

  const onPointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!interactive || !pointers.current.has(event.pointerId)) return;
      pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });

      const pinch = pinchRef.current;
      if (pinch && pointers.current.size >= 2) {
        const [first, second] = [...pointers.current.values()];
        const distance = Math.max(1, Math.hypot(first.x - second.x, first.y - second.y));
        const nextScale = Math.min(MAX_ZOOM, Math.max(1, pinch.scale * (distance / pinch.dist)));
        const ratio = nextScale / pinch.scale;
        setZoom(
          clampZoom(
            nextScale,
            pinch.mx - (pinch.mx - pinch.panX) * ratio,
            pinch.my - (pinch.my - pinch.panY) * ratio,
            paneRef.current,
            item,
          ),
        );
        return;
      }

      const drag = dragRef.current;
      if (!drag) return;
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (zoomRef.current.scale > 1) {
        setZoom(
          clampZoom(
            zoomRef.current.scale,
            drag.panX + dx,
            drag.panY + dy,
            paneRef.current,
            item,
          ),
        );
      }
    },
    [interactive, item],
  );

  const onPointerUp = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!interactive) return;
      pointers.current.delete(event.pointerId);
      if (pinchRef.current) {
        pinchRef.current = null;
        if (pointers.current.size === 1) {
          // 从双指过渡到单指：立即把剩余手指的位置设为新的拖拽起点，
          // 后续可以无缝继续平移，同时抑制这一次抬手被误判为翻页。
          const [remaining] = pointers.current.values();
          dragRef.current = {
            startX: remaining.x,
            startY: remaining.y,
            panX: zoomRef.current.x,
            panY: zoomRef.current.y,
          };
          suppressSwipe.current = true;
        } else {
          dragRef.current = null;
        }
        return;
      }
      const drag = dragRef.current;
      dragRef.current = null;
      if (suppressSwipe.current) {
        suppressSwipe.current = false;
        return;
      }
      if (!drag || zoomRef.current.scale > 1) return;
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        onNavigate(dx < 0 ? 1 : -1);
      } else if (event.pointerType === 'touch' && dy > 92 && dy > Math.abs(dx) * 1.4) {
        onClose();
      }
    },
    [interactive, onNavigate, onClose],
  );

  const onPointerCancel = useCallback(() => {
    pointers.current.clear();
    pinchRef.current = null;
    dragRef.current = null;
    suppressSwipe.current = false;
  }, []);

  const onDoubleClick = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (!interactive) return;
      const current = zoomRef.current;
      if (current.scale > 1) {
        setZoom(NO_ZOOM);
        return;
      }
      const box = event.currentTarget.getBoundingClientRect();
      const px = event.clientX - (box.left + box.width / 2);
      const py = event.clientY - (box.top + box.height / 2);
      setZoom(clampZoom(2, -px, -py, paneRef.current, item));
    },
    [interactive, item],
  );

  // 底色与锐利层同步缩放：两层用同一个变换，升级时不会有一层留在原位。
  const zoomStyle =
    zoom.scale > 1
      ? {
          transform: `translate3d(${zoom.x}px, ${zoom.y}px, 0) scale(${zoom.scale})`,
          transformOrigin: 'center center',
        }
      : undefined;

  return (
    <div className="view__pane" ref={paneRef}>
      <div
        className={'view__media' + (zoom.scale > 1 ? ' is-zoomed' : '')}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onDoubleClick={onDoubleClick}
        role="presentation"
      >
        <div className="view__layers">
          <img
            key={'base:' + item.id + ':' + reloadNonce}
            className={'view__img' + (base.loaded ? ' is-loaded' : '')}
            src={preview + retrySuffix}
            alt={item.n}
            decoding="async"
            fetchPriority="high"
            onLoad={() => setBaseState({ id: item.id, loaded: true, failed: false })}
            onError={() => setBaseState({ id: item.id, loaded: false, failed: true })}
            style={zoomStyle}
          />
          {keepSharp ? (
            <img
              className="view__img view__img--sharp is-loaded"
              src={keepSharp + retrySuffix}
              alt=""
              aria-hidden="true"
              decoding="async"
              style={zoomStyle}
            />
          ) : null}
          {sharpSrc ? (
            <img
              key={'sharp:' + item.id + ':' + sharpIndex + ':' + reloadNonce}
              className={'view__img view__img--sharp' + (sharpLoaded ? ' is-loaded' : '')}
              src={sharpSrc + retrySuffix}
              alt=""
              aria-hidden="true"
              decoding="async"
              onLoad={() => {
                setSharpState({ id: item.id, index: sharpIndex, loaded: true, failed: false });
                setLastSharp({ id: item.id, src: sharpSrc });
              }}
              onError={() => {
                if (sharpIndex + 1 >= sharpLadder.length) {
                  setSharpState({ id: item.id, index: sharpIndex, loaded: false, failed: true });
                  return;
                }
                setSharpState({ id: item.id, index: sharpIndex + 1, loaded: false, failed: false });
              }}
              style={zoomStyle}
            />
          ) : null}
        </div>
        {interactive && zoom.scale > 1.01 ? (
          <button
            type="button"
            className="view__zoom-pill"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => setZoom(NO_ZOOM)}
            title="点击复位 100%（0）"
          >
            {Math.round(zoom.scale * 100)}% · 复位
          </button>
        ) : null}
        {failed ? (
          <div
            className="view__error"
            role={interactive ? 'alert' : undefined}
            // 左右邻屏只是滑动时的视觉副本：别让它们的按钮进入 Tab 序列，
            // 也别让三块错误态同时被读屏播报。
            inert={!interactive}
            onPointerDown={(event) => event.stopPropagation()}
          >
            <p className="view__error-title">这张图暂时加载不出来</p>
            <p className="view__error-hint">网络或图片档位可能有问题。可以重试。</p>
            <div className="view__error-actions">
              <button type="button" className="view__error-retry" onClick={retry}>
                重试
              </button>
              {original ? (
                <a className="view__error-link" href={original} target="_blank" rel="noreferrer">
                  打开原图 ↗
                </a>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * 全屏作品页：整页就是那张图（contain、不裁切），信息全部在左侧检查器。
 * 左右切换走水平滑动（niri 式）：当前屏滑出去、下一屏从旁边滑进来。
 */
export function Detail({
  item,
  items,
  paths,
  infoOpen,
  apiMode = false,
  originalProxy = false,
  playing,
  matte,
  immersive,
  mono = false,
  onToggleMono,
  onBack,
  onOpenDetail,
  onToggleInfo,
  onTogglePlay,
  onToggleMatte,
  onToggleImmersive,
}: DetailProps) {
  // 屏幕正中正在展示的那张：滑动动画结束后才提交，连按时以上一次的目标为基准。
  const [center, setCenter] = useState<WallItem>(() => items.find((e) => e.id === item.id) ?? item);
  const [slide, setSlide] = useState<{ dir: 1 | -1; from: WallItem; to: WallItem } | null>(null);
  const centerRef = useRef(center);
  centerRef.current = center;
  const slideRef = useRef(slide);
  slideRef.current = slide;
  const trackRef = useRef<HTMLDivElement | null>(null);
  const shellRef = useRef<HTMLElement | null>(null);
  const filmstripRef = useRef<HTMLDivElement | null>(null);
  /** 滑动中点了胶卷：先提交当前动画，落地后再切到用户点的目标。 */
  const pendingFilmstrip = useRef<string | null>(null);
  const immersiveExitRef = useRef<HTMLButtonElement | null>(null);
  const wasImmersive = useRef(immersive);

  // 打开详情时把焦点从 BODY 接进这张"全屏作品页"：
  // 路由切换会卸载原来的卡片，若不做这一步，键盘与读屏用户会丢掉位置。
  // 只接管仍停在 BODY 的情况，不抢用户已经主动建立的焦点。
  useEffect(() => {
    const node = shellRef.current;
    if (!node) return;
    const active = document.activeElement;
    if (!active || active === document.body) node.focus({ preventScroll: true });
  }, []);

  // 沉浸会隐藏当前焦点所在的导航；把焦点交给退出按钮，退出后回到详情页本身。
  useEffect(() => {
    if (immersive) immersiveExitRef.current?.focus({ preventScroll: true });
    else if (wasImmersive.current) shellRef.current?.focus({ preventScroll: true });
    wasImmersive.current = immersive;
  }, [immersive]);

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void document.documentElement.requestFullscreen().catch(() => undefined);
  }, []);

  // chrome 自动隐没：静止一段时间后把图上工具栏与侧栏一起淡出，任意输入唤回。
  // 状态挂到 <html> 而不是 .app：React 重渲染会重写 .app 的 className，把
  // 直接 DOM 操作加上的 class 抹掉（实测）；html 不在 React 树内，是安全挂点。
  // 抽屉打开、沉浸模式或用户偏好减少动效时都不启用，避免该看的信息被藏掉。
  useEffect(() => {
    if (infoOpen || immersive) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const root = document.documentElement;
    let timer = 0;
    const wake = () => {
      root.classList.remove('is-chrome-idle');
      window.clearTimeout(timer);
      timer = window.setTimeout(() => root.classList.add('is-chrome-idle'), CHROME_IDLE_MS);
    };
    wake();
    window.addEventListener('pointermove', wake);
    window.addEventListener('pointerdown', wake);
    window.addEventListener('wheel', wake, { passive: true });
    window.addEventListener('keydown', wake);
    window.addEventListener('touchstart', wake);
    return () => {
      window.clearTimeout(timer);
      root.classList.remove('is-chrome-idle');
      window.removeEventListener('pointermove', wake);
      window.removeEventListener('pointerdown', wake);
      window.removeEventListener('wheel', wake);
      window.removeEventListener('keydown', wake);
      window.removeEventListener('touchstart', wake);
    };
  }, [infoOpen, immersive, item.id]);

  // F-094 N4：详情里侧栏默认隐没，只在指针贴边（桌面左缘 / 窄屏底缘）或键盘焦点进入时浮出。
  // 侧栏由 App 渲染、在 Detail 之外，但详情路由的挂载点是这里；状态仍挂 <html>，
  // 避免被 React 重写 className。样式见 styles.css 的 .app.is-detail .seam.rail。
  useEffect(() => {
    const root = document.documentElement;
    const rail = document.querySelector<HTMLElement>('.seam.rail');
    if (!rail) return;
    const narrow = window.matchMedia('(max-width: 760px)');
    /** 指针离侧栏可见边缘多近算“贴边”（px）。 */
    const EDGE = 32;
    let hideTimer = 0;

    const clearHide = () => window.clearTimeout(hideTimer);
    const scheduleHide = () => {
      clearHide();
      hideTimer = window.setTimeout(() => {
        // 焦点仍在侧栏内或命令面板打开时保持浮出，其余情况自动收回。
        if (rail.contains(document.activeElement)) return;
        if (document.querySelector('.cmdk')) {
          scheduleHide();
          return;
        }
        root.classList.remove('is-rail-peek');
      }, 2600);
    };

    // 不做 getBoundingClientRect：拖动图片时每帧都要跑，读布局太贵。
    // 指针落在已浮出的侧栏上（target 在 rail 内）即保持；否则按贴边距离判定。
    const atEdge = (event: PointerEvent) => {
      if (rail.contains(event.target as Node)) return true;
      // 窄屏侧栏变底栏：贴近视口底缘唤出；桌面贴近左缘唤出。
      return narrow.matches ? window.innerHeight - event.clientY <= EDGE : event.clientX <= EDGE;
    };

    const onPointer = (event: PointerEvent) => {
      clearHide();
      root.classList.toggle('is-rail-peek', atEdge(event));
    };
    // 触屏没有 hover 的 pointermove：按下时同样判定一次，贴边轻点即可唤出；
    // 触控唤出也必须走延时收回复位，避免 is-rail-peek 永久粘在 <html> 上。
    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType !== 'touch') return;
      clearHide();
      const show = atEdge(event);
      root.classList.toggle('is-rail-peek', show);
      if (show) scheduleHide();
    };
    // 键盘：Tab / Shift+Tab 可能把焦点送进侧栏，先同步浮出；焦点没落进侧栏时 1.2s 收回。
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      clearHide();
      root.classList.add('is-rail-peek');
      hideTimer = window.setTimeout(() => {
        if (!rail.contains(document.activeElement)) root.classList.remove('is-rail-peek');
      }, 1200);
    };
    const onFocusIn = (event: FocusEvent) => {
      if (rail.contains(event.target as Node)) root.classList.add('is-rail-focus');
    };
    const onFocusOut = (event: FocusEvent) => {
      const next = event.relatedTarget as Node | null;
      if (next && rail.contains(next)) return;
      root.classList.remove('is-rail-focus');
      root.classList.remove('is-rail-peek');
    };

    // 捕获阶段挂：详情内的平移/缩放手势可能 stopPropagation，冒泡到 window 就被吞了。
    window.addEventListener('pointermove', onPointer, { passive: true, capture: true });
    window.addEventListener('pointerdown', onPointerDown, { passive: true, capture: true });
    window.addEventListener('keydown', onKeyDown);
    rail.addEventListener('focusin', onFocusIn);
    rail.addEventListener('focusout', onFocusOut);
    return () => {
      clearHide();
      root.classList.remove('is-rail-peek');
      root.classList.remove('is-rail-focus');
      window.removeEventListener('pointermove', onPointer, { capture: true });
      window.removeEventListener('pointerdown', onPointerDown, { capture: true });
      window.removeEventListener('keydown', onKeyDown);
      rail.removeEventListener('focusin', onFocusIn);
      rail.removeEventListener('focusout', onFocusOut);
    };
  }, []);

  // 邻图预取已并入邻屏本身：邻屏 Pane 挂载时就只拉 t512 占位，
  // 这里再 new Image() 拉同一张只会制造重复请求。

  // 路由换了图：与"正中那张"比索引定方向。不相邻（相似条跳转 / 深链）就直接落位。
  // 用 layout effect 在浏览器绘制前提交，避免新旧两帧之间把目标图当中心图闪一下。
  useLayoutEffect(() => {
    const base = slideRef.current ? slideRef.current.to : centerRef.current;
    if (item.id === base.id) {
      // 同一条目的数据可能被刷新（例如补齐锐利档）：滑动提交后再同步最新对象。
      if (!slideRef.current && centerRef.current !== item) setCenter(item);
      return;
    }
    const fromIndex = items.findIndex((entry) => entry.id === base.id);
    const toIndex = items.findIndex((entry) => entry.id === item.id);
    if (
      window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
      fromIndex < 0 ||
      toIndex < 0 ||
      Math.abs(toIndex - fromIndex) !== 1
    ) {
      setCenter(item);
      setSlide(null);
      return;
    }
    setSlide({ dir: toIndex > fromIndex ? 1 : -1, from: base, to: item });
  }, [item, items]);

  // 滑动动画走完：提交中心、卸下旧屏。target 必须是 track 本身。
  // animationend / animationcancel / fallback timer 都会调用，必须是幂等的。
  const commitSlide = useCallback((event?: React.AnimationEvent<HTMLDivElement>) => {
    if (event && event.target !== trackRef.current) return;
    // 轨道上还可能挂别的动画（例如展开揭幕）；只认左右滑动的关键帧。
    if (event && !event.animationName.startsWith('pane-')) return;
    const active = slideRef.current;
    if (!active) return;
    slideRef.current = null;
    setCenter(active.to);
    setSlide(null);
  }, []);

  // 动画事件在部分环境（后台标签页、减少动效、被取消）可能不触发：
  // 用与 CSS 420ms 对齐的兜底定时器收口，并在卸载/提交后清理。
  useEffect(() => {
    if (!slide) return;
    const timer = window.setTimeout(() => commitSlide(), 420 + 80);
    return () => window.clearTimeout(timer);
  }, [slide, commitSlide]);

  // 滑动中点击胶卷时不能在同一批更新里直接换路由（旧动画的 cancel 会打断新动画）；
  // 等当前 slide 真正提交后再执行点击目标。
  useEffect(() => {
    if (slide) return;
    const pending = pendingFilmstrip.current;
    if (!pending) return;
    pendingFilmstrip.current = null;
    if (pending !== center.id) onOpenDetail(pending);
  }, [slide, center.id, onOpenDetail]);

  // React 的合成事件没有 onAnimationCancel，用原生监听补上：
  // 动画被中断（class 变化/元素卸载）时同样要收口，避免卡在 slide 状态。
  useEffect(() => {
    const node = trackRef.current;
    if (!node) return;
    const onCancel = (event: AnimationEvent) => {
      if (!event.animationName.startsWith('pane-')) return;
      commitSlide();
    };
    node.addEventListener('animationcancel', onCancel);
    return () => node.removeEventListener('animationcancel', onCancel);
  }, [commitSlide]);

  // ←/→/Esc/I/H。滑动进行中不接新指令。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // 命令面板打开时，详情快捷键让位给面板（Esc / 方向键 / 单键都被面板接管）。
      if (document.querySelector('.cmdk')) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      if (target instanceof Element && target.closest('input, textarea, select')) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        // 优先级：先退沉浸 → 再收起信息抽屉 → 最后才返回列表。
        if (immersive) onToggleImmersive();
        else if (infoOpen) onToggleInfo();
        else onBack();
        return;
      }
      if (event.key === 'h' || event.key === 'H') {
        event.preventDefault();
        onToggleImmersive();
        return;
      }
      if (event.key === 'i' || event.key === 'I') {
        event.preventDefault();
        onToggleInfo();
        return;
      }
      if (event.key === 'f' || event.key === 'F') {
        event.preventDefault();
        toggleFullscreen();
        return;
      }
      if (event.key === 'p' || event.key === 'P') {
        event.preventDefault();
        onTogglePlay();
        return;
      }
      if (event.key === 'm' || event.key === 'M') {
        event.preventDefault();
        onToggleMatte();
        return;
      }
      if (slideRef.current) return;
      const index = items.findIndex((entry) => entry.id === centerRef.current.id);
      if (event.key === 'ArrowLeft' && index > 0) {
        event.preventDefault();
        onOpenDetail(items[index - 1].id);
      } else if (event.key === 'ArrowRight' && index + 1 < items.length) {
        event.preventDefault();
        onOpenDetail(items[index + 1].id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    immersive,
    infoOpen,
    items,
    onBack,
    onOpenDetail,
    onToggleImmersive,
    onToggleInfo,
    onToggleMatte,
    onTogglePlay,
    toggleFullscreen,
  ]);

  // 双击展开的窗口期内先把真实内容蒙住，等克隆图飞到位再露出。
  const [veiled, setVeiled] = useState(() => expanding());
  useEffect(() => {
    if (!veiled) return;
    // 与 expandRevealDelay() + 160ms 的揭示动画精确对齐；
    // 提前在 520ms 收口会 cancel 掉还没播完的淡入（延迟较大时尤其明显）。
    const timer = window.setTimeout(() => setVeiled(false), expandRevealDelay() + 160 + 32);
    return () => window.clearTimeout(timer);
  }, [veiled]);

  // 揭示与克隆飞行共用 expand.ts 的时钟：飞行 380ms 起淡入 160ms，
  // 克隆 420ms 落位时真实内容已有可见透明度，交接不留空窗。
  useEffect(() => {
    if (!veiled) return;
    const track = trackRef.current;
    if (!track) return;
    const animation = track.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: 160,
      delay: expandRevealDelay(),
      easing: 'cubic-bezier(0.2, 0.7, 0.25, 1)',
      fill: 'both',
    });
    return () => animation.cancel();
  }, [veiled]);

  // 滑动提交前，画面/环境层/图注仍以退出中的那张为准，避免目标图提前跳变。
  // 邻屏索引也必须从“已提交的中心图”推，而不是从目标路由推。
  const displayItem = slide ? slide.from : center;
  const displayIndex = items.findIndex((entry) => entry.id === displayItem.id);

  // 底部胶卷：以当前图为中心，左右各取几张相邻图，暗示「一条无限胶卷」。
  const filmstrip =
    displayIndex < 0
      ? []
      : items.slice(
          Math.max(0, displayIndex - FILMSTRIP_RADIUS),
          Math.min(items.length, displayIndex + FILMSTRIP_RADIUS + 1),
        );

  // 底部胶卷自动将当前缩略图平滑居中。
  useEffect(() => {
    const strip = filmstripRef.current;
    if (!strip) return;
    const current = strip.querySelector<HTMLElement>('.view__filmstrip-item.is-current');
    if (!current) return;
    const targetLeft = current.offsetLeft - strip.clientWidth / 2 + current.clientWidth / 2;
    strip.scrollTo({ left: Math.max(0, targetLeft), behavior: 'smooth' });
  }, [displayItem.id]);

  // 邻屏（±1）挂载时已经各拉一张 t512；这里只补窗口外围的 ±2/±3。
  // 停留 800ms 后再预取：首屏与邻屏先拿到带宽，连续快速翻页时旧的定时器被清掉，
  // 不会为中途掠过、根本没停留的图浪费流量。同一 URL 只预取一次（见上面的 Set）。
  useEffect(() => {
    if (displayIndex < 0 || slowNetwork()) return;
    const timer = window.setTimeout(() => {
      prefetchPreviewWindow(items, displayIndex, paths);
    }, 800);
    return () => window.clearTimeout(timer);
  }, [displayIndex, items, paths]);

  const navigateDir = useCallback(
    (direction: -1 | 1) => {
      if (slideRef.current) return;
      const index = items.findIndex((entry) => entry.id === centerRef.current.id);
      const next = items[index + direction];
      if (next) onOpenDetail(next.id);
    },
    [items, onOpenDetail],
  );

  // 轨道常驻 -100%：pane1 是当前屏。往下一张（dir=1）动画到 -200%，
  // 新图必须放在 pane2；往上一张（dir=-1）动画到 0，新图放在 pane0。
  const panes: (WallItem | undefined)[] = slide
    ? slide.dir === 1
      ? [undefined, slide.from, slide.to]
      : [slide.to, slide.from, undefined]
    : [
        displayIndex > 0 ? items[displayIndex - 1] : undefined,
        center,
        displayIndex >= 0 && displayIndex + 1 < items.length
          ? items[displayIndex + 1]
          : undefined,
      ];

  const trackClass =
    'view__track' + (slide ? (slide.dir === 1 ? ' view__track--next' : ' view__track--prev') : '');

  return (
    <article
      className={
        'view view--detail' +
        (infoOpen ? ' view--detail-info' : '') +
        (veiled ? ' view--expanding' : '') +
        (matte ? ' view--matte' : '')
      }
      ref={shellRef}
      tabIndex={-1}
      aria-labelledby="detail-title"
    >
      <h1 className="sr-only" id="detail-title">
        图片详情：{heroTitleOf(item)}
      </h1>
      {/* 环境层：同一张图的低分辨率副本，模糊 + 缓漂移，给 contain 留下的黑边一点空气。 */}
      <div
        className="view__ambient"
        style={{ backgroundImage: `url("${tierUrl(paths, 't512', displayItem.id)}")` }}
        aria-hidden="true"
      />
      <div className="view__stage">
        <div className={trackClass} ref={trackRef} onAnimationEnd={commitSlide}>
          {panes.map((pane, paneIndex) =>
            pane ? (
              <Pane
                key={pane.id}
                item={pane}
                paths={paths}
                apiMode={apiMode}
                originalProxy={originalProxy}
                interactive={!slide && pane.id === center.id}
                // 滑动期间 outgoing 保留已加载锐利层，incoming 也继续升档。
                showSharp={slide ? true : pane.id === center.id}
                onNavigate={navigateDir}
                onClose={onBack}
              />
            ) : (
              <div className="view__pane" key={'empty-' + paneIndex} aria-hidden="true" />
            ),
          )}
        </div>
      </div>
      <div className="view__scrim" aria-hidden="true" />
      {playing ? <div className="view__playbar" key={item.id} aria-hidden="true" /> : null}

      {/* 左下 Hero 图注：角色 · 作品 作主标题（最多两行不轻易腰斩），尺寸/分级/日期/序号退成一行小字。 */}
      <div className="view__caption view__chrome" key={displayItem.id}>
        <span className="view__caption-name">{heroTitleOf(displayItem)}</span>
        <span className="view__caption-meta">
          {displayIndex >= 0 ? (
            <>
              <span>
                {String(displayIndex + 1).padStart(2, '0')} / {items.length}
              </span>
              <span className="view__caption-sep" aria-hidden="true">·</span>
            </>
          ) : null}
          {Math.round(displayItem.w)} × {Math.round(displayItem.h)}
          <span className="view__caption-sep" aria-hidden="true">·</span>
          {ratingLabel(displayItem.rt)}
          <span className="view__caption-sep" aria-hidden="true">·</span>
          {formatDateTime(displayItem.mtime).slice(0, 10)}
        </span>
      </div>

      {/* 右上统一浮动玻璃工具舱：放映 / 留白 / 单色 / 暂存 / 沉浸 | 信息 / 全屏 / 关闭。 */}
      <div className="view__topbar view__chrome" role="group" aria-label="详情工具">
        <button
          type="button"
          className={'view__tool view__tool--aux' + (playing ? ' is-on' : '')}
          onClick={onTogglePlay}
          title={playing ? '暂停放映（P）' : '自动放映（P）'}
          aria-label={playing ? '暂停放映（P）' : '自动放映（P）'}
          aria-pressed={playing}
        >
          {playing ? (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <path d="M9 5v14" />
              <path d="M15 5v14" />
            </svg>
          ) : (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M8 5.5v13l11-6.5z" />
            </svg>
          )}
        </button>
        <button
          type="button"
          className={'view__tool view__tool--aux' + (matte ? ' is-on' : '')}
          onClick={onToggleMatte}
          title={matte ? '退出留白画框（M）' : '留白画框（M）'}
          aria-label={matte ? '退出留白画框（M）' : '留白画框（M）'}
          aria-pressed={matte}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="3.5" y="3.5" width="17" height="17" rx="1.5" />
            <rect x="7" y="7" width="10" height="10" rx="0.8" />
          </svg>
        </button>
        {onToggleMono ? (
          <button
            type="button"
            className={'view__tool view__tool--aux' + (mono ? ' is-on' : '')}
            onClick={onToggleMono}
            title={mono ? '恢复彩色（N）' : '单色预览（N）'}
            aria-label={mono ? '恢复彩色（N）' : '单色预览（N）'}
            aria-pressed={mono}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
              <circle cx="12" cy="12" r="8.5" />
              <path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor" stroke="none" />
            </svg>
          </button>
        ) : null}
        <button
          type="button"
          className={'view__tool view__tool--aux' + (immersive ? ' is-on' : '')}
          onClick={onToggleImmersive}
          title="沉浸模式（H）"
          aria-label="沉浸模式（H）"
          aria-pressed={immersive}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z" />
            <circle cx="12" cy="12" r="2.5" />
          </svg>
        </button>
        <span className="view__topbar-sep" aria-hidden="true" />
        <button
          type="button"
          className={'view__tool' + (infoOpen ? ' is-on' : '')}
          onClick={onToggleInfo}
          title="信息（I）"
          aria-label={infoOpen ? '收起信息（I）' : '显示信息（I）'}
          aria-pressed={infoOpen}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 11.5v5" />
            <path d="M12 7.8h.01" />
          </svg>
        </button>
        <button
          type="button"
          className="view__tool"
          onClick={toggleFullscreen}
          title="全屏（F）"
          aria-label="全屏（F）"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 9V5.5A1.5 1.5 0 0 1 5.5 4H9" />
            <path d="M20 9V5.5A1.5 1.5 0 0 0 18.5 4H15" />
            <path d="M4 15v3.5A1.5 1.5 0 0 0 5.5 20H9" />
            <path d="M20 15v3.5A1.5 1.5 0 0 1 18.5 20H15" />
          </svg>
        </button>
        <button
          type="button"
          className="view__tool view__tool--close"
          onClick={onBack}
          title="返回列表（Esc）"
          aria-label="返回列表（Esc）"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
            <path d="M6 6l12 12" />
            <path d="M18 6 6 18" />
          </svg>
        </button>
      </div>

      {/* 左右边缘翻页热区：高对比毛玻璃圆钮，贴靠外缘不遮主体。 */}
      <button
        type="button"
        className="view__edge view__edge--prev view__chrome"
        onClick={() => navigateDir(-1)}
        disabled={displayIndex <= 0}
        title="上一张（←）"
        aria-label="上一张（←）"
      >
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m15 5-7 7 7 7" />
        </svg>
      </button>
      <button
        type="button"
        className="view__edge view__edge--next view__chrome"
        onClick={() => navigateDir(1)}
        disabled={displayIndex < 0 || displayIndex + 1 >= items.length}
        title="下一张（→）"
        aria-label="下一张（→）"
      >
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m9 5 7 7-7 7" />
        </svg>
      </button>

      {/* 底部连续居中胶卷：支持滚轮横滚与点击直达。 */}
      {filmstrip.length > 1 ? (
        <div
          className="view__filmstrip view__chrome"
          ref={filmstripRef}
          role="group"
          aria-label="相邻图片"
          onWheel={(event) => {
            if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
              event.currentTarget.scrollLeft += event.deltaY;
            }
          }}
        >
          {filmstrip.map((entry) => (
            <button
              key={entry.id}
              type="button"
              className={'view__filmstrip-item' + (entry.id === displayItem.id ? ' is-current' : '')}
              onClick={() => {
                // 滑动中先把当前 slide 安全提交；目标延后到提交后的 effect 里再切。
                if (slideRef.current) {
                  pendingFilmstrip.current = entry.id;
                  commitSlide();
                  return;
                }
                if (entry.id !== item.id) onOpenDetail(entry.id);
              }}
              title={heroTitleOf(entry)}
              aria-label={heroTitleOf(entry)}
              aria-current={entry.id === displayItem.id ? 'true' : undefined}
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
      ) : null}

      {immersive ? (
        <button
          type="button"
          className="view__immersive-exit"
          ref={immersiveExitRef}
          onClick={onToggleImmersive}
          aria-keyshortcuts="H Escape"
          title="按 H 或 Esc 退出沉浸模式"
        >
          沉浸模式 · 退出
        </button>
      ) : null}
    </article>
  );
}
