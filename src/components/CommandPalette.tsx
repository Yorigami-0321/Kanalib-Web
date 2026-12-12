import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { tierUrl } from '../lib/assetUrl';
import { categoryLabel, displayGroup, displayTag, formatCount } from '../lib/format';
import { heroTitleOf } from '../lib/itemDetail';
import type { TagFacet, TierPaths, WallItem } from '../source/types';
import type { SearchIndexPhase } from '../state/filters';
import './commandpalette.css';

export interface CommandAction {
  id: string;
  label: string;
  hint?: string;
  shortcut?: string;
  onRun: () => void;
}

export interface CommandPaletteProps {
  open: boolean;
  query: string;
  onQueryChange: (next: string) => void;
  onClose: () => void;
  onCommitSearch: (query: string) => void;
  recentSearches: readonly string[];
  searchPhase?: SearchIndexPhase;
  shownCount: number;
  totalCount: number;
  previewItems: readonly WallItem[];
  paths: TierPaths;
  tags: readonly TagFacet[];
  groups: readonly string[];
  actions: readonly CommandAction[];
  onOpenTag: (tag: string) => void;
  onOpenGroup: (group: string) => void;
  onOpenDetail: (id: string) => void;
}

interface QuickChip {
  label: string;
  token: string;
}

const QUICK_CHIPS: readonly QuickChip[] = [
  { label: '横图', token: 'ori:land' },
  { label: '竖图', token: 'ori:port' },
  { label: '方图', token: 'ori:sq' },
  { label: '2K+', token: 'min:2k' },
  { label: '3★+', token: 'star:3+' },
  { label: '收藏 ♥', token: 'fav:1' },
  { label: 'G 一般', token: 'rating:G' },
  { label: 'S 敏感', token: 'rating:S' },
];

function hasToken(query: string, token: string): boolean {
  const lowered = token.toLowerCase();
  return query
    .trim()
    .split(/\s+/)
    .some((part) => part.toLowerCase() === lowered);
}

function toggleToken(query: string, token: string): string {
  const parts = query.trim().split(/\s+/).filter(Boolean);
  const lowered = token.toLowerCase();
  const exists = parts.some((part) => part.toLowerCase() === lowered);
  if (exists) {
    return parts.filter((part) => part.toLowerCase() !== lowered).join(' ');
  }
  // 互斥组：画幅或分级同类切换
  const prefix = lowered.split(':')[0] + ':';
  const exclusive = prefix === 'ori:' || prefix === 'rating:' || prefix === 'min:';
  const cleaned = exclusive
    ? parts.filter((part) => !part.toLowerCase().startsWith(prefix))
    : parts;
  return [...cleaned, token].join(' ');
}

interface PaletteEntry {
  key: string;
  kind: 'tag' | 'group' | 'recent' | 'action';
  label: string;
  meta?: string;
  shortcut?: string;
  onSelect: () => void;
}

