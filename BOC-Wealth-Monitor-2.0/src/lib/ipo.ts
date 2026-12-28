import type {
  IpoComparable,
  IpoLiveData,
  IpoNewProduct,
  IpoOpenType,
  IpoSnapshot,
  IpoStrategy,
} from '../types';
import { addDays, daysBetween, shortDate } from './format';
import { IPO_COMPARABLE_LIBRARY, IPO_SNAPSHOT, openTypeFromName } from '../data/ipoSnapshot';

export type IpoStatusKey = 'upcoming' | 'open' | 'listed' | 'closed' | 'established';

export interface IpoStatus {
  key: IpoStatusKey;
  label: string;
  hint: string;
  /** 0 表示今天；正数表示剩余/还有几天 */
  days: number;
  urgent: boolean;
}

const RECENT_LISTING_DAYS = 7;

export function getIpoStatus(product: IpoNewProduct, today: string): IpoStatus {
  // 仅从代销净值列表发现上架、募集期尚未公开披露的产品
  if (!product.datesConfirmed) {
    const listing = product.listingDate ?? product.subscribeStart;
    const age = daysBetween(listing, today);
    if (age >= 0 && age <= RECENT_LISTING_DAYS) {
      return {
        key: 'listed',
        label: '待披露',
        hint: '已上架，募集期以中行 App 为准',
        days: age,
        urgent: age >= 5,
      };
    }
    return {
      key: 'closed',
      label: '待披露',
      hint: `上架于 ${shortDate(listing)}`,
      days: age,
      urgent: false,
    };
  }

  if (today < product.subscribeStart) {
    const days = daysBetween(today, product.subscribeStart);
    return {
      key: 'upcoming',
      label: '计划上市',
      hint: days <= 1 ? '明日开售' : `${days} 天后开售`,
      days,
      urgent: days <= 1,
    };
  }
  if (today <= product.subscribeEnd) {
    const days = daysBetween(today, product.subscribeEnd);
    return {
      key: 'open',
      label: '募集中',
      hint: days === 0 ? '今日截止' : `剩 ${days} 天`,
      days,
      urgent: days <= 1,
    };
  }
  if (product.establishDate && today < product.establishDate) {
    const days = daysBetween(today, product.establishDate);
    return {
      key: 'closed',
      label: '已截止',
      hint: days === 1 ? '明日成立' : `${days} 天后成立`,
      days,
      urgent: false,
    };
  }
  const passed = product.establishDate ? daysBetween(product.establishDate, today) : 0;
  return {
    key: 'established',
    label: '已成立',
    hint: passed === 0 ? '今日成立' : `成立于 ${shortDate(product.establishDate)}`,
    days: passed,
    urgent: false,
  };
}

const STATUS_ORDER: Record<IpoStatusKey, number> = {
  open: 0,
  listed: 1,
  upcoming: 2,
  closed: 3,
  established: 4,
};

export type IpoSortKey = 'default' | 'annualized_desc' | 'annualized_asc';

/** 同类过往年化均值（与卡片展示一致：默认两只可比样本的均值）；无样本返回 null */
export function ipoAnnualizedMean(
  product: IpoNewProduct,
  library: Record<string, IpoComparable> = IPO_COMPARABLE_LIBRARY,
): number | null {
  const defaults = defaultComparableCodes(product, library)
    .map((code) => library[code])
    .filter((c): c is IpoComparable => Boolean(c));
  if (defaults.length === 0) return null;
  return buildIpoPattern(product, defaults).mean;
}

/** 按同类过往年化均值排序；没有可比样本的始终排在最后，并保持原有相对顺序 */
export function sortIpoByAnnualized(
  products: IpoNewProduct[],
  library: Record<string, IpoComparable>,
  dir: 'desc' | 'asc',
): IpoNewProduct[] {
  return products
    .map((p, index) => ({ p, index, mean: ipoAnnualizedMean(p, library) }))
    .sort((a, b) => {
      if (a.mean === null && b.mean === null) return a.index - b.index;
      if (a.mean === null) return 1;
      if (b.mean === null) return -1;
      if (b.mean !== a.mean) return dir === 'desc' ? b.mean - a.mean : a.mean - b.mean;
      return a.index - b.index;
    })
    .map((x) => x.p);
}

