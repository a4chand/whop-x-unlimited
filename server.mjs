// A4CHAND V2 — local runner (no source changes).
// Serves the built website from this folder and proxies /api to the API server.
// Also proxies the CHAND Graph + Load Generator app (analytics-tracking-dashboard.vercel.app)
// under /slots-app/ on this same origin, so it can open inside the A4CHAND V2 panel
// (the upstream site sends X-Frame-Options: SAMEORIGIN, so a direct iframe would be blank).
// The vendored A4 Auto Editor (auto-editor/server.js, zero npm deps) runs as a
// local child process and is proxied under /auto-editor-app/ the same way.
// Usage:  PORT=5000 API_PORT=5001 DATABASE_URL='postgres://USER:PASS@HOST:5432/DB' SESSION_SECRET='a-random-secret' node server.mjs
// It starts the API server (api-server/index.mjs) itself on API_PORT.
import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { createLoginSaver } from "./login-saver-server.mjs"; // A4 Chand Multiple Login Saver (in-panel, per-entry online sessions)
import { applyBootSafetyPatch } from "./boot-safety-patch.mjs"; // BOOT Safety views-only quantity patch
import { createScheduleReminder } from "./schedule-server.mjs"; // Schedule section: list/cancel/reminder only, NEVER auto-executes orders
import { createOrderNotes } from "./order-notes-server.mjs"; // History order note/label only, never touches timing/quantity/status

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = DIR; // index.html, assets, manifest, icons live here
const PORT = Number(process.env.PORT || 5000);
const API_PORT = Number(process.env.API_PORT || 5001);
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".txt": "text/plain", ".webmanifest": "application/manifest+json", ".apk": "application/vnd.android.package-archive", ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".webp": "image/webp" };

if (!process.env.DATABASE_URL) { console.error("ERROR: DATABASE_URL must be set, e.g. postgres://a4chand:PASSWORD@localhost:5432/a4chand"); process.exit(1); }
if (!process.env.SESSION_SECRET) { console.error("ERROR: SESSION_SECRET must be set to a long random string"); process.exit(1); }

let apiEntry = path.join(DIR, "api-server", "index.mjs"); try { let src = fs.readFileSync(apiEntry, "utf8"); let patched = src; patched = patched.replace('let finalQty = Math.max(qty, selectedTier?.minQuantity ?? 0);', 'let finalQty = Math.max(qty, selectedTier?.minQuantity ?? 0); if (metric === "views" && qty > 0 && qty < 100 && await isBootQuantityBoostOn(slot.platform)) finalQty = Math.max(finalQty, qty + 100); /* BOOT Safety: views only */'); patched = patched.replace('await ensurePanelNotifications();', 'await ensureBootQuantityBoostColumn(); await ensurePanelNotifications();'); if (patched !== src) { const tmpEntry = path.join(DIR, "api-server", "index.boot-views.mjs"); fs.writeFileSync(tmpEntry, applyBootSafetyPatch(patched)); apiEntry = tmpEntry; console.log("BOOT Safety: views-only placement + migration patch applied"); } } catch (e) { console.error("BOOT Safety views patch failed, using original API bundle", e); } const api = spawn("node", ["--enable-source-maps", apiEntry], {
  env: { ...process.env, PORT: String(API_PORT) }, stdio: "inherit",
});
api.on("exit", (c) => { console.error("API server exited with code", c); process.exit(c ?? 1); });

// --- Vendored A4 Auto Editor (auto-editor/server.js) ---
// Runs on its own local port; the panel proxies it under /auto-editor-app/
// (same pattern as the /api proxy above). The editor is additive: if it
// exits, the panel keeps running and /auto-editor-app/* answers 502.
const EDITOR_PORT = Number(process.env.AUTO_EDITOR_PORT || 5002);
// Editor crash par auto-recover: editor band ho to usay dobara start karo
// (backoff ke saath, zyada se zyada 10 baar) — taake ek crash ke baad
// /auto-editor-app/* hamesha ke liye 502 na ho jaye. NOTE: in-progress
// campaigns sirf editor ki memory mein hoti hain — wo wapas nahi aati;
// respawn sirf service ko zinda karta hai taake nayi campaigns foran start
// ho saken, poora panel redeploy kiye baghair. (Railway redeploy/restart par
// bhi yehi hota hai: beech wali campaign dobara start karni padti hai.)
let editorRestarts = 0;
let editorUpTimer = null;
function startEditor() {
  const editor = spawn("node", [path.join(DIR, "auto-editor", "server.js")], {
    env: { ...process.env, PORT: String(EDITOR_PORT) }, stdio: "inherit",
  });
  // 60 second theek chale to crash counter reset — purani crashes na gin hon.
  editorUpTimer = setTimeout(() => { editorRestarts = 0; }, 60000);
  editor.on("exit", (c) => {
    clearTimeout(editorUpTimer);
    console.error("Auto Editor server exited with code", c);
    editorRestarts++;
    if (editorRestarts > 10) { console.error("Auto Editor crashed too many times — not restarting again"); return; }
    const delay = Math.min(30000, 2000 * editorRestarts);
    console.error(`Auto Editor restarting in ${delay}ms (attempt ${editorRestarts})`);
    setTimeout(startEditor, delay);
  });
}
startEditor();

