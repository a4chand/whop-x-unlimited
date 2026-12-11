// trading.mjs — day-trader endpoints for the A4CHAND V2 clone panel.
//
// Paper trading only. No broker keys, no order placement, no financial advice.
// Long side only. Faithful port of the day-trader-live Flask app + vendor
// trader-* tools (scan / entry / exit / size / risk / timemachine / news /
// alerts). All live data is fetched SERVER-side from Yahoo Finance, because
// Yahoo sends no CORS headers and a browser page cannot reach it directly.
//
// Mounted by api-server/index.mjs: mountTradingRoutes(router9, requireAuth).
// Zero npm deps; global fetch only. Alerts live in memory only.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(HERE, "fixtures");

// ---------------------------------------------------------------- time (New York, no tz files)

const NYSE_HOLIDAYS = {
  "2026-01-01": "New Year's Day", "2026-01-19": "Martin Luther King, Jr. Day",
  "2026-02-16": "Washington's Birthday", "2026-04-03": "Good Friday",
  "2026-05-25": "Memorial Day", "2026-06-19": "Juneteenth National Independence Day",
  "2026-07-03": "Independence Day (observed)", "2026-09-07": "Labor Day",
  "2026-11-26": "Thanksgiving Day", "2026-12-25": "Christmas Day",
  "2027-01-01": "New Year's Day", "2027-01-18": "Martin Luther King, Jr. Day",
  "2027-02-15": "Washington's Birthday", "2027-03-26": "Good Friday",
  "2027-05-31": "Memorial Day", "2027-06-18": "Juneteenth National Independence Day (observed)",
  "2027-07-05": "Independence Day (observed)", "2027-09-06": "Labor Day",
  "2027-11-25": "Thanksgiving Day", "2027-12-24": "Christmas Day (observed)",
};
const NYSE_EARLY_CLOSE = { "2026-11-27": "day after Thanksgiving", "2026-12-24": "Christmas Eve", "2027-11-26": "day after Thanksgiving" };
const CALENDAR_YEARS = [2026, 2027];
const OPEN_MIN = 9 * 60 + 30;   // 09:30 ET
const CLOSE_MIN = 16 * 60;      // 16:00 ET
const EARLY_MIN = 13 * 60;      // 13:00 ET
const BAR_MIN = 5;
const SESSION_BARS = 78;

function nthSundayUTC(year, month0, n, hourUTC) {
  const first = new Date(Date.UTC(year, month0, 1, hourUTC));
  const day = 1 + ((7 - first.getUTCDay()) % 7) + (n - 1) * 7;
  return Date.UTC(year, month0, day, hourUTC);
}
function easternOffsetHours(utcMs) {
  const y = new Date(utcMs).getUTCFullYear();
  const start = nthSundayUTC(y, 2, 2, 7);   // 2:00 a.m. EST, second Sunday of March
  const end = nthSundayUTC(y, 10, 1, 6);    // 2:00 a.m. EDT, first Sunday of November
  return start <= utcMs && utcMs < end ? -4 : -5;
}
// UTC ms -> naive ET wall-clock parts (year, month, day, hour, minute, second).
function etParts(utcMs) {
  const d = new Date(utcMs + easternOffsetHours(utcMs) * 3600e3);
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds(), wd: d.getUTCDay() };
}
function etDateStr(utcMs) { const p = etParts(utcMs); return `${p.y}-${String(p.mo).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`; }
function etClock(utcMs) { const p = etParts(utcMs); return `${String(p.h).padStart(2, "0")}:${String(p.mi).padStart(2, "0")}`; }
function fmtET(utcMs) { const p = etParts(utcMs); return `${p.y}-${String(p.mo).padStart(2, "0")}-${String(p.d).padStart(2, "0")} ${String(p.h).padStart(2, "0")}:${String(p.mi).padStart(2, "0")}:${String(p.s).padStart(2, "0")} ET`; }
function clock12(mins) { const h = Math.floor(mins / 60), m = mins % 60; return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; }
function clock24(mins) { return `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`; }
// "YYYY-MM-DD" + ET minutes-after-midnight -> UTC ms.
function etToUtcMs(dateStr, mins) {
  const [y, mo, d] = dateStr.split("-").map(Number);
  const h = Math.floor(mins / 60), mi = mins % 60;
  for (const off of [-4, -5]) {
    const utc = Date.UTC(y, mo - 1, d, h - off, mi);
    if (easternOffsetHours(utc) === off) return utc;
  }
  return Date.UTC(y, mo - 1, d, h + 5, mi);
}
function parseClock(text, what) {
  const m = /^\s*(\d{1,2}):(\d{2})\s*(?:([AaPp])\.?\s*[Mm]\.?)?\s*$/.exec(String(text || ""));
  if (!m) throw new Error(`${what} wants a New York time like 10:15 AM or 15:55, not ${JSON.stringify(text)}`);
  let h = Number(m[1]); const mi = Number(m[2]); const ap = (m[3] || "").toLowerCase();
  if (mi > 59 || h > 23 || (ap && !(h >= 1 && h <= 12))) throw new Error(`${what} ${JSON.stringify(text)} is not a clock time`);
  if (ap === "p" && h !== 12) h += 12; else if (ap === "a" && h === 12) h = 0; else if (!ap && h >= 1 && h <= 8) h += 12;
  return h * 60 + mi;
}
function tradingDay(dateStr) {
  const [y, mo, d] = dateStr.split("-").map(Number);
  const wd = new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
  if (wd === 0 || wd === 6) return [false, "weekend"];
  const name = NYSE_HOLIDAYS[dateStr];
  if (name) return [false, "NYSE holiday: " + name];
  return [true, ""];
}
function sessionFor(dateStr) {
  const [ok] = tradingDay(dateStr);
  if (!ok) return null;
  return { open: OPEN_MIN, close: NYSE_EARLY_CLOSE[dateStr] ? EARLY_MIN : CLOSE_MIN, early: !!NYSE_EARLY_CLOSE[dateStr] };
}
function marketStatus(nowMs) {
  const p = etParts(nowMs);
  const date = `${p.y}-${String(p.mo).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
  const mins = p.h * 60 + p.mi;
  const st = { now_et: `${date} ${etClock(nowMs)}`, date, weekday: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][p.wd], calendar_known: CALENDAR_YEARS.includes(p.y), open: false, reason: "", early_close: NYSE_EARLY_CLOSE[date] || null };
  const s = sessionFor(date);
  if (s) {
    st.opens = clock24(s.open); st.closes = clock24(s.close);
    if (mins >= s.open && mins < s.close) { st.open = true; st.reason = "regular session"; }
    else if (mins < s.open) st.reason = "before the open";
    else st.reason = "after the close";
  } else { const [, why] = tradingDay(date); st.reason = why; }
  let nd = date;
  for (let i = 0; i < 15; i++) {
    const cand = i === 0 && s && mins < s.open ? nd : addDays(nd, i === 0 ? 1 : 1);
    if (sessionFor(cand)) { st.next_open = `${cand} 09:30`; st.nextOpenET = `${cand} 09:30 ET`; break; }
    nd = cand;
  }
  return st;
}
function addDays(dateStr, n) {
  const [y, mo, d] = dateStr.split("-").map(Number);
  const t = new Date(Date.UTC(y, mo - 1, d + n));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
}
function fetchedAt(nowMs = Date.now()) { return { fetched_at_et: fmtET(nowMs) }; }
function r2(x) { if (x === null || x === undefined) return null; const v = Math.round(x * 100) / 100; return v === 0 ? 0 : v; }

// ---------------------------------------------------------------- Python-compatible RNG (MT19937, seed 19 => same draws)
class PyRandom {
  constructor(seed) {
    this.mt = new Uint32Array(624); this.idx = 624;
    const key = [seed >>> 0];
    // init_genrand(19650218)
    this.mt[0] = 19650218;
    for (let i = 1; i < 624; i++) this.mt[i] = (Math.imul(1812433253, this.mt[i - 1] ^ (this.mt[i - 1] >>> 30)) + i) >>> 0;
    // init_by_array(key)
    let i = 1, j = 0;
    for (let k = 0; k < Math.max(624, key.length); k++) {
      this.mt[i] = (((this.mt[i] ^ Math.imul(this.mt[i - 1] ^ (this.mt[i - 1] >>> 30), 1664525)) + key[j] + j) >>> 0);
      i++; j++;
      if (i >= 624) { this.mt[0] = this.mt[623]; i = 1; }
      if (j >= key.length) j = 0;
    }
    for (let k = 0; k < 623; k++) {
      this.mt[i] = (((this.mt[i] ^ Math.imul(this.mt[i - 1] ^ (this.mt[i - 1] >>> 30), 1566083941)) - i) >>> 0);
      i++;
      if (i >= 624) { this.mt[0] = this.mt[623]; i = 1; }
    }
    this.mt[0] = 0x80000000;
  }
  int32() {
    if (this.idx >= 624) {
      const mt = this.mt;
      for (let i = 0; i < 624; i++) {
        const y = (mt[i] & 0x80000000) | (mt[(i + 1) % 624] & 0x7fffffff);
        let xa = y >>> 1;
        if (y & 1) xa ^= 0x9908b0df;
        mt[i] = mt[(i + 397) % 624] ^ xa;
      }
      this.idx = 0;
    }
    let y = this.mt[this.idx++];
    y ^= y >>> 11; y ^= (y << 7) & 0x9d2c5680; y ^= (y << 15) & 0xefc60000; y ^= y >>> 18;
    return y >>> 0;
  }
  getrandbits(k) { return k >= 32 ? this.int32() : this.int32() >>> (32 - k); }
  randbelow(n) { // _randbelow: rejection on getrandbits(bit_length)
    const bl = n.toString(2).length;
    let r = this.getrandbits(bl);
    while (r >= n) r = this.getrandbits(bl);
    return r;
  }
  randint(a, b) { return a + this.randbelow(b - a + 1); }
  choice(arr) { return arr[this.randbelow(arr.length)]; }
}

// ---------------------------------------------------------------- Yahoo (server-side; Yahoo sends no CORS headers)
const UA = "Mozilla/5.0 (compatible; day-trader-skill/2.0; +https://github.com/Jakeschincariol/day-trader-skill)";
const YAHOO_HOSTS = ["https://query2.finance.yahoo.com", "https://query1.finance.yahoo.com"];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function httpGet(url, timeoutMs = 12000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: ctrl.signal });
    const text = await res.text();
    return { status: res.status, text };
  } finally { clearTimeout(t); }
}
// query2 first, query1 on 429/5xx, one retry after 5s on a 429. 4xx (not 429) is final.
async function yahooGet(path) {
  let last = "no answer";
  for (let attempt = 0; attempt < 2; attempt++) {
    let saw429 = false;
    for (const host of YAHOO_HOSTS) {
      try {
        const { status, text } = await httpGet(host + path);
        if (status === 200) return text;
        last = `HTTP ${status}`;
        if (status === 429) { saw429 = true; continue; }
        if (status >= 500) continue;
        if (text.trim().startsWith("{")) return text; // Yahoo JSON error ("No data found")
        throw new Error(`Yahoo answered HTTP ${status} for ${path.split("?")[0]}`);
      } catch (e) {
        if (e.message.startsWith("Yahoo answered")) throw e;
        last = e.name === "AbortError" ? "timeout" : String(e.message || e);
        continue;
      }
    }
    if (attempt === 0 && saw429) { await sleep(5000); continue; }
    break;
  }
  throw new Error(`Yahoo answered ${last} for ${path.split("?")[0]}`);
}
function yahooSym(sym) { return sym.toUpperCase().replace(".", "-"); }
function chartPath(sym, range, interval) { return `/v8/finance/chart/${yahooSym(sym)}?range=${range}&interval=${interval}`; }
function sparkPath(symbols, range, interval) { return `/v7/finance/spark?symbols=${symbols.map(yahooSym).join(",")}&range=${range}&interval=${interval}`; }

// ---------------------------------------------------------------- chart parsing (v8 + spark shapes)
function seriesFromResult(res) {
  const q = (((res.indicators || {}).quote || [{}])[0]) || {};
  const t = res.timestamp || [];
  const n = t.length;
  const col = (k) => { const v = q[k]; return Array.isArray(v) ? v.concat(Array(n - Math.min(n, v.length)).fill(null)) : Array(n).fill(null); };
  return { t: [...t], c: col("close"), o: col("open"), h: col("high"), l: col("low"), v: col("volume"), meta: res.meta || {} };
}
function parseChart(text, sym) {
  let doc;
  try { doc = JSON.parse(text); } catch { throw new Error(`Yahoo returned something unexpected for ${sym}`); }
  const res = doc && doc.chart && doc.chart.result;
  if (!res || !res.length) {
    const err = (doc.chart && doc.chart.error) || {};
    throw new Error(`no data for ${sym}: ${err.description || "unknown ticker"}`);
  }
  return seriesFromResult(res[0]);
}
function parseSpark(text, wanted) {
  const doc = JSON.parse(text);
  const sp = doc && doc.spark;
  if (!sp || typeof sp !== "object") throw new Error("Yahoo's spark answer is not the shape this tool knows");
  const out = {};
  for (const item of sp.result || []) {
    const resp = item.response || [];
    if (!resp.length) continue;
    const ysym = item.symbol || ((resp[0].meta || {}).symbol) || "";
    const sym = (wanted && wanted[ysym.toUpperCase()]) || ysym.toUpperCase().replace("-", ".");
    out[sym] = seriesFromResult(resp[0]);
  }
  if (sp.error && !Object.keys(out).length) throw new Error(`Yahoo spark: ${sp.error.description || sp.error.code || sp.error}`);
  return out;
}
// session bars: 5-min bars of `day` (ET) complete at `cutoffMs` (UTC), on the grid, with a close.
function sessionBars(series, day, cutoffMs) {
  const s = sessionFor(day);
  const closeMin = s ? s.close : CLOSE_MIN;
  const out = {};
  for (let i = 0; i < series.t.length; i++) {
    const c = series.c[i];
    if (c === null || c === undefined) continue;
    const tsMs = series.t[i] * 1000;
    const p = etParts(tsMs);
    const date = `${p.y}-${String(p.mo).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
    if (date !== day || p.s !== 0 || p.mi % BAR_MIN !== 0) continue;
    const mins = p.h * 60 + p.mi;
    if (mins < OPEN_MIN || mins >= closeMin) continue;
    if (tsMs + BAR_MIN * 60e3 > cutoffMs) continue;
    const h = series.h ? series.h[i] : null, l = series.l ? series.l[i] : null;
    out[mins] = { startMin: mins, start: clock24(mins), c: +c, h: h === null || h === undefined ? null : +h, l: l === null || l === undefined ? null : +l, v: (series.v && series.v[i]) || 0, t: series.t[i] };
  }
  return Object.keys(out).sort((a, b) => a - b).map((k) => out[k]);
}
function usableBars(bars, day, cutoffMs, nRange) {
  const p = etParts(cutoffMs);
  let want = Math.floor(((p.h * 60 + p.mi) - OPEN_MIN) / BAR_MIN);
  const s = sessionFor(day);
  if (s) want = Math.min(want, Math.floor((s.close - OPEN_MIN) / BAR_MIN));
  if (want < nRange || bars.length !== want) return false;
  return bars.every((b, k) => b.startMin === OPEN_MIN + BAR_MIN * k);
}
function orbHit(bars, nRange) {
  const rng = bars.slice(0, nRange);
  if (rng.some((b) => b.h === null || b.l === null)) return null;
  const oh = Math.max(...rng.map((b) => b.h)), ol = Math.min(...rng.map((b) => b.l));
  for (let k = nRange; k < bars.length; k++) {
    const b = bars[k];
    if (b.c > oh) {
      const closeMin = b.startMin + BAR_MIN;
      return { price: r2(b.c), at: clock12(closeMin), bar_start: clock24(b.startMin), bar_index: k, or_high: r2(oh), or_low: r2(ol), pct_over: r2((b.c / oh - 1) * 100) };
    }
  }
  return null;
}
function rsi(closes, n = 14) {
  if (closes.length < n + 1) return null;
  const g = [], lo = [];
  for (let i = 1; i < closes.length; i++) { g.push(Math.max(0, closes[i] - closes[i - 1])); lo.push(Math.max(0, closes[i - 1] - closes[i])); }
  let ag = g.slice(0, n).reduce((a, b) => a + b, 0) / n, al = lo.slice(0, n).reduce((a, b) => a + b, 0) / n;
  for (let i = n; i < g.length; i++) { ag = (ag * (n - 1) + g[i]) / n; al = (al * (n - 1) + lo[i]) / n; }
  return al === 0 ? 100 : 100 - 100 / (1 + ag / al);
}
const WATCHLIST = ["AA", "AAL", "AAPL", "ABBV", "ABNB", "ACI", "ADBE", "ADI", "ADM", "AFRM", "AI", "AMAT", "AMD", "AMGN", "AMT", "AMZN", "APD", "APP", "ARM", "ASML", "ASTS", "AVGO", "AZN", "BA", "BABA", "BAC", "BBY", "BG", "BIDU", "BIIB", "BKNG", "BMY", "BNTX", "BSX", "C", "CAT", "CCL", "CF", "CHD", "CL", "CLF", "CLX", "CMCSA", "COIN", "COP", "COST", "CPB", "CRM", "CRWD", "CVS", "CVX", "DAL", "DD", "DDOG", "DE", "DELL", "DHR", "DIS", "DKNG", "DLR", "DOCU", "DOW", "DXCM", "ECL", "EL", "EQIX", "EW", "F", "FCX", "FDX", "FTNT", "GE", "GILD", "GIS", "GM", "GOOG", "GOOGL", "GS", "GSK", "HD", "HLT", "HON", "HOOD", "HPQ", "HRL", "HSY", "IBM", "INTC", "IONQ", "ISRG", "JD", "JNJ", "JPM", "K", "KHC", "KLAC", "KMB", "KO", "KR", "LCID", "LI", "LIN", "LLY", "LOW", "LRCX", "LUV", "LVS", "LYFT", "MAR", "MCD", "MDB", "MDLZ", "MDT", "META", "MGM", "MKC", "MMM", "MOS", "MRK", "MRNA", "MRVL", "MS", "MSFT", "MU", "NCLH", "NEM", "NET", "NFLX", "NIO", "NKE", "NUE", "NVDA", "NVO", "O", "OKTA", "ORCL", "PANW", "PDD", "PENN", "PEP", "PFE", "PG", "PINS", "PLD", "PLTR", "PSA", "PYPL", "QBTS", "QCOM", "RCL", "REGN", "RGTI", "RIVN", "ROKU", "SBUX", "SHOP", "SHW", "SJM", "SLB", "SMCI", "SNAP", "SNOW", "SNY", "SOFI", "SPG", "SPOT", "SQ", "STLD", "SYK", "T", "TGT", "TMO", "TMUS", "TSLA", "TSM", "TSN", "TXN", "UAL", "UBER", "ULTA", "UNH", "UNP", "UPS", "VICI", "VRTX", "VZ", "WBA", "WFC", "WMT", "WYNN", "X", "XOM", "XPEV", "ZM", "ZS", "ZTS"];

