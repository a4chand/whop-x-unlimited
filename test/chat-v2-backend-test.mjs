// Chat V2 backend — local test (fetch-based, no browser, no live Neon DB).
// Spins the real api-server/index.mjs against a FRESH local Postgres DB
// (cloned from the local a4chand_panel_test schema DB) and verifies:
// exact-username search, no list-all-users endpoint, DM/group/@tag fan-out,
// channel admin-only posting, ticks sent->delivered->read, presence,
// Chat V2 unread counts, notification-bar reply, edit/delete windows,
// status, calls, push subscribe, dedupe, and that everything works with
// FCM unconfigured (pending queue is the delivery path).
// Run: cd ~/workspace/zip-to-app/panel-repo && node test/chat-v2-backend-test.mjs
// Needs: local Postgres 16 + passwordless `sudo -n -u postgres` (as in this VM).
import { spawn, execSync } from "node:child_process";
import { randomBytes, createHmac } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import http from "node:http";
import https from "node:https";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = process.env.CHATV2_TEST_PORT || "5003";
const BASE = process.env.PANEL_BASE || `http://localhost:${PORT}`;
const DB = "a4chand_chatv2_test";
const ROLE = "chatv2test";
const PASSWORD = randomBytes(12).toString("hex");
const LOG = "/tmp/chatv2-backend-test-server.log";
let child = null; // declared up here so cleanup() is safe even if setup fails early
let pass = 0, fail = 0;
function check(name, ok, extra = "") {
  if (ok) { pass++; console.log(`PASS  ${name}`); }
  else { fail++; console.log(`FAIL  ${name} ${extra}`); }
}
function psql(db, sql) {
  // SQL via stdin (never a -c shell string): dollar-quoting ($$) is safe.
  execSync(`sudo -n -u postgres psql ${db ? `-d ${db}` : ""} -v ON_ERROR_STOP=1`, { input: sql, stdio: ["pipe", "pipe", "pipe"] });
}
function sh(cmd) {
  execSync(cmd, { stdio: "pipe" });
}

// ---------- (0) fresh test DB ----------
try {
  try { psql(null, `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='a4chand_panel_test' AND pid <> pg_backend_pid()`); } catch {}
  sh(`sudo -n -u postgres dropdb --if-exists ${DB}`);
  sh(`sudo -n -u postgres dropuser --if-exists ${ROLE}`);
  sh(`sudo -n -u postgres psql -v ON_ERROR_STOP=1 -c "CREATE ROLE ${ROLE} LOGIN PASSWORD '${PASSWORD}'"`);
  sh(`sudo -n -u postgres createdb -T a4chand_panel_test -O ${ROLE} ${DB}`);
  // Give the test role ownership of ONLY the tables/sequences inside the
  // fresh test DB. NEVER use REASSIGN OWNED: it also reassigns ownership of
  // the a4chand / a4chand_panel_test databases themselves (seen 2026-11-29,
  // fixed by ALTER DATABASE ... OWNER TO a4chand).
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

// ---------- (0b) spawn the API server (no FCM env on purpose) ----------
// Mock Google (drive-upload-mock-google.mjs) backs the Drive-media sections
// (ad/af): the server points its Drive client at it via env, so no test
// phones home. u1 gets a drive_accounts row below; u2 stays Drive-less to
// prove the no-Drive 400.
const MOCK_PORT = process.env.CHATV2_MOCK_PORT || "19104";
const MOCK = `http://127.0.0.1:${MOCK_PORT}`;
let mock = null;
try {
  mock = spawn("node", ["test/drive-upload-mock-google.mjs"], { cwd: REPO, env: { ...process.env, MOCK_PORT }, stdio: ["ignore", "pipe", "pipe"] });
  mock.stdout.pipe(fs.createWriteStream("/tmp/chatv2-backend-test-mock.log", { flags: "w" }));
  mock.stderr.pipe(fs.createWriteStream("/tmp/chatv2-backend-test-mock.log", { flags: "a" }));
} catch (err) { console.error("FATAL: could not spawn mock Google:", err.message); process.exit(2); }
const logStream = fs.createWriteStream(LOG, { flags: "w" });
child = spawn("node", ["api-server/index.mjs"], {
  cwd: REPO,
  env: {
    ...process.env,
    DATABASE_URL: `postgresql://${ROLE}:${PASSWORD}@127.0.0.1:5432/${DB}`,
    PORT,
    SESSION_SECRET: "chatv2-test-secret",
    GOOGLE_DRIVE_CLIENT_ID: "test-client-id",
    GOOGLE_DRIVE_CLIENT_SECRET: "test-client-secret",
    GOOGLE_TOKEN_URL: `${MOCK}/token`,
    GOOGLE_DRIVE_API_BASE: `${MOCK}/drive/v3`,
    GOOGLE_DRIVE_UPLOAD_BASE: `${MOCK}/upload/drive/v3`,
  },
  stdio: ["ignore", "pipe", "pipe"],
});
child.stdout.pipe(logStream);
child.stderr.pipe(logStream);
const uploadedFiles = []; // chat-v2 media files created by section (y); removed in cleanup
const cleanup = () => {
  try { child.kill("SIGTERM"); } catch {}
  try { mock.kill("SIGTERM"); } catch {}
  for (const f of uploadedFiles) { try { fs.unlinkSync(path.join(REPO, "uploads", "chat-v2", f)); } catch {} }
  try { sh(`sudo -n -u postgres dropdb --if-exists ${DB}`); } catch {}
  try { sh(`sudo -n -u postgres dropuser --if-exists ${ROLE}`); } catch {}
};
process.on("exit", cleanup);
process.on("SIGINT", () => process.exit(130));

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
async function notifs(token) {
  const r = await req("GET", "/api/notifications", token);
  if (r.status !== 200) throw new Error(`GET notifications failed: ${r.status} ${r.text}`);
  return r.json;
}
async function reqForm(path, token, blob, filename) {
  const fd = new FormData();
  fd.append("file", blob, filename);
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method: "POST", headers, body: fd });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}
async function reqRaw(path, token) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { headers });
  return { status: res.status, text: await res.text(), type: res.headers.get("content-type") };
}
const countKind = (list, kind, refId) => list.notifications.filter((n) => n.kind === kind && (refId === undefined || n.refId === refId)).length;

let up = false;
for (let i = 0; i < 60; i++) {
  try {
    const r = await fetch(BASE + "/api/healthz");
    if (r.status === 200) { up = true; break; }
  } catch {}
  await new Promise((r) => setTimeout(r, 500));
}
check("(0) API server up on test DB", up);
if (!up) { console.log("server log tail:"); try { console.log(fs.readFileSync(LOG, "utf8").slice(-3000)); } catch {} process.exit(1); }

const admin = await login("aymen4chand@gmail.com");
const u1 = await login("user1@test.local");
const u2 = await login("user2@test.local");
console.log(`logged in: admin id=${admin.user.id}, user1 id=${u1.user.id}, user2 id=${u2.user.id}`);
// Drive account for u1 only (mock Google tokens): u2 stays Drive-less to
// prove the no-Drive 400. ensureDriveTables ran at server boot, so the
// table exists on the fresh test DB.
const farFuture = new Date(Date.now() + 3600e3 * 24).toISOString();
psql(DB, `INSERT INTO "drive_accounts" ("user_id","drive_email","refresh_token","access_token","access_token_expires_at","label","is_default","created_at","updated_at") VALUES (${u1.user.id},'test@example.com','mock-refresh','mock-access','${farFuture}','test@example.com',true,now(),now())`);
async function mockLog() { const j = await (await fetch(`${MOCK}/__log`)).json(); return j.log; }
async function mockSetMode(m) { await fetch(`${MOCK}/__control`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode: m }) }); await fetch(`${MOCK}/__reset`, { method: "POST" }); }
async function reqDriveSmall(folder, token, blob, filename) {
  const fd = new FormData();
  fd.append("folder", folder);
  fd.append("file", blob, filename);
  const res = await fetch(BASE + "/api/drive/upload-small", { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: fd });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}

// ---------- (a) /me: username IS the panel name ----------
let r = await req("GET", "/api/chat-v2/me", admin.token);
check("(a) GET /me: username = panel name", r.status === 200 && r.json?.username === "A4CHAND Admin" && r.json?.isMainAdmin === true, `got ${r.status} ${r.text.slice(0, 160)}`);
r = await req("GET", "/api/chat-v2/me", null);
check("(a) GET /me without token: 401", r.status === 401, `got ${r.status}`);

// ---------- (b) exact-username search only ----------
r = await req("GET", "/api/chat-v2/search?username=Test%20User%201", admin.token);
check("(b) search exact name finds one user", r.status === 200 && r.json?.user?.id === u1.user.id && !Array.isArray(r.json?.user), `got ${r.status} ${r.text.slice(0, 160)}`);
r = await req("GET", "/api/chat-v2/search?username=test%20user%201", admin.token);
check("(b) search is case-insensitive", r.status === 200 && r.json?.user?.id === u1.user.id);
r = await req("GET", "/api/chat-v2/search?username=user1", admin.token);
check("(b) search by email local-part finds user", r.status === 200 && r.json?.user?.id === u1.user.id);
r = await req("GET", "/api/chat-v2/search?username=Test%20User", admin.token);
check("(b) search partial name returns nothing", r.status === 200 && r.json?.user === null, `got ${JSON.stringify(r.json)}`);
r = await req("GET", "/api/chat-v2/search?username=nobody", admin.token);
check("(b) search unknown returns nothing", r.status === 200 && r.json?.user === null);
r = await req("GET", "/api/chat-v2/search", admin.token);
check("(b) search without username: 400", r.status === 400, `got ${r.status}`);
r = await req("GET", "/api/chat-v2/users", admin.token);
check("(b) no list-all-users endpoint under chat-v2 (404)", r.status === 404, `got ${r.status}`);

// ---------- (c) DM + recipient-only notification + unread ----------
r = await req("POST", "/api/chat-v2/conversations", admin.token, { username: "Test User 1" });
check("(c) DM create 201", r.status === 201 && r.json?.id, `got ${r.status} ${r.text.slice(0, 200)}`);
const dmId = r.json?.id;
r = await req("POST", "/api/chat-v2/conversations", admin.token, { username: "Test User 1" });
check("(c) DM re-create returns same conversation (dedupe)", r.status === 200 && r.json?.id === dmId, `got ${r.status} id=${r.json?.id}`);
r = await req("POST", "/api/chat-v2/conversations", admin.token, { username: "Test User 1" });
const dmAgain = r.json?.id === dmId;
check("(c) DM create is idempotent", dmAgain);
r = await req("POST", "/api/chat-v2/conversations", admin.token, { username: "Ghost User" });
check("(c) DM to unknown user: 404", r.status === 404, `got ${r.status}`);
r = await req("POST", `/api/chat-v2/conversations/${dmId}/messages`, admin.token, { body: "Hello from admin DM" });
check("(c) DM send 201, status sent", r.status === 201 && r.json?.status === "sent", `got ${r.status} ${r.text.slice(0, 200)}`);
const dmMsgId = r.json?.id;
let [n1, n2, na] = [await notifs(u1.token), await notifs(u2.token), await notifs(admin.token)];
check("(c) DM: recipient-only notification", countKind(n1, "chat_v2_message", dmId) === 1 && countKind(n2, "chat_v2_message", dmId) === 0 && countKind(na, "chat_v2_message", dmId) === 0, `u1=${countKind(n1, "chat_v2_message", dmId)} u2=${countKind(n2, "chat_v2_message", dmId)} admin=${countKind(na, "chat_v2_message", dmId)}`);
r = await req("GET", "/api/chat-v2/unread", u1.token);
check("(c) unread: recipient 1, sender 0", r.status === 200 && r.json?.totalUnread === 1 && r.json?.conversations?.[0]?.conversationId === dmId, `got ${JSON.stringify(r.json)}`);
r = await req("GET", "/api/chat-v2/unread", admin.token);
check("(c) unread: sender total 0", r.status === 200 && r.json?.totalUnread === 0, `got ${JSON.stringify(r.json)}`);
r = await req("GET", "/api/notifications/unread-by-section", admin.token);
check("(c) panel-section badge endpoint NOT added (404)", r.status === 404, `got ${r.status}`);

