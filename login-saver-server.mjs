// A4 Chand Multiple Login Saver — server side (additive, no bundle changes).
//
// Why a proxy: the user wants saved websites to open INSIDE the panel, with
// each entry keeping its OWN login (same website added twice with two
// different Gmails must show account 1 on entry 1 and account 2 on entry 2),
// permanently, online, until he deletes the entry or logs out. A plain
// iframe cannot do that (one shared browser session per site, and most sites
// block framing), so each entry gets a server-side session:
//   - entries + cookie jar + web-storage snapshot live in Postgres
//     (table login_saver_entries, created IF NOT EXISTS), scoped to the
//     signed-in panel user;
//   - Open loads /api/login-saver/p/:id/<origin>/<path> in a sandboxed
//     iframe inside the panel; this module forwards to the real site with
//     that entry's cookies only, stores Set-Cookie back into that entry's
//     jar, and rewrites URLs so navigation stays inside the panel.
// Passwords/OTPs are never stored — only the session cookies the site sets.
//
// Auth matches the API bundle: Bearer token = base64url({userId,ts}) + "." +
// base64url(HMAC-SHA256(SESSION_SECRET, payload)). For iframe navigation
// (which cannot set Authorization) the client first POSTs
// /api/login-saver/session with the Bearer token and gets an HttpOnly cookie
// scoped to /api/login-saver holding the same token.
//
// No npm deps (repo has no package.json): Postgres is spoken directly over
// the wire protocol (TLS + SCRAM-SHA-256 / MD5 / cleartext auth, simple
// query protocol with rigorously escaped literals).

import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import dns from "node:dns";
import crypto from "node:crypto";
import zlib from "node:zlib";

/* ============================ Postgres client ============================ */

function parseDbUrl(raw) {
  const u = new URL(raw);
  return {
    user: decodeURIComponent(u.username || "postgres"),
    password: decodeURIComponent(u.password || ""),
    host: u.hostname,
    port: Number(u.port || 5432),
    database: decodeURIComponent(u.pathname.replace(/^\//, "")) || "postgres",
    sslmode: (u.searchParams.get("sslmode") || "").toLowerCase(),
  };
}

function escLit(v) {
  if (v === null || v === undefined) return "NULL";
  return "E'" + String(v).replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'";
}
function escInt(v) {
  const n = Number(v);
  if (!Number.isSafeInteger(n)) throw new Error("bad integer");
  return String(n);
}

class PgClient {
  constructor(cfg) {
    this.cfg = cfg;
    this.sock = null;
    this.buf = Buffer.alloc(0);
    this.waiters = [];
    this.queue = Promise.resolve();
    this.ready = null;
  }

  query(sql) {
    const run = () => this._query(sql);
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  async _query(sql) {
    await this._connect();
    const rows = [];
    let fields = null;
    const done = new Promise((resolve, reject) => {
      this._pending = { rows, get fields() { return fields; }, set fields(f) { fields = f; }, resolve, reject };
    });
    const body = Buffer.from(sql + "\0", "utf8");
    const head = Buffer.alloc(5);
    head[0] = 0x51; // 'Q'
    head.writeInt32BE(body.length + 4, 1);
    this.sock.write(Buffer.concat([head, body]));
    return done;
  }

  _connect() {
    if (this.ready) return this.ready;
    this.ready = this._doConnect().catch((e) => { this.ready = null; throw e; });
    return this.ready;
  }

  async _doConnect() {
    const { host, port, sslmode } = this.cfg;
    const local = host === "localhost" || host === "127.0.0.1" || host === "::1";
    const wantSsl = sslmode === "require" || sslmode === "verify-ca" || sslmode === "verify-full" ||
      (sslmode !== "disable" && !local);
    let sock = net.connect(port, host);
    await new Promise((resolve, reject) => {
      sock.once("connect", resolve);
      sock.once("error", reject);
    });
    if (wantSsl) {
      const req = Buffer.alloc(8);
      req.writeInt32BE(8, 0);
      req.writeInt32BE(80877103, 4); // SSLRequest
      sock.write(req);
      const ans = await new Promise((resolve, reject) => {
        sock.once("data", (d) => resolve(d.toString("utf8", 0, 1)));
        sock.once("error", reject);
      });
      if (ans === "S") {
        sock = tls.connect({ socket: sock, servername: net.isIP(host) ? undefined : host, rejectUnauthorized: sslmode.startsWith("verify") });
        await new Promise((resolve, reject) => {
          sock.once("secureConnect", resolve);
          sock.once("error", reject);
        });
      } else if (sslmode === "require" || sslmode.startsWith("verify")) {
        sock.destroy();
        throw new Error("Postgres server refused TLS");
      }
    }
    this.sock = sock;
    this.buf = Buffer.alloc(0);
    sock.on("data", (d) => this._onData(d));
    sock.on("error", (e) => this._fail(e));
    sock.on("close", () => this._fail(new Error("Postgres connection closed")));

    // StartupMessage
    const params = Buffer.from(
      `user\0${this.cfg.user}\0database\0${this.cfg.database}\0client_encoding\0UTF8\0\0`, "utf8");
    const head = Buffer.alloc(8);
    head.writeInt32BE(params.length + 8, 0);
    head.writeInt32BE(196608, 4); // protocol 3.0
    const authed = new Promise((resolve, reject) => { this._authWait = { resolve, reject }; });
    sock.write(Buffer.concat([head, params]));
    await authed;
  }

  _fail(e) {
    if (this._authWait) { this._authWait.reject(e); this._authWait = null; }
    if (this._pending) { this._pending.reject(e); this._pending = null; }
    this.ready = null;
    if (this.sock) { try { this.sock.destroy(); } catch {} this.sock = null; }
  }

  _send(type, body) {
    const head = Buffer.alloc(5);
    head[0] = type.charCodeAt(0);
    head.writeInt32BE(body.length + 4, 1);
    this.sock.write(Buffer.concat([head, body]));
  }

  _onData(d) {
    this.buf = Buffer.concat([this.buf, d]);
    for (;;) {
      if (this.buf.length < 5) return;
      const type = String.fromCharCode(this.buf[0]);
      const len = this.buf.readInt32BE(1);
      if (this.buf.length < 1 + len) return;
      const body = this.buf.subarray(5, 1 + len);
      this.buf = this.buf.subarray(1 + len);
      this._onMessage(type, body);
    }
  }

  _onMessage(type, body) {
    if (type === "R") { this._onAuth(body); return; }
    if (type === "T") { // RowDescription
      const n = body.readInt16BE(0);
      const fields = [];
      let off = 2;
      for (let i = 0; i < n; i++) {
        const end = body.indexOf(0, off);
        fields.push(body.toString("utf8", off, end));
        off = end + 1 + 18;
      }
      if (this._pending) this._pending.fields = fields;
      return;
    }
    if (type === "D") { // DataRow
      const n = body.readInt16BE(0);
      let off = 2;
      const row = {};
      const fields = (this._pending && this._pending.fields) || [];
      for (let i = 0; i < n; i++) {
        const l = body.readInt32BE(off); off += 4;
        row[fields[i] || String(i)] = l < 0 ? null : body.toString("utf8", off, off + l);
        if (l > 0) off += l;
      }
      if (this._pending) this._pending.rows.push(row);
      return;
    }
    if (type === "E") { // ErrorResponse
      const msg = body.toString("utf8").split("\0").filter((p) => p.startsWith("M")).map((p) => p.slice(1)).join(" ") || "Postgres error";
      if (this._authWait) { this._authWait.reject(new Error(msg)); this._authWait = null; }
      else if (this._pending) this._pending.error = new Error(msg);
      return;
    }
    if (type === "Z") { // ReadyForQuery
      if (this._authWait) { this._authWait.resolve(); this._authWait = null; }
      else if (this._pending) {
        const p = this._pending; this._pending = null;
        if (p.error) p.reject(p.error); else p.resolve(p.rows);
      }
      return;
    }
    // S (ParameterStatus), K (BackendKeyData), N (Notice), C (CommandComplete),
    // 1/2 (Parse/Bind complete), n, I, s, v, W — nothing to do.
  }

  _onAuth(body) {
    const code = body.readInt32BE(0);
    const { user, password } = this.cfg;
    if (code === 0) return; // AuthenticationOk; ReadyForQuery follows
    if (code === 3) { // cleartext
      this._send("p", Buffer.from(password + "\0", "utf8"));
      return;
    }
    if (code === 5) { // MD5
      const salt = body.subarray(4, 8);
      const inner = crypto.createHash("md5").update(password + user).digest("hex");
      const outer = "md5" + crypto.createHash("md5").update(Buffer.concat([Buffer.from(inner), salt])).digest("hex");
      this._send("p", Buffer.from(outer + "\0", "utf8"));
      return;
    }
    if (code === 10) { // SASL — offer SCRAM-SHA-256
      this._scramNonce = crypto.randomBytes(18).toString("base64");
      const first = `n,,n=,r=${this._scramNonce}`;
      const mech = Buffer.from("SCRAM-SHA-256\0", "utf8");
      const msg = Buffer.from(first, "utf8");
      const lenB = Buffer.alloc(4); lenB.writeInt32BE(msg.length, 0);
      this._scramFirstBare = `n=,r=${this._scramNonce}`;
      this._send("p", Buffer.concat([mech, lenB, msg]));
      return;
    }
    if (code === 11) { // SASLContinue: server-first-message
      const serverFirst = body.toString("utf8", 4);
      const parts = Object.fromEntries(serverFirst.split(",").map((p) => [p[0], p.slice(2)]));
      const salt = Buffer.from(parts.s, "base64");
      const iter = Number(parts.i);
      const salted = crypto.pbkdf2Sync(password, salt, iter, 32, "sha256");
      const clientKey = crypto.createHmac("sha256", salted).update("Client Key").digest();
      const storedKey = crypto.createHash("sha256").update(clientKey).digest();
      const finalNoProof = `c=biws,r=${parts.r}`;
      const authMessage = `${this._scramFirstBare},${serverFirst},${finalNoProof}`;
      const sig = crypto.createHmac("sha256", storedKey).update(authMessage).digest();
      const proof = Buffer.from(clientKey.map((b, i) => b ^ sig[i])).toString("base64");
      this._send("p", Buffer.from(`${finalNoProof},p=${proof}`, "utf8"));
      return;
    }
    if (code === 12) return; // SASLFinal; AuthenticationOk follows
    if (this._authWait) {
      this._authWait.reject(new Error("Unsupported Postgres auth method " + code));
      this._authWait = null;
    }
  }
}

/* ============================ panel auth ============================ */

function verifyPanelToken(token, secret) {
  try {
    if (!token || typeof token !== "string") return null;
    const [payload, signature, extra] = token.split(".");
    if (!payload || !signature || extra !== undefined) return null;
    const expected = crypto.createHmac("sha256", secret).update(payload).digest();
    const actual = Buffer.from(signature, "base64url");
    if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!Number.isSafeInteger(parsed.userId) || parsed.userId <= 0) return null;
    return parsed.userId;
  } catch { return null; }
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

/* ============================ SSRF guard ============================ */

const ALLOW_PRIVATE = process.env.LOGIN_SAVER_ALLOW_PRIVATE === "1"; // local tests only

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 ||
      (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) || (a === 100 && b >= 64 && b <= 127) ||
      a >= 224;
  }
  const s = ip.toLowerCase();
  if (s === "::1" || s === "::") return true;
  if (s.startsWith("::ffff:")) return isPrivateIp(s.slice(7));
  const head = s.split(":")[0];
  const h = parseInt(head || "0", 16);
  return (h & 0xfe00) === 0xfc00 || (h & 0xffc0) === 0xfe80 || (h & 0xff00) === 0xff00;
}

// DNS lookup that refuses private/loopback/link-local/metadata targets.
// Passed to http(s).request so the validated address is the one connected
// to (no check-then-resolve-again gap), while TLS SNI/cert checks still use
// the real hostname.
const dnsCache = new Map();
// Keep-alive upstream agents: reusing TLS connections to the target site
// (contentrewards.com, instagram.com, CDNs) removes a handshake per asset.
const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 64, keepAliveMsecs: 30000 });
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 64, keepAliveMsecs: 30000 });
// Small in-memory cache for public static assets (JS/CSS/fonts/images with
// long cache lifetimes). Keyed by URL only; never stores responses that set
// cookies or vary by session, so entries cannot leak into each other.
const staticCache = new Map();
let staticCacheBytes = 0;
const STATIC_CACHE_MAX = 64 * 1024 * 1024;

function safeLookup(hostname, options, callback) {
  if (typeof options === "function") { callback = options; options = {}; }
  const done = (err, address, family) => {
    if (options && options.all) {
      if (err) return callback(err);
      return callback(null, [{ address, family }]);
    }
    callback(err, address, family);
  };
  const check = (address, family) => {
    if (!ALLOW_PRIVATE && isPrivateIp(address)) {
      const e = new Error("Blocked private address");
      e.code = "ESSRF";
      return done(e);
    }
    done(null, address, family);
  };
  if (net.isIP(hostname)) return check(hostname, net.isIPv6(hostname) ? 6 : 4);
  const lower = hostname.toLowerCase();
  if (!ALLOW_PRIVATE && (lower === "localhost" || lower.endsWith(".localhost") ||
      lower.endsWith(".local") || lower.endsWith(".internal") || lower === "metadata.google.internal")) {
    const e = new Error("Blocked host");
    e.code = "ESSRF";
    return done(e);
  }
  const cached = dnsCache.get(lower);
  if (cached && cached.exp > Date.now()) return check(cached.address, cached.family);
  dns.lookup(hostname, { all: true, verbatim: true }, (err, addrs) => {
    if (err) return done(err);
    if (!addrs.length) return done(new Error("DNS: no addresses"));
    if (!ALLOW_PRIVATE && addrs.some((a) => isPrivateIp(a.address))) {
      const e = new Error("Blocked private address");
      e.code = "ESSRF";
      return done(e);
    }
    // Short DNS cache: every proxied asset used to pay a fresh lookup.
    // Only validated public addresses are cached (60s).
    if (dnsCache.size > 500) dnsCache.clear();
    dnsCache.set(lower, { address: addrs[0].address, family: addrs[0].family, exp: Date.now() + 60000 });
    check(addrs[0].address, addrs[0].family);
  });
}

function validTargetUrl(u) {
  try {
    const parsed = new URL(u);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!parsed.hostname) return null;
    if (!ALLOW_PRIVATE && net.isIP(parsed.hostname) && isPrivateIp(parsed.hostname)) return null;
    return parsed;
  } catch { return null; }
}

/* ============================ cookie jar ============================ */

function domainMatches(host, domain, hostOnly) {
  host = host.toLowerCase(); domain = domain.toLowerCase();
  if (hostOnly) return host === domain;
  return host === domain || host.endsWith("." + domain);
}
function pathMatches(reqPath, cookiePath) {
  if (reqPath === cookiePath) return true;
  if (!reqPath.startsWith(cookiePath)) return false;
  return cookiePath.endsWith("/") || reqPath[cookiePath.length] === "/";
}
function defaultPath(pathname) {
  if (!pathname || pathname[0] !== "/") return "/";
  const i = pathname.lastIndexOf("/");
  return i <= 0 ? "/" : pathname.slice(0, i);
}

// Apply Set-Cookie headers (array of strings) from a response for `url`
// into jar (array). Returns the mutated jar. Deletions/expiry honoured.
function jarApplySetCookie(jar, setCookies, url) {
  const now = Date.now();
  for (const raw of setCookies || []) {
    const parts = String(raw).split(";");
    const first = parts.shift() || "";
    const eq = first.indexOf("=");
    if (eq <= 0) continue;
    const name = first.slice(0, eq).trim();
    const value = first.slice(eq + 1).trim();
    if (!name || name.length > 256 || value.length > 8192) continue;
    let domain = url.hostname.toLowerCase();
    let hostOnly = true;
    let path = defaultPath(url.pathname);
    let expires = null;
    let secure = false, httpOnly = false, deleteIt = false;
    for (const attr of parts) {
      const [k, ...rest] = attr.split("=");
      const key = k.trim().toLowerCase();
      const val = rest.join("=").trim();
      if (key === "domain" && val) {
        const d = val.replace(/^\./, "").toLowerCase();
        // Only accept a Domain the response host actually belongs to.
        if (domainMatches(url.hostname, d, false)) { domain = d; hostOnly = false; }
      } else if (key === "path" && val.startsWith("/")) path = val;
      else if (key === "max-age") {
        const secs = Number(val);
        if (Number.isFinite(secs)) { if (secs <= 0) deleteIt = true; else expires = now + secs * 1000; }
      } else if (key === "expires") {
        const t = Date.parse(val);
        if (Number.isFinite(t)) { if (t <= now) deleteIt = true; else if (expires === null) expires = t; }
      } else if (key === "secure") secure = true;
      else if (key === "httponly") httpOnly = true;
    }
    const idx = jar.findIndex((c) => c.name === name && c.domain === domain && c.path === path);
    if (deleteIt) { if (idx >= 0) jar.splice(idx, 1); continue; }
    const cookie = { name, value, domain, path, expires, secure, httpOnly, hostOnly };
    if (idx >= 0) jar[idx] = cookie; else jar.push(cookie);
  }
  // Prune expired + cap size (keep most recently set).
  const alive = jar.filter((c) => !c.expires || c.expires > now);
  return alive.slice(-300);
}

function jarCookieHeader(jar, url) {
  const now = Date.now();
  const pairs = jar
    .filter((c) => (!c.expires || c.expires > now) &&
      domainMatches(url.hostname, c.domain, c.hostOnly) &&
      pathMatches(url.pathname || "/", c.path) &&
      (!c.secure || url.protocol === "https:"))
    .sort((a, b) => b.path.length - a.path.length)
    .map((c) => `${c.name}=${c.value}`);
  return pairs.join("; ");
}

/* ============================ handler ============================ */

// Proxy URLs carry a signed, entry-scoped token segment:
//   /api/login-saver/p/<entryId>/<sig>/<originB64>/<path>
// Why: the viewer iframe is sandboxed WITHOUT allow-same-origin (so a saved
// site can never read the panel token / call panel APIs), which gives it an
// opaque origin — and browsers do not send the panel session cookie on
// subresource/form requests from an opaque origin. Without the sig, every
// CSS/JS/image/form request 401s and the site renders broken with dead
// clicks. The sig is HMAC(sessionSecret, userId.entryId.exp), scoped to one
// entry, deterministic per day (so asset caching still works), valid ~7 days;
// opening the entry again mints a fresh one. Legacy no-sig URLs still work
// via the session cookie.
const PROXY_RE = /^\/api\/login-saver\/p\/(\d+)\/(?:([A-Za-z0-9]+(?:\.[A-Za-z0-9_-]+)+)\/)?([A-Za-z0-9_-]+)(\/.*)?$/;

function originToB64(origin) { return Buffer.from(origin, "utf8").toString("base64url"); }
function b64ToOrigin(b64) {
  try {
    const s = Buffer.from(b64, "base64url").toString("utf8");
    const u = validTargetUrl(s);
    return u && u.origin === s ? s : null;
  } catch { return null; }
}
function proxyPrefix(entryId, origin, sig) {
  return `/api/login-saver/p/${entryId}/${sig ? sig + "/" : ""}${originToB64(origin)}`;
}

/* Category sections shown on the Login Saver home. Stored per entry;
   derived from the URL domain when unset so existing entries land in the
   right section automatically, sessions untouched. */
const CATEGORIES = ["content-rewards", "instagram", "whop", "others"];
function categoryForUrl(u) {
  try {
    const h = new URL(u).hostname.toLowerCase();
    if (h === "contentrewards.com" || h.endsWith(".contentrewards.com")) return "content-rewards";
    if (h === "instagram.com" || h.endsWith(".instagram.com")) return "instagram";
    if (h === "whop.com" || h.endsWith(".whop.com")) return "whop";
  } catch {}
  return "others";
}
function cleanCategory(v, url) {
  return CATEGORIES.includes(v) ? v : categoryForUrl(url);
}