const DEMO_SYMBOL = "TSLA";
const DEMO_DATE = "2026-10-19";

// ---------------------------------------------------------------- daily setups (scan.py find_setups / scan_daily)
function dailyCloses(series, nowMs) {
  const now = etParts(nowMs);
  const today = `${now.y}-${String(now.mo).padStart(2, "0")}-${String(now.d).padStart(2, "0")}`;
  const s = sessionFor(today);
  const todayDone = !s || (now.h * 60 + now.mi) >= s.close;
  const out = {};
  for (let i = 0; i < series.t.length; i++) {
    const c = series.c[i];
    if (c === null || c === undefined) continue;
    const d = etDateStr(series.t[i] * 1000);
    if (d > today || (d === today && !todayDone)) continue;
    out[d] = +c; // one bar a day: a late duplicate (the live tick) wins
  }
  return Object.keys(out).sort().map((d) => [d, out[d]]);
}
function findSetups(closes) {
  const c = closes, last = c[c.length - 1];
  const hi20 = Math.max(...c.slice(-21, -1));
  const ma20 = c.slice(-20).reduce((a, b) => a + b, 0) / 20;
  const ma20Prev = c.slice(-21, -1).reduce((a, b) => a + b, 0) / 20;
  const run = c[c.length - 6] / c[c.length - 16] - 1;
  const last5 = c.slice(-5), rng5 = (Math.max(...last5) - Math.min(...last5)) / last;
  const r = rsi(c), rPrev = rsi(c.slice(0, -1));
  const tags = [];
  if (last > hi20) tags.push("breakout_20d");
  if (run > 0.10 && rng5 < 0.05) tags.push("bull_flag");
  if (c[c.length - 2] < ma20Prev && last > ma20) tags.push("reclaim_ma20");
  if (r !== null && r < 30) tags.push("oversold");
  if (rPrev !== null && rPrev < 30 && last > c[c.length - 2]) tags.push("oversold_bounce");
  return { tags, rsi: r, rsiPrev: rPrev, high20: hi20, ma20, runPct: run * 100, range5Pct: rng5 * 100 };
}
async function fetchSpark(symbols, range, interval) {
  const data = {}, failed = {};
  const batches = [];
  for (let i = 0; i < symbols.length; i += 20) batches.push(symbols.slice(i, i + 20));
  for (let k = 0; k < batches.length; k++) {
    if (k) await sleep(300);
    const batch = batches[k];
    const wanted = {};
    for (const s of batch) wanted[yahooSym(s)] = s;
    try {
      const got = parseSpark(await yahooGet(sparkPath(batch, range, interval)), wanted);
      for (const s of batch) { if (got[s]) data[s] = got[s]; else failed[s] = "no data from Yahoo"; }
    } catch (e) { for (const s of batch) failed[s] = String(e.message || e); }
  }
  return { data, failed };
}

