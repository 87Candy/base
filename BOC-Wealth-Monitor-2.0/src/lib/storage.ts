import type {
  SettingsPatch,
  Holding,
  IpoSnapshot,
  LocalDatabaseState,
  NavHistory,
  Product,
} from '../types';
import { DEFAULT_SETTINGS, MOCK_HOLDINGS, MOCK_NAV_HISTORY, MOCK_PRODUCTS } from '../data/mock';

const DB_KEY = 'net-value-watch:v1';

/** 本地存储抽象：IndexedDB 主存 + localStorage 降级，绝不上传云端 */
export interface KVStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

class LocalStorageKV implements KVStore {
  async get(key: string): Promise<string | null> {
    return window.localStorage.getItem(key);
  }
  async set(key: string, value: string): Promise<void> {
    window.localStorage.setItem(key, value);
  }
  async remove(key: string): Promise<void> {
    window.localStorage.removeItem(key);
  }
}

class IndexedDBKV implements KVStore {
  private dbPromise: Promise<IDBDatabase> | null = null;

  private open(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('IndexedDB 打开超时')), 2000);
      const req = indexedDB.open('net-value-watch', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      };
      req.onsuccess = () => {
        clearTimeout(timer);
        resolve(req.result);
      };
      req.onerror = () => {
        clearTimeout(timer);
        reject(req.error);
      };
      req.onblocked = () => {
        clearTimeout(timer);
        reject(new Error('IndexedDB 被阻塞'));
      };
    });
    return this.dbPromise;
  }

  private async withTimeout<T>(op: Promise<T>, ms = 2000): Promise<T> {
    return Promise.race([
      op,
      new Promise<T>((_, reject) => setTimeout(() => reject(new Error('IndexedDB 超时')), ms)),
    ]);
  }

  async get(key: string): Promise<string | null> {
    const db = await this.open();
    return this.withTimeout(
      new Promise((resolve, reject) => {
        const tx = db.transaction('kv', 'readonly');
        const req = tx.objectStore('kv').get(key);
        req.onsuccess = () => resolve((req.result as string) ?? null);
        req.onerror = () => reject(req.error);
      }),
    );
  }

  async set(key: string, value: string): Promise<void> {
    const db = await this.open();
    return this.withTimeout(
      new Promise((resolve, reject) => {
        const tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      }),
    );
  }

  async remove(key: string): Promise<void> {
    const db = await this.open();
    return this.withTimeout(
      new Promise((resolve, reject) => {
        const tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      }),
    );
  }
}

async function createDefaultKV(): Promise<{ kv: KVStore; mode: 'IndexedDB' | 'localStorage' }> {
  try {
    if (typeof indexedDB !== 'undefined') {
      const idb = new IndexedDBKV();
      await idb.set('__probe__', '1');
      await idb.remove('__probe__');
      return { kv: idb, mode: 'IndexedDB' };
    }
  } catch {
    // 隐私模式或浏览器禁用 IndexedDB 时降级
  }
  return { kv: new LocalStorageKV(), mode: 'localStorage' };
}

export function seedState(): LocalDatabaseState {
  return {
    products: structuredClone(MOCK_PRODUCTS),
    holdings: structuredClone(MOCK_HOLDINGS),
    navHistory: structuredClone(MOCK_NAV_HISTORY),
    watchlist: [],
    settings: structuredClone(DEFAULT_SETTINGS),
    ipoSnapshot: null,
  };
}

export class LocalRepository {
  private cache: LocalDatabaseState | null = null;
  private kvInstance: KVStore | null = null;
  private initPromise: Promise<KVStore> | null = null;
  storageMode: 'IndexedDB' | 'localStorage' | '未初始化' = '未初始化';

  constructor(kv?: KVStore) {
    if (kv) {
      this.kvInstance = kv;
      this.storageMode = 'IndexedDB';
    }
  }

  private async store(): Promise<KVStore> {
    if (this.kvInstance) return this.kvInstance;
    if (!this.initPromise) {
      this.initPromise = createDefaultKV().then(({ kv, mode }) => {
        this.kvInstance = kv;
        this.storageMode = mode;
        return kv;
      });
    }
    return this.initPromise;
  }

  async load(): Promise<LocalDatabaseState> {
    if (this.cache) return this.cache;
    const kv = await this.store();
    let raw = await kv.get(DB_KEY);
    // 从第一阶段 localStorage 平滑迁移已有持仓数据
    if (!raw && kv instanceof IndexedDBKV) {
      const legacy = window.localStorage.getItem(DB_KEY);
      if (legacy) {
        await kv.set(DB_KEY, legacy);
        raw = legacy;
      }
    }
    if (!raw) {
      this.cache = seedState();
      await this.persist();
      return this.cache;
    }
    try {
      const parsed = JSON.parse(raw) as Partial<LocalDatabaseState>;
      this.cache = {
        products: parsed.products ?? MOCK_PRODUCTS,
        holdings: parsed.holdings ?? MOCK_HOLDINGS,
        navHistory: parsed.navHistory ?? MOCK_NAV_HISTORY,
        watchlist: parsed.watchlist ?? [],
        ipoSnapshot: parsed.ipoSnapshot ?? null,
        settings: {
          ...structuredClone(DEFAULT_SETTINGS),
          ...(parsed.settings ?? {}),
          sources: { ...DEFAULT_SETTINGS.sources, ...(parsed.settings?.sources ?? {}) },
          fetch: { ...DEFAULT_SETTINGS.fetch, ...(parsed.settings?.fetch ?? {}) },
          calc: { ...DEFAULT_SETTINGS.calc, ...(parsed.settings?.calc ?? {}) },
        },
      };
    } catch {
      this.cache = seedState();
      await this.persist();
    }
    return this.cache;
  }

