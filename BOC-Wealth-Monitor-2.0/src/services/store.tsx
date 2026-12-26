import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { Holding, LocalDatabaseState, NavHistory, Product, SettingsPatch } from '../types';
import { repository, seedState } from '../lib/storage';
import { refreshPublicData, type RefreshReport } from './dataService';
import { refreshIpoFromOfficial, type IpoRefreshResult } from './ipoOfficial';
import { recalcLocalMetrics } from './recalc';
import { calcHoldAnnualized, calcHoldDays, computeMetricsFromHistory } from '../lib/calc';
import { todayISO } from '../lib/format';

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
};

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [db, setDb] = useState<LocalDatabaseState | null>(null);
  const [toast, setToast] = useState<string | null>(null);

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

  const value: StoreContextValue | null = db
    ? {
        db,
        ready: true,
        storageMode: repository.storageMode,
        toast,
        showToast,
        async addHolding(holding, product) {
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
        },
        async updateHolding(holding) {
          await repository.updateHolding(holding);
          await reload();
          showToast('持仓已更新');
        },
        async deleteHolding(id) {
          await repository.deleteHolding(id);
          await reload();
          showToast('已删除该持仓');
        },
        async upsertProduct(product) {
          await repository.upsertProduct(product);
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
          await reload();
          showToast('净值已更新，7/14 日收益与持仓已重算');
        },
        async toggleWatchlist(productId) {
          await repository.toggleWatchlist(productId);
          await reload();
        },
        async updateSettings(patch) {
          await repository.updateSettings(patch);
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
          await reload();
          showToast('本地数据已导入');
        },
        async clearAll() {
          await repository.clearAll();
          await reload();
          showToast('已清空并恢复示例数据');
        },
        async syncPublicData() {
          const report = await refreshPublicData(repository);
          await reload();
          showToast(report.message);
          return report;
        },
        async syncIpoData() {
          const result = await refreshIpoFromOfficial(db.settings.fetch);
          if (result.ok && result.snapshot) {
            await repository.saveIpoSnapshot(result.snapshot);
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
