// Test harness v2 (NEW bundle): fast path + watchdog + relay-sticky + speed display.
// Real clone api-server + mock Google + REAL bundle upload code (extracted, XHR shimmed).
import { spawn, execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import vm from "node:vm";

const REPO = "/home/hatch/workspace/whop-x-unlimited-clone";
const DB = "drive_speed_test";
const ROLE = "drivespeedtest";
const PWD = "testpass123456";
const API_PORT = 15102, MOCK_PORT = 19102;
const API = `http://127.0.0.1:${API_PORT}`;
const MOCK = `http://127.0.0.1:${MOCK_PORT}`;
const t0 = Date.now();
const rel = (t) => ((t - t0) / 1000).toFixed(2) + "s";
function psql(db, sql) { execSync(`sudo -n -u postgres psql ${db ? `-d ${db}` : ""} -v ON_ERROR_STOP=1`, { input: sql, stdio: ["pipe", "pipe", "pipe"] }); }
function sh(c) { execSync(c, { stdio: "pipe" }); }
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function waitFor(url, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try { const r = await fetch(url); if (r.ok) return true; } catch {}
    await sleep(300);
  }
  throw new Error("timeout waiting for " + url);
}
let pass = 0, fail = 0;
function check(name, ok, extra = "") {
  if (ok) { pass++; console.log(`PASS  ${name}`); }
  else { fail++; console.log(`FAIL  ${name} ${extra}`); }
}

try { psql(null, `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='${DB}' AND pid <> pg_backend_pid()`); } catch {}
sh(`sudo -n -u postgres dropdb --if-exists ${DB}`);
sh(`sudo -n -u postgres dropuser --if-exists ${ROLE}`);
sh(`sudo -n -u postgres psql -v ON_ERROR_STOP=1 -c "CREATE ROLE ${ROLE} LOGIN PASSWORD '${PWD}'"`);
sh(`sudo -n -u postgres createdb -O ${ROLE} ${DB}`);
psql(DB, `GRANT CREATE ON SCHEMA public TO ${ROLE}`);
psql(DB, fs.readFileSync("/home/hatch/workspace/whop-x-unlimited-clone-schema.sql", "utf8"));
psql(DB, `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "phone" text;`);
psql(DB, `DO $$ DECLARE r record; BEGIN
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname='public' LOOP
    EXECUTE 'ALTER TABLE public."' || r.tablename || '" OWNER TO ${ROLE}';
  END LOOP;
  FOR r IN SELECT sequence_name FROM information_schema.sequences WHERE sequence_schema='public' LOOP
    EXECUTE 'ALTER SEQUENCE public."' || r.sequence_name || '" OWNER TO ${ROLE}';
  END LOOP;
END $$;`);
console.log(`[${rel(Date.now())}] test DB ready`);

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const mock = spawn("node", [path.join(TEST_DIR, "drive-upload-mock-google.mjs")], { env: { ...process.env, MOCK_PORT: String(MOCK_PORT) }, stdio: ["ignore", "pipe", "pipe"] });
mock.stdout.on("data", d => process.stdout.write("[mock] " + d));
mock.stderr.on("data", d => process.stdout.write("[mock-err] " + d));
const api = spawn("node", ["api-server/index.mjs"], {
  cwd: REPO,
  env: { ...process.env,
    DATABASE_URL: `postgresql://${ROLE}:${PWD}@127.0.0.1:5432/${DB}`,
    PORT: String(API_PORT), SESSION_SECRET: "test-session-secret-1234567890",
    GOOGLE_DRIVE_CLIENT_ID: "test-client-id", GOOGLE_DRIVE_CLIENT_SECRET: "test-client-secret",
    GOOGLE_TOKEN_URL: `${MOCK}/token`,
    GOOGLE_DRIVE_API_BASE: `${MOCK}/drive/v3`,
    GOOGLE_DRIVE_UPLOAD_BASE: `${MOCK}/upload/drive/v3`,
  },
  stdio: ["ignore", "pipe", "pipe"],
});
const apiLog = fs.createWriteStream("/tmp/drive-speed-test/api2.log", { flags: "w" });
api.stdout.pipe(apiLog); api.stderr.pipe(apiLog);
const cleanup = () => { try { mock.kill("SIGTERM"); } catch {} try { api.kill("SIGTERM"); } catch {} };
process.on("exit", cleanup); process.on("SIGINT", () => process.exit(130));

