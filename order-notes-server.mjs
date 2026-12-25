// History Order Note/Label — note text ONLY.
// HARD LIMITS: this module only reads campaigns (id + owner) to check
// ownership and writes its own order_notes table. It NEVER updates
// campaigns/order_slots/history, never touches timing/DUE/metricSchedule,
// quantities or status, and never places/executes anything.
// Completed stays completed, pending stays pending.
import { PgClient, parseDbUrl, escLit, escInt, verifyPanelToken } from "./login-saver-server.mjs";

export const NOTE_MAX = 500;
export function sanitizeNote(v) {
  return String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, NOTE_MAX);
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body), "cache-control": "no-store" });
  res.end(body);
}
function readJson(req, limit = 16384) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on("data", (c) => { size += c.length; if (size > limit) { reject(new Error("Body too large")); req.destroy(); return; } chunks.push(c); });
    req.on("end", () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}); } catch { reject(new Error("Bad JSON")); } });
    req.on("error", reject);
  });
}

export function createOrderNotes({ databaseUrl, sessionSecret, pg: pgOverride }) {
  const pg = pgOverride || new PgClient(parseDbUrl(databaseUrl)); // pgOverride: tests only
  let tableReady = null;
  function ensureTable() {
    if (!tableReady) {
      tableReady = pg.query(
        `CREATE TABLE IF NOT EXISTS order_notes (
           campaign_id INTEGER PRIMARY KEY,
           note TEXT NOT NULL DEFAULT '',
           updated_by INTEGER,
           updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`)
        .catch((e) => { tableReady = null; throw e; });
    }
    return tableReady;
  }
  async function authUser(req) {
    const h = req.headers.authorization || "";
    const token = h.startsWith("Bearer ") ? h.slice(7) : "";
    const userId = verifyPanelToken(token, sessionSecret);
    if (!userId) return null;
    let isAdmin = false;
    try {
      const rows = await pg.query(`SELECT id, role FROM users WHERE id = ${escInt(userId)} LIMIT 1`);
      if (!rows.length) return null;
      isAdmin = rows[0].role === "admin";
    } catch { /* users table unreachable: token sig is the credential the API trusts */ }
    return { userId, isAdmin };
  }
  // Ownership: the order (campaign) must exist and belong to this user,
  // unless admin (same rule the history list uses). Read-only check.
  async function ownedCampaign(auth, campaignId) {
    const rows = await pg.query(
      `SELECT id, user_id FROM campaigns WHERE id = ${escInt(campaignId)} LIMIT 1`);
    if (!rows.length) return null;
    const owner = rows[0].user_id == null ? null : Number(rows[0].user_id);
    if (owner !== auth.userId && !auth.isAdmin) return null;
    return rows[0];
  }

  async function handle(req, res, url) {
    const auth = await authUser(req);
    if (!auth) return sendJson(res, 401, { error: "Login required" });
    await ensureTable();
    const parts = url.pathname.split("/").filter(Boolean); // api, order-notes, [campaignId]
    const tail = parts[2] || "";

    if (req.method === "GET" && !tail) {
      const rows = await pg.query(
        `SELECT n.campaign_id, n.note FROM order_notes n
         JOIN campaigns c ON c.id = n.campaign_id
         ${auth.isAdmin ? "" : `WHERE c.user_id = ${escInt(auth.userId)}`}
         LIMIT 1000`);
      const notes = {};
      for (const r of rows) if (r.note) notes[String(r.campaign_id)] = r.note;
      return sendJson(res, 200, { notes, isAdmin: auth.isAdmin });
    }

    const campaignId = Number(tail);
    if (!Number.isSafeInteger(campaignId) || campaignId <= 0) return sendJson(res, 404, { error: "Not found" });
    if (!(await ownedCampaign(auth, campaignId))) return sendJson(res, 404, { error: "Not found" });

    if (req.method === "GET") {
      const rows = await pg.query(
        `SELECT note FROM order_notes WHERE campaign_id = ${escInt(campaignId)} LIMIT 1`);
      return sendJson(res, 200, { campaignId, note: rows[0]?.note || "" });
    }
    if (req.method === "PUT" || req.method === "PATCH") {
      const body = await readJson(req);
      const note = sanitizeNote(body.note);
      if (!note) {
        // Empty note = remove note display (row deleted, order untouched).
        await pg.query(`DELETE FROM order_notes WHERE campaign_id = ${escInt(campaignId)}`);
        return sendJson(res, 200, { campaignId, note: "" });
      }
      await pg.query(
        `INSERT INTO order_notes (campaign_id, note, updated_by, updated_at)
         VALUES (${escInt(campaignId)}, ${escLit(note)}, ${escInt(auth.userId)}, now())
         ON CONFLICT (campaign_id) DO UPDATE
           SET note = EXCLUDED.note, updated_by = EXCLUDED.updated_by, updated_at = now()`);
      return sendJson(res, 200, { campaignId, note });
    }
    return sendJson(res, 405, { error: "Method not allowed" });
  }
  return { handle };
}
