// Chat V2 no-email + phone + isolation — backend test (real api-server,
// fresh local Postgres, NO live Neon DB, no browser).
// Proves, with two (here three) separate panel accounts:
//  - NO Chat V2 endpoint ever returns an email (GET /me, /search,
//    /conversations peer, /contacts, /blocked, /notifications, messages).
//  - Search is username-only: by full email / local-part finds NOBODY.
//  - The own phone number round-trips: POST /profile {phone} -> GET /me
//    shows it; clearing works; the OTHER user never sees it (not in /me,
//    not in /search, not in any peer shape).
//  - User C (not a member) gets 403 on A<->B DM messages (isolation).
//  - The users.phone column is added by the server migration itself: the
//    test DB's users table is created WITHOUT phone on purpose.
//  - Boundary: panel /api/auth/me STILL returns the email (login needs it);
//    Chat V2 just never displays it.
// Run: cd ~/workspace/zip-to-app/panel-repo && node test/chat-v2-no-email-test.mjs
// Needs: local Postgres 16 + passwordless `sudo -n -u postgres` (as in this VM).
import { spawn, execSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = process.env.CHATV2_NOEMAIL_TEST_PORT || "5004";
const BASE = `http://localhost:${PORT}`;
const DB = "a4chand_chatv2_noemail_test";
const ROLE = "chatv2noemail";
const PASSWORD = randomBytes(12).toString("hex");
const LOG = "/tmp/chatv2-noemail-test-server.log";
let child = null;
let pass = 0, fail = 0;
function check(name, ok, extra = "") {
  if (ok) { pass++; console.log(`PASS  ${name}`); }
  else { fail++; console.log(`FAIL  ${name} ${extra}`); }
}
function psql(db, sql) {
  execSync(`sudo -n -u postgres psql ${db ? `-d ${db}` : ""} -v ON_ERROR_STOP=1`, { input: sql, stdio: ["pipe", "pipe", "pipe"] });
}
function sh(cmd) { execSync(cmd, { stdio: "pipe" }); }

// ---------- (0) fresh test DB + minimal users table (NO phone column) ----------
try {
  sh(`sudo -n -u postgres dropdb --if-exists ${DB}`);
  sh(`sudo -n -u postgres dropuser --if-exists ${ROLE}`);
  sh(`sudo -n -u postgres psql -v ON_ERROR_STOP=1 -c "CREATE ROLE ${ROLE} LOGIN PASSWORD '${PASSWORD}'"`);
  sh(`sudo -n -u postgres createdb -O ${ROLE} ${DB}`);
  psql(DB, `CREATE TABLE "users" (
    "id" serial PRIMARY KEY NOT NULL,
    "email" text NOT NULL UNIQUE,
    "password" text NOT NULL,
    "name" text NOT NULL,
    "avatar_url" text,
    "role" text NOT NULL DEFAULT 'user',
    "admin_level" text,
    "daily_order_limit" integer,
    "approved" boolean NOT NULL DEFAULT false,
    "created_at" timestamp with time zone NOT NULL DEFAULT now()
  );`);
  psql(DB, `ALTER TABLE "users" OWNER TO ${ROLE};`);
  psql(DB, `GRANT CREATE ON SCHEMA public TO ${ROLE}`);
  console.log("test DB ready:", DB, "(users table WITHOUT phone — migration must add it)");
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
    DATABASE_URL: `postgres://${ROLE}:${PASSWORD}@localhost:5432/${DB}`,
    PORT,
    SESSION_SECRET: "test-noemail-secret-please-change",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
child.stdout.pipe(logStream);
child.stderr.pipe(logStream);
const cleanup = () => {
  try { child.kill("SIGTERM"); } catch {}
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
async function register(email, name) {
  const r = await req("POST", "/api/auth/register", null, { email, password: "testpass123", name });
  if (r.status !== 201) throw new Error(`register ${email} failed: ${r.status} ${r.text.slice(0, 200)}`);
  return r.json;
}
async function login(email) {
  const r = await req("POST", "/api/auth/login", null, { email, password: "testpass123" });
  if (r.status !== 200 || !r.json?.token) throw new Error(`login ${email} failed: ${r.status} ${r.text.slice(0, 200)}`);
  return { token: r.json.token, user: r.json.user };
}
const noEmailAnywhere = (text) => !text.includes("@test.local");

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

// Migration check: users.phone must exist now (added by ensureChatV2).
try {
  const out = execSync(`sudo -n -u postgres psql -d ${DB} -tAc "SELECT count(*) FROM information_schema.columns WHERE table_name='users' AND column_name='phone'"`, { stdio: ["pipe", "pipe", "pipe"] }).toString().trim();
  check("(0) migration added users.phone column", out === "1", `got ${out}`);
} catch (e) { check("(0) migration added users.phone column", false, e.message); }

const aUser = await register("usera@test.local", "Test User A");
const bUser = await register("userb@test.local", "Test User B");
const cUser = await register("userc@test.local", "Test User C");
const A = await login("usera@test.local");
const B = await login("userb@test.local");
const C = await login("userc@test.local");
console.log(`logged in: A id=${A.user.id}, B id=${B.user.id}, C id=${C.user.id}`);

// ---------- (1) /me: no email, phone null at first ----------
let r = await req("GET", "/api/chat-v2/me", A.token);
check("(1) GET /me (A): no email key, phone null, username = panel name",
  r.status === 200 && !("email" in (r.json || {})) && r.json?.phone === null && r.json?.username === "Test User A",
  `got ${r.status} ${r.text.slice(0, 200)}`);
check("(1) GET /me raw body contains no test email", noEmailAnywhere(r.text));

// ---------- (2) phone round-trip: save -> /me shows it -> clear ---------- 
r = await req("POST", "/api/chat-v2/profile", A.token, { phone: "+92 300 1234567" });
check("(2) POST /profile {phone} 200 + phone in response, no email",
  r.status === 200 && r.json?.phone === "+92 300 1234567" && !("email" in (r.json || {})),
  `got ${r.status} ${r.text.slice(0, 200)}`);
r = await req("GET", "/api/chat-v2/me", A.token);
check("(2) GET /me after save shows the saved number", r.status === 200 && r.json?.phone === "+92 300 1234567",
  `got ${r.status} ${r.text.slice(0, 160)}`);
r = await req("GET", "/api/chat-v2/me", B.token);
check("(2) GET /me (B): B sees NO phone field value from A (null) and no email",
  r.status === 200 && r.json?.phone === null && !("email" in (r.json || {})),
  `got ${r.status} ${r.text.slice(0, 160)}`);
r = await req("POST", "/api/chat-v2/profile", A.token, { phone: "" });
check("(2) POST /profile {phone:\"\"} clears the number", r.status === 200 && r.json?.phone === null,
  `got ${r.status} ${r.text.slice(0, 160)}`);
r = await req("POST", "/api/chat-v2/profile", A.token, { phone: "+92 300 1234567" });
check("(2) phone saved again for the checks below", r.status === 200 && r.json?.phone === "+92 300 1234567");

// ---------- (3) search: username-only, no email ----------
r = await req("GET", "/api/chat-v2/search?username=Test%20User%20B", A.token);
check("(3) search by username finds B, NO email key",
  r.status === 200 && r.json?.user?.id === B.user.id && !("email" in (r.json?.user || {})),
  `got ${r.status} ${r.text.slice(0, 200)}`);
check("(3) search result has no phone field either (phone is self-only)",
  r.status === 200 && !("phone" in (r.json?.user || {})));
r = await req("GET", "/api/chat-v2/search?email=userb@test.local", A.token);
check("(3) search by full email finds NOBODY", r.status === 200 && r.json?.user === null, `got ${JSON.stringify(r.json)}`);
r = await req("GET", "/api/chat-v2/search?username=userb", A.token);
check("(3) search by email local-part finds NOBODY", r.status === 200 && r.json?.user === null, `got ${JSON.stringify(r.json)}`);
r = await req("GET", "/api/chat-v2/search?q=userb", A.token);
check("(3) search ?q= local-part finds NOBODY", r.status === 200 && r.json?.user === null, `got ${JSON.stringify(r.json)}`);

// ---------- (4) DM + messages: peer shapes + payloads carry no email ----------
r = await req("POST", "/api/chat-v2/conversations", A.token, { username: "Test User B" });
check("(4) DM A->B create 201", r.status === 201 && r.json?.id, `got ${r.status} ${r.text.slice(0, 200)}`);
const dmId = r.json?.id;
check("(4) DM create response carries no test email", noEmailAnywhere(r.text));
r = await req("GET", "/api/chat-v2/conversations", A.token);
const dmA = r.json?.find((c) => c.id === dmId);
check("(4) conversations (A): peer has username/name, NO email, NO phone",
  !!dmA && dmA.peer && !("email" in dmA.peer) && !("phone" in dmA.peer) && dmA.peer.username === "Test User B",
  `got ${JSON.stringify(dmA?.peer)}`);
check("(4) conversations list raw body has no test email", noEmailAnywhere(r.text));
r = await req("GET", "/api/chat-v2/conversations", B.token);
const dmB = r.json?.find((c) => c.id === dmId);
check("(4) conversations (B): peer (A) has NO email, NO phone",
  !!dmB && dmB.peer && !("email" in dmB.peer) && !("phone" in dmB.peer) && dmB.peer.username === "Test User A",
  `got ${JSON.stringify(dmB?.peer)}`);
r = await req("POST", `/api/chat-v2/conversations/${dmId}/messages`, A.token, { body: "Hello B, this is A" });
check("(4) A sends a message 201", r.status === 201 && r.json?.id, `got ${r.status} ${r.text.slice(0, 160)}`);
r = await req("GET", `/api/chat-v2/conversations/${dmId}/messages`, B.token);
check("(4) B reads messages: payload has no test email",
  r.status === 200 && noEmailAnywhere(r.text), `got ${r.status} ${r.text.slice(0, 200)}`);
r = await req("GET", `/api/chat-v2/conversations/${dmId}/messages`, C.token);
check("(4) C (not a member) gets 403 on A<->B messages", r.status === 403, `got ${r.status}`);
r = await req("GET", "/api/chat-v2/conversations", C.token);
check("(4) C sees NO conversations at all (isolation)", r.status === 200 && Array.isArray(r.json) && r.json.length === 0,
  `got ${r.status} ${r.text.slice(0, 160)}`);

// ---------- (5) contacts + blocked: no email ----------
// A renames B (creates a contacts row), then reads contacts.
r = await req("POST", `/api/chat-v2/contacts/${B.user.id}`, A.token, { name: "Jani B" });
check("(5) rename contact 200, response has no email",
  r.status === 200 && !("email" in (r.json || {})), `got ${r.status} ${r.text.slice(0, 200)}`);
r = await req("GET", "/api/chat-v2/contacts", A.token);
check("(5) GET /contacts: entries have username/name/customName, NO email, NO phone",
  r.status === 200 && Array.isArray(r.json) && r.json.length === 1 &&
  !("email" in (r.json[0] || {})) && !("phone" in (r.json[0] || {})) && r.json[0]?.name === "Jani B",
  `got ${r.status} ${r.text.slice(0, 200)}`);
r = await req("POST", "/api/chat-v2/block", A.token, { userId: B.user.id });
check("(5) block B 200", r.status === 200, `got ${r.status}`);
r = await req("GET", "/api/chat-v2/blocked", A.token);
check("(5) GET /blocked: no email in any entry",
  r.status === 200 && Array.isArray(r.json) && r.json.length === 1 && !("email" in (r.json[0] || {})) &&
  noEmailAnywhere(r.text), `got ${r.status} ${r.text.slice(0, 200)}`);
await req("POST", "/api/chat-v2/unblock", A.token, { userId: B.user.id });

// ---------- (6) notifications: no email ----------
r = await req("GET", "/api/notifications", B.token);
check("(6) GET /notifications (B): payload has no test email",
  r.status === 200 && noEmailAnywhere(r.text), `got ${r.status} ${r.text.slice(0, 200)}`);

// ---------- (7) boundary: panel auth still returns email (login needs it) ----------
r = await req("GET", "/api/auth/me", A.token);
check("(7) panel /api/auth/me STILL returns email (untouched; Chat V2 just never displays it)",
  r.status === 200 && r.json?.email === "usera@test.local", `got ${r.status} ${r.text.slice(0, 160)}`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