// ---------- (d) ticks: sent -> delivered (foreground fetch / ack) -> read (blue) ----------
// user2 never heartbeats: offline. Admin sends, sees 'sent'; user2 fetches
// (foreground, ?deliver=1), admin then sees 'delivered'; user2 marks read,
// admin sees 'read'. A PLAIN fetch (no ?deliver=1) does NOT deliver — see (d2).
r = await req("POST", "/api/chat-v2/conversations", admin.token, { username: "Test User 2" });
const dm2Id = r.json?.id;
await req("POST", `/api/chat-v2/conversations/${dm2Id}/messages`, admin.token, { body: "Tick test" });
r = await req("GET", `/api/chat-v2/conversations/${dm2Id}/messages`, admin.token);
check("(d) tick: sent while recipient offline", r.status === 200 && r.json?.messages?.[0]?.status === "sent", `got ${JSON.stringify(r.json?.messages?.map((m) => m.status))}`);
await req("GET", `/api/chat-v2/conversations/${dm2Id}/messages?deliver=1`, u2.token);
r = await req("GET", `/api/chat-v2/conversations/${dm2Id}/messages`, admin.token);
check("(d) tick: delivered after recipient foreground fetches (?deliver=1)", r.json?.messages?.[0]?.status === "delivered", `got ${JSON.stringify(r.json?.messages?.map((m) => m.status))}`);
r = await req("POST", `/api/chat-v2/conversations/${dm2Id}/read`, u2.token);
check("(d) mark read 200", r.status === 200, `got ${r.status}`);
r = await req("GET", `/api/chat-v2/conversations/${dm2Id}/messages`, admin.token);
check("(d) tick: read (blue) after recipient marks read", r.json?.messages?.[0]?.status === "read", `got ${JSON.stringify(r.json?.messages?.map((m) => m.status))}`);
r = await req("GET", "/api/chat-v2/unread", u2.token);
check("(d) unread cleared after read", r.json?.totalUnread === 0, `got ${JSON.stringify(r.json)}`);
// Delivered must NOT come from merely being online: heartbeat alone must
// leave the tick at "sent" — only an actual fetch delivers. (This was the
// false double-tick bug: senders saw double ticks for users who never
// received anything, because "online" counted as delivered.)
await req("POST", "/api/chat-v2/presence/heartbeat", u1.token);
await req("POST", `/api/chat-v2/conversations/${dmId}/messages`, admin.token, { body: "online-only tick test" });
r = await req("GET", `/api/chat-v2/conversations/${dmId}/messages`, admin.token);
const lastMsg = r.json?.messages?.[r.json.messages.length - 1];
check("(d) tick: still SENT after recipient heartbeat only (online != delivered)", lastMsg?.status === "sent", `got ${JSON.stringify(r.json?.messages?.map((m) => m.status))}`);

// ---------- (d2) ticks: delivery is an EXPLICIT ack, never any fetch ----------
// A plain GET (background/hidden fetch, no ?deliver=1) must NOT flip the
// tick — that was the false double-tick bug live (recipient "offline" yet
// double tick, because a background poll fetched). Only ?deliver=1 (a
// foreground fetch) or POST .../delivered (notification reached the
// device) flips sent -> delivered.
await req("POST", `/api/chat-v2/conversations/${dmId}/messages`, admin.token, { body: "ack-only tick test" });
r = await req("GET", `/api/chat-v2/conversations/${dmId}/messages`, u1.token);
check("(d2) tick: plain GET by recipient does NOT deliver (read-only)", r.json?.messages?.[r.json.messages.length - 1]?.status === "sent", `got ${JSON.stringify(r.json?.messages?.map((m) => m.status))}`);
r = await req("GET", `/api/chat-v2/conversations/${dmId}/messages`, admin.token);
check("(d2) tick: still SENT for sender after recipient plain GET", r.json?.messages?.[r.json.messages.length - 1]?.status === "sent", `got ${JSON.stringify(r.json?.messages?.map((m) => m.status))}`);
r = await req("POST", `/api/chat-v2/conversations/${dmId}/delivered`, u2.token, {});
check("(d2) tick: POST delivered by non-member: 403", r.status === 403, `got ${r.status}`);
r = await req("POST", `/api/chat-v2/conversations/${dmId}/delivered`, u1.token, {});
check("(d2) tick: POST delivered 200 + count >= 1 (acks ALL pending sent in the chat)", r.status === 200 && r.json?.deliveredCount >= 1, `got ${r.status} ${r.text.slice(0, 160)}`);
r = await req("GET", `/api/chat-v2/conversations/${dmId}/messages`, admin.token);
check("(d2) tick: delivered after explicit ack (notification reached device)", r.json?.messages?.[r.json.messages.length - 1]?.status === "delivered", `got ${JSON.stringify(r.json?.messages?.map((m) => m.status))}`);
r = await req("POST", `/api/chat-v2/conversations/${dmId}/delivered`, u1.token, {});
check("(d2) tick: delivered ack is idempotent (2nd ack count 0)", r.status === 200 && r.json?.deliveredCount === 0, `got ${r.status} ${r.text.slice(0, 160)}`);
await req("POST", `/api/chat-v2/conversations/${dmId}/messages`, admin.token, { body: "foreground fetch test" });
r = await req("GET", `/api/chat-v2/conversations/${dmId}/messages?deliver=1`, u1.token);
r = await req("GET", `/api/chat-v2/conversations/${dmId}/messages`, admin.token);
check("(d2) tick: delivered after foreground fetch (?deliver=1)", r.json?.messages?.[r.json.messages.length - 1]?.status === "delivered", `got ${JSON.stringify(r.json?.messages?.map((m) => m.status))}`);
r = await req("POST", "/api/chat-v2/conversations/999999/delivered", u1.token, {});
check("(d2) tick: POST delivered to unknown conversation: 404", r.status === 404, `got ${r.status}`);

// ---------- (d3) typing: bulk endpoint for the chat-list preview ----------
r = await req("POST", `/api/chat-v2/conversations/${dmId}/typing`, u1.token, { state: "typing" });
r = await req("GET", "/api/chat-v2/typing", admin.token);
check("(d3) typing: bulk endpoint shows live typing with conversationId", r.status === 200 && r.json?.typing?.some((t) => t.conversationId === dmId && t.userId === u1.user.id && t.state === "typing"), `got ${r.status} ${r.text.slice(0, 200)}`);
r = await req("GET", "/api/chat-v2/typing", u1.token);
check("(d3) typing: bulk endpoint hides my own typing state", r.status === 200 && Array.isArray(r.json?.typing) && r.json.typing.length === 0, `got ${JSON.stringify(r.json)}`);
r = await req("POST", `/api/chat-v2/conversations/${dmId}/typing`, u1.token, { state: "none" });
r = await req("GET", "/api/chat-v2/typing", admin.token);
check("(d3) typing: bulk endpoint clears after none", r.status === 200 && Array.isArray(r.json?.typing) && r.json.typing.length === 0, `got ${JSON.stringify(r.json)}`);

// ---------- (e) presence ----------
r = await req("POST", "/api/chat-v2/presence/heartbeat", u1.token);
check("(e) heartbeat 200", r.status === 200 && r.json?.isOnline === true, `got ${r.status} ${r.text.slice(0, 120)}`);
r = await req("GET", `/api/chat-v2/presence/${u1.user.id}`, admin.token);
const lastSeenMs = r.json?.lastSeen ? Date.now() - new Date(r.json.lastSeen).getTime() : 1e9;
check("(e) presence: last_seen within seconds + online", r.status === 200 && r.json?.isOnline === true && lastSeenMs < 10000, `got ${JSON.stringify(r.json)} ageMs=${lastSeenMs}`);
r = await req("GET", `/api/chat-v2/presence/${admin.user.id}`, u1.token);
check("(e) presence: no heartbeat -> offline", r.status === 200 && r.json?.isOnline === false, `got ${JSON.stringify(r.json)}`);

// ---------- (f) group + @tag fan-out (ALL members; tags are highlight-only) ----------
r = await req("POST", "/api/chat-v2/conversations", admin.token, { type: "group", title: "Test Group", usernames: ["Test User 1", "Test User 2"] });
check("(f) group create 201", r.status === 201 && r.json?.type === "group", `got ${r.status} ${r.text.slice(0, 200)}`);
const groupId = r.json?.id;
const before1 = (await notifs(u1.token)).notifications.filter((n) => n.kind === "chat_v2_message" && n.refId === groupId).length;
const before2 = (await notifs(u2.token)).notifications.filter((n) => n.kind === "chat_v2_message" && n.refId === groupId).length;
r = await req("POST", `/api/chat-v2/conversations/${groupId}/messages`, admin.token, { body: "Hello group" });
check("(f) group send 201", r.status === 201, `got ${r.status}`);
n1 = await notifs(u1.token); n2 = await notifs(u2.token);
check("(f) group send: both members notified", countKind(n1, "chat_v2_message", groupId) === before1 + 1 && countKind(n2, "chat_v2_message", groupId) === before2 + 1);
r = await req("POST", `/api/chat-v2/conversations/${groupId}/messages`, admin.token, { body: "Hi @Test User 2, this is for you" });
check("(f) @tag send 201", r.status === 201, `got ${r.status}`);
n1 = await notifs(u1.token); n2 = await notifs(u2.token);
// (2026-12-06, user order): @tags are a highlight only — a tagged group
// message still notifies EVERY member, never just the tagged one.
check("(f) @tag: ALL members still notified", countKind(n1, "chat_v2_message", groupId) === before1 + 2 && countKind(n2, "chat_v2_message", groupId) === before2 + 2, `u1=${countKind(n1, "chat_v2_message", groupId)} u2=${countKind(n2, "chat_v2_message", groupId)}`);

// ---------- (g) notification-bar reply ----------
n1 = await notifs(u1.token);
const dmNotif = n1.notifications.find((n) => n.kind === "chat_v2_message" && n.refId === dmId && !n.isRead);
check("(g) reply: unread DM notification exists", !!dmNotif, `found=${n1.notifications.filter((n) => n.kind === "chat_v2_message" && n.refId === dmId).length}`);
r = await req("POST", "/api/chat-v2/messages/reply", u1.token, { conversationId: dmId, notificationId: dmNotif?.id, body: "Reply from the notification bar" });
check("(g) reply endpoint 201", r.status === 201 && r.json?.body === "Reply from the notification bar", `got ${r.status} ${r.text.slice(0, 200)}`);
n1 = await notifs(u1.token);
const marked = n1.notifications.find((n) => n.id === dmNotif?.id);
check("(g) reply: original notification marked read", marked?.isRead === true, `isRead=${marked?.isRead}`);
na = await notifs(admin.token);
check("(g) reply: fanned out to the other side", countKind(na, "chat_v2_message", dmId) >= 1);
r = await req("GET", "/api/chat-v2/unread", admin.token);
check("(g) reply: sender now has unread 1", r.json?.totalUnread === 1, `got ${JSON.stringify(r.json)}`);
r = await req("POST", "/api/chat-v2/messages/reply", u2.token, { conversationId: dmId, notificationId: 999999, body: "I am not a member" });
check("(g) reply by non-member: 403", r.status === 403, `got ${r.status}`);
r = await req("POST", "/api/chat-v2/messages/reply", u1.token, { conversationId: dmId, notificationId: 999999, body: "Stale notification id still posts" });
check("(g) reply with unknown notification id still posts (lenient)", r.status === 201, `got ${r.status} ${r.text.slice(0, 120)}`);

// ---------- (h) channels: admin-only post, all-users notify ----------
r = await req("GET", "/api/chat-v2/channels", u1.token);
check("(h) channels list has seeded A4CHAND V2 Channel", r.status === 200 && r.json?.some((c) => c.name === "A4CHAND V2 Channel"), `got ${r.status} ${r.text.slice(0, 200)}`);
const channelId = r.json?.find((c) => c.name === "A4CHAND V2 Channel")?.id;
r = await req("GET", "/api/channels", u2.token);
check("(h) GET /api/channels also lists it", r.status === 200 && r.json?.some((c) => c.name === "A4CHAND V2 Channel"), `got ${r.status}`);
r = await req("POST", `/api/channels/${channelId}/messages`, u1.token, { body: "I should not post" });
check("(h) channel post by non-admin: 403", r.status === 403, `got ${r.status}`);
r = await req("POST", `/api/channels/${channelId}/messages`, admin.token, { body: "Channel announcement" });
check("(h) channel post by main admin: 201", r.status === 201 && r.json?.id, `got ${r.status} ${r.text.slice(0, 160)}`);
const chanMsgId = r.json?.id;
n1 = await notifs(u1.token); n2 = await notifs(u2.token);
check("(h) channel post: all users notified", countKind(n1, "channel_post", channelId) === 1 && countKind(n2, "channel_post", channelId) === 1, `u1=${countKind(n1, "channel_post", channelId)} u2=${countKind(n2, "channel_post", channelId)}`);
r = await req("GET", `/api/channels/${channelId}/messages`, u1.token);
check("(h) channel messages readable by any user", r.status === 200 && r.json?.messages?.some((m) => m.id === chanMsgId), `got ${r.status}`);
r = await req("DELETE", `/api/channels/${channelId}/messages/${chanMsgId}`, u1.token);
check("(h) channel delete by non-admin: 403", r.status === 403, `got ${r.status}`);
r = await req("DELETE", `/api/channels/${channelId}/messages/${chanMsgId}`, admin.token);
check("(h) channel delete by admin: 200", r.status === 200, `got ${r.status}`);

