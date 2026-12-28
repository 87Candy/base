import { useEffect, useMemo, useState } from 'react';
import type { Holding, Product } from '../types';
import { Sheet } from '../components/Sheet';
import { useStore } from '../services/store';
import { calcHoldAnnualized, calcHoldDays, calcMarketValue, sharesFromAmount, trendClass } from '../lib/calc';
import { fmtMoney, fmtPercent, todayISO } from '../lib/format';

export interface HoldingPrefill {
  name?: string;
  code?: string;
  channel?: string;
  shares?: number;
  currentValue?: number;
  costAmount?: number;
  buyNav?: number;
  buyDate?: string;
  buyDateEstimated?: boolean;
  buyNavEstimated?: boolean;
  holdAnnualized?: number;
  navLatest?: number;
  navDate?: string;
  yield7d?: number | null;
  yield14d?: number | null;
  tenThousandYield?: number | null;
  status?: 'hold' | 'redeem';
  maturityDate?: string;
  profit?: number;
  profitRate?: number;
  ocr?: boolean;
}

const CUSTOM_PRODUCT = '__custom__';

const Field = ({
  label,
  value,
  onChange,
  type = 'number',
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  placeholder?: string;
}) => (
  <label className="block">
    <span className="mb-1 block text-[11px] text-muted">{label}</span>
    <input
      type={type}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      className="h-[36px] w-full rounded-[8px] border border-[#E7E9EE] bg-[#FAFBFC] px-2.5 text-[13px] text-ink outline-none focus:border-brand"
    />
  </label>
);