/** 排序：募集中（快截止的在前）→ 待披露（已上架）→ 计划上市 → 已截止 → 已成立 */
export function sortIpoProducts(products: IpoNewProduct[], today: string): IpoNewProduct[] {
  return [...products].sort((a, b) => {
    const sa = getIpoStatus(a, today);
    const sb = getIpoStatus(b, today);
    const order = STATUS_ORDER[sa.key] - STATUS_ORDER[sb.key];
    if (order !== 0) return order;
    if (sa.key === 'open') {
      if (sa.days !== sb.days) return sa.days - sb.days;
      return a.subscribeEnd.localeCompare(b.subscribeEnd);
    }
    if (sa.key === 'listed') {
      const da = a.listingDate ?? '';
      const db = b.listingDate ?? '';
      if (da !== db) return db.localeCompare(da);
      return a.code.localeCompare(b.code);
    }
    if (sa.key === 'established') {
      return (b.establishDate || '').localeCompare(a.establishDate || '');
    }
    return (a.establishDate || '').localeCompare(b.establishDate || '') || a.subscribeStart.localeCompare(b.subscribeStart);
  });
}

export function countIpoStatus(products: IpoNewProduct[], today: string) {
  let open = 0;
  let listed = 0;
  let upcoming = 0;
  let closed = 0;
  let established = 0;
  for (const p of products) {
    const key = getIpoStatus(p, today).key;
    if (key === 'open') open += 1;
    else if (key === 'listed') listed += 1;
    else if (key === 'upcoming') upcoming += 1;
    else if (key === 'closed') closed += 1;
    else established += 1;
  }
  return { open, upcoming, listed, closed, established };
}

export function countSubscribable(products: IpoNewProduct[], today: string): number {
  const c = countIpoStatus(products, today);
  return c.open + c.upcoming + c.listed;
}

export function openTypeText(openType: IpoOpenType): string {
  switch (openType) {
    case '最短持有期':
      return '最短持有期';
    case '封闭式':
      return '封闭式';
    case '日开':
      return '每日开放';
    default:
      return '其他';
  }
}

const MANAGER_PREFIX =
  /^(中银理财[-－]?|交银理财[-－]?|浦银理财[-－]?|光大理财[-－]?|广银理财[-－]?|兴银理财[-－]?|信银理财[-－]?|平安理财[-－]?|招银理财[-－]?|工银理财[·\-－]?|建信理财[-－]?|民生理财[-－]?|华夏理财[-－]?|汇华理财[-－]?|苏银理财[-－]?|渤银理财[-－]?|杭银理财[-－]?|施罗德交银理财[-－]?)/;

/** 去掉管理人前缀，便于卡片展示 */
export function prettyIpoName(name: string): string {
  return name.replace(MANAGER_PREFIX, '');
}

export function runDays(c: IpoComparable): number {
  return Math.max(0, daysBetween(c.periodStart, c.periodEnd));
}

/** 最早可赎回日：优先取明确披露值，其次按成立日 + 最短持有期推算 */
export function earliestRedeemOf(product: IpoNewProduct): string | null {
  if (product.earliestRedeemDate) return product.earliestRedeemDate;
  if (product.openType === '最短持有期' && product.establishDate && product.termDays && product.termDays > 0) {
    return addDays(product.establishDate, product.termDays);
  }
  return null;
}

function scoreComparable(c: IpoComparable, termDays: number | null, manager: string | undefined): number {
  const target = termDays ?? 180;
  const diff = Math.abs(target - (c.termDays ?? 0));
  const hist = Math.min(runDays(c), 600) * 0.012;
  const sameManager = manager && c.manager === manager ? 6 : 0;
  return -diff + hist + sameManager;
}

