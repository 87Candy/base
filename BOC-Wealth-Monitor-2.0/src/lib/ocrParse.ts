import type { HoldingStatus } from '../types';
import { todayISO } from './format';
import { correctOcrText } from './ocrCorrect';

/**
 * 银行 App 持仓详情截图 OCR 文本解析结果。
 * 仅用于表单预填，所有字段都需要用户确认后才会写入本机。
 */
export interface OcrParsedFields {
  name?: string;
  code?: string;
  channel?: string;
  shares?: number;
  currentValue?: number;
  navLatest?: number;
  navDate?: string;
  buyNav?: number;
  buyDate?: string;
  /** 截图中没有识别到买入/确认日期，buyDate 只是默认成了今天（需用户核对，否则持仓年化会偏高） */
  buyDateEstimated?: boolean;
  /** 截图中没有识别到持仓收益/收益率，buyNav 只是默认按最新净值填的（需用户核对，否则持仓收益率显示 0.00%） */
  buyNavEstimated?: boolean;
  costAmount?: number;
  profit?: number;
  profitRate?: number;
  yield7d?: number;
  yield14d?: number;
  tenThousandYield?: number;
  maturityDate?: string;
  status?: HoldingStatus;
  /** 是否对 OCR 结果做过形近字/固定错词纠正 */
  autoCorrected?: boolean;
  /** 识别出产品代码后，已按官网净值列表里的官方名称覆盖 OCR 名称（如 招睿金易 → 招睿金鼎） */
  nameCorrectedByCode?: boolean;
  /** 成功识别的字段说明（用于界面展示） */
  recognized: string[];
}

const CODE_RE = /^[A-Z0-9]{5,24}$/;

/**
 * 明确语境（括号/标签）下的代码：
 * - 字母+数字混合，如 CYQWFZQDXCL14D2A
 * - 纯字母，如 WFZDJQRKA
 * - 纯数字，如交银理财 5811226580（6~14 位）
 * 未加标签的纯数字仍不作为代码，避免把金额/账号误当产品代码。
 */
function isExplicitCode(code: string): boolean {
  if (!CODE_RE.test(code)) return false;
  if (/^\d+$/.test(code)) return code.length >= 6 && code.length <= 14;
  if (/[A-Z]/.test(code) && /\d/.test(code)) return true;
  return /^[A-Z]{5,24}$/.test(code);
}

