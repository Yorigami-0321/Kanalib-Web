import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { formatCount } from '../lib/format';
import './sidebar.css';
import { CommandPalette, type CommandAction } from './CommandPalette';
import { Inspector, type InspectorProps } from './Inspector';
import { EMPTY_FILTERS, type FilterState, type SearchIndexPhase } from '../state/filters';
import type { TagFacet, TierPaths, WallItem } from '../source/types';
import { NARROW_BREAKPOINT } from '../lib/layout';

export type SortMode = 'random' | 'time' | 'name' | 'stars' | 'resolution' | 'aspect';

type PanelId = 'search' | 'sort' | 'about';
const RAIL_COLLAPSED_KEY = 'kanalib.rail.collapsed';
const RECENT_SEARCH_KEY = 'kanalib.search.recent';
const RECENT_SEARCH_LIMIT = 5;
const SORT_MODES: readonly [SortMode, string][] = [
  ['random', '随机（每次打开重排）'],
  ['time', '发布时间（新→旧）'],
  ['stars', '星级（高→低）'],
  ['resolution', '分辨率（高→低）'],
  ['aspect', '画幅比例（横→竖）'],
  ['name', '文件名'],
];

function readRecentSearches(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(RECENT_SEARCH_KEY) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
      .slice(0, RECENT_SEARCH_LIMIT);
  } catch {
    return [];
  }
}
const ICON_WORKS = (
  <Icon>
    <rect x="3.5" y="4.5" width="17" height="15" rx="1.5" />
    <path d="M3.5 9.5h17" />
  </Icon>
);

const ICON_AUTHOR = (
  <Icon>
    <circle cx="12" cy="8" r="3.5" />
    <path d="M5 20a7 7 0 0 1 14 0" />
  </Icon>
);

const ICON_COLLECTION = (
  <Icon>
    <path d="M4 7.5h6l1.5 2H20v9.5a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9.5a2 2 0 0 1 2-2z" />
    <path d="M4 12h16" />
  </Icon>
);

const ICON_SUBSCRIPTION = (
  <Icon>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7v5l3.5 2" />
  </Icon>
);

