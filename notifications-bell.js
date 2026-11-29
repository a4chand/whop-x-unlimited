// WHOP X UNLIMITED $ panel — notifications bell (standalone, no React bundle changes).
// Reads the panel Bearer token from localStorage key "a4s_token" (the key the
// built app uses), polls GET /api/notifications every 30s, and shows a fixed
// bell (bottom-right) with an unread badge + dropdown list. Clicking an item
// marks it read; "Mark all read" marks everything read. Hidden when logged out.
(function () {
  var TOKEN_KEYS = ["a4s_token", "token"];
  var POLL_MS = 30000;

  function getToken() {
    try {
      for (var i = 0; i < TOKEN_KEYS.length; i++) {
        var t = localStorage.getItem(TOKEN_KEYS[i]);
        if (t) return t;
      }
    } catch (e) {}
    return null;
  }

  function api(path, opts) {
    var token = getToken();
    if (!token) return Promise.resolve(null);
    return fetch(path, Object.assign({}, opts || {}, {
      headers: Object.assign({ Authorization: "Bearer " + token }, (opts && opts.headers) || {})
    })).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
  }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }

  function fmtTime(v) {
    try { return new Date(v).toLocaleString(); } catch (e) { return String(v || ""); }
  }

  var btn, badge, panel, listEl, emptyEl, allBtn, wrap;

  function build() {
    if (document.getElementById("a4c-notify-bell")) return;
    wrap = el("div");
    wrap.id = "a4c-notify-wrap";
    wrap.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:9999;font-family:inherit;";
    btn = el("button");
    btn.id = "a4c-notify-bell";
    btn.type = "button";
    btn.title = "Notifications";
    btn.setAttribute("aria-label", "Notifications");
    btn.style.cssText = "position:relative;width:48px;height:48px;border-radius:50%;border:1px solid #333;background:#111;color:#fff;font-size:22px;cursor:pointer;box-shadow:0 4px 16px rgba(0,0,0,.5);";
    btn.textContent = "\uD83D\uDD14";
    badge = el("span");
    badge.id = "a4c-notify-badge";
    badge.style.cssText = "position:absolute;top:-4px;right:-4px;min-width:20px;height:20px;padding:0 5px;border-radius:10px;background:#00c853;color:#000;font-size:12px;font-weight:700;line-height:20px;text-align:center;display:none;";
    btn.appendChild(badge);
    panel = el("div");
    panel.id = "a4c-notify-panel";
    panel.style.cssText = "display:none;position:absolute;right:0;bottom:58px;width:min(360px,calc(100vw - 32px));max-height:60vh;overflow:auto;background:#111;color:#eee;border:1px solid #333;border-radius:12px;box-shadow:0 8px 32px rgba(0,0,0,.6);";
    var head = el("div");
    head.style.cssText = "display:flex;justify-content:space-between;align-items:center;padding:10px 12px;border-bottom:1px solid #333;position:sticky;top:0;background:#111;";
    head.appendChild(el("strong", null, "Notifications"));
    allBtn = el("button", null, "Mark all read");
    allBtn.type = "button";
    allBtn.style.cssText = "background:none;border:none;color:#00e676;font-size:12px;cursor:pointer;padding:2px 4px;";
    allBtn.addEventListener("click", function (ev) {
      ev.stopPropagation();
      api("/api/notifications/read-all", { method: "POST" }).then(function () { refresh(); });
    });
    head.appendChild(allBtn);
    panel.appendChild(head);
    listEl = el("div");
    panel.appendChild(listEl);
    emptyEl = el("div", null, "No notifications yet.");
    emptyEl.style.cssText = "padding:16px 12px;color:#888;font-size:13px;text-align:center;";
    btn.addEventListener("click", function (ev) {
      ev.stopPropagation();
      var open = panel.style.display === "block";
      panel.style.display = open ? "none" : "block";
      if (!open) refresh();
    });
    document.addEventListener("click", function (ev) {
      if (panel.style.display === "block" && !wrap.contains(ev.target)) panel.style.display = "none";
    });
    wrap.appendChild(panel);
    wrap.appendChild(btn);
    document.body.appendChild(wrap);
  }

  function render(data) {
    if (!data) return;
    var items = Array.isArray(data.notifications) ? data.notifications : [];
    var unread = typeof data.unreadCount === "number" ? data.unreadCount : items.filter(function (n) { return !n.isRead; }).length;
    badge.style.display = unread > 0 ? "block" : "none";
    badge.textContent = unread > 99 ? "99+" : String(unread);
    listEl.innerHTML = "";
    if (!items.length) { listEl.appendChild(emptyEl); return; }
    items.forEach(function (n) {
      var row = el("div");
      row.style.cssText = "padding:10px 12px;border-bottom:1px solid #222;cursor:pointer;background:" + (n.isRead ? "transparent" : "rgba(0,230,118,.07)") + ";";
      var title = el("div", null, (n.actorName ? n.actorName + " — " : "") + (n.title || n.kind));
      title.style.cssText = "font-size:13px;font-weight:700;";
      var sub = el("div", null, (n.section || "") + (n.itemName ? " · " + n.itemName : ""));
      sub.style.cssText = "font-size:12px;color:#aaa;margin-top:2px;";
      if (n.body) {
        var body = el("div", null, n.body);
        body.style.cssText = "font-size:12px;color:#ccc;margin-top:2px;";
        row.appendChild(title); row.appendChild(sub); row.appendChild(body);
      } else {
        row.appendChild(title); row.appendChild(sub);
      }
      var when = el("div", null, fmtTime(n.createdAt));
      when.style.cssText = "font-size:11px;color:#777;margin-top:4px;";
      row.appendChild(when);
      row.addEventListener("click", function () {
        if (!n.isRead) {
          api("/api/notifications/" + n.id + "/read", { method: "POST" }).then(function () { refresh(); });
        }
      });
      listEl.appendChild(row);
    });
  }

  function refresh() {
    if (!getToken()) { if (wrap) wrap.style.display = "none"; return; }
    if (wrap) wrap.style.display = "block";
    api("/api/notifications").then(render);
  }

  function init() {
    if (!document.body) { document.addEventListener("DOMContentLoaded", init); return; }
    build();
    refresh();
    setInterval(refresh, POLL_MS);
    // The app writes the token on login; re-check visibility periodically
    // in case the user logs in/out without a reload.
    setInterval(function () {
      if (wrap) wrap.style.display = getToken() ? "block" : "none";
    }, 5000);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