// ---------- (i) edit / delete windows ----------
r = await req("POST", `/api/chat-v2/conversations/${dmId}/messages`, admin.token, { body: "Edit me" });
const editMsgId = r.json?.id;
r = await req("PATCH", `/api/chat-v2/messages/${editMsgId}`, u1.token, { body: "hijack" });
check("(i) edit someone else's message: 403", r.status === 403, `got ${r.status}`);
r = await req("PATCH", `/api/chat-v2/messages/${editMsgId}`, admin.token, { body: "Edited text" });
check("(i) edit own message within 15 min: edited=true", r.status === 200 && r.json?.edited === true && r.json?.body === "Edited text", `got ${r.status} ${r.text.slice(0, 160)}`);
r = await req("POST", `/api/chat-v2/messages/${editMsgId}/delete`, u1.token, { mode: "for-everyone" });
check("(i) delete-for-everyone someone else's: 403", r.status === 403, `got ${r.status}`);
r = await req("POST", `/api/chat-v2/messages/${editMsgId}/delete`, admin.token, { mode: "for-everyone" });
check("(i) delete-for-everyone own: 200", r.status === 200, `got ${r.status}`);
r = await req("GET", `/api/chat-v2/conversations/${dmId}/messages`, u1.token);
check("(i) deleted-for-everyone hidden from peer", r.status === 200 && !r.json?.messages?.some((m) => m.id === editMsgId), `got ${JSON.stringify(r.json?.messages?.map((m) => m.id))}`);
r = await req("POST", `/api/chat-v2/messages/${dmMsgId}/delete`, u1.token, { mode: "for-me" });
check("(i) delete-for-me: 200", r.status === 200, `got ${r.status}`);
r = await req("GET", `/api/chat-v2/conversations/${dmId}/messages`, u1.token);
check("(i) delete-for-me hidden only for me", r.status === 200 && !r.json?.messages?.some((m) => m.id === dmMsgId));
r = await req("GET", `/api/chat-v2/conversations/${dmId}/messages`, admin.token);
check("(i) delete-for-me still visible to sender", r.status === 200 && r.json?.messages?.some((m) => m.id === dmMsgId));

// ---------- (j) favorites / status / calls / push subscribe ----------
r = await req("POST", `/api/chat-v2/conversations/${dmId}/favorite`, u1.token, {});
check("(j) favorite toggle on", r.status === 200 && r.json?.favorite === true, `got ${r.status} ${JSON.stringify(r.json)}`);
r = await req("POST", `/api/chat-v2/conversations/${dmId}/favorite`, u1.token, {});
check("(j) favorite toggle off", r.status === 200 && r.json?.favorite === false);
r = await req("POST", "/api/chat-v2/status", u1.token, { mediaUrl: "https://example.com/s.jpg", caption: "hi" });
const expMs = r.json?.expiresAt ? new Date(r.json.expiresAt).getTime() - Date.now() : 0;
check("(j) status post 201, expires ~24h", r.status === 201 && expMs > 23 * 3600 * 1000 && expMs < 25 * 3600 * 1000, `got ${r.status} expMs=${expMs}`);
r = await req("GET", "/api/chat-v2/status", admin.token);
check("(j) status list shows it", r.status === 200 && r.json?.some((s) => s.caption === "hi"));
r = await req("POST", "/api/chat-v2/calls", admin.token, { conversationId: dmId, kind: "audio" });
check("(j) call invite 201, ringing", r.status === 201 && r.json?.ringing === true && r.json?.status === "missed", `got ${r.status} ${r.text.slice(0, 200)}`);
const callId = r.json?.id;
n1 = await notifs(u1.token);
check("(j) call invite notified callee only", countKind(n1, "chat_v2_call", callId) === 1);
r = await req("PATCH", `/api/chat-v2/calls/${callId}`, u1.token, { status: "answered" });
check("(j) call answered 200", r.status === 200 && r.json?.status === "answered", `got ${r.status}`);
r = await req("POST", "/api/chat-v2/push/subscribe", u1.token, { fcmToken: "test-token-abc", platform: "android" });
check("(j) push subscribe 200", r.status === 200 && r.json?.ok === true, `got ${r.status} ${r.text.slice(0, 120)}`);
r = await req("POST", "/api/chat-v2/push/subscribe", u1.token, { fcmToken: "test-token-abc", platform: "android" });
check("(j) push subscribe upsert (same token again) 200", r.status === 200, `got ${r.status}`);

// ---------- (k) dedupe: one event = one notification row ----------
n1 = await notifs(u1.token);
const dmCount = countKind(n1, "chat_v2_message", dmId);
r = await req("POST", `/api/chat-v2/conversations/${dmId}/messages`, admin.token, { body: "Second distinct message" });
n1 = await notifs(u1.token);
check("(k) dedupe: second event adds exactly one row", countKind(n1, "chat_v2_message", dmId) === dmCount + 1, `before=${dmCount} after=${countKind(n1, "chat_v2_message", dmId)}`);
r = await req("POST", `/api/chat-v2/conversations/${dmId}/read`, u1.token);
r = await req("POST", `/api/chat-v2/conversations/${dmId}/read`, u1.token);
check("(k) double read is harmless", r.status === 200);

// ---------- (m) search: full email, local-part via q, blocked excluded ----------
r = await req("GET", "/api/chat-v2/search?email=user1@test.local", admin.token);
check("(m) search by full email finds user", r.status === 200 && r.json?.user?.id === u1.user.id && r.json?.user?.email === "user1@test.local", `got ${r.status} ${r.text.slice(0, 160)}`);
r = await req("GET", "/api/chat-v2/search?q=user1", admin.token);
check("(m) search by email local-part via q finds user", r.status === 200 && r.json?.user?.id === u1.user.id, `got ${r.status} ${r.text.slice(0, 160)}`);
r = await req("GET", "/api/chat-v2/search?email=USER1@TEST.LOCAL", admin.token);
check("(m) search by full email is case-insensitive", r.status === 200 && r.json?.user?.id === u1.user.id);
r = await req("POST", "/api/chat-v2/block", admin.token, { userId: u2.user.id });
check("(m) block user2 200", r.status === 200 && r.json?.blocked === true, `got ${r.status} ${r.text.slice(0, 120)}`);
r = await req("GET", "/api/chat-v2/search?username=Test%20User%202", admin.token);
check("(m) search excludes a user I blocked", r.status === 200 && r.json?.user === null, `got ${JSON.stringify(r.json)}`);
r = await req("POST", "/api/chat-v2/block", admin.token, { userId: admin.user.id });
check("(m) cannot block self: 400", r.status === 400, `got ${r.status}`);
r = await req("POST", "/api/chat-v2/unblock", admin.token, { userId: u2.user.id });
check("(m) unblock 200", r.status === 200 && r.json?.blocked === false, `got ${r.status}`);
r = await req("GET", "/api/chat-v2/search?username=Test%20User%202", admin.token);
check("(m) search finds user again after unblock", r.status === 200 && r.json?.user?.id === u2.user.id);

// ---------- (n) heartbeat alias ----------
r = await req("POST", "/api/chat-v2/heartbeat", u1.token);
check("(n) POST /heartbeat alias 200 + online", r.status === 200 && r.json?.isOnline === true, `got ${r.status} ${r.text.slice(0, 120)}`);
r = await req("GET", `/api/chat-v2/presence/${u1.user.id}`, admin.token);
check("(n) presence online after /heartbeat", r.status === 200 && r.json?.isOnline === true, `got ${JSON.stringify(r.json)}`);

// ---------- (o) pending notifications: only mine, unread only ----------
const u1All = await notifs(u1.token);
const u1UnreadIds = new Set(u1All.notifications.filter((n) => !n.isRead).map((n) => n.id));
r = await req("GET", "/api/notifications/pending", u1.token);
const pend = r.json?.pending || [];
const pendShapeOk = pend.every((n) => ["id", "title", "body", "actorName", "createdAt", "section", "refType", "refId", "isRead"].every((k) => k in n));
check("(o) pending: only my unread, right shape", r.status === 200 && Array.isArray(pend) && pend.length === u1UnreadIds.size && pend.every((n) => n.isRead === false && u1UnreadIds.has(n.id)) && pendShapeOk, `got ${r.status} len=${pend.length} unread=${u1UnreadIds.size}`);
const u2Pend = await req("GET", "/api/notifications/pending", u2.token);
const u2PendIds = new Set((u2Pend.json?.pending || []).map((n) => n.id));
check("(o) pending: no other user's notifications leak in", [...u1UnreadIds].every((id) => !u2PendIds.has(id)), `overlap=${[...u1UnreadIds].filter((id) => u2PendIds.has(id))}`);
const newestFirst = pend.every((n, i) => i === 0 || new Date(pend[i - 1].createdAt) >= new Date(n.createdAt));
check("(o) pending: newest first", newestFirst);

// ---------- (p) contacts rename ----------
r = await req("POST", `/api/chat-v2/contacts/${u1.user.id}`, admin.token, { name: "Bestie One" });
check("(p) rename contact 200", r.status === 200 && r.json?.customName === "Bestie One" && r.json?.name === "Bestie One", `got ${r.status} ${r.text.slice(0, 160)}`);
r = await req("GET", "/api/chat-v2/contacts", admin.token);
check("(p) contacts list shows custom name", r.status === 200 && r.json?.some((c) => c.peerId === u1.user.id && c.customName === "Bestie One" && c.username === "Test User 1"), `got ${r.status} ${r.text.slice(0, 200)}`);
r = await req("GET", "/api/chat-v2/conversations", admin.token);
const dmShape = r.json?.find((c) => c.id === dmId);
check("(p) conversation peer display uses custom name", dmShape?.peer?.name === "Bestie One" && dmShape?.peer?.peerName === "Test User 1" && dmShape?.peer?.customName === "Bestie One", `got ${JSON.stringify(dmShape?.peer)}`);
r = await req("POST", `/api/chat-v2/contacts/${u1.user.id}`, admin.token, { name: "" });
check("(p) clear custom name 200", r.status === 200 && r.json?.customName === "" && r.json?.name === "Test User 1", `got ${r.status} ${r.text.slice(0, 160)}`);
r = await req("GET", "/api/chat-v2/conversations", admin.token);
const dmShape2 = r.json?.find((c) => c.id === dmId);
check("(p) clear restores panel name", dmShape2?.peer?.name === "Test User 1" && dmShape2?.peer?.customName === null, `got ${JSON.stringify(dmShape2?.peer)}`);

// ---------- (q) block enforcement ----------
r = await req("POST", "/api/chat-v2/block", admin.token, { userId: u2.user.id });
check("(q) block 200", r.status === 200, `got ${r.status}`);
r = await req("GET", "/api/chat-v2/blocked", admin.token);
check("(q) blocked list has user2", r.status === 200 && r.json?.some((b) => b.userId === u2.user.id && b.username === "Test User 2" && b.email === "user2@test.local"), `got ${r.status} ${r.text.slice(0, 200)}`);
r = await req("POST", "/api/chat-v2/conversations", admin.token, { username: "Test User 2" });
check("(q) DM create to blocked user: 403", r.status === 403, `got ${r.status}`);
r = await req("POST", `/api/chat-v2/conversations/${dm2Id}/messages`, admin.token, { body: "blocked?" });
check("(q) message send to blocked user: 403", r.status === 403, `got ${r.status}`);
r = await req("GET", "/api/chat-v2/conversations", admin.token);
check("(q) conversations list hides blocked DM", r.status === 200 && !r.json?.some((c) => c.id === dm2Id), `got ids=${r.json?.map((c) => c.id)}`);
r = await req("POST", "/api/chat-v2/unblock", admin.token, { userId: u2.user.id });
check("(q) unblock restores", r.status === 200, `got ${r.status}`);
r = await req("POST", "/api/chat-v2/conversations", admin.token, { username: "Test User 2" });
check("(q) DM create works again after unblock", r.status === 200 && r.json?.id === dm2Id, `got ${r.status} id=${r.json?.id}`);
r = await req("POST", `/api/chat-v2/conversations/${dm2Id}/messages`, admin.token, { body: "unblocked again" });
check("(q) message send works again after unblock", r.status === 201, `got ${r.status}`);