function rankComparables(termDays: number | null, pool: IpoComparable[], manager?: string): IpoComparable[] {
  return [...pool].sort((a, b) => scoreComparable(b, termDays, manager) - scoreComparable(a, termDays, manager));
}

/**
 * 按策略 + 期限 + 管理人从内置可比库匹配过往同类产品：
 * - 同策略同管理人样本 ≥ 2 只时优先同管理人；不足时用同策略跨管理人样本
 * - 「其他」策略（如磐石、博弈系列）优先同管理人，按期限接近程度排序
 */
export function matchComparables(
  strategy: IpoStrategy,
  termDays: number | null,
  manager?: string,
  limit = 4,
): string[] {
  const all = Object.values(IPO_COMPARABLE_LIBRARY);
  let pool: IpoComparable[];
  if (strategy !== '其他') {
    const same = all.filter((c) => c.strategy === strategy);
    const sameManager = manager ? same.filter((c) => c.manager === manager) : [];
    pool = sameManager.length >= 2 ? sameManager : same;
    if (pool.length < 2) pool = all;
  } else {
    const sameManager = manager ? all.filter((c) => c.manager === manager) : [];
    pool = sameManager.length >= 2 ? sameManager : all;
  }
  return rankComparables(termDays, pool, manager)
    .slice(0, limit)
    .map((c) => c.code);
}

/** 产品可用的可比样本：优先用产品自带的 comparableCodes，不足 2 只时自动匹配 */
export function resolveComparablePool(
  product: IpoNewProduct,
  library: Record<string, IpoComparable> = IPO_COMPARABLE_LIBRARY,
): IpoComparable[] {
  const picked = product.comparableCodes
    .map((code) => library[code])
    .filter((c): c is IpoComparable => Boolean(c));
  if (picked.length >= 2) return rankComparables(product.termDays, picked, product.manager);
  const auto = matchComparables(product.strategy, product.termDays, product.manager, 5)
    .map((code) => library[code])
    .filter((c): c is IpoComparable => Boolean(c));
  if (auto.length >= 2) return auto;
  return picked;
}

/** 默认选中的两只：与新品期限最接近、且披露历史相对更长的两只 */
export function defaultComparableCodes(
  product: IpoNewProduct,
  library: Record<string, IpoComparable> = IPO_COMPARABLE_LIBRARY,
): string[] {
  return resolveComparablePool(product, library)
    .slice(0, 2)
    .map((c) => c.code);
}

export function pct(value: number, digits = 2): string {
  return `${value.toFixed(digits)}%`;
}

/** 实际年化相对业绩比较基准的位置 */
export function benchmarkVerdict(c: IpoComparable): 'above' | 'inside' | 'below' | null {
  if (c.benchmarkLow === null || c.benchmarkHigh === null) return null;
  if (c.annualized > c.benchmarkHigh) return 'above';
  if (c.annualized < c.benchmarkLow) return 'below';
  return 'inside';
}

export interface IpoPatternBullet {
  key: 'return' | 'term' | 'bench' | 'sample' | 'conclusion';
  title: string;
  text: string;
}

export interface IpoPattern {
  ready: boolean;
  mean: number | null;
  min: number | null;
  max: number | null;
  spread: number | null;
  bullets: IpoPatternBullet[];
}

