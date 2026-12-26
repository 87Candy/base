#!/usr/bin/env node
/**
 * 每周二「持仓金币表」生成器（零依赖，Node 18+）
 *
 * 输入：
 *   --state <path>         WorkBuddy 云数据库 app_state.state 的 JSON（对象，或 {state: ...} 外壳，或查询结果数组）
 *   --out <dir>            输出目录，默认 E:\中银数据库
 *   --date <YYYY-MM-DD>    统计截止日（默认北京时间今天；不能晚于今天）
 *   --history-base <dir|url> 每日净值历史分片目录/地址，默认 GitHub Pages：
 *                          https://87candy.github.io/base/data/nav/history
 *
 * 输出（表头与用户模板一致）：
 *   名称 | {M}月整月总金币 | {M}月持仓天数 | {M}月持仓实收金币 | 日均金币 | {M}月持仓收益率 | 年化收益率
 *   末行「总计」；xlsx 写入：
 *     <out>/持仓金币表_YYYY-MM.xlsx                 当月滚动更新
 *     <out>/历史备份/YYYY-MM-DD_持仓金币表_YYYY-MM.xlsx  每周二备份（不覆盖）
 *
 * 口径（由用户 8 月模板反推校验）：
 *   - 金币 = 每万份收益（元/万份/日）：现金管理类取官网「每万份收益」，其余按相邻净值变化折算
 *     (今净值 - 昨净值) / 昨净值 × 10000
 *   - 整月总金币 = 当月 1 日至截止日每日金币之和（与是否持有无关）
 *   - 持仓天数 = 当月内实际持有天数（含买入日与截止日）
 *   - 持仓实收金币 = 持有期间每日金币之和
 *   - 日均金币 = 实收金币 ÷ 持仓天数
 *   - 持仓收益率 = 实收金币 ÷ 10000（即每万元本金收益，展示为 %）
 *   - 年化收益率 = 实收金币 ÷ 10000 ÷ 持仓天数 × 360
 *   - 总计行：前 4 列求和；日均 = 总实收 ÷ 总天数；收益率 = 总实收 ÷ (10000 × 只数)；
 *     年化 = 总实收 × 360 ÷ (10000 × 总天数)
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';

/* ------------------------------------ 参数 ------------------------------------ */

const argv = process.argv.slice(2);
function arg(name, fallback) {
  const i = argv.indexOf(name);
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) return argv[i + 1];
  const eq = argv.find((a) => a.startsWith(`${name}=`));
  return eq ? eq.slice(name.length + 1) : fallback;
}

const STATE_PATH = arg('--state', '.tmp/cloud-state.json');
const OUT_DIR = arg('--out', 'E:\\中银数据库');
const DATE_ARG = arg('--date', '');
const HISTORY_BASE = arg('--history-base', 'https://87candy.github.io/base/data/nav/history');
const FETCH_TIMEOUT_MS = 20000;

/* ------------------------------------ 工具 ------------------------------------ */

const round2 = (n) => Math.round(n * 100) / 100;
const round4 = (n) => Math.round(n * 10000) / 10000;

/** 北京时间（UTC+8）今天，YYYY-MM-DD */
function cstTodayISO(now = new Date()) {
  return new Date(now.getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function addDaysISO(iso, days) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

function diffDays(fromISO, toISO) {
  const [y1, m1, d1] = fromISO.split('-').map(Number);
  const [y2, m2, d2] = toISO.split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}

/** 与 fetch-nav.mjs / navBackend.ts 一致：产品代码前两位大写字母数字 */
function codePrefix(code) {
  const norm = String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return (norm + '__').slice(0, 2);
}

/** 显式 IPv4 的 https 请求（部分网络环境 Node 默认走 IPv6 会超时） */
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
        headers: { 'User-Agent': 'net-value-watch-weekly-report', Accept: 'application/json,*/*' },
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
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await httpGetText(url);
    } catch (error) {
      lastError = error;
      if (attempt < 2) await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
    }
  }
  throw lastError ?? new Error('fetch failed');
}

