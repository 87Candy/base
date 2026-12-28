import { Capacitor } from '@capacitor/core';
import type {
  FetchConfig,
  IpoComparable,
  IpoNewProduct,
  IpoOpenType,
  IpoSnapshot,
  IpoSourceInfo,
  IpoStrategy,
  RiskLevel,
} from '../types';
import { requestPublic } from '../adapters/http';
import { IPO_COMPARABLE_LIBRARY, IPO_SNAPSHOT, openTypeFromName } from '../data/ipoSnapshot';
import {
  daysBetween,
  addDays,
  todayISO,
} from '../lib/format';
import { KNOWN_IPO_NAMES, detectManager, detectStrategy, matchComparables, parseTermFromName } from '../lib/ipo';

/**
 * 打新页多源公开信息实时抓取（均只读取各机构官网/中国银行官网的公开页面与公开接口，
 * 不登录、不携带账户凭据、不绕过验证码/访问验证）：
 *
 * 1) 中银理财官网（自营新品）：queryStaticProducts + 产品详情页
 * 2) 中国银行官网「代销理财产品净值」列表：单位净值/累计 1.0000、万份 0.0000 且收益列为空
 *    = 新上架产品（覆盖光大/浦银/交银/广银/兴银/汇华/工银/华夏等中国银行可买的代销新品）
 * 3) 交银理财官网：产品详情 + 过往业绩（刷新可比样本「成立以来年化」）
 * 4) 浦银理财官网：过往业绩（刷新可比样本「成立以来年化」）
 * 5) 光大理财官网有瑞数访问验证，不绕过；其新品从中行代销净值列表发现
 *
 * - Capacitor 原生壳：直连各官网域名（CapacitorHttp 不受浏览器跨域限制）
 * - 开发模式：走 Vite 代理（/bocwm-api、/boc-nav-api、/bocomm-api、/spdb-api）
 * - 静态 PWA：线上无代理，浏览器直连会被跨域拦截，自动回退内置快照
 */

const BOCWM_ORIGIN = 'https://www.bocwm.cn';
const BOC_NAV_ORIGIN = 'https://www.bankofchina.com';
const BOC_NAV_PATH = '/sourcedb/srfd6_2024/';
const BOCOM_ORIGIN = 'https://www.bocommwm.com';
const SPDB_ORIGIN = 'https://www.spdb-wm.com';

const BOC_NAV_LIST_URL = `${BOC_NAV_ORIGIN}${BOC_NAV_PATH}`;
const BOCWM_LIST_URL = `${BOCWM_ORIGIN}/html/2/151/184/index.html`;

const native = () => Capacitor.isNativePlatform();
const bocwmBase = () => (native() ? BOCWM_ORIGIN : '/bocwm-api');
const bocNavBase = () => (native() ? BOC_NAV_ORIGIN : '/boc-nav-api');
const bocomBase = () => (native() ? BOCOM_ORIGIN : '/bocomm-api');
const spdbBase = () => (native() ? SPDB_ORIGIN : '/spdb-api');

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&emsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"');
}

function stripHtml(html: string): string {
  return decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<[^>]+>/g, '\n'),
  )
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n\s*\n+/g, '\n');
}

