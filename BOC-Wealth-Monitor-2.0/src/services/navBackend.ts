import type { IpoLiveData, IpoLiveItem, LocalDatabaseState, NavHistory, Product } from '../types';
import type { LocalRepository } from '../lib/storage';
import { computeMetricsFromHistory } from '../lib/calc';

/**
 * 云端净值后端（由 GitHub Actions 每日定时抓取中国银行官网公开净值列表后生成的静态 JSON）：
 * - 数据为全部公开披露的代销理财产品最新净值（约 9500+ 只），不包含任何个人持仓信息；
 * - 按产品代码前两位分片，App 只拉取自己持仓/关注产品所在的分片；
 * - 跨域由 GitHub Pages 的 Access-Control-Allow-Origin: * 放行。
 */
export const NAV_BACKEND_BASE =
  ((import.meta as { env?: Record<string, string | undefined> }).env?.VITE_NAV_BACKEND_BASE ?? '')
    .replace(/\/+$/, '') || 'https://87candy.github.io/base/data/nav';

const META_KEY = 'net-value-watch:nav-backend';
const AUTO_INTERVAL_MS = 60 * 60 * 1000;
const RETRY_INTERVAL_MS = 15 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15000;
/** 前端构建版本：每次修正发布时更新，让已打开过的设备在下次打开时强制同步一次（不必等 1 小时间隔） */
const APP_VERSION = '2026-12-28.1';

interface BackendMeta {
  checkedAt?: number;
  lastAttemptOk?: boolean;
  okAt?: number;
  latestDate?: string | null;
  appVersion?: string;
}

function readMeta(): BackendMeta {
  try {
    const raw = window.localStorage.getItem(META_KEY);
    return raw ? (JSON.parse(raw) as BackendMeta) : {};
  } catch {
    return {};
  }
}

function writeMeta(meta: BackendMeta): void {
  try {
    window.localStorage.setItem(META_KEY, JSON.stringify(meta));
  } catch {
    // 隐私模式等无法写入时忽略
  }
}

/** 距上次检查超过间隔才自动同步（成功 1 小时、失败 15 分钟）；App 版本更新后首次打开强制同步一次 */
export function shouldAutoSyncNav(now = Date.now()): boolean {
  const meta = readMeta();
  if (!meta.checkedAt) return true;
  if (meta.appVersion !== APP_VERSION) return true;
  const interval = meta.lastAttemptOk ? AUTO_INTERVAL_MS : RETRY_INTERVAL_MS;
  return now - meta.checkedAt > interval;
}

export function readNavBackendMeta(): { latestDate: string | null; okAt: string | null } {
  const meta = readMeta();
  return {
    latestDate: meta.latestDate ?? null,
    okAt: meta.okAt ? new Date(meta.okAt).toISOString() : null,
  };
}

export interface BackendQuote {
  code: string;
  name: string;
  nav: number;
  navDate: string;
  accNav: number | null;
  /** 官方每万份收益（仅现金管理类产品有值） */
  wan: number | null;
  /** 官方日净值增长率（%） */
  dailyChange: number | null;
  /** 云端按历史净值算出的 7 日 / 14 日区间收益（%），历史不足时为 null */
  yield7d: number | null;
  yield14d: number | null;
}

export interface BackendSyncResult {
  ok: boolean;
  updated: number;
  latestDate: string | null;
  missing: string[];
  message: string;
}

/** 与抓取脚本 codePrefix 保持一致：取产品代码前两位大写字母数字 */
export function codePrefix(code: string): string {
  const norm = String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return (norm + '__').slice(0, 2);
}

function numOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** 数据源候选：优先云端 GitHub Pages 定时产物；失败时退回同源 data/nav（随构建打包的快照 / 本地预览） */
function backendBases(): string[] {
  const bases = [NAV_BACKEND_BASE];
  try {
    const local = new URL('data/nav/', document.baseURI).href.replace(/\/+$/, '');
    if (!bases.includes(local)) bases.push(local);
  } catch {
    // 非浏览器环境忽略
  }
  return bases;
}

