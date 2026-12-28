import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { CloudUser } from '@tencent-ai/workbuddy-cloud-sdk';
import type { Holding, LocalDatabaseState, NavHistory, Product, SettingsPatch } from '../types';
import { repository, seedState } from '../lib/storage';
import { hasRealHoldings, MOCK_PRODUCTS } from '../data/mock';
import { refreshPublicData, type RefreshReport } from './dataService';
import { refreshIpoFromOfficial, type IpoRefreshResult } from './ipoOfficial';
import { shouldAutoSyncNav, syncNavFromBackend } from './navBackend';
import { recalcLocalMetrics } from './recalc';
import { calcHoldAnnualized, calcHoldDays, computeMetricsFromHistory } from '../lib/calc';
import { todayISO } from '../lib/format';
import {
  cloud,
  getCloudSession,
  handleCloudAuthCallback,
  markLocalDirty,
  pushCloudState,
  readSyncMeta,
  reconcileCloudState,
  signOutCloud as cloudSignOut,
  startWorkBuddySignIn,
  writeSyncMeta,
} from './cloud';

interface StoreContextValue {
  db: LocalDatabaseState;
  ready: boolean;
  storageMode: string;
  toast: string | null;
  showToast: (msg: string) => void;
  addHolding: (holding: Holding, product?: Product) => Promise<void>;
  updateHolding: (holding: Holding) => Promise<void>;
  deleteHolding: (id: string) => Promise<void>;
  upsertProduct: (product: Product) => Promise<void>;
  updateProductNav: (
    productId: string,
    navLatest: number,
    extra?: {
      tenThousandYield?: number | null;
      yield7d?: number | null;
      yield14d?: number | null;
      /** 该净值对应的日期（YYYY-MM-DD），缺省为今天；用于按真实净值日累积历史 */
      navDate?: string;
    },
  ) => Promise<void>;
  toggleWatchlist: (productId: string) => Promise<void>;
  updateSettings: (patch: SettingsPatch) => Promise<void>;
  exportJSON: () => Promise<string>;
  exportCSV: () => Promise<string>;
  importJSON: (json: string) => Promise<void>;
  clearAll: () => Promise<void>;
  syncPublicData: () => Promise<RefreshReport>;
  syncIpoData: () => Promise<IpoRefreshResult>;
  /** 云端账号与同步状态 */
  cloudUser: CloudUser | null;
  cloudChecked: boolean;
  cloudSyncing: boolean;
  cloudBusyLogin: boolean;
  cloudLastSyncAt: string | null;
  signInCloud: () => Promise<void>;
  signOutCloud: () => Promise<void>;
  syncCloudNow: () => Promise<void>;
}

const StoreContext = createContext<StoreContextValue | null>(null);