/* --------------------------------- 读取数据源 --------------------------------- */

function extractState(raw) {
  let s = raw;
  if (Array.isArray(s)) s = s[0];
  if (s && typeof s === 'object' && 'state' in s) s = s.state;
  if (typeof s === 'string') s = JSON.parse(s);
  return s;
}

const historyCache = new Map();
async function loadHistoryItems(prefix) {
  if (historyCache.has(prefix)) return historyCache.get(prefix);
  let items = null;
  try {
    if (/^https?:\/\//i.test(HISTORY_BASE)) {
      const url = `${HISTORY_BASE.replace(/\/+$/, '')}/${prefix}.json`;
      const data = JSON.parse(await fetchText(url));
      items = data && data.items && typeof data.items === 'object' ? data.items : null;
    } else {
      const file = path.resolve(HISTORY_BASE, `${prefix}.json`);
      const data = JSON.parse(await fs.readFile(file, 'utf8'));
      items = data && data.items && typeof data.items === 'object' ? data.items : null;
    }
  } catch {
    items = null;
  }
  historyCache.set(prefix, items);
  return items;
}

/**
 * 由按日期排序的净值点（Map: date -> [nav, wan|null]）折算每日金币：
 * - 当天有官方每万份收益（现金管理类）→ 直接用官方值；
 * - 否则用相邻净值变化折算：(今净值 - 昨净值) / 昨净值 × 10000
 */
function buildCoinByDate(points) {
  const dates = [...points.keys()].sort();
  const coinByDate = new Map();
  for (let i = 1; i < dates.length; i += 1) {
    const prev = points.get(dates[i - 1]);
    const cur = points.get(dates[i]);
    if (!prev || !cur || !(prev[0] > 0)) continue;
    let coin = null;
    if (cur[1] && cur[1] > 0) coin = cur[1];
    else coin = round4(((cur[0] - prev[0]) / prev[0]) * 10000);
    coinByDate.set(dates[i], coin);
  }
  return coinByDate;
}

/* --------------------------------- 计算表格行 --------------------------------- */

