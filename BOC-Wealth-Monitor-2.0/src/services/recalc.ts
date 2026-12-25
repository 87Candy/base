import type { LocalRepository } from '../lib/storage';
import type { NavHistory } from '../types';
import { resolveProductMetrics } from '../lib/calc';

/**
 * 基于本地净值历史补算所有产品的 7/14 日收益与万份收益。
 * - 已有值优先，缺失项才补齐（避免覆盖银行公开值/用户手动值）；
 * - 对还没有任何净值记录的产品（如首次 OCR 录入）补一个当前净值点，
 *   这样走势图有数据，后续更新净值即可逐步算出 7/14 日收益与万收；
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

  if (changed) await repo.saveState(state);
}
