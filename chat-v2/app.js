/* WHOP X UNLIMITED $ Chat V2 — standalone frontend (rewrite).
 * Uses the panel session (Bearer a4s_token from localStorage). NO separate
 * login. NO open user list: contact only by exact username or email search.
 *
 * BACKEND CONTRACT (api-server /api/chat-v2/* + /api/notifications/*):
 *   GET  /api/chat-v2/me                                  -> {id,username,name,email,isMainAdmin}
 *   GET  /api/chat-v2/search?username=|q=|email=          -> {user:{id,username,name,email}|null}
 *   POST /api/chat-v2/conversations {username}            -> 201 DM (200 existing); {type:"group",title,usernames,bio,dpUrl} -> 201
 *   GET  /api/chat-v2/conversations                       -> BARE ARRAY of shaped conversations
 *   GET  /api/chat-v2/conversations/:id/messages          -> {messages:[{id,conversationId,senderId,senderName,body,mediaType,mediaUrl,viewOnce,viewedOnce,durationSec,status:"sent"|"delivered"|"read",edited,editedAt,replyTo,createdAt}],hasMore}
 *   POST /api/chat-v2/conversations/:id/messages {body,mediaType?,mediaUrl?,mediaSize?,viewOnce?,durationSec?,replyTo?} -> 201
 *   POST /api/chat-v2/conversations/:id/typing {state:"typing"|"recording"|"none"} -> {ok,state}
 *   GET  /api/chat-v2/conversations/:id/typing -> {typing:[{userId,name,state,updatedAt}]} (fresh <10s, other members only)
 *   GET  /api/chat-v2/typing -> {typing:[{conversationId,userId,name,state,updatedAt}]} (bulk, for the chat-list preview)
 *   POST /api/chat-v2/conversations/:id/delivered -> {ok,deliveredCount} (explicit delivery ack: a notification reached my device)
 *   POST /api/chat-v2/messages/reply {conversationId,notificationId?,body} -> 201
 *   PATCH /api/chat-v2/messages/:id {body}                (edit own, <=15 min)
 *   POST /api/chat-v2/messages/:id/delete {mode:"for-me"|"for-everyone"}
 *   POST /api/chat-v2/conversations/:id/read
 *   POST /api/chat-v2/conversations/:id/favorite {favorite?} (toggle)
 *   POST /api/chat-v2/conversations/:id/pin {pinned?} (toggle)
 *   DELETE /api/chat-v2/conversations/:id                (delete/leave for me)
 *   PATCH /api/chat-v2/conversations/:id {title?,bio?,dpUrl?} (group edit)
 *   GET  /api/chat-v2/unread                             -> {conversations,totalUnread}
 *   GET  /api/chat-v2/status; POST /api/chat-v2/status {caption?,mediaUrl?} (caption-only)
 *   GET  /api/chat-v2/calls; POST /api/chat-v2/calls {conversationId,kind:"audio"|"video"} -> 201 {id,status,ringing}
 *   PATCH /api/chat-v2/calls/:id {status:"answered"|"declined"|"missed"}
 *   GET  /api/chat-v2/calls/incoming -> ringing calls for me (callee)
 *   GET  /api/chat-v2/calls/:id/signal -> {offer,answer,ice,status,ringing}
 *   POST /api/chat-v2/calls/:id/offer {sdp} (caller); POST .../answer {sdp} (callee)
 *   POST /api/chat-v2/calls/:id/ice {candidate}
 *   POST /api/chat-v2/upload (multipart file) -> 201 {url,filename,mimeType,size}; GET /api/chat-v2/media/:file (?audio=1 serves legacy .webm voice as audio/webm)
 *   POST /api/chat-v2/profile {name?,username?,dpUrl?} -> saved panel user (name IS username; dpUrl -> avatar_url)
 *   POST /api/chat-v2/presence/offline -> {ok,isOnline:false,lastSeen} (pagehide, keepalive)
 *   GET  /api/chat-v2/channels; GET /api/chat-v2/channels/:id/messages; POST /api/chat-v2/channels/:id/messages {body,...} (main admin only)
 *   GET  /api/chat-v2/presence/:userId -> {userId,lastSeen,isOnline}
 *   POST /api/chat-v2/presence/heartbeat -> {ok,isOnline:true,lastSeen}
 *   POST /api/chat-v2/push/subscribe {fcmToken,platform?}
 *   GET  /api/chat-v2/contacts -> [{peerId,username,name,email,customName}]
 *   POST /api/chat-v2/contacts/:peerId {name}            (rename; empty clears)
 *   POST /api/chat-v2/block {userId}; POST /api/chat-v2/unblock {userId}; GET /api/chat-v2/blocked
 *   GET  /api/notifications; GET /api/notifications/pending
 *   POST /api/notifications/:id/read; POST /api/notifications/read-all
 *   GET  /api/auth/me for the login gate.
 *
 * Rules this frontend follows:
 *  - Server is the source of truth for chats/messages. localStorage holds
 *    ONLY a net-off outbox, keyed PER USER (key includes the logged-in user
 *    id; if the stored owner differs, the old outbox is wiped).
 *  - A 404 on ONE endpoint never flips the whole app offline — only that
 *    feature is marked unavailable. 401 shows the login gate.
 *  - Ticks come from server message.status only: sent = single grey tick,
 *    delivered = double grey ticks, read = double BLUE ticks. Delivered
 *    means the recipient's device actually received it (explicit delivery
 *    ack: a notification reached them, or a foreground thread fetch) —
 *    NEVER merely "online" and NEVER a background/hidden fetch. Read means
 *    the recipient opened the chat (markRead, foreground only).
 *  - Delivery is poll-based (no WebSocket in this app): the open thread
 *    re-fetches every 2s and the list every 5s, so a message appears on the
 *    other side within ~2s and the double tick follows within ~2s after
 *    that. Presence heartbeat is every 10s; closing the app stamps offline
 *    at once (pagehide + hidden-for-1s), never a 60s linger.
 *  - The panel shell's bell + any wrapper buttons are hidden from inside
 *    this iframe (same origin) while Chat V2 is open — there is no bell
 *    inside Chat V2 itself. The top-right three-dot shows ONLY Link Device
 *    + Edit. The thread header has NO three-dot.
 */