// ---------- (r) pin ----------
r = await req("POST", `/api/chat-v2/conversations/${dmId}/pin`, admin.token, { pinned: true });
check("(r) pin on 200", r.status === 200 && r.json?.pinned === true, `got ${r.status} ${r.text.slice(0, 120)}`);
r = await req("GET", "/api/chat-v2/conversations", admin.token);
check("(r) pinned conversation sorts first", r.status === 200 && r.json?.[0]?.id === dmId && r.json?.[0]?.isPinned === true, `got first=${r.json?.[0]?.id} pinned=${r.json?.[0]?.isPinned}`);
r = await req("POST", `/api/chat-v2/conversations/${dmId}/pin`, admin.token, {});
check("(r) pin toggle (omitted) turns off", r.status === 200 && r.json?.pinned === false, `got ${r.status} ${r.text.slice(0, 120)}`);
r = await req("GET", "/api/chat-v2/conversations", admin.token);
check("(r) unpinned: id-desc order restored, isPinned false", r.status === 200 && r.json?.[0]?.id === groupId && r.json?.find((c) => c.id === dmId)?.isPinned === false, `got first=${r.json?.[0]?.id}`);

// ---------- (s) delete chat (my membership only) ----------
r = await req("DELETE", `/api/chat-v2/conversations/${dm2Id}`, admin.token);
check("(s) DELETE my membership 200", r.status === 200 && r.json?.ok === true, `got ${r.status} ${r.text.slice(0, 120)}`);
r = await req("GET", "/api/chat-v2/conversations", admin.token);
check("(s) my list loses the chat", r.status === 200 && !r.json?.some((c) => c.id === dm2Id), `got ids=${r.json?.map((c) => c.id)}`);
r = await req("GET", "/api/chat-v2/conversations", u2.token);
check("(s) peer keeps the chat", r.status === 200 && r.json?.some((c) => c.id === dm2Id), `got ids=${r.json?.map((c) => c.id)}`);
r = await req("DELETE", `/api/chat-v2/conversations/${dm2Id}`, admin.token);
check("(s) second DELETE 404", r.status === 404, `got ${r.status}`);
r = await req("DELETE", "/api/chat-v2/conversations/999999", admin.token);
check("(s) DELETE unknown conversation 404", r.status === 404, `got ${r.status}`);

// ---------- (t) group edit + create extras ----------
r = await req("PATCH", `/api/chat-v2/conversations/${groupId}`, admin.token, { title: "Renamed Group", bio: "hello bio" });
check("(t) PATCH group as creator 200", r.status === 200 && r.json?.title === "Renamed Group" && r.json?.bio === "hello bio", `got ${r.status} ${r.text.slice(0, 200)}`);
r = await req("PATCH", `/api/chat-v2/conversations/${groupId}`, u1.token, { title: "Hijack" });
check("(t) PATCH group as non-creator member: 403", r.status === 403, `got ${r.status}`);
r = await req("PATCH", `/api/chat-v2/conversations/${dmId}`, admin.token, { title: "Nope" });
check("(t) PATCH a DM: 400", r.status === 400, `got ${r.status}`);
r = await req("POST", "/api/chat-v2/conversations", admin.token, { type: "group", title: "Bio Group", usernames: ["Test User 1"], bio: "group bio", dpUrl: "https://example.com/dp.png" });
check("(t) group create with bio/dpUrl stored", r.status === 201 && r.json?.bio === "group bio" && r.json?.dpUrl === "https://example.com/dp.png", `got ${r.status} ${r.text.slice(0, 200)}`);
const group2Id = r.json?.id;
r = await req("GET", "/api/chat-v2/conversations", admin.token);
check("(t) bio/dpUrl survive in shaped conversation", r.json?.find((c) => c.id === group2Id)?.bio === "group bio" && r.json?.find((c) => c.id === group2Id)?.dpUrl === "https://example.com/dp.png");

// ---------- (u) per-user isolation ----------
r = await req("GET", "/api/chat-v2/conversations", u2.token);
const u2Ids = (r.json || []).map((c) => c.id);
check("(u) user2 list: only their own chats", r.status === 200 && u2Ids.includes(dm2Id) && u2Ids.includes(groupId) && !u2Ids.includes(dmId) && !u2Ids.includes(group2Id), `got ids=${u2Ids}`);
check("(u) user2 list: every chat actually includes user2", (r.json || []).every((c) => c.members?.some((m) => m.id === u2.user.id)), `got ${JSON.stringify((r.json || []).map((c) => c.id))}`);
r = await req("GET", `/api/chat-v2/conversations/${dmId}/messages`, u2.token);
check("(u) user2 cannot read admin↔u1 DM: 403", r.status === 403, `got ${r.status}`);

// ---------- (v) status caption-only ----------
r = await req("POST", "/api/chat-v2/status", u1.token, { caption: "text only status" });
check("(v) status caption-only 201", r.status === 201 && r.json?.caption === "text only status" && (r.json?.mediaUrl === null || r.json?.mediaUrl === undefined), `got ${r.status} ${r.text.slice(0, 160)}`);
r = await req("POST", "/api/chat-v2/status", u1.token, {});
check("(v) status with neither caption nor media: 400", r.status === 400, `got ${r.status}`);
r = await req("GET", "/api/chat-v2/status", admin.token);
check("(v) status list shows caption-only post", r.status === 200 && r.json?.some((s) => s.caption === "text only status"));

// ---------- (w) calls: signalling round-trip + incoming only for callee ----------
r = await req("POST", "/api/chat-v2/calls", admin.token, { conversationId: dmId, kind: "video" });
check("(w) call invite 201 ringing (video)", r.status === 201 && r.json?.ringing === true && r.json?.kind === "video", `got ${r.status} ${r.text.slice(0, 160)}`);
const sigCallId = r.json?.id;
r = await req("GET", "/api/chat-v2/calls/incoming", u1.token);
check("(w) incoming: callee sees the ringing call + caller name", r.status === 200 && r.json?.some((c) => c.id === sigCallId && c.ringing === true && c.callerName === "A4CHAND Admin"), `got ${r.status} ${JSON.stringify(r.json)}`);
r = await req("GET", "/api/chat-v2/calls/incoming", u2.token);
check("(w) incoming: a third user does NOT see it", r.status === 200 && !r.json?.some((c) => c.id === sigCallId), `got ${JSON.stringify(r.json)}`);
r = await req("GET", "/api/chat-v2/calls/incoming", admin.token);
check("(w) incoming: the caller does NOT see their own invite", r.status === 200 && !r.json?.some((c) => c.id === sigCallId));
r = await req("POST", `/api/chat-v2/calls/${sigCallId}/offer`, admin.token, { sdp: "v=0\r\no=caller 0 0 IN IP4 127.0.0.1" });
check("(w) POST /offer by caller 200", r.status === 200 && r.json?.offer?.sdp?.startsWith("v=0"), `got ${r.status} ${r.text.slice(0, 160)}`);
r = await req("POST", `/api/chat-v2/calls/${sigCallId}/offer`, u1.token, { sdp: "v=0\r\no=callee" });
check("(w) POST /offer by callee: 403", r.status === 403, `got ${r.status}`);
r = await req("GET", `/api/chat-v2/calls/${sigCallId}/signal`, u1.token);
check("(w) GET /signal as callee: offer present, answer null", r.status === 200 && r.json?.offer?.sdp?.includes("o=caller") && r.json?.answer === null, `got ${r.status} ${r.text.slice(0, 200)}`);
r = await req("GET", `/api/chat-v2/calls/${sigCallId}/signal`, u2.token);
check("(w) GET /signal as non-party: 403", r.status === 403, `got ${r.status}`);
r = await req("POST", `/api/chat-v2/calls/${sigCallId}/answer`, u1.token, { sdp: "v=0\r\no=callee 0 0 IN IP4 127.0.0.1" });
check("(w) POST /answer by callee 200", r.status === 200 && r.json?.answer?.sdp?.includes("o=callee"), `got ${r.status} ${r.text.slice(0, 160)}`);
r = await req("POST", `/api/chat-v2/calls/${sigCallId}/answer`, admin.token, { sdp: "v=0\r\no=caller" });
check("(w) POST /answer by caller: 403", r.status === 403, `got ${r.status}`);
r = await req("POST", `/api/chat-v2/calls/${sigCallId}/ice`, admin.token, { candidate: { candidate: "candidate:1 1 udp 1 127.0.0.1 9 typ host", sdpMid: "0" } });
check("(w) POST /ice by caller 200, count 1", r.status === 200 && r.json?.iceCount === 1, `got ${r.status} ${r.text.slice(0, 160)}`);
r = await req("POST", `/api/chat-v2/calls/${sigCallId}/ice`, u1.token, { candidate: "candidate:2 1 udp 1 127.0.0.1 9 typ host" });
check("(w) POST /ice by callee 200, count 2", r.status === 200 && r.json?.iceCount === 2, `got ${r.status} ${r.text.slice(0, 160)}`);
r = await req("GET", `/api/chat-v2/calls/${sigCallId}/signal`, admin.token);
check("(w) GET /signal as caller: answer + both ICE candidates", r.status === 200 && r.json?.answer?.sdp?.includes("o=callee") && Array.isArray(r.json?.ice) && r.json.ice.length === 2, `got ${r.status} ${r.text.slice(0, 300)}`);
r = await req("POST", `/api/chat-v2/calls/${sigCallId}/ice`, u2.token, { candidate: "candidate:3" });
check("(w) POST /ice as non-party: 403", r.status === 403, `got ${r.status}`);
r = await req("PATCH", `/api/chat-v2/calls/${sigCallId}`, u1.token, { status: "answered" });
check("(w) callee PATCH answered 200", r.status === 200 && r.json?.status === "answered", `got ${r.status}`);
r = await req("GET", "/api/chat-v2/calls/incoming", u1.token);
check("(w) incoming: answered call no longer rings", r.status === 200 && !r.json?.some((c) => c.id === sigCallId));
// (2026-12-05) hangup after answer: PATCH "ended" (+ endedAt) so the other
// side's poll ends the call instead of the screen staying up forever.
r = await req("PATCH", `/api/chat-v2/calls/${sigCallId}`, admin.token, { status: "ended", endedAt: new Date().toISOString() });
check("(w) caller PATCH ended 200 (hangup after answer)", r.status === 200 && r.json?.status === "ended" && !!r.json?.endedAt, `got ${r.status} ${r.text.slice(0, 160)}`);
r = await req("GET", `/api/chat-v2/calls/${sigCallId}/signal`, u1.token);
check("(w) signal after hangup: status ended, not ringing", r.status === 200 && r.json?.status === "ended" && r.json?.ringing === false, `got ${r.status} ${r.text.slice(0, 200)}`);
r = await req("GET", "/api/chat-v2/calls/incoming", u1.token);
check("(w) incoming: ended call never rings", r.status === 200 && !r.json?.some((c) => c.id === sigCallId));
r = await req("PATCH", `/api/chat-v2/calls/${sigCallId}`, admin.token, { status: "bogus" });
check("(w) PATCH unknown status: 400", r.status === 400, `got ${r.status}`);
r = await req("PATCH", `/api/chat-v2/calls/${sigCallId}`, u2.token, { status: "ended" });
check("(w) PATCH ended as non-party: 403", r.status === 403, `got ${r.status}`);

// ---------- (x) presence: offline stamps last-seen at disconnect ----------
// u1 heartbeat was sent in (e)/(n) but may have aged out; re-heartbeat first.
r = await req("POST", "/api/chat-v2/presence/heartbeat", u1.token);
check("(x) heartbeat re-arms online", r.status === 200 && r.json?.isOnline === true, `got ${r.status}`);
r = await req("POST", "/api/chat-v2/presence/offline", u1.token, {});
check("(x) POST /presence/offline 200 + isOnline false + lastSeen", r.status === 200 && r.json?.isOnline === false && !!r.json?.lastSeen, `got ${r.status} ${r.text.slice(0, 160)}`);
r = await req("GET", `/api/chat-v2/presence/${u1.user.id}`, admin.token);
const offAgeMs = r.json?.lastSeen ? Date.now() - new Date(r.json.lastSeen).getTime() : 1e9;
check("(x) presence after offline: offline + lastSeen within seconds (date+time+seconds)", r.status === 200 && r.json?.isOnline === false && offAgeMs < 10000 && /\d{2}:\d{2}:\d{2}/.test(new Date(r.json.lastSeen).toISOString().slice(11, 19)), `got ${JSON.stringify(r.json)} ageMs=${offAgeMs}`);
await req("POST", "/api/chat-v2/presence/heartbeat", u1.token); // restore online for later sections

