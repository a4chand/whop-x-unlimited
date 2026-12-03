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
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
const logStream = fs.createWriteStream(LOG, { flags: "w" });
child = spawn("node", ["api-server/index.mjs"], {
  cwd: REPO,
  env: {
    ...process.env,
    DATABASE_URL: `postgresql://${ROLE}:${PASSWORD}@127.0.0.1:5432/${DB}`,
    PORT,
    SESSION_SECRET: "chatv2-test-secret",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
child.stdout.pipe(logStream);
child.stderr.pipe(logStream);
const uploadedFiles = []; // chat-v2 media files created by section (y); removed in cleanup
const cleanup = () => {
  try { child.kill("SIGTERM"); } catch {}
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

// ---------- (a) /me: username IS the panel name ----------
let r = await req("GET", "/api/chat-v2/me", admin.token);
check("(a) GET /me: username = panel name", r.status === 200 && r.json?.username === "A4CHAND V2 Admin" && r.json?.isMainAdmin === true, `got ${r.status} ${r.text.slice(0, 160)}`);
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

// ---------- (f) group + @tag narrows fan-out ----------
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
check("(f) @tag: ONLY tagged member notified", countKind(n1, "chat_v2_message", groupId) === before1 + 1 && countKind(n2, "chat_v2_message", groupId) === before2 + 2, `u1=${countKind(n1, "chat_v2_message", groupId)} u2=${countKind(n2, "chat_v2_message", groupId)}`);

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
check("(w) incoming: callee sees the ringing call + caller name", r.status === 200 && r.json?.some((c) => c.id === sigCallId && c.ringing === true && c.callerName === "A4CHAND V2 Admin"), `got ${r.status} ${JSON.stringify(r.json)}`);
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

// ---------- (l) FCM unconfigured: server logged it once, never threw ----------
await new Promise((r) => setTimeout(r, 300));
let log = "";
try { log = fs.readFileSync(LOG, "utf8"); } catch {}
check("(l) FCM unconfigured logged once, sends still worked", log.includes("FCM not configured"), "log line missing");

console.log(`\nchat-v2 backend test: ${pass} passed, ${fail} failed`);
try { child.kill("SIGTERM"); } catch {}
process.exit(fail > 0 ? 1 : 0);