// ---------------------------------------------------------------- entry (entry.py evaluate, simplified to the public contract)
function evaluateEntry(chart, nowMs, interval = "5m") {
  const step = interval === "1m" ? 60 : 300;
  const nOr = 15 * 60 / step;
  const now = etParts(nowMs);
  const day = `${now.y}-${String(now.mo).padStart(2, "0")}-${String(now.d).padStart(2, "0")}`;
  const mins = now.h * 60 + now.mi;
  const res = { symbol: chart.symbol, setup: "orb", side: "buy", date: day, interval, or_minutes: 15, now: `${day} ${etClock(nowMs)}:${String(now.s).padStart(2, "0")}`, status: "waiting", phase: "", reason: "", opening_range: null, level: null, trigger: null, last: null, prev_close: chart.prev_close ?? null };
  const [ok, why] = tradingDay(day);
  if (!ok) { res.status = "not_open"; res.phase = "closed"; res.reason = `the NYSE is closed today (${why})`; const m = marketStatus(nowMs); res.next_open = m.next_open || null; return res; }
  const s = sessionFor(day);
  const closeMin = s.close, before = 9 * 60 + 45, cutoff = s.early ? 12 * 60 + 30 : 15 * 60 + 30;
  res.opens = clock24(OPEN_MIN); res.closes = clock24(closeMin);
  res.no_entries_before = clock24(before); res.no_entries_after = clock24(cutoff);
  const bySlot = {};
  for (const b of chart.bars) {
    if (b.t % step) continue;
    const p = etParts(b.t * 1000);
    const d = `${p.y}-${String(p.mo).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
    if (d !== day) continue;
    const m = p.h * 60 + p.mi;
    if (m < OPEN_MIN || m >= closeMin) continue;
    bySlot[Math.floor((m - OPEN_MIN) * 60 / step)] = { ...b, etMin: m, endMin: m + step / 60, slot: Math.floor((m - OPEN_MIN) * 60 / step) };
  }
  const nowTs = Math.floor(nowMs / 1000);
  const bars = Object.values(bySlot).filter((b) => b.t + step <= nowTs).sort((a, b) => a.slot - b.slot);
  res.bars_closed = bars.length;
  if (mins < OPEN_MIN) { res.status = "not_open"; res.phase = "pre-open"; res.reason = "the NYSE opens at 9:30 and the 15-minute range is set at 9:45"; return res; }
  const orBars = bars.filter((b) => b.slot < nOr);
  if (orBars.length) {
    res.opening_range = { high: r2(Math.max(...orBars.map((b) => b.h))), low: r2(Math.min(...orBars.map((b) => b.l))), minutes: 15, bars: orBars.length, of: nOr, complete: mins >= OPEN_MIN + 15 };
  }
  if (mins < OPEN_MIN + 15) { res.phase = "forming"; res.reason = `${orBars.length} of ${nOr} range bars closed; the range is set at 9:45`; return res; }
  if (!orBars.length) { res.status = "not_open"; res.phase = "open"; res.reason = "Yahoo sent no bars for the opening range"; return res; }
  const lvl = Math.max(...orBars.map((b) => b.h));
  res.level = r2(lvl);
  const last = bars[bars.length - 1];
  if (last) res.last = { bar_start: clock24(last.etMin), close: r2(last.c), vs_level_pct: r2(100 * (last.c / lvl - 1)) };
  for (const b of bars) {
    if (b.slot < nOr || b.endMin < before || b.endMin > cutoff) continue;
    if (b.c > lvl) {
      res.status = "triggered"; res.phase = mins < closeMin ? "open" : "after-close";
      res.reason = `the ${clock24(b.etMin)} bar closed above the range high`;
      res.trigger = { time: clock12(b.endMin), close_time: clock24(b.endMin), bar_start: clock24(b.etMin), bar_index: b.slot, price: r2(b.c), close: b.c, volume: b.v, pct_over: r2(100 * (b.c / lvl - 1)) };
      res.minutes_since = Math.floor((mins - b.endMin));
      return res;
    }
  }
  if (!bars.length) { res.status = "not_open"; res.phase = "open"; res.reason = `Yahoo sent no bars for ${day} yet`; return res; }
  if (mins >= cutoff) { res.status = "expired"; res.phase = mins >= closeMin ? "after-close" : "after-cutoff"; res.reason = `no close above the range high $${lvl.toFixed(2)} by ${clock24(cutoff)}, the last time for a new entry${s.early ? " (1:00 p.m. early close today)" : ""}`; return res; }
  res.phase = "open";
  const gap = lvl - last.c;
  res.reason = `last close $${last.c.toFixed(2)} (${clock24(last.etMin)} bar), $${Math.abs(gap).toFixed(2)} ${gap >= 0 ? "under" : "over"} the range high $${lvl.toFixed(2)} (${(100 * (last.c / lvl - 1)).toFixed(2)}%)`;
  return res;
}
function parseV8Chart(text, sym) {
  const series = parseChart(text, sym);
  const meta = series.meta;
  const bars = [];
  for (let i = 0; i < series.t.length; i++) {
    const c = series.c[i];
    if (series.t[i] === null || c === null || c === undefined) continue;
    const o = series.o[i], h = series.h[i], l = series.l[i];
    bars.push({ t: series.t[i], o: o === null || o === undefined ? +c : +o, h: h === null || h === undefined ? +c : +h, l: l === null || l === undefined ? +c : +l, c: +c, v: (series.v && series.v[i]) || 0 });
  }
  return { symbol: String(meta.symbol || sym).toUpperCase(), meta, bars, prev_close: meta.previousClose ?? meta.chartPreviousClose ?? null, data_time: meta.regularMarketTime ?? null };
}

// ---------------------------------------------------------------- exit plan (exit.py compute, integer cents)
function parseStop(text) {
  const t = String(text || "or-mid").trim().toLowerCase();
  if (["or-mid", "or_mid", "mid", "or-midpoint"].includes(t)) return ["or_mid", null];
  if (["or-low", "or_low", "low"].includes(t)) return ["or_low", null];
  const m = /^(price|pct|atr):\s*\$?([0-9][0-9,]*\.?[0-9]*)$/.exec(t);
  if (!m) throw new Error("--stop is or-mid, or-low, price:X or pct:X (got " + JSON.stringify(text) + ")");
  const val = Number(m[2].replace(/,/g, ""));
  if (!(val > 0)) throw new Error("--stop needs a number above 0");
  if (m[1] === "pct" && val >= 100) throw new Error("--stop pct:X needs X under 100");
  return [m[1], val];
}
function parseTarget(text) {
  const t = String(text || "2R").trim();
  const m = /^([0-9]*\.?[0-9]+)\s*[Rr]$/.exec(t);
  if (m) { const r = Number(m[1]); if (!(r > 0)) throw new Error("--target needs an R multiple above 0, like 1R or 2R"); return ["r", r]; }
  const m2 = /^price:\s*\$?([0-9][0-9,]*\.?[0-9]*)$/.exec(t.toLowerCase());
  if (m2) return ["price", Number(m2[1].replace(/,/g, ""))];
  throw new Error("--target is 2R, 1R, 1.5R ... or price:X (got " + JSON.stringify(text) + ")");
}
const toCents = (x) => Math.round(Number(x) * 100);
const fromCents = (c) => { const v = c / 100; return v === 0 ? 0 : v; };
function computePlan(entry, stopRule, stopParam, targetRule, targetParam, orHigh, orLow) {
  const eC = toCents(entry);
  if (!(eC > 0)) throw new Error("the entry price must be above $0");
  let rawStopC, label, detail = "";
  if (stopRule === "or_mid" || stopRule === "or_low") {
    if (orHigh === null || orHigh === undefined || orLow === null || orLow === undefined) throw new Error(`an ${stopRule.replace("_", "-")} stop needs the opening range (orHigh and orLow)`);
    const ohC = toCents(orHigh), olC = toCents(orLow);
    if (ohC <= olC) throw new Error(`the opening-range high $${fromCents(ohC).toFixed(2)} must be above its low $${fromCents(olC).toFixed(2)}`);
    if (stopRule === "or_mid") { rawStopC = (ohC + olC) / 2; label = "opening-range midpoint"; detail = `($${fromCents(ohC).toFixed(2)} + $${fromCents(olC).toFixed(2)}) / 2 = $${(rawStopC / 100).toFixed(2)}`; }
    else { rawStopC = olC; label = "opening-range low"; }
  } else if (stopRule === "price") { rawStopC = toCents(stopParam); label = "your price"; }
  else if (stopRule === "pct") { rawStopC = eC * (1 - stopParam / 100); label = `${stopParam}% under the entry`; detail = `$${fromCents(eC).toFixed(2)} x (1 - ${stopParam}%) = $${(rawStopC / 100).toFixed(2)}`; }
  else if (stopRule === "atr") throw new Error("an atr stop needs the session's bars: not supported by this endpoint");
  else throw new Error(`unknown stop rule ${JSON.stringify(stopRule)}`);
  const stopC = Math.floor(rawStopC);
  if (stopC !== rawStopC) detail = detail ? detail + ", rounded down" : `$${(rawStopC / 100).toFixed(2)} rounded down`;
  if (stopC >= eC) throw new Error(`the stop $${fromCents(stopC).toFixed(2)} (${label}) is at or above the entry $${fromCents(eC).toFixed(2)}: a long's stop goes under the entry`);
  if (stopC <= 0) throw new Error(`the stop works out to $${fromCents(stopC).toFixed(2)}: pick a stop above $0`);
  const riskC = eC - stopC;
  const floorRiskC = eC * 0.05 / 100;
  if (riskC < floorRiskC) throw new Error(`the stop is $${fromCents(riskC).toFixed(2)} under the entry, less than 0.05% of the price ($${(Math.round(floorRiskC) / 100).toFixed(2)} on $${fromCents(eC).toFixed(2)}): too tight to survive the spread, normal wiggle would stop you out. Widen it.`);
  let targetC, tLabel, targetR;
  if (targetRule === "r") {
    targetC = Math.floor((eC + targetParam * riskC) + 0.5); // round half up to the cent
    const n = Number.isInteger(targetParam) ? targetParam : targetParam;
    tLabel = `${n}R (${targetParam} times the risk)`;
    targetR = targetParam;
  } else {
    targetC = toCents(targetParam);
    tLabel = null;
  }
  if (targetC <= eC) throw new Error(`the target $${fromCents(targetC).toFixed(2)} is at or below the entry $${fromCents(eC).toFixed(2)}: a long's target goes above it`);
  const rr = Math.floor(((targetC - eC) / riskC) * 100 + 0.5) / 100;
  if (tLabel === null) tLabel = `your price (${rr}R)`;
  if (targetRule !== "r") targetR = rr;
  return { entry: fromCents(eC), stop: fromCents(stopC), stop_label: label, stop_detail: detail, target: fromCents(targetC), target_r: targetR, target_label: tLabel, risk: fromCents(riskC), reward_risk: rr };
}

// ---------------------------------------------------------------- sizing (size.py size_trade, plan mode)
const SIZE_DEFAULTS = { cash_buffer_pct: 10, max_position_pct: 75, max_order_usd: 4000, min_order_usd: 5, max_loss_per_trade_usd: 50, max_daily_loss_usd: 150, max_trades_per_day: 3, min_reward_risk: 1.0 };
function roundCent(x) { return Math.floor(x * 100 + 0.5 + 1e-9) / 100; }
function sharesFor(usd, perShare) {
  const u = Math.round(usd * 100), p = Math.round(perShare * 100);
  if (p <= 0 || u <= 0) return 0;
  return Math.floor(u / p);
}
function sizeTrade(plan, cfg, budget) {
  const c = { ...SIZE_DEFAULTS, ...(cfg || {}) };
  const sym = String(plan.symbol || "").trim().toUpperCase();
  if (!sym) throw new Error("the plan has no symbol");
  const entryPlan = Number(plan.entry), stop = roundCent(Number(plan.stop)), target = roundCent(Number(plan.target));
  for (const [name, v] of [["entry", entryPlan], ["stop", stop], ["target", target]]) if (!(v > 0)) throw new Error(`the plan needs a positive ${name}`);
  budget = Number(budget ?? c.budget ?? 0);
  if (!(budget > 0)) throw new Error("no budget: pass account");
  const bufPct = Number(c.cash_buffer_pct || 0);
  if (!(bufPct >= 0 && bufPct < 100)) throw new Error("cash_buffer_pct must be between 0 and 100");
  const ref = roundCent(entryPlan);
  if (stop >= ref) throw new Error(`the stop ${stop.toFixed(2)} is not below the entry ${ref.toFixed(2)}`);
  if (target <= ref) throw new Error(`the target ${target.toFixed(2)} is not above the entry ${ref.toFixed(2)}`);
  const riskC = Math.round((ref - stop) * 100), rewardC = Math.round((target - ref) * 100);
  const risk = riskC / 100;
  const cashBuffer = Math.round(budget * bufPct / 100 * 100) / 100;
  const available = Math.max(Math.round((budget - cashBuffer) * 100) / 100, 0);
  const limits = [];
  const maxLoss = Number(c.max_loss_per_trade_usd);
  if (maxLoss) limits.push({ name: "max loss", usd: maxLoss, per: risk, shares: sharesFor(maxLoss, risk) });
  const capPct = Number(c.max_position_pct);
  if (capPct) { const cap = Math.round(budget * capPct / 100 * 100) / 100; limits.push({ name: "position cap", usd: cap, per: ref, shares: sharesFor(cap, ref) }); }
  const maxOrder = Number(c.max_order_usd);
  if (maxOrder) limits.push({ name: "max order", usd: maxOrder, per: ref, shares: sharesFor(maxOrder, ref) });
  limits.push({ name: "cash", usd: available, per: ref, shares: sharesFor(available, ref) });
  const qty = Math.max(0, Math.min(...limits.map((l) => l.shares)));
  const bound = limits.find((l) => l.shares === qty)?.name || "max loss";
  const cost = Math.round(qty * ref * 100) / 100;
  const loss = Math.round(qty * riskC) / 100;
  let refusal = null;
  if (qty === 0) {
    refusal = bound === "max loss"
      ? `one share risks $${risk.toFixed(2)} (entry $${ref.toFixed(2)} minus stop $${stop.toFixed(2)}), more than your $${maxLoss} max loss per trade. No order.`
      : `one share of ${sym} costs $${ref.toFixed(2)}, more than your ${bound} limit. No order.`;
  } else if (Number(c.min_reward_risk) && rewardC < Number(c.min_reward_risk) * riskC - 1e-9) {
    refusal = `reward:risk ${(rewardC / riskC).toFixed(2)} is under your minimum ${c.min_reward_risk}. No order.`;
  } else if (cost < Number(c.min_order_usd || 0) - 0.005) {
    refusal = `${qty} share(s) of ${sym} is $${cost.toFixed(2)}, under your $${c.min_order_usd} minimum order. No order.`;
  }
  return { symbol: sym, side: "buy", entry: ref, stop, target, risk_per_share: risk, reward_risk: Math.round(rewardC / riskC * 100) / 100, budget, cash_buffer: cashBuffer, cash_available: available, limits, qty, bound_by: bound, cost, max_loss: loss, flat_by: "15:55 ET", refusal };
}

// ---------------------------------------------------------------- risk check (check.py, single-order shape)
// Returns {verdict, checks:[{name, ok, detail}]}. No state is kept: daily
// loss / trades checks report "no orders placed today in this session".
function riskCheck(order, body) {
  const cfg = { ...SIZE_DEFAULTS, ...(body || {}) };
  const sym = String(order.symbol || body.symbol || "").trim().toUpperCase();
  const side = String(order.side || body.side || "buy").trim().toLowerCase();
  const qty = order.qty !== undefined ? Number(order.qty) : (body.qty !== undefined ? Number(body.qty) : null);
  const type = String(order.type || body.type || "market").toLowerCase();
  const plan = (order.plan && typeof order.plan === "object") ? order.plan : (body.plan || {});
  const entry = Number(order.limit_price ?? plan.entry ?? body.entry ?? body.price);
  const stop = Number(order.stop_loss_stop_price ?? plan.stop ?? body.stop);
  const target = Number(order.take_profit_limit_price ?? plan.target ?? body.target);
  const account = Number(body.account_size ?? body.account ?? body.budget ?? cfg.budget ?? 0);
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  if (!sym) add("format", false, "no symbol");
  else if (side !== "buy" && side !== "sell") add("format", false, `side must be buy or sell, got ${JSON.stringify(order.side)}`);
  else if (qty === null || !(qty > 0) || !Number.isInteger(qty)) add("format", false, "qty must be a whole number of shares above 0");
  else if (type === "limit" && !(Number(order.limit_price) > 0)) add("format", false, "a limit order needs a limit_price");
  else add("format", true, `${side} ${qty} ${sym}${type === "limit" ? " @ $" + Number(order.limit_price).toFixed(2) : " (market)"}`);
  const value = qty && entry ? qty * entry : null;
  if (value !== null) {
    if (value < Number(cfg.min_order_usd) - 0.005) add("size", false, `$${value.toFixed(2)} is under your $${cfg.min_order_usd} minimum order`);
    else if (Number(cfg.max_order_usd) && value > Number(cfg.max_order_usd) + 0.005) add("size", false, `$${value.toFixed(2)} is over your $${cfg.max_order_usd} max order`);
    else add("size", true, `$${value.toFixed(2)} within $${cfg.min_order_usd}–$${cfg.max_order_usd}`);
  } else add("size", false, "no price to size the order");
  if (account > 0 && value !== null && side === "buy") {
    const limit = account * Number(cfg.max_position_pct) / 100;
    if (value > limit + 0.005) add("position", false, `${sym} would be $${value.toFixed(2)}, over your ${cfg.max_position_pct}% cap ($${limit.toFixed(2)}) of the $${account} account`);
    else add("position", true, `$${value.toFixed(2)} is within the ${cfg.max_position_pct}% position cap ($${limit.toFixed(2)})`);
    const buffer = account * Number(cfg.cash_buffer_pct) / 100;
    const after = account - value;
    if (after < -0.005) add("cash", false, `needs $${value.toFixed(2)} but only $${account} cash; that would be margin (borrowed money)`);
    else if (after < buffer - 0.005) add("cash", false, `leaves $${Math.max(after, 0).toFixed(2)} cash, under your ${cfg.cash_buffer_pct}% buffer of $${buffer.toFixed(2)}`);
    else add("cash", true, `$${after.toFixed(2)} cash left after the buy, buffer $${buffer.toFixed(2)}`);
  } else if (account <= 0) add("position", false, "no account size given: pass account_size");
  else add("position", true, "sell / exit: no position cap check");
  if (side === "buy") {
    if (!(stop > 0)) add("stop", false, "no stop. Every entry needs one (require_stop: true)");
    else if (entry && stop >= entry - 0.005) add("stop", false, `the stop $${stop.toFixed(2)} must be below the entry $${entry.toFixed(2)} for a buy`);
    else if (entry) add("stop", true, `stop $${stop.toFixed(2)} is below the entry $${entry.toFixed(2)}`);
    else add("stop", !!(stop > 0), `stop $${stop.toFixed(2)}`);
    if (entry && stop > 0 && stop < entry) {
      const riskPs = entry - stop, maxLoss = qty ? Math.round(qty * riskPs * 100) / 100 : null;
      const cap = Number(cfg.max_loss_per_trade_usd);
      if (maxLoss !== null && cap && maxLoss > cap + 0.005) add("loss", false, `${qty} shares x $${riskPs.toFixed(2)} risk a share = $${maxLoss.toFixed(2)} at the stop, over your $${cap} max loss per trade`);
      else if (maxLoss !== null) add("loss", true, `max loss at the stop $${maxLoss.toFixed(2)} (within $${cap})`);
      else add("loss", false, "no qty to measure the loss");
      if (target > 0) {
        if (target <= entry + 0.005) add("reward:risk", false, `the target $${target.toFixed(2)} must be above the entry $${entry.toFixed(2)}`);
        else {
          const rr = Math.round((target - entry) / riskPs * 100) / 100;
          if (Number(cfg.min_reward_risk) && rr < Number(cfg.min_reward_risk) - 1e-9) add("reward:risk", false, `reward:risk ${rr.toFixed(2)} (target $${target.toFixed(2)}, entry $${entry.toFixed(2)}, stop $${stop.toFixed(2)}) is under your minimum ${cfg.min_reward_risk}`);
          else add("reward:risk", true, `reward:risk ${rr.toFixed(2)} (target $${target.toFixed(2)}, entry $${entry.toFixed(2)}, stop $${stop.toFixed(2)})`);
        }
      } else add("reward:risk", false, `no target to measure it against (min_reward_risk ${cfg.min_reward_risk})`);
    } else if (!entry) add("loss", false, "no entry price to measure the loss");
  }
  add("daily loss", true, "no orders placed today in this session; $0 of the $150 daily loss limit used");
  add("trades", true, "no entries placed today in this session; 0 of 3 a day");
  const nowMs = Date.now();
  const winBefore = body.no_entries_before !== undefined ? body.no_entries_before : "09:45";
  const winAfter = body.no_entries_after !== undefined ? body.no_entries_after : "15:30";
  if (winBefore === null && winAfter === null) add("window", true, "entry window off (no_entries_before and no_entries_after are both null)");
  else {
    const m = marketStatus(nowMs);
    const et = etParts(nowMs), mins = et.h * 60 + et.mi;
    const beforeMin = winBefore === null ? null : parseClock(winBefore, "no_entries_before");
    const afterMin = winAfter === null ? null : parseClock(winAfter, "no_entries_after");
    if (!m.open) add("window", false, `window: the market is closed (${m.reason}, ${m.now_et} ET)`);
    else if (beforeMin !== null && mins < beforeMin) add("window", false, `window: no new entries before ${winBefore} ET (it is ${etClock(nowMs)})`);
    else if (afterMin !== null && mins > afterMin) add("window", false, `window: no new entries after ${winAfter} ET (it is ${etClock(nowMs)})`);
    else add("window", true, `inside the entry window ${winBefore || "open"}–${winAfter || "close"} ET (${etClock(nowMs)})`);
  }
  const blocked = checks.some((c) => !c.ok);
  return { verdict: blocked ? "BLOCK" : "PASS", checks, paper_only: true, note: "A PASS is a rules check, not a recommendation. Paper only — nothing was placed." };
}

// ---------------------------------------------------------------- Time Machine (timemachine.py, seed 19, 2,000 replays)
function parseTmBars(text, sym, nowMs) {
  let doc;
  try { doc = JSON.parse(text); } catch { throw new Error(`Yahoo returned something that is not JSON for ${sym}`); }
  const chart = doc && doc.chart;
  if (!chart || typeof chart !== "object") throw new Error(`Yahoo returned something unexpected for ${sym}`);
  const res = chart.result;
  if (!res || !res.length) throw new Error(`Yahoo has no data for ${sym}: ${((chart.error || {}).description) || "unknown ticker"}`);
  const result = res[0];
  const meta = result.meta || {};
  const stamps = result.timestamp || [];
  const q = ((result.indicators || {}).quote || [{}])[0] || {};
  const cols = ["open", "high", "low", "close", "volume"].map((k) => q[k] || []);
  let asOf = nowMs;
  const rmt = meta.regularMarketTime;
  if (typeof rmt === "number" && rmt * 1000 < asOf) asOf = rmt * 1000;
  const dropped = { no_price: 0, off_grid: 0, not_complete: 0, outside_hours: 0 };
  const bars = {};
  for (let i = 0; i < stamps.length; i++) {
    const o = cols[0][i], h = cols[1][i], l = cols[2][i], c = cols[3][i], v = cols[4][i];
    const ts = stamps[i];
    if (ts === null || ts === undefined || o === null || h === null || l === null || c === null || o === undefined || h === undefined || l === undefined || c === undefined) { dropped.no_price++; continue; }
    if (ts % 300) { dropped.off_grid++; continue; }
    const startMs = ts * 1000;
    const p = etParts(startMs);
    const mins = p.h * 60 + p.mi - OPEN_MIN;
    if (mins < 0 || mins >= SESSION_BARS * 5) { dropped.outside_hours++; continue; }
    if (startMs + 300e3 > asOf) { dropped.not_complete++; continue; }
    const date = etDateStr(startMs);
    bars[ts] = { date, slot: Math.floor(mins / 5), start: clock24(p.h * 60 + p.mi), o: +o, h: +h, l: +l, c: +c, v: v || 0 };
  }
  return { meta, bars: Object.keys(bars).sort((a, b) => a - b).map((k) => bars[k]), dropped };
}
function splitSessions(bars) {
  const days = {};
  for (const b of bars) (days[b.date] = days[b.date] || {})[b.slot] = b;
  return days;
}
function fullSessions(days, before) {
  const full = [], short = [];
  for (const d of Object.keys(days).sort()) {
    if (d >= before) continue;
    const s = days[d];
    if (Object.keys(s).length === SESSION_BARS) full.push([d, Array.from({ length: SESSION_BARS }, (_, i) => s[i])]);
    else short.push({ date: d, bars: Object.keys(s).length });
  }
  return { full, short };
}
function buildPool(sessions) {
  const pool = Array.from({ length: SESSION_BARS }, () => []);
  for (const [, D] of sessions) for (let i = 1; i < SESSION_BARS; i++) { const pc = D[i - 1].c; pool[i].push([D[i].o / pc, D[i].h / pc, D[i].l / pc, D[i].c / pc]); }
  return pool;
}
const pctOf = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
function simulate(pool, entry, stop, target, k, last, replays, seed, window = 2, side = "buy") {
  const long = side === "buy";
  const risk = long ? entry - stop : stop - entry;
  const rTarget = Math.round(((long ? target - entry : entry - target) / risk) * 10000) / 10000;
  const slotOf = (rng, i) => window === 0 ? i : Math.min(SESSION_BARS - 1, Math.max(1, i + rng.randint(-window, window)));
  const rng = new PyRandom(seed);
  const outcomes = [], closes = [], paths = [];
  for (let n = 0; n < replays; n++) {
    let p = entry, outcome = null;
    const keep = n < 160;
    const path = [entry];
    for (let i = k + 1; i <= last; i++) {
      const [o, h, l, c] = rng.choice(pool[slotOf(rng, i)]);
      const hi = p * h, lo = p * l, cl = p * c;
      if (outcome === null) {
        if (long) { if (lo <= stop) outcome = "stop"; else if (hi >= target) outcome = "target"; }
        else { if (hi >= stop) outcome = "stop"; else if (lo <= target) outcome = "target"; }
      }
      p = cl;
      if (keep) path.push(Math.round(p * 100) / 100);
    }
    outcomes.push(outcome || "close"); closes.push(p);
    if (keep) paths.push(path);
  }
  const cnt = { target: 0, stop: 0, close: 0 };
  for (const o of outcomes) cnt[o]++;
  const green = outcomes.filter((o, i) => o === "target" || (o === "close" && (long ? closes[i] > entry : closes[i] < entry))).length;
  const Rs = outcomes.map((o, i) => o === "target" ? rTarget : o === "stop" ? -1 : ((long ? closes[i] - entry : entry - closes[i]) / risk));
  const srt = [...closes].sort((a, b) => a - b);
  // percentile bands: a second run of 2,000 paths, same seed
  const rng2 = new PyRandom(seed);
  const allp = [];
  for (let n = 0; n < 2000; n++) {
    let p = entry; const path = [entry];
    for (let i = k + 1; i <= last; i++) { const [, , , c] = rng2.choice(pool[slotOf(rng2, i)]); p = p * c; path.push(p); }
    allp.push(path);
  }
  const bands = [];
  for (let j = 0; j <= last - k; j++) {
    const col = allp.map((pp) => pp[j]).sort((a, b) => a - b);
    bands.push([0.05, 0.25, 0.5, 0.75, 0.95].map((q) => Math.round(pctOf(col, q) * 100) / 100));
  }
  const lo_ = pctOf(srt, 0.01), hi_ = pctOf(srt, 0.99);
  const W = (hi_ - lo_) / 24;
  const bins = Array(24).fill(0);
  for (const c of srt) { const b = W > 0 ? Math.floor((c - lo_) / W) : 0; if (b >= 0 && b < 24) bins[b]++; }
  return { replays, seed, window, bars_left: last - k, p_target: Math.round(cnt.target / replays * 10000) / 10000, p_stop: Math.round(cnt.stop / replays * 10000) / 10000, p_neither: Math.round(cnt.close / replays * 10000) / 10000, p_green: Math.round(green / replays * 10000) / 10000, median_close: Math.round(pctOf(srt, 0.5) * 100) / 100, p5_close: Math.round(pctOf(srt, 0.05) * 100) / 100, p95_close: Math.round(pctOf(srt, 0.95) * 100) / 100, avg_R: Math.round(Rs.reduce((a, b) => a + b, 0) / Rs.length * 1000) / 1000, r_at_target: rTarget, band_paths: 2000, bands, sample_paths: paths, hist: { lo: Math.round(lo_ * 100) / 100, hi: Math.round(hi_ * 100) / 100, bins } };
}
function centsAway(x, long) { const c = Math.round(x * 100 * 10000) / 10000; return (long ? Math.floor(c) : Math.ceil(c)) / 100; }
function openingRange(D, n) { const rows = Array.from({ length: n }, (_, i) => D[i]); return [Math.max(...rows.map((b) => b.h)), Math.min(...rows.map((b) => b.l))]; }
function ruleStop(rule, oh, ol, entry, long) {
  const r = rule.stop_rule;
  if (r === "or_mid") return centsAway((oh + ol) / 2, long);
  if (r === "or_low" || r === "or_high") return centsAway(long ? ol : oh, long);
  const frac = rule.stop_pct / 100;
  return centsAway(long ? entry * (1 - frac) : entry * (1 + frac), long);
}
function historyReplay(sessions, rule, last, side = "buy") {
  const long = side === "buy";
  const n = rule.or_minutes / 5;
  const trades = [];
  for (const [d, D] of sessions) {
    const [oh, ol] = openingRange(D, n);
    let kk = null;
    for (let i = n; i <= last; i++) { if (long ? D[i].c > oh : D[i].c < ol) { kk = i; break; } }
    if (kk === null) continue;
    const e = Math.round(D[kk].c * 100) / 100;
    const s = ruleStop(rule, oh, ol, e, long);
    const risk = long ? e - s : s - e;
    if (risk <= 0) continue;
    const t = long ? Math.round((e + rule.target_r * risk) * 100) / 100 : Math.round((e - rule.target_r * risk) * 100) / 100;
    let oc = null;
    for (const b of D.slice(kk + 1, last + 1)) {
      if (long ? b.l <= s : b.h >= s) { oc = "stop"; break; }
      if (long ? b.h >= t : b.l <= t) { oc = "target"; break; }
    }
    const cl = D[last].c;
    const R = oc === "target" ? (long ? t - e : e - t) / risk : oc === "stop" ? -1 : (long ? cl - e : e - cl) / risk;
    trades.push({ date: d, time: clock12(OPEN_MIN + 5 * (kk + 1)), entry: e, stop: s, target: t, outcome: oc || "close", R: Math.round(R * 100) / 100 });
  }
  return { sessions: sessions.length, triggered: trades.length, target: trades.filter((x) => x.outcome === "target").length, stop: trades.filter((x) => x.outcome === "stop").length, close: trades.filter((x) => x.outcome === "close").length, green: trades.filter((x) => x.R > 0).length, avg_R: trades.length ? Math.round(trades.reduce((a, x) => a + x.R, 0) / trades.length * 1000) / 1000 : null, rule, trades };
}
function normalizePlan(raw) {
  const sym = String(raw.symbol || "").trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9.\-]{0,9}$/.test(sym)) throw new Error(`the plan needs a ticker symbol, got ${JSON.stringify(raw.symbol)}`);
  const side = String(raw.side || "buy").toLowerCase();
  if (side !== "buy" && side !== "sell") throw new Error(`side must be buy or sell, got ${JSON.stringify(raw.side)}`);
  if (String(raw.interval || "5m") !== "5m") throw new Error("5-minute bars only: Yahoo keeps 60 days of 5-min bars but only about 7 days of 1-min bars, too few sessions for a fair replay pool");
  const date = String(raw.date || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`the plan needs a date like 2026-10-19, got ${JSON.stringify(raw.date)}`);
  const num = (v, what) => { const x = Number(v); if (!(x > 0) || !Number.isFinite(x)) throw new Error(`the plan's ${what} must be a positive price, got ${JSON.stringify(v)}`); return x; };
  const entry = num(raw.entry, "entry"), stop = num(raw.stop, "stop"), target = num(raw.target, "target");
  const long = side === "buy";
  if (long && !(stop < entry && entry < target)) throw new Error(`a buy needs stop < entry < target (got stop ${stop}, entry ${entry}, target ${target})`);
  if (!long && !(target < entry && entry < stop)) throw new Error(`a sell needs target < entry < stop (got target ${target}, entry ${entry}, stop ${stop})`);
  let k = null;
  if (raw.entry_time) {
    const closeMin = parseClock(raw.entry_time, "entry_time");
    if ((closeMin - OPEN_MIN) % 5) throw new Error(`entry_time ${raw.entry_time} is not on the 5-minute grid (use the bar's close, e.g. 10:15 AM)`);
    k = (closeMin - OPEN_MIN) / 5 - 1;
  }
  if (raw.entry_bar !== undefined && raw.entry_bar !== null) {
    const kb = Number(raw.entry_bar);
    if (!Number.isInteger(kb)) throw new Error(`entry_bar must be a bar number, got ${JSON.stringify(raw.entry_bar)}`);
    if (k !== null && kb !== k) throw new Error(`the plan disagrees with itself: entry_bar ${kb} but entry_time ${raw.entry_time} is bar ${k}`);
    k = kb;
  }
  if (k === null) throw new Error("the plan needs entry_time (the entry bar's close, e.g. 10:15 AM) or entry_bar");
  if (!(k >= 0 && k <= SESSION_BARS - 2)) throw new Error(`the entry must close between 9:35 AM and 3:55 PM to leave bars to replay (got ${clock12(OPEN_MIN + 5 * (k + 1))})`);
  const orng = raw.opening_range && typeof raw.opening_range === "object" ? raw.opening_range : {};
  let orMin = Number(orng.minutes ?? 15);
  if (!Number.isInteger(orMin) || orMin < 5 || orMin % 5 || orMin >= 390) throw new Error(`opening_range.minutes must be a multiple of 5 (got ${orng.minutes})`);
  const risk = long ? entry - stop : stop - entry;
  return { symbol: sym, side, date, setup: String(raw.setup || "orb"), entry, entry_time: clock12(OPEN_MIN + 5 * (k + 1)), entry_bar: k, stop, target, risk_per_share: Math.round(risk * 100) / 100, target_r: Math.round(((long ? target - entry : entry - target) / risk) * 100) / 100, opening_range: { ...orng, minutes: orMin }, stop_rule: String(raw.stop_rule || "auto"), interval: "5m", flat_by: raw.flat_by || null };
}
function resolveRule(plan, entryDay) {
  if (plan.setup.toLowerCase() !== "orb") return null;
  const long = plan.side === "buy";
  const n = plan.opening_range.minutes / 5;
  const rule = { setup: "orb", or_minutes: plan.opening_range.minutes, stop_rule: plan.stop_rule, target_r: plan.target_r, stop_pct: Math.round(100 * plan.risk_per_share / plan.entry * 10000) / 10000 };
  const far = long ? "or_low" : "or_high";
  if (rule.stop_rule === "auto") {
    rule.stop_rule = "pct";
    if (Array.from({ length: n }, (_, i) => i).every((i) => entryDay[i])) {
      const [oh, ol] = openingRange(entryDay, n);
      if (Math.abs(centsAway((oh + ol) / 2, long) - plan.stop) < 0.005) rule.stop_rule = "or_mid";
      else if (Math.abs(centsAway(long ? ol : oh, long) - plan.stop) < 0.005) rule.stop_rule = far;
    }
  } else if ((rule.stop_rule === "or_low" || rule.stop_rule === "or_high") && rule.stop_rule !== far) rule.stop_rule = "pct";
  else if (rule.stop_rule !== "or_mid" && rule.stop_rule !== far) rule.stop_rule = "pct";
  if (rule.stop_rule !== "pct") delete rule.stop_pct;
  return rule;
}
function tmVerdict(mc) {
  const pt = mc.p_target, ps = mc.p_stop;
  if (pt + ps <= 0) return `No replay reached the target or the stop by ${clock12(parseClock(mc.until, "until"))}: the price at ${clock12(parseClock(mc.until, "until"))} decides every one.`;
  const r = mc.r_at_target || 1;
  const share = pt / (pt + ps), even = 1 / (1 + r), d = share - even;
  const oneR = Math.abs(r - 1) < 0.005;
  let head;
  if (Math.abs(d) < 0.05) head = oneR ? "Close to a coin flip" : "Close to break-even";
  else if (Math.abs(d) < 0.15) head = d > 0 ? "Leans toward the target" : "Leans toward the stop";
  else head = d > 0 ? "Strongly toward the target" : "Strongly toward the stop";
  const odds = `target first ${(100 * pt).toFixed(1)} % vs stop first ${(100 * ps).toFixed(1)} %`;
  if (oneR) return `${head}: ${odds}.`;
  return `${head}: at ${Math.round(r * 100) / 100}R the target has to come first in ${(100 * even).toFixed(0)} % of the replays that hit one side; it did in ${(100 * share).toFixed(0)} % (${odds}).`;
}
function timeMachine(text, plan, nowMs, replays = 2000, seed = 19, window = 2, until = null) {
  if (!(replays >= 1 && replays <= 1000000)) throw new Error("--replays must be between 1 and 1,000,000");
  if (!(window >= 0 && window <= 10)) throw new Error("--window must be between 0 and 10 bars");
  const sym = plan.symbol;
  const { meta, bars, dropped } = parseTmBars(text, sym, nowMs);
  const msym = String(meta.symbol || "").toUpperCase();
  if (msym && msym !== sym.replace(".", "-")) throw new Error(`the data is for ${msym} but the plan is for ${sym}`);
  const gran = meta.dataGranularity;
  if (gran && gran !== "5m") throw new Error(`the data has ${gran} bars; the time machine needs 5-minute bars`);
  if (!bars.length) throw new Error(`no complete 5-minute bars for ${sym} in the data`);
  const k = plan.entry_bar;
  const early = plan.date in NYSE_EARLY_CLOSE;
  const endMin = early ? EARLY_MIN : CLOSE_MIN;
  const untilMin = until === null ? endMin : parseClock(until, "--until");
  if ((untilMin - OPEN_MIN) % 5 || untilMin > endMin) throw new Error(`--until must be on the 5-minute grid and no later than ${clock12(endMin)}${early ? " (an early close)" : ""}`);
  const last = (untilMin - OPEN_MIN) / 5 - 1;
  if (last <= k) throw new Error(`--until ${clock12(untilMin)} leaves nothing to replay after the ${plan.entry_time} entry`);
  const days = splitSessions(bars);
  const entryDay = days[plan.date] || {};
  if (!(k in entryDay)) {
    const reason = !Object.keys(entryDay).length ? "no bars for that day" : `the data stops at the ${entryDay[Math.max(...Object.keys(entryDay).map(Number))].start} bar`;
    throw new Error(`the entry is not in the data: no complete ${clock24(OPEN_MIN + 5 * k)} bar (closing ${plan.entry_time}) on ${plan.date} for ${sym} (${reason})`);
  }
  const eb = entryDay[k];
  const warn = [];
  if (!(eb.l - 0.01 <= plan.entry && plan.entry <= eb.h + 0.01)) warn.push(`the plan's entry ${plan.entry.toFixed(2)} is outside that bar's range ${eb.l.toFixed(2)} to ${eb.h.toFixed(2)}`);
  const { full: sessions, short } = fullSessions(days, plan.date);
  if (sessions.length < 20) throw new Error(`only ${sessions.length} full session(s) of ${sym} before ${plan.date} in the data; the time machine needs at least 20`);
  const pool = buildPool(sessions);
  let mc = simulate(pool, plan.entry, plan.stop, plan.target, k, last, replays, seed, window, plan.side);
  mc = { ...mc, until: clock24(untilMin), pool_sessions: sessions.length, pool_from: sessions[0][0], pool_to: sessions[sessions.length - 1][0], band_times: Array.from({ length: last - k + 1 }, (_, j) => clock24(OPEN_MIN + 5 * (k + j + 1))) };
  const rule = resolveRule(plan, entryDay);
  const planOut = { ...plan };
  let history;
  if (rule) { planOut.stop_rule = rule.stop_rule; history = historyReplay(sessions, rule, last, plan.side); }
  else history = { sessions: sessions.length, triggered: 0, rule: null, trades: [], note: `skipped: the history replay knows the opening-range breakout (orb) only, this plan's setup is ${JSON.stringify(plan.setup)}` };
  const lastBar = bars[bars.length - 1];
  const notes = [];
  if (mc.p_neither > 0.4) notes.push(`${(100 * mc.p_neither).toFixed(1)} % of the replays hit neither by ${clock12(untilMin)}; the price at ${clock12(untilMin)} decides those.`);
  return { created_by: "trader-timemachine", source: "yahoo", data: { symbol: msym || sym, interval: "5m", range: "60d", last_bar: `${lastBar.date} ${lastBar.start} ET`, dropped, short_sessions_left_out: short }, plan: planOut, mc, history, verdict: tmVerdict(mc), verdict_notes: notes, warnings: warn, note: `A simulation built from ${sym}'s own last ${sessions.length} full sessions. It is not a prediction: earnings, news and halts can do things those sessions never did. Same seed, same numbers.` };
}

