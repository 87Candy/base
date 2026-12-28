import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  Clock3,
  ExternalLink,
  Info,
  Loader2,
  RefreshCw,
  Rocket,
  Sparkles,
  Target,
  TrendingUp,
} from 'lucide-react';
import type {
  IpoComparable,
  IpoLiveData,
  IpoNewProduct,
  IpoSaleType,
  IpoSnapshotMeta,
  RiskLevel,
} from '../types';
import { useStore } from '../services/store';
import { fetchIpoLive } from '../services/navBackend';
import { Sheet } from '../components/Sheet';
import { IPO_COMPARABLE_LIBRARY, strategyLabel } from '../data/ipoSnapshot';
import { shortDate, todayISO } from '../lib/format';
import {
  benchmarkVerdict,
  buildIpoPattern,
  countIpoStatus,
  defaultComparableCodes,
  earliestRedeemOf,
  formatCapturedAt,
  getIpoStatus,
  ipoAnnualizedMean,
  ipoShortDate,
  issuanceRhythm,
  mergeIpoLive,
  openTypeText,
  pct,
  prettyIpoName,
  resolveComparablePool,
  resolveIpoSnapshot,
  runDays,
  sortIpoByAnnualized,
  sortIpoProducts,
  type IpoSortKey,
  type IpoStatus,
} from '../lib/ipo';

type FilterKey = 'all' | 'subscribable' | 'agency' | 'ended';

const FILTERS: { key: FilterKey; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'subscribable', label: '可认购' },
  { key: 'agency', label: '代销' },
  { key: 'ended', label: '已截止 / 已成立' },
];

const SORTS: { key: IpoSortKey; label: string }[] = [
  { key: 'default', label: '默认排序' },
  { key: 'annualized_desc', label: '年化↓ 高→低' },
  { key: 'annualized_asc', label: '年化↑ 低→高' },
];

function statusPillClass(st: IpoStatus): string {
  if (st.key === 'open') return 'bg-[#FFF1E6] text-brand';
  if (st.key === 'upcoming') return 'bg-[#EEF4FF] text-[#3B6FE0]';
  if (st.key === 'listed') return 'bg-[#F1F0FF] text-[#6257D6]';
  if (st.key === 'closed') return 'bg-[#F4F5F7] text-[#6E7785]';
  return 'bg-[#EEF9F3] text-[#0FA968]';
}

function statusText(st: IpoStatus, p: IpoNewProduct): string {
  // 仅从中国银行代销净值列表发现上架、募集期尚未披露
  if (!p.datesConfirmed) {
    if (st.key === 'listed') return st.days === 0 ? '待披露 · 今日上架' : `待披露 · 已上架 ${st.days} 天`;
    return `待披露 · 已上架 ${shortDate(p.listingDate ?? p.subscribeStart)}`;
  }
  if (st.key === 'open') return st.days === 0 ? '募集中 · 今日截止' : `募集中 · 剩 ${st.days} 天`;
  if (st.key === 'upcoming') return st.days <= 1 ? '计划上市 · 明日开售' : `计划上市 · ${st.days} 天后开售`;
  if (st.key === 'closed') {
    if (!p.establishDate) return `已截止 · ${shortDate(p.subscribeEnd)} 截止`;
    return st.days === 1 ? '已截止 · 明日成立' : `已截止 · ${st.days} 天后成立`;
  }
  if (!p.establishDate) return '已成立';
  return st.days === 0 ? '今日成立' : `已成立 · ${shortDate(p.establishDate)}`;
}

function riskWord(level: RiskLevel): string {
  switch (level) {
    case 'R1':
      return '低风险';
    case 'R2':
      return '中低风险';
    case 'R3':
      return '中风险';
    case 'R4':
      return '中高风险';
    default:
      return '高风险';
  }
}

/** 代销净值列表发现的记录暂无期限，用更明确的占位 */
function termPillText(p: IpoNewProduct): string {
  return p.termText === '以说明书为准' ? '期限待披露' : p.termText;
}

function SaleBadge({ type, size = 'sm' }: { type: IpoSaleType; size?: 'sm' | 'md' }) {
  const base = size === 'sm' ? 'rounded-[3px] px-1.5 py-[1px] text-[10px]' : 'rounded-[3px] px-1.5 py-[2px] text-[10px]';
  return type === '自营' ? (
    <span className={`${base} bg-[#EEF9F3] font-semibold text-[#0FA968]`}>自营</span>
  ) : (
    <span className={`${base} bg-[#F1F0FF] font-semibold text-[#6257D6]`}>代销</span>
  );
}

