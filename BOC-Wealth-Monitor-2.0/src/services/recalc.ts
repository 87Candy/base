import type { LocalRepository } from '../lib/storage';
import type { NavHistory } from '../types';
import { calcAnnualizeDays, calcHoldAnnualized, calcHoldDays, resolveProductMetrics } from '../lib/calc';
import { todayISO } from '../lib/format';

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** 从持仓 id（h-代码-时间戳）解析导入当天（北京时间 YYYY-MM-DD），用于识别「买入日期默认成今天」的旧记录 */
function importedDateFromId(id: string): string | null {
  const m = /-(\d{13})$/.exec(id);
  if (!m) return null;
  const ms = Number(m[1]);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

/**
 * 基于本地净值历史重算所有派生指标（每次加载 / 刷新 / 同步后执行）：
 * - 产品：缺失的 7/14 日收益与万份收益由净值历史补齐（已有值优先，避免覆盖银行公开值/用户手动值）；
 * - 对还没有任何净值记录的产品补一个当前净值点，走势图有数据，后续更新净值即可逐步算出 7/14 日收益与万收；
 * - 持仓：市值 = 份额 × 最新净值；持有天数随日期自动推进；持仓年化 =（市值 − 本金）/ 本金 / 持有天数 × 年化天数，
 *   这样净值更新、持有天数增加后，卡片上的「持仓年化」会自动跟着变，不需要重新录入；
 * - 数据变化时写回本机 IndexedDB/localStorage。
 */
export async function recalcLocalMetrics(repo: LocalRepository): Promise<void> {
  const state = await repo.load();
  let changed = false;

  const byProduct = new Map<string, NavHistory[]>();
  for (const n of state.navHistory) {
    const list = byProduct.get(n.productId);
    if (list) list.push(n);
    else byProduct.set(n.productId, [n]);
  }

  for (const product of state.products) {
    let history = byProduct.get(product.id) ?? [];
    if (history.length === 0 && product.navLatest > 0 && product.navDate) {
      const point: NavHistory = {
        id: `nav-${product.id}-${product.navDate}`,
        productId: product.id,
        date: product.navDate,
        nav: product.navLatest,
        tenThousandYield: product.tenThousandYield,
      };
      state.navHistory.push(point);
      history = [point];
      byProduct.set(product.id, history);
      changed = true;
    }

    const metrics = resolveProductMetrics(product, history, state.settings.calc);
    if (
      metrics.yield7d !== product.yield7d ||
      metrics.yield14d !== product.yield14d ||
      metrics.tenThousandYield !== product.tenThousandYield
    ) {
      product.yield7d = metrics.yield7d;
      product.yield14d = metrics.yield14d;
      product.tenThousandYield = metrics.tenThousandYield;
      changed = true;
    }
  }

  const productById = new Map(state.products.map((p) => [p.id, p]));
  const today = todayISO();
  const annualDays = state.settings.calc.annualDays;
  for (const holding of state.holdings) {
    const product = productById.get(holding.productId);
    if (!product) continue;
    // 兼容旧记录：导入当天默认填成今天的买入日期（截图没识别到日期），标记为待确认
    if (holding.buyDateEstimated === undefined) {
      const importedDate = importedDateFromId(holding.id);
      if (importedDate && importedDate === holding.buyDate) {
        holding.buyDateEstimated = true;
        changed = true;
      }
    }
    const nextValue =
      product.navLatest > 0 && holding.shares > 0
        ? round2(holding.shares * product.navLatest)
        : holding.currentValue;
    const nextDays = calcHoldDays(holding.buyDate, today);
    // 年化按「买入日 → 最新净值日」的天数折算，收益与天数口径一致
    const annualizeDays = calcAnnualizeDays(holding.buyDate, product.navDate, today);
    const nextAnnualized = round2(
      calcHoldAnnualized(nextValue, holding.costAmount, annualizeDays, annualDays),
    );
    if (
      nextValue !== holding.currentValue ||
      nextDays !== holding.holdDays ||
      nextAnnualized !== holding.holdAnnualized
    ) {
      holding.currentValue = nextValue;
      holding.holdDays = nextDays;
      holding.holdAnnualized = nextAnnualized;
      changed = true;
    }
  }

  if (changed) await repo.saveState(state);
}
