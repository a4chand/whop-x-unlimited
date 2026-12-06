// Panel notifications fan-out — local test (fetch-based).
// Run against a locally running panel:
//   cd ~/workspace/zip-to-app/panel-repo && DATABASE_URL='postgres://a4chand:a4chand-local@localhost:5432/a4chand_panel_test' SESSION_SECRET='test-secret-for-local-notify-only' PORT=5000 API_PORT=5001 node server.mjs
//   node test/notifications-test.mjs
// Prereq: test DB seeded with admin aymen4chand@gmail.com (id 1, main admin),
// user1@test.local (id 2) and user2@test.local (id 3), all password 'testpass123'.
const BASE = process.env.PANEL_BASE || "http://localhost:5000";
const TS = Date.now();
let pass = 0, fail = 0;
function check(name, ok, extra = "") {
  if (ok) { pass++; console.log(`PASS  ${name}`); }
  else { fail++; console.log(`FAIL  ${name} ${extra}`); }
}
async function req(method, path, token, body, isForm = false) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (body !== undefined) {
    if (isForm) { payload = body; } // FormData: fetch sets the multipart boundary
    else { headers["Content-Type"] = "application/json"; payload = JSON.stringify(body); }
  }
  const res = await fetch(BASE + path, { method, headers, body: payload });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, json, text };
}
async function login(email) {
  const r = await req("POST", "/api/auth/login", null, { email, password: "testpass123" });
  if (r.status !== 200 || !r.json?.token) throw new Error(`login ${email} failed: ${r.status} ${r.text}`);
  return { token: r.json.token, user: r.json.user };
}
async function notifs(token) {
  const r = await req("GET", "/api/notifications", token);
  if (r.status !== 200) throw new Error(`GET notifications failed: ${r.status} ${r.text}`);
  return r.json;
}
const has = (list, kind, refId) => list.notifications.some((n) => n.kind === kind && n.refId === refId);
const countKind = (list, kind, refId) => list.notifications.filter((n) => n.kind === kind && (refId === undefined || n.refId === refId)).length;

const admin = await login("aymen4chand@gmail.com");
const u1 = await login("user1@test.local");
const u2 = await login("user2@test.local");
console.log(`logged in: admin id=${admin.user.id}, user1 id=${u1.user.id}, user2 id=${u2.user.id}`);

// ---------- (a) draft everyone ----------
const draftPayload = { videoUrl: "https://example.com/v1", service: "views", quantity: 100 };
let r = await req("POST", "/api/draft-orders", admin.token, { campaignName: `NotifyTest Everyone ${TS}`, payload: draftPayload, visibility: "everyone" });
check("(a) draft everyone: create 201", r.status === 201, `got ${r.status} ${r.text.slice(0, 200)}`);
const draftEveryoneId = r.json?.id;
const [n1a, n2a, na] = [await notifs(u1.token), await notifs(u2.token), await notifs(admin.token)];
check("(a) draft everyone: user1 notified", has(n1a, "draft_order_shared", draftEveryoneId));
check("(a) draft everyone: user2 notified", has(n2a, "draft_order_shared", draftEveryoneId));
check("(a) draft everyone: admin NOT notified (actor)", !has(na, "draft_order_shared", draftEveryoneId));

// ---------- (b) draft selected [user1] ----------
r = await req("POST", "/api/draft-orders", admin.token, { campaignName: `NotifyTest Selected ${TS}`, payload: draftPayload, visibility: "selected", sharedUserIds: [u1.user.id] });
check("(b) draft selected: create 201", r.status === 201, `got ${r.status} ${r.text.slice(0, 200)}`);
const draftSelId = r.json?.id;
const [n1b, n2b] = [await notifs(u1.token), await notifs(u2.token)];
check("(b) draft selected: only user1 notified", has(n1b, "draft_order_shared", draftSelId) && !has(n2b, "draft_order_shared", draftSelId));

// ---------- (c) draft private ----------
r = await req("POST", "/api/draft-orders", admin.token, { campaignName: `NotifyTest Private ${TS}`, payload: draftPayload, visibility: "private" });
check("(c) draft private: create 201", r.status === 201, `got ${r.status} ${r.text.slice(0, 200)}`);
const draftPrivId = r.json?.id;
const [n1c, n2c] = [await notifs(u1.token), await notifs(u2.token)];
check("(c) draft private: nobody notified", !has(n1c, "draft_order_shared", draftPrivId) && !has(n2c, "draft_order_shared", draftPrivId));

