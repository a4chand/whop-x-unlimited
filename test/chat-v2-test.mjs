// Chat V2 + Channels — local test (fetch-based, no browser).
// Run against a locally running panel:
//   cd ~/workspace/zip-to-app/panel-repo && DATABASE_URL=<test db> \
//     SESSION_SECRET=<secret> node server.mjs   (PORT=5000)
//   node test/chat-v2-test.mjs
// Prereq: test DB seeded with admin aymen4chand@gmail.com (id 1, main admin),
// user1@test.local (id 2), all password 'testpass123'.
// Checks: homepage + healthz, bundle carries the Chat V2 / Channels sidebar
// entries (Chat V2 directly after Chat, Channels directly below Chat V2),
// the routes, the Chat V2 iframe src (in-panel /chat-v2/index.html — the old
// external a4chand-chat-v2-production service is retired), and the
// main-admin-only Channels guard; /api/auth/me returns the right email/role
// for admin vs user.
// NOTE: Chat V2 now lives INSIDE the panel (chat-v2/index.html + /api/chat-v2/*);
// there is no external V2 service any more, so this test asserts the in-panel
// src and that no chat-v2-production URL remains in the bundle.
const BASE = process.env.PANEL_BASE || "http://localhost:5000";
const V2 = "/chat-v2/index.html";
let pass = 0, fail = 0;
function check(name, ok, extra = "") {
  if (ok) { pass++; console.log(`PASS  ${name}`); }
  else { fail++; console.log(`FAIL  ${name} ${extra}`); }
}
async function req(method, path, token) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, json, text };
}
async function login(email) {
  const res = await fetch(BASE + "/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: "testpass123" }),
  });
  const j = await res.json().catch(() => null);
  if (res.status !== 200 || !j?.token) throw new Error(`login ${email} failed: ${res.status}`);
  return { token: j.token, user: j.user };
}

// ---------- (a) server up ----------
let r = await req("GET", "/");
check("(a) homepage 200", r.status === 200, `got ${r.status}`);
r = await req("GET", "/api/healthz");
check("(a) /api/healthz {status:ok}", r.status === 200 && r.json?.status === "ok", `got ${r.status} ${r.text.slice(0, 120)}`);

// ---------- (b) bundle carries Chat V2 + Channels ----------
r = await req("GET", "/assets/index-TnEM8t0Z.js");
check("(b) bundle 200", r.status === 200, `got ${r.status}`);
const b = r.text;
check("(b) sidebar: old Chat (V1) removed, Chat V2 directly after Slot Generator",
  !b.includes('{href:"/chat",label:"Chat",icon:kS}') && b.includes('{href:"/slots",label:"Slot Generator",icon:TS},{href:"/chat-v2",label:"Chat V2",icon:kS}'));
check("(b) sidebar: Channels directly below Chat V2, mainAdminOnly",
  b.includes('{href:"/chat-v2",label:"Chat V2",icon:kS},{href:"/channels",label:"Channels",icon:LI,mainAdminOnly:!0}'));
check("(b) sidebar guard hides mainAdminOnly from non-main-admin",
  b.includes('if(g.mainAdminOnly&&!(i&&i.email&&i.email.toLowerCase()==="aymen4chand@gmail.com"))return null;'));
check("(b) routes /chat-v2 + /channels present",
  b.includes('{path:"/chat-v2",component:C2e}') && b.includes('{path:"/channels",component:H2e}'));
check("(b) Chat V2 iframe src is the in-panel /chat-v2/index.html, no external V2 URL",
  b.includes(`src:"${V2}"`) && !b.includes("chat-v2-production.up.railway.app"));
check("(b) old Chat (V1) route + iframe removed",
  !b.includes('{path:"/chat",component:Uxe}') && !b.includes('a4chand-chat-production.up.railway.app') && !b.includes('function Uxe('));
check("(b) Channels component gates on main-admin email",
  b.includes('function H2e(){const{data:e}=Nd(),t=e&&e.email&&e.email.toLowerCase()==="aymen4chand@gmail.com"'));
// ---------- (b2) Chat V2 full-screen (Slots pattern), scoped to C2e only ----------
// H2e (Channels) keeps its boxed calc(100dvh - 180px) container by design;
// Uxe (V1 Chat) was removed entirely.
// container by design — only C2e must be full-screen.
const c2e = b.slice(b.indexOf("function C2e(){"), b.indexOf("function H2e(){"));
check("(b2) C2e is full-screen: fixed inset-0, 100dvh, NO Back to Dashboard / Fullscreen buttons",
  c2e.includes('className:"fixed inset-0 w-screen bg-background font-mono"')
  && c2e.includes('style:{height:"100dvh"}')
  && !c2e.includes('" Back to Dashboard"')
  && !c2e.includes('title:o?"Exit fullscreen":"Fullscreen"'));
check("(b2) C2e no longer uses the boxed calc(100dvh - 180px) container",
  !c2e.includes('calc(100dvh - 180px)') && !c2e.includes('minHeight:"480px"'));
check("(b2) C2e keeps in-panel V2 iframe src, loading + error states, Try again",
  c2e.includes(`src:"${V2}"`) && c2e.includes("Loading Chat V2…")
  && c2e.includes("Chat V2 could not be loaded") && c2e.includes('children:"Try again"'));
check("(b2) C2e has no Back to Dashboard / Fullscreen overlay (green hamburger inside Chat V2 is the only nav)",
  !c2e.includes('" Back to Dashboard"') && !c2e.includes('title:o?"Exit fullscreen":"Fullscreen"')
  && !c2e.includes('children:"Fullscreen"') && !c2e.includes('children:"Exit"'));

// ---------- (c) auth: admin vs regular user ----------
const admin = await login("aymen4chand@gmail.com");
const u1 = await login("user1@test.local");
r = await req("GET", "/api/auth/me", admin.token);
check("(c) /api/auth/me as admin returns aymen4chand@gmail.com + role admin",
  r.status === 200 && r.json?.email === "aymen4chand@gmail.com" && r.json?.role === "admin",
  `got ${r.status} ${r.text.slice(0, 200)}`);
r = await req("GET", "/api/auth/me", u1.token);
check("(c) /api/auth/me as user1 returns user1@test.local + role user",
  r.status === 200 && r.json?.email === "user1@test.local" && r.json?.role === "user",
  `got ${r.status} ${r.text.slice(0, 200)}`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