  private async persist(): Promise<void> {
    if (this.cache) await (await this.store()).set(DB_KEY, JSON.stringify(this.cache));
  }

  async saveState(state: LocalDatabaseState): Promise<void> {
    this.cache = state;
    await this.persist();
  }

  async upsertProduct(product: Product): Promise<void> {
    const s = await this.load();
    const idx = s.products.findIndex((p) => p.id === product.id);
    if (idx >= 0) s.products[idx] = product;
    else s.products.push(product);
    await this.persist();
  }

  async deleteProduct(id: string): Promise<void> {
    const s = await this.load();
    s.products = s.products.filter((p) => p.id !== id);
    s.navHistory = s.navHistory.filter((n) => n.productId !== id);
    await this.persist();
  }

  async addHolding(holding: Holding): Promise<void> {
    const s = await this.load();
    s.holdings.push(holding);
    await this.persist();
  }

  async updateHolding(holding: Holding): Promise<void> {
    const s = await this.load();
    const idx = s.holdings.findIndex((h) => h.id === holding.id);
    if (idx >= 0) s.holdings[idx] = holding;
    await this.persist();
  }

  async deleteHolding(id: string): Promise<void> {
    const s = await this.load();
    s.holdings = s.holdings.filter((h) => h.id !== id);
    await this.persist();
  }

  async replaceNavHistory(productId: string, items: NavHistory[]): Promise<void> {
    const s = await this.load();
    s.navHistory = s.navHistory.filter((n) => n.productId !== productId).concat(items);
    await this.persist();
  }

  /** 保存从官网刷新得到的打新快照（仅本机） */
  async saveIpoSnapshot(snapshot: IpoSnapshot | null): Promise<void> {
    const s = await this.load();
    s.ipoSnapshot = snapshot;
    await this.persist();
  }

  async toggleWatchlist(productId: string): Promise<void> {
    const s = await this.load();
    s.watchlist = s.watchlist.includes(productId)
      ? s.watchlist.filter((id) => id !== productId)
      : [...s.watchlist, productId];
    await this.persist();
  }

  async updateSettings(patch: SettingsPatch): Promise<void> {
    const s = await this.load();
    const sources: Record<string, boolean> = { ...s.settings.sources };
    for (const [key, value] of Object.entries(patch.sources ?? {})) {
      if (value !== undefined) sources[key] = value;
    }
    s.settings = {
      ...s.settings,
      ...patch,
      sources,
      fetch: { ...s.settings.fetch, ...(patch.fetch ?? {}) },
      calc: { ...s.settings.calc, ...(patch.calc ?? {}) },
    };
    await this.persist();
  }

  async exportJSON(): Promise<string> {
    return JSON.stringify(await this.load(), null, 2);
  }

  async exportCSV(): Promise<string> {
    const s = await this.load();
    const headers = [
      '产品代码', '产品名称', '渠道', '风险等级', '状态', '到期日',
      '持仓市值', '份额', '投入本金', '买入净值', '买入日期',
      '持仓年化(%)', '7日(%)', '14日(%)', '最新净值', '净值日期', '万份收益',
    ];
    const rows = s.holdings.map((h) => {
      const p = s.products.find((x) => x.id === h.productId);
      return [
        p?.code ?? '', p?.name ?? '', p?.channel ?? '', p?.riskLevel ?? '',
        h.status === 'hold' ? '持' : '赎', p?.maturityDate ?? '',
        h.currentValue.toFixed(2), h.shares.toFixed(4), h.costAmount.toFixed(2),
        h.buyNav.toFixed(6), h.buyDate, h.holdAnnualized.toFixed(2),
        p?.yield7d?.toFixed(2) ?? '', p?.yield14d?.toFixed(2) ?? '',
        p?.navLatest.toFixed(6) ?? '', p?.navDate ?? '',
        p?.tenThousandYield?.toFixed(4) ?? '',
      ].map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',');
    });
    return '\uFEFF' + [headers.join(','), ...rows].join('\n');
  }

  async importJSON(json: string): Promise<void> {
    const parsed = JSON.parse(json) as LocalDatabaseState;
    if (!Array.isArray(parsed.products) || !Array.isArray(parsed.holdings)) {
      throw new Error('备份文件格式不正确');
    }
    await this.saveState({
      products: parsed.products,
      holdings: parsed.holdings,
      navHistory: parsed.navHistory ?? [],
      watchlist: parsed.watchlist ?? [],
      ipoSnapshot: parsed.ipoSnapshot ?? null,
      settings: {
        ...structuredClone(DEFAULT_SETTINGS),
        ...(parsed.settings ?? {}),
        sources: { ...DEFAULT_SETTINGS.sources, ...(parsed.settings?.sources ?? {}) },
        fetch: { ...DEFAULT_SETTINGS.fetch, ...(parsed.settings?.fetch ?? {}) },
        calc: { ...DEFAULT_SETTINGS.calc, ...(parsed.settings?.calc ?? {}) },
      },
    });
  }

  async clearAll(): Promise<void> {
    await (await this.store()).remove(DB_KEY);
    this.cache = null;
    await this.load();
  }
}

export const repository = new LocalRepository();
