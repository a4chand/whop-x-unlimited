// BOOT Safety views and likes quantity settings, applied to the API bundle at startup
// by server.mjs (which writes the patched bundle to api-server/index.boot-views.mjs).
//
// Three independent toggles, all default OFF, stored on bot_safety:
//   - boot_quantity_boost / bootQuantityBoost (existing):
//       views quantity 1-99 -> +100 (16->116, 54->154); 0/empty and 100+ unchanged.
//   - boot_zero_views_to_100 / bootZeroViewsTo100:
//       views quantity 0 or empty -> 100. Empty means null, undefined, "", "-",
//       or "--" (an already-placed order whose views slot is completely empty,
//       shown as dash/dash in history/slots); "0" counts as 0. Trimmed string
//       variants and the unicode dashes are treated the same way.
//       Views 1-99 and 100+ are unchanged by this toggle.
//   - boot_likes_quantity_boost / bootLikesQuantityBoost: likes quantity 1-9 -> +10 (1->11, 2->12, 5->15, 9->19). Likes 0, empty, null, or dash are unchanged (empty likes never become 10), and likes 10+ are unchanged (10->10, 15->15). This toggle changes ONLY likes. Both views toggles ON: 0/empty->100 (not 200), 1-99->+100, 100+ unchanged.
// The views toggles never change likes/comments/reposts/shares/saves, including
// when they are 0 or empty; the likes toggle never changes views/comments/reposts/shares/saves. All OFF: dash/zero/empty stays exactly as stored.
// Stored quantities/history are never rewritten; values are computed when slots
// and order history are shown and when orders are placed, so toggling OFF
// restores the original quantities exactly and repeated reads never add twice.
//
// The existing startup patch in server.mjs already scopes order placement to
// views and ensures ensureBootQuantityBoostColumn() runs at startup (in the
// bundle, or via the server.mjs migration patch); that function is extended
// below to add the new columns with additive IF NOT EXISTS migrations.

