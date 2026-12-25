// Schedule Reminder handler test — fake in-memory pg, no real DB, no orders.
// Run: node test/schedule-reminder-test.mjs
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { createScheduleReminder } from "../schedule-server.mjs";
const client = createRequire(import.meta.url)("../schedule-reminder.js");

const SECRET = "test-secret";
function token(userId) {
  const payload = Buffer.from(JSON.stringify({ userId, ts: Date.now() })).toString("base64url");
  const sig = crypto.createHmac("sha256", SECRET).update(payload).digest("base64url");
  return payload + "." + sig;
}
// Minimal fake pg: pattern-matches the exact SQL shapes schedule-server emits.
const rows = []; let nextId = 1;
const users = { 1: "admin", 2: "user", 3: "user" };
function unesc(s) { return s.replace(/''/g, "'").replace(/\\\\/g, "\\"); }
const fakePg = {
  async query(sql) {
    if (/CREATE TABLE|CREATE INDEX/.test(sql)) return [];
    let m;
    if ((m = sql.match(/SELECT id, role FROM users WHERE id = (\d+)/)))
      return users[m[1]] ? [{ id: m[1], role: users[m[1]] }] : [];
    if (/count\(\*\)/.test(sql)) {
      const um = sql.match(/user_id = (\d+)/);
      return [{ c: rows.filter(r => r.status === "pending" && new Date(r.scheduled_at) <= new Date() && (!um || r.user_id === Number(um[1]))).length }];
    }
    if ((m = sql.match(/INSERT INTO schedule_reminders[\s\S]*VALUES \((\d+), E'((?:[^']|'')*)',\s*E'((?:[^']|'')*)',\s*E'((?:[^']|'')*)',\s*E'((?:[^']|'')*)'::jsonb,\s*E'([^']*)'::timestamptz\)/))) {
      const r = { id: nextId++, user_id: Number(m[1]), title: unesc(m[2]), link: unesc(m[3]),
        summary: unesc(m[4]), config: JSON.parse(unesc(m[5])), scheduled_at: m[6],
        status: "pending", created_at: new Date().toISOString() };
      rows.push(r); return [r];
    }
    if ((m = sql.match(/SELECT \* FROM schedule_reminders WHERE id = (\d+)/)))
      return rows.filter(r => r.id === Number(m[1]));
    if (/SELECT \* FROM schedule_reminders/.test(sql)) {
      const um = sql.match(/user_id = (\d+)/);
      return rows.filter(r => (!um || r.user_id === Number(um[1])) &&
        (!/status <> 'deleted'/.test(sql) || r.status !== "deleted"));
    }
    if ((m = sql.match(/UPDATE schedule_reminders SET ([\s\S]*), updated_at = now\(\)\s*WHERE id = (\d+)/))) {
      const r = rows.find(x => x.id === Number(m[2])); if (!r) return [];
      const sm = m[1].match(/scheduled_at = E'([^']*)'/); if (sm) r.scheduled_at = sm[1];
      const stm = m[1].match(/status = E'([^']*)'/); if (stm) r.status = stm[1];
      const cm = m[1].match(/config = E'((?:[^']|'')*)'::jsonb/); if (cm) r.config = JSON.parse(unesc(cm[1]));
      const sum = m[1].match(/summary = E'((?:[^']|'')*)'/); if (sum) r.summary = unesc(sum[1]);
      const lm = m[1].match(/(?:^|, )link = E'((?:[^']|'')*)'/); if (lm) r.link = unesc(lm[1]);
      return [r];
    }
    if ((m = sql.match(/DELETE FROM schedule_reminders WHERE id = (\d+)/))) {
      const i = rows.findIndex(x => x.id === Number(m[1])); if (i >= 0) rows.splice(i, 1); return [];
    }
    throw new Error("fake pg: unhandled SQL: " + sql.slice(0, 120));
  },
};
const svc = createScheduleReminder({ databaseUrl: "postgres://x", sessionSecret: SECRET, pg: fakePg });
async function call(method, path, userId, body) {
  const req = { method, headers: userId ? { authorization: "Bearer " + token(userId) } : {},
    on(ev, cb) { if (ev === "data" && body) cb(Buffer.from(JSON.stringify(body))); if (ev === "end") cb(); } };
  let status, out = "";
  const res = { writeHead(s) { status = s; }, end(b) { out = b || ""; } };
  await svc.handle(req, res, new URL("http://x" + path));
  return { status, data: JSON.parse(out || "{}") };
}
let pass = 0, fail = 0;
function check(name, cond) { cond ? pass++ : fail++; console.log((cond ? "PASS " : "FAIL ") + name); }

