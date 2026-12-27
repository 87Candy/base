import { useMemo, useState } from 'react';
import { ArrowDownWideNarrow, ArrowUpNarrowWide, Search, Star, TrendingUp } from 'lucide-react';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, XAxis, YAxis } from 'recharts';
import type { Product } from '../types';
import { useStore } from '../services/store';
import { Sheet } from '../components/Sheet';
import { fmtNav, fmtPercent, shortDate } from '../lib/format';
import { trendClass } from '../lib/calc';
import { productMeta } from '../lib/productDisplay';

type SortKey = 'default' | 'annualized_desc' | 'annualized_asc';

const SORTS: { key: SortKey; label: string }[] = [
  { key: 'default', label: '默认' },
  { key: 'annualized_desc', label: '年化↓ 高→低' },
  { key: 'annualized_asc', label: '年化↑ 低→高' },
];

function annualizedOf(p: Product): number | null {
  return typeof p.yield7d === 'number' && Number.isFinite(p.yield7d) ? p.yield7d : null;
}

export function ProductsPage() {
  const { db, toggleWatchlist, showToast } = useStore();
  const [keyword, setKeyword] = useState('');
  const [sort, setSort] = useState<SortKey>('default');
  const [trendId, setTrendId] = useState<string | null>(null);

  const rows = useMemo(() => {
    const k = keyword.trim().toLowerCase();
    const list = db.products.filter(
      (p) => !k || `${p.name} ${p.code} ${p.channel}`.toLowerCase().includes(k),
    );
    if (sort === 'default') return list;
    // 按 7 日年化排序；没有 7 日年化的产品无论升降序都排在最后
    return list
      .map((p, index) => ({ p, index, v: annualizedOf(p) }))
      .sort((a, b) => {
        if (a.v === null && b.v === null) return a.index - b.index;
        if (a.v === null) return 1;
        if (b.v === null) return -1;
        if (a.v !== b.v) return sort === 'annualized_desc' ? b.v - a.v : a.v - b.v;
        return a.index - b.index;
      })
      .map((x) => x.p);
  }, [db.products, keyword, sort]);

  const trendProduct = db.products.find((p) => p.id === trendId);
  const trendHistory = db.navHistory
    .filter((n) => n.productId === trendId)
    .sort((a, b) => a.date.localeCompare(b.date));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 bg-white px-3 py-2 shadow-[0_1px_3px_rgba(0,0,0,0.03)]">
        <div className="flex h-[32px] items-center gap-1.5 rounded-full bg-[#F4F5F7] px-3">
          <Search className="h-3.5 w-3.5 text-[#A0A7B3]" />
          <input
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜索公开产品 / 代码 / 渠道"
            className="w-full bg-transparent text-[12px] outline-none placeholder:text-[#A8AFBA]"
          />
        </div>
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
                className={`flex shrink-0 items-center gap-1 rounded-full px-2.5 py-[3px] text-[11px] ${
                  active ? 'bg-[#FFF1E6] font-medium text-brand' : 'bg-[#F4F5F7] text-[#7E8694]'
                }`}
              >
                {Icon && <Icon className="h-3 w-3" />}
                {s.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="no-scrollbar flex-1 overflow-y-auto px-2.5 pb-[104px] pt-2.5">
        <div className="mb-2 px-1 text-[11px] text-muted">
          公开产品库（{rows.length}）· 自选 {db.watchlist.length} 个 · 数据来源：本地缓存
          {sort !== 'default'
            ? ` · 按 7 日年化${sort === 'annualized_desc' ? '从高到低' : '从低到高'}`
            : ''}
        </div>
        <div className="space-y-2.5">
          {rows.map((p) => {
            const watched = db.watchlist.includes(p.id);
            return (
              <div key={p.id} className="rounded-[12px] bg-white p-3.5 shadow-card">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[14px] font-medium text-ink">{p.name}</div>
                    <div className="mt-1 flex items-center gap-1.5 text-[11px] text-muted">
                      <span className="rounded-[3px] bg-[#FFF2E6] px-1.5 py-[1px] text-[10px] font-semibold text-[#EF7A27]">
                        {p.riskLevel}
                      </span>
                      <span className="truncate">
                        {[productMeta(p).channel, productMeta(p).code].filter(Boolean).join(' · ')}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      void toggleWatchlist(p.id);
                      showToast(watched ? '已取消自选' : '已加入自选');
                    }}
                    aria-label="自选"
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${
                      watched ? 'bg-[#FFF1E6] text-brand' : 'bg-[#F4F5F7] text-[#A0A7B3]'
                    }`}
                  >
                    <Star className="h-4 w-4" fill={watched ? 'currentColor' : 'none'} />
                  </button>
                </div>
                <div className="mt-2.5 grid grid-cols-4 gap-1 border-t border-[#F0F1F4] pt-2.5 text-center">
                  <div>
                    <div className="text-[13px] font-semibold text-ink tabular-nums">{fmtNav(p.navLatest)}</div>
                    <div className="text-[10px] text-muted">最新净值</div>
                  </div>
                  <div>
                    <div className={`text-[13px] font-semibold tabular-nums ${trendClass(p.yield7d)}`}>
                      {fmtPercent(p.yield7d)}
                    </div>
                    <div className="text-[10px] text-muted">7日</div>
                  </div>
                  <div>
                    <div className={`text-[13px] font-semibold tabular-nums ${trendClass(p.yield14d)}`}>
                      {fmtPercent(p.yield14d)}
                    </div>
                    <div className="text-[10px] text-muted">14日</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setTrendId(p.id)}
                    className="flex flex-col items-center justify-center rounded-[6px] bg-[#FFF6EE] text-brand"
                  >
                    <TrendingUp className="h-3.5 w-3.5" />
                    <span className="text-[10px]">走势</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <Sheet open={Boolean(trendProduct)} title="净值走势" onClose={() => setTrendId(null)}>
        {trendProduct && (
          <>
            <div className="text-[13px] font-medium text-ink">{trendProduct.name}</div>
            <div className="mt-0.5 text-[11px] text-muted">
              {[productMeta(trendProduct).channel, productMeta(trendProduct).code, `净值日 ${trendProduct.navDate}`]
                .filter(Boolean)
                .join(' · ')}
            </div>
            <div className="mt-3 h-[200px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={trendHistory} margin={{ top: 6, right: 6, left: 6, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#F0F1F4" vertical={false} />
                  <XAxis
                    dataKey="date"
                    tickFormatter={shortDate}
                    tick={{ fontSize: 10, fill: '#9AA1AE' }}
                    axisLine={false}
                    tickLine={false}
                    minTickGap={28}
                  />
                  <YAxis hide domain={['dataMin - 0.0005', 'dataMax + 0.0005']} />
                  <Line
                    type="monotone"
                    dataKey="nav"
                    stroke="#FF7426"
                    strokeWidth={2}
                    dot={false}
                    isAnimationActive={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </>
        )}
      </Sheet>
    </div>
  );
}