const noop = async () => {};
const LOADING_STORE: StoreContextValue = {
  db: seedState(),
  ready: false,
  storageMode: '未初始化',
  toast: null,
  showToast: () => {},
  addHolding: noop,
  updateHolding: noop,
  deleteHolding: noop,
  upsertProduct: noop,
  updateProductNav: noop,
  toggleWatchlist: noop,
  updateSettings: noop,
  exportJSON: async () => '',
  exportCSV: async () => '',
  importJSON: noop,
  clearAll: noop,
  syncPublicData: async () => ({ message: '', updated: 0, failed: [], fromCache: true }),
  syncIpoData: async () => ({ ok: false, message: '' }),
  cloudUser: null,
  cloudChecked: false,
  cloudSyncing: false,
  cloudBusyLogin: false,
  cloudLastSyncAt: null,
  signInCloud: noop,
  signOutCloud: noop,
  syncCloudNow: noop,
};

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [db, setDb] = useState<LocalDatabaseState | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  /* ------------------------------ 云端账号/同步状态 ------------------------------ */
  const [cloudUser, setCloudUser] = useState<CloudUser | null>(null);
  const [cloudChecked, setCloudChecked] = useState(false);
  const [cloudSyncing, setCloudSyncing] = useState(false);
  const [cloudBusyLogin, setCloudBusyLogin] = useState(false);
  const [cloudLastSyncAt, setCloudLastSyncAt] = useState<string | null>(
    () => readSyncMeta().lastSyncedAt ?? null,
  );
  const cloudUserRef = useRef<CloudUser | null>(null);
  const pushTimerRef = useRef<number | null>(null);
  const pushingRef = useRef(false);
  const pendingPushRef = useRef(false);
  const reconcilingRef = useRef(false);
  const flushRef = useRef<() => void>(() => {});
  const scheduleCloudPushRef = useRef<() => void>(() => {});

  const reload = useCallback(async () => {
    // 每次加载/刷新时先按本地净值历史补算 7/14 日收益与万收
    await recalcLocalMetrics(repository);
    const next = await repository.load();
    // repository 内部会原地修改缓存对象，这里必须返回新引用，否则 React 会跳过重渲染
    setDb(structuredClone(next));
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((prev) => (prev === msg ? null : prev)), 3200);
  }, []);

  const applyCloudUser = useCallback((u: CloudUser | null) => {
    cloudUserRef.current = u;
    setCloudUser(u);
  }, []);

  /** 把本机最新状态上传到当前登录账号（自动 / 补传） */
  const flushCloudPush = useCallback(async (): Promise<void> => {
    const user = cloudUserRef.current;
    if (!user) return;
    if (pushingRef.current) {
      pendingPushRef.current = true;
      return;
    }
    pushingRef.current = true;
    try {
      const meta = readSyncMeta();
      if (!meta.dirtyAt) return;
      const sentDirty = meta.dirtyAt;
      const local = structuredClone(await repository.load());
      // 本机只有示例数据 / 没有真实持仓时绝不上传，避免把示例数据覆盖到云端真实持仓
      if (!hasRealHoldings(local)) {
        writeSyncMeta({ ...meta, dirtyAt: undefined });
        return;
      }
      const res = await pushCloudState(local, user.name ?? null);
      if (res.error) {
        showToast(`云端同步失败：${res.error}`);
        return;
      }
      const after = readSyncMeta();
      const newer = after.dirtyAt && after.dirtyAt !== sentDirty ? after.dirtyAt : undefined;
      writeSyncMeta({
        ...after,
        ownerId: user.id,
        dirtyAt: newer,
        lastSyncedAt: res.updatedAt ?? after.lastSyncedAt,
      });
      setCloudLastSyncAt(res.updatedAt ?? new Date().toISOString());
    } finally {
      pushingRef.current = false;
      if (pendingPushRef.current) {
        pendingPushRef.current = false;
        scheduleCloudPushRef.current();
      }
    }
  }, [showToast]);
  flushRef.current = () => {
    void flushCloudPush();
  };

  /** 延迟合并短时间内的多次改动，再上传一次 */
  const scheduleCloudPush = useCallback(() => {
    if (!cloudUserRef.current) return;
    if (pushTimerRef.current) window.clearTimeout(pushTimerRef.current);
    pushTimerRef.current = window.setTimeout(() => {
      pushTimerRef.current = null;
      flushRef.current();
    }, 1200);
  }, []);
  scheduleCloudPushRef.current = scheduleCloudPush;

  /* 网络恢复 / 页面回到前台时，若有未上传的改动就补传一次（手机上切后台时上传可能被系统中断） */
  useEffect(() => {
    const retry = () => {
      if (cloudUserRef.current && readSyncMeta().dirtyAt) flushRef.current();
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') retry();
    };
    window.addEventListener('online', retry);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('online', retry);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  const notifyLocalChange = useCallback(() => {
    markLocalDirty();
    scheduleCloudPush();
  }, [scheduleCloudPush]);

  /** 登录后 / 手动同步时的对账（拉取或上传由 cloud.ts 决定） */
  const reconcileCloud = useCallback(
    async (
      user: CloudUser,
      opts: { manual?: boolean; silent?: boolean } = {},
    ): Promise<'pull' | 'push' | 'none'> => {
      if (reconcilingRef.current) return 'none';
      reconcilingRef.current = true;
      setCloudSyncing(true);
      try {
        const local = structuredClone(await repository.load());
        const outcome = await reconcileCloudState(local, user, { manual: opts.manual });
        if (outcome.action === 'pull' && outcome.state) {
          await repository.replaceState(outcome.state);
          await reload();
        }
        const meta = readSyncMeta();
        setCloudLastSyncAt(meta.lastSyncedAt ?? null);
        const isProblem =
          outcome.action === 'none' &&
          (outcome.message.includes('失败') || outcome.message.includes('无法识别') || outcome.message.includes('未自动上传'));
        if (outcome.message && (!opts.silent || isProblem)) showToast(outcome.message);
        return outcome.action;
      } finally {
        setCloudSyncing(false);
        reconcilingRef.current = false;
      }
    },
    [reload, showToast],
  );

  /* 启动：先处理登录回调（须在任何守卫之前），再恢复会话并首次对账 */
  useEffect(() => {
    let cancelled = false;
    let unsub: (() => void) | null = null;
    void (async () => {
      try {
        const cb = await handleCloudAuthCallback();
        if (cancelled) return;
        if (cb.error) showToast(cb.error);
        let session = cb.session;
        if (!session) session = await getCloudSession();
        if (cancelled) return;
        applyCloudUser(session?.user ?? null);
        setCloudChecked(true);
        if (session?.user) {
          await reconcileCloud(session.user, { silent: !cb.session });
        }
        if (cancelled) return;
        unsub = cloud.auth.onAuthStateChange((event, s) => {
          if (event === 'SIGNED_OUT') {
            applyCloudUser(null);
          } else if (s?.user) {
            const prev = cloudUserRef.current;
            applyCloudUser(s.user);
            if (prev?.id !== s.user.id) void reconcileCloud(s.user, { silent: true });
          }
        });
        if (cancelled) unsub();
      } catch (e) {
        if (cancelled) return;
        setCloudChecked(true);
        showToast(`云端账号检查失败：${e instanceof Error ? e.message : '请检查网络'}`);
      }
    })();
    return () => {
      cancelled = true;
      if (unsub) unsub();
    };
  }, [applyCloudUser, reconcileCloud, showToast]);

  /* 打开 App 后自动同步云端净值（云端每日定时抓取官网公开净值 → 静态 JSON；距上次检查超过间隔才拉取） */
  const autoNavSyncedRef = useRef(false);
  useEffect(() => {
    if (!db || !cloudChecked || cloudSyncing || autoNavSyncedRef.current) return;
    autoNavSyncedRef.current = true;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (!shouldAutoSyncNav()) return;
    void (async () => {
      const res = await syncNavFromBackend(repository);
      if (res.ok && res.updated > 0) {
        notifyLocalChange();
        await reload();
        showToast(res.message);
      }
    })();
  }, [db, cloudChecked, cloudSyncing, notifyLocalChange, reload, showToast]);

  const signInCloud = useCallback(async () => {
    setCloudBusyLogin(true);
    try {
      await startWorkBuddySignIn();
    } catch (e) {
      setCloudBusyLogin(false);
      showToast(e instanceof Error ? e.message : '登录失败，请重试');
    }
  }, [showToast]);

  const handleSignOutCloud = useCallback(async () => {
    if (pushTimerRef.current) {
      window.clearTimeout(pushTimerRef.current);
      pushTimerRef.current = null;
    }
    try {
      await cloudSignOut();
    } catch {
      // 断网也能退出：本地会话已由 SDK 清理
    }
    applyCloudUser(null);
    setCloudLastSyncAt(readSyncMeta().lastSyncedAt ?? null);
    showToast('已退出登录；本机数据仍保留');
  }, [applyCloudUser, showToast]);

  const syncCloudNow = useCallback(async () => {
    const user = cloudUserRef.current;
    if (!user) {
      showToast('请先使用 WorkBuddy 账号登录');
      return;
    }
    if (pushTimerRef.current) {
      window.clearTimeout(pushTimerRef.current);
      pushTimerRef.current = null;
    }
    await reconcileCloud(user, { manual: true });
  }, [reconcileCloud, showToast]);

  const value: StoreContextValue | null = db
    ? {
        db,
        ready: true,
        storageMode: repository.storageMode,
        toast,
        showToast,
        cloudUser,
        cloudChecked,
        cloudSyncing,
        cloudBusyLogin,
        cloudLastSyncAt,
        signInCloud,
        signOutCloud: handleSignOutCloud,
        syncCloudNow,
        async addHolding(holding, product) {
          // 首次录入真实持仓前，先清掉初始示例持仓与示例产品，避免示例数据混进自己的持仓
          const before = await repository.load();
          if (before.holdings.length > 0 && !hasRealHoldings(before)) {
            for (const sample of [...before.holdings]) await repository.deleteHolding(sample.id);
            const sampleProductIds = new Set(MOCK_PRODUCTS.map((p) => p.id));
            for (const p of [...before.products]) {
              if (sampleProductIds.has(p.id)) await repository.deleteProduct(p.id);
            }
          }
          await repository.addHolding(holding);
          if (product) {
            await repository.upsertProduct(product);
            // 写入当前净值点：让走势图有数据，并作为后续 7/14 日收益、万收的累计起点
            const state = await repository.load();
            const history = state.navHistory.filter((n) => n.productId === product.id);
            if (product.navLatest > 0 && !history.some((n) => n.date === product.navDate)) {
              await repository.replaceNavHistory(product.id, [
                ...history,
                {
                  id: `nav-${product.id}-${product.navDate}`,
                  productId: product.id,
                  date: product.navDate,
                  nav: product.navLatest,
                  tenThousandYield: product.tenThousandYield,
                },
              ]);
            }
          }
          notifyLocalChange();
          await reload();
          const missingRates =
            product !== undefined &&
            (product.yield7d === null ||
              product.yield14d === null ||
              product.tenThousandYield === null);
          showToast(
            missingRates
              ? '已保存；7日/14日收益和万收暂无数据：可点进详情手动补录，或等净值累计满 7/14 天自动算出'
              : '已保存到本机持仓',
          );
          // 新增的产品立刻向云端后端拉一次最新净值与每日历史（刚录入的产品不用等下次打开才更新）
          void (async () => {
            try {
              const res = await syncNavFromBackend(repository);
              if (res.ok && res.updated > 0) {
                notifyLocalChange();
                await reload();
                showToast(res.message);
              }
            } catch {
              // 云端暂不可用时忽略，不影响本地保存
            }
          })();
        },
        async updateHolding(holding) {
          await repository.updateHolding(holding);
          notifyLocalChange();
          await reload();
          showToast('持仓已更新');
        },
        async deleteHolding(id) {
          await repository.deleteHolding(id);
          notifyLocalChange();
          await reload();
          showToast('已删除该持仓');
        },
        async upsertProduct(product) {
          await repository.upsertProduct(product);
          notifyLocalChange();
          await reload();
        },
        async updateProductNav(productId, navLatest, extra) {
          const state = await repository.load();
          const product = state.products.find((p) => p.id === productId);
          if (!product) return;
          const today = todayISO();
          const history = state.navHistory.filter((n) => n.productId === productId);
          const requestedDate = (extra?.navDate ?? '').trim();
          const date = /^\d{4}-\d{2}-\d{2}$/.test(requestedDate) ? requestedDate : today;
          if (date > today) {
            showToast('净值日期不能晚于今天');
            return;
          }
          const latestHistoryDate = history.reduce((max, n) => (n.date > max ? n.date : max), '');
          if (latestHistoryDate && date < latestHistoryDate) {
            showToast(`净值日期不能早于已有最新净值日 ${latestHistoryDate}`);
            return;
          }
          // 同一天重复修正时覆盖当天那一条，而不是堆叠重复日期
          const draftHistory: NavHistory[] = [
            ...history.filter((n) => n.date !== date),
            {
              id: `nav-${productId}-${date}`,
              productId,
              date,
              nav: navLatest,
              tenThousandYield: null,
            },
          ];
          const computed = computeMetricsFromHistory(draftHistory, state.settings.calc);
          const pick = (input: number | null | undefined, fallback: number | null, auto: number | null) => {
            // 输入了数字 = 手动值；留空 = 优先按最新净值历史自动计算，历史不足时保留原值
            if (typeof input === 'number' && Number.isFinite(input)) return input;
            return auto ?? fallback;
          };
          const nextYield7d = pick(extra?.yield7d, product.yield7d, computed.yield7d);
          const nextYield14d = pick(extra?.yield14d, product.yield14d, computed.yield14d);
          const nextTenThousand =
            typeof extra?.tenThousandYield === 'number' && Number.isFinite(extra.tenThousandYield)
              ? extra.tenThousandYield
              : extra?.tenThousandYield === null
                ? computed.tenThousandYield
                : computed.tenThousandYield ?? product.tenThousandYield;
          const next: Product = {
            ...product,
            navLatest,
            navDate: date,
            tenThousandYield: nextTenThousand,
            yield7d: nextYield7d,
            yield14d: nextYield14d,
          };
          await repository.upsertProduct(next);
          await repository.replaceNavHistory(
            productId,
            draftHistory.map((n) => (n.date === date ? { ...n, tenThousandYield: nextTenThousand } : n)),
          );
          const holdings = state.holdings.filter((h) => h.productId === productId);
          for (const holding of holdings) {
            const currentValue = holding.shares * navLatest;
            const holdDays = calcHoldDays(holding.buyDate, date);
            await repository.updateHolding({
              ...holding,
              currentValue,
              holdDays,
              holdAnnualized: calcHoldAnnualized(
                currentValue,
                holding.costAmount,
                holdDays,
                state.settings.calc.annualDays,
              ),
            });
          }
          notifyLocalChange();
          await reload();
          showToast('净值已更新，7/14 日收益与持仓已重算');
        },
        async toggleWatchlist(productId) {
          await repository.toggleWatchlist(productId);
          notifyLocalChange();
          await reload();
        },
        async updateSettings(patch) {
          await repository.updateSettings(patch);
          notifyLocalChange();
          await reload();
        },
        async exportJSON() {
          return repository.exportJSON();
        },
        async exportCSV() {
          return repository.exportCSV();
        },
        async importJSON(json) {
          await repository.importJSON(json);
          notifyLocalChange();
          await reload();
          showToast('本地数据已导入');
        },
        async clearAll() {
          await repository.clearAll();
          notifyLocalChange();
          await reload();
          showToast('已清空并恢复示例数据');
        },
        async syncPublicData() {
          // 先拉取云端定时抓取的最新官网净值（约 9500+ 只公开产品），再执行本地数据源刷新
          const backend = await syncNavFromBackend(repository);
          const report = await refreshPublicData(repository);
          if (backend.updated > 0 || backend.ok) notifyLocalChange();
          await reload();
          const base = report.message;
          const message = backend.ok
            ? backend.updated > 0
              ? `${backend.message}；${base}`
              : backend.latestDate
                ? `${backend.message}；${base}`
                : base
            : `${backend.message}；${base}`;
          showToast(message);
          return { ...report, message };
        },
        async syncIpoData() {
          const result = await refreshIpoFromOfficial(db.settings.fetch);
          if (result.ok && result.snapshot) {
            await repository.saveIpoSnapshot(result.snapshot);
            notifyLocalChange();
            await reload();
          }
          showToast(result.message);
          return result;
        },
      }
    : LOADING_STORE;

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore(): StoreContextValue {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error('useStore must be used within StoreProvider');
  return ctx;
}