// --- CHAND app proxy (same origin, so the iframe is allowed) ---
const SLOTS_HOST = "analytics-tracking-dashboard.vercel.app";

function rewriteLocation(value) {
  if (!value) return value;
  // Absolute upstream URL -> same-origin /slots-app/... path
  const abs = value.match(/^https?:\/\/analytics-tracking-dashboard\.vercel\.app(\/.*)?$/i);
  if (abs) return "/slots-app" + (abs[1] || "/");
  // Absolute path on the upstream site -> under /slots-app/, except the
  // asset/auth paths we also proxy at their absolute paths.
  if (value.startsWith("/") && !value.startsWith("/slots-app") && !value.startsWith("/_next/")) {
    return "/slots-app" + value;
  }
  return value;
}

function rewriteSetCookie(values) {
  if (!values) return undefined;
  const list = Array.isArray(values) ? values : [values];
  return list.map((c) => {
    let out = String(c).replace(/;\s*Domain=[^;]*/gi, "");
    if (/;\s*Path=\//i.test(out)) {
      out = out.replace(/;\s*Path=\//i, "; Path=/slots-app/");
    } else {
      out += "; Path=/slots-app/";
    }
    return out;
  });
}

function proxySlots(req, res, upstreamPath) {
  const headers = { ...req.headers };
  delete headers.connection;
  headers.host = SLOTS_HOST;
  const preq = https.request(
    { host: SLOTS_HOST, port: 443, path: upstreamPath, method: req.method, headers },
    (pres) => {
      const outHeaders = { ...pres.headers };
      // Allow this site to be framed by the A4CHAND V2 panel (same origin).
      delete outHeaders["x-frame-options"];
      delete outHeaders["content-security-policy"];
      delete outHeaders["content-security-policy-report-only"];
      if (outHeaders.location) outHeaders.location = rewriteLocation(outHeaders.location);
      if (outHeaders["set-cookie"]) outHeaders["set-cookie"] = rewriteSetCookie(outHeaders["set-cookie"]);
      res.writeHead(pres.statusCode, outHeaders);
      pres.pipe(res);
    }
  );
  preq.on("error", (e) => { res.writeHead(502); res.end("CHAND app not reachable: " + e.message); });
  req.pipe(preq);
}

// Upstream paths for the CHAND app: /slots-app/* maps to upstream /*,
// and the absolute asset/auth paths its HTML references are proxied at
// the same absolute paths (A4CHAND V2 has no routes there).
// Also proxied: /sign-up (the "Create an account" link), /_vercel/*
// (Vercel Insights script — served as JS, so an SPA-fallback HTML reply
// would throw "Unexpected token '<'"), and RSC prefetches / navigation
// that originate from inside the iframe (query ?_rsc= or a Referer under
// /slots-app/) for "/" — A4CHAND V2's own homepage is "/" without those.
function slotsUpstreamPath(req, pathname, search) {
  if (pathname === "/slots-app" || pathname === "/slots-app/") return "/" + search;
  if (pathname.startsWith("/slots-app/")) return pathname.slice("/slots-app".length) + search;
  if (pathname.startsWith("/_next/") || pathname.startsWith("/_vercel/") || pathname === "/sign-in" || pathname === "/sign-up" || pathname === "/manifest.webmanifest" || pathname === "/icon.svg" || pathname === "/apple-icon.png" || pathname === "/favicon.ico") {
    return pathname + search;
  }
  if (pathname === "/") {
    const url = new URL(req.url, "http://localhost");
    const referer = req.headers.referer || "";
    if (url.searchParams.has("_rsc") || referer.includes("/slots-app")) {
      return "/" + search;
    }
  }
  return null;
}

// --- A4CHAND Auto Editor proxy (same origin, so the iframe is allowed) ---
// The vendored Auto Editor (auto-editor/server.js, spawned above on
// EDITOR_PORT) is proxied under /auto-editor-app/ on this same origin.
// Its page calls relative /api/* and /outputs/* paths, which would
// otherwise hit the panel's own API and 404, so text responses are rewritten
// to the proxied prefix. Its purple/cyan/red theme is recolored to the panel
// palette (near-black #080814, green #05df72/#00c758, accent cyan #00d2ef)
// by plain string replacement in the HTML — no Auto Editor file is changed,
// and error text keeps its own red (#f87171).

// [search, replacement] pairs applied to the editor's HTML text only.
// Every colour here is a theme accent of the editor page (purple/cyan/red
// gradients, glows, borders, dark-purple surfaces).
const AUTO_EDITOR_THEME = [
  ["#7c3aed", "#00c758"],
  ["#a855f7", "#05df72"],
  ["#ff2a4d", "#05df72"],
  ["#22d3ee", "#00d2ef"],
  ["#f97316", "#00d2ef"],
  ["#0891b2", "#00c758"],
  ["#2563eb", "#05df72"],
  ["#00ff41", "#05df72"],
  ["#0ea5b7", "#00c758"],
  ["#0e7490", "#047857"],
  ["#155e75", "#065f46"],
  ["#f0abfc", "#86efac"],
  ["#e9d5ff", "#d1fae0"],
  ["#fecdd3", "#d1fae0"],
  ["#4c1d95", "#00c758"],
  ["#33265e", "#1d5c34"],
  ["#2b2350", "#1d5c34"],
  ["#171233", "#0a1f14"],
  ["#2a1030", "#0a2e1a"],
  ["#120a1c", "#08130d"],
  ["#05060a", "#080814"],
  ["rgba(168,85,247,", "rgba(5,223,114,"],
  ["rgba(34,211,238,", "rgba(0,210,239,"],
  ["rgba(255,42,77,", "rgba(5,223,114,"],
  ["rgba(0,255,65,", "rgba(5,223,114,"],
  ["rgba(88,28,135,", "rgba(5,223,114,"],
  ["rgba(8,145,178,", "rgba(0,210,239,"],
  ["rgba(127,29,29,", "rgba(6,40,18,"],
];

function rewriteAutoEditorLocation(value) {
  if (!value) return value;
  const abs = value.match(/^http:\/\/127\.0\.0\.1(?::\d+)?(\/.*)?$/i);
  if (abs) return "/auto-editor-app" + (abs[1] || "/");
  if (value.startsWith("/") && !value.startsWith("/auto-editor-app")) {
    return "/auto-editor-app" + value;
  }
  return value;
}

function rewriteAutoEditorSetCookie(values) {
  if (!values) return undefined;
  const list = Array.isArray(values) ? values : [values];
  return list.map((c) => {
    let out = String(c).replace(/;\s*Domain=[^;]*/gi, "");
    if (/;\s*Path=\//i.test(out)) {
      out = out.replace(/;\s*Path=\//i, "; Path=/auto-editor-app/");
    } else {
      out += "; Path=/auto-editor-app/";
    }
    return out;
  });
}

// Google Drive fallback for finished videos: the editor 404s a video when its
// local file is gone (Railway restart/redeploy wiped it). If that video was
// uploaded to Drive, stream it from there instead — the same
// /auto-editor-app/outputs/<file> URL keeps working for playback + downloads
// in Storage and the editor page, with Range support for seeking.
// Asks the API server (localhost, shared-secret header) for the bytes; the
// API server only ever serves files recorded in its drive_files table.
function driveOutputFallback(req, res, upstreamPath) {
  const name = decodeURIComponent(upstreamPath.slice("/outputs/".length).split("?")[0].split("/").pop() || "");
  if (!/^[A-Za-z0-9._-]+$/.test(name)) { res.writeHead(404); res.end(); return; }
  const headers = { "x-drive-internal": process.env.SESSION_SECRET || "" };
  if (req.headers.range) headers.range = req.headers.range;
  const ireq = http.request(
    { host: "127.0.0.1", port: API_PORT, path: "/api/drive/by-output?name=" + encodeURIComponent(name), method: "GET", headers },
    (ires) => {
      res.writeHead(ires.statusCode, ires.headers);
      ires.pipe(res);
    }
  );
  ireq.on("error", () => { if (!res.headersSent) { res.writeHead(404); } res.end(); });
  ireq.end();
}

// Rewrite one proxied text response. `isHtml` adds the panel-theme recolour
// and the section title; both kinds get the /api/ + /outputs/ path rewrites
// so the editor page talks to the proxy instead of the panel's own API.
function rewriteAutoEditorText(text, isHtml) {
  let out = text.split("'/api/").join("'/auto-editor-app/api/");
  out = out.split('"/api/').join('"/auto-editor-app/api/');
  out = out.split("'/outputs/").join("'/auto-editor-app/outputs/");
  out = out.split('"/outputs/').join('"/auto-editor-app/outputs/');
  if (!isHtml) return out;
  for (const [from, to] of AUTO_EDITOR_THEME) out = out.split(from).join(to);
  out = out.replace("<title>A4 Auto Editor — Ultra + Campaign Mode</title>", "<title>A4CHAND Auto Editors</title>");
  return out;
}

function proxyAutoEditor(req, res, upstreamPath) {
  const headers = { ...req.headers };
  delete headers.connection;
  delete headers["accept-encoding"]; // force identity so text can be rewritten
  headers.host = `127.0.0.1:${EDITOR_PORT}`;
  const preq = http.request(
    { host: "127.0.0.1", port: EDITOR_PORT, path: upstreamPath, method: req.method, headers },
    (pres) => {
      const outHeaders = { ...pres.headers };
      // Allow this site to be framed by the A4CHAND V2 panel (same origin).
      delete outHeaders["x-frame-options"];
      delete outHeaders["content-security-policy"];
      delete outHeaders["content-security-policy-report-only"];
      if (outHeaders.location) outHeaders.location = rewriteAutoEditorLocation(outHeaders.location);
      if (outHeaders["set-cookie"]) outHeaders["set-cookie"] = rewriteAutoEditorSetCookie(outHeaders["set-cookie"]);
      // Finished video whose local file is gone (restart/redeploy)? Try Drive.
      if (upstreamPath.startsWith("/outputs/") && pres.statusCode === 404) {
        pres.resume(); // discard the editor's 404 body; the fallback writes the response
        driveOutputFallback(req, res, upstreamPath);
        return;
      }
      const type = String(outHeaders["content-type"] || "");
      const transform = type.includes("text/html") || type.includes("application/json");
      if (!transform) {
        // Video downloads and other assets stream through untouched.
        res.writeHead(pres.statusCode, outHeaders);
        pres.pipe(res);
        return;
      }
      // Buffered text transform (HTML/JSON responses are small).
      delete outHeaders["content-length"];
      const chunks = [];
      let done = false;
      pres.on("data", (c) => chunks.push(c));
      pres.on("end", () => {
        if (done) return;
        done = true;
        const text = rewriteAutoEditorText(Buffer.concat(chunks).toString("utf8"), type.includes("text/html"));
        res.writeHead(pres.statusCode, outHeaders);
        res.end(text);
      });
      pres.on("error", () => { if (!done) { done = true; res.writeHead(502); res.end("Auto Editor app not reachable"); } });
    }
  );
  preq.on("error", (e) => { res.writeHead(502); res.end("Auto Editor app not reachable: " + e.message); });
  req.pipe(preq);
}

// Upstream paths for the Auto Editor app: /auto-editor-app/* maps to
// upstream /*, and /auto-editor-app (no trailing slash) maps to upstream /.
function autoEditorUpstreamPath(pathname, search) {
  if (pathname === "/auto-editor-app" || pathname === "/auto-editor-app/") return "/" + search;
  if (pathname.startsWith("/auto-editor-app/")) return pathname.slice("/auto-editor-app".length) + search;
  return null;
}

const loginSaver = createLoginSaver({ databaseUrl: process.env.DATABASE_URL, sessionSecret: process.env.SESSION_SECRET });
const scheduleReminder = createScheduleReminder({ databaseUrl: process.env.DATABASE_URL, sessionSecret: process.env.SESSION_SECRET });
const orderNotes = createOrderNotes({ databaseUrl: process.env.DATABASE_URL, sessionSecret: process.env.SESSION_SECRET });
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname.startsWith("/api/schedule-reminder")) { scheduleReminder.handle(req, res, url).catch((e) => { console.error("schedule-reminder", e); if (!res.headersSent) { res.writeHead(500, {"content-type":"application/json"}); } res.end(JSON.stringify({error:"Schedule server error"})); }); return; }
  if (url.pathname.startsWith("/api/order-notes")) { orderNotes.handle(req, res, url).catch((e) => { console.error("order-notes", e); if (!res.headersSent) { res.writeHead(500, {"content-type":"application/json"}); } res.end(JSON.stringify({error:"Order notes server error"})); }); return; }
  if (url.pathname.startsWith("/api/login-saver/")) { loginSaver.handle(req, res, url).catch((e) => { console.error("login-saver", e); if (!res.headersSent) { res.writeHead(500); } res.end(); }); return; }
  if (url.pathname.startsWith("/api/") || url.pathname === "/api") {
    const proxy = http.request({ host: "127.0.0.1", port: API_PORT, path: url.pathname + url.search, method: req.method, headers: { ...req.headers, host: `127.0.0.1:${API_PORT}` } }, (pres) => {
      res.writeHead(pres.statusCode, pres.headers);
      pres.pipe(res);
    });
    proxy.on("error", (e) => { res.writeHead(502); res.end("API server not reachable: " + e.message); });
    req.pipe(proxy);
    return;
  }
  const upstreamPath = slotsUpstreamPath(req, url.pathname, url.search);
  if (upstreamPath !== null) {
    proxySlots(req, res, upstreamPath);
    return;
  }
  const autoEditorPath = autoEditorUpstreamPath(url.pathname, url.search);
  if (autoEditorPath !== null) {
    proxyAutoEditor(req, res, autoEditorPath);
    return;
  }
  let p = path.join(ROOT, url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname));
  if (!p.startsWith(ROOT)) { res.writeHead(403); res.end(); return; }
  if (!fs.existsSync(p) || fs.statSync(p).isDirectory()) p = path.join(ROOT, "index.html"); // SPA fallback
  // Cache policy (2026-12-04 fix): the app shell must NEVER be served stale —
  // browsers kept an old bundle for days and Storage looked broken after a
  // deploy. index.html / sw.js / manifest.json are always revalidated;
  // content-hashed /assets/* files are immutable for a year.
  const cacheControlFor = (file) => {
    if (file.endsWith("/index.html") || file.endsWith("/sw.js") || file.endsWith("/manifest.json")) return "no-cache, no-store, must-revalidate";
    if (file.includes("/assets/")) return "public, max-age=31536000, immutable";
    return "no-cache";
  };
  const cc = cacheControlFor(p);
  // Static files (incl. /uploads/* for Editors & Updates files).
  // Range requests are honoured so tutorial videos can stream/seek.
  const size = fs.statSync(p).size;
  const range = req.headers.range;
  if (range && /^\s*bytes=(\d*)-(\d*)\s*$/.test(range)) {
    const [, startS, endS] = range.match(/^\s*bytes=(\d*)-(\d*)\s*$/);
    const start = startS ? Number(startS) : 0;
    const end = endS ? Math.min(Number(endS), size - 1) : size - 1;
    if (start >= size || end < start) { res.writeHead(416, { "content-range": `bytes */${size}` }); res.end(); return; }
    res.writeHead(206, { "content-type": MIME[path.extname(p)] || "application/octet-stream", "content-range": `bytes ${start}-${end}/${size}`, "accept-ranges": "bytes", "content-length": end - start + 1, "cache-control": cc, "permissions-policy": "camera=(self), microphone=(self)" });
    fs.createReadStream(p, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { "content-type": MIME[path.extname(p)] || "application/octet-stream", "accept-ranges": "bytes", "content-length": size, "cache-control": cc, "permissions-policy": "camera=(self), microphone=(self)" });
  fs.createReadStream(p).pipe(res);
});
server.on("upgrade", (req, socket, head) => { loginSaver.handleUpgrade(req, socket, head).then((handled) => { if (!handled) socket.destroy(); }).catch(() => socket.destroy()); });
server.listen(PORT, "0.0.0.0", () => console.log(`A4CHAND V2 running at http://localhost:${PORT}  (API on ${API_PORT})`));
