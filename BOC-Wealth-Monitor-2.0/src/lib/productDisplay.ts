import type { Product } from '../types';

/** 非真实销售渠道的占位值，不在卡片上展示 */
const PLACEHOLDER_CHANNELS = new Set(['', '手动录入', '自定义', '未知', '无', '--', '-']);

export function visibleChannel(channel: string | null | undefined): string {
  const c = (channel ?? '').trim();
  return PLACEHOLDER_CHANNELS.has(c) ? '' : c;
}

/** CUSTOM-xxx 是本地临时编号，不是真实产品代码 */
export function isTempCode(code: string | null | undefined): boolean {
  const c = (code ?? '').trim();
  return c === '' || /^CUSTOM-/i.test(c);
}

/**
 * 卡片/详情里 R2 后面的信息：
 * 有渠道显示“渠道 · 代码”，渠道为占位值时只显示“代码”；
 * 没有真实代码时显示“代码待补”，可在详情页补填。
 */
export function productMeta(product: Pick<Product, 'channel' | 'code'>): {
  channel: string;
  code: string;
  missingCode: boolean;
} {
  const channel = visibleChannel(product.channel);
  const temp = isTempCode(product.code);
  return {
    channel,
    code: temp ? '代码待补' : product.code.trim(),
    missingCode: temp,
  };
}