export function applyBootSafetyPatch(src) {
  let patched = src;
  const bootPatch = (label, pattern, replacement) => {
    const next = patched.replace(pattern, replacement);
    console.log(
      "BOOT Safety patch " + label + ": " + (next !== patched ? "applied" : "NOT FOUND")
    );
    patched = next;
  };

  // 1) Schema: expose the new boolean columns (default false) next to the existing one.
  bootPatch(
    "schema",
    /bootQuantityBoost:\s*boolean\("boot_quantity_boost"\)\.notNull\(\)\.default\(false\)/,
    (m) => m + ', bootZeroViewsTo100: boolean("boot_zero_views_to_100").notNull().default(false)' + ', bootLikesQuantityBoost: boolean("boot_likes_quantity_boost").notNull().default(false)'
  );

  // 2) Helpers: read both flags, compute the views quantity, add the new column.
  //    bootEffectiveQty is views-only: 0/"0"/null/undefined/""/"-"/"--" -> 100
  //    when the zero toggle is ON (original value kept when OFF); 1-99 -> +100
  //    when the existing toggle is ON; 100+ and other values unchanged.
  //    applyBootQuantityBoost always sets out.views (even when the stored row
  //    has no views value at all, i.e. undefined) so empty slots become 100;
  //    likes is adjusted only by bootEffectiveLikesQty when that toggle is ON; no other metric field is read or written.
  bootPatch(
    "helpers",
    /async function isBootQuantityBoostOn\(platform\)\s*\{[\s\S]*?async function ensureBootQuantityBoostColumn\(\)\s*\{\s*await pool\.query\("ALTER TABLE bot_safety ADD COLUMN IF NOT EXISTS boot_quantity_boost boolean NOT NULL DEFAULT false"\);\s*\}/,
    [
      'async function getBootSafetyFlags(platform) { try { const [row] = await db.select().from(botSafetyTable).where(eq(botSafetyTable.platform, platform || "instagram")).limit(1); return { boost: !!(row && row.bootQuantityBoost), zeroTo100: !!(row && row.bootZeroViewsTo100), likesBoost: !!(row && row.bootLikesQuantityBoost) }; } catch { return { boost: false, zeroTo100: false, likesBoost: false }; } }',
      'async function isBootQuantityBoostOn(platform) { return (await getBootSafetyFlags(platform)).boost; }',
      'async function isBootZeroViewsTo100On(platform) { return (await getBootSafetyFlags(platform)).zeroTo100; }', 'async function isBootLikesQuantityBoostOn(platform) { return (await getBootSafetyFlags(platform)).likesBoost; }',
      'function bootEffectiveQty(q, on, zeroOn) { if (typeof q === "boolean") return q; const s = typeof q === "string" ? q.trim() : q; if (s === null || s === undefined || s === "" || s === "-" || s === "--" || s === "\u2014" || s === "\u2013") return zeroOn ? 100 : q; const n = Number(s); if (!Number.isFinite(n)) return q; if (n === 0) return zeroOn ? 100 : q; return on && n > 0 && n < 100 ? n + 100 : q; }',
      'function bootEffectiveLikesQty(q, on) { if (!on) return q; if (q === null || q === undefined || typeof q === "boolean") return q; const s = typeof q === "string" ? q.trim() : q; if (s === "" || s === "-" || s === "--" || s === "\u2013" || s === "\u2014" || s === "\u2212") return q; const n = Number(s); if (!Number.isFinite(n)) return q; if (n > 0 && n < 10) return n + 10; return q; }', 'async function applyBootQuantityBoost(rows, platform) { const flags = await getBootSafetyFlags(platform); if ((!flags.boost && !flags.zeroTo100 && !flags.likesBoost) || !Array.isArray(rows)) return rows; return rows.map((row) => { const out = { ...row }; out.views = bootEffectiveQty(out.views, flags.boost, flags.zeroTo100); if ("likes" in out) out.likes = bootEffectiveLikesQty(out.likes, flags.likesBoost); return out; }); }',
      'async function ensureBootQuantityBoostColumn() { await pool.query("ALTER TABLE bot_safety ADD COLUMN IF NOT EXISTS boot_quantity_boost boolean NOT NULL DEFAULT false"); await pool.query("ALTER TABLE bot_safety ADD COLUMN IF NOT EXISTS boot_zero_views_to_100 boolean NOT NULL DEFAULT false"); await pool.query("ALTER TABLE bot_safety ADD COLUMN IF NOT EXISTS boot_likes_quantity_boost boolean NOT NULL DEFAULT false"); }'
    ].join(" ")
  );

  // 3) Settings handler: accept/save each toggle, preserving the others when they are
  //    not sent (so saving any one toggle never resets the other two).
  bootPatch(
    "settings-handler",
    /bootQuantityBoost:\s*typeof\s+body\.bootQuantityBoost\s*===\s*"boolean"\s*\?\s*body\.bootQuantityBoost\s*:\s*[^,}\]]+/,
    (m) =>
      m +
      ', bootZeroViewsTo100: typeof body.bootZeroViewsTo100 === "boolean" ? body.bootZeroViewsTo100 : (config2.bootZeroViewsTo100 ?? false)' + ', bootLikesQuantityBoost: typeof body.bootLikesQuantityBoost === "boolean" ? body.bootLikesQuantityBoost : (config2.bootLikesQuantityBoost ?? false)'
  );

  // 4) Order placement: server.mjs has already scoped the +100 rule to views;
  //    add the zero/empty-views rule right after it, also views only.
  //    finalQty can be NaN here when qty is empty/dash (Math.max of a
  //    non-numeric qty), so fall back to exactly 100 in that case. Likes 1-9 -> +10 is likes-only (0/empty and 10+ unchanged).
  bootPatch(
    "placement",
    /if \(metric === "views" && qty > 0 && qty < 100 && await isBootQuantityBoostOn\(slot\.platform\)\) finalQty = Math\.max\(finalQty, qty \+ 100\);/,
    (m) =>
      m +
      ' if (metric === "views" && typeof qty !== "boolean" && (qty === null || qty === undefined || (typeof qty === "string" && ["", "-", "--", "\u2014", "\u2013"].includes(qty.trim())) || Number(qty) === 0) && await isBootZeroViewsTo100On(slot.platform)) finalQty = Number.isFinite(finalQty) ? Math.max(finalQty, 100) : 100; /* BOOT Safety: zero/empty views -> 100, views only */' + ' if (metric === "likes" && qty > 0 && qty < 10 && await isBootLikesQuantityBoostOn(slot.platform)) finalQty = Math.max(finalQty, qty + 10); /* BOOT Safety: likes 1-9 -> +10, likes only */'
  );

  return patched;
}