// ---------------------------------------------------------------- news (Yahoo headline RSS)
function decodeEntities(s) { return s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1"); }
async function fetchHeadlines(ticker) {
  const url = `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(ticker)}&region=US&lang=en-US`;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 12000);
  try {
    const res = await fetch(url, { headers: { "User-Agent": UA }, signal: ctrl.signal });
    if (res.status !== 200) throw new Error(`Yahoo RSS answered HTTP ${res.status} for ${ticker}`);
    const xml = await res.text();
    const items = [];
    for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
      const body = m[1];
      const pick = (tag) => { const x = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(body); return x ? decodeEntities(x[1].trim()) : ""; };
      const title = pick("title");
      if (!title) continue;
      items.push({ ticker, title, time: pick("pubDate"), source: pick("source") || "Yahoo Finance", link: pick("link") });
    }
    return items;
  } finally { clearTimeout(t); }
}

// ---------------------------------------------------------------- demo fixture (reel day, read at runtime)
function loadDemoChart() {
  const p = path.join(FIXTURES, "TSLA-2026-10-19-5m.json");
  return fs.readFileSync(p, "utf-8");
}
function demoDoc() {
  const text = loadDemoChart();
  const chart = parseV8Chart(text, DEMO_SYMBOL);
  const day = DEMO_DATE;
  const cutoffMs = etToUtcMs(day, CLOSE_MIN);
  const series = parseChart(text, DEMO_SYMBOL);
  const bars = sessionBars(series, day, cutoffMs);
  const orb = bars.length >= 3 ? { high: r2(Math.max(...bars.slice(0, 3).map((b) => b.h))), low: r2(Math.min(...bars.slice(0, 3).map((b) => b.l))), mid: r2((Math.max(...bars.slice(0, 3).map((b) => b.h)) + Math.min(...bars.slice(0, 3).map((b) => b.l))) / 2), bars: 3, minutes: 15, window: "09:30-09:45 ET" } : null;
  const hit = bars.length >= 3 ? orbHit(bars, 3) : null;
  const entry = hit ? hit.price : null;
  const stop = orb ? Math.floor((orb.high + orb.low) / 2 * 100) / 100 : null;
  const risk = entry !== null && stop !== null ? Math.round((entry - stop) * 100) / 100 : null;
  const target = entry !== null && risk !== null ? Math.round((entry + risk) * 100) / 100 : null;
  return { symbol: DEMO_SYMBOL, demo: true, date: DEMO_DATE, note: "DEMO replay of the reel day 2026-10-19 (real fixture bars)", range: orb ? { high: orb.high, low: orb.low, mid: orb.mid } : null, trigger: hit ? { time: hit.at, price: hit.price, bar_start: hit.bar_start } : null, stop, target, target_r: 1, risk_per_share: risk, flat_by: "15:55 ET", bars: bars.length, last_close: bars.length ? r2(bars[bars.length - 1].c) : null, prev_close: chart.prev_close ?? null };
}

