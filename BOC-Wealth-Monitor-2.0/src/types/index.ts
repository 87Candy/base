export type HoldingStatus = 'hold' | 'redeem';
export type RiskLevel = 'R1' | 'R2' | 'R3' | 'R4' | 'R5';
export type YieldMode = 'navChange' | 'annualized';

/** 公开产品信息（来自本地录入或公开数据源） */
export interface Product {
  id: string;
  name: string;
  channel: string;
  code: string;
  riskLevel: RiskLevel;
  statusHoldType: HoldingStatus;
  maturityDate: string | null;
  navLatest: number;
  navDate: string;
  tenThousandYield: number | null;
  yield7d: number | null;
  yield14d: number | null;
  holdAnnualized: number;
  sourceUrl?: string;
  sourceAdapter: string;
  extraTag?: string;
}

/** 用户个人持仓，仅保存在本机 */
export interface Holding {
  id: string;
  productId: string;
  shares: number;
  costAmount: number;
  buyNav: number;
  buyDate: string;
  currentValue: number;
  holdDays: number;
  holdAnnualized: number;
  /** 截图未识别到买入日期，导入时默认成了当天（需用户核对，核对前持仓年化不可靠） */
  buyDateEstimated?: boolean;
  status: HoldingStatus;
}

/** 净值历史，用于计算 7/14 日收益与走势图 */
export interface NavHistory {
  id: string;
  productId: string;
  date: string;
  nav: number;
  tenThousandYield: number | null;
}

export interface FetchConfig {
  userAgent: string;
  referer: string;
  timeoutMs: number;
  retries: number;
}

export interface CalcSettings {
  annualDays: number;
  yield7dMode: YieldMode;
  yield14dMode: YieldMode;
  autoCalcMissingYield: boolean;
}

export interface AppSettings {
  sources: Record<string, boolean>;
  fetch: FetchConfig;
  calc: CalcSettings;
  lastRefreshAt: string | null;
}

export interface SettingsPatch {
  sources?: Partial<Record<string, boolean>>;
  fetch?: Partial<FetchConfig>;
  calc?: Partial<CalcSettings>;
  lastRefreshAt?: string | null;
}

export interface AdapterResult<T> {
  ok: boolean;
  data: T;
  message?: string;
  fromCache?: boolean;
}

/** 统一公开数据源适配器接口：只访问公开页面/接口，不涉及账户与登录 */
export interface SourceAdapter {
  id: string;
  name: string;
  enabled: boolean;
  baseUrl: string;
  searchProducts(keyword: string): Promise<AdapterResult<Product[]>>;
  getProductDetail(code: string): Promise<AdapterResult<Product | null>>;
  getNavHistory(code: string): Promise<AdapterResult<NavHistory[]>>;
  getTenThousandYield(code: string): Promise<AdapterResult<number | null>>;
}

/** 产品系列/策略标签（由产品名称归类；「固收稳健」用于代销他行理财子产品） */
export type IpoStrategy = '打新策略' | '红利策略' | '优嘉封闭' | '高评级安盈' | '固收稳健' | '其他';

export type IpoOpenType = '最短持有期' | '封闭式' | '日开' | '其他';

/** 自营 = 中银理财（中行自有理财子）；代销 = 中国银行代销的其他理财子产品 */
export type IpoSaleType = '自营' | '代销';

/** 过往同类理财产品（数据来自各理财子官网公开披露的“成立以来年化”） */
export interface IpoComparable {
  code: string;
  name: string;
  /** 发行管理人：中银理财 / 浦银理财 / 交银理财 等 */
  manager: string;
  strategy: IpoStrategy;
  termText: string;
  /** 最短持有期/存续天数；日开产品为 0，无固定期限为 null */
  termDays: number | null;
  riskLevel: RiskLevel;
  establishDate: string;
  /** 业绩披露区间起止（官网“成立以来(xx-xx)”） */
  periodStart: string;
  periodEnd: string;
  /** 成立以来年化收益率（%） */
  annualized: number;
  /** 区间涨跌幅（%） */
  periodChange: number | null;
  benchmarkLow: number | null;
  benchmarkHigh: number | null;
  sourceUrl: string;
}

/** 新发/在募理财产品（中国银行可买：中银理财自营 + 中国银行代销） */
export interface IpoNewProduct {
  id: string;
  name: string;
  code: string;
  regCode: string | null;
  manager: string;
  channel: string;
  saleType: IpoSaleType;
  strategy: IpoStrategy;
  openType: IpoOpenType;
  riskLevel: RiskLevel | null;
  minBuy: string;
  subscribeStart: string;
  subscribeEnd: string;
  /** 成立日；公开页面未披露时为空字符串 */
  establishDate: string;
  maturityDate: string | null;
  termText: string;
  termDays: number | null;
  benchmarkText: string | null;
  sourceUrl: string;
  /** 可选过往同类产品代码（对应 IPO_COMPARABLE_LIBRARY）；为空时按策略/期限自动匹配 */
  comparableCodes: string[];
  /** 上架/首次披露日期（代销净值列表首现日） */
  listingDate: string | null;
  /** 最早可赎回日（最低持有期产品） */
  earliestRedeemDate: string | null;
  /** 募集期/成立日是否有官方明确披露；false 表示仅从代销净值列表发现上架 */
  datesConfirmed: boolean;
}

/** 打新数据源接入状态（用于页面展示来源与降级原因） */
export interface IpoSourceInfo {
  id: string;
  name: string;
  url: string;
  ok: boolean;
  count: number;
  message: string;
}

export interface IpoSnapshotMeta {
  sourceName: string;
  sourceUrl: string;
  regulatorUrl: string;
  capturedAt: string;
  isLive: boolean;
  note: string;
  sources?: IpoSourceInfo[];
}

export interface IpoSnapshot {
  meta: IpoSnapshotMeta;
  products: IpoNewProduct[];
  /** 实时刷新时从交银/浦银官网更新到的可比样本（按代码覆盖内置库） */
  comparables?: Record<string, IpoComparable>;
}

/** 云端每日从中国银行代销净值列表发现的新上架产品（public/data/ipo/live.json） */
export interface IpoLiveItem {
  code: string;
  /** 官网暂未披露名称时为空字符串 */
  name: string;
  manager: string;
  listingDate: string;
  nav?: number | null;
}

export interface IpoLiveData {
  updatedAt: string | null;
  items: IpoLiveItem[];
}

export interface LocalDatabaseState {
  products: Product[];
  holdings: Holding[];
  navHistory: NavHistory[];
  watchlist: string[];
  settings: AppSettings;
  /** 从官网刷新后的打新快照；为空时使用内置快照 */
  ipoSnapshot?: IpoSnapshot | null;
}

export type TabKey = 'holdings' | 'calendar' | 'ipo' | 'products' | 'mine';
