#!/usr/bin/env node
/**
 * 云端定时抓取：中国银行官网「代销理财产品净值」全量列表（每日自动运行）
 *
 * - 抓取 200 页公开净值列表（约 9500+ 只理财/代销产品），全部为官网公开披露信息；
 * - 与历史净值库（nav-store/history）合并，滚动保留最近 HISTORY_KEEP_DAYS 天，
 *   据此计算每只产品的 7 日 / 14 日区间收益（与 App 内 calcPeriodYield 口径一致）；
 * - 输出静态 JSON 到 public/data/nav/（随 GitHub Pages 发布，供 App 跨域读取）：
 *     index.json             抓取元信息（时间、来源、数量、分片列表）
 *     latest/<前两位>.json   该分片内每只产品的最新净值、日期、累计净值、万份收益、日增长率、7/14 日收益
 * - 内容未变的文件不重写（分片沿用旧 updatedAt），避免每次运行提交未变数据；
 * - 网络请求用 node:http/https 并强制 IPv4（Runner 上 undici fetch 会因 IPv6 超时）；
 * - 只依赖 Node 内置模块，无第三方依赖；不访问任何账户/隐私数据，不绕过验证码。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';

const ORIGIN = 'https://www.bankofchina.com';
const LIST_PATH = '/sourcedb/srfd6_2024/';
const SOURCE_URL = `${ORIGIN}${LIST_PATH}`;
const SOURCE_NAME = '中国银行官网 · 代销理财产品净值列表（公开披露）';

const UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

const CONCURRENCY = 6;
const RETRIES = 3;
const FETCH_TIMEOUT_MS = 25000;
const PAGE_HARD_LIMIT = 400;
const HISTORY_KEEP_DAYS = 50;
const MAX_POINTS_PER_CODE = 60;

const ROOT = process.cwd();
const STORE_DIR = path.resolve(ROOT, process.env.NAV_STORE_DIR || 'nav-store');
const PUBLIC_DIR = path.resolve(ROOT, process.env.NAV_PUBLIC_DIR || 'public/data/nav');
const IPO_PUBLIC_DIR = path.resolve(ROOT, process.env.IPO_PUBLIC_DIR || 'public/data/ipo');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function decodeEntities(input) {
  return input
    .replace(/&nbsp;/g, ' ')
    .replace(/&emsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"');
}

function stripTags(html) {
  return decodeEntities(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function parseNumber(raw) {
  const s = String(raw ?? '').trim();
  if (!s || s === '-' || s === '--') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** 与前端 navBackend.ts 的 codePrefix 保持一致：取产品代码前两位大写字母数字 */
export function codePrefix(code) {
  const norm = String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return (norm + '__').slice(0, 2);
}

