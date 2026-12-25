// Schedule Reminder section — tracking + reminder ONLY.
// HARD LINE: this module NEVER places/executes an order. No panel API call,
// no processSlot/callPanelApi, no scheduler that fires anything. It only
// saves a plan snapshot + time, lists it, and reports due status so the
// user can open Multiple Panel and press Execute themselves manually.
import { PgClient, parseDbUrl, escLit, escInt, verifyPanelToken } from "./login-saver-server.mjs";

const STATUSES = ["pending", "done", "cancelled"];

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body), "cache-control": "no-store" });
  res.end(body);
}
// 8MB: lamba script+fields+draft 1MB se barh sakta tha, save fail ho jata tha.
function readJson(req, limit = 8388608) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on("data", (c) => { size += c.length; if (size > limit) { reject(new Error("Body too large")); req.destroy(); return; } chunks.push(c); });
    req.on("end", () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}); } catch { reject(new Error("Bad JSON")); } });
    req.on("error", reject);
  });
}
// Never persist secrets in a saved plan snapshot.
// Script/comment text PERMANENT save hona chahiye: pehle har string 2000
// chars par kat jati thi, is liye lamba generate-slot script schedule se
// wapas kholne par adhoora/khatam lagta tha. Ab script-size strings aur
// saare slot fields (200 se zyada) poore save hote hain, sirf secret
// keys (password/token/cookie/api_key/otp) scrub hoti hain.
function scrub(v, depth = 0) {
  if (depth > 10 || v === null || typeof v !== "object") return typeof v === "string" ? v.slice(0, 120000) : v;
  if (Array.isArray(v)) return v.slice(0, 1000).map((x) => scrub(x, depth + 1));
  const out = {};
  for (const [k, val] of Object.entries(v)) {
    if (/pass|token|cookie|secret|api[_-]?key|otp/i.test(k)) continue;
    out[k] = scrub(val, depth + 1);
  }
  return out;
}
// Video link kabhi loss na ho: link config ke andar bhi (link/videoUrl
// + videoUrl field) permanent rakho, chahe snapshot mein field miss ho.
function ensureLinkInConfig(config, link) {
  const cfg = config && typeof config === "object" && !Array.isArray(config) ? config : {};
  const finalLink = String(link || cfg.link || cfg.videoUrl || cfg.draft?.videoUrl || "").slice(0, 1000);
  if (!finalLink) return { config: cfg, link: "" };
  cfg.link = finalLink; cfg.videoUrl = finalLink;
  cfg.fields = Array.isArray(cfg.fields) ? cfg.fields : [];
  cfg.fields.forEach((x) => { if (x && x.key === "videoUrl") x.value = finalLink; });
  if (!cfg.fields.some((x) => x && x.key === "videoUrl" && x.value === finalLink)) {
    cfg.fields.push({ tag: "INPUT", type: "url", name: "", id: "", placeholder: "https://...",
      key: "videoUrl", label: "Target Video URL", section: "", context: "",
      value: finalLink, checked: false, index: cfg.fields.length });
  }
  return { config: cfg, link: finalLink };
}
function parseTime(v) {
  const t = Date.parse(String(v || ""));
  return Number.isFinite(t) ? t : null;
}

