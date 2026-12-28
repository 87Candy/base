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
/**
 * 官网产品全称 → 界面常用简称：
 * 去掉开头的理财子品牌（如「招银理财」）和结尾的「固定收益类理财计划 / 理财产品」等后缀，
 * 例如「招银理财招睿金鼎90天持有期1号固定收益类理财计划」→「招睿金鼎90天持有期1号」。
 */
export function shortOfficialName(name: string | null | undefined): string {
  let s = (name ?? '').trim();
  if (!s) return '';
  s = s.replace(/^(?:招银理财|交银理财|中银理财|华夏理财|光大理财|兴银理财|广银理财|工银理财|信银理财|民生理财|平安理财|建信理财|农银理财|中邮理财|宁银理财|杭银理财|苏银理财|上银理财|浦银理财|汇华理财|渤银理财|施罗德交银理财)/, '');
  s = s.replace(/(?:固定收益类)?(?:开放式|封闭式)?(?:净值型)?(?:理财计划|理财产品)$/, '');
  return s.trim() || (name ?? '').trim();
}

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