// ---------- (y) media upload: picture / voice / document persist + render ----------
const pngBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
r = await reqForm("/api/chat-v2/upload", u1.token, new Blob([pngBytes], { type: "image/png" }), "pic.png");
check("(y) upload picture 201 + media URL", r.status === 201 && typeof r.json?.url === "string" && r.json.url.startsWith("/api/chat-v2/media/"), `got ${r.status} ${r.text.slice(0, 200)}`);
const picUrl = r.json?.url;
if (r.json?.filename) uploadedFiles.push(r.json.filename);
r = await reqRaw(picUrl, u1.token);
check("(y) GET uploaded picture 200 + image/png", r.status === 200 && (r.type || "").includes("image/png"), `got ${r.status} ${r.type}`);
r = await reqRaw(picUrl, null);
// Media is a public capability URL on purpose: <img>/<video>/<audio> tags
// cannot send a Bearer token, so auth here broke every picture/video/
// voice/DP on the recipient side (only the filename text showed).
check("(y) GET media without token: 200 (public capability URL, random name)", r.status === 200 && (r.type || "").includes("image/png"), `got ${r.status} ${r.type}`);
r = await req("POST", `/api/chat-v2/conversations/${dmId}/messages`, u1.token, { body: "pic", mediaType: "image", mediaUrl: picUrl });
check("(y) send picture message 201 with mediaUrl", r.status === 201 && r.json?.mediaUrl === picUrl, `got ${r.status} ${r.text.slice(0, 200)}`);
r = await req("GET", `/api/chat-v2/conversations/${dmId}/messages`, admin.token);
check("(y) peer thread shows the picture mediaUrl", r.status === 200 && r.json?.messages?.some((m) => m.mediaType === "image" && m.mediaUrl === picUrl), `got ${r.status}`);
r = await reqForm("/api/chat-v2/upload", u1.token, new Blob([Buffer.from("fake-opus-audio-bytes")], { type: "audio/webm" }), "voice.webm");
check("(y) upload voice audio 201", r.status === 201 && typeof r.json?.url === "string", `got ${r.status} ${r.text.slice(0, 160)}`);
const voiceUrl = r.json?.url;
if (r.json?.filename) uploadedFiles.push(r.json.filename);
r = await req("POST", `/api/chat-v2/conversations/${dmId}/messages`, u1.token, { body: "", mediaType: "audio", mediaUrl: voiceUrl, durationSec: 7 });
check("(y) send voice message (empty body + mediaUrl) 201 — no longer 400", r.status === 201 && r.json?.mediaUrl === voiceUrl && r.json?.durationSec === 7, `got ${r.status} ${r.text.slice(0, 200)}`);
r = await req("POST", `/api/chat-v2/conversations/${dmId}/messages`, u1.token, { body: "", mediaType: "audio", durationSec: 7 });
check("(y) voice message with NO media at all still 400", r.status === 400, `got ${r.status}`);
r = await req("GET", `/api/chat-v2/conversations/${dmId}/messages`, admin.token);
check("(y) peer thread shows the voice message + duration", r.status === 200 && r.json?.messages?.some((m) => m.mediaType === "audio" && m.mediaUrl === voiceUrl && m.durationSec === 7));
r = await reqForm("/api/chat-v2/upload", u1.token, new Blob(["hello document"], { type: "text/plain" }), "notes.txt");
check("(y) upload document 201", r.status === 201 && typeof r.json?.url === "string", `got ${r.status} ${r.text.slice(0, 160)}`);
const docUrl = r.json?.url;
if (r.json?.filename) uploadedFiles.push(r.json.filename);
r = await req("POST", `/api/chat-v2/conversations/${dmId}/messages`, u1.token, { body: "notes.txt", mediaType: "document", mediaUrl: docUrl });
check("(y) send document message 201 with mediaUrl", r.status === 201 && r.json?.mediaUrl === docUrl, `got ${r.status} ${r.text.slice(0, 160)}`);
r = await reqForm("/api/chat-v2/upload", u1.token, new Blob(["MZ"], { type: "application/x-msdownload" }), "evil.exe");
check("(y) upload .exe rejected 400", r.status === 400, `got ${r.status} ${r.text.slice(0, 120)}`);
r = await reqForm("/api/chat-v2/upload", null, new Blob([pngBytes], { type: "image/png" }), "pic.png");
check("(y) upload without token: 401", r.status === 401, `got ${r.status}`);

// ---------- (z) profile: DP / username / name persist server-side ----------
r = await req("POST", "/api/chat-v2/profile", u1.token, { username: "Test User 1", name: "Test User 1", dpUrl: "https://example.com/dp1.png" });
check("(z) POST /api/chat-v2/profile 200 + dpUrl saved", r.status === 200 && r.json?.dpUrl === "https://example.com/dp1.png" && r.json?.username === "Test User 1", `got ${r.status} ${r.text.slice(0, 200)}`);
r = await req("GET", "/api/auth/me", u1.token);
check("(z) /api/auth/me (panel dashboard source) shows saved name + avatarUrl", r.status === 200 && r.json?.name === "Test User 1" && r.json?.avatarUrl === "https://example.com/dp1.png", `got ${r.status} ${r.text.slice(0, 200)}`);
r = await req("GET", "/api/chat-v2/me", u1.token);
check("(z) /api/chat-v2/me shows saved dpUrl", r.status === 200 && r.json?.dpUrl === "https://example.com/dp1.png", `got ${r.status} ${r.text.slice(0, 160)}`);
r = await req("GET", "/api/chat-v2/conversations", admin.token);
check("(z) chat peer view shows saved DP", r.json?.find((c) => c.id === dmId)?.peer?.dpUrl === "https://example.com/dp1.png", `got ${JSON.stringify(r.json?.find((c) => c.id === dmId)?.peer)}`);
r = await req("POST", "/api/auth/profile", u1.token, { name: "Test User 1", username: "Test User 1" });
check("(z) POST /api/auth/profile alias 200 (old app.js endpoint)", r.status === 200 && r.json?.username === "Test User 1", `got ${r.status} ${r.text.slice(0, 160)}`);
r = await req("POST", "/api/chat-v2/profile", u1.token, { username: "Test User 2" });
check("(z) profile rename to another user's exact name: 409", r.status === 409, `got ${r.status}`);
r = await req("POST", "/api/chat-v2/profile", u1.token, {});
check("(z) profile with nothing to update: 400", r.status === 400, `got ${r.status}`);
r = await req("POST", "/api/chat-v2/profile", u1.token, { username: "Test User 1", dpUrl: "" });
check("(z) restore name + clear DP 200", r.status === 200 && r.json?.dpUrl === null, `got ${r.status} ${r.text.slice(0, 160)}`);
r = await req("GET", "/api/auth/me", u1.token);
check("(z) restore: /api/auth/me avatarUrl cleared", r.status === 200 && r.json?.avatarUrl === null, `got ${r.status} ${r.text.slice(0, 160)}`);

// ---------- (aa) mediaSize round-trip + voice .weba + 15 MB limit ----------
r = await reqForm("/api/chat-v2/upload", u1.token, new Blob([pngBytes], { type: "image/png" }), "size-pic.png");
check("(aa) upload returns size in bytes", r.status === 201 && r.json?.size === pngBytes.length, `got ${r.status} ${r.text.slice(0, 160)}`);
const sizePicUrl = r.json?.url;
if (r.json?.filename) uploadedFiles.push(r.json.filename);
r = await req("POST", `/api/chat-v2/conversations/${dmId}/messages`, u1.token, { body: "sized pic", mediaType: "image", mediaUrl: sizePicUrl, mediaSize: pngBytes.length });
check("(aa) send image with mediaSize 201", r.status === 201 && r.json?.mediaSize === pngBytes.length, `got ${r.status} ${r.text.slice(0, 160)}`);
r = await req("GET", `/api/chat-v2/conversations/${dmId}/messages`, admin.token);
check("(aa) peer thread shows the same mediaSize", r.status === 200 && r.json?.messages?.some((m) => m.mediaUrl === sizePicUrl && m.mediaSize === pngBytes.length), `got ${JSON.stringify(r.json?.messages?.map((m) => m.mediaSize))}`);
r = await req("POST", `/api/chat-v2/conversations/${dmId}/messages`, u1.token, { body: "plain text, no media" });
check("(aa) text message has mediaSize null", r.status === 201 && r.json?.mediaSize === null, `got ${JSON.stringify(r.json)}`);
r = await reqForm("/api/chat-v2/upload", u1.token, new Blob([Buffer.from("fake-opus-audio-bytes")], { type: "audio/webm" }), "voice.webm");
check("(aa) voice upload (audio/webm, .webm name) stored as .weba, not .webm", r.status === 201 && typeof r.json?.filename === "string" && r.json.filename.endsWith(".weba"), `got ${r.status} ${r.text.slice(0, 160)}`);
const webaUrl = r.json?.url;
if (r.json?.filename) uploadedFiles.push(r.json.filename);
r = await reqRaw(webaUrl, null);
check("(aa) GET .weba voice note serves audio/webm (plays in <audio>)", r.status === 200 && (r.type || "").includes("audio/webm"), `got ${r.status} ${r.type}`);
r = await reqForm("/api/chat-v2/upload", u1.token, new Blob([Buffer.from("fake-video-bytes")], { type: "video/webm" }), "clip.webm");
check("(aa) real video/webm keeps .webm extension", r.status === 201 && typeof r.json?.filename === "string" && r.json.filename.endsWith(".webm"), `got ${r.status} ${r.text.slice(0, 160)}`);
const legacyWebmUrl = r.json?.url;
if (r.json?.filename) uploadedFiles.push(r.json.filename);
r = await reqRaw(legacyWebmUrl, null);
check("(aa) GET video .webm serves video/webm by default", r.status === 200 && (r.type || "").includes("video/webm"), `got ${r.status} ${r.type}`);
r = await reqRaw(legacyWebmUrl + "?audio=1", null);
check("(aa) GET legacy .webm with ?audio=1 serves audio/webm (old voice notes play)", r.status === 200 && (r.type || "").includes("audio/webm"), `got ${r.status} ${r.type}`);
r = await reqForm("/api/chat-v2/upload", u1.token, new Blob([Buffer.alloc(15 * 1024 * 1024 + 1)], { type: "image/png" }), "huge.png");
check("(aa) upload over 15 MB rejected 400", r.status === 400, `got ${r.status} ${r.text.slice(0, 120)}`);

// ---------- (ab) typing / recording indicators ----------
r = await req("POST", `/api/chat-v2/conversations/${dmId}/typing`, u1.token, { state: "typing" });
check("(ab) POST typing 200", r.status === 200 && r.json?.state === "typing", `got ${r.status} ${r.text.slice(0, 120)}`);
r = await req("GET", `/api/chat-v2/conversations/${dmId}/typing`, admin.token);
check("(ab) other member sees typing state + name", r.status === 200 && r.json?.typing?.some((t) => t.userId === u1.user.id && t.state === "typing" && t.name === "Test User 1"), `got ${r.status} ${r.text.slice(0, 200)}`);
r = await req("GET", `/api/chat-v2/conversations/${dmId}/typing`, u1.token);
check("(ab) sender does NOT see their own typing state", r.status === 200 && Array.isArray(r.json?.typing) && r.json.typing.length === 0, `got ${JSON.stringify(r.json)}`);
r = await req("GET", `/api/chat-v2/conversations/${dmId}/typing`, u2.token);
check("(ab) non-member GET typing: 403", r.status === 403, `got ${r.status}`);
r = await req("POST", `/api/chat-v2/conversations/${dmId}/typing`, u2.token, { state: "typing" });
check("(ab) non-member POST typing: 403", r.status === 403, `got ${r.status}`);
r = await req("GET", `/api/chat-v2/conversations/${groupId}/typing`, admin.token);
check("(ab) typing is scoped per conversation (other chat shows nothing)", r.status === 200 && Array.isArray(r.json?.typing) && r.json.typing.length === 0, `got ${JSON.stringify(r.json)}`);
r = await req("POST", `/api/chat-v2/conversations/${dmId}/typing`, u1.token, { state: "recording" });
check("(ab) POST recording 200", r.status === 200 && r.json?.state === "recording", `got ${r.status}`);
r = await req("GET", `/api/chat-v2/conversations/${dmId}/typing`, admin.token);
check("(ab) other member sees recording state", r.status === 200 && r.json?.typing?.some((t) => t.userId === u1.user.id && t.state === "recording"), `got ${JSON.stringify(r.json)}`);
r = await req("POST", `/api/chat-v2/conversations/${dmId}/typing`, u1.token, { state: "shouting" });
check("(ab) invalid typing state: 400", r.status === 400, `got ${r.status}`);
r = await req("POST", `/api/chat-v2/conversations/${dmId}/typing`, u1.token, { state: "typing" });
psql(DB, `UPDATE chat_v2_typing SET updated_at = now() - interval '30 seconds' WHERE conversation_id = ${dmId} AND user_id = ${u1.user.id}`);
r = await req("GET", `/api/chat-v2/conversations/${dmId}/typing`, admin.token);
check("(ab) stale typing (>6s, crashed tab) is hidden", r.status === 200 && Array.isArray(r.json?.typing) && r.json.typing.length === 0, `got ${JSON.stringify(r.json)}`);
r = await req("POST", `/api/chat-v2/conversations/${dmId}/typing`, u1.token, { state: "typing" });
r = await req("POST", `/api/chat-v2/conversations/${dmId}/typing`, u1.token, { state: "none" });
check("(ab) POST none clears the state", r.status === 200 && r.json?.state === "none", `got ${r.status}`);
r = await req("GET", `/api/chat-v2/conversations/${dmId}/typing`, admin.token);
check("(ab) typing cleared after none", r.status === 200 && r.json?.typing?.length === 0, `got ${JSON.stringify(r.json)}`);
r = await req("POST", "/api/chat-v2/conversations/999999/typing", u1.token, { state: "typing" });
check("(ab) POST typing to unknown conversation: 404", r.status === 404, `got ${r.status}`);


