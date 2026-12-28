import type { AppSettings, Holding, NavHistory, Product } from '../types';
import { costFromAnnualized, calcHoldDays } from '../lib/calc';
import { addDays, todayISO } from '../lib/format';

interface SeedProduct {
  name: string;
  channel: string;
  code: string;
  riskLevel: Product['riskLevel'];
  statusHoldType: Product['statusHoldType'];
  maturityDate: string | null;
  currentValue: number;
  holdAnnualized: number;
  yield7d: number | null;
  yield14d: number | null;
  navLatest: number;
  navDate: string;
  tenThousandYield: number | null;
  holdDays: number;
  sourceUrl?: string;
}

/** 严格按需求示例录入的 8 条公开产品与示例持仓 */
const SEED_PRODUCTS: SeedProduct[] = [
  {
    name: '中银理财-稳富纯债日开14号',
    channel: '中行',
    code: 'WFCZRK14A',
    riskLevel: 'R2',
    statusHoldType: 'hold',
    maturityDate: '2026-11-27',
    currentValue: 100182.8,
    holdAnnualized: 2.5,
    yield7d: 4.1,
    yield14d: 2.24,
    navLatest: 1.001828,
    navDate: '2026-12-22',
    tenThousandYield: 6.06,
    holdDays: 45,
    sourceUrl: 'https://www.bocwm.cn/webApi/cms/product/queryStaticProducts',
  },
  {
    name: '中银理财-稳富纯债日开7号',
    channel: '中行',
    code: 'WFCZRK07A',
    riskLevel: 'R2',
    statusHoldType: 'redeem',
    maturityDate: null,
    currentValue: 100388.43,
    holdAnnualized: 5.38,
    yield7d: 1.17,
    yield14d: 1.17,
    navLatest: 1.004315,
    navDate: '2026-12-22',
    tenThousandYield: 0.32,
    holdDays: 30,
  },
  {
    name: '中银理财-稳富固收增强打新策略14天持有',
    channel: '中行',
    code: 'CYQWFZQDXCL14D2A',
    riskLevel: 'R2',
    statusHoldType: 'hold',
    maturityDate: '2027-01-08',
    currentValue: 240233.5,
    holdAnnualized: 3.13,
    yield7d: 1.2,
    yield14d: 4.94,
    navLatest: 1.002674,
    navDate: '2026-12-22',
    tenThousandYield: 2.85,
    holdDays: 18,
  },
  {
    name: '中银理财-稳富信用精选90天持有期10号',
    channel: '中行',
    code: 'CYQWFXYJX90D10A',
    riskLevel: 'R2',
    statusHoldType: 'hold',
    maturityDate: '2027-02-20',
    currentValue: 220647.55,
    holdAnnualized: 5.81,
    yield7d: 2.2,
    yield14d: 5.14,
    navLatest: 1.003144,
    navDate: '2026-12-21',
    tenThousandYield: 0.67,
    holdDays: 90,
  },
  {
    name: '中银理财-稳富鑫远固收增强60天持有期2',
    channel: '中行',
    code: 'CYQWFXY60D01A',
    riskLevel: 'R2',
    statusHoldType: 'hold',
    maturityDate: '2027-01-25',
    currentValue: 100272.83,
    holdAnnualized: 5.37,
    yield7d: -0.07,
    yield14d: 4.24,
    navLatest: 1.009961,
    navDate: '2026-12-21',
    tenThousandYield: 0.55,
    holdDays: 60,
  },
  {
    name: '中银理财-稳富纯债30天持有期3号',
    channel: '中行',
    code: 'CYQWFCZ30D03A',
    riskLevel: 'R2',
    statusHoldType: 'hold',
    maturityDate: '2027-01-12',
    currentValue: 100802.6,
    holdAnnualized: 3.26,
    yield7d: 0.54,
    yield14d: 0.93,
    navLatest: 1.008026,
    navDate: '2026-12-22',
    tenThousandYield: 0.42,
    holdDays: 30,
  },
  {
    name: '招银理财招睿金鼎180天持有期8号固定',
    channel: '中行',
    code: '668318D',
    riskLevel: 'R2',
    statusHoldType: 'hold',
    maturityDate: '2027-03-15',
    currentValue: 100010.0,
    holdAnnualized: 0.61,
    yield7d: 0.52,
    yield14d: 0.26,
    navLatest: 1.0001,
    navDate: '2026-12-21',
    tenThousandYield: 0.0,
    holdDays: 120,
  },
  {
    name: '交银理财稳享灵动慧利日日开36号',
    channel: '中信',
    code: '5811226580',
    riskLevel: 'R2',
    statusHoldType: 'redeem',
    maturityDate: null,
    currentValue: 100009.87,
    holdAnnualized: 0.6,
    yield7d: 0.51,
    yield14d: 3.09,
    navLatest: 1.0131,
    navDate: '2026-12-22',
    tenThousandYield: null,
    holdDays: 21,
  },
];

function seedOf(code: string): number {
  return [...code].reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
}

