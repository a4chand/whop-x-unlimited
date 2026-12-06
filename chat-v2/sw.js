/* A4CHAND V2 — service worker.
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
 *  - Reply action: event.reply (Chrome inline reply) posts straight to
 *    /api/chat-v2/messages/reply and the notification closes once the
 *    request settles (10s abort + an ABSOLUTE 8s deadline that closes it
 *    no matter what — the loading can never stick).
 *  - NOTE (2026-12-02): in the APK the notifications are NATIVE
 *    (NotifyService + ReplyReceiver), not this worker — the stuck
 *    spinner there was fixed natively by always cancelling the
 *    notification after a reply. This worker is the browser/PWA path.
 *  - Tapping a notification (body or Open) always lands on Chat V2 HOME
 *    (./index.html, the chat list) — never straight inside a chat; an
 *    already-open client is navigated back home and focused.
 *
 * HONEST LIMIT: if the browser/PWA is fully closed AND force-stopped (or
 * the phone is off), nothing in a web page can wake it — that needs real
 * push via Firebase (FCM). See ~/workspace/chat-app-v2/FCM-SETUP.md —
 * only the user can create those keys (Firebase console, google-services.json,
 * FCM_SERVICE_ACCOUNT_JSON in Railway). This worker does NOT invent them.
 */
var SW_VERSION = "a4cv2-sw-v4";
var PENDING = []; // {id,title,body,tag,conversationId,url,at}

function showNotif(item) {
  var title = item.title || "A4CHAND V2";
  var opts = {
    body: item.body || "New message",
    tag: item.tag || ("a4cv2-" + String(item.id || Date.now())),
    icon: item.icon || "../icon-192.png", // sender's DP when the page passed one, else the app icon
    badge: "../icon-192.png",
    data: { url: item.url || "./index.html", conversationId: item.conversationId || null, id: item.id },
    actions: [
      { action: "open", title: "Open" },
      { action: "reply", title: "Reply", type: "text", placeholder: "Reply…" }
    ],
    renotify: true,
    silent: false,
    vibrate: [120, 60, 120]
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
    PENDING.push({ id: d.tag, title: d.title, body: d.body, tag: d.tag, conversationId: d.conversationId, url: d.url, icon: d.icon || null, at: Date.now() });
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
    title: data.actorName || data.title || "A4CHAND V2",
    body: data.body || data.text || "New message",
    tag: "a4cv2-" + String(data.id || Date.now()),
    conversationId: data.conversationId || data.refId || null,
    url: "./index.html",
    icon: data.actorAvatar || data.icon || null,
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
            title: p.actorName || p.title || "A4CHAND V2",
            body: p.body || "New message",
            tag: "a4cv2-" + String(p.id || p.refId),
            conversationId: p.refId || null,
            url: "./index.html",
            icon: p.actorAvatar || null,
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
  var data = e.notification.data || {};
  // TAP DESTINATION (2026-12-02): tapping a notification opens Chat V2
  // HOME (the chat list) — never straight inside a chat. A client that is
  // already open is navigated back to ./index.html and focused.
  var homeUrl = new URL("./index.html", self.registration.scope).href;
  if (e.action === "reply") {
    // Inline reply (Chrome): send straight to the backend reply endpoint.
    // Contract: POST /api/chat-v2/messages/reply {conversationId, notificationId?, body}
    // LOADING FIX (2026-12-02, hardened): the old code closed the
    // notification FIRST and then waited on an unbounded fetch — Chrome
    // keeps the reply UI spinning until the event settles, so a slow/hung
    // request left the spinner stuck even though the message had been
    // sent. Now the fetch has a 10s abort AND an 8s absolute deadline
    // that closes the notification no matter what, so the loading can
    // never stick. (In the APK the native ReplyReceiver does the same
    // by always cancelling the notification — see the APK wrapper.)
    var text = (e.reply || "").trim();
    if (text && data.conversationId) {
      // Close-once guard: the reply spinner is cleared the moment this
      // notification closes, so it must happen exactly once, whatever
      // the fetch does.
      var closed = false;
      var closeOnce = function () {
        if (closed) return;
        closed = true;
        try { e.notification.close(); } catch (err) {}
      };
      var failNote = function () {
        return self.registration.showNotification("A4CHAND V2", {
          body: "Reply could not be sent — open Chat V2 and resend.",
          tag: "a4cv2-reply-failed",
          icon: "../icon-192.png"
        }).catch(function () {});
      };
      e.waitUntil(
        (function () {
          var ctrl = null;
          try { ctrl = new AbortController(); setTimeout(function () { try { ctrl.abort(); } catch (err) {} }, 10000); } catch (err) {}
          var send = fetch("/api/chat-v2/messages/reply", {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ conversationId: data.conversationId, notificationId: data.id, body: text }),
            signal: ctrl ? ctrl.signal : undefined
          }).then(function (r) {
            closeOnce();
            if (!r.ok) return failNote();
            return null;
          }).catch(function () {
            closeOnce();
            return failNote();
          });
          // ABSOLUTE DEADLINE (2026-12-02): even if the fetch never
          // settles (hung network, worker killed before the abort
          // fires), the notification closes within 8s, so the reply
          // spinner can never stick. The send keeps running in the
          // background; if it later fails the failure notice still posts.
          var deadline = new Promise(function (resolve) {
            setTimeout(function () { closeOnce(); resolve("deadline"); }, 8000);
          });
          return Promise.race([send, deadline]).catch(function () { closeOnce(); });
        })()
      );
      return;
    }
  }
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(function (clients) {
      for (var i = 0; i < clients.length; i++) {
        if (clients[i].url.indexOf("chat-v2") !== -1) {
          return clients[i].navigate(homeUrl).then(function (c) { if (c && c.focus) return c.focus(); }).catch(function () { return clients[i].focus(); });
        }
      }
      return self.clients.openWindow(homeUrl);
    })
  );
});