export function createLoginSaver({ databaseUrl, sessionSecret }) {
  const pg = new PgClient(parseDbUrl(databaseUrl));
  let tableReady = null;
  const verifiedUsers = new Map(); // userId -> expiry ms
  // Active connect/OAuth flows: `${entryId}|${domain}` -> {exp, returnUrl,
  // returned}. After the user picks a saved account (or skips), every
  // further redirect/navigation inside that connect domain must pass
  // through WITHOUT showing the picker again — Instagram redirects
  // authorize -> login/challenge/approve, and re-intercepting those hops
  // looped the picker / showed errors instead of the Approve screen.
  const connectFlows = new Map();
  function flowKey(entryId, domain) { return entryId + "|" + domain; }
  function activeFlow(entryId, domain) {
    const f = connectFlows.get(flowKey(entryId, domain));
    if (!f) return null;
    if (f.exp < Date.now()) { connectFlows.delete(flowKey(entryId, domain)); return null; }
    return f;
  }
  const pendingReturns = new Map(); // entryId|domain -> {returnUrl, exp}
  // Connect links: origin entry (e.g. Content Rewards) <-> chosen saved
  // entry (e.g. Instagram). Per user spec the authorize link must open
  // INSIDE the chosen saved entry, where that login/session is saved —
  // not copied into the origin entry's jar. The authorize leg therefore
  // runs under the chosen entry (its cookies/localStorage, new IG
  // cookies saved back to it), and when Instagram redirects back to the
  // origin site (OAuth callback) we switch back under the origin entry
  // so the callback carries the origin session. Jars never pollute.
  const connectLinks = new Map(); // `${originId}|${domain}` -> link
  function liveLink(l) { return l && l.exp > Date.now() ? l : null; }
  function linkForOrigin(originId, domain) {
    return liveLink(connectLinks.get(flowKey(originId, domain)));
  }
  function linkForChosen(chosenId) {
    for (const l of connectLinks.values()) {
      if (l.chosenId === chosenId && liveLink(l)) return l;
    }
    return null;
  }
  function startFlow(entryId, domain) {
    const p = pendingReturns.get(flowKey(entryId, domain));
    connectFlows.set(flowKey(entryId, domain), {
      exp: Date.now() + 30 * 60 * 1000,
      returnUrl: p && p.exp > Date.now() ? p.returnUrl : null,
      returned: false,
    });
  }

  function makeSig(userId, entryId) {
    const exp = (Math.floor(Date.now() / 86400000) + 7) * 86400000;
    const mac = crypto.createHmac("sha256", sessionSecret)
      .update(`ls2.${userId}.${entryId}.${exp}`).digest("base64url");
    return `${exp.toString(36)}.${userId}.${mac}`;
  }
  // Returns userId if sig is valid for this entry, else null. userId is not
  // in the sig, so try the entry owner only via DB lookup by caller: here we
  // verify against a candidate userId.
  function verifySig(sig, userId, entryId) {
    try {
      const [exp36, viewer, mac] = String(sig || "").split(".");
      const exp = parseInt(exp36, 36);
      if (!Number.isFinite(exp) || exp < Date.now() || !mac) return false;
      if (Number(viewer) !== userId) return false;
      const expected = crypto.createHmac("sha256", sessionSecret)
        .update(`ls2.${userId}.${entryId}.${exp}`).digest();
      const actual = Buffer.from(mac, "base64url");
      return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
    } catch { return false; }
  }
  function sigViewer(sig) {
    const v = Number(String(sig || "").split(".")[1]);
    return Number.isSafeInteger(v) && v > 0 ? v : null;
  }
  // Sig carries no userId, so resolve the entry owner from DB, then verify.
  async function sigEntry(sig, entryId) {
    if (!sig) return null;
    await ensureTable();
    const viewerId = sigViewer(sig);
    if (!viewerId || !verifySig(sig, viewerId, entryId)) return null;
    const entry = await getEntry(viewerId, entryId);
    if (!entry) return null;
    return { userId: viewerId, entry };
  }

  function ensureTable() {
    if (!tableReady) {
      tableReady = pg.query(
        `CREATE TABLE IF NOT EXISTS login_saver_entries (
           id BIGSERIAL PRIMARY KEY,
           user_id BIGINT NOT NULL,
           name TEXT NOT NULL,
           url TEXT NOT NULL,
           cookies JSONB NOT NULL DEFAULT '[]'::jsonb,
           storage JSONB NOT NULL DEFAULT '{}'::jsonb,
           created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
           updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
         );
         CREATE INDEX IF NOT EXISTS login_saver_entries_user_idx
           ON login_saver_entries (user_id, id);
         ALTER TABLE login_saver_entries ADD COLUMN IF NOT EXISTS category TEXT;
         ALTER TABLE login_saver_entries ADD COLUMN IF NOT EXISTS visibility TEXT NOT NULL DEFAULT 'private';
         ALTER TABLE login_saver_entries ADD COLUMN IF NOT EXISTS shared_user_ids JSONB NOT NULL DEFAULT '[]'::jsonb`
      ).catch((e) => { tableReady = null; throw e; });
    }
    return tableReady;
  }

  async function authUser(req) {
    let token = "";
    const h = req.headers.authorization || "";
    if (h.startsWith("Bearer ")) token = h.slice(7);
    if (!token) token = parseCookies(req.headers.cookie)["a4_ls_session"] || "";
    const userId = verifyPanelToken(token, sessionSecret);
    if (!userId) return null;
    const exp = verifiedUsers.get(userId) || 0;
    if (exp > Date.now()) return userId;
    try {
      const rows = await pg.query(`SELECT id FROM users WHERE id = ${escInt(userId)} LIMIT 1`);
      if (!rows.length) return null;
    } catch {
      // users table unreachable/missing: token signature is still the same
      // credential the API bundle trusts; do not lock the section out.
    }
    verifiedUsers.set(userId, Date.now() + 5 * 60 * 1000);
    return userId;
  }

  const userInfoCache = new Map();
  async function getUserInfo(userId) {
    const hit = userInfoCache.get(userId);
    if (hit && hit.exp > Date.now()) return hit.info;
    let info = { id: userId, email: "", name: "", role: "user", isAdmin: false };
    try {
      const rows = await pg.query(
        `SELECT id, email, name, role FROM users WHERE id = ${escInt(userId)} LIMIT 1`);
      if (rows.length) {
        info = { id: Number(rows[0].id), email: rows[0].email || "", name: rows[0].name || "",
                 role: rows[0].role || "user", isAdmin: rows[0].role === "admin" };
      }
    } catch { /* users table unavailable: treat as normal user */ }
    userInfoCache.set(userId, { info, exp: Date.now() + 60000 });
    return info;
  }
  async function canAccess(viewerId, entry) {
    if (!entry) return false;
    if (entry.user_id === viewerId) return true;
    if (entry.visibility === "all") return true;
    if (Array.isArray(entry.shared_user_ids) && entry.shared_user_ids.includes(viewerId)) return true;
    const info = await getUserInfo(viewerId);
    return info.isAdmin;
  }
  async function getEntry(userId, id) {
    await ensureTable();
    const rows = await pg.query(
      `SELECT id, user_id, name, url, cookies, storage, category, visibility, shared_user_ids
       FROM login_saver_entries WHERE id = ${escInt(id)} LIMIT 1`);
    if (!rows.length) return null;
    const r = rows[0];
    const entry = {
      id: Number(r.id), user_id: Number(r.user_id), name: r.name, url: r.url,
      category: r.category || null, visibility: r.visibility || "private",
      shared_user_ids: safeJson(r.shared_user_ids, []),
      cookies: safeJson(r.cookies, []), storage: safeJson(r.storage, {}),
    };
    if (!(await canAccess(userId, entry))) return null;
    return entry;
  }
  function safeJson(v, fallback) {
    try { const p = typeof v === "string" ? JSON.parse(v) : v; return p ?? fallback; }
    catch { return fallback; }
  }
  async function saveJar(entry) {
    await pg.query(
      `UPDATE login_saver_entries SET cookies = ${escLit(JSON.stringify(entry.cookies))}::jsonb,
       updated_at = now() WHERE id = ${escInt(entry.id)}`);
  }
  async function saveStorage(entry) {
    await pg.query(
      `UPDATE login_saver_entries SET storage = ${escLit(JSON.stringify(entry.storage))}::jsonb,
       updated_at = now() WHERE id = ${escInt(entry.id)}`);
  }

  function sendJson(res, status, obj, extra) {
    const body = JSON.stringify(obj);
    res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body), "cache-control": "no-store", ...(extra || {}) });
    res.end(body);
  }
  function readBody(req, limit = 65536) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on("data", (c) => {
        size += c.length;
        if (size > limit) { reject(new Error("Body too large")); req.destroy(); return; }
        chunks.push(c);
      });
      req.on("end", () => resolve(Buffer.concat(chunks)));
      req.on("error", reject);
    });
  }
  async function readJson(req, limit) {
    const buf = await readBody(req, limit);
    if (!buf.length) return {};
    return JSON.parse(buf.toString("utf8"));
  }

  function entryView(e, userId, owner) {
    const u = validTargetUrl(e.url);
    return {
      id: e.id, name: e.name, url: e.url, category: cleanCategory(e.category, e.url),
      ownerId: e.user_id ?? userId,
      ownerName: owner ? (owner.name || owner.email || "") : "",
      ownerEmail: owner ? (owner.email || "") : "",
      mine: (e.user_id ?? userId) === userId,
      visibility: e.visibility || "private",
      sharedUserIds: Array.isArray(e.shared_user_ids) ? e.shared_user_ids : [],
      openPath: u ? proxyPrefix(e.id, u.origin, userId ? makeSig(userId, e.id) : null) + (u.pathname || "/") + u.search : null,
      hasSession: Array.isArray(e.cookies) && e.cookies.length > 0,
    };
  }

  /* ---------------- URL rewriting ---------------- */
  // Captcha/challenge providers (reCAPTCHA, hCaptcha, Arkose, Turnstile):
  // these MUST load direct from the provider, never through the proxy.
  // Proxied, the widget iframe runs under the panel origin (opaque
  // sandbox origin): the provider's site-key/domain check and its
  // postMessage token delivery (origin must be the provider's) both
  // fail, and Instagram's "Help us confirm it's you" modal renders a
  // blank body with a disabled Next button (user screenshot
  // 2026-12-13). Direct, the provider sees the user's own browser/IP
  // and real provider origin, exactly like in Chrome. No captcha is
  // solved or bypassed here — the user completes it themselves.
  function isCaptchaTarget(t) {
    const host = String(t.hostname || "").toLowerCase();
    const p = t.pathname || "";
    if ((host === "google.com" || host.endsWith(".google.com")) &&
        /^\/recaptcha\//.test(p)) return true;
    if (host === "recaptcha.net" || host.endsWith(".recaptcha.net")) return true;
    if (host.endsWith(".gstatic.com") && /\/recaptcha\//.test(p)) return true;
    if (host === "hcaptcha.com" || host.endsWith(".hcaptcha.com")) return true;
    if (host === "arkoselabs.com" || host.endsWith(".arkoselabs.com")) return true;
    if (host === "funcaptcha.com" || host.endsWith(".funcaptcha.com")) return true;
    if (host === "challenges.cloudflare.com") return true;
    return false;
  }

  function rewriteUrlValue(value, current, entryId, sig) {
    if (!value) return value;
    const v = value.trim();
    if (/^(data:|blob:|javascript:|mailto:|tel:|sms:|about:|#)/i.test(v)) return value;
    if (v.startsWith("/api/login-saver/p/")) return value;
    try {
      if (/^https?:\/\//i.test(v)) {
        const u = new URL(v);
        if (isCaptchaTarget(u)) return value; // provider-direct, see above
        return proxyPrefix(entryId, u.origin, sig) + u.pathname + u.search + u.hash;
      }
      if (v.startsWith("//")) {
        const u = new URL(current.protocol + v);
        if (isCaptchaTarget(u)) return current.protocol + v;
        return proxyPrefix(entryId, u.origin, sig) + u.pathname + u.search + u.hash;
      }
      if (v.startsWith("/")) {
        return proxyPrefix(entryId, current.origin, sig) + v;
      }
    } catch { return value; }
    // Relative: resolve against the target page URL and proxy it. (The
    // shim shows a clean target URL in the iframe, so leaving relative
    // URLs alone would resolve them against the panel origin.)
    try {
      const u = new URL(v, current);
      return proxyPrefix(entryId, u.origin, sig) + u.pathname + u.search + u.hash;
    } catch { return value; }
  }

  // Parse srcset per spec: URLs may contain commas (Cloudflare image
  // URLs like /cdn-cgi/image/width=64,quality=75,format=auto/... on
  // crusercontent.com). Splitting on every comma truncated those URLs at
  // "width=1080" and every campaign thumbnail broke.
  function rewriteSrcset(val, rwFn) {
    const parts = [];
    let i = 0;
    const n = val.length;
    while (i < n) {
      while (i < n && (val[i] === " " || val[i] === "\t" || val[i] === "\n" || val[i] === ",")) i++;
      if (i >= n) break;
      let j = i;
      while (j < n && !/\s/.test(val[j])) j++;
      let url = val.slice(i, j);
      let descriptor = "";
      if (url.endsWith(",")) {
        url = url.replace(/,+$/, "");
      } else {
        let k = j;
        while (k < n && val[k] !== ",") k++;
        descriptor = val.slice(j, k).trim();
        j = k;
      }
      if (url) parts.push(rwFn(url) + (descriptor ? " " + descriptor : ""));
      i = j;
    }
    return parts.join(", ");
  }

  function rewriteHtml(html, current, entryId, entry, sig) {
    // Never rewrite inside <script> content: inline JS/flight strings
    // contain markup like '<img src="' + thumb + '">' and the tag
    // regex mangled those into proxy paths (card thumbnails 404,
    // /c//thumb.png). Rewrite the opening tag (src) only, keep the
    // script body byte-faithful.
    const parts = html.split(/(<script\b[^>]*>[\s\S]*?<\/script\s*>)/gi);
    if (parts.length > 1) {
      return parts.map((part, i) => {
        if (i % 2 === 1) {
          const openEnd = part.indexOf(">") + 1;
          return rewriteHtmlPart(part.slice(0, openEnd), current, entryId, entry, sig) +
            part.slice(openEnd);
        }
        return rewriteHtmlPart(part, current, entryId, entry, sig);
      }).join("");
    }
    return rewriteHtmlPart(html, current, entryId, entry, sig);
  }

  function rewriteHtmlPart(html, current, entryId, entry, sig) {
    let out = html;
    // SRI hashes no longer match rewritten CSS/JS — browsers would block
    // those resources entirely (unstyled page, dead clicks). Drop them.
    out = out.replace(/\sintegrity\s*=\s*("[^"]*"|'[^']*')/gi, "");
    // Rewrite ONLY subresource attributes (script/link/img/media) in the
    // server HTML. Rewriting anchor hrefs (and other React-rendered
    // attributes) makes the DOM disagree with the flight data: React
    // hydration fails (#418), discards the server tree and client-renders
    // a SECOND copy below it — the visible page stays the dead server
    // copy and no click performs (contentrewards.com /c/* app pages:
    // Submissions tabs, Join, Settings>Connects all dead, while the
    // marketing homepage happened to recover). Anchors keep their real
    // href; the shim rewrites them at click time and Next's router
    // fetches RSC through the fetch shim. Forms likewise via the submit
    // shim. Images/media are rewritten so they load through the entry
    // session; the shim's MutationObserver re-proxies any attribute
    // React later resets to an escaped URL.
    const SUBRESOURCE_ATTRS = {
      script: ["src"], link: ["href", "imagesrcset"],
      img: ["src", "srcset"], source: ["src", "srcset"],
      video: ["src", "poster"], audio: ["src"], track: ["src"],
      embed: ["src"], iframe: ["src"], input: ["src"], object: ["data"],
    };
    out = out.replace(/<([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g,
      (m, tag, attrs) => {
        const allowed = SUBRESOURCE_ATTRS[tag.toLowerCase()];
        if (!allowed || !attrs) return m;
        const rewritten = attrs.replace(
          /\b(href|src|srcset|imagesrcset|poster|data)\s*=\s*("([^"]*)"|'([^']*)')/gi,
          (am, attr, q, dq, sq) => {
            const name = attr.toLowerCase();
            if (!allowed.includes(name)) return am;
            const val = dq !== undefined ? dq : sq;
            if (name === "srcset" || name === "imagesrcset") {
              if (/^\s*data:/i.test(val)) return am;
              return `${attr}=${q[0]}${rewriteSrcset(val, (u) => rewriteUrlValue(u, current, entryId, sig))}${q[0]}`;
            }
            return `${attr}=${q[0]}${rewriteUrlValue(val, current, entryId, sig)}${q[0]}`;
          });
        return `<${tag}${rewritten}>`;
      });
    // <base> would send relative URLs to the real site; drop it. The shim
    // presents the clean target URL, which is the correct base, and
    // relative attributes above are already rewritten into proxy space.
    out = out.replace(/<base\b[^>]*>/gi, "");
    // meta refresh
    out = out.replace(/(<meta[^>]+http-equiv\s*=\s*["']?refresh["']?[^>]*content\s*=\s*["'][^"']*?url=)([^"']+)(["'])/gi,
      (m, a, u, q) => a + rewriteUrlValue(u, current, entryId, sig) + q);
    // inline styles + style blocks only (not whole document: url(...) in
    // JS strings/text must not be mangled)
    out = out.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi,
      (m, css) => m.replace(css, rewriteCss(css, current, entryId, sig)));
    out = out.replace(/\bstyle\s*=\s*("([^"]*)"|'([^']*)')/gi, (m, q, dq, sq) => {
      const val = dq !== undefined ? dq : sq;
      return `style=${q[0]}${rewriteCss(val, current, entryId, sig)}${q[0]}`;
    });
    // NOTE: do NOT rewrite absolute origin strings inside HTML/JS/JSON
    // (Next.js flight data, Turbopack chunk URLs): doing so in both HTML
    // and JS bundles corrupts module registration (React flight
    // "enqueueModel is not a function" / error #412 on contentrewards.com).
    // The runtime shim rewrites those URLs when actually used
    // (fetch/XHR/script-src/img-src/anchor/form), keeping bytes faithful.
    // Instagram authorize/login: keep the attempt as light as possible
    // (one explicit click = minimal upstream hits). Preload/prefetch/
    // preconnect hints only fan out extra requests to the rate-limited
    // host and are not needed for the Approve button; the real scripts
    // still load normally and static assets are cached server-side.
    if (isIgHost(current.hostname) &&
        /^\/(oauth\/authorize|accounts\/login|accounts\/onetap)/.test(current.pathname)) {
      out = out.replace(/<link\b[^>]*\brel\s*=\s*["']?(?:preload|prefetch|preconnect|dns-prefetch|modulepreload)["']?[^>]*>/gi, "");
    }
    // Drop any CSP meta that would block framing/inline behaviour.
    out = out.replace(/<meta[^>]+http-equiv\s*=\s*["']?content-security-policy["']?[^>]*>/gi, "");
    // Shim injection is done once by the streaming layer (first segment).
    return out;
  }

  function rewriteCss(css, current, entryId, sig) {
    let out = css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (m, q, val) =>
      `url(${q}${rewriteUrlValue(val, current, entryId, sig)}${q})`);
    out = out.replace(/@import\s+(['"])([^'"]+)\1/gi, (m, q, val) =>
      `@import ${q}${rewriteUrlValue(val, current, entryId, sig)}${q}`);
    return out;
  }

  // Runtime shim injected into proxied HTML: keeps fetch/XHR/WebSocket/forms/
  // navigation/dynamic subresources inside proxy space (with the entry sig,
  // since the sandboxed opaque-origin iframe sends no cookies), gives the
  // site per-entry localStorage (synced online) and per-entry
  // document.cookie (jar-backed). The site can never read panel storage:
  // iframe is sandboxed without allow-same-origin.
  // NOTE: this is a template literal — every backslash meant for the
  // generated code must be doubled, or the shim dies with SyntaxError and
  // NOTHING is shimmed (that was a real bug: one single-escaped regex).
  function injectScript(entryId, current, entry, sig, chunkBase, returnBanner) {
    const prefix = proxyPrefix(entryId, current.origin, sig);
    const cookieStr = jarCookieHeader(entry.cookies.filter((c) => !c.httpOnly), current);
    const storageData = (entry.storage && entry.storage[current.origin]) || {};
    const cfg = JSON.stringify({ id: entryId, sig: sig || "", prefix, origin: current.origin, cookies: cookieStr, storage: storageData, chunkBase: chunkBase || "/_next/", returnBanner: returnBanner || null,
      connectHosts: CONNECT_DOMAINS,
      prefetchHosts: ["instagram.com", ...String(process.env.LOGIN_SAVER_CONNECT_HOSTS || "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean)] });
    return `(function(){try{
var C=${cfg};
/* Turbopack (Next.js) keys chunk registrations by stripping its chunk
   base path from script srcs. Our script srcs are proxy paths, so without
   this the entry chunk waits forever for dependencies and the page never
   hydrates (looks right, clicks dead). The base is NOT always "/_next/":
   contentrewards.com serves its app under "/c/_next/" while marketing
   pages use "/_next/" — hardcoding "/_next/" left every /c/* app page
   (Submissions tabs, Join, Settings>Connects) with dead clicks while the
   homepage worked. Server detects the real base from the HTML
   (C.chunkBase); the getter also derives it from the Turbopack runtime
   script's own src when read during its execution, as a safety net. */
try{var __tbCache=null;
 Object.defineProperty(window,"TURBOPACK_CHUNK_BASE_PATH",{configurable:true,enumerable:true,
  get:function(){try{var cs=document.currentScript;
    if(cs&&cs.src){var p=new URL(cs.src).pathname;var i=p.indexOf("/_next/");
     if(i>=0&&p.indexOf(C.prefix)===0)__tbCache=p.slice(0,i+7);}
   }catch(e){}
   return __tbCache||(C.prefix+C.chunkBase);},
  /* The runtime may assign its hardcoded absolute base
     ("https://<site>/c/_next/"); translate any assignment into proxy
     space or chunk-registration keys stop matching our relative
     proxy script srcs and hydration stalls — intermittently, depending
     on async chunk execution order. */
  set:function(v){try{var p=new URL(String(v),location.href).pathname;
    var i=p.indexOf("/_next/");
    if(i>=0){__tbCache=C.prefix+p.slice(0,i+7);return;}
   }catch(e){}
   __tbCache=v;}});}catch(e){
  try{window.TURBOPACK_CHUNK_BASE_PATH=C.prefix+C.chunkBase;}catch(e2){}}
/* Present the clean target URL ("/login", not "/api/login-saver/p/.../login")
   so SPA routers (Next/React Router) match routes like in Chrome. All
   network traffic still goes through the proxy via rw() below. */
/* NOTE: sig is exp.user.mac (two dots) -- the old one-dot regex here
   never matched, so the clean URL was never presented and SPA routers
   that key off location.pathname (Instagram Comet) rendered their
   "page isn't available" route: Log in / Sign up clicks dead. Strip
   the known prefix first, generic regex as fallback. */
try{var __clean=null;
 if(location.pathname.indexOf(C.prefix)===0)__clean=location.pathname.slice(C.prefix.length)||"/";
 else{var __m=location.pathname.match(/^\\/api\\/login-saver\\/p\\/\\d+\\/(?:[A-Za-z0-9]+(?:\\.[A-Za-z0-9_-]+)+\\/)?[A-Za-z0-9_-]+(\\/.*)?$/);
  if(__m)__clean=__m[1]||"/";}
 if(__clean!==null)history.replaceState(history.state,"",__clean+location.search+location.hash);}catch(e){}
function b64(o){return btoa(o).replace(/\\+/g,"-").replace(/\\//g,"_").replace(/=+$/,"");}
/* Captcha providers load DIRECT (never proxied): proxied, the widget
   runs under the panel/opaque origin, site-key domain check and
   postMessage token delivery fail, and Instagram's confirmation modal
   is blank with Next disabled. Direct = provider origin + user's own
   browser, like Chrome. The user completes the captcha themselves. */
function isCaptchaUrl(u){try{var a=new URL(String(u),C.origin+location.pathname);
 var h=a.hostname.toLowerCase(),p=a.pathname;
 if((h==="google.com"||/\\.google\\.com$/.test(h))&&/^\\/recaptcha\\//.test(p))return true;
 if(h==="recaptcha.net"||/\\.recaptcha\\.net$/.test(h))return true;
 if(/\\.gstatic\\.com$/.test(h)&&/\\/recaptcha\\//.test(p))return true;
 if(h==="hcaptcha.com"||/\\.hcaptcha\\.com$/.test(h))return true;
 if(h==="arkoselabs.com"||/\\.arkoselabs\\.com$/.test(h))return true;
 if(h==="funcaptcha.com"||/\\.funcaptcha\\.com$/.test(h))return true;
 if(h==="challenges.cloudflare.com")return true;
}catch(e){}return false;}
function rw(u){try{if(!u||typeof u!=="string")return u;
 if(/^(data:|blob:|javascript:|mailto:|tel:|sms:|about:|#)/i.test(u))return u;
 if(u.indexOf("/api/login-saver/")===0)return u;
 if(isCaptchaUrl(u))return u;
 if(/^https?:\\/\\//i.test(u)){var a=new URL(u);if(a.pathname.indexOf("/api/login-saver/")===0)return u;if(a.origin===location.origin)return C.prefix+a.pathname+a.search+a.hash;return "/api/login-saver/p/"+C.id+"/"+(C.sig?C.sig+"/":"")+b64(a.origin)+a.pathname+a.search+a.hash;}
 if(u.indexOf("//")===0)return rw(location.protocol+u);
 if(u.charAt(0)==="/")return C.prefix+u;
 var a2=new URL(u,C.origin+location.pathname+location.search);
 return "/api/login-saver/p/"+C.id+"/"+(C.sig?C.sig+"/":"")+b64(a2.origin)+a2.pathname+a2.search+a2.hash;
}catch(e){return u;}}
function isProxy(u){return typeof u==="string"&&(u.indexOf("/api/login-saver/p/")===0||u.indexOf(location.origin+"/api/login-saver/p/")===0);}
/* srcset URLs may contain commas (Cloudflare /cdn-cgi/image/width=64,quality=75,...) — parse per spec, never split on commas */
function rwSrcset(v){try{v=String(v);if(/^\\s*data:/i.test(v))return v;var parts=[],i=0,n=v.length;
 while(i<n){while(i<n&&(v[i]===" "||v[i]==="\\t"||v[i]==="\\n"||v[i]===","))i++;if(i>=n)break;
  var j=i;while(j<n&&!/\\s/.test(v[j]))j++;var url=v.slice(i,j),desc="";
  if(/,$/.test(url)){url=url.replace(/,+$/,"");}else{var k=j;while(k<n&&v[k]!==",")k++;desc=v.slice(j,k).trim();j=k;}
  if(url)parts.push(rw(url)+(desc?" "+desc:""));i=j;}
 return parts.join(", ");}catch(e){return v;}}
var of=window.fetch;
/* document.cookie writes sync to the server jar asynchronously; a
   login submit fired immediately after JS sets a cookie (ig_did,
   csrftoken) would otherwise reach Instagram without it. Track the
   syncs and let proxied fetch/XHR wait for them (briefly) first.
   Responses may also carry x-ls-cookies (non-HttpOnly Set-Cookie
   pairs the proxy stripped): apply them to document.cookie so
   x-csrftoken built from it never goes stale vs the jar. */
window.__lsCookieSyncs=[];
function lsWaitCookieSyncs(){try{
 var pending=window.__lsCookieSyncs.filter(function(p){return !p.done;});
 if(!pending.length)return null;
 return Promise.race([Promise.all(pending.map(function(p){return p.promise;})),
  new Promise(function(r){setTimeout(r,3000);})]);
}catch(e){return null;}}
function lsApplyResponseCookies(getHeader){try{
 var v=getHeader("x-ls-cookies");if(!v)return;
 var pairs=JSON.parse(decodeURIComponent(v));
 if(window.__lsApplyCookies)window.__lsApplyCookies(pairs);
}catch(e){}}
if(of){window.fetch=function(input,init){var self=this;try{
 if(typeof input==="string"){input=rw(input);}
 else if(typeof URL!=="undefined"&&input instanceof URL){input=rw(input.href);}
 else if(input&&input.url){var nu=rw(input.url);if(nu!==input.url)input=new Request(nu,input);}
 init=init||{};
 if(isProxy(typeof input==="string"?input:(input&&input.url)||""))init.credentials="omit";
 else if(!init.credentials)init.credentials="include";
}catch(e){}
 var go=function(){return of.call(self,input,init).then(function(r){
  try{lsApplyResponseCookies(function(n){return r.headers.get(n);});}catch(e){}
  return r;});};
 var wait=lsWaitCookieSyncs();
 return wait?wait.then(go,go):go();};}
var xo=XMLHttpRequest.prototype.open;
XMLHttpRequest.prototype.open=function(m,u){try{var nu=rw(u);arguments[1]=nu;this.withCredentials=!isProxy(nu);}catch(e){}return xo.apply(this,arguments);};
var xs=XMLHttpRequest.prototype.send;
XMLHttpRequest.prototype.send=function(){var self=this,args=arguments;try{
 this.addEventListener("load",function(){try{
  lsApplyResponseCookies(function(n){return self.getResponseHeader(n);});}catch(e){}});
 var wait=lsWaitCookieSyncs();
 if(wait){wait.then(function(){xs.apply(self,args);},function(){xs.apply(self,args);});return;}
}catch(e){}return xs.apply(this,args);};
var OW=window.WebSocket;
if(OW){var WS=function(u,p){try{var a=new URL(u,location.href);
 if(a.protocol==="ws:"||a.protocol==="wss:"){var httpOrigin=(a.protocol==="wss:"?"https://":"http://")+a.host;
  u=(location.protocol==="https:"?"wss://":"ws://")+location.host+"/api/login-saver/p/"+C.id+"/"+(C.sig?C.sig+"/":"")+b64(httpOrigin)+a.pathname+a.search;}
}catch(e){}return p!==undefined?new OW(u,p):new OW(u);};
 WS.prototype=OW.prototype;
 ["CONNECTING","OPEN","CLOSING","CLOSED"].forEach(function(k){WS[k]=OW[k];});
 try{Object.defineProperty(window,"WebSocket",{value:WS,configurable:true,writable:true});}catch(e){window.WebSocket=WS;}}
function cleanUrl(u){try{u=String(u);
 var m=u.match(/^(?:https?:\\/\\/[^/]+)?\\/api\\/login-saver\\/p\\/\\d+\\/(?:[A-Za-z0-9]+(?:\\.[A-Za-z0-9_-]+)+\\/)?[A-Za-z0-9_-]+(\\/.*)?$/);
 if(m)return m[1]||"/";
 if(/^https?:\\\/\\\//i.test(u)){var a=new URL(u);return a.pathname+a.search+a.hash;}
 return u;}catch(e){return u;}}
["pushState","replaceState"].forEach(function(k){var o=history[k];if(o)history[k]=function(s,t,u){try{if(u)arguments[2]=cleanUrl(u);return o.apply(this,arguments);}catch(e){try{return o.call(this,s,t);}catch(e2){return undefined;}}};});
document.addEventListener("submit",function(e){try{var f=e.target;if(f){
  var rawAction=f.getAttribute&&f.getAttribute("action");
  if(rawAction&&(!f.method||String(f.method).toLowerCase()==="get")&&connectDomainOf(rawAction)){
   e.preventDefault();e.stopPropagation();
   showConnectPopup(new URL(rawAction,C.origin+location.pathname).href);return;}
  if(f.target==="_blank"||f.target==="_new")f.target="_self";if(f.action)f.action=rw(f.action);}}catch(err){}},true);
document.addEventListener("click",function(e){try{var a=e.target&&e.target.closest?e.target.closest("a[href]"):null;
 if(a){var h=a.getAttribute("href");
  if(h&&!/^(data:|blob:|javascript:|mailto:|tel:|sms:|#)/i.test(h)&&connectDomainOf(h)){
   e.preventDefault();e.stopPropagation();
   showConnectPopup(new URL(h,C.origin+location.pathname+location.search).href);return;}
  /* target=_blank is a popup: blocked/invisible in the mobile panel
     WebView, so the click appears to do nothing. Navigate this iframe
     through the proxy instead (connect links then hit the saved-account
     picker / authorize / cooldown flow in-panel). */
  if(h&&(a.target==="_blank"||a.target==="_new")&&!/^(data:|blob:|javascript:|mailto:|tel:|sms:|#)/i.test(h)){e.preventDefault();location.href=rw(h);return;}
  /* Instagram (Comet) anchor clicks: the DOM href has already been
     rewritten to the proxy path, React's router reads it, matches no
     route and the click appears dead (Log in / Sign up did nothing).
     On Instagram origins, take the click ourselves and do a real
     document navigation through the proxy -- the login/signup page
     then loads fully, session jar intact. */
  if(/instagram\.com$/i.test(new URL(C.origin).hostname)&&
     !/^(data:|blob:|javascript:|mailto:|tel:|sms:|#)/i.test(h)){
   e.preventDefault();e.stopPropagation();
   var cp=cleanUrl(h);
   if(cp.charAt(0)!=="/"){location.href=rw(h);return;}
   history.pushState({},"",cp);
   window.dispatchEvent(new PopStateEvent("popstate",{state:{}}));
   return;}
  var n=rw(h);if(n!==h)a.setAttribute("href",n);}}catch(err){}},true);
var CONNECT_HOSTS=C.connectHosts||["instagram.com","facebook.com","tiktok.com","youtube.com","accounts.google.com","x.com","twitter.com","discord.com","twitch.tv","spotify.com","linkedin.com","snapchat.com","pinterest.com"];
function isConnect(u){try{var a=new URL(u,location.href);return CONNECT_HOSTS.some(function(d){return a.hostname===d||a.hostname.endsWith("."+d);});}catch(e){return false;}}
/* Saved-account POPUP overlay (user spec 2026-12-13: "alag page nahi
   open hona chahiye; jab Instagram connect par click karein to automatic
   show ho jana chahiye ke konsa open ho"). Connect navigation is
   intercepted IN-PAGE and a popup with small cards for each saved
   login appears over the current screen (e.g. Content Rewards
   Connects) — no page change. Clicking a card posts connect-pick,
   which opens the authorize link inside that saved entry. Paths the
   shim cannot intercept (site JS setting location.href, server 302)
   still land on the server picker page, styled as the same popup. */
function connectDomainOf(u){try{
 var a=new URL(String(u),C.origin+location.pathname+location.search);
 if(a.protocol!=="http:"&&a.protocol!=="https:")return null;
 var cur=new URL(C.origin).hostname;
 for(var i=0;i<CONNECT_HOSTS.length;i++){var d=CONNECT_HOSTS[i];
  if((a.hostname===d||a.hostname.endsWith("."+d))&&cur!==d&&!cur.endsWith("."+d))return d;}
}catch(e){}return null;}
var lsSavedCache={},lsPopupTarget=null;
function lsFetchSaved(domain){
 if(lsSavedCache[domain])return Promise.resolve(lsSavedCache[domain]);
 return of.call(window,"/api/login-saver/connect-entries/"+C.id+"?sig="+encodeURIComponent(C.sig)+"&domain="+encodeURIComponent(domain),{credentials:"omit"})
  .then(function(r){return r.json();})
  .then(function(j){var sv=(j&&j.saved)||[];lsSavedCache[domain]=sv;return sv;});}
function lsIgIcon(size){return '<svg width="'+size+'" height="'+size+'" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"><rect x="2.5" y="2.5" width="19" height="19" rx="5.5"/><circle cx="12" cy="12" r="4.2"/><circle cx="17.4" cy="6.6" r="1.15" fill="#fff" stroke="none"/></svg>';}
function lsEsc(v){return String(v).replace(/[<>&"']/g,function(c){return {"<":"&lt;",">":"&gt;","&":"&amp;",'"':"&quot;","'":"&#39;"}[c];});}
function closeConnectPopup(){var o=document.getElementById("__ls_popup");if(o)o.remove();}
function showConnectPopup(targetHref){
 var domain=connectDomainOf(targetHref);if(!domain)return false;
 lsPopupTarget=targetHref;closeConnectPopup();
 var isIg=domain==="instagram.com";
 var ov=document.createElement("div");ov.id="__ls_popup";
 ov.style.cssText="position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.58);display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;font-family:system-ui,sans-serif";
 try{ov.style.backdropFilter="blur(3px)";ov.style.webkitBackdropFilter="blur(3px)";}catch(e){}
 ov.innerHTML='<style>@keyframes __lsPop{from{opacity:0;transform:translateY(14px) scale(.97)}to{opacity:1;transform:none}}'
  +'#__ls_popup .__ls_card{animation:__lsPop .18s ease-out}'
  +'#__ls_popup .__ls_acct:active{transform:scale(.98);background:#26262a}</style>'
  +'<div class="__ls_card" style="position:relative;width:100%;max-width:400px;max-height:88vh;overflow:auto;background:#111113;color:#fff;border:1px solid #2c2c30;border-radius:22px;padding:20px;box-sizing:border-box;box-shadow:0 18px 50px rgba(0,0,0,.6)">'
  +'<button id="__ls_close" aria-label="Band karo" style="position:absolute;top:10px;right:10px;width:38px;height:38px;border:0;border-radius:50%;background:#26262a;color:#fff;font-size:17px;cursor:pointer">\\u2715</button>'
  +'<div style="display:flex;gap:13px;align-items:center;margin-bottom:6px;padding-right:38px">'
  +'<div style="flex:none;width:52px;height:52px;border-radius:15px;display:flex;align-items:center;justify-content:center;background:linear-gradient(45deg,#feda75,#fa7e1e,#d62976,#962fbf,#4f5bd5)">'+lsIgIcon(30)+'</div>'
  +'<div><div style="font-size:19px;font-weight:800;line-height:1.25">'+(isIg?"Konsa Instagram connect karein?":lsEsc(domain)+" account connect karo")+'</div>'
  +'<div style="font-size:13.5px;color:#a1a1aa;line-height:1.45;margin-top:3px">Saved login par click karo \\u2014 authorize usi saved login ke andar khulega, Approve wahi aa jayega.</div></div></div>'
  +'<div id="__ls_cards" style="margin-top:14px"><div style="color:#a1a1aa;font-size:15px;padding:14px 4px">Saved '+(isIg?"Instagram":"account")+' load ho rahe hain\\u2026</div></div>'
  +'<div style="text-align:center;margin-top:14px"><a href="#" id="__ls_skip" style="color:#7dd3fc;font-size:13.5px;text-decoration:none">Saved account ke baghair continue karo</a></div>'
  +'</div>';
 (document.body||document.documentElement).appendChild(ov);
 ov.addEventListener("click",function(e){if(e.target===ov)closeConnectPopup();});
 document.getElementById("__ls_close").onclick=closeConnectPopup;
 document.getElementById("__ls_skip").onclick=function(e){e.preventDefault();
  var t=lsPopupTarget;location.href=rw(t+(t.indexOf("?")>=0?"&":"?")+"__ls_pick=skip");};
 function render(saved){
  var box=document.getElementById("__ls_cards");if(!box)return;
  if(!saved.length){
   box.innerHTML='<div style="color:#d4d4d8;font-size:15px;line-height:1.55;padding:6px 2px">Koi saved '+(isIg?"Instagram":"account")+' nahi mila. Pehle Login Saver ke '+(isIg?"Instagram":"")+' section mein account add karke login karo, phir yahan uska card aa jayega.</div>'
    +'<button id="__ls_cont" style="width:100%;min-height:56px;margin-top:10px;border:0;border-radius:14px;background:#00ff88;color:#000;font-size:16px;font-weight:800;cursor:pointer">Phir bhi continue karo</button>';
   document.getElementById("__ls_cont").onclick=function(){
    var t=lsPopupTarget;location.href=rw(t+(t.indexOf("?")>=0?"&":"?")+"__ls_pick=skip");};
   return;}
  box.innerHTML="";
  saved.forEach(function(en){
   var b=document.createElement("button");b.className="__ls_acct";
   b.style.cssText="display:flex;gap:13px;align-items:center;width:100%;min-height:70px;margin:9px 0;padding:13px 15px;box-sizing:border-box;text-align:left;cursor:pointer;border:1px solid #333338;border-radius:16px;background:#1c1c1f;color:#fff;font-family:inherit";
   b.innerHTML='<span style="flex:none;width:46px;height:46px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:linear-gradient(45deg,#feda75,#fa7e1e,#d62976,#962fbf,#4f5bd5)">'+lsIgIcon(25)+'</span>'
    +'<span style="flex:1;min-width:0"><span style="display:block;font-size:17px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">'+lsEsc(en.name)+'</span>'
    +'<span style="display:block;font-size:13px;color:'+(en.hasSession?"#4ade80":"#fbbf24")+';margin-top:3px;line-height:1.4">'
    +(en.hasSession?"Login save hai \\u2014 authorize isi mein khulega":"Is entry mein login save nahi lag raha \\u2014 pehle entry khol kar login karo")+'</span></span>'
    +'<span style="flex:none;color:#71717a;font-size:20px">\\u203a</span>';
   b.onclick=function(){
    var btns=box.querySelectorAll("button");for(var i=0;i<btns.length;i++)btns[i].disabled=true;
    b.innerHTML='<span style="font-size:16px;font-weight:700">Authorize khul raha hai\\u2026</span>';
    var f=document.createElement("form");f.method="POST";f.action="/api/login-saver/connect-pick";f.style.display="none";
    var fields={sig:C.sig,current:String(C.id),chosen:String(en.id),target:lsPopupTarget,
     returnUrl:C.origin+location.pathname+location.search};
    Object.keys(fields).forEach(function(k){var inp=document.createElement("input");
     inp.type="hidden";inp.name=k;inp.value=fields[k];f.appendChild(inp);});
    document.body.appendChild(f);f.submit();};
   box.appendChild(b);});}
 if(lsSavedCache[domain])render(lsSavedCache[domain]);
 else lsFetchSaved(domain).then(render).catch(function(){render([]);});
 return true;}
/* Prefetch saved Instagram logins so the popup cards show instantly on
   Connect click (panel's own API only, no Instagram traffic). */
try{if(C.sig&&!isConnect(C.origin)){
 setTimeout(function(){(C.prefetchHosts||["instagram.com"]).forEach(function(d){
  try{lsFetchSaved(d).catch(function(){});}catch(e){}});},600);}}catch(e){}
/* Instagram Comet boot inside the proxy lands on its error route
   ("Page isn't available", Log in / Sign up clicks dead) even though
   the server HTML and route definitions are fine -- the initial route
   resolution fails under the panel origin. A pushState+popstate
   re-route makes Comet load the real route (login form, inputs,
   Forgot password / Create new account all work; verified headless
   against real instagram.com). Watch briefly after boot and re-route
   once per path if the error route is showing. */
try{if(/instagram\.com$/i.test(new URL(C.origin).hostname)){
 var __lsRerouted={},__lsTicks=0;
 var __lsWatch=setInterval(function(){try{
  __lsTicks++;
  if(__lsTicks>40){clearInterval(__lsWatch);return;}
  var t=document.body?document.body.innerText:"";
  var err=/Page isn't available|Sorry, this page isn't available/.test(t);
  if(err&&!document.querySelector("input")&&!__lsRerouted[location.pathname]){
   __lsRerouted[location.pathname]=1;
   history.pushState({},"",location.pathname+location.search);
   window.dispatchEvent(new PopStateEvent("popstate",{state:{}}));
  }
 }catch(e){}},1000);}}catch(e){}
/* A4CHAND cosmetic rebrand, Content Rewards origins ONLY (user spec
   2026-12-14): top-left logo/name reads A4CHAND, greeting name reads
   A4CHAND whatever account is logged in, and the bottom-left
   "Link your Discord" box does not show. Display only -- no data or
   account changes, clicks/navigation untouched. Done in the shim
   AFTER hydration (server HTML rewriting of React-rendered text
   breaks hydration), re-applied by MutationObserver across SPA
   navigations and re-renders. Other sites are never touched. */
try{if(/(^|\\.)contentrewards\\.com$/i.test(new URL(C.origin).hostname)){
 var __lsBrandBusy=false,__lsBrandObs=null;
 var __lsBrand=function(){try{
  if(__lsBrandBusy||!document.body)return;
  __lsBrandBusy=true;
  if(__lsBrandObs)__lsBrandObs.disconnect();
  /* 1) Logo: the real Content Rewards logo is an inline SVG wordmark
     (aria-label "Content Rewards Home", NO text nodes -- verified in
     the served HTML 2026-12-14), so a text matcher never fires and
     the user still saw "Content Rewards" (screenshot entry 1).
     Match the aria-label / split-text logo, hide the mark, show
     A4CHAND, keep the anchor + click. Cheap selectors only: the old
     scan read innerText of EVERY div on each mutation, which can peg
     the main thread of a heavy app page and starve hydration/data
     rendering (skeleton that never fills). */
  var logos=document.querySelectorAll('a[aria-label*="Content Rewards" i]');
  for(var li=0;li<logos.length;li++){
   var a=logos[li];
   if(a.dataset&&a.dataset.lsBrand)continue;
   var r=a.getBoundingClientRect();
   if(r.top>320||r.left>460)continue;
   var marks=a.querySelectorAll("svg,img");
   for(var mi=0;mi<marks.length;mi++)marks[mi].style.display="none";
   var sp=document.createElement("span");
   sp.textContent="A4CHAND";
   sp.style.cssText="font-weight:800;font-size:19px;letter-spacing:.02em;line-height:1.15;white-space:nowrap";
   a.appendChild(sp);
   a.setAttribute("aria-label","A4CHAND Home");
   if(a.dataset)a.dataset.lsBrand="1";
  }
  /* Split-text logo fallback ("Content" / "Rewards" in two spans). */
  var scopes=document.querySelectorAll("header,nav,aside");
  for(var si=0;si<scopes.length;si++){
   var els=scopes[si].querySelectorAll("a,div,span,p");
   for(var ei=0;ei<els.length;ei++){
    var el=els[ei];
    if(el.dataset&&el.dataset.lsBrand)continue;
    if(el.childElementCount>3)continue;
    var t=(el.textContent||"").replace(/\\s+/g," ").trim();
    if(t!=="Content Rewards")continue;
    var rr=el.getBoundingClientRect();
    if(rr.top>320||rr.left>460)continue;
    var mk=el.querySelectorAll("svg,img");
    for(var mj=0;mj<mk.length;mj++)mk[mj].style.display="none";
    var done=false,walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT),node;
    while((node=walker.nextNode())){
     if(!node.nodeValue.trim())continue;
     node.nodeValue=done?"":(node.nodeValue.match(/^\\s*/)[0]+"A4CHAND");
     done=true;
    }
    if(el.dataset)el.dataset.lsBrand="1";
   }
  }
  /* 2) Greeting, single node or split ("Good evening," + name node). */
  var tw=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
  var tn,prevGreet=false;
  while((tn=tw.nextNode())){
   var v=tn.nodeValue;
   var gm=v.match(/^(\\s*Good\\s+(?:morning|afternoon|evening|night)\\s*,\\s*)(\\S.*?)(\\s*)$/i);
   if(gm&&gm[2]!=="A4CHAND"){tn.nodeValue=gm[1]+"A4CHAND"+gm[3];prevGreet=false;continue;}
   if(/^\\s*Good\\s+(?:morning|afternoon|evening|night)\\s*,\\s*$/i.test(v)){prevGreet=true;continue;}
   if(prevGreet&&v.trim()){if(v.trim()!=="A4CHAND")tn.nodeValue=v.replace(/\\S[\\s\\S]*$/,"A4CHAND");prevGreet=false;}
  }
  /* 3) Discord box: find its heading text node, climb to the small
     card only. textContent on ancestors, never a full-page scan. */
  var dw=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
  var dn;
  while((dn=dw.nextNode())){
   if(dn.nodeValue.indexOf("Link your Discord")<0)continue;
   var card=dn.parentElement;
   while(card&&card!==document.body){
    var ct=(card.textContent||"").replace(/\\s+/g," ");
    if(ct.length>420||/Submissions|Campaigns|Analytics/.test(ct))break;
    if(ct.indexOf("Connect Discord")>=0){
     var parent=card.parentElement;
     var pt=parent?(parent.textContent||"").replace(/\\s+/g," "):"";
     if(parent&&parent!==document.body&&pt.length<=420&&
        !/Submissions|Campaigns|Analytics/.test(pt))card=parent;
     card.style.display="none";
     if(card.dataset)card.dataset.lsNoDiscord="1";
     break;
    }
    card=card.parentElement;
   }
   break;
  }
 }catch(e){}finally{__lsBrandBusy=false;
  if(__lsBrandObs&&document.documentElement)
   try{__lsBrandObs.observe(document.documentElement,{subtree:true,childList:true});}catch(e){}}};
 var __lsBrandTimer=null;
 var __lsBrandSoon=function(){if(__lsBrandTimer)return;
  __lsBrandTimer=setTimeout(function(){__lsBrandTimer=null;__lsBrand();},250);};
 setTimeout(__lsBrand,400);
 setTimeout(__lsBrand,1500);
 setTimeout(__lsBrand,4000);
 try{__lsBrandObs=new MutationObserver(__lsBrandSoon);
  __lsBrandObs.observe(document.documentElement,{subtree:true,childList:true});}catch(e){}
}}catch(e){}
/* Instagram confirmation modal watchdog: if "Help us confirm it's you"
   shows but its step (captcha widget / code options) never renders --
   e.g. the provider refuses the panel context or Instagram is rate-
   limiting the shared server IP -- the modal sits blank with Next
   disabled and the user is stranded (screenshot 2026-12-13). After a
   grace period with no interactive step inside, show honest Hinglish
   guidance instead of a silent blank box. Dismissible; never blocks
   the modal if the step does load late. */
try{{
 var __lsConfirmTicks=0,__lsConfirmShown=false;
 var __lsConfirmWatch=setInterval(function(){try{
  __lsConfirmTicks++;
  if(__lsConfirmTicks>90){clearInterval(__lsConfirmWatch);return;}
  var t=document.body?document.body.innerText:"";
  if(!/Help us confirm it/i.test(t)){__lsConfirmTicks=0;return;}
  if(__lsConfirmShown)return;
  var step=document.querySelector(
   'iframe[src*="recaptcha"],iframe[src*="hcaptcha"],iframe[src*="arkoselabs"],'+
   'iframe[src*="funcaptcha"],iframe[src*="challenges.cloudflare"],'+
   '[role="dialog"] input,[role="dialog"] [role="radio"],[role="dialog"] [role="checkbox"]');
  if(step)return;
  if(__lsConfirmTicks<8)return; /* ~8s grace for the step to load */
  __lsConfirmShown=true;
  var bar=document.createElement("div");bar.id="__ls_confirm_help";
  bar.style.cssText="position:fixed;left:12px;right:12px;bottom:12px;z-index:2147483647;background:#0b0b0b;color:#fff;border:1px solid #fbbf24;border-radius:14px;padding:13px 15px;font-family:system-ui,sans-serif;font-size:14.5px;line-height:1.55;box-shadow:0 8px 30px rgba(0,0,0,.5)";
  bar.innerHTML='<b>Confirmation step load nahi hua.</b> Page ek dafa refresh karke dobara try karo. '+
   'Agar phir bhi khaali aaye to Instagram abhi panel ke server ko rok raha hai \\u2014 kuch der ruk kar panel mein hi phir try karo, baar baar click mat karo. '+
   'Agar email/SMS code wala option dikhe to wo choose kar lo, wo bhi yahi chalega. '+
   '<button id="__ls_confirm_x" style="margin-left:8px;background:#26262a;color:#fff;border:0;border-radius:8px;padding:6px 12px;cursor:pointer;font-size:14px">Theek hai</button>';
  document.body.appendChild(bar);
  document.getElementById("__ls_confirm_x").onclick=function(){bar.remove();};
 }catch(e){}},1000);}}catch(e){}
/* Connect dialogs (Content Rewards "Open Instagram") use window.open:
   commonly a blank popup opened synchronously, then popup.location set
   to the authorize URL after an API call — or a same-site redirect URL.
   The old shim only intercepted direct connect-host URLs, so the popup
   escaped the sandboxed iframe: blocked/invisible in the mobile panel
   app, dialog stuck, nothing opens automatically or manually. Route
   every popup navigation into this iframe through the proxy and return
   a fake window so caller code (location assignment, postMessage,
   focus/close, closed polling) keeps working. */
function fakeWindow(){function go(u){try{
   if(connectDomainOf(u)){showConnectPopup(new URL(String(u),C.origin+location.pathname+location.search).href);return;}
   location.href=rw(String(u));}catch(e){}}
 var loc={assign:go,replace:go,reload:function(){},toString:function(){return location.href;}};
 Object.defineProperty(loc,"href",{configurable:true,get:function(){return location.href;},set:go});
 var w={closed:false,opener:window,focus:function(){},blur:function(){},
  postMessage:function(){},addEventListener:function(){},removeEventListener:function(){},
  document:{write:function(){},writeln:function(){},open:function(){},close:function(){},title:""}};
 w.close=function(){w.closed=true;};
 Object.defineProperty(w,"location",{configurable:true,get:function(){return loc;},set:go});
 w.window=w;w.self=w;w.top=w;w.parent=w;return w;}
var wo=window.open;
if(wo){window.open=function(u){try{
  var s=(u===undefined||u===null)?"":String(u);
  if(!s||s==="about:blank")return fakeWindow();
  if(/^(data:|blob:|javascript:|mailto:|tel:|sms:)/i.test(s))return wo.apply(this,arguments);
  if(connectDomainOf(s)){showConnectPopup(new URL(s,C.origin+location.pathname+location.search).href);return fakeWindow();}
  location.href=rw(s);return fakeWindow();
 }catch(e){try{return wo.apply(this,arguments);}catch(e2){return fakeWindow();}}}};
/* dynamic subresources: Next.js/Turbopack chunk loaders, lazy images etc.
   create elements and assign src/href — rewrite those assignments too,
   otherwise they hit the panel root (404) or escape the session. */
var origAttr=new WeakMap();
function patchSetter(proto,prop){try{var d=Object.getOwnPropertyDescriptor(proto,prop);
 if(!d||!d.set||!d.configurable)return;
 Object.defineProperty(proto,prop,{configurable:true,enumerable:d.enumerable,
  get:d.get,set:function(v){try{var o=String(v);var n=rw(o);
   /* Turbopack loadChunk waits on the original (absolute) chunk URL key
      and resolves it from currentScript.getAttribute("src") when the
      chunk registers. If getAttribute returns our proxy path, the keys
      mismatch and dynamic chunks (login page etc.) never resolve, so
      hydration stalls. Preserve the original attribute value. */
   if(n!==o&&(this instanceof HTMLScriptElement||this instanceof HTMLLinkElement)){
    var m=origAttr.get(this)||{};m[prop]=o;origAttr.set(this,m);}
   v=n;}catch(e){}return d.set.call(this,v);}});}catch(e){}}
try{var ga=Element.prototype.getAttribute;
 Element.prototype.getAttribute=function(n){try{var m=origAttr.get(this);
  if(m&&Object.prototype.hasOwnProperty.call(m,String(n).toLowerCase()))return m[String(n).toLowerCase()];
 }catch(e){}return ga.call(this,n);};}catch(e){}
function patchSrcset(proto){try{var d=Object.getOwnPropertyDescriptor(proto,"srcset");
 if(!d||!d.set||!d.configurable)return;
 Object.defineProperty(proto,"srcset",{configurable:true,enumerable:d.enumerable,get:d.get,
  set:function(v){try{v=rwSrcset(v);}catch(e){}return d.set.call(this,v);}});}catch(e){}}
try{
 patchSrcset(HTMLImageElement.prototype);
 patchSrcset(HTMLSourceElement.prototype);
 patchSetter(HTMLScriptElement.prototype,"src");
 patchSetter(HTMLLinkElement.prototype,"href");
 patchSetter(HTMLImageElement.prototype,"src");
 patchSetter(HTMLIFrameElement.prototype,"src");
 patchSetter(HTMLSourceElement.prototype,"src");
 patchSetter(HTMLVideoElement.prototype,"src");
 patchSetter(HTMLVideoElement.prototype,"poster");
 patchSetter(HTMLAudioElement.prototype,"src");
 patchSetter(HTMLTrackElement.prototype,"src");
 patchSetter(HTMLEmbedElement.prototype,"src");
 patchSetter(HTMLObjectElement.prototype,"data");
 patchSetter(HTMLFormElement.prototype,"action");
 patchSetter(HTMLAnchorElement.prototype,"href");
 var sa=Element.prototype.setAttribute;
 Element.prototype.setAttribute=function(n,v){try{var ln=String(n).toLowerCase();
  if(ln==="src"||ln==="href"||ln==="action"||ln==="poster"||ln==="data"||ln==="formaction"){
   var o=String(v);v=rw(o);
   /* Keep the preserved original in sync (see patchSetter): if a later
      setAttribute changes the URL, getAttribute must report the NEW
      original, not a stale one. */
   if(v!==o&&(this instanceof HTMLScriptElement||this instanceof HTMLLinkElement)){
    var m=origAttr.get(this)||{};m[ln]=o;origAttr.set(this,m);}
  }
  else if(ln==="srcset")v=rwSrcset(v);
 }catch(e){}return sa.call(this,n,v);};
}catch(e){}
/* React hydration can reset attributes to original root-relative URLs
   (e.g. /c/discovery/arrow.svg) bypassing setters, escaping to panel
   origin (404/ORB, broken icons). Watch and re-proxy escaped attrs.
   CRITICAL: read the RAW attribute (ga), never el.getAttribute -- the
   patched getAttribute deliberately reports the ORIGINAL absolute URL
   for script/link elements, so fixAttr saw a non-proxy value forever,
   re-set it, queued another mutation, and looped as a microtask that
   starved timers/rendering/branding: page stuck on skeleton, logo
   never changed (contentrewards.com, 65 script srcs, user retests
   2026-12-14). takeRecords() after processing also discards our own
   writes so this observer can never self-trigger, whatever the page
   does. */
try{var __lsFixAttr=function(el,ln){try{var v=(typeof ga==="function"?ga.call(el,ln):el.getAttribute(ln));if(!v)return;
  if(ln==="srcset"){var nv=rwSrcset(v);if(nv!==v)el.setAttribute(ln,nv);return;}
  if(/^(data:|blob:|javascript:|#)/i.test(v))return;
  if(v.indexOf("/api/login-saver/")===0)return;
  var tag=el.tagName;
  if(tag==="A"||tag==="AREA")return; /* click handler rewrites anchors */
  var n=rw(v);if(n!==v)el.setAttribute(ln,n);}catch(e){}};
 var mo=new MutationObserver(function(muts){for(var i=0;i<muts.length;i++){var m=muts[i];
  if(m.type==="attributes"){__lsFixAttr(m.target,m.attributeName);continue;}
  /* Nodes inserted via innerHTML (card thumbnails etc.) never pass
     through the property setters or setAttribute, so their src stayed
     root-relative and loaded from the panel origin (404, broken
     thumbnails). Scan added subtrees and re-proxy subresources. */
  if(m.type==="childList"){for(var j=0;j<m.addedNodes.length;j++){
   var node=m.addedNodes[j];
   if(node.nodeType!==1)continue;
   var els=[node];
   if(node.querySelectorAll)els=els.concat([].slice.call(
    node.querySelectorAll("img,source,video,audio,track,embed,iframe,input,object,script,link")));
   for(var k=0;k<els.length;k++){
    ["src","href","srcset","poster","data"].forEach(function(ln){
     if(els[k].hasAttribute&&els[k].hasAttribute(ln))__lsFixAttr(els[k],ln);});
   }
  }}
  /* Discard records from our own writes above: external code cannot
     run during this synchronous callback, so anything queued now is
     ours. Without this, a page that flips an attribute back (or our
     own getAttribute original-preservation) re-triggers this observer
     as an endless microtask loop that freezes the page on skeleton. */
  try{mo.takeRecords();}catch(e){}
 }});
 mo.observe(document.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:["src","href","srcset","poster","data","action"]});
}catch(e){}
/* Worker scripts must be same-origin; wrap via blob + importScripts */
try{var OWorker=window.Worker;
 if(OWorker){var W=function(u,o){try{var nu=rw(String(u));
   if(isProxy(nu)||nu.charAt(0)==="/"){var abs=new URL(nu,location.href).href;
    var blob=new Blob(["importScripts("+JSON.stringify(abs)+");"],{type:"text/javascript"});
    return new OWorker(URL.createObjectURL(blob),o);}
  }catch(e){}return new OWorker(u,o);};
  W.prototype=OWorker.prototype;
  Object.defineProperty(window,"Worker",{value:W,configurable:true,writable:true});}
}catch(e){}
/* APIs that throw in an opaque origin: stub so site JS degrades gracefully */
try{void navigator.serviceWorker;}catch(e){
 /* Access itself throws in a sandboxed opaque origin; install a stub on
    the prototype so site code checking serviceWorker does not abort. */
 try{var swStub={
  register:function(){return Promise.reject(new Error("serviceWorker unavailable in panel"));},
  getRegistration:function(){return Promise.resolve(undefined);},
  getRegistrations:function(){return Promise.resolve([]);},
  addEventListener:function(){},removeEventListener:function(){},
  ready:new Promise(function(){}),controller:null};
  Object.defineProperty(Navigator.prototype,"serviceWorker",{configurable:true,get:function(){return swStub;}});
 }catch(e2){}}
try{void window.indexedDB;}catch(e){
 try{Object.defineProperty(window,"indexedDB",{configurable:true,value:{
  open:function(){var r={};setTimeout(function(){if(r.onerror)r.onerror(new Event("error"));},0);return r;},
  deleteDatabase:function(){var r={};setTimeout(function(){if(r.onsuccess)r.onsuccess(new Event("success"));},0);return r;},
  databases:function(){return Promise.resolve([]);}}});}catch(e2){}}
try{void window.caches;}catch(e){
 try{Object.defineProperty(window,"caches",{configurable:true,value:{
  open:function(){return Promise.reject(new Error("caches unavailable"));},
  match:function(){return Promise.resolve(undefined);},
  has:function(){return Promise.resolve(false);},
  delete:function(){return Promise.resolve(false);},
  keys:function(){return Promise.resolve([]);}}});}catch(e2){}}
/* per-entry web storage, synced online */
function makeStorage(initial,sync){var data={};Object.keys(initial||{}).forEach(function(k){data[k]=String(initial[k]);});
 var timer=null;function changed(){if(!sync)return;clearTimeout(timer);
  timer=setTimeout(function(){try{(of||fetch)("/api/login-saver/storage/"+C.id+"?sig="+encodeURIComponent(C.sig),{method:"POST",credentials:"omit",
   headers:{"content-type":"application/json"},body:JSON.stringify({origin:C.origin,data:data}),keepalive:true}).catch(function(){});}catch(e){}},400);}
 var store={getItem:function(k){k=String(k);return Object.prototype.hasOwnProperty.call(data,k)?data[k]:null;},
  setItem:function(k,v){data[String(k)]=String(v);changed();},
  removeItem:function(k){delete data[String(k)];changed();},
  clear:function(){data={};changed();},
  key:function(i){return Object.keys(data)[i]||null;}};
 Object.defineProperty(store,"length",{configurable:true,enumerable:false,get:function(){return Object.keys(data).length;}});
 return new Proxy(store,{get:function(t,k){if(k in t)return t[k];return data[k];},
  set:function(t,k,v){if(k in t){t[k]=v;return true;}data[String(k)]=String(v);changed();return true;},
  deleteProperty:function(t,k){delete data[k];changed();return true;},
  has:function(t,k){return k in t||k in data;},
  ownKeys:function(){return Object.keys(data).concat(Object.keys(store).filter(function(k){return !(k in data);}));},
  getOwnPropertyDescriptor:function(t,k){if(k in data)return{enumerable:true,configurable:true,value:data[k]};return Object.getOwnPropertyDescriptor(t,k);}});}
try{Object.defineProperty(window,"localStorage",{value:makeStorage(C.storage,true),configurable:true});}catch(e){}
try{Object.defineProperty(window,"sessionStorage",{value:makeStorage({},false),configurable:true});}catch(e){}
/* per-entry document.cookie backed by the server jar */
var cookieCache=C.cookies||"";
/* Apply non-HttpOnly Set-Cookie pairs the proxy forwards in
   x-ls-cookies, so document.cookie (and x-csrftoken built from it)
   matches the jar cookie actually sent upstream. */
window.__lsApplyCookies=function(pairs){try{
 var parts=cookieCache?cookieCache.split("; "):[];
 (pairs||[]).forEach(function(pair){var eq=String(pair).indexOf("=");
  if(eq<=0)return;var nm=String(pair).slice(0,eq).trim();
  var val=String(pair).slice(eq+1).trim();
  parts=parts.filter(function(p){return p.split("=")[0]!==nm;});
  if(val)parts.push(nm+"="+val);});
 cookieCache=parts.join("; ");
}catch(e){}};
try{Object.defineProperty(document,"cookie",{configurable:true,
 get:function(){return cookieCache;},
 set:function(v){try{var pair=String(v).split(";")[0];var eq=pair.indexOf("=");
   if(eq>0){var nm=pair.slice(0,eq).trim();var parts=cookieCache?cookieCache.split("; "):[];
    parts=parts.filter(function(p){return p.split("=")[0]!==nm;});parts.push(pair.trim());
    cookieCache=parts.join("; ");}
   var cur=C.origin+location.pathname;
   var rec={done:false,promise:null};
   rec.promise=(of||fetch)("/api/login-saver/cookie/"+C.id+"?sig="+encodeURIComponent(C.sig),{method:"POST",credentials:"omit",
    headers:{"content-type":"application/json"},
    body:JSON.stringify({url:cur,cookie:String(v)}),
    keepalive:true}).then(function(){rec.done=true;},function(){rec.done=true;});
   window.__lsCookieSyncs.push(rec);
   if(window.__lsCookieSyncs.length>50)window.__lsCookieSyncs=window.__lsCookieSyncs.slice(-50);
  }catch(e){}}});}catch(e){}
/* Back from a connect flow (e.g. Instagram Approve -> callback here):
   one-tap return to the page he started from (Settings > Connects). */
try{if(C.returnBanner){var showBanner=function(){try{
 if(document.getElementById("__ls_return"))return;
 var bar=document.createElement("div");bar.id="__ls_return";
 bar.style.cssText="position:fixed;left:12px;right:12px;bottom:12px;z-index:2147483647;background:#0b0b0b;color:#fff;border:1px solid #00ff88;border-radius:14px;padding:12px 14px;font-family:system-ui,sans-serif;font-size:15px;display:flex;gap:10px;align-items:center;box-shadow:0 8px 30px rgba(0,0,0,.5)";
 var txt=document.createElement("span");txt.textContent="Connect ho gaya? Wapas ja kar check karo:";
 txt.style.cssText="flex:1";
 var a=document.createElement("a");a.href=C.returnBanner;a.textContent="← Wapas jao";
 a.style.cssText="background:#00ff88;color:#000;font-weight:800;padding:10px 16px;border-radius:10px;text-decoration:none;white-space:nowrap";
 var x=document.createElement("button");x.textContent="✕";
 x.style.cssText="background:transparent;border:0;color:#fff;font-size:16px;cursor:pointer";
 x.onclick=function(){bar.remove();};
 bar.appendChild(txt);bar.appendChild(a);bar.appendChild(x);
 document.body.appendChild(bar);}catch(e){}};
 if(document.body)showBanner();else document.addEventListener("DOMContentLoaded",showBanner);
 setTimeout(showBanner,1500);}}catch(e){}
}catch(e){}})();`;
  }

  /* ---------------- proxy ---------------- */
  function upstreamHeaders(req, target, entry) {
    const headers = { ...req.headers };
    delete headers.host;
    delete headers.connection;
    // Strip ONLY the panel's own credential. The site's own Authorization
    // (e.g. Content Rewards' API Bearer token set by its JS) must be
    // forwarded: deleting it unconditionally made authenticated data
    // APIs return 401 and the Submissions cards sat on skeleton loading
    // forever (user screenshot 2026-12-13/14, Clips 47). The sandboxed
    // iframe cannot read the panel token, so a Bearer that does not
    // verify as a panel token is the site's own.
    if (headers.authorization) {
      const m = /^Bearer\s+(.+)$/i.exec(String(headers.authorization));
      if (m && verifyPanelToken(m[1].trim(), sessionSecret)) delete headers.authorization;
    }
    delete headers.cookie; // replaced with this entry's jar only
    // Never leak the panel platform's forwarding headers upstream: sites
    // with bot/rate defenses (Instagram) see a datacenter IP plus a
    // forwarded-for chain that changes per user — a strong bot signal
    // that helps trigger 429s on the shared egress IP.
    for (const k of Object.keys(headers)) {
      if (k.startsWith("x-forwarded-") || k.startsWith("cf-") ||
          k.startsWith("x-railway-") || k.startsWith("x-vercel-") ||
          k === "x-real-ip" || k === "forwarded" || k === "via" ||
          k === "true-client-ip") delete headers[k];
    }
    headers["accept-encoding"] = "gzip, deflate, br"; // decoded below for rewriting
    if (!headers["accept-language"]) headers["accept-language"] = "en-US,en;q=0.9";
    // Align client hints with the real UA when the browser didn't send
    // them (some in-app WebViews omit sec-ch-ua); a UA/hints mismatch is
    // another bot signal. Only synthesised from the UA itself.
    const ua = String(headers["user-agent"] || "");
    const chromeVer = ua.match(/Chrome\/(\d+)/);
    if (chromeVer && !headers["sec-ch-ua"]) {
      headers["sec-ch-ua"] = `"Chromium";v="${chromeVer[1]}", "Google Chrome";v="${chromeVer[1]}", "Not-A.Brand";v="99"`;
      headers["sec-ch-ua-mobile"] = /Mobile|Android/.test(ua) ? "?1" : "?0";
      headers["sec-ch-ua-platform"] = /Android/.test(ua) ? '"Android"'
        : /Windows/.test(ua) ? '"Windows"'
        : /Macintosh/.test(ua) ? '"macOS"' : '"Linux"';
    }
    // Document navigations from the sandboxed iframe sometimes arrive
    // without the sec-fetch-* set a normal Chrome navigation sends.
    if (String(headers.accept || "").includes("text/html")) {
      if (!headers["sec-fetch-dest"]) headers["sec-fetch-dest"] = "document";
      if (!headers["sec-fetch-mode"]) headers["sec-fetch-mode"] = "navigate";
      if (!headers["sec-fetch-user"]) headers["sec-fetch-user"] = "?1";
      if (!headers["upgrade-insecure-requests"]) headers["upgrade-insecure-requests"] = "1";
    }
    delete headers["transfer-encoding"];
    headers.host = target.host;
    const jar = jarCookieHeader(entry.cookies, target);
    if (jar) headers.cookie = jar;
    // Origin must be the PAGE's origin (what a real browser sends),
    // not the API target's: cross-origin data APIs (e.g. Whop app
    // hosts behind Content Rewards) can reject/ignore requests whose
    // Origin claims to be themselves. The mapped referer below gives
    // the page origin; same-origin calls keep target.origin.
    let pageOrigin = target.origin;
    // Opaque-origin iframe sends Sec-Fetch-Site: cross-site, which some
    // sites (contentrewards.com /login/state) reject with 403. From the
    // target's perspective this is its own same-origin traffic.
    if (headers["sec-fetch-site"]) headers["sec-fetch-site"] = "same-origin";
    if (headers.referer) {
      // Map a proxied referer back to the real target URL.
      try {
        const r = new URL(headers.referer);
        const m = r.pathname.match(PROXY_RE);
        if (m) {
          const o = b64ToOrigin(m[3]);
          if (o) { headers.referer = o + (m[4] || "/") + r.search; pageOrigin = o; }
        } else if (r.host === req.headers.host) {
          // Clean-URL shim: referer is panel origin + target path.
          headers.referer = target.origin + r.pathname + r.search;
        }
      } catch { delete headers.referer; }
    }
    if (headers.origin) headers.origin = pageOrigin;
    return headers;
  }


  // Instagram (and friends) rate-limit the panel server's shared egress IP
  // with HTTP 429, often with an empty body — forwarding that as-is makes
  // Chrome show its raw "This page isn't working / HTTP ERROR 429" page
  // inside the panel and the connect/Approve flow dies. Never forward a
  // document 429/502/503/504: render a friendly in-panel Hinglish retry
  // page instead. Reloading it re-hits the same signed proxy URL, so the
  // entry session + connect-flow state are preserved and Approve can
  // still complete. Auto-retry respects Retry-After, max 2 times, then
  // only the manual button (hammering makes the limit longer).
  function retryAfterSeconds(headers) {
    const raw = String(headers["retry-after"] || "").trim();
    let secs = parseInt(raw, 10);
    if (!Number.isFinite(secs) && raw) {
      const t = Date.parse(raw);
      if (Number.isFinite(t)) secs = Math.round((t - Date.now()) / 1000);
    }
    if (!Number.isFinite(secs) || secs <= 0) secs = 30;
    return Math.min(300, Math.max(10, secs));
  }
  /* ---- Instagram traffic diet + shared cooldown ----
     Every entry/user shares the panel server's single egress IP, and one
     Instagram page load fans out into dozens of upstream requests
     (document, JS chunks, GraphQL, logging/telemetry beacons, images).
     That burst — plus the user clicking "Dobara try karo" — keeps
     Instagram's 429 alive indefinitely. So for Instagram hosts only:
       * telemetry/logging beacons are dropped locally (204, no upstream);
       * upstream requests go through a global gate (concurrency cap +
         start spacing, document/authorize first);
       * identical in-flight asset GETs are deduped into one upstream hit;
       * on a 429 a shared server-side cooldown starts: during it,
         documents get the wait page and XHRs a local 429 WITHOUT hitting
         Instagram at all, so clicking cannot extend the limit. After it
         expires exactly one document probe goes through. */
  const IG_EXTRA_HOSTS = new Set(String(process.env.LOGIN_SAVER_IG_HOSTS || "")
    .split(",").map((h) => h.trim().toLowerCase()).filter(Boolean));
  function isIgHost(host) {
    host = String(host || "").toLowerCase();
    return host === "instagram.com" || host.endsWith(".instagram.com") ||
      host === "cdninstagram.com" || host.endsWith(".cdninstagram.com") ||
      IG_EXTRA_HOSTS.has(host);
  }
  function isIgCdn(host) {
    host = String(host || "").toLowerCase();
    return host === "cdninstagram.com" || host.endsWith(".cdninstagram.com");
  }
  function isIgTelemetry(target) {
    const host = target.hostname.toLowerCase();
    if (host === "facebook.com" || host.endsWith(".facebook.com")) {
      return /^\/tr(\/|$)/.test(target.pathname); // Meta pixel
    }
    if (!isIgHost(host) || isIgCdn(host)) return false;
    return /^\/(ajax\/bz|logging|logging_client_events|beacon|pixel)(\/|$)/.test(target.pathname) ||
      /\/logging(_client_events)?(\/|$)/.test(target.pathname);
  }
  // Auth-critical Instagram requests: the login submit itself (modern IG
  // web login is a Bloks async action, older flows POST
  // /api/v1/web/accounts/login/ajax/), checkpoint/challenge code entry,
  // and the login/challenge/authorize documents. These are explicit user
  // actions — answering them locally during cooldown with a fake 429
  // JSON made Instagram's own JS show "Can't find account / Try again"
  // even with correct credentials, because the login never reached
  // Instagram at all (user report 2026-12-13). They must always be
  // forwarded (silently spaced, see proxyRequest), never faked.
  function isIgAuthRequest(target, method, bodyBuffer, referer) {
    if (!isIgHost(target.hostname) || isIgCdn(target.hostname)) return false;
    const p = target.pathname;
    if (method === "GET") {
      return /^\/(accounts\/(login|onetap|emailsignup|signup|password|confirm)|challenge|oauth\/authorize)(\/|$)/.test(p);
    }
    if (/^\/(accounts|api\/v1\/web\/accounts|api\/v1\/challenge|api\/v1\/accounts|challenge|auth)(\/|$)/.test(p)) return true;
    if (/^\/async\/wbloks\//.test(p)) {
      const appid = target.searchParams.get("appid") || "";
      if (/caa|login|challenge|auth|reg|signup|confirm|captcha|checkpoint|two.?factor|sms|email/i.test(appid)) return true;
      // Bloks action appid sometimes rides in the POST body instead.
      if (bodyBuffer && bodyBuffer.length <= 262144) {
        const s = bodyBuffer.toString("utf8", 0, Math.min(bodyBuffer.length, 65536));
        if (/bloks\.caa|caa_login|caa_reg|login_params|challenge|confirm|captcha|checkpoint/i.test(s)) return true;
      }
    }
    // Confirmation/challenge steps load their options (code-send choices,
    // captcha config) via GraphQL/route XHRs from the auth page itself.
    // Answering those locally during cooldown with a fake 429 leaves
    // Instagram's "Help us confirm it's you" modal blank with Next
    // disabled (user screenshot 2026-12-13). An XHR whose referer is an
    // auth page (login/signup/challenge/authorize) is part of the
    // explicit user flow: always forward it (silently spaced), never fake.
    if (referer) {
      try {
        const rp = new URL(referer).pathname;
        if (/^\/(accounts|challenge|oauth)(\/|$)/.test(rp) ||
            /^\/api\/login-saver\/p\/\d+\/[^/]+\/(accounts|challenge|oauth)(\/|$)/.test(rp)) {
          return true;
        }
      } catch { /* unparseable referer: not auth context */ }
    }
    return false;
  }
  const igGate = { active: 0, queue: [], lastStart: 0,
    cooldownUntil: 0, consec429: 0, last429At: 0, lastProbeAt: 0, probe: false };
  const IG_MAX_CONCURRENT = 6;
  function igPump() {
    while (igGate.active < IG_MAX_CONCURRENT && igGate.queue.length) {
      const item = igGate.queue.shift();
      if (item.done) continue;
      item.done = true;
      const wait = Math.max(0, igGate.lastStart + item.spacing - Date.now());
      igGate.active++;
      igGate.lastStart = Date.now() + wait;
      let released = false;
      const release = () => {
        if (released) return; released = true;
        igGate.active = Math.max(0, igGate.active - 1);
        igPump();
      };
      // Never let a long stream hold a slot forever.
      setTimeout(release, 30000).unref?.();
      if (wait > 0) setTimeout(() => item.resolve(release), wait);
      else item.resolve(release);
    }
  }
  function igAcquire(priority, spacing) {
    return new Promise((resolve) => {
      const item = { priority, spacing, resolve, done: false };
      const at = igGate.queue.findIndex((q) => q.priority < priority);
      if (at === -1) igGate.queue.push(item); else igGate.queue.splice(at, 0, item);
      // Queue is a diet, not a wall: after 25s go anyway rather than
      // breaking the page.
      setTimeout(() => {
        if (!item.done) { item.done = true; resolve(() => {}); }
      }, 25000).unref?.();
      igPump();
    });
  }
  function igRecord429(headers) {
    const now = Date.now();
    // A burst of in-flight 429s is one event, not many: don't let it
    // escalate/extend the cooldown repeatedly.
    if (now - igGate.last429At < 5000 && igGate.cooldownUntil > now) {
      return Math.ceil((igGate.cooldownUntil - now) / 1000);
    }
    // Old 429s must not punish forever: after 15 quiet minutes the
    // escalation ladder resets.
    if (now - igGate.last429At > 15 * 60 * 1000) igGate.consec429 = 0;
    igGate.last429At = now;
    igGate.consec429++;
    const raw = String((headers || {})["retry-after"] || "").trim();
    let secs = parseInt(raw, 10);
    if (!Number.isFinite(secs) && raw) {
      const t = Date.parse(raw);
      if (Number.isFinite(t)) secs = Math.round((t - now) / 1000);
    }
    if (!Number.isFinite(secs) || secs <= 0) {
      secs = [60, 120, 300, 600][Math.min(igGate.consec429 - 1, 3)];
    }
    secs = Math.min(300, Math.max(Number(process.env.LOGIN_SAVER_IG_COOLDOWN_MIN_S || 30), secs));
    igGate.cooldownUntil = Math.max(igGate.cooldownUntil, now + secs * 1000);
    return Math.ceil((igGate.cooldownUntil - now) / 1000);
  }
  function explicitProbeMs() {
    return Math.max(1000, Number(process.env.LOGIN_SAVER_IG_EXPLICIT_PROBE_MS || 8000));
  }
  function igCooldownRemaining() {
    return Math.max(0, Math.ceil((igGate.cooldownUntil - Date.now()) / 1000));
  }
  const inFlightAssets = new Map(); // url -> Promise, dedupe identical GETs

  // Short no-timer message (user demand 2026-12-13: "time aana hi nahi
  // chahiye, time ko bilkul khatam kar do, bas link open ho jana
  // chahiye"). No countdown, no auto-retry, no visible timing — just a
  // brief Hinglish note, one "Dobara try karo" button (explicit click
  // goes straight to the authorize document) and, for Instagram, the
  // honest Chrome/APK fallback. Anti-hammering stays server-side and
  // silent (see explicit probe spacing in proxyRequest).
  function rateLimitPage(status, secs, opts = {}) {
    return `<!doctype html><html lang="ur"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Instagram abhi nahi khula</title></head>
<body style="font-family:system-ui,sans-serif;background:#050505;color:#f5f5f5;margin:0;padding:32px 20px;text-align:center">
<div style="max-width:420px;margin:8vh auto">
<h2 style="font-size:24px;margin:0 0 12px">Instagram abhi nahi khula</h2>
<p style="color:#ccc;line-height:1.6">${opts.ig
      ? "Instagram ne panel ke server ko abhi rok diya hai, is liye authorize wala page nahi khula. Tumhara login aur connect wala kaam save hai, kuch kharab nahi hua."
      : `Website ne abhi rok lagayi hai (error ${status}). Tumhara login save hai, kuch kharab nahi hua.`}</p>
<button id="retry" style="background:#00ff88;color:#000;font-weight:800;font-size:17px;border:0;border-radius:12px;padding:14px 28px;cursor:pointer;margin-top:8px">Dobara try karo</button>
${opts.ig ? `<p style="color:#bbb;line-height:1.6;font-size:15px;margin-top:18px">Panel mein hi <b>Dobara try karo</b> dabao — authorize yahi khulega. Agar Instagram server ko roke rakhe to kuch der baad panel mein hi phir try karo.</p>
<p style="color:#666;line-height:1.5;font-size:12.5px;margin-top:14px">Aakhri hal: Chrome mein wahi Content Rewards account se connect karne par bhi panel mein connected dikh jata hai.</p>` : ""}
</div>
<script>
document.getElementById("retry").onclick=function(){var u=new URL(location.href);u.searchParams.set("__ls_explicit","1");location.href=u.toString();};
</script></body></html>`;
  }

  function rawRetryAfterSeconds(headers) {
    const raw = String((headers || {})["retry-after"] || "").trim();
    if (!raw) return null;
    let secs = parseInt(raw, 10);
    if (!Number.isFinite(secs)) {
      const t = Date.parse(raw);
      if (Number.isFinite(t)) secs = Math.round((t - Date.now()) / 1000);
    }
    return Number.isFinite(secs) && secs >= 0 ? secs : null;
  }

  // CORS for locally-answered proxy responses: the sandboxed iframe has
  // an opaque origin ("null"); without ACAO echo, Instagram's GraphQL /
  // route-definition XHRs die with CORS errors and clicks go dead.
  function corsHeaders(req, sig) {
    if (req.headers.origin) {
      return { "access-control-allow-origin": req.headers.origin,
        "access-control-allow-credentials": "true",
        "access-control-allow-headers": "*",
        "access-control-allow-methods": "*",
        "access-control-expose-headers": "*", vary: "Origin" };
    }
    return sig ? { "access-control-allow-origin": "*",
      "access-control-expose-headers": "*" } : {};
  }

  async function proxyRequest(req, res, entry, target, sig, returnBanner, opts = {}) {
    // Buffer write bodies BEFORE any gate/cooldown delay: while awaiting
    // the IG gate the client body finishes arriving, req.complete flips
    // true, and the inner proxy then ended the upstream request with a
    // content-length header but no body -- Instagram hung up (502, no
    // CORS), GraphQL/route XHRs died, Comet rendered its error route
    // and Log in / Sign up clicks did nothing.
    if (!opts.bodyBuffer && req.method !== "GET" && req.method !== "HEAD") {
      const chunks = []; let size = 0;
      for await (const c of req) { size += c.length; if (size <= 16 * 1024 * 1024) chunks.push(c); }
      opts = { ...opts, bodyBuffer: Buffer.concat(chunks) };
    }
    const ig = isIgHost(target.hostname);
    const isDocument = req.method === "GET" &&
      (req.headers["sec-fetch-dest"] === "document" ||
       String(req.headers.accept || "").includes("text/html"));
    // Telemetry/logging beacons: answer locally, never burn rate budget.
    if (isIgTelemetry(target)) {
      req.resume();
      res.writeHead(204, { "cache-control": "no-store", ...corsHeaders(req, sig) }); res.end();
      return;
    }
    const cacheablePath = /\.(?:js|mjs|css|woff2?|ttf|otf|png|jpe?g|webp|avif|gif|ico)$/i.test(target.pathname)
      || /\/rsrc\.php\//.test(target.pathname);
    const cacheHit = req.method === "GET" && cacheablePath &&
      (() => { const h = staticCache.get(target.href); return h && h.exp > Date.now(); })();
    if (ig && !cacheHit && !isIgCdn(target.hostname)) {
      const remaining = igCooldownRemaining();
      // Explicit user attempt (just picked a saved account, or pressed
      // "Dobara try karo") goes STRAIGHT to the authorize document —
      // no timing/countdown page in between (user demand). The only
      // guard is silent server-side anti-hammering: explicit document
      // probes are spaced a few seconds apart so rapid clicking cannot
      // keep Instagram's limit alive; that spacing is never shown as a
      // timer.
      const nowMs = Date.now();
      // Login submit / challenge / login+authorize documents are
      // explicit user actions too: forward them even in cooldown
      // (silently spaced like explicit probes; if the spacing has not
      // elapsed yet, hold the request briefly server-side instead of
      // answering with a fake local 429 that Instagram's JS renders
      // as "Can't find account / Try again").
      const authReq = isIgAuthRequest(target, req.method, opts.bodyBuffer, req.headers.referer);
      if (authReq && remaining > 0) {
        const waitMs = igGate.lastProbeAt + explicitProbeMs() - nowMs;
        if (waitMs > 0) await new Promise((r) => setTimeout(r, Math.min(waitMs, 10000)));
        igGate.lastProbeAt = Date.now();
        opts = { ...opts, explicit: true, authReq: true };
      } else if (authReq) {
        opts = { ...opts, authReq: true };
      }
      const explicitProbe = authReq && remaining > 0 ||
        (opts.explicit && isDocument && remaining > 0 &&
         nowMs - igGate.lastProbeAt >= explicitProbeMs());
      if (explicitProbe && !authReq) igGate.lastProbeAt = nowMs;
      if (remaining > 0 && !explicitProbe) {
        // Cooldown: do NOT hit Instagram. Clicking/reloading here can
        // never extend Instagram's limit.
        req.resume();
        if (isDocument) {
          const page = rateLimitPage(429, 0, { ig: true });
          res.writeHead(200, {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
            "retry-after": String(remaining),
            "content-length": Buffer.byteLength(page),
          });
          res.end(page);
        } else {
          res.writeHead(429, {
            "content-type": "application/json",
            "cache-control": "no-store",
            "retry-after": String(remaining),
            ...corsHeaders(req, sig),
          });
          res.end(JSON.stringify({ error: "rate_limited_cooldown", retry_after: remaining }));
        }
        return;
      }
      if (isDocument && igGate.probe && !authReq) {
        // One probe at a time after a cooldown; others wait locally.
        // Auth documents (login/challenge) are exempt: blocking the
        // checkpoint page after a login submit strands the user.
        req.resume();
        const page = rateLimitPage(429, 0, { ig: true });
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "retry-after": "5",
          "content-length": Buffer.byteLength(page),
        });
        res.end(page);
        return;
      }
    }
    // Dedupe identical in-flight asset GETs (preload + script tag +
    // retry often ask for the same chunk at once).
    let dedupeDone = null;
    if (req.method === "GET" && cacheablePath && !cacheHit) {
      const existing = inFlightAssets.get(target.href);
      if (existing) {
        await Promise.race([existing,
          new Promise((r) => setTimeout(r, 10000))]);
        const hit = staticCache.get(target.href);
        if (hit && hit.exp > Date.now()) {
          return proxyRequestInner(req, res, entry, target, sig, returnBanner, opts);
        }
      }
      let resolveDedupe;
      const p = new Promise((r) => { resolveDedupe = r; });
      inFlightAssets.set(target.href, p);
      dedupeDone = () => {
        if (inFlightAssets.get(target.href) === p) inFlightAssets.delete(target.href);
        resolveDedupe();
      };
    }
    let release = null;
    let myProbe = false;
    try {
      if (ig && !cacheHit) {
        const priority = (isDocument || opts.authReq) ? 10
          : /graphql|api/.test(target.pathname) ? 5 : 1;
        const spacing = (isDocument || opts.authReq) ? 0
          : (isIgCdn(target.hostname) || cacheablePath) ? 5 : 30;
        if (isDocument && igGate.consec429 > 0 &&
            (igCooldownRemaining() === 0 || opts.explicit)) {
          igGate.probe = true; myProbe = true;
        }
        // Record every explicit document attempt so the silent spacing
        // above also covers the first attempt that discovers the 429
        // (otherwise an immediate reload would probe again at once).
        if (opts.explicit && isDocument) igGate.lastProbeAt = Date.now();
        release = await igAcquire(priority, spacing);
      }
      await proxyRequestInner(req, res, entry, target, sig, returnBanner, opts);
    } finally {
      if (release) release();
      if (myProbe) igGate.probe = false;
      if (dedupeDone) dedupeDone();
    }
  }

  function proxyRequestInner(req, res, entry, target, sig, returnBanner, opts = {}) {
    // Static asset cache hit: public JS/CSS/fonts/images only (see store
    // conditions below). Served with this request's CORS headers.
    // Prefetch/prerender fan-out only burns the shared egress IP's rate
    // budget (Instagram 429s); the real navigation will fetch it anyway.
    if (/prefetch|prerender/i.test(String(req.headers.purpose || req.headers["sec-purpose"] || ""))) {
      res.writeHead(204, { "cache-control": "no-store", ...corsHeaders(req, sig) }); res.end();
      return Promise.resolve();
    }
    const cacheablePath = /\.(?:js|mjs|css|woff2?|ttf|otf|png|jpe?g|webp|avif|gif|ico)$/i.test(target.pathname)
      || /\/rsrc\.php\//.test(target.pathname);
    if (req.method === "GET" && cacheablePath) {
      const hit = staticCache.get(target.href);
      if (hit && hit.exp > Date.now()) {
        const out = { ...hit.headers };
        if (sig && req.headers.origin) {
          out["access-control-allow-origin"] = req.headers.origin;
          out["access-control-allow-credentials"] = "true";
        } else if (sig) out["access-control-allow-origin"] = "*";
        res.writeHead(200, out);
        res.end(hit.body);
        return Promise.resolve();
      }
    }
    return new Promise((resolve) => {
      const lib = target.protocol === "https:" ? https : http;
      const upHeaders = upstreamHeaders(req, target, entry);
      if (opts.bodyBuffer) upHeaders["content-length"] = String(opts.bodyBuffer.length);
      const preq = lib.request({
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || (target.protocol === "https:" ? 443 : 80),
        path: target.pathname + target.search,
        method: req.method,
        headers: upHeaders,
        // A custom agent would bypass an env-configured egress proxy
        // (NODE_USE_ENV_PROXY); only reuse connections when direct.
        // Non-GET never reuses a pooled socket: Instagram closes idle
        // keep-alive connections aggressively, and a GraphQL/login POST
        // on a stale socket dies with "socket hang up" (502, no CORS
        // headers) -- Comet then renders its error route and every
        // click (Log in / Sign up) is dead. Fresh socket for writes.
        agent: (process.env.https_proxy || process.env.HTTPS_PROXY ||
                process.env.http_proxy || process.env.HTTP_PROXY)
          ? undefined
          : (req.method !== "GET" && req.method !== "HEAD")
            ? false
            : (target.protocol === "https:" ? httpsAgent : httpAgent),
        lookup: safeLookup,
        timeout: 60000,
      }, async (pres) => {
        try {
          // Persist this entry's session cookies BEFORE the browser follows
          // any redirect / next request, so the login is never lost.
          const setCookies = typeof pres.headers["set-cookie"] === "string"
            ? [pres.headers["set-cookie"]] : pres.headers["set-cookie"];
          if (setCookies && setCookies.length) {
            entry.cookies = jarApplySetCookie(entry.cookies, setCookies, target);
            await saveJar(entry).catch((e) => console.error("login-saver jar save failed", e.message));
          }
          const out = { ...pres.headers };
          // Hop-by-hop headers must not be copied: forwarding
          // transfer-encoding: chunked makes Node frame the body a second
          // time and the browser waits forever for the rest of the body
          // (fetch promises never resolve -> hydration stalls).
          delete out["transfer-encoding"];
          delete out.connection;
          delete out["keep-alive"];
          delete out["set-cookie"]; // jar is server-side only
          // But the page's document.cookie must stay fresh: Instagram
          // rotates csrftoken / sets ig_did etc. via XHR Set-Cookie,
          // and its JS reads document.cookie to build x-csrftoken.
          // With set-cookie stripped and no update path, the header
          // went stale vs the jar cookie actually sent upstream --
          // CSRF mismatch, login rejected as "try again". Hand the
          // non-HttpOnly pairs to the shim in a custom header (same
          // values a real browser would expose via document.cookie).
          if (setCookies && setCookies.length) {
            const pairs = [];
            for (const raw of setCookies) {
              if (/;\s*httponly/i.test(raw)) continue;
              const pair = String(raw).split(";")[0].trim();
              if (pair.includes("=") && pair.length <= 1024) pairs.push(pair);
            }
            if (pairs.length) {
              const encoded = encodeURIComponent(JSON.stringify(pairs.slice(0, 20)));
              if (encoded.length <= 8192) out["x-ls-cookies"] = encoded;
            }
          }
          delete out["x-frame-options"];
          delete out["content-security-policy"];
          delete out["content-security-policy-report-only"];
          delete out["cross-origin-opener-policy"];
          delete out["cross-origin-embedder-policy"];
          delete out["cross-origin-resource-policy"];
          delete out["permissions-policy"];
          delete out["document-policy"];
          delete out["origin-agent-cluster"];
          if (out.location) {
            try {
              const loc = new URL(out.location, target);
              out.location = proxyPrefix(entry.id, loc.origin, sig) + loc.pathname + loc.search + loc.hash;
            } catch { /* keep as-is */ }
          }
          // Sandboxed iframe has an opaque origin. With a sig in the URL no
          // cookies are needed, so CORS can be "*" (credentials omitted by
          // the shim); cookie-authenticated requests echo the origin.
          if (sig && req.headers.origin) {
            // Echo the (opaque, "null") origin: credentialed XHRs — e.g.
            // Instagram's GraphQL calls with withCredentials=true — are
            // blocked by browsers when ACAO is "*" (that made Instagram
            // show error pages inside the panel). Auth is the sig in the
            // URL, scoped to this one entry.
            out["access-control-allow-origin"] = req.headers.origin;
            out["access-control-allow-credentials"] = "true";
            out["access-control-expose-headers"] = "*";
            out.vary = "Origin";
          } else if (sig) {
            out["access-control-allow-origin"] = "*";
            out["access-control-expose-headers"] = "*";
          } else if (req.headers.origin) {
            out["access-control-allow-origin"] = req.headers.origin;
            out["access-control-allow-credentials"] = "true";
            out["access-control-expose-headers"] = "*";
            out.vary = "Origin";
          }
          const isDocument = req.method === "GET" &&
            (req.headers["sec-fetch-dest"] === "document" ||
             String(req.headers.accept || "").includes("text/html"));
          const igTarget = isIgHost(target.hostname);
          if (igTarget && pres.statusCode === 429 && (isDocument || opts.authReq)) igRecord429(pres.headers);
          if (igTarget && isDocument && pres.statusCode < 400) {
            igGate.consec429 = 0; igGate.cooldownUntil = 0;
          }
          // Login/challenge submit that Instagram itself 429s with a
          // short Retry-After: one silent retry of the same buffered
          // body (a 429 means it was not processed). Without this the
          // user just sees Instagram JS render "Try again" and has to
          // retype/re-click, which keeps the limit alive.
          if (igTarget && opts.authReq && req.method === "POST" &&
              pres.statusCode === 429 && !opts.retried429 && opts.bodyBuffer) {
            const ra = rawRetryAfterSeconds(pres.headers);
            const raMax = Math.max(0, Number(process.env.LOGIN_SAVER_IG_RETRY_MAX_S || 10));
            if (ra !== null && ra <= raMax) {
              pres.resume();
              await new Promise((r) => setTimeout(r, Math.max(250, ra * 1000)));
              return proxyRequestInner(req, res, entry, target, sig, returnBanner,
                { ...opts, retried429: true }).then(resolve, resolve);
            }
          }
          if (isDocument && [429, 502, 503, 504].includes(pres.statusCode)) {
            // One silent auto-retry for an Instagram authorize document
            // when Instagram itself says retry within a few seconds
            // (Retry-After <= 10s): the user just sees "khul raha hai"
            // loading, no timer page. Larger Retry-After is respected
            // and the short no-timer message shows instead.
            const ra = rawRetryAfterSeconds(pres.headers);
            const raMax = Math.max(0, Number(process.env.LOGIN_SAVER_IG_RETRY_MAX_S || 10));
            if (igTarget && pres.statusCode === 429 && req.method === "GET" &&
                !opts.retried429 && ra !== null && ra <= raMax) {
              pres.resume();
              await new Promise((r) => setTimeout(r, Math.max(250, ra * 1000)));
              return proxyRequestInner(req, res, entry, target, sig, returnBanner,
                { ...opts, retried429: true }).then(resolve, resolve);
            }
            pres.resume(); // drain + discard upstream error body
            const secs = retryAfterSeconds(pres.headers);
            const page = rateLimitPage(pres.statusCode, 0, { ig: igTarget });
            res.writeHead(200, {
              "content-type": "text/html; charset=utf-8",
              "cache-control": "no-store",
              "retry-after": String(secs),
              "content-length": Buffer.byteLength(page),
            });
            res.end(page);
            resolve();
            return;
          }
          const type = String(out["content-type"] || "");
          // Captcha provider documents (legacy proxied path; the shim now
          // loads them direct) must stream byte-faithful: injecting our
          // shim / rewriting URLs into the widget page breaks its
          // origin checks and postMessage token delivery.
          const captchaDoc = isCaptchaTarget(target);
          const isHtml = type.includes("text/html") && !captchaDoc;
          const isCss = type.includes("text/css") && !captchaDoc;
          const isSvg = type.includes("image/svg+xml") && !captchaDoc;
          // Only HTML/CSS/SVG need rewriting. Everything else (JS, JSON,
          // Next.js RSC flight text/x-component, media, fonts) streams
          // through byte-faithful. Buffering text until end-of-stream
          // broke streaming pages: the Submissions page skeleton arrived
          // but the streamed data chunk was held back forever.
          if (!isHtml && !isCss && !isSvg) {
            res.writeHead(pres.statusCode, out);
            // Tee cacheable public static assets into the in-memory cache.
            const cc = String(pres.headers["cache-control"] || "");
            const igStatic = isIgHost(target.hostname) &&
              (isIgCdn(target.hostname) || /\/rsrc\.php\//.test(target.pathname));
            const mayCache = req.method === "GET" && cacheablePath &&
              pres.statusCode === 200 &&
              !/no-store/i.test(cc) &&
              (igStatic || (!/no-cache/i.test(cc) &&
                (/immutable/i.test(cc) || (parseInt((cc.match(/max-age=(\d+)/) || [])[1] || "0", 10) >= 300))));
            if (mayCache) {
              const chunks = []; let size = 0;
              pres.on("data", (c) => { size += c.length; if (size <= 4 * 1024 * 1024) chunks.push(c); });
              pres.on("end", () => {
                if (size <= 4 * 1024 * 1024 && size > 0) {
                  const body = Buffer.concat(chunks);
                  const headers = { ...out };
                  delete headers["access-control-allow-origin"];
                  delete headers["access-control-allow-credentials"];
                  delete headers.vary;
                  const old = staticCache.get(target.href);
                  if (old) staticCacheBytes -= old.body.length;
                  while (staticCacheBytes + body.length > STATIC_CACHE_MAX && staticCache.size) {
                    const k = staticCache.keys().next().value;
                    staticCacheBytes -= staticCache.get(k).body.length;
                    staticCache.delete(k);
                  }
                  staticCache.set(target.href, { body, headers, exp: Date.now() + 3600 * 1000 });
                  staticCacheBytes += body.length;
                }
                resolve();
              });
            } else {
              pres.on("end", resolve);
            }
            // A truncated/aborted upstream body must FAIL FAST: piping
            // a short body under the original content-length leaves
            // the browser waiting forever for the rest -- scripts and
            // data fetches never settle and the page sits on skeleton
            // loading (user screenshot 2026-12-14, Campaigns). Destroy
            // the client response so the fetch/script errors at once
            // (the site can retry) instead of hanging.
            let sentBytes = 0;
            pres.on("data", (c) => { sentBytes += c.length; });
            const expectBytes = Number(pres.headers["content-length"] || 0);
            pres.on("end", () => {
              if (expectBytes > 0 && sentBytes < expectBytes && !res.writableEnded) {
                try { res.destroy(); } catch {}
              }
            });
            pres.pipe(res);
            pres.on("error", () => { try { res.destroy(); } catch {} resolve(); });
            pres.on("aborted", () => { try { res.destroy(); } catch {} resolve(); });
            return;
          }
          // Streaming rewrite: decode, rewrite complete segments as they
          // arrive (flush at last ">" / "}"), never wait for end-of-body.
          // React Suspense streams skeleton first and data later in the
          // same document — buffering showed loading placeholders forever.
          const enc = String(pres.headers["content-encoding"] || "").toLowerCase();
          delete out["content-encoding"];
          delete out["content-length"];
          delete out["etag"];
          if (/charset=/i.test(type)) {
            out["content-type"] = type.replace(/charset=[^;\s]+/i, "charset=utf-8");
          }
          res.writeHead(pres.statusCode, out);
          let src = pres;
          try {
            if (enc.includes("gzip")) src = pres.pipe(zlib.createGunzip());
            else if (enc.includes("br")) src = pres.pipe(zlib.createBrotliDecompress());
            else if (enc.includes("deflate")) src = pres.pipe(zlib.createInflate());
          } catch { src = pres; }
          const charset = (type.match(/charset=([^;\s]+)/i) || [])[1] || "utf-8";
          let decoder;
          try { decoder = new TextDecoder(charset); } catch { decoder = new TextDecoder("utf-8"); }
          const rewriteSeg = (seg) => {
            if (isHtml) return rewriteHtml(seg, target, entry.id, entry, sig);
            if (isCss) return rewriteCss(seg, target, entry.id, sig);
            return seg.replace(/\b(href|xlink:href|src)\s*=\s*("([^"]*)"|'([^']*)')/gi,
              (m, attr, q, dq, sq) => `${attr}=${q[0]}${rewriteUrlValue(dq !== undefined ? dq : sq, target, entry.id, sig)}${q[0]}`);
          };
          let pending = "";
          let shimDone = false;
          const flush = (final) => {
            if (!pending) return;
            let cut = pending.length;
            if (!final) {
              cut = Math.max(pending.lastIndexOf(">"), pending.lastIndexOf("}")) + 1;
              // Hold back an unclosed <script>/<style> block: rewriting a
              // partial script segment mangles JS/flight strings that
              // contain markup (thumbnails, hydration data).
              if (isHtml) {
                const lower = pending.toLowerCase();
                for (const tag of ["script", "style"]) {
                  const open = lower.lastIndexOf("<" + tag);
                  if (open >= 0 && lower.lastIndexOf("</" + tag) < open && open < cut) {
                    cut = open;
                  }
                }
              }
              if (cut <= 0) {
                if (pending.length < 262144) return;
                cut = pending.length;
              }
            }
            let seg = pending.slice(0, cut);
            pending = pending.slice(cut);
            // Inject shim once, as early as possible in <head>.
            if (isHtml && !shimDone) {
              // Detect the site's real Next.js chunk base from this
              // segment's asset URLs ("/_next/" vs "/c/_next/" etc.) so
              // Turbopack chunk registration keys match (see shim note).
              let chunkBase = "/_next/";
              const cm = seg.match(/(?:src|href)\s*=\s*["'](?:https?:\/\/[^"']*?)?(\/[^"']*?\/_next\/)/i);
              if (cm) chunkBase = cm[1];
              const shim = "<script>" + injectScript(entry.id, target, entry, sig, chunkBase, returnBanner) + "</script>";
              if (/<head(\s[^>]*)?>/i.test(seg)) {
                seg = seg.replace(/<head(\s[^>]*)?>/i, (m) => m + shim);
                shimDone = true;
              } else if (final || seg.length > 65536) {
                seg = shim + seg;
                shimDone = true;
              }
            }
            res.write(rewriteSeg(seg));
          };
          src.on("data", (c) => {
            pending += decoder.decode(c, { stream: true });
            flush(false);
          });
          src.on("end", () => {
            pending += decoder.decode();
            flush(true);
            res.end();
            resolve();
          });
          src.on("error", () => { try { flush(true); } catch {} res.end(); resolve(); });
          pres.on("error", () => { res.end(); resolve(); });
        } catch (e) {
          if (!res.headersSent) { res.writeHead(502, { "content-type": "text/plain", ...corsHeaders(req, sig) }); }
          res.end("Login Saver proxy error: " + e.message);
          resolve();
        }
      });
      preq.on("timeout", () => preq.destroy(new Error("Upstream timeout")));
      preq.on("error", (e) => {
        if (!res.headersSent) {
          const blocked = e.code === "ESSRF";
          res.writeHead(blocked ? 403 : 502, { "content-type": "text/html; charset=utf-8", ...corsHeaders(req, sig) });
          res.end(`<!doctype html><meta charset="utf-8"><body style="font-family:sans-serif;background:#050505;color:#f5f5f5;padding:24px">
            <h2>Ye website panel ke andar open nahi ho saki</h2>
            <p>${blocked ? "Security ki wajah se ye address block hai." : "Website se connection nahi ban saka (" + String(e.message).replace(/[<>&"]/g, "") + ")."}</p>
            <p>Upar wale <b>Chrome mein kholo</b> button se try karo.</p></body>`);
        } else res.end();
        resolve();
      });
      if (opts.bodyBuffer) preq.end(opts.bodyBuffer);
      else if (req.readableEnded || req.complete) preq.end();
      else req.pipe(preq);
    });
  }

  /* -------- saved-account picker for connect/OAuth redirects --------
     When a proxied page (e.g. Content Rewards Settings > Connects)
     navigates to a social connect domain, offer the user's saved
     entries for that domain by name. Picking one opens the authorize
     link inside that saved entry (its own session), and the callback
     back to the originating site switches back to the origin entry,
     so approval returns connected. No real account is touched until
     the user picks it. */
  const CONNECT_DOMAINS = ["instagram.com", "facebook.com", "tiktok.com",
    "youtube.com", "accounts.google.com", "x.com", "twitter.com",
    "discord.com", "twitch.tv", "spotify.com", "linkedin.com",
    "snapchat.com", "pinterest.com",
    ...String(process.env.LOGIN_SAVER_CONNECT_HOSTS || "")
      .split(",").map((h) => h.trim().toLowerCase()).filter(Boolean)];
  function connectDomain(host) {
    return CONNECT_DOMAINS.find((d) => host === d || host.endsWith("." + d)) || null;
  }
  function escHtml(v) {
    return String(v).replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  async function matchingSavedEntries(userId, currentId, domain) {
    const rows = await pg.query(
      `SELECT id, user_id, name, url, cookies, category, visibility, shared_user_ids
       FROM login_saver_entries WHERE id <> ${escInt(currentId)} ORDER BY id`);
    const accessible = [];
    for (const r of rows) {
      const e = { id: Number(r.id), user_id: Number(r.user_id), name: r.name, url: r.url,
        category: r.category || null, visibility: r.visibility || "private",
        shared_user_ids: safeJson(r.shared_user_ids, []), cookies: safeJson(r.cookies, []) };
      if (await canAccess(userId, e)) accessible.push(e);
    }
    const catForDomain = { "instagram.com": "instagram", "whop.com": "whop",
      "contentrewards.com": "content-rewards" }[domain];
    return accessible.filter((e) => {
      if (catForDomain && e.category === catForDomain) return true;
      try {
        const h = new URL(e.url).hostname;
        if (h === domain || h.endsWith("." + domain)) return true;
      } catch {}
      return (e.cookies || []).some((c) => {
        const d = String(c.domain || "").replace(/^\./, "");
        return d === domain || d.endsWith("." + domain) || domain.endsWith("." + d);
      });
    }).map((e) => ({ ...e, hasSession: (e.cookies || []).some((c) =>
      /^(sessionid|ds_user_id)$/.test(String(c.name || "")) && c.value) }));
  }
  function pickerPage({ entry, sig, target, domain, saved }) {
    // Fallback for connect paths the in-page shim cannot intercept
    // (site JS setting location.href, server 302 to the connect
    // domain): same popup look — dimmed backdrop, centered card,
    // small tappable saved-account cards — not a plain full page.
    const skip = proxyPrefix(entry.id, target.origin, sig) + target.pathname +
      (target.search ? target.search + "&" : "?") + "__ls_pick=skip" + target.hash;
    const isIg = domain === "instagram.com";
    const icon = `<svg width="25" height="25" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"><rect x="2.5" y="2.5" width="19" height="19" rx="5.5"/><circle cx="12" cy="12" r="4.2"/><circle cx="17.4" cy="6.6" r="1.15" fill="#fff" stroke="none"/></svg>`;
    const buttons = saved.map((e) => `
      <form method="POST" action="/api/login-saver/connect-pick">
        <input type="hidden" name="sig" value="${escHtml(sig || "")}">
        <input type="hidden" name="current" value="${entry.id}">
        <input type="hidden" name="chosen" value="${e.id}">
        <input type="hidden" name="target" value="${escHtml(target.href)}">
        <button type="submit" class="acct">
          <span class="ava">${icon}</span>
          <span class="meta"><span class="nm">${escHtml(e.name)}</span>
          <span class="hint" style="color:${e.hasSession ? "#4ade80" : "#fbbf24"}">${e.hasSession ? "Login save hai — authorize isi mein khulega" : "Is entry mein login save nahi lag raha — pehle entry khol kar login karo"}</span></span>
          <span class="chev">\u203a</span>
        </button>
      </form>`).join("");
    return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Saved account chuno</title>
<style>
*{box-sizing:border-box}body{font-family:system-ui,sans-serif;margin:0;min-height:100dvh;
background:radial-gradient(120% 90% at 50% 0%,#2a2a30 0%,#101012 55%,#050505 100%);
display:flex;align-items:center;justify-content:center;padding:16px}
.backdrop{position:fixed;inset:0;background:rgba(0,0,0,.58)}
@keyframes pop{from{opacity:0;transform:translateY(14px) scale(.97)}to{opacity:1;transform:none}}
.card{position:relative;width:100%;max-width:400px;max-height:88dvh;overflow:auto;background:#111113;
color:#fff;border:1px solid #2c2c30;border-radius:22px;padding:20px;
box-shadow:0 18px 50px rgba(0,0,0,.6);animation:pop .18s ease-out}
.close{position:absolute;top:10px;right:10px;width:38px;height:38px;border:0;border-radius:50%;
background:#26262a;color:#fff;font-size:17px;cursor:pointer}
.head{display:flex;gap:13px;align-items:center;padding-right:38px;margin-bottom:6px}
.logo{flex:none;width:52px;height:52px;border-radius:15px;display:flex;align-items:center;justify-content:center;
background:linear-gradient(45deg,#feda75,#fa7e1e,#d62976,#962fbf,#4f5bd5)}
h2{margin:0;font-size:19px;line-height:1.25}
.sub{font-size:13.5px;color:#a1a1aa;line-height:1.45;margin-top:3px}
.acct{display:flex;gap:13px;align-items:center;width:100%;min-height:70px;margin:9px 0;padding:13px 15px;
text-align:left;cursor:pointer;border:1px solid #333338;border-radius:16px;background:#1c1c1f;color:#fff;font-family:inherit}
.acct:active{transform:scale(.98);background:#26262a}
.ava{flex:none;width:46px;height:46px;border-radius:50%;display:flex;align-items:center;justify-content:center;
background:linear-gradient(45deg,#feda75,#fa7e1e,#d62976,#962fbf,#4f5bd5)}
.meta{flex:1;min-width:0}.nm{display:block;font-size:17px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.hint{display:block;font-size:13px;margin-top:3px;line-height:1.4}
.chev{flex:none;color:#71717a;font-size:20px}
.skip{text-align:center;margin-top:14px}.skip a{color:#7dd3fc;font-size:13.5px;text-decoration:none}
</style></head><body>
<div class="backdrop"></div>
<div class="card">
<button class="close" aria-label="Band karo" onclick="history.back()">\u2715</button>
<div class="head"><div class="logo">${icon.replace('width="25" height="25"', 'width="30" height="30"')}</div>
<div><h2>${isIg ? "Konsa Instagram connect karein?" : escHtml(domain) + " account connect karo"}</h2>
<div class="sub">Saved login par click karo — authorize usi saved login ke andar khulega, Approve wahi aa jayega.</div></div></div>
${buttons}
<p class="skip"><a href="${escHtml(skip)}">Saved account ke baghair continue karo</a></p>
</div>
<script>document.querySelectorAll("form").forEach(function(f){f.addEventListener("submit",function(){var b=f.querySelector("button");if(b){b.disabled=true;b.innerHTML='<span style="font-size:16px;font-weight:700">Authorize khul raha hai\u2026</span>';}});});</script>
</body></html>`;
  }

  /* ---------------- routes ---------------- */
  async function handle(req, res, url) {
    const pathname = url.pathname;
    if (!pathname.startsWith("/api/login-saver/")) return false;

    // CORS preflight from the sandboxed (opaque-origin) iframe carries no
    // credentials; answer headers only, no data.
    if (req.method === "OPTIONS" && req.headers["access-control-request-method"]) {
      res.writeHead(204, {
        "access-control-allow-origin": req.headers.origin || "*",
        "access-control-allow-credentials": "true",
        "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
        "access-control-allow-headers": req.headers["access-control-request-headers"] || "*",
        "access-control-max-age": "600",
      });
      res.end();
      return true;
    }

    try {
      // Signed entry URLs (see PROXY_RE note): the sandboxed iframe sends no
      // cookies, so proxy/storage/cookie requests authenticate by sig,
      // scoped to exactly one entry. Everything else needs panel auth.
      let sigAuth = null;
      const proxyPre = pathname.match(PROXY_RE);
      const scopedPre = pathname.match(/^\/api\/login-saver\/(?:cookie|storage|connect-entries)\/(\d+)$/);
      if (proxyPre && proxyPre[2]) {
        sigAuth = await sigEntry(proxyPre[2], Number(proxyPre[1]));
        if (!sigAuth) { sendJson(res, 401, { error: "Unauthorized" }); return true; }
        sigAuth.sig = proxyPre[2];
      } else if (scopedPre && url.searchParams.get("sig")) {
        sigAuth = await sigEntry(url.searchParams.get("sig"), Number(scopedPre[1]));
        if (!sigAuth) {
          sendJson(res, 401, { error: "Unauthorized" }, { "access-control-allow-origin": "*" });
          return true;
        }
        sigAuth.sig = url.searchParams.get("sig");
      }
      const userId = sigAuth ? sigAuth.userId : await authUser(req);
      // connect-pick verifies its entry sig in the route itself (picker
      // form posts from the opaque-origin iframe with no panel cookie).
      if (!userId && pathname !== "/api/login-saver/connect-pick") {
        sendJson(res, 401, { error: "Unauthorized" }); return true;
      }
      if (sigAuth && !proxyPre && !scopedPre) {
        sendJson(res, 403, { error: "Forbidden" }); return true;
      }
      await ensureTable();

      if (pathname === "/api/login-saver/session" && req.method === "POST") {
        const h = req.headers.authorization || "";
        const token = h.startsWith("Bearer ") ? h.slice(7) : "";
        if (!verifyPanelToken(token, sessionSecret)) { sendJson(res, 401, { error: "Unauthorized" }); return true; }
        const secure = (req.headers["x-forwarded-proto"] || "").includes("https");
        res.writeHead(200, {
          "content-type": "application/json",
          "set-cookie": `a4_ls_session=${token}; Path=/api/login-saver; HttpOnly; SameSite=Lax; Max-Age=${30 * 24 * 3600}${secure ? "; Secure" : ""}`,
        });
        res.end(JSON.stringify({ ok: true }));
        return true;
      }

      if (pathname === "/api/login-saver/me" && req.method === "GET") {
        const info = await getUserInfo(userId);
        let users = [];
        if (info.isAdmin) {
          try {
            const rows = await pg.query(`SELECT id, email, name, role FROM users ORDER BY id`);
            users = rows.map((r) => ({ id: Number(r.id), email: r.email || "", name: r.name || "", role: r.role || "user" }));
          } catch {}
        }
        sendJson(res, 200, { userId, isAdmin: info.isAdmin, name: info.name, email: info.email, users });
        return true;
      }

      if (pathname === "/api/login-saver/entries" && req.method === "GET") {
        const info = await getUserInfo(userId);
        const filterUser = Number(url.searchParams.get("userId")) || null;
        const rows = await pg.query(
          `SELECT id, user_id, name, url, cookies, category, visibility, shared_user_ids
           FROM login_saver_entries ORDER BY id`);
        const owners = new Map();
        const entries = [];
        for (const r of rows) {
          const e = { id: Number(r.id), user_id: Number(r.user_id), name: r.name, url: r.url,
            category: r.category || null, visibility: r.visibility || "private",
            shared_user_ids: safeJson(r.shared_user_ids, []), cookies: safeJson(r.cookies, []) };
          if (!(await canAccess(userId, e))) continue;
          if (info.isAdmin && filterUser && e.user_id !== filterUser) continue;
          if (!owners.has(e.user_id)) owners.set(e.user_id, await getUserInfo(e.user_id));
          entries.push(entryView(e, userId, owners.get(e.user_id)));
        }
        sendJson(res, 200, { entries, isAdmin: info.isAdmin });
        return true;
      }

      if (pathname === "/api/login-saver/entries" && req.method === "POST") {
        const body = await readJson(req);
        const name = String(body.name || "").trim().slice(0, 120);
        const target = validTargetUrl(String(body.url || "").trim());
        if (!name) { sendJson(res, 400, { error: "Naam likho" }); return true; }
        if (!target) { sendJson(res, 400, { error: "Sahi URL paste karo" }); return true; }
        const count = await pg.query(
          `SELECT count(*) AS n FROM login_saver_entries WHERE user_id = ${escInt(userId)}`);
        if (Number(count[0].n) >= 100) { sendJson(res, 400, { error: "Bohat zyada entries hain" }); return true; }
        const category = cleanCategory(body.category, target.href);
        const info = await getUserInfo(userId);
        const visibility = info.isAdmin && ["all", "selected"].includes(body.visibility) ? body.visibility : "private";
        const sharedIds = info.isAdmin && Array.isArray(body.sharedUserIds)
          ? body.sharedUserIds.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0).slice(0, 200) : [];
        const rows = await pg.query(
          `INSERT INTO login_saver_entries (user_id, name, url, category, visibility, shared_user_ids)
           VALUES (${escInt(userId)}, ${escLit(name)}, ${escLit(target.href)}, ${escLit(category)},
                   ${escLit(visibility)}, ${escLit(JSON.stringify(sharedIds))}::jsonb)
           RETURNING id, name, url, cookies, category, visibility, shared_user_ids`);
        sendJson(res, 201, { entry: entryView({
          id: Number(rows[0].id), user_id: userId, name: rows[0].name, url: rows[0].url, cookies: [],
          category: rows[0].category, visibility: rows[0].visibility,
          shared_user_ids: safeJson(rows[0].shared_user_ids, []),
        }, userId, info) });
        return true;
      }

      if (pathname === "/api/login-saver/import" && req.method === "POST") {
        const body = await readJson(req);
        const list = Array.isArray(body.entries) ? body.entries.slice(0, 100) : [];
        const existing = await pg.query(
          `SELECT name, url FROM login_saver_entries WHERE user_id = ${escInt(userId)}`);
        const seen = new Set(existing.map((r) => r.name + "\n" + r.url));
        let imported = 0;
        for (const item of list) {
          const name = String(item?.name || "").trim().slice(0, 120);
          const target = validTargetUrl(String(item?.url || "").trim());
          if (!name || !target || seen.has(name + "\n" + target.href)) continue;
          await pg.query(
            `INSERT INTO login_saver_entries (user_id, name, url, category)
             VALUES (${escInt(userId)}, ${escLit(name)}, ${escLit(target.href)}, ${escLit(cleanCategory(item?.category, target.href))})`);
          imported++;
        }
        sendJson(res, 200, { ok: true, imported });
        return true;
      }

      const entryMatch = pathname.match(/^\/api\/login-saver\/entries\/(\d+)(\/clear-session)?$/);
      if (entryMatch) {
        const id = Number(entryMatch[1]);
        const entry = await getEntry(userId, id);
        if (!entry) { sendJson(res, 404, { error: "Entry nahi mili" }); return true; }
        const info = await getUserInfo(userId);
        if (entry.user_id !== userId && !info.isAdmin) {
          sendJson(res, 403, { error: "Ye entry sirf owner ya admin badal sakta hai" }); return true;
        }
        if (entryMatch[2] && req.method === "POST") {
          entry.cookies = [];
          entry.storage = {};
          await pg.query(
            `UPDATE login_saver_entries SET cookies = '[]'::jsonb, storage = '{}'::jsonb,
             updated_at = now() WHERE id = ${escInt(id)}`);
          sendJson(res, 200, { ok: true });
          return true;
        }
        if (req.method === "PUT") {
          const body = await readJson(req);
          const name = String(body.name || "").trim().slice(0, 120);
          const target = validTargetUrl(String(body.url || "").trim());
          if (!name || !target) { sendJson(res, 400, { error: "Naam aur sahi URL chahiye" }); return true; }
          const category = cleanCategory(body.category || entry.category, target.href);
          const visibility = info.isAdmin && ["all", "selected", "private"].includes(body.visibility)
            ? body.visibility : (entry.visibility || "private");
          const sharedIds = info.isAdmin && Array.isArray(body.sharedUserIds)
            ? body.sharedUserIds.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0).slice(0, 200)
            : (entry.shared_user_ids || []);
          await pg.query(
            `UPDATE login_saver_entries SET name = ${escLit(name)}, url = ${escLit(target.href)},
             category = ${escLit(category)}, visibility = ${escLit(visibility)},
             shared_user_ids = ${escLit(JSON.stringify(sharedIds))}::jsonb,
             updated_at = now() WHERE id = ${escInt(id)}`);
          sendJson(res, 200, { entry: entryView({ ...entry, name, url: target.href, category,
            visibility, shared_user_ids: sharedIds }, userId, await getUserInfo(entry.user_id)) });
          return true;
        }
        if (req.method === "DELETE") {
          await pg.query(
            `DELETE FROM login_saver_entries WHERE id = ${escInt(id)}`);
          sendJson(res, 200, { ok: true });
          return true;
        }
      }

      const cookieMatch = pathname.match(/^\/api\/login-saver\/cookie\/(\d+)$/);
      if (cookieMatch && req.method === "POST") {
        const entry = sigAuth ? sigAuth.entry : await getEntry(userId, Number(cookieMatch[1]));
        if (!entry) { sendJson(res, 404, { error: "Entry nahi mili" }); return true; }
        const body = await readJson(req);
        const target = validTargetUrl(String(body.url || ""));
        if (!target || typeof body.cookie !== "string") { sendJson(res, 400, { error: "Bad cookie" }); return true; }
        entry.cookies = jarApplySetCookie(entry.cookies, [body.cookie], target);
        await saveJar(entry);
        sendJson(res, 200, { ok: true }, sigAuth ? { "access-control-allow-origin": "*" } : null);
        return true;
      }

      const storageMatch = pathname.match(/^\/api\/login-saver\/storage\/(\d+)$/);
      if (storageMatch && req.method === "POST") {
        const entry = sigAuth ? sigAuth.entry : await getEntry(userId, Number(storageMatch[1]));
        if (!entry) { sendJson(res, 404, { error: "Entry nahi mili" }); return true; }
        const body = await readJson(req, 700 * 1024);
        const target = validTargetUrl(String(body.origin || ""));
        if (!target || !body.data || typeof body.data !== "object" || Array.isArray(body.data)) {
          sendJson(res, 400, { error: "Bad storage" }); return true;
        }
        const clean = {};
        let total = 0;
        for (const [k, v] of Object.entries(body.data).slice(0, 200)) {
          const val = String(v).slice(0, 65536);
          total += k.length + val.length;
          if (total > 512 * 1024) break;
          clean[String(k).slice(0, 512)] = val;
        }
        entry.storage = { ...(entry.storage || {}), [target.origin]: clean };
        await saveStorage(entry);
        sendJson(res, 200, { ok: true }, sigAuth ? { "access-control-allow-origin": "*" } : null);
        return true;
      }

      // Saved entries for the in-page connect POPUP overlay: the shim
      // fetches these (sig-scoped to the origin entry, names + session
      // hint only — never cookies) and renders small cards over the
      // current screen, so Connect click shows the popup immediately
      // with no page change.
      const connectEntriesMatch = pathname.match(/^\/api\/login-saver\/connect-entries\/(\d+)$/);
      if (connectEntriesMatch && req.method === "GET") {
        const entry = sigAuth ? sigAuth.entry : await getEntry(userId, Number(connectEntriesMatch[1]));
        if (!entry) { sendJson(res, 404, { error: "Entry nahi mili" }); return true; }
        const domain = connectDomain(String(url.searchParams.get("domain") || "").toLowerCase());
        if (!domain) { sendJson(res, 400, { error: "Bad domain" }); return true; }
        let entryHost = "";
        try { entryHost = new URL(entry.url).hostname; } catch {}
        if (entryHost === domain || entryHost.endsWith("." + domain)) {
          sendJson(res, 200, { domain, saved: [] }, { "access-control-allow-origin": "*" });
          return true;
        }
        const saved = await matchingSavedEntries(userId, entry.id, domain);
        sendJson(res, 200, { domain, saved: saved.map((e) => ({
          id: e.id, name: e.name, hasSession: !!e.hasSession })) },
          { "access-control-allow-origin": "*" });
        return true;
      }

      if (pathname === "/api/login-saver/connect-pick" && req.method === "POST") {
        const body = new URLSearchParams((await readBody(req)).toString("utf8"));
        const currentId = Number(body.get("current"));
        const chosenId = Number(body.get("chosen"));
        const pickAuth = await sigEntry(body.get("sig"), currentId);
        if (!pickAuth) { sendJson(res, 401, { error: "Unauthorized" }); return true; }
        const target = validTargetUrl(String(body.get("target") || ""));
        if (!target) { sendJson(res, 400, { error: "Bad target" }); return true; }
        const chosen = await getEntry(pickAuth.userId, chosenId);
        if (!chosen) { sendJson(res, 404, { error: "Saved entry nahi mili" }); return true; }
        const entry = pickAuth.entry;
        const domain = connectDomain(target.hostname) || target.hostname;
        // User spec: the authorize link opens INSIDE the chosen saved
        // entry, where that login/session is saved. Do NOT copy its
        // cookies into the origin entry (that polluted the origin jar
        // and new IG cookies were saved to the wrong entry). Instead
        // switch the viewer context to the chosen entry for the
        // authorize leg; the proxy route switches back to the origin
        // entry when Instagram redirects to the origin site (callback),
        // so each leg carries its own entry's session.
        let originHost = "", originOrigin = "";
        try {
          const ou = new URL(entry.url);
          originHost = ou.hostname; originOrigin = ou.origin;
        } catch {}
        // Clean any connect-domain cookies copied into the origin jar
        // by the old flow, so jars stay unpolluted from now on.
        if (originHost !== domain && !originHost.endsWith("." + domain)) {
          const cleaned = (entry.cookies || []).filter((c) => {
            const d = String(c.domain || "").replace(/^\./, "");
            return !(d === domain || d.endsWith("." + domain));
          });
          if (cleaned.length !== (entry.cookies || []).length) {
            entry.cookies = cleaned;
            await saveJar(entry).catch(() => {});
          }
        }
        const pend = pendingReturns.get(flowKey(entry.id, domain));
        // In-page popup sends the page he clicked Connect on; accept
        // only same-host-as-origin-entry URLs.
        let bodyReturn = null;
        try {
          const ru = new URL(String(body.get("returnUrl") || ""));
          if (originHost && (ru.hostname === originHost ||
              ru.hostname.endsWith("." + originHost.replace(/^www\./, "")))) {
            bodyReturn = ru.href;
          }
        } catch {}
        connectLinks.set(flowKey(entry.id, domain), {
          originId: entry.id, chosenId: chosen.id, domain,
          originHost, originOrigin, authorizeOrigin: target.origin,
          returnUrl: bodyReturn || (pend && pend.exp > Date.now() ? pend.returnUrl : null),
          createdAt: Date.now(), exp: Date.now() + 30 * 60 * 1000,
        });
        startFlow(entry.id, domain);
        startFlow(chosen.id, domain);
        const chosenSig = makeSig(pickAuth.userId, chosen.id);
        const dest = proxyPrefix(chosen.id, target.origin, chosenSig) + target.pathname +
          (target.search ? target.search + "&" : "?") + "__ls_pick=done" + target.hash;
        res.writeHead(302, { location: dest, "cache-control": "no-store" });
        res.end();
        return true;
      }

      const proxyMatch = pathname.match(PROXY_RE);
      if (proxyMatch) {
        const entry = sigAuth ? sigAuth.entry : await getEntry(userId, Number(proxyMatch[1]));
        if (!entry) { sendJson(res, 404, { error: "Entry nahi mili" }); return true; }
        const origin = b64ToOrigin(proxyMatch[3]);
        if (!origin) { sendJson(res, 400, { error: "Bad target" }); return true; }
        const target = new URL(origin + (proxyMatch[4] || "/") + url.search);
        if (!validTargetUrl(target.href)) { sendJson(res, 403, { error: "Blocked target" }); return true; }
        const sig = sigAuth ? sigAuth.sig : makeSig(userId, entry.id);
        const pickMark = target.searchParams.get("__ls_pick");
        if (pickMark) target.searchParams.delete("__ls_pick");
        const explicitMark = target.searchParams.get("__ls_explicit");
        if (explicitMark) target.searchParams.delete("__ls_explicit");
        const explicitAttempt = pickMark === "done" || !!explicitMark;
        // Connect redirect intercept: document navigation to a social
        // connect domain different from this entry's own site.
        const domain = connectDomain(target.hostname);
        let entryHost = "";
        try { entryHost = new URL(entry.url).hostname; } catch {}
        const isDoc = ["iframe", "document", ""].includes(String(req.headers["sec-fetch-dest"] || "")) &&
          String(req.headers.accept || "").includes("text/html");
        if (pickMark && domain) startFlow(entry.id, domain); // skip link
        // Connect context switches (see connectLinks): authorize leg
        // runs inside the chosen saved entry; the callback leg back to
        // the origin site runs inside the origin entry, so each request
        // carries that entry's own saved session and jars stay clean.
        if (isDoc && req.method === "GET") {
          const asChosen = linkForChosen(entry.id);
          const backToOrigin = asChosen && target.origin !== asChosen.authorizeOrigin &&
            (target.origin === asChosen.originOrigin ||
             (asChosen.originHost && asChosen.originHost !== asChosen.domain &&
              (target.hostname === asChosen.originHost ||
               target.hostname.endsWith("." + asChosen.originHost.replace(/^www\./, "")))));
          if (backToOrigin) {
            connectFlows.set(flowKey(asChosen.originId, asChosen.domain), {
              exp: Date.now() + 30 * 60 * 1000,
              returnUrl: asChosen.returnUrl, returned: false,
            });
            const dest = proxyPrefix(asChosen.originId, target.origin,
              makeSig(userId, asChosen.originId)) + target.pathname + target.search + target.hash;
            res.writeHead(302, { location: dest, "cache-control": "no-store" });
            res.end();
            return true;
          }
          const asOrigin = domain ? linkForOrigin(entry.id, domain) : null;
          if (asOrigin && target.origin !== asOrigin.originOrigin &&
              Date.now() - asOrigin.createdAt < 5 * 60 * 1000) {
            // Origin site bounced straight back to the connect domain
            // during the same attempt: go into the chosen saved entry
            // again instead of authorize under the origin entry. After
            // 5 minutes the picker shows again so he can choose any
            // saved login afresh.
            const dest = proxyPrefix(asOrigin.chosenId, target.origin,
              makeSig(userId, asOrigin.chosenId)) + target.pathname +
              (target.search ? target.search + "&" : "?") + "__ls_pick=done" + target.hash;
            res.writeHead(302, { location: dest, "cache-control": "no-store" });
            res.end();
            return true;
          }
        }
        // In-flow navigations (referer already on the connect domain, e.g.
        // Instagram authorize -> login -> approve redirects) must never
        // re-show the picker.
        let refererDomain = null;
        try {
          const r = new URL(req.headers.referer || "");
          const m = r.pathname.match(PROXY_RE);
          const ro = m ? b64ToOrigin(m[3]) : null;
          if (ro) refererDomain = connectDomain(new URL(ro).hostname);
        } catch {}
        if (!pickMark && domain && req.method === "GET" && isDoc &&
            !activeFlow(entry.id, domain) && refererDomain !== domain &&
            !(entryHost === domain || entryHost.endsWith("." + domain))) {
          const saved = await matchingSavedEntries(userId, entry.id, domain);
          if (saved.length) {
            // Remember where the user came from (e.g. CR Settings >
            // Connects) so we can offer a way back after Approve.
            try {
              const r = new URL(req.headers.referer || "");
              const m = r.pathname.match(PROXY_RE);
              const ro = m ? b64ToOrigin(m[3]) : null;
              if (ro) pendingReturns.set(flowKey(entry.id, domain), {
                returnUrl: ro + (m[4] || "/") + r.search, exp: Date.now() + 30 * 60 * 1000,
              });
            } catch {}
            const html = pickerPage({ entry, sig, target, domain, saved });
            res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
            res.end(html);
            return true;
          }
        }
        // Returning to the entry's own site after a connect flow (OAuth
        // callback): offer a one-tap way back to where he started, since
        // the popup/postMessage completion signal cannot reach the
        // sandboxed panel iframe.
        let returnBanner = null;
        if (isDoc && req.method === "GET" && entryHost &&
            (target.hostname === entryHost || target.hostname.endsWith("." + entryHost.replace(/^www\./, "")))) {
          for (const [k, f] of connectFlows) {
            if (k.startsWith(entry.id + "|") && f.returnUrl && !f.returned && f.exp > Date.now()) {
              f.returned = true;
              const ru = new URL(f.returnUrl);
              returnBanner = proxyPrefix(entry.id, ru.origin, sig) + ru.pathname + ru.search;
              break;
            }
          }
        }
        await proxyRequest(req, res, entry, target, sig, returnBanner, { explicit: explicitAttempt });
        return true;
      }

      sendJson(res, 404, { error: "Not found" });
      return true;
    } catch (e) {
      console.error("login-saver error", e);
      if (!res.headersSent) sendJson(res, 500, { error: "Login Saver server error" });
      else res.end();
      return true;
    }
  }

  /* ---------------- websocket upgrade ---------------- */
  async function handleUpgrade(req, socket, head) {
    const url = new URL(req.url, "http://localhost");
    const m = url.pathname.match(PROXY_RE);
    if (!m) return false;
    try {
      let entry = null;
      if (m[2]) {
        const sa = await sigEntry(m[2], Number(m[1]));
        if (!sa) { socket.destroy(); return true; }
        entry = sa.entry;
      } else {
        const userId = await authUser(req);
        if (!userId) { socket.destroy(); return true; }
        entry = await getEntry(userId, Number(m[1]));
      }
      const origin = b64ToOrigin(m[3]);
      if (!entry || !origin) { socket.destroy(); return true; }
      const target = new URL(origin + (m[4] || "/") + url.search);
      if (!validTargetUrl(target.href)) { socket.destroy(); return true; }
      const isTls = target.protocol === "https:";
      const connectOpts = {
        host: target.hostname,
        port: target.port || (isTls ? 443 : 80),
        lookup: safeLookup,
      };
      const upstream = isTls
        ? tls.connect({ ...connectOpts, servername: net.isIP(target.hostname) ? undefined : target.hostname })
        : net.connect(connectOpts);
      upstream.on("error", () => socket.destroy());
      upstream.on(isTls ? "secureConnect" : "connect", () => {
        const headers = upstreamHeaders(req, target, entry);
        headers.connection = "Upgrade";
        headers.upgrade = req.headers.upgrade || "websocket";
        const lines = [`GET ${target.pathname + target.search} HTTP/1.1`];
        for (const [k, v] of Object.entries(headers)) {
          if (Array.isArray(v)) v.forEach((x) => lines.push(`${k}: ${x}`));
          else if (v !== undefined) lines.push(`${k}: ${v}`);
        }
        upstream.write(lines.join("\r\n") + "\r\n\r\n");
        if (head && head.length) upstream.write(head);
        upstream.pipe(socket);
        socket.pipe(upstream);
      });
      socket.on("error", () => upstream.destroy());
      return true;
    } catch (e) {
      console.error("login-saver ws error", e);
      socket.destroy();
      return true;
    }
  }

  return { handle, handleUpgrade, close() { if (pg.sock) { try { pg.sock.destroy(); } catch {} pg.sock = null; pg.ready = null; } } };
}

// Shared helpers for additive sections (Schedule Reminder).
export { PgClient, parseDbUrl, escLit, escInt, verifyPanelToken };