function normalizeText(raw: string): string {
  let s = raw.replace(/\r\n?/g, '\n');
  // 全角 ASCII → 半角
  s = s.replace(/[\uFF01-\uFF5E]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  s = s.replace(/\u3000/g, ' ');
  s = s.replace(/[％]/g, '%').replace(/[，]/g, ',');
  // 中文日期统一为 2026/12/24
  s = s.replace(
    /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日?/g,
    (_, y: string, m: string, d: string) => `${y}/${m}/${d}`,
  );
  // OCR 偶尔会把年份多识别一位（如「2027/01/22」→「20271/01/22」），仅在月份/日期合法时修正
  s = s.replace(
    /(^|\D)(20\d{2})\d\s*([/\-.])\s*(\d{1,2})\s*\3\s*(\d{1,2})(?!\d)/g,
    (m, prefix: string, y: string, sep: string, mo: string, d: string) => {
      const month = Number(mo);
      const day = Number(d);
      if (month < 1 || month > 12 || day < 1 || day > 31) return m;
      return `${prefix}${y}${sep}${mo}${sep}${d}`;
    },
  );
  return s;
}

function toNumber(raw: string | undefined | null): number | undefined {
  if (!raw) return undefined;
  let s = raw.replace(/,/g, '').replace(/\s+/g, '');
  // 修正数字上下文中常见的 OCR 误识别
  if (/[0-9]/.test(s)) {
    s = s.replace(/[Oo]/g, '0').replace(/[lI|]/g, '1');
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
}

function pad2(n: string): string {
  return n.padStart(2, '0');
}

/** 将 2026/2/10 或 12/22 归一化为 YYYY-MM-DD */
function toISODate(y: string | undefined, m: string, d: string): string | undefined {
  const month = Number(m);
  const day = Number(d);
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  let year = y ? Number(y) : new Date().getFullYear();
  if (!y) {
    const now = new Date();
    const candidate = new Date(year, month - 1, day);
    // 没有年份的净值日期，若晚于今天则视为去年
    if (candidate.getTime() > now.getTime() + 7 * 86400000) year -= 1;
  }
  return `${year}-${pad2(String(month))}-${pad2(String(day))}`;
}

const DATE_RE = /(\d{4})\s*[/\-.]\s*(\d{1,2})\s*[/\-.]\s*(\d{1,2})/;

function dateFromMatch(m: RegExpMatchArray | null): string | undefined {
  if (!m) return undefined;
  return toISODate(m[1], m[2], m[3]);
}

/** 在指定标签后查找日期：收集标签后（同行或最多后两行内）出现的所有日期 */
function collectDatesAfterLabel(text: string, labels: string[]): string[] {
  const lines = text.split('\n');
  const found: string[] = [];
  for (const label of labels) {
    const sameLineRe = new RegExp(
      `${label}[^\\d\\n]{0,16}(\\d{4}\\s*[/\\-.]\\s*\\d{1,2}\\s*[/\\-.]\\s*\\d{1,2})`,
      'g',
    );
    for (const m of text.matchAll(sameLineRe)) {
      const d = dateFromMatch(m[1].match(DATE_RE));
      if (d) found.push(d);
    }
    lines.forEach((line, idx) => {
      if (!line.includes(label)) return;
      // 标签后同一行已有完整日期时不再向下一行查找
      if (DATE_RE.test(line.slice(line.indexOf(label)))) return;
      for (let i = idx; i <= Math.min(idx + 2, lines.length - 1); i += 1) {
        const dm = lines[i].match(DATE_RE);
        if (dm) {
          const d = dateFromMatch(dm);
          if (d) found.push(d);
          break;
        }
      }
    });
  }
  return found;
}

/** 取标签后最早的一个日期 */
function extractDateAfterLabel(text: string, labels: string[]): string | undefined {
  const dates = collectDatesAfterLabel(text, labels).sort();
  return dates[0];
}

function isNoiseLine(line: string): boolean {
  const t = line.trim();
  if (t.length < 2) return true;
  if (/^[\d\s.,%+\-/:()（）]+$/.test(t)) return true;
  return /持仓详情|净值观察|新增持仓|快捷操作|参考市值|持仓市值|最新收益|持仓收益|累计收益|收益率|持有份额|可用份额|份额明细|最早可赎回|份额确认|分红方式|资金账户|测算数据|仅供参考|展开|产品详情|资产详情|收益明细/.test(
    t,
  );
}

/** 理财名词纠错，规则见 ocrCorrect.ts（如「招害」→「招睿」） */
function fixOcrTerms(raw: string): string {
  return correctOcrText(raw);
}

function cleanName(line: string): string {
  return fixOcrTerms(
    line
      .replace(/[（(]\s*[A-Za-z0-9]{5,24}\s*[）)]/g, '')
      .replace(/^(产品名称|产品|名称)\s*[:：]?\s*/, '')
      .replace(/^[\s•·\-*>＜<]+|[\s>＞<＜]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim(),
  );
}

function cjkCount(s: string): number {
  return (s.match(/[\u4e00-\u9fa5]/g) || []).length;
}

function looksLikeName(line: string): boolean {
  const raw = line.trim();
  // 状态栏时间、电量、金额等噪声行（如 “23:47¢ HHEAC 5”）
  if (/^\d{1,2}\s*[:：]\s*\d{2}/.test(raw)) return false;
  if (/\d{1,2}:\d{2}/.test(raw)) return false;
  if (/[¥$*]/.test(raw) || /\*{2,}/.test(raw)) return false;
  const t = cleanName(raw);
  if (t.length < 4 || t.length > 48) return false;
  if (cjkCount(t) < 4) return false;
  if (isNoiseLine(t)) return false;
  // 纯标签行
  if (/[:：]$/.test(t)) return false;
  return (
    /理财|稳富|招睿|慧利|纯债|固收|增强|持有期|基金|净值|现金|添利|鑫远|信用|日开|定开|封闭|久期|系列|策略|轮动|稳健|双利|安享|丰利/.test(
      t,
    ) || t.length >= 8
  );
}

function extractCode(text: string): string | undefined {
  const paren = [...text.matchAll(/[（(]\s*([A-Za-z0-9]{5,24})\s*[）)]/g)]
    .map((m) => m[1].toUpperCase())
    .filter(isExplicitCode);
  if (paren.length > 0) return paren[0];

  const labeled = text.match(
    /(?:产品代码|理财代码|基金代码|产品编号|代码)\s*[:：]?\s*([A-Za-z0-9]{5,24})/,
  );
  if (labeled) {
    const c = labeled[1].toUpperCase();
    if (isExplicitCode(c)) return c;
  }

  // 无括号/标签的兜底：只接受同时含字母和数字的 token，避免把英文单词误当代码
  const tokens = [...text.matchAll(/(?:^|[^A-Za-z0-9])([A-Za-z][A-Za-z0-9]{5,23})(?![A-Za-z0-9])/g)]
    .map((m) => m[1].toUpperCase())
    .filter((c) => CODE_RE.test(c) && /\d/.test(c));
  return tokens[0];
}

function extractName(text: string): string | undefined {
  const lines = text.split('\n').map((l) => l.trim());
  // 0) 名称与代码同一行：“稳富中短久期日开A（WFZDJQRKA）” → 取括号前
  for (const line of lines) {
    const m = line.match(/^(.*?)[（(]\s*[A-Za-z0-9]{5,24}\s*[）)]/);
    if (m && looksLikeName(m[1])) return cleanName(m[1]);
  }
  // 1) 产品代码单独成行时，上一行通常是产品名称
  const codeIdx = lines.findIndex((l) => /^[（(]\s*[A-Za-z0-9]{5,24}\s*[）)]$/.test(l));
  if (codeIdx > 0) {
    for (let i = codeIdx - 1; i >= Math.max(0, codeIdx - 2); i -= 1) {
      if (looksLikeName(lines[i])) return cleanName(lines[i]);
    }
  }
  // 2) 全文中寻找最像产品名的行（优先包含“理财/持有期/固收/日开”等关键词）
  const candidates = lines.filter(looksLikeName).map(cleanName);
  const preferred = candidates.find((c) =>
    /理财|稳富|招睿|慧利|纯债|固收|增强|持有期|日开|定开|久期|添利|鑫远|信用|指数|轮动|策略/.test(c),
  );
  return preferred ?? candidates[0];
}

function extractNumberAfterLabels(text: string, labels: string[]): number | undefined {
  for (const label of labels) {
    const re = new RegExp(
      `${label}\\s*[:：]?[^\\d+\\-\\n]{0,8}([+-]?\\d[\\d,]*(?:\\.\\d+)?)`,
    );
    const m = text.match(re);
    if (m) {
      const v = toNumber(m[1]);
      if (v !== undefined) return v;
    }
  }
  return undefined;
}

const YIELD7_PATTERNS = [
  '(?:^|[^0-9])7\\s*日\\s*年化(?:收益率)?',
  '(?:^|[^0-9])七\\s*日\\s*年化(?:收益率)?',
  '(?:^|[^0-9])近\\s*7\\s*日(?:年化|收益率)?',
  '(?:^|[^0-9])7\\s*日\\s*收益率',
  '(?:^|[^0-9])7\\s*日\\s*收益',
  '(?:^|[^0-9])7\\s*天\\s*年化',
  '(?:^|[^0-9])7\\s*日',
];

const YIELD14_PATTERNS = [
  '(?:^|[^0-9])14\\s*日\\s*年化(?:收益率)?',
  '(?:^|[^0-9])十四\\s*日\\s*年化(?:收益率)?',
  '(?:^|[^0-9])近\\s*14\\s*日(?:年化|收益率)?',
  '(?:^|[^0-9])14\\s*日\\s*收益率',
  '(?:^|[^0-9])14\\s*日\\s*收益',
  '(?:^|[^0-9])14\\s*天\\s*年化',
  '(?:^|[^0-9])14\\s*日',
];

/** 在收益率标签后匹配百分数（如 “7日年化 1.85%”“近14日收益率：3.09 %”），允许标签与数值换行 */
function extractPercentAfterLabels(text: string, labelPatterns: string[]): number | undefined {
  for (const label of labelPatterns) {
    const re = new RegExp(`${label}\\s*[:：]?[^\\d+\\-%\\n]{0,12}([+-]?\\d+(?:\\.\\d+)?)\\s*%`);
    const m = text.match(re);
    if (m) {
      const v = toNumber(m[1]);
      if (v !== undefined) return v;
    }
  }
  return undefined;
}

function extractNav(text: string): { navLatest?: number; navDate?: string } {
  // 净值(12/22) 1.018131 / 单位净值(2026-12-22)：1.0181
  const withDate = text.match(
    /(?:最新净值|单位净值|产品净值|净值)\s*[（(]?\s*(?:(\d{4})\s*[/\-.]\s*)?(\d{1,2})\s*[/\-.]\s*(\d{1,2})\s*[)）]?\s*[:：]?\s*([0-9]+\.[0-9]+)/,
  );
  if (withDate) {
    return {
      navLatest: toNumber(withDate[4]),
      navDate: toISODate(withDate[1], withDate[2], withDate[3]),
    };
  }
  // 最新净值：1.018131（无日期）
  const plain = text.match(/(?:最新净值|单位净值|产品净值|净值)\s*[:：]?\s*([0-9]+\.[0-9]{3,})/);
  if (plain) return { navLatest: toNumber(plain[1]) };
  return {};
}

function extractShares(text: string): number | undefined {
  const sectionIdx = text.indexOf('份额明细');
  const head = sectionIdx > 0 ? text.slice(0, sectionIdx) : text;
  const patterns = [
    /(?:持有份额|持仓份额|产品份额|总份额|份额)\s*[:：]?[^\d+\-\n]{0,6}([+-]?\d[\d,]*(?:\.\d+)?)/,
  ];
  for (const scope of [head, text]) {
    for (const re of patterns) {
      const m = scope.match(re);
      if (m) {
        const v = toNumber(m[1]);
        if (v !== undefined && v > 0) return v;
      }
    }
  }
  return undefined;
}

function extractProfit(text: string): number | undefined {
  // 优先使用“累计收益 +172.81”这类同行标签
  for (const re of [
    /累计收益\s*[:：]?[^\d+\-\n]{0,6}([+-]?\d[\d,]*(?:\.\d+)?)/,
    /(?:持仓收益|持有收益)(?!率)\s*[:：]?[^\d+\-\n]{0,6}([+-]?\d[\d,]*(?:\.\d+)?)/,
  ]) {
    const m = text.match(re);
    if (m) {
      const v = toNumber(m[1]);
      if (v !== undefined) return v;
    }
  }
  // 多列布局：标签一行，数值在下一行，如 最新收益/持仓收益/持仓收益率 → +6.86 +172.81 0.83%
  const lines = text.split('\n');
  for (let i = 0; i < lines.length - 1; i += 1) {
    const line = lines[i];
    if (/持仓收益(?!率)/.test(line) && /最新收益|持仓收益/.test(line)) {
      const next = lines[i + 1];
      const nums = [...next.matchAll(/[+-]?\d[\d,]*(?:\.\d+)?/g)]
        .map((m) => ({ raw: m[0], index: m.index ?? 0 }))
        .filter((m) => !/%/.test(next.slice(m.index + m.raw.length, m.index + m.raw.length + 1)));
      if (nums.length >= 2) {
        const v = toNumber(nums[1].raw);
        if (v !== undefined) return v;
      } else if (nums.length === 1) {
        const v = toNumber(nums[0].raw);
        if (v !== undefined) return v;
      }
    }
  }
  return undefined;
}

function extractProfitRate(text: string): number | undefined {
  const same = text.match(/持仓收益率\s*[:：]?[^\d%\n]{0,8}([+-]?\d+(?:\.\d+)?)\s*%/);
  if (same) return toNumber(same[1]);

  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!/持仓收益率|持有收益率|收益率/.test(line)) continue;
    // “7日年化收益率 / 14日年化收益率”是产品收益率，不是这笔持仓的持仓收益率
    if (/年化|7\s*日|七日|14\s*日|十四日|近\s*\d+\s*日/.test(line)) continue;
    // 同一行取最后一个百分数，否则取下一行最后一个百分数
    const scope = /%/.test(lines[i]) ? lines[i] : lines[i + 1] ?? '';
    const percents = [...scope.matchAll(/([+-]?\d+(?:\.\d+)?)\s*%/g)];
    if (percents.length > 0) return toNumber(percents[percents.length - 1][1]);
  }
  // 兜底：全文第一个百分数（排除年化类）
  const all = [...text.matchAll(/([+-]?\d+(?:\.\d+)?)\s*%/g)];
  for (const m of all) {
    const before = text.slice(Math.max(0, (m.index ?? 0) - 12), m.index ?? 0);
    if (/年化|7日|七日|14日|近\d/.test(before)) continue;
    return toNumber(m[1]);
  }
  return undefined;
}

function detectChannel(text: string): string | undefined {
  const map: [RegExp, string][] = [
    [/中国银行|中行/, '中行'],
    [/招商银行|招行/, '招行'],
    [/交通银行|交行/, '交行'],
    [/中信银行|中信/, '中信'],
    [/工商银行|工行/, '工行'],
    [/建设银行|建行/, '建行'],
    [/农业银行|农行/, '农行'],
    [/邮储银行|邮储/, '邮储'],
    [/浦发银行|浦发/, '浦发'],
    [/民生银行|民生/, '民生'],
    [/兴业银行|兴业/, '兴业'],
    [/平安银行/, '平安'],
    [/光大银行|光大/, '光大'],
    [/华夏银行|华夏/, '华夏'],
    [/广发银行|广发/, '广发'],
  ];
  for (const [re, name] of map) if (re.test(text)) return name;
  return undefined;
}

function round(n: number, digits: number): number {
  const p = 10 ** digits;
  return Math.round(n * p) / p;
}

/**
 * 解析持仓详情截图 OCR 文本，输出可用于表单预填的字段。
 * 解析不到或不确定的字段保持 undefined，由用户在表单中手动补全。
 */
export function parseHoldingText(rawText: string): OcrParsedFields {
  const normalized = normalizeText(rawText);
  const text = fixOcrTerms(normalized);
  const result: OcrParsedFields = { recognized: [] };
  if (text !== normalized) result.autoCorrected = true;

  const code = extractCode(text);
  const name = extractName(text);
  if (name) {
    result.name = name;
    result.recognized.push('产品名称');
  }
  if (code) {
    result.code = code;
    result.recognized.push('产品代码');
  }

  const channel = detectChannel(text);
  if (channel) {
    result.channel = channel;
    result.recognized.push('渠道');
  }

  const currentValue = extractNumberAfterLabels(text, [
    '参考市值',
    '持仓市值',
    '当前市值',
    '产品市值',
    '资产市值',
    '总市值',
    '市值',
  ]);
  if (currentValue !== undefined) {
    result.currentValue = round(currentValue, 2);
    result.recognized.push('参考市值');
  }

  let shares = extractShares(text);
  const nav = extractNav(text);
  let navLatest = nav.navLatest;
  if (navLatest !== undefined) {
    result.navLatest = navLatest;
    result.recognized.push('最新净值');
  }
  if (nav.navDate) {
    result.navDate = nav.navDate;
    result.recognized.push('净值日期');
  }

  // 缺失字段互相推导
  if (shares === undefined && currentValue !== undefined && navLatest) {
    shares = currentValue / navLatest;
  }
  if (navLatest === undefined && currentValue !== undefined && shares) {
    navLatest = currentValue / shares;
    result.navLatest = round(navLatest, 6);
    result.recognized.push('最新净值（由市值/份额推算）');
  }
  if (shares !== undefined) {
    result.shares = round(shares, 4);
    result.recognized.push('持有份额');
  }

  const profit = extractProfit(text);
  if (profit !== undefined) {
    result.profit = round(profit, 2);
    result.recognized.push('持仓收益');
  }

  const profitRate = extractProfitRate(text);
  if (profitRate !== undefined) {
    result.profitRate = profitRate;
    result.recognized.push('持仓收益率');
  }

  // 本金与买入净值：本金 = 市值 - 持仓收益；买入净值 = 本金 / 份额
  if (currentValue !== undefined && profit !== undefined) {
    const cost = currentValue - profit;
    if (cost > 0) {
      result.costAmount = round(cost, 2);
      if (shares && shares > 0) {
        result.buyNav = round(cost / shares, 6);
        result.recognized.push('买入净值（由本金/份额推算）');
      }
    }
  }
  // 没识别到持仓收益但有持仓收益率：本金 = 市值 / (1 + 收益率)
  if (
    result.buyNav === undefined &&
    currentValue !== undefined &&
    profitRate !== undefined &&
    profitRate > -100 &&
    shares &&
    shares > 0
  ) {
    const cost = currentValue / (1 + profitRate / 100);
    if (cost > 0) {
      result.costAmount = round(cost, 2);
      result.buyNav = round(cost / shares, 6);
      result.recognized.push('买入净值（由市值与持仓收益率推算）');
    }
  }
  if (result.buyNav === undefined && result.navLatest !== undefined) {
    // 没有收益信息时，默认按最新净值作为买入净值，用户可在表单中修改
    result.buyNav = result.navLatest;
    result.buyNavEstimated = true;
  }

  const confirmedDate = extractDateAfterLabel(text, ['份额确认日', '确认日期', '买入日期', '购买日期']);
  if (confirmedDate) {
    result.buyDate = confirmedDate;
    result.recognized.push('份额确认日（买入日期）');
  } else {
    result.buyDate = todayISO();
    result.buyDateEstimated = true;
  }

  const maturityDate = extractDateAfterLabel(text, [
    '最早可赎回日期',
    '可赎回日期',
    '赎回日期',
    '到期日',
    '到期日期',
  ]);
  if (maturityDate) {
    result.maturityDate = maturityDate;
    result.recognized.push('最早可赎回日期');
    result.status = maturityDate <= todayISO() ? 'redeem' : 'hold';
    result.recognized.push(maturityDate <= todayISO() ? '状态：可赎回' : '状态：持有中');
  } else {
    result.status = 'hold';
  }

  const tenThousandYield = extractNumberAfterLabels(text, ['万份收益', '万收', '每万份收益']);
  if (tenThousandYield !== undefined) {
    result.tenThousandYield = tenThousandYield;
    result.recognized.push('万份收益');
  }

  // 部分银行截图会展示 7 日/14 日年化（或近 7/14 日收益率），能识别就直接带入表单；
  // 没有展示时留空，由净值历史累积后自动计算或由用户手动补录。
  const yield7d = extractPercentAfterLabels(text, YIELD7_PATTERNS);
  if (yield7d !== undefined) {
    result.yield7d = round(yield7d, 2);
    result.recognized.push('7日收益');
  }
  const yield14d = extractPercentAfterLabels(text, YIELD14_PATTERNS);
  if (yield14d !== undefined) {
    result.yield14d = round(yield14d, 2);
    result.recognized.push('14日收益');
  }

  return result;
}

/** 是否至少识别出一个关键字段 */
export function hasUsefulFields(fields: OcrParsedFields): boolean {
  return Boolean(
    fields.name ||
      fields.code ||
      fields.shares !== undefined ||
      fields.currentValue !== undefined ||
      fields.navLatest !== undefined,
  );
}
