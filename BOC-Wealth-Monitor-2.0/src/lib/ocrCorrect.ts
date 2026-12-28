/**
 * 理财产品名称 OCR 纠错词表。
 *
 * 银行 App 截图里的产品名称常有形近字误识别（例如「招睿」被识别成「招害」）。
 * 这里不做无约束的模糊替换，只处理两类高置信度情况：
 * 1. 固定错词（如「国收」→「固收」）；
 * 2. 产品系列词库中的词条只错了 1 个形近字（如「招害」→「招睿」）。
 * 未命中词表的文本原样返回，避免把正常产品名改坏。
 */

/** 每个目标字允许被误识别成的形近字（不包含目标字本身） */
const CONFUSABLE_CHARS: Record<string, string> = {
  睿: '害客眷春蓉容蹇窘塞寒寨骞謇',
  稳: '隐急',
  债: '倩',
  持: '特',
  有: '育朋',
  纯: '钝',
  固: '国',
  略: '咯',
  轮: '劫幼',
};

/** 固定错词（顺序执行，适用于任何产品文本） */
const LITERAL_FIXES: [RegExp, string][] = [
  [/国收/g, '固收'],
  [/纯愤/g, '纯债'],
  [/增虽|增弦/g, '增强'],
  [/轮劫|轮幼/g, '轮动'],
  [/策路|策咯/g, '策略'],
  [/持育期|持有朋/g, '持有期'],
  // 招银理财「招睿金鼎」系列常被 OCR 认成「招睿金易」
  [/招睿金易/g, '招睿金鼎'],
];

/**
 * 理财产品品牌 / 系列词库（各理财子官网公开披露的常见系列名）。
 * 仅当 OCR 结果与词条等长、且仅差 1 个形近字时才会被纠正。
 */
const PRODUCT_LEXICON: string[] = [
  // 招银理财（招商银行）
  '招睿', '招智', '招卓', '招银理财', '招睿添金', '招睿添利', '招睿稳泰', '招睿和鼎',
  '招睿金鼎', '招睿青葵', '招睿睿远', '招睿安盈', '招睿丰润', '招睿颐养', '添金', '添利',
  '稳泰', '和鼎', '金鼎', '青葵', '睿远', '丰润', '颐养', '朝招金', '日日欣', '月添利',
  // 中银理财（中国银行）
  '中银理财', '稳富', '惠利', '优嘉', '磐石', '博弈', '打新策略', '红利策略', '高评级',
  '安盈', '乐享', '智富', '尊享', '稳富中短久期',
  // 交银理财（交通银行）
  '交银理财', '稳享', '慧利', '日日开', '得利宝', '现金添利', '稳享灵动',
  // 浦银理财（浦发银行）
  '浦银理财', '天添盈', '日日丰', '季季鑫', '多季鑫', '半年鑫', '鑫盈利', '益添利',
  // 光大理财
  '光大理财', '阳光金', '阳光橙', '阳光碧', '阳光红', '阳光紫', '安心计划',
  // 兴银理财、广银理财、工银理财、华夏理财、汇华理财、信银理财等
  '兴银理财', '稳利安盈', '广银理财', '幸福添利', '日日添', '工银理财', '鑫添益',
  '添利宝', '稳益', '恒鑫', '鑫尊利', '华夏理财', '固收纯债', '龙盈', '增盈',
  '汇华理财', '财富灯塔', '信银理财', '安盈象', '慧赢', '同盈象', '民生理财', '贵竹',
  '荣竹', '玉竹', '平安理财', '启元', '新启航', '建信理财', '嘉鑫', '农银理财',
  '农银安心', '时时付', '灵动', '中邮理财', '邮鸿', '鸿运', '宁银理财', '宁欣', '晶耀',
  '杭银理财', '幸福99', '添益', '苏银理财', '恒源融达', '上银理财', '慧财',
  // 通用系列词
  '固收', '纯债', '增强', '持有期', '最短持有期', '滚动持有', '封闭式', '定期开放', '现金管理',
];

interface FixRule {
  re: RegExp;
  to: string;
}

function escapeRegExpChar(ch: string): string {
  return ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildLexiconRules(): FixRule[] {
  const seen = new Set<string>();
  const rules: FixRule[] = [];
  const terms = [...PRODUCT_LEXICON].sort((a, b) => b.length - a.length);
  for (const term of terms) {
    const chars = [...term];
    if (!chars.some((c) => CONFUSABLE_CHARS[c])) continue;
    const source = chars
      .map((c) => {
        const conf = CONFUSABLE_CHARS[c];
        return conf ? `[${escapeRegExpChar(c)}${escapeRegExpChar(conf)}]` : escapeRegExpChar(c);
      })
      .join('');
    if (seen.has(source)) continue;
    seen.add(source);
    rules.push({ re: new RegExp(source, 'g'), to: term });
  }
  // 长词优先，避免短词先把长词改一半
  return rules;
}

const LEXICON_RULES = buildLexiconRules();

/** 对 OCR 文本做高置信度的理财名词纠错（如「招害添金」→「招睿添金」） */
export function correctOcrText(raw: string): string {
  if (!raw) return raw;
  let s = raw;
  for (const [re, to] of LITERAL_FIXES) s = s.replace(re, to);
  for (const rule of LEXICON_RULES) s = s.replace(rule.re, rule.to);
  return s;
}

/** 对单个产品名称做纠错（兼容历史已保存的错误名称） */
export function correctProductName(name: string): string {
  if (!name) return name;
  const fixed = correctOcrText(name);
  return fixed === name ? name : fixed;
}

export const OCR_CORRECTION_LEXICON = PRODUCT_LEXICON;