// ---------------------------------------------------------------- alerts (in-memory only)
const alerts = [];
async function evaluateAlerts() {
  const out = [];
  for (const r of alerts) {
    const item = { ...r };
    try {
      const text = await yahooGet(chartPath(r.symbol, "1d", "5m"));
      const chart = parseV8Chart(text, r.symbol);
      const price = chart.meta.regularMarketPrice ?? (chart.bars.length ? chart.bars[chart.bars.length - 1].c : null);
      item.last_price = price;
      if (r.price && price !== null) {
        if (r.kind === "stop" && price <= r.price) item.status = "HIT — stop price reached";
        else if (r.kind === "target" && price >= r.price) item.status = "HIT — target price reached";
        else item.status = "watching";
      } else item.status = "watching";
    } catch (e) { item.status = `price unavailable: ${e.message}`; }
    out.push(item);
  }
  return out;
}

// ---------------------------------------------------------------- handlers
function sendErr(res, status, err, extra = {}) {
  res.status(status).json({ error: String((err && err.message) || err), ...extra, ...fetchedAt() });
}
function isDemo(req) { return ["1", "true", "yes"].includes(String((req.query && req.query.demo) || "").toLowerCase()); }
function cleanSym(req, fallback = "TSLA") { return String((req.query && req.query.symbol) || fallback).trim().toUpperCase() || fallback; }

