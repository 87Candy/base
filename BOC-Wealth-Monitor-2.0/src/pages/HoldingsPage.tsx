import { useMemo, useState } from 'react';
import { ArrowDownWideNarrow, LogIn, RefreshCw, Search, SlidersHorizontal, TriangleAlert } from 'lucide-react';
import type { Holding, Product } from '../types';
import { useStore } from '../services/store';
import { isCloudHosting } from '../services/cloud';
import { hasRealHoldings } from '../data/mock';
import { HoldingCard } from '../components/HoldingCard';

type SortKey = 'value' | 'annualized' | 'default';
type FilterKey = 'all' | 'hold' | 'redeem';

export function HoldingsPage({ onSelect }: { onSelect: (productId: string) => void }) {
  const { db, syncPublicData, cloudChecked, cloudUser, cloudBusyLogin, signInCloud } = useStore();
  const [keyword, setKeyword] = useState('');
  const [sort, setSort] = useState<SortKey>('default');
  const [filter, setFilter] = useState<FilterKey>('all');
  const [refreshing, setRefreshing] = useState(false);

  const rows = useMemo(() => {
    const list: { product: Product; holding: Holding }[] = [];
    for (const h of db.holdings) {
      const p = db.products.find((x) => x.id === h.productId);
      if (!p) continue;
      if (filter !== 'all' && h.status !== filter) continue;
      const k = keyword.trim().toLowerCase();
      if (k && !`${p.name} ${p.code} ${p.channel}`.toLowerCase().includes(k)) continue;
      list.push({ product: p, holding: h });
    }
    if (sort === 'value') list.sort((a, b) => b.holding.currentValue - a.holding.currentValue);
    if (sort === 'annualized')
      list.sort((a, b) => {
        // 买入日期待确认的年化不可靠，排到最后
        const av = a.holding.buyDateEstimated ? -Infinity : a.holding.holdAnnualized;
        const bv = b.holding.buyDateEstimated ? -Infinity : b.holding.holdAnnualized;
        return bv - av;
      });
    return list;
  }, [db.holdings, db.products, keyword, sort, filter]);

  const totalValue = rows.reduce((sum, r) => sum + r.holding.currentValue, 0);
  // 本机只有初始示例数据（还没录入自己的持仓）
  const sampleOnly = db.holdings.length > 0 && !hasRealHoldings(db);
  const cloudHost = isCloudHosting();

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await syncPublicData();
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* 轻量工具条：搜索 + 排序 + 筛选 */}
      <div className="shrink-0 bg-white px-3 pb-2 pt-2 shadow-[0_1px_3px_rgba(0,0,0,0.03)]">
        <div className="flex items-center gap-2">
          <div className="flex h-[32px] flex-1 items-center gap-1.5 rounded-full bg-[#F4F5F7] px-3">
            <Search className="h-3.5 w-3.5 shrink-0 text-[#A0A7B3]" />
            <input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="搜索产品名 / 代码"
              className="w-full bg-transparent text-[12px] text-ink outline-none placeholder:text-[#A8AFBA]"
            />
          </div>
          <button
            type="button"
            onClick={handleRefresh}
            aria-label="刷新数据"
            className="flex h-[32px] w-[32px] shrink-0 items-center justify-center rounded-full bg-[#F4F5F7] text-[#6B7280] active:bg-[#E9EBEF]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
        </div>
        <div className="mt-2 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {(
            [
              { key: 'default', label: '默认' },
              { key: 'value', label: '按市值' },
              { key: 'annualized', label: '按年化' },
            ] as { key: SortKey; label: string }[]
          ).map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setSort(item.key)}
              className={`flex shrink-0 items-center gap-1 rounded-full px-2.5 py-[3px] text-[11px] ${
                sort === item.key
                  ? 'bg-[#FFF1E6] font-medium text-brand'
                  : 'bg-[#F4F5F7] text-[#7E8694]'
              }`}
            >
              {item.key !== 'default' && <ArrowDownWideNarrow className="h-3 w-3" />}
              {item.label}
            </button>
          ))}
          <span className="mx-0.5 h-3 w-px bg-[#E5E7EB]" />
          {(
            [
              { key: 'all', label: '全部' },
              { key: 'hold', label: '持有' },
              { key: 'redeem', label: '可赎回' },
            ] as { key: FilterKey; label: string }[]
          ).map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setFilter(item.key)}
              className={`flex shrink-0 items-center gap-1 rounded-full px-2.5 py-[3px] text-[11px] ${
                filter === item.key
                  ? 'bg-[#F3EEFF] font-medium text-[#8B5CF6]'
                  : 'bg-[#F4F5F7] text-[#7E8694]'
              }`}
            >
              {item.key === 'all' && <SlidersHorizontal className="h-3 w-3" />}
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <div className="no-scrollbar flex-1 overflow-y-auto px-2.5 pb-[104px] pt-2.5">
        {cloudChecked && sampleOnly && (
          <div className="mb-2.5 rounded-[12px] border border-[#FFD8B8] bg-[#FFF6EC] px-3 py-2.5">
            <div className="flex items-start gap-2">
              <TriangleAlert className="mt-[1px] h-4 w-4 shrink-0 text-brand" />
              <div className="min-w-0 flex-1">
                <div className="text-[12px] font-semibold text-[#9A4A12]">
                  {cloudUser
                    ? '云端暂无持仓数据，当前显示的是示例数据'
                    : '当前显示的是示例数据，不是你的持仓'}
                </div>
                <div className="mt-0.5 text-[11px] leading-[16px] text-[#A8622F]">
                  {cloudUser
                    ? '录入你的第一只持仓后，示例数据会自动清除并备份到你的云端账号。'
                    : cloudHost
                      ? '登录 WorkBuddy 账号后会自动载入你云端的持仓；若你已在手机上录过数据，请在那台手机的同一个链接里登录。'
                      : '这是免登录分享版，数据只存在本机浏览器、不会同步到云端。要同步自己的持仓，请用发布者给你的专属登录链接打开并登录。'}
                </div>
                {!cloudUser && cloudHost && (
                  <button
                    type="button"
                    onClick={() => void signInCloud()}
                    disabled={cloudBusyLogin}
                    className="mt-2 inline-flex h-[32px] items-center gap-1.5 rounded-[8px] bg-brand px-3 text-[12px] font-medium text-white disabled:opacity-70"
                  >
                    <LogIn className="h-3.5 w-3.5" />
                    {cloudBusyLogin ? '正在前往 WorkBuddy 授权…' : '登录并载入我的持仓'}
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
        {cloudChecked && !cloudUser && cloudHost && !sampleOnly && (
          <button
            type="button"
            onClick={() => void signInCloud()}
            className="mb-2.5 flex w-full items-center justify-between rounded-[10px] bg-[#FFF6EC] px-3 py-2 text-left text-[11px] text-[#9A4A12]"
          >
            <span>未登录 · 当前数据只保存在本机，登录后自动同步到云端</span>
            <span className="ml-2 shrink-0 font-medium text-brand">去登录</span>
          </button>
        )}
        <div className="mb-2 flex items-center justify-between px-1 text-[11px] text-muted">
          <span>共 {rows.length} 个持仓</span>
          <span>
            合计市值 <b className="font-semibold text-ink tabular-nums">{totalValue.toFixed(2)}</b>
          </span>
        </div>
        <div className="space-y-2.5">
          {rows.map(({ product, holding }) => (
            <HoldingCard
              key={holding.id}
              product={product}
              holding={holding}
              onClick={() => onSelect(product.id)}
            />
          ))}
        </div>
        {rows.length === 0 && (
          <div className="py-16 text-center text-[13px] text-muted">暂无符合条件的持仓</div>
        )}
      </div>
    </div>
  );
}