async function fetchJson(url: string): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { cache: 'no-store', signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 云端每日发现的中行代销新上架产品（data/ipo/live.json，随净值抓取任务一起生成）：
 * 用于把「名称暂未披露 / 万份收益列为空」的新品（如招睿添金日开23号 120110D）并入打新页。
 */
export async function fetchIpoLive(): Promise<IpoLiveData> {
  const urls: string[] = [];
  const cloud = NAV_BACKEND_BASE.replace(/\/nav\/?$/, '/ipo/live.json');
  if (cloud !== NAV_BACKEND_BASE) urls.push(cloud);
  try {
    const local = new URL('data/ipo/live.json', document.baseURI).href;
    if (!urls.includes(local)) urls.push(local);
  } catch {
    // 非浏览器环境忽略
  }
  for (const url of urls) {
    try {
      const data = (await fetchJson(url)) as { updatedAt?: unknown; items?: unknown };
      const items: IpoLiveItem[] = [];
      if (Array.isArray(data?.items)) {
        for (const raw of data.items as Array<Record<string, unknown>>) {
          const code = typeof raw?.code === 'string' ? raw.code.trim() : '';
          const listingDate = typeof raw?.listingDate === 'string' ? raw.listingDate : '';
          if (!code || !/^\d{4}-\d{2}-\d{2}$/.test(listingDate)) continue;
          items.push({
            code,
            name: typeof raw.name === 'string' ? raw.name.trim() : '',
            manager: typeof raw.manager === 'string' ? raw.manager : '',
            listingDate,
            nav: numOrNull(raw.nav),
          });
        }
      }
      return { updatedAt: typeof data?.updatedAt === 'string' ? data.updatedAt : null, items };
    } catch {
      // 尝试下一个地址
    }
  }
  return { updatedAt: null, items: [] };
}

export interface OfficialProductInfo {
  code: string;
  name: string;
  nav: number | null;
  navDate: string | null;
  wan: number | null;
}

const officialLookupCache = new Map<string, OfficialProductInfo | null>();

/**
 * 按产品代码查云端/同源最新净值分片里的官方名称与最新净值：
 * 用于截图 OCR 后用官网名称纠正识别错的字（如「招睿金易」→「招睿金鼎」），并补全缺失的最新净值/日期。
 * 网络不可用或分片里没有该代码时返回 null，不影响导入流程。
 */
export async function lookupOfficialProduct(code: string): Promise<OfficialProductInfo | null> {
  const norm = String(code ?? '').trim().toUpperCase();
  if (!/^[A-Z0-9]{5,24}$/.test(norm)) return null;
  if (officialLookupCache.has(norm)) return officialLookupCache.get(norm) ?? null;
  const prefix = codePrefix(norm);
  for (const base of backendBases()) {
    try {
      const shard = (await fetchJson(`${base}/latest/${prefix}.json`)) as {
        items?: Record<string, unknown[]>;
      };
      const raw = shard?.items?.[norm];
      if (Array.isArray(raw)) {
        const [name, nav, date, , wan] = raw;
        const info: OfficialProductInfo = {
          code: norm,
          name: typeof name === 'string' ? name.trim() : '',
          nav: numOrNull(nav),
          navDate: typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null,
          wan: numOrNull(wan),
        };
        officialLookupCache.set(norm, info);
        return info;
      }
    } catch {
      // 尝试下一个地址
    }
  }
  return null;
}

export interface BackendHistoryPoint {
  date: string;
  nav: number;
  /** 官方每万份收益（仅现金管理类有值） */
  wan: number | null;
}

export interface BackendData {
  quotes: Map<string, BackendQuote>;
  history: Map<string, BackendHistoryPoint[]>;
}

/**
 * 按代码拉取对应分片的「最新净值」与「每日净值历史」；所有分片都失败时抛错。
 * 历史分片用于把云端累积的每日净值并入本机（即使多天没打开 App，也能补齐 7/14 日收益所需的历史点）。
 */
export async function fetchBackendData(codes: string[]): Promise<BackendData> {
  const unique = [...new Set(codes.map((c) => c.trim()).filter(Boolean))];
  const byPrefix = new Map<string, string[]>();
  for (const code of unique) {
    const prefix = codePrefix(code);
    const list = byPrefix.get(prefix);
    if (list) list.push(code);
    else byPrefix.set(prefix, [code]);
  }

  const quotes = new Map<string, BackendQuote>();
  const history = new Map<string, BackendHistoryPoint[]>();
  const bases = backendBases();
  let success = 0;
  let lastError: unknown = null;

  await Promise.all(
    [...byPrefix.entries()].map(async ([prefix, list]) => {
      type Shard = { items?: Record<string, unknown[]> };
      let latest: Shard | null = null;
      let hist: Shard | null = null;
      for (const base of bases) {
        if (!latest) {
          try {
            latest = (await fetchJson(`${base}/latest/${prefix}.json`)) as Shard;
          } catch (error) {
            lastError = error;
          }
        }
        if (!hist) {
          try {
            hist = (await fetchJson(`${base}/history/${prefix}.json`)) as Shard;
          } catch (error) {
            lastError = error;
          }
        }
        if (latest && hist) break;
      }
      if (!latest && !hist) return;
      success += 1;

      if (latest) {
        const items = latest.items ?? {};
        for (const code of list) {
          const raw = items[code] ?? items[code.toUpperCase()] ?? items[code.toLowerCase()];
          if (!Array.isArray(raw)) continue;
          const [name, nav, date, accNav, wan, chg, y7, y14] = raw;
          const navNum = numOrNull(nav);
          if (
            navNum === null ||
            !(navNum > 0) ||
            typeof date !== 'string' ||
            !/^\d{4}-\d{2}-\d{2}$/.test(date)
          ) {
            continue;
          }
          quotes.set(code, {
            code,
            name: typeof name === 'string' ? name : '',
            nav: navNum,
            navDate: date,
            accNav: numOrNull(accNav),
            wan: numOrNull(wan),
            dailyChange: numOrNull(chg),
            yield7d: numOrNull(y7),
            yield14d: numOrNull(y14),
          });
        }
      }

      if (hist) {
        const items = hist.items ?? {};
        for (const code of list) {
          const raw = items[code] ?? items[code.toUpperCase()] ?? items[code.toLowerCase()];
          if (!Array.isArray(raw)) continue;
          const points: BackendHistoryPoint[] = [];
          for (const p of raw) {
            if (!Array.isArray(p)) continue;
            const [date, nav, wan] = p;
            const navNum = numOrNull(nav);
            if (
              typeof date !== 'string' ||
              !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
              navNum === null ||
              !(navNum > 0)
            ) {
              continue;
            }
            points.push({ date, nav: navNum, wan: numOrNull(wan) });
          }
          if (points.length > 0) history.set(code, points);
        }
      }
    }),
  );

  if (success === 0) {
    throw lastError instanceof Error ? lastError : new Error('云端净值数据暂不可用');
  }
  return { quotes, history };
}

/**
 * 用云端公开净值刷新本机产品（只更新净值/日期/7 日/14 日/万收，不动持仓份额与本金）：
 * - 云端净值日期不早于本机时才覆盖（避免用旧数据倒退）；
 * - 把云端每日净值历史（history 分片）与最新净值点并入本机净值历史（同日以官网为准），
 *   这样即使几天没打开 App，也能补齐 7/14 日收益所需的历史点；
 * - 7/14 日收益优先用云端按累计历史算出的值，其次按合并后的本机历史计算，最后保留原值；
 * - 万份收益优先用官网明确值，其次按合并后的相邻净值估算，最后保留原值。
 */
export async function syncNavFromBackend(repo: LocalRepository): Promise<BackendSyncResult> {
  const state: LocalDatabaseState = await repo.load();
  const codes = state.products.map((p) => p.code).filter(Boolean);
  if (codes.length === 0) {
    return { ok: true, updated: 0, latestDate: null, missing: [], message: '暂无产品' };
  }

  let data: BackendData;
  try {
    data = await fetchBackendData(codes);
  } catch {
    writeMeta({ ...readMeta(), checkedAt: Date.now(), lastAttemptOk: false, appVersion: APP_VERSION });
    return {
      ok: false,
      updated: 0,
      latestDate: null,
      missing: codes,
      message: '云端净值暂不可用（网络受限或尚未发布），已继续使用本机数据',
    };
  }

  let updated = 0;
  let latestDate: string | null = null;
  const missing: string[] = [];

  for (const product of [...state.products]) {
    const quote = data.quotes.get(product.code);
    const remoteHistory = data.history.get(product.code) ?? [];
    if (!quote && remoteHistory.length === 0) {
      missing.push(product.code);
      continue;
    }
    if (quote) {
      if (quote.navDate > (latestDate ?? '')) latestDate = quote.navDate;
      // 云端净值日期早于本机（例如手动补录过更新的净值）时不倒退
      if (quote.navDate < product.navDate) continue;
    }

    const localHistory = state.navHistory.filter((n) => n.productId === product.id);
    // 以日期为键合并：先放本机已有的点，再用云端每日历史与最新报价覆盖同一日期（官网数据为准）
    const byDate = new Map<string, NavHistory>();
    for (const point of localHistory) byDate.set(point.date, point);
    const applyPoint = (date: string, nav: number, wan: number | null) => {
      const existing = byDate.get(date);
      byDate.set(date, {
        id: `nav-${product.id}-${date}`,
        productId: product.id,
        date,
        nav,
        tenThousandYield: wan ?? existing?.tenThousandYield ?? null,
      });
    };
    for (const point of remoteHistory) applyPoint(point.date, point.nav, point.wan);
    if (quote) {
      const existing = byDate.get(quote.navDate);
      applyPoint(quote.navDate, quote.nav, quote.wan ?? existing?.tenThousandYield ?? null);
    }
    const merged = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));

    const computed = computeMetricsFromHistory(merged, state.settings.calc);
    const nextYield7d = quote?.yield7d ?? computed.yield7d ?? product.yield7d;
    const nextYield14d = quote?.yield14d ?? computed.yield14d ?? product.yield14d;
    const nextWan = quote?.wan ?? computed.tenThousandYield ?? product.tenThousandYield;

    // 最新净值点记录最终采用的万份收益，供走势图与金币表口径一致
    const lastPoint = merged[merged.length - 1];
    if (lastPoint && nextWan !== null && lastPoint.tenThousandYield !== nextWan) {
      merged[merged.length - 1] = { ...lastPoint, tenThousandYield: nextWan };
    }

    const nextNavLatest = quote ? quote.nav : product.navLatest;
    const nextNavDate = quote ? quote.navDate : product.navDate;
    const navChanged = product.navLatest !== nextNavLatest || product.navDate !== nextNavDate;
    const metricsChanged =
      product.yield7d !== nextYield7d ||
      product.yield14d !== nextYield14d ||
      product.tenThousandYield !== nextWan;
    const localKey = localHistory
      .map((n) => `${n.date}:${n.nav}:${n.tenThousandYield ?? ''}`)
      .sort()
      .join('|');
    const mergedKey = merged
      .map((n) => `${n.date}:${n.nav}:${n.tenThousandYield ?? ''}`)
      .join('|');
    const historyChanged = localKey !== mergedKey;
    if (!navChanged && !metricsChanged && !historyChanged) continue;

    const next: Product = {
      ...product,
      navLatest: nextNavLatest,
      navDate: nextNavDate,
      yield7d: nextYield7d,
      yield14d: nextYield14d,
      tenThousandYield: nextWan,
    };
    await repo.upsertProduct(next);
    if (historyChanged) await repo.replaceNavHistory(product.id, merged);
    updated += 1;
  }

  writeMeta({
    ...readMeta(),
    checkedAt: Date.now(),
    lastAttemptOk: true,
    okAt: Date.now(),
    latestDate,
    appVersion: APP_VERSION,
  });

  if (updated > 0) {
    await repo.updateSettings({ lastRefreshAt: new Date().toISOString() });
  }

  const dateLabel = latestDate ? `（最新净值日 ${latestDate}）` : '';
  const message =
    updated > 0
      ? `已从云端抓取更新 ${updated} 只产品净值${dateLabel}，收益与年化已重算`
      : `云端净值已是最新${dateLabel}`;

  return { ok: true, updated, latestDate, missing, message };
}
