import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { Rect } from '../lib/expand';
import { displayTag, formatDateTime, formatSize, ratingLabel } from '../lib/format';
import { heroTitleOf } from '../lib/itemDetail';
import { detailHref } from '../lib/router';
import type { TierPaths, WallItem } from '../source/types';
import type { WallPhase } from '../state/useWall';
import {
  cellTilesInView,
  layoutWorldRange,
  measureWorld,
  rebaseCamera,
  visibleSlice,
  worldRowSlice,
  type CellSpec,
  type LaidTile,
  type PlacedTile,
  type TileRect,
} from '../lib/world';
import { WallCard } from './WallCard';

/** 侧栏功能键的操纵句柄：按钮走 ref 直接调用，不经过 React 状态（缩放不触发全树重渲染）。 */
export interface WallControls {
  /** 以可见区中心为锚缩放（factor>1 放大）。 */
  zoomBy: (factor: number) => void;
  /** 缩放复位到 100%。 */
  zoomReset: () => void;
  /** 回到起点（无限空间回格子原点；有限世界回顶部）。 */
  goHome: () => void;
  /** 随机跳一处：跳到远处随机格子，起点仍由「回到起点」负责。 */
  jumpRandom: () => void;
  /** 详情打开：相机推近到这张卡，墙与详情落在同一空间。 */
  pushIn: (itemId: string, index?: number) => void;
  /** 详情返回：相机拉回打开前的位置与缩放。 */
  pullBack: () => void;
  /** 新墙接管相机：清掉旧墙的推近快照，不做拉回。 */
  cancelPush: () => void;
  /** 焦点归还：跳过 panToTile，优先匹配被点的 index。 */
  focusReturnTile: (itemId: string, instanceKey?: string) => boolean;
}

/** 世界比视口宽多少：留出横向可平移的余量。 */
const WORLD_OVERSCAN = 1.28;
const WORLD_MIN_WIDTH = 1180;
const GAP = 4;
const TARGET_ROW_HEIGHT = 268;
const ZOOM_MIN = 0.35;
const ZOOM_MAX = 2.2;
const LOAD_AHEAD = 900;
const LOW_ZOOM_OVERSCAN = 300;
const LOW_ZOOM_OVERSCAN_MAX = 0.65;
const HINT_SEEN_KEY = 'kanalib.hint.seen';
/** 概要浮卡触发阈值：屏幕尺寸小于此值时改用外置 Quick-Peek 浮卡，避免在迷你卡片内截断。 */
const SUMMARY_INLINE_MIN_W = 240;
const SUMMARY_INLINE_MIN_H = 200;
const SUMMARY_EXCLUDED_CATEGORIES = new Set(['rating', 'style', 'meta']);
const CHIP_PRIORITY = ['character', 'copyright', 'artist', 'general', 'manual'];
/** 左键按下后位移超过这个距离（CSS px）就不再算单击。 */
const CLICK_SLOP = 6;
/** 单击聚焦/退聚焦的消歧延迟；退聚焦必须对齐双击窗口，杜绝双击中途先缩回。 */
const SINGLE_TAP_MS = 200;
const DOUBLE_TAP_MS = 400;
const FOCUS_EXIT_MS = DOUBLE_TAP_MS;
/** 详情推近/拉回采用固定时长缓动，避免指数长尾或掉帧时拖延数秒。 */
const PUSH_IN_MS = 300;
const PULL_BACK_MS = 260;
/** 惯性按时间指数衰减，60/120/144Hz 手感一致。 */
const INERTIA_TAU = 200;
/** 长按概要后的原生 contextmenu 保护窗口。 */
const CONTEXT_MENU_GUARD_MS = 1100;
/** 相机屏幕坐标超过这个量级就 rebase（§1.1 坐标防漂移）。 */
const REBASE_LIMIT = 1e7;
/** 有限世界惯性撞边界的视觉回弹：位移上限 28px、时长 220ms（P2-9）。 */
const BOUNCE_MAX = 28;
const BOUNCE_MS = 220;
/** 缩放比例提示：最后一次缩放后停留 800ms，再用 300ms 淡出（P2-9）。 */
const ZOOM_PIP_HOLD = 800;
const ZOOM_PIP_FADE = 300;
/** 这些元素自己处理手势，画布不接管。 */
const INTERACTIVE = 'button, a, input, select, textarea, [role="button"]';

/** 首屏骨架的图位比例：只在 boot/首片未到时出现，不参与真实布局。 */
const SKELETON_SLOTS = [0.78, 1.32, 0.92, 1.18, 0.72, 1.44, 0.86, 1.1, 1.36, 0.68, 1.02, 0.84];

/** 空布局的稳定引用：无限模式/空墙不每次渲染都新建对象。 */
const EMPTY_TILES: LaidTile[] = [];
const EMPTY_LAYOUT = { tiles: EMPTY_TILES, height: 0 };

/** 卡片在 DOM 里的稳定身份/顺序：不含 rect，聚焦重排时节点不会被移动或重挂。 */
function tileRenderKey(tile: { item: WallItem; index: number }): string {
  const cell = (tile as { cell?: { b: number; c: number } }).cell;
  return (
    (cell ? cell.b + ':' + cell.c + ':' : 'flat:') +
    String(tile.index).padStart(5, '0') +
    ':' +
    tile.item.id
  );
}

/** 缩放档位量化：低倍浏览统一走 t256，避免缩放时每帧震荡 srcset。 */
function quantizeScale(z: number): number {
  return z <= 0.58 ? 0.35 : z <= 0.9 ? 0.7 : z <= 1.3 ? 1 : 1.6;
}

function overscanForZoom(zoom: number, infinite: boolean): number {
  return !infinite && zoom < LOW_ZOOM_OVERSCAN_MAX ? LOW_ZOOM_OVERSCAN : LOAD_AHEAD;
}

const MAX_CELLS_PER_AXIS = 64;

interface CellRange {
  c0: number;
  c1: number;
  b0: number;
  b1: number;
}

/** 无限画布：按当前相机与自适应外扩算出整数格范围（缩放越小，屏外留白越少）。 */
function viewCellRange(
  cam: Camera,
  origin: { x: number; y: number },
  width: number,
  height: number,
  cellWidth: number,
  cellHeight: number,
): CellRange {
  if (!(cellWidth > 0) || !(cellHeight > 0) || !(cam.zoom > 0)) {
    return { c0: 0, c1: -1, b0: 0, b1: -1 };
  }
  const margin = cam.zoom < 0.65 ? 0.12 : 0.35;
  const pad = Math.round(Math.min(cellWidth, cellHeight) * margin);
  const vx = cam.x / cam.zoom + origin.x;
  const vy = cam.y / cam.zoom + origin.y;
  const vw = width / cam.zoom;
  const vh = height / cam.zoom;
  const c0 = Math.floor((vx - pad) / cellWidth);
  const b0 = Math.floor((vy - pad) / cellHeight);
  const c1 = Math.min(Math.floor((vx + vw + pad) / cellWidth), c0 + MAX_CELLS_PER_AXIS - 1);
  const b1 = Math.min(Math.floor((vy + vh + pad) / cellHeight), b0 + MAX_CELLS_PER_AXIS - 1);
  return { c0, c1, b0, b1 };
}

export interface WallViewProps {
  items: WallItem[];
  paths: TierPaths;
  phase: WallPhase;
  hasMore: boolean;
  resetKey: string;
  filtered: boolean;
  /** 条目只会向后追加、顺序不会被重排时为 true：布局可以暂扣不满的行，已渲染的卡永不移动。 */
  stableAppend?: boolean;
  /**
   * 无限空间（§1.1 / 规则 11）：上/下/左/右都能一直走，没有边界。
   * 首页随机墙与单个标签的随机墙开启；显式排序仍用有限世界，避免排序失效。
   */
  infinite?: boolean;
  /** 无限空间要求条目全量到齐后再生成，否则分片到达会让整屏重排。 */
  ready?: boolean;
  /** 静态筛选正在补命中分片：空集合先显示骨架，不要提前报“没有图片”。 */
  selecting?: boolean;
  /** 世界种子：决定每个格子拿哪批图（刷新即换）。 */
  worldSeed?: number;
  /** 标签 → 张数，透传给卡片角标。 */
  tagCounts?: ReadonlyMap<string, number>;
  /** 当前标签墙的标签；卡面不再重复它。 */
  activeTag?: string | null;
  /** 筛选/二级墙为空时的标题；不传用通用文案。 */
  emptyText?: string;
  /** 空态第二行提示；不传用「换个标签或清掉筛选再看」。 */
  emptyHint?: string;
  /** 空态动作（清空搜索 / 回总览等）；由 App 按当前路由给出。 */
  emptyAction?: ReactNode;
  /** 当前聚焦卡 id（受控）；单击卡片时由视图层上抛。 */
  spotlightId?: string | null;
  /** 聚焦卡在 items 里的下标；同一 id 出现多次时用它区分被点的实例。 */
  spotlightIndex?: number | null;
  /** 聚焦卡的世界坐标中心；从详情返回时用它恢复聚焦位置。 */
  spotlightAnchor?: { x: number; y: number } | null;
  /** 点击瞬间被点卡片的世界矩形；重排以它为锚，点哪张就放大哪张。 */
  spotlightAnchorRect?: Rect | null;
  onSpotlightChange?: (
    item: WallItem | null,
    anchor?: { x: number; y: number },
    rect?: Rect,
    index?: number,
  ) => void;
  onLoadMore: () => void;
  /**
   * 展开全屏（双击 / Enter / 触屏单击）。origin 是卡片矩形，详情页用它把图片
   * 从卡片位置"长"到全屏；键盘路径没有矩形，传 undefined 就直接切。
   */
  onOpen: (item: WallItem, index: number, origin?: Rect, src?: string) => void;
  /** 右键 / 长按概要：大卡叠在卡内，小卡弹出 Quick-Peek 浮卡。 */
  onSummary: (item: WallItem) => void;
  /** 当前叠着概要层的卡片 id；null 表示没有。 */
  summaryId?: string | null;
  onCloseSummary?: () => void;
  /** 点击标签胶囊直接进入单标签墙。 */
  onTagClick?: (tag: string) => void;
  /** 侧栏功能键写进来的操纵句柄（缩放/复位/回到起点）。 */
  controlsRef?: RefObject<WallControls | null>;
  /**
   * 详情盖在墙上面：墙仍挂载（U2），但全局快捷键必须让给详情。
   * `inert` 只挡 DOM 内的焦点与指针，挡不住 window 级 keydown 监听。
   * 同时冻结渲染集（见 rendered），被盖住期间不再新挂卡。
   */
  suspended?: boolean;
  onFocusItems?: (items: WallItem[]) => void;
  onRetry: () => void;
}

interface Camera {
  x: number;
  y: number;
  zoom: number;
}

interface PushSnapshot {
  camera: Camera;
  origin: { x: number; y: number };
  signature: string;
}

interface PointerState {
  active: boolean;
  id: number;
  startX: number;
  startY: number;
  camX: number;
  camY: number;
  moved: boolean;
  lastX: number;
  lastY: number;
  vx: number;
  vy: number;
  lastT: number;
  /** 按下时命中的卡片：setPointerCapture 之后 pointerup 的 target 会被重定向到画布，必须提前记住。 */
  downTile: HTMLElement | null;
  /** 双指缩放结束后的剩余单指不能再触发单击（否则会点空白关聚焦）。 */
  suppressTap: boolean;
}

const IDLE_POINTER: PointerState = {
  active: false,
  id: -1,
  startX: 0,
  startY: 0,
  camX: 0,
  camY: 0,
  moved: false,
  lastX: 0,
  lastY: 0,
  vx: 0,
  vy: 0,
  lastT: 0,
  downTile: null,
  suppressTap: false,
};

/**
 * 空间层：一面比视口大的墙，左键拖拽平移、滚轮纵向滚动、Ctrl+滚轮缩放。
 * 只渲染视野内的卡片（按 y 二分），所以一万条也能拖得动。
 */
