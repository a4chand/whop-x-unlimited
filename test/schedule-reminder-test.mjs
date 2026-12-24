// Schedule Reminder handler test — fake in-memory pg, no real DB, no orders.
// Run: node test/schedule-reminder-test.mjs
import crypto from "node:crypto";
import { createScheduleReminder } from "../schedule-server.mjs";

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
      const um = sql.match(/WHERE user_id = (\d+)/);
      return rows.filter(r => !um || r.user_id === Number(um[1]));
    }
    if ((m = sql.match(/UPDATE schedule_reminders SET ([\s\S]*), updated_at = now\(\)\s*WHERE id = (\d+)/))) {
      const r = rows.find(x => x.id === Number(m[2])); if (!r) return [];
      const sm = m[1].match(/scheduled_at = E'([^']*)'/); if (sm) r.scheduled_at = sm[1];
      const stm = m[1].match(/status = E'([^']*)'/); if (stm) r.status = stm[1];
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
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