export function CommandPalette({
  open,
  query,
  onQueryChange,
  onClose,
  onCommitSearch,
  recentSearches,
  searchPhase,
  shownCount,
  totalCount,
  previewItems,
  paths,
  tags,
  groups,
  actions,
  onOpenTag,
  onOpenGroup,
  onOpenDetail,
}: CommandPaletteProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const [cursor, setCursor] = useState(0);

  useEffect(() => {
    if (!open) return;
    openerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setCursor(0);
    const frame = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => {
      window.cancelAnimationFrame(frame);
      const opener = openerRef.current;
      openerRef.current = null;
      if (opener && document.contains(opener)) opener.focus({ preventScroll: true });
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      // 中文输入法组词时的 Esc 只取消候选，不关闭面板。
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  const term = query.trim().toLowerCase();
  // 取最后一个未完成词来做标签/分组联想
  const lastWord = useMemo(() => {
    const parts = term.split(/\s+/).filter(Boolean);
    const last = parts[parts.length - 1] ?? '';
    return last.replace(/^-?(?:tag|tags|标签|group|g|分组)[:：]/i, '');
  }, [term]);

  const entries = useMemo<PaletteEntry[]>(() => {
    const out: PaletteEntry[] = [];
    if (!term) {
      for (const recent of recentSearches) {
        out.push({
          key: 'recent:' + recent,
          kind: 'recent',
          label: recent,
          meta: '最近搜索',
          onSelect: () => {
            onQueryChange(recent);
            onCommitSearch(recent);
          },
        });
      }
      for (const action of actions) {
        out.push({
          key: 'act:' + action.id,
          kind: 'action',
          label: action.label,
          meta: action.hint,
          shortcut: action.shortcut,
          onSelect: () => {
            onClose();
            action.onRun();
          },
        });
      }
      return out;
    }

    if (lastWord.length > 0) {
      const matchedTags: TagFacet[] = [];
      for (const facet of tags) {
        const display = displayTag(facet.name).toLowerCase();
        if (display.includes(lastWord) || facet.name.toLowerCase().includes(lastWord)) {
          matchedTags.push(facet);
          if (matchedTags.length >= 6) break;
        }
      }
      for (const facet of matchedTags) {
        out.push({
          key: 'tag:' + facet.name,
          kind: 'tag',
          label: displayTag(facet.name),
          meta: `${categoryLabel(facet.category)} · ${formatCount(facet.count)} 张`,
          onSelect: () => {
            onClose();
            onOpenTag(facet.name);
          },
        });
      }

      const matchedGroups: string[] = [];
      for (const group of groups) {
        if (
          displayGroup(group).toLowerCase().includes(lastWord) ||
          group.toLowerCase().includes(lastWord)
        ) {
          matchedGroups.push(group);
          if (matchedGroups.length >= 4) break;
        }
      }
      for (const group of matchedGroups) {
        out.push({
          key: 'group:' + group,
          kind: 'group',
          label: displayGroup(group),
          meta: '分组',
          onSelect: () => {
            onClose();
            onOpenGroup(group);
          },
        });
      }
    }

    for (const action of actions) {
      if (action.label.toLowerCase().includes(term) || (action.hint?.toLowerCase().includes(term) ?? false)) {
        out.push({
          key: 'act:' + action.id,
          kind: 'action',
          label: action.label,
          meta: action.hint,
          shortcut: action.shortcut,
          onSelect: () => {
            onClose();
            action.onRun();
          },
        });
      }
    }
    return out;
  }, [
    term,
    lastWord,
    recentSearches,
    actions,
    tags,
    groups,
    onQueryChange,
    onCommitSearch,
    onClose,
    onOpenTag,
    onOpenGroup,
  ]);

  // entries 缩短（查询变严）时把高亮收回到有效范围。
  useEffect(() => {
    setCursor((value) => {
      if (entries.length === 0) return 0;
      return Math.min(Math.max(0, value), entries.length - 1);
    });
  }, [entries.length]);

  // 高亮项始终滚进可视区，长列表键盘导航不会把选中项滚出屏幕。
  useEffect(() => {
    if (!open) return;
    const row = dialogRef.current?.querySelector<HTMLElement>('.cmdk__row.is-active');
    row?.scrollIntoView({ block: 'nearest' });
  }, [cursor, entries.length, open]);

  useEffect(() => {
    setCursor(0);
  }, [query]);

  const trapTab = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const node = dialogRef.current;
    if (!node) return;
    const focusables = [
      ...node.querySelectorAll<HTMLElement>(
        'button:not(:disabled), a[href], input:not(:disabled), [tabindex]:not([tabindex="-1"])',
      ),
    ].filter((el) => el.offsetParent !== null);
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (!node.contains(active)) {
      event.preventDefault();
      first.focus();
      return;
    }
    if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const onDialogKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    // 面板内的按键不再冒泡到底层画布的单键快捷键。
    if (!event.metaKey && !event.ctrlKey && !event.altKey) event.stopPropagation();
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === 'Tab') {
      trapTab(event);
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (entries.length > 0) setCursor((value) => (value + 1) % entries.length);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (entries.length > 0) {
        setCursor((value) => (value - 1 + entries.length) % entries.length);
      }
      return;
    }
    if (event.key === 'Enter') {
      // 焦点在按钮/链接上时让浏览器原生激活（清除、快捷胶囊、缩略图等）。
      const target = event.target as HTMLElement | null;
      if (target?.closest('button, a')) return;
      event.preventDefault();
      const current = entries[cursor];
      if (current && (event.ctrlKey || event.metaKey || !term)) {
        current.onSelect();
        return;
      }
      if (term) {
        onCommitSearch(query);
        onClose();
      } else if (current) {
        current.onSelect();
      }
    }
  };

  if (!open) return null;

  const previews = previewItems.slice(0, 6);

  return (
    <>
      <div className="cmdk__scrim" onClick={onClose} aria-hidden="true" />
      <div
        className="cmdk"
        role="dialog"
        aria-modal="true"
        aria-label="命令与视觉搜索"
        ref={dialogRef}
        onPointerDown={(event) => event.stopPropagation()}
        onKeyDown={onDialogKeyDown}
      >
        <div className="cmdk__head">
          <svg
            className="cmdk__icon"
            width="17"
            height="17"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="7.5" />
            <path d="m21 21-4.6-4.6" />
          </svg>
          <input
            ref={inputRef}
            className="cmdk__input"
            value={query}
            placeholder="搜索名称、标签、分组，或组合 ori:land star:3+ min:2k …"
            aria-label="搜索图片或执行命令"
            onChange={(event) => onQueryChange(event.target.value)}
            onKeyDown={(event) => {
              // 输入法组词期间把按键留在 IME；导航统一提升到 dialog 容器。
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
                event.stopPropagation();
              }
            }}
          />
          {query.trim() ? (
            <button
              type="button"
              className="cmdk__clear"
              onClick={() => onQueryChange('')}
              aria-label="清空输入"
            >
              清空
            </button>
          ) : null}
          <kbd className="cmdk__kbd">ESC</kbd>
        </div>

        {/* 一键可视化筛选胶囊 */}
        <div className="cmdk__chips" role="group" aria-label="快速筛选条件">
          {QUICK_CHIPS.map((chip) => {
            const active = hasToken(query, chip.token);
            return (
              <button
                key={chip.token}
                type="button"
                className={'cmdk__chip' + (active ? ' is-on' : '')}
                aria-pressed={active}
                onClick={() => onQueryChange(toggleToken(query, chip.token))}
              >
                {chip.label}
              </button>
            );
          })}
        </div>

        {/* 实时缩略图命中预览带 */}
        {term && previews.length > 0 ? (
          <div className="cmdk__previews">
            <div className="cmdk__section-head">
              <span>实时命中预览</span>
              <span>
                共 {formatCount(shownCount)} / {formatCount(totalCount)} 张
              </span>
            </div>
            <div className="cmdk__thumbs">
              {previews.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="cmdk__thumb"
                  title={heroTitleOf(item)}
                  aria-label={'打开详情：' + heroTitleOf(item)}
                  onClick={() => {
                    onClose();
                    onOpenDetail(item.id);
                  }}
                >
                  <img
                    src={tierUrl(paths, 't256', item.id)}
                    alt=""
                    loading="eager"
                    decoding="async"
                  />
                </button>
              ))}
            </div>
          </div>
        ) : null}

        <div className="cmdk__body">
          {entries.length > 0 ? (
            <ul className="cmdk__list" role="listbox" aria-label="联想与快捷指令">
              {entries.map((entry, idx) => (
                <li key={entry.key} role="option" aria-selected={idx === cursor}>
                  <button
                    type="button"
                    className={'cmdk__row' + (idx === cursor ? ' is-active' : '')}
                    onMouseEnter={() => setCursor(idx)}
                    onClick={entry.onSelect}
                  >
                    <span className={'cmdk__badge cmdk__badge--' + entry.kind}>
                      {entry.kind === 'tag'
                        ? '#'
                        : entry.kind === 'group'
                          ? '▤'
                          : entry.kind === 'recent'
                            ? '↺'
                            : '⌘'}
                    </span>
                    <span className="cmdk__label">{entry.label}</span>
                    {entry.meta ? <span className="cmdk__meta">{entry.meta}</span> : null}
                    {entry.shortcut ? <kbd className="cmdk__kbd">{entry.shortcut}</kbd> : null}
                  </button>
                </li>
              ))}
            </ul>
          ) : term ? (
            <p className="cmdk__empty">
              {shownCount > 0
                ? `按 Enter 在无界画布查看 ${formatCount(shownCount)} 张匹配结果`
                : '没有匹配的作品，试试删减筛选词或更换关键词。'}
            </p>
          ) : null}
        </div>

        <footer className="cmdk__foot">
          <span className="cmdk__status">
            {searchPhase === 'loading'
              ? '索引加载中…'
              : term
                ? `找到 ${formatCount(shownCount)} 张 · Enter 在画布展开`
                : `共 ${formatCount(totalCount)} 张 · 支持 -排除、tag:、ori:、star:、min:2k`}
          </span>
          {term ? (
            <button
              type="button"
              className="cmdk__go"
              onClick={() => {
                onCommitSearch(query);
                onClose();
              }}
            >
              在画布查看 ({formatCount(shownCount)}) ↵
            </button>
          ) : null}
        </footer>
      </div>
    </>
  );
}
