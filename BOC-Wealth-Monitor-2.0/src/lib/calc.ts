import type { CalcSettings, NavHistory, YieldMode } from '../types';
import { daysBetween } from './format';

/** 持仓市值 = 份额 × 最新净值 */
export function calcMarketValue(shares: number, navLatest: number): number {
  return shares * navLatest;
}

/** 若只录入金额，则按买入净值折算份额 */
export function sharesFromAmount(amount: number, buyNav: number): number {
  return buyNav > 0 ? amount / buyNav : 0;
}

/** 持仓年化 = (当前市值 - 投入本金) / 投入本金 / 持有天数 × 365 × 100% */
export function calcHoldAnnualized(
  currentValue: number,
  costAmount: number,
  holdDays: number,
  annualDays = 365,
): number {
  if (costAmount <= 0 || holdDays <= 0) return 0;
  return ((currentValue - costAmount) / costAmount / holdDays) * annualDays * 100;
}

/** 由目标年化反推本金（用于生成与展示年化自洽的 mock 持仓） */
export function costFromAnnualized(
  currentValue: number,
  annualized: number,
  holdDays: number,
  annualDays = 365,
): number {
  if (holdDays <= 0) return currentValue;
  return currentValue / (1 + (annualized / 100) * (holdDays / annualDays));
}

export function calcHoldDays(buyDate: string, refDate: string): number {
  return Math.max(1, daysBetween(buyDate, refDate));
}

/**
 * 年化折算天数：收益是截至「最新净值日」累积出来的，所以用 买入日→净值日 的天数折算，
 * 而不是 买入日→今天（否则周末/净值滞后几天时，同样的收益会被多除几天，年化偏低）。
 * 净值日缺失、早于买入日或晚于今天时退回按今天计算。
 */
export function calcAnnualizeDays(
  buyDate: string,
  navDate: string | null | undefined,
  today: string,
): number {
  const nav = typeof navDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(navDate) ? navDate : '';
  const ref = nav && nav >= buyDate && nav <= today ? nav : today;
  return Math.max(1, daysBetween(buyDate, ref));
}

/**
 * 由最近 N 日净值变化计算区间收益率
 * mode = navChange：区间绝对涨幅(%)；mode = annualized：折算年化(%)
 */
export function calcPeriodYield(
  history: NavHistory[],
  days: number,
  mode: YieldMode = 'navChange',
  annualDays = 365,
): number | null {
  if (history.length < 2) return null;
  const sorted = [...history].sort((a, b) => a.date.localeCompare(b.date));
  const last = sorted[sorted.length - 1];
  const targetDate = addDaysFromISO(last.date, -days);
  // 必须真的有 N 天前的净值点，否则说明历史不足，不能用短区间冒充 7/14 日收益
  let base: NavHistory | null = null;
  for (const item of sorted) {
    if (item.date <= targetDate) base = item;
    else break;
  }
  if (!base || base.nav <= 0 || base.id === last.id) return null;
  const change = ((last.nav - base.nav) / base.nav) * 100;
  return mode === 'annualized' ? (change / days) * annualDays : change;
}

function addDaysFromISO(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

function roundTo(value: number, digits: number): number {
  const p = 10 ** digits;
  return Math.round(value * p) / p;
}

export interface ProductMetrics {
  yield7d: number | null;
  yield14d: number | null;
  tenThousandYield: number | null;
}

/** 由最后两个净值点估算万份收益（元 / 万份）：(今净值 - 昨净值) / 昨净值 × 10000 */
export function estimateTenThousandYield(history: NavHistory[]): number | null {
  if (history.length < 2) return null;
  const sorted = [...history].sort((a, b) => a.date.localeCompare(b.date));
  const last = sorted[sorted.length - 1];
  const prev = sorted[sorted.length - 2];
  if (!(prev.nav > 0)) return null;
  return roundTo(((last.nav - prev.nav) / prev.nav) * 10000, 4);
}

/** 由净值历史计算 7/14 日收益与万收（历史不足或关闭自动计算时返回 null） */
export function computeMetricsFromHistory(history: NavHistory[], settings: CalcSettings): ProductMetrics {
  if (!settings.autoCalcMissingYield) {
    return { yield7d: null, yield14d: null, tenThousandYield: null };
  }
  const y7 = calcPeriodYield(history, 7, settings.yield7dMode, settings.annualDays);
  const y14 = calcPeriodYield(history, 14, settings.yield14dMode, settings.annualDays);
  return {
    yield7d: y7 === null ? null : roundTo(y7, 2),
    yield14d: y14 === null ? null : roundTo(y14, 2),
    tenThousandYield: estimateTenThousandYield(history),
  };
}

/**
 * 解析产品指标（7/14 日收益、万收）：
 * - force=false（加载/保存时）：已有值优先，缺失项由净值历史补齐；
 * - force=true（刷新/手动更新净值时）：7/14 日收益优先按最新历史重算；
 * - 万份收益始终优先使用公开/手动录入值，缺失时由相邻净值变化估算。
 */
export function resolveProductMetrics(
  product: { yield7d: number | null; yield14d: number | null; tenThousandYield: number | null },
  history: NavHistory[],
  settings: CalcSettings,
  force = false,
): ProductMetrics {
  const computed = computeMetricsFromHistory(history, settings);
  return {
    yield7d: force ? computed.yield7d ?? product.yield7d : product.yield7d ?? computed.yield7d,
    yield14d: force ? computed.yield14d ?? product.yield14d : product.yield14d ?? computed.yield14d,
    tenThousandYield: product.tenThousandYield ?? computed.tenThousandYield,
  };
}

/** 涨红跌绿，0 或空值使用中性色 */
export function trendClass(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value) || value === 0) return 'text-ink';
  return value > 0 ? 'text-up' : 'text-down';
}