await waitFor(`${API}/api/healthz`);
console.log(`[${rel(Date.now())}] api-server up`);

async function req(method, p, token, body, extraHeaders = {}) {
  const h = { ...extraHeaders };
  if (token) h.Authorization = `Bearer ${token}`;
  let payload;
  if (body !== undefined) { h["Content-Type"] = "application/json"; payload = JSON.stringify(body); }
  const t = Date.now();
  const r = await fetch(API + p, { method, headers: h, body: payload });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text, ms: Date.now() - t };
}
let r = await req("POST", "/api/auth/register", null, { email: "admin@test.local", password: "testpass123", name: "Admin" });
check("register 201", r.status === 201, `got ${r.status}`);
psql(DB, `UPDATE "users" SET "approved"=true, "role"='admin' WHERE "email"='admin@test.local'`);
r = await req("POST", "/api/auth/login", null, { email: "admin@test.local", password: "testpass123" });
if (r.status !== 200) throw new Error("login failed: " + r.text);
const TOKEN = r.json.token; const USER_ID = r.json.user.id;
const farFuture = new Date(Date.now() + 3600e3 * 24).toISOString();
psql(DB, `INSERT INTO "drive_accounts" ("user_id","drive_email","refresh_token","access_token","access_token_expires_at","label","is_default","created_at","updated_at") VALUES (${USER_ID},'test@example.com','mock-refresh','mock-access','${farFuture}','test@example.com',true,now(),now())`);
console.log(`[${rel(Date.now())}] login ok, drive account inserted`);

async function setMode(m) { await fetch(`${MOCK}/__control`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode: m }) }); await fetch(`${MOCK}/__reset`, { method: "POST" }); }
async function mockLog() { const j = await (await fetch(`${MOCK}/__log`)).json(); return j.log; }

await setMode("normal");
{
  const fd = new FormData();
  fd.append("folder", "editors");
  fd.append("file", new File([new Uint8Array(102400)], "tiny.png", { type: "image/png" }));
  const t = Date.now();
  const res = await fetch(`${API}/api/drive/upload-small`, { method: "POST", headers: { Authorization: `Bearer ${TOKEN}` }, body: fd });
  const j = await res.json().catch(() => ({}));
  const ms = Date.now() - t;
  check("T0 upload-small 0.1MB 200 + driveFileId", res.status === 200 && !!j.driveFileId, `status=${res.status} ${JSON.stringify(j).slice(0, 150)}`);
  console.log(`    upload-small took ${ms}ms`);
  check("T0 upload-small fast (<2s)", ms < 2000, `${ms}ms`);
  const lg = await mockLog();
  console.log("    mock saw:", lg.map(e => e.kind).join(", "));
  check("T0 mock saw exactly one multipart-upload (no session dance)", lg.filter(e => e.kind === "multipart-upload").length === 1 && !lg.some(e => e.kind === "session-init"), lg.map(e => e.kind).join(","));
}
{
  const fd = new FormData();
  fd.append("folder", "editors");
  fd.append("file", new File([new Uint8Array(6 * 1024 * 1024)], "big.bin", { type: "application/octet-stream" }));
  const res = await fetch(`${API}/api/drive/upload-small`, { method: "POST", headers: { Authorization: `Bearer ${TOKEN}` }, body: fd });
  check("T0b upload-small 6MB -> 413 too_large", res.status === 413, `status=${res.status}`);
}
{
  await setMode("normal");
  await req("POST", "/api/drive/upload-session", TOKEN, { folder: "editors", name: "a.png", mimeType: "image/png", size: 1024 });
  await fetch(`${MOCK}/__reset`, { method: "POST" });
  const t = Date.now();
  const s = await req("POST", "/api/drive/upload-session", TOKEN, { folder: "editors", name: "b.png", mimeType: "image/png", size: 1024 });
  const lg = await mockLog();
  console.log(`    warm upload-session: ${s.ms}ms, mock saw:`, lg.map(e => e.kind).join(", "));
  check("T0c warm session-create skips quota+folder (only session-init)", s.status === 200 && lg.length === 1 && lg[0].kind === "session-init", lg.map(e => e.kind).join(","));
}

