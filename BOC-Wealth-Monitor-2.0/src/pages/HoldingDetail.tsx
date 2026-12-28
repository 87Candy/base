import { useState } from 'react';
import { ArrowLeft, Trash2 } from 'lucide-react';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useStore } from '../services/store';
import { daysBetween, fmtMoney, fmtNav, fmtPercent, fmtYield, shortDate, todayISO } from '../lib/format';
import { trendClass } from '../lib/calc';
import { isTempCode, productMeta, visibleChannel } from '../lib/productDisplay';

export function HoldingDetail({
  productId,
  onClose,
}: {
  productId: string;
  onClose: () => void;
}) {
  const { db, updateProductNav, updateHolding, upsertProduct, deleteHolding, showToast } = useStore();
  const product = db.products.find((p) => p.id === productId);
  const holding = db.holdings.find((h) => h.productId === productId);
  const history = db.navHistory
    .filter((n) => n.productId === productId)
    .sort((a, b) => a.date.localeCompare(b.date));
  const [navInput, setNavInput] = useState(product ? String(product.navLatest) : '');
  // 净值日期：默认沿用当前最新净值日，可改成银行 App 里实际的净值日期（便于按日累积历史、自动算 7/14 日收益）
  const [navDateInput, setNavDateInput] = useState(product?.navDate ?? todayISO());
  const [yieldInput, setYieldInput] = useState(
    product?.tenThousandYield !== null && product?.tenThousandYield !== undefined
      ? String(product.tenThousandYield)
      : '',
  );
  // 7日/14日收益默认留空：留空 = 按净值历史自动计算，填写则作为手动值
  const [yield7Input, setYield7Input] = useState('');
  const [yield14Input, setYield14Input] = useState('');
  const [channelInput, setChannelInput] = useState(visibleChannel(product?.channel));
  const [codeInput, setCodeInput] = useState(
    product && !isTempCode(product.code) ? product.code : '',
  );
  const [editOpen, setEditOpen] = useState(false);
  const [sharesInput, setSharesInput] = useState('');
  const [costInput, setCostInput] = useState('');
  const [buyNavInput, setBuyNavInput] = useState('');
  const [buyDateInput, setBuyDateInput] = useState('');

  if (!product) return null;

  const meta = productMeta(product);
  const firstNav = history[0];
  const lastNav = history[history.length - 1];
  const historySpanDays =
    firstNav && lastNav ? Math.max(0, daysBetween(firstNav.date, lastNav.date)) : 0;
  const historyHint =
    history.length <= 1
      ? `当前只有 ${history.length} 个净值点（${firstNav?.date ?? product.navDate}）。按实际净值日期逐日更新净值后，满 7 天自动算出 7 日收益、满 14 天自动算出 14 日收益；也可以先按银行 App 页面手动填写。`
      : `已累积 ${history.length} 个净值点（${firstNav!.date} ~ ${lastNav!.date}，跨度 ${historySpanDays} 天）。` +
        (product.yield7d === null
          ? `7 日收益还差 ${Math.max(1, 7 - historySpanDays)} 天净值才够自动计算；`
          : '7 日收益已自动计算；') +
        (product.yield14d === null
          ? `14 日收益还差 ${Math.max(1, 14 - historySpanDays)} 天净值才够自动计算。`
          : '14 日收益已自动计算。');

  const parseOptional = (raw: string): number | null => {
    const t = raw.trim();
    if (t === '') return null;
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
  };

  const saveNav = async () => {
    const nav = Number(navInput);
    if (!(nav > 0)) {
      showToast('请输入有效的净值');
      return;
    }
    await updateProductNav(product.id, Number(nav.toFixed(6)), {
      tenThousandYield: parseOptional(yieldInput),
      yield7d: parseOptional(yield7Input),
      yield14d: parseOptional(yield14Input),
      navDate: navDateInput || todayISO(),
    });
  };

  const saveProductInfo = async () => {
    const nextCode = codeInput.trim().toUpperCase();
    if (!nextCode || isTempCode(nextCode)) {
      showToast('请填写产品详情页披露的真实产品代码');
      return;
    }
    await upsertProduct({
      ...product,
      code: nextCode,
      channel: channelInput.trim(),
    });
    setCodeInput(nextCode);
    showToast('产品信息已保存');
  };

  const holdingReturn =
    holding && holding.costAmount > 0
      ? ((holding.currentValue - holding.costAmount) / holding.costAmount) * 100
      : null;
  // 买入日期是导入时默认的今天（截图没识别到）：持有天数不足 1 天，年化会虚高，先显示待确认
  const annualPending = Boolean(holding?.buyDateEstimated);

  const openHoldingEdit = () => {
    if (!holding) return;
    setSharesInput(String(holding.shares));
    setCostInput(String(holding.costAmount));
    setBuyNavInput(String(holding.buyNav));
    setBuyDateInput(holding.buyDate);
    setEditOpen(true);
    // 表单在页面下方，展开后滚到可见位置，避免用户点了「去修改」看不到输入框
    window.setTimeout(() => {
      document.getElementById('holding-edit-section')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 80);
  };

  const saveHoldingEdit = async () => {
    if (!holding) return;
    const nextShares = Number(sharesInput);
    const nextCost = Number(costInput);
    const nextBuyNav = Number(buyNavInput);
    if (!(nextShares > 0)) {
      showToast('请输入有效的持有份额');
      return;
    }
    if (!(nextCost > 0)) {
      showToast('请输入有效的投入本金');
      return;
    }
    if (!(nextBuyNav > 0)) {
      showToast('请输入有效的买入净值');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(buyDateInput)) {
      showToast('请选择买入日期');
      return;
    }
    if (buyDateInput > todayISO()) {
      showToast('买入日期不能晚于今天');
      return;
    }
    await updateHolding({
      ...holding,
      shares: Number(nextShares.toFixed(4)),
      costAmount: Number(nextCost.toFixed(2)),
      buyNav: Number(nextBuyNav.toFixed(6)),
      buyDate: buyDateInput,
      buyDateEstimated: false,
    });
    setEditOpen(false);
  };

  return (
    <div className="absolute inset-0 z-50 flex flex-col bg-page">
      <header
        className="safe-top shrink-0 text-white"
        style={{ background: 'linear-gradient(96deg, #FF9D48 0%, #FF7828 52%, #FF5D1C 100%)' }}
      >
        <div className="flex h-[52px] items-center gap-2 px-3">
          <button type="button" onClick={onClose} aria-label="返回" className="p-1">
            <ArrowLeft className="h-5 w-5" />
          </button>
          <span className="truncate text-[16px] font-semibold">产品详情</span>
        </div>
      </header>

      <div className="no-scrollbar flex-1 overflow-y-auto px-3 pb-8 pt-3">
        <div className="rounded-[12px] bg-white p-3.5 shadow-card">
          <div className="flex items-center gap-1.5">
            <span
              className={`rounded-[4px] px-1.5 py-[2px] text-[10px] font-medium text-white ${
                holding?.status === 'redeem' ? 'bg-[#FF7A2E]' : 'bg-[#8B5CF6]'
              }`}
            >
              {holding?.status === 'redeem' ? '赎' : '持'}
            </span>
            <span className="rounded-[3px] bg-[#FFF2E6] px-1.5 py-[1px] text-[10px] font-semibold text-[#EF7A27]">
              {product.riskLevel}
            </span>
            <span className="truncate text-[11px] text-muted">
              {meta.channel && `${meta.channel} · `}
              <span className={meta.missingCode ? 'font-medium text-brand' : undefined}>
                {meta.code}
              </span>
            </span>
          </div>
          <div className="mt-2 text-[15px] font-semibold leading-[21px] text-ink">{product.name}</div>
          {product.maturityDate && (
            <div className="mt-1 text-[11px] font-medium text-brand">
              最早可赎回日 {product.maturityDate}
            </div>
          )}
          <div className="mt-2 flex items-baseline justify-between">
            <div>
              <div className="text-[24px] font-semibold text-ink tabular-nums">
                {fmtMoney(holding?.currentValue ?? 0)}
              </div>
              <div className="text-[11px] text-muted">持仓市值 · 净值日 {product.navDate}</div>
            </div>
            <div className="text-right">
              {annualPending ? (
                <>
                  <div className="text-[15px] font-semibold text-brand">待确认</div>
                  <div className="text-[11px] text-muted">持仓年化 · 买入日期待定</div>
                </>
              ) : (
                <>
                  <div className={`text-[16px] font-semibold ${trendClass(holding?.holdAnnualized)}`}>
                    {fmtPercent(holding?.holdAnnualized)}
                  </div>
                  <div className="text-[11px] text-muted">持仓年化</div>
                </>
              )}
            </div>
          </div>
        </div>

        {annualPending && (
          <div className="mt-3 flex items-start gap-2 rounded-[10px] bg-[#FFF6EE] px-3 py-2.5 text-[11.5px] leading-[17px] text-[#B45309]">
            <span className="min-w-0 flex-1">
              截图里没有买入日期，导入时默认成了今天，所以持有天数只有 1 天、年化会虚高，先不显示。
              请在下方「持仓信息 → 编辑」里把买入日期改成银行 App 的份额确认日，保存后会立即按正确天数重算持仓年化。
            </span>
            <button
              type="button"
              onClick={openHoldingEdit}
              className="shrink-0 rounded-full bg-brand px-2.5 py-[4px] text-[11px] font-semibold text-white active:opacity-90"
            >
              去修改
            </button>
          </div>
        )}

        {/* 净值走势 */}
        <div className="mt-3 rounded-[12px] bg-white p-3.5 shadow-card">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[13px] font-semibold text-ink">近 60 日净值走势</span>
            <span className="text-[11px] text-muted">7日 {fmtPercent(product.yield7d)} · 14日 {fmtPercent(product.yield14d)}</span>
          </div>
          <div className="h-[170px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={history} margin={{ top: 6, right: 6, left: 6, bottom: 0 }}>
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
                <Tooltip
                  formatter={(v) => [fmtNav(Number(v)), '单位净值']}
                  labelFormatter={(l) => String(l)}
                  contentStyle={{ fontSize: 11, borderRadius: 8, border: '1px solid #ECEEF2' }}
                />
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
        </div>

        {/* 持仓明细 */}
        <div className="mt-3 rounded-[12px] bg-white px-3.5 py-2 shadow-card">
          {[
            ['持有份额', holding ? holding.shares.toFixed(4) : '--'],
            ['投入本金', holding ? fmtMoney(holding.costAmount) : '--'],
            ['持仓收益率', fmtPercent(holdingReturn)],
            ['买入净值', holding ? fmtNav(holding.buyNav) : '--'],
            ['买入日期', holding ? (annualPending ? `${holding.buyDate}（待确认）` : holding.buyDate) : '--'],
            ['持有天数', holding ? (annualPending ? '待确认' : `${holding.holdDays} 天`) : '--'],
            ['最早可赎回日', product.maturityDate ?? '无（日日开 / 随时可赎回）'],
            ['最新净值', fmtNav(product.navLatest)],
            [
              '7日收益',
              product.yield7d !== null
                ? fmtPercent(product.yield7d)
                : `累积中 · 还差 ${Math.max(1, 7 - historySpanDays)} 天`,
            ],
            [
              '14日收益',
              product.yield14d !== null
                ? fmtPercent(product.yield14d)
                : `累积中 · 还差 ${Math.max(1, 14 - historySpanDays)} 天`,
            ],
            ['万份收益', fmtYield(product.tenThousandYield)],
            ['数据来源', product.sourceAdapter],
          ].map(([k, v]) => (
            <div key={k} className="flex justify-between border-b border-[#F4F5F7] py-2.5 text-[12px] last:border-0">
              <span className="text-muted">{k}</span>
              <span className="font-medium text-ink tabular-nums">{v}</span>
            </div>
          ))}
        </div>

        {/* 编辑持仓（修正买入日期/净值/份额/本金） */}
        {holding && (
          <div id="holding-edit-section" className="mt-3 rounded-[12px] bg-white p-3.5 shadow-card">
            <div className="flex items-center justify-between">
              <span className="text-[13px] font-semibold text-ink">持仓信息</span>
              {!editOpen && (
                <button
                  type="button"
                  onClick={openHoldingEdit}
                  className="text-[12px] font-semibold text-brand active:opacity-80"
                >
                  编辑
                </button>
              )}
            </div>
            {!editOpen ? (
              <div className="mt-1 text-[11px] leading-[16px] text-muted">
                买入日期、买入净值、份额或本金有误（比如截图没识别到买入日期、默认成了今天，导致持仓年化偏高）时，点右上角「编辑」修正；保存后按最新净值重算持仓收益率与年化。
              </div>
            ) : (
              <>
                <div className="mt-2.5 grid grid-cols-2 gap-2">
                  <label className="block">
                    <span className="mb-1 block text-[11px] text-muted">持有份额</span>
                    <input
                      value={sharesInput}
                      onChange={(e) => setSharesInput(e.target.value)}
                      inputMode="decimal"
                      className="h-[36px] w-full rounded-[8px] border border-[#E7E9EE] bg-[#FAFBFC] px-2.5 text-[13px] text-ink outline-none focus:border-brand"
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[11px] text-muted">投入本金（元）</span>
                    <input
                      value={costInput}
                      onChange={(e) => setCostInput(e.target.value)}
                      inputMode="decimal"
                      className="h-[36px] w-full rounded-[8px] border border-[#E7E9EE] bg-[#FAFBFC] px-2.5 text-[13px] text-ink outline-none focus:border-brand"
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[11px] text-muted">买入净值</span>
                    <input
                      value={buyNavInput}
                      onChange={(e) => setBuyNavInput(e.target.value)}
                      inputMode="decimal"
                      className="h-[36px] w-full rounded-[8px] border border-[#E7E9EE] bg-[#FAFBFC] px-2.5 text-[13px] text-ink outline-none focus:border-brand"
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[11px] text-muted">买入日期（份额确认日）</span>
                    <input
                      value={buyDateInput}
                      onChange={(e) => setBuyDateInput(e.target.value)}
                      type="date"
                      max={todayISO()}
                      className="h-[36px] w-full rounded-[8px] border border-[#E7E9EE] bg-[#FAFBFC] px-2.5 text-[13px] text-ink outline-none focus:border-brand"
                    />
                  </label>
                </div>
                <div className="mt-2.5 flex gap-2">
                  <button
                    type="button"
                    onClick={() => setEditOpen(false)}
                    className="h-[38px] flex-1 rounded-[8px] bg-[#F4F5F7] text-[13px] font-medium text-muted active:opacity-90"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={saveHoldingEdit}
                    className="h-[38px] flex-1 rounded-[8px] bg-brand text-[13px] font-semibold text-white active:opacity-90"
                  >
                    保存并重算
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        {/* 产品信息补填 */}
        <div className="mt-3 rounded-[12px] bg-white p-3.5 shadow-card">
          <div className="text-[13px] font-semibold text-ink">产品信息</div>
          <div className="mt-1 text-[11px] leading-[16px] text-muted">
            新导入的产品若没识别到代码，会暂时显示「代码待补」；对照银行 App 产品详情页填入渠道与产品代码即可。
          </div>
          <div className="mt-2.5 grid grid-cols-2 gap-2">
            <input
              value={channelInput}
              onChange={(e) => setChannelInput(e.target.value)}
              placeholder="渠道（如 中行 / 交行）"
              className="h-[36px] rounded-[8px] border border-[#E7E9EE] bg-[#FAFBFC] px-2.5 text-[13px] outline-none focus:border-brand"
            />
            <input
              value={codeInput}
              onChange={(e) => setCodeInput(e.target.value)}
              placeholder="产品代码（如 5811226580）"
              className="h-[36px] rounded-[8px] border border-[#E7E9EE] bg-[#FAFBFC] px-2.5 text-[13px] outline-none focus:border-brand"
            />
          </div>
          <button
            type="button"
            onClick={saveProductInfo}
            className="mt-2.5 h-[38px] w-full rounded-[8px] bg-brand text-[13px] font-semibold text-white active:opacity-90"
          >
            保存产品信息
          </button>
        </div>

        {/* 手动修正净值 */}
        <div className="mt-3 rounded-[12px] bg-white p-3.5 shadow-card">
          <div className="text-[13px] font-semibold text-ink">手动补录净值 / 收益率</div>
          <div className="mt-1 text-[11px] leading-[16px] text-muted">{historyHint}</div>
          <div className="mt-2.5 grid grid-cols-2 gap-2">
            <input
              value={navInput}
              onChange={(e) => setNavInput(e.target.value)}
              inputMode="decimal"
              placeholder="最新净值"
              className="h-[36px] rounded-[8px] border border-[#E7E9EE] bg-[#FAFBFC] px-2.5 text-[13px] outline-none focus:border-brand"
            />
            <input
              value={navDateInput}
              onChange={(e) => setNavDateInput(e.target.value)}
              type="date"
              max={todayISO()}
              aria-label="净值日期"
              title="净值日期：按银行 App 显示的实际净值日期填写"
              className="h-[36px] rounded-[8px] border border-[#E7E9EE] bg-[#FAFBFC] px-2.5 text-[13px] text-ink outline-none focus:border-brand"
            />
            <input
              value={yield7Input}
              onChange={(e) => setYield7Input(e.target.value)}
              inputMode="decimal"
              placeholder={`7日收益% 留空自动（现 ${fmtPercent(product.yield7d)}）`}
              className="h-[36px] rounded-[8px] border border-[#E7E9EE] bg-[#FAFBFC] px-2.5 text-[12px] outline-none focus:border-brand"
            />
            <input
              value={yield14Input}
              onChange={(e) => setYield14Input(e.target.value)}
              inputMode="decimal"
              placeholder={`14日收益% 留空自动（现 ${fmtPercent(product.yield14d)}）`}
              className="h-[36px] rounded-[8px] border border-[#E7E9EE] bg-[#FAFBFC] px-2.5 text-[12px] outline-none focus:border-brand"
            />
            <input
              value={yieldInput}
              onChange={(e) => setYieldInput(e.target.value)}
              inputMode="decimal"
              placeholder="万份收益（留空自动估算）"
              className="h-[36px] w-full rounded-[8px] border border-[#E7E9EE] bg-[#FAFBFC] px-2.5 text-[12px] outline-none focus:border-brand"
            />
          </div>
          <button
            type="button"
            onClick={saveNav}
            className="mt-2.5 h-[38px] w-full rounded-[8px] bg-brand text-[13px] font-semibold text-white active:opacity-90"
          >
            保存修正
          </button>
        </div>

        {holding && (
          <button
            type="button"
            onClick={async () => {
              await deleteHolding(holding.id);
              onClose();
            }}
            className="mt-3 flex h-[40px] w-full items-center justify-center gap-1.5 rounded-[10px] bg-white text-[13px] text-[#E54335] shadow-card"
          >
            <Trash2 className="h-4 w-4" /> 删除该持仓
          </button>
        )}
      </div>
    </div>
  );
}
