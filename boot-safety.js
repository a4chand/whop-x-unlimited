/* BOOT Safety quantity settings (views and likes; stored quantities are never rewritten):
   1) "+100 Views Quantity (below 100)": views 1-99 -> +100 (16->116, 54->154), 100+ unchanged.
   2) "Zero Views -> 100": views 0 or empty (null/undefined/""/"-"/"--", shown as dash/dash) -> 100.
   3) "+10 Likes Quantity (below 10)": likes 1-9 -> +10 (1->11, 5->15, 9->19); likes 0/empty/null/dash and 10+ unchanged. This toggle changes ONLY likes. The three toggles are independent; both views toggles ON: 0/empty->100 (not 200), 1-99->+100, 100+ unchanged.
   The views toggles never change likes/comments/reposts/shares/saves; the likes toggle never changes views/comments/reposts/shares/saves. OFF = exactly as before. */
(function () {
  if (window.__bootSafetyInstalled) return;
  window.__bootSafetyInstalled = true;
  var P = ["instagram", "tiktok"];
  function tok() {
    try { return localStorage.getItem("a4s_token") || localStorage.getItem("token") || ""; }
    catch (e) { return ""; }
  }
  function api(p, o) {
    var t = tok();
    if (!t) return Promise.reject(new Error("not signed in"));
    o = o || {};
    return fetch("/api/bot-safety", {
      method: o.method || "GET",
      headers: { Authorization: "Bearer " + t, "Content-Type": "application/json", "x-app-platform": p },
      body: o.body ? JSON.stringify(o.body) : undefined
    }).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    });
  }
  function rename() {
    if (!document.body) return;
    var w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), n;
    while ((n = w.nextNode())) {
      if (n.nodeValue && n.nodeValue.indexOf("Bot Safety") !== -1)
        n.nodeValue = n.nodeValue.split("Bot Safety").join("BOOT Safety");
    }
  }
  function save(field, on, tg, st, onMsg, offMsg) {
    tg.disabled = true;
    st.textContent = "Saving...";
    var body = {};
    body[field] = on;
    Promise.all(P.map(function (p) { return api(p, { method: "PATCH", body: body }); }))
      .then(function () { st.textContent = on ? onMsg : offMsg; })
      .catch(function () { tg.checked = !on; st.textContent = "Save failed - setting unchanged."; })
      .then(function () { tg.disabled = false; });
  }
  function mount() {
    rename();
    if (location.pathname.indexOf("bot-safety") === -1) return;
    if (document.getElementById("boot-safety-quantity")) return;
    var main = document.querySelector("main") || document.body;
    if (!main) return;
    var card = document.createElement("div");
    card.id = "boot-safety-quantity";
    card.style.cssText = "margin:16px;padding:16px;border:1px solid rgba(255,215,0,.45);border-radius:12px;background:rgba(20,20,20,.92);color:#fff";
    card.innerHTML =
      '<div style="font-weight:700;font-size:18px">BOOT Safety</div>' +
      '<label style="display:flex;gap:10px;align-items:center;margin-top:10px;cursor:pointer">' +
        '<input type="checkbox" id="boot-safety-quantity-toggle" style="width:20px;height:20px">' +
        '<span><b>+100 Views Quantity (below 100)</b> - views only: when ON, views quantity 1-99 automatically gets +100 (16 to 116, 54 to 154), including already-placed orders and order history. Views 100 or more (e.g. 105) is unchanged. Likes, comments, reposts, shares and saves are never changed by this toggle. When OFF, everything works exactly as before.</span>' +
      '</label>' +
      '<div id="boot-safety-quantity-status" style="margin-top:8px;opacity:.85;font-size:13px">Loading...</div>' +
      '<label style="display:flex;gap:10px;align-items:center;margin-top:14px;cursor:pointer">' +
        '<input type="checkbox" id="boot-safety-zero-views-toggle" style="width:20px;height:20px">' +
        '<span><b>Zero Views \u2192 100</b> - views only: when ON, views quantity 0 or completely empty (shown as - / -- in slots and order history, including already-placed orders) automatically becomes 100 in slots, order history and order placement. Views 1-99 and 100+ are not changed by this toggle, and likes, comments, reposts, shares and saves are never changed by this toggle (including when they are 0 or empty). When OFF, 0/empty views stays exactly as stored.</span>' +
      '</label>' +
      '<div id="boot-safety-zero-views-status" style="margin-top:8px;opacity:.85;font-size:13px">Loading...</div>' + '<label style="display:flex;gap:10px;align-items:flex-start;cursor:pointer;margin-top:14px">' + '<input type="checkbox" id="boot-safety-likes-quantity-toggle" style="width:20px;height:20px">' + '<span><b>+10 Likes Quantity (below 10)</b> - likes only: when ON, likes quantity 1-9 automatically becomes +10 (1->11, 5->15, 9->19) in slots, order history (including already-placed orders) and order placement. Likes 0, empty, null or dash are unchanged (empty likes never become 10), and likes 10+ are unchanged. Views, comments, reposts, shares and saves are never changed by this toggle. When OFF, likes stay exactly as stored.</span>' + '</label>' + '<div id="boot-safety-likes-quantity-status" style="margin-top:8px;opacity:.85;font-size:13px">Loading...</div>';
    main.insertBefore(card, main.firstChild);
    var tg = card.querySelector("#boot-safety-quantity-toggle");
    var st = card.querySelector("#boot-safety-quantity-status");
    var zg = card.querySelector("#boot-safety-zero-views-toggle");
    var zs = card.querySelector("#boot-safety-zero-views-status"); var lg = card.querySelector("#boot-safety-likes-quantity-toggle"); var ls = card.querySelector("#boot-safety-likes-quantity-status");
    Promise.all(P.map(function (p) { return api(p).catch(function () { return null; }); }))
      .then(function (rows) {
        var on = rows.some(function (r) { return r && r.bootQuantityBoost; });
        tg.checked = !!on;
        st.textContent = on ? "ON - views 1-99 show +100." : "OFF - quantities show exactly as before.";
        var zon = rows.some(function (r) { return r && r.bootZeroViewsTo100; });
        zg.checked = !!zon;
        zs.textContent = zon ? "ON - 0/empty views shows/places as 100." : "OFF - 0/empty views stays exactly as stored."; var lon = rows.some(function (r) { return r && r.bootLikesQuantityBoost; }); lg.checked = !!lon; ls.textContent = lon ? "ON - likes 1-9 show +10." : "OFF - likes show exactly as stored.";
      });
    tg.addEventListener("change", function () {
      save("bootQuantityBoost", tg.checked, tg, st,
        "ON - views 1-99 now show +100 in orders and history. Reload history to see it.",
        "OFF - quantities show exactly as before.");
    });
    zg.addEventListener("change", function () {
      save("bootZeroViewsTo100", zg.checked, zg, zs,
        "ON - 0/empty views now shows/places as 100 in orders and history. Reload history to see it.",
        "OFF - 0/empty views stays exactly as stored."); }); lg.addEventListener("change", function () { save("bootLikesQuantityBoost", lg.checked, lg, ls, "ON - likes 1-9 now show +10 in orders and history. Reload history to see it.", "OFF - likes stay exactly as stored.");
    });
  }
  function start() {
    mount();
    new MutationObserver(function () { mount(); }).observe(document.body, { childList: true, subtree: true });
  }
  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start);
  setInterval(mount, 1500);
})();