async function buildReport(state, refDate) {
  const products = Array.isArray(state.products) ? state.products : [];
  const holdings = Array.isArray(state.holdings) ? state.holdings : [];
  const navHistory = Array.isArray(state.navHistory) ? state.navHistory : [];

  const productById = new Map(products.map((p) => [p.id, p]));
  const historyByProduct = new Map();
  for (const h of navHistory) {
    if (!h || !h.productId || !h.date) continue;
    const list = historyByProduct.get(h.productId);
    if (list) list.push(h);
    else historyByProduct.set(h.productId, [h]);
  }

  // 同一产品可能有多笔持仓：合并为一行，持有天数按最早买入日到截止日计
  const earliestBuyByProduct = new Map();
  const order = [];
  for (const h of holdings) {
    if (!h || !h.productId || !h.buyDate || !productById.has(h.productId)) continue;
    const prev = earliestBuyByProduct.get(h.productId);
    if (!prev) order.push(h.productId);
    if (!prev || h.buyDate < prev) earliestBuyByProduct.set(h.productId, h.buyDate);
  }

  const [yStr, mStr] = refDate.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const monthStart = `${year}-${String(month).padStart(2, '0')}-01`;
  const monthEnd = addDaysISO(addDaysISO(monthStart, 32).slice(0, 8) + '01', -1);
  const cutDate = refDate < monthEnd ? refDate : monthEnd;

  const rows = [];
  const warnings = [];

  for (const productId of order) {
    const product = productById.get(productId);
    const minBuy = earliestBuyByProduct.get(productId);
    const start = minBuy > monthStart ? minBuy : monthStart;
    if (start > cutDate) continue; // 本月尚未持有
    const holdDays = diffDays(start, cutDate) + 1;

    const code = String(product.code ?? '').trim();
    const points = new Map(); // date -> [nav, wan|null]
    if (code) {
      const items = await loadHistoryItems(codePrefix(code));
      const ext =
        items &&
        (items[code] ?? items[code.toUpperCase()] ?? items[code.toLowerCase()] ?? null);
      if (Array.isArray(ext)) {
        for (const p of ext) {
          if (!Array.isArray(p) || typeof p[0] !== 'string' || !(p[1] > 0)) continue;
          points.set(p[0], [p[1], Number.isFinite(p[2]) && p[2] > 0 ? p[2] : null]);
        }
      }
    }
    // 云数据库里的净值点（含 App 侧记录的官方万份收益）优先覆盖/补充
    for (const h of historyByProduct.get(productId) ?? []) {
      if (!h || !h.date || !(h.nav > 0)) continue;
      const old = points.get(h.date);
      const wan = Number.isFinite(h.tenThousandYield) && h.tenThousandYield > 0 ? h.tenThousandYield : old?.[1] ?? null;
      points.set(h.date, [h.nav, wan]);
    }

    const coinByDate = buildCoinByDate(points);
    let wholeTotal = 0;
    let receivedTotal = 0;
    let daysWithCoin = 0;
    for (const [date, coin] of coinByDate) {
      if (date < monthStart || date > cutDate) continue;
      wholeTotal += coin;
      if (date >= start) {
        receivedTotal += coin;
        daysWithCoin += 1;
      }
    }
    if (coinByDate.size === 0) {
      warnings.push(`${product.name || code || productId}（${code || '无代码'}）：缺少每日净值/万份收益数据，本行按 0 计`);
    }

    const whole = Math.round(wholeTotal);
    const received = round2(receivedTotal);
    const dailyAvg = holdDays > 0 ? round2(received / holdDays) : 0;
    // Excel 百分比以小数存储：收益率(小数) = 实收金币 ÷ 10000；年化 = 收益率 ÷ 天数 × 360
    const rate = received / 10000;
    const annual = holdDays > 0 ? (rate * 360) / holdDays : 0;

    rows.push({
      name: product.name || code || productId,
      code,
      whole,
      holdDays,
      received,
      dailyAvg,
      rate,
      annual,
      daysWithCoin,
    });
  }

  const count = rows.length;
  const totalWhole = rows.reduce((s, r) => s + r.whole, 0);
  const totalDays = rows.reduce((s, r) => s + r.holdDays, 0);
  const totalReceived = round2(rows.reduce((s, r) => s + r.received, 0));
  const totalDailyAvg = totalDays > 0 ? round2(totalReceived / totalDays) : 0;
  const totalRate = count > 0 ? totalReceived / (10000 * count) : 0;
  const totalAnnual = totalDays > 0 ? (totalReceived * 360) / (10000 * totalDays) : 0;

  return {
    year,
    month,
    monthStart,
    cutDate,
    rows,
    warnings,
    totals: {
      whole: totalWhole,
      holdDays: totalDays,
      received: totalReceived,
      dailyAvg: totalDailyAvg,
      rate: totalRate,
      annual: totalAnnual,
    },
  };
}

/* ------------------------------- 极简 XLSX 写出 ------------------------------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** 不压缩（store）的 zip 打包，xlsx 阅读器均支持 */
function zipStore(entries) {
  const now = new Date();
  const dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xffff;
  const dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff;
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 文件名
    local.writeUInt16LE(0, 8); // store
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + data.length;
  }
  const localBuf = Buffer.concat(locals);
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(localBuf.length, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([localBuf, centralBuf, end]);
}