const bundleName = (fs.readFileSync(path.join(REPO, "index.html"), "utf8").match(/\/assets\/(index-[a-z0-9]+\.js)/) || [])[1];
if (!bundleName) throw new Error("bundle name not found in index.html");
const bundle = fs.readFileSync(path.join(REPO, "assets", bundleName), "utf8");
const bStart = bundle.indexOf("function a4fmtMB");
const bEnd = bundle.indexOf("// Sequential per-file queue");
if (bStart < 0 || bEnd < 0) throw new Error("upload block not found in NEW bundle");
const code = bundle.slice(bStart, bEnd);
check("bundle contains fast-path markers", code.includes("driveUploadSmallFile") && code.includes("DRIVE_SMALL_MAX") && code.includes("relaySticky") && code.includes("a4fmtSpeed"), "markers missing");
const qStart = bundle.indexOf("async function runDriveQueue");
const qEnd = bundle.indexOf("function driveQueueBox");
const queueCode = bundle.slice(qStart, qEnd);
const boxStart = bundle.indexOf("function driveQueueBox");
const boxEnd = bundle.indexOf("function Kxe()");
const boxCode = bundle.slice(boxStart, boxEnd);
console.log(`[${rel(Date.now())}] extracted NEW bundle upload code (${code.length} chars) + queue (${queueCode.length}) + queueBox (${boxCode.length})`);

