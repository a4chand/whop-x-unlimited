// Chat V2 WebRTC two-peer test — REAL signalling API + REAL media.
// Spins the real api-server/index.mjs against a FRESH local Postgres DB
// (same setup as test/chat-v2-backend-test.mjs), creates two users + a DM
// + a video call through the API, then opens TWO headless-Chrome pages
// (caller + callee, fake camera/mic) that run the SAME call logic as
// chat-v2/app.js — persistent remote MediaStream, dedicated remote
// <audio> + <video> with play(), ICE candidates QUEUED until the remote
// description is applied — and proves a remote AUDIO track and a remote
// VIDEO track arrive on BOTH sides and attach to PLAYING elements.
// KNOWN VM LIMIT (honest): ICE TRANSPORT cannot complete in this VM —
// UDP connectivity checks fail even for two local RTCPeerConnections with
// NO STUN at all (verified in /tmp/webrtc-debug7.mjs: ice stays
// "checking", gathering never completes, no 127.0.0.1 candidate is ever
// gathered). So this test proves signalling + track arrival + attach +
// play + the ICE queue, and REPORTS the ICE state instead of asserting
// "connected" — on a real phone / network the same code path is what
// lets ICE connect (candidates are no longer dropped before the remote
// description). Do NOT claim this test proves end-to-end media flow.
// Run: cd ~/workspace/zip-to-app/panel-repo && node test/chat-v2-webrtc-test.mjs
// Needs: local Postgres 16 + passwordless `sudo -n -u postgres` (as in
// this VM), puppeteer-core (installed at /tmp/pptr-test/node_modules) and
// headless Chrome under ~/.cache/puppeteer.
import { spawn, execSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
let puppeteer;
try { puppeteer = require("puppeteer-core"); }
catch { puppeteer = require("/tmp/pptr-test/node_modules/puppeteer-core"); }

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = process.env.CHATV2_WEBRTC_PORT || "5005";
const HARNESS_PORT = process.env.CHATV2_HARNESS_PORT || "5006";
const BASE = `http://localhost:${PORT}`;
const DB = "a4chand_chatv2_webrtc_test";
const ROLE = "chatv2webrtc";
const PASSWORD = randomBytes(12).toString("hex");
const LOG = "/tmp/chatv2-webrtc-test-server.log";
let pass = 0, fail = 0;
function check(name, ok, extra = "") {
  if (ok) { pass++; console.log(`PASS  ${name}`); }
  else { fail++; console.log(`FAIL  ${name} ${extra}`); }
}
function psql(db, sql) {
  execSync(`sudo -n -u postgres psql ${db ? `-d ${db}` : ""} -v ON_ERROR_STOP=1`, { input: sql, stdio: ["pipe", "pipe", "pipe"] });
}
function sh(cmd) { execSync(cmd, { stdio: "pipe" }); }

let child = null, harness = null, browser = null;
const cleanup = () => {
  try { browser?.close(); } catch {}
  try { harness?.close(); } catch {}
  try { child?.kill("SIGTERM"); } catch {}
  try { sh(`sudo -n -u postgres dropdb --if-exists ${DB}`); } catch {}
  try { sh(`sudo -n -u postgres dropuser --if-exists ${ROLE}`); } catch {}
};
process.on("exit", cleanup);
process.on("SIGINT", () => process.exit(130));

// ---------- (0) fresh test DB + API server ----------
try {
  try { psql(null, `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='a4chand_panel_test' AND pid <> pg_backend_pid()`); } catch {}
  sh(`sudo -n -u postgres dropdb --if-exists ${DB}`);
  sh(`sudo -n -u postgres dropuser --if-exists ${ROLE}`);
  sh(`sudo -n -u postgres psql -v ON_ERROR_STOP=1 -c "CREATE ROLE ${ROLE} LOGIN PASSWORD '${PASSWORD}'"`);
  sh(`sudo -n -u postgres createdb -T a4chand_panel_test -O ${ROLE} ${DB}`);
  psql(DB, `DO $$ DECLARE r record; BEGIN
    FOR r IN SELECT tablename FROM pg_tables WHERE schemaname='public' LOOP
      EXECUTE 'ALTER TABLE public.' || quote_ident(r.tablename) || ' OWNER TO ${ROLE}';
    END LOOP;
    FOR r IN SELECT sequence_name FROM information_schema.sequences WHERE sequence_schema='public' LOOP
      EXECUTE 'ALTER SEQUENCE public.' || quote_ident(r.sequence_name) || ' OWNER TO ${ROLE}';
    END LOOP;
  END $$;`);
  psql(DB, `GRANT CREATE ON SCHEMA public TO ${ROLE}`);
  console.log("test DB ready:", DB);
} catch (err) {
  console.error("FATAL: could not prepare test DB:", err.message);
  process.exit(2);
}
const logStream = fs.createWriteStream(LOG, { flags: "w" });
child = spawn("node", ["api-server/index.mjs"], {
  cwd: REPO,
  env: { ...process.env, DATABASE_URL: `postgresql://${ROLE}:${PASSWORD}@127.0.0.1:5432/${DB}`, PORT, SESSION_SECRET: "chatv2-webrtc-test-secret" },
  stdio: ["ignore", "pipe", "pipe"],
});
child.stdout.pipe(logStream);
child.stderr.pipe(logStream);

async function req(method, path, token, body) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (body !== undefined) { headers["Content-Type"] = "application/json"; payload = JSON.stringify(body); }
  const res = await fetch(BASE + path, { method, headers, body: payload });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}