/** 北京时间（UTC+8）的日期 YYYY-MM-DD */
function cstTodayISO(now = new Date()) {
  return new Date(now.getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function addDaysISO(iso, days) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

const round2 = (n) => Math.round(n * 100) / 100;
const round4 = (n) => Math.round(n * 10000) / 10000;

/**
 * 显式使用 IPv4 的 https 请求：
 * GitHub Actions 等纯 IPv4 环境里 DNS 会同时返回 IPv6 地址，Node 内置 fetch / https.get
 * 可能先连 IPv6 导致 ENETUNREACH / ETIMEDOUT（curl 能自动回退，Node 不一定）；
 * 这里固定 family: 4 以保证云端定时任务稳定抓到官网页面。
 */
function httpGetText(url, redirects = 0) {
  return new Promise((resolve, reject) => {
    let target;
    try {
      target = new URL(url);
    } catch (error) {
      reject(error);
      return;
    }
    const client = target.protocol === 'http:' ? http : https;
    const req = client.request(
      target,
      {
        method: 'GET',
        family: 4,
        timeout: FETCH_TIMEOUT_MS,
        headers: {
          'User-Agent': UA,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6',
          Referer: SOURCE_URL,
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location && redirects < 3) {
          res.resume();
          resolve(httpGetText(new URL(res.headers.location, target).href, redirects + 1));
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          reject(new Error(`HTTP ${status}`));
          return;
        }
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
    req.end();
  });
}

async function fetchText(url) {
  let lastError = null;
  for (let attempt = 0; attempt <= RETRIES; attempt += 1) {
    try {
      return await httpGetText(url);
    } catch (error) {
      lastError = error;
      if (attempt < RETRIES) await sleep(800 * (attempt + 1));
    }
  }
  throw lastError ?? new Error('fetch failed');
}

/** 解析列表页表格行 → 产品净值记录 */
export function parseBocRows(html) {
  const rows = [];
  const trs = html.match(/<tr[^>]*>[\s\S]*?<\/tr>/g) ?? [];
  for (const tr of trs) {
    const tds = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => stripTags(m[1]));
    if (tds.length < 8) continue;
    const code = tds[0];
    if (!/^[A-Za-z0-9]+$/.test(code)) continue;
    const nav = parseNumber(tds[2]);
    const dateMatch = tds[7].match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})/);
    if (!(nav !== null && nav > 0) || !dateMatch) continue;
    const date = `${dateMatch[1]}-${dateMatch[2].padStart(2, '0')}-${dateMatch[3].padStart(2, '0')}`;
    const wan = parseNumber(tds[4]);
    rows.push({
      code,
      name: tds[1] && tds[1] !== '-' ? tds[1] : '',
      nav,
      accNav: parseNumber(tds[3]),
      // 每万份收益仅现金管理类产品有值，0 视为无数据
      wan: wan !== null && wan > 0 ? wan : null,
      // 七日年收益率 / 日增长率：仅用于识别新上架（首日两列均为空），不参与净值计算
      y7: parseNumber(tds[5]),
      chg: parseNumber(tds[6]),
      date,
    });
  }
  return rows;
}

async function fetchAllPages() {
  const firstHtml = await fetchText(SOURCE_URL);
  const countMatch = firstHtml.match(/createPageHTML\(\s*(\d+)\s*,/);
  const parsedCount = countMatch ? Number(countMatch[1]) : 200;
  const pageCount = Math.max(1, Math.min(PAGE_HARD_LIMIT, Number.isFinite(parsedCount) ? parsedCount : 200));

  const pages = new Map([[0, firstHtml]]);
  const failed = [];
  let cursor = 1;
  const worker = async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= pageCount) return;
      const url = index === 0 ? SOURCE_URL : `${SOURCE_URL}index_${index}.html`;
      try {
        pages.set(index, await fetchText(url));
      } catch (error) {
        failed.push({ index, message: error instanceof Error ? error.message : String(error) });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(1, pageCount - 1)) }, worker));

  const rows = [];
  for (let i = 0; i < pageCount; i += 1) {
    const html = pages.get(i);
    if (!html) continue;
    rows.push(...parseBocRows(html));
  }
  return { rows, pageCount, pagesOk: pages.size, failed };
}

function dedupeRows(rows) {
  // 同一代码重复出现时保留截止日期更新的一条
  const byCode = new Map();
  for (const row of rows) {
    const prev = byCode.get(row.code);
    if (!prev || row.date > prev.date) byCode.set(row.code, row);
  }
  return byCode;
}

async function readJson(filePath, fallback) {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

async function writeJson(filePath, data) {
  const text = JSON.stringify(data);
  // 内容未变则跳过写入，避免每次运行都产生 1.5MB 的无效提交（保持仓库体积可控，同时只在无变化时不动文件）
  try {
    const prev = await fs.readFile(filePath, 'utf8');
    if (prev === text) return false;
  } catch {
    // 文件不存在：继续写
  }
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, text, 'utf8');
  return true;
}