/**
 * 生成与 7 日、14 日收益率自洽的确定性净值历史（用于走势图和本地计算验证）
 */
export function buildNavHistory(product: Product, days = 60): NavHistory[] {
  const seed = seedOf(product.code);
  const nav14 = product.yield14d !== null
    ? product.navLatest / (1 + product.yield14d / 100)
    : product.navLatest * 0.999;
  const nav7 = product.yield7d !== null
    ? product.navLatest / (1 + product.yield7d / 100)
    : product.navLatest * 0.9995;
  const nav0 = product.navLatest;

  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const noise = (i: number) =>
    Math.sin(i * 1.7 + seed) * 0.00018 + Math.cos(i * 0.9 + seed * 0.3) * 0.00012;

  const result: NavHistory[] = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const date = addDays(product.navDate, -offset);
    const i = days - 1 - offset;
    let nav: number;
    if (offset >= 14) {
      const t = (days - 1 - offset) / (days - 1 - 14);
      nav = lerp(nav14 * 0.9985, nav14, t) + noise(i) * 0.6;
    } else if (offset >= 7) {
      const t = (14 - offset) / 7;
      nav = lerp(nav14, nav7, t) + noise(i) * Math.sin(Math.PI * t);
    } else {
      const t = (7 - offset) / 7;
      nav = lerp(nav7, nav0, t) + noise(i) * Math.sin(Math.PI * t);
    }
    if (offset === 14) nav = nav14;
    if (offset === 7) nav = nav7;
    if (offset === 0) nav = nav0;
    nav = Number(nav.toFixed(6));
    const prev = result[result.length - 1];
    const tenThousandYield =
      prev !== undefined
        ? product.tenThousandYield !== null
          ? Number(
              (
                product.tenThousandYield * 0.7 +
                ((nav - prev.nav) / prev.nav) * 10000 * 0.3
              ).toFixed(4),
            )
          : Number((((nav - prev.nav) / prev.nav) * 10000).toFixed(4))
        : null;
    result.push({
      id: `nav-${product.code}-${date}`,
      productId: product.id,
      date,
      nav,
      tenThousandYield,
    });
  }
  return result;
}

export const MOCK_PRODUCTS: Product[] = SEED_PRODUCTS.map((s) => ({
  id: s.code,
  name: s.name,
  channel: s.channel,
  code: s.code,
  riskLevel: s.riskLevel,
  statusHoldType: s.statusHoldType,
  maturityDate: s.maturityDate,
  navLatest: s.navLatest,
  navDate: s.navDate,
  tenThousandYield: s.tenThousandYield,
  yield7d: s.yield7d,
  yield14d: s.yield14d,
  holdAnnualized: s.holdAnnualized,
  sourceUrl: s.sourceUrl,
  sourceAdapter: 'mock',
  extraTag: '无',
}));

export const MOCK_HOLDINGS: Holding[] = SEED_PRODUCTS.map((s) => {
  const shares = s.currentValue / s.navLatest;
  const costAmount = costFromAnnualized(s.currentValue, s.holdAnnualized, s.holdDays);
  const buyDate = addDays(todayISO(), -s.holdDays);
  return {
    id: `h-${s.code}`,
    productId: s.code,
    shares: Number(shares.toFixed(4)),
    costAmount: Number(costAmount.toFixed(2)),
    buyNav: Number((costAmount / shares).toFixed(6)),
    buyDate,
    currentValue: s.currentValue,
    holdDays: calcHoldDays(buyDate, todayISO()),
    holdAnnualized: s.holdAnnualized,
    status: s.statusHoldType,
  };
});

export const MOCK_NAV_HISTORY: NavHistory[] = MOCK_PRODUCTS.flatMap((p) => buildNavHistory(p));

/** 示例持仓的 id 集合（真实持仓 id 形如 h-代码-时间戳，不会撞上） */
export const MOCK_HOLDING_IDS: ReadonlySet<string> = new Set(MOCK_HOLDINGS.map((h) => h.id));

/** 是否为初始示例持仓 */
export function isSampleHolding(holding: { id: string }): boolean {
  return MOCK_HOLDING_IDS.has(holding.id);
}

/** 是否含有用户自己录入的真实持仓（示例持仓 / 空数据都不算） */
export function hasRealHoldings(state: { holdings: { id: string }[] }): boolean {
  return state.holdings.some((h) => !MOCK_HOLDING_IDS.has(h.id));
}

export const DEFAULT_SETTINGS: AppSettings = {
  sources: {
    mock: true,
    bocwm: false,
    cmbwm: false,
    bocomwm: false,
    chinawm: false,
  },
  fetch: {
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Mobile Safari/537.36',
    referer: 'https://www.bocwm.cn/',
    timeoutMs: 8000,
    retries: 1,
  },
  calc: {
    annualDays: 365,
    yield7dMode: 'navChange',
    yield14dMode: 'navChange',
    autoCalcMissingYield: true,
  },
  lastRefreshAt: null,
};