const future = new Date(Date.now() + 24 * 3600000).toISOString();
let r = await call("GET", "/api/schedule-reminder", null);
check("unauth 401", r.status === 401);
r = await call("POST", "/api/schedule-reminder", 2, { title: "EXECUTE 3-SLOT", link: "https://instagram.com/reel/x", summary: "5 fields", scheduledAt: future, config: { route: "/orders/multi-panel", fields: [{ name: "link", value: "https://instagram.com/reel/x" }], password: "SHOULD-NOT-SAVE", nested: { api_key: "nope", qty: 100 } } });
check("create 201", r.status === 201 && r.data.item.status === "pending");
check("secrets scrubbed", !JSON.stringify(r.data.item.config).includes("SHOULD-NOT-SAVE") && !JSON.stringify(r.data.item.config).includes("nope"));
const id = r.data.item.id;
r = await call("POST", "/api/schedule-reminder", 2, { scheduledAt: new Date(Date.now() - 3600000).toISOString() });
check("past time rejected", r.status === 400);
r = await call("GET", "/api/schedule-reminder", 2);
check("owner list sees item", r.data.items.length === 1);
r = await call("GET", "/api/schedule-reminder", 3);
check("other user isolated", r.data.items.length === 0);
r = await call("GET", "/api/schedule-reminder", 1);
check("admin sees all", r.data.items.length === 1 && r.data.isAdmin === true);
r = await call("PATCH", "/api/schedule-reminder/" + id, 3, { status: "cancelled" });
check("other user cannot cancel", r.status === 404);
const sooner = new Date(Date.now() + 3600000).toISOString();
r = await call("PATCH", "/api/schedule-reminder/" + id, 2, { scheduledAt: sooner });
check("edit time", r.status === 200 && r.data.item.scheduledAt === sooner);
rows[0].scheduled_at = new Date(Date.now() - 1000).toISOString(); // simulate due
r = await call("GET", "/api/schedule-reminder/due-count", 2);
check("due-count reminder = 1", r.data.due === 1);
r = await call("PATCH", "/api/schedule-reminder/" + id, 2, { status: "cancelled" });
check("cancel", r.status === 200 && r.data.item.status === "cancelled");
r = await call("GET", "/api/schedule-reminder/due-count", 2);
check("due-count after cancel = 0", r.data.due === 0);
// --- Script permanent save (2026-12-25 bug: script 2000 chars par kat
// jata tha, fields 200 par ruk jate thay, band section miss hota tha) ---
const longScript = ("SLOT 0\nViews: 854\nLikes: 18\nReposts: 3\nShares: 11\nSaves: 10\n\n").repeat(220); // ~15k chars
const manyFields = Array.from({ length: 350 }, (_, i) => ({ tag: "INPUT", type: "number", placeholder: "qty", value: String(i), index: i }));
manyFields.push({ tag: "TEXTAREA", type: "textarea", key: "script", placeholder: "LIVE SEQUENCE PREVIEW (78K / 15 Slots)", value: longScript, index: 350 });
r = await call("POST", "/api/schedule-reminder", 2, {
  title: "EXECUTE PROTOCOL", link: "https://instagram.com/reel/script1", summary: "script test", scheduledAt: future,
  config: { route: "/orders/multi-panel", script: longScript, commentPool: "acha hai\nMashAllah", fields: manyFields,
    draft: { videoUrl: "https://instagram.com/reel/script1", sequencePaste: longScript,
      slots: [{ slotIndex: 0, views: 854, subSlots: [{ views: 100, metricPanelIds: { views: 7 } }] }] },
    password: "SHOULD-NOT-SAVE" },
});
check("long script item created", r.status === 201);
check("script poora save (truncate nahi)", r.data.item.config.script === longScript && r.data.item.config.script.length > 13000);
check("script field poora save", client.scriptFromConfig(r.data.item.config) === longScript);
check("350+ fields save (200 limit khatam)", r.data.item.config.fields.length >= 351);
check("draft subSlots save", r.data.item.config.draft.slots[0].subSlots[0].metricPanelIds.views === 7);
check("secret phir bhi scrubbed", !JSON.stringify(r.data.item.config).includes("SHOULD-NOT-SAVE"));
const scriptId = r.data.item.id;
r = await call("GET", "/api/schedule-reminder", 2);
const listed = r.data.items.find(i => i.id === scriptId);
check("reload/list par script waisa hi", listed && client.scriptFromConfig(listed.config) === longScript);