// ---------- (d) editors create + delete ----------
const edForm = new FormData();
edForm.append("title", `NotifyTest Editor ${TS}`);
edForm.append("platform", "other");
r = await req("POST", "/api/editors", admin.token, edForm, true);
check("(d) editors create 201", r.status === 201, `got ${r.status} ${r.text.slice(0, 200)}`);
const editorId = r.json?.id;
const [n1d, n2d, nad] = [await notifs(u1.token), await notifs(u2.token), await notifs(admin.token)];
check("(d) editors create: both users notified", has(n1d, "editors_upload", editorId) && has(n2d, "editors_upload", editorId));
check("(d) editors create: admin NOT notified", !has(nad, "editors_upload", editorId));
r = await req("DELETE", `/api/editors/${editorId}`, admin.token);
check("(d) editors delete 200", r.status === 200, `got ${r.status} ${r.text.slice(0, 200)}`);
const [n1d2, n2d2] = [await notifs(u1.token), await notifs(u2.token)];
check("(d) editors delete: both users notified", has(n1d2, "editors_delete", editorId) && has(n2d2, "editors_delete", editorId));

// ---------- (e) new-slot create + delete ----------
const slotForm = new FormData();
slotForm.append("title", `NotifyTest Slot ${TS}`);
slotForm.append("script", "test script");
r = await req("POST", "/api/slots-items", admin.token, slotForm, true);
check("(e) new-slot create 201", r.status === 201, `got ${r.status} ${r.text.slice(0, 200)}`);
const slotId = r.json?.id;
const [n1e, n2e] = [await notifs(u1.token), await notifs(u2.token)];
check("(e) new-slot create: both users notified", has(n1e, "slot_upload", slotId) && has(n2e, "slot_upload", slotId));
r = await req("DELETE", `/api/slots-items/${slotId}`, admin.token);
check("(e) new-slot delete 200", r.status === 200, `got ${r.status} ${r.text.slice(0, 200)}`);
const [n1e2, n2e2] = [await notifs(u1.token), await notifs(u2.token)];
check("(e) new-slot delete: both users notified", has(n1e2, "slot_delete", slotId) && has(n2e2, "slot_delete", slotId));

// ---------- (f) approved-slot create ----------
const aslotForm = new FormData();
aslotForm.append("title", `NotifyTest ApprovedSlot ${TS}`);
aslotForm.append("script", "approved test script");
r = await req("POST", "/api/approved-slots", admin.token, aslotForm, true);
check("(f) approved-slot create 201", r.status === 201, `got ${r.status} ${r.text.slice(0, 200)}`);
const aslotId = r.json?.id;
const [n1f, n2f] = [await notifs(u1.token), await notifs(u2.token)];
check("(f) approved-slot create: both users notified", has(n1f, "approved_slot_upload", aslotId) && has(n2f, "approved_slot_upload", aslotId));
// cleanup approved item (after assertions)
await req("DELETE", `/api/approved-slots/${aslotId}`, admin.token);

// ---------- (g) move new -> approved ----------
const mForm = new FormData();
mForm.append("title", `NotifyTest MoveSlot ${TS}`);
mForm.append("script", "move me");
r = await req("POST", "/api/slots-items", admin.token, mForm, true);
check("(g) move: slot create 201", r.status === 201, `got ${r.status} ${r.text.slice(0, 200)}`);
const moveSlotId = r.json?.id;
r = await req("POST", `/api/slots-items/${moveSlotId}/move`, admin.token);
check("(g) move: move 201", r.status === 201, `got ${r.status} ${r.text.slice(0, 200)}`);
const movedApprovedId = r.json?.id;
const [n1g, n2g] = [await notifs(u1.token), await notifs(u2.token)];
check("(g) move: both users get slot_moved_to_approved", has(n1g, "slot_moved_to_approved", movedApprovedId) && has(n2g, "slot_moved_to_approved", movedApprovedId));
const slotsList = await req("GET", "/api/slots-items", admin.token);
check("(g) move: item gone from New Slots", Array.isArray(slotsList.json) && !slotsList.json.some((x) => x.id === moveSlotId));
// cleanup moved approved item (after assertions)
await req("DELETE", `/api/approved-slots/${movedApprovedId}`, admin.token);

// ---------- (h) dedupe: re-PATCH same visibility ----------
const beforeH = await notifs(u1.token);
const beforeCount = countKind(beforeH, "draft_order_shared", draftEveryoneId);
r = await req("PATCH", `/api/draft-orders/${draftEveryoneId}`, admin.token, { visibility: "everyone", sharedUserIds: [] });
check("(h) dedupe: re-PATCH same visibility 200", r.status === 200, `got ${r.status} ${r.text.slice(0, 200)}`);
const afterH = await notifs(u1.token);
check("(h) dedupe: no duplicate notification", countKind(afterH, "draft_order_shared", draftEveryoneId) === beforeCount, `before=${beforeCount} after=${countKind(afterH, "draft_order_shared", draftEveryoneId)}`);
// PATCH visibility change (private draft -> everyone) notifies newly included
r = await req("PATCH", `/api/draft-orders/${draftPrivId}`, admin.token, { visibility: "everyone" });
check("(h2) PATCH private->everyone 200", r.status === 200, `got ${r.status} ${r.text.slice(0, 200)}`);
const [n1h2, n2h2] = [await notifs(u1.token), await notifs(u2.token)];
check("(h2) PATCH private->everyone: both users notified", has(n1h2, "draft_order_shared", draftPrivId) && has(n2h2, "draft_order_shared", draftPrivId));

