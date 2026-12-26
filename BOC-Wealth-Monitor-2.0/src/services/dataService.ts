import type { Product, SourceAdapter } from '../types';
import type { LocalRepository } from '../lib/storage';
import { resolveProductMetrics } from '../lib/calc';
import { createMockAdapter, createPlaceholderAdapter, OFFICIAL_ADAPTER_SPECS } from '../adapters/SourceAdapter';

export function buildAdapters(repo: LocalRepository): SourceAdapter[] {
  return [
    createMockAdapter(repo),
    ...OFFICIAL_ADAPTER_SPECS.map((spec) => createPlaceholderAdapter(spec)),
  ];
}

export interface RefreshReport {
  message: string;
  updated: number;
  failed: string[];
  fromCache: boolean;
}

/**
 * 刷新流程：优先已启用的公开数据源，失败则提示“数据源暂不可用”并自动降级本地缓存/mock；
 * 缺失的 7/14 日收益率由本地 NavHistory 补齐。
 */
export async function refreshPublicData(repo: LocalRepository): Promise<RefreshReport> {
  const db = await repo.load();
  const adapters = buildAdapters(repo).filter(
    (a) => a.enabled && db.settings.sources[a.id] !== false,
  );
  const merged = new Map<string, Product>();
  const failed: string[] = [];
  let updated = 0;
  let fromCache = false;

  for (const adapter of adapters) {
    try {
      const res = await adapter.searchProducts('');
      if (res.ok) {
        if (res.fromCache) fromCache = true;
        res.data.forEach((p) => {
          merged.set(p.code || p.id, { ...p, sourceAdapter: adapter.id });
        });
        updated += res.data.length;
      } else {
        failed.push(adapter.name);
      }
    } catch {
      failed.push(adapter.name);
    }
  }

  if (merged.size > 0) {
    const byCode = new Map(db.products.map((p) => [p.code, p]));
    for (const product of merged.values()) {
      const existing = byCode.get(product.code);
      const productId = existing?.id ?? product.id;
      const history = db.navHistory.filter((n) => n.productId === productId);
      // 刷新时强制按最新净值历史重算 7/14 日收益，并补齐缺失的万收
      const metrics = resolveProductMetrics(existing ?? product, history, db.settings.calc, true);
      const next: Product = {
        ...(existing ?? product),
        ...product,
        id: productId,
        ...metrics,
      };
      await repo.upsertProduct(next);
    }
  }

  await repo.updateSettings({ lastRefreshAt: new Date().toISOString() });

  // 提示仍缺 7/14 日收益的产品（多为新录入、净值历史不足 7/14 天）
  const latest = await repo.load();
  const insufficient = latest.products.filter(
    (p) => p.yield7d === null || p.yield14d === null,
  ).length;
  const suffix =
    insufficient > 0
      ? `；${insufficient} 只产品净值点不满 7/14 天（或未填写），暂无 7/14 日收益，可在产品详情手动补录`
      : '';

  const message =
    failed.length > 0
      ? `数据源暂不可用（${failed.length} 个），已自动使用本地缓存/mock${suffix}`
      : fromCache
        ? `已刷新本地数据：7/14 日收益与万收已按最新净值历史重算（公开数据源未启用）${suffix}`
        : `已更新 ${updated} 条公开产品数据并重算收益率${suffix}`;

  return { message, updated, failed, fromCache };
}