export function AddHoldingSheet({
  open,
  onClose,
  prefill,
}: {
  open: boolean;
  onClose: () => void;
  prefill?: HoldingPrefill | null;
}) {
  const { db, addHolding, showToast } = useStore();
  const [productId, setProductId] = useState('');
  const [customName, setCustomName] = useState('');
  const [customCode, setCustomCode] = useState('');
  const [channel, setChannel] = useState('');
  const [inputMode, setInputMode] = useState<'shares' | 'amount'>('shares');
  const [shares, setShares] = useState('');
  const [amount, setAmount] = useState('');
  const [buyNav, setBuyNav] = useState('1.000000');
  const [buyDate, setBuyDate] = useState(todayISO());
  const [buyDateTouched, setBuyDateTouched] = useState(false);
  const [status, setStatus] = useState<'hold' | 'redeem'>('hold');
  const [navLatest, setNavLatest] = useState('');
  const [yield7d, setYield7d] = useState('');
  const [yield14d, setYield14d] = useState('');
  const [tenThousandYield, setTenThousandYield] = useState('');
  const [maturityDate, setMaturityDate] = useState('');

  useEffect(() => {
    if (!open) return;
    const matched = prefill?.code
      ? db.products.find((p) => p.code === prefill.code)
      : undefined;
    setProductId(matched?.id ?? (prefill ? CUSTOM_PRODUCT : db.products[0]?.id ?? CUSTOM_PRODUCT));
    setCustomName(prefill?.name ?? '');
    setCustomCode(prefill?.code ?? '');
    setChannel(prefill?.channel ?? '');
    const hasShares = prefill?.shares !== undefined && prefill.shares > 0;
    setShares(hasShares ? String(prefill.shares) : '');
    setAmount(
      prefill?.costAmount !== undefined
        ? String(prefill.costAmount)
        : prefill?.currentValue !== undefined
          ? String(prefill.currentValue)
          : '',
    );
    setInputMode(hasShares || prefill?.currentValue === undefined ? 'shares' : 'amount');
    setBuyNav(prefill?.buyNav ? String(prefill.buyNav) : '1.000000');
    setBuyDate(prefill?.buyDate ?? todayISO());
    setBuyDateTouched(false);
    setStatus(prefill?.status ?? 'hold');
    setNavLatest(prefill?.navLatest ? String(prefill.navLatest) : '');
    setYield7d(
      prefill?.yield7d !== undefined && prefill.yield7d !== null ? String(prefill.yield7d) : '',
    );
    setYield14d(
      prefill?.yield14d !== undefined && prefill.yield14d !== null ? String(prefill.yield14d) : '',
    );
    setTenThousandYield(
      prefill?.tenThousandYield !== undefined && prefill.tenThousandYield !== null
        ? String(prefill.tenThousandYield)
        : '',
    );
    setMaturityDate(prefill?.maturityDate ?? matched?.maturityDate ?? '');
  }, [open, prefill, db.products]);

  const selected = useMemo(
    () =>
      productId === CUSTOM_PRODUCT ? null : db.products.find((p) => p.id === productId) ?? null,
    [db.products, productId],
  );

  const effectiveNav = Number(navLatest) > 0 ? Number(navLatest) : (selected?.navLatest ?? 0);
  const effectiveShares =
    inputMode === 'shares' ? Number(shares) : sharesFromAmount(Number(amount), Number(buyNav));
  const currentValue = calcMarketValue(effectiveShares, effectiveNav);
  const holdDays = calcHoldDays(buyDate, todayISO());
  // 截图没识别到买入日期、且用户还没改：年化先不展示，避免默认今天导致年化虚高
  const buyDatePending = Boolean(prefill?.buyDateEstimated) && !buyDateTouched;
  const holdAnnualized = calcHoldAnnualized(
    currentValue,
    Number(amount) > 0 && inputMode === 'amount' ? Number(amount) : effectiveShares * Number(buyNav),
    holdDays,
    db.settings.calc.annualDays,
  );

  const submit = async () => {
    const usingCustom = productId === CUSTOM_PRODUCT || !selected;
    if (usingCustom && !customName.trim()) {
      showToast('请填写产品名称');
      return;
    }
    if (effectiveShares <= 0) {
      showToast('请输入有效的份额或本金');
      return;
    }
    const rawCode = (usingCustom ? customCode.trim() : selected!.code).toUpperCase();
    const code = rawCode || `CUSTOM-${Date.now()}`;
    // 仅当用户填了真实代码时才按代码复用已有产品，避免多个新建产品都匹配到空代码
    const existing =
      usingCustom && rawCode
        ? db.products.find((p) => p.code.toUpperCase() === rawCode)
        : undefined;
    const id = `h-${code}-${Date.now()}`;
    const product: Product = usingCustom
      ? {
          id: existing?.id ?? `custom-${code}`,
          name: customName.trim(),
          code,
          channel: channel.trim() || prefill?.channel?.trim() || existing?.channel?.trim() || '',
          riskLevel: existing?.riskLevel ?? 'R2',
          statusHoldType: status,
          maturityDate: maturityDate || null,
          navLatest: effectiveNav,
          navDate: prefill?.navDate ?? todayISO(),
          tenThousandYield:
            tenThousandYield !== ''
              ? Number(tenThousandYield)
              : existing?.tenThousandYield ?? null,
          yield7d: yield7d !== '' ? Number(yield7d) : existing?.yield7d ?? null,
          yield14d: yield14d !== '' ? Number(yield14d) : existing?.yield14d ?? null,
          holdAnnualized: Number(holdAnnualized.toFixed(2)),
          sourceAdapter: 'manual',
          extraTag: '无',
        }
      : {
          ...selected!,
          maturityDate: maturityDate || null,
          navLatest: effectiveNav,
          navDate: prefill?.navDate ?? selected!.navDate,
          yield7d: yield7d !== '' ? Number(yield7d) : selected!.yield7d,
          yield14d: yield14d !== '' ? Number(yield14d) : selected!.yield14d,
          tenThousandYield:
            tenThousandYield !== '' ? Number(tenThousandYield) : selected!.tenThousandYield,
          statusHoldType: status,
          holdAnnualized: prefill?.holdAnnualized ?? selected!.holdAnnualized,
        };
    const holding: Holding = {
      id,
      productId: product.id,
      shares: Number(effectiveShares.toFixed(4)),
      costAmount: Number(
        (inputMode === 'amount' ? Number(amount) : effectiveShares * Number(buyNav)).toFixed(2),
      ),
      buyNav: Number(buyNav),
      buyDate,
      buyDateEstimated: buyDatePending || undefined,
      currentValue: Number(currentValue.toFixed(2)),
      holdDays,
      holdAnnualized: Number(holdAnnualized.toFixed(2)),
      status,
    };
    await addHolding(holding, product);
    onClose();
  };

  return (
    <Sheet open={open} title={prefill ? '确认 OCR 预填信息' : '新增持仓'} onClose={onClose}>
      <div className="space-y-3">
        {prefill && (
          <div className="rounded-[8px] bg-[#FFF6EE] px-3 py-2 text-[11px] leading-[16px] text-[#C96A20]">
            {prefill.ocr
              ? '已根据截图识别结果预填（份额、买入净值、日期等由市值与收益推算），请核对后确认入库，识别结果不会自动保存。截图里有 7日/14日 收益率会自动带入，没有的话可在此手动填写；留空则等后续净值累积后自动计算。'
              : '已预填持仓信息，请核对后确认入库（识别结果不自动保存）。'}
            {prefill.buyDateEstimated && (
              <span className="mt-1 block font-semibold text-[#B45309]">
                注意：截图里没识别到买入日期，已默认填今天；请按银行 App 的份额确认日修改，否则持有天数偏短会让持仓年化虚高。
              </span>
            )}
            {prefill.buyNavEstimated && (
              <span className="mt-1 block font-semibold text-[#B45309]">
                注意：截图里没识别到持仓收益/收益率，买入净值暂按最新净值填；请按实际买入净值（或投入本金）修改，否则持仓收益率会显示 0.00%。
              </span>
            )}
          </div>
        )}
        <label className="block">
          <span className="mb-1 block text-[11px] text-muted">选择产品（可复用已有产品信息）</span>
          <select
            value={productId}
            onChange={(e) => {
              const nextId = e.target.value;
              setProductId(nextId);
              const picked = db.products.find((p) => p.id === nextId);
              if (picked) setMaturityDate(picked.maturityDate ?? '');
            }}
            className="h-[36px] w-full rounded-[8px] border border-[#E7E9EE] bg-[#FAFBFC] px-2 text-[12px] text-ink outline-none focus:border-brand"
          >
            {db.products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}（{p.code}）
              </option>
            ))}
            <option value={CUSTOM_PRODUCT}>＋ 新建产品（使用下方填写的名称与代码）</option>
          </select>
        </label>
        {!selected && (
          <div className="grid grid-cols-2 gap-2">
            <div className="col-span-2">
              <Field label="产品名称" type="text" value={customName} onChange={setCustomName} />
            </div>
            <Field
              label="产品代码（建议填，显示在 R2 后面）"
              type="text"
              value={customCode}
              onChange={setCustomCode}
              placeholder="如 5811226580"
            />
            <Field
              label="渠道（可选）"
              type="text"
              value={channel}
              onChange={setChannel}
              placeholder="如 中行 / 交行 / 中信"
            />
          </div>
        )}
        <div className="flex gap-2">
          {(['shares', 'amount'] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setInputMode(m)}
              className={`flex-1 rounded-[8px] py-2 text-[12px] ${
                inputMode === m
                  ? 'bg-[#FFF1E6] font-medium text-brand'
                  : 'bg-[#F4F5F7] text-muted'
              }`}
            >
              {m === 'shares' ? '按份额录入' : '按投入本金录入'}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2">
          {inputMode === 'shares' ? (
            <Field label="持有份额" value={shares} onChange={setShares} placeholder="100000" />
          ) : (
            <Field label="投入本金（元）" value={amount} onChange={setAmount} placeholder="100000" />
          )}
          <Field label="买入净值" value={buyNav} onChange={setBuyNav} />
          <Field
            label="买入日期"
            type="date"
            value={buyDate}
            onChange={(v) => {
              setBuyDate(v);
              setBuyDateTouched(true);
            }}
          />
          <Field label="最新净值" value={navLatest} onChange={setNavLatest} placeholder={String(selected?.navLatest ?? '')} />
          <Field
            label="万份收益（可选）"
            value={tenThousandYield}
            onChange={setTenThousandYield}
            placeholder={selected?.tenThousandYield !== null ? String(selected?.tenThousandYield ?? '') : '无'}
          />
          <Field
            label="7日收益 %（可选）"
            value={yield7d}
            onChange={setYield7d}
            placeholder={selected?.yield7d !== null && selected?.yield7d !== undefined ? String(selected.yield7d) : '留空待自动（满7天）'}
          />
          <Field
            label="14日收益 %（可选）"
            value={yield14d}
            onChange={setYield14d}
            placeholder={selected?.yield14d !== null && selected?.yield14d !== undefined ? String(selected.yield14d) : '留空待自动（满14天）'}
          />
          <p className="col-span-2 -mt-0.5 text-[10px] leading-[15px] text-muted">
            新产品只有 1 个净值点时无法自动算 7/14 日收益；填了会立即显示，留空则等按日更新净值满 7/14 天后自动计算，之后每次打开都会重算「持仓年化」。
          </p>
          <label className="block">
            <span className="mb-1 block text-[11px] text-muted">状态</span>
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value as 'hold' | 'redeem')}
              className="h-[36px] w-full rounded-[8px] border border-[#E7E9EE] bg-[#FAFBFC] px-2 text-[13px] text-ink outline-none focus:border-brand"
            >
              <option value="hold">持（持有中）</option>
              <option value="redeem">赎（可赎回）</option>
            </select>
          </label>
          <div className="col-span-2">
            <Field
              label="最早可赎回日（可选，截图可自动识别）"
              type="date"
              value={maturityDate}
              onChange={setMaturityDate}
            />
          </div>
        </div>

        <div className="rounded-[10px] bg-[#F7F8FA] px-3 py-2.5 text-[12px]">
          <div className="flex justify-between">
            <span className="text-muted">折算份额</span>
            <span className="font-medium tabular-nums">{effectiveShares.toFixed(4)}</span>
          </div>
          <div className="mt-1 flex justify-between">
            <span className="text-muted">预计持仓市值</span>
            <span className="font-semibold text-ink tabular-nums">{fmtMoney(currentValue)}</span>
          </div>
          <div className="mt-1 flex justify-between">
            <span className="text-muted">预计持仓年化</span>
            {buyDatePending ? (
              <span className="font-semibold text-brand">待确认（请先改买入日期）</span>
            ) : (
              <span className={`font-semibold tabular-nums ${trendClass(holdAnnualized)}`}>
                {fmtPercent(holdAnnualized)}
              </span>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={submit}
          className="h-[42px] w-full rounded-[10px] bg-gradient-to-r from-[#FF9A42] to-[#FF5D1C] text-[14px] font-semibold text-white active:opacity-90"
        >
          确认保存到本机
        </button>
      </div>
    </Sheet>
  );
}
