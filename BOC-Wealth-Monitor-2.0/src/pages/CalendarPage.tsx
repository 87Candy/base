import { useMemo } from 'react';
import { CalendarClock, CheckCircle2, Clock3 } from 'lucide-react';
import { useStore } from '../services/store';
import { daysBetween, fmtNav, shortDate, todayISO } from '../lib/format';
import { productMeta } from '../lib/productDisplay';

export function CalendarPage() {
  const { db } = useStore();
  const today = todayISO();

  const maturityRows = useMemo(
    () =>
      db.products
        .filter((p) => p.maturityDate)
        .map((p) => ({
          product: p,
          daysLeft: daysBetween(today, p.maturityDate!),
        }))
        .sort((a, b) => a.daysLeft - b.daysLeft),
    [db.products, today],
  );

  const navRows = useMemo(() => {
    const latest = new Map<string, { date: string; nav: number; tenThousandYield: number | null }>();
    for (const n of db.navHistory) {
      const cur = latest.get(n.productId);
      if (!cur || n.date > cur.date) {
        latest.set(n.productId, { date: n.date, nav: n.nav, tenThousandYield: n.tenThousandYield });
      }
    }
    return db.products
      .map((p) => ({ product: p, update: latest.get(p.id) }))
      .filter((r) => r.update)
      .sort((a, b) => (b.update!.date.localeCompare(a.update!.date)));
  }, [db.navHistory, db.products]);

  return (
    <div className="no-scrollbar flex-1 overflow-y-auto px-2.5 pb-[104px] pt-2.5">
      <div className="mb-3 rounded-[12px] bg-white px-3.5 py-3 shadow-card">
        <div className="flex items-center gap-2 text-[14px] font-semibold text-ink">
          <CalendarClock className="h-4 w-4 text-brand" />
          <span>到期与净值更新日历</span>
        </div>
        <div className="mt-1 text-[11px] text-muted">
          今日 {today} · 共 {maturityRows.length + navRows.length} 条提醒与更新记录
        </div>
      </div>

      <div className="mb-2 px-1 text-[12px] font-semibold text-ink">持有期 / 最早可赎回日</div>
      <div className="overflow-hidden rounded-[12px] bg-white shadow-card">
        {maturityRows.map(({ product, daysLeft }) => (
          <div
            key={product.id}
            className="flex items-center gap-2.5 border-b border-[#F2F3F6] px-3.5 py-3 last:border-0"
          >
            <span
              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] ${
                daysLeft < 0
                  ? 'bg-[#F3EEFF] text-[#8B5CF6]'
                  : daysLeft <= 14
                    ? 'bg-[#FFF1E6] text-brand'
                    : 'bg-[#F4F5F7] text-muted'
              }`}
            >
              {daysLeft < 0 ? <CheckCircle2 className="h-4 w-4" /> : <Clock3 className="h-4 w-4" />}
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] font-medium text-ink">{product.name}</div>
              <div className="mt-0.5 text-[11px] text-muted">
                {[productMeta(product).channel, productMeta(product).code].filter(Boolean).join(' · ')}
              </div>
            </div>
            <div className="shrink-0 text-right">
              <div className="text-[12px] font-semibold text-ink tabular-nums">
                {shortDate(product.maturityDate)}
              </div>
              <div className="text-[10px] text-muted">
                {daysLeft < 0 ? `已过可赎日 ${-daysLeft} 天` : daysLeft === 0 ? '今日可赎回' : `可赎还剩 ${daysLeft} 天`}
              </div>
            </div>
          </div>
        ))}
      </div>

      <div className="mb-2 mt-4 px-1 text-[12px] font-semibold text-ink">最新净值更新记录</div>
      <div className="overflow-hidden rounded-[12px] bg-white shadow-card">
        {navRows.map(({ product, update }) => (
          <div
            key={product.id}
            className="flex items-center justify-between gap-2 border-b border-[#F2F3F6] px-3.5 py-2.5 last:border-0"
          >
            <div className="min-w-0">
              <div className="truncate text-[12px] font-medium text-ink">{product.name}</div>
              <div className="text-[10px] text-muted">
                {product.code} · 更新于 {update!.date}
              </div>
            </div>
            <div className="shrink-0 text-right">
              <div className="text-[12px] font-semibold text-ink tabular-nums">
                {fmtNav(update!.nav)}
              </div>
              <div className="text-[10px] text-up tabular-nums">
                万收 {update!.tenThousandYield?.toFixed(4) ?? '--'}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
