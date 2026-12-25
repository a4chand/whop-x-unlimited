/* BOOT Safety delay time — ORDER HISTORY DISPLAY SYNC ONLY.
   The delay setting itself already exists: BOOT Safety page ->
   "BOT SAFETY TIMING" schedule config (name "BOT SAFETY ACTIVE",
   defaultDelayMinutes + delaysEnabled + per-metric delayMinutes,
   views always 0), stored via /api/orders/schedule-configs.
   This script only READS that setting (GET) and shows the current
   delay time on already-placed orders in Order History (/history
   list + /history/:id slot breakdown), so changing the setting
   changes what history shows, and turning delays off removes it.
   It never places, re-places, re-delays or rewrites any order,
   never writes stored history, and does not touch actual
   placement/execution timing or the other BOOT Safety toggles
   (+100 views, zero views -> 100, +10 likes).
   Slot breakdown display: in a non-views metric cell with a delay
   badge, the pending "DUE <clock time>" line is hidden and only
   "⏱ N min delay ke baad aayega" shows. Views DUE and completed
   "AT ..." lines stay. Delay off removes the badge and restores
   the DUE clock line. The order still fires at its stored DUE;
   only the clock text on screen is hidden. */
(function () {
  "use strict";
  var METRICS = ["likes", "comments", "shares", "reposts", "saves"];
  var CONFIG_NAME = "BOT SAFETY ACTIVE";

  /* Pure: configs array -> display model or null (off / removed / 0). */
  function computeDisplay(configs) {
    if (!Array.isArray(configs)) return null;
    var cfg = null;
    for (var i = 0; i < configs.length; i++) {
      if (configs[i] && configs[i].name === CONFIG_NAME) { cfg = configs[i]; break; }
    }
    if (!cfg || cfg.delaysEnabled === false) return null;
    var fallback = Math.max(0, Math.round(Number(cfg.defaultDelayMinutes) || 0));
    var schedule = cfg.schedule && typeof cfg.schedule === "object" ? cfg.schedule : {};
    var perMetric = {};
    var any = false;
    METRICS.forEach(function (m) {
      var raw = schedule[m] && typeof schedule[m] === "object" ? schedule[m] : {};
      if (raw.enabled === false) { perMetric[m] = 0; return; }
      var v = Number(raw.delayMinutes != null ? raw.delayMinutes : fallback);
      perMetric[m] = Number.isFinite(v) ? Math.max(0, Math.round(v)) : fallback;
      if (perMetric[m] > 0) any = true;
    });
    if (!any) return null;
    var values = METRICS.map(function (m) { return perMetric[m]; });
    var uniform = values.every(function (v) { return v === values[0]; });
    var label = uniform
      ? values[0] + " min delay"
      : METRICS.filter(function (m) { return perMetric[m] > 0; })
          .map(function (m) { return m + " " + perMetric[m] + " min"; }).join(" · ") + " delay";
    return { perMetric: perMetric, label: label, sig: label };
  }

  var api = { computeDisplay: computeDisplay };
  if (typeof module !== "undefined" && module.exports) { module.exports = api; return; }
  if (typeof window === "undefined" || typeof document === "undefined") return;
  window.__bootDelayHistory = api;
  if (window.__bootDelayHistoryInstalled) return;
  window.__bootDelayHistoryInstalled = true;

  var current = null; // display model or null
  var fetching = false;

  function token() {
    try { return localStorage.getItem("a4s_token") || localStorage.getItem("token") || ""; }
    catch (e) { return ""; }
  }
  function fetchPlatform(platform) {
    return fetch("/api/orders/schedule-configs", {
      headers: { Authorization: "Bearer " + token(), "x-app-platform": platform }
    }).then(function (r) { return r.ok ? r.json() : []; }).catch(function () { return []; });
  }
  function refresh() {
    if (fetching || !token()) return;
    fetching = true;
    Promise.all([fetchPlatform("instagram"), fetchPlatform("tiktok")])
      .then(function (lists) {
        var models = lists.map(computeDisplay).filter(Boolean);
        current = models[0] || null;
        render();
      })
      .catch(function () { /* keep last known display */ })
      .then(function () { fetching = false; });
  }

  function restoreDueLines() {
    document.querySelectorAll('[data-boot-delay-hidden="1"]').forEach(function (n) {
      n.style.display = "";
      delete n.dataset.bootDelayHidden;
    });
  }
  function clearBadges() {
    restoreDueLines();
    document.querySelectorAll(".boot-delay-sync").forEach(function (n) { n.remove(); });
  }
  function badge(text, block) {
    var s = document.createElement(block ? "div" : "span");
    s.className = "boot-delay-sync";
    s.dataset.sig = current.sig;
    s.textContent = "⏱ " + text;
    s.style.cssText = block
      ? "margin-top:2px;font-size:8px;font-weight:700;color:#22d3ee;white-space:normal;line-height:1.3"
      : "display:inline-block;margin-left:8px;padding:1px 7px;border:1px solid rgba(34,211,238,.5);border-radius:999px;font-size:10px;font-weight:800;color:#22d3ee;white-space:nowrap;vertical-align:middle";
    return s;
  }
  function hasBadge(el) {
    var b = el.querySelector(":scope > .boot-delay-sync");
    return b && b.dataset.sig === current.sig;
  }

  function render() {
    if (!document.body) return;
    var onHistory = location.pathname === "/history" || location.pathname.indexOf("/history/") === 0;
    if (!onHistory || !current) { clearBadges(); return; }
    var main = document.querySelector("main") || document.body;

    /* 1) Banner at top of history: current BOOT Safety delay, all orders. */
    var banner = main.querySelector(":scope > .boot-delay-sync-banner");
    if (!banner || banner.dataset.sig !== current.sig) {
      if (banner) banner.remove();
      banner = document.createElement("div");
      banner.className = "boot-delay-sync boot-delay-sync-banner";
      banner.dataset.sig = current.sig;
      banner.style.cssText = "margin:12px 16px;padding:10px 14px;border:1px solid rgba(34,211,238,.45);border-radius:10px;background:rgba(8,47,73,.55);color:#a5f3fc;font-size:13px;font-weight:700";
      banner.textContent = "⏱ BOOT Safety Delay: " + current.label +
        " — likes/comments/shares/reposts/saves views ke baad itni der se (views 0 min). " +
        "History ke saare orders par yehi time show ho raha hai; delay off karne se ye hat jayega.";
      main.insertBefore(banner, main.firstChild);
    }

    /* 2) History list: chip on every order/campaign row link. */
    if (location.pathname === "/history") {
      main.querySelectorAll('a[href^="/history/"]').forEach(function (a) {
        var old = a.querySelector(":scope > .boot-delay-sync");
        if (old && old.dataset.sig !== current.sig) old.remove();
        if (!hasBadge(a)) a.appendChild(badge(current.label, false));
      });
    }

    /* 3) History detail slot breakdown: badge in each non-views
          metric cell that has a quantity, with that metric's delay. */
    main.querySelectorAll("table").forEach(function (table) {
      var heads = Array.prototype.map.call(
        table.querySelectorAll("thead th"),
        function (th) { return th.textContent.trim().toLowerCase(); });
      if (heads.indexOf("scheduled") === -1) return;
      var colMetric = {};
      heads.forEach(function (h, idx) { if (METRICS.indexOf(h) !== -1) colMetric[idx] = h; });
      if (!Object.keys(colMetric).length) return;
      table.querySelectorAll("tbody tr").forEach(function (tr) {
        Array.prototype.forEach.call(tr.children, function (td, idx) {
          var metric = colMetric[idx];
          if (!metric) return;
          var mins = current.perMetric[metric];
          var old = td.querySelector(":scope > .boot-delay-sync");
          var qtyEl = td.children[0];
          var hasQty = qtyEl && /^[\d,]+$/.test(qtyEl.textContent.trim());
          /* Pending "DUE <clock>" line: hide it while this cell shows a
             delay badge, restore it otherwise (delay off / no qty /
             cell completed and line now reads "AT ..."). Display only;
             the stored DUE/fire time itself is never touched. */
          Array.prototype.forEach.call(td.children, function (child) {
            if (child.classList && child.classList.contains("boot-delay-sync")) return;
            var isDueClock = /^DUE\s+\d/.test(child.textContent.trim());
            if (isDueClock && mins && hasQty) {
              child.dataset.bootDelayHidden = "1";
              child.style.display = "none";
            } else if (child.dataset && child.dataset.bootDelayHidden) {
              child.style.display = "";
              delete child.dataset.bootDelayHidden;
            }
          });
          if (!mins || !hasQty) {
            if (old) old.remove();
            return;
          }
          var want = mins + " min delay ke baad aayega";
          if (old && old.dataset.sig === current.sig && old.textContent.indexOf(want) !== -1) return;
          if (old) old.remove();
          td.appendChild(badge(want, true));
        });
      });
    });
  }

  refresh();
  setInterval(refresh, 15000);   // setting change/off -> history syncs
  setInterval(render, 1500);     // SPA route changes + table re-renders
})();