function termRelation(product: IpoNewProduct, selected: IpoComparable[]): string {
  if (selected.length === 0) return '';
  if (product.termDays === null) {
    return `新品期限官方页面暂未披露（以产品说明书 / 中行 App 为准）；所选样本期限为 ${selected
      .map((c) => c.termText)
      .join('、')}，按「${strategyLabelOf(product.strategy)}」与披露历史作参考。`;
  }
  const newTerm = product.termDays ?? 0;
  const diffs = selected.map((c) => (c.termDays ?? 0) - newTerm);
  const head = `新品为${product.termText}${product.openType === '日开' ? '（每日开放）' : openTypeText(product.openType)}，所选过往为${selected
    .map((c) => c.termText)
    .join('、')}。`;
  if (newTerm === 0 && selected.every((c) => (c.termDays ?? 0) === 0)) {
    return `${head}同为日开型产品，期限结构一致，可直接比较。`;
  }
  if (selected.length === 1) {
    const d = diffs[0];
    if (Math.abs(d) <= 30) return `${head}期限与新品接近（相差不超过 30 天），可比性较强。`;
    return `${head}样本期限${d > 0 ? '长' : '短'}于新品 ${Math.abs(d)} 天，对比时需考虑期限差异。`;
  }
  if (diffs.every((d) => d >= -30 && d <= 30)) {
    return `${head}两只样本期限与新品接近（相差不超过 30 天），可比性较强。`;
  }
  if (diffs.every((d) => d < -30)) {
    return `${head}两只样本期限均短于新品，对比时需考虑期限差异。`;
  }
  if (diffs.every((d) => d > 30)) {
    return `${head}两只样本期限均长于新品，对比时需考虑期限差异。`;
  }
  const [a, b] = [...selected].sort((x, y) => (y.termDays ?? 0) - (x.termDays ?? 0));
  const longerHigher = a.annualized > b.annualized;
  return `${head}一长一短：期限较长的${a.termText}年化 ${pct(a.annualized)}，较短的${b.termText}年化 ${pct(b.annualized)}，期限较长者年化${longerHigher ? '更高' : '并未更高'}，期限与年化不是简单正相关。`;
}

function strategyLabelOf(strategy: IpoStrategy): string {
  switch (strategy) {
    case '固收稳健':
      return '固收稳健';
    case '优嘉封闭':
      return '优嘉系列';
    default:
      return strategy === '其他' ? '固收增强' : strategy;
  }
}

function benchmarkText(product: IpoNewProduct, selected: IpoComparable[]): string {
  const parts: string[] = [];
  for (const c of selected) {
    if (c.benchmarkLow === null || c.benchmarkHigh === null) continue;
    const verdict = benchmarkVerdict(c);
    const tail =
      verdict === 'above'
        ? `高于上沿 ${(c.annualized - c.benchmarkHigh!).toFixed(2)} 个百分点`
        : verdict === 'below'
          ? `低于下沿 ${(c.benchmarkLow! - c.annualized).toFixed(2)} 个百分点`
          : '落在基准区间内';
    parts.push(
      `「${prettyIpoName(c.name)}」基准 ${c.benchmarkLow.toFixed(2)}%~${c.benchmarkHigh.toFixed(2)}%，实际年化 ${pct(c.annualized)}，${tail}`,
    );
  }
  if (parts.length === 0) {
    const newBench = product.benchmarkText
      ? `新品业绩比较基准为 ${product.benchmarkText}`
      : '新品业绩比较基准官网暂未披露，以产品说明书为准';
    return `所选样本官网未单独披露业绩比较基准；${newBench}。`;
  }
  const newBench = product.benchmarkText
    ? `新品业绩比较基准为 ${product.benchmarkText}。`
    : '新品业绩比较基准官网暂未披露，以产品说明书为准。';
  return `${parts.join('；')}。${newBench}`;
}

function sampleText(selected: IpoComparable[]): string {
  if (selected.length === 0) return '';
  const runs = selected.map(runDays);
  const list = runs.map((d) => `${d} 天`).join('、');
  const shortest = Math.min(...runs);
  if (shortest < 180) {
    return `所选样本披露时长：${list}。其中有成立不足半年的产品，年化受建仓期与收益集中确认影响较大，波动会被放大。`;
  }
  if (shortest < 365) {
    return `所选样本披露时长：${list}。样本成立约半年到一年，仍处于建仓后的爬坡期，年化会随运作时间变化。`;
  }
  return `所选样本披露时长：${list}。样本均有约一年以上业绩，参考性相对更强。`;
}