function Icon({ children, size = 16 }: { children: ReactNode; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

const ICON_HOME = (
  <Icon>
    <path d="M4 10.5 12 3.5l8 7" />
    <path d="M6 9.8V20h5v-5.5h2V20h5V9.8" />
  </Icon>
);

const ICON_TAG = (
  <Icon>
    <path d="M12.6 2.6A2 2 0 0 0 11.2 2H4a2 2 0 0 0-2 2v7.2a2 2 0 0 0 .6 1.4l8.7 8.7a2.4 2.4 0 0 0 3.4 0l6.6-6.6a2.4 2.4 0 0 0 0-3.4z" />
    <circle cx="7.5" cy="7.5" r=".6" fill="currentColor" />
  </Icon>
);

const ICON_SEARCH = (
  <Icon>
    <circle cx="11" cy="11" r="7.5" />
    <path d="m21 21-4.6-4.6" />
  </Icon>
);

const ICON_HEART = (
  <Icon>
    <path d="M19 14c1.5-1.5 3-3.2 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.8 0-3 .5-4.5 2-1.5-1.5-2.7-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4 3 5.5l7 7z" />
  </Icon>
);

const ICON_SHIELD = (
  <Icon>
    <path d="M20 13c0 5-3.5 7.5-7.7 9a1 1 0 0 1-.6 0C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.2-2.7a1.2 1.2 0 0 1 1.6 0C14.5 3.8 17 5 19 5a1 1 0 0 1 1 1z" />
  </Icon>
);

const ICON_FOLDER = (
  <Icon>
    <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9L9.6 3.9A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2z" />
  </Icon>
);

const ICON_SORT = (
  <Icon>
    <path d="m21 16-4 4-4-4" />
    <path d="M17 20V4" />
    <path d="m3 8 4-4 4 4" />
    <path d="M7 4v16" />
  </Icon>
);

const ICON_INFO = (
  <Icon>
    <circle cx="12" cy="12" r="9.5" />
    <path d="M12 16.5v-4.5" />
    <path d="M12 7.8h.01" />
  </Icon>
);

/** ≤760 底部条收尾入口：窄屏放不下的导航与工具收进「更多」浮层。 */
const ICON_MORE = (
  <Icon>
    <circle cx="5.5" cy="12" r="1.4" fill="currentColor" stroke="none" />
    <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
    <circle cx="18.5" cy="12" r="1.4" fill="currentColor" stroke="none" />
  </Icon>
);

/** 单色预览：左半实心的圆。 */
const ICON_MONO = (
  <Icon>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor" stroke="none" />
  </Icon>
);

const ICON_MINUS = (
  <Icon>
    <path d="M5 12h14" />
  </Icon>
);

const ICON_PLUS = (
  <Icon>
    <path d="M12 5v14" />
    <path d="M5 12h14" />
  </Icon>
);

/** 缩放复位：四角括号=“铺回可视区”。 */
const ICON_FIT = (
  <Icon>
    <path d="M4 9V5.5A1.5 1.5 0 0 1 5.5 4H9" />
    <path d="M20 9V5.5A1.5 1.5 0 0 0 18.5 4H15" />
    <path d="M4 15v3.5A1.5 1.5 0 0 0 5.5 20H9" />
    <path d="M20 15v3.5A1.5 1.5 0 0 1 18.5 20H15" />
  </Icon>
);

/** 回到起点：准星。无限空间回格子原点，有限世界回顶部。 */
const ICON_CROSSHAIR = (
  <Icon>
    <circle cx="12" cy="12" r="7.5" />
    <path d="M12 2.5v4" />
    <path d="M12 17.5v4" />
    <path d="M2.5 12h4" />
    <path d="M17.5 12h4" />
    <circle cx="12" cy="12" r="0.8" fill="currentColor" />
  </Icon>
);

/** 随机跳一处：骰子。跳到远处随机格子，起点仍由「回到起点」负责。 */
const ICON_DICE = (
  <Icon>
    <rect x="4" y="4" width="16" height="16" rx="3" />
    <circle cx="9" cy="9" r="1" fill="currentColor" />
    <circle cx="15" cy="15" r="1" fill="currentColor" />
    <circle cx="12" cy="12" r="1" fill="currentColor" />
  </Icon>
);

const ICON_BACK = (
  <Icon>
    <path d="M19 12H5" />
    <path d="m11 18-6-6 6-6" />
  </Icon>
);

const ICON_PREV = (
  <Icon>
    <path d="m15 5-7 7 7 7" />
  </Icon>
);

const ICON_NEXT = (
  <Icon>
    <path d="m9 5 7 7-7 7" />
  </Icon>
);

const ICON_PLAY = (
  <Icon>
    <path d="M8 5.5v13l11-6.5z" fill="currentColor" stroke="none" />
  </Icon>
);

const ICON_PAUSE = (
  <Icon>
    <path d="M9 5v14" />
    <path d="M15 5v14" />
  </Icon>
);

/** 留白视图：一张画框。 */
const ICON_MATTE = (
  <Icon>
    <rect x="3.5" y="3.5" width="17" height="17" rx="1.5" />
    <rect x="7" y="7" width="10" height="10" rx="0.8" />
  </Icon>
);

export type RailView =
  | 'home'
  | 'tags'
  | 'tag'
  | 'favs'
  | 'fav'
  | 'ratings'
  | 'rating'
  | 'groups'
  | 'group';

/** 视图操作（墙页）：缩放、回到起点与随机跳一处。离开墙页传 null，整组不渲染。 */
export interface CanvasOps {
  onZoomIn: () => void;
  onZoomOut: () => void;
  onZoomReset: () => void;
  onHome: () => void;
  /** 按钮语义随世界形态变：无限是“回到起点”，有限是“回到顶部”。 */
  homeTitle: string;
  /** 随机跳一处：只在无限空间提供（有限世界没有“远处”可跳）。 */
  onRandom?: () => void;
}

/** 详情操作（详情页）：返回 / 翻页 / 序号。离开详情传 null。 */
export interface DetailOps {
  index: number;
  total: number;
  hasPrev: boolean;
  hasNext: boolean;
  playing: boolean;
  matte: boolean;
  immersive: boolean;
  onBack: () => void;
  onPrev: () => void;
  onNext: () => void;
  onTogglePlay: () => void;
  onToggleMatte: () => void;
  onToggleImmersive: () => void;
}

export interface SidebarProps {
  view: RailView;
  onHome: () => void;
  onTags: () => void;
  onFavs: () => void;
  onRatings: () => void;
  onGroups: () => void;
  onReshuffle?: () => void;
  /** 命令搜索台实时联想与缩略图预览数据源 */
  paths: TierPaths;
  previewItems: readonly WallItem[];
  facetTags: readonly TagFacet[];
  facetGroups: readonly string[];
  onOpenTag: (tag: string) => void;
  onOpenGroup: (group: string) => void;
  onOpenDetail: (id: string) => void;
  filters: FilterState;
  onFilters: (next: FilterState) => void;
  onSearchNavigate?: (query: string) => void;
  /** 搜索索引阶段：决定提示文案（未加载时退回文件名搜索）。 */
  searchPhase?: SearchIndexPhase;
  /** 打开搜索框即预取索引，别等第一个字符。 */
  onSearchIntent?: () => void;
  loaded: number;
  total: number;
  shown: number;
  filtered: boolean;
  sort: SortMode;
  onSort: (mode: SortMode) => void;
  focusItem?: WallItem | null;
  canvas?: CanvasOps | null;
  detail?: DetailOps | null;
  /** 详情页的信息检查器；null 时播退出动画后卸载。 */
  inspector?: InspectorProps | null;
  /** 详情页信息栏是否收起（undefined = 不显示信息开关）。 */
  detailInfoHidden?: boolean;
  onToggleInfo?: () => void;
  /** 单色预览：只给图片去色，强调色与 UI 保持原样。 */
  mono: boolean;
  onToggleMono: () => void;
}

/**
 * 横向文字导航：宽屏 208px 展开 / 60px 折叠，≤760px 退化为底部条。
 * 导航是浮层，不推挤画布；`.seam` 作为兼容类保留给现有外部点击判断和探针。
 */
export function Sidebar({
  view,
  onHome,
  onTags,
  onFavs,
  onRatings,
  onGroups,
  onReshuffle,
  paths,
  previewItems,
  facetTags,
  facetGroups,
  onOpenTag,
  onOpenGroup,
  onOpenDetail,
  filters,
  onFilters,
  onSearchNavigate,
  searchPhase,
  onSearchIntent,
  loaded,
  total,
  shown,
  filtered,
  sort,
  onSort,
  focusItem,
  canvas,
  detail,
  inspector,
  detailInfoHidden,
  onToggleInfo,
  mono,
  onToggleMono,
}: SidebarProps) {
  const [panel, setPanel] = useState<PanelId | null>(null);
  const [panelTop, setPanelTop] = useState<number | null>(null);
  const detailOpen = Boolean(detail);
  const [railCollapsed, setRailCollapsed] = useState(() => {
    try {
      return localStorage.getItem(RAIL_COLLAPSED_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [recentSearches, setRecentSearches] = useState<string[]>(readRecentSearches);
  const rememberSearch = useCallback((query: string) => {
    const value = query.trim();
    if (!value) return;
    setRecentSearches((prev) => {
      const next = [value, ...prev.filter((entry) => entry !== value)].slice(
        0,
        RECENT_SEARCH_LIMIT,
      );
      try {
        localStorage.setItem(RECENT_SEARCH_KEY, JSON.stringify(next));
      } catch {
        /* localStorage 不可用时只在本次会话保留 */
      }
      return next;
    });
    onSearchNavigate?.(value);
  }, [onSearchNavigate]);
  const panelRef = useRef<HTMLDivElement | null>(null);
  /** 打开面板的按钮：关闭后把焦点还回去（P2-2）。 */
  const panelTriggerRef = useRef<HTMLElement | null>(null);
  /** 路由切换关闭面板时不把焦点还给旧页面的触发按钮。 */
  const suppressPanelFocusRef = useRef(false);
  /** ≤760 底部条的「更多」浮层：键盘可开可关，Tab 在层内环回。 */
  const [moreOpen, setMoreOpen] = useState(false);
  const moreBtnRef = useRef<HTMLButtonElement | null>(null);
  const moreRef = useRef<HTMLDivElement | null>(null);

  // 检查器退出动画：prop 变 null 后保留最后一份内容 200ms 播离场，
  // 而不是直接卸载（动画衔接，反馈问题 6）。
  const lastInspector = useRef<InspectorProps | null>(null);
  if (inspector) lastInspector.current = inspector;
  const [inspectorLeaving, setInspectorLeaving] = useState(false);
  const inspectorPresent = Boolean(inspector);
  useEffect(() => {
    if (inspectorPresent) {
      setInspectorLeaving(false);
      return;
    }
    if (!lastInspector.current) return;
    setInspectorLeaving(true);
    const timer = window.setTimeout(() => {
      lastInspector.current = null;
      setInspectorLeaving(false);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [inspectorPresent]);
  const inspectorShown = inspector ?? (inspectorLeaving ? lastInspector.current : null);
  const sortLabel = SORT_MODES.find(([mode]) => mode === sort)?.[1] ?? SORT_MODES[0][1];

  useEffect(() => {
    if (!panel || panel === 'search') return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (panelRef.current && target && panelRef.current.contains(target)) return;
      if (target instanceof Element && target.closest('.seam')) return;
      setPanel(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // 面板吃掉这次 Esc：详情页也监听 window，不能让它顺手退出详情。
      event.stopPropagation();
      setPanel(null);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [panel]);

  useEffect(() => {
    setPanel((current) => {
      if (current) suppressPanelFocusRef.current = true;
      return null;
    });
    setMoreOpen(false);
    // 路由切换后清掉残留在旧导航按钮上的焦点环，避免视觉上像停在旧页签。
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.closest('.seam.rail')) {
      active.blur();
    }
  }, [view, detailOpen]);

  useEffect(() => {
    document.documentElement.classList.toggle('rail-is-collapsed', railCollapsed);
    try {
      localStorage.setItem(RAIL_COLLAPSED_KEY, String(railCollapsed));
    } catch {
      /* localStorage 不可用时只保留本次会话状态 */
    }
  }, [railCollapsed]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== '[' && event.key !== ']') return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (window.innerWidth <= NARROW_BREAKPOINT) return;
      setRailCollapsed(event.key === '[');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const commandK = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k';
      const slash = event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey;
      if (!commandK && !slash) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      event.preventDefault();
      panelTriggerRef.current = null;
      setPanel('search');
      onSearchIntent?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onSearchIntent]);

  // P2-2：role="dialog" 要配焦点管理——打开时把焦点送进面板（搜索框自己 autoFocus），
  // 关闭/切换后还给触发按钮，而不是只挂一个 aria-expanded 就完事。
  useEffect(() => {
    if (!panel) return;
    const node = panelRef.current;
    if (node && panel !== 'search') {
      const first = node.querySelector<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      );
      first?.focus();
    }
    return () => {
      const trigger = panelTriggerRef.current;
      panelTriggerRef.current = null;
      const shouldRestore = !suppressPanelFocusRef.current;
      suppressPanelFocusRef.current = false;
      if (shouldRestore) trigger?.focus();
    };
  }, [panel]);

  const commandActions = useMemo<CommandAction[]>(() => {
    const list: CommandAction[] = [];
    if (canvas?.onRandom) {
      list.push({
        id: 'random-jump',
        label: '随机漫游到远处',
        hint: '在无限画布跳到新坐标',
        shortcut: 'R',
        onRun: canvas.onRandom,
      });
    }
    if (onReshuffle) {
      list.push({
        id: 'reshuffle',
        label: '重新洗牌画布顺序',
        hint: '换一组随机种子重排',
        onRun: onReshuffle,
      });
    }
    if (canvas) {
      list.push({
        id: 'go-home',
        label: canvas.homeTitle.replace(/（.*）/, ''),
        shortcut: 'Home',
        onRun: canvas.onHome,
      });
    }
    list.push({
      id: 'mono',
      label: mono ? '恢复彩色画面' : '切换单色预览',
      hint: '只去色图片，保留强调色',
      shortcut: 'N',
      onRun: onToggleMono,
    });
    if (filters.query.trim() || sort !== 'random') {
      list.push({
        id: 'clear',
        label: '清除全部筛选与排序',
        onRun: () => {
          onFilters({ ...EMPTY_FILTERS });
          onSort('random');
        },
      });
    }
    return list;
  }, [
    canvas,
    onReshuffle,
    mono,
    onToggleMono,
    filters.query,
    sort,
    onFilters,
    onSort,
  ]);
  const openPanel = (id: PanelId, trigger: HTMLElement | null = null) => {
    if (panel === id) {
      setPanel(null);
      return;
    }
    if (id === 'search') onSearchIntent?.();
    panelTriggerRef.current = trigger;
    if (trigger && window.innerWidth > 760) {
      const box = trigger.getBoundingClientRect();
      const approxHeight = id === 'about' ? 420 : id === 'sort' ? 280 : 320;
      const top = Math.max(14, Math.min(box.top - 12, window.innerHeight - approxHeight - 16));
      setPanelTop(Math.round(top));
    } else {
      setPanelTop(null);
    }
    setPanel(id);
  };

  useEffect(() => {
    if (!moreOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (moreRef.current && target && moreRef.current.contains(target)) return;
      if (moreBtnRef.current && target && moreBtnRef.current.contains(target)) return;
      setMoreOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        // 吃掉这次 Esc：详情页也监听 window，不能让它顺手退出详情。
        event.stopPropagation();
        setMoreOpen(false);
        return;
      }
      if (event.key !== 'Tab') return;
      const node = moreRef.current;
      if (!node) return;
      const items = Array.from(
        node.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((item) => item.getClientRects().length > 0);
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    const first = Array.from(
      moreRef.current?.querySelectorAll<HTMLElement>('button:not([disabled])') ?? [],
    ).find((item) => item.getClientRects().length > 0);
    first?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      moreBtnRef.current?.focus({ preventScroll: true });
    };
  }, [moreOpen]);

  useEffect(() => {
    setMoreOpen(false);
  }, [view, detailOpen]);

  return (
    <>
      <nav className={'seam rail' + (railCollapsed ? ' rail--collapsed' : '')} aria-label="图片墙导航">
        <div className="rail__head">
          <span className="seam__dot" />
          <span className="seam__word" aria-hidden="true">
            Kanalib
          </span>
          {railCollapsed ? null : (
            <button
              type="button"
              className="seam__tab seam__tab--icon rail__toggle"
              onClick={() => setRailCollapsed(true)}
              aria-expanded="true"
              title="折叠导航（[）"
              aria-label="折叠导航"
            >
              {ICON_PREV}
            </button>
          )}
          <button
            type="button"
            className="seam__tab seam__tab--icon rail__toggle rail__toggle--expand"
            onClick={() => setRailCollapsed(false)}
            aria-expanded="false"
            title="展开导航（]）"
            aria-label="展开导航"
          >
            {ICON_NEXT}
          </button>
        </div>

        <div className="seam__nav">
          <p className="rail__group">浏览</p>
          <button
            type="button"
            className={'seam__tab rail__primary' + (view === 'home' ? ' is-on' : '')}
            onClick={onHome}
            title="首页"
            aria-label="首页"
            aria-current={view === 'home' ? 'page' : undefined}
          >
            {ICON_HOME}
            <span className="seam__label">首页</span>
          </button>
          <button
            type="button"
            className={'seam__tab rail__primary' + (view === 'tags' || view === 'tag' ? ' is-on' : '')}
            onClick={onTags}
            title="标签"
            aria-label="标签"
            aria-current={view === 'tags' || view === 'tag' ? 'page' : undefined}
          >
            {ICON_TAG}
            <span className="seam__label">标签</span>
          </button>
          <button
            type="button"
            className={'seam__tab rail__primary' + (view === 'favs' || view === 'fav' ? ' is-on' : '')}
            onClick={onFavs}
            title="收藏"
            aria-label="收藏"
            aria-current={view === 'favs' || view === 'fav' ? 'page' : undefined}
          >
            {ICON_HEART}
            <span className="seam__label">收藏</span>
          </button>
          <button
            type="button"
            className={'seam__tab rail__primary' + (view === 'ratings' || view === 'rating' ? ' is-on' : '')}
            onClick={onRatings}
            title="分级"
            aria-label="分级"
            aria-current={view === 'ratings' || view === 'rating' ? 'page' : undefined}
          >
            {ICON_SHIELD}
            <span className="seam__label">分级</span>
          </button>
          <button
            type="button"
            className={'seam__tab rail__primary' + (view === 'groups' || view === 'group' ? ' is-on' : '')}
            onClick={onGroups}
            title="分组"
            aria-label="分组"
            aria-current={view === 'groups' || view === 'group' ? 'page' : undefined}
          >
            {ICON_FOLDER}
            <span className="seam__label">分组</span>
          </button>

          <p className="rail__group rail__group--deferred" hidden>
            整理
          </p>
          <button type="button" className="seam__tab rail__entry--deferred" hidden title="作品" aria-label="作品">
            {ICON_WORKS}
            <span className="seam__label">作品</span>
          </button>
          <button type="button" className="seam__tab rail__entry--deferred" hidden title="作者" aria-label="作者">
            {ICON_AUTHOR}
            <span className="seam__label">作者</span>
          </button>
          <button type="button" className="seam__tab rail__entry--deferred" hidden title="收藏夹" aria-label="收藏夹">
            {ICON_COLLECTION}
            <span className="seam__label">收藏夹</span>
          </button>
          <button type="button" className="seam__tab rail__entry--deferred" hidden title="订阅" aria-label="订阅">
            {ICON_SUBSCRIPTION}
            <span className="seam__label">订阅</span>
          </button>

          <p className="rail__group">工具</p>
          <button
            type="button"
            className={'seam__tab rail__secondary' + (panel === 'search' || filters.query.trim() ? ' is-on' : '')}
            id="seam-panel-trigger-search"
            aria-expanded={panel === 'search'}
            aria-controls={panel === 'search' ? 'seam-panel' : undefined}
            onClick={(event) => openPanel('search', event.currentTarget)}
            aria-keyshortcuts="Control+K"
            title="搜索（/ 或 Ctrl+K）"
            aria-label="搜索（/ 或 Ctrl+K）"
          >
            {ICON_SEARCH}
            <span className="seam__label">搜索</span>
          </button>
          <button
            type="button"
            className={'seam__tab rail__secondary' + (panel === 'sort' || sort !== 'random' ? ' is-on' : '')}
            id="seam-panel-trigger-sort"
            aria-expanded={panel === 'sort'}
            aria-controls={panel === 'sort' ? 'seam-panel' : undefined}
            onClick={(event) => openPanel('sort', event.currentTarget)}
            title={'排序（当前：' + sortLabel + '）'}
            aria-label="排序"
          >
            {ICON_SORT}
            <span className="seam__label">排序</span>
          </button>
        </div>

        {/* 功能键统一收在缝里（2026-11-09 用户指令）：画布与详情页不再挂任何操作钮。
            墙页给缩放/回到起点，详情页给返回/翻页——两组互斥，高度不叠加。 */}
        {canvas ? (
          <div className="seam__ops" role="group" aria-label="视图操作">
            <div className="seam__ops-row seam__ops-row--3">
              <button type="button" className="seam__tab seam__tab--icon" onClick={canvas.onZoomOut} title="缩小（-）" aria-label="缩小">
                {ICON_MINUS}
              </button>
              <button type="button" className="seam__tab seam__tab--icon" onClick={canvas.onZoomReset} title="缩放复位（100% / 0）" aria-label="缩放复位（100%）">
                {ICON_FIT}
              </button>
              <button type="button" className="seam__tab seam__tab--icon" onClick={canvas.onZoomIn} title="放大（+）" aria-label="放大">
                {ICON_PLUS}
              </button>
            </div>
            <div className={'seam__ops-row ' + (canvas.onRandom ? 'seam__ops-row--2' : 'seam__ops-row--1')}>
              <button type="button" className="seam__tab seam__tab--icon" onClick={canvas.onHome} title={canvas.homeTitle} aria-label={canvas.homeTitle} aria-keyshortcuts="Home">
                {ICON_CROSSHAIR}
              </button>
              {canvas.onRandom ? (
                <button type="button" className="seam__tab seam__tab--icon" onClick={canvas.onRandom} title="随机跳一处（R）" aria-label="随机跳一处" aria-keyshortcuts="R">
                  {ICON_DICE}
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {detail ? (
          <div className="seam__ops seam__ops--detail" role="group" aria-label="详情操作">
            <div className="seam__ops-row seam__ops-row--3">
              <button type="button" className="seam__tab seam__tab--icon" onClick={detail.onBack} title="返回（Esc）" aria-label="返回（Esc）">
                {ICON_BACK}
              </button>
              <button
                type="button"
                className="seam__tab seam__tab--icon"
                onClick={detail.onPrev}
                disabled={!detail.hasPrev}
                title="上一张（←）"
                aria-label="上一张（←）"
              >
                {ICON_PREV}
              </button>
              <button
                type="button"
                className="seam__tab seam__tab--icon"
                onClick={detail.onNext}
                disabled={!detail.hasNext}
                title="下一张（→）"
                aria-label="下一张（→）"
              >
                {ICON_NEXT}
              </button>
            </div>
            <div className={'seam__ops-row ' + (detailInfoHidden !== undefined && onToggleInfo ? 'seam__ops-row--4' : 'seam__ops-row--3')}>
              {detailInfoHidden !== undefined && onToggleInfo ? (
                <button
                  type="button"
                  className={'seam__tab seam__tab--icon' + (detailInfoHidden ? '' : ' is-on')}
                  onClick={onToggleInfo}
                  title={detailInfoHidden ? '显示信息（I）' : '收起信息（I）'}
                  aria-label={detailInfoHidden ? '显示信息（I）' : '收起信息（I）'}
                >
                  {ICON_INFO}
                </button>
              ) : null}
              <button
                type="button"
                className={'seam__tab seam__tab--icon' + (detail.playing ? ' is-on' : '')}
                onClick={detail.onTogglePlay}
                title={detail.playing ? '暂停放映（P）' : '自动放映（P）'}
                aria-label={detail.playing ? '暂停放映（P）' : '自动放映（P）'}
                aria-pressed={detail.playing}
              >
                {detail.playing ? ICON_PAUSE : ICON_PLAY}
              </button>
              <button
                type="button"
                className={'seam__tab seam__tab--icon' + (detail.matte ? ' is-on' : '')}
                onClick={detail.onToggleMatte}
                title={detail.matte ? '沉浸视图（M）' : '留白视图（M）'}
                aria-label={detail.matte ? '沉浸视图（M）' : '留白视图（M）'}
                aria-pressed={detail.matte}
              >
                {ICON_MATTE}
              </button>
              <button
                type="button"
                className={'seam__tab seam__tab--icon' + (detail.immersive ? ' is-on' : '')}
                onClick={detail.onToggleImmersive}
                title={detail.immersive ? '退出沉浸模式（H / Esc）' : '沉浸模式（H）'}
                aria-label={detail.immersive ? '退出沉浸模式（H / Esc）' : '沉浸模式（H）'}
                aria-pressed={detail.immersive}
                aria-keyshortcuts="H"
              >
                {ICON_FIT}
              </button>
            </div>
            <span className="seam__count">
              {String(detail.index + 1).padStart(2, '0')} / {formatCount(detail.total)}
            </span>
          </div>
        ) : null}

        <div className="seam__foot rail__foot">
          <span className="seam__count">
            {formatCount(loaded)} / {formatCount(total)}
          </span>
          <div className="seam__foot-actions">
            <button
              type="button"
              className={'seam__tab seam__tab--icon' + (mono ? ' is-on' : '')}
              onClick={onToggleMono}
              aria-pressed={mono}
              title={mono ? '恢复彩色（N）' : '单色预览（N）'}
              aria-label={mono ? '恢复彩色（N）' : '单色预览（N）'}
            >
              {ICON_MONO}
            </button>
            <button
              type="button"
              className={'seam__tab seam__tab--icon' + (panel === 'about' ? ' is-on' : '')}
              id="seam-panel-trigger-about"
              aria-expanded={panel === 'about'}
              aria-controls={panel === 'about' ? 'seam-panel' : undefined}
              onClick={(event) => openPanel('about', event.currentTarget)}
              title="关于"
              aria-label="关于"
            >
              {ICON_INFO}
            </button>
          </div>
        </div>

        {/* ≤760 底部条：计数/单色/关于（≤560 再加工具与视图操作）收进「更多」浮层。
            宽屏不显示，DOM 常驻也不会影响 Tab 顺序（display:none 不可聚焦）。 */}
        <div className="rail__more">
          <button
            type="button"
            ref={moreBtnRef}
            className={'seam__tab rail__more-btn' + (moreOpen ? ' is-on' : '')}
            onClick={() => setMoreOpen((open) => !open)}
            aria-expanded={moreOpen}
            aria-controls={moreOpen ? 'rail-more' : undefined}
            title="更多"
            aria-label="更多"
          >
            {ICON_MORE}
            <span className="seam__label">更多</span>
          </button>
        </div>
      </nav>

      {/* 浮层必须挂在 nav 之外：`.seam.rail` 有 backdrop-filter，会给 fixed 子元素
          重新建立包含块，再加上底栏的 overflow 裁切，浮层会被压回底栏里。 */}
      {moreOpen ? (
            <>
            <div
              className="rail__more-scrim"
              onClick={() => setMoreOpen(false)}
              aria-hidden="true"
            />
            <div
              id="rail-more"
              className="rail__more-sheet"
              role="dialog"
              aria-label="更多导航"
              ref={moreRef}
            >
              <span className="rail__more-handle" aria-hidden="true" />
              <div className="rail__more-extra">
                <p className="rail__more-title">工具</p>
                <div className="rail__more-grid">
                  <button
                    type="button"
                    className={'seam__tab rail__more-item' + (panel === 'search' || filters.query.trim() ? ' is-on' : '')}
                    onClick={() => {
                      setMoreOpen(false);
                      openPanel('search');
                    }}
                    title="搜索（/ 或 Ctrl+K）"
                    aria-label="搜索（/ 或 Ctrl+K）"
                  >
                    {ICON_SEARCH}
                    <span className="seam__label">搜索</span>
                  </button>
                  <button
                    type="button"
                    className={'seam__tab rail__more-item' + (panel === 'sort' || sort !== 'random' ? ' is-on' : '')}
                    onClick={() => {
                      setMoreOpen(false);
                      openPanel('sort');
                    }}
                    title={'排序（当前：' + sortLabel + '）'}
                    aria-label="排序"
                  >
                    {ICON_SORT}
                    <span className="seam__label">排序</span>
                  </button>
                </div>
              </div>

              {canvas ? (
                <div className="rail__more-extra">
                  <p className="rail__more-title">视图</p>
                  <div className="rail__more-grid">
                    <button type="button" className="seam__tab rail__more-item" onClick={canvas.onZoomOut} title="缩小" aria-label="缩小">
                      {ICON_MINUS}
                      <span className="seam__label">缩小</span>
                    </button>
                    <button type="button" className="seam__tab rail__more-item" onClick={canvas.onZoomIn} title="放大" aria-label="放大">
                      {ICON_PLUS}
                      <span className="seam__label">放大</span>
                    </button>
                    <button type="button" className="seam__tab rail__more-item" onClick={canvas.onZoomReset} title="缩放复位（100%）" aria-label="缩放复位（100%）">
                      {ICON_FIT}
                      <span className="seam__label">复位</span>
                    </button>
                    <button type="button" className="seam__tab rail__more-item" onClick={canvas.onHome} title={canvas.homeTitle} aria-label={canvas.homeTitle} aria-keyshortcuts="Home">
                      {ICON_CROSSHAIR}
                      <span className="seam__label">回起点</span>
                    </button>
                    {canvas.onRandom ? (
                      <button
                        type="button"
                        className="seam__tab rail__more-item"
                        onClick={() => {
                          setMoreOpen(false);
                          canvas.onRandom?.();
                        }}
                        title="随机跳一处（R）"
                        aria-label="随机跳一处"
                        aria-keyshortcuts="R"
                      >
                        {ICON_DICE}
                        <span className="seam__label">随机跳</span>
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {detail ? (
                <div className="rail__more-extra">
                  <p className="rail__more-title">详情</p>
                  <div className="rail__more-grid">
                    <button
                      type="button"
                      className="seam__tab rail__more-item"
                      onClick={() => {
                        setMoreOpen(false);
                        detail.onBack();
                      }}
                      title="返回（Esc）"
                      aria-label="返回（Esc）"
                    >
                      {ICON_BACK}
                      <span className="seam__label">返回</span>
                    </button>
                    <button
                      type="button"
                      className="seam__tab rail__more-item"
                      onClick={detail.onPrev}
                      disabled={!detail.hasPrev}
                      title="上一张（←）"
                      aria-label="上一张（←）"
                    >
                      {ICON_PREV}
                      <span className="seam__label">上一张</span>
                    </button>
                    <button
                      type="button"
                      className="seam__tab rail__more-item"
                      onClick={detail.onNext}
                      disabled={!detail.hasNext}
                      title="下一张（→）"
                      aria-label="下一张（→）"
                    >
                      {ICON_NEXT}
                      <span className="seam__label">下一张</span>
                    </button>
                    {detailInfoHidden !== undefined && onToggleInfo ? (
                      <button
                        type="button"
                        className={'seam__tab rail__more-item' + (detailInfoHidden ? '' : ' is-on')}
                        onClick={onToggleInfo}
                        title={detailInfoHidden ? '显示信息（I）' : '收起信息（I）'}
                        aria-label={detailInfoHidden ? '显示信息（I）' : '收起信息（I）'}
                      >
                        {ICON_INFO}
                        <span className="seam__label">信息</span>
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className={'seam__tab rail__more-item' + (detail.playing ? ' is-on' : '')}
                      onClick={detail.onTogglePlay}
                      title={detail.playing ? '暂停放映（P）' : '自动放映（P）'}
                      aria-label={detail.playing ? '暂停放映（P）' : '自动放映（P）'}
                      aria-pressed={detail.playing}
                    >
                      {detail.playing ? ICON_PAUSE : ICON_PLAY}
                      <span className="seam__label">放映</span>
                    </button>
                    <button
                      type="button"
                      className={'seam__tab rail__more-item' + (detail.matte ? ' is-on' : '')}
                      onClick={detail.onToggleMatte}
                      title={detail.matte ? '沉浸视图（M）' : '留白视图（M）'}
                      aria-label={detail.matte ? '沉浸视图（M）' : '留白视图（M）'}
                      aria-pressed={detail.matte}
                    >
                      {ICON_MATTE}
                      <span className="seam__label">留白</span>
                    </button>
                    <button
                      type="button"
                      className={'seam__tab rail__more-item' + (detail.immersive ? ' is-on' : '')}
                      onClick={() => {
                        setMoreOpen(false);
                        detail.onToggleImmersive();
                      }}
                      title={detail.immersive ? '退出沉浸模式（H / Esc）' : '沉浸模式（H）'}
                      aria-label={detail.immersive ? '退出沉浸模式（H / Esc）' : '沉浸模式（H）'}
                      aria-pressed={detail.immersive}
                    >
                      {ICON_FIT}
                      <span className="seam__label">沉浸</span>
                    </button>
                  </div>
                </div>
              ) : null}

              <div className="rail__more-foot">
                <span className="rail__more-count">
                  {detail
                    ? `${String(detail.index + 1).padStart(2, '0')} / ${formatCount(detail.total)}`
                    : `${formatCount(loaded)} / ${formatCount(total)}`}
                </span>
                <div className="rail__more-grid">
                  <button
                    type="button"
                    className={'seam__tab rail__more-item' + (mono ? ' is-on' : '')}
                    onClick={onToggleMono}
                    aria-pressed={mono}
                    title={mono ? '恢复彩色（N）' : '单色预览（N）'}
                    aria-label={mono ? '恢复彩色（N）' : '单色预览（N）'}
                  >
                    {ICON_MONO}
                    <span className="seam__label">单色</span>
                  </button>
                  <button
                    type="button"
                    className={'seam__tab rail__more-item' + (panel === 'about' ? ' is-on' : '')}
                    onClick={() => {
                      setMoreOpen(false);
                      openPanel('about');
                    }}
                    title="关于"
                    aria-label="关于"
                  >
                    {ICON_INFO}
                    <span className="seam__label">关于</span>
                  </button>
                </div>
              </div>
            </div>
            </>
      ) : null}

      <CommandPalette
        open={panel === 'search'}
        query={filters.query}
        onQueryChange={(next) => onFilters({ ...filters, query: next })}
        onClose={() => setPanel(null)}
        onCommitSearch={rememberSearch}
        recentSearches={recentSearches}
        searchPhase={searchPhase}
        shownCount={shown}
        totalCount={total}
        previewItems={previewItems}
        paths={paths}
        tags={facetTags}
        groups={facetGroups}
        actions={commandActions}
        onOpenTag={onOpenTag}
        onOpenGroup={onOpenGroup}
        onOpenDetail={onOpenDetail}
      />

      {panel && panel !== 'search' ? (
        <div
          className="panel__scrim"
          onClick={() => setPanel(null)}
          aria-hidden="true"
        />
      ) : null}

      {panel && panel !== 'search' ? (
        <div
          className="panel"
          id="seam-panel"
          ref={panelRef}
          role="dialog"
          aria-modal="false"
          aria-labelledby={'seam-panel-trigger-' + panel}
          style={panelTop !== null ? { top: panelTop } : undefined}
        >
          {panel === 'sort' ? (
            <>
              <p className="panel__title">排序</p>
              <p className="panel__hint" style={{ marginTop: 0 }}>
                当前：{sortLabel}
              </p>
              <div className="list" role="radiogroup" aria-label="排序方式">
                {SORT_MODES.map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    role="radio"
                    aria-checked={sort === mode}
                    className={'list__row' + (sort === mode ? ' is-on' : '')}
                    onClick={() => {
                      onSort(mode);
                      setPanel(null);
                    }}
                  >
                    <span className="mark" />
                    <span className="list__text">{label}</span>
                  </button>
                ))}
              </div>
              {sort === 'random' && onReshuffle ? (
                <div className="panel__actions">
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => {
                      onReshuffle();
                      setPanel(null);
                    }}
                  >
                    重新洗牌
                  </button>
                </div>
              ) : null}
            </>
          ) : null}

          {panel === 'about' ? (
            <>
              <p className="panel__title">关于</p>
              <p className="panel__hint" style={{ marginTop: 0 }}>
                只读展示墙：图片在工作台的本地库里整理，导出成静态站点后在这里浏览。
              </p>
              <p className="panel__hint">
                已加载 {formatCount(loaded)} / {formatCount(total)} 张
                {filtered ? '，筛选后 ' + formatCount(shown) + ' 张' : ''}。
              </p>
              {focusItem ? (
                <p className="panel__hint">
                  最近看的一张：{focusItem.n}（{Math.round(focusItem.w)} × {Math.round(focusItem.h)}）
                </p>
              ) : null}
              <dl className="panel__keys">
                <dt>单击 / 双击</dt>
                <dd>聚焦卡片 / 打开详情</dd>
                <dt>拖拽 · 滚轮</dt>
                <dd>平移画布</dd>
                <dt>Ctrl + 滚轮</dt>
                <dd>以光标为中心缩放</dd>
                <dt>← → · Esc</dt>
                <dd>详情中换图 / 返回</dd>
                <dt>I · F · P</dt>
                <dd>收起信息 · 全屏 · 放映</dd>
                <dt>N · M</dt>
                <dd>单色预览 · 留白视图</dd>
                <dt>Home · + −</dt>
                <dd>回到起点 · 缩放</dd>
              </dl>
              <div className="panel__actions">
                <button
                  type="button"
                  className="ghost"
                  onClick={() => {
                    onFilters({ ...EMPTY_FILTERS });
                    onSort('random');
                    setPanel(null);
                  }}
                >
                  清除全部筛选
                </button>
              </div>
            </>
          ) : null}
        </div>
      ) : null}

      {inspectorShown ? (
        <Inspector
          key={inspectorShown.item.id}
          {...inspectorShown}
          leaving={inspectorLeaving && !inspector}
        />
      ) : null}
    </>
  );
}