// ---------- (ac) group members add + notification actorAvatar ----------
// Fresh users for the add tests (registered in-test; approved=false is
// fine — chat endpoints do not gate on approval).
r = await req("POST", "/api/auth/register", null, { email: "user3@test.local", password: "testpass123", name: "Test User 3" });
check("(ac) register user3 201", r.status === 201 && r.json?.id, `got ${r.status} ${r.text.slice(0, 160)}`);
const u3 = await login("user3@test.local");
r = await req("POST", "/api/auth/register", null, { email: "user4@test.local", password: "testpass123", name: "Test User 4" });
check("(ac) register user4 201", r.status === 201 && r.json?.id, `got ${r.status} ${r.text.slice(0, 160)}`);
const u4 = await login("user4@test.local");
const groupMembers = async (token) => {
  const list = await req("GET", "/api/chat-v2/conversations", token);
  return list.json?.find((c) => c.id === groupId)?.members || [];
};
const membersBefore = await groupMembers(admin.token);
const addedNotifBefore = countKind(await notifs(u1.token), "chat_v2_members_added", groupId);
r = await req("POST", `/api/chat-v2/conversations/${groupId}/members`, admin.token, { usernames: ["Test User 3"] });
check("(ac) creator adds a new member 200 + member role", r.status === 200 && r.json?.members?.some((m) => m.id === u3.user.id && m.role === "member") && r.json?.members?.length === membersBefore.length + 1, `got ${r.status} ${r.text.slice(0, 200)}`);
check("(ac) add notifies an existing member", countKind(await notifs(u1.token), "chat_v2_members_added", groupId) === addedNotifBefore + 1);
check("(ac) add notifies the new member too", countKind(await notifs(u3.token), "chat_v2_members_added", groupId) === 1);
r = await req("POST", `/api/chat-v2/conversations/${groupId}/members`, admin.token, { usernames: ["Test User 3"] });
check("(ac) re-add same member is idempotent 200, no duplicate row", r.status === 200 && (await groupMembers(admin.token)).length === membersBefore.length + 1, `got ${r.status}`);
check("(ac) re-add sends no second notification", countKind(await notifs(u1.token), "chat_v2_members_added", groupId) === addedNotifBefore + 1);
r = await req("POST", `/api/chat-v2/conversations/${groupId}/members`, u1.token, { usernames: ["Test User 4"] });
check("(ac) non-creator member add: 403", r.status === 403, `got ${r.status}`);
r = await req("POST", `/api/chat-v2/conversations/${groupId}/members`, u4.token, { usernames: ["Test User 3"] });
check("(ac) non-member add: 403", r.status === 403, `got ${r.status}`);
r = await req("POST", `/api/chat-v2/conversations/${groupId}/members`, admin.token, { usernames: ["Test User 4", "Ghost User"] });
check("(ac) unknown username: 400 listing it", r.status === 400 && /Unknown username\(s\): Ghost User/.test(r.json?.error || ""), `got ${r.status} ${r.text.slice(0, 160)}`);
check("(ac) unknown username: NOTHING added (atomic)", !(await groupMembers(admin.token)).some((m) => m.id === u4.user.id));
r = await req("POST", `/api/chat-v2/conversations/${groupId}/members`, admin.token, { usernames: ["Test User 4"] });
check("(ac) creator adds user4 200", r.status === 200 && r.json?.members?.some((m) => m.id === u4.user.id), `got ${r.status} ${r.text.slice(0, 160)}`);
// (2026-12-05) shape carries createdBy + legacy creator repair: a group
// whose creator row still says role "member" used to lock the creator out
// of Add Members on the frontend gate (shape had no createdBy), even
// though the backend allowed them. The creator must be promotable.
const shapeList = await req("GET", "/api/chat-v2/conversations", admin.token);
check("(ac) shaped group carries createdBy = creator id", shapeList.json?.find((c) => c.id === groupId)?.createdBy === admin.user.id, `got ${JSON.stringify(shapeList.json?.find((c) => c.id === groupId)?.createdBy)}`);
r = await req("POST", "/api/auth/register", null, { email: "user5@test.local", password: "testpass123", name: "Test User 5" });
check("(ac) register user5 201", r.status === 201 && r.json?.id, `got ${r.status} ${r.text.slice(0, 160)}`);
const u5 = await login("user5@test.local");
psql(DB, `UPDATE "chat_v2_conversation_members" SET "role"='member' WHERE "conversation_id"=${groupId} AND "user_id"=${admin.user.id}`);
r = await req("POST", `/api/chat-v2/conversations/${groupId}/members`, admin.token, { usernames: ["Test User 5"] });
check("(ac) legacy creator (role member) can still add: 200", r.status === 200 && r.json?.members?.some((m) => m.id === u5.user.id), `got ${r.status} ${r.text.slice(0, 160)}`);
check("(ac) legacy creator row auto-promoted back to admin", (await groupMembers(admin.token)).some((m) => m.id === admin.user.id && m.role === "admin"));
r = await req("POST", `/api/chat-v2/conversations/${dmId}/members`, admin.token, { usernames: ["Test User 3"] });
check("(ac) add members to a DM: 400", r.status === 400, `got ${r.status}`);
r = await req("POST", "/api/chat-v2/conversations/999999/members", admin.token, { usernames: ["Test User 3"] });
check("(ac) add members to unknown conversation: 404", r.status === 404, `got ${r.status}`);
r = await req("POST", `/api/chat-v2/conversations/${groupId}/members`, admin.token, {});
check("(ac) missing usernames: 400", r.status === 400, `got ${r.status}`);
r = await req("POST", `/api/chat-v2/conversations/${groupId}/members`, admin.token, { usernames: [] });
check("(ac) empty usernames: 400", r.status === 400, `got ${r.status}`);
r = await req("POST", `/api/chat-v2/conversations/${groupId}/members`, admin.token, { usernames: "Test User 3" });
check("(ac) non-array usernames: 400", r.status === 400, `got ${r.status}`);
r = await req("POST", `/api/chat-v2/conversations/${groupId}/members`, admin.token, { usernames: [123] });
check("(ac) non-string username: 400", r.status === 400, `got ${r.status}`);

// actorAvatar: sender DP rides on the notification row + pending queue.
await req("POST", `/api/chat-v2/conversations/${dmId}/messages`, admin.token, { body: "Avatar null check" });
n1 = await notifs(u1.token);
const noDpNotif = n1.notifications.find((n) => n.kind === "chat_v2_message" && n.refId === dmId && n.body === "Avatar null check");
check("(ac) actorAvatar null when sender has no DP", !!noDpNotif && noDpNotif.actorAvatar === null, `got ${JSON.stringify(noDpNotif)}`);
r = await req("POST", "/api/chat-v2/profile", admin.token, { username: "A4CHAND Admin", dpUrl: "https://example.com/dp-admin.png" });
check("(ac) set admin DP 200", r.status === 200 && r.json?.dpUrl === "https://example.com/dp-admin.png", `got ${r.status} ${r.text.slice(0, 160)}`);
await req("POST", `/api/chat-v2/conversations/${dmId}/messages`, admin.token, { body: "Avatar set check" });
n1 = await notifs(u1.token);
const dpNotif = n1.notifications.find((n) => n.kind === "chat_v2_message" && n.refId === dmId && n.body === "Avatar set check");
check("(ac) actorAvatar is the sender DP on the inbox row", !!dpNotif && dpNotif.actorAvatar === "https://example.com/dp-admin.png", `got ${JSON.stringify(dpNotif)}`);
const pendAc = await req("GET", "/api/notifications/pending", u1.token);
const dpPend = (pendAc.json?.pending || []).find((n) => n.kind === "chat_v2_message" && n.refId === dmId && n.body === "Avatar set check");
check("(ac) pending queue exposes the same actorAvatar", !!dpPend && dpPend.actorAvatar === "https://example.com/dp-admin.png", `got ${JSON.stringify(dpPend)}`);
r = await req("POST", "/api/chat-v2/profile", admin.token, { username: "A4CHAND Admin", dpUrl: "" });
check("(ac) clear admin DP 200 (cleanup)", r.status === 200 && r.json?.dpUrl === null, `got ${r.status} ${r.text.slice(0, 160)}`);