async function loadHistoryStore() {
  const dir = path.join(STORE_DIR, 'history');
  const store = new Map();
  let files = [];
  try {
    files = await fs.readdir(dir);
  } catch {
    return store;
  }
  for (const file of files) {
    if (!file.endsWith('.json')) continue;
    const prefix = file.slice(0, -5);
    const data = await readJson(path.join(dir, file), {});
    if (data && typeof data === 'object') store.set(prefix, data);
  }
  return store;
}

/**
 * 解析历史点 [date, nav] 或 [date, nav, wan]（wan = 官方每万份收益，仅现金管理类有）
 * 返回 [nav, wan|null]；无效点返回 null
 */
function parseHistoryPoint(point) {
  if (!Array.isArray(point) || typeof point[0] !== 'string') return null;
  if (!Number.isFinite(point[1]) || point[1] <= 0) return null;
  const wan = Number.isFinite(point[2]) && point[2] > 0 ? point[2] : null;
  return [point[1], wan];
}

/** 历史点输出格式：有官方万份收益时存 3 元组，否则保持 2 元组（兼容旧数据/控制体积） */
function formatHistoryPoint(date, nav, wan) {
  return wan ? [date, nav, wan] : [date, nav];
}

/**
 * 写对外分片：内容（items）与上次一致时沿用旧 updatedAt，避免仅时间戳变化造成全量重写
 */
async function writePublicShard(filePath, meta, items, updatedAt) {
  const prev = await readJson(filePath, null);
  const stableUpdatedAt =
    prev &&
    prev.updatedAt &&
    JSON.stringify(prev.items) === JSON.stringify(items)
      ? prev.updatedAt
      : updatedAt;
  await writeJson(filePath, { updatedAt: stableUpdatedAt, ...meta, items });
}

/** 近 N 天内在中行代销净值列表首现的新上架记录（与 App 打新页发现规则一致） */
const IPO_RECENT_DAYS = 14;
const IPO_EXCLUDE = /对公|机构专属|美元|外币|欧元|日元|港币|英镑|澳元|加元|机构|私行|尊享|社保|养老金/;
const IPO_CASH_LIKE = /惠享天天|乐享天天|怡享天天|安享天添|优享天添|现金管理|现金宝|天天利|天天成长|日日金|添利宝/;
/** 中行代销净值列表名称列为空、但已核实的打新新品（代码 → 名称）；与前端 lib/ipo.ts 的 KNOWN_IPO_NAMES 保持一致 */
const IPO_KNOWN_NAMES = {
  '120110D': '招银理财招睿添金日开23号',
};

/** 与前端 lib/ipo.ts detectManager 保持一致 */
function detectIpoManager(name, code) {
  if (name.includes('施罗德交银')) return '施罗德交银理财';
  if (/中银理财/.test(name) || /^(CYQ|WF|WX|RX|QQ|HX|LX|YIX|AXTT|0HX|0YIX|HW)/.test(code)) return '中银理财';
  if (/光大理财|阳光金|阳光青/.test(name) || /^EW/.test(code)) return '光大理财';
  if (/汇华理财|财富灯塔|趋势指南|时间朋友/.test(name) || /^(DT|ZNZQ|ZNTY|PYWJ|PY2H)/.test(code)) return '汇华理财';
  if (/浦银理财|半年鑫|季季鑫|多季鑫|月月鑫|周周鑫|双周鑫|悦享利|悦丰利|天添利|天添鑫|浦享|浦安鑫/.test(name) || /^(2301|2501)/.test(code)) return '浦银理财';
  if (/交银理财/.test(name) || /^581/.test(code)) return '交银理财';
  if (/广银理财|幸福添利|鎏金/.test(name) || /^1X/.test(code)) return '广银理财';
  if (/信银理财|安盈象|慧盈象|日盈象/.test(name) || /^(AF|BF|AM)/.test(code)) return '信银理财';
  if (/兴银理财|稳添利|稳利安盈/.test(name) || /^(9A|9K|3A)/.test(code)) return '兴银理财';
  if (/平安理财|启元|天天成长/.test(name) || /^(TC|QW|QTCG)/.test(code)) return '平安理财';
  if (/招银理财|招睿/.test(name) || /^1\d{4,5}[A-Z]{1,2}$/.test(code) || /^89\d{2}[A-Z]$/.test(code)) return '招银理财';
  if (/工银理财|添利宝/.test(name) || /^2\dG/.test(code)) return '工银理财';
  if (/建信理财/.test(name) || /^JX/.test(code)) return '建信理财';
  if (/民生理财/.test(name) || /^FBAF/.test(code)) return '民生理财';
  if (/华夏理财/.test(name) || /^2\d{7}$/.test(code)) return '华夏理财';
  if (/苏银理财/.test(name) || /^J0/.test(code)) return '苏银理财';
  if (/渤银理财/.test(name)) return '渤银理财';
  if (/杭银理财/.test(name)) return '杭银理财';
  return '其他理财子';
}