export function WallView({
  items,
  paths,
  phase,
  hasMore,
  resetKey,
  filtered,
  stableAppend = false,
  infinite = false,
  ready = true,
  selecting = false,
  worldSeed = 1,
  tagCounts,
  activeTag,
  emptyText,
  emptyHint,
  emptyAction,
  spotlightId,
  spotlightIndex,
  spotlightAnchor,
  spotlightAnchorRect: _spotlightAnchorRect,
  onSpotlightChange,
  onLoadMore,
  onOpen,
  onSummary,
  summaryId,
  onCloseSummary,
  onTagClick,
  controlsRef,
  suspended = false,
  onFocusItems,
  onRetry,
}: WallViewProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const hostRectRef = useRef({ left: 0, top: 0 });
  /** 直接写 .world transform：平移/缩放时不经 React 重渲染覆盖。 */
  const worldRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ w: 1440, h: 900 });
  const [camera, setCamera] = useState<Camera>({ x: 0, y: 0, zoom: 1 });
  const [dragging, setDragging] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  /** 被操作的卡片实例键（含格子坐标）：同一张图出现多次时只亮被点的那一张。 */
  const [activeTileKey, setActiveTileKey] = useState<string | null>(null);
  /** 聚焦回调要在同一次事件里判断"是不是已经聚焦"，读 state 会拿到上一帧。 */
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  const activeTileKeyRef = useRef(activeTileKey);
  activeTileKeyRef.current = activeTileKey;
  /** 聚焦后仅“必要时”补一次最小平移，这一层让那次平移走 420ms。 */
  const [cameraTween, setCameraTween] = useState(false);
  const cameraTweenRef = useRef(cameraTween);
  cameraTweenRef.current = cameraTween;

  // 缩放比例提示（P2-9）：瞬态交互反馈，悬停时可交互并暂停淡出。
  const zoomPipRef = useRef<HTMLDivElement | null>(null);
  const zoomPipTextRef = useRef<HTMLButtonElement | null>(null);
  const zoomPipHold = useRef(0);
  const scheduleZoomFade = useCallback(() => {
    window.clearTimeout(zoomPipHold.current);
    zoomPipHold.current = window.setTimeout(() => {
      const pip = zoomPipRef.current;
      if (!pip || pip.matches(':hover, :focus-within')) return;
      pip.classList.remove('is-visible');
    }, ZOOM_PIP_HOLD + ZOOM_PIP_FADE + 50);
  }, []);
  const flashZoom = useCallback(
    (zoom: number) => {
      const text = Math.round(zoom * 100) + '%';
      const label = zoomPipTextRef.current;
      if (label && label.textContent !== text) label.textContent = text;
      zoomPipRef.current?.classList.add('is-visible');
      scheduleZoomFade();
    },
    [scheduleZoomFade],
  );
  useEffect(
    () => () => {
      window.clearTimeout(zoomPipHold.current);
    },
    [],
  );

  // 首屏轻量提示：交互一次后记住，刷新不再反复打扰。
  const [hintSeen, setHintSeen] = useState(() => {
    try {
      return localStorage.getItem(HINT_SEEN_KEY) === '1';
    } catch {
      return false;
    }
  });
  const markHintSeen = useCallback(() => {
    if (hintSeen) return;
    setHintSeen(true);
    try {
      localStorage.setItem(HINT_SEEN_KEY, '1');
    } catch {
      /* ignore */
    }
  }, [hintSeen]);

  /** 卡片按压态（解决 setPointerCapture 抢走 CSS :active 的问题）。 */
  const [pressedKey, setPressedKey] = useState<string | null>(null);
  /** 右键/长按触发卡片的视口矩形：用于决定走卡内概要还是外置 Quick-Peek 浮卡。 */
  const [summaryAnchor, setSummaryAnchor] = useState<Rect | null>(null);
  /** 右键/长按命中的卡片实例：概要层只叠在这一张上。 */
  const [summaryTileKey, setSummaryTileKey] = useState<string | null>(null);
  /** 聚焦栏复制链接瞬态提示。 */
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const copyTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(copyTimer.current), []);
  const copyItemLink = useCallback((id: string) => {
    const link = new URL(detailHref(id), window.location.href).href;
    void navigator.clipboard?.writeText(link).then(
      () => {
        setCopiedId(id);
        window.clearTimeout(copyTimer.current);
        copyTimer.current = window.setTimeout(() => setCopiedId(null), 1600);
      },
      () => undefined,
    );
  }, []);
  useEffect(() => {
    if (!summaryId) {
      setSummaryAnchor(null);
      setSummaryTileKey(null);
    }
  }, [summaryId]);

  const cameraRef = useRef<Camera>(camera);
  /** 回弹偏移的同步 ref：相机帧直接写 DOM 时不能读到上一帧 state。 */
  const bounceRef = useRef({ x: 0, y: 0 });
  const sizeRef = useRef(size);
  sizeRef.current = size;

  // --seam-h 在移动端是 calc(...)，parseFloat 会拿到 NaN。直接量 .seam 的真实矩形，
  // 并把结果放进 state：侧栏收起、旋转、底栏切换时有限墙世界宽与夹取边界立即刷新。
  const [seamSize, setSeamSize] = useState({ w: 0, h: 0 });
  const seamWidthRef = useRef(0);
  const seamHeightRef = useRef(0);
  useEffect(() => {
    const read = () => {
      const seam =
        document.querySelector<HTMLElement>('.seam.rail') ??
        document.querySelector<HTMLElement>('.seam');
      if (!seam) return;
      const box = seam.getBoundingClientRect();
      const bottom = window.innerWidth <= 760;
      const next = bottom
        ? { w: 0, h: Math.max(0, Math.round(box.height)) }
        : { w: Math.max(0, Math.round(box.width)), h: 0 };
      seamWidthRef.current = next.w;
      seamHeightRef.current = next.h;
      setSeamSize((current) =>
        current.w === next.w && current.h === next.h ? current : next,
      );
    };
    read();
    const frame = window.requestAnimationFrame(read);
    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(read) : null;
    const seam =
      document.querySelector<HTMLElement>('.seam.rail') ??
      document.querySelector<HTMLElement>('.seam');
    if (seam) observer?.observe(seam);
    const mutation =
      typeof MutationObserver !== 'undefined' ? new MutationObserver(read) : null;
    mutation?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
      subtree: true,
    });
    window.addEventListener('resize', read);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', read);
      observer?.disconnect();
      mutation?.disconnect();
    };
  }, []);

  // size.w 是整块画布（含缝下区域）；窄屏阈值按整宽判定。

  const narrow = size.w <= 760;
  const viewWidth = Math.max(200, size.w);
  // 有限墙条目极少（例如暂存 2–6 张或小标签）时收合至可视宽，避免首屏直接裁出右边界。
  const compactFinite = !infinite && items.length > 0 && items.length <= 6;
  const worldWidth = narrow
    ? viewWidth
    : compactFinite
      ? Math.max(480, viewWidth - seamSize.w - 32)
      : Math.max(WORLD_MIN_WIDTH, Math.round(size.w * WORLD_OVERSCAN));
  // 窄屏把世界行高收到可见宽度的 0.55 倍：一张卡大致正好放进一列，不再横向切卡。
  const rowTargetHeight = narrow
    ? Math.round(Math.min(TARGET_ROW_HEIGHT, viewWidth * 0.55))
    : TARGET_ROW_HEIGHT;
  // 顺序稳定 + 还有下一片：末尾不满的行先不进布局，这样追加分片时
  // 已经渲染出来的卡片一个像素都不会动（P0：滚到底加载后"已看内容不抖动"）。
  // 筛选/排序/标签墙的列表会因为新数据整体重排，那些场景必须把不满的行画出来，
  // 否则可能整页空白；数据全部到齐后再拉伸最后一行，视觉上收口。
  const includePartialRow = !(stableAppend && hasMore);
  const stretchPartialRow = !hasMore;
  // 同一 id 可能出现多次：优先用调用方给的下标定位实例；下标失效（换筛选/换页）
  // 才回退到按 id 找第一张，避免把两张同图一起放大。
  const spotlightResolvedIndex = useMemo(() => {
    if (!spotlightId) return null;
    if (spotlightIndex != null && items[spotlightIndex]?.id === spotlightId) {
      return spotlightIndex;
    }
    const index = items.findIndex((item) => item.id === spotlightId);
    return index >= 0 ? index : null;
  }, [items, spotlightId, spotlightIndex]);
  const worldOptions = useMemo(
    () => ({
      width: worldWidth,
      gap: GAP,
      targetHeight: rowTargetHeight,
      includePartialRow,
      stretchPartialRow,
    }),
    [worldWidth, rowTargetHeight, includePartialRow, stretchPartialRow],
  );

  // 有限墙先只算行几何（每行起止下标/高度），卡片 rect 只物化视口附近的行。
  // 非破坏性聚焦（浮雕式原位抬升）：聚焦不再撕裂或重排邻图，完全消除黑洞。
  const geometry = useMemo(
    () => (infinite ? null : measureWorld(items, worldOptions)),
    [infinite, items, worldOptions],
  );

  // 行级缓存：平移时复用已物化的行，卡片对象与 rect 引用保持稳定，
  // WallCard 的 memo 才能继续跳过纯平移重渲染。
  const rowCache = useMemo(
    () => new Map<number, LaidTile[]>(),
    [geometry, items, worldOptions],
  );

  const viewTop = camera.y / camera.zoom;
  const viewBottom = (camera.y + size.h) / camera.zoom;
  const layout = useMemo(() => {
    // 无限空间不排整墙：一万条跑一遍 justified rows 纯属浪费，格子按需生成就够了。
    if (infinite) return EMPTY_LAYOUT;
    if (!geometry) return EMPTY_LAYOUT;
    const rowWindow = worldRowSlice(geometry.rows, viewTop, viewBottom, overscanForZoom(camera.zoom, infinite));
    const pruneFrom = rowWindow.start - 8;
    const pruneTo = rowWindow.end + 8;
    for (const key of rowCache.keys()) {
      if (key < pruneFrom || key >= pruneTo) rowCache.delete(key);
    }
    const tiles: LaidTile[] = [];
    for (let row = rowWindow.start; row < rowWindow.end; row += 1) {
      let laid = rowCache.get(row);
      if (!laid) {
        laid = layoutWorldRange(items, worldOptions, geometry, row, row + 1);
        rowCache.set(row, laid);
      }
      tiles.push(...laid);
    }
    return { tiles, height: geometry.height };
  }, [
    infinite,
    geometry,
    rowCache,
    items,
    worldOptions,
    viewTop,
    viewBottom,
    camera.zoom,
  ]);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  // 有限墙条目很少时（示例库的标签只有 3 张），内容比视口矮还贴顶会显得像没排完；
  // 给一段纯视觉的垂直余量把内容放到视口中间。聚焦时也保留，避免开/关聚焦时整墙上下跳。
  const verticalSlack =
    !infinite && layout.height > 0 && layout.height < size.h
      ? Math.round((size.h - layout.height) / 2)
      : 0;

  /** 直接把相机写进 .world 的 transform：合成层每帧跟手，React 不参与。 */
  const applyWorldTransform = useCallback(
    (cam: Camera, bounceOffset: { x: number; y: number }) => {
      const world = worldRef.current;
      if (!world) return;
      world.style.transform =
        'translate3d(' +
        (-cam.x + bounceOffset.x) +
        'px,' +
        (-cam.y + bounceOffset.y + verticalSlack) +
        'px,0) scale(' +
        cam.zoom +
        ')';
    },
    [verticalSlack],
  );

  /** 手势停顿后补一次 state：保证 onFocusItems / onLoadMore 读到最终相机。 */
  const cameraSyncTimer = useRef(0);
  const scheduleCameraSync = useCallback(() => {
    window.clearTimeout(cameraSyncTimer.current);
    cameraSyncTimer.current = window.setTimeout(() => {
      cameraSyncTimer.current = 0;
      setCamera(cameraRef.current);
    }, 90);
  }, []);
  useEffect(() => () => window.clearTimeout(cameraSyncTimer.current), []);

  // 无限空间（§1.1 / 规则 11）：世界没有尺寸，空间切成格子按需生成。
  // 格子边长约 0.72 个视口 —— 一屏能看到 2–3 个格子，视野内维持 30–45 张（v3 基线 39–49）。
  // 早先取 1.15 倍视口，一屏只有一个格子，整面墙像被放大了一档。
  const cellWidth = narrow
    ? Math.max(260, viewWidth)
    : Math.max(760, Math.round(viewWidth * 0.72));
  // 窄屏格子按"两列三行"反推：行高 ≈ 可见宽/2/1.33，三层加起来约等于可见宽 × 1.15。
  const cellHeight = narrow
    ? Math.max(320, Math.round(viewWidth * 1.15))
    : Math.max(520, Math.round(size.h * 0.72));
  const cellSpec = useMemo<CellSpec>(
    () => ({ items, seed: worldSeed, cellWidth, cellHeight, gap: GAP }),
    [items, worldSeed, cellWidth, cellHeight],
  );
  // 同一次 cellSpec 生命周期内缓存格子排布：平移时卡片对象与 rect 引用保持稳定，
  // 配合 WallCard memo，视野内卡片无需逐帧重渲染。
  const cellCache = useMemo(() => new Map<string, PlacedTile[]>(), [cellSpec]);
  // DOM 坐标不随相机无限增长：origin 是参考系偏移（整格倍数），rebase 时整体平移。
  // camera 是相对相机，绝对相机 = camera + origin * zoom（见 world.ts 的 rebaseCamera）。
  const [origin, setOrigin] = useState({ x: 0, y: 0 });
  const originRef = useRef(origin);
  originRef.current = origin;
  /** 同步写 ref：紧随其后的 centerOnWorld / pushIn 必须立刻读到新参考系。 */
  const setOriginSync = useCallback((next: { x: number; y: number }) => {
    originRef.current = next;
    setOrigin(next);
  }, []);
  // 相机换算成"世界坐标里的可见矩形"（未乘缩放）；含 origin 才是绝对世界坐标。
  // 无限模式先把相机换算成整数格范围：相机在同一格内移动时不重建卡片。
  const gridRange = infinite
    ? viewCellRange(camera, origin, size.w, size.h, cellWidth, cellHeight)
    : null;
  const c0 = gridRange?.c0 ?? 0;
  const c1 = gridRange?.c1 ?? -1;
  const b0 = gridRange?.b0 ?? 0;
  const b1 = gridRange?.b1 ?? -1;
  // 聚焦卡所在的格子：用锚点反推格号，用来精准定位同图多实例里被点的那一张。
  const spotlightCell = useMemo(() => {
    if (!infinite || !spotlightId || !spotlightAnchor) return null;
    return {
      b: Math.floor(spotlightAnchor.y / cellHeight),
      c: Math.floor(spotlightAnchor.x / cellWidth),
      itemId: spotlightId,
      itemIndex: spotlightResolvedIndex,
    };
  }, [infinite, spotlightId, spotlightResolvedIndex, spotlightAnchor, cellHeight, cellWidth]);

  const cellTiles = useMemo(() => {
    if (!infinite || c1 < c0 || b1 < b0) return [];
    // 非破坏性聚焦：底层无限网格始终保持零空洞满铺，不再重排或删除邻卡。
    // 只按整数格取数：相机在同一组格子内移动时不重算。
    const spanW = Math.max(0, (c1 - c0 + 1) * cellSpec.cellWidth - 0.001);
    const spanH = Math.max(0, (b1 - b0 + 1) * cellSpec.cellHeight - 0.001);
    return cellTilesInView(
      cellSpec,
      {
        x: c0 * cellSpec.cellWidth,
        y: b0 * cellSpec.cellHeight,
        w: spanW,
        h: spanH,
      },
      0,
      cellCache,
    );
  }, [infinite, cellSpec, cellCache, c0, c1, b0, b1]);

  const clampCamera = useCallback(
    (cam: Camera): Camera => {
      // 无限空间不夹取：任一方向都能一直走（规则 11）。
      if (infinite) return cam;
      // 侧栏（缝）盖在画布上：世界的左边缘必须能被带到缝的右边缘、下边缘带到缝的上边缘，
      // 否则有限墙最左那一段内容永远藏在侧栏下面（相机夹不到负值 = 那段内容不可达）。
      const seamW = seamWidthRef.current;
      const seamH = seamHeightRef.current;
      const freeW = Math.max(200, viewWidth - seamW);
      const worldW = worldWidth * cam.zoom;
      const maxY = Math.max(0, layoutRef.current.height * cam.zoom - size.h + seamH);
      return {
        zoom: cam.zoom,
        // 世界比可见区窄时（缩放小于 1）居中摆放，而不是贴着缝左对齐留一大条空白。
        x:
          worldW >= freeW
            ? Math.min(worldW - viewWidth, Math.max(-seamW, cam.x))
            : (worldW - freeW) / 2 - seamW,
        y: Math.min(maxY, Math.max(0, cam.y)),
      };
    },
    [infinite, size.h, viewWidth, worldWidth],
  );

  const moveCamera = useCallback(
    (next: Camera) => {
      const clamped = clampCamera(next);
      const prev = cameraRef.current;
      cameraRef.current = clamped;
      applyWorldTransform(clamped, bounceRef.current);

      if (prev.x === clamped.x && prev.y === clamped.y && prev.zoom === clamped.zoom) return;

      const zoomBandChanged =
        quantizeScale(prev.zoom) !== quantizeScale(clamped.zoom) ||
        (prev.zoom < 0.58) !== (clamped.zoom < 0.58) ||
        (!infinite &&
          (prev.zoom < LOW_ZOOM_OVERSCAN_MAX) !==
            (clamped.zoom < LOW_ZOOM_OVERSCAN_MAX));
      let needRender =
        zoomBandChanged || spotlightIdRef.current != null || cameraTweenRef.current;

      if (!needRender) {
        if (infinite) {
          const before = viewCellRange(
            prev,
            originRef.current,
            sizeRef.current.w,
            sizeRef.current.h,
            cellWidth,
            cellHeight,
          );
          const after = viewCellRange(
            clamped,
            originRef.current,
            sizeRef.current.w,
            sizeRef.current.h,
            cellWidth,
            cellHeight,
          );
          needRender =
            before.c0 !== after.c0 ||
            before.c1 !== after.c1 ||
            before.b0 !== after.b0 ||
            before.b1 !== after.b1;
        } else if (geometry) {
          const prevTop = prev.y / prev.zoom;
          const prevBottom = (prev.y + sizeRef.current.h) / prev.zoom;
          const nextTop = clamped.y / clamped.zoom;
          const nextBottom = (clamped.y + sizeRef.current.h) / clamped.zoom;
          const prevOverscan = overscanForZoom(prev.zoom, infinite);
          const nextOverscan = overscanForZoom(clamped.zoom, infinite);
          const prevRows = worldRowSlice(geometry.rows, prevTop, prevBottom, prevOverscan);
          const nextRows = worldRowSlice(geometry.rows, nextTop, nextBottom, nextOverscan);
          const prevSlice = visibleSlice(layoutRef.current.tiles, prevTop, prevBottom, prevOverscan);
          const nextSlice = visibleSlice(layoutRef.current.tiles, nextTop, nextBottom, nextOverscan);
          needRender =
            prevRows.start !== nextRows.start ||
            prevRows.end !== nextRows.end ||
            prevSlice.start !== nextSlice.start ||
            prevSlice.end !== nextSlice.end;
        }
      }

      if (needRender) {
        window.clearTimeout(cameraSyncTimer.current);
        cameraSyncTimer.current = 0;
        setCamera(clamped);
      } else {
        scheduleCameraSync();
      }
    },
    [
      applyWorldTransform,
      clampCamera,
      geometry,
      infinite,
      scheduleCameraSync,
      cellWidth,
      cellHeight,
    ],
  );
  const moveCameraRef = useRef(moveCamera);
  moveCameraRef.current = moveCamera;


  useEffect(() => {
    const host = viewportRef.current;
    if (!host) return;
    const apply = (width: number, height: number) => {
      setSize((current) =>
        current.w === width && current.h === height ? current : { w: width, h: height },
      );
    };
    const readRect = () => {
      const box = host.getBoundingClientRect();
      hostRectRef.current = { left: box.left, top: box.top };
    };
    readRect();
    apply(host.clientWidth, host.clientHeight);
    window.addEventListener('resize', readRect);
    if (typeof ResizeObserver === 'undefined') {
      return () => window.removeEventListener('resize', readRect);
    }
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) apply(Math.round(entry.contentRect.width), Math.round(entry.contentRect.height));
      readRect();
    });
    observer.observe(host);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', readRect);
    };
  }, []);

  // 换筛选/换页：屏幕中央回到世界起点（格子 0,0 的中心）。
  const firstReset = useRef(true);
  const spotlightIdRef = useRef(spotlightId);
  spotlightIdRef.current = spotlightId;
  const spotlightIndexRef = useRef(spotlightIndex);
  spotlightIndexRef.current = spotlightIndex;
  const activeIndexRef = useRef(activeIndex);
  activeIndexRef.current = activeIndex;
  const spotlightAnchorRef = useRef(spotlightAnchor);
  spotlightAnchorRef.current = spotlightAnchor;
  const resetKeyRef = useRef(resetKey);
  resetKeyRef.current = resetKey;
  const onSpotlightChangeRef = useRef(onSpotlightChange);
  onSpotlightChangeRef.current = onSpotlightChange;
  const centerOnWorldRef = useRef<
    | ((wx: number, wy: number, zoom?: number, rightInset?: number, bottomInset?: number) => void)
    | null
  >(null);
  const tapTimer = useRef(0);
  const tapCleanupTimer = useRef(0);
  const suppressContextUntil = useRef(0);
  const lastClick = useRef<{ id: string; index: number; key: string | null; t: number } | null>(null);
  const pushedFrom = useRef<PushSnapshot | null>(null);
  const restoringTarget = useRef<PushSnapshot | null>(null);
  const restoring = useRef(false);
  const suppressNextFocusPan = useRef(false);
  const loadMoreLock = useRef<{ length: number; at: number } | null>(null);
  useEffect(() => {
    // 首次挂载可能是从详情返回：保留 App 传进来的聚焦卡；之后的筛选/换页才清空。
    const currentSpotlight = spotlightIdRef.current;
    const keepSpotlight = firstReset.current && currentSpotlight;
    firstReset.current = false;
    // 跨路由离开详情进入新墙时，cameraRef.current.zoom 还是推近时的 2.2x，
    // 必须还原成推近前的真实缩放，避免新标签/分组墙继承 2.2x 放大态。
    const baseZoom =
      pushedFrom.current?.camera.zoom ??
      restoringTarget.current?.camera.zoom ??
      cameraRef.current.zoom;
    setActiveId(keepSpotlight ? currentSpotlight : null);
    setActiveIndex(keepSpotlight ? spotlightIndexRef.current ?? null : null);
    setActiveTileKey(keepSpotlight ? activeTileKeyRef.current : null);
    setSummaryTileKey(null);
    if (!keepSpotlight) onSpotlightChangeRef.current?.(null);
    // 上一轮的撞墙回弹与推近状态不能跨筛选/换页带到新画面。
    pushedFrom.current = null;
    restoringTarget.current = null;
    restoring.current = false;
    stopBounce();
    setCameraTween(false);
    stopInertia();
    stopGlide();
    window.clearTimeout(tapTimer.current);
    tapTimer.current = 0;
    window.clearTimeout(tapCleanupTimer.current);
    tapCleanupTimer.current = 0;
    lastClick.current = null;
    pointers.current.clear();
    pinch.current = null;
    pointer.current = { ...IDLE_POINTER };
    setDragging(false);
    setPressedKey(null);
    setSummaryAnchor(null);
    suppressNextFocusPan.current = false;
    loadMoreLock.current = null;
    setOriginSync({ x: 0, y: 0 });
    if (infinite) {
      // 从详情返回时相机已随 Wall 卸载重置；把锚点所在位置放回视野一次，
      // 否则聚焦卡可能落在别的格子里。普通换页仍回 (0,0) 格。
      const anchor = spotlightAnchorRef.current;
      if (keepSpotlight && anchor) {
        centerOnWorldRef.current?.(anchor.x, anchor.y, baseZoom);
      } else {
        centerOnWorldRef.current?.(cellWidth / 2, cellHeight / 2, baseZoom);
      }
      return;
    }
    // 起点贴缝的右边缘：世界左端从侧栏右侧开始，静止时没有任何卡被侧栏盖住。
    moveCamera({ x: -seamWidthRef.current, y: 0, zoom: baseZoom });
  }, [resetKey]);

  // 视口变窄/旋转/世界重排后，相机可能留在越界位置（典型症状：390 宽时右侧空一大条）。
  // 这里把相机夹回合法区间——只在真的越界时才写状态，避免自激重渲染。
  useEffect(() => {
    if (infinite) return;
    const cam = cameraRef.current;
    const clamped = clampCamera(cam);
    if (clamped.x === cam.x && clamped.y === cam.y && clamped.zoom === cam.zoom) return;
    cameraRef.current = clamped;
    applyWorldTransform(clamped, bounceRef.current);
    setCamera(clamped);
  }, [applyWorldTransform, clampCamera, infinite, layout.height]);

  // 坐标防漂移（§1.1）：相机量级超过 1e7 就把参考系整体平移整数个格子。
  // origin 平移 k 格、camera 反向平移 k * 格宽 * zoom，画面一个像素都不动，
  // 只有相机与 DOM 里的数回到小区间（约定见 world.ts 的 rebaseCamera）。
  useEffect(() => {
    if (!infinite) return;
    const next = rebaseCamera(
      camera,
      originRef.current,
      cellWidth,
      cellHeight,
      camera.zoom || 1,
      REBASE_LIMIT,
    );
    if (!next) return;
    const zoom = camera.zoom || 1;
    const dx = (next.origin.x - originRef.current.x) * zoom;
    const dy = (next.origin.y - originRef.current.y) * zoom;
    if (pointer.current.active) {
      pointer.current = {
        ...pointer.current,
        camX: pointer.current.camX - dx,
        camY: pointer.current.camY - dy,
      };
    }
    if (wheelTarget.current) {
      wheelTarget.current = {
        ...wheelTarget.current,
        x: wheelTarget.current.x - dx,
        y: wheelTarget.current.y - dy,
      };
    }
    if (pushedFrom.current) {
      pushedFrom.current = {
        ...pushedFrom.current,
        camera: {
          ...pushedFrom.current.camera,
          x: pushedFrom.current.camera.x - dx,
          y: pushedFrom.current.camera.y - dy,
        },
      };
    }
    if (restoringTarget.current) {
      restoringTarget.current = {
        ...restoringTarget.current,
        camera: {
          ...restoringTarget.current.camera,
          x: restoringTarget.current.camera.x - dx,
          y: restoringTarget.current.camera.y - dy,
        },
      };
    }
    setOriginSync(next.origin);
    moveCamera({ ...camera, x: next.camera.x, y: next.camera.y });
  }, [camera, cellHeight, cellWidth, infinite, moveCamera, setOriginSync]);

  // 到墙尾前预取下一片（只在有限世界里有"墙尾"）。
  useEffect(() => {
    if (infinite || !hasMore) return;
    if (phase === 'loading') return;
    const now = performance.now();
    const lock = loadMoreLock.current;
    if (lock && lock.length === items.length && now - lock.at < 800) return;
    const bottom = (camera.y + size.h) / camera.zoom;
    if (bottom > layout.height - LOAD_AHEAD) {
      loadMoreLock.current = { length: items.length, at: now };
      onLoadMore();
    }
  }, [camera, hasMore, infinite, items.length, layout.height, onLoadMore, phase, size.h]);

  /** 键盘 Tab 聚焦卡片时补一次最小平移，避免焦点落在视口外。 */
  const focusPanTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(focusPanTimer.current), []);

  /**
   * pushIn / pullBack 的程序化 glide 还没收敛。期间焦点平移一律不介入：
   * stopGlide 会把推近/拉回掐死，而拿 glide 途中的画面算最小平移会把相机锁在错误位置。
   */
  const programmaticGlide = useRef(false);

  /** 焦点卡落在安全区外时补一次最小平移（左侧要让开压在画布上的缝）。 */
  const panToTile = (tile: HTMLElement) => {
    const cam = cameraRef.current;
    const box = tile.getBoundingClientRect();
    const hostBox = hostRectRef.current;
    const left = box.left - (hostBox?.left ?? 0);
    const top = box.top - (hostBox?.top ?? 0);
    // 相机坐标就是画布坐标：左侧安全区要越过压在画布上的缝，不然焦点卡会藏在玻璃下。
    const safeLeft = seamWidthRef.current + 24;
    const safeRight = size.w - 24;
    const safeTop = 24;
    const safeBottom = size.h - 24;
    let x = cam.x;
    let y = cam.y;
    if (left < safeLeft) x -= safeLeft - left;
    else if (left + box.width > safeRight) x += left + box.width - safeRight;
    if (top < safeTop) y -= safeTop - top;
    else if (top + box.height > safeBottom) y += top + box.height - safeBottom;
    if (Math.abs(x - cam.x) < 0.5 && Math.abs(y - cam.y) < 0.5) return;
    window.clearTimeout(focusPanTimer.current);
    if (worldRef.current) {
      worldRef.current.style.transition = 'transform 420ms cubic-bezier(0.4, 0, 0.2, 1)';
    }
    setCameraTween(true);
    moveCamera({ ...cam, x, y });
    focusPanTimer.current = window.setTimeout(() => setCameraTween(false), 430);
  };

  const onTileFocus = (event: React.FocusEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    const tile = target?.closest<HTMLElement>('.tile');
    if (!tile || !tile.matches(':focus-visible')) return;
    // 详情打开/返回时相机正按程序 glide，这一段焦点平移一律不介入：
    //  1) stopGlide 会把推近/拉回掐死（实测：从详情回来时焦点还给触发那张卡，
    //     pullBack 的 glide 就是被这里打断的，相机停在推近后的位置不动）。
    //  2) 收敛后再补平移也不对——返回后相机必须与打开前一致（误差 < 1px），
    //     而焦点卡此刻正好回到原位，再平移就把这个约定破坏掉了。
    if (suppressNextFocusPan.current) {
      suppressNextFocusPan.current = false;
      return;
    }
    if (programmaticGlide.current) return;
    stopGlide();
    panToTile(tile);
  };

  const pointer = useRef<PointerState>({ ...IDLE_POINTER });
  const inertia = useRef(0);
  /** 当前按在画布上的所有指针（触屏双指缩放要同时跟踪两根）。 */
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  /** 双指缩放基准：起始指距、起始缩放，以及基准时中点的世界坐标。 */
  const pinch = useRef<{ dist: number; zoom: number; worldX: number; worldY: number } | null>(null);
  /** 触屏长按概要：500ms 内没移动、没落第二根手指才算数。 */
  const longPress = useRef<{ timer: number; id: number; fired: boolean } | null>(null);
  // ===== 入场动效（§2.5）=====
  // 首载只做淡入 + 上浮 12px；换页签/换筛选走对角线波次。
  // 关键约束：虚拟化会在滚动中不断挂载新卡，动画必须限制在"进入窗口"内，
  // 否则滚一下就闪一片——所以用 enterOn 开关 + 定时收口，而不是纯 CSS 的 mount 动画。
  const firstEnter = useRef(true);
  /** 上一次 reset 时的 id 集合：只用来判断这次变化是不是"纯收窄"（P2-12）。 */
  const prevIds = useRef<Set<string> | null>(null);
  const [enter, setEnter] = useState({ on: true, wave: false, token: 0 });
  useEffect(() => {
    // P2-12：筛选收窄（新列表 ⊆ 旧列表）时留下的卡位置没变，重播波次等于整屏抖一下，
    // 只做淡入；换页签 / 换标签 / 排序 / 扩宽都会引入新 id，照旧播波次。
    const nextIds = new Set(items.map((item) => item.id));
    const previous = prevIds.current;
    let narrowed = false;
    if (previous) {
      narrowed = nextIds.size <= previous.size;
      if (narrowed) {
        for (const id of nextIds) {
          if (!previous.has(id)) {
            narrowed = false;
            break;
          }
        }
      }
    }
    prevIds.current = nextIds;
    const wave = !firstEnter.current && !narrowed;
    firstEnter.current = false;
    setEnter((current) => ({ on: true, wave, token: current.token + 1 }));
    const timer = window.setTimeout(
      () => setEnter((current) => ({ ...current, on: false })),
      wave ? 900 : 520,
    );
    return () => window.clearTimeout(timer);
  }, [resetKey]);

  // 分片追加 / 无限加载会换 items 引用但不重置波次：同步 id 集合，
  // 否则下一次"收窄"会拿一份过期的旧集合去比，把纯收窄误判成换页签。
  // 必须声明在 reset 副作用之后：同一次提交里两者都变时，reset 先读到旧的集合。
  useEffect(() => {
    prevIds.current = new Set(items.map((item) => item.id));
  }, [items]);

  const stopInertia = useCallback(() => {
    if (inertia.current) cancelAnimationFrame(inertia.current);
    inertia.current = 0;
  }, []);

  // 滚轮/触控板积分：单一持久 rAF 循环 + 帧率无关指数平滑。
  // 旧版每个 wheel 事件重启一段 170ms ease-out：rAF 时间戳可能早于事件时刻
  // （t<0 → k<0）导致相机向后外推＝用户看到的"回滚"；重启还带来速度尖峰
  // 与零速空窗（失速）。持久循环只朝累加目标单调收敛（k∈[0,1)），对角双轴
  // 同积分；tau 由输入分类决定（见 classifyWheel）。
  const wheelGlide = useRef(0);
  const wheelTarget = useRef<Camera | null>(null);
  const timedGlide = useRef<{ from: Camera; to: Camera; start: number; duration: number } | null>(
    null,
  );
  const wheelLast = useRef(0);
  /** 输入分类结果：0＝连续流 1:1 直跟，80＝离散滚轮 glide。 */
  const wheelTau = useRef(80);
  const stopGlide = useCallback(() => {
    if (wheelGlide.current) cancelAnimationFrame(wheelGlide.current);
    wheelGlide.current = 0;
    wheelTarget.current = null;
    timedGlide.current = null;
    programmaticGlide.current = false;
    const restore = restoringTarget.current;
    restoringTarget.current = null;
    restoring.current = false;
    if (restore) {
      // 拉回途中被用户输入打断：先瞬时落到目标，再让这次输入叠加在正确位置上。
      pushedFrom.current = null;
      setCameraTween(false);
      setOriginSync(restore.origin);
      cameraRef.current = restore.camera;
      applyWorldTransform(restore.camera, bounceRef.current);
      setCamera(restore.camera);
    }
  }, [applyWorldTransform, setOriginSync]);
  const clearTapTimers = useCallback(() => {
    window.clearTimeout(tapTimer.current);
    tapTimer.current = 0;
    window.clearTimeout(tapCleanupTimer.current);
    tapCleanupTimer.current = 0;
    lastClick.current = null;
  }, []);
  const pumpWheel = useCallback(() => {
    if (wheelGlide.current) return;
    wheelLast.current = performance.now();
    const step = (now: number) => {
      const timed = timedGlide.current;
      if (timed) {
        const progress =
          timed.duration <= 0 ? 1 : Math.min(1, Math.max(0, (now - timed.start) / timed.duration));
        const eased = 1 - Math.pow(1 - progress, 3);
        const next =
          progress >= 1
            ? timed.to
            : {
                zoom: timed.from.zoom + (timed.to.zoom - timed.from.zoom) * eased,
                x: timed.from.x + (timed.to.x - timed.from.x) * eased,
                y: timed.from.y + (timed.to.y - timed.from.y) * eased,
              };
        moveCameraRef.current(next);
        if (progress >= 1) {
          const restore = restoringTarget.current;
          restoringTarget.current = null;
          restoring.current = false;
          timedGlide.current = null;
          wheelGlide.current = 0;
          wheelTarget.current = null;
          programmaticGlide.current = false;
          if (restore) {
            pushedFrom.current = null;
            setCameraTween(false);
            setOriginSync(restore.origin);
            cameraRef.current = restore.camera;
            applyWorldTransform(restore.camera, bounceRef.current);
            setCamera(restore.camera);
          }
        } else {
          wheelGlide.current = requestAnimationFrame(step);
        }
        return;
      }
      const target = wheelTarget.current;
      if (!target) {
        wheelGlide.current = 0;
        return;
      }
      // dt 夹在 [0, 64]：负时间戳不外推，切标签回来的大间隔不瞬移。
      const dt = Math.min(64, Math.max(0, now - wheelLast.current));
      wheelLast.current = now;
      // tau=0（连续流）k=1：相机逐事件 1:1 跟上手指，无收敛滞后。
      const k = wheelTau.current === 0 ? 1 : 1 - Math.exp(-dt / wheelTau.current);
      const cam = cameraRef.current;
      const next = {
        zoom: cam.zoom + (target.zoom - cam.zoom) * k,
        x: cam.x + (target.x - cam.x) * k,
        y: cam.y + (target.y - cam.y) * k,
      };
      const settled =
        Math.abs(target.x - next.x) < 0.25 &&
        Math.abs(target.y - next.y) < 0.25 &&
        Math.abs(target.zoom - next.zoom) < 0.0005;
      moveCameraRef.current(settled ? target : next);
      if (settled) {
        const restore = restoringTarget.current;
        restoringTarget.current = null;
        restoring.current = false;
        wheelGlide.current = 0;
        wheelTarget.current = null;
        programmaticGlide.current = false;
        if (restore) {
          pushedFrom.current = null;
          setCameraTween(false);
          setOriginSync(restore.origin);
          cameraRef.current = restore.camera;
          applyWorldTransform(restore.camera, bounceRef.current);
          setCamera(restore.camera);
        }
      } else {
        wheelGlide.current = requestAnimationFrame(step);
      }
    };
    wheelGlide.current = requestAnimationFrame(step);
  }, [applyWorldTransform, setOriginSync]);
  const glideTo = useCallback(
    (target: Camera) => {
      timedGlide.current = null;
      wheelTarget.current = clampCamera(target);
      pumpWheel();
    },
    [clampCamera, pumpWheel],
  );
  const glideTimed = useCallback(
    (target: Camera, durationMs: number) => {
      const clamped = clampCamera(target);
      const reduced =
        typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      timedGlide.current = {
        from: { ...cameraRef.current },
        to: clamped,
        start: performance.now(),
        duration: reduced ? 0 : durationMs,
      };
      wheelTarget.current = clamped;
      pumpWheel();
    },
    [clampCamera, pumpWheel],
  );
  // 触控板连续流也走 tau=80 会留下"速度×80ms"的稳态滞后（实测跟随误差
  // 13px、松手后还要 ~200ms 收敛），手感是迟滞不跟手；连续流改 tau=0
  // 逐帧 1:1，离散滚轮保留 glide（一格 100px 直跟会像瞬移）。
  const classifyWheel = useCallback((event: WheelEvent) => {
    const mag = Math.max(Math.abs(event.deltaX), Math.abs(event.deltaY));
    const fractional = !Number.isInteger(event.deltaX) || !Number.isInteger(event.deltaY);
    // 行/页模式只有鼠标会给；像素模式下一格是 100/120 的整数倍。其余
    // （小数增量、小步长）来自触控板或高分辨率滚轮，都按连续流直跟。
    const notch =
      !fractional &&
      (event.deltaMode !== 0 || (mag >= 40 && (mag % 100 === 0 || mag % 120 === 0)));
    wheelTau.current = notch ? 80 : 0;
  }, []);

  // P1-1：切 #/tags、开详情都会卸载 WallView，惯性 rAF 必须在这里停掉，
  // 否则它会在已卸载的组件上继续 moveCamera → setState（真泄漏）。
  useEffect(
    () => () => {
      stopInertia();
      stopGlide();
    },
    [stopGlide, stopInertia],
  );

  /** 以画布中心为锚缩放：键盘 +/- 与侧栏按钮共用一条路。 */
  const zoomByFactor = useCallback(
    (factor: number) => {
      const cam = cameraRef.current;
      const frame = originRef.current;
      const cx = sizeRef.current.w / 2;
      const cy = sizeRef.current.h / 2;
      // 锚点是绝对世界坐标：屏幕 → 相对相机 → 加回参考系偏移。
      const worldX = (cam.x + cx) / cam.zoom + frame.x;
      const worldY = (cam.y + cy - verticalSlack) / cam.zoom + frame.y;
      const nextZoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, cam.zoom * factor));
      clearTapTimers();
      stopInertia();
      stopGlide();
      moveCamera({
        zoom: nextZoom,
        x: (worldX - frame.x) * nextZoom - cx,
        y: (worldY - frame.y) * nextZoom - cy + verticalSlack,
      });
      flashZoom(nextZoom);
    },
    [clearTapTimers, flashZoom, moveCamera, stopGlide, stopInertia, verticalSlack],
  );

  /** 缩放复位到 100%（侧栏 ⟲）。 */
  const zoomReset = useCallback(() => zoomByFactor(1 / cameraRef.current.zoom), [zoomByFactor]);

  // 有限世界惯性撞边界的视觉回弹（P2-9）：camera 永远停在合法区间，
  // 只有 .world 的 transform 在这一层临时越界 ≤28px，180–220ms 后精确归零。
  // 不把偏移写进 camera：onLoadMore 预取与 visibleSlice 都依赖合法相机。
  const [bounce, setBounce] = useState({ x: 0, y: 0 });
  bounceRef.current = bounce;
  const bounceFrame = useRef(0);

  const stopBounce = useCallback(() => {
    if (bounceFrame.current) cancelAnimationFrame(bounceFrame.current);
    bounceFrame.current = 0;
    bounceRef.current = { x: 0, y: 0 };
    setBounce((current) => (current.x === 0 && current.y === 0 ? current : { x: 0, y: 0 }));
  }, []);

  /** 把 clampCamera 夹掉的越界量翻译成一次 ease-out 回弹；减少动效时直接不做。 */
  const kickBounce = useCallback((overX: number, overY: number) => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    // .world 的位移是 -camera，所以回弹峰值取越界量的反号（世界沿惯性方向再多走一点点）。
    const peakX = Math.max(-BOUNCE_MAX, Math.min(BOUNCE_MAX, -overX));
    const peakY = Math.max(-BOUNCE_MAX, Math.min(BOUNCE_MAX, -overY));
    if (Math.abs(peakX) < 1 && Math.abs(peakY) < 1) return;
    if (bounceFrame.current) cancelAnimationFrame(bounceFrame.current);
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / BOUNCE_MS);
      const rest = 1 - t;
      // 1.6 次方 ease-out：比三次方留得住尾巴——三次方 150ms 就收得看不见了，
      // 撑不满规格要求的 180–220ms；线性又太"硬"，像在滑而不是被弹回来。
      const k = Math.pow(rest, 1.6);
      if (t < 1) {
        const next = { x: peakX * k, y: peakY * k };
        bounceRef.current = next;
        setBounce(next);
        bounceFrame.current = requestAnimationFrame(step);
        return;
      }
      bounceFrame.current = 0;
      bounceRef.current = { x: 0, y: 0 };
      setBounce({ x: 0, y: 0 });
    };
    bounceFrame.current = requestAnimationFrame(step);
  }, []);

  useEffect(
    () => () => {
      if (bounceFrame.current) cancelAnimationFrame(bounceFrame.current);
    },
    [],
  );

  /** 让世界坐标 (wx, wy) 落在内容区中心；rightInset/bottomInset 为聚焦时侧栏/sheet 占用的空间。 */
  const centerOnWorld = useCallback(
    (wx: number, wy: number, zoom = cameraRef.current.zoom, rightInset = 0, bottomInset = 0) => {
      // 用画布的实际宽度：首帧 size 还是默认视口宽，等 ResizeObserver 落定。
      const hostWidth = sizeRef.current.w || viewportRef.current?.clientWidth || viewWidth;
      const hostHeight = sizeRef.current.h || viewportRef.current?.clientHeight || size.h;
      const leftInset = Math.max(0, seamWidthRef.current);
      const right = Math.max(0, rightInset);
      const bottom = Math.max(0, bottomInset);
      const availableW = Math.max(200, hostWidth - leftInset - right);
      const availableH = Math.max(200, hostHeight - bottom);
      const frame = originRef.current;
      stopGlide();
      moveCameraRef.current({
        zoom,
        x: (wx - frame.x) * zoom - leftInset - availableW / 2,
        y: (wy - frame.y) * zoom + verticalSlack - availableH / 2,
      });
    },
    [stopGlide, verticalSlack, viewWidth],
  );
  centerOnWorldRef.current = centerOnWorld;

  /** 回到起点：无限空间回格子原点，有限世界回顶部（侧栏 ⌖ 与 Home 键同一语义）。 */
  const goHome = useCallback(() => {
    clearTapTimers();
    stopInertia();
    stopGlide();
    onSpotlightChangeRef.current?.(null);
    setActiveId(null);
    setActiveIndex(null);
    setActiveTileKey(null);
    if (infinite) {
      setOriginSync({ x: 0, y: 0 });
      centerOnWorld(cellWidth / 2, cellHeight / 2);
      return;
    }
    moveCamera({ ...cameraRef.current, y: 0 });
  }, [
    cellHeight,
    cellWidth,
    centerOnWorld,
    clearTapTimers,
    infinite,
    moveCamera,
    setOriginSync,
    stopGlide,
    stopInertia,
  ]);

  /** 随机跳一处：跳到 6–15 格远的随机位置（肉眼可辨的位移），起点仍由「回到起点」负责。 */
  const jumpRandom = useCallback(() => {
    const cam = cameraRef.current;
    const frame = originRef.current;
    const hostWidth = sizeRef.current.w;
    const hostHeight = sizeRef.current.h;
    // 以当前视野中心为基准，按整格偏移：落点恒在格子上，不会停在半格。
    const centerX = frame.x + (cam.x + hostWidth / 2) / cam.zoom;
    const centerY = frame.y + (cam.y + hostHeight / 2) / cam.zoom;
    const cell = 6 + Math.floor(Math.random() * 10);
    const signX = Math.random() < 0.5 ? -1 : 1;
    const signY = Math.random() < 0.5 ? -1 : 1;
    const worldX = centerX + signX * cell * cellWidth;
    const worldY = centerY + signY * cell * cellHeight;
    clearTapTimers();
    stopInertia();
    stopGlide();
    // glide 的 tau 由上一次滚轮分类决定；这里要一段看得见的位移，显式回到 80ms。
    wheelTau.current = 80;
    // 程序化 glide：期间焦点平移不许掐掉它（见 onTileFocus）。
    programmaticGlide.current = true;
    glideTo({
      zoom: cam.zoom,
      x: (worldX - frame.x) * cam.zoom - hostWidth / 2,
      y: (worldY - frame.y) * cam.zoom - hostHeight / 2,
    });
  }, [cellHeight, cellWidth, clearTapTimers, glideTo, stopGlide, stopInertia]);

  // 详情打开期间的推近/拉回：墙不卸载，相机自己走，详情只是盖在上面。
  const renderedRef = useRef<{ item: WallItem; index: number; rect: TileRect }[]>([]);

  /** 详情打开：相机推近到该卡（rect 已是 DOM 帧坐标，直接乘 zoom 换算相机）。 */
  const pushIn = useCallback(
    (itemId: string, index?: number) => {
      const candidates = renderedRef.current.filter((entry) => entry.item.id === itemId);
      const instanceKey = activeTileKeyRef.current;
      const tile =
        (instanceKey
          ? candidates.find((entry) => tileRenderKey(entry) === instanceKey)
          : undefined) ??
        (index != null ? candidates.find((entry) => entry.index === index) : undefined) ??
        candidates[0];
      if (!tile) return;
      // 拉回还没收敛时又打开另一张：先落回原始快照，再沿用同一份 pushedFrom。
      if (restoring.current) stopGlide();
      if (pushedFrom.current?.signature !== resetKeyRef.current) pushedFrom.current = null;
      if (!pushedFrom.current) {
        pushedFrom.current = {
          camera: { ...cameraRef.current },
          origin: { ...originRef.current },
          signature: resetKeyRef.current,
        };
      }
      const hostWidth = sizeRef.current.w;
      const hostHeight = sizeRef.current.h;
      const zoom = Math.min(
        ZOOM_MAX,
        Math.max(cameraRef.current.zoom, Math.min(hostWidth / tile.rect.w, hostHeight / tile.rect.h)),
      );
      window.clearTimeout(focusPanTimer.current);
      setCameraTween(false);
      stopInertia();
      stopGlide();
      // 程序化 glide：期间焦点平移不许掐掉它（见 onTileFocus）。
      programmaticGlide.current = true;
      glideTimed(
        {
          zoom,
          x: (tile.rect.x + tile.rect.w / 2) * zoom - hostWidth / 2,
          y: (tile.rect.y + tile.rect.h / 2) * zoom - hostHeight / 2 + verticalSlack,
        },
        PUSH_IN_MS,
      );
    },
    [glideTimed, setCameraTween, stopGlide, stopInertia, verticalSlack],
  );

  /** 详情返回：相机拉回打开前的位置与缩放（参考系一起还原）。 */
  const pullBack = useCallback(() => {
    const from = pushedFrom.current;
    if (!from) return;
    if (from.signature !== resetKeyRef.current) {
      pushedFrom.current = null;
      restoringTarget.current = null;
      restoring.current = false;
      return;
    }
    stopInertia();
    stopGlide();
    window.clearTimeout(focusPanTimer.current);
    setCameraTween(false);
    suppressNextFocusPan.current = true;
    restoringTarget.current = from;
    restoring.current = true;
    // 程序化 glide：返回列表时焦点会还给触发那张卡，那一刻不许掐掉拉回（见 onTileFocus）。
    programmaticGlide.current = true;
    setOriginSync(from.origin);
    glideTimed(from.camera, PULL_BACK_MS);
  }, [glideTimed, setCameraTween, setOriginSync, stopGlide, stopInertia]);

  /** 新墙接管相机：旧墙不拉回，直接丢掉推近快照。 */
  const cancelPush = useCallback(() => {
    pushedFrom.current = null;
    restoringTarget.current = null;
    restoring.current = false;
    programmaticGlide.current = false;
    stopInertia();
    stopGlide();
  }, [stopGlide, stopInertia]);

  /** 焦点归还：无条件跳过 panToTile；同 id 重复时优先被点 index，否则取离视口中心最近的一张。 */
  const focusReturnTile = useCallback((itemId: string, instanceKey?: string) => {
    const host = viewportRef.current;
    if (!host) return false;
    const tiles = Array.from(host.querySelectorAll<HTMLElement>('.tile')).filter(
      (node) => node.dataset.id === itemId,
    );
    if (tiles.length === 0) return false;
    let target =
      instanceKey != null
        ? tiles.find(
            (node) =>
              node.dataset.index === instanceKey || node.dataset.tileKey === instanceKey,
          )
        : undefined;
    if (!target) {
      const cx = sizeRef.current.w / 2;
      const cy = sizeRef.current.h / 2;
      target = tiles.reduce((best, node) => {
        const box = node.getBoundingClientRect();
        const distance = Math.hypot(box.left + box.width / 2 - cx, box.top + box.height / 2 - cy);
        const bestBox = best.getBoundingClientRect();
        const bestDistance = Math.hypot(
          bestBox.left + bestBox.width / 2 - cx,
          bestBox.top + bestBox.height / 2 - cy,
        );
        return distance < bestDistance ? node : best;
      }, tiles[0]);
    }
    suppressNextFocusPan.current = true;
    target.focus({ preventScroll: true });
    return true;
  }, []);

  // 侧栏功能键的操纵句柄：按钮经 ref 直调，不走 React 状态（缩放不触发全树重渲染）。
  useEffect(() => {
    if (!controlsRef) return;
    controlsRef.current = {
      zoomBy: zoomByFactor,
      zoomReset,
      goHome,
      jumpRandom,
      pushIn,
      pullBack,
      cancelPush,
      focusReturnTile,
    };
    return () => {
      controlsRef.current = null;
    };
  }, [
    cancelPush,
    controlsRef,
    focusReturnTile,
    goHome,
    jumpRandom,
    pullBack,
    pushIn,
    zoomByFactor,
    zoomReset,
  ]);

  /** 取消长按计时（移动、第二根手指、抬手、取消都要走这里）。 */
  const clearLongPress = useCallback(() => {
    const state = longPress.current;
    if (state) window.clearTimeout(state.timer);
    longPress.current = null;
  }, []);
  useEffect(() => clearLongPress, [clearLongPress]);

  // 「回到起点」与「随机跳一处」做成全局快捷键：拖完画布手还在鼠标上，
  // 没人会先去点一下画布再按 Home / R。
  // 输入框里按 Home 要留给光标。详情盖着墙时（suspended）墙仍挂载，
  // 但这两个键归详情——inert 挡不住 window 级 keydown。
  useEffect(() => {
    if (!infinite || suspended) return;
    const onShortcut = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const isHome = event.key === 'Home';
      const isRandom = event.key === 'r' || event.key === 'R';
      if (!isHome && !isRandom) return;
      const target = event.target as Element | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      event.preventDefault();
      if (isRandom) {
        jumpRandom();
        return;
      }
      stopInertia();
      centerOnWorld(cellWidth / 2, cellHeight / 2);
    };
    window.addEventListener('keydown', onShortcut);
    return () => window.removeEventListener('keydown', onShortcut);
  }, [cellHeight, cellWidth, centerOnWorld, infinite, jumpRandom, stopInertia, suspended]);

  /** 手势收尾：无论正常抬起、被取消还是丢了指针捕获，都走这里。 */
  const endPointer = (host: HTMLElement | null, pointerId: number) => {
    pointer.current = { ...pointer.current, active: false };
    setDragging(false);
    if (host && pointerId >= 0 && host.hasPointerCapture?.(pointerId)) {
      host.releasePointerCapture(pointerId);
    }
  };

  /** 卡片矩形（视口坐标）：双击展开动画的起点。 */
  const rectOf = (tile: HTMLElement | null): Rect | undefined => {
    if (!tile) return undefined;
    const box = tile.getBoundingClientRect();
    return { x: box.left, y: box.top, w: box.width, h: box.height };
  };
  const imageSrcOf = (tile: HTMLElement | null): string | undefined =>
    tile?.querySelector<HTMLImageElement>('img')?.currentSrc || undefined;

  /** 进入聚焦：只负责设置，不负责切换；指针状态机自己决定何时退出。 */
  const enterSpotlight = useCallback(
    (tile: HTMLElement | null, item: WallItem, index: number) => {
      setActiveId(item.id);
      setActiveIndex(index);
      setActiveTileKey(tile?.dataset.tileKey ?? null);
      const box = tile?.getBoundingClientRect();
      const hostBox = hostRectRef.current;
      const cam = cameraRef.current;
      const frame = originRef.current;
      // 把触发瞬间的卡片矩形还原到绝对世界坐标：重排以它为锚，图片不会搬到固定英雄位。
      // 卡片 rect 是视口坐标，先减画布左/上边缘换成画布坐标。
      const worldRect =
        box && hostBox
          ? {
              x: (box.left - hostBox.left + cam.x) / cam.zoom + frame.x,
              y: (box.top - hostBox.top + cam.y) / cam.zoom + frame.y - verticalSlack / cam.zoom,
              w: box.width / cam.zoom,
              h: box.height / cam.zoom,
            }
          : undefined;
      const anchor = worldRect
        ? { x: worldRect.x + worldRect.w / 2, y: worldRect.y + worldRect.h / 2 }
        : undefined;
      onSpotlightChangeRef.current?.(item, anchor, worldRect, index);
    },
    [verticalSlack],
  );
  const exitSpotlight = useCallback(() => {
    setActiveId(null);
    setActiveIndex(null);
    setActiveTileKey(null);
    onSpotlightChangeRef.current?.(null);
  }, []);
  /** 键盘 Space 仍是"再按一次退出"；指针单击走单独的延迟状态机。 */
  const spotlightTile = useCallback(
    (tile: HTMLElement | null, item: WallItem, index: number) => {
      const key = tile?.dataset.tileKey ?? null;
      const same =
        activeIdRef.current === item.id &&
        activeIndexRef.current === index &&
        (key == null || activeTileKeyRef.current == null || activeTileKeyRef.current === key);
      if (same) {
        exitSpotlight();
        return;
      }
      enterSpotlight(tile, item, index);
    },
    [enterSpotlight, exitSpotlight],
  );

  /** 双指结束：清基准，剩下那根手指重新起一个拖拽基线（否则抬手后画面推不动）。 */
  const endPinch = (host: HTMLElement | null, pointerId: number) => {
    pinch.current = null;
    setDragging(false);
    if (host && pointerId >= 0 && host.hasPointerCapture?.(pointerId)) {
      host.releasePointerCapture(pointerId);
    }
    const rest = pointers.current.entries().next();
    if (rest.done) {
      pointer.current = { ...IDLE_POINTER };
      return;
    }
    const [id, position] = rest.value;
    const cam = cameraRef.current;
    pointer.current = {
      ...IDLE_POINTER,
      active: true,
      id,
      startX: position.x,
      startY: position.y,
      camX: cam.x,
      camY: cam.y,
      lastX: position.x,
      lastY: position.y,
      lastT: performance.now(),
      moved: true,
      suppressTap: true,
    };
  };

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    // 缝区硬拦截：画布铺到导航（侧缝 / 底部 tab）下面只是为了玻璃能透图，缝仍是导航。
    // 必须在 setPointerCapture 之前返回，否则缝里的按下会被吃成画布拖拽/选卡。
    if (event.clientX < seamWidthRef.current) return;
    if (event.clientY > document.documentElement.clientHeight - seamHeightRef.current) return;
    // 鼠标只认左键；触摸/手写笔的每个 pointerId 都要收（第二根手指是缩放）。
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const element = event.target as Element | null;
    // .tile 现在也是 role="button"（键盘可达），但它照样要能被拖：
    // 只跳过真正的交互控件，卡片本身继续走画布手势。
    const interactive = element?.closest(INTERACTIVE);
    if (interactive && !interactive.classList.contains('tile')) return;
    stopInertia();
    stopGlide();
    setCameraTween(false);
    // 新手势从合法相机重新起算：上一轮未走完的回弹直接归零。
    stopBounce();
    const host = event.currentTarget as HTMLElement;
    // 捕获在画布上：指针移出画布后 pointermove 仍然到画布，拖拽不会断。
    host.setPointerCapture?.(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });

    if (pointers.current.size >= 2) {
      // 第二根手指落下：单指平移立刻让位给缩放，且不再算"点击"。
      clearLongPress();
      clearTapTimers();
      pointer.current = { ...pointer.current, active: false, moved: true };
      setDragging(true);
      const [first, second] = [...pointers.current.values()];
      const box = hostRectRef.current;
      const midX = (first.x + second.x) / 2 - box.left;
      const midY = (first.y + second.y) / 2 - box.top;
      const cam = cameraRef.current;
      const frame = originRef.current;
      pinch.current = {
        dist: Math.max(1, Math.hypot(first.x - second.x, first.y - second.y)),
        zoom: cam.zoom,
        worldX: (cam.x + midX) / cam.zoom + frame.x,
        worldY: (cam.y + midY - verticalSlack) / cam.zoom + frame.y,
      };
      return;
    }

    const cam = cameraRef.current;
    const downTile = element?.closest<HTMLElement>('.tile') ?? null;
    const tileKey = downTile?.dataset.tileKey ?? null;
    setPressedKey(tileKey);
    pointer.current = {
      active: true,
      id: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      camX: cam.x,
      camY: cam.y,
      moved: false,
      lastX: event.clientX,
      lastY: event.clientY,
      vx: 0,
      vy: 0,
      lastT: performance.now(),
      downTile,
      suppressTap: false,
    };

    // 触屏没有右键：长按 500ms 出概要。移动、第二指、抬手都会取消这个计时。
    if (event.pointerType !== 'mouse' && downTile) {
      const index = Number(downTile.dataset.index);
      const item = items[index];
      if (item) {
        const pointerId = event.pointerId;
        const pressKey = downTile.dataset.tileKey ?? null;
        clearLongPress();
        longPress.current = {
          id: pointerId,
          fired: false,
          timer: window.setTimeout(() => {
            const state = longPress.current;
            // 中途移动过（拖拽）或已经换成别的指针，就作废。
            if (!state || state.id !== pointerId || pointer.current.moved) return;
            state.fired = true;
            suppressContextUntil.current = performance.now() + CONTEXT_MENU_GUARD_MS;
            setPressedKey(null);
            setActiveId(item.id);
            setActiveIndex(index);
            setActiveTileKey(pressKey);
            setSummaryTileKey(pressKey);
            const box = downTile.getBoundingClientRect();
            setSummaryAnchor({ x: box.left, y: box.top, w: box.width, h: box.height });
            onSummary(item);
          }, 500),
        };
      }
    }
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (pointers.current.has(event.pointerId)) {
      pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    }

    // 双指缩放：指距比例映射到缩放倍数，锚点固定在双指中点。
    const pinchState = pinch.current;
    if (pinchState && pointers.current.size >= 2) {
      const [first, second] = [...pointers.current.values()];
      const box = hostRectRef.current;
      const midX = (first.x + second.x) / 2 - box.left;
      const midY = (first.y + second.y) / 2 - box.top;
      const distance = Math.max(1, Math.hypot(first.x - second.x, first.y - second.y));
      const zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, pinchState.zoom * (distance / pinchState.dist)));
      const frame = originRef.current;
      moveCameraRef.current({
        zoom,
        x: (pinchState.worldX - frame.x) * zoom - midX,
        y: (pinchState.worldY - frame.y) * zoom - midY + verticalSlack,
      });
      flashZoom(zoom);
      return;
    }

    const state = pointer.current;
    if (!state.active || event.pointerId !== state.id) return;
    // 鼠标键已经松开但没收到 pointerup（比如指针在窗口外松开）：按抬起处理。
    if (event.pointerType === 'mouse' && event.buttons === 0) {
      endPointer(event.currentTarget as HTMLElement, event.pointerId);
      return;
    }
    const dx = event.clientX - state.startX;
    const dy = event.clientY - state.startY;
    if (!state.moved && Math.hypot(dx, dy) > CLICK_SLOP) {
      state.moved = true;
      clearTapTimers();
      clearLongPress();
      setPressedKey(null);
      markHintSeen();
      if (spotlightIdRef.current) {
        onSpotlightChange?.(null);
        setActiveTileKey(null);
      }
      setDragging(true);
    }
    if (!state.moved) return;
    const now = performance.now();
    const dt = Math.max(1, now - state.lastT);
    state.vx = (event.clientX - state.lastX) / dt;
    state.vy = (event.clientY - state.lastY) / dt;
    state.lastX = event.clientX;
    state.lastY = event.clientY;
    state.lastT = now;
    moveCamera({ ...cameraRef.current, x: state.camX - dx, y: state.camY - dy });
  };

  const settleInertia = () => {
    const state = pointer.current;
    const now = performance.now();
    // 抬手前已经停了 80ms：没有真正的甩动，别补一段迟到的惯性。
    if (now - state.lastT > 80) {
      state.vx = 0;
      state.vy = 0;
      return;
    }
    let vx = state.vx;
    let vy = state.vy;
    if (Math.hypot(vx, vy) < 0.02) return;
    let last = now;
    const step = (frameNow: number) => {
      const dt = Math.min(64, Math.max(0, frameNow - last));
      last = frameNow;
      const decay = Math.exp(-dt / INERTIA_TAU);
      vx *= decay;
      vy *= decay;
      const cam = cameraRef.current;
      const wanted = { ...cam, x: cam.x - vx * dt, y: cam.y - vy * dt };
      const clamped = clampCamera(wanted);
      // 有限世界撞到边界：相机立刻落回合法位置（预取与可见切片都依赖它），
      // 被夹掉的位移交给视觉回弹，而不是原来那样原地"啪"一下停住。
      if (clamped.x !== wanted.x || clamped.y !== wanted.y) {
        cameraRef.current = clamped;
        applyWorldTransform(clamped, bounceRef.current);
        setCamera(clamped);
        inertia.current = 0;
        kickBounce(wanted.x - clamped.x, wanted.y - clamped.y);
        return;
      }
      moveCameraRef.current(wanted);
      if (Math.hypot(vx, vy) > 0.015) inertia.current = requestAnimationFrame(step);
      else inertia.current = 0;
    };
    inertia.current = requestAnimationFrame(step);
  };

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const host = event.currentTarget as HTMLElement;
    setPressedKey(null);
    // 长按已经出过概要：松手不能再开灯箱（那是两件事）。
    const longPressFired = longPress.current?.fired === true;
    clearLongPress();
    pointers.current.delete(event.pointerId);

    // 缩放中松手：退出缩放；还剩一根手指就交回给平移，而不是让画面"冻住"。
    if (pinch.current) {
      if (pointers.current.size < 2) endPinch(host, event.pointerId);
      return;
    }

    const state = pointer.current;
    if (!state.active || event.pointerId !== state.id) return;
    const moved = state.moved;
    // 命中的卡片在 pointerdown 时就记住了：捕获之后 pointerup 的 target 是画布本身。
    const tile = state.downTile;
    endPointer(host, event.pointerId);
    if (moved || longPressFired || state.suppressTap) {
      if (moved) settleInertia();
      return;
    }
    const rawIndex = tile?.dataset.index;
    if (rawIndex === undefined) {
      // 点空白 = 退出聚焦；同时清掉双击记忆，避免下一次点卡被误判成双击。
      clearTapTimers();
      exitSpotlight();
      return;
    }
    const index = Number(rawIndex);
    const tileKey = tile?.dataset.tileKey ?? null;
    const item = items[index];
    if (!item) return;
    // 鼠标/触屏统一：第一次抬起延迟聚焦；420ms 内第二次抬起 = 直接展开全屏。
    // 已聚焦卡片的第一击也延迟退出，避免"先变小再全屏"和第 2 击落空。
    const now = performance.now();
    const last = lastClick.current;
    markHintSeen();
    if (
      last &&
      last.id === item.id &&
      last.index === index &&
      last.key === tileKey &&
      now - last.t <= DOUBLE_TAP_MS
    ) {
      clearTapTimers();
      setActiveId(item.id);
      setActiveIndex(index);
      setActiveTileKey(tileKey);
      onOpen(item, index, rectOf(tile), imageSrcOf(tile));
      return;
    }
    clearTapTimers();
    lastClick.current = { id: item.id, index, key: tileKey, t: now };
    const focused =
      spotlightIdRef.current === item.id &&
      (activeTileKeyRef.current == null || activeTileKeyRef.current === tileKey) &&
      (activeIndexRef.current == null || activeIndexRef.current === index);
    if (focused) {
      tapTimer.current = window.setTimeout(() => {
        tapTimer.current = 0;
        exitSpotlight();
      }, FOCUS_EXIT_MS);
    } else {
      tapTimer.current = window.setTimeout(() => {
        tapTimer.current = 0;
        if (items[index]?.id !== item.id) return;
        enterSpotlight(tile ?? null, item, index);
      }, SINGLE_TAP_MS);
    }
    tapCleanupTimer.current = window.setTimeout(() => {
      if (lastClick.current?.t === now) lastClick.current = null;
    }, DOUBLE_TAP_MS + 20);
  };

  const onPointerCancel = (event: React.PointerEvent<HTMLDivElement>) => {
    const host = event.currentTarget as HTMLElement;
    setPressedKey(null);
    clearLongPress();
    clearTapTimers();
    pointers.current.delete(event.pointerId);
    if (pinch.current) {
      if (pointers.current.size < 2) endPinch(host, event.pointerId);
      return;
    }
    if (event.pointerId !== pointer.current.id) return;
    endPointer(host, event.pointerId);
  };

  // 滚轮必须用非被动监听：React 的 onWheel 挂在 root 上是 passive 的，
  // preventDefault() 会被忽略并报 "Unable to preventDefault inside passive event listener"。
  useEffect(() => {
    const host = viewportRef.current;
    if (!host) return;
    const onWheelNative = (event: WheelEvent) => {
      // 缝区滚轮留给导航自己滚：不 preventDefault、不平移、不缩放。
      if (event.clientX < seamWidthRef.current) return;
      if (event.clientY > document.documentElement.clientHeight - seamHeightRef.current) return;
      event.preventDefault();
      clearTapTimers();
      stopInertia();
      classifyWheel(event);
      // 连续 wheel 要叠加到"上一段滑动的目标"而不是当前帧位置，否则缓动会被不断重置、越滑越肉。
      const cam = wheelTarget.current ?? cameraRef.current;
      if (event.ctrlKey || event.metaKey) {
        const rect = hostRectRef.current;
        const mx = event.clientX - rect.left;
        const my = event.clientY - rect.top;
        // 锚点用当前相机而非平滑目标：连续捏合时平滑滞后不会让光标下的
        // 世界点漂移；缩放倍率仍累加在目标上。
        const cur = cameraRef.current;
        const frame = originRef.current;
        const worldX = (cur.x + mx) / cur.zoom + frame.x;
        const worldY = (cur.y + my - verticalSlack) / cur.zoom + frame.y;
        const nextZoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, cam.zoom * (1 - event.deltaY * 0.0022)));
        setCameraTween(false);
        markHintSeen();
        if (spotlightIdRef.current) onSpotlightChange?.(null);
        glideTo({
          zoom: nextZoom,
          x: (worldX - frame.x) * nextZoom - mx,
          y: (worldY - frame.y) * nextZoom - my + verticalSlack,
        });
        flashZoom(nextZoom);
        return;
      }
      // deltaMode：0=像素、1=行、2=页。触控板给的是像素，鼠标滚轮常给行。
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? sizeRef.current.h : 1;
      const dx = event.deltaX * unit;
      const dy = event.deltaY * unit;
      // Shift+wheel 是鼠标横向滚动的兜底；触控板双指横滑直接给 deltaX。
      const horizontal = event.shiftKey && Math.abs(dx) < 0.5 ? dy : dx;
      const vertical = event.shiftKey && Math.abs(dx) < 0.5 ? 0 : dy;
      if (Math.abs(horizontal) + Math.abs(vertical) < 0.2) return;
      setCameraTween(false);
      markHintSeen();
      if (spotlightIdRef.current) onSpotlightChange?.(null);
      glideTo({ ...cam, x: cam.x + horizontal, y: cam.y + vertical });
    };
    host.addEventListener('wheel', onWheelNative, { passive: false });
    return () => host.removeEventListener('wheel', onWheelNative);
  }, [
    classifyWheel,
    clearTapTimers,
    flashZoom,
    glideTo,
    markHintSeen,
    onSpotlightChange,
    stopInertia,
    verticalSlack,
  ]);

  // 相机停下 320ms 后告诉上层"现在该用什么颜色"（滚动中不换色，避免抽搐）。
  useEffect(() => {
    if (!onFocusItems || suspended) return;
    const timer = window.setTimeout(() => {
      // 与 tile.rect 比较必须是绝对世界坐标：无限空间里加上参考系偏移。
      const top = camera.y / camera.zoom + origin.y;
      const bottom = (camera.y + size.h) / camera.zoom + origin.y;
      const center = (top + bottom) / 2;
      const span = Math.max(1, (bottom - top) / 2);
      const pool = infinite
        ? cellTiles
        : (() => {
            const slice = visibleSlice(layout.tiles, top, bottom, 0);
            return layout.tiles.slice(slice.start, slice.end);
          })();
      const topScored: { item: WallItem; weight: number }[] = [];
      for (const tile of pool) {
        const visibleTop = Math.max(tile.rect.y, top);
        const visibleBottom = Math.min(tile.rect.y + tile.rect.h, bottom);
        const area = Math.max(0, visibleBottom - visibleTop);
        const middle = tile.rect.y + tile.rect.h / 2;
        const centrality = 1 - Math.min(1, Math.abs(middle - center) / span);
        const entry = { item: tile.item, weight: area * (0.35 + centrality) };
        if (topScored.length < 6) {
          topScored.push(entry);
        } else if (entry.weight <= topScored[5].weight) {
          continue;
        } else {
          topScored[5] = entry;
        }
        let i = topScored.length - 1;
        while (i > 0 && topScored[i].weight > topScored[i - 1].weight) {
          const swap = topScored[i];
          topScored[i] = topScored[i - 1];
          topScored[i - 1] = swap;
          i -= 1;
        }
      }
      onFocusItems(topScored.map((entry) => entry.item));
    }, 320);
    return () => window.clearTimeout(timer);
  }, [camera, cellTiles, infinite, layout.tiles, onFocusItems, origin.y, size.h, suspended]);

  const worldStyle = useMemo(
    () => ({
      // 无限空间没有世界尺寸：.world 只当坐标系原点用，尺寸交给卡片自己。
      width: infinite ? undefined : worldWidth,
      height: infinite ? undefined : Math.max(layout.height, size.h),
      // transform 由 applyWorldTransform 直写 DOM：React 渲染不再覆盖正在跟手的相机。
      transformOrigin: '0 0',
      transition: cameraTween
        ? 'transform 420ms cubic-bezier(0.4, 0, 0.2, 1)'
        : undefined,
    }),
    [cameraTween, infinite, layout.height, size.h, worldWidth],
  );

  const slice = useMemo(() => {
    const top = camera.y / camera.zoom;
    const bottom = (camera.y + size.h) / camera.zoom;
    return visibleSlice(layout.tiles, top, bottom, overscanForZoom(camera.zoom, infinite));
  }, [camera, layout.tiles, size.h]);

  // P1-2：画布本身的键盘平移（Tab 进来后方向键/PageUp/PageDown，+/- 缩放）。
  const onCanvasKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const cam = cameraRef.current;
    const step = 120;
    const page = Math.max(200, Math.round(sizeRef.current.h * 0.9));
    switch (event.key) {
      case 'ArrowUp':
        stopInertia();
        moveCamera({ ...cam, y: cam.y - step });
        break;
      case 'ArrowDown':
        stopInertia();
        moveCamera({ ...cam, y: cam.y + step });
        break;
      case 'ArrowLeft':
        stopInertia();
        moveCamera({ ...cam, x: cam.x - step });
        break;
      case 'ArrowRight':
        stopInertia();
        moveCamera({ ...cam, x: cam.x + step });
        break;
      case 'PageUp':
        stopInertia();
        moveCamera({ ...cam, y: cam.y - page });
        break;
      case 'PageDown':
        stopInertia();
        moveCamera({ ...cam, y: cam.y + page });
        break;
      case 'Home':
        stopInertia();
        // 无限空间的 Home 由 window 上的全局快捷键处理（见上面的 effect），
        // 这里只管有限世界"回顶部"。
        if (infinite) break;
        moveCamera({ ...cam, y: 0 });
        break;
      case 'End':
        stopInertia();
        if (infinite) break;
        moveCamera({ ...cam, y: Math.max(0, layout.height * cam.zoom - sizeRef.current.h) });
        break;
      case '+':
      case '=':
        zoomByFactor(1.15);
        break;
      case '-':
      case '_':
        zoomByFactor(1 / 1.15);
        break;
      case '0':
        zoomReset();
        break;
      default:
        return;
    }
    // 键盘直操与滚轮收敛循环互斥：不然残留目标会把按键位移拉回去。
    stopGlide();
    event.preventDefault();
  };

  // 无限空间的卡片按 (rect - origin) 落到 DOM，坐标量级不随相机增长；
  // 有限世界 origin 恒为 0，等同于原来的世界坐标。
  // 平移时卡片集合通常不变：用引用缓存跳过重复的 rect 复制/排序，
  // 让 memo 的 WallCard 在纯平移时完全跳过重渲染（只有 .world transform 变化）。
  const visibleCache = useRef<{ key: string; tiles: PlacedTile[] } | null>(null);
  const placedFrameRef = useRef<Map<string, PlacedTile> | null>(null);
  const visible = useMemo(() => {
    if (!infinite) {
      return layout.tiles.slice(slice.start, slice.end);
    }
    const key = origin.x + ',' + origin.y + '|' + cellTiles.map(tileRenderKey).join('|');
    if (visibleCache.current?.key === key) return visibleCache.current.tiles;
    const prevPlaced = placedFrameRef.current;
    const nextPlaced = new Map<string, PlacedTile>();
    const zeroOrigin = origin.x === 0 && origin.y === 0;
    const tiles = cellTiles.map((tile) => {
      const tileKey = tileRenderKey(tile);
      if (zeroOrigin) {
        nextPlaced.set(tileKey, tile);
        return tile;
      }
      const x = tile.rect.x - origin.x;
      const y = tile.rect.y - origin.y;
      const cached = prevPlaced?.get(tileKey);
      if (
        cached &&
        cached.item === tile.item &&
        cached.index === tile.index &&
        cached.rect.x === x &&
        cached.rect.y === y &&
        cached.rect.w === tile.rect.w &&
        cached.rect.h === tile.rect.h
      ) {
        nextPlaced.set(tileKey, cached);
        return cached;
      }
      const placed: PlacedTile = {
        ...tile,
        rect: { x, y, w: tile.rect.w, h: tile.rect.h },
      };
      nextPlaced.set(tileKey, placed);
      return placed;
    });
    placedFrameRef.current = nextPlaced;
    // 固定 DOM 顺序（不含坐标/布局顺序）：重排只改 rect，不移动节点，
    // 这样 left/top/width/height 的过渡才不会被 DOM 移动打断。
    const sorted = tiles
      .map((tile) => ({ tile, key: tileRenderKey(tile) }))
      .sort((left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0))
      .map((entry) => entry.tile);
    visibleCache.current = { key, tiles: sorted };
    return sorted;
  }, [cellTiles, infinite, layout.tiles, origin.x, origin.y, slice.start, slice.end]);
  // 详情盖住墙期间（suspended）冻结渲染集：推近后的视野是打开前视野的子集，
  // 已渲染的卡足够铺满；冻结后不会新挂卡——卡片是 loading="eager"，新挂一张就回源一次，
  // 而这些图被不透明的详情盖住、返回时相机又拉回原位，永远看不到（纯浪费）。
  const frozenVisible = useRef<typeof visible | null>(null);
  if (!suspended) frozenVisible.current = visible;
  const rendered = suspended && frozenVisible.current ? frozenVisible.current : visible;
  // 缩放同样要冻结：displayScale 决定卡面 srcset 的档位（t256 → t512），
  // 推近会让已在屏的卡整批升档回源，而这些图被详情盖住、永远看不到。
  const frozenZoom = useRef(camera.zoom);
  if (!suspended) frozenZoom.current = camera.zoom;
  const displayScale = quantizeScale(suspended ? frozenZoom.current : camera.zoom);
  const isDense = (suspended ? frozenZoom.current : camera.zoom) <= 0.58;
  const spotlightScrimStyle = useMemo(() => {
    const zoom = camera.zoom || 1;
    const pad = 100;
    return {
      left: camera.x / zoom - pad,
      top: (camera.y - verticalSlack) / zoom - pad,
      width: size.w / zoom + pad * 2,
      height: size.h / zoom + pad * 2,
    };
  }, [camera.x, camera.y, camera.zoom, size.w, size.h, verticalSlack]);
  // pushIn 要在详情打开的瞬间拿到当前渲染的卡片；用 ref 读，避免句柄随平移反复重建。
  renderedRef.current = rendered;


  // ===== 浮雕式原位聚焦（Non-Destructive Spatial Spotlight）=====
  // 邻卡绝不重排也不删除；仅将被点卡片原位抬升到按原图比例展开的安全视觉框，
  // 下方悬浮 1× 视口锐利的玻璃快捷胶囊。
  const spotlightMatch = useMemo(() => {
    if (!spotlightId || spotlightResolvedIndex == null) return null;
    const keyMatch =
      activeTileKey != null
        ? rendered.find(
            (tile) =>
              tileRenderKey(tile) === activeTileKey &&
              tile.item.id === spotlightId &&
              (spotlightResolvedIndex == null || tile.index === spotlightResolvedIndex),
          )
        : undefined;
    const match =
      keyMatch ??
      rendered.find(
        (tile) =>
          tile.index === spotlightResolvedIndex &&
          (!infinite ||
            !spotlightCell ||
            ((tile as PlacedTile).cell?.b === spotlightCell.b &&
              (tile as PlacedTile).cell?.c === spotlightCell.c)),
      );
    if (!match) return null;
    const zoom = camera.zoom || 1;
    const seamW = seamWidthRef.current;
    const seamH = seamHeightRef.current;
    const safeLeft = seamW + (narrow ? 12 : 28);
    const safeRight = size.w - (narrow ? 12 : 28);
    const safeTop = narrow ? 16 : 24;
    const safeBottom = size.h - seamH - (narrow ? 96 : 84);
    const availW = Math.max(180, safeRight - safeLeft);
    const availH = Math.max(180, safeBottom - safeTop);
    const ratio = match.item.w > 0 && match.item.h > 0 ? match.item.w / match.item.h : 1;

    const origScreenX = match.rect.x * zoom - camera.x;
    const origScreenY = match.rect.y * zoom - camera.y + verticalSlack;
    const origScreenW = match.rect.w * zoom;
    const origScreenH = match.rect.h * zoom;

    const targetMaxW = Math.min(availW * (narrow ? 0.92 : 0.62), 820);
    const targetMaxH = Math.min(availH * (narrow ? 0.8 : 0.78), 660);
    let sw = targetMaxW;
    let sh = sw / ratio;
    if (sh > targetMaxH) {
      sh = targetMaxH;
      sw = sh * ratio;
    }
    // 保证至少比原卡明显更大（若原卡已经很大，也不超过安全边界）。
    const minScale = Math.max(origScreenW * 1.25 / Math.max(1, sw), origScreenH * 1.25 / Math.max(1, sh));
    if (minScale > 1) {
      const cap = Math.min(availW / sw, availH / sh, minScale);
      sw *= cap;
      sh *= cap;
    }
    const cx = origScreenX + origScreenW / 2;
    const cy = origScreenY + origScreenH / 2;
    const sx = Math.max(safeLeft, Math.min(safeRight - sw, cx - sw / 2));
    const sy = Math.max(safeTop, Math.min(safeBottom - sh, cy - sh / 2));

    const elevatedRect: TileRect = {
      x: (sx + camera.x) / zoom,
      y: (sy + camera.y - verticalSlack) / zoom,
      w: sw / zoom,
      h: sh / zoom,
    };
    const screenRect: Rect = { x: sx, y: sy, w: sw, h: sh };
    return {
      key: tileRenderKey(match),
      tile: match,
      elevatedRect,
      screenRect,
    };
  }, [
    spotlightId,
    spotlightResolvedIndex,
    activeTileKey,
    rendered,
    infinite,
    spotlightCell,
    camera.x,
    camera.y,
    camera.zoom,
    narrow,
    size.w,
    size.h,
    verticalSlack,
  ]);

  /** roving tabindex：优先命中被点的实例，再退回聚焦卡与可见顺序。 */
  const rovingKey = useMemo(() => {
    if (visible.length === 0) return null;
    if (activeTileKey && visible.some((tile) => tileRenderKey(tile) === activeTileKey)) {
      return activeTileKey;
    }
    if (spotlightMatch?.key) return spotlightMatch.key;
    const targetIndex = activeIndex ?? spotlightResolvedIndex;
    const match =
      targetIndex != null ? visible.find((tile) => tile.index === targetIndex) : null;
    return tileRenderKey(match ?? visible[0]);
  }, [visible, activeTileKey, spotlightMatch, activeIndex, spotlightResolvedIndex]);

  /** 在聚焦态按方向键或胶囊前后按钮时，平滑切换到画布上几何最近的邻卡。 */
  const stepSpotlight = useCallback(
    (direction: 'prev' | 'next' | 'up' | 'down') => {
      if (!spotlightMatch) return;
      const cur = spotlightMatch.tile;
      const curX = cur.rect.x + cur.rect.w / 2;
      const curY = cur.rect.y + cur.rect.h / 2;
      let best: { tile: (typeof rendered)[number]; score: number } | null = null;
      for (const candidate of rendered) {
        if (tileRenderKey(candidate) === spotlightMatch.key) continue;
        const cx = candidate.rect.x + candidate.rect.w / 2;
        const cy = candidate.rect.y + candidate.rect.h / 2;
        const dx = cx - curX;
        const dy = cy - curY;
        let primary = 0;
        let secondary = 0;
        if (direction === 'next') {
          if (dx <= 8) continue;
          primary = dx;
          secondary = Math.abs(dy);
        } else if (direction === 'prev') {
          if (dx >= -8) continue;
          primary = -dx;
          secondary = Math.abs(dy);
        } else if (direction === 'down') {
          if (dy <= 8) continue;
          primary = dy;
          secondary = Math.abs(dx);
        } else {
          if (dy >= -8) continue;
          primary = -dy;
          secondary = Math.abs(dx);
        }
        const score = primary + secondary * 0.7;
        if (!best || score < best.score) best = { tile: candidate, score };
      }
      // 边界兜底：横向走到尽头时按 rendered 顺序循环到下一张可见卡。
      if (!best && (direction === 'next' || direction === 'prev') && rendered.length > 1) {
        const pos = rendered.findIndex((entry) => tileRenderKey(entry) === spotlightMatch.key);
        if (pos >= 0) {
          const nextPos = (pos + (direction === 'next' ? 1 : -1) + rendered.length) % rendered.length;
          best = { tile: rendered[nextPos], score: 0 };
        }
      }
      if (!best) return;
      const target = best.tile;
      const frame = originRef.current;
      const worldRect: Rect = {
        x: target.rect.x + frame.x,
        y: target.rect.y + frame.y,
        w: target.rect.w,
        h: target.rect.h,
      };
      const anchor = { x: worldRect.x + worldRect.w / 2, y: worldRect.y + worldRect.h / 2 };
      setActiveId(target.item.id);
      setActiveIndex(target.index);
      setActiveTileKey(tileRenderKey(target));
      onSpotlightChange?.(target.item, anchor, worldRect, target.index);
    },
    [spotlightMatch, rendered, onSpotlightChange],
  );

  // 检查器关闭（spotlightId 变 null）时，选中内描边也跟着收掉。
  useEffect(() => {
    if (!spotlightId) {
      setActiveId(null);
      setActiveIndex(null);
      setActiveTileKey(null);
    }
  }, [spotlightId]);

  // 聚焦态快捷键：Esc 退出，←/→/↑/↓ 切换相邻聚焦卡，Enter 打开详情，B 切换暂存。
  useEffect(() => {
    if (!spotlightId || suspended) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
      const target = event.target as Element | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (document.querySelector('.panel, .cmdk')) return;
      if (summaryId) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        onSpotlightChange?.(null);
        setActiveId(null);
        setActiveIndex(null);
        return;
      }
      if (!spotlightMatch) return;
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        stepSpotlight('next');
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        stepSpotlight('prev');
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        stepSpotlight('down');
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        stepSpotlight('up');
      } else if (event.key === 'Enter' && target?.closest('button') == null) {
        event.preventDefault();
        onOpen(spotlightMatch.tile.item, spotlightMatch.tile.index, spotlightMatch.screenRect);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [spotlightId, suspended, summaryId, spotlightMatch, stepSpotlight, onSpotlightChange, onOpen]);

  // 聚焦卡的主标签（用于玻璃胶囊一键进入单标签墙）。
  const spotlightPrimaryTag = useMemo(() => {
    if (!spotlightMatch) return null;
    let best: { raw: string; score: number } | null = null;
    for (const tag of spotlightMatch.tile.item.tags) {
      const rank = CHIP_PRIORITY.indexOf(tag[1]);
      if (rank < 0 || (activeTag && tag[0] === activeTag)) continue;
      const count = tagCounts?.get(tag[0]) ?? 0;
      const score = rank * 1e9 + (tag[1] === 'general' ? count : -count);
      if (!best || score < best.score) best = { raw: tag[0], score };
    }
    return best ? { raw: best.raw, label: displayTag(best.raw) } : null;
  }, [spotlightMatch, activeTag, tagCounts]);

  // 小卡片右键/长按 → 外置 Quick-Peek 浮卡（大卡片保留卡内叠层）。
  const summaryPeek = useMemo(() => {
    if (!summaryId || !summaryAnchor) return null;
    const isSmall =
      summaryAnchor.w < SUMMARY_INLINE_MIN_W || summaryAnchor.h < SUMMARY_INLINE_MIN_H;
    if (!isSmall) return null;
    const found =
      (summaryTileKey
        ? rendered.find(
            (tile) => tile.item.id === summaryId && tileRenderKey(tile) === summaryTileKey,
          )
        : undefined) ?? rendered.find((tile) => tile.item.id === summaryId);
    if (!found) return null;
    const cardW = Math.min(304, size.w - 24);
    const cardH = 220;
    const seamW = seamWidthRef.current;
    const seamH = seamHeightRef.current;
    // 优先贴在卡片右侧，空间不足则贴左侧，再不足则居中钳位。
    let left = summaryAnchor.x + summaryAnchor.w + 10;
    if (left + cardW > size.w - 12) {
      left = summaryAnchor.x - cardW - 10;
    }
    left = Math.max(seamW + 12, Math.min(size.w - cardW - 12, left));
    let top = summaryAnchor.y;
    if (top + cardH > size.h - seamH - 12) {
      top = size.h - seamH - cardH - 12;
    }
    top = Math.max(12, top);
    const tags = found.item.tags
      .filter((tag) => !SUMMARY_EXCLUDED_CATEGORIES.has(tag[1]))
      .slice(0, 6)
      .map((tag) => ({ raw: tag[0], label: displayTag(tag[0]) }));
    return { tile: found, left: Math.round(left), top: Math.round(top), width: cardW, tags };
  }, [summaryId, summaryTileKey, summaryAnchor, rendered, size.w, size.h]);

  // 对角线波次从视野左上角起算（不是世界原点）：否则滚到中段换页签时会整屏一起延迟。
  // 传进来的是 DOM 帧 rect（已减 origin），视野左上角在 DOM 帧里就是相对相机 / zoom。
  const waveLeft = camera.x / camera.zoom;
  const waveTop = camera.y / camera.zoom;
  const enterDelayOf = (rect: { x: number; y: number }) => {
    if (!enter.on || !enter.wave) return 0;
    const column = Math.max(0, Math.floor((rect.x - waveLeft) / 300));
    const row = Math.max(0, Math.floor((rect.y - waveTop) / 280));
    return Math.min(340, (column + row) * 30);
  };
  const isEmpty = items.length === 0;
  const showEmpty = isEmpty && phase !== 'boot' && phase !== 'loading' && !selecting;
  // 首次 boot（一张都没有）才让加载态占位；已有条目就渲染当前格子，
  // 失败/补拉窗口不再把画面清空。全量到齐后 ready 只影响格子重排。
  const awaitingWorld = infinite && (!ready || selecting) && isEmpty && phase !== 'error';
  // 传给 memo 卡片的回调必须引用稳定，否则纯平移时卡片仍会整批重渲染。
  const handleCardOpen = useCallback(
    (openedItem: WallItem, openedIndex: number, originRect?: Rect, src?: string, tileKey?: string) => {
      setActiveId(openedItem.id);
      setActiveIndex(openedIndex);
      if (tileKey) setActiveTileKey(tileKey);
      onOpen(openedItem, openedIndex, originRect, src);
    },
    [onOpen],
  );
  const handleCardSummary = useCallback(
    (item: WallItem, anchor?: Rect, tileKey?: string) => {
      setActiveId(item.id);
      setActiveIndex(null);
      setActiveTileKey(tileKey ?? null);
      setSummaryTileKey(tileKey ?? null);
      setSummaryAnchor(anchor ?? null);
      onSummary(item);
    },
    [onSummary],
  );
  const handleCardFocus = useCallback((index: number, tileKey: string) => {
    setActiveIndex(index);
    setActiveTileKey(tileKey);
  }, []);
  const handleCardSpotlight = useCallback(
    (item: WallItem, index: number, tile: HTMLElement) => spotlightTile(tile, item, index),
    [spotlightTile],
  );
  // 「回到起点」不再是画布上的浮出按钮：功能键统一收进左侧缝（2026-11-09 用户指令），
  // 画布上只留提示与进度，不再放任何操作钮。

  // 首次挂载与回弹/过渡/缩放变化时同步写一次 transform；平移帧走 moveCamera 直写。
  useLayoutEffect(() => {
    applyWorldTransform(cameraRef.current, bounceRef.current);
  }, [applyWorldTransform, bounce, cameraTween, verticalSlack, rendered.length, awaitingWorld, showEmpty]);

  return (
    <div
      className={'canvas' + (dragging ? ' is-grabbing' : '') + (spotlightId ? ' is-spotlight' : '') + (isDense ? ' is-dense' : '')}
      ref={viewportRef}
      tabIndex={0}
      role="region"
      aria-label="图片画布：Tab 进入卡片、卡片内方向键切换、Enter 打开；画布方向键平移，+/- 缩放，Home 回起点，触屏长按看概要"
      onKeyDown={onCanvasKeyDown}
      onFocus={onTileFocus}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onLostPointerCapture={(event) => {
        // 先把丢失捕获的指针移出跟踪集，再决定退出缩放还是拖拽；
        // 否则 pointers.size 永远残留，之后所有 pointerup 都被误判成双指。
        const host = event.currentTarget as HTMLElement;
        const pointerId = event.pointerId;
        pointers.current.delete(pointerId);
        setPressedKey(null);
        if (pinch.current) {
          if (pointers.current.size < 2) endPinch(host, pointerId);
          return;
        }
        clearLongPress();
        if (pointer.current.active && pointer.current.id === pointerId) {
          endPointer(host, pointerId);
          return;
        }
        if (pointers.current.size === 0) {
          pointer.current = { ...IDLE_POINTER };
          setDragging(false);
        }
      }}
    >
      {/* 弱网首屏：boot/首片未到时先铺图位骨架，避免白屏或纯黑；真实卡片到达后整层卸载。 */}
      {isEmpty && (phase === 'boot' || phase === 'loading' || selecting) ? (
        <div className="wall-skeleton" role="status" aria-live="polite">
          <span className="sr-only">正在加载图片</span>
          <div className="wall-skeleton__grid" aria-hidden="true">
            {SKELETON_SLOTS.map((ratio, index) => (
              <span
                key={index}
                className="wall-skeleton__tile"
                style={{ aspectRatio: String(ratio) }}
              />
            ))}
          </div>
        </div>
      ) : null}

      {showEmpty ? (
        <div className="wall__note">
          {phase === 'error' ? (
            <>
              <strong>图片库暂时无法加载</strong>
              请稍后重试；如果持续失败，请联系站点维护者。
              <button type="button" onClick={onRetry}>
                重试
              </button>
            </>
          ) : filtered ? (
            <>
              <strong>{emptyText ?? '没有符合条件的图片'}</strong>
              {emptyHint ?? '换个标签或清掉筛选再看。'}
              {emptyAction ? <div className="wall__note-actions">{emptyAction}</div> : null}
            </>
          ) : (
            <>
              <strong>还没有图片</strong>
              图片库暂时是空的，稍后再来看看。
            </>
          )}
        </div>
      ) : awaitingWorld ? null : (
        <div className="world" ref={worldRef} style={worldStyle}>
          {rendered.map((tile) => {
            const key = tileRenderKey(tile);
            const isSpotlight = spotlightMatch?.key === key;
            const rect = isSpotlight ? spotlightMatch.elevatedRect : tile.rect;
            const inlineSummary =
              tile.item.id === summaryId &&
              (!summaryTileKey || summaryTileKey === key) &&
              !summaryPeek;
            return (
              <WallCard
                // 卡片身份不能包含 rect：聚焦时卡只换 rect，DOM 节点原地平滑抬升，不卸载重挂。
                key={key}
                item={tile.item}
                index={tile.index}
                tileKey={key}
                paths={paths}
                rect={rect}
                displayScale={displayScale}
                dense={isDense}
                pressed={pressedKey === key}
                current={activeTileKey != null ? activeTileKey === key : isSpotlight}
                spotlight={isSpotlight}
                enter={enter.on}
                enterDelay={enterDelayOf(tile.rect)}
                tagCounts={tagCounts}
                excludeTag={activeTag ?? undefined}
                tabIndex={key === rovingKey ? 0 : -1}
                onFocusIndex={handleCardFocus}
                onOpen={handleCardOpen}
                onSummary={handleCardSummary}
                onSpotlight={handleCardSpotlight}
                onTagClick={onTagClick}
                summary={inlineSummary}
                onCloseSummary={onCloseSummary}
              />
            );
          })}
          <div
            className={'spotlight-scrim' + (spotlightId ? ' is-on' : '')}
            style={spotlightScrimStyle}
            aria-hidden="true"
          />
        </div>
      )}

      {/* 浮雕聚焦快捷玻璃胶囊：紧贴抬升卡下方，1× 视口锐利不随画布缩放变形。 */}
      {spotlightMatch && !suspended ? (
        <div
          className="spotlight-dock"
          role="toolbar"
          aria-label="聚焦作品快捷操作"
          style={{
            left: Math.round(spotlightMatch.screenRect.x + spotlightMatch.screenRect.w / 2),
            top: Math.round(
              Math.min(
                size.h - seamHeightRef.current - 58,
                spotlightMatch.screenRect.y + spotlightMatch.screenRect.h + 12,
              ),
            ),
          }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <div className="spotlight-dock__meta">
            <strong className="spotlight-dock__title">{heroTitleOf(spotlightMatch.tile.item)}</strong>
            <span className="spotlight-dock__sub">
              {Math.round(spotlightMatch.tile.item.w)}×{Math.round(spotlightMatch.tile.item.h)} ·{' '}
              {ratingLabel(spotlightMatch.tile.item.rt)}
            </span>
          </div>
          {spotlightPrimaryTag && onTagClick ? (
            <button
              type="button"
              className="spotlight-dock__tag"
              onClick={() => {
                onSpotlightChange?.(null);
                onTagClick(spotlightPrimaryTag.raw);
              }}
              title={'浏览标签：' + spotlightPrimaryTag.label}
            >
              #{spotlightPrimaryTag.label}
            </button>
          ) : null}
          <div className="spotlight-dock__actions">
            <button
              type="button"
              className="spotlight-dock__btn spotlight-dock__btn--icon"
              onClick={() => stepSpotlight('prev')}
              title="上一张（←）"
              aria-label="上一张（←）"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="m14.5 6-6 6 6 6" />
              </svg>
            </button>
            <button
              type="button"
              className="spotlight-dock__btn spotlight-dock__btn--icon"
              onClick={() => stepSpotlight('next')}
              title="下一张（→）"
              aria-label="下一张（→）"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="m9.5 6 6 6-6 6" />
              </svg>
            </button>
            <button
              type="button"
              className="spotlight-dock__btn spotlight-dock__btn--icon"
              onClick={() => copyItemLink(spotlightMatch.tile.item.id)}
              title="复制作品链接"
              aria-label="复制作品链接"
            >
              {copiedId === spotlightMatch.tile.item.id ? (
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M5 12.5 10 17.5 19 6.5" />
                </svg>
              ) : (
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
                  <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
                </svg>
              )}
            </button>
            <button
              type="button"
              className="spotlight-dock__btn spotlight-dock__btn--primary"
              onClick={() =>
                onOpen(
                  spotlightMatch.tile.item,
                  spotlightMatch.tile.index,
                  spotlightMatch.screenRect,
                )
              }
              title="打开全屏详情（Enter）"
            >
              <span>打开</span>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M7 17 17 7" />
                <path d="M8 7h9v9" />
              </svg>
            </button>
            <button
              type="button"
              className="spotlight-dock__btn spotlight-dock__btn--icon"
              onClick={() => {
                onSpotlightChange?.(null);
                setActiveId(null);
                setActiveIndex(null);
              }}
              title="退出聚焦（Esc）"
              aria-label="退出聚焦"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                <path d="M6 6l12 12" />
                <path d="M18 6 6 18" />
              </svg>
            </button>
          </div>
        </div>
      ) : null}

      {/* 小卡片自适应 Quick-Peek 概要浮卡：避免在迷你卡片内文字截断。 */}
      {summaryPeek && !suspended ? (
        <div
          className="tile-peek tile__info"
          role="dialog"
          aria-label="作品概要"
          style={{ left: summaryPeek.left, top: summaryPeek.top, width: summaryPeek.width }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <div className="tile-peek__head">
            <div className="tile-peek__titles">
              <strong className="tile-peek__name">{heroTitleOf(summaryPeek.tile.item)}</strong>
              <span className="tile-peek__meta">
                {formatSize(summaryPeek.tile.item.w, summaryPeek.tile.item.h)}
                {summaryPeek.tile.item.mtime
                  ? ' · ' + formatDateTime(summaryPeek.tile.item.mtime).slice(0, 10)
                  : ''}
                {' · ' + ratingLabel(summaryPeek.tile.item.rt)}
              </span>
            </div>
            <button
              type="button"
              className="icon-btn"
              onClick={() => onCloseSummary?.()}
              title="关闭（Esc）"
              aria-label="关闭概要"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
                <path d="M6 6l12 12" />
                <path d="M18 6 6 18" />
              </svg>
            </button>
          </div>
          {summaryPeek.tags.length > 0 ? (
            <div className="tile__info-chips">
              {summaryPeek.tags.map((tag) =>
                onTagClick ? (
                  <button
                    key={tag.raw}
                    type="button"
                    className="tile__info-chip"
                    onClick={() => {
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
          <div className="tile-peek__actions">
            <button
              type="button"
              className="tile-peek__btn tile-peek__btn--primary"
              onClick={() => {
                const target = summaryPeek.tile;
                onCloseSummary?.();
                onOpen(target.item, target.index, summaryAnchor ?? undefined);
              }}
            >
              打开详情 ↗
            </button>
            <button
              type="button"
              className="tile-peek__btn"
              onClick={() => copyItemLink(summaryPeek.tile.item.id)}
            >
              {copiedId === summaryPeek.tile.item.id ? '已复制' : '复制链接'}
            </button>
          </div>
        </div>
      ) : null}

      {/* 首屏轻量提示：交互一次后不再反复出现。 */}
      {!hintSeen ? (
        <div className="canvas__hint">
          <span className="canvas__hint--desktop">
            单击聚焦 · 双击详情 · 拖拽平移 · Ctrl+滚轮缩放 · / 命令搜索 · R 漫游
          </span>
          <span className="canvas__hint--mobile">
            轻点聚焦 · 双击详情 · 长按概要 · 双指缩放
          </span>
        </div>
      ) : null}

      <div className="canvas__progress" data-active={phase === 'loading' ? 'true' : undefined} aria-hidden="true" />

      {phase === 'error' && !isEmpty ? (
        <div className="canvas__error" role="status">
          <span>数据加载中断</span>
          <button type="button" className="canvas__error-retry" onClick={onRetry} title="从失败分片继续加载">
            重试
          </button>
        </div>
      ) : null}

      {/* 缩放倍率瞬态交互胶囊：悬停可微调或一键 100% 复位。 */}
      <div
        ref={zoomPipRef}
        className="canvas__zoom"
        onPointerDown={(event) => event.stopPropagation()}
        onMouseEnter={() => {
          window.clearTimeout(zoomPipHold.current);
          zoomPipRef.current?.classList.add('is-visible');
        }}
        onMouseLeave={scheduleZoomFade}
        onFocus={() => {
          window.clearTimeout(zoomPipHold.current);
          zoomPipRef.current?.classList.add('is-visible');
        }}
        onBlur={scheduleZoomFade}
      >
          <button
            type="button"
            className="canvas__zoom-btn"
            onClick={() => zoomByFactor(1 / 1.2)}
            aria-label="缩小"
          >
            −
          </button>
          <button
            ref={zoomPipTextRef}
            type="button"
            className="canvas__zoom-val"
            onClick={zoomReset}
            title="点击复位 100%（0）"
          >
            100%
          </button>
          <button
            type="button"
            className="canvas__zoom-btn"
            onClick={() => zoomByFactor(1.2)}
            aria-label="放大"
          >
            +
          </button>
      </div>
    </div>
  );
}
