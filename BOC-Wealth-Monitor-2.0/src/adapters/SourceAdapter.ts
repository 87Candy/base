import type { NavHistory, Product, SourceAdapter } from '../types';
import type { LocalRepository } from '../lib/storage';

const unavailable = <T>(data: T, message: string) => ({ ok: false as const, data, message });

/** 内置数据源：从本地缓存读取，保证离线与官网变动时 App 完整可用 */
export function createMockAdapter(repo: LocalRepository): SourceAdapter {
  return {
    id: 'mock',
    name: '内置缓存 / 示例数据',
    enabled: true,
    baseUrl: 'local://cache',
    async searchProducts(keyword: string) {
      const db = await repo.load();
      const k = keyword.trim().toLowerCase();
      return {
        ok: true,
        data: k
          ? db.products.filter(
              (p) => p.name.toLowerCase().includes(k) || p.code.toLowerCase().includes(k),
            )
          : db.products,
        fromCache: true,
      };
    },
    async getProductDetail(code: string) {
      const db = await repo.load();
      return { ok: true, data: db.products.find((p) => p.code === code) ?? null, fromCache: true };
    },
    async getNavHistory(code: string) {
      const db = await repo.load();
      const product = db.products.find((p) => p.code === code);
      return {
        ok: true,
        data: product ? db.navHistory.filter((n) => n.productId === product.id) : [],
        fromCache: true,
      };
    },
    async getTenThousandYield(code: string) {
      const db = await repo.load();
      const product = db.products.find((p) => p.code === code);
      return { ok: true, data: product?.tenThousandYield ?? null, fromCache: true };
    },
  };
}

export interface OfficialAdapterSpec {
  id: string;
  name: string;
  baseUrl: string;
  /** 预留：公开产品列表/净值接口路径或页面模板 */
  endpoint?: string;
  note: string;
}

/**
 * 官网公开页面适配器占位工厂
 * 第二阶段按各官网公开接口/HTML 结构实现 parseList / parseDetail / parseNavHistory 即可。
 */
export function createPlaceholderAdapter(spec: OfficialAdapterSpec): SourceAdapter {
  const noopList = (): Promise<{ ok: false; data: Product[]; message: string }> =>
    Promise.resolve(unavailable<Product[]>([], `数据源暂不可用：${spec.note}`));
  const noopDetail = (): Promise<{ ok: false; data: null; message: string }> =>
    Promise.resolve(unavailable<null>(null, `数据源暂不可用：${spec.note}`));
  const noopHistory = (): Promise<{ ok: false; data: NavHistory[]; message: string }> =>
    Promise.resolve(unavailable<NavHistory[]>([], `数据源暂不可用：${spec.note}`));
  const noopYield = (): Promise<{ ok: false; data: null; message: string }> =>
    Promise.resolve(unavailable<null>(null, `数据源暂不可用：${spec.note}`));

  return {
    id: spec.id,
    name: spec.name,
    enabled: false,
    baseUrl: spec.baseUrl,
    searchProducts: noopList,
    getProductDetail: noopDetail,
    getNavHistory: noopHistory,
    getTenThousandYield: noopYield,
  };
}

export const OFFICIAL_ADAPTER_SPECS: OfficialAdapterSpec[] = [
  {
    id: 'bocwm',
    name: '中银理财（公开产品接口占位）',
    baseUrl: 'https://www.bocwm.cn',
    endpoint: 'https://www.bocwm.cn/webApi/cms/product/queryStaticProducts',
    note: '中银理财公开产品接口待适配，已自动降级到本地缓存',
  },
  {
    id: 'cmbwm',
    name: '招银理财（公开净值页占位）',
    baseUrl: 'https://www.cmbwealth.cn',
    note: '招银理财公开净值页待适配，已自动降级到本地缓存',
  },
  {
    id: 'bocomwm',
    name: '交银理财（公开净值页占位）',
    baseUrl: 'https://www.bocomwealth.com.cn',
    note: '交银理财公开净值页待适配，已自动降级到本地缓存',
  },
  {
    id: 'chinawm',
    name: '中国理财网（通用查询兜底占位）',
    baseUrl: 'https://www.chinawealth.com.cn',
    note: '中国理财网公开查询待适配，已自动降级到本地缓存',
  },
];