// ---------- (i) GET / read / read-all / cross-user 404 ----------
const list1 = await notifs(u1.token);
check("(i) GET: returns notifications + unreadCount", Array.isArray(list1.notifications) && typeof list1.unreadCount === "number" && list1.unreadCount > 0, `unreadCount=${list1.unreadCount}`);
const shapeOk = list1.notifications.length > 0 && ["id", "actorName", "actorAvatar", "section", "kind", "title", "body", "itemName", "refType", "refId", "isRead", "createdAt"].every((k) => k in list1.notifications[0]);
check("(i) GET: response shape has all fields", shapeOk);
const unreadOne = list1.notifications.find((n) => !n.isRead);
if (!unreadOne) { check("(i) read: found an unread notification to read", false); }
else {
  r = await req("POST", `/api/notifications/${unreadOne.id}/read`, u1.token);
  check("(i) read: 200 + isRead true", r.status === 200 && r.json?.isRead === true, `got ${r.status} ${r.text.slice(0, 200)}`);
}
r = await req("POST", "/api/notifications/read-all", u1.token);
check("(i) read-all: 200", r.status === 200, `got ${r.status} ${r.text.slice(0, 200)}`);
const afterReadAll = await notifs(u1.token);
check("(i) read-all: unreadCount is 0", afterReadAll.unreadCount === 0, `got ${afterReadAll.unreadCount}`);
// cross-user: user1 tries to read a user2 notification (user2 still has unread)
const list2 = await notifs(u2.token);
const u2Unread = list2.notifications.find((n) => !n.isRead);
if (!u2Unread) { check("(i) cross-user: found a user2 unread notification", false); }
else {
  r = await req("POST", `/api/notifications/${u2Unread.id}/read`, u1.token);
  check("(i) cross-user read: 404", r.status === 404, `got ${r.status} ${r.text.slice(0, 200)}`);
}
const afterCross = await notifs(u2.token);
check("(i) cross-user: user2 notification still unread", afterCross.notifications.some((n) => n.id === u2Unread?.id && !n.isRead));

// ---------- (j) actorAvatar: sender DP rides on fan-out rows ----------
// Admin has no DP here, so rows carry null; set one, create an editor,
// and the fan-out row must carry it; clear it again afterwards.
const edFormJ = new FormData();
edFormJ.append("title", `NotifyTest NoDP ${TS}`);
edFormJ.append("platform", "other");
r = await req("POST", "/api/editors", admin.token, edFormJ, true);
check("(j) editor create 201", r.status === 201, `got ${r.status} ${r.text.slice(0, 120)}`);
const noDpEditorId = r.json?.id;
const n1j0 = await notifs(u1.token);
const noDpRow = n1j0.notifications.find((n) => n.kind === "editors_upload" && n.refId === noDpEditorId);
check("(j) actorAvatar null when actor has no DP", !!noDpRow && noDpRow.actorAvatar === null, `got ${JSON.stringify(noDpRow)}`);
await req("DELETE", `/api/editors/${noDpEditorId}`, admin.token);
r = await req("POST", "/api/chat-v2/profile", admin.token, { username: "A4CHAND Admin", dpUrl: "https://example.com/dp-admin.png" });
check("(j) set admin DP 200", r.status === 200 && r.json?.dpUrl === "https://example.com/dp-admin.png", `got ${r.status} ${r.text.slice(0, 160)}`);
const edFormJ2 = new FormData();
edFormJ2.append("title", `NotifyTest WithDP ${TS}`);
edFormJ2.append("platform", "other");
r = await req("POST", "/api/editors", admin.token, edFormJ2, true);
check("(j) editor create with DP 201", r.status === 201, `got ${r.status} ${r.text.slice(0, 120)}`);
const dpEditorId = r.json?.id;
const n1j = await notifs(u1.token);
const dpRow = n1j.notifications.find((n) => n.kind === "editors_upload" && n.refId === dpEditorId);
check("(j) actorAvatar is the actor DP on the fan-out row", !!dpRow && dpRow.actorAvatar === "https://example.com/dp-admin.png", `got ${JSON.stringify(dpRow)}`);
const pendJ = await req("GET", "/api/notifications/pending", u1.token);
const dpPendRow = (pendJ.json?.pending || []).find((n) => n.kind === "editors_upload" && n.refId === dpEditorId);
check("(j) pending queue exposes the same actorAvatar", !!dpPendRow && dpPendRow.actorAvatar === "https://example.com/dp-admin.png", `got ${JSON.stringify(dpPendRow)}`);
await req("DELETE", `/api/editors/${dpEditorId}`, admin.token);
r = await req("POST", "/api/chat-v2/profile", admin.token, { username: "A4CHAND Admin", dpUrl: "" });
check("(j) clear admin DP 200 (cleanup)", r.status === 200 && r.json?.dpUrl === null, `got ${r.status} ${r.text.slice(0, 160)}`);

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
