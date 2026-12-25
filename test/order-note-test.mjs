// History Order Note/Label test — fake in-memory pg, no real DB, no orders placed.
// Run: node test/order-note-test.mjs
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import { createOrderNotes, sanitizeNote } from "../order-notes-server.mjs";
const client = createRequire(import.meta.url)("../order-note.js");

const SECRET = "test-secret";
function token(userId) {
  const payload = Buffer.from(JSON.stringify({ userId, ts: Date.now() })).toString("base64url");
  const sig = crypto.createHmac("sha256", SECRET).update(payload).digest("base64url");
  return payload + "." + sig;
}
let pass = 0, fail = 0;
const check = (n, c) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n); };

// Fake DB: users 1=admin, 2=user A, 3=user B.
// Campaigns carry timing/quantity/status fields that must stay byte-identical.
const users = { 1: "admin", 2: "user", 3: "user" };
const campaigns = [
  { id: 3, user_id: 2, status: "active", total_slots: 22, completed_slots: 5,
    next_order_at: "2026-12-25T02:02:00.000Z", total_views: 3000, likes_ratio: 0.08 },
  { id: 4, user_id: 3, status: "completed", total_slots: 10, completed_slots: 10,
    next_order_at: null, total_views: 1000, likes_ratio: 0.05 },
];
const campaignsBefore = JSON.stringify(campaigns);
const notesRows = new Map(); // campaign_id -> {campaign_id, note, updated_by}
const queries = [];
function unesc(s) { return s.replace(/\\'/g, "'").replace(/\\\\/g, "\\"); }
const fakePg = {
  async query(sql) {
    queries.push(sql);
    if (/CREATE TABLE/.test(sql)) return [];
    let m;
    if ((m = sql.match(/SELECT id, role FROM users WHERE id = (\d+)/)))
      return users[m[1]] ? [{ id: m[1], role: users[m[1]] }] : [];
    if ((m = sql.match(/SELECT id, user_id FROM campaigns WHERE id = (\d+)/)))
      return campaigns.filter(c => c.id === Number(m[1])).map(c => ({ id: c.id, user_id: c.user_id }));
    if (/SELECT n\.campaign_id, n\.note FROM order_notes n/.test(sql)) {
      const um = sql.match(/WHERE c\.user_id = (\d+)/);
      return [...notesRows.values()].filter(r => {
        const c = campaigns.find(x => x.id === r.campaign_id);
        return c && (!um || c.user_id === Number(um[1]));
      }).map(r => ({ campaign_id: r.campaign_id, note: r.note }));
    }
    if ((m = sql.match(/SELECT note FROM order_notes WHERE campaign_id = (\d+)/))) {
      const r = notesRows.get(Number(m[1])); return r ? [{ note: r.note }] : [];
    }
    if ((m = sql.match(/INSERT INTO order_notes \(campaign_id, note, updated_by, updated_at\)\s*VALUES \((\d+), E'((?:\\'|[^'])*)', (\d+), now\(\)\)/))) {
      const r = { campaign_id: Number(m[1]), note: unesc(m[2]), updated_by: Number(m[3]) };
      notesRows.set(r.campaign_id, r); return [r];
    }
    if ((m = sql.match(/DELETE FROM order_notes WHERE campaign_id = (\d+)/))) {
      notesRows.delete(Number(m[1])); return [];
    }
    throw new Error("Unexpected SQL in test: " + sql.slice(0, 120));
  },
};

const handler = createOrderNotes({ sessionSecret: SECRET, pg: fakePg }).handle;
async function call(method, path, { user, body } = {}) {
  const req = {
    method, headers: user ? { authorization: "Bearer " + token(user) } : {},
    on(ev, cb) {
      if (ev === "data" && body !== undefined) cb(Buffer.from(JSON.stringify(body)));
      if (ev === "end") cb();
    },
    destroy() {},
  };
  let status = 0, text = "";
  const res = { headersSent: false, writeHead(s) { status = s; this.headersSent = true; }, end(t) { text = t || ""; } };
  await handler(req, res, new URL("http://localhost" + path));
  return { status, json: text ? JSON.parse(text) : null };
}

// Auth + ownership
check("bina login 401", (await call("GET", "/api/order-notes")).status === 401);
check("doosre user (B) ka order note PUT 404", (await call("PUT", "/api/order-notes/4", { user: 2, body: { note: "hack" } })).status === 404);
check("doosre user ka note GET 404", (await call("GET", "/api/order-notes/4", { user: 2 })).status === 404);
check("na-maujood order 404", (await call("PUT", "/api/order-notes/999", { user: 2, body: { note: "x" } })).status === 404);

// Save -> list + detail read (reload simulation: fresh GETs)
let r = await call("PUT", "/api/order-notes/3", { user: 2, body: { note: "  client   wala order  " } });
check("save note 200 + trim/normalize", r.status === 200 && r.json.note === "client wala order");
r = await call("GET", "/api/order-notes", { user: 2 });
check("list mein note show (history row)", r.json.notes["3"] === "client wala order");
r = await call("GET", "/api/order-notes/3", { user: 2 });
check("detail mein note show (reload ke baad)", r.json.note === "client wala order");
r = await call("GET", "/api/order-notes", { user: 3 });
check("doosre user ki list mein note nahi", !("3" in r.json.notes));

// Edit
r = await call("PUT", "/api/order-notes/3", { user: 2, body: { note: "kal check karna 'urgent'" } });
check("edit note (quote ke saath)", r.status === 200 && r.json.note === "kal check karna 'urgent'");
check("edited note stored sahi", notesRows.get(3).note === "kal check karna 'urgent'");

// Admin sees/edits all (existing history rule)
r = await call("GET", "/api/order-notes", { user: 1 });
check("admin list mein sab notes", r.json.notes["3"] === "kal check karna 'urgent'" && r.json.isAdmin === true);
r = await call("PUT", "/api/order-notes/4", { user: 1, body: { note: "admin note" } });
check("admin doosre order par note laga sakta hai", r.status === 200 && r.json.note === "admin note");

// Clear = empty removes display/row
r = await call("PUT", "/api/order-notes/3", { user: 2, body: { note: "   " } });
check("khaali note -> note '' wapas", r.status === 200 && r.json.note === "");
r = await call("GET", "/api/order-notes", { user: 2 });
check("clear ke baad list se gayab", !("3" in r.json.notes) && !notesRows.has(3));

// Length cap
r = await call("PUT", "/api/order-notes/3", { user: 2, body: { note: "x".repeat(900) } });
check("note 500 chars par cap", r.json.note.length === 500);
await call("PUT", "/api/order-notes/3", { user: 2, body: { note: "" } });

// HARD LIMITS proof: order fields unchanged, no forbidden SQL/calls
check("campaign timing/quantity/status byte-identical", JSON.stringify(campaigns) === campaignsBefore);
check("koi UPDATE campaigns/order_slots/history SQL nahi",
  !queries.some(q => /UPDATE\s+(campaigns|order_slots|history)\b/i.test(q) ||
                      /INSERT INTO\s+(campaigns|order_slots|history)\b/i.test(q) ||
                      /DELETE FROM\s+(campaigns|order_slots|history)\b/i.test(q)));
const serverSrc = fs.readFileSync(new URL("../order-notes-server.mjs", import.meta.url), "utf8");
const clientSrc = fs.readFileSync(new URL("../order-note.js", import.meta.url), "utf8");
const codeOnly = (serverSrc + clientSrc).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
check("code mein placement/executor call nahi",
  !/callPanelApi|processSlot|metric_schedule|metricSchedule|next_order_at|scheduled_at/.test(codeOnly));
check("client sirf /api/order-notes call karta hai",
  (clientSrc.match(/fetch\(/g) || []).length === 2 && !/fetch\("\/api\/(?!order-notes)/.test(clientSrc));

// Client pure helpers
check("client sanitizeNote trim+cap", client.sanitizeNote("  a   b ") === "a b" && client.sanitizeNote("y".repeat(900)).length === 500);
check("client href se campaign id", client.campaignIdFromHref("/history/3") === "3" &&
  client.campaignIdFromHref("/history") === null && client.campaignIdFromHref("/orders/3") === null);
check("server sanitizeNote empty", sanitizeNote(null) === "" && sanitizeNote("  ") === "");

console.log(`\n${pass}/${pass + fail} PASS`);
process.exit(fail ? 1 : 0);
