/* WHOP X UNLIMITED $ Chat V2 — service worker.
 * HARD notification rule: when the tab is backgrounded or closed (while the
 * browser/PWA is still alive) new messages / calls / channel posts must
 * still appear as SYSTEM notifications in the phone bar.
 *
 * How it works (no Firebase needed for this layer):
 *  - The page polls /api/notifications + /api/chat-v2/conversations every
 *    5s; when document.hidden it forwards NEW items to this worker, which
 *    shows a system Notification (with a Reply action where supported).
 *  - 'push' events (once the backend sends Web Push / FCM) are shown too.
 *  - 'periodicsync' (chat-v2-poll) re-fetches the pending queue while the
 *    PWA is installed — best effort, Chrome-gated.
 *  - Anything received while no client is open is stored in the SW pending
 *    queue and handed to the page on next open ('get-pending').
 *  - Reply action: event.reply (Chrome inline reply) or the Reply button
 *    opens the app; the page then POSTs /api/chat-v2/messages/reply.
 *
 * HONEST LIMIT: if the browser/PWA is fully closed AND force-stopped (or
 * the phone is off), nothing in a web page can wake it — that needs real
 * push via Firebase (FCM). See ~/workspace/chat-app-v2/FCM-SETUP.md —
 * only the user can create those keys (Firebase console, google-services.json,
 * FCM_SERVICE_ACCOUNT_JSON in Railway). This worker does NOT invent them.
 */
var SW_VERSION = "whopxcv2-sw-v2";
var PENDING = []; // {id,title,body,tag,conversationId,url,at}

function showNotif(item) {
  var title = item.title || "WHOP X UNLIMITED $ Chat V2";
  var opts = {
    body: item.body || "New message",
    tag: item.tag || ("whopxcv2-" + String(item.id || Date.now())),
    icon: "./icon.png",
    badge: "./icon.png",
    data: { url: item.url || "./index.html", conversationId: item.conversationId || null, id: item.id },
    actions: [
      { action: "open", title: "Open" },
      { action: "reply", title: "Reply", type: "text", placeholder: "Reply…" }
    ],
    renotify: true,
    silent: false
  };
  return self.registration.showNotification(title, opts);
}

self.addEventListener("install", function (e) { self.skipWaiting(); });
self.addEventListener("activate", function (e) {
  e.waitUntil(self.clients.claim());
});

// Page -> SW: show a system notification (page is backgrounded), or ask for pending.
self.addEventListener("message", function (e) {
  var d = e.data || {};
  if (d.type === "notify") {
    PENDING.push({ id: d.tag, title: d.title, body: d.body, tag: d.tag, conversationId: d.conversationId, url: d.url, at: Date.now() });
    e.waitUntil(showNotif(d));
  } else if (d.type === "get-pending") {
    var items = PENDING.slice();
    PENDING = [];
    if (e.source) e.source.postMessage({ type: "pending", items: items });
  }
});

// Real push (Web Push / FCM via the backend, once configured).
self.addEventListener("push", function (e) {
  var data = {};
  try { data = e.data ? e.data.json() : {}; } catch (err) { data = { body: e.data ? e.data.text() : "" }; }
  var item = {
    title: data.actorName || data.title || "WHOP X UNLIMITED $ Chat V2",
    body: data.body || data.text || "New message",
    tag: "whopxcv2-" + String(data.id || Date.now()),
    conversationId: data.conversationId || data.refId || null,
    url: "./index.html",
    id: data.id
  };
  PENDING.push(item);
  e.waitUntil(showNotif(item));
});

// Periodic background sync (installed PWA, Chrome): poll the pending queue.
self.addEventListener("periodicsync", function (e) {
  if (e.tag !== "chat-v2-poll") return;
  e.waitUntil(
    fetch("/api/notifications/pending", { credentials: "include" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        if (!j || !Array.isArray(j.pending)) return null;
        var jobs = j.pending.slice(0, 5).map(function (p) {
          var item = {
            title: p.actorName || p.title || "WHOP X UNLIMITED $ Chat V2",
            body: p.body || "New message",
            tag: "whopxcv2-" + String(p.id || p.refId),
            conversationId: p.refId || null,
            url: "./index.html",
            id: p.id
          };
          PENDING.push(item);
          return showNotif(item);
        });
        return Promise.all(jobs);
      })
      .catch(function () { return null; })
  );
});

self.addEventListener("notificationclick", function (e) {
  e.notification.close();
  var data = e.notification.data || {};
  var url = data.url || "./index.html";
  if (e.action === "reply") {
    // Inline reply (Chrome): send straight to the backend reply endpoint.
    // Contract: POST /api/chat-v2/messages/reply {conversationId, notificationId?, body}
    var text = (e.reply || "").trim();
    if (text && data.conversationId) {
      e.waitUntil(
        fetch("/api/chat-v2/messages/reply", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ conversationId: data.conversationId, notificationId: data.id, body: text })
        }).catch(function () { return null; })
      );
      return;
    }
  }
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(function (clients) {
      for (var i = 0; i < clients.length; i++) {
        if (clients[i].url.indexOf("chat-v2") !== -1) { clients[i].focus(); return; }
      }
      return self.clients.openWindow(url);
    })
  );
});