class FakeXHR {
  constructor() { this.headers = {}; this.upload = {}; this.status = 0; this.responseText = ""; this._respHeaders = {}; this._aborted = false; this._req = null; }
  open(method, url) { this._method = method; this._url = url; }
  setRequestHeader(k, v) { this.headers[k] = v; }
  getResponseHeader(k) { return this._respHeaders[k.toLowerCase()] || ""; }
  abort() { this._aborted = true; try { this._req && this._req.destroy(); } catch {} if (this.onabort) this.onabort(); }
  async send(body) {
    const u = new URL(this._url, API);
    const lib = u.protocol === "https:" ? https : http;
    let buf, contentType = null;
    if (!body) buf = null;
    else if (typeof FormData !== "undefined" && body instanceof FormData) { const rr = new Response(body); buf = Buffer.from(await rr.arrayBuffer()); contentType = rr.headers.get("content-type"); }
    else buf = Buffer.from(await body.arrayBuffer());
    const headers = { ...this.headers };
    if (contentType) headers["Content-Type"] = contentType;
    if (buf) headers["Content-Length"] = buf.length;
    const req = lib.request({ method: this._method, hostname: u.hostname, port: u.port, path: u.pathname + u.search, headers }, (res) => {
      this.status = res.statusCode;
      for (const [k, v] of Object.entries(res.headers)) this._respHeaders[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : (v || "");
      const chunks = [];
      res.on("data", c => chunks.push(c));
      res.on("end", () => { this.responseText = Buffer.concat(chunks).toString("utf8"); if (this.onload) this.onload(); });
    });
    this._req = req;
    req.on("error", (e) => { if (this._aborted) return; if (this.onerror) this.onerror(); });
    if (buf) {
      const total = buf.length; let sent = 0;
      const CH = 65536;
      const writeSlice = () => {
        if (this._aborted) return;
        if (sent >= total) { req.end(); return; }
        const end = Math.min(sent + CH, total);
        req.write(buf.subarray(sent, end));
        sent = end;
        try { this.upload.onprogress && this.upload.onprogress({ lengthComputable: true, loaded: sent, total }); } catch {}
        setImmediate(writeSlice);
      };
      writeSlice();
    } else req.end();
  }
}
const ctx = {
  console, setTimeout, clearTimeout, FormData, AbortSignal,
  fetch: (url, opts) => fetch(typeof url === "string" && url.startsWith("/") ? API + url : url, opts),
  navigator: { onLine: true },
  XMLHttpRequest: FakeXHR,
  Gxe: () => ({ Authorization: `Bearer ${TOKEN}` }),
  Ep: async (url, opts = {}) => {
    const res = await fetch(API + url, { method: opts.method || "GET", headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}`, ...(opts.headers || {}) }, body: opts.body, signal: opts.signal });
    const text = await res.text();
    let j = null; try { j = text ? JSON.parse(text) : null; } catch { j = text; }
    if (!res.ok) throw new Error((j && j.error) || `Request failed (${res.status})`);
    return j;
  },
  a4fmtMB: (e) => (e / 1048576).toFixed(1) + " MB",
  _: { useState: () => [null, () => {}] },
  h: { jsx: (t, p) => ({ t, p }), jsxs: (t, p) => ({ t, p }) },
};
ctx.window = ctx; ctx.self = ctx;
vm.createContext(ctx);
vm.runInContext(code + "\n" + queueCode + "\n" + boxCode + "\nthis.__drive = { driveUploadFile, runDriveQueue, driveQueueBox, a4fmtSpeed, a4fmtEta };", ctx);
const { driveUploadFile, runDriveQueue, driveQueueBox, a4fmtSpeed, a4fmtEta } = ctx.__drive;
console.log(`[${rel(Date.now())}] NEW bundle code loaded in VM`);
check("a4fmtSpeed formats", a4fmtSpeed(2621440) === "2.5 MB/s" && a4fmtSpeed(1536) === "2 KB/s" && a4fmtSpeed(500) === "500 B/s", `${a4fmtSpeed(2621440)} / ${a4fmtSpeed(1536)} / ${a4fmtSpeed(500)}`);
check("a4fmtEta formats", a4fmtEta(45) === "45s" && a4fmtEta(125) === "2m 5s", `${a4fmtEta(45)} / ${a4fmtEta(125)}`);
{
  const row = { key: "apk", label: "APK", file: { name: "x.png" }, done: 524288, total: 1048576, status: "uploading", speed: 2621440, etaSec: 2, error: null };
  const el = driveQueueBox([row], () => {});
  const flat = JSON.stringify(el);
  check("driveQueueBox shows live speed + ETA", flat.includes("2.5 MB/s") && flat.includes("~2s baaqi"), flat.slice(0, 400));
}

async function runUploadViaQueue(mode, label, fileSize, fileName, wallCapMs) {
  await setMode(mode);
  const file = new File([new Uint8Array(fileSize)], fileName, { type: fileName.endsWith(".png") ? "image/png" : "application/octet-stream" });
  const rows = [];
  let state = [{ key: "f1", label: "Test", file, done: 0, total: fileSize, status: "waiting", error: null }];
  const setQ = (fn) => { state = fn(state); rows.push({ at: Date.now(), row: JSON.parse(JSON.stringify(state)) }); };
  const tStart = Date.now();
  let result, error;
  const p = runDriveQueue([{ key: "f1", label: "Test", file }], { folder: "editors", setQ, doneMap: {}, resumeMap: {} })
    .then(v => { result = v; }).catch(e => { error = e; });
  const raced = await Promise.race([p.then(() => "done"), sleep(wallCapMs).then(() => "WALLCAP")]);
  const elapsed = ((Date.now() - tStart) / 1000).toFixed(1);
  const speeds = rows.filter(x => x.row[0].speed > 0).map(x => x.row[0].speed);
  const maxDoneBeforeEnd = rows.slice(0, -1).reduce((m, x) => Math.max(m, x.row[0].done), 0);
  const firstFullAt = rows.find(x => x.row[0].done >= fileSize);
  const mockDoneAt = (await mockLog()).filter(e => e.kind === "multipart-upload" || e.kind === "chunk-put").map(e => e.t);
  console.log(`\n### ${label} [mode=${mode}] ${raced === "WALLCAP" ? "STILL RUNNING after " + elapsed + "s" : "finished in " + elapsed + "s: " + (error ? "ERROR " + error.message + " (code=" + error.code + ")" : "OK id=" + (result && result.f1 && result.f1.driveFileId))}`);
  console.log(`    progress samples: ${rows.length}, speed samples: ${speeds.length}${speeds.length ? ", max speed=" + a4fmtSpeed(Math.max(...speeds)) : ""}, max done before final row: ${maxDoneBeforeEnd}/${fileSize}`);
  const lg = await mockLog();
  const kinds = {};
  for (const e of lg) kinds[e.kind] = (kinds[e.kind] || 0) + 1;
  console.log("    mock kinds:", JSON.stringify(kinds));
  return { raced, elapsed: Number(elapsed), error, result, rows, speeds, maxDoneBeforeEnd, kinds, firstFullAt: firstFullAt ? firstFullAt.at : null, mockDoneAt: mockDoneAt.length ? mockDoneAt[mockDoneAt.length - 1] : null };
}

{
  const t = await runUploadViaQueue("normal", "T1 0.1MB normal", 102400, "tiny.png", 30000);
  check("T1 0.1MB normal finishes <2s", t.raced === "done" && t.elapsed < 2, `${t.elapsed}s`);
  check("T1 0.1MB never shows 100% before Google confirms", t.firstFullAt === null || t.mockDoneAt === null || t.firstFullAt >= t.mockDoneAt, `firstFullAt=${t.firstFullAt} mockDoneAt=${t.mockDoneAt}`);
  check("T1 fast path used (multipart, no session-init)", t.kinds["multipart-upload"] === 1 && !t.kinds["session-init"], JSON.stringify(t.kinds));
}
{
  const t = await runUploadViaQueue("stall-direct", "T2 0.1MB stall-direct", 102400, "tiny.png", 30000);
  check("T2 0.1MB stall-direct finishes <2s", t.raced === "done" && t.elapsed < 2, `${t.elapsed}s`);
  check("T2 fast path used despite stalled direct Google", t.kinds["multipart-upload"] === 1 && !t.kinds["chunk-put-STALL-DIRECT"], JSON.stringify(t.kinds));
}
{
  const t = await runUploadViaQueue("reset-direct", "T3 0.1MB reset-direct", 102400, "tiny.png", 30000);
  check("T3 0.1MB reset-direct finishes <2s", t.raced === "done" && t.elapsed < 2, `${t.elapsed}s`);
}
{
  const t = await runUploadViaQueue("stall-direct", "T4 20MB stall-direct", 20 * 1024 * 1024, "big.bin", 150000);
  check("T4 20MB stall-direct finishes (watchdog bounds the stall)", t.raced === "done" && !t.error, `${t.elapsed}s err=${t.error && t.error.message}`);
  check("T4 20MB stall-direct <75s (was 150s+ hanging)", t.elapsed < 75, `${t.elapsed}s`);
  check("T4 exactly 1 stalled direct chunk then relay-sticky (rest via relay)", (t.kinds["chunk-put-STALL-DIRECT"] || 0) === 1 && (t.kinds["chunk-put-VIA-RELAY"] || 0) >= 4, JSON.stringify(t.kinds));
  check("T4 speed shown during chunked upload", t.speeds.length > 0, `speed samples=${t.speeds.length}`);
}
{
  const t = await runUploadViaQueue("normal", "T5 20MB normal", 20 * 1024 * 1024, "big.bin", 60000);
  check("T5 20MB normal finishes <10s", t.raced === "done" && t.elapsed < 10, `${t.elapsed}s`);
  check("T5 chunked path used (5 chunks of 4MB)", (t.kinds["chunk-put"] || 0) === 5, JSON.stringify(t.kinds));
  check("T5 speed shown during chunked upload", t.speeds.length > 0, `speed samples=${t.speeds.length}`);
}
{
  const t = await runUploadViaQueue("normal", "T6 6MB normal", 6 * 1024 * 1024, "six.bin", 60000);
  check("T6 6MB normal finishes via resumable path", t.raced === "done" && t.elapsed < 10, `${t.elapsed}s`);
  check("T6 resumable path used (no multipart)", !t.kinds["multipart-upload"] && (t.kinds["chunk-put"] || 0) === 2, JSON.stringify(t.kinds));
}

console.log(`\n[${rel(Date.now())}] harness v2 done: ${pass} pass, ${fail} fail`);
cleanup();
process.exit(fail ? 1 : 0);