export function IpoPage() {
  const { db, syncIpoData } = useStore();
  const today = todayISO();
  const baseSnapshot = resolveIpoSnapshot(db.ipoSnapshot);
  const [live, setLive] = useState<IpoLiveData | null>(null);
  useEffect(() => {
    let alive = true;
    fetchIpoLive()
      .then((data) => {
        if (alive && data.items.length > 0) setLive(data);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  const snapshot = useMemo(() => mergeIpoLive(baseSnapshot, live), [baseSnapshot, live]);
  const [filter, setFilter] = useState<FilterKey>('all');
  const [sort, setSort] = useState<IpoSortKey>('default');
  const [detailId, setDetailId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [showHow, setShowHow] = useState(false);

  const library = useMemo<Record<string, IpoComparable>>(
    () =>
      snapshot.comparables ? { ...IPO_COMPARABLE_LIBRARY, ...snapshot.comparables } : IPO_COMPARABLE_LIBRARY,
    [snapshot],
  );
  const sorted = useMemo(() => sortIpoProducts(snapshot.products, today), [snapshot.products, today]);
  const counts = useMemo(() => countIpoStatus(snapshot.products, today), [snapshot.products, today]);
  // 可认购 = 募集中 + 计划上市（已披露募集期、尚未开售）+ 待披露（已上架、募集期未披露）
  const subscribable = counts.open + counts.upcoming + counts.listed;
  const ended = counts.closed + counts.established;
  const agencyCount = useMemo(() => sorted.filter((p) => p.saleType === '代销').length, [sorted]);

  const filterCount = (key: FilterKey): number => {
    if (key === 'all') return sorted.length;
    if (key === 'subscribable') return subscribable;
    if (key === 'agency') return agencyCount;
    return ended;
  };

  const filtered = useMemo(() => {
    if (filter === 'all') return sorted;
    return sorted.filter((p) => {
      const key = getIpoStatus(p, today).key;
      if (filter === 'subscribable') return key === 'open' || key === 'upcoming' || key === 'listed';
      if (filter === 'agency') return p.saleType === '代销';
      return key === 'closed' || key === 'established';
    });
  }, [filter, sorted, today]);

  const displayed = useMemo(() => {
    if (sort === 'default') return filtered;
    return sortIpoByAnnualized(filtered, library, sort === 'annualized_desc' ? 'desc' : 'asc');
  }, [filtered, library, sort]);
  const noAnnualizedCount = useMemo(
    () => (sort === 'default' ? 0 : filtered.filter((p) => ipoAnnualizedMean(p, library) === null).length),
    [filtered, library, sort],
  );

  const detailProduct = detailId ? sorted.find((p) => p.id === detailId) ?? null : null;

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await syncIpoData();
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="no-scrollbar flex-1 overflow-y-auto px-2.5 pb-[104px] pt-2.5">
        {/* 顶部概览 */}
        <div className="relative overflow-hidden rounded-[14px] bg-white p-3.5 shadow-card">
          <div className="pointer-events-none absolute -right-10 -top-12 h-32 w-32 rounded-full bg-[#FFE7D2] opacity-70 blur-2xl" />
          <div className="relative flex items-center justify-between">
            <div className="flex items-center gap-2 text-[14px] font-semibold text-ink">
              <span className="flex h-7 w-7 items-center justify-center rounded-[8px] bg-gradient-to-br from-[#FF9A42] to-[#FF5D1C] text-white">
                <Rocket className="h-4 w-4" />
              </span>
              新发理财日历
            </div>
            <span
              className={`rounded-full px-2 py-[3px] text-[10px] font-medium ${
                snapshot.meta.isLive || live ? 'bg-[#EEF9F3] text-[#0FA968]' : 'bg-[#FFF3E8] text-brand'
              }`}
            >
              {snapshot.meta.isLive ? '官网实时' : live ? '云端每日更新' : '官网快照'}
            </span>
          </div>

          <div className="relative mt-3 flex items-end gap-1.5">
            <span className="text-[28px] font-bold leading-none text-brand tabular-nums">{subscribable}</span>
            <span className="pb-[2px] text-[12px] text-ink">只可认购</span>
            <span className="pb-[2px] text-[11px] text-muted">含计划上市 / 待披露新品</span>
          </div>
          <div className="relative mt-2.5 grid grid-cols-4 gap-1.5">
            {(
              [
                { label: '募集中', sub: '在售', value: counts.open, numClass: 'text-brand', boxClass: 'bg-[#FFF1E6]' },
                { label: '计划上市', sub: '即将发售', value: counts.upcoming, numClass: 'text-[#3B6FE0]', boxClass: 'bg-[#EEF4FF]' },
                { label: '待披露', sub: '新上架', value: counts.listed, numClass: 'text-[#6257D6]', boxClass: 'bg-[#F1F0FF]' },
                { label: '已截止/成立', sub: '不可认购', value: ended, numClass: 'text-[#6E7785]', boxClass: 'bg-[#F4F5F7]' },
              ] as const
            ).map((s) => (
              <div key={s.label} className={`rounded-[8px] px-1 py-1.5 text-center ${s.boxClass}`}>
                <div className={`text-[15px] font-bold leading-[19px] tabular-nums ${s.numClass}`}>{s.value}</div>
                <div className="mt-[1px] text-[10px] font-medium leading-[13px] text-ink">{s.label}</div>
                <div className="text-[9px] leading-[12px] text-[#9AA1AE]">{s.sub}</div>
              </div>
            ))}
          </div>
          <div className="relative mt-1.5 text-[11.5px] text-muted">{issuanceRhythm(snapshot, today)}</div>
          <div className="relative mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px] text-[#6E7785]">
            <span className="rounded-full bg-[#F8F9FB] px-2 py-[2px]">中国银行可买 · 自营 + 代销</span>
            <span className="rounded-full bg-[#F1F0FF] px-2 py-[2px] text-[#6257D6]">代销新品 {agencyCount} 只</span>
          </div>

          <div className="relative mt-3 grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => void handleRefresh()}
              disabled={refreshing}
              className="flex h-[36px] items-center justify-center gap-1.5 rounded-[9px] bg-gradient-to-r from-[#FF9A42] to-[#FF5D1C] text-[12px] font-medium text-white shadow-[0_4px_10px_rgba(255,116,38,0.25)] active:opacity-90 disabled:opacity-70"
            >
              {refreshing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
              {refreshing ? '正在读取各官网…' : '从官网刷新'}
            </button>
            <a
              href={snapshot.meta.sourceUrl}
              target="_blank"
              rel="noreferrer"
              className="flex h-[36px] items-center justify-center gap-1.5 rounded-[9px] bg-[#FFF3E8] text-[12px] font-medium text-brand active:opacity-80"
            >
              官网新品速递 <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>
          <div className="relative mt-2 text-[10px] leading-[15px] text-[#A3AAB5]">
            来源：{snapshot.meta.sourceName} · 抓取于 {formatCapturedAt(snapshot.meta.capturedAt)}
            {live ? '（已合并云端每日新上架发现）' : ''}
          </div>
        </div>

        {/* 官网获取说明 + 来源状态 */}
        <button
          type="button"
          onClick={() => setShowHow((v) => !v)}
          className="mt-2.5 flex w-full items-center justify-between rounded-[12px] bg-white px-3.5 py-2.5 text-left shadow-card"
        >
          <span className="flex items-center gap-1.5 text-[12px] font-medium text-ink">
            <Info className="h-3.5 w-3.5 text-brand" />
            官网什么时候上新？这些数据怎么来的
          </span>
          <ChevronDown className={`h-4 w-4 shrink-0 text-muted transition-transform ${showHow ? 'rotate-180' : ''}`} />
        </button>
        {showHow && (
          <div className="mt-1.5 space-y-1.5 rounded-[12px] bg-white px-3.5 py-3 text-[11px] leading-[18px] text-muted shadow-card">
            <p>
              <span className="font-medium text-ink">中银理财官网确实会提前披露：</span>
              「产品展示 → 新品速递 / 在售产品」会挂出每只自营新品的认购期、成立日、到期日、存续期限、起购金额与风险等级，产品详情页在募集开始前就能打开。
            </p>
            <p>
              <span className="font-medium text-ink">代销新品也会统计：</span>
              只要中国银行能买（中银理财自营 + 中国银行代销），都归入本页。中行官网「代销理财产品净值」列表里，一只产品首日上架时单位净值/累计净值均为 1.0000、万份收益 0.0000 且 7 日/日增长列为空，据此发现光大、浦银、交银、广银、兴银、汇华、工银、华夏等代销上架新品；这类记录的募集期、成立日以中行 App 为准。
            </p>
            <p>
              <span className="font-medium text-ink">未开卖的新品也计入统计：</span>
              「计划上市」指官网已披露募集期与成立日、但今天还没到开售日的新品（即将发售）；「待披露」指已在中行代销净值列表上架、募集期/成立日尚未公开的新品（新上架）。两类都计入「只可认购」与打新角标，在统计栏单独列数。
            </p>
            <p>
              <span className="font-medium text-ink">云端每日自动发现新上架：</span>
              云端每天 12:30 / 23:30 抓取中行代销净值列表时，会同步筛出「单位净值与累计净值均为 1.0000、万份收益与增长率为空」的新上架产品（包括产品名称列暂为空的新品，如招睿添金日开23号 120110D），打开本页会自动合并显示；个别官网暂未披露名称的记录会标为「某某理财代销新品」，以中行 App 为准。
            </p>
            <p>
              <span className="font-medium text-ink">为什么不收「明天可申购」的老产品：</span>
              持有期 / 每日开放型产品（如稳富中短久期14天持有期2号）成立后每个交易日都能申购，中行 App 上的「申购日」只是下一个可申购日（周末顺延到周一），并不是新品开售；这类产品请直接在持仓或中行 App 查看，本页只统计新发、新上架产品。
            </p>
            <p>
              <span className="font-medium text-ink">过往同类年化来自各家官网：</span>
              中银理财、交银理财、浦银理财官网「过往业绩」公开接口披露的“成立以来年化”；光大理财官网有访问验证（瑞数），本 App 不绕过，其新品通过中行代销净值列表发现。
            </p>
            <p>
              <span className="font-medium text-ink">本页的做法：</span>
              默认展示 {formatCapturedAt(snapshot.meta.capturedAt)} 核实的快照；在开发代理、同源反向代理或手机原生壳里点「从官网刷新」可实时读取上述公开页面/接口，单个来源失败会自动沿用快照中对应部分并在此标注。
            </p>
            {snapshot.meta.sources && snapshot.meta.sources.length > 0 && (
              <div className="rounded-[9px] bg-[#F8F9FB] p-2.5">
                <div className="mb-1.5 text-[10.5px] font-medium text-ink">数据源状态</div>
                <div className="space-y-1.5">
                  {snapshot.meta.sources.map((s) => (
                    <div key={s.id} className="flex items-start gap-1.5">
                      <span
                        className={`mt-[5px] h-[6px] w-[6px] shrink-0 rounded-full ${s.ok ? 'bg-[#0FA968]' : 'bg-[#E6A23C]'}`}
                      />
                      <div className="min-w-0 flex-1 text-[10.5px] leading-[15px]">
                        <span className="font-medium text-ink">{s.name}</span>
                        {s.ok && <span className="text-muted"> · {s.count} 只</span>}
                        <span className="text-[#A3AAB5]"> · {s.ok ? '已读取' : '已降级 / 未绕过'}</span>
                        <div className="text-muted">{s.message}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
            <p>
              <span className="font-medium text-ink">想自己盯新发：</span>
              点上方「官网新品速递」，或到中国理财网信息披露平台（xinxipilu.chinawealth.com.cn）按「待售 / 募集」状态筛选；用登记编码还能验真。
            </p>
          </div>
        )}

        {/* 筛选 */}
        <div className="no-scrollbar mt-3 flex items-center gap-1.5 overflow-x-auto">
          {FILTERS.map((f) => {
            const n = filterCount(f.key);
            const active = filter === f.key;
            return (
              <button
                key={f.key}
                type="button"
                onClick={() => setFilter(f.key)}
                className={`shrink-0 rounded-full px-2.5 py-[5px] text-[11px] font-medium transition ${
                  active ? 'bg-[#2B303A] text-white' : 'bg-white text-muted shadow-card'
                }`}
              >
                {f.label} {n}
              </button>
            );
          })}
        </div>

        {/* 年化排序 */}
        <div className="no-scrollbar mt-2 flex items-center gap-1.5 overflow-x-auto">
          <span className="shrink-0 text-[10.5px] text-muted">年化排序</span>
          {SORTS.map((s) => {
            const active = sort === s.key;
            const Icon =
              s.key === 'annualized_desc' ? ArrowDownWideNarrow : s.key === 'annualized_asc' ? ArrowUpNarrowWide : null;
            return (
              <button
                key={s.key}
                type="button"
                onClick={() => setSort(s.key)}
                className={`flex shrink-0 items-center gap-1 rounded-full px-2.5 py-[5px] text-[11px] font-medium transition ${
                  active ? 'bg-[#FFF1E6] text-brand' : 'bg-white text-muted shadow-card'
                }`}
              >
                {Icon && <Icon className="h-3 w-3" />}
                {s.label}
              </button>
            );
          })}
        </div>
        {sort !== 'default' && (
          <div className="mt-1.5 px-1 text-[10px] leading-[15px] text-muted">
            按卡片上的「同类过往年化均值」排序
            {noAnnualizedCount > 0 ? `，${noAnnualizedCount} 只暂无可比样本排在最后` : ''}
          </div>
        )}

        {/* 新品列表 */}
        <div className="mt-2.5 space-y-2.5">
          {displayed.map((p) => (
            <IpoCard key={p.id} product={p} today={today} library={library} onOpen={() => setDetailId(p.id)} />
          ))}
          {displayed.length === 0 && (
            <div className="rounded-[12px] bg-white px-4 py-8 text-center text-[12px] text-muted shadow-card">
              当前筛选下没有产品，切到「全部」看看
            </div>
          )}
        </div>

        <p className="mt-3 px-1 text-[10px] leading-[16px] text-[#A3AAB5]">
          以上为各机构官网 / 中国银行官网公开披露信息整理，产品要素以产品说明书为准；过往业绩不代表未来表现，不构成投资建议。
        </p>
      </div>

      {detailProduct && (
        <IpoDetailSheet
          key={detailProduct.id}
          product={detailProduct}
          meta={snapshot.meta}
          library={library}
          today={today}
          onClose={() => setDetailId(null)}
        />
      )}
    </div>
  );
}

function cardCells(p: IpoNewProduct, today: string): { value: string; label: string }[] {
  if (!p.datesConfirmed) {
    return [
      { value: shortDate(p.listingDate ?? p.subscribeStart), label: '上架日期' },
      { value: '待披露', label: '募集 / 成立' },
      { value: p.termText === '以说明书为准' ? '待披露' : p.termText, label: '产品期限' },
    ];
  }
  return [
    { value: `${shortDate(p.subscribeStart)} ~ ${shortDate(p.subscribeEnd)}`, label: '募集期' },
    { value: ipoShortDate(p.establishDate, today), label: '成立日' },
    {
      value: p.maturityDate
        ? ipoShortDate(p.maturityDate, today)
        : p.openType === '日开'
          ? '每日开放'
          : '无固定到期',
      label: p.maturityDate ? '到期日' : '到期',
    },
  ];
}

function IpoCard({
  product: p,
  today,
  library,
  onOpen,
}: {
  product: IpoNewProduct;
  today: string;
  library: Record<string, IpoComparable>;
  onOpen: () => void;
}) {
  const st = getIpoStatus(p, today);
  const pool = resolveComparablePool(p, library);
  const defaults = defaultComparableCodes(p, library)
    .map((code) => library[code])
    .filter((c): c is IpoComparable => Boolean(c));
  const pattern = defaults.length > 0 ? buildIpoPattern(p, defaults) : null;

  return (
    <button
      type="button"
      onClick={onOpen}
      className="block w-full rounded-[12px] bg-white p-3.5 text-left shadow-card transition active:bg-[#FFFBF7]"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <SaleBadge type={p.saleType} />
            <span className="rounded-[3px] bg-[#FFF2E6] px-1.5 py-[1px] text-[10px] font-semibold text-[#EF7A27]">
              {strategyLabel(p.strategy)}
            </span>
            <span className="rounded-[3px] bg-[#F4F5F7] px-1.5 py-[1px] text-[10px] font-medium text-[#6E7785]">
              {p.riskLevel ? `${p.riskLevel} · ` : ''}
              {openTypeText(p.openType)}
            </span>
            <span className="rounded-[3px] bg-[#F1F6FF] px-1.5 py-[1px] text-[10px] font-medium text-[#3B6FE0]">
              {termPillText(p)}
            </span>
          </div>
          <div className="mt-1.5 text-[14px] font-medium leading-[20px] text-ink">{prettyIpoName(p.name)}</div>
          <div className="mt-0.5 text-[10.5px] text-muted">
            {p.code} · {p.manager} · {p.channel}
          </div>
        </div>
        <span className={`shrink-0 rounded-full px-2 py-[3px] text-[10px] font-semibold ${statusPillClass(st)}`}>
          {statusText(st, p)}
        </span>
      </div>

      <div className="mt-2.5 grid grid-cols-3 gap-1 rounded-[8px] bg-[#F8F9FB] px-2.5 py-2">
        {cardCells(p, today).map((c) => (
          <div key={c.label}>
            <div className="text-[11.5px] font-semibold text-ink tabular-nums">{c.value}</div>
            <div className="mt-0.5 text-[10px] text-muted">{c.label}</div>
          </div>
        ))}
      </div>

      <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-[#F0F1F4] pt-2.5">
        {pattern && pattern.mean !== null ? (
          <div className="min-w-0">
            <div className="flex items-baseline gap-1.5">
              <span className="text-[10px] text-muted">同类过往年化均值</span>
              <span className="text-[15px] font-semibold text-brand tabular-nums">{pct(pattern.mean)}</span>
            </div>
            <div className="mt-0.5 truncate text-[10.5px] text-muted">
              两只样本 {pct(pattern.max!)} / {pct(pattern.min!)} · 相差 {pattern.spread!.toFixed(2)} 个百分点
            </div>
          </div>
        ) : (
          <div className="text-[10.5px] text-muted">
            {pool.length > 0 ? '同类样本不足两只，点开查看' : '暂未匹配到同类过往产品'}
          </div>
        )}
        <span className="flex shrink-0 items-center gap-0.5 rounded-full bg-[#FFF3E8] px-2 py-1 text-[10.5px] font-medium text-brand">
          {pool.length > 0 ? '两只对比' : '查看详情'} <ChevronRight className="h-3 w-3" />
        </span>
      </div>
    </button>
  );
}

function Fact({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-[10px] text-muted">{label}</div>
      <div className="mt-0.5 truncate text-[12px] font-medium text-ink tabular-nums">{value}</div>
      {hint && <div className="mt-0.5 truncate text-[9.5px] text-[#A3AAB5]">{hint}</div>}
    </div>
  );
}

function IpoDetailSheet({
  product: p,
  meta,
  library,
  today,
  onClose,
}: {
  product: IpoNewProduct;
  meta: IpoSnapshotMeta;
  library: Record<string, IpoComparable>;
  today: string;
  onClose: () => void;
}) {
  const [selectedCodes, setSelectedCodes] = useState<string[]>(() => defaultComparableCodes(p, library));
  const pool = useMemo(() => resolveComparablePool(p, library), [p, library]);
  const selected = useMemo(
    () =>
      selectedCodes
        .map((code) => library[code])
        .filter((c): c is IpoComparable => Boolean(c)),
    [selectedCodes, library],
  );
  const pattern = useMemo(() => buildIpoPattern(p, selected), [p, selected]);
  const st = getIpoStatus(p, today);

  const toggle = (code: string) => {
    setSelectedCodes((prev) => {
      if (prev.includes(code)) return prev.filter((c) => c !== code);
      if (prev.length >= 2) return [prev[1], code];
      return [...prev, code];
    });
  };

  const redeem = earliestRedeemOf(p);
  const lastStep = p.maturityDate
    ? { label: '到期日', date: p.maturityDate, hint: p.openType === '封闭式' ? '自动到账' : '' }
    : p.openType === '日开'
      ? { label: '每日开放', date: p.establishDate, hint: '成立后每日可赎' }
      : redeem
        ? { label: '最早可赎回', date: redeem, hint: `成立后锁定 ${p.termText}` }
        : { label: '最短持有', date: p.establishDate || p.subscribeEnd, hint: `每笔锁定 ${p.termText}` };
  const steps = [
    { label: '募集开始', date: p.subscribeStart, hint: '' },
    { label: '募集截止', date: p.subscribeEnd, hint: '' },
    { label: '产品成立', date: p.establishDate, hint: '' },
    lastStep,
  ];
  const stats =
    pattern.mean !== null
      ? [
          { label: selected.length >= 2 ? '两只均值' : '所选年化', value: pct(pattern.mean) },
          { label: '较高', value: pct(pattern.max!) },
          { label: '较低', value: pct(pattern.min!) },
        ]
      : [];
  const poolManagers = [...new Set(pool.map((c) => c.manager))];
  const mixedManagers = poolManagers.length > 1;

  return (
    <Sheet open title="新品详情 · 打新分析" onClose={onClose}>
      {/* 标题区 */}
      <div className="flex flex-wrap items-center gap-1.5">
        <SaleBadge type={p.saleType} size="md" />
        <span className="rounded-[3px] bg-[#FFF2E6] px-1.5 py-[2px] text-[10px] font-semibold text-[#EF7A27]">
          {strategyLabel(p.strategy)}
        </span>
        <span className="rounded-[3px] bg-[#F4F5F7] px-1.5 py-[2px] text-[10px] font-medium text-[#6E7785]">
          {p.riskLevel ? `${p.riskLevel} · ` : ''}
          {openTypeText(p.openType)}
        </span>
        <span className="rounded-[3px] bg-[#F1F6FF] px-1.5 py-[2px] text-[10px] font-medium text-[#3B6FE0]">
          {termPillText(p)}
        </span>
        <span className={`ml-auto rounded-full px-2 py-[3px] text-[10px] font-semibold ${statusPillClass(st)}`}>
          {statusText(st, p)}
        </span>
      </div>
      <div className="mt-2 text-[15px] font-semibold leading-[22px] text-ink">{p.name}</div>
      <div className="mt-1 text-[11px] text-muted">
        {p.manager} · {p.channel} · 代码 {p.code}
      </div>

      {/* 发行要素 */}
      <div className="mt-3 rounded-[12px] bg-[#F8F9FB] p-3">
        {p.datesConfirmed ? (
          <>
            <div className="grid grid-cols-2 gap-x-3 gap-y-3">
              <Fact
                label="募集期"
                value={`${shortDate(p.subscribeStart)} ~ ${shortDate(p.subscribeEnd)}`}
                hint={p.subscribeStart === p.subscribeEnd ? '仅售 1 天' : ''}
              />
              <Fact label="成立日" value={p.establishDate} hint="募集结束次日起息" />
              <Fact
                label="到期日"
                value={p.maturityDate ?? (p.openType === '日开' ? '每日开放' : '无固定到期日')}
                hint={p.maturityDate ? undefined : `存续期限 ${p.termText}`}
              />
              <Fact
                label="最早可赎回"
                value={redeem ?? (p.openType === '日开' ? '每日开放' : p.maturityDate ? '到期自动到账' : '—')}
                hint={
                  p.openType === '最短持有期'
                    ? `成立后锁定 ${p.termText}`
                    : p.openType === '日开'
                      ? '成立后每个交易日可赎'
                      : undefined
                }
              />
              <Fact label="起购金额" value={p.minBuy} hint="追加规则以说明书为准" />
              <Fact
                label="风险等级"
                value={p.riskLevel ? `${p.riskLevel} ${riskWord(p.riskLevel)}` : '待披露'}
              />
              <Fact
                label="业绩比较基准"
                value={p.benchmarkText ?? '官网暂未披露'}
                hint={p.benchmarkText ? undefined : '以产品说明书为准'}
              />
              <Fact label="登记编码" value={p.regCode ?? '—'} hint="中国理财网可查验" />
              <Fact label="产品代码" value={p.code} hint={p.manager} />
              <Fact label="管理人 / 渠道" value={p.manager} hint={p.channel} />
            </div>

            {/* 时间轴 */}
            <div className="relative mt-3.5 flex items-start justify-between border-t border-[#ECEEF2] pt-3">
              <div className="absolute left-4 right-4 top-[38px] h-[1px] bg-[#E6E9EE]" />
              {steps.map((s) => {
                const done = today >= s.date;
                const isEstablish = s.label === '产品成立';
                return (
                  <div key={s.label} className="relative z-10 flex flex-1 flex-col items-center text-center">
                    <div className="text-[10.5px] font-semibold text-ink tabular-nums">{ipoShortDate(s.date, today)}</div>
                    <span
                      className={`mt-1.5 h-[11px] w-[11px] rounded-full border-2 ${
                        isEstablish
                          ? 'border-brand bg-brand'
                          : done
                            ? 'border-[#FFB27A] bg-[#FFB27A]'
                            : 'border-[#D9DDE4] bg-white'
                      }`}
                    />
                    <div className={`mt-1 text-[10px] ${done ? 'text-ink' : 'text-muted'}`}>{s.label}</div>
                    {s.hint && <div className="mt-0.5 text-[9.5px] text-[#A3AAB5]">{s.hint}</div>}
                  </div>
                );
              })}
            </div>
          </>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-x-3 gap-y-3">
              <Fact
                label="上架日期"
                value={shortDate(p.listingDate ?? p.subscribeStart)}
                hint="中行代销净值列表首现"
              />
              <Fact label="募集期" value="待披露" hint="以中行 App / 说明书为准" />
              <Fact label="成立日" value="待披露" hint="以中行 App / 说明书为准" />
              <Fact
                label="产品期限"
                value={p.termText === '以说明书为准' ? '待披露' : p.termText}
                hint={p.openType === '其他' ? undefined : openTypeText(p.openType)}
              />
              <Fact label="起购金额" value={p.minBuy} />
              <Fact label="风险等级" value="待披露" hint="以中行 App 为准" />
              <Fact
                label="业绩比较基准"
                value={p.benchmarkText ?? '官网暂未披露'}
                hint={p.benchmarkText ? undefined : '以产品说明书为准'}
              />
              <Fact label="登记编码" value={p.regCode ?? '以说明书为准'} hint="中国理财网可查验" />
              <Fact label="产品代码" value={p.code} hint={p.manager} />
              <Fact label="管理人 / 渠道" value={p.manager} hint={p.channel} />
            </div>
            <div className="mt-3 rounded-[9px] border border-dashed border-[#FFD9BC] bg-[#FFFBF6] px-2.5 py-2 text-[10.5px] leading-[16px] text-[#8A6A4E]">
              该产品由「{p.manager}」发行、中国银行代销，是从中国银行官网「代销理财产品净值」列表中发现的新上架记录（
              {shortDate(p.listingDate ?? p.subscribeStart)} 首现）。官网公开页尚未披露募集期、成立日与风险等级，购买前请以中国银行
              App 产品详情页 / 产品说明书为准。
            </div>
          </>
        )}
      </div>

      {/* 选两只过往同类产品 */}
      <div className="mt-4 flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[#FFF2E6] text-[11px] font-bold text-brand">1</span>
          选两只过往同类产品
        </div>
        <span className="text-[11px] text-muted">
          已选 <span className="font-semibold text-brand">{selected.length}</span>/2
        </span>
      </div>
      <p className="mt-1 text-[10.5px] leading-[16px] text-muted">
        {pool.length > 0 ? (
          <>
            按同策略「{strategyLabel(p.strategy)}」与期限接近匹配，样本来自 {poolManagers.join('、')} 官网公开披露的“成立以来年化”
            {mixedManagers ? '；跨理财子样本仅作同类横向参考' : ''}。选满 2 只后再点第 3 只，会自动替换先选的一只。
          </>
        ) : (
          <>暂未匹配到同策略「{strategyLabel(p.strategy)}」的过往产品，可换看其他新品。</>
        )}
      </p>

      <div className="mt-2 space-y-2">
        {pool.map((c) => {
          const idx = selectedCodes.indexOf(c.code);
          const isSelected = idx >= 0;
          const verdict = benchmarkVerdict(c);
          return (
            <div
              key={c.code}
              role="button"
              tabIndex={0}
              onClick={() => toggle(c.code)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  toggle(c.code);
                }
              }}
              className={`flex cursor-pointer items-center gap-2.5 rounded-[10px] border p-2.5 transition ${
                isSelected ? 'border-brand bg-[#FFF8F2]' : 'border-[#EEF0F3] bg-white'
              }`}
            >
              <span
                className={`flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${
                  isSelected ? 'bg-brand text-white' : 'border border-[#D5DAE1] bg-white text-transparent'
                }`}
              >
                {isSelected ? idx + 1 : '·'}
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-[12px] font-medium leading-[17px] text-ink">{prettyIpoName(c.name)}</div>
                <div className="mt-0.5 text-[10px] leading-[15px] text-muted">
                  {c.manager} · {c.termText} · {c.riskLevel} · 成立 {c.establishDate} · 披露 {runDays(c)} 天
                </div>
                <div className="mt-0.5 flex items-center gap-1.5 text-[9.5px] text-[#A3AAB5]">
                  <span>
                    区间 {c.periodStart} ~ {c.periodEnd}
                  </span>
                  <a
                    href={c.sourceUrl}
                    target="_blank"
                    rel="noreferrer"
                    onClick={(e) => e.stopPropagation()}
                    className="shrink-0 font-medium text-brand underline-offset-2 active:underline"
                  >
                    官网原文
                  </a>
                </div>
              </div>
              <div className="shrink-0 text-right">
                <div className="text-[17px] font-bold leading-[22px] text-brand tabular-nums">{pct(c.annualized)}</div>
                <div className="text-[9.5px] text-muted">成立以来年化</div>
                {verdict && (
                  <div
                    className={`mt-0.5 text-[9.5px] font-medium ${
                      verdict === 'above' ? 'text-up' : verdict === 'below' ? 'text-down' : 'text-muted'
                    }`}
                  >
                    {verdict === 'above' ? '高于基准上沿' : verdict === 'below' ? '低于基准下沿' : '基准区间内'}
                  </div>
                )}
              </div>
            </div>
          );
        })}
        {pool.length === 0 && (
          <div className="rounded-[10px] border border-dashed border-[#E3E7EC] px-3 py-4 text-center text-[11px] text-muted">
            该产品暂未匹配到同策略过往产品，无法生成对比规律
          </div>
        )}
      </div>

      {/* 规律总结 */}
      <div className="mt-4 flex items-center gap-1.5 text-[13px] font-semibold text-ink">
        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[#FFF2E6] text-[11px] font-bold text-brand">2</span>
        规律总结
        <span className="ml-1 text-[10px] font-normal text-muted">随所选样本实时重算</span>
      </div>

      <div className="mt-2 rounded-[12px] border border-[#FFE4CE] bg-gradient-to-b from-[#FFFBF6] to-white p-3">
        {stats.length > 0 && (
          <div className="grid grid-cols-3 gap-2">
            {stats.map((s, i) => (
              <div key={s.label} className={`rounded-[8px] px-2 py-2 text-center ${i === 0 ? 'bg-[#FFF1E6]' : 'bg-[#F8F9FB]'}`}>
                <div className={`text-[15px] font-bold leading-[20px] tabular-nums ${i === 0 ? 'text-brand' : 'text-ink'}`}>
                  {s.value}
                </div>
                <div className="text-[9.5px] text-muted">{s.label}</div>
              </div>
            ))}
          </div>
        )}

        {selected.length > 0 && (
          <div className="mt-3 space-y-2">
            {selected.map((c) => {
              const max = Math.max(...selected.map((x) => x.annualized), 0.01);
              const isTop = c.annualized === max;
              return (
                <div key={c.code}>
                  <div className="flex items-center justify-between gap-2 text-[10.5px]">
                    <span className="truncate text-ink">
                      <span className="mr-1 rounded-[3px] bg-white px-1 py-[1px] text-[9.5px] text-muted ring-1 ring-[#EEF0F3]">
                        {c.termText}
                      </span>
                      {prettyIpoName(c.name)}
                    </span>
                    <span className="shrink-0 font-semibold text-brand tabular-nums">{pct(c.annualized)}</span>
                  </div>
                  <div className="mt-1 h-[6px] overflow-hidden rounded-full bg-[#F1F3F6]">
                    <div
                      className="h-full rounded-full transition-all"
                      style={{
                        width: `${Math.max(8, (c.annualized / max) * 100)}%`,
                        background: isTop ? 'linear-gradient(90deg,#FF9A44,#FF5D1C)' : '#FFC79F',
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <div className={`${stats.length > 0 || selected.length > 0 ? 'mt-3 border-t border-[#F3E7DC] pt-2.5' : ''} space-y-2.5`}>
          {pattern.bullets.map((b) => {
            const Icon =
              b.key === 'return'
                ? TrendingUp
                : b.key === 'term'
                  ? CalendarDays
                  : b.key === 'bench'
                    ? Target
                    : b.key === 'sample'
                      ? Clock3
                      : Sparkles;
            return (
              <div key={b.key} className="flex gap-2">
                <span className="mt-[1px] flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[5px] bg-[#FFF2E6] text-brand">
                  <Icon className="h-[11px] w-[11px]" />
                </span>
                <div className="min-w-0 text-[11px] leading-[17px]">
                  <span className="font-semibold text-ink">{b.title}：</span>
                  <span className="text-[#5E6674]">{b.text}</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* 底部操作与免责声明 */}
      <div className="mt-3 grid grid-cols-2 gap-2">
        <a
          href={p.sourceUrl}
          target="_blank"
          rel="noreferrer"
          className="flex h-[36px] items-center justify-center gap-1.5 rounded-[9px] bg-gradient-to-r from-[#FF9A42] to-[#FF5D1C] text-[12px] font-medium text-white active:opacity-90"
        >
          {p.datesConfirmed ? '官网产品页原文' : '中行代销净值列表'} <ExternalLink className="h-3.5 w-3.5" />
        </a>
        <a
          href={meta.regulatorUrl}
          target="_blank"
          rel="noreferrer"
          className="flex h-[36px] items-center justify-center gap-1.5 rounded-[9px] bg-[#FFF3E8] text-[12px] font-medium text-brand active:opacity-80"
        >
          中国理财网查验 <ExternalLink className="h-3.5 w-3.5" />
        </a>
      </div>

      <p className="mt-2.5 text-[10px] leading-[16px] text-[#A3AAB5]">
        数据来源：{meta.sourceName}（{meta.isLive ? '实时抓取' : `快照抓取于 ${formatCapturedAt(meta.capturedAt)}`}）。
        {p.datesConfirmed
          ? `同类年化取自各理财子官网“过往业绩”公开披露，披露日 ${pool[0]?.periodEnd ?? p.establishDate}，`
          : '该产品仅从中国银行代销净值列表发现上架，募集期/成立日以中行 App 为准，'}
        非新品收益承诺。理财产品过往业绩不代表未来表现，不等于实际收益，不构成投资建议；请以产品说明书为准。
      </p>
    </Sheet>
  );
}