function xmlEscape(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function colName(index) {
  let i = index + 1;
  let s = '';
  while (i > 0) {
    const m = (i - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    i = Math.floor((i - 1) / 26);
  }
  return s;
}

function cellText(ref, text, style) {
  return `<c r="${ref}" t="inlineStr" s="${style}"><is><t xml:space="preserve">${xmlEscape(text)}</t></is></c>`;
}

function cellNumber(ref, value, style) {
  const num = Number.isFinite(value) ? value : 0;
  return `<c r="${ref}" s="${style}"><v>${num}</v></c>`;
}

/** 单元格样式索引（与 STYLES_XML 中 cellXfs 顺序一一对应） */
const ST = {
  header: 1,
  text: 2,
  int: 3,
  dec: 4,
  pct: 5,
  totalText: 6,
  totalInt: 7,
  totalDec: 8,
  totalPct: 9,
  note: 10,
};

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="2">
<font><sz val="11"/><color rgb="FF1F1F1F"/><name val="微软雅黑"/><family val="2"/></font>
<font><b/><sz val="11"/><color rgb="FF1F1F1F"/><name val="微软雅黑"/><family val="2"/></font>
</fonts>
<fills count="3">
<fill><patternFill patternType="none"/></fill>
<fill><patternFill patternType="gray125"/></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFE7E6E6"/><bgColor indexed="64"/></patternFill></fill>
</fills>
<borders count="2">
<border><left/><right/><top/><bottom/><diagonal/></border>
<border><left style="thin"><color rgb="FFBFBFBF"/></left><right style="thin"><color rgb="FFBFBFBF"/></right><top style="thin"><color rgb="FFBFBFBF"/></top><bottom style="thin"><color rgb="FFBFBFBF"/></bottom><diagonal/></border>
</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="11">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
<xf numFmtId="1" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
<xf numFmtId="2" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
<xf numFmtId="10" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
<xf numFmtId="0" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
<xf numFmtId="1" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
<xf numFmtId="2" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
<xf numFmtId="10" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

function buildSheet1Xml(report) {
  const { month, rows, totals } = report;
  const m = `${month}月`;
  const headers = [
    '名称',
    `${m}整月总金币`,
    `${m}持仓天数`,
    `${m}持仓实收金币`,
    '日均金币',
    `${m}持仓收益率`,
    '年化收益率',
  ];
  const lastRow = rows.length + 2; // 含表头与总计行
  const lines = [];
  lines.push(
    `<row r="1" ht="26" customHeight="1">${headers.map((h, i) => cellText(`${colName(i)}1`, h, ST.header)).join('')}</row>`,
  );
  rows.forEach((r, idx) => {
    const rn = idx + 2;
    const cells = [
      cellText(`A${rn}`, r.name, ST.text),
      cellNumber(`B${rn}`, r.whole, ST.int),
      cellNumber(`C${rn}`, r.holdDays, ST.int),
      cellNumber(`D${rn}`, r.received, ST.dec),
      cellNumber(`E${rn}`, r.dailyAvg, ST.dec),
      cellNumber(`F${rn}`, r.rate, ST.pct),
      cellNumber(`G${rn}`, r.annual, ST.pct),
    ];
    lines.push(`<row r="${rn}">${cells.join('')}</row>`);
  });
  const tr = lastRow;
  lines.push(
    `<row r="${tr}">${[
      cellText(`A${tr}`, '总计', ST.totalText),
      cellNumber(`B${tr}`, totals.whole, ST.totalInt),
      cellNumber(`C${tr}`, totals.holdDays, ST.totalInt),
      cellNumber(`D${tr}`, totals.received, ST.totalDec),
      cellNumber(`E${tr}`, totals.dailyAvg, ST.totalDec),
      cellNumber(`F${tr}`, totals.rate, ST.totalPct),
      cellNumber(`G${tr}`, totals.annual, ST.totalPct),
    ].join('')}</row>`,
  );

  // 日均金币 / 持仓收益率 / 年化收益率 三列加上 绿-黄-红 色阶（仅明细行）
  let cf = '';
  if (rows.length > 0) {
    const range = (col) => `${col}2:${col}${rows.length + 1}`;
    const colorScale = (priority) =>
      `<conditionalFormatting sqref="${priority === 1 ? range('E') : priority === 2 ? range('F') : range('G')}"><cfRule type="colorScale" priority="${priority}"><colorScale><cfvo type="min"/><cfvo type="percentile" val="50"/><cfvo type="max"/><color rgb="FF63BE7B"/><color rgb="FFFFEB84"/><color rgb="FFF8696B"/></colorScale></cfRule></conditionalFormatting>`;
    cf = colorScale(1) + colorScale(2) + colorScale(3);
  }

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<dimension ref="A1:G${tr}"/>
<sheetViews><sheetView tabSelected="1" workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="20"/>
<cols><col min="1" max="1" width="36" customWidth="1"/><col min="2" max="2" width="15" customWidth="1"/><col min="3" max="3" width="13" customWidth="1"/><col min="4" max="4" width="16" customWidth="1"/><col min="5" max="5" width="11" customWidth="1"/><col min="6" max="6" width="15" customWidth="1"/><col min="7" max="7" width="13" customWidth="1"/></cols>
<sheetData>${lines.join('')}</sheetData>
${cf}
<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>
</worksheet>`;
}

function buildNotesSheetXml(lines) {
  const rowsXml = lines
    .map(
      (text, idx) =>
        `<row r="${idx + 1}">${cellText(`A${idx + 1}`, text, ST.note)}</row>`,
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<dimension ref="A1:A${lines.length}"/>
<sheetViews><sheetView workbookViewId="0"/></sheetViews>
<sheetFormatPr defaultRowHeight="18"/>
<cols><col min="1" max="1" width="110" customWidth="1"/></cols>
<sheetData>${rowsXml}</sheetData>
</worksheet>`;
}

function buildXlsx(report, generatedAt) {
  const { year, month, monthStart, cutDate, rows } = report;
  const sheet1 = buildSheet1Xml(report);
  const notes = [
    `净值观察 · 持仓金币表（${year}年${month}月）`,
    `生成时间：${generatedAt}（北京时间）`,
    `统计区间：${monthStart} ~ ${cutDate}（共 ${rows.length} 只产品）`,
    '数据来源：WorkBuddy 云数据库 app_state（产品/持仓/净值历史） + 中国银行官网代销理财产品净值公开列表（每日净值历史）',
    '',
    '口径说明：',
    '1. 金币 = 每万份收益（元/万份/日）。现金管理类产品取官网每日「每万份收益」；其余产品按相邻净值变化折算：(今净值 - 昨净值) ÷ 昨净值 × 10000。',
    '2. 整月总金币 = 当月 1 日至截止日每日金币之和（与是否持有无关，反映产品当月整体表现）。',
    '3. 持仓天数 = 当月内实际持有天数（含买入日与截止日）；同一产品多笔持仓按最早买入日计算。',
    '4. 持仓实收金币 = 持有期间每日金币之和。',
    '5. 日均金币 = 持仓实收金币 ÷ 持仓天数。',
    '6. 持仓收益率 = 持仓实收金币 ÷ 10000（每万元本金收益）。',
    '7. 年化收益率 = 持仓实收金币 ÷ 10000 ÷ 持仓天数 × 360。',
    '8. 总计行：前 4 列为明细行之和；日均金币 = 总实收 ÷ 总天数；持仓收益率 = 总实收 ÷ (10000 × 产品数)；年化收益率 = 总实收 × 360 ÷ (10000 × 总天数)。',
    '9. 每日净值历史自 2026-12-24 起逐日累积；在此之前的日期没有数据，早期月份的「整月总金币」「实收金币」只包含已有历史的天数。',
  ];
  const sheet2 = buildNotesSheetXml(notes);
  const sheetName = `${month}月`;
  const entries = [
    {
      name: '[Content_Types].xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    },
    {
      name: '_rels/.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    {
      name: 'xl/workbook.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${xmlEscape(sheetName)}" sheetId="1" r:id="rId1"/><sheet name="说明" sheetId="2" r:id="rId2"/></sheets></workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    },
    { name: 'xl/styles.xml', data: STYLES_XML },
    { name: 'xl/worksheets/sheet1.xml', data: sheet1 },
    { name: 'xl/worksheets/sheet2.xml', data: sheet2 },
  ];
  return zipStore(entries);
}

/* ------------------------------------ 主流程 ------------------------------------ */

function fmtPct(fraction) {
  return `${(fraction * 100).toFixed(2)}%`;
}

async function main() {
  const today = cstTodayISO();
  const refDate = DATE_ARG || today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(refDate)) throw new Error(`--date 格式应为 YYYY-MM-DD：${refDate}`);
  const effectiveRef = refDate > today ? today : refDate;

  let raw;
  try {
    raw = JSON.parse(await fs.readFile(STATE_PATH, 'utf8'));
  } catch (error) {
    throw new Error(`读取云数据库状态失败（${STATE_PATH}）：${error instanceof Error ? error.message : error}`);
  }
  const state = extractState(raw);
  if (!state || typeof state !== 'object' || !Array.isArray(state.products) || !Array.isArray(state.holdings)) {
    throw new Error('状态 JSON 结构不符合预期（需要 products / holdings 数组）');
  }

  if (state.holdings.length === 0) {
    console.log('[weekly-report] 云数据库里没有持仓（holdings 为空），未生成表格。');
    return;
  }

  const report = await buildReport(state, effectiveRef);
  if (report.rows.length === 0) {
    console.log(`[weekly-report] ${report.month}月内没有需要统计的持仓（买入日均晚于 ${report.cutDate}），未生成表格。`);
    return;
  }

  const generatedAt = new Date(Date.now() + 8 * 3600 * 1000).toISOString().replace('T', ' ').slice(0, 16);
  const buf = buildXlsx(report, generatedAt);

  const ym = `${report.year}-${String(report.month).padStart(2, '0')}`;
  const fileName = `持仓金币表_${ym}.xlsx`;
  const mainPath = path.join(OUT_DIR, fileName);
  const backupDir = path.join(OUT_DIR, '历史备份');
  const backupPath = path.join(backupDir, `${report.cutDate}_${fileName}`);
  await fs.mkdir(backupDir, { recursive: true });
  await fs.writeFile(mainPath, buf);
  await fs.writeFile(backupPath, buf);

  // 控制台汇总（供自动化汇报）
  const m = `${report.month}月`;
  const header = ['名称', `${m}整月总金币`, `${m}持仓天数`, `${m}持仓实收金币`, '日均金币', `${m}持仓收益率`, '年化收益率'];
  console.log(`[weekly-report] ${report.year}年${report.month}月持仓金币表（统计区间 ${report.monthStart} ~ ${report.cutDate}，共 ${report.rows.length} 只产品）`);
  console.log(header.join(' | '));
  for (const r of report.rows) {
    console.log(
      [r.name, r.whole, r.holdDays, r.received.toFixed(2), r.dailyAvg.toFixed(2), fmtPct(r.rate), fmtPct(r.annual)].join(' | '),
    );
  }
  const t = report.totals;
  console.log(['总计', t.whole, t.holdDays, t.received.toFixed(2), t.dailyAvg.toFixed(2), fmtPct(t.rate), fmtPct(t.annual)].join(' | '));
  for (const w of report.warnings) console.log(`[weekly-report] 注意：${w}`);
  console.log(`[weekly-report] 已生成：${mainPath}`);
  console.log(`[weekly-report] 已备份：${backupPath}`);
}

main().catch((error) => {
  console.error('[weekly-report] 失败：', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
