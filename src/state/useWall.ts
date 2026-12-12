import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  SourceCapabilities,
  TierPaths,
  WallIndex,
  WallItem,
  WallQuery,
  WallSource,
} from '../source/types';

export type WallPhase = 'boot' | 'loading' | 'idle' | 'end' | 'error';

export interface WallSnapshot {
  phase: WallPhase;
  index: WallIndex | null;
  capabilities: SourceCapabilities | undefined;
  items: WallItem[];
  paths: TierPaths;
  error: string | null;
  skipped: number;
  loadedShards: number;
  totalShards: number;
  hasMore: boolean;
}

export interface WallController extends WallSnapshot {
  /** 顺序追加下一片；并发调用会被合并（不会拉起全部分片）。 */
  loadMore: () => void;
  /** 从失败分片续拉（不重载 index、不清空已加载）；index 本身失败时才会重新 boot。 */
  retry: () => void;
  /** 详情页深链：若该 id 尚未加载，顺序补拉分片直到命中或整库读完。 */
  findItem: (id: string) => Promise<WallItem | undefined>;
  /** 详情页找不到条目时手动继续拉片。 */
  loadMoreUntilFound: (id: string) => Promise<WallItem | undefined>;
  /** 静态源：只拉指定分片（筛选命中分片），不推进顺序游标。 */
  loadShards: (indices: readonly number[]) => Promise<void>;
  /** 切换服务端查询（仅 API 源有效）：清空集合后重新 init + 加载第一页。 */
  reset: (query?: WallQuery) => Promise<void>;
}

/**
 * 分片失败后的自动补拉间隔。只补拉失败的那一片（游标未推进），
 * 两次仍失败就把错误交给界面，等用户点重试或切换路由。
 */
const AUTO_RETRY_DELAYS = [800, 2000];

/** 单次深链探测最多翻多少页；防止 source 游标不前进时无限循环。 */
const MAX_PROBE_PAGES = 512;

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/** 404 表示"条目/分片确实不存在"；断网、500 等才是需要上报的真实异常。 */
function isNotFound(error: unknown): boolean {
  if (typeof error === 'object' && error !== null) {
    if ((error as { status?: unknown }).status === 404) return true;
  }
  return /\bHTTP 404\b/.test(messageOf(error));
}

/**
 * 把 WallSource 接到 React 状态上：init() 之后自动取首片，
 * 之后由 loadMore() 顺序追加。所有阶段判断都从 source 的实时状态推导。
 */