// Purana item jiska script truncate ho gaya tha: device draft se backfill.
const oldCfg = { route: "/orders/multi-panel", fields: [
  { tag: "INPUT", key: "videoUrl", placeholder: "https://...", value: "https://instagram.com/reel/old1" },
  { tag: "TEXTAREA", key: "script", placeholder: "LIVE SEQUENCE PREVIEW (78K / 15 Slots)", value: longScript.slice(0, 2000) },
]};
r = await call("POST", "/api/schedule-reminder", 2, { title: "OLD", link: "https://instagram.com/reel/old1", scheduledAt: future, config: oldCfg });
const oldId = r.data.item.id;
check("purana truncated script pehchana", client.scriptFromConfig(r.data.item.config).length === 2000);
const draft = { videoUrl: "https://instagram.com/reel/old1", sequencePaste: longScript, commentPool: "pool line", slots: [{ slotIndex: 0, views: 854 }] };
const merged = client.mergeDraftIntoConfig(oldCfg, draft, "https://instagram.com/reel/old1");
check("draft merge script restore karta hai", !!merged && merged.script === longScript &&
  merged.fields.find(f => f.key === "script").value === longScript);
check("link match na ho to merge nahi (jhooti recovery nahi)",
  client.mergeDraftIntoConfig(oldCfg, { ...draft, videoUrl: "https://instagram.com/reel/other" }, "https://instagram.com/reel/old1") === null);
check("draft na ho to merge nahi", client.mergeDraftIntoConfig(oldCfg, null, "https://instagram.com/reel/old1") === null);
r = await call("PATCH", "/api/schedule-reminder/" + oldId, 3, { config: merged });
check("doosra user config backfill nahi kar sakta", r.status === 404);
const statusBefore = rows.find(x => x.id === oldId).status;
r = await call("PATCH", "/api/schedule-reminder/" + oldId, 2, { config: merged, summary: "backfilled" });
check("owner backfill save ho gaya", r.status === 200 && client.scriptFromConfig(r.data.item.config) === longScript);
check("backfill se status/time nahi badla", r.data.item.status === statusBefore && r.data.item.scheduledAt === future);
check("fieldKey script/comments/campaign/videoUrl",
  client.fieldKeyOf("TEXTAREA", "LIVE SEQUENCE PREVIEW (78K / 15 Slots)\n\nSLOT 0") === "script" &&
  client.fieldKeyOf("TEXTAREA", "Yeh video bohat acha hai\nMashAllah") === "commentPool" &&
  client.fieldKeyOf("INPUT", "OP-MULTI") === "campaignName" &&
  client.fieldKeyOf("INPUT", "https://...") === "videoUrl");
r = await call("DELETE", "/api/schedule-reminder/" + scriptId, 2);
check("delete ab bhi kaam karta hai", r.status === 200);