function conclusionText(selected: IpoComparable[], mean: number, spread: number): string {
  const stability = spread >= 1.5 ? '分化明显' : spread >= 0.5 ? '有一定分化' : '高度一致';
  const level =
    mean < 2
      ? '均值位于 2% 下方，整体偏稳健、弹性有限'
      : mean < 3.5
        ? '均值在 2%–3.5% 之间，属稳健增强水平'
        : '均值在 3.5% 以上，弹性较高、波动也更大';
  const mixedManager = new Set(selected.map((c) => c.manager)).size > 1;
  const mgrNote = mixedManager ? '（样本来自不同理财子，仅作同类横向参考）' : '';
  return `${selected.length} 只同类年化${stability}（利差 ${spread.toFixed(2)} 个百分点），${level}。${mgrNote}过往披露不代表新品未来收益。`;
}

export function buildIpoPattern(product: IpoNewProduct, selected: IpoComparable[]): IpoPattern {
  const count = selected.length;
  const mean = count > 0 ? selected.reduce((s, c) => s + c.annualized, 0) / count : null;
  const values = selected.map((c) => c.annualized);
  const min = count > 0 ? Math.min(...values) : null;
  const max = count > 0 ? Math.max(...values) : null;
  const spread = count >= 2 ? Number((max! - min!).toFixed(2)) : null;

  const bullets: IpoPatternBullet[] = [];

  if (count === 0) {
    bullets.push({
      key: 'return',
      title: '等待选择',
      text: '先在上方选两只过往同类产品，这里会自动算出生年化均值、差距与规律。',
    });
    return { ready: false, mean, min, max, spread, bullets };
  }

  if (count === 1) {
    const c = selected[0];
    bullets.push({
      key: 'return',
      title: '收益水平',
      text: `「${prettyIpoName(c.name)}」（${c.manager}）成立以来年化 ${pct(c.annualized)}，披露区间 ${c.periodStart} ~ ${c.periodEnd}（${runDays(c)} 天）。再选 1 只即可对比。`,
    });
  } else {
    const sorted = [...selected].sort((a, b) => b.annualized - a.annualized);
    const tag = (c: IpoComparable) =>
      `${c.termDays && c.termDays > 0 ? `（${c.termText}）` : ''}·${c.manager}`;
    bullets.push({
      key: 'return',
      title: '收益水平',
      text: `两只过往产品成立以来年化分别为 ${pct(sorted[0].annualized)}${tag(sorted[0])} 与 ${pct(sorted[1].annualized)}${tag(sorted[1])}，均值 ${pct(mean!)}，相差 ${spread!.toFixed(2)} 个百分点。`,
    });
  }

  bullets.push({ key: 'term', title: '期限对照', text: termRelation(product, selected) });
  bullets.push({ key: 'bench', title: '基准对照', text: benchmarkText(product, selected) });
  bullets.push({ key: 'sample', title: '样本成色', text: sampleText(selected) });

  if (count >= 2 && mean !== null && spread !== null) {
    bullets.push({ key: 'conclusion', title: '规律小结', text: conclusionText(selected, mean, spread) });
  }

  return { ready: count >= 2, mean, min, max, spread, bullets };
}

/** 同年显示 MM-DD，跨年显示 YY-MM-DD（如 27-01-06），避免把次年到期误读为今年 */
export function ipoShortDate(iso: string | null | undefined, today: string): string {
  if (!iso) return '--';
  return iso.slice(0, 4) === today.slice(0, 4) ? iso.slice(5) : `${iso.slice(2, 4)}-${iso.slice(5)}`;
}