export function useWall(source: WallSource): WallController {
  const [snapshot, setSnapshot] = useState<WallSnapshot>(() => ({
    phase: 'boot',
    index: null,
    capabilities: source.capabilities,
    items: [],
    paths: source.paths(),
    error: null,
    skipped: 0,
    loadedShards: 0,
    totalShards: 0,
    hasMore: false,
  }));
  const busy = useRef(false);
  /** 每次 effect 重跑/reset 都递增；旧请求据此丢弃结果，不能覆盖新状态。 */
  const generation = useRef(0);
  /** 上一次 init 是否成功：reset 后 init 失败时，retry 必须重新 boot。 */
  const indexReady = useRef(false);
  /** 自动补拉：当前已尝试次数与挂起的定时器。 */
  const autoRetry = useRef(0);
  const retryTimer = useRef(0);
  /** request 需要在自己的 catch 里调度下一次补拉，用 ref 断开自引用。 */
  const requestRef = useRef<(() => Promise<void>) | null>(null);
  /** 筛选分片请求的代号：换筛选后，旧请求的 finally 不能再改快照。 */
  const shardRun = useRef(0);

  const sync = useCallback(
    (phase: WallPhase, error: string | null = null) => {
      const index = source.index();
      setSnapshot({
        phase,
        index,
        capabilities: source.capabilities,
        items: source.items().slice(),
        paths: source.paths(),
        error,
        skipped: source.skipped,
        loadedShards: source.shardsLoaded,
        totalShards: index ? index.shards.length : 0,
        hasMore: source.hasMore(),
      });
    },
    [source],
  );

  const request = useCallback(async () => {
    const gen = generation.current;
    if (busy.current) return;
    busy.current = true;
    setSnapshot((prev) => (prev.phase === 'loading' ? prev : { ...prev, phase: 'loading' }));
    try {
      await source.loadMore();
      if (gen !== generation.current) return;
      autoRetry.current = 0;
      window.clearTimeout(retryTimer.current);
      retryTimer.current = 0;
      sync(source.hasMore() ? 'idle' : 'end');
    } catch (error) {
      if (gen !== generation.current) return;
      sync('error', messageOf(error));
      // 失败分片没有被消费，隔一会儿自动补拉；两次仍失败就停下来等用户操作。
      const attempt = autoRetry.current;
      if (attempt < AUTO_RETRY_DELAYS.length) {
        autoRetry.current = attempt + 1;
        window.clearTimeout(retryTimer.current);
        retryTimer.current = window.setTimeout(() => {
          retryTimer.current = 0;
          if (gen === generation.current) void requestRef.current?.();
        }, AUTO_RETRY_DELAYS[attempt]);
      }
    } finally {
      if (gen === generation.current) busy.current = false;
    }
  }, [source, sync]);

  // 自动补拉的定时器经 ref 回调 request；在提交后同步，避免渲染期写 ref。
  useEffect(() => {
    requestRef.current = request;
  }, [request]);

  const boot = useCallback(
    async (isActive?: () => boolean) => {
      const gen = generation.current;
      const valid = () => gen === generation.current && (isActive ? isActive() : true);
      indexReady.current = false;
      setSnapshot((prev) => ({ ...prev, phase: 'boot', error: null }));
      try {
        await source.init();
      } catch (error) {
        if (!valid()) return;
        sync('error', messageOf(error));
        return;
      }
      if (!valid()) return;
      indexReady.current = true;
      await request();
    },
    [source, request, sync],
  );

  useEffect(() => {
    // 每次 effect 自己的存活标记；cleanup 同时递增 generation，
    // StrictMode 双跑或 source 切换时旧请求既不能写状态，也不能误清 busy。
    let active = true;
    void boot(() => active);
    return () => {
      active = false;
      generation.current += 1;
      busy.current = false;
      window.clearTimeout(retryTimer.current);
      retryTimer.current = 0;
    };
  }, [boot]);

  const loadMore = useCallback(() => {
    if (!indexReady.current) return;
    void request();
  }, [request]);

  const reset = useCallback(
    async (query?: WallQuery) => {
      window.clearTimeout(retryTimer.current);
      retryTimer.current = 0;
      autoRetry.current = 0;
      // 作废在途请求，并允许新的 boot 立刻发起第一页。
      generation.current += 1;
      busy.current = false;
      indexReady.current = false;
      source.setQuery?.(query ?? {});
      await boot();
    },
    [boot, source],
  );

  // 错误态重试：index 还在就从失败分片原样续拉（已加载的条目全部保留），
  // 只有 index.json 本身失败（包括 reset 后新 index 没拉到）时才重新 boot。
  const retry = useCallback(() => {
    window.clearTimeout(retryTimer.current);
    retryTimer.current = 0;
    autoRetry.current = 0;
    if (!indexReady.current || !source.index()) {
      void boot();
      return;
    }
    void request();
  }, [boot, request, source]);

  /**
   * 顺序补拉直到命中或整库读完。每轮都校验 generation，
   * 并用"条目数有没有增长"判断进展；游标卡住时立刻退出。
   */
  const drainUntilFound = useCallback(
    async (id: string): Promise<WallItem | undefined> => {
      const gen = generation.current;
      if (!indexReady.current) return source.getItem(id);
      if (!source.hasMore()) return source.getItem(id);
      let progressed = false;
      let pages = 0;
      while (source.hasMore() && pages < MAX_PROBE_PAGES) {
        if (gen !== generation.current) return undefined;
        const before = source.items().length;
        try {
          await source.loadMore();
        } catch (error) {
          if (gen !== generation.current) return undefined;
          // 404 是"这一片/这条不存在"，不是网络故障；其余错误必须上报。
          if (!isNotFound(error)) sync('error', messageOf(error));
          break;
        }
        pages += 1;
        if (gen !== generation.current) return undefined;
        const hit = source.getItem(id);
        if (hit) {
          sync(source.hasMore() ? 'idle' : 'end');
          return hit;
        }
        const after = source.items().length;
        if (after <= before) break;
        progressed = true;
      }
      // 只有真的拉过新分片才刷新快照；纯失败/无进展时保持 items 引用稳定。
      if (progressed && gen === generation.current) {
        sync(source.hasMore() ? 'idle' : 'end');
      }
      return gen === generation.current ? source.getItem(id) : undefined;
    },
    [source, sync],
  );

  const findItem = useCallback(
    async (id: string): Promise<WallItem | undefined> => {
      const gen = generation.current;
      const direct = source.getItem(id);
      if (direct) return direct;
      // API 源：单条直取，不为了一个深链把整库翻一遍。
      if (source.fetchItem) {
        try {
          const item = await source.fetchItem(id);
          return gen === generation.current ? item : undefined;
        } catch (error) {
          if (gen !== generation.current) return undefined;
          if (!isNotFound(error)) sync('error', messageOf(error));
          return undefined;
        }
      }
      return drainUntilFound(id);
    },
    [source, sync, drainUntilFound],
  );

  const loadMoreUntilFound = useCallback(
    async (id: string): Promise<WallItem | undefined> => {
      if (source.fetchItem) {
        const gen = generation.current;
        try {
          const item = await source.fetchItem(id);
          return gen === generation.current ? item : undefined;
        } catch (error) {
          if (gen !== generation.current) return undefined;
          if (!isNotFound(error)) sync('error', messageOf(error));
          return undefined;
        }
      }
      return drainUntilFound(id);
    },
    [source, sync, drainUntilFound],
  );

  const loadShards = useCallback(
    async (indices: readonly number[]) => {
      if (!source.loadShards) return;
      const gen = generation.current;
      const run = shardRun.current + 1;
      shardRun.current = run;
      setSnapshot((prev) => (prev.phase === 'loading' ? prev : { ...prev, phase: 'loading' }));
      try {
        await source.loadShards(indices);
      } catch (error) {
        if (gen === generation.current && run === shardRun.current) {
          sync('error', messageOf(error));
        }
        throw error;
      }
      if (gen === generation.current && run === shardRun.current) {
        sync(source.hasMore() ? 'idle' : 'end');
      }
    },
    [source, sync],
  );

  return { ...snapshot, loadMore, retry, findItem, loadMoreUntilFound, loadShards, reset };
}