const pick = (text: string, re: RegExp): string | null => {
  const m = text.match(re);
  return m ? m[1].trim().split('\n')[0].trim() : null;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

/** `YYYYMMDD` → `YYYY-MM-DD`；非法值返回 null */
function compactDate(v: unknown): string | null {
  const s = String(v ?? '').trim();
  const m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (!m) return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

function tryJson<T = unknown>(text: string): T | null {
  try {
    return JSON.parse(text) as T;
  } catch {
    // 部分官网接口返回 JSONP / 前后带空白
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(text.slice(start, end + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

export interface ParsedOfficialDetail {
  subscribeStart: string;
  subscribeEnd: string;
  establishDate: string;
  maturityDate: string | null;
  termText: string;
  riskLevel: RiskLevel;
  minBuy: string;
  regCode: string | null;
  benchmarkText: string | null;
}

/** 解析中银理财官网产品详情页中的发行要素（与页面可见文字一一对应） */
export function parseOfficialDetailHtml(html: string): ParsedOfficialDetail | null {
  const text = stripHtml(html);
  const subscribe = pick(text, /认购期:\s*\n?\s*(\d{4}-\d{2}-\d{2}\s*[~～-]\s*\d{4}-\d{2}-\d{2})/);
  if (!subscribe) return null;
  const dates = subscribe.match(/\d{4}-\d{2}-\d{2}/g);
  if (!dates || dates.length < 2) return null;

  const establish = pick(text, /成立日:\s*\n?\s*(\d{4}-\d{2}-\d{2})/);
  if (!establish) return null;

  let termText = pick(text, /产品存续期限:\s*\n?\s*([^\n]+)/) ?? '';
  if (!termText || termText === '-' || termText.startsWith('{{')) {
    const hold = pick(text, /最短持有期:\s*\n?\s*([^\n]+)/);
    termText = hold && hold !== '-' && hold !== '最短持有期:' ? hold : '无固定期限';
  }
  termText = termText.replace(/（[^）]*）/g, '').trim();

  const riskRaw = pick(text, /风险等级:\s*\n?\s*(R[1-5])/) ?? 'R2';
  const minBuyRaw = pick(text, /起购金额:\s*\n?\s*([^\n]+)/) ?? '';
  const minBuyNum = Number.parseFloat(minBuyRaw.replace(/[^\d.]/g, ''));
  const minBuy = Number.isFinite(minBuyNum)
    ? `${Number.isInteger(minBuyNum) ? minBuyNum : minBuyNum.toFixed(2)}元起购`
    : minBuyRaw || '以官网为准';

  let benchmark: string | null = pick(text, /业绩比较基准:\s*\n?\s*([^\n]+)/);
  if (benchmark) {
    if (benchmark.startsWith('（') || benchmark.startsWith('-') || benchmark.includes('不设业绩比较基准')) {
      benchmark = null;
    } else {
      benchmark = benchmark.split('（')[0].trim() || null;
    }
  }

  const maturityRaw = pick(text, /到期日:\s*\n?\s*(\d{4}-\d{2}-\d{2})/);
  const maturityDate = maturityRaw && maturityRaw !== '2099-12-31' ? maturityRaw : null;

  return {
    subscribeStart: dates[0],
    subscribeEnd: dates[1],
    establishDate: establish,
    maturityDate,
    termText,
    riskLevel: riskRaw as RiskLevel,
    minBuy,
    regCode: pick(text, /产品登记编码:\s*([A-Z0-9]+)/),
    benchmarkText: benchmark,
  };
}

export function termDaysOf(termText: string, openType: IpoOpenType): number {
  if (openType === '日开' || /无固定期限/.test(termText)) return 0;
  const m = termText.match(/(\d+)\s*天/);
  if (m) return Number(m[1]);
  const y = termText.match(/(\d+)\s*年/);
  if (y) return Number(y[1]) * 365;
  return 0;
}

/** 中银理财自营产品策略归类（与内置快照一致：非打新/红利/高评级/优嘉的稳富系列→固收增强「其他」） */
function detectSelfStrategy(name: string): IpoStrategy {
  if (name.includes('打新')) return '打新策略';
  if (name.includes('红利')) return '红利策略';
  if (name.includes('高评级安盈') || name.includes('安盈日开')) return '高评级安盈';
  if (name.includes('优嘉')) return '优嘉封闭';
  return '其他';
}

interface ListRow {
  productCode?: string;
  productName?: string;
  productDetailUrl?: string;
  releaseDate?: string | null;
}

export interface IpoRefreshResult {
  ok: boolean;
  snapshot?: IpoSnapshot;
  message: string;
}

const EXCLUDE = /对公|机构专属|美元|外币|欧元|日元|港币|英镑|澳元|加元|机构|私行|尊享|社保|养老金/;
/** 现金管理/天天类产品不算「打新理财」，发现上架时跳过 */
const CASH_LIKE = /惠享天天|乐享天天|怡享天天|安享天添|优享天添|现金管理|现金宝|天天利|天天成长|日日金|添利宝/;

interface SelfFetchResult {
  ok: boolean;
  products: IpoNewProduct[];
  message: string;
}

/** 1) 中银理财官网：在售产品列表 → 逐只读取详情页 → 仍在募集窗口的新品 */
async function fetchBocwmSelf(config: FetchConfig): Promise<SelfFetchResult> {
  const base = bocwmBase();
  const today = todayISO();
  const listRes = await requestPublic(`${base}/webApi/cms/product/queryStaticProducts`, {
    method: 'POST',
    body: {
      style: '',
      timeLimit: '',
      riskLevel: '',
      currency: '',
      productTypeName: '',
      productClass: [3, 4],
      investorRange: '',
      productKeyword: '',
      pageNo: 1,
      pageSize: 60,
    },
    config,
    extraHeaders: { 'X-CSRF-TOKEN': 'csrfToken' },
  });
  if (!listRes.ok) {
    return { ok: false, products: [], message: '中银理财官网公开接口暂不可用，已沿用内置快照' };
  }
  const json = tryJson<{ data?: { rows?: ListRow[] } }>(listRes.data);
  const rows = json?.data?.rows ?? [];
  if (rows.length === 0) {
    return { ok: false, products: [], message: '中银理财官网未返回在售产品，已沿用内置快照' };
  }

  const candidates = rows
    .filter((r) => r.productCode && r.productName && r.productDetailUrl && !r.releaseDate && !EXCLUDE.test(r.productName))
    .slice(0, 12);

  const products: IpoNewProduct[] = [];
  const seen = new Set<string>();
  const windowStart = addDays(today, -1);
  const windowEnd = addDays(today, 60);

  const loadOne = async (row: ListRow): Promise<IpoNewProduct | null> => {
    const detailUrl = `${base}/html/2${row.productDetailUrl}`;
    const res = await requestPublic(detailUrl, { config });
    if (!res.ok) return null;
    const detail = parseOfficialDetailHtml(res.data);
    if (!detail) return null;
    if (detail.subscribeEnd < windowStart || detail.subscribeStart > windowEnd) return null;

    const name = row.productName!;
    const code = row.productCode!;
    const strategy = detectSelfStrategy(name);
    const openType = openTypeFromName(name);
    const termDays = termDaysOf(detail.termText, openType);
    return {
      id: code,
      name,
      code,
      regCode: detail.regCode,
      manager: '中银理财',
      channel: '中国银行（中银理财自营）',
      saleType: '自营',
      strategy,
      openType,
      riskLevel: detail.riskLevel,
      minBuy: detail.minBuy,
      subscribeStart: detail.subscribeStart,
      subscribeEnd: detail.subscribeEnd,
      establishDate: detail.establishDate,
      maturityDate: detail.maturityDate,
      termText: detail.termText,
      termDays,
      benchmarkText: detail.benchmarkText,
      sourceUrl: `${BOCWM_ORIGIN}/html/2${row.productDetailUrl}`,
      comparableCodes: matchComparables(strategy, termDays, '中银理财'),
      listingDate: detail.subscribeStart,
      earliestRedeemDate:
        openType === '最短持有期' && termDays > 0 ? addDays(detail.establishDate, termDays) : null,
      datesConfirmed: true,
    };
  };

  // 小批量并发读取详情页，减少刷新等待同时避免对官网造成压力
  for (let i = 0; i < candidates.length; i += 4) {
    const batch = await Promise.all(candidates.slice(i, i + 4).map(loadOne));
    for (const p of batch) {
      if (!p || seen.has(p.code)) continue;
      seen.add(p.code);
      products.push(p);
    }
    if (i + 4 < candidates.length) await sleep(120);
  }

  if (products.length === 0) {
    return { ok: false, products: [], message: '中银理财官网暂未抓到处于募集期的新品，已沿用内置快照' };
  }
  products.sort((a, b) => a.subscribeStart.localeCompare(b.subscribeStart));
  return { ok: true, products, message: '中银理财官网在售新品实时抓取' };
}

interface BocNavRow {
  code: string;
  name: string;
  nav: string;
  acc: string;
  wan: string;
  y7: string;
  chg: string;
  date: string;
}

function parseBocNavHtml(html: string): BocNavRow[] {
  const out: BocNavRow[] = [];
  const trs = html.match(/<tr[^>]*>[\s\S]*?<\/tr>/g) ?? [];
  for (const tr of trs) {
    const tds = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) =>
      decodeEntities(m[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim(),
    );
    if (tds.length < 8) continue;
    const code = tds[0];
    if (!/^[A-Za-z0-9]+$/.test(code)) continue;
    const date = tds[7].slice(0, 10).replace(/\//g, '-');
    out.push({
      code,
      name: tds[1] === '-' ? '' : tds[1],
      nav: tds[2],
      acc: tds[3],
      wan: tds[4],
      y7: tds[5] === '-' ? '' : tds[5],
      chg: tds[6] === '-' ? '' : tds[6],
      date,
    });
  }
  return out;
}

interface NavFetchResult {
  ok: boolean;
  products: IpoNewProduct[];
  message: string;
}

const BOC_NAV_PAGES = 8;
const BOC_LISTING_RECENT_DAYS = 10;

/** 2) 中国银行官网「代销理财产品净值」列表：首日上架（净值 1.0000、收益列为空）发现代销新品 */
async function fetchBocNavListing(config: FetchConfig, skipCodes: Set<string>): Promise<NavFetchResult> {
  const base = bocNavBase();
  const today = todayISO();
  const pageUrls = Array.from({ length: BOC_NAV_PAGES }, (_, n) =>
    n === 0 ? `${base}${BOC_NAV_PATH}` : `${base}${BOC_NAV_PATH}index_${n}.html`,
  );
  const pages = await Promise.all(pageUrls.map((url) => requestPublic(url, { config })));
  const okPages = pages.filter((r) => r.ok);
  if (okPages.length === 0) {
    return { ok: false, products: [], message: '中国银行官网代销净值列表暂不可用，已沿用内置快照' };
  }

  const byCode = new Map<string, BocNavRow>();
  for (const page of okPages) {
    for (const row of parseBocNavHtml(page.data)) {
      if (!row.date) continue;
      // 新上架首日：单位净值/累计净值均为 1.0000，万份收益列为空或 0.0000，7 日/日增长列为空。
      // 招银理财等部分新品首日「产品名称」「万份收益」列为空（如 120110D 招睿添金日开23号），不能因名称为空而漏掉。
      if (row.nav !== '1.0000' || row.acc !== '1.0000') continue;
      const wan = row.wan.replace(/\s+/g, '');
      if (wan && wan !== '0.0000' && wan !== '-' && wan !== '--') continue;
      if (row.y7 || row.chg) continue;
      if (row.name && (EXCLUDE.test(row.name) || CASH_LIKE.test(row.name))) continue;
      if (!row.name && /USD|JG$/i.test(row.code)) continue;
      const age = daysBetween(row.date, today);
      if (age < 0 || age > BOC_LISTING_RECENT_DAYS) continue;
      if (skipCodes.has(row.code)) continue;
      const prev = byCode.get(row.code);
      if (!prev || row.date > prev.date) byCode.set(row.code, row);
    }
  }

  const products: IpoNewProduct[] = [...byCode.values()].map((row) => {
    const manager = detectManager(row.name, row.code);
    const isSelf = manager === '中银理财';
    const name = row.name || KNOWN_IPO_NAMES[row.code] || `${manager}代销新品`;
    const rawStrategy = detectStrategy(name);
    const strategy: IpoStrategy = rawStrategy === '其他' ? '固收稳健' : rawStrategy;
    const term = parseTermFromName(name);
    return {
      id: row.code,
      name,
      code: row.code,
      regCode: null,
      manager,
      channel: isSelf ? '中国银行（中银理财自营）' : '中国银行代销',
      saleType: isSelf ? '自营' : '代销',
      strategy,
      openType: openTypeFromName(name),
      riskLevel: null,
      minBuy: '以中行 App 为准',
      subscribeStart: row.date,
      subscribeEnd: row.date,
      establishDate: '',
      maturityDate: null,
      termText: term?.text ?? '以说明书为准',
      termDays: term?.days ?? null,
      benchmarkText: null,
      sourceUrl: BOC_NAV_LIST_URL,
      comparableCodes: [],
      listingDate: row.date,
      earliestRedeemDate: null,
      datesConfirmed: false,
    };
  });

  products.sort((a, b) => (b.listingDate ?? '').localeCompare(a.listingDate ?? '') || a.code.localeCompare(b.code));
  const limited = products.slice(0, 30);
  return {
    ok: true,
    products: limited,
    message:
      limited.length > 0
        ? `已从中行官网代销净值列表发现近 ${BOC_LISTING_RECENT_DAYS} 天上架新品 ${limited.length} 只`
        : `中行官网代销净值列表近 ${BOC_LISTING_RECENT_DAYS} 天未发现新上架记录`,
  };
}

interface ComparableFetchResult {
  ok: boolean;
  updated: number;
  comparables: Record<string, IpoComparable>;
  message: string;
}

function riskFromLevelText(text: unknown): RiskLevel | null {
  const s = String(text ?? '');
  if (/中高|较高风险.*4|R4/.test(s)) return 'R4';
  if (/中风险|R3/.test(s)) return 'R3';
  if (/中低|较低风险|R2/.test(s)) return 'R2';
  if (/低风险|R1/.test(s)) return 'R1';
  if (/高风险|R5/.test(s)) return 'R5';
  return null;
}

function parseBenchmarkRange(v: unknown): [number, number] | null {
  const m = String(v ?? '').match(/(\d+(?:\.\d+)?)\s*%\s*[-~～至]\s*(\d+(?:\.\d+)?)\s*%/);
  if (!m) return null;
  const low = Number(m[1]);
  const high = Number(m[2]);
  return Number.isFinite(low) && Number.isFinite(high) ? [low, high] : null;
}

async function bocomPost(config: FetchConfig, endpoint: string, body: Record<string, unknown>): Promise<unknown | null> {
  const rawBody = `REQ_MESSAGE=${encodeURI(
    JSON.stringify({ REQ_HEAD: { TRAN_PROCESS: '', TRAN_ID: '' }, REQ_BODY: body }),
  )}`;
  const res = await requestPublic(`${bocomBase()}/SITE/${endpoint}.do`, {
    method: 'POST',
    rawBody,
    config,
    extraHeaders: {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      Referer: `${BOCOM_ORIGIN}/BankCommSite/jylc/cn/ProductDetails.html`,
      Origin: BOCOM_ORIGIN,
    },
  });
  if (!res.ok) return null;
  return tryJson(res.data);
}

/** 3) 交银理财官网：刷新内置可比样本（581…）的产品详情与「成立以来」业绩 */
async function fetchBocommComparables(config: FetchConfig): Promise<ComparableFetchResult> {
  const codes = Object.values(IPO_COMPARABLE_LIBRARY)
    .filter((c) => c.manager === '交银理财')
    .map((c) => c.code);
  const comparables: Record<string, IpoComparable> = {};
  let success = 0;
  let updated = 0;

  await Promise.all(
    codes.map(async (code) => {
      const [detailJson, perfJson] = await Promise.all([
        bocomPost(config, 'queryJylcProductDetail', { c_fundcode: code, c_productcode: '' }),
        bocomPost(config, 'queryAllHistoricalYieldByFundcode', { c_fundcode: code, c_productcode: '' }),
      ]);
      const existing = IPO_COMPARABLE_LIBRARY[code];
      if (!existing || (!detailJson && !perfJson)) return;
      success += 1;
      const next: IpoComparable = { ...existing };
      let changed = false;

      const rspBody = (detailJson as { RSP_BODY?: { result?: { jylcProductBo?: Record<string, unknown> }; jylcProductBo?: Record<string, unknown> } } | null)?.RSP_BODY;
      const bo = rspBody?.result?.jylcProductBo ?? rspBody?.jylcProductBo;
      if (bo) {
        const establish = compactDate(bo.d_setupdate);
        if (establish) next.establishDate = establish;
        const range = parseBenchmarkRange(bo.c_reserve0);
        if (range) {
          next.benchmarkLow = range[0];
          next.benchmarkHigh = range[1];
        }
        const risk = riskFromLevelText(bo.c_level);
        if (risk) next.riskLevel = risk;
        changed = true;
      }

      const perfBody = (perfJson as { RSP_BODY?: { result?: Array<Record<string, unknown>> } } | null)?.RSP_BODY;
      const arr = perfBody?.result ?? [];
      const since = arr.find((r) => String(r.yieldtimeinterval) === '0');
      if (since) {
        const ratio = Number.parseFloat(String(since.yieldratio ?? '').replace('%', ''));
        if (Number.isFinite(ratio)) {
          next.annualized = round2(ratio);
          changed = true;
        }
        const end = compactDate(since.yieldexpiredate);
        if (end && end >= next.periodStart) next.periodEnd = end;
        const chg = Number.parseFloat(String(since.yieldChange ?? '').replace('%', ''));
        if (Number.isFinite(chg)) next.periodChange = round2(chg);
      }

      if (changed) {
        comparables[code] = next;
        updated += 1;
      }
    }),
  );

  if (success === 0) {
    return { ok: false, updated: 0, comparables: {}, message: '交银理财官网公开接口暂不可用，可比样本沿用内置数据' };
  }
  return {
    ok: true,
    updated,
    comparables,
    message: `交银理财官网产品详情/过往业绩已核对 ${success} 只，更新 ${updated} 只可比样本`,
  };
}

/** 4) 浦银理财官网：刷新内置可比样本（2501…）的「成立以来年化」（chlid 1009 过往业绩） */
async function fetchSpdbComparables(config: FetchConfig): Promise<ComparableFetchResult> {
  const codes = Object.values(IPO_COMPARABLE_LIBRARY)
    .filter((c) => c.manager === '浦银理财')
    .map((c) => c.code);
  const comparables: Record<string, IpoComparable> = {};
  let success = 0;
  let updated = 0;

  await Promise.all(
    codes.map(async (code) => {
      const res = await requestPublic(`${spdbBase()}/api/search`, {
        method: 'POST',
        body: {
          chlid: 1009,
          cutsize: 150,
          dynexpr: [],
          dynidx: 1,
          extopt: [],
          orderby: '',
          page: 1,
          size: 3,
          searchword: `(subShareCode='${code}')`,
        },
        config,
        extraHeaders: {
          Referer: `${SPDB_ORIGIN}/financialProducts/`,
          Origin: SPDB_ORIGIN,
        },
      });
      if (!res.ok) return;
      const json = tryJson<{ data?: { content?: Array<Record<string, unknown>> } }>(res.data);
      const row = json?.data?.content?.[0];
      const existing = IPO_COMPARABLE_LIBRARY[code];
      if (!row || !existing) return;
      success += 1;
      const next: IpoComparable = { ...existing };
      let changed = false;
      const year = Number.parseFloat(String(row.yieldYear ?? ''));
      if (Number.isFinite(year)) {
        next.annualized = round2(year);
        changed = true;
      }
      const end = compactDate(row.endDate);
      if (end && end >= next.periodStart) next.periodEnd = end;
      const section = Number.parseFloat(String(row.yieldSection ?? ''));
      if (Number.isFinite(section)) next.periodChange = round2(section);
      if (changed) {
        comparables[code] = next;
        updated += 1;
      }
    }),
  );

  if (success === 0) {
    return { ok: false, updated: 0, comparables: {}, message: '浦银理财官网公开接口暂不可用（或网络限制），可比样本沿用内置数据' };
  }
  return {
    ok: true,
    updated,
    comparables,
    message: `浦银理财官网过往业绩已核对 ${success} 只，更新 ${updated} 只可比样本`,
  };
}

/**
 * 从多个官网公开页面/接口刷新打新快照：
 * 中银理财自营新品 + 中国银行代销上架新品 + 交银/浦银可比样本年化；
 * 任一来源失败时该部分沿用内置快照，并在 meta.sources 标注 ok=false 与原因。
 */
export async function refreshIpoFromOfficial(config: FetchConfig): Promise<IpoRefreshResult> {
  const hint = import.meta.env.DEV
    ? ''
    : '（静态站点浏览器直连官网会被跨域拦截，手机原生壳或反向代理下可实时刷新）';

  const builtIn = IPO_SNAPSHOT.products;
  const builtInSelf = builtIn.filter((p) => p.saleType === '自营');
  const builtInFull = builtIn.filter((p) => p.saleType === '代销' && p.datesConfirmed);
  const builtInListing = builtIn.filter((p) => p.saleType === '代销' && !p.datesConfirmed);

  // 先抓中银理财自营，再并行抓代销净值/交银/浦银（代销发现需要排除自营代码）
  const [selfRes, bocomRes, spdbRes] = await Promise.all([
    fetchBocwmSelf(config).catch(
      (): SelfFetchResult => ({ ok: false, products: [], message: '中银理财官网抓取异常，已沿用内置快照' }),
    ),
    fetchBocommComparables(config).catch(
      (): ComparableFetchResult => ({
        ok: false,
        updated: 0,
        comparables: {},
        message: '交银理财官网抓取异常，可比样本沿用内置数据',
      }),
    ),
    fetchSpdbComparables(config).catch(
      (): ComparableFetchResult => ({
        ok: false,
        updated: 0,
        comparables: {},
        message: '浦银理财官网抓取异常，可比样本沿用内置数据',
      }),
    ),
  ]);

  const selfProducts = selfRes.ok && selfRes.products.length > 0 ? selfRes.products : builtInSelf;
  const skipCodes = new Set<string>([
    ...selfProducts.map((p) => p.code),
    ...builtInFull.map((p) => p.code),
  ]);

  const navRes = await fetchBocNavListing(config, skipCodes).catch(
    (): NavFetchResult => ({ ok: false, products: [], message: '中国银行代销净值列表抓取异常，已沿用内置快照' }),
  );

  const fullAgency = builtInFull.filter((p) => !selfProducts.some((s) => s.code === p.code));
  // 实时发现的近 10 天上架记录与内置快照（曾全量扫描 200 页代销净值）取并集，避免刷新后丢失官网仍在架的新品
  const liveNavByCode = new Map((navRes.products ?? []).map((p) => [p.code, p]));
  const fallbackListings = builtInListing.filter(
    (p) => !selfProducts.some((s) => s.code === p.code) && !liveNavByCode.has(p.code),
  );
  const agencyListings =
    navRes.ok && navRes.products.length > 0
      ? [...navRes.products, ...fallbackListings].sort(
          (a, b) => (b.listingDate ?? '').localeCompare(a.listingDate ?? '') || a.code.localeCompare(b.code),
        )
      : builtInListing.filter((p) => !selfProducts.some((s) => s.code === p.code));

  // 去重：自营 → 已核实完整代销 → 仅上架发现的代销
  const merged: IpoNewProduct[] = [];
  const seen = new Set<string>();
  for (const p of [...selfProducts, ...fullAgency, ...agencyListings]) {
    if (seen.has(p.code)) continue;
    seen.add(p.code);
    merged.push(p);
  }

  const comparables: Record<string, IpoComparable> = {
    ...bocomRes.comparables,
    ...spdbRes.comparables,
  };

  const sources: IpoSourceInfo[] = [
    {
      id: 'bocwm',
      name: '中银理财官网',
      url: BOCWM_LIST_URL,
      ok: selfRes.ok,
      count: selfProducts.length,
      message: selfRes.message,
    },
    {
      id: 'boc-nav',
      name: '中国银行代销净值',
      url: BOC_NAV_LIST_URL,
      ok: navRes.ok,
      count: navRes.ok ? navRes.products.length : 0,
      message: navRes.message,
    },
    {
      id: 'bocomm',
      name: '交银理财官网',
      url: `${BOCOM_ORIGIN}/`,
      ok: bocomRes.ok,
      count: bocomRes.updated,
      message: bocomRes.message,
    },
    {
      id: 'spdb',
      name: '浦银理财官网',
      url: `${SPDB_ORIGIN}/financialProducts/`,
      ok: spdbRes.ok,
      count: spdbRes.updated,
      message: spdbRes.message,
    },
    {
      id: 'cebwm',
      name: '光大理财官网',
      url: 'https://www.cebwm.com/',
      ok: false,
      count: 0,
      message: '官网有访问验证（瑞数），本 App 不绕过；光大新品通过中国银行代销净值列表发现，明细以中行 App 为准',
    },
  ];

  const anyOk = selfRes.ok || navRes.ok || bocomRes.ok || spdbRes.ok;
  if (!anyOk) {
    return {
      ok: false,
      message: `各官网公开接口暂不可用，已继续使用内置快照${hint}`,
    };
  }

  const parts: string[] = [];
  parts.push(selfRes.ok ? `中银理财自营 ${selfProducts.length} 只` : '中银理财自营沿用快照');
  parts.push(
    navRes.ok
      ? navRes.products.length > 0
        ? `中行代销实时发现上架 ${navRes.products.length} 只`
        : '中行代销近 10 天未见新上架'
      : '中行代销沿用快照',
  );
  const sampleUpdated = bocomRes.updated + spdbRes.updated;
  if (sampleUpdated > 0) parts.push(`交银/浦银可比样本更新 ${sampleUpdated} 只`);

  const snapshot: IpoSnapshot = {
    meta: {
      sourceName: '多源公开披露实时刷新（中银理财官网 · 中国银行代销净值 · 交银理财官网 · 浦银理财官网）',
      sourceUrl: BOCWM_LIST_URL,
      regulatorUrl: IPO_SNAPSHOT.meta.regulatorUrl,
      capturedAt: new Date().toISOString(),
      isLive: true,
      note: '本次数据由各官网公开页面/接口实时抓取；失败或未接入的来源沿用内置快照并在来源列表标注原因。',
      sources,
    },
    products: merged,
    ...(Object.keys(comparables).length > 0 ? { comparables } : {}),
  };

  return {
    ok: true,
    snapshot,
    message: `已从官网刷新：${parts.join('，')}`,
  };
}