export function formatCapturedAt(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${day} ${hh}:${mm}`;
}

/** 当前生效的打新快照：优先使用从官网刷新的数据；旧版本结构（缺 saleType/datesConfirmed）自动忽略 */
export function resolveIpoSnapshot(live: IpoSnapshot | null | undefined): IpoSnapshot {
  if (
    live &&
    live.products.length > 0 &&
    live.products.every(
      (p) => (p.saleType === '自营' || p.saleType === '代销') && typeof p.datesConfirmed === 'boolean',
    )
  ) {
    return live;
  }
  return IPO_SNAPSHOT;
}

/** 把发行节奏归纳成一句话（根据快照动态推导，不写死日期） */
export function issuanceRhythm(snapshot: IpoSnapshot, today: string): string {
  const confirmed = snapshot.products.filter((p) => p.datesConfirmed);
  if (confirmed.length === 0) return '暂无已披露募集期的新品';
  const subs = confirmed.map((p) => p.subscribeStart).sort();
  const ests = [...new Set(confirmed.map((p) => p.establishDate).filter(Boolean))].sort();
  const startText = shortDate(subs[0]);
  const endText = shortDate(subs[subs.length - 1]);
  const futureEsts = ests.filter((d) => d >= today);
  const estText = (futureEsts.length > 0 ? futureEsts : ests).slice(0, 2).map((d) => ipoShortDate(d, today)).join(' / ');
  return startText === endText
    ? `已披露募集期：${startText} 开放，最近成立日 ${estText}`
    : `已披露募集期：${startText} 起分批开放，最近成立日 ${estText}`;
}

/** 中行代销净值列表暂未披露名称、但已核实的新上架产品（代码 → 产品名称） */
export const KNOWN_IPO_NAMES: Record<string, string> = {
  '120110D': '招银理财招睿添金日开23号',
};

/**
 * 把云端每日发现的新上架产品并入打新快照：
 * 已在内置快照/官网刷新结果里的代码保持不变；新增代码按「待披露（已上架）」展示。
 */
export function mergeIpoLive(snapshot: IpoSnapshot, live: IpoLiveData | null): IpoSnapshot {
  if (!live || live.items.length === 0) return snapshot;
  const seen = new Set(snapshot.products.map((p) => p.code));
  const added: IpoNewProduct[] = [];
  for (const item of live.items) {
    const code = String(item.code ?? '').trim();
    if (!code || seen.has(code) || !/^\d{4}-\d{2}-\d{2}$/.test(item.listingDate)) continue;
    seen.add(code);
    const rawName = String(item.name ?? '').trim();
    const manager = item.manager || detectManager(rawName, code);
    const name = rawName || KNOWN_IPO_NAMES[code] || `${manager}代销新品`;
    const isSelf = manager === '中银理财';
    const rawStrategy = detectStrategy(name);
    const term = parseTermFromName(name);
    added.push({
      id: code,
      name,
      code,
      regCode: null,
      manager,
      channel: isSelf ? '中国银行（中银理财自营）' : '中国银行代销',
      saleType: isSelf ? '自营' : '代销',
      strategy: rawStrategy === '其他' ? '固收稳健' : rawStrategy,
      openType: openTypeFromName(name),
      riskLevel: null,
      minBuy: '以中行 App 为准',
      subscribeStart: item.listingDate,
      subscribeEnd: item.listingDate,
      establishDate: '',
      maturityDate: null,
      termText: term?.text ?? '以说明书为准',
      termDays: term?.days ?? null,
      benchmarkText: null,
      sourceUrl: 'https://www.bankofchina.com/sourcedb/srfd6_2024/',
      comparableCodes: [],
      listingDate: item.listingDate,
      earliestRedeemDate: null,
      datesConfirmed: false,
    });
  }
  if (added.length === 0) return snapshot;
  const snapAt = Date.parse(snapshot.meta.capturedAt);
  const liveAt = live.updatedAt ? Date.parse(live.updatedAt) : NaN;
  const capturedAt =
    Number.isFinite(liveAt) && (!Number.isFinite(snapAt) || liveAt > snapAt) ? live.updatedAt! : snapshot.meta.capturedAt;
  return {
    ...snapshot,
    meta: { ...snapshot.meta, capturedAt },
    products: [...snapshot.products, ...added],
  };
}

/** 根据产品名称/代码识别管理人（理财子） */
export function detectManager(name: string, code: string): string {
  if (name.includes('施罗德交银')) return '施罗德交银理财';
  if (/中银理财/.test(name) || /^(CYQ|WF|WX|RX|QQ|HX|LX|YIX|AXTT|0HX|0YIX|HW)/.test(code)) return '中银理财';
  if (/光大理财|阳光金|阳光青/.test(name) || /^EW/.test(code)) return '光大理财';
  if (/汇华理财|财富灯塔|趋势指南|时间朋友/.test(name) || /^(DT|ZNZQ|ZNTY|PYWJ|PY2H)/.test(code)) return '汇华理财';
  if (/浦银理财|半年鑫|季季鑫|多季鑫|月月鑫|周周鑫|双周鑫|悦享利|悦丰利|天添利|天添鑫|浦享|浦安鑫/.test(name) || /^(2301|2501)/.test(code)) {
    return '浦银理财';
  }
  if (/交银理财/.test(name) || /^581/.test(code)) return '交银理财';
  if (/广银理财|幸福添利|鎏金/.test(name) || /^1X/.test(code)) return '广银理财';
  if (/信银理财|安盈象|慧盈象|日盈象/.test(name) || /^(AF|BF|AM)/.test(code)) return '信银理财';
  if (/兴银理财|稳添利|稳利安盈/.test(name) || /^(9A|9K|3A)/.test(code)) return '兴银理财';
  if (/平安理财|启元|天天成长/.test(name) || /^(TC|QW|QTCG)/.test(code)) return '平安理财';
  if (/招银理财|招睿/.test(name) || /^1\d{4,5}[A-Z]{1,2}$/.test(code) || /^89\d{2}[A-Z]$/.test(code)) return '招银理财';
  if (/工银理财|添利宝/.test(name) || /^2\dG/.test(code)) return '工银理财';
  if (/建信理财/.test(name) || /^JX/.test(code)) return '建信理财';
  if (/民生理财/.test(name) || /^FBAF/.test(code)) return '民生理财';
  if (/华夏理财/.test(name) || /^2\d{7}$/.test(code)) return '华夏理财';
  if (/苏银理财/.test(name) || /^J0/.test(code)) return '苏银理财';
  if (/渤银理财/.test(name)) return '渤银理财';
  if (/杭银理财/.test(name)) return '杭银理财';
  return '其他理财子';
}

/** 根据产品名称识别策略系列 */
export function detectStrategy(name: string): IpoStrategy {
  if (name.includes('打新')) return '打新策略';
  if (name.includes('红利')) return '红利策略';
  if (name.includes('高评级安盈') || name.includes('安盈日开')) return '高评级安盈';
  if (name.includes('优嘉')) return '优嘉封闭';
  if (/惠享天天|乐享天天|怡享天天|安享天添|优享天添|现金管理|现金宝|日盈象|天天利|天天成长|日日金|添利宝/.test(name)) return '其他';
  if (/稳富|安盈象|稳享|阳光金|半年鑫|季季鑫|多季鑫|月月鑫|周周鑫|双周鑫|幸福添利|财富灯塔|稳利安盈|固收纯债|稳益|悦享利|悦丰利|天添利|天添鑫|浦享|浦安鑫/.test(name)) {
    return '固收稳健';
  }
  return '其他';
}

/** 从产品名称中解析期限（如“90天最低持有”“169天”“6个月”） */
export function parseTermFromName(name: string): { text: string; days: number } | null {
  const days = name.match(/(\d{2,4})\s*天/);
  if (days) return { text: `${days[1]}天`, days: Number(days[1]) };
  const months = name.match(/(\d{1,2})\s*个月/);
  if (months && !/年/.test(name.slice(Math.max(0, (months.index ?? 0) - 2), months.index))) {
    return { text: `${months[1]}个月`, days: Number(months[1]) * 30 };
  }
  return null;
}