export function createScheduleReminder({ databaseUrl, sessionSecret, pg: pgOverride }) {
  const pg = pgOverride || new PgClient(parseDbUrl(databaseUrl)); // pgOverride: tests only
  let tableReady = null;
  function ensureTable() {
    if (!tableReady) {
      tableReady = pg.query(
        `CREATE TABLE IF NOT EXISTS schedule_reminders (
           id SERIAL PRIMARY KEY,
           user_id INTEGER NOT NULL,
           title TEXT NOT NULL DEFAULT '',
           link TEXT NOT NULL DEFAULT '',
           summary TEXT NOT NULL DEFAULT '',
           config JSONB NOT NULL DEFAULT '{}'::jsonb,
           scheduled_at TIMESTAMPTZ NOT NULL,
           status TEXT NOT NULL DEFAULT 'pending',
           created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
           updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`)
        .then(() => pg.query(`CREATE INDEX IF NOT EXISTS schedule_reminders_user_idx ON schedule_reminders (user_id, scheduled_at)`))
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
  function rowOut(r) {
    let config = r.config;
    if (typeof config === "string") { try { config = JSON.parse(config); } catch { config = {}; } }
    return {
      id: Number(r.id), userId: Number(r.user_id), title: r.title || "", link: r.link || "",
      summary: r.summary || "", config: config || {},
      scheduledAt: new Date(r.scheduled_at).toISOString(), status: r.status,
      createdAt: r.created_at ? new Date(r.created_at).toISOString() : null,
    };
  }
  async function getOwned(auth, id) {
    const rows = await pg.query(`SELECT * FROM schedule_reminders WHERE id = ${escInt(id)} LIMIT 1`);
    if (!rows.length) return null;
    const r = rows[0];
    if (Number(r.user_id) !== auth.userId && !auth.isAdmin) return null;
    return r;
  }

  async function handle(req, res, url) {
    const auth = await authUser(req);
    if (!auth) return sendJson(res, 401, { error: "Login required" });
    await ensureTable();
    const parts = url.pathname.split("/").filter(Boolean); // api, schedule-reminder, [id|due-count]
    const tail = parts[2] || "";

    if (req.method === "GET" && tail === "due-count") {
      const rows = await pg.query(
        `SELECT count(*)::int AS c FROM schedule_reminders
         WHERE status = 'pending' AND scheduled_at <= now()
         ${auth.isAdmin ? "" : `AND user_id = ${escInt(auth.userId)}`}`);
      return sendJson(res, 200, { due: Number(rows[0]?.c || 0) });
    }
    if (req.method === "GET" && !tail) {
      const mine = url.searchParams.get("mine") === "1";
      const includeDeleted = url.searchParams.get("includeDeleted") === "1";
      const conds = [];
      if (!(auth.isAdmin && !mine)) conds.push(`user_id = ${escInt(auth.userId)}`);
      if (!includeDeleted) conds.push(`status <> 'deleted'`);
      const rows = await pg.query(
        `SELECT * FROM schedule_reminders
         ${conds.length ? `WHERE ${conds.join(" AND ")}` : ""}
         ORDER BY (status = 'pending') DESC, scheduled_at ASC LIMIT 200`);
      return sendJson(res, 200, { items: rows.map(rowOut), isAdmin: auth.isAdmin });
    }
    if (req.method === "POST" && !tail) {
      const body = await readJson(req);
      const t = parseTime(body.scheduledAt);
      if (!t) return sendJson(res, 400, { error: "Valid date/time do" });
      if (t < Date.now() - 60000) return sendJson(res, 400, { error: "Time past mein hai — future time set karo" });
      const ensured = ensureLinkInConfig(
        scrub(body.config && typeof body.config === "object" ? body.config : {}), body.link);
      const config = ensured.config;
      const rows = await pg.query(
        `INSERT INTO schedule_reminders (user_id, title, link, summary, config, scheduled_at)
         VALUES (${escInt(auth.userId)}, ${escLit(String(body.title || "").slice(0, 200))},
                 ${escLit(ensured.link)},
                 ${escLit(String(body.summary || "").slice(0, 500))},
                 ${escLit(JSON.stringify(config))}::jsonb,
                 ${escLit(new Date(t).toISOString())}::timestamptz)
         RETURNING *`);
      return sendJson(res, 201, { item: rowOut(rows[0]) });
    }
    const id = Number(tail);
    if (!Number.isSafeInteger(id) || id <= 0) return sendJson(res, 404, { error: "Not found" });
    const existing = await getOwned(auth, id);
    if (!existing) return sendJson(res, 404, { error: "Not found" });
    if (req.method === "PATCH") {
      const body = await readJson(req);
      const sets = [];
      if (body.scheduledAt !== undefined) {
        const t = parseTime(body.scheduledAt);
        if (!t) return sendJson(res, 400, { error: "Valid date/time do" });
        if (t < Date.now() - 60000) return sendJson(res, 400, { error: "Time past mein hai — future time set karo" });
        sets.push(`scheduled_at = ${escLit(new Date(t).toISOString())}::timestamptz`);
        if (existing.status !== "pending") sets.push(`status = 'pending'`);
      }
      if (body.status !== undefined) {
        if (!STATUSES.includes(body.status)) return sendJson(res, 400, { error: "Bad status" });
        sets.push(`status = ${escLit(body.status)}`);
      }
      // Purane saved schedule item ka snapshot repair/backfill (maslan
      // script jo pehle truncate ho gaya tha, device draft se wapas
      // permanent save). Sirf config badalta hai, time/status nahi,
      // aur koi order execute nahi hota.
      if (body.config !== undefined || body.link !== undefined) {
        const base = body.config !== undefined ? body.config
          : (typeof existing.config === "string" ? JSON.parse(existing.config || "{}") : existing.config || {});
        if (!base || typeof base !== "object" || Array.isArray(base))
          return sendJson(res, 400, { error: "Bad config" });
        const ensured = ensureLinkInConfig(scrub(base), body.link || existing.link);
        sets.push(`config = ${escLit(JSON.stringify(ensured.config))}::jsonb`);
        if (ensured.link) sets.push(`link = ${escLit(ensured.link)}`);
      }
      if (body.summary !== undefined) {
        sets.push(`summary = ${escLit(String(body.summary || "").slice(0, 500))}`);
      }
      if (!sets.length) return sendJson(res, 400, { error: "Nothing to update" });
      const rows = await pg.query(
        `UPDATE schedule_reminders SET ${sets.join(", ")}, updated_at = now()
         WHERE id = ${escInt(id)} RETURNING *`);
      return sendJson(res, 200, { item: rowOut(rows[0]) });
    }
    if (req.method === "DELETE") {
      // Soft delete: link/data loss nahi hota, Schedule page se Restore
      // ho sakta hai. Permanent sirf deleted item par, alag confirm se.
      if (url.searchParams.get("permanent") === "1" && existing.status === "deleted") {
        await pg.query(`DELETE FROM schedule_reminders WHERE id = ${escInt(id)}`);
      } else {
        await pg.query(`UPDATE schedule_reminders SET status = ${escLit("deleted")}, updated_at = now() WHERE id = ${escInt(id)}`);
      }
      return sendJson(res, 200, { ok: true });
    }
    return sendJson(res, 405, { error: "Method not allowed" });
  }
  return { handle };
}