async function login(email) {
  const r = await req("POST", "/api/auth/login", null, { email, password: "testpass123" });
  if (r.status !== 200 || !r.json?.token) throw new Error(`login ${email} failed: ${r.status} ${r.text.slice(0, 200)}`);
  return { token: r.json.token, user: r.json.user };
}

let up = false;
for (let i = 0; i < 60; i++) {
  try { const r = await fetch(BASE + "/api/healthz"); if (r.status === 200) { up = true; break; } } catch {}
  await new Promise((r) => setTimeout(r, 500));
}
check("(0) API server up on test DB", up);
if (!up) { console.log(fs.readFileSync(LOG, "utf8").slice(-3000)); process.exit(1); }

const admin = await login("aymen4chand@gmail.com");
const u1 = await login("user1@test.local");
let r = await req("POST", "/api/chat-v2/conversations", admin.token, { username: "Test User 1" });
const dmId = r.json?.id;
check("(0) DM created for the call", r.status === 201 && dmId, `got ${r.status}`);
r = await req("POST", "/api/chat-v2/calls", admin.token, { conversationId: dmId, kind: "video" });
const callId = r.json?.id;
check("(0) video call invite 201 via real API", r.status === 201 && r.json?.ringing === true, `got ${r.status} ${r.text.slice(0, 160)}`);