// ---------- (ad) Chat V2 media on the sender's own Drive (F6) ----------
// Full flow against mock Google: small upload -> drive-verify -> send ->
// peer streams the bytes from Drive -> delete-for-everyone frees Drive.
await mockSetMode("normal");
r = await reqDriveSmall("chatv2", u2.token, new Blob([pngBytes], { type: "image/png" }), "nodrive.png");
check("(ad) upload-small chatv2 WITHOUT Drive: 400 drive_not_connected + Hinglish", r.status === 400 && r.json?.code === "drive_not_connected" && /Drive Connect/.test(r.json?.error || ""), `got ${r.status} ${r.text.slice(0, 160)}`);
r = await req("POST", "/api/drive/upload-session", u2.token, { folder: "chatv2", name: "nodrive.png", mimeType: "image/png", size: 1024 });
check("(ad) upload-session chatv2 WITHOUT Drive: 400 drive_not_connected", r.status === 400 && r.json?.code === "drive_not_connected", `got ${r.status} ${r.text.slice(0, 160)}`);
r = await reqDriveSmall("chatv2", u1.token, new Blob(["MZ"], { type: "application/x-msdownload" }), "evil.exe");
check("(ad) upload-small chatv2 .exe rejected 400 (mime guard)", r.status === 400, `got ${r.status} ${r.text.slice(0, 120)}`);
r = await reqDriveSmall("chatv2", u1.token, new Blob([pngBytes], { type: "image/png" }), "drive-pic.png");
check("(ad) upload-small chatv2 WITH Drive: 200 + driveFileId", r.status === 200 && !!r.json?.driveFileId, `got ${r.status} ${r.text.slice(0, 200)}`);
const drivePic = r.json;
r = await req("POST", "/api/drive/upload-session", u1.token, { folder: "chatv2", name: "big.png", mimeType: "image/png", size: 6 * 1024 * 1024 });
check("(ad) upload-session chatv2 WITH Drive: 200 + sessionUrl + A4CHAND V2 Chat V2 folder", r.status === 200 && !!r.json?.sessionUrl && r.json?.folderName === "A4CHAND V2 Chat V2", `got ${r.status} ${r.text.slice(0, 200)}`);
r = await req("POST", "/api/chat-v2/drive-verify", u1.token, { driveFileId: drivePic.driveFileId, driveAccountId: drivePic.driveAccountId, folderId: drivePic.folderId, name: "drive-pic.png", mimeType: "image/png", size: pngBytes.length });
check("(ad) drive-verify: 201 + signed by-output URL", r.status === 201 && typeof r.json?.url === "string" && r.json.url.startsWith("/api/drive/by-output?chatv2=") && !!r.json?.mediaId, `got ${r.status} ${r.text.slice(0, 200)}`);
const drivePicUrl = r.json?.url;
r = await req("POST", "/api/chat-v2/drive-verify", u1.token, { driveFileId: "file-does-not-exist", driveAccountId: drivePic.driveAccountId, name: "ghost.png", mimeType: "image/png", size: 10 });
check("(ad) drive-verify bogus file id: 400", r.status === 400, `got ${r.status} ${r.text.slice(0, 120)}`);
r = await req("POST", "/api/chat-v2/drive-verify", u1.token, { driveFileId: drivePic.driveFileId, name: "x.png", mimeType: "image/png", size: 10 });
check("(ad) drive-verify without driveAccountId: 400", r.status === 400, `got ${r.status} ${r.text.slice(0, 120)}`);
r = await req("POST", "/api/chat-v2/drive-verify", u2.token, { driveFileId: drivePic.driveFileId, driveAccountId: 999999, name: "x.png", mimeType: "image/png", size: 10 });
check("(ad) drive-verify with another user's account id: 400", r.status === 400, `got ${r.status} ${r.text.slice(0, 120)}`);
r = await req("POST", `/api/chat-v2/conversations/${dmId}/messages`, u1.token, { body: "drive pic", mediaType: "image", mediaUrl: drivePicUrl });
check("(ad) send Drive picture message 201", r.status === 201 && r.json?.mediaUrl === drivePicUrl, `got ${r.status} ${r.text.slice(0, 200)}`);
const driveMsgId = r.json?.id;
r = await req("GET", `/api/chat-v2/conversations/${dmId}/messages`, admin.token);
check("(ad) peer thread shows the Drive mediaUrl", r.status === 200 && r.json?.messages?.some((m) => m.mediaType === "image" && m.mediaUrl === drivePicUrl), `got ${r.status}`);
r = await reqRaw(drivePicUrl, null);
check("(ad) GET by-output URL without token: 200 + image/png + mock Drive bytes", r.status === 200 && (r.type || "").includes("image/png") && r.text === `mock-drive-bytes:${drivePic.driveFileId}`, `got ${r.status} ${r.type} ${r.text.slice(0, 60)}`);
const badSigUrl = drivePicUrl.replace(/sig=[0-9a-f]+/, "sig=00000000000000000000000000000000");
r = await reqRaw(badSigUrl, null);
check("(ad) by-output with tampered sig: 401", r.status === 401, `got ${r.status}`);
const ghostSig = createHmac("sha256", "chatv2-test-secret").update("chatv2:999999:file").digest("hex").slice(0, 32);
r = await reqRaw(`/api/drive/by-output?chatv2=999999&field=file&sig=${ghostSig}`, null);
check("(ad) by-output unknown media id (valid sig): 404", r.status === 404, `got ${r.status}`);
r = await req("POST", `/api/chat-v2/messages/${driveMsgId}/delete`, u1.token, { mode: "for-everyone" });
check("(ad) delete-for-everyone Drive message: 200", r.status === 200 && r.json?.mode === "for-everyone", `got ${r.status} ${r.text.slice(0, 120)}`);
let ml = await mockLog();
check("(ad) delete-for-everyone also deleted the file from Drive (mock saw files-delete)", ml.some((e) => e.kind === "files-delete" && e.detail === drivePic.driveFileId), ml.map((e) => e.kind + ":" + e.detail).join(","));
r = await reqRaw(drivePicUrl, null);
check("(ad) by-output after delete: 404 (row gone)", r.status === 404, `got ${r.status}`);
// Profile DP via Drive: set it, then clear it — the clear must free Drive.
r = await reqDriveSmall("chatv2", u1.token, new Blob([pngBytes], { type: "image/png" }), "drive-dp.png");
const driveDp = r.json;
r = await req("POST", "/api/chat-v2/drive-verify", u1.token, { driveFileId: driveDp.driveFileId, driveAccountId: driveDp.driveAccountId, folderId: driveDp.folderId, name: "drive-dp.png", mimeType: "image/png", size: pngBytes.length });
check("(ad) drive-verify for DP: 201", r.status === 201 && !!r.json?.url, `got ${r.status} ${r.text.slice(0, 160)}`);
const driveDpUrl = r.json?.url;
r = await req("POST", "/api/chat-v2/profile", u1.token, { username: "Test User 1", dpUrl: driveDpUrl });
check("(ad) profile DP set to Drive URL: 200", r.status === 200 && r.json?.dpUrl === driveDpUrl, `got ${r.status} ${r.text.slice(0, 160)}`);
r = await req("GET", "/api/chat-v2/me", u1.token);
check("(ad) /me shows the Drive DP", r.status === 200 && r.json?.dpUrl === driveDpUrl, `got ${r.status} ${r.text.slice(0, 160)}`);
r = await req("POST", "/api/chat-v2/profile", u1.token, { username: "Test User 1", dpUrl: "" });
check("(ad) profile DP cleared: 200", r.status === 200 && r.json?.dpUrl === null, `got ${r.status} ${r.text.slice(0, 160)}`);
ml = await mockLog();
check("(ad) clearing the DP also deleted the Drive file (mock saw files-delete)", ml.some((e) => e.kind === "files-delete" && e.detail === driveDp.driveFileId), ml.map((e) => e.kind + ":" + e.detail).join(","));
// Group DP via Drive: create with it, then remove it via PATCH.
r = await reqDriveSmall("chatv2", u1.token, new Blob([pngBytes], { type: "image/png" }), "group-dp.png");
const driveGdp = r.json;
r = await req("POST", "/api/chat-v2/drive-verify", u1.token, { driveFileId: driveGdp.driveFileId, driveAccountId: driveGdp.driveAccountId, folderId: driveGdp.folderId, name: "group-dp.png", mimeType: "image/png", size: pngBytes.length });
const driveGdpUrl = r.json?.url;
r = await req("POST", "/api/chat-v2/conversations", admin.token, { type: "group", title: "Drive DP Group", usernames: ["Test User 1"], dpUrl: driveGdpUrl });
check("(ad) group created with Drive DP: 201", r.status === 201 && r.json?.dpUrl === driveGdpUrl, `got ${r.status} ${r.text.slice(0, 200)}`);
const driveGroupId = r.json?.id;
r = await req("PATCH", `/api/chat-v2/conversations/${driveGroupId}`, admin.token, { dpUrl: "" });
check("(ad) group DP removed via PATCH: 200 + dpUrl null", r.status === 200 && (r.json?.dpUrl === null || r.json?.dpUrl === undefined), `got ${r.status} ${r.text.slice(0, 200)}`);
ml = await mockLog();
check("(ad) removing the group DP also deleted the Drive file", ml.some((e) => e.kind === "files-delete" && e.detail === driveGdp.driveFileId), ml.map((e) => e.kind + ":" + e.detail).join(","));

// ---------- (ae) Theme persists server-side (F7) ----------
r = await req("GET", "/api/chat-v2/settings", u1.token);
check("(ae) GET /settings default: dark (no choice ever made)", r.status === 200 && r.json?.theme === "dark", `got ${r.status} ${JSON.stringify(r.json)}`);
r = await req("GET", "/api/chat-v2/me", u1.token);
check("(ae) GET /me default theme: dark", r.status === 200 && r.json?.theme === "dark", `got ${r.status} ${JSON.stringify(r.json)}`);
r = await req("PATCH", "/api/chat-v2/settings", u1.token, { theme: "light" });
check("(ae) PATCH /settings light: 200", r.status === 200 && r.json?.theme === "light", `got ${r.status} ${r.text.slice(0, 120)}`);
r = await req("GET", "/api/chat-v2/settings", u1.token);
check("(ae) GET /settings after save: light", r.status === 200 && r.json?.theme === "light", `got ${r.status} ${JSON.stringify(r.json)}`);
r = await req("GET", "/api/chat-v2/me", u1.token);
check("(ae) GET /me carries the saved light theme", r.status === 200 && r.json?.theme === "light", `got ${r.status} ${JSON.stringify(r.json)}`);
r = await req("PATCH", "/api/chat-v2/settings", u1.token, { theme: "blue" });
check("(ae) PATCH /settings invalid theme: 400", r.status === 400, `got ${r.status}`);
r = await req("GET", "/api/chat-v2/settings", u2.token);
check("(ae) per-user isolation: u2 still defaults dark", r.status === 200 && r.json?.theme === "dark", `got ${r.status} ${JSON.stringify(r.json)}`);
r = await req("PATCH", "/api/chat-v2/settings", u2.token, { theme: "light" });
check("(ae) u2 saves light independently: 200", r.status === 200 && r.json?.theme === "light", `got ${r.status}`);
r = await req("GET", "/api/chat-v2/settings", u1.token);
check("(ae) u1 still light after u2's save", r.status === 200 && r.json?.theme === "light", `got ${r.status} ${JSON.stringify(r.json)}`);
r = await req("GET", "/api/chat-v2/settings", null);
check("(ae) GET /settings without token: 401", r.status === 401, `got ${r.status}`);
r = await req("PATCH", "/api/chat-v2/settings", null, { theme: "light" });
check("(ae) PATCH /settings without token: 401", r.status === 401, `got ${r.status}`);
await req("PATCH", "/api/chat-v2/settings", u1.token, { theme: "dark" });
await req("PATCH", "/api/chat-v2/settings", u2.token, { theme: "dark" });