/**
 * 筛出近 IPO_RECENT_DAYS 天新上架的中行代销新品：
 * 首日特征为单位净值/累计净值 1.0000、万份收益列为空或 0、七日/日增长列为空；
 * 部分新品（如招银理财 120110D）名称列也为空，此时按代码识别管理人并给出已知名称/占位名。
 */
export function collectIpoListings(byCode, today) {
  const cutoff = addDaysISO(today, -IPO_RECENT_DAYS);
  const items = [];
  for (const [code, row] of byCode) {
    if (row.nav !== 1 || row.accNav !== 1) continue;
    if (row.wan !== null || row.chg !== null || row.y7 !== null) continue;
    if (row.date < cutoff || row.date > today) continue;
    const rawName = row.name || '';
    if (rawName && (IPO_EXCLUDE.test(rawName) || IPO_CASH_LIKE.test(rawName))) continue;
    if (!rawName && /USD|JG$/i.test(code)) continue;
    const manager = detectIpoManager(rawName, code);
    // 名称列为空时：已知名称优先；中银理财无名称记录多为对公/美元等，跳过；
    // 招银理财无名称新品保留（打新页会给出「招银理财代销新品」占位名），其余理财子无名称记录先跳过，避免噪音
    if (!rawName && !IPO_KNOWN_NAMES[code] && manager !== '招银理财') continue;
    items.push({
      code,
      name: rawName || IPO_KNOWN_NAMES[code] || '',
      manager,
      listingDate: row.date,
      nav: row.nav,
    });
  }
  return items.sort((a, b) => b.listingDate.localeCompare(a.listingDate) || a.code.localeCompare(b.code));
}

function computePeriodYield(points, days) {
  if (points.length < 2) return null;
  const last = points[points.length - 1];
  const targetDate = addDaysISO(last[0], -days);
  let base = null;
  for (const point of points) {
    if (point[0] <= targetDate) base = point;
    else break;
  }
  if (!base || base === last || !(base[1] > 0)) return null;
  return round2(((last[1] - base[1]) / base[1]) * 100);
}

function estimateWan(points) {
  if (points.length < 2) return null;
  const last = points[points.length - 1];
  const prev = points[points.length - 2];
  if (!(prev[1] > 0)) return null;
  return round4(((last[1] - prev[1]) / prev[1]) * 10000);
}