async function hHealthz(req, res) {
  const m = marketStatus(Date.now());
  res.json({ ok: true, paper_only: true, long_only: true, service: "trading (in-clone)", market: { open: m.open, nextOpenET: m.next_open ? m.next_open + " ET" : null, reason: m.reason }, ...fetchedAt() });
}
async function hMarket(req, res) {
  res.json({ market: marketStatus(Date.now()), session: "09:30-16:00 ET, Mon-Fri (NYSE)", flat_by: "15:55 ET", entries_only: "09:45-15:30 ET", watchlist_count: WATCHLIST.length, ...fetchedAt() });
}
async function hQuote(req, res) {
  const sym = cleanSym(req);
  const demo = isDemo(req);
  try {
    const text = demo ? loadDemoChart() : await yahooGet(chartPath(sym, "1d", "5m"));
    const chart = parseV8Chart(text, sym);
    const meta = chart.meta;
    const price = meta.regularMarketPrice ?? (chart.bars.length ? chart.bars[chart.bars.length - 1].c : null);
    const prev = meta.previousClose ?? chart.prev_close ?? null;
    const chg = price !== null && prev !== null ? r2(price - prev) : null;
    res.json({ symbol: sym, demo, price, prev_close: prev, prevClose: prev, change: chg, change_pct: chg !== null && prev ? r2(100 * chg / prev) : null, changePct: chg !== null && prev ? r2(100 * chg / prev) : null, day_high: meta.regularMarketDayHigh ?? null, dayHigh: meta.regularMarketDayHigh ?? null, day_low: meta.regularMarketDayLow ?? null, dayLow: meta.regularMarketDayLow ?? null, volume: meta.regularMarketVolume ?? null, exchange: meta.exchangeName ?? null, name: meta.longName || meta.shortName || null, last_bar_et: chart.bars.length ? etClock(chart.bars[chart.bars.length - 1].t * 1000) : null, bars: chart.bars.length, market: marketStatus(Date.now()), ...fetchedAt() });
  } catch (e) { sendErr(res, 502, e, { symbol: sym, demo }); }
}
async function hChart(req, res) {
  const sym = cleanSym(req);
  const interval = req.query.interval || "5m";
  const range = req.query.range || "1d";
  const demo = isDemo(req);
  if (interval !== "1m" && interval !== "5m") return res.status(400).json({ error: "interval must be 1m or 5m", ...fetchedAt() });
  try {
    let text, orb = null, rangeHigh = null, rangeLow = null, orbHitRes = null;
    if (demo) {
      text = loadDemoChart();
      const series = parseChart(text, sym);
      const cutoffMs = etToUtcMs(DEMO_DATE, CLOSE_MIN);
      const bars = sessionBars(series, DEMO_DATE, cutoffMs);
      orb = { bars: bars.length, opening_range: bars.length >= 3 ? { high: r2(Math.max(...bars.slice(0, 3).map((b) => b.h))), low: r2(Math.min(...bars.slice(0, 3).map((b) => b.l))), mid: r2((Math.max(...bars.slice(0, 3).map((b) => b.h)) + Math.min(...bars.slice(0, 3).map((b) => b.l))) / 2), bars: 3, minutes: 15, window: "09:30-09:45 ET" } : null, hit: bars.length >= 3 ? orbHit(bars, 3) : null, usable: usableBars(bars, DEMO_DATE, cutoffMs, 3) };
      rangeHigh = orb.opening_range?.high ?? null; rangeLow = orb.opening_range?.low ?? null; orbHitRes = orb.hit;
    } else {
      text = await yahooGet(chartPath(sym, range, interval));
      if (interval === "5m" && range === "1d") {
        const series = parseChart(text, sym);
        // The session day comes from the data, not the clock: after the close
        // (or before the open) the bars belong to the last session, not today.
        const lastTs = Math.max(...series.t);
        const day = etDateStr(lastTs * 1000);
        const sDay = sessionFor(day);
        const cutoffMs = day === etDateStr(Date.now()) ? Date.now() : etToUtcMs(day, sDay ? sDay.close : CLOSE_MIN);
        const bars = sessionBars(series, day, cutoffMs);
        if (bars.length >= 3) {
          const oh = Math.max(...bars.slice(0, 3).map((b) => b.h)), ol = Math.min(...bars.slice(0, 3).map((b) => b.l));
          rangeHigh = r2(oh); rangeLow = r2(ol);
          orbHitRes = orbHit(bars, 3);
          orb = { bars: bars.length, day, opening_range: { high: rangeHigh, low: rangeLow, mid: r2((oh + ol) / 2), bars: 3, minutes: 15, window: "09:30-09:45 ET" }, hit: orbHitRes, usable: usableBars(bars, day, cutoffMs, 3) };
        }
      }
    }
    const chart = parseV8Chart(text, sym);
    let bars = chart.bars.map((b) => { const p = etParts(b.t * 1000); return { t: b.t, time_et: etClock(b.t * 1000), date_et: etDateStr(b.t * 1000), o: r2(b.o), h: r2(b.h), l: r2(b.l), c: r2(b.c), v: b.v, open: r2(b.o), high: r2(b.h), low: r2(b.l), close: r2(b.c), volume: b.v }; });
    if (bars.length > 500) bars = bars.slice(-500);
    res.json({ symbol: sym, demo, interval, range, bars, orb, rangeHigh, rangeLow, orbHit: orbHitRes, prev_close: chart.prev_close ?? null, market: marketStatus(Date.now()), ...fetchedAt() });
  } catch (e) { sendErr(res, 502, e, { symbol: sym, demo }); }
}
function orbWindowOrNull(nowMs) {
  const now = etParts(nowMs);
  const day = `${now.y}-${String(now.mo).padStart(2, "0")}-${String(now.d).padStart(2, "0")}`;
  const mins = now.h * 60 + now.mi;
  const [ok, why] = tradingDay(day);
  if (!ok) return { error: `No session on ${day} (${why}): the market is closed. Run orb on a trading day after the opening range, or replay a past day with demo=1.` };
  const s = sessionFor(day);
  const closeMs = etToUtcMs(day, s.close);
  const cutoffMs = nowMs;
  if (cutoffMs >= closeMs) return { error: `The market closed at ${clock12(s.close)} ET on ${day}. Replay the session with demo=1.` };
  const firstCloseMin = OPEN_MIN + 15 + BAR_MIN;
  if (mins < firstCloseMin) return { error: `It is ${clock12(mins)} ET: the 15-minute opening range runs 9:30 to 9:45 and the first bar after it closes at 9:50. Run orb again after 9:50.` };
  return { day, cutoffMs };
}
async function scanOrb(symbols, nowMs) {
  const w = orbWindowOrNull(nowMs);
  if (w.error) {
    return { mode: "orb", demo: false, market: marketStatus(nowMs), market_open_for_orb: false, note: "Market is closed / too early for an opening-range scan. Use mode=daily for the pre-market daily scan, or replay the last session's bars.", error: w.error, scanned: [], scanned_count: 0, hits: [], counts: { requested: symbols.length, fetched: 0, scanned: 0, hits: 0 } };
  }
  const { day, cutoffMs } = w;
  const nRange = 3;
  const { data: stage1, failed: failed1 } = await fetchSpark(symbols, "1d", "5m");
  const counts = { requested: symbols.length, fetched: 0, unusable: 0, illiquid: 0, scanned: 0, candidates: 0, confirmed: 0, unconfirmed: 0 };
  const failed = { ...failed1 };
  const cands = [];
  for (const sym of symbols) {
    const s = stage1[sym];
    if (!s) continue;
    counts.fetched++;
    const bars = sessionBars(s, day, cutoffMs);
    if (!usableBars(bars, day, cutoffMs, nRange)) { counts.unusable++; continue; }
    const vol = s.v ? bars.reduce((a, b) => a + (b.v || 0), 0) : (s.meta.regularMarketVolume || 0);
    if (bars[bars.length - 1].c < 5 || vol < 0) { counts.illiquid++; continue; }
    counts.scanned++;
    const top = Math.max(...bars.slice(0, nRange).map((b) => b.c));
    if (bars.slice(nRange).some((b) => b.c >= top)) cands.push([sym, bars, bars[bars.length - 1].c * vol]);
  }
  counts.candidates = cands.length;
  const MAX_CONFIRM = 200;
  let toConfirm = cands;
  if (cands.length > MAX_CONFIRM) { cands.sort((a, b) => b[2] - a[2]); counts.unconfirmed = cands.length - MAX_CONFIRM; toConfirm = cands.slice(0, MAX_CONFIRM); }
  const hits = [];
  for (const [sym] of toConfirm) {
    try {
      await sleep(150);
      const text = await yahooGet(chartPath(sym, "1d", "5m"));
      const series = parseChart(text, sym);
      const full = sessionBars(series, day, cutoffMs);
      if (!usableBars(full, day, cutoffMs, nRange)) { failed[sym] = "the v8 chart has a missing bar"; continue; }
      counts.confirmed++;
      const h = orbHit(full, nRange);
      if (h) hits.push({ symbol: sym, setup: "orb", setups: ["orb"], ...h });
    } catch (e) { failed[sym] = String(e.message || e); }
  }
  hits.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.symbol < b.symbol ? -1 : 1));
  counts.hits = hits.length;
  return { mode: "orb", demo: false, day, cutoff_et: etClock(cutoffMs), scanned: symbols, scanned_count: symbols.length, hits, counts, failed, note: "A hit 'matched a rule' (first completed 5m close above the opening-range high). It is not a buy, not a prediction. Re-run before acting on it — a hit goes stale.", market: marketStatus(nowMs) };
}
async function scanDaily(symbols, nowMs) {
  const { data, failed } = await fetchSpark(symbols, "3mo", "1d");
  const counts = { requested: symbols.length, fetched: 0, illiquid: 0, short: 0, scanned: 0 };
  const hits = [], dates = {};
  for (const sym of symbols) {
    const s = data[sym];
    if (!s) continue;
    counts.fetched++;
    const bars = dailyCloses(s, nowMs);
    const meta = s.meta || {};
    let price = meta.regularMarketPrice;
    if (price === null || price === undefined) price = bars.length ? bars[bars.length - 1][1] : null;
    const vol = meta.regularMarketVolume;
    if (price === null || price === undefined || price < 5 || (vol === null || vol === undefined || vol < 1000000)) { counts.illiquid++; continue; }
    if (bars.length < 30) { counts.short++; continue; }
    counts.scanned++;
    const dLast = bars[bars.length - 1][0];
    dates[dLast] = (dates[dLast] || 0) + 1;
    const closes = bars.map(([, c]) => c);
    const { tags, rsi: r } = findSetups(closes);
    if (tags.length) hits.push({ symbol: sym, setups: tags, price: r2(closes[closes.length - 1]), close_date: dLast, rsi: r === null ? null : Math.round(r * 10) / 10, volume: vol !== null && vol !== undefined ? Math.trunc(vol) : null });
  }
  hits.sort((a, b) => -((a.price * (a.volume || 0)) - (b.price * (b.volume || 0))) || (a.symbol < b.symbol ? -1 : 1));
  const lastDate = Object.keys(dates).sort((a, b) => (dates[b] - dates[a]) || (a < b ? 1 : -1))[0] || null;
  counts.hits = hits.length;
  return { mode: "daily", demo: false, scanned: symbols, scanned_count: symbols.length, hits, counts, last_close_date: lastDate, failed, setups: { breakout_20d: "last close above every close of the 20 sessions before it", bull_flag: "up >10% over the 10 sessions before the last 5, then last 5 closes inside a 5% range", reclaim_ma20: "close before was under its 20-day average, last close above it", oversold: "RSI14 (Wilder) under 30", oversold_bounce: "RSI14 was under 30 yesterday and today closed up" }, note: "Daily setups are computed from daily closes only. A setup 'matched a rule' — never a buy.", market: marketStatus(nowMs) };
}
async function hScan(req, res) {
  const mode = String(req.query.mode || "orb").toLowerCase();
  const demo = isDemo(req);
  const limit = Math.max(1, Math.min(Number(req.query.limit) || 150, WATCHLIST.length));
  const symbols = WATCHLIST.slice(0, limit);
  try {
    if (demo) {
      const text = loadDemoChart();
      const series = parseChart(text, DEMO_SYMBOL);
      const cutoffMs = etToUtcMs(DEMO_DATE, 10 * 60 + 15);
      const bars = sessionBars(series, DEMO_DATE, cutoffMs);
      const hit = bars.length >= 3 ? orbHit(bars, 3) : null;
      const hits = hit ? [{ symbol: DEMO_SYMBOL, setups: ["orb"], ...hit }] : [];
      return res.json({ mode, demo: true, demo_note: "DEMO replay of the reel day 2026-10-19 10:15 ET (real fixture bars)", scanned: [DEMO_SYMBOL], scanned_count: 1, fetched: 1, usable: 1, hits, counts: { requested: 1, fetched: 1, scanned: 1, hits: hits.length }, market: marketStatus(Date.now()), ...fetchedAt() });
    }
    if (mode === "daily") {
      const out = await scanDaily(symbols, Date.now());
      return res.json({ ...out, ...fetchedAt() });
    }
    if (mode !== "orb") return res.status(400).json({ error: "mode must be orb or daily", ...fetchedAt() });
    const out = await scanOrb(symbols, Date.now());
    return res.json({ ...out, ...fetchedAt() });
  } catch (e) { sendErr(res, 502, e, { mode }); }
}
async function hEntry(req, res) {
  const sym = cleanSym(req);
  const demo = isDemo(req);
  try {
    let chart, nowMs;
    if (demo) {
      chart = parseV8Chart(loadDemoChart(), sym);
      nowMs = etToUtcMs(DEMO_DATE, 10 * 60 + 15);
    } else {
      const text = await yahooGet(chartPath(sym, "1d", "5m"));
      chart = parseV8Chart(text, sym);
      nowMs = Date.now();
    }
    const r = evaluateEntry(chart, nowMs, "5m");
    const trig = r.trigger;
    res.json({ symbol: sym, demo, status: r.status, phase: r.phase, reason: r.reason, level: r.level, lastClose: r.last ? r.last.close : null, last_close: r.last ? r.last.close : null, triggerTime: trig ? trig.time : null, trigger_time: trig ? trig.time : null, triggerPrice: trig ? trig.price : null, trigger_price: trig ? trig.price : null, trigger: trig, opening_range: r.opening_range, bars_closed: r.bars_closed, minutes_since: r.minutes_since ?? null, next_open: r.next_open ?? null, prev_close: r.prev_close, market: marketStatus(Date.now()), ...fetchedAt() });
  } catch (e) { sendErr(res, 502, e, { symbol: sym, demo }); }
}
async function hPlan(req, res) {
  const body = req.body || {};
  try {
    const sym = String(body.symbol || "TSLA").trim().toUpperCase();
    const entry = Number(body.entry);
    const orHigh = body.orHigh !== undefined ? Number(body.orHigh) : (body.or_high !== undefined ? Number(body.or_high) : null);
    const orLow = body.orLow !== undefined ? Number(body.orLow) : (body.or_low !== undefined ? Number(body.or_low) : null);
    if (!(entry > 0)) return res.status(400).json({ error: "entry must be a positive price", ...fetchedAt() });
    const [stopRule, stopParam] = parseStop(body.stopRule ?? body.stop ?? "or-mid");
    const [targetRule, targetParam] = parseTarget(body.targetRule ?? body.target ?? "2R");
    const c = computePlan(entry, stopRule, stopParam, targetRule, targetParam, orHigh, orLow);
    res.json({ symbol: sym, side: "buy", setup: "orb", date: body.date || etDateStr(Date.now()), entry: c.entry, stop: c.stop, stop_label: c.stop_label, stop_detail: c.stop_detail, target: c.target, target_r: c.target_r, target_label: c.target_label, risk: c.risk, risk_per_share: c.risk, reward_risk: c.reward_risk, rewardRisk: c.reward_risk, flat_by: "15:55 ET", flatBy: "15:55 ET", note: "A stop is a plan, not a guarantee: a gap or a fast market can fill past it. Flat by 15:55 ET, win or lose — no overnight hold. Long side only.", ...fetchedAt() });
  } catch (e) { res.status(400).json({ error: String(e.message || e), ...fetchedAt() }); }
}
async function hTimeMachine(req, res) {
  const body = req.body || {};
  try {
    const sym = String(body.symbol || "TSLA").trim().toUpperCase();
    const demo = body.demo === true || body.demo === "1" || body.demo === "true";
    const replays = Math.max(100, Math.min(Number(body.replays) || 2000, 10000));
    let text, nowMs, raw;
    if (demo) {
      text = fs.readFileSync(path.join(FIXTURES, "TSLA-60d5m.json"), "utf-8");
      nowMs = Date.UTC(2026, 9, 19, 20, 0, 0); // 16:00 ET on the reel day
      raw = { symbol: "TSLA", side: "buy", date: "2026-10-19", setup: "orb", entry: Number(body.entry) || 364.18, stop: Number(body.stop) || 358.32, target: Number(body.target) || 370.04, entry_time: body.entry_time || body.entryTime || "10:15 AM", opening_range: { minutes: 15, high: 362.18, low: 354.47 }, stop_rule: body.stop_rule || body.stopRule || "or_mid", interval: "5m" };
    } else {
      text = await yahooGet(chartPath(sym, "60d", "5m"));
      nowMs = Date.now();
      raw = { symbol: sym, side: "buy", date: body.date || etDateStr(nowMs), setup: "orb", entry: Number(body.entry), stop: Number(body.stop), target: Number(body.target), entry_time: body.entry_time || body.entryTime, opening_range: { minutes: 15, high: body.or_high ?? body.orHigh ?? null, low: body.or_low ?? body.orLow ?? null }, stop_rule: body.stop_rule || body.stopRule || "auto", interval: "5m" };
      raw.opening_range = Object.fromEntries(Object.entries(raw.opening_range).filter(([, v]) => v !== null && v !== undefined));
    }
    const plan = normalizePlan(raw);
    const doc = timeMachine(text, plan, nowMs, replays, 19, 2, body.until || null);
    const mc = doc.mc, h = doc.history;
    res.json({ demo, symbol: sym, replays, seed: 19, target_first_pct: Math.round(100 * mc.p_target * 10) / 10, stop_first_pct: Math.round(100 * mc.p_stop * 10) / 10, still_open_pct: Math.round(100 * mc.p_neither * 10) / 10, targetFirst: Math.round(100 * mc.p_target * 10) / 10, stopFirst: Math.round(100 * mc.p_stop * 10) / 10, stillOpen: Math.round(100 * mc.p_neither * 10) / 10, median_close: mc.median_close, avg_R: mc.avg_R, verdict: doc.verdict, verdict_notes: doc.verdict_notes, history: { fired: h.triggered, target: h.target, stop: h.stop, neither: h.close, sessions: h.sessions, avg_R: h.avg_R, trades: h.trades }, note: doc.note, warnings: doc.warnings, honest: "A simulation, not a prediction. Odds from the stock's own recent 5m bars — earnings, news and halts can do things those sessions never did.", ...fetchedAt() });
  } catch (e) { res.status(400).json({ error: String(e.message || e), ...fetchedAt() }); }
}
async function hSize(req, res) {
  const body = req.body || {};
  try {
    const plan = body.plan || {};
    const account = Number(body.account ?? body.account_size ?? body.budget ?? plan.account ?? 0);
    const maxLoss = Number(body.maxLoss ?? body.max_loss ?? body.max_loss_per_trade ?? body.max_loss_per_trade_usd ?? 50);
    const riskPerShare = Number(body.riskPerShare ?? body.risk_per_share ?? plan.risk_per_share ?? plan.risk);
    const entry = Number(body.entry ?? plan.entry);
    const stop = plan.stop !== undefined ? Number(plan.stop) : (riskPerShare > 0 && entry > 0 ? Math.round((entry - riskPerShare) * 100) / 100 : null);
    const target = plan.target !== undefined ? Number(plan.target) : (riskPerShare > 0 && entry > 0 ? Math.round((entry + 2 * riskPerShare) * 100) / 100 : null);
    if (!(account > 0)) return res.status(400).json({ error: "account (account size) must be a positive number", ...fetchedAt() });
    if (!(riskPerShare > 0)) return res.status(400).json({ error: "riskPerShare must be a positive number", ...fetchedAt() });
    if (!(entry > 0)) return res.status(400).json({ error: "entry must be a positive price", ...fetchedAt() });
    const cfg = { ...SIZE_DEFAULTS, max_loss_per_trade_usd: maxLoss };
    for (const k of ["cash_buffer_pct", "max_position_pct", "max_order_usd", "min_order_usd", "max_daily_loss_usd", "max_trades_per_day", "min_reward_risk"]) if (body[k] !== undefined) cfg[k] = body[k];
    const s = sizeTrade({ symbol: String(body.symbol || plan.symbol || "TSLA"), entry, stop, target, setup: plan.setup || "orb", date: plan.date, entry_time: plan.entry_time || "" }, cfg, account);
    if (s.refusal) return res.status(400).json({ error: s.refusal, sizing: s, ...fetchedAt() });
    res.json({ shares: s.qty, cost: s.cost, maxLoss: s.max_loss, max_loss: s.max_loss, bound_by: s.bound_by, boundBy: s.bound_by, entry: s.entry, stop: s.stop, target: s.target, risk_per_share: s.risk_per_share, reward_risk: s.reward_risk, limits: s.limits, paper_only: true, note: "A PROPOSAL only — nothing was placed. shares = floor(max_loss_per_trade / risk_per_share), then capped by position cap, max order and cash. If qty is 0 the trade is refused, not shrunk.", ...fetchedAt() });
  } catch (e) { res.status(400).json({ error: String(e.message || e), ...fetchedAt() }); }
}
async function hRisk(req, res) {
  const body = req.body || {};
  try {
    const order = (body.order && typeof body.order === "object") ? body.order : body;
    const out = riskCheck(order, body);
    res.json({ ...out, ...fetchedAt() });
  } catch (e) { res.status(400).json({ error: String(e.message || e), ...fetchedAt() }); }
}
async function hNews(req, res) {
  const tickers = String(req.query.tickers || "TSLA").split(",").map((t) => t.trim().toUpperCase()).filter(Boolean);
  const demo = isDemo(req);
  try {
    if (demo) {
      return res.json({ tickers, demo: true, headlines: [{ ticker: "TSLA", title: "Tesla-SpaceX Merger Mania Strikes Wall Street Ahead of Earnings", source: "Yahoo Finance", kind: "headline", time: "2026-10-19 08:04 ET", link: "", summary: "Demo headline from the reel morning (real fixture). Tesla reports this week." }], count: 1, ...fetchedAt() });
    }
    const all = [];
    for (const t of tickers) {
      try { all.push(...await fetchHeadlines(t)); await sleep(150); }
      catch (e) { all.push({ ticker: t, title: null, time: null, source: "Yahoo Finance", link: "", error: String(e.message || e) }); }
    }
    const headlines = all.filter((h) => h.title).slice(0, 30);
    res.json({ tickers, demo: false, headlines, count: headlines.length, ...fetchedAt() });
  } catch (e) { sendErr(res, 502, e, { tickers }); }
}
async function hAlertsGet(req, res) {
  try {
    const evaluated = await evaluateAlerts();
    res.json({ alerts: evaluated, kinds: ["stop — rings when the stop price is hit", "target — rings when the target price is hit", "flat — flatten whatever is still open by 15:55 ET"], market: marketStatus(Date.now()), ...fetchedAt() });
  } catch (e) { sendErr(res, 502, e, {}); }
}
async function hAlertsPost(req, res) {
  const body = req.body || {};
  const symbol = String(body.symbol || "").trim().toUpperCase();
  if (!symbol) return res.status(400).json({ error: "symbol is required", ...fetchedAt() });
  const rule = { symbol, kind: body.kind || "stop", price: body.price !== undefined && body.price !== null ? Number(body.price) : null, note: body.note || "", created_et: fmtET(Date.now()) };
  alerts.push(rule);
  res.json({ added: rule, alerts, ...fetchedAt() });
}
async function hDemo(req, res) {
  try {
    const d = demoDoc();
    res.json({ ...d, market: marketStatus(Date.now()), ...fetchedAt() });
  } catch (e) { sendErr(res, 502, e, {}); }
}
async function hWatchlist(req, res) {
  res.json({ watchlist: WATCHLIST, count: WATCHLIST.length, ...fetchedAt() });
}

// ---------------------------------------------------------------- mount (called once from api-server/index.mjs)
export function mountTradingRoutes(router, requireAuth) {
  const auth = requireAuth || ((req, res, next) => next());
  router.get("/trading/healthz", auth, hHealthz);
  router.get("/trading/market", auth, hMarket);
  router.get("/trading/quote", auth, hQuote);
  router.get("/trading/chart", auth, hChart);
  router.get("/trading/scan", auth, hScan);
  router.get("/trading/entry", auth, hEntry);
  router.post("/trading/plan", auth, hPlan);
  router.post("/trading/timemachine", auth, hTimeMachine);
  router.post("/trading/size", auth, hSize);
  router.post("/trading/risk", auth, hRisk);
  router.get("/trading/news", auth, hNews);
  router.get("/trading/alerts", auth, hAlertsGet);
  router.post("/trading/alerts", auth, hAlertsPost);
  router.get("/trading/demo", auth, hDemo);
  router.get("/trading/watchlist", auth, hWatchlist);
}
