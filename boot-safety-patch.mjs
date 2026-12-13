// BOOT Safety views-only quantity settings, applied to the API bundle at startup
// by server.mjs (which writes the patched bundle to api-server/index.boot-views.mjs).
//
// Two independent toggles, both default OFF, stored on bot_safety:
//   - boot_quantity_boost / bootQuantityBoost (existing):
//       views quantity 1-99 -> +100 (16->116, 54->154); 0 and 100+ unchanged.
//   - boot_zero_views_to_100 / bootZeroViewsTo100 (new):
//       views quantity exactly 0 -> 100; 1-99 and 100+ unchanged by this toggle.
// Both ON: 0->100 (not 200), 1-99->+100, 100+ unchanged.
// Only views: likes/comments/reposts/shares/saves are never changed, including at 0.
// Stored quantities/history are never rewritten; values are computed when slots
// and order history are shown and when orders are placed, so toggling OFF
// restores the original quantities exactly and repeated reads never add twice.
//
// The existing startup patch in server.mjs already scopes order placement to
// views and ensures ensureBootQuantityBoostColumn() runs at startup (in the
// bundle, or via the server.mjs migration patch); that function is extended
// below to add the new column with an additive IF NOT EXISTS migration.

export function applyBootSafetyPatch(src) {
  let patched = src;
  const bootPatch = (label, pattern, replacement) => {
    const next = patched.replace(pattern, replacement);
    console.log(
      "BOOT Safety patch " + label + ": " + (next !== patched ? "applied" : "NOT FOUND")
    );
    patched = next;
  };

  // 1) Schema: expose the new boolean column (default false) next to the existing one.
  bootPatch(
    "schema",
    /bootQuantityBoost:\s*boolean\("boot_quantity_boost"\)\.notNull\(\)\.default\(false\)/,
    (m) => m + ', bootZeroViewsTo100: boolean("boot_zero_views_to_100").notNull().default(false)'
  );

  // 2) Helpers: read both flags, compute the views quantity, add the new column.
  bootPatch(
    "helpers",
    /async function isBootQuantityBoostOn\(platform\)\s*\{[\s\S]*?async function ensureBootQuantityBoostColumn\(\)\s*\{\s*await pool\.query\("ALTER TABLE bot_safety ADD COLUMN IF NOT EXISTS boot_quantity_boost boolean NOT NULL DEFAULT false"\);\s*\}/,
    [
      'async function getBootSafetyFlags(platform) { try { const [row] = await db.select().from(botSafetyTable).where(eq(botSafetyTable.platform, platform || "instagram")).limit(1); return { boost: !!(row && row.bootQuantityBoost), zeroTo100: !!(row && row.bootZeroViewsTo100) }; } catch { return { boost: false, zeroTo100: false }; } }',
      'async function isBootQuantityBoostOn(platform) { return (await getBootSafetyFlags(platform)).boost; }',
      'async function isBootZeroViewsTo100On(platform) { return (await getBootSafetyFlags(platform)).zeroTo100; }',
      'function bootEffectiveQty(q, on, zeroOn) { if (q === null || q === undefined || q === "" || typeof q === "boolean") return q; const n = Number(q); if (!Number.isFinite(n)) return q; if (n === 0) return zeroOn ? 100 : q; return on && n > 0 && n < 100 ? n + 100 : q; }',
      'async function applyBootQuantityBoost(rows, platform) { const flags = await getBootSafetyFlags(platform); if ((!flags.boost && !flags.zeroTo100) || !Array.isArray(rows)) return rows; return rows.map((row) => { const out = { ...row }; if ("views" in out) out.views = bootEffectiveQty(out.views, flags.boost, flags.zeroTo100); return out; }); }',
      'async function ensureBootQuantityBoostColumn() { await pool.query("ALTER TABLE bot_safety ADD COLUMN IF NOT EXISTS boot_quantity_boost boolean NOT NULL DEFAULT false"); await pool.query("ALTER TABLE bot_safety ADD COLUMN IF NOT EXISTS boot_zero_views_to_100 boolean NOT NULL DEFAULT false"); }'
    ].join(" ")
  );

  // 3) Settings handler: accept/save the new toggle, preserving it when it is
  //    not sent (so saving one toggle never resets the other).
  bootPatch(
    "settings-handler",
    /bootQuantityBoost:\s*typeof\s+body\.bootQuantityBoost\s*===\s*"boolean"\s*\?\s*body\.bootQuantityBoost\s*:\s*[^,}\]]+/,
    (m) =>
      m +
      ', bootZeroViewsTo100: typeof body.bootZeroViewsTo100 === "boolean" ? body.bootZeroViewsTo100 : (config2.bootZeroViewsTo100 ?? false)'
  );

  // 4) Order placement: server.mjs has already scoped the +100 rule to views;
  //    add the zero-views rule right after it, also views only.
  bootPatch(
    "zero-views-placement",
    /if \(metric === "views" && qty > 0 && qty < 100 && await isBootQuantityBoostOn\(slot\.platform\)\) finalQty = Math\.max\(finalQty, qty \+ 100\);/,
    (m) =>
      m +
      ' if (metric === "views" && qty !== null && qty !== undefined && qty !== "" && Number(qty) === 0 && await isBootZeroViewsTo100On(slot.platform)) finalQty = Math.max(finalQty, 100); /* BOOT Safety: zero views -> 100, views only */'
  );

  return patched;
}