// ---------- (af) The REAL app.js Drive-upload code, run in a VM (F6) ----------
// Extract the Drive-upload block from chat-v2/app.js (same markers as the
// speed test uses for the bundle) and run it against the live test API +
// mock Google: small path (<=5MB) and chunked path (>5MB), plus the
// no-Drive failure. This proves the browser code itself — not just the
// endpoints — does the Drive flow.
{
  const appJs = fs.readFileSync(path.join(REPO, "chat-v2/app.js"), "utf8");
  const bStart = appJs.indexOf("// ---- Chat V2 Drive upload (F6): START ----");
  const bEnd = appJs.indexOf("// ---- Chat V2 Drive upload (F6): END ----");
  check("(af) app.js contains the extractable Drive-upload block", bStart >= 0 && bEnd > bStart, `start=${bStart} end=${bEnd}`);
  if (bStart >= 0 && bEnd > bStart) {
  const block = appJs.slice(bStart, bEnd);
  class FakeXHR {
    constructor() { this.headers = {}; this.upload = {}; this.status = 0; this.responseText = ""; this._respHeaders = {}; this._aborted = false; this._req = null; }
    open(method, url) { this._method = method; this._url = url; }
    setRequestHeader(k, v) { this.headers[k] = v; }
    getResponseHeader(k) { return this._respHeaders[k.toLowerCase()] || ""; }
    abort() { this._aborted = true; try { this._req && this._req.destroy(); } catch {} if (this.onabort) this.onabort(); }
    async send(body) {
      const u = new URL(this._url, BASE);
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
  const tokenBox = { t: u1.token };
  const ctx = {
    console, setTimeout, clearTimeout, FormData,
    fetch: (url, opts) => fetch(typeof url === "string" && url.startsWith("/") ? BASE + url : url, opts),
    XMLHttpRequest: FakeXHR,
    getToken: () => tokenBox.t,
    showGate: () => {},
    apiRaw: async (p, opts = {}) => {
      const url = p.startsWith("/") ? BASE + p : p;
      const res = await fetch(url, { method: opts.method || "GET", headers: { Authorization: `Bearer ${tokenBox.t}`, ...(opts.headers || {}) }, body: opts.body });
      const text = await res.text();
      let j = null; try { j = text ? JSON.parse(text) : null; } catch { j = text; }
      return { status: res.status, data: j };
    },
    CHATV2_MAX_UPLOAD: 15 * 1024 * 1024,
  };
  ctx.window = ctx; ctx.self = ctx;
  vm.createContext(ctx);
  vm.runInContext(block + "\nthis.__cv2 = { apiUpload, getLastError: function () { return apiUploadLastError; } };", ctx);
  const { apiUpload: vmUpload, getLastError } = ctx.__cv2;
  await mockSetMode("normal");
  const smallFile = new File([new Uint8Array(102400)], "vm-small.png", { type: "image/png" });
  const up1 = await vmUpload(smallFile);
  check("(af) VM apiUpload 0.1MB (small path): signed by-output URL", !!up1 && typeof up1.url === "string" && up1.url.startsWith("/api/drive/by-output?chatv2="), `got ${JSON.stringify(up1)} lastErr=${getLastError()}`);
  if (up1) {
    r = await reqRaw(up1.url, null);
    check("(af) VM small upload streams from Drive (200 + mock bytes)", r.status === 200 && r.text.startsWith("mock-drive-bytes:file-"), `got ${r.status} ${r.text.slice(0, 60)}`);
  }
  const bigFile = new File([new Uint8Array(6 * 1024 * 1024)], "vm-big.png", { type: "image/png" });
  const up2 = await vmUpload(bigFile);
  check("(af) VM apiUpload 6MB (chunked resumable path): signed by-output URL", !!up2 && typeof up2.url === "string" && up2.url.startsWith("/api/drive/by-output?chatv2="), `got ${JSON.stringify(up2)} lastErr=${getLastError()}`);
  if (up2) {
    r = await reqRaw(up2.url, null);
    check("(af) VM chunked upload streams from Drive (200 + mock bytes)", r.status === 200 && r.text.startsWith("mock-drive-bytes:file-"), `got ${r.status} ${r.text.slice(0, 60)}`);
  }
  tokenBox.t = u2.token; // Drive-less user
  const up3 = await vmUpload(smallFile);
  check("(af) VM apiUpload WITHOUT Drive: null + Hinglish Drive-Connect error", up3 === null && /Drive Connect/.test(getLastError() || ""), `got ${JSON.stringify(up3)} lastErr=${getLastError()}`);
  tokenBox.t = u1.token;
  } // end: Drive-upload block present
}

// ---------- (ag) add members writes a system message the new member sees ----------
// (2026-12-06) The added member must AUTOMATICALLY see the group + a system
// message ("you were added") when they open it — not just a phone notification.
r = await req("POST", "/api/auth/register", null, { email: "user6@test.local", password: "testpass123", name: "Test User 6" });
check("(ag) register user6 201", r.status === 201 && r.json?.id, `got ${r.status} ${r.text.slice(0, 160)}`);
const u6 = await login("user6@test.local");
r = await req("POST", "/api/chat-v2/conversations", admin.token, { type: "group", title: "Sys Group", usernames: ["Test User 1", "Test User 2"] });
check("(ag) sys group create 201", r.status === 201 && r.json?.id, `got ${r.status} ${r.text.slice(0, 160)}`);
const sysGroupId = r.json?.id;
r = await req("POST", `/api/chat-v2/conversations/${sysGroupId}/members`, admin.token, { usernames: ["Test User 6"] });
check("(ag) creator adds user6 200", r.status === 200 && r.json?.members?.some((m) => m.id === u6.user.id), `got ${r.status} ${r.text.slice(0, 160)}`);
r = await req("GET", `/api/chat-v2/conversations/${sysGroupId}/messages`, u6.token);
const sysMsgU6 = (r.json?.messages || []).find((m) => m.mediaType === "system");
let sysParsed = null; try { sysParsed = JSON.parse(sysMsgU6?.body || ""); } catch {}
check("(ag) new member sees a system message in the thread", r.status === 200 && !!sysMsgU6 && sysParsed?.sys === "added" && sysParsed?.ids?.includes(u6.user.id) && /added Test User 6/.test(sysParsed?.text || ""), `got ${r.status} ${JSON.stringify(sysMsgU6)}`);
r = await req("GET", "/api/chat-v2/conversations", u6.token);
const sysShape = r.json?.find((c) => c.id === sysGroupId);
check("(ag) new member's list shows the group, preview is plain text (no JSON)", !!sysShape && typeof sysShape.lastMessage?.body === "string" && !sysShape.lastMessage.body.startsWith("{") && /added Test User 6/.test(sysShape.lastMessage.body), `got ${JSON.stringify(sysShape?.lastMessage)}`);
r = await req("GET", `/api/chat-v2/conversations/${sysGroupId}/messages`, u1.token);
check("(ag) existing member sees the same system message", (r.json?.messages || []).some((m) => m.mediaType === "system" && /added Test User 6/.test(m.body || "")), `got ${JSON.stringify((r.json?.messages || []).map((m) => m.mediaType))}`);
r = await req("GET", "/api/chat-v2/unread", u6.token);
check("(ag) system message counts as unread for the new member", (r.json?.conversations || []).some((c) => c.conversationId === sysGroupId && c.unreadCount >= 1), `got ${JSON.stringify(r.json)}`);
r = await req("POST", `/api/chat-v2/conversations/${sysGroupId}/messages`, u6.token, { body: "Hacked system", mediaType: "system" });
const hacked = await req("GET", `/api/chat-v2/conversations/${sysGroupId}/messages`, admin.token);
check("(ag) users cannot send a system message (coerced to text)", r.status === 201 && !(hacked.json?.messages || []).some((m) => m.mediaType === "system" && m.body === "Hacked system"), `got ${r.status} ${JSON.stringify((hacked.json?.messages || []).slice(-2))}`);

// ---------- (ah) remove member: access cut + system message + notification ----------
// Sys Group members now: admin, u1, u2, u6.
const removedNotifBefore = countKind(await notifs(u1.token), "chat_v2_members_removed", sysGroupId);
r = await req("DELETE", `/api/chat-v2/conversations/${sysGroupId}/members/${u6.user.id}`, admin.token);
check("(ah) creator removes user6 200 + member gone", r.status === 200 && r.json?.members?.every((m) => m.id !== u6.user.id), `got ${r.status} ${r.text.slice(0, 200)}`);
r = await req("GET", "/api/chat-v2/conversations", u6.token);
check("(ah) removed member no longer sees the group", r.status === 200 && !r.json?.some((c) => c.id === sysGroupId), `got ids=${r.json?.map((c) => c.id)}`);
r = await req("GET", `/api/chat-v2/conversations/${sysGroupId}/messages`, u6.token);
check("(ah) removed member cannot read the thread (403)", r.status === 403, `got ${r.status}`);
r = await req("POST", `/api/chat-v2/conversations/${sysGroupId}/messages`, u6.token, { body: "I am out" });
check("(ah) removed member cannot send (403)", r.status === 403, `got ${r.status}`);
r = await req("GET", `/api/chat-v2/conversations/${sysGroupId}/messages`, u1.token);
const sysRemoved = (r.json?.messages || []).find((m) => m.mediaType === "system" && /removed Test User 6/.test(m.body || ""));
check("(ah) remaining members see a system message for the removal", !!sysRemoved, `got ${JSON.stringify((r.json?.messages || []).filter((m) => m.mediaType === "system"))}`);
check("(ah) removal notifies a remaining member", countKind(await notifs(u1.token), "chat_v2_members_removed", sysGroupId) === removedNotifBefore + 1);
check("(ah) removal does NOT notify the removed member", countKind(await notifs(u6.token), "chat_v2_members_removed", sysGroupId) === 0);
r = await req("DELETE", `/api/chat-v2/conversations/${sysGroupId}/members/${u2.user.id}`, u1.token);
check("(ah) non-admin remove: 403", r.status === 403, `got ${r.status}`);
r = await req("DELETE", `/api/chat-v2/conversations/${sysGroupId}/members/${admin.user.id}`, admin.token);
check("(ah) remove the creator: 400", r.status === 400, `got ${r.status}`);
r = await req("DELETE", `/api/chat-v2/conversations/${sysGroupId}/members/${u6.user.id}`, admin.token);
check("(ah) remove a non-member: 404", r.status === 404, `got ${r.status}`);
r = await req("DELETE", `/api/chat-v2/conversations/${dmId}/members/${u2.user.id}`, admin.token);
check("(ah) remove from a DM: 404", r.status === 404, `got ${r.status}`);

// ---------- (ai) group message notifications: group name on top, sender + message below, sender DP ----------
// Set a DP on the admin first so the icon assertion is real (cleared after).
r = await req("POST", "/api/chat-v2/profile", admin.token, { username: "A4CHAND Admin", dpUrl: "https://example.com/dp-group.png" });
check("(ai) set admin DP 200", r.status === 200 && r.json?.dpUrl === "https://example.com/dp-group.png", `got ${r.status} ${r.text.slice(0, 160)}`);
r = await req("POST", "/api/chat-v2/conversations", admin.token, { type: "group", title: "Notif Group", usernames: ["Test User 1", "Test User 2"] });
check("(ai) notif group create 201", r.status === 201 && r.json?.id, `got ${r.status} ${r.text.slice(0, 160)}`);
const notifGroupId = r.json?.id;
await req("POST", `/api/chat-v2/conversations/${dmId}/messages`, admin.token, { body: "dm name check" });
n1 = await notifs(u1.token);
const dmNotifAi = n1.notifications.find((n) => n.kind === "chat_v2_message" && n.refId === dmId && n.body === "dm name check");
const senderName = dmNotifAi?.title;
check("(ai) DM notification title is the sender name", !!dmNotifAi && !!senderName, `got ${JSON.stringify(dmNotifAi)}`);
await req("POST", `/api/chat-v2/conversations/${notifGroupId}/messages`, admin.token, { body: "group body check" });
n1 = await notifs(u1.token);
const grpNotif = n1.notifications.find((n) => n.kind === "chat_v2_message" && n.refId === notifGroupId && n.body === `${senderName}: group body check`);
check("(ai) group notification title = GROUP name, body = sender + message", !!grpNotif && grpNotif.title === "Notif Group", `got ${JSON.stringify(grpNotif)}`);
check("(ai) group notification icon = SENDER's DP (not the app icon)", !!grpNotif && grpNotif.actorAvatar === "https://example.com/dp-group.png", `got ${JSON.stringify(grpNotif?.actorAvatar)}`);
const pendAi = await req("GET", "/api/notifications/pending", u1.token);
const grpPend = (pendAi.json?.pending || []).find((n) => n.kind === "chat_v2_message" && n.refId === notifGroupId && n.body === `${senderName}: group body check`);
check("(ai) pending queue carries the same group title + sender DP", !!grpPend && grpPend.title === "Notif Group" && grpPend.actorAvatar === "https://example.com/dp-group.png", `got ${JSON.stringify(grpPend)}`);
r = await req("POST", "/api/chat-v2/profile", admin.token, { username: "A4CHAND Admin", dpUrl: "" });
check("(ai) clear admin DP 200 (cleanup)", r.status === 200 && r.json?.dpUrl === null, `got ${r.status} ${r.text.slice(0, 160)}`);

// ---------- (aj) delete group for everyone ----------
// Notif Group members: admin, u1, u2.
r = await req("DELETE", `/api/chat-v2/conversations/${notifGroupId}?forEveryone=1`, u1.token);
check("(aj) non-admin delete-for-everyone: 403", r.status === 403, `got ${r.status}`);
r = await req("DELETE", `/api/chat-v2/conversations/${dmId}?forEveryone=1`, admin.token);
check("(aj) delete-for-everyone on a DM: 400", r.status === 400, `got ${r.status}`);
r = await req("GET", "/api/chat-v2/conversations", u1.token);
check("(aj) group still listed for a member before the delete", r.status === 200 && r.json?.some((c) => c.id === notifGroupId), `got ids=${r.json?.map((c) => c.id)}`);
r = await req("DELETE", `/api/chat-v2/conversations/${notifGroupId}?forEveryone=1`, admin.token);
check("(aj) creator delete-for-everyone 200", r.status === 200 && r.json?.deletedForEveryone === true, `got ${r.status} ${r.text.slice(0, 160)}`);
for (const [who, tok] of [["admin", admin.token], ["u1", u1.token], ["u2", u2.token]]) {
  r = await req("GET", "/api/chat-v2/conversations", tok);
  check(`(aj) group gone from ${who}'s list`, r.status === 200 && !r.json?.some((c) => c.id === notifGroupId), `got ids=${r.json?.map((c) => c.id)}`);
}
r = await req("GET", `/api/chat-v2/conversations/${notifGroupId}/messages`, u1.token);
check("(aj) ex-member cannot open the deleted thread (403/404)", r.status === 403 || r.status === 404, `got ${r.status}`);
r = await req("DELETE", `/api/chat-v2/conversations/${notifGroupId}?forEveryone=1`, admin.token);
check("(aj) second delete-for-everyone 404", r.status === 404, `got ${r.status}`);
// Plain DELETE (leave) still only removes me — the group survives for others.
r = await req("POST", "/api/chat-v2/conversations", admin.token, { type: "group", title: "Leave Group", usernames: ["Test User 1", "Test User 2"] });
const leaveGroupId = r.json?.id;
r = await req("DELETE", `/api/chat-v2/conversations/${leaveGroupId}`, u1.token);
check("(aj) plain DELETE (leave) 200", r.status === 200 && r.json?.ok === true, `got ${r.status} ${r.text.slice(0, 120)}`);
r = await req("GET", "/api/chat-v2/conversations", u1.token);
check("(aj) leaver loses the group", r.status === 200 && !r.json?.some((c) => c.id === leaveGroupId), `got ids=${r.json?.map((c) => c.id)}`);
r = await req("GET", "/api/chat-v2/conversations", admin.token);
check("(aj) group survives for the creator after a plain leave", r.status === 200 && r.json?.some((c) => c.id === leaveGroupId), `got ids=${r.json?.map((c) => c.id)}`);

// ---------- (l) FCM unconfigured: server logged it once, never threw ----------
await new Promise((r) => setTimeout(r, 300));
let log = "";
try { log = fs.readFileSync(LOG, "utf8"); } catch {}
check("(l) FCM unconfigured logged once, sends still worked", log.includes("FCM not configured"), "log line missing");

console.log(`\nchat-v2 backend test: ${pass} passed, ${fail} failed`);
try { child.kill("SIGTERM"); } catch {}
process.exit(fail > 0 ? 1 : 0);