// --- 2026-12-25 alarm/Execute fix ---
const nowT = Date.now();
const dueItem = { id: 11, status: "pending", scheduledAt: new Date(nowT - 1000).toISOString() };
const futureItem = { id: 12, status: "pending", scheduledAt: new Date(nowT + 60000).toISOString() };
let ar = client.alarmDueItems([dueItem, futureItem], {}, {}, nowT);
check("due schedule alarm trigger hota hai", ar.due.length === 1 && ar.due[0].id === 11 && ar.nextAt === nowT + 60000);
ar = client.alarmDueItems([dueItem], { 11: dueItem.scheduledAt }, {}, nowT);
check("Alarm Band (alarmed mark) ke baad dobara alarm nahi", ar.due.length === 0);
ar = client.alarmDueItems([dueItem], {}, { 11: nowT + 300000 }, nowT);
check("snooze par alarm nahi, nextAt snooze time", ar.due.length === 0 && ar.nextAt === nowT + 300000);
ar = client.alarmDueItems([{ ...dueItem, status: "done" }, { ...dueItem, id: 13, status: "cancelled" }], {}, {}, nowT);
check("done/cancelled par alarm nahi", ar.due.length === 0);
const pend = { id: 11, link: "https://instagram.com/reel/x", at: nowT };
check("execute success + wahi link = schedule delete", client.executeOutcomeDeletesSchedule(true, pend, nowT, pend.link) === true);
check("execute fail = schedule retain", client.executeOutcomeDeletesSchedule(false, pend, nowT, pend.link) === false);
check("doosre link ka order schedule delete nahi karta", client.executeOutcomeDeletesSchedule(true, pend, nowT, "https://instagram.com/reel/other") === false);
check("purana pending (12h+) delete nahi karta", client.executeOutcomeDeletesSchedule(true, pend, nowT + 13 * 3600000, pend.link) === false);
check("linkFromConfig videoUrl pehle", client.linkFromConfig({ link: "https://x/1", fields: [{ key: "videoUrl", value: "https://instagram.com/reel/x" }] }) === "https://instagram.com/reel/x");
// Purane schedules intact: pehle wale items ab bhi list mein hain.
r = await call("GET", "/api/schedule-reminder", 2);
check("purane schedules preserve hain", r.data.items.some(i => i.id === oldId) && r.data.items.length >= 2);

// --- Link loss fix: link config ke andar bhi permanent, soft delete/restore ---
r = await call("POST", "/api/schedule-reminder", 2, {
  title: "LINK", link: "https://youtu.be/abc123", scheduledAt: future,
  config: { route: "/orders/multi-panel", fields: [{ tag: "INPUT", placeholder: "OP-MULTI", value: "OP" }] },
});
check("link item created", r.status === 201 && r.data.item.link === "https://youtu.be/abc123");
check("link config.link/videoUrl mein bhi save", r.data.item.config.link === "https://youtu.be/abc123" && r.data.item.config.videoUrl === "https://youtu.be/abc123");
check("link videoUrl field bana kar save", r.data.item.config.fields.some(f => f.key === "videoUrl" && f.value === "https://youtu.be/abc123"));
check("linkFromConfig exact link deta hai", client.linkFromConfig(r.data.item.config) === "https://youtu.be/abc123");
const linkId = r.data.item.id;
r = await call("GET", "/api/schedule-reminder", 2);
check("reload/list par link exact wapas", r.data.items.find(i => i.id === linkId)?.link === "https://youtu.be/abc123");
r = await call("PATCH", "/api/schedule-reminder/" + linkId, 2, { link: "https://www.tiktok.com/@x/video/1" });
check("PATCH link config mein bhi update", r.status === 200 && r.data.item.link === "https://www.tiktok.com/@x/video/1" &&
  client.linkFromConfig(r.data.item.config) === "https://www.tiktok.com/@x/video/1");
r = await call("DELETE", "/api/schedule-reminder/" + linkId, 2);
check("delete soft hai (data loss nahi)", r.status === 200 && rows.find(x => x.id === linkId)?.status === "deleted");
r = await call("GET", "/api/schedule-reminder", 2);
check("deleted active list mein nahi", !r.data.items.some(i => i.id === linkId));
r = await call("GET", "/api/schedule-reminder?includeDeleted=1", 2);
check("deleted Restore ke liye milta hai link समेत", r.data.items.find(i => i.id === linkId)?.link === "https://www.tiktok.com/@x/video/1");
r = await call("PATCH", "/api/schedule-reminder/" + linkId, 2, { status: "pending", scheduledAt: future });
check("restore pending + link intact", r.status === 200 && r.data.item.status === "pending" && r.data.item.link === "https://www.tiktok.com/@x/video/1");
check("fieldKey label se videoUrl pehchanta hai", client.fieldKeyOf("INPUT", "", "Target Video URL") === "videoUrl");

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