(function () {
  "use strict";
  var ADMIN_EMAIL = "aymen4chand@gmail.com";
  var TOKEN_KEYS = ["a4s_token", "token"];
  var POLL_MS = 5000, HEARTBEAT_MS = 10000, THREAD_POLL_MS = 2000, CALL_POLL_MS = 2000;
  var STUN = { iceServers: [{ urls: "stun:stun.l.google.com:19302" }, { urls: "stun:stun1.l.google.com:19302" }] };
  // Real panel sidebar, same items + order + routes as the panel itself
  // (assets bundle sidebar): Dashboard, Bot Safety, Panels, Orders group
  // (Scheduled / Multi-Panel / Auto / Ratio / Custom), Draft Orders, Slot
  // Generator, Chat, Chat V2, Channels (main admin only), Editors & Updates,
  // New Slots, Approved Slots, History, Help Center, Panel Home.
  // [label, route, children?, mainAdminOnly?]
  var PANEL_MENU = [
    ["Dashboard", "/dashboard"], ["Bot Safety", "/bot-safety"], ["Panels", "/panels"],
    ["Orders", null, [["Scheduled", "/orders/scheduled"], ["Multi-Panel", "/orders/multi-panel"], ["Auto", "/orders/auto"], ["Ratio", "/orders/ratio"], ["Custom", "/orders/custom"]]],
    ["Draft Orders", "/draft-orders"], ["Slot Generator", "/slots"],
    ["Chat", "/chat"], ["Chat V2", "/chat-v2"], ["Channels", "/channels", null, true],
    ["Editors & Updates", "/editors"], ["New Slots", "/slots-items"], ["Approved Slots", "/approved-slots"],
    ["History", "/history"], ["Help Center", "/help"], ["Panel Home", "/"]
  ];

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function fmtTime(v) { if (!v) return ""; var d = new Date(v); if (isNaN(d)) return String(v); return pad(d.getHours()) + ":" + pad(d.getMinutes()); }
  function fmtDateTime(v) { if (!v) return ""; var d = new Date(v); if (isNaN(d)) return String(v); return d.getDate() + "/" + (d.getMonth() + 1) + "/" + d.getFullYear() + " " + pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds()); }
  function fmtLastSeen(v) {
    if (!v) return "last seen unknown";
    var d = new Date(v); if (isNaN(d)) return "last seen " + String(v);
    return "last seen " + fmtDateTime(v);
  }
  function uid() { return "l" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function initials(name) { return (name || "?").trim().charAt(0).toUpperCase(); }
  // Bytes -> "12.5 MB" (1 decimal). Used everywhere a file size is shown:
  // upload progress, preview HD/SD sizes, message size labels, downloads.
  function fmtMB(bytes) {
    if (bytes == null || isNaN(bytes) || bytes < 0) return "—";
    return (bytes / 1048576).toFixed(1) + " MB";
  }
  function fmtDur(secs) {
    secs = Math.max(0, Math.round(Number(secs) || 0));
    return Math.floor(secs / 60) + ":" + pad(secs % 60);
  }
  var CHATV2_MAX_UPLOAD = 15 * 1024 * 1024; // backend multer limit (15 MB)

  // ---------- per-user local store: ONLY the net-off outbox ----------
  // Key includes the logged-in user id; a different owner wipes the old data.
  var me = null; // {id,username,name,email,isMainAdmin}
  var OWNER_KEY = "a4cv2:owner";
  function outboxKey() { return "a4cv2:" + (me && me.id ? me.id : "anon") + ":outbox"; }
  function loadOutbox() {
    try {
      var owner = localStorage.getItem(OWNER_KEY);
      var myId = me && me.id ? String(me.id) : null;
      if (owner && myId && owner !== myId) {
        // Switched account: wipe every per-user chat-v2 key of the old owner.
        var drop = [];
        for (var i = 0; i < localStorage.length; i++) { var k = localStorage.key(i); if (k && k.indexOf("a4cv2:") === 0) drop.push(k); }
        drop.forEach(function (k) { localStorage.removeItem(k); });
      }
      if (myId) localStorage.setItem(OWNER_KEY, myId);
      return JSON.parse(localStorage.getItem(outboxKey()) || "[]");
    } catch (e) { return []; }
  }
  function saveOutbox(list) { try { localStorage.setItem(outboxKey(), JSON.stringify(list || [])); } catch (e) {} }
  var outbox = [];

  // ---------- auth / api ----------
  function getToken() { try { for (var i = 0; i < TOKEN_KEYS.length; i++) { var t = localStorage.getItem(TOKEN_KEYS[i]); if (t) return t; } } catch (e) {} return null; }
  var apiDown = false; // true only on NETWORK failure (not on a single 404)
  var unavailable = {}; // endpoint -> true (single 404: feature unavailable only)
  function apiRaw(path, opts) {
    var token = getToken();
    if (!token) return Promise.resolve({ status: 0, data: null });
    return fetch(path, Object.assign({ credentials: "same-origin" }, opts || {}, {
      headers: Object.assign({ Authorization: "Bearer " + token }, (opts && opts.headers) || {})
    })).then(function (r) {
      if (r.status === 401) { showGate(); return { status: 401, data: null }; }
      if (r.status === 404 || r.status === 501) { unavailable[path.split("?")[0]] = true; return { status: r.status, data: null }; }
      return r.json().catch(function () { return null; }).then(function (j) { return { status: r.status, data: j }; });
    }).catch(function () { apiDown = true; setOfflineNote(); return { status: 0, data: null }; });
  }
  // api(): parsed JSON on success, null otherwise. A 404 never flips apiDown.
  function api(path, opts) { return apiRaw(path, opts).then(function (r) { return (r.status >= 200 && r.status < 300) ? r.data : null; }); }
  function apiPost(path, body) { return api(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) }); }
  function apiPatch(path, body) { return api(path, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) }); }
  function apiDelete(path) { return api(path, { method: "DELETE" }); }
  // Multipart upload: POST /api/chat-v2/upload (FormData {file}) -> {url,...}.
  // Files never ride inside the JSON message body (100kb JSON cap + voice
  // messages with no mediaUrl at all used to 400). Returns null on failure.
  // XHR (not fetch) so the caller gets REAL upload progress: onProgress
  // receives (loadedBytes, totalBytes) and the UI shows
  // "X.X MB / Y.Y MB · Z%" — the old build passed only a 0..1 fraction and
  // the UI showed "% sent / % left" with no MB anywhere. The last server
  // error (e.g. "File too large" over the 15 MB limit) is kept on
  // apiUpload.lastError so the sender sees WHY it failed.
  var apiUploadLastError = null;
  function apiUpload(file, onProgress) {
    var token = getToken();
    if (!token) return Promise.resolve(null);
    return new Promise(function (resolve) {
      var fd = new FormData();
      fd.append("file", file);
      var xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/chat-v2/upload", true);
      xhr.setRequestHeader("Authorization", "Bearer " + token);
      xhr.withCredentials = true;
      if (xhr.upload && typeof onProgress === "function") {
        xhr.upload.onprogress = function (ev) {
          if (ev.lengthComputable && ev.total > 0) onProgress(ev.loaded, ev.total);
        };
      }
      xhr.onload = function () {
        if (xhr.status === 401) { showGate(); resolve(null); return; }
        var j = null;
        try { j = JSON.parse(xhr.responseText || "null"); } catch (e) {}
        if (j && j.url) { apiUploadLastError = null; resolve(j); return; }
        apiUploadLastError = (j && j.error) || ("Upload failed (" + xhr.status + ")");
        resolve(null);
      };
      xhr.onerror = function () { apiDown = true; setOfflineNote(); apiUploadLastError = "Network error while uploading"; resolve(null); };
      try { xhr.send(fd); } catch (e) { apiDown = true; setOfflineNote(); apiUploadLastError = "Network error while uploading"; resolve(null); }
    });
  }
  // Download WITH progress (receiver side): fetch + stream reader so the
  // UI can show "X.X MB / Y.Y MB · Z%" while a photo/video downloads, then
  // returns a Blob. Media GET is no-auth (capability URL), so no token.
  function downloadWithProgress(url, onProgress) {
    return fetch(url).then(function (res) {
      if (!res.ok) throw new Error("Download failed (" + res.status + ")");
      var total = Number(res.headers.get("content-length")) || 0;
      if (!res.body || !res.body.getReader) return res.blob().then(function (b) { if (onProgress) onProgress(b.size, b.size); return b; });
      var reader = res.body.getReader();
      var chunks = [], loaded = 0;
      var pump = function () {
        return reader.read().then(function (r) {
          if (r.done) return new Blob(chunks);
          chunks.push(r.value); loaded += r.value.byteLength;
          if (onProgress) onProgress(loaded, total);
          return pump();
        });
      };
      return pump();
    });
  }
  function triggerBlobDownload(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url; a.download = filename || "download";
    document.body.appendChild(a); a.click();
    setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(url); }, 4000);
  }
  // Auto-download media (Settings, per device, localStorage):
  // images + voice ON by default (small, shown inline anyway),
  // video OFF by default (big — tap Download instead, unless toggled on).
  function autoDlGet() {
    try { return JSON.parse(localStorage.getItem("a4cv2:autodl") || "{}"); } catch (e) { return {}; }
  }
  function autoDlEnabled(kind) {
    var v = autoDlGet();
    if (kind === "video") return v.video === true;
    if (kind === "audio") return v.audio !== false;
    return v.image !== false; // image default ON
  }
  function autoDlSet(kind, on) {
    try {
      var v = autoDlGet(); v[kind] = !!on;
      localStorage.setItem("a4cv2:autodl", JSON.stringify(v));
    } catch (e) {}
  }
  function setOfflineNote() { var n = $("backend-note"); if (n) n.classList.toggle("hidden", !apiDown); var d = $("net-dot"); if (d) d.classList.toggle("offline", !navigator.onLine || apiDown); }
  function showGate() { var g = $("login-gate"); if (g) g.classList.remove("hidden"); var m = $("main"); if (m) m.classList.add("hidden"); }

  var state = { filter: "all", tab: "chats", openConv: null, conversations: [], threadMessages: [], notifs: [], presence: {}, calls: [], query: "", contacts: {}, listTyping: {} };
  var seenNotifIds = {};
  var lastConvSig = "";
  var presenceTimer = null;

  // ---------- sheets / modal helpers ----------
  var openSheetEl = null;
  function showSheet(el) { hideSheets(); if (el) { el.classList.remove("hidden"); openSheetEl = el; } }
  function hideSheets() { document.querySelectorAll(".sheet").forEach(function (s) { s.classList.add("hidden"); }); openSheetEl = null; var m = $("modal"); if (m) m.classList.add("hidden"); }
  function showModal(title, bodyHtml, okLabel, onOk) {
    $("modal-title").textContent = title; $("modal-body").innerHTML = bodyHtml;
    $("modal-ok").textContent = okLabel || "OK";
    $("modal").classList.remove("hidden");
    $("modal-ok").onclick = function () { $("modal").classList.add("hidden"); if (onOk) onOk(); };
    $("modal-cancel").onclick = function () { $("modal").classList.add("hidden"); };
  }

  // ---------- media permissions (ROOT CAUSE FIX, 2026-11-29) ----------
  // Why users saw "Permission Denied" even though they had ALLOWED the
  // permissions on the phone: Chat V2 runs inside a panel <iframe> that
  // had NO allow="camera; microphone" attribute, so the browser auto-denied
  // every getUserMedia() call inside the frame — the phone-level grant never
  // reached the page. And in the panel APK there was NO WebChromeClient at
  // all, so WebView.onPermissionRequest was never granted either. Both are
  // fixed now (bundle iframe allow + native WebChromeClient), and this
  // helper makes the flow robust even if a grant is still missing:
  //   * only the permission the action needs (mic-only for voice,
  //     camera+mic for video, NOTHING for picking an existing gallery file)
  //   * called on the tap gesture, never in the background
  //   * NotAllowedError never ends in a dead "Permission Denied" — it opens
  //     the settings sheet below with exact steps + a Try Again button.
  //   * navigator.permissions pre-check: if the browser already reports
  //     "denied", we show the sheet straight away instead of calling
  //     getUserMedia again (Chrome would just fail silently).
  var permRetryFn = null;
  function permStepsHTML(what) {
    return "<p><strong>" + esc(what) + "</strong> ke liye Camera / Microphone ki permission band hai.</p>"
      + "<p class=\"perm-note\">Phone ki Settings me permission Allow hone ke bawajood bhi agar yeh dikhe, to wajah yeh hai ke browser ne is page ko abhi tak allow nahi kiya — neeche steps se allow karein, phir Dobara try karein.</p>"
      + "<ol>"
      + "<li><strong>WHOP X app (APK) me:</strong> App Settings kholein button dabayein, phir Permissions &rarr; Camera aur Microphone &rarr; <strong>Allow</strong> karein.</li>"
      + "<li><strong>Chrome browser me:</strong> address bar ke left lock icon &rarr; Site settings &rarr; Camera aur Microphone &rarr; <strong>Allow</strong> karein, phir page reload karein.</li>"
      + "<li>Agar pehle <strong>Block</strong> dabaya tha, to browser dobara nahi poochhega — upar wale steps se hi Allow karna hoga.</li>"
      + "</ol>"
      + "<p class=\"perm-note\">Gallery se purani photo/video bhejne ke liye Camera/Microphone ki zaroorat nahi hoti.</p>";
  }
  function showPermSheet(what, retryFn) {
    permRetryFn = retryFn || null;
    $("perm-title").textContent = "Camera / Microphone band hai";
    $("perm-body").innerHTML = permStepsHTML(what);
    var hasBridge = !!(window.A4PanelBridge && window.A4PanelBridge.openAppSettings);
    $("perm-settings").classList.toggle("hidden", !hasBridge);
    showSheet($("perm-sheet"));
  }
  function permFeatureBlocked(kind) {
    // True when the embedding frame / policy itself blocks the feature —
    // getUserMedia would fail even with a phone-level grant.
    try {
      if (document.permissionsPolicy && document.permissionsPolicy.allowsFeature) {
        if (kind === "video") return !document.permissionsPolicy.allowsFeature("camera") || !document.permissionsPolicy.allowsFeature("microphone");
        return !document.permissionsPolicy.allowsFeature("microphone");
      }
    } catch (e) {}
    return false;
  }
  function permStateDenied(kind) {
    // Best-effort pre-check; Permissions API may not exist in WebView.
    if (!navigator.permissions || !navigator.permissions.query) return Promise.resolve(false);
    var names = kind === "video" ? ["camera", "microphone"] : ["microphone"];
    return Promise.all(names.map(function (n) {
      return navigator.permissions.query({ name: n }).then(function (s) { return s.state === "denied"; }).catch(function () { return false; });
    })).then(function (r) { return r.some(Boolean); }).catch(function () { return false; });
  }
  function requestMedia(constraints, what, retryFn) {
    // Returns a Promise<MediaStream>. On denial it shows the settings
    // sheet (with retry) and rejects with an Error whose .denied = true.
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showModal(what, "<p>Is browser/app me camera/microphone supported nahi hai. WHOP X app ka naya version install karein ya Chrome me kholein.</p>", "OK");
      var e0 = new Error("no mediaDevices"); e0.denied = true; return Promise.reject(e0);
    }
    if (permFeatureBlocked(constraints.video ? "video" : "audio")) {
      showPermSheet(what, retryFn);
      var e1 = new Error("feature blocked by frame"); e1.denied = true; return Promise.reject(e1);
    }
    return permStateDenied(constraints.video ? "video" : "audio").then(function (alreadyDenied) {
      if (alreadyDenied) {
        showPermSheet(what, retryFn);
        var e2 = new Error("already denied"); e2.denied = true; throw e2;
      }
      return navigator.mediaDevices.getUserMedia(constraints);
    }).catch(function (err) {
      if (err && err.denied) throw err;
      var name = (err && err.name) || "";
      if (name === "NotAllowedError" || name === "SecurityError") {
        showPermSheet(what, retryFn);
        var e3 = new Error("permission denied"); e3.denied = true; throw e3;
      }
      if (name === "NotFoundError" || name === "OverconstrainedError") {
        showModal(what, "<p>Camera/microphone nahi mila — is device me " + (constraints.video ? "camera" : "microphone") + " nahi hai ya kisi aur app ne use kar rakha hai. Dusri app band karke dobara try karein.</p>", "OK");
      } else if (name === "NotReadableError") {
        showModal(what, "<p>Camera/microphone kisi aur app ne use kar rakha hai. Woh app band karke dobara try karein.</p>", "OK");
      } else {
        showModal(what, "<p>Camera/microphone start nahi hua (" + esc(name || "error") + "). Dobara try karein.</p>", "OK");
      }
      var e4 = err instanceof Error ? err : new Error(String(err)); e4.denied = true; throw e4;
    });
  }

  // ---------- panel drawer (green hamburger, top-left) ----------
  function goPanel(route) {
    try { if (window.top && window.top !== window) { window.top.location.href = route; return; } } catch (e) {}
    window.location.href = route === "/" ? "/" : route;
  }
  function buildPanelMenu() {
    var list = $("panel-menu-list"); list.innerHTML = "";
    var isMainAdmin = (me && me.isMainAdmin) || (me && me.email && me.email.toLowerCase() === ADMIN_EMAIL);
    PANEL_MENU.forEach(function (item) {
      if (item[3] && !isMainAdmin) return; // Channels: main admin only, like the panel
      if (item[2]) {
        var g = document.createElement("div");
        g.className = "drawer-group";
        g.innerHTML = '<span class="drawer-group-label">' + esc(item[0]) + "</span>";
        item[2].forEach(function (sub) {
          var sb = document.createElement("button");
          sb.className = "menu-item drawer-item drawer-sub"; sb.type = "button";
          sb.innerHTML = esc(sub[0]) + '<span class="sub">Open ' + esc(sub[1]) + ' in the panel</span>';
          sb.addEventListener("click", function () { closeDrawer(); goPanel(sub[1]); });
          g.appendChild(sb);
        });
        list.appendChild(g);
        return;
      }
      var b = document.createElement("button");
      b.className = "menu-item drawer-item"; b.type = "button";
      b.innerHTML = esc(item[0]) + '<span class="sub">Open ' + esc(item[1]) + ' in the panel</span>';
      b.addEventListener("click", function () { closeDrawer(); goPanel(item[1]); });
      list.appendChild(b);
    });
  }
  function openDrawer() { $("panel-drawer").classList.remove("hidden"); $("drawer-overlay").classList.remove("hidden"); }
  function closeDrawer() { $("panel-drawer").classList.add("hidden"); $("drawer-overlay").classList.add("hidden"); }
  function toggleDrawer() { if ($("panel-drawer").classList.contains("hidden")) openDrawer(); else closeDrawer(); }


  // ---------- home chrome visibility (thread = full screen) ----------
  // Home header = #topbar (brand, hamburger, camera, three-dot) +
  // #contact-search (+ result) + #filters (All/Unread/Favorites/Groups).
  // Inside an open chat ALL of it is hidden so the thread fills the
  // screen top-to-bottom; back (thread-back -> switchTab) restores it.
  function setHomeChrome(hidden) {
    ["topbar", "contact-search", "contact-search-result", "filters"].forEach(function (id) {
      var el = $(id); if (el) el.classList.toggle("hidden", !!hidden);
    });
  }
  // ---------- tabs / views ----------
  function switchTab(tab) {
    state.tab = tab;
    document.querySelectorAll(".tab").forEach(function (t) { t.classList.toggle("active", t.dataset.tab === tab); });
    ["chats", "updates", "community", "calls"].forEach(function (v) { $("view-" + v).classList.toggle("active", v === tab); });
    $("view-thread").classList.remove("active");
    state.openConv = null;
    setHomeChrome(false); // back on home: header, search, filters, camera, three-dot all return
    $("tabs").classList.remove("hidden");
    if (tab === "calls") renderCalls();
    if (tab === "updates") renderUpdates();
  }
  function switchView(id) {
    ["chats", "updates", "community", "calls"].forEach(function (v) { $("view-" + v).classList.remove("active"); });
    $(id).classList.add("active");
  }

  // ---------- conversations (server is source of truth; bare array) ----------
  function displayName(c) {
    if (!c) return "?";
    if (c.type === "group" || c.isGroup) return c.title || c.name || "Group";
    return c.customName || (c.peer && c.peer.name) || c.name || (c.peer && c.peer.username) || c.username || "?";
  }
  function peerOf(c) { return c && c.peer ? c.peer : null; }
  function convPeerId(c) { var p = peerOf(c); return p ? p.id : null; }
  function convUnread(c) { return c.unreadCount != null ? c.unreadCount : (c.unread || 0); }
  function isGroupConv(c) { return !!(c && (c.type === "group" || c.isGroup)); }
  function applyCustomNames(list) {
    list.forEach(function (c) {
      var p = peerOf(c);
      if (p && state.contacts[String(p.id)] && state.contacts[String(p.id)].customName) c.customName = state.contacts[String(p.id)].customName;
    });
  }
  function renderChats() {
    var list = $("chat-list"); list.innerHTML = "";
    var q = state.query.trim().toLowerCase();
    var rows = state.conversations.filter(function (c) {
      if (state.filter === "unread" && !(convUnread(c) > 0)) return false;
      if (state.filter === "favorites" && !c.isFavorite) return false;
      if (state.filter === "groups" && !isGroupConv(c)) return false;
      if (q && displayName(c).toLowerCase().indexOf(q) < 0 && ((peerOf(c) && peerOf(c).username) || c.username || "").toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    rows.sort(function (a, b) { return (b.isPinned ? 1 : 0) - (a.isPinned ? 1 : 0); });
    $("chat-list-empty").classList.toggle("hidden", rows.length > 0);
    var totalUnread = 0;
    state.conversations.forEach(function (c) { totalUnread += convUnread(c); });
    var tb = $("tab-badge-chats"); tb.textContent = totalUnread > 99 ? "99+" : String(totalUnread); tb.classList.toggle("hidden", totalUnread === 0);
    $("fav-add-btn").classList.toggle("hidden", state.filter !== "favorites");
    $("group-create-btn").classList.toggle("hidden", state.filter !== "groups");
    rows.forEach(function (c) {
      var row = document.createElement("div"); row.className = "chat-row";
      var p = peerOf(c);
      var online = p && state.presence[String(p.id)] && state.presence[String(p.id)].isOnline;
      var last = c.lastMessage;
      var dp = c.dpUrl || (p && p.dpUrl);
      // Live "typing…" in the list preview (WhatsApp-style): while the peer
      // is typing/recording in this chat, the preview shows that instead of
      // the last message — even when the thread is not open.
      var lt = state.listTyping[String(c.id)];
      var prevHtml = lt
        ? '<span class="typing-prev">' + esc(lt.name || "Someone") + (lt.state === "recording" ? " is recording voice…" : " is typing…") + "</span>"
        : "<span>" + esc(last ? (last.body || "") : (c.lastPreview || "")) + "</span>";
      row.innerHTML =
        '<div class="avatar">' + (dp ? '<img src="' + esc(dp) + '" alt="" />' : esc(initials(displayName(c)))) + (online ? '<span class="online-dot"></span>' : "") + "</div>" +
        '<div class="chat-meta"><div class="chat-top"><span class="chat-name">' + esc(displayName(c)) +
        (c.isFavorite ? ' <span class="fav">★</span>' : "") + (c.isPinned ? ' <span class="fav">📌</span>' : "") +
        '</span><span class="chat-time">' + esc(fmtTime(last && last.createdAt)) + "</span></div>" +
        '<div class="chat-prev">' + prevHtml +
        ((convUnread(c) > 0) ? '<span class="unread-badge">' + (convUnread(c) > 99 ? "99+" : convUnread(c)) + "</span>" : "") +
        "</div></div>";
      row.addEventListener("click", function () { openChat(c); });
      attachChatLongPress(row, c);
      list.appendChild(row);
    });
  }
  function attachChatLongPress(row, c) {
    var timer = null;
    row.addEventListener("contextmenu", function (ev) { ev.preventDefault(); openChatMenu(c); });
    row.addEventListener("touchstart", function () { timer = setTimeout(function () { openChatMenu(c); }, 550); }, { passive: true });
    ["touchend", "touchmove", "touchcancel"].forEach(function (ev) { row.addEventListener(ev, function () { clearTimeout(timer); }, { passive: true }); });
  }
  var chatMenuTarget = null;
  function openChatMenu(c) {
    chatMenuTarget = c;
    $("chat-menu-title").textContent = displayName(c);
    var pinBtn = document.querySelector('#chat-menu [data-chat-act="pin"]');
    var favBtn = document.querySelector('#chat-menu [data-chat-act="favorite"]');
    if (pinBtn) pinBtn.textContent = (c.isPinned ? "📌 Unpin" : "📌 Pin");
    if (favBtn) favBtn.textContent = (c.isFavorite ? "⭐ Unfavorite" : "⭐ Favorite");
    showSheet($("chat-menu"));
  }
  function handleChatAction(act) {
    hideSheets();
    var c = chatMenuTarget; if (!c || act === "close") return;
    if (act === "delete") {
      showModal("Delete Chat", "<p>Delete this chat for you? Messages stay on the other side.</p>", "Delete", function () {
        apiDelete("/api/chat-v2/conversations/" + encodeURIComponent(c.id)).then(function () { refreshConversations(); });
      });
    } else if (act === "block") {
      var pid = convPeerId(c);
      if (!pid) { showModal("Block", "<p>Only a DM peer can be blocked.</p>", "OK"); return; }
      apiPost("/api/chat-v2/block", { userId: pid }).then(function () { refreshConversations(); });
    } else if (act === "pin") {
      apiPost("/api/chat-v2/conversations/" + encodeURIComponent(c.id) + "/pin", { pinned: !c.isPinned }).then(function () { refreshConversations(); });
    } else if (act === "favorite") {
      apiPost("/api/chat-v2/conversations/" + encodeURIComponent(c.id) + "/favorite", { favorite: !c.isFavorite }).then(function () { refreshConversations(); });
    }
  }

  function openChat(c) {
    state.openConv = c;
    switchView("view-thread");
    setHomeChrome(true); // inside a chat: NO home header at all — thread fills the screen
    $("tabs").classList.add("hidden"); // no bottom tabs inside a thread
    $("thread-name").textContent = displayName(c);
    var dp = c.dpUrl || (peerOf(c) && peerOf(c).dpUrl);
    $("thread-avatar").innerHTML = dp ? '<img src="' + esc(dp) + '" alt="" />' : esc(initials(displayName(c)));
    if (isGroupConv(c)) { $("thread-presence").textContent = c.bio || (c.members ? c.members.length + " members" : "Group"); }
    else updatePresenceLine(c);
    fetchThread(c);
    pollTyping(c);
    markRead(c);
    startPresencePoll(c);
    startThreadPoll(c);
  }
  function updatePresenceLine(c) {
    var p = peerOf(c); if (!p) { $("thread-presence").textContent = ""; return; }
    var pr = state.presence[String(p.id)];
    var el = $("thread-presence");
    if (pr) {
      el.textContent = pr.isOnline ? "online" : fmtLastSeen(pr.lastSeen);
      el.classList.toggle("presence-online", !!pr.isOnline);
    } else if (p.isOnline) { el.textContent = "online"; el.classList.add("presence-online"); }
    else { el.textContent = fmtLastSeen(p.lastSeen); el.classList.remove("presence-online"); }
  }
  function startPresencePoll(c) {
    if (presenceTimer) clearInterval(presenceTimer);
    presenceTimer = null;
    if (isGroupConv(c)) return;
    var p = peerOf(c); if (!p) return;
    presenceTimer = setInterval(function () {
      if (!state.openConv || String(convPeerId(state.openConv)) !== String(p.id)) { clearInterval(presenceTimer); presenceTimer = null; return; }
      api("/api/chat-v2/presence/" + encodeURIComponent(p.id)).then(function (j) {
        if (j) { state.presence[String(p.id)] = j; updatePresenceLine(state.openConv); }
      });
    }, 5000);
  }
  var lastAutoReadAt = 0;
  function fetchThread(c) {
    // Delivery ack rides ONLY on a foreground fetch (?deliver=1): a
    // background/hidden fetch must not flip the sender's tick to double.
    var url = "/api/chat-v2/conversations/" + encodeURIComponent(c.id) + "/messages" + (document.hidden ? "" : "?deliver=1");
    api(url).then(function (j) {
      if (!j) return;
      var msgs = Array.isArray(j) ? j : (j.messages || []);
      if (state.openConv && String(state.openConv.id) === String(c.id)) {
        state.threadMessages = msgs;
        renderThread(c);
        // The other side is looking at this thread: mark their messages
        // read as soon as they arrive here, so THEIR double tick turns
        // blue within ~2s instead of only when I reopen the chat.
        // Foreground only — a hidden/background fetch must not auto-read.
        var hasUnreadPeer = !document.hidden && msgs.some(function (m) { return String(m.senderId) !== String(me && me.id) && m.status !== "read"; });
        if (hasUnreadPeer && Date.now() - lastAutoReadAt > 3000) {
          lastAutoReadAt = Date.now();
          markRead(c);
        }
      }
    });
  }
  // Fast thread poll (2s) while a chat is open: new messages appear on the
  // other side within ~2s (zero-minute delay in practice — this app has no
  // WebSocket, polling is the delivery path). Started/stopped with the thread.
  // Hidden tab/app: polling PAUSES — a background fetch must not flip the
  // sender's ticks to delivered/read while nobody is looking. On visible
  // again the visibilitychange handler re-fetches at once.
  var threadTimer = null;
  function startThreadPoll(c) {
    stopThreadPoll();
    threadTimer = setInterval(function () {
      if (document.hidden) return;
      if (!state.openConv || String(state.openConv.id) !== String(c.id)) { stopThreadPoll(); return; }
      fetchThread(state.openConv);
      pollTyping(state.openConv);
      pollIncomingCalls();
    }, THREAD_POLL_MS);
  }
  function stopThreadPoll() { if (threadTimer) clearInterval(threadTimer); threadTimer = null; }

  // ---------- typing / recording indicators (poll-based, no WebSocket) ----------
  // The sender publishes its own live state for the OPEN conversation only
  // (POST .../typing {state}); the other side sees it on the same 2s
  // thread poll, rendered into the existing #thread-typing div (WhatsApp-
  // style animated dots / pulsing mic), and in the chat-list preview via
  // the bulk GET /api/chat-v2/typing (5s list poll). It clears when they
  // stop typing (5s idle), send the message, or close the thread — and the
  // server drops states older than ~10s, so a crashed tab's indicator
  // clears by itself. Recording takes priority in the label when both are set.
  //
  // WHY it did not show before: publishTyping fired ONCE per burst and the
  // server row expired after ~6s — a voice recording longer than 6s, or a
  // user who typed a few words and then paused to think, went silent on
  // the other side even though they were still composing. Now a keep-alive
  // re-publishes the live state every 2s for as long as the composer holds
  // text (or recording runs), so B sees "typing…" steadily until A sends,
  // empties the composer, or leaves the chat.
  var typingLastSentAt = 0, typingLastState = "none", typingIdleTimer = null, typingKeepAliveTimer = null;
  function publishTyping(state) {
    var c = state.openConv; if (!c) return;
    if (state === "none") { stopTypingKeepAlive(); }
    var now = Date.now();
    if (state === typingLastState && state !== "none" && now - typingLastSentAt < 2000) return; // throttle re-sends to 1 per 2s
    typingLastState = state; typingLastSentAt = now;
    apiPost("/api/chat-v2/conversations/" + encodeURIComponent(c.id) + "/typing", { state: state });
    if (state !== "none") startTypingKeepAlive();
  }
  function startTypingKeepAlive() {
    if (typingKeepAliveTimer) return;
    typingKeepAliveTimer = setInterval(function () {
      // Re-publish the CURRENT live state (typing, or recording while the
      // mic runs) so the server row never expires mid-composition. The
      // throttle inside publishTyping caps this at 1 send per 2s.
      if (!state.openConv) { stopTypingKeepAlive(); return; }
      if (typingLastState === "recording") { publishTyping("recording"); return; }
      if ($("composer-input") && $("composer-input").value.trim().length > 0) publishTyping("typing");
      else publishTyping("none");
    }, 2000);
  }
  function stopTypingKeepAlive() { if (typingKeepAliveTimer) clearInterval(typingKeepAliveTimer); typingKeepAliveTimer = null; }
  function publishTypingIdle() {
    if (typingIdleTimer) clearTimeout(typingIdleTimer);
    typingIdleTimer = setTimeout(function () { publishTyping("none"); }, 5000);
  }
  function clearTypingIndicator() { var el = $("thread-typing"); if (el) { el.classList.add("hidden"); el.innerHTML = ""; } }
  // Bulk typing for the chat list (5s list poll): who is typing in which
  // chat right now. Re-renders the list only when the map actually
  // changed, so the list does not rebuild (and lose scroll) every 5s.
  var lastListTypingSig = "";
  function pollTypingList() {
    if (document.hidden) return;
    api("/api/chat-v2/typing").then(function (j) {
      var map = {};
      var list = (j && Array.isArray(j.typing)) ? j.typing : [];
      list.forEach(function (t) { map[String(t.conversationId)] = { name: t.name || "Someone", state: t.state }; });
      var sig = JSON.stringify(map);
      if (sig === lastListTypingSig) return;
      lastListTypingSig = sig;
      state.listTyping = map;
      renderChats();
    });
  }
  // Explicit delivery ack: "a notification reached my device, so the
  // sender's single tick may become double". Called (once per notification)
  // when the foreground notification poll sees a fresh chat notification,
  // and by the APK NotifyService after it posts the system notification.
  var ackedNotifIds = {};
  function ackDelivered(convId, notifKey) {
    if (!convId) return;
    if (notifKey) { if (ackedNotifIds[notifKey]) return; ackedNotifIds[notifKey] = true; }
    apiPost("/api/chat-v2/conversations/" + encodeURIComponent(convId) + "/delivered", {});
  }
  function pollTyping(c) {
    api("/api/chat-v2/conversations/" + encodeURIComponent(c.id) + "/typing").then(function (j) {
      if (!state.openConv || String(state.openConv.id) !== String(c.id)) return;
      var el = $("thread-typing"); if (!el) return;
      var list = (j && Array.isArray(j.typing)) ? j.typing : [];
      if (!list.length) { el.classList.add("hidden"); el.innerHTML = ""; return; }
      var parts = list.map(function (t) {
        var name = esc(t.name || "Someone");
        return t.state === "recording"
          ? '🎙️ ' + name + ' is recording voice… <span class="rec-dot sm"></span>'
          : name + ' is typing<span class="tdots"><i>.</i><i>.</i><i>.</i></span>';
      });
      el.innerHTML = parts.join(" · ");
      el.classList.remove("hidden");
    });
  }
  function renderThread(c) {
    var body = $("thread-body");
    // Do NOT rebuild the thread while a voice note or video is playing:
    // re-rendering would destroy the <audio>/<video> element mid-playback
    // (and the downloaded blob URL with it). The next poll after playback
    // ends re-renders normally, so new messages are at most one playback
    // behind — not lost.
    var playing = false;
    body.querySelectorAll("audio, video").forEach(function (el) { if (!el.paused && !el.ended) playing = true; });
    if (playing) return;
    body.innerHTML = "";
    state.threadMessages.forEach(function (m) { body.appendChild(msgNode(c, m)); });
    body.scrollTop = body.scrollHeight;
  }
  // Downloaded media blobs, keyed by message id: the thread re-renders on
  // every 2s poll, so a downloaded video/photo must survive re-renders
  // (otherwise the blob URL is lost and the video goes back to a
  // placeholder). Auto-download is started at most once per message.
  var mediaBlobCache = {}, autoDlStarted = {};
  // Ticks from server status ONLY: sent = single grey, delivered = double grey, read = double BLUE.
  function ticksHtml(m) {
    if (!m.mine && !(me && String(m.senderId) === String(me.id))) return "";
    var s = m.status || "sent";
    if (s === "read") return ' <span class="ticks read">✓✓</span>';
    if (s === "delivered") return ' <span class="ticks delivered">✓✓</span>';
    return ' <span class="ticks sent">✓</span>';
  }
  function mediaSizeLabel(m) { return (m.mediaSize != null && !isNaN(Number(m.mediaSize))) ? '<span class="media-size">' + esc(fmtMB(Number(m.mediaSize))) + "</span>" : ""; }
  function dlButtonHtml(m, label) {
    var name = "";
    try { name = decodeURIComponent(String(m.mediaUrl || "").split("/").pop() || "media"); } catch (e) { name = "media"; }
    return '<button class="msg-dl-btn" type="button" data-dl="' + esc(m.mediaUrl || "") + '" data-name="' + esc(name) + '">' + esc(label || "⬇ Download") + "</button>";
  }
  function msgNode(c, m) {
    var mine = me && String(m.senderId) === String(me.id);
    var d = document.createElement("div");
    d.className = "msg " + (mine ? "out" : "in"); d.dataset.mid = m.id;
    var inner = "";
    var mt = m.mediaType || "text";
    if (m.deletedForAll || m.body === null) inner = '<span class="view-once">This message was deleted</span>';
    else if (mt === "image" || mt === "photo") {
      if (m.mediaUrl) {
        // Auto-download ON (default for photos): shown inline at once.
        // OFF: a placeholder + Download button instead — nothing loads
        // until the receiver taps it. A previously downloaded copy is
        // re-shown from the blob cache (thread re-renders every 2s).
        inner = (mediaBlobCache[m.id] || autoDlEnabled("image"))
          ? '<img class="msg-media" src="' + esc(mediaBlobCache[m.id] || m.mediaUrl) + '" alt="" />'
          : '<div class="msg-media-ph" data-kind="image">🖼️ Photo ' + mediaSizeLabel(m) + '<br /><span class="hint">Tap Download to load it</span></div>';
        inner += '<div class="media-meta">' + mediaSizeLabel(m) + dlButtonHtml(m, "⬇ Download") + "</div>";
      } else inner = "🖼️ Photo";
      inner += (m.body ? "<br />" + esc(m.body) : "") + (m.viewOnce ? ' <span class="view-once">(view once)</span>' : "");
    }
    else if (mt === "video") {
      if (m.mediaUrl) {
        // Video NEVER plays straight off the server URL: the receiver
        // downloads it first (progress in MB), then plays the local blob.
        // Auto-download video is OFF by default — tap Download; ON in
        // Settings starts the download as soon as the message renders.
        // A previously downloaded copy plays from the blob cache.
        inner = mediaBlobCache[m.id]
          ? '<video class="msg-media" src="' + esc(mediaBlobCache[m.id]) + '" controls playsinline></video>'
          : '<div class="msg-media-ph" data-kind="video">🎥 Video ' + mediaSizeLabel(m) + '<br /><span class="hint dl-status">Tap Download to load it</span></div>';
        inner += '<div class="media-meta">' + mediaSizeLabel(m) + dlButtonHtml(m, "⬇ Download") + "</div>";
      } else inner = "🎥 Video";
      inner += (m.body ? "<br />" + esc(m.body) : "") + (m.viewOnce ? ' <span class="view-once">(view once)</span>' : "");
    }
    else if (mt === "audio" || mt === "voice") {
      // Legacy voice notes stored as .webm are served as video/webm by
      // default — ?audio=1 makes the backend serve them as audio/webm.
      var audioUrl = m.mediaUrl || "";
      if (audioUrl && /\.webm$/i.test(audioUrl)) audioUrl += "?audio=1";
      // Proper voice player: play/pause button, seekable progress bar,
      // current time + duration — not only bare <audio controls>.
      inner = m.mediaUrl
        ? '<div class="voice-player"><button class="voice-play" type="button" aria-label="Play voice message">▶</button>' +
          '<div class="voice-track"><div class="voice-fill"></div></div>' +
          '<span class="voice-time">' + esc(fmtDur(0) + " / " + fmtDur(m.durationSec || 0)) + "</span></div>" +
          '<audio class="msg-media msg-audio" src="' + esc(audioUrl) + '" preload="metadata"></audio>' +
          '<div class="media-meta">' + mediaSizeLabel(m) + dlButtonHtml(m, "⬇ Save") + "</div>"
        : "🎙️ Voice message";
      if (m.durationSec && !m.mediaUrl) inner += " (" + m.durationSec + "s)";
    }
    else if (mt === "document") inner = (m.mediaUrl ? '<a class="msg-doc" href="' + esc(m.mediaUrl) + '" download>📄 ' + esc(m.body || "Document") + "</a>" + mediaSizeLabel(m) : "📄 " + esc(m.body || "Document"));
    else inner = esc(m.body || "");
    if (!mine && m.senderName && isGroupConv(c)) inner = '<span class="msg-sender">' + esc(m.senderName) + "</span><br />" + inner;
    d.innerHTML = inner + (m.edited ? ' <span class="edited">(edited)</span>' : "") +
      '<span class="msg-time">' + esc(fmtTime(m.createdAt)) + ticksHtml(Object.assign({}, m, { mine: mine })) + "</span>";
    wireMsgMedia(d, m);
    attachLongPress(d, c, m, mine);
    return d;
  }
  // Wire download buttons + voice player + video auto-download for one
  // rendered message node.
  function wireMsgMedia(node, m) {
    var mt = m.mediaType || "text";
    // --- voice player ---
    var audio = node.querySelector("audio.msg-audio");
    if (audio) {
      var playBtn = node.querySelector(".voice-play");
      var fill = node.querySelector(".voice-fill");
      var track = node.querySelector(".voice-track");
      var timeEl = node.querySelector(".voice-time");
      var fmtVoiceTime = function () {
        var cur = audio.currentTime || 0;
        var tot = (audio.duration && isFinite(audio.duration)) ? audio.duration : (m.durationSec || 0);
        if (timeEl) timeEl.textContent = fmtDur(cur) + " / " + fmtDur(tot);
        if (fill && tot > 0) fill.style.width = Math.min(100, (cur / tot) * 100) + "%";
      };
      audio.addEventListener("loadedmetadata", fmtVoiceTime);
      audio.addEventListener("timeupdate", fmtVoiceTime);
      audio.addEventListener("ended", function () { if (playBtn) playBtn.textContent = "▶"; });
      if (playBtn) playBtn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        if (audio.paused) { var p = audio.play(); if (p && p.catch) p.catch(function () {}); playBtn.textContent = "⏸"; }
        else { audio.pause(); playBtn.textContent = "▶"; }
      });
      if (track) track.addEventListener("click", function (ev) {
        ev.stopPropagation();
        var r = track.getBoundingClientRect();
        var tot = (audio.duration && isFinite(audio.duration)) ? audio.duration : (m.durationSec || 0);
        if (tot > 0) { audio.currentTime = Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)) * tot; fmtVoiceTime(); }
      });
    }
    // --- download buttons (photo / video / voice): fetch WITH progress in
    // MB, save a copy to the device, and swap the placeholder for the
    // downloaded blob so a video only plays AFTER it is fully downloaded.
    var startDownload = function (btn) {
      var url = btn.getAttribute("data-dl");
      var name = btn.getAttribute("data-name") || "media";
      if (!url || btn.disabled) return Promise.resolve(null);
      btn.disabled = true;
      var orig = btn.textContent;
      btn.textContent = "Downloading… 0%";
      var total = (m.mediaSize != null) ? Number(m.mediaSize) : 0;
      return downloadWithProgress(url, function (loaded, tot) {
        var t = tot || total;
        btn.textContent = t > 0
          ? "Downloading… " + fmtMB(loaded) + " / " + fmtMB(t) + " · " + Math.round((loaded / t) * 100) + "%"
          : "Downloading… " + fmtMB(loaded);
        var st = node.querySelector(".dl-status");
        if (st) st.textContent = btn.textContent;
      }).then(function (blob) {
        btn.disabled = false; btn.textContent = orig;
        var st2 = node.querySelector(".dl-status");
        if (st2) st2.textContent = "Downloaded ✓ — tap play";
        var ph = node.querySelector(".msg-media-ph");
        if (ph) {
          var kind = ph.getAttribute("data-kind");
          var blobUrl = URL.createObjectURL(blob);
          mediaBlobCache[m.id] = blobUrl; // survives the 2s re-render
          if (kind === "video") {
            var v = document.createElement("video");
            v.className = "msg-media"; v.src = blobUrl; v.controls = true; v.playsInline = true;
            ph.parentNode.replaceChild(v, ph);
          } else if (kind === "image") {
            var im = document.createElement("img");
            im.className = "msg-media"; im.src = blobUrl; im.alt = "";
            ph.parentNode.replaceChild(im, ph);
          }
        }
        triggerBlobDownload(blob, name);
        return blob;
      }).catch(function () {
        btn.disabled = false; btn.textContent = orig;
        var st3 = node.querySelector(".dl-status");
        if (st3) st3.textContent = "Download failed — try again";
        return null;
      });
    };
    node.querySelectorAll("[data-dl]").forEach(function (btn) {
      btn.addEventListener("click", function (ev) { ev.stopPropagation(); startDownload(btn); });
    });
    // Video auto-download (Settings ON): start the download as soon as
    // the message renders, with MB progress in the placeholder — at most
    // once per message (the thread re-renders every 2s).
    if ((mt === "video") && m.mediaUrl && autoDlEnabled("video") && !mediaBlobCache[m.id] && !autoDlStarted[m.id]) {
      autoDlStarted[m.id] = true;
      var btn = node.querySelector("[data-dl]");
      if (btn) startDownload(btn);
    }
  }
  function attachLongPress(node, c, m, mine) {
    var timer = null;
    node.addEventListener("contextmenu", function (ev) { ev.preventDefault(); openMsgMenu(c, m, mine); });
    node.addEventListener("touchstart", function () { timer = setTimeout(function () { openMsgMenu(c, m, mine); }, 550); }, { passive: true });
    ["touchend", "touchmove", "touchcancel"].forEach(function (ev) { node.addEventListener(ev, function () { clearTimeout(timer); }, { passive: true }); });
  }
  var msgMenuTarget = null;
  function openMsgMenu(c, m, mine) {
    msgMenuTarget = { conv: c, msg: m, mine: mine };
    var editBtn = document.querySelector('#msg-menu [data-msg-act="edit"]');
    if (editBtn) editBtn.classList.toggle("hidden", !mine);
    showSheet($("msg-menu"));
  }
  function handleMsgAction(act) {
    hideSheets();
    if (!msgMenuTarget) return;
    var c = msgMenuTarget.conv, m = msgMenuTarget.msg;
    if (act === "close") return;
    if (act === "delete-me") {
      apiPost("/api/chat-v2/messages/" + encodeURIComponent(m.id) + "/delete", { mode: "for-me" }).then(function () { fetchThread(c); });
    } else if (act === "delete-all") {
      apiPost("/api/chat-v2/messages/" + encodeURIComponent(m.id) + "/delete", { mode: "for-everyone" }).then(function () { fetchThread(c); });
    } else if (act === "edit") {
      if (m.createdAt && Date.now() - new Date(m.createdAt).getTime() > 15 * 60 * 1000) { showModal("Edit message", "<p>Messages can only be edited within 15 minutes.</p>", "OK"); return; }
      showModal("Edit message", '<input id="edit-text" type="text" value="' + esc(m.body || "") + '" />', "Save", function () {
        var v = $("edit-text").value.trim(); if (!v) return;
        apiPatch("/api/chat-v2/messages/" + encodeURIComponent(m.id), { body: v }).then(function () { fetchThread(c); });
      });
      setTimeout(function () { var i = $("edit-text"); if (i) i.focus(); }, 50);
    }
  }
  function markRead(c) {
    apiPost("/api/chat-v2/conversations/" + encodeURIComponent(c.id) + "/read", {}).then(function () {
      c.unreadCount = 0; renderChats();
    });
  }

  // ---------- exact search: username OR email; found card -> server DM ----------
  function searchUser() {
    var input = $("contact-search-input");
    var q = input.value.trim();
    var box = $("contact-search-result");
    if (!q) { box.classList.add("hidden"); return; }
    box.classList.remove("hidden");
    box.innerHTML = '<span class="hint">Searching…</span>';
    // email param handling: full email (or local-part) goes as email=, otherwise username=
    var url = q.indexOf("@") >= 0
      ? "/api/chat-v2/search?email=" + encodeURIComponent(q)
      : "/api/chat-v2/search?username=" + encodeURIComponent(q) + "&q=" + encodeURIComponent(q);
    api(url).then(function (j) {
      var user = j && (j.user || null);
      if (user && (user.username || user.email)) {
        box.innerHTML = "";
        var row = document.createElement("div"); row.className = "found";
        row.innerHTML = '<div class="avatar">' + esc(initials(user.name || user.username)) + '</div><div><strong>' + esc(user.name || user.username) + '</strong><br /><span class="hint">@' + esc(user.username || "") + (user.email ? " · " + esc(user.email) : "") + '</span></div>';
        row.addEventListener("click", function () { box.classList.add("hidden"); input.value = ""; startChatWith(user); });
        box.appendChild(row);
      } else {
        box.innerHTML = '<span class="notfound">user not found</span>';
      }
    });
  }
  function startChatWith(user) {
    var username = user.username || user.name;
    apiPost("/api/chat-v2/conversations", { username: username }).then(function (conv) {
      if (!conv) { showModal("Chat", "<p>Could not start the chat — the server did not answer.</p>", "OK"); return; }
      upsertConversation(conv);
      openChat(conv);
    });
  }
  function upsertConversation(conv) {
    var i = state.conversations.findIndex(function (x) { return String(x.id) === String(conv.id); });
    if (i >= 0) state.conversations[i] = conv; else state.conversations.unshift(conv);
    applyCustomNames(state.conversations);
    renderChats();
  }
  function refreshConversations() {
    api("/api/chat-v2/conversations").then(function (j) {
      if (!j) return;
      // Backend returns a BARE ARRAY of conversations.
      var arr = Array.isArray(j) ? j : (j.conversations || []);
      applyCustomNames(arr);
      state.conversations = arr;
      renderChats();
    });
  }

  // ---------- send message / outbox (net-off queue, per user) ----------
  function sendMessage(c, payload) {
    return apiPost("/api/chat-v2/conversations/" + encodeURIComponent(c.id) + "/messages", payload).then(function (j) {
      if (j) { fetchThread(c); refreshConversations(); return j; }
      // Network down (or server unreachable): queue to the per-user outbox.
      outbox.push({ convId: c.id, payload: payload, at: Date.now() });
      saveOutbox(outbox);
      return null;
    });
  }
  function flushOutbox() {
    if (!outbox.length || !navigator.onLine || apiDown) return;
    var items = outbox.splice(0); saveOutbox(outbox);
    items.forEach(function (it) {
      apiPost("/api/chat-v2/conversations/" + encodeURIComponent(it.convId) + "/messages", it.payload);
    });
  }
  function sendText() {
    var c = state.openConv; if (!c) return;
    var inp = $("composer-input"); var text = inp.value.trim(); if (!text) return;
    inp.value = "";
    updateComposerToggle();
    publishTyping("none"); // sent: the "typing..." indicator clears at once
    // Optimistic bubble (status "sent" = single grey tick) then re-fetch for the real tick.
    state.threadMessages.push({ id: "tmp-" + uid(), conversationId: c.id, senderId: me && me.id, senderName: me && me.name, body: text, mediaType: "text", status: "sent", createdAt: new Date().toISOString() });
    renderThread(c);
    sendMessage(c, { body: text });
  }
  function updateComposerToggle() {
    var hasText = $("composer-input").value.trim().length > 0;
    $("btn-send").classList.toggle("hidden", !hasText);
    $("btn-voice").classList.toggle("hidden", hasText);
  }

  // ---------- polling: notifications (system only) + conversations (15s) ----------
  // NOTIFICATION RULE (2026-11-29): there is NO in-app notification
  // banner/popup/toast inside Chat V2 at all. When a message arrives:
  //   * the per-chat unread count badge (1, 2, 3…) next to that chat in
  //     the chat list goes up — exactly like WhatsApp — via
  //     refreshConversations() in pollAll below;
  //   * the phone's notification BAR still shows it: when the app is
  //     backgrounded/hidden, new items go to the service worker, which
  //     shows a SYSTEM notification (notifySystem); when foregrounded,
  //     a fresh chat notification is a delivery ack (ackDelivered) — the
  //     notification reached this device, so the sender gets a double
  //     tick — and nothing pops up inside the app.
  // The 1s foreground inbox poll stays: it is what makes badges and
  // delivery acks fast. FULLY CLOSED app = only Firebase push (FCM) can
  // wake the phone, and FCM is NOT configured (see FCM-SETUP.md).
  var NOTIF_POLL_MS = 1000, notifTimer = null;
  function mapPendingNotif(p) { return { id: "p" + (p.id || p.refId || uid()), title: p.title || "New message", body: p.body || "", actorName: p.actorName || "", createdAt: p.createdAt || Date.now(), section: p.section || "chat-v2", refType: p.refType || "", refId: p.refId || null }; }
  function pollNotifsFast() {
    if (!me || document.hidden) return; // backgrounded: SW path handles it
    api("/api/notifications").then(function (j) {
      if (j) { state.notifs = j.notifications || []; handleNewNotifs(state.notifs); }
    });
    api("/api/notifications/pending").then(function (j) {
      if (j && Array.isArray(j.pending)) { handleNewNotifs(j.pending.map(mapPendingNotif)); }
    });
  }
  function pollAll() {
    if (!me) return;
    api("/api/notifications").then(function (j) {
      if (j) { state.notifs = j.notifications || []; handleNewNotifs(state.notifs); }
    });
    api("/api/notifications/pending").then(function (j) {
      if (j && Array.isArray(j.pending)) { handleNewNotifs(j.pending.map(mapPendingNotif)); }
    });
    refreshConversations();
    pollTypingList();
    pollIncomingCalls();
    if (state.openConv && !document.hidden) fetchThread(state.openConv);
    setOfflineNote();
    var mp = $("my-presence"); if (mp) { mp.textContent = navigator.onLine ? "online" : "offline"; mp.classList.toggle("presence-online", navigator.onLine); }
  }
  function heartbeat() {
    // Presence heartbeat: POST /api/chat-v2/presence/heartbeat every 10s + once on load.
    apiPost("/api/chat-v2/presence/heartbeat", {}).then(function (j) {
      if (j && j.lastSeen) { /* server confirms online */ }
    });
  }
  // Last seen on disconnect/close: keepalive fetch on pagehide stamps
  // lastSeen at the moment the app closes and flips isOnline off at once
  // (instead of lingering "online" until the 60s heartbeat window lapses).
  // sendBeacon cannot carry the Bearer header, so keepalive fetch is used.
  function sendOffline() {
    var token = getToken();
    if (!token) return;
    try {
      fetch("/api/chat-v2/presence/offline", { method: "POST", keepalive: true, headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: "{}" }).catch(function () {});
    } catch (e) {}
  }
  // New items -> SYSTEM notification via the service worker when the app is
  // backgrounded (phone bar), delivery ack + unread badge when it is open.
  // There is deliberately NO in-app toast/banner/popup here — a message
  // arriving while Chat V2 is open shows ONLY as the unread badge next to
  // its chat in the list (refreshConversations in pollAll), like WhatsApp.
  function handleNewNotifs(items) {
    var fresh = [];
    items.forEach(function (n) {
      var key = String(n.id);
      if (!seenNotifIds[key]) { seenNotifIds[key] = true; if (!n.isRead) fresh.push(n); }
    });
    if (!fresh.length) return;
    fresh.forEach(function (n) {
      // A message in the thread I am already looking at needs no ack here:
      // the foreground thread fetch (?deliver=1) already delivers it, and
      // the open thread auto-marks it read.
      if (!document.hidden && n.refType === "chat_v2_conversation" && state.openConv && String(n.refId) === String(state.openConv.id)) return;
      if (document.hidden) { notifySystem(n); return; }
      // Foreground: the notification reached this device — ack delivery so
      // the sender's tick goes double. Calls need nothing here: the
      // incoming-call overlay is polled separately every 2s.
      if (n.refType === "chat_v2_conversation" && n.refId) ackDelivered(n.refId, "n" + String(n.id));
    });
  }
  function notifySystem(n) {
    var payload = { type: "notify", title: n.actorName ? n.actorName : (n.title || "WHOP X UNLIMITED $ Chat V2"), body: n.body || n.title || "New message", tag: "whopxcv2-" + String(n.id), conversationId: n.refId || n.conversationId || null, notificationId: n.id, url: "./index.html" };
    try {
      if (navigator.serviceWorker && navigator.serviceWorker.controller) navigator.serviceWorker.controller.postMessage(payload);
    } catch (e) {}
    try {
      if ("Notification" in window && Notification.permission === "granted" && !navigator.serviceWorker.controller) {
        new Notification(payload.title, { body: payload.body, tag: payload.tag });
      }
    } catch (e) {}
  }

  // ---------- calls (WebRTC, public STUN; signalling via the API) ----------
  // Signalling is poll-based (no WebSocket in this app): offer/answer/ICE
  // ride POST /calls/:id/offer|answer|ice and GET /calls/:id/signal, and
  // the callee polls GET /calls/incoming. The old build POSTed the offer
  // to a route that did not exist and never polled for incoming calls.
  // CALL AUDIO FIX (2026-11-29): the old build had NO remote <audio>
  // element at all (ontrack only set a <video> srcObject and never called
  // play()), and drainRemoteIce() added ICE candidates BEFORE
  // setRemoteDescription() had resolved on the caller, so candidates
  // arriving early were silently lost and no media path ever formed even
  // though signalling said "Connected". Now: ICE candidates are QUEUED
  // until the remote description is actually applied, remote audio+video
  // tracks go into ONE persistent remote MediaStream attached once to a
  // dedicated <audio id="call-remote-audio"> and to the remote <video>
  // (both play()ed), and "Connected" shows only when
  // iceConnectionState is connected/completed — signalling "answered" is
  // NOT media. Public STUN only (no TURN invented).
  var pc = null, localStream = null, remoteStream = null, activeCall = null, callTimer = null, signalTimer = null;
  var appliedIce = 0, remoteDescSet = false, remoteDescReady = false, pendingIce = [], incomingShownId = null;
  function renderCalls() {
    var list = $("call-list"); list.innerHTML = "";
    var calls = state.calls;
    $("call-list-empty").classList.toggle("hidden", calls.length > 0);
    var missed = calls.filter(function (x) { return x.status === "missed"; }).length;
    var tb = $("tab-badge-calls"); tb.textContent = missed > 99 ? "99+" : String(missed); tb.classList.toggle("hidden", missed === 0);
    calls.slice().reverse().forEach(function (cl) {
      var row = document.createElement("div"); row.className = "call-row";
      var peer = cl.peerName || cl.peer || "?";
      row.innerHTML = '<div class="avatar">' + esc(initials(peer)) + '</div>' +
        '<div class="chat-meta"><div class="chat-top"><span class="chat-name">' + esc(peer) + '</span>' +
        '<span class="call-when">' + esc(fmtDateTime(cl.createdAt || cl.at)) + "</span></div>" +
        '<div class="chat-prev"><span class="' + (cl.status === "missed" ? "missed" : "answered") + '">' +
        (cl.status === "missed" ? "✕ Missed " : "✓ Answered ") + esc(cl.kind || "audio") + " call</span></div></div>";
      list.appendChild(row);
    });
  }
  function fetchCalls() {
    api("/api/chat-v2/calls").then(function (j) {
      if (j) { state.calls = Array.isArray(j) ? j : (j.calls || []); if (state.tab === "calls") renderCalls(); }
    });
  }
  function makeCallPc(kind) {
    var peer = new RTCPeerConnection(STUN);
    peer.onicecandidate = function (ev) {
      if (ev.candidate && activeCall && activeCall.id) {
        apiPost("/api/chat-v2/calls/" + encodeURIComponent(activeCall.id) + "/ice", { candidate: ev.candidate });
      }
    };
    // "Connected" ONLY when ICE media is actually flowing — never on
    // signalling "answered" alone (that only means the other side picked up).
    peer.oniceconnectionstatechange = function () {
      if (!activeCall) return;
      var st = peer.iceConnectionState;
      if (st === "connected" || st === "completed") {
        activeCall.mediaConnected = true;
        $("call-state").textContent = "Connected";
      } else if (st === "disconnected" || st === "failed") {
        $("call-state").textContent = "Reconnecting…";
      } else if (st === "checking") {
        $("call-state").textContent = "Connecting…";
      }
    };
    peer.ontrack = function (ev) {
      // ONE persistent remote stream: every remote track (audio AND video)
      // is added to it; the stream is attached ONCE to the remote <audio>
      // and the remote <video>, and both are play()ed. Never overwrite
      // srcObject per track (that dropped the audio track).
      if (!remoteStream) {
        remoteStream = new MediaStream();
        var ra0 = $("call-remote-audio");
        if (ra0) ra0.srcObject = remoteStream;
        var rv0 = $("call-remote-video");
        if (rv0) rv0.srcObject = remoteStream;
      }
      var addTrack = function (t) {
        if (!t || !remoteStream) return;
        try {
          if (!remoteStream.getTracks().some(function (x) { return x.id === t.id; })) remoteStream.addTrack(t);
        } catch (e) {}
      };
      if (ev.track) addTrack(ev.track);
      if (ev.streams && ev.streams[0]) ev.streams[0].getTracks().forEach(addTrack);
      var ra = $("call-remote-audio");
      if (ra) {
        if (ra.srcObject !== remoteStream) ra.srcObject = remoteStream;
        var pa = ra.play(); if (pa && pa.catch) pa.catch(function () {});
      }
      if (remoteStream.getVideoTracks().length) {
        var rv = $("call-remote-video");
        if (rv.srcObject !== remoteStream) rv.srcObject = remoteStream;
        rv.classList.remove("hidden");
        var pv = rv.play(); if (pv && pv.catch) pv.catch(function () {});
      }
    };
    return peer;
  }
  // ICE candidates arriving BEFORE the remote description is applied must
  // be QUEUED, not added (addIceCandidate before setRemoteDescription
  // resolves throws / silently drops them — that was the no-audio bug).
  function queueOrAddIce(candidate) {
    if (!pc || !candidate) return;
    if (!remoteDescReady) {
      var s = JSON.stringify(candidate);
      if (!pendingIce.some(function (c) { return JSON.stringify(c) === s; })) pendingIce.push(candidate);
      return;
    }
    try { pc.addIceCandidate(new RTCIceCandidate(candidate)); } catch (e) {}
  }
  function flushPendingIce() {
    if (!pc || !remoteDescReady) return;
    var q = pendingIce; pendingIce = [];
    q.forEach(function (c) { try { pc.addIceCandidate(new RTCIceCandidate(c)); } catch (e) {} });
  }
  function drainRemoteIce(sig) {
    if (!pc || !sig || !Array.isArray(sig.ice)) return;
    for (var i = appliedIce; i < sig.ice.length; i++) {
      var item = sig.ice[i];
      if (item && item.by !== (me && me.id) && item.candidate) queueOrAddIce(item.candidate);
    }
    appliedIce = sig.ice.length;
  }
  // Poll GET /calls/:id/signal while a call is live: caller picks up the
  // callee's answer + ICE, callee picks up the caller's ICE; either side
  // sees a decline and hangs up.
  function pollSignal() {
    if (!activeCall || !activeCall.id) return;
    api("/api/chat-v2/calls/" + encodeURIComponent(activeCall.id) + "/signal").then(function (sig) {
      if (!sig || !activeCall) return;
      // A fresh call row is created with status "missed" (that is the
      // "ringing" state) — ending on "missed" here killed EVERY call ~2s
      // after it started, before the other side could answer. Only a real
      // decline ends the call; "missed" ends it only once the row is
      // stamped ended (age > 60s), which the ring timer also enforces.
      if (sig.status === "declined") { endCall(true); return; }
      if (sig.status === "missed" && (sig.endedAt || (sig.startedAt && Date.now() - new Date(sig.startedAt).getTime() > 60000))) { endCall(true); return; }
      if (activeCall.role === "caller" && sig.answer && !remoteDescSet && pc) {
        remoteDescSet = true; // in-flight marker: never set the remote description twice
        pc.setRemoteDescription(new RTCSessionDescription(sig.answer)).then(function () {
          // ONLY now is the remote description really applied: drain the
          // ICE candidates that arrived while we were waiting.
          remoteDescReady = true;
          flushPendingIce();
        }).catch(function () { remoteDescSet = false; });
      }
      if (sig.status === "answered" && activeCall.role === "caller") {
        activeCall.answered = true;
        // NOT "Connected": media is only connected when ICE says so
        // (oniceconnectionstatechange). Until then this is just "picked up".
        if (!activeCall.mediaConnected) $("call-state").textContent = "Answered — connecting…";
      }
      drainRemoteIce(sig);
    });
  }
  var incomingCall = null;
  function pollIncomingCalls() {
    if (!me || activeCall) return;
    api("/api/chat-v2/calls/incoming").then(function (j) {
      if (!j || activeCall) return;
      var list = Array.isArray(j) ? j : [];
      var ringing = list.filter(function (c) { return c.ringing; })[0];
      if (ringing) showIncomingCall(ringing);
      else if (incomingCall) {
        // Ring expired / was answered elsewhere: clear the ringing overlay.
        incomingCall = null; incomingShownId = null;
        $("call-overlay").classList.add("hidden");
      }
    });
  }
  function showIncomingCall(call) {
    if (activeCall || incomingShownId === String(call.id)) return;
    incomingCall = call;
    incomingShownId = String(call.id);
    var peerName = call.callerName || "Incoming call";
    var overlay = $("call-overlay"); overlay.classList.remove("hidden");
    $("call-avatar").textContent = initials(peerName);
    $("call-name").textContent = peerName;
    $("call-state").textContent = call.kind === "video" ? "Incoming video call…" : "Incoming voice call…";
    $("call-accept").classList.remove("hidden"); $("call-decline").classList.remove("hidden"); $("call-end").classList.add("hidden");
    $("call-remote-video").classList.add("hidden"); $("call-local-video").classList.add("hidden");
  }
  function answerCall(call) {
    var kind = call.kind || "audio";
    var peerName = call.callerName || "Incoming call";
    incomingCall = null; incomingShownId = null;
    var overlay = $("call-overlay"); overlay.classList.remove("hidden");
    $("call-avatar").textContent = initials(peerName);
    $("call-name").textContent = peerName;
    $("call-state").textContent = "Connecting…";
    $("call-accept").classList.add("hidden"); $("call-decline").classList.add("hidden"); $("call-end").classList.remove("hidden");
    var conv = null;
    state.conversations.forEach(function (c) { if (String(c.id) === String(call.conversationId)) conv = c; });
    activeCall = { conv: conv || { id: call.conversationId }, kind: kind, started: Date.now(), id: call.id, answered: true, role: "callee" };
    appliedIce = 0; remoteDescSet = false; remoteDescReady = false; pendingIce = []; remoteStream = null;
    if (!window.RTCPeerConnection) {
      showModal("Call", "<p>Calling is not supported in this browser.</p>", "OK");
      endCall(true); return;
    }
    requestMedia({ audio: true, video: kind === "video" }, kind === "video" ? "Video call" : "Voice call", function () { answerCall(call); }).then(function (stream) {
      if (!activeCall || activeCall.id !== call.id) { stream.getTracks().forEach(function (t) { t.stop(); }); return; }
      localStream = stream;
      if (kind === "video") { var lv = $("call-local-video"); lv.srcObject = stream; lv.classList.remove("hidden"); var plv = lv.play(); if (plv && plv.catch) plv.catch(function () {}); }
      pc = makeCallPc(kind);
      stream.getTracks().forEach(function (t) { pc.addTrack(t, stream); });
      return api("/api/chat-v2/calls/" + encodeURIComponent(call.id) + "/signal").then(function (sig) {
        if (!sig || !sig.offer || !activeCall) throw new Error("no offer");
        return pc.setRemoteDescription(new RTCSessionDescription(sig.offer)).then(function () {
          remoteDescSet = true; remoteDescReady = true; flushPendingIce();
          return pc.createAnswer().then(function (answer) {
            return pc.setLocalDescription(answer).then(function () { return answer; });
          });
        });
      }).then(function (answer) {
        if (!activeCall) return;
        remoteDescSet = true; remoteDescReady = true;
        apiPost("/api/chat-v2/calls/" + encodeURIComponent(call.id) + "/answer", { sdp: answer.sdp, type: answer.type });
        apiPatch("/api/chat-v2/calls/" + encodeURIComponent(call.id), { status: "answered" });
        if (!activeCall.mediaConnected) $("call-state").textContent = "Answered — connecting…";
        if (signalTimer) clearInterval(signalTimer);
        signalTimer = setInterval(pollSignal, 2000);
      });
    }).catch(function (err) {
      // requestMedia already showed the settings sheet on denial.
      if (activeCall && activeCall.id === call.id) { if (!err || !err.denied) showModal("Call", "<p>Call start nahi hui — dobara try karein.</p>", "OK"); endCall(true); }
    });
  }
  function startCall(conv, kind) {
    if (!conv) { showModal("New call", '<p class="hint">Open a chat first, then call from it.</p>', "OK"); return; }
    var peerName = displayName(conv);
    var overlay = $("call-overlay"); overlay.classList.remove("hidden");
    $("call-avatar").textContent = initials(peerName);
    $("call-name").textContent = peerName;
    $("call-state").textContent = kind === "video" ? "Video calling…" : "Calling…";
    $("call-accept").classList.add("hidden"); $("call-decline").classList.add("hidden"); $("call-end").classList.remove("hidden");
    $("call-remote-video").classList.add("hidden"); $("call-local-video").classList.add("hidden");
    var started = Date.now();
    activeCall = { conv: conv, kind: kind, started: started, id: null, answered: false, role: "caller" };
    appliedIce = 0; remoteDescSet = false; remoteDescReady = false; pendingIce = []; remoteStream = null;
    // Invite via the backend with conversationId (not peer name).
    var invite = apiPost("/api/chat-v2/calls", { conversationId: conv.id, kind: kind }).then(function (j) { return j && (j.id || j.callId); });
    var mediaDenied = false;
    var media = (!window.RTCPeerConnection ? Promise.reject(new Error("no rtc"))
      : requestMedia({ audio: true, video: kind === "video" }, kind === "video" ? "Video call" : "Voice call", function () { startCall(conv, kind); }))
      .then(function (stream) {
        localStream = stream;
        if (kind === "video") { var lv = $("call-local-video"); lv.srcObject = stream; lv.classList.remove("hidden"); var plv = lv.play(); if (plv && plv.catch) plv.catch(function () {}); }
        pc = makeCallPc(kind);
        stream.getTracks().forEach(function (t) { pc.addTrack(t, stream); });
        return pc.createOffer().then(function (offer) { return pc.setLocalDescription(offer).then(function () { return offer; }); });
      }).catch(function (err) { mediaDenied = true; return null; });
    Promise.all([invite, media]).then(function (res) {
      if (!activeCall) return;
      if (mediaDenied) { endCall(true); return; } // settings sheet already shown by requestMedia
      activeCall.id = res[0] || null;
      if (res[1] && activeCall.id) apiPost("/api/chat-v2/calls/" + encodeURIComponent(activeCall.id) + "/offer", { sdp: res[1].sdp, type: res[1].type });
      if (!activeCall.id) { showModal("Call", "<p>Could not start the call — the server did not answer.</p>", "OK"); endCall(true); return; }
      if (signalTimer) clearInterval(signalTimer);
      signalTimer = setInterval(pollSignal, 2000);
      var tries = 0;
      callTimer = setInterval(function () {
        if (!activeCall) { clearInterval(callTimer); return; }
        tries++;
        if (tries > 30) { clearInterval(callTimer); endCall(true); return; } // ~60s ring timeout
      }, 2000);
    });
  }
  function endCall(missed) {
    if (callTimer) clearInterval(callTimer); callTimer = null;
    if (signalTimer) clearInterval(signalTimer); signalTimer = null;
    if (pc) { try { pc.close(); } catch (e) {} pc = null; }
    if (localStream) { localStream.getTracks().forEach(function (t) { t.stop(); }); localStream = null; }
    if (remoteStream) { remoteStream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} }); remoteStream = null; }
    var ra = $("call-remote-audio");
    if (ra) { try { ra.pause(); } catch (e) {} try { ra.srcObject = null; } catch (e) {} ra.removeAttribute("src"); }
    var rv = $("call-remote-video");
    if (rv) { try { rv.pause(); } catch (e) {} try { rv.srcObject = null; } catch (e) {} rv.classList.add("hidden"); }
    pendingIce = []; remoteDescReady = false; remoteDescSet = false; appliedIce = 0;
    if (activeCall) {
      if (activeCall.id) apiPatch("/api/chat-v2/calls/" + encodeURIComponent(activeCall.id), { status: activeCall.answered ? "answered" : (missed ? "missed" : "declined") });
      activeCall = null;
    }
    incomingCall = null; incomingShownId = null;
    $("call-overlay").classList.add("hidden");
    fetchCalls();
  }

  // ---------- updates: status (24h, caption-only) + channels ----------
  function renderUpdates() {
    api("/api/chat-v2/status").then(function (j) {
      var list = $("status-list"); list.innerHTML = "";
      var items = Array.isArray(j) ? j : (j && j.status) || [];
      var now = Date.now();
      items.filter(function (s) { return now - new Date(s.createdAt || s.at).getTime() < 86400000; }).forEach(function (s) {
        var d = document.createElement("div"); d.className = "status-item";
        d.innerHTML = '<div class="avatar">' + esc(initials(s.name || s.username)) + '</div><div class="status-meta"><strong>' + esc(s.name || s.username || "?") + '</strong><span>' + esc(fmtTime(s.createdAt || s.at)) + "</span></div>";
        d.addEventListener("click", function () { showModal((s.name || "Status") + " — status", "<p>" + esc(s.caption || s.text || "") + "</p>", "Close"); });
        list.appendChild(d);
      });
    });
    var isAdmin = (me && me.isMainAdmin) || (me && me.email && me.email.toLowerCase() === ADMIN_EMAIL);
    $("channel-admin-box").classList.toggle("hidden", !isAdmin);
    renderChannels(false);
  }
  function renderChannels(showAll) {
    api("/api/chat-v2/channels").then(function (j) {
      var wrap = $("channel-list"); wrap.innerHTML = "";
      var chans = Array.isArray(j) ? j : (j && j.channels) || [];
      chans.slice(0, showAll ? 99 : 3).forEach(function (ch) { wrap.appendChild(channelNode(ch)); });
      $("channel-all").classList.toggle("hidden", !showAll);
      $("channels-view-more").textContent = showAll ? "Show less" : "View more";
    });
  }
  function channelNode(ch) {
    var d = document.createElement("div"); d.className = "channel-row";
    d.innerHTML = "<h3>" + esc(ch.title || ch.name) + "</h3><p>" + esc(ch.bio || ch.desc || "") + "</p>" +
      '<div class="ch-meta">' + esc(String(ch.followers || 0)) + " followers · read-only for members</div>";
    d.addEventListener("click", function () {
      api("/api/chat-v2/channels/" + encodeURIComponent(ch.id) + "/messages").then(function (j) {
        var msgs = Array.isArray(j) ? j : (j && j.messages) || [];
        var last = msgs[msgs.length - 1];
        showModal(ch.title || ch.name, "<p>" + esc(last ? (last.body || "") : "No posts yet.") + "</p>", "Close");
      });
    });
    return d;
  }
  function postToChannel() {
    var text = $("channel-post-text").value.trim(); if (!text) return;
    api("/api/chat-v2/channels").then(function (j) {
      var chans = Array.isArray(j) ? j : (j && j.channels) || [];
      var ch = chans[0]; if (!ch) return;
      apiPost("/api/chat-v2/channels/" + encodeURIComponent(ch.id) + "/messages", { body: text }).then(function (res) {
        if (res === null) { showModal("Channel post", "<p>Could not post — the server refused (admin only).</p>", "OK"); return; }
        $("channel-post-text").value = ""; renderChannels(false);
      });
    });
  }

  // ---------- emoji picker (sheet only; no emoji row in the composer) ----------
  var EMOJIS = "😀 😃 😄 😁 😆 😅 😂 🤣 😊 😇 🙂 🙃 😉 😌 😍 🥰 😘 😗 😙 😚 😋 😜 🤪 😝 🤑 🤗 🤭 🤫 🤔 🤐 🤨 😐 😑 😶 😏 😒 🙄 😬 🤥 😌 😔 😪 🤤 😴 😷 🤒 🤕 🤢 🤮 🤧 🥵 🥶 🥴 😵 🤯 🤠 🥳 🥸 😎 🤓 🧐 😕 😟 🙁 ☹️ 😮 😯 😲 😳 🥺 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬 😈 👿 💀 ☠️ 💩 🤡 👹 👺 👻 👽 👾 🤖 😺 😸 😹 😻 😼 😽 🙀 😿 😾 ❤️ 🧡 💛 💚 💙 💜 🖤 🤍 💔 💯 💥 💫 💦 💨 👍 👎 👌 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ ✋ 🤚 🖐️ 🖖 👋 🤏 💪 🙏 ✍️ 👏 🙌 👐 🤲 🤝 💅 👊 ✊ 🤛 🤜 🎉 🎊 🎁 🎂 ⚽ 🏀 🏈 ⚾ 🎾 🏐 🏉 🎱 🏓 🏸 🥅 🏆 🥇 🥈 🥉 🚀 ✈️ 🚗 🏠 🌙 ⭐ 🔥 💧 🌈 ☀️ 🌧️ ⛄ 🎄 🎃".split(" ");
  function buildEmoji() {
    var grid = $("emoji-grid"); grid.innerHTML = "";
    EMOJIS.forEach(function (e) {
      var s = document.createElement("span"); s.textContent = e;
      s.addEventListener("click", function () { insertEmoji(e); });
      grid.appendChild(s);
    });
  }
  function insertEmoji(e) {
    var inp = $("composer-input"); inp.value += e; inp.focus();
    updateComposerToggle();
    if (!$("emoji-sheet").classList.contains("hidden")) hideSheets();
  }

  // ---------- attach / media preview / voice ----------
  var mediaRecorder = null, voiceChunks = [], voiceStart = 0;
  var pendingMedia = null; // {file, kind, dataUrl, isVideo}
  function openAttach() { showSheet($("attach-sheet")); }
  function handleAttach(kind) {
    hideSheets();
    var c = state.openConv; if (!c) { showModal("Attach", "<p>Open a chat first, then attach.</p>", "OK"); return; }
    if (kind === "location") { sendMessage(c, { body: "Shared location", mediaType: "location" }); return; }
    if (kind === "contact") {
      showModal("Share contact", '<input id="contact-name" type="text" placeholder="Contact name / username" />', "Send", function () {
        var v = $("contact-name").value.trim(); if (v) sendMessage(c, { body: v, mediaType: "contact" });
      });
      return;
    }
    var fi = $("file-input");
    fi.accept = kind === "gallery" ? "image/*,video/*" : kind === "camera" ? "image/*,video/*" : kind === "document" ? "*/*" : "audio/*";
    if (kind === "camera") fi.setAttribute("capture", "environment"); else fi.removeAttribute("capture");
    fi.onchange = function () {
      var f = fi.files && fi.files[0]; if (!f) return;
      var isVideo = /video/i.test(f.type), isAudio = /audio/i.test(f.type);
      if (isVideo || /image/i.test(f.type)) {
        var r = new FileReader();
        r.onload = function () { openMediaPreview(f, isVideo ? "video" : "image", r.result); };
        r.readAsDataURL(f);
      } else {
        // Document / audio: upload the real file first, then send the URL.
        // Progress shows live in the thread ("3.2 MB / 12.5 MB · 26%"),
        // exactly like video/image — it used to upload with no progress.
        if (f.size > CHATV2_MAX_UPLOAD) { showModal("Attach", "<p>This file is " + esc(fmtMB(f.size)) + " — the limit is 15 MB.</p>", "OK"); return; }
        setMediaProgress(0, 0, f.size);
        apiUpload(f, function (loaded, total) { setMediaProgress(total > 0 ? loaded / total : 0, loaded, total); }).then(function (up) {
          var wrap = $("media-progress"); if (wrap) wrap.classList.add("hidden");
          if (!up) { showModal("Attach", "<p>Upload failed — " + esc(apiUploadLastError || "check your connection and try again.") + "</p>", "OK"); return; }
          sendMessage(c, { body: f.name, mediaType: isAudio ? "audio" : "document", mediaUrl: up.url, mediaSize: up.size || f.size });
        });
      }
      fi.value = "";
    };
    fi.click();
  }
  function openMediaPreview(file, kind, dataUrl) {
    pendingMedia = { file: file, kind: kind, dataUrl: dataUrl, hdSize: file.size, sdBlob: null, sdSize: null };
    var wrap = $("media-preview-wrap"); wrap.innerHTML = "";
    if (kind === "video") { var v = document.createElement("video"); v.src = dataUrl; v.controls = true; v.className = "media-preview"; wrap.appendChild(v); }
    else { var img = document.createElement("img"); img.src = dataUrl; img.className = "media-preview"; wrap.appendChild(img); }
    $("media-caption").value = "";
    $("preview-view-once").checked = false;
    $("preview-hd").checked = true;
    $("preview-quality").value = "hd";
    // Sizes BEFORE sending: HD = the real file size. SD for images is the
    // REAL downscaled size (canvas -> max 1280px JPEG 0.82, computed now);
    // for videos there is no browser transcoding, so SD honestly shows the
    // same size as HD — never a faked smaller number.
    $("preview-size-hd").textContent = fmtMB(file.size);
    if (kind === "image") {
      $("preview-size-sd").textContent = "computing…";
      downscaleImage(file, function (blob) {
        if (!pendingMedia) return;
        if (blob) { pendingMedia.sdBlob = blob; pendingMedia.sdSize = blob.size; $("preview-size-sd").textContent = fmtMB(blob.size); }
        else $("preview-size-sd").textContent = fmtMB(file.size) + " (downscale failed)";
      });
    } else {
      $("preview-size-sd").textContent = fmtMB(file.size) + " (same — no transcode)";
    }
    showSheet($("media-preview-sheet"));
  }
  // Downscale an image to max 1280px JPEG 0.82 — the REAL "Standard"
  // version that is sent when SD is chosen (not just a label).
  function downscaleImage(file, cb) {
    try {
      var img = new Image();
      var url = URL.createObjectURL(file);
      img.onload = function () {
        try {
          var max = 1280;
          var scale = Math.min(1, max / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
          var cw = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
          var ch = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
          var cv = document.createElement("canvas"); cv.width = cw; cv.height = ch;
          cv.getContext("2d").drawImage(img, 0, 0, cw, ch);
          URL.revokeObjectURL(url);
          if (cv.toBlob) cv.toBlob(function (b) { cb(b); }, "image/jpeg", 0.82);
          else cb(null);
        } catch (e) { URL.revokeObjectURL(url); cb(null); }
      };
      img.onerror = function () { URL.revokeObjectURL(url); cb(null); };
      img.src = url;
    } catch (e) { cb(null); }
  }
  function setMediaProgress(frac, loaded, total) {
    var wrap = $("media-progress"); if (!wrap) return;
    wrap.classList.remove("hidden");
    var pct = Math.round((frac || 0) * 100);
    $("media-progress-bar").style.width = pct + "%";
    // "3.2 MB / 12.5 MB · 26%" — total size + progress in MB, not just %.
    $("media-progress-text").textContent = (total > 0)
      ? "Uploading… " + fmtMB(loaded) + " / " + fmtMB(total) + " · " + pct + "%"
      : "Uploading… " + pct + "% sent · " + (100 - pct) + "% left";
  }
  function sendPendingMedia() {
    var c = state.openConv; if (!c || !pendingMedia) return;
    var pm = pendingMedia;
    var trim = Number($("opt-trim").value || 0);
    var useSd = ($("preview-quality").value !== "hd" || !$("preview-hd").checked);
    var caption = $("media-caption").value.trim();
    var file = pm.file, kind = pm.kind;
    var viewOnce = $("preview-view-once").checked;
    // SD + downscaled image ready: send the REAL smaller blob.
    var fileToSend = (useSd && pm.sdBlob)
      ? new File([pm.sdBlob], file.name.replace(/\.[^.]*$/, "") + "-sd.jpg", { type: "image/jpeg" })
      : file;
    pendingMedia = null;
    hideSheets();
    if (fileToSend.size > CHATV2_MAX_UPLOAD) {
      showModal("Send media", "<p>This file is " + esc(fmtMB(fileToSend.size)) + " — the limit is 15 MB. Pick a smaller file or choose Standard quality for photos.</p>", "OK");
      return;
    }
    // Upload the real file first — the message stores only the returned URL.
    // Progress bar shows MB sent / MB total + % while it uploads.
    setMediaProgress(0, 0, fileToSend.size);
    $("media-send-btn").disabled = true;
    apiUpload(fileToSend, function (loaded, total) { setMediaProgress(total > 0 ? loaded / total : 0, loaded, total); }).then(function (up) {
      $("media-send-btn").disabled = false;
      var wrap = $("media-progress"); if (wrap) wrap.classList.add("hidden");
      if (!up) { showModal("Send media", "<p>Upload failed — " + esc(apiUploadLastError || "check your connection and try again.") + "</p>", "OK"); return; }
      sendMessage(c, {
        body: caption || file.name,
        mediaType: kind,
        mediaUrl: up.url,
        mediaSize: up.size || fileToSend.size,
        viewOnce: viewOnce,
        durationSec: trim || undefined
      });
    });
  }
  // Voice MIME: prefer audio/mp4 (plays everywhere, incl. iOS), then
  // audio/webm;codecs=opus, then the browser default. NEVER record as
  // video/webm: a .webm file is served as video/webm and <audio> players
  // on mobile refuse it (that was the voice-doesn't-play bug — the
  // backend now also stores audio/webm uploads as .weba).
  function pickVoiceMime() {
    if (window.MediaRecorder && MediaRecorder.isTypeSupported) {
      if (MediaRecorder.isTypeSupported("audio/mp4")) return "audio/mp4";
      if (MediaRecorder.isTypeSupported("audio/webm;codecs=opus")) return "audio/webm;codecs=opus";
      if (MediaRecorder.isTypeSupported("audio/webm")) return "audio/webm";
    }
    return "";
  }
  // The old build hid recording behind a generic modal with no timer at
  // all — the user could not see that anything was recording. Now the
  // composer shows a red recording bar with elapsed seconds (0:00, 0:01…),
  // Stop & send, and Cancel. Upload shows its % in the same bar.
  var voiceTimer = null, voiceStream = null, voiceCancelled = false;
  function fmtRecSecs(ms) { var s = Math.floor(ms / 1000); return Math.floor(s / 60) + ":" + pad(s % 60); }
  function showVoiceBar() { $("voice-rec-bar").classList.remove("hidden"); $("voice-rec-status").textContent = ""; }
  function hideVoiceBar() { $("voice-rec-bar").classList.add("hidden"); if (voiceTimer) clearInterval(voiceTimer); voiceTimer = null; }
  function stopVoiceTracks() { if (voiceStream) { voiceStream.getTracks().forEach(function (t) { t.stop(); }); voiceStream = null; } }
  function toggleVoice() {
    var c = state.openConv;
    if (mediaRecorder && mediaRecorder.state === "recording") { finishVoice(false); return; }
    if (!c) { showModal("Voice message", "<p>Open a chat first.</p>", "OK"); return; }
    if (!window.MediaRecorder) { showModal("Voice message", "<p>Voice recording is not supported in this browser.</p>", "OK"); return; }
    requestMedia({ audio: true }, "Voice message", function () { toggleVoice(); }).then(function (stream) {
      voiceStream = stream;
      voiceChunks = []; voiceStart = Date.now(); voiceCancelled = false;
      var recMime = pickVoiceMime();
      mediaRecorder = recMime ? new MediaRecorder(stream, { mimeType: recMime }) : new MediaRecorder(stream);
      mediaRecorder.ondataavailable = function (e) { if (e.data.size) voiceChunks.push(e.data); };
      mediaRecorder.onstop = function () {
        stopVoiceTracks();
        $("btn-voice").classList.remove("recording");
        var secs = Math.max(1, Math.round((Date.now() - voiceStart) / 1000));
        var mime = (mediaRecorder && mediaRecorder.mimeType) || "audio/webm";
        mediaRecorder = null;
        if (voiceCancelled) { hideVoiceBar(); return; }
        // Voice messages MUST carry the uploaded audio URL: an empty body
        // with no mediaUrl is rejected by the server (400) — that is why
        // voice messages never arrived before.
        var blob = new Blob(voiceChunks, { type: mime });
        // Audio extension matches the MIME: .m4a for audio/mp4, .weba for
        // audio/webm — never .webm (served as video/webm, unplayable).
        var vext = mime.indexOf("audio/mp4") === 0 ? ".m4a" : (mime.indexOf("audio/webm") === 0 ? ".weba" : ".webm");
        var file = new File([blob], "voice-" + Date.now() + vext, { type: blob.type });
        if (file.size > CHATV2_MAX_UPLOAD) { hideVoiceBar(); showModal("Voice message", "<p>That recording is " + esc(fmtMB(file.size)) + " — over the 15 MB limit.</p>", "OK"); return; }
        $("voice-rec-status").textContent = "Uploading… 0%";
        apiUpload(file, function (loaded, total) {
          $("voice-rec-status").textContent = total > 0
            ? "Uploading… " + fmtMB(loaded) + " / " + fmtMB(total) + " · " + Math.round((loaded / total) * 100) + "%"
            : "Uploading… " + Math.round((loaded / (file.size || 1)) * 100) + "%";
        }).then(function (up) {
          hideVoiceBar();
          if (!up) { showModal("Voice message", "<p>Upload failed — " + esc(apiUploadLastError || "the voice message was not sent.") + "</p>", "OK"); return; }
          sendMessage(c, { body: "", mediaType: "audio", mediaUrl: up.url, mediaSize: up.size || file.size, durationSec: secs });
        });
      };
      mediaRecorder.start();
      $("btn-voice").classList.add("recording");
      showVoiceBar();
      publishTyping("recording"); // the other side sees "recording voice..."
      $("voice-rec-time").textContent = "0:00";
      voiceTimer = setInterval(function () { $("voice-rec-time").textContent = fmtRecSecs(Date.now() - voiceStart); }, 250);
    }).catch(function () { /* requestMedia already showed the settings sheet on denial */ });
  }
  function finishVoice(cancel) {
    voiceCancelled = !!cancel;
    publishTyping("none"); // recording stopped: clear "recording voice..."
    if (mediaRecorder && mediaRecorder.state === "recording") { mediaRecorder.stop(); return; }
    if (cancel) { stopVoiceTracks(); hideVoiceBar(); }
  }

  // ---------- groups: create with name + exact usernames + bio + DP ----------
  function openGroupSheet() {
    hideSheets();
    $("group-name").value = ""; $("group-users").value = ""; $("group-bio").value = "";
    $("group-dp").value = ""; $("group-note").textContent = "";
    showSheet($("group-sheet"));
  }
  function createGroup() {
    var title = $("group-name").value.trim();
    var usernames = $("group-users").value.split("\n").map(function (s) { return s.trim(); }).filter(Boolean);
    var bio = $("group-bio").value.trim();
    if (!title) { $("group-note").textContent = "Group name is required."; return; }
    if (!usernames.length) { $("group-note").textContent = "Add at least one user by exact username."; return; }
    var dpFile = $("group-dp").files && $("group-dp").files[0];
    var done = function (dpUrl) {
      apiPost("/api/chat-v2/conversations", { type: "group", title: title, usernames: usernames, bio: bio || undefined, dpUrl: dpUrl || undefined }).then(function (conv) {
        if (!conv) { $("group-note").textContent = "Could not create the group — check the exact usernames and try again."; return; }
        hideSheets();
        upsertConversation(conv);
        switchTab("chats");
        openChat(conv);
      });
    };
    if (dpFile) apiUpload(dpFile).then(function (up) { done(up ? up.url : null); }); else done(null);
  }

  // ---------- favorites picker ----------
  function openFavPicker() {
    var list = $("fav-list"); list.innerHTML = "";
    var cands = state.conversations.filter(function (c) { return !c.isFavorite; });
    $("fav-empty").classList.toggle("hidden", cands.length > 0);
    cands.forEach(function (c) {
      var row = document.createElement("div"); row.className = "chat-row";
      row.innerHTML = '<div class="avatar">' + esc(initials(displayName(c))) + '</div><div class="chat-meta"><div class="chat-top"><span class="chat-name">' + esc(displayName(c)) + "</span></div></div>";
      row.addEventListener("click", function () {
        apiPost("/api/chat-v2/conversations/" + encodeURIComponent(c.id) + "/favorite", { favorite: true }).then(function () { hideSheets(); refreshConversations(); });
      });
      list.appendChild(row);
    });
    showSheet($("fav-sheet"));
  }

  // ---------- contact rename (DM) / group edit ----------
  function openRenameSheet() {
    var c = state.openConv; if (!c) return;
    hideSheets();
    if (isGroupConv(c)) {
      $("rename-title").textContent = "Edit group";
      $("rename-input").value = c.title || "";
      $("rename-bio-label").classList.remove("hidden");
      $("rename-dp-label").classList.remove("hidden");
      $("rename-bio").value = c.bio || "";
      $("rename-dp").value = "";
    } else {
      $("rename-title").textContent = "Rename contact";
      $("rename-input").value = displayName(c);
      $("rename-bio-label").classList.add("hidden");
      $("rename-dp-label").classList.add("hidden");
    }
    showSheet($("rename-sheet"));
  }
  function saveRename() {
    var c = state.openConv; if (!c) return;
    if (isGroupConv(c)) {
      var title = $("rename-input").value.trim();
      var bio = $("rename-bio").value.trim();
      var dpFile = $("rename-dp").files && $("rename-dp").files[0];
      var done = function (dpUrl) {
        var body = {};
        if (title) body.title = title;
        body.bio = bio;
        if (dpUrl) body.dpUrl = dpUrl;
        apiPatch("/api/chat-v2/conversations/" + encodeURIComponent(c.id), body).then(function () { hideSheets(); refreshConversations(); if (state.openConv) { state.openConv.title = title || state.openConv.title; state.openConv.bio = bio; $("thread-name").textContent = displayName(state.openConv); } });
      };
      if (dpFile) apiUpload(dpFile).then(function (up) { done(up ? up.url : null); }); else done(null);
      return;
    }
    var pid = convPeerId(c); if (!pid) return;
    var name = $("rename-input").value.trim();
    // POST /api/chat-v2/contacts/:peerId {name} — empty clears the custom name.
    apiPost("/api/chat-v2/contacts/" + encodeURIComponent(pid), { name: name }).then(function () {
      state.contacts[String(pid)] = { customName: name || null };
      if (name) c.customName = name; else delete c.customName;
      hideSheets(); renderChats();
      $("thread-name").textContent = displayName(c);
    });
  }
  function loadContacts() {
    api("/api/chat-v2/contacts").then(function (j) {
      if (!j) return;
      var arr = Array.isArray(j) ? j : (j.contacts || []);
      arr.forEach(function (ct) { state.contacts[String(ct.peerId)] = ct; });
      applyCustomNames(state.conversations);
      renderChats();
    });
  }

  // ---------- settings ----------
  function openSettings() {
    hideSheets();
    $("set-name").value = (me && me.name) || "";
    $("set-username").value = (me && me.username) || "";
    $("set-banner").value = "";
    $("settings-note").textContent = "";
    // Auto-download media (per device): photos + voice ON by default,
    // video OFF by default (big files — tap Download instead).
    var adlImg = $("set-autodl-images"); if (adlImg) adlImg.checked = autoDlEnabled("image");
    var adlAud = $("set-autodl-audio"); if (adlAud) adlAud.checked = autoDlEnabled("audio");
    var adlVid = $("set-autodl-videos"); if (adlVid) adlVid.checked = autoDlEnabled("video");
    showSheet($("settings-sheet"));
  }
  function saveSettings() {
    var adlImg = $("set-autodl-images"); if (adlImg) autoDlSet("image", adlImg.checked);
    var adlAud = $("set-autodl-audio"); if (adlAud) autoDlSet("audio", adlAud.checked);
    var adlVid = $("set-autodl-videos"); if (adlVid) autoDlSet("video", adlVid.checked);
    var name = $("set-name").value.trim();
    var username = $("set-username").value.trim();
    var dpFile = $("set-dp").files && $("set-dp").files[0];
    $("settings-note").textContent = "Saving…";
    var done = function (dpUrl) {
      var data = { name: name, username: username };
      if (dpUrl) data.dpUrl = dpUrl;
      // POST /api/chat-v2/profile persists name (= username) + DP server-side
      // on the panel user, so the home dashboard and every chat show them.
      // apiRaw (not apiPost) so a 409 "username already taken" surfaces its
    // real message instead of a generic "server did not answer".
    apiRaw("/api/chat-v2/profile", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(function (r) {
        var j = (r.status >= 200 && r.status < 300) ? r.data : null;
        if (j) {
          me = Object.assign({}, me, j);
          renderMyAvatar();
          $("settings-note").textContent = "Saved — shows on your panel dashboard and in chats.";
        } else if (r.status === 409) {
          $("settings-note").textContent = "That username is already taken — pick a different one.";
        } else {
          $("settings-note").textContent = "Could not save — the server did not answer. Nothing was changed.";
        }
      });
    };
    if (dpFile) apiUpload(dpFile).then(function (up) { done(up ? up.url : null); }); else done(null);
  }
  function renderMyAvatar() {
    var el = $("my-avatar"); if (!el) return;
    var dp = me && me.dpUrl;
    el.innerHTML = dp ? '<img src="' + esc(dp) + '" alt="" />' : esc(initials(me && (me.name || me.username)));
  }

  // ---------- parent chrome: NO bell inside Chat V2 ----------
  // The panel shell loads notifications-bell.js on EVERY route, so its
  // fixed bell button floats above the Chat V2 iframe too, and some
  // wrapper pages render overlay buttons over the iframe's top-left
  // corner. Chat V2 hides them from inside this iframe (same origin):
  // the bell by its id, and any wrapper overlay bar (the top-left bar
  // that sits over the iframe). A MutationObserver re-hides them if the
  // panel shell re-renders. The bell is restored when Chat V2 closes.
  // No panel file is touched — this lives entirely in chat-v2/app.js.
  var parentChromeObserver = null;
  function hideParentChrome() {
    try {
      if (!window.top || window.top === window) return;
      var doc = window.top.document;
      var bell = doc.getElementById("a4c-notify-bell");
      if (bell) bell.style.display = "none";
      var frame = null;
      try { frame = doc.querySelector('iframe[src="/chat-v2/index.html"], iframe[src^="/chat-v2/index.html?"]'); } catch (e) {}
      if (frame && frame.parentElement) {
        var bars = frame.parentElement.querySelectorAll("div[class*=\"top-2\"][class*=\"z-20\"]");
        for (var i = 0; i < bars.length; i++) { bars[i].style.display = "none"; }
      }
    } catch (e) { /* cross-origin or no parent: nothing to hide */ }
  }
  function restoreParentChrome() {
    try {
      if (!window.top || window.top === window) return;
      var bell = window.top.document.getElementById("a4c-notify-bell");
      if (bell) bell.style.display = "";
    } catch (e) {}
  }
  function watchParentChrome() {
    hideParentChrome();
    try {
      if (!window.top || window.top === window || !window.top.document.body) return;
      if (parentChromeObserver) return;
      parentChromeObserver = new MutationObserver(function () { hideParentChrome(); });
      parentChromeObserver.observe(window.top.document.body, { childList: true, subtree: true });
    } catch (e) {}
  }

  // ---------- top-right three-dot menu: ONLY Link Device + Edit ----------
  function handleTopMenu(act) {
    hideSheets();
    if (act === "close") return;
    if (act === "link-device") {
      showModal("Link Device", "<p>Coming soon.</p>", "OK");
      return;
    }
    if (act === "edit") { openSettings(); return; }
  }

  // ---------- service worker: SYSTEM notifications when backgrounded/closed-tab ----------
  function registerSW() {
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("./sw.js").then(function (reg) {
      try {
        if ("periodicSync" in reg) reg.periodicSync.register("chat-v2-poll", { minInterval: 15 * 60 * 1000 }).catch(function () {});
      } catch (e) {}
      try { if ("Notification" in window && Notification.permission === "default") Notification.requestPermission().catch(function () {}); } catch (e) {}
    }).catch(function () {});
    try { if (navigator.serviceWorker.controller) navigator.serviceWorker.controller.postMessage({ type: "get-pending" }); } catch (e) {}
  }
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", function (ev) {
      var d = ev.data || {};
      if (d.type === "pending" && Array.isArray(d.items)) handleNewNotifs(d.items);
    });
  }

  // ---------- init ----------
  function boot() {
    buildPanelMenu(); buildEmoji();
    // Tabs
    document.querySelectorAll(".tab").forEach(function (t) { t.addEventListener("click", function () { switchTab(t.dataset.tab); }); });
    // Filters
    document.querySelectorAll(".chip[data-filter]").forEach(function (ch) {
      ch.addEventListener("click", function () {
        document.querySelectorAll(".chip[data-filter]").forEach(function (x) { x.classList.remove("active"); });
        ch.classList.add("active"); state.filter = ch.dataset.filter; renderChats();
      });
    });
    $("fav-add-btn").addEventListener("click", openFavPicker);
    $("group-create-btn").addEventListener("click", openGroupSheet);
    // Hamburger drawer (top-left, green) — tap outside or hamburger again closes.
    $("btn-hamburger").addEventListener("click", toggleDrawer);
    $("drawer-close").addEventListener("click", closeDrawer);
    $("drawer-overlay").addEventListener("click", closeDrawer);
    // Header
    $("btn-camera").addEventListener("click", function () { switchTab("calls"); showModal("New call", "<p>Search an exact username or email first, then call from their chat.</p>", "OK"); });
    // Top-right three-dot (home header) opens ONLY the small V2 menu:
    // Link Device + Edit. The green hamburger (top-left) is the one that
    // opens the real panel sidebar drawer. There is NO three-dot in the
    // thread header at all (removed from the HTML).
    var menuTop = $("btn-menu-top");
    if (menuTop) menuTop.addEventListener("click", function (ev) { ev.stopPropagation(); showSheet($("top-menu")); });
    document.querySelectorAll("#top-menu [data-top-act]").forEach(function (b) { b.addEventListener("click", function () { handleTopMenu(b.dataset.topAct); }); });
    $("my-avatar").addEventListener("click", openSettings);
    // Contact search (username OR email)
    $("contact-search-btn").addEventListener("click", searchUser);
    $("contact-search-input").addEventListener("keydown", function (e) { if (e.key === "Enter") searchUser(); });
    // Thread
    $("thread-back").addEventListener("click", function () { publishTyping("none"); clearTypingIndicator(); state.openConv = null; stopThreadPoll(); if (presenceTimer) { clearInterval(presenceTimer); presenceTimer = null; } switchTab("chats"); renderChats(); });
    $("thread-peer").addEventListener("click", openRenameSheet);
    $("thread-avatar").addEventListener("click", openRenameSheet);
    $("btn-send").addEventListener("click", sendText);
    $("composer-input").addEventListener("keydown", function (e) { if (e.key === "Enter") sendText(); });
    $("composer-input").addEventListener("input", function () {
      updateComposerToggle();
      // Typing indicator: publish while there is text, clear when emptied.
      if ($("composer-input").value.trim().length > 0) { publishTyping("typing"); publishTypingIdle(); }
      else publishTyping("none");
    });
    $("btn-emoji").addEventListener("click", function () { showSheet($("emoji-sheet")); });
    $("btn-attach").addEventListener("click", openAttach);
    $("btn-camera-send").addEventListener("click", function () { handleAttach("camera"); });
    $("btn-voice").addEventListener("click", toggleVoice);
    (function () {
      var r = $("perm-retry"), s = $("perm-settings"), c = $("perm-close");
      if (r) r.addEventListener("click", function () { hideSheets(); if (permRetryFn) permRetryFn(); });
      if (s) s.addEventListener("click", function () { try { if (window.A4PanelBridge && window.A4PanelBridge.openAppSettings) window.A4PanelBridge.openAppSettings(); } catch (e) {} });
      if (c) c.addEventListener("click", function () { hideSheets(); });
    })();
    $("voice-rec-stop").addEventListener("click", function () { finishVoice(false); });
    $("voice-rec-cancel").addEventListener("click", function () { finishVoice(true); });
    $("media-send-btn").addEventListener("click", sendPendingMedia);
    document.querySelectorAll("#attach-sheet [data-attach]").forEach(function (b) { b.addEventListener("click", function () { handleAttach(b.dataset.attach); }); });
    document.querySelectorAll("#msg-menu [data-msg-act]").forEach(function (b) { b.addEventListener("click", function () { handleMsgAction(b.dataset.msgAct); }); });
    document.querySelectorAll("#chat-menu [data-chat-act]").forEach(function (b) { b.addEventListener("click", function () { handleChatAction(b.dataset.chatAct); }); });
    // Calls in thread (conversationId, not peer name)
    $("thread-voice-call").addEventListener("click", function () { if (state.openConv) startCall(state.openConv, "audio"); });
    $("thread-video-call").addEventListener("click", function () { if (state.openConv) startCall(state.openConv, "video"); });
    $("call-end").addEventListener("click", function () { endCall(false); });
    $("call-accept").addEventListener("click", function () { if (incomingCall) answerCall(incomingCall); });
    $("call-decline").addEventListener("click", function () {
      // Ringing incoming call (not yet answered): decline it, don't endCall.
      if (incomingCall && !activeCall) {
        var id = incomingCall.id;
        apiPatch("/api/chat-v2/calls/" + encodeURIComponent(id), { status: "declined" });
        incomingCall = null; incomingShownId = null;
        $("call-overlay").classList.add("hidden");
        fetchCalls();
        return;
      }
      endCall(true);
    });
    // Groups / favorites / rename
    $("group-create-confirm").addEventListener("click", createGroup);
    $("rename-save").addEventListener("click", saveRename);
    // Updates / channels
    $("my-status").addEventListener("click", function () {
      showModal("Post status", '<input id="status-text" type="text" placeholder="What\'s on your mind?" /><p class="hint">Disappears after 24 hours. Caption only.</p>', "Post", function () {
        var v = $("status-text").value.trim(); if (!v) return;
        apiPost("/api/chat-v2/status", { caption: v }).then(function () { renderUpdates(); });
      });
    });
    $("channels-view-more").addEventListener("click", function () {
      var showingAll = $("channels-view-more").textContent === "Show less";
      renderChannels(!showingAll);
    });
    $("channel-post-btn").addEventListener("click", postToChannel);
    // Settings
    $("settings-save").addEventListener("click", saveSettings);
    $("gate-login-btn").addEventListener("click", function () { goPanel("/login"); });
    // Network changes: net-off queue flushes automatically on net-on.
    window.addEventListener("online", function () { apiDown = false; setOfflineNote(); flushOutbox(); pollAll(); });
    window.addEventListener("offline", function () { setOfflineNote(); });
    // Disconnect / close: stamp last-seen now (keepalive survives pagehide).
    // Also: hidden for 1s (app backgrounded/closed on mobile) stamps
    // offline too — the user must read offline within ~1s of closing, not
    // after the heartbeat window lapses. Coming back cancels the timer.
    var hiddenOfflineTimer = null;
    window.addEventListener("pagehide", function () { sendOffline(); restoreParentChrome(); });
    window.addEventListener("beforeunload", sendOffline);
    document.addEventListener("visibilitychange", function () {
      if (document.hidden) {
        if (hiddenOfflineTimer) clearTimeout(hiddenOfflineTimer);
        hiddenOfflineTimer = setTimeout(function () { if (document.hidden) sendOffline(); }, 1000);
      } else {
        if (hiddenOfflineTimer) clearTimeout(hiddenOfflineTimer);
        hiddenOfflineTimer = null;
        heartbeat();
        flushOutbox(); pollAll(); pollNotifsFast();
        // Coming back to a thread: re-fetch + re-poll typing at once
        // (the thread poll paused while hidden) instead of waiting ≤2s.
        if (state.openConv) { fetchThread(state.openConv); pollTyping(state.openConv); }
      }
    });
    // Deep link: panel Channels entry opens /chat-v2/index.html?view=channels
    var params = new URLSearchParams(window.location.search || "");
    var view = params.get("view");

    // Auth gate
    if (!getToken()) { showGate(); return; }
    api("/api/auth/me").then(function (j) {
      if (!j || (!j.email && !j.user)) { showGate(); return; }
      var authUser = j.user || j;
      // Identity from the chat-v2 contract; fall back to the panel auth user.
      api("/api/chat-v2/me").then(function (m2) {
        me = m2 || authUser;
        me.username = me.username || (me.email ? me.email.split("@")[0] : "");
        outbox = loadOutbox(); // per-user key; wipes the previous account's outbox
        $("main").classList.remove("hidden");
        buildPanelMenu(); // re-build now that me is known (Channels: main admin only)
        renderMyAvatar();
        $("my-presence").textContent = navigator.onLine ? "online" : "offline";
        $("my-presence").classList.toggle("presence-online", navigator.onLine);
        renderChats(); renderCalls(); renderUpdates();
        loadContacts();
        registerSW();
        watchParentChrome(); // hide the panel bell + wrapper buttons while V2 is open
        heartbeat(); // once on load
        pollAll(); flushOutbox(); fetchCalls(); pollNotifsFast();
        setInterval(pollAll, POLL_MS);
        setInterval(pollNotifsFast, NOTIF_POLL_MS); // 1s notification inbox poll (foreground)
        setInterval(heartbeat, HEARTBEAT_MS);
        // Incoming calls ring within ~2s (not only on the 5s list poll).
        setInterval(pollIncomingCalls, CALL_POLL_MS);
        if (view === "channels") switchTab("updates");
        if (navigator.serviceWorker && navigator.serviceWorker.controller) {
          try { navigator.serviceWorker.controller.postMessage({ type: "get-pending" }); } catch (e) {}
        }
      });
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