// ---------- (1) harness page: mirrors chat-v2/app.js call logic ----------
// The functions below are the same logic as app.js makeCallPc /
// queueOrAddIce / flushPendingIce / ontrack (persistent remote MediaStream,
// dedicated remote <audio>, play() on both elements, ICE queued until the
// remote description is applied) — copied here so the two-peer flow can
// run standalone in a page; the frontend test asserts the same identifiers
// exist in chat-v2/app.js itself.
const HARNESS_HTML = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>webrtc harness</title></head><body>
<audio id="call-remote-audio" autoplay playsinline></audio>
<video id="call-remote-video" autoplay playsinline></video>
<video id="call-local-video" autoplay playsinline muted></video>
<div id="result">PENDING</div>
<script>
(function () {
  var params = new URLSearchParams(location.search);
  var role = params.get("role"), callId = params.get("callId"), token = params.get("token");
  var STUN = { iceServers: [{ urls: "stun:stun.l.google.com:19302" }, { urls: "stun:stun1.l.google.com:19302" }] };
  var pc = null, remoteStream = null, remoteDescReady = false, remoteDescSet = false, pendingIce = [], appliedIce = 0;
  var queuedBeforeReady = 0, result = { role: role, queueSelfTest: false };
  function api(path, opts) {
    return fetch(path, Object.assign({ headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" } }, opts || {}))
      .then(function (res) { return res.json().catch(function () { return null; }); });
  }
  function queueOrAddIce(candidate) {
    if (!pc || !candidate) return;
    if (!remoteDescReady) { queuedBeforeReady++; pendingIce.push(candidate); return; }
    try { pc.addIceCandidate(new RTCIceCandidate(candidate)); } catch (e) {}
  }
  function flushPendingIce() {
    if (!pc || !remoteDescReady) return;
    var q = pendingIce; pendingIce = [];
    q.forEach(function (c) { try { pc.addIceCandidate(new RTCIceCandidate(c)); } catch (e) {} });
  }
  function drainRemoteIce(sig) {
    if (!pc || !sig || !Array.isArray(sig.ice)) return;
    for (var i = appliedIce; i < sig.ice.length; i++) {
      var item = sig.ice[i];
      if (item && item.candidate) queueOrAddIce(item.candidate);
    }
    appliedIce = sig.ice.length;
  }
  function makePc() {
    var peer = new RTCPeerConnection(STUN);
    peer.onicecandidate = function (ev) {
      if (ev.candidate) api("/api/chat-v2/calls/" + callId + "/ice", { method: "POST", body: JSON.stringify({ candidate: ev.candidate }) });
    };
    peer.ontrack = function (ev) {
      if (!remoteStream) {
        remoteStream = new MediaStream();
        document.getElementById("call-remote-audio").srcObject = remoteStream;
        document.getElementById("call-remote-video").srcObject = remoteStream;
      }
      var add = function (t) {
        try { if (!remoteStream.getTracks().some(function (x) { return x.id === t.id; })) remoteStream.addTrack(t); } catch (e) {}
      };
      if (ev.track) add(ev.track);
      if (ev.streams && ev.streams[0]) ev.streams[0].getTracks().forEach(add);
      var ra = document.getElementById("call-remote-audio");
      var pa = ra.play(); if (pa && pa.catch) pa.catch(function () {});
      if (remoteStream.getVideoTracks().length) {
        var rv = document.getElementById("call-remote-video");
        rv.classList.remove("hidden");
        var pv = rv.play(); if (pv && pv.catch) pv.catch(function () {});
      }
    };
    return peer;
  }
  function checkReady() {
    if (!pc || !remoteStream) return;
    var ra = document.getElementById("call-remote-audio");
    var rv = document.getElementById("call-remote-video");
    var audioTracks = remoteStream.getAudioTracks().length;
    var videoTracks = remoteStream.getVideoTracks().length;
    var ice = pc.iceConnectionState;
    // READY = remote tracks arrived AND attached to playing elements.
    // ICE "connected" is NOT required here: this VM cannot complete ICE
    // transport at all (see file header), so requiring it would fail a
    // correct implementation for an environment reason. The ice state is
    // still reported in the result for the log.
    if (audioTracks > 0 && videoTracks > 0 && !ra.paused && !rv.paused) {
      result.ice = ice; result.audioTracks = audioTracks; result.videoTracks = videoTracks;
      result.audioPlaying = !ra.paused; result.videoPlaying = !rv.paused;
      result.videoReadyState = rv.readyState; result.queuedBeforeReady = queuedBeforeReady;
      document.getElementById("result").textContent = "READY " + JSON.stringify(result);
      document.title = "READY";
    }
  }
  // Deterministic queue self-test: a candidate queued BEFORE the remote
  // description must be held, then drained once it is applied.
  function queueSelfTest() {
    var tmp = new RTCPeerConnection(STUN);
    var savedPc = pc, savedReady = remoteDescReady;
    pc = tmp; remoteDescReady = false; pendingIce = [];
    queueOrAddIce({ candidate: "candidate:1 1 udp 1 127.0.0.1 9 typ host", sdpMid: "0", sdpMLineIndex: 0 });
    var held = pendingIce.length === 1;
    remoteDescReady = true; flushPendingIce();
    result.queueSelfTest = held && pendingIce.length === 0;
    pc = savedPc; remoteDescReady = savedReady; pendingIce = [];
    try { tmp.close(); } catch (e) {}
  }
  queueSelfTest();
  navigator.mediaDevices.getUserMedia({ audio: true, video: true }).then(function (stream) {
    var lv = document.getElementById("call-local-video");
    lv.srcObject = stream; lv.play().catch(function () {});
    pc = makePc();
    stream.getTracks().forEach(function (t) { pc.addTrack(t, stream); });
    if (role === "caller") {
      return pc.createOffer().then(function (offer) {
        return pc.setLocalDescription(offer).then(function () { return offer; });
      }).then(function (offer) {
        return api("/api/chat-v2/calls/" + callId + "/offer", { method: "POST", body: JSON.stringify({ sdp: offer.sdp, type: offer.type }) });
      }).then(function () {
        setInterval(function () {
          api("/api/chat-v2/calls/" + callId + "/signal").then(function (sig) {
            if (!sig) return;
            if (sig.answer && !remoteDescSet) {
              remoteDescSet = true;
              pc.setRemoteDescription(new RTCSessionDescription(sig.answer)).then(function () {
                remoteDescReady = true; flushPendingIce();
              }).catch(function () { remoteDescSet = false; });
            }
            drainRemoteIce(sig);
            checkReady();
          });
        }, 500);
      });
    }
    // callee
    var offerSeen = false;
    setInterval(function () {
      api("/api/chat-v2/calls/" + callId + "/signal").then(function (sig) {
        if (!sig) return;
        if (!offerSeen && sig.offer) {
          offerSeen = true;
          pc.setRemoteDescription(new RTCSessionDescription(sig.offer)).then(function () {
            remoteDescSet = true; remoteDescReady = true; flushPendingIce();
            return pc.createAnswer();
          }).then(function (answer) {
            return pc.setLocalDescription(answer).then(function () { return answer; });
          }).then(function (answer) {
            api("/api/chat-v2/calls/" + callId + "/answer", { method: "POST", body: JSON.stringify({ sdp: answer.sdp, type: answer.type }) });
          }).catch(function () {});
        }
        drainRemoteIce(sig);
        checkReady();
      });
    }, 500);
    setInterval(checkReady, 500);
  }).catch(function (e) {
    document.getElementById("result").textContent = "ERROR " + (e && e.message);
    document.title = "ERROR";
  });
})();
</script></body></html>`;

// Harness server: same-origin /api proxy to the real API server.
harness = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/harness") {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(HARNESS_HTML);
    return;
  }
  // /audio-test?file=<name> — loads a voice note in a real <audio> element
  // and reports whether it decodes (loadedmetadata + duration).
  if (url.pathname === "/audio-test") {
    const file = url.searchParams.get("file") || "";
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(`<!DOCTYPE html><html><body><audio id="a" src="/api/chat-v2/media/${encodeURIComponent(file)}" preload="auto"></audio><div id="result">PENDING</div><script>
      var a = document.getElementById("a");
      a.addEventListener("loadedmetadata", function () { document.getElementById("result").textContent = "READY duration=" + a.duration + " readyState=" + a.readyState; });
      a.addEventListener("error", function () { document.getElementById("result").textContent = "ERROR " + (a.error && a.error.code); });
      a.load();
    <\/script></body></html>`);
    return;
  }
  if (url.pathname.startsWith("/api/")) {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      try {
        const r = await fetch(BASE + url.pathname + url.search, {
          method: req.method,
          headers: { Authorization: req.headers.authorization || "", "Content-Type": req.headers["content-type"] || "application/json" },
          body: ["GET", "HEAD"].includes(req.method) ? undefined : Buffer.concat(chunks),
        });
        // Binary-safe: arrayBuffer, NOT text() — text() corrupts audio/video bytes.
        const buf = Buffer.from(await r.arrayBuffer());
        res.writeHead(r.status, { "Content-Type": r.headers.get("content-type") || "application/json", "Content-Length": buf.length });
        res.end(buf);
      } catch (e) { res.writeHead(502); res.end(JSON.stringify({ error: String(e) })); }
    });
    return;
  }
  res.writeHead(404); res.end("not found");
});
await new Promise((r) => harness.listen(HARNESS_PORT, "127.0.0.1", r));
console.log("harness on", HARNESS_PORT);

// ---------- (2) two headless-Chrome pages, fake camera/mic ----------
const chromeDirs = fs.readdirSync("/home/hatch/.cache/puppeteer/chrome").filter((d) => d.startsWith("linux-"));
const exe = `/home/hatch/.cache/puppeteer/chrome/${chromeDirs[0]}/chrome-linux64/chrome`;
check("(1) headless Chrome found under ~/.cache/puppeteer", fs.existsSync(exe), exe);
browser = await puppeteer.launch({
  executablePath: exe,
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"],
});
const callerPage = await browser.newPage();
const calleePage = await browser.newPage();
const harnessBase = `http://127.0.0.1:${HARNESS_PORT}/harness?callId=${callId}`;
await calleePage.goto(`${harnessBase}&role=callee&token=${encodeURIComponent(u1.token)}`, { waitUntil: "load" });
await callerPage.goto(`${harnessBase}&role=caller&token=${encodeURIComponent(admin.token)}`, { waitUntil: "load" });

async function waitReady(page, label) {
  for (let i = 0; i < 80; i++) {
    const text = await page.evaluate(() => document.getElementById("result").textContent);
    if (text.startsWith("READY")) return JSON.parse(text.slice(6));
    if (text.startsWith("ERROR")) throw new Error(`${label} harness error: ${text}`);
    await new Promise((r) => setTimeout(r, 500));
  }
  const text = await page.evaluate(() => document.getElementById("result").textContent);
  throw new Error(`${label} never READY: ${text}`);
}
let callerRes = null, calleeRes = null;
try { callerRes = await waitReady(callerPage, "caller"); } catch (e) { console.log("caller wait failed:", e.message); }
try { calleeRes = await waitReady(calleePage, "callee"); } catch (e) { console.log("callee wait failed:", e.message); }

// Signalling state via the real API (caller view): answer + ICE present.
r = await req("GET", `/api/chat-v2/calls/${callId}/signal`, admin.token);
check("(2) signalling via API: answer + ICE candidates stored", r.status === 200 && r.json?.answer?.sdp?.length > 0 && Array.isArray(r.json?.ice) && r.json.ice.length >= 2, `got ${r.status} ice=${r.json?.ice?.length}`);

check("(3) CALLER receives a remote AUDIO track", !!callerRes && callerRes.audioTracks > 0, JSON.stringify(callerRes));
check("(3) CALLER receives a remote VIDEO track", !!callerRes && callerRes.videoTracks > 0, JSON.stringify(callerRes));
check("(3) CALLER remote <audio> is PLAYING (not paused)", !!callerRes && callerRes.audioPlaying === true, JSON.stringify(callerRes));
check("(3) CALLER remote <video> is PLAYING (not paused)", !!callerRes && callerRes.videoPlaying === true, JSON.stringify(callerRes));
check("(3) CALLEE receives a remote AUDIO track", !!calleeRes && calleeRes.audioTracks > 0, JSON.stringify(calleeRes));
check("(3) CALLEE receives a remote VIDEO track", !!calleeRes && calleeRes.videoTracks > 0, JSON.stringify(calleeRes));
check("(3) CALLEE remote <audio> is PLAYING (not paused)", !!calleeRes && calleeRes.audioPlaying === true, JSON.stringify(calleeRes));
check("(3) CALLEE remote <video> is PLAYING (not paused)", !!calleeRes && calleeRes.videoPlaying === true, JSON.stringify(calleeRes));
// ICE transport: reported, not asserted — this VM cannot complete ICE
// (UDP checks fail even for two local PCs with no STUN; see header).
console.log(`NOTE  (3) ICE state in this VM: caller=${callerRes?.ice} callee=${calleeRes?.ice} (expected "checking" here — transport unverifiable in this VM, needs a real phone/network test)`);
check("(4) ICE queue self-test: candidate held before remote desc, drained after", !!callerRes && callerRes.queueSelfTest === true && !!calleeRes && calleeRes.queueSelfTest === true, `caller=${JSON.stringify(callerRes)} callee=${JSON.stringify(calleeRes)}`);

// ---------- (5) voice round-trip: real Opus WebM -> .weba -> <audio> plays ----------
// ffmpeg makes a genuine 1s Opus-in-WebM voice note (not fake bytes), the
// API must store it as .weba serving audio/webm, and a real <audio>
// element must decode it (loadedmetadata + duration ~1s).
let voiceFile = null;
try {
  execSync(`ffmpeg -y -v error -f lavfi -i "sine=frequency=440:duration=1" -c:a libopus -b:a 32k /tmp/chatv2-voice-test.webm`);
  const voiceBuf = fs.readFileSync("/tmp/chatv2-voice-test.webm");
  const fd = new FormData();
  fd.append("file", new Blob([voiceBuf], { type: "audio/webm" }), "voice.webm");
  const upRes = await fetch(BASE + "/api/chat-v2/upload", { method: "POST", headers: { Authorization: `Bearer ${u1.token}` }, body: fd });
  const upJson = await upRes.json().catch(() => null);
  check("(5) voice upload (real Opus WebM) 201 stored as .weba", upRes.status === 201 && typeof upJson?.filename === "string" && upJson.filename.endsWith(".weba"), `got ${upRes.status} ${JSON.stringify(upJson)}`);
  voiceFile = upJson?.filename || null;
  if (voiceFile) {
    try { fs.unlinkSync("/tmp/chatv2-voice-test.webm"); } catch {}
    const voiceUrl = upJson.url;
    r = await req("POST", `/api/chat-v2/conversations/${dmId}/messages`, u1.token, { body: "", mediaType: "audio", mediaUrl: voiceUrl, mediaSize: upJson.size, durationSec: 1 });
    check("(5) voice message sent with mediaSize + duration", r.status === 201 && r.json?.mediaSize === upJson.size && r.json?.durationSec === 1, `got ${r.status} ${r.text.slice(0, 160)}`);
    r = await req("GET", `/api/chat-v2/conversations/${dmId}/messages`, admin.token);
    check("(5) peer thread shows voice message with mediaUrl + mediaSize", r.status === 200 && r.json?.messages?.some((m) => m.mediaType === "audio" && m.mediaUrl === voiceUrl && m.mediaSize === upJson.size), `got ${r.status}`);
    const audioPage = await browser.newPage();
    await audioPage.goto(`http://127.0.0.1:${HARNESS_PORT}/audio-test?file=${encodeURIComponent(voiceFile)}`, { waitUntil: "load" });
    let audioRes = "PENDING";
    for (let i = 0; i < 20; i++) {
      audioRes = await audioPage.evaluate(() => document.getElementById("result").textContent);
      if (!audioRes.startsWith("PENDING")) break;
      await new Promise((rr) => setTimeout(rr, 500));
    }
    const dur = audioRes.startsWith("READY") ? parseFloat(audioRes.split("duration=")[1]) : NaN;
    check("(5) <audio> element decodes the .weba voice note (loadedmetadata, duration ~1s)", audioRes.startsWith("READY") && dur > 0.5 && dur < 2, audioRes);
    await audioPage.close();
    try { fs.unlinkSync(path.join(REPO, "uploads", "chat-v2", voiceFile)); } catch {}
  }
} catch (e) {
  check("(5) voice round-trip (ffmpeg + upload + <audio> decode)", false, String(e && e.message).slice(0, 200));
}

console.log(`\nchat-v2 webrtc test: ${pass} passed, ${fail} failed`);
try { await browser.close(); } catch {}
browser = null;
try { child.kill("SIGTERM"); } catch {}
child = null;
process.exit(fail > 0 ? 1 : 0);
