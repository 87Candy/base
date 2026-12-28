import { ChevronRight } from 'lucide-react';
import type { Holding, Product } from '../types';
import { fmtMoney, fmtNav, fmtPercent, fmtYield, shortDate } from '../lib/format';
import { trendClass } from '../lib/calc';
import { productMeta } from '../lib/productDisplay';

function Metric({
  label,
  value,
  tone = 'ink',
}: {
  label: string;
  value: string;
  tone?: 'up' | 'down' | 'ink';
}) {
  return (
    <div className="min-w-0">
      <div
        className={`truncate text-[13px] font-semibold leading-[18px] tabular-nums ${
          tone === 'up' ? 'text-up' : tone === 'down' ? 'text-down' : 'text-ink'
        }`}
      >
        {value}
      </div>
      <div className="mt-[3px] truncate text-[10px] leading-[14px] text-muted">{label}</div>
    </div>
  );
}

function toneOf(v: number | null | undefined): 'up' | 'down' | 'ink' {
  if (v === null || v === undefined || v === 0) return 'ink';
  return v > 0 ? 'up' : 'down';
}

export function HoldingCard({
  product,
  holding,
  onClick,
}: {
  product: Product;
  holding: Holding;
  onClick: () => void;
}) {
  const isHold = holding.status === 'hold';
  const annualPending = Boolean(holding.buyDateEstimated);
  const meta = productMeta(product);
  return (
    <button
      type="button"
      onClick={onClick}
      className="block w-full rounded-[12px] bg-white px-3.5 pb-2.5 pt-3 text-left shadow-card transition active:scale-[0.995]"
    >
      {/* 第一行：状态标签 + 持仓市值 */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex shrink-0 items-center gap-1.5 pt-[1px]">
          <span
            className={`flex h-[19px] w-[19px] items-center justify-center rounded-[4px] text-[12px] font-medium leading-none text-white ${
              isHold ? 'bg-[#8B5CF6]' : 'bg-[#FF7A2E]'
            }`}
          >
            {isHold ? '持' : '赎'}
          </span>
          <span className="rounded-[4px] bg-[#F1F2F5] px-1.5 py-[2px] text-[10px] leading-none text-[#9AA1AE]">
            {product.extraTag ?? '无'}
          </span>
        </div>
        <div className="text-right">
          <div className="text-[17px] font-semibold leading-[21px] text-ink tabular-nums">
            {fmtMoney(holding.currentValue)}
          </div>
          <div className="mt-[2px] text-[10px] leading-[13px] text-muted">持仓市值</div>
        </div>
      </div>

      {/* 产品名称 */}
      <div className="mt-[7px] flex items-center gap-1">
        <span className="truncate text-[14px] font-medium leading-[20px] text-ink">
          {product.name}
        </span>
        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[#C8CDD6]" />
      </div>

      {/* 风险等级 + 渠道/代码/日期 */}
      <div className="mt-[6px] flex items-center gap-1.5 text-[11px] leading-[16px] text-muted">
        <span className="shrink-0 rounded-[3px] bg-[#FFF2E6] px-1.5 py-[1px] text-[10px] font-semibold text-[#EF7A27]">
          {product.riskLevel}
        </span>
        <span
          className="truncate"
          title={[meta.channel, meta.code].filter(Boolean).join(' · ')}
        >
          {meta.channel && `${meta.channel} · `}
          <span className={meta.missingCode ? 'text-brand' : undefined}>{meta.code}</span> ·{' '}
          <span className={product.maturityDate ? 'text-brand' : undefined}>
            {product.maturityDate ? `可赎 ${product.maturityDate}` : `净值 ${shortDate(product.navDate)}`}
          </span>
        </span>
      </div>

      {/* 五列核心指标 */}
      <div className="mt-[10px] grid grid-cols-5 items-start gap-1 border-t border-[#F0F1F4] pt-[9px]">
        <Metric
          label={annualPending ? '年化待确认' : '持仓年化'}
          value={annualPending ? '--' : fmtPercent(holding.holdAnnualized)}
          tone={annualPending ? 'ink' : toneOf(holding.holdAnnualized)}
        />
        <Metric label="7日" value={fmtPercent(product.yield7d)} tone={toneOf(product.yield7d)} />
        <Metric label="14日" value={fmtPercent(product.yield14d)} tone={toneOf(product.yield14d)} />
        <Metric label="最新净值" value={fmtNav(product.navLatest)} tone="ink" />
        <div className="min-w-0">
          <div
            className={`truncate text-[13px] font-semibold leading-[18px] tabular-nums ${trendClass(
              product.tenThousandYield ?? 0,
            )}`}
          >
            {fmtYield(product.tenThousandYield)}
          </div>
          <div className="mt-[3px] truncate text-[10px] leading-[14px] text-muted">
            万收 {shortDate(product.navDate)}
          </div>
        </div>
      </div>
    </button>
  );
}