async function main() {
  const startedAt = new Date();
  const today = cstTodayISO(startedAt);
  console.log(`[fetch-nav] 开始抓取 ${SOURCE_URL}（基准日 ${today}）`);

  const crawl = await fetchAllPages();
  console.log(
    `[fetch-nav] 页面 ${crawl.pagesOk}/${crawl.pageCount} 成功` +
      (crawl.failed.length ? `，失败 ${crawl.failed.length} 页：${crawl.failed.slice(0, 5).map((f) => f.index).join(',')}` : '') +
      `，原始行 ${crawl.rows.length}`,
  );
  if (crawl.pagesOk < Math.ceil(crawl.pageCount * 0.5)) {
    throw new Error(`抓取失败：成功页面不足一半（${crawl.pagesOk}/${crawl.pageCount}）`);
  }

  const byCode = dedupeRows(crawl.rows);
  console.log(`[fetch-nav] 去重后产品 ${byCode.size} 只`);

  // 合并历史净值（只保留最近 HISTORY_KEEP_DAYS 天、最多 MAX_POINTS_PER_CODE 个点）
  const cutoff = addDaysISO(today, -HISTORY_KEEP_DAYS);
  const store = await loadHistoryStore();
  const storeOut = new Map(); // prefix -> { code: [[date, nav], ...] }
  const published = new Map(); // prefix -> { code: [name, nav, date, accNav, wan, chg, y7, y14] }
  const maxDateByPrefix = new Map();
  let updatedPoints = 0;

  const getStorePrefix = (prefix) => storeOut.get(prefix) ?? store.get(prefix) ?? {};
  const ensureOut = (prefix) => {
    let obj = storeOut.get(prefix);
    if (!obj) {
      obj = { ...getStorePrefix(prefix) };
      storeOut.set(prefix, obj);
    }
    return obj;
  };

  for (const [code, row] of byCode) {
    const prefix = codePrefix(code);
    const historyObj = ensureOut(prefix);
    const prevPoints = Array.isArray(historyObj[code]) ? historyObj[code] : [];
    const map = new Map(); // date -> [nav, wan|null]
    for (const point of prevPoints) {
      const parsed = parseHistoryPoint(point);
      if (parsed && point[0] >= cutoff) map.set(point[0], parsed);
    }
    // 长期无更新的产品（最新净值日早于保留窗口）至少保留最近一个旧点，避免每天重复计数
    if (map.size === 0) {
      for (let i = prevPoints.length - 1; i >= 0; i -= 1) {
        const parsed = parseHistoryPoint(prevPoints[i]);
        if (parsed) {
          map.set(prevPoints[i][0], parsed);
          break;
        }
      }
    }
    const prev = map.get(row.date);
    const prevWan = prev ? prev[1] : null;
    // 现金管理类产品的净值恒为 1 不变，只有官方每万份收益会变，因此 wan 变化也算新净值点
    if (!prev || prev[0] !== row.nav || prevWan !== (row.wan ?? null)) updatedPoints += 1;
    const wan = row.wan ?? prevWan ?? null;
    map.set(row.date, [row.nav, wan]);
    const points = [...map.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .slice(-MAX_POINTS_PER_CODE)
      .map(([date, [nav, pointWan]]) => formatHistoryPoint(date, nav, pointWan));
    historyObj[code] = points;

    const y7 = computePeriodYield(points, 7);
    const y14 = computePeriodYield(points, 14);
    let items = published.get(prefix);
    if (!items) {
      items = {};
      published.set(prefix, items);
    }
    items[code] = [row.name, row.nav, row.date, row.accNav, row.wan, row.chg, y7, y14];
    if (!maxDateByPrefix.has(prefix) || row.date > maxDateByPrefix.get(prefix)) maxDateByPrefix.set(prefix, row.date);
  }

  // 本次未抓到（例如个别页面失败）但历史库里有记录的产品：保留最后一次已知净值
  for (const [prefix, historyObj] of storeOut) {
    let items = published.get(prefix);
    if (!items) {
      items = {};
      published.set(prefix, items);
    }
    for (const [code, points] of Object.entries(historyObj)) {
      if (items[code] || !Array.isArray(points) || points.length === 0) continue;
      const last = points[points.length - 1];
      items[code] = ['', last[1], last[0], null, null, null, computePeriodYield(points, 7), computePeriodYield(points, 14)];
      if (!maxDateByPrefix.has(prefix) || last[0] > maxDateByPrefix.get(prefix)) {
        maxDateByPrefix.set(prefix, last[0]);
      }
    }
  }

  const updatedAt = new Date().toISOString();
  const prefixes = [...published.keys()].sort();

  // 写历史净值库（供下次合并；只保留最近 50 天，体积可控）
  for (const prefix of [...storeOut.keys()].sort()) {
    const historyObj = storeOut.get(prefix);
    const sorted = {};
    for (const code of Object.keys(historyObj).sort()) sorted[code] = historyObj[code];
    await writeJson(path.join(STORE_DIR, 'history', `${prefix}.json`), sorted);
  }

  // 写对外发布的静态 JSON
  for (const prefix of prefixes) {
    const items = published.get(prefix);
    const sortedItems = {};
    for (const code of Object.keys(items).sort()) sortedItems[code] = items[code];
    const shardDate = maxDateByPrefix.get(prefix) ?? null;
    await writePublicShard(
      path.join(PUBLIC_DIR, 'latest', `${prefix}.json`),
      { prefix, latestDate: shardDate },
      sortedItems,
      updatedAt,
    );

    // 对外发布滚动历史（每日净值/官方万份收益，最多 50 天），供每周持仓金币表等统计使用
    const historyObj = storeOut.get(prefix) ?? {};
    const sortedHistory = {};
    for (const code of Object.keys(historyObj).sort()) sortedHistory[code] = historyObj[code];
    await writePublicShard(
      path.join(PUBLIC_DIR, 'history', `${prefix}.json`),
      { prefix, historyDays: HISTORY_KEEP_DAYS },
      sortedHistory,
      updatedAt,
    );
  }

  let latestDate = null;
  for (const d of maxDateByPrefix.values()) if (!latestDate || d > latestDate) latestDate = d;

  const index = {
    updatedAt,
    source: SOURCE_NAME,
    sourceUrl: SOURCE_URL,
    pageCount: crawl.pageCount,
    pagesOk: crawl.pagesOk,
    pagesFailed: crawl.failed.length,
    count: byCode.size,
    historyDays: HISTORY_KEEP_DAYS,
    latestDate,
    prefixes,
  };
  await writeJson(path.join(PUBLIC_DIR, 'index.json'), index);

  // 同步输出「中行代销新上架发现」供打新页合并（内容不变时沿用旧 updatedAt，避免无意义提交）
  const ipoItems = collectIpoListings(byCode, today);
  const ipoPath = path.join(IPO_PUBLIC_DIR, 'live.json');
  const prevIpo = await readJson(ipoPath, null);
  const ipoUpdatedAt =
    prevIpo && prevIpo.updatedAt && JSON.stringify(prevIpo.items) === JSON.stringify(ipoItems)
      ? prevIpo.updatedAt
      : updatedAt;
  await writeJson(ipoPath, {
    updatedAt: ipoUpdatedAt,
    source: SOURCE_NAME,
    sourceUrl: SOURCE_URL,
    recentDays: IPO_RECENT_DAYS,
    items: ipoItems,
  });
  console.log(`[fetch-nav] 打新新上架发现 ${ipoItems.length} 只（近 ${IPO_RECENT_DAYS} 天）`);

  await writeJson(path.join(STORE_DIR, 'meta.json'), {
    ...index,
    updatedPoints,
    durationMs: Date.now() - startedAt.getTime(),
  });

  console.log(
    `[fetch-nav] 完成：${byCode.size} 只产品 / ${prefixes.length} 个分片，最新净值日 ${latestDate}，` +
      `新增或更新净值点 ${updatedPoints}，耗时 ${((Date.now() - startedAt.getTime()) / 1000).toFixed(1)}s`,
  );
}

main().catch((error) => {
  console.error('[fetch-nav] 失败：', error instanceof Error ? error.stack || error.message : error);
  process.exitCode = 1;
});
