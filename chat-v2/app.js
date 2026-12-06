/* A4CHAND V2 — standalone frontend (rewrite).
 * Uses the panel session (Bearer a4s_token from localStorage). NO separate
 * login. NO open user list: contact only by exact username search.
 * NO email is ever displayed anywhere in Chat V2 — not your own, not a
 * contact's: profile, search results, contacts, chat header and settings
 * show the username only. The phone number is shown only on your OWN
 * profile (Edit Profile), never on anyone else's.
 *
 * BACKEND CONTRACT (api-server /api/chat-v2/* + /api/notifications/*):
 *   GET  /api/chat-v2/me                                  -> {id,username,name,phone,isMainAdmin,theme} (phone: own number only; NO email; theme: server-saved Light/Dark, F7)
 *   GET  /api/chat-v2/search?username=|q=                 -> {user:{id,username,name}|null} (username-only; NO email)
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
 *   Media upload (F6): the file goes to the SENDER's own Google Drive —
 *   apiUpload() -> POST /api/drive/upload-small (<=5MB) or a resumable
 *   session + chunks (POST /api/drive/upload-session, PUT direct to Google,
 *   POST /api/drive/relay-chunk on stall) -> POST /api/chat-v2/drive-verify
 *   {driveFileId,driveAccountId,folderId,name,mimeType,size} -> 201 {url}
 *   where url is a signed /api/drive/by-output?chatv2=<id> URL (folder
 *   "A4CHAND V2 Chat V2"). POST /api/chat-v2/upload (multipart, Railway disk)
 *   is LEGACY only — old cached clients + old disk media
 *   (GET /api/chat-v2/media/:file keeps serving it, ?audio=1 serves legacy
 *   .webm voice as audio/webm). No Drive connected -> 400
 *   drive_not_connected, Hinglish ("Drive Connect page se..."), never 502.
 *   GET  /api/chat-v2/settings -> {theme}; PATCH /api/chat-v2/settings {theme:"light"|"dark"} (F7: theme persists server-side)
 *   POST /api/chat-v2/profile {name?,username?,dpUrl?,phone?} -> saved panel user (name IS username; dpUrl -> avatar_url; phone -> own Phone row)
 *   POST /api/chat-v2/presence/offline -> {ok,isOnline:false,lastSeen} (pagehide, keepalive)
 *   GET  /api/chat-v2/channels; GET /api/chat-v2/channels/:id/messages; POST /api/chat-v2/channels/:id/messages {body,...} (main admin only)
 *   GET  /api/chat-v2/presence/:userId -> {userId,lastSeen,isOnline}
 *   POST /api/chat-v2/presence/heartbeat -> {ok,isOnline:true,lastSeen}
 *   POST /api/chat-v2/push/subscribe {fcmToken,platform?}
 *   GET  /api/chat-v2/contacts -> [{peerId,username,name,customName}] (NO email)
 *   POST /api/chat-v2/contacts/:peerId {name}            (rename; empty clears)
 *   POST /api/chat-v2/block {userId}; POST /api/chat-v2/unblock {userId}; GET /api/chat-v2/blocked
 *   POST /api/chat-v2/conversations/:id/members {usernames:[...]} -> shaped
 *   conversation (creator or admin only; 403 otherwise)
 *   GET  /api/notifications; GET /api/notifications/pending
 *   (notification rows carry actorAvatar: the sender's DP URL, null when none)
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
  var MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  function fmt12(d, withSecs) {
    var h = d.getHours(), ap = h >= 12 ? "PM" : "AM";
    var h12 = h % 12; if (h12 === 0) h12 = 12;
    var out = h12 + ":" + pad(d.getMinutes()) + (withSecs ? ":" + pad(d.getSeconds()) : "") + " " + ap;
    return out;
  }
  function fmtTime(v) { if (!v) return ""; var d = new Date(v); if (isNaN(d)) return String(v); return fmt12(d, false); }
  function fmtDateTime(v) { if (!v) return ""; var d = new Date(v); if (isNaN(d)) return String(v); return MONTHS[d.getMonth()] + " " + d.getDate() + ", " + fmt12(d, false); }
  function fmtLastSeen(v) {
    if (!v) return "last seen unknown";
    var d = new Date(v); if (isNaN(d)) return "last seen " + String(v);
    var now = new Date();
    var sameDay = d.toDateString() === now.toDateString();
    var y = new Date(now); y.setDate(now.getDate() - 1);
    if (sameDay) return "last seen today at " + fmt12(d, false);
    if (d.toDateString() === y.toDateString()) return "last seen yesterday at " + fmt12(d, false);
    return "last seen " + MONTHS[d.getMonth()] + " " + d.getDate() + ", " + d.getFullYear() + " at " + fmt12(d, false);
  }
  function fmtLastSeenFull(v) {
    if (!v) return "last seen unknown";
    var d = new Date(v); if (isNaN(d)) return "last seen " + String(v);
    var now = new Date();
    var sameDay = d.toDateString() === now.toDateString();
    var y = new Date(now); y.setDate(now.getDate() - 1);
    var t = fmt12(d, true);
    if (sameDay) return "Last seen today at " + t;
    if (d.toDateString() === y.toDateString()) return "Last seen yesterday at " + t;
    return "Last seen " + MONTHS[d.getMonth()] + " " + d.getDate() + ", " + d.getFullYear() + " at " + t;
  }
  function fmtSize(bytes) {
    if (bytes == null || isNaN(bytes) || bytes < 0) return "";
    if (bytes >= 1048576) return fmtMB(bytes);
    return Math.max(1, Math.round(bytes / 1024)) + " kB";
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
  var me = null; // {id,username,name,phone,isMainAdmin} — NO email anywhere in Chat V2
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
  // ---- Chat V2 Drive upload (F6): START ----
  // Chat V2 media goes to the SENDER's own Google Drive, NEVER Railway disk
  // (a redeploy wipes the disk and DPs/media vanished). Same pattern as
  // Editors/Slots: <=5MB = one POST to the panel (fast path — the panel
  // forwards it to Google in a single call); bigger = a resumable session +
  // sequential chunks PUT direct to Google, with a panel relay when the
  // phone->Google path stalls. The browser then hands the ref to
  // POST /api/chat-v2/drive-verify, which verifies the file really exists
  // on that Drive and returns the signed by-output URL the message/DP
  // stores. No Drive connected -> the server answers 400
  // drive_not_connected with a clear Hinglish message (Drive Connect page),
  // never a 502, never a silent fail. apiUpload keeps its old shape
  // ({url,filename,mimeType,size} or null) so every call site works
  // unchanged; onProgress still gets (loadedBytes, totalBytes) and the
  // third arg (onXhr) still gets a handle with .abort() for Cancel.
  // Files never ride inside the JSON message body (100kb JSON cap + voice
  // messages with no mediaUrl at all used to 400). Returns null on failure.
  // XHR (not fetch) for the byte-moving calls so the caller gets REAL
  // upload progress: onProgress receives (loadedBytes, totalBytes) and the
  // UI shows "X.X MB / Y.Y MB · Z%". The last server error (e.g. "File too
  // large" over the 15 MB limit, or the no-Drive message) is kept on
  // apiUploadLastError so the sender sees WHY it failed.
  var apiUploadLastError = null;
  var DRIVE_CHAT_FOLDER = "chatv2";
  var DRIVE_SMALL_MAX = 5 * 1024 * 1024;
  var DRIVE_CHUNK_SIZE = 4 * 1024 * 1024;
  var DRIVE_MAX_TRIES = 6;
  var DRIVE_BACKOFF_MS = [1000, 2000, 4000, 8000, 16000, 32000];
  function driveErr(code, message) { var e = new Error(message || code); e.code = code; return e; }
  function driveSleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  // Small-file fast path (<=5MB): ONE POST to the panel (FormData), the
  // panel forwards it to Google in a single multipart call. Same fast path
  // Editors/Slots use — a 0.1MB image uploads in ~1s, never minutes.
  function driveUploadSmallFile(file, onProgress, cancel) {
    return new Promise(function (resolve, reject) {
      var fd = new FormData();
      fd.append("folder", DRIVE_CHAT_FOLDER);
      fd.append("file", file);
      var xhr = new XMLHttpRequest();
      if (cancel) cancel.xhr = xhr;
      xhr.open("POST", "/api/drive/upload-small", true);
      xhr.setRequestHeader("Authorization", "Bearer " + getToken());
      xhr.withCredentials = true;
      xhr.timeout = 60000;
      if (xhr.upload && typeof onProgress === "function") {
        xhr.upload.onprogress = function (ev) { if (ev.lengthComputable && ev.total > 0) onProgress(ev.loaded, ev.total); };
      }
      xhr.onload = function () {
        var j = null; try { j = JSON.parse(xhr.responseText || "null"); } catch (e) {}
        if (xhr.status === 401) { showGate(); reject(driveErr("auth", "Session khatam — dobara login karo")); return; }
        if (xhr.status === 413) { reject(driveErr("too-large", "File 5MB se badi hai")); return; }
        if (xhr.status >= 200 && xhr.status < 300 && j && j.driveFileId) { resolve(j); return; }
        reject(driveErr((j && j.code) || "upload", (j && j.error) || ("Upload failed (" + xhr.status + ")")));
      };
      xhr.onerror = function () { reject(driveErr("net", "Network error while uploading")); };
      xhr.ontimeout = function () { reject(driveErr("timeout", "Upload timeout — connection slow hai")); };
      xhr.onabort = function () { reject(driveErr("cancelled", "Upload cancelled")); };
      try { xhr.send(fd); } catch (e) { reject(driveErr("net", "Network error while uploading")); }
    });
  }
  // Resumable session: the server creates it on the uploader's Drive
  // (folder "A4CHAND V2 Chat V2") and returns the session URL + account.
  function driveCreateSession(file) {
    return apiRaw("/api/drive/upload-session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folder: DRIVE_CHAT_FOLDER, name: file.name || "file", mimeType: file.type || "application/octet-stream", size: file.size })
    }).then(function (r) {
      if (r.status === 0) throw driveErr("net", "Network error while uploading");
      if (r.status === 401) { showGate(); throw driveErr("auth", "Session khatam — dobara login karo"); }
      if (r.status >= 200 && r.status < 300 && r.data && r.data.sessionUrl) return r.data;
      throw driveErr((r.data && r.data.code) || "session", (r.data && r.data.error) || ("Drive upload session nahi ban saki (" + r.status + ")"));
    });
  }
  // One chunk PUT, direct to Google (the session URL is an opaque
  // capability — no auth header). XHR so a stall can be timed out and the
  // chunk retried / relayed instead of hanging forever.
  function drivePutChunk(sessionUrl, file, start, end, onProgress, cancel) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      if (cancel) cancel.xhr = xhr;
      xhr.open("PUT", sessionUrl, true);
      xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
      xhr.setRequestHeader("Content-Range", "bytes " + start + "-" + (end - 1) + "/" + file.size);
      xhr.timeout = 60000;
      if (xhr.upload && typeof onProgress === "function") {
        xhr.upload.onprogress = function (ev) { if (ev.lengthComputable) onProgress(start + ev.loaded, file.size); };
      }
      xhr.onload = function () {
        var range = ""; try { range = xhr.getResponseHeader("Range") || ""; } catch (e) {}
        var text = ""; try { text = xhr.responseText || ""; } catch (e) {}
        resolve({ status: xhr.status, range: range, text: text });
      };
      xhr.onerror = function () { reject(driveErr("net", "Network error while uploading")); };
      xhr.ontimeout = function () { reject(driveErr("timeout", "Chunk timeout — connection stall ho gaya")); };
      xhr.onabort = function () { reject(driveErr("cancelled", "Upload cancelled")); };
      try { xhr.send(file.slice(start, end)); } catch (e) { reject(driveErr("net", "Network error while uploading")); }
    });
  }
  // Status query: PUT with an empty body + "bytes */total" asks Google how
  // much it already has (308 + Range header) or whether the upload is done
  // (200 + file resource).
  function driveAskStatus(sessionUrl, total) {
    return fetch(sessionUrl, { method: "PUT", headers: { "Content-Type": "application/octet-stream", "Content-Range": "bytes */" + total }, body: "" }).then(function (res) {
      return res.text().then(function (text) {
        var file = null; try { file = text ? JSON.parse(text) : null; } catch (e) {}
        if (res.status === 200) return { done: true, have: total, file: file };
        if (res.status === 308) {
          var m = /bytes=0-(\d+)/.exec(res.headers.get("Range") || res.headers.get("range") || "");
          return { done: false, have: m ? Number(m[1]) + 1 : 0, file: null };
        }
        if (res.status === 404 || res.status === 410) throw driveErr("session-gone", "Drive session khatam ho gayi");
        throw driveErr("status", "Drive status check fail (" + res.status + ")");
      });
    }).catch(function (err) { if (err && err.code) throw err; throw driveErr("net", "Network error while uploading"); });
  }
  // Relay: the chunk goes panel -> Google instead of phone -> Google (the
  // panel's connection to Google is stable when the phone's is not).
  function driveRelayChunk(sessionUrl, file, start, end) {
    var q = "/api/drive/relay-chunk?session=" + encodeURIComponent(sessionUrl) +
      "&start=" + start + "&end=" + end + "&total=" + file.size + "&mime=" + encodeURIComponent(file.type || "application/octet-stream");
    return fetch(q, { method: "POST", headers: { Authorization: "Bearer " + getToken() }, body: file.slice(start, end) }).then(function (res) {
      return res.text().then(function (text) {
        var j = null; try { j = JSON.parse(text || "null"); } catch (e) {}
        if (!res.ok) throw driveErr("relay", (j && j.error) || ("Relay fail (" + res.status + ")"));
        return { status: (j && j.status) || 0, range: (j && j.range) || "", text: (j && j.body) || "" };
      });
    }).catch(function (err) { if (err && err.code) throw err; throw driveErr("net", "Network error while uploading"); });
  }
  // Resumable upload: sequential chunks, confirmed-bytes progress only
  // (never goes backwards). A stalled chunk times out -> relay via the
  // panel (sticky: the rest of the chunks stay on relay). A failed chunk
  // halves the chunk size (4MB -> 2MB -> 1MB -> 512KB -> 256KB floor) so a
  // flaky connection still gets through. 6 tries per chunk, then the real
  // error surfaces. A status query between retries tells us whether Google
  // already moved on (a timeout does not always mean "not received").
  function driveUploadResumable(file, report, cancel) {
    var chunkSize = DRIVE_CHUNK_SIZE;
    var relaySticky = false;
    var noAdvanceStreak = 0;
    var sessionUrl = null, sessionMeta = null, done = 0, recreates = 0;
    var isCancelled = function () { return !!(cancel && cancel.aborted); };
    var createFresh = function () {
      return driveCreateSession(file).then(function (s) { sessionUrl = s.sessionUrl; sessionMeta = s; });
    };
    var finish = function (put) {
      var f = null; try { f = put.text ? JSON.parse(put.text) : null; } catch (e) {}
      if (!f || !f.id) throw driveErr("incomplete", "Drive upload complete nahi hua — dobara try karo");
      report(file.size);
      return { driveFileId: f.id, driveAccountId: (sessionMeta && sessionMeta.driveAccountId) || null, driveAccountEmail: (sessionMeta && sessionMeta.driveAccountEmail) || "", folderId: (sessionMeta && sessionMeta.folderId) || "", name: file.name || "file", size: file.size, mimeType: file.type || "application/octet-stream" };
    };
    var sendChunk = function (attempt) {
      if (isCancelled()) return Promise.reject(driveErr("cancelled", "Upload cancelled"));
      var end = Math.min(done + chunkSize, file.size);
      var doPut;
      if (relaySticky) {
        doPut = driveRelayChunk(sessionUrl, file, done, end).catch(function () {
          relaySticky = false;
          return drivePutChunk(sessionUrl, file, done, end, function (l) { report(l); }, cancel);
        });
      } else {
        doPut = drivePutChunk(sessionUrl, file, done, end, function (l) { report(l); }, cancel).catch(function (err) {
          if (err && err.code === "timeout") {
            return driveRelayChunk(sessionUrl, file, done, end).then(function (rp) { relaySticky = true; return rp; }).catch(function () { throw err; });
          }
          throw err;
        });
      }
      return doPut.then(function (put) {
        if (put.status === 429 || put.status >= 500) throw driveErr("retryable", "Google " + put.status);
        return put;
      }).catch(function (err) {
        if (isCancelled() || (err && err.code === "cancelled")) throw err;
        if (attempt + 1 >= DRIVE_MAX_TRIES) throw err;
        // Google aage badha ya nahi? Status query bata deta hai.
        return driveAskStatus(sessionUrl, file.size).then(function (st) {
          if (st.done) return finish({ status: 200, text: JSON.stringify(st.file) });
          if (st.have > done) { done = st.have; chunkSize = DRIVE_CHUNK_SIZE; report(done); return { advanced: true }; }
          return null;
        }).catch(function (se) {
          if (se && se.code === "session-gone") return { gone: true };
          return null; // status query fail: chunk ko dobara bhejo (chhota chunk)
        }).then(function (r) {
          if (r && r.driveFileId) return r; // finished via status query
          if (r && r.advanced) return r; // Google moved on — next chunk
          if (r && r.gone) return r; // session gone — recreate it
          chunkSize = Math.max(262144, Math.floor(chunkSize / 2));
          return driveSleep(DRIVE_BACKOFF_MS[attempt] || 32000).then(function () { return sendChunk(attempt + 1); });
        });
      });
    };
    var step = function () {
      if (isCancelled()) return Promise.reject(driveErr("cancelled", "Upload cancelled"));
      if (done >= file.size) return Promise.reject(driveErr("incomplete", "Drive upload adhoora reh gaya — dobara try karo"));
      return sendChunk(0).then(function (r) {
        if (r && r.driveFileId) return r; // finished via status query
        if (r && r.advanced) { noAdvanceStreak = 0; return step(); }
        if (r && r.gone) {
          if (++recreates > 2) throw driveErr("session", "Drive session baar baar khatam ho rahi hai — dobara try karo");
          sessionUrl = null; done = 0; chunkSize = DRIVE_CHUNK_SIZE; relaySticky = false; noAdvanceStreak = 0; report(0);
          return createFresh().then(step);
        }
        var put = r;
        if (put.status === 200 || put.status === 201) return finish(put);
        if (put.status === 308) {
          var m = /bytes=0-(\d+)/.exec(put.range || "");
          var have = m ? Number(m[1]) + 1 : done;
          if (have > done) { done = have; chunkSize = DRIVE_CHUNK_SIZE; noAdvanceStreak = 0; report(done); return step(); }
          if (++noAdvanceStreak >= 4) throw driveErr("stalled", "Drive upload aage nahi badh rahi — dobara try karo");
          chunkSize = Math.max(262144, Math.floor(chunkSize / 2));
          return step();
        }
        throw driveErr("upload", "Google ne chunk reject kar diya (" + put.status + ")");
      });
    };
    return createFresh().then(step);
  }
  // Full Drive upload: <=5MB fast path, else the resumable path. A
  // timeout/network failure on the fast path falls through to resumable
  // instead of failing the upload; a real server error (no Drive
  // connected, bad file type) surfaces as-is.
  function driveUploadFile(file, onProgress, cancel) {
    var report = function (loaded) { if (typeof onProgress === "function") onProgress(loaded, file.size); };
    if (!file.size) return Promise.reject(driveErr("empty", "Khaali file upload nahi ho sakti"));
    var small = null;
    if (file.size <= DRIVE_SMALL_MAX) {
      small = driveUploadSmallFile(file, onProgress, cancel).catch(function (smErr) {
        if (smErr && (smErr.code === "too-large" || smErr.code === "timeout" || smErr.code === "net")) return null; // resumable path
        throw smErr;
      });
    } else {
      small = Promise.resolve(null);
    }
    return small.then(function (sm) {
      if (sm) return { driveFileId: sm.driveFileId, driveAccountId: sm.driveAccountId, driveAccountEmail: sm.driveAccountEmail || "", folderId: sm.folderId || "", name: file.name || "file", size: file.size, mimeType: file.type || "application/octet-stream" };
      return driveUploadResumable(file, report, cancel);
    });
  }
  function apiUpload(file, onProgress, onXhr) {
    var token = getToken();
    if (!token) return Promise.resolve(null);
    if (!file || !file.size) { apiUploadLastError = "Khaali file upload nahi ho sakti"; return Promise.resolve(null); }
    if (file.size > CHATV2_MAX_UPLOAD) { apiUploadLastError = "File too large — the limit is 15 MB."; return Promise.resolve(null); }
    // Cancel handle: the old code passed the raw XHR; callers only ever
    // call .abort() on it, so a handle with .abort() keeps the contract.
    // It aborts the in-flight XHR (small path / chunk PUT) and flags the
    // chunk loop to stop between chunks.
    var cancel = { aborted: false, xhr: null, abort: function () { this.aborted = true; if (this.xhr) { try { this.xhr.abort(); } catch (e) {} } } };
    if (typeof onXhr === "function") { try { onXhr(cancel); } catch (e) {} }
    return driveUploadFile(file, onProgress, cancel).then(function (up) {
      // The file is on the uploader's Drive now — verify + record it so the
      // server can mint the signed URL the message/DP stores.
      return apiRaw("/api/chat-v2/drive-verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ driveFileId: up.driveFileId, driveAccountId: up.driveAccountId, folderId: up.folderId, name: up.name, mimeType: up.mimeType, size: up.size })
      }).then(function (r) {
        if (r.status === 401) { showGate(); apiUploadLastError = "Session khatam — dobara login karo"; return null; }
        if (r.status >= 200 && r.status < 300 && r.data && r.data.url) {
          apiUploadLastError = null;
          return { url: r.data.url, filename: r.data.name || file.name, mimeType: r.data.mimeType || file.type, size: r.data.size || file.size };
        }
        apiUploadLastError = (r.data && r.data.error) || ("Upload failed (" + r.status + ")");
        return null;
      });
    }).catch(function (err) {
      if (err && err.code === "cancelled") { apiUploadLastError = "Upload cancelled"; return null; }
      apiUploadLastError = (err && err.message) || "Upload failed";
      return null;
    });
  }
  // ---- Chat V2 Drive upload (F6): END ----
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
  // Reply target (set by swipe / long-press Reply), view-once flag for the
  // next send (set by the send long-press menu), and the last known tick
  // status per conversation (the list endpoint carries no status).
  var replyToMsg = null, viewOnceSend = false;
  var lastStatusByConv = {};
  var replyCache = {};
  var voTextCache = {}, voRevealed = {};
  function lsKey(kind) { return "a4cv2:" + (me && me.id ? me.id : "anon") + ":" + kind; }
  function lsGet(kind) { try { return JSON.parse(localStorage.getItem(lsKey(kind)) || "{}"); } catch (e) { return {}; } }
  function lsSet(kind, v) { try { localStorage.setItem(lsKey(kind), JSON.stringify(v)); } catch (e) {} }
  // ---------- Appearance (F7): the theme must SURVIVE reopening ----------
  // The theme used to live ONLY in the per-user localStorage key — but
  // boot() applies it BEFORE the user is known (me === null), so it always
  // read the empty "anon" key and Light reverted to Dark on every reopen.
  // Now the choice is saved in THREE places and resolved in this order:
  //   1. the server-side per-user setting (GET /me carries `theme`),
  //   2. the per-user local key a4cv2:<id>:appearance,
  //   3. the device-level key a4cv2:appearance (readable before login, so
  //      boot + the pre-paint script in index.html can apply it at once).
  // Default (no choice ever made) stays dark, exactly as before.
  var DEVICE_APPEARANCE_KEY = "a4cv2:appearance";
  function appearanceGet() {
    var a = {};
    try { a = JSON.parse(localStorage.getItem(DEVICE_APPEARANCE_KEY) || "{}") || {}; } catch (e) { a = {}; }
    if (me && me.id) { try { var u = JSON.parse(localStorage.getItem(lsKey("appearance")) || "{}") || {}; if (u && u.theme) a = u; } catch (e) {} }
    if (!a.theme) {
      // Last resort (old installs): any per-user key that saved Light.
      try {
        for (var i = 0; i < localStorage.length; i++) { var k = localStorage.key(i); if (k && /:appearance$/.test(k)) { try { var o = JSON.parse(localStorage.getItem(k) || "{}") || {}; if (o && o.theme === "light") { a = o; break; } } catch (e) {} } }
      } catch (e) {}
    }
    return a || {};
  }
  function appearanceSet(a) {
    try { localStorage.setItem(DEVICE_APPEARANCE_KEY, JSON.stringify(a || {})); } catch (e) {}
    if (me && me.id) lsSet("appearance", a);
  }
  // Reactions + starred messages: NO server endpoint exists for either, so
  // they are stored per user on this device and shown on this device only.
  function reactGet(convId, msgId) { var r = lsGet("reactions"); return (r[String(convId)] || {})[String(msgId)] || null; }
  function reactSet(convId, msgId, emoji) { var r = lsGet("reactions"); r[String(convId)] = r[String(convId)] || {}; if (emoji) r[String(convId)][String(msgId)] = emoji; else delete r[String(convId)][String(msgId)]; lsSet("reactions", r); }
  function isStarred(convId, msgId) { var st = lsGet("starred"); return !!((st[String(convId)] || []).indexOf(String(msgId)) >= 0); }
  function toggleStarred(convId, msgId) { var st = lsGet("starred"); var arr = st[String(convId)] || []; var i = arr.indexOf(String(msgId)); if (i >= 0) arr.splice(i, 1); else arr.push(String(msgId)); st[String(convId)] = arr; lsSet("starred", st); return i < 0; }
  function starredIds(convId) { return lsGet("starred")[String(convId)] || []; }
  function viewedOnceText(id) { try { return !!lsGet("votext")[String(id)]; } catch (e) { return false; } }
  function markViewedOnceText(id) { var v = lsGet("votext"); v[String(id)] = true; lsSet("votext", v); }
  var seenNotifIds = {};
  var lastConvSig = "";
  var presenceTimer = null;

  // ---------- WhatsApp-style outline SVG icons (no emoji icons anywhere) ----------
  // Original A4CHAND branding stays; only the ICON STYLE is WhatsApp-like:
  // clean 24px outline strokes in currentColor. Reaction emojis are NOT
  // icons and are untouched; message text is never touched by iconizeUI.
  var IC = {
    menu: '<line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/>',
    dots: '<circle cx="12" cy="5" r="1.7" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="12" cy="19" r="1.7" fill="currentColor" stroke="none"/>',
    back: '<polyline points="15 18 9 12 15 6"/>',
    close: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
    plus: '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
    search: '<circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>',
    chat: '<path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/>',
    users: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    user: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
    userPlus: '<path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8.5" cy="7" r="4"/><line x1="20" y1="8" x2="20" y2="14"/><line x1="23" y1="11" x2="17" y2="11"/>',
    phone: '<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/>',
    video: '<polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/>',
    camera: '<path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/>',
    mic: '<path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/>',
    send: '<line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>',
    smile: '<circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/>',
    paperclip: '<path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
    reply: '<polyline points="9 14 4 9 9 4"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/>',
    forward: '<polyline points="15 14 20 9 15 4"/><path d="M4 20v-7a4 4 0 0 1 4-4h12"/>',
    star: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
    info: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>',
    trash: '<polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
    edit: '<path d="M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
    lock: '<rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
    bell: '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
    eye: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>',
    clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
    calendar: '<rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>',
    keyboard: '<rect x="2" y="6" width="20" height="12" rx="2"/><line x1="6" y1="10" x2="6.01" y2="10"/><line x1="10" y1="10" x2="10.01" y2="10"/><line x1="14" y1="10" x2="14.01" y2="10"/><line x1="18" y1="10" x2="18.01" y2="10"/><line x1="7" y1="14" x2="17" y2="14"/>',
    pin: '<path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/>',
    doc: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/>',
    image: '<rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>',
    music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
    zap: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>',
    sparkles: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 4.6L18.5 9l-4.6 1.9L12 15.5l-1.9-4.6L5.5 9l4.6-1.4z"/><path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9z"/></svg>',
    refreshCw: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>',
    rotateCw: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>',
    crop: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6.13 1L6 16a2 2 0 0 0 2 2h15"/><path d="M1 6.13L16 6a2 2 0 0 1 2 2v15"/></svg>',
    upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>',
    play: '<polygon points="7 4 20 12 7 20 7 4" fill="currentColor" stroke="none"/>',
    pause: '<rect x="6" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none"/><rect x="14" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none"/>',
    key: '<path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"/>',
    gem: '<path d="M6 3h12l4 6-10 12L2 9z"/><path d="M2 9h20"/><path d="M12 21L8 9l4-6 4 6-4 12"/>',
    globe: '<circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>',
    help: '<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
    clipboard: '<path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><rect x="8" y="2" width="8" height="4" rx="1" ry="1"/>',
    megaphone: '<path d="M3 11l14-5v12L3 13v-2z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/>',
    robot: '<rect x="4" y="8" width="16" height="12" rx="2"/><line x1="12" y1="8" x2="12" y2="4"/><circle cx="12" cy="4" r="1.4"/><circle cx="9" cy="13" r="1" fill="currentColor" stroke="none"/><circle cx="15" cy="13" r="1" fill="currentColor" stroke="none"/><line x1="9" y1="17" x2="15" y2="17"/>',
    save: '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/>',
    flag: '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/>',
    exit: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>',
    heart: '<path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>',
    heartBreak: '<path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/><polyline points="12 7 10 11 13 13 11 17"/>',
    status: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3.5" fill="currentColor" stroke="none"/>',
    check: '<polyline points="20 6 9 17 4 12"/>',
    checkDouble: '<polyline points="2 13 6 17 11 12"/><polyline points="9 13 13 17 22 8"/>',
    block: '<circle cx="12" cy="12" r="10"/><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/>',
    monitor: '<rect x="2" y="3" width="20" height="14" rx="2" ry="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/>',
    chevDown: '<polyline points="6 9 12 15 18 9"/>',
    warn: '<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
    access: '<circle cx="12" cy="5" r="2"/><path d="M4 9h16"/><path d="M12 9v6"/><path d="M12 15l-3 6"/><path d="M12 15l3 6"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
    palette: '<circle cx="12" cy="12" r="10"/><circle cx="8.5" cy="10" r="1.3" fill="currentColor" stroke="none"/><circle cx="12" cy="7.5" r="1.3" fill="currentColor" stroke="none"/><circle cx="15.5" cy="10" r="1.3" fill="currentColor" stroke="none"/><path d="M12 22a3.5 3.5 0 0 0 3.5-3.5c0-1.8-1.5-2.6-1.5-4.5"/>'
  };
  function svgIcon(name) { var inner = IC[name]; if (!inner) return ""; return '<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + inner + "</svg>"; }
  // Emoji (as written in the old markup) -> outline icon. Keys are stored
  // WITHOUT variation selectors; matching tolerates an optional U+FE0F.
  var EMOJI_ICON = {
    "📞": "phone", "🎥": "video", "📷": "camera", "🔍": "search", "✏": "edit",
    "🔗": "link", "📋": "clipboard", "🗑": "trash", "⭐": "star", "★": "star",
    "ⓘ": "info", "↩": "reply", "➡": "forward", "⋮": "dots", "‹": "back",
    "✕": "close", "＋": "plus", "☰": "menu", "📅": "calendar", "⌨": "keyboard",
    "📍": "pin", "👤": "user", "📄": "doc", "🎵": "music", "🖼": "image",
    "🔔": "bell", "🔒": "lock", "🔐": "lock", "🛡": "shield", "💎": "gem",
    "🔑": "key", "🎨": "palette", "📣": "megaphone", "🤖": "robot", "💾": "save",
    "🌐": "globe", "❓": "help", "💔": "heartBreak", "🚪": "exit", "🚩": "flag",
    "⬆": "upload", "🗂": "doc", "⏱": "clock", "👤➕": "userPlus", "🕐": "clock",
    "👁": "eye", "⭕": "status", "💬": "chat", "👥": "users", "😀": "smile",
    "📎": "paperclip", "🎙": "mic", "➤": "send", "📌": "pin", "🚫": "block",
    "🖥": "monitor", "✓✓": "checkDouble", "✓": "check", "⚠": "warn",
    "♿": "access", "▶": "play", "⬇": "download", "⌄": "chevDown", "🔓": "lock", "⚙": "gear", "➕": "plus", "🤍": "heart"
  };
  var ICONIZE_ROOTS = ["#topbar", "#tabs", ".composer", "#sel-bar", ".thread-head", ".profile-head", ".profile-actions", "#settings-list", ".call-shortcuts", ".sheet", "#view-own-profile .profile-section", ".call-overlay", "#media-viewer .mv-top", ".link-viewer-bar", "#profile-tabs", "#view-profile .profile-section", ".voice-rec-bar", "#status-viewer .mv-top",     "#view-updates", "#panel-drawer", "#view-own-profile .profile-hero"];
  // Subtrees iconizeUI must NEVER touch: message text, user names, previews,
  // reactions, the emoji picker, and hint text that may quote a message.
  var ICONIZE_SKIP = ".react-row, .emoji-grid, .sheet-list, .hint, #modal-body, #perm-body, #status-viewer-name, #status-viewer-time, #media-viewer-name, #media-viewer-time, .lv-url, #schedule-text-preview, #group-note, #status-note, #settings-note, #bc-note, #rename-title, #chat-menu-title, #thread-name, #thread-presence, #profile-name-sm, #call-name, #profile-name, #profile-sub, #profile-lastseen, #own-name, #own-about, #reply-preview, #chat-menu-title, #cam-video, #cam-edit-video, #cam-edit-canvas";
  function iconizeTextNode(tn) {
    var txt = tn.nodeValue; if (!txt) return;
    // Longest keys first so multi-emoji keys (👤➕, ✓✓) win over their first char.
    var keys = Object.keys(EMOJI_ICON).sort(function (a, b) { return b.length - a.length; }), found = null, foundIdx = -1, foundLen = 0;
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      var re = new RegExp(k + "\\uFE0F?");
      var m = re.exec(txt);
      if (m) { found = keys[i]; foundIdx = m.index; foundLen = m[0].length; break; }
    }
    if (!found) return;
    var frag = document.createDocumentFragment();
    var before = txt.slice(0, foundIdx), after = txt.slice(foundIdx + foundLen);
    if (before) frag.appendChild(document.createTextNode(before));
    var span = document.createElement("span"); span.className = "ic-wrap"; span.innerHTML = svgIcon(EMOJI_ICON[found]);
    frag.appendChild(span);
    if (after) frag.appendChild(document.createTextNode(after));
    // Collect the text nodes BEFORE replaceChild: the fragment is emptied by it.
    var kids = []; for (var j = 0; j < frag.childNodes.length; j++) kids.push(frag.childNodes[j]);
    tn.parentNode.replaceChild(frag, tn);
    if (after) kids.forEach(function (k) { if (k.nodeType === 3) iconizeTextNode(k); });
  }
  function iconizeUI(onlySelectors) {
    var sels = onlySelectors || ICONIZE_ROOTS;
    var roots = [];
    sels.forEach(function (sel) { document.querySelectorAll(sel).forEach(function (el) { roots.push(el); }); });
    if (!onlySelectors) {
      document.querySelectorAll("#thread-body .voice-play, #thread-body .play-badge, #thread-body .msg-dl-btn, #thread-body .msg-media-ph").forEach(function (el) { roots.push(el); });
      document.querySelectorAll("#call-list .call-back-btn, #chat-list .fav").forEach(function (el) { roots.push(el); });
    }
    roots.forEach(function (root) {
      var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: function (n) {
        var p = n.parentElement;
        if (p && p.closest && p.closest(ICONIZE_SKIP)) return NodeFilter.FILTER_REJECT;
        if (p && p.closest && p.closest(".ic-wrap")) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      } });
      var list = []; while (walker.nextNode()) list.push(walker.currentNode);
      list.forEach(iconizeTextNode);
    });
    // FAB: exactly ONE icon (WhatsApp new-chat bubble) — never bubble+plus overlap.
    var fab = $("fab-new-chat"); if (fab) fab.innerHTML = svgIcon("chat");
    // Add-status "+" avatar: one clean plus icon.
    var ms = document.querySelector("#my-status .avatar");
    if (ms && ms.textContent.trim() === "＋") ms.innerHTML = svgIcon("plus");
    // Reply-preview cancel X (inside #reply-preview, which iconize skips to protect quoted text).
    var rpc = $("reply-preview-cancel"); if (rpc && rpc.textContent.trim() === "✕") rpc.innerHTML = svgIcon("close");
  }

  // ---------- Sounds (WhatsApp-style, WebAudio tones — never breaks the app) ----------
  // No audio files: tones are tiny oscillator blips, built on first use.
  // Every call is try/catch-guarded; if audio is unavailable the app just
  // stays silent. Autoplay policy: the AudioContext is created/resumed
  // inside user-gesture paths (send/tap) and on incoming events.
  var audioCtx = null;
  function soundCtx() { try { if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)(); if (audioCtx && audioCtx.state === "suspended") audioCtx.resume(); return audioCtx; } catch (e) { return null; } }
  function soundPrefs() { var p = lsGet("notifSounds"); var t = lsGet("tones"); return { enabled: p.enabled !== false, vibrate: p.vibrate !== false, toneMsg: (p.toneMsg || t.msg || "Default"), toneGroup: (p.toneGroup || t.group || "Default"), toneCall: (p.toneCall || t.call || "Default") }; }
  function tonePattern(kind) {
    var p = soundPrefs();
    var t = kind === "group" ? p.toneGroup : kind === "call" ? p.toneCall : p.toneMsg;
    if (t === "Silent") return null;
    if (t === "Beep") return { notes: [[880, 0.09]], gap: 0 };
    if (t === "Chime") return { notes: [[1046, 0.12], [1318, 0.16]], gap: 0.09 };
    return { notes: [[880, 0.1], [1174, 0.14]], gap: 0.08 };
  }
  function playTone(kind) {
    try {
      var p = soundPrefs(); if (!p.enabled) return;
      var pat = kind === "send" ? { notes: [[660, 0.06]], gap: 0 } : kind === "ring" ? { notes: [[880, 0.18], [659, 0.18]], gap: 0.35 } : tonePattern(kind);
      if (!pat) return;
      var ctx = soundCtx(); if (!ctx) return;
      var t0 = ctx.currentTime + 0.01;
      pat.notes.forEach(function (n, i) {
        var o = ctx.createOscillator(), g = ctx.createGain();
        o.type = "sine"; o.frequency.value = n[0];
        var start = t0 + i * (n[1] + pat.gap);
        g.gain.setValueAtTime(0.0001, start);
        g.gain.exponentialRampToValueAtTime(0.12, start + 0.015);
        g.gain.exponentialRampToValueAtTime(0.0001, start + n[1]);
        o.connect(g); g.connect(ctx.destination);
        o.start(start); o.stop(start + n[1] + 0.05);
      });
    } catch (e) {}
  }
  function buzz(ms) { try { var p = soundPrefs(); if (p.enabled && p.vibrate && navigator.vibrate) navigator.vibrate(ms || 80); } catch (e) {} }
  function playSendSound() { playTone("send"); }
  var playedSoundIds = {};
  function playReceiveSound(kind, id) {
    if (id) { if (playedSoundIds[String(id)]) return; playedSoundIds[String(id)] = true; }
    playTone(kind || "msg"); buzz(120);
  }
  var ringTimer = null;
  function startRingtone() {
    stopRingtone();
    try { if (!soundPrefs().enabled || soundPrefs().toneCall === "Silent") return; } catch (e) {}
    playTone("ring");
    ringTimer = setInterval(function () { playTone("ring"); }, 1600);
  }
  function stopRingtone() { if (ringTimer) { clearInterval(ringTimer); ringTimer = null; } }


  // ---------- sheets / modal helpers ----------
  // CLOSE RULE (2026-12-02 fix): every sheet/viewer/modal closes via X
  // button, tapping the backdrop/outside, swiping down, or the phone back
  // button. Overlay opens push one history state each; a programmatic
  // close pops its own state (expectPop) so back stays balanced, and a
  // hardware back press closes the topmost overlay one layer at a time.
  // If the APK wrapper swallows back (closes the app instead of going
  // back in the WebView), the in-page back handling cannot run — X /
  // backdrop / swipe-down still close everything.
  // BACK NAVIGATION (2026-12-02 fix): views (thread, profile, settings,
  // own-profile, non-chats tab) push one history state each, exactly like
  // overlays do. One back press = one step: overlay -> profile -> thread
  // -> home; only a back press ON home leaves Chat V2 for the panel.
  // The in-page "<" buttons do the same by consuming their own state, so
  // both back paths behave identically. expectPop is a COUNTER (not a
  // boolean) so unwinding several stale states at once (history.go(-n))
  // still balances: one popstate per traversal.
  var openSheetEl = null;
  var overlayDepth = 0, expectPop = 0;
  var viewStack = []; // e.g. ["thread"], ["thread","profile"], ["settings","own-profile"], ["tab:updates"]
  var pendingPush = null; // one deferred push: {overlay:true} or {view:kind}
  function pushOverlayState() {
    // A programmatic back is still in flight when expectPop > 0: its
    // popstate has not landed yet. Pushing now would let that pending
    // traversal eat the new entry — the UI would sit on a view whose
    // history entry is already gone, and the NEXT back would jump out of
    // Chat V2 entirely (this bit the settings page: menu sheet close +
    // openSettingsPage in the same tap). So the push waits for the
    // popstate, then lands (see the popstate handler below).
    if (expectPop > 0) { pendingPush = { overlay: true }; return; }
    try { history.pushState({ a4cv2: 1 }, ""); overlayDepth++; } catch (e) {}
  }
  function flushPendingPush() {
    if (!pendingPush || expectPop > 0) return;
    var p = pendingPush; pendingPush = null;
    if (p.overlay) pushOverlayState();
    else pushViewState(p.view);
  }
  function consumeOverlayState() { if (overlayDepth > 0) { overlayDepth--; expectPop++; try { history.back(); } catch (e) { expectPop--; } } }
  function topView() { return viewStack.length ? viewStack[viewStack.length - 1] : null; }
  function pushViewState(kind) {
    if (topView() === kind) return;
    if (expectPop > 0) { pendingPush = { view: kind }; return; }
    try { history.pushState({ a4cv2: 1, view: kind }, ""); viewStack.push(kind); } catch (e) {}
  }
  function consumeViewState() { if (viewStack.length > 0) { viewStack.pop(); expectPop++; try { history.back(); } catch (e) { expectPop--; } } }
  function unwindViewStates() {
    // Drop every stacked view state in ONE traversal (history.go(-n)
    // fires exactly one popstate). Used when the UI has already jumped
    // home (notification tap, delete/block, thread-back) so the states
    // underneath can never be reached again — without this the next
    // system back would be a dead press.
    var n = viewStack.length; if (n === 0) return; viewStack.length = 0; pendingPush = null;
    expectPop++; try { history.go(-n); } catch (e) { expectPop--; }
  }
  function isHomeUI() {
    return !state.openConv && !$("view-profile").classList.contains("active")
      && !$("view-settings").classList.contains("active")
      && !$("view-own-profile").classList.contains("active")
      && state.tab === "chats";
  }
  function afterViewClose() { if (isHomeUI()) unwindViewStates(); }
  function closeViewKind(kind) {
    // One real system-back step: the state was already popped by the
    // popstate event, so this only moves the UI — never consumes again.
    if (kind === "profile") { closeProfile(); return; }
    if (kind === "thread") { closeThread(); return; }
    if (kind === "own-profile") { openSettingsPage(true); return; }
    if (kind === "settings") {
      var prev = topView();
      if (prev && prev.indexOf("tab:") === 0) { switchTab(prev.slice(4)); return; }
      switchTab("chats"); return;
    }
    if (kind && kind.indexOf("tab:") === 0) { switchTab("chats"); return; }
  }
  function showSheetBackdrop() { var b = $("sheet-backdrop"); if (b) b.classList.remove("hidden"); }
  function hideSheetBackdrop() { var b = $("sheet-backdrop"); if (b) b.classList.add("hidden"); }
  function showSheet(el) { hideSheets(); if (el) { el.classList.remove("hidden"); openSheetEl = el; showSheetBackdrop(); pushOverlayState(); } }
  function hideSheets() {
    var had = !!openSheetEl;
    document.querySelectorAll(".sheet").forEach(function (s) { s.classList.add("hidden"); });
    openSheetEl = null;
    var m = $("modal");
    if (m && !m.classList.contains("hidden")) { had = true; m.classList.add("hidden"); }
    hideSheetBackdrop();
    if (had) consumeOverlayState();
  }
  function closeTopOverlay() {
    if (!$("vo-page").classList.contains("hidden")) { closeVoPage(); return true; }
    if (!$("media-viewer").classList.contains("hidden")) { closeMediaViewer(); return true; }
    if (!$("link-viewer").classList.contains("hidden")) { closeLinkViewer(); return true; }
    if (!$("status-viewer").classList.contains("hidden")) { closeStatusViewer(); return true; }
    if (!$("modal").classList.contains("hidden")) { $("modal").classList.add("hidden"); consumeOverlayState(); return true; }
    if (openSheetEl) { hideSheets(); return true; }
    return false;
  }
  window.addEventListener("popstate", function () {
    if (expectPop > 0) { expectPop--; flushPendingPush(); return; }
    if (overlayDepth > 0) { overlayDepth--; closeTopOverlay(); return; }
    if (viewStack.length > 0) { var kind = viewStack.pop(); closeViewKind(kind); return; }
    // At home with nothing stacked: this back press leaves Chat V2 for
    // the panel — nothing to close here.
  });
  document.addEventListener("keydown", function (ev) { if (ev.key === "Escape") closeTopOverlay(); });
  function showModal(title, bodyHtml, okLabel, onOk) {
    $("modal-title").textContent = title; $("modal-body").innerHTML = bodyHtml;
    $("modal-ok").textContent = okLabel || "OK";
    $("modal").classList.remove("hidden");
    pushOverlayState();
    $("modal-ok").onclick = function () { $("modal").classList.add("hidden"); consumeOverlayState(); if (onOk) onOk(); };
    $("modal-cancel").onclick = function () { $("modal").classList.add("hidden"); consumeOverlayState(); };
  }
  // X button on every sheet (in the title row when there is one, floating
  // top-right otherwise), backdrop tap, and swipe-down-to-close.
  function armSheetSwipe(sh) {
    var sy = 0, dy = 0, dragging = false;
    sh.addEventListener("touchstart", function (ev) { var t = ev.touches[0]; if (t) { sy = t.clientY; dy = 0; dragging = false; } }, { passive: true });
    sh.addEventListener("touchmove", function (ev) {
      var t = ev.touches[0]; if (!t) return;
      dy = t.clientY - sy;
      if (dy > 10 && sh.scrollTop <= 0) { dragging = true; sh.classList.add("dragging"); sh.style.transform = "translateY(" + dy + "px)"; }
    }, { passive: true });
    sh.addEventListener("touchend", function () {
      if (!dragging) return;
      dragging = false; sh.classList.remove("dragging"); sh.style.transform = "";
      if (dy > 90) hideSheets();
    }, { passive: true });
    sh.addEventListener("touchcancel", function () { dragging = false; sh.classList.remove("dragging"); sh.style.transform = ""; }, { passive: true });
  }
  function armSheets() {
    document.querySelectorAll(".sheet").forEach(function (sh) {
      if (!sh.querySelector(".sheet-x")) {
        var title = sh.querySelector(".sheet-title");
        var x = document.createElement("button");
        x.type = "button"; x.className = "sheet-x"; x.setAttribute("aria-label", "Close"); x.innerHTML = svgIcon("close");
        x.addEventListener("click", function (ev) { ev.stopPropagation(); hideSheets(); });
        if (title) title.appendChild(x);
        else { sh.classList.add("has-x"); sh.insertBefore(x, sh.firstChild); }
      }
      armSheetSwipe(sh);
    });
    var bd = $("sheet-backdrop");
    if (bd) bd.addEventListener("click", function () { hideSheets(); });
    var md = $("modal");
    if (md) md.addEventListener("click", function (ev) { if (ev.target === md) { md.classList.add("hidden"); consumeOverlayState(); } });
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
      + "<li><strong>A4CHAND V2 app (APK) me:</strong> App Settings kholein button dabayein, phir Permissions &rarr; Camera aur Microphone &rarr; <strong>Allow</strong> karein.</li>"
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
      showModal(what, "<p>Is browser/app me camera/microphone supported nahi hai. A4CHAND V2 app ka naya version install karein ya Chrome me kholein.</p>", "OK");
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
    var isMainAdmin = !!(me && me.isMainAdmin); // server decides (GET /me); no email fallback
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
    updateFab();
  }
  function updateFab() {
    var fab = $("fab-new-chat"); if (!fab) return;
    var inThread = !!state.openConv || $("view-thread").classList.contains("active") || $("view-profile").classList.contains("active");
    fab.classList.toggle("hidden", inThread || state.tab !== "chats");
  }
  // ---------- tabs / views ----------
  function switchTab(tab) {
    state.tab = tab;
    clearSelection();
    $("view-profile").classList.remove("active");
    document.querySelectorAll(".tab").forEach(function (t) { t.classList.toggle("active", t.dataset.tab === tab); });
    ["chats", "updates", "community", "calls"].forEach(function (v) { $("view-" + v).classList.toggle("active", v === tab); });
    $("view-thread").classList.remove("active");
    $("view-settings").classList.remove("active");
    $("view-own-profile").classList.remove("active");
    state.openConv = null;
    setHomeChrome(false); // back on home: header, search, filters, camera, three-dot all return
    $("tabs").classList.remove("hidden");
    if (tab === "calls") renderCalls();
    if (tab === "updates") renderUpdates();
    if (tab === "community") renderCommunity();
    updateFab();
    // BACK NAVIGATION: a non-chats tab is one back step (back returns to
    // the Chats tab); sibling tabs replace each other's step, they never
    // stack. Returning to Chats unwinds any stale view states (see
    // afterViewClose) so the next system back leaves Chat V2 for the panel.
    if (tab === "chats") { afterViewClose(); }
    else if (topView() && topView().indexOf("tab:") === 0) { viewStack[viewStack.length - 1] = "tab:" + tab; }
    else { pushViewState("tab:" + tab); }
  }
  function switchView(id) {
    ["chats", "updates", "community", "calls"].forEach(function (v) { $("view-" + v).classList.remove("active"); });
    ["view-settings", "view-own-profile", "view-profile"].forEach(function (v) { $(v).classList.remove("active"); });
    $(id).classList.add("active");
  }
  // Notification tap destination (2026-12-02): a tapped notification must
  // land on the Chat V2 HOME (chat list) — never straight inside a chat.
  function goHome() {
    try { closeMediaViewer(); } catch (e) {}
    try { closeLinkViewer(); } catch (e) {}
    try { closeVoPage(); } catch (e) {} // also clears FLAG_SECURE (voSetSecure(false))
    if (state.openConv) {
      try { publishTyping("none"); } catch (e) {}
      try { clearTypingIndicator(); } catch (e) {}
      state.openConv = null;
      try { stopThreadPoll(); } catch (e) {}
      if (presenceTimer) { clearInterval(presenceTimer); presenceTimer = null; }
    }
    switchTab("chats");
    renderChats();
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
  // Last activity for the chat-list sort: last message time, else the
  // conversation's own createdAt (the shaped conversation has no updatedAt).
  function convLastActivity(c) { var t = (c.lastMessage && c.lastMessage.createdAt) || c.createdAt; var d = t ? Date.parse(t) : 0; return isNaN(d) ? 0 : d; }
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
    var blockedIds = (lsGet("blocked").list || []).map(function (b) { return String(b.id); });
    var rows = state.conversations.filter(function (c) {
      var pid = convPeerId(c);
      if (pid && blockedIds.indexOf(String(pid)) >= 0) return false;
      if (state.filter === "unread" && !(convUnread(c) > 0)) return false;
      if (state.filter === "favorites" && !c.isFavorite) return false;
      if (state.filter === "groups" && !isGroupConv(c)) return false;
      if (q && displayName(c).toLowerCase().indexOf(q) < 0 && ((peerOf(c) && peerOf(c).username) || c.username || "").toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    // Pinned first, then by last activity descending — a newly sent or
    // received message moves that chat to the top on the next list poll.
    rows.sort(function (a, b) {
      var pin = (b.isPinned ? 1 : 0) - (a.isPinned ? 1 : 0);
      if (pin) return pin;
      return convLastActivity(b) - convLastActivity(a);
    });
    $("chat-list-empty").classList.toggle("hidden", rows.length > 0);
    var totalUnread = 0, totalFav = 0;
    state.conversations.forEach(function (c) { totalUnread += convUnread(c); if (c.isFavorite) totalFav++; });
    var fcU = $("filter-count-unread"); if (fcU) fcU.textContent = totalUnread > 0 ? totalUnread : "";
    var fcF = $("filter-count-fav"); if (fcF) fcF.textContent = totalFav > 0 ? totalFav : "";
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
      // Tick for my own last message (WhatsApp list style): status comes
      // from the last thread fetch (the list endpoint carries no status),
      // falling back to a single grey tick = sent.
      var lastTick = "";
      if (last && me && String(last.senderId) === String(me.id)) {
        var ls = lastStatusByConv[String(c.id)];
        var st = ls ? ls.status : "sent";
        lastTick = '<span class="prev-ticks ' + (st === "read" ? "read" : st === "delivered" ? "delivered" : "sent") + '">' + (st === "sent" ? "✓" : "✓✓") + "</span>";
      }
      if (last && last.mediaType === "system") lastTick = ""; // no ticks on a system event
      var prevText = last ? (last.body || "") : (c.lastPreview || "");
      if (last && last.mediaType && last.mediaType !== "text" && !prevText) prevText = last.mediaType === "image" ? "Photo" : last.mediaType === "video" ? "Video" : last.mediaType === "audio" || last.mediaType === "voice" ? "Voice message" : "Document";
      var prevHtml = lt
        ? '<span class="typing-prev">' + esc(lt.name || "Someone") + (lt.state === "recording" ? " is recording voice…" : " is typing…") + "</span>"
        : "<span>" + lastTick + esc(prevText) + "</span>";
      row.innerHTML =
        '<div class="avatar">' + (dp ? '<img src="' + esc(dp) + '" alt="" />' : esc(initials(displayName(c)))) + (online ? '<span class="online-dot"></span>' : "") + "</div>" +
        '<div class="chat-meta"><div class="chat-top"><span class="chat-name">' + esc(displayName(c)) +
        (c.isFavorite ? ' <span class="fav">★</span>' : "") + (c.isPinned ? ' <span class="fav">📌</span>' : "") +
        '</span><span class="chat-time' + (convUnread(c) > 0 ? " unread" : "") + '">' + esc(fmtTime(last && last.createdAt)) + "</span></div>" +
        '<div class="chat-prev">' + prevHtml +
        ((convUnread(c) > 0) ? '<span class="unread-badge">' + (convUnread(c) > 99 ? "99+" : convUnread(c)) + "</span>" : "") +
        "</div></div>";
      row.addEventListener("click", function () { openChat(c); });
      attachChatLongPress(row, c);
      list.appendChild(row);
    });
    iconizeUI(["#chat-list .fav"]);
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
    if (pinBtn) pinBtn.innerHTML = svgIcon("pin") + " " + (c.isPinned ? "Unpin" : "Pin");
    if (favBtn) favBtn.innerHTML = svgIcon("star") + " " + (c.isFavorite ? "Unfavorite" : "Favorite");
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
      apiPost("/api/chat-v2/block", { userId: pid }).then(function () {
        var bl = lsGet("blocked"); bl.list = bl.list || [];
        if (!bl.list.some(function (x) { return String(x.id) === String(pid); })) bl.list.push({ id: pid, name: displayName(c) });
        lsSet("blocked", bl);
        refreshConversations();
      });
    } else if (act === "pin") {
      apiPost("/api/chat-v2/conversations/" + encodeURIComponent(c.id) + "/pin", { pinned: !c.isPinned }).then(function () { refreshConversations(); });
    } else if (act === "favorite") {
      apiPost("/api/chat-v2/conversations/" + encodeURIComponent(c.id) + "/favorite", { favorite: !c.isFavorite }).then(function () { refreshConversations(); });
    }
  }

  function openChat(c) {
    state.openConv = c;
    threadJustOpened = true; // first render after open scrolls to bottom
    hideNewMsgPill();
    clearSelection();
    pushViewState("thread"); // BACK NAVIGATION: opening a chat is one back step (back -> home)
    $("view-profile").classList.remove("active");
    switchView("view-thread");
    setHomeChrome(true); // inside a chat: NO home header at all — thread fills the screen
    $("tabs").classList.add("hidden"); // no bottom tabs inside a thread
    $("thread-name").textContent = displayName(c);
    var dp = c.dpUrl || (peerOf(c) && peerOf(c).dpUrl);
    $("thread-avatar").innerHTML = dp ? '<img src="' + esc(dp) + '" alt="" />' : esc(initials(displayName(c)));
    if (isGroupConv(c)) {
      var mnames = (c.members || []).map(function (m) { return m.name || m.username || "?"; });
      $("thread-presence").textContent = mnames.length ? mnames.slice(0, 4).join(", ") + (mnames.length > 4 ? ", +" + (mnames.length - 4) : "") : (c.bio || "Group");
    }
    else updatePresenceLine(c);
    fetchThread(c);
    pollTyping(c);
    markRead(c);
    startPresencePoll(c);
    startThreadPoll(c);
  }
  function closeThread() {
    // BACK NAVIGATION: the thread-back "<" button and the system back
    // press both land here. switchTab("chats") runs afterViewClose, which
    // unwinds this thread's state (and any stale state beneath it) so the
    // next back press leaves Chat V2 for the panel.
    publishTyping("none"); clearTypingIndicator(); state.openConv = null; stopThreadPoll();
    hideNewMsgPill();
    if (presenceTimer) { clearInterval(presenceTimer); presenceTimer = null; }
    switchTab("chats"); renderChats();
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
        // New peer messages since the last fetch: pop animation + receive sound.
        var hadPrev = (state.threadMessages || []).length > 0;
        var prevIds = {}; (state.threadMessages || []).forEach(function (m) { prevIds[String(m.id)] = true; });
        var freshPeer = msgs.filter(function (m) { return !prevIds[String(m.id)] && String(m.senderId) !== String(me && me.id); });
        state.popMsgIds = {};
        if (hadPrev) freshPeer.forEach(function (m) { state.popMsgIds[String(m.id)] = true; });
        // Optimistic bubbles (tmp-*) survive the 2s poll: without this the
        // bubble just sent blinks out until its POST resolves.
        var pendingTmp = (state.threadMessages || []).filter(function (m) { return String(m.id).indexOf("tmp-") === 0; });
        // Skip the full DOM rebuild when the server list is unchanged: the
        // 2s poll was re-creating every bubble (flicker + scroll jump).
        var sig = msgs.map(function (m) { return String(m.id) + ":" + (m.status || "") + ":" + (m.body || "") + ":" + (m.mediaUrl || ""); }).join("|");
        var unchanged = sig === state.lastThreadSig;
        state.lastThreadSig = sig;
        state.threadMessages = msgs.concat(pendingTmp);
        // Cache view-once URLs on arrival — the next 2s poll comes back
        // with mediaUrl: null (server consumes on first fetch), so the
        // first sighting is the only chance to keep the URL.
        msgs.forEach(function (mm) { if (mm.viewOnce && mm.mediaUrl) voMediaRemember(mm); });
        msgs.forEach(function (mm) { replyCache[String(mm.id)] = mm; });
        if (msgs.length) { var lm = msgs[msgs.length - 1]; lastStatusByConv[String(c.id)] = { status: lm.status || "sent", senderId: lm.senderId }; }
        if (!unchanged || pendingTmp.length) renderThread(c);
        else state.popMsgIds = {};
        if (hadPrev) freshPeer.forEach(function (m) { playReceiveSound(isGroupConv(c) ? "group" : "msg", m.id); });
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
          ? svgIcon("mic") + " " + name + ' is recording voice… <span class="rec-dot sm"></span>'
          : name + ' is typing<span class="tdots"><i>.</i><i>.</i><i>.</i></span>';
      });
      el.innerHTML = parts.join(" · ");
      el.classList.remove("hidden");
    });
  }
  // ---------- thread scroll: NO auto-scroll while reading old history ----------
  // renderThread() used to yank the user to the bottom on every 2s poll
  // re-render. Now it auto-scrolls ONLY when (a) the chat was just opened
  // (first render after openChat) or (b) the user was already at/near the
  // bottom before the re-render. Otherwise the exact scroll position is
  // preserved, and new peer messages surface as a "↓ New messages" pill.
  var threadJustOpened = false;
  var THREAD_NEAR_BOTTOM_PX = 120;
  function isThreadNearBottom() {
    var body = $("thread-body"); if (!body) return true;
    return body.scrollHeight - body.scrollTop - body.clientHeight <= THREAD_NEAR_BOTTOM_PX;
  }
  function scrollThreadToBottom() {
    var body = $("thread-body"); if (!body) return;
    // Instant scroll: CSS smooth-scroll would make every 2s poll re-render glide.
    var prevSb = body.style.scrollBehavior; body.style.scrollBehavior = "auto"; body.scrollTop = body.scrollHeight; body.style.scrollBehavior = prevSb;
  }
  function showNewMsgPill() { var p = $("new-msg-pill"); if (p) p.classList.remove("hidden"); }
  function hideNewMsgPill() { var p = $("new-msg-pill"); if (p) p.classList.add("hidden"); }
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
    // Capture the scroll state BEFORE rebuilding innerHTML.
    var wasNearBottom = isThreadNearBottom();
    var prevTop = body.scrollTop, prevHeight = body.scrollHeight;
    var hadNewPeer = !!(state.popMsgIds && Object.keys(state.popMsgIds).length);
    var hadNewOwn = !!animateSentId;
    body.innerHTML = "";
    var lastDay = null;
    state.threadMessages.forEach(function (m) {
      var day = m.createdAt ? new Date(m.createdAt).toDateString() : "";
      if (day && day !== lastDay) {
        lastDay = day;
        var sep = document.createElement("div");
        sep.className = "date-sep"; // colours from .date-sep in style.css (theme-aware)
        var dd = new Date(m.createdAt), now = new Date();
        var y = new Date(now); y.setDate(now.getDate() - 1);
        sep.textContent = dd.toDateString() === now.toDateString() ? "Today" : dd.toDateString() === y.toDateString() ? "Yesterday" : MONTHS[dd.getMonth()] + " " + dd.getDate() + ", " + dd.getFullYear();
        body.appendChild(sep);
      }
      var node = m.mediaType === "system" ? msgNode(c, m) : groupMsgRow(c, m, msgNode(c, m));
      if ((animateSentId && String(m.id) === String(animateSentId)) || (state.popMsgIds && state.popMsgIds[String(m.id)])) node.classList.add("msg-pop");
      body.appendChild(node);
    });
    // Send-time upload bubbles: one WhatsApp-style progress ring per
    // in-flight upload (re-rendered with the thread, ring filled from
    // real bytes by updateUploadRing).
    (state.uploads || []).forEach(function (job) { body.appendChild(uploadBubbleNode(job)); });
    animateSentId = null; state.popMsgIds = {};
    if (threadJustOpened || wasNearBottom) {
      threadJustOpened = false;
      scrollThreadToBottom();
      hideNewMsgPill();
    } else {
      // Scrolled up reading old history: keep the exact spot. New
      // messages appended below grow scrollHeight — compensate for that
      // growth so the messages on screen do not move.
      var prevSb = body.style.scrollBehavior; body.style.scrollBehavior = "auto";
      body.scrollTop = prevTop + (body.scrollHeight - prevHeight);
      body.style.scrollBehavior = prevSb;
      if (hadNewPeer || hadNewOwn) showNewMsgPill();
    }
    applySelectionClasses();
    // Swap any emoji icons inside re-rendered thread controls (play/download).
    iconizeUI(["#thread-body .voice-play", "#thread-body .play-badge", "#thread-body .msg-dl-btn", "#thread-body .msg-media-ph"]);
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
    return '<button class="msg-dl-btn" type="button" data-dl="' + esc(m.mediaUrl || "") + '" data-name="' + esc(name) + '">' + svgIcon("download") + " " + esc(label || "Download") + "</button>";
  }
  // ---------- linkify / quotes / file cards / view-once text ----------
  var URL_RE = /(https?:\/\/[^\s<]+)/g;
  var PHONE_RE = /(^|[\s(])((?:\+92|0)3\d{2}[- ]?\d{7})(?![\d])/g;
  function linkify(txt) {
    var e = esc(txt || "");
    e = e.replace(URL_RE, function (u) { return '<a class="msg-link" href="' + u + '" target="_blank" rel="noopener">' + u + "</a>"; });
    e = e.replace(PHONE_RE, function (all, pre, num) { return pre + '<a class="msg-link" href="tel:' + num.replace(/[- ]/g, "") + '">' + num + "</a>"; });
    // Multi-line messages (2026-12-02): keep line breaks in bubbles.
    e = e.replace(/\n/g, "<br>");
    return e;
  }
  function firstUrl(txt) { var m = String(txt || "").match(/https?:\/\/[^\s<]+/); return m ? m[0] : null; }
  function msgLabel(m) {
    var mt = m.mediaType || "text";
    if (mt === "image" || mt === "photo") return "Photo";
    if (mt === "video") return "Video";
    if (mt === "audio" || mt === "voice") return "Voice message";
    if (mt === "document") return m.body || "Document";
    if (mt === "location") return "Location";
    if (mt === "contact") return "Contact";
    if (mt === "gift") return "Gift";
    return m.body || "";
  }
  function replyPreviewText(m) {
    var t = msgLabel(m);
    return t.length > 80 ? t.slice(0, 80) + "…" : t;
  }
  function quoteFor(m) {
    if (!m.replyTo) return null;
    var t = replyCache[String(m.replyTo)] || (state.threadMessages || []).filter(function (x) { return String(x.id) === String(m.replyTo); })[0];
    if (!t) return { name: "Message", text: "Message", id: m.replyTo };
    var mine = me && String(t.senderId) === String(me.id);
    return { name: mine ? "You" : (t.senderName || "Someone"), text: replyPreviewText(t), id: t.id };
  }
  function fileNameOf(m) {
    if (m.body && String(m.body).indexOf(".") > 0) return m.body;
    try { return decodeURIComponent(String(m.mediaUrl || "").split("/").pop() || "") || (m.body || "Document"); } catch (e) { return m.body || "Document"; }
  }
  // Caption of a photo/video message — WITHOUT a caption there is NO caption
  // row at all (WhatsApp shows only the image). Defensive: older messages
  // were sent with the file name as the body (send bug, fixed 2026-12-02),
  // so a body that is exactly the uploaded file's name is NOT a caption.
  function captionTextOf(m) {
    var b = (m.body || "").trim();
    if (!b) return "";
    try { var fn = decodeURIComponent(String(m.mediaUrl || "").split("/").pop() || ""); if (fn && b === fn) return ""; } catch (e) {}
    return b;
  }
  function fileExt(name) { var parts = String(name || "").split("."); var ext = parts.length > 1 ? parts.pop() : ""; return ext.length > 0 && ext.length <= 5 ? ext.toUpperCase() : "FILE"; }
  function fileCardHtml(m) {
    var name = fileNameOf(m);
    var ext = fileExt(name);
    var size = fmtSize(m.mediaSize);
    return '<div class="file-card" data-file-url="' + esc(m.mediaUrl || "") + '" data-file-name="' + esc(name) + '"><span class="file-ico' + (ext === "APK" ? " apk" : "") + '">' + esc(ext) + '</span><span class="file-meta"><span class="f-name">' + esc(name) + '</span><span class="f-size">' + esc(size) + (size ? " • " : "") + esc(ext) + "</span></span></div>";
  }
  // Text view-once: the server gates mediaUrl for view-once media, but a
  // text body is returned in the row — so text view-once is enforced on
  // the viewing device: tap once to reveal, then it is gone on this
  // device (and on the next fetch it shows as already viewed).
  function voTextHtml(m) {
    voTextCache[String(m.id)] = m.body || "";
    if (voRevealed[String(m.id)]) return linkify(m.body || "");
    if (viewedOnceText(String(m.id))) return '<span class="view-once">' + svgIcon("eye") + " View once message — already viewed</span>";
    return '<span class="view-once" data-vo-text="' + esc(String(m.id)) + '" style="cursor:pointer">' + svgIcon("eye") + " View once message — tap to view</span>";
  }
  // ---------- WhatsApp-style voice messages (VOICE-BLOCK-START) ----------
  // Voice bubble: speed pill (1x/1.5x/2x) + play/pause + waveform bars
  // (played bars change colour, dot rides the playhead) + duration below.
  // Incoming bubbles carry the sender's DP at the right end with a small
  // mic badge, like WhatsApp. View-once voice: one listen, then "opened".
  function voVoiceOpened(id) { try { return !!lsGet("vovoice")[String(id)]; } catch (e) { return false; } }
  function markVoVoiceOpened(id) { var v = lsGet("vovoice"); v[String(id)] = true; lsSet("vovoice", v); }
  // ---------- View-once MEDIA (VO-MEDIA-BLOCK-START) ----------
  // WHY this exists: the server consumes view-once media on the FIRST
  // foreground fetch (GET /messages?deliver=1) — the moment the receiver
  // opens the chat the message is marked viewed in the DB, and the next
  // 2s poll returns mediaUrl: null + viewedOnce: true. The client used to
  // re-render from that, so view-once media could NEVER be played/viewed,
  // not even once ("Voice message (6s)" with no player at all). So the
  // viewing device is the authority here: the first time a view-once URL
  // arrives it is cached (per user, in localStorage), rendering reads the
  // CACHE + the device-local viewed flag, and the server's viewedOnce flag
  // is ignored until this device really views it. Viewing consumes it:
  // the cached URL is deleted and the message shows as opened. Exactly
  // once, on this device. (The server file itself stays served by its
  // unguessable URL; only this device's cached copy is dropped.)
  var voMediaMem = {};
  function voMediaCacheGet() { try { return JSON.parse(localStorage.getItem(lsKey("vomedia")) || "{}"); } catch (e) { return {}; } }
  function voMediaCacheSet(v) { try { localStorage.setItem(lsKey("vomedia"), JSON.stringify(v)); } catch (e) {} }
  function voMediaUrl(m) {
    var id = String(m.id);
    if (voMediaMem[id]) return voMediaMem[id];
    var c = voMediaCacheGet();
    if (c[id] && c[id].url) { voMediaMem[id] = c[id].url; return c[id].url; }
    return null;
  }
  function voMediaRemember(m) {
    if (!m || !m.viewOnce || !m.mediaUrl) return;
    var id = String(m.id);
    if (voMediaMem[id]) return;
    voMediaMem[id] = m.mediaUrl;
    var c = voMediaCacheGet();
    if (!c[id]) {
      c[id] = { url: m.mediaUrl, kind: m.mediaType || "", size: m.mediaSize || 0 };
      var keys = Object.keys(c);
      if (keys.length > 50) delete c[keys[0]];
      voMediaCacheSet(c);
    }
  }
  function voMediaViewed(id) { try { return !!lsGet("voviewed")[String(id)]; } catch (e) { return false; } }
  function voMediaConsume(id) {
    var v = lsGet("voviewed"); v[String(id)] = true; lsSet("voviewed", v);
    delete voMediaMem[String(id)];
    var c = voMediaCacheGet();
    if (c[String(id)]) { delete c[String(id)]; voMediaCacheSet(c); }
  }
  function voMediaOpenedHtml(label) {
    return '<span class="view-once">' + svgIcon("eye") + " " + esc(label || "View once message \u2014 already viewed") + "</span>";
  }
  function voMediaTileHtml(m, kindLabel, hint) {
    return '<div class="vo-tile" data-vo-view="' + esc(String(m.id)) + '"><span class="vo-tile-eye">' + svgIcon("eye") + '</span><span class="vo-tile-label">' + esc(kindLabel) + '</span><span class="vo-tile-hint">' + esc(hint || "Tap to view once") + "</span></div>";
  }
  // ---------- View-once PAGE (VO-PAGE) ----------
  // Tapping a view-once message opens a NEW full-screen page showing ONLY
  // that one-time item — text, voice player, photo or video — with no
  // Save / Forward / Share anywhere on it. Viewing/listening consumes it:
  //   * text — on display (the text is on screen)
  //   * photo / video — when it actually loads (a failed load never consumes)
  //   * voice — when playback ENDS (one full listen; closing mid-play does
  //     not consume, so it can still be listened to once)
  // Going back shows the message as "opened" and it never opens again.
  // The consume is also reported to the server (POST .../messages/:id/viewed)
  // so the SENDER's side shows "opened" too — that is the only thing that
  // consumes view-once on the server (a plain fetch never does).
  var voPageMsg = null;
  function voReportViewed(m) {
    var c = state.openConv; if (!c || !m) return;
    try {
      apiPost("/api/chat-v2/conversations/" + encodeURIComponent(c.id) + "/messages/" + encodeURIComponent(m.id) + "/viewed", {}).catch(function () {});
    } catch (e) {}
  }
  function voConsume(m) {
    if (!m || !m.viewOnce) return;
    var id = String(m.id);
    var mt = m.mediaType || "text";
    if (mt === "voice" || mt === "audio") markVoVoiceOpened(id);
    else if (mt === "text") markViewedOnceText(id);
    else voMediaConsume(id);
    voReportViewed(m);
    if (state.openConv) renderThread(state.openConv);
  }
  function voAlreadyOpened(m) {
    if (!m || !m.viewOnce) return false;
    var id = String(m.id);
    var mt = m.mediaType || "text";
    if (mt === "text") return viewedOnceText(id);
    if (mt === "voice" || mt === "audio") return voVoiceOpened(id);
    return voMediaViewed(id);
  }
  // VO-SECURE: tell the APK wrapper to block screenshots / screen
  // recording while a view-once page is open (FLAG_SECURE). No-op in a
  // plain browser — the web cannot block system screenshots there; the
  // APK wrapper is what enforces it.
  function voSetSecure(on) {
    try { if (window.A4PanelBridge && window.A4PanelBridge.setSecure) window.A4PanelBridge.setSecure(!!on); } catch (e) {}
  }
  function openVoPage(m) {
    if (!m || !m.viewOnce) return;
    var mine = me && String(m.senderId) === String(me.id);
    if (mine) return; // senders never open their own view-once message
    if (voAlreadyOpened(m)) return; // opened once already: never reopen
    var mt = m.mediaType || "text";
    var id = String(m.id);
    var c = state.openConv;
    var page = $("vo-page"); if (!page) return;
    var kindLabel = mt === "text" ? "View once message"
      : (mt === "voice" || mt === "audio") ? "View once voice message"
      : mt === "video" ? "View once video" : "View once photo";
    // Pause anything playing in the thread so the one-time listen is clean.
    document.querySelectorAll("#thread-body audio.msg-audio").forEach(function (a) { try { if (!a.paused) a.pause(); } catch (e) {} });
    $("vo-page-name").textContent = m.senderName || "Someone";
    $("vo-page-sub").textContent = kindLabel;
    var foot = $("vo-page-foot"); if (foot) foot.textContent = "This message can only be viewed once";
    var body = $("vo-page-body"); body.innerHTML = "";
    voPageMsg = m;
    if (mt === "text") {
      body.innerHTML = '<div class="vo-page-text">' + linkify(voTextCache[id] || m.body || "") + "</div>";
      page.classList.remove("hidden"); pushOverlayState();
      voSetSecure(true); // screenshots / recording blocked while viewing
      voConsume(m); // the text is on screen: seen once, now opened
      return;
    }
    var url = voMediaUrl(m) || m.mediaUrl;
    if (!url) { voPageMsg = null; showModal("View once", "<p>This media is no longer available.</p>", "OK"); return; }
    if (mt === "video") {
      var v = document.createElement("video");
      v.src = url; v.controls = true; v.playsInline = true; v.autoplay = true; v.draggable = false;
      v.addEventListener("loadeddata", function () { voConsume(m); });
      v.addEventListener("error", function () { showMiniToast("Couldn't load this video"); });
      body.appendChild(v);
    } else if (mt === "image" || mt === "photo") {
      var im = document.createElement("img");
      im.src = url; im.alt = ""; im.draggable = false;
      im.addEventListener("load", function () { voConsume(m); });
      im.addEventListener("error", function () { showMiniToast("Couldn't load this photo"); });
      body.appendChild(im);
    } else { // voice / audio: the player lives on this page, not in the bubble
      var aurl = url; if (/\.webm$/i.test(aurl)) aurl += "?audio=1";
      body.innerHTML = '<div class="vo-page-voice">' + voicePlayerHtml(m, aurl, false, true, c) + "</div>";
      wireVoPageVoice(m);
    }
    page.classList.remove("hidden"); pushOverlayState();
    voSetSecure(true); // screenshots / recording blocked while viewing
  }
  function closeVoPage() {
    var page = $("vo-page"); if (!page || page.classList.contains("hidden")) return;
    var a = page.querySelector("audio"); if (a) { try { a.pause(); } catch (e) {} }
    var v = page.querySelector("video"); if (v) { try { v.pause(); } catch (e) {} }
    page.classList.add("hidden");
    voSetSecure(false); // VO page closed: screenshots / recording allowed again
    var body = $("vo-page-body"); if (body) body.innerHTML = "";
    voPageMsg = null;
    consumeOverlayState();
    if (state.openConv) renderThread(state.openConv);
  }
  // Voice player wiring for the VO page: same WhatsApp-style waveform
  // behaviour as the thread player (play/pause, speed, seek, live time),
  // but the listen only counts when playback ENDS — that is what consumes
  // the message and shows "opened" right here on the page.
  function wireVoPageVoice(m) {
    var body = $("vo-page-body"); if (!body) return;
    var audio = body.querySelector("audio.msg-audio"); if (!audio) return;
    var playBtn = body.querySelector(".voice-play");
    var waveEl = body.querySelector(".voice-wave");
    var bars = waveEl ? waveEl.querySelectorAll(".vw-bar") : [];
    var dotEl = body.querySelector(".voice-dot");
    var timeEl = body.querySelector(".voice-time");
    var speedBtn = body.querySelector(".voice-speed");
    var rates = [1, 1.5, 2], rateIdx = 0;
    var fmtT = function () {
      var cur = audio.currentTime || 0;
      var tot = (audio.duration && isFinite(audio.duration)) ? audio.duration : (m.durationSec || 0);
      if (timeEl) timeEl.textContent = fmtDur(audio.paused ? (cur > 0 && cur < tot ? cur : tot) : cur);
      var frac = tot > 0 ? Math.max(0, Math.min(1, cur / tot)) : 0;
      for (var bi = 0; bi < bars.length; bi++) bars[bi].classList.toggle("played", (bi + 1) / bars.length <= frac);
      if (dotEl) dotEl.style.left = (frac * 100) + "%";
    };
    audio.addEventListener("loadedmetadata", fmtT);
    audio.addEventListener("error", function () {
      // A dead file must never silently sit at 0:00 — say so, and do NOT
      // mark it opened: the user never heard it.
      if (timeEl) timeEl.textContent = "Couldn't load \u2014 tap play to retry";
    });
    audio.addEventListener("timeupdate", fmtT);
    audio.addEventListener("play", function () { if (playBtn) playBtn.innerHTML = svgIcon("pause"); });
    audio.addEventListener("pause", function () { if (playBtn) playBtn.innerHTML = svgIcon("play"); fmtT(); });
    audio.addEventListener("ended", function () {
      if (playBtn) playBtn.innerHTML = svgIcon("play");
      fmtT();
      voConsume(m); // one full listen: opened, never plays again
      var b = $("vo-page-body");
      if (b) b.innerHTML = '<div class="vo-page-opened">' + svgIcon("eye") + "<div>Voice message opened</div>" + '<div class="vo-page-opened-sub">This message can\u2019t be played again</div></div>';
      var f = $("vo-page-foot"); if (f) f.textContent = "Opened \u2014 this message can't be viewed again";
    });
    if (playBtn) playBtn.addEventListener("click", function (ev) {
      ev.stopPropagation();
      if (audio.paused) { if (audio.error) { try { audio.load(); } catch (e) {} } var p = audio.play(); if (p && p.catch) p.catch(function () {}); playBtn.innerHTML = svgIcon("pause"); }
      else { audio.pause(); playBtn.innerHTML = svgIcon("play"); }
    });
    if (speedBtn) speedBtn.addEventListener("click", function (ev) {
      ev.stopPropagation();
      rateIdx = (rateIdx + 1) % rates.length;
      audio.playbackRate = rates[rateIdx];
      speedBtn.textContent = (rates[rateIdx] === 1 ? "1" : rates[rateIdx]) + "\u00d7";
    });
    if (waveEl) waveEl.addEventListener("click", function (ev) {
      ev.stopPropagation();
      var r = waveEl.getBoundingClientRect();
      var tot = (audio.duration && isFinite(audio.duration)) ? audio.duration : (m.durationSec || 0);
      if (tot > 0) { audio.currentTime = Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)) * tot; fmtT(); }
    });
    fmtT();
  }
  // ---------- View-once MEDIA (VO-MEDIA-BLOCK-END) ----------
  function voiceWaveBars(seedStr, n) {
    var h = 7; for (var i = 0; i < seedStr.length; i++) h = (h * 31 + seedStr.charCodeAt(i)) % 9973;
    var bars = [];
    for (var j = 0; j < n; j++) { h = (h * 1103515245 + 12345) % 2147483648; bars.push(0.25 + ((h % 100) / 100) * 0.75); }
    return bars;
  }
  function voicePlayerHtml(m, audioUrl, mine, isVO, c) {
    var bars = voiceWaveBars(String(m.id || "") + "|" + String(m.createdAt || ""), 32);
    var barsHtml = "";
    for (var i = 0; i < bars.length; i++) barsHtml += '<i class="vw-bar" style="height:' + Math.round(bars[i] * 100) + '%"></i>';
    var dpHtml = "";
    if (!mine) {
      var sender = null;
      if (isGroupConv(c)) { var mm = (c.members || []).filter(function (x) { return String(x.id) === String(m.senderId); }); sender = mm[0] || null; }
      var dpUrl = m.senderDpUrl || (sender && sender.dpUrl) || (!isGroupConv(c) && peerOf(c) && peerOf(c).dpUrl) || "";
      dpHtml = '<span class="voice-dp">' + (dpUrl ? '<img src="' + esc(dpUrl) + '" alt="" />' : esc(initials(m.senderName || "?"))) + '<span class="voice-dp-mic">' + svgIcon("mic") + '</span></span>';
    }
    return '<div class="voice-player' + (isVO ? " vo" : "") + '">' +
      '<button class="voice-speed" type="button" aria-label="Playback speed">1×</button>' +
      '<button class="voice-play" type="button" aria-label="Play voice message">' + svgIcon("play") + '</button>' +
      '<div class="voice-wave">' + barsHtml + '<span class="voice-dot"></span></div>' +
      (isVO ? '<span class="voice-vo-badge" title="View once">1</span>' : "") +
      dpHtml + '</div>' +
      '<div class="voice-meta"><span class="voice-time">' + esc(fmtDur(m.durationSec || 0)) + '</span></div>' +
      '<audio class="msg-media msg-audio" src="' + esc(audioUrl) + '" preload="metadata"></audio>';
  }
  // ---------- WhatsApp-style voice messages (VOICE-BLOCK-END) ----------
  // Group sender colours (one colour per member, WhatsApp-style).
  var SENDER_COLORS = ["#128c7e", "#7b1fa2", "#c2185b", "#1565c0", "#ef6c00", "#2e7d32", "#6a1b9a", "#00838f"];
  function senderColor(id) { var n = 0; String(id || "").split("").forEach(function (ch) { n = (n * 31 + ch.charCodeAt(0)) % 997; }); return SENDER_COLORS[n % SENDER_COLORS.length]; }
  // System-message text (2026-12-06): the server stores group membership
  // events as JSON {sys:"added"|"removed", by, ids, names, text}. Rendered
  // viewer-aware: "You were added to the group" for the added member,
  // "You added X" / "You removed X" for the actor, the plain sentence for
  // everyone else. A non-JSON body (old data) shows as-is.
  function parseSystemBody(m) {
    try { var o = JSON.parse(m.body || ""); if (o && (o.sys === "added" || o.sys === "removed")) return o; } catch (e) {}
    return null;
  }
  function systemDisplayText(m) {
    var o = parseSystemBody(m);
    if (!o) return m.body || "";
    var names = (o.names || []).join(", ");
    if (o.sys === "added") {
      if (me && o.ids && o.ids.some(function (id) { return String(id) === String(me.id); })) return "You were added to the group";
      if (me && String(o.by) === String(me.id)) return "You added " + names + " to the group";
      return o.text || "";
    }
    if (me && String(o.by) === String(me.id)) return "You removed " + names + " from the group";
    return o.text || "";
  }
  function msgNode(c, m) {
    var mine = me && String(m.senderId) === String(me.id);
    var d = document.createElement("div");
    // SYSTEM MESSAGES (2026-12-06): group add/remove events — a centered
    // grey chip, no bubble, no ticks, no long-press, no DP avatar.
    if ((m.mediaType || "text") === "system") {
      d.className = "sys-msg";
      d.innerHTML = '<span class="sys-chip">' + esc(systemDisplayText(m)) + "</span>";
      return d;
    }
    d.className = "msg " + (mine ? "out" : "in"); d.dataset.mid = m.id;
    var inner = "";
    var mt = m.mediaType || "text";
    var isMedia = (mt === "image" || mt === "photo" || mt === "video");
    if (isMedia) d.classList.add("media-msg");
    var q = quoteFor(m);
    // BUG 2 FIX (2026-12-02): the quote used to be built into `inner` and
    // then DISCARDED by the plain-text branch below (`inner = linkify(...)`),
    // so a sent reply arrived as a simple message. Build it separately and
    // prepend it AFTER the body is computed (below, before link actions).
    var qHtml = q ? '<div class="msg-quote" data-qtarget="' + esc(String(q.id || "")) + '"><span class="q-name">' + esc(q.name) + '</span><span class="q-text">' + esc(q.text) + "</span></div>" : "";
    if (m.deletedForAll || m.body === null) inner = '<span class="view-once">This message was deleted</span>';
    else if (mt === "image" || mt === "photo") {
      if (m.viewOnce) {
        // View-once photo: the receiver taps once to view it; the sender
        // sees a placeholder (like view-once voice/text). The URL comes
        // from the device cache — the server strips it on the next poll.
        if (mine) inner = m.viewedOnce ? voMediaOpenedHtml("View once photo \u2014 opened") : voMediaOpenedHtml("View once photo");
        else if (voMediaViewed(String(m.id))) inner = voMediaOpenedHtml("View once photo \u2014 already viewed");
        else if (voMediaUrl(m) || m.mediaUrl) inner = voMediaTileHtml(m, "View once photo");
        else inner = voMediaOpenedHtml("View once photo \u2014 no longer available");
        var capI = captionTextOf(m);
        if (capI) inner += '<span class="msg-cap">' + linkify(capI) + "</span>";
      } else if (m.mediaUrl) {
        var src = mediaBlobCache[m.id] || m.mediaUrl;
        if (mediaBlobCache[m.id] || autoDlEnabled("image")) {
          // Downloaded: just the image (WhatsApp shows no Download row
          // once the photo is in the chat — the viewer has Save).
          inner += '<div class="msg-media-wrap" data-viewer-src="' + esc(src) + '" data-viewer-kind="image" data-viewer-cap="' + esc(captionTextOf(m)) + '"><img class="msg-media" src="' + esc(src) + '" alt="" /></div>';
        } else {
          // Not downloaded yet: compact WhatsApp-style tile (tap it to
          // download) — no separate size + Download button row.
          inner += '<div class="msg-media-ph" data-kind="image" data-dl="' + esc(m.mediaUrl || "") + '" data-name="' + esc(fileNameOf(m)) + '"><span class="ph-dl">' + svgIcon("download") + '</span><span class="ph-label">Photo' + (m.mediaSize != null ? " · " + esc(fmtMB(Number(m.mediaSize))) : "") + '</span><span class="hint dl-status">Tap to download</span></div>';
        }
        var capI2 = captionTextOf(m);
        if (capI2) inner += '<span class="msg-cap">' + linkify(capI2) + "</span>";
      } else inner = svgIcon("image") + " Photo";
    }
    else if (mt === "video") {
      if (m.viewOnce) {
        // View-once video: same once-only flow as a view-once photo.
        if (mine) inner = m.viewedOnce ? voMediaOpenedHtml("View once video \u2014 opened") : voMediaOpenedHtml("View once video");
        else if (voMediaViewed(String(m.id))) inner = voMediaOpenedHtml("View once video \u2014 already viewed");
        else if (voMediaUrl(m) || m.mediaUrl) inner = voMediaTileHtml(m, "View once video");
        else inner = voMediaOpenedHtml("View once video \u2014 no longer available");
        var capV = captionTextOf(m);
        if (capV) inner += '<span class="msg-cap">' + linkify(capV) + "</span>";
      } else if (m.mediaUrl) {
        var vsrc = mediaBlobCache[m.id] || m.mediaUrl;
        if (mediaBlobCache[m.id]) {
          inner += '<div class="video-thumb" data-viewer-src="' + esc(vsrc) + '" data-viewer-kind="video" data-viewer-cap="' + esc(captionTextOf(m)) + '"><span class="play-badge">' + svgIcon("play") + '</span><span class="vid-dur">' + esc(fmtDur(m.durationSec || 0)) + "</span></div>";
        } else {
          inner += '<div class="msg-media-ph" data-kind="video" data-dl="' + esc(m.mediaUrl || "") + '" data-name="' + esc(fileNameOf(m)) + '"><span class="ph-dl">' + svgIcon("download") + '</span><span class="ph-label">Video' + (m.mediaSize != null ? " · " + esc(fmtMB(Number(m.mediaSize))) : "") + '</span><span class="hint dl-status">Tap to download</span></div>';
        }
        var capV2 = captionTextOf(m);
        if (capV2) inner += '<span class="msg-cap">' + linkify(capV2) + "</span>";
      } else inner = svgIcon("video") + " Video";
    }
    else if (mt === "audio" || mt === "voice") {
      var audioUrl = m.mediaUrl || "";
      if (audioUrl && /\.webm$/i.test(audioUrl)) audioUrl += "?audio=1";
      if (m.viewOnce) {
        // View-once voice: the sender sees a placeholder (or "opened" once
        // the receiver listened); the receiver taps the tile to open the
        // full-screen VO page, where the player lives — one full listen,
        // then it shows as opened. The URL comes from the device cache:
        // only a real listen on this device (voVoiceOpened) counts.
        if (mine) inner = '<span class="view-once">' + svgIcon("eye") + (m.viewedOnce ? " View once message \u2014 opened" : " View once message") + "</span>";
        else if (voVoiceOpened(String(m.id))) inner = '<span class="view-once">' + svgIcon("eye") + " Voice message opened</span>";
        else if (voMediaUrl(m) || m.mediaUrl) inner = voMediaTileHtml(m, "View once voice message", "Tap to listen once");
        else inner = voMediaOpenedHtml("Voice message \u2014 no longer available");
      } else {
        inner = m.mediaUrl ? voicePlayerHtml(m, audioUrl, mine, false, c) : "Voice message";
      }
      if (m.durationSec && !m.mediaUrl && !m.viewOnce) inner += " (" + m.durationSec + "s)";
    }
    else if (mt === "document") {
      inner = m.mediaUrl ? fileCardHtml(m) : svgIcon("doc") + " " + esc(m.body || "Document");
    }
    else if (mt === "text" && m.viewOnce) {
      // Sender sees a view-once placeholder (WhatsApp: you cannot view your
      // own view-once message); the receiver taps once to reveal it.
      inner = mine ? '<span class="view-once">' + svgIcon("eye") + (m.viewedOnce ? " View once message \u2014 opened" : " View once message") + "</span>" : voTextHtml(m);
    }
    else inner = linkify(m.body || "");
    // BUG 2 FIX: prepend the quote (skipped for deleted messages).
    if (qHtml && !(m.deletedForAll || m.body === null)) inner = qHtml + inner;
    // Link actions under a link message (Copy link / Open in Chrome / Open).
    var url = (mt === "text" && !m.viewOnce) ? firstUrl(m.body || "") : null;
    if (url) inner += '<div class="link-actions"><button type="button" data-link-act="copy" data-link-url="' + esc(url) + '">Copy link</button><button type="button" data-link-act="chrome" data-link-url="' + esc(url) + '">Open in Chrome</button><button type="button" data-link-act="open" data-link-url="' + esc(url) + '">Open</button></div>';
    if (!mine && m.senderName && isGroupConv(c)) {
      // Group messages: sender name in that member's colour (WhatsApp-style).
      inner = '<span class="msg-sender" style="color:' + senderColor(m.senderId) + '">' + esc(m.senderName) + "</span><br />" + inner;
    }
    var react = reactGet(c.id, m.id);
    var star = isStarred(c.id, m.id);
    d.innerHTML = inner + (m.edited ? ' <span class="edited">(edited)</span>' : "") + (star ? '<span class="msg-star">' + svgIcon("star") + '</span>' : "") +
      '<span class="msg-time">' + esc(fmtTime(m.createdAt)) + ticksHtml(Object.assign({}, m, { mine: mine })) + "</span>" +
      (react ? '<span class="msg-react">' + esc(react) + "</span>" : "");
    wireMsgMedia(d, m);
    attachLongPress(d, c, m, mine);
    return d;
  }
  // Group thread rows: incoming group messages get the sender's DP on the
  // left of the bubble (screenshot: DP + coloured name + bubble).
  function groupMsgRow(c, m, node) {
    if (!isGroupConv(c)) return node;
    var mine = me && String(m.senderId) === String(me.id);
    if (mine) return node;
    var sender = (c.members || []).filter(function (x) { return String(x.id) === String(m.senderId); })[0];
    // Sender DP: prefer the DP shipped on the message itself (server-side,
    // always fresh), fall back to the members snapshot.
    var senderDp = m.senderDpUrl || (sender && sender.dpUrl) || "";
    var wrap = document.createElement("div");
    wrap.className = "group-msg-row";
    wrap.style.cssText = "display:flex;gap:6px;align-items:flex-end;max-width:100%;";
    var av = document.createElement("div");
    av.className = "avatar";
    av.style.cssText = "width:32px;height:32px;font-size:13px;flex:0 0 auto;margin-bottom:2px;";
    av.innerHTML = senderDp ? '<img src="' + esc(senderDp) + '" alt="" />' : esc(initials(m.senderName || "?"));
    wrap.appendChild(av);
    node.style.maxWidth = "72%";
    wrap.appendChild(node);
    return wrap;
  }
  // ---------- full-screen media viewer + in-app link viewer ----------
  var viewerState = { src: null, kind: null, name: null };
  // ---------- WhatsApp-style media viewer ----------
  // Top bar: back + sender/time + save + forward + more. Tap the media to
  // hide/show the UI. Image: pinch to zoom (1x–4x) + double-tap 1x/2x,
  // one-finger pan while zoomed. Save downloads the file (Android: lands
  // in Downloads, visible in the gallery app).
  var viewerZoom = { scale: 1, x: 0, y: 0 };
  function viewerApplyZoom() {
    var im = $("media-viewer-body").querySelector("img");
    if (im) im.style.transform = "translate(" + viewerZoom.x + "px," + viewerZoom.y + "px) scale(" + viewerZoom.scale + ")";
  }
  function viewerResetZoom() { viewerZoom = { scale: 1, x: 0, y: 0 }; var im = $("media-viewer-body").querySelector("img"); if (im) im.style.transform = ""; }
  function viewerSave() {
    if (!viewerState.src) return;
    if (viewerState.viewOnce) return; // view-once media is never saved
    var btn = $("media-viewer-download");
    downloadWithProgress(viewerState.src, function () {}).then(function (blob) {
      if (!blob) return;
      triggerBlobDownload(blob, viewerState.name || "media");
      if (btn) { var old = btn.innerHTML; btn.innerHTML = "✓"; setTimeout(function () { btn.innerHTML = old; }, 1500); }
    });
  }
  function viewerForward() {
    var m = viewerState.msg; if (!m) return;
    if (viewerState.viewOnce) { showMiniToast("View once media can't be forwarded"); return; }
    closeMediaViewer();
    forwardMessages([m]);
  }
  function openMediaViewer(src, kind, caption, name, meta) {
    if (!src) return;
    meta = meta || {};
    viewerState = { src: src, kind: kind, name: name || "media", msg: meta.msg || null, viewOnce: !!meta.viewOnce };
    // View-once media can never be saved, forwarded or shared (WhatsApp).
    ["media-viewer-download", "media-viewer-forward", "media-viewer-more"].forEach(function (id) { var b = $(id); if (b) b.classList.toggle("hidden", !!meta.viewOnce); });
    viewerResetZoom();
    var body = $("media-viewer-body"); body.innerHTML = "";
    if (kind === "video") {
      var v = document.createElement("video");
      v.src = src; v.controls = true; v.playsInline = true; v.autoplay = true;
      body.appendChild(v);
    } else {
      var im = document.createElement("img");
      im.src = src; im.alt = "";
      body.appendChild(im);
    }
    $("media-viewer-name").textContent = meta.sender || (name || "Media");
    $("media-viewer-time").textContent = meta.when ? fmtDateTime(meta.when) : "";
    $("media-viewer-cap").textContent = caption || "";
    $("media-viewer").classList.remove("hidden");
    $("media-viewer").classList.remove("mv-ui-hidden");
    pushOverlayState();
  }
  function closeMediaViewer() {
    if ($("media-viewer").classList.contains("hidden")) return;
    var v = $("media-viewer-body").querySelector("video");
    if (v) { try { v.pause(); } catch (e) {} }
    $("media-viewer").classList.add("hidden");
    $("media-viewer").classList.remove("mv-ui-hidden");
    $("media-viewer-body").innerHTML = "";
    viewerState = { src: null, kind: null, name: null, msg: null, viewOnce: null };
    viewerResetZoom();
    consumeOverlayState();
  }
  // Pinch / double-tap zoom + tap-to-hide-UI on the viewer media area.
  function armMediaViewerGestures() {
    var body = $("media-viewer-body"); if (!body || body._gesturesArmed) return; body._gesturesArmed = true;
    var pointers = {}, pinchStart = 0, pinchScale = 1, lastTap = 0, tapTimer = null, panStart = null;
    function pdist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
    body.addEventListener("touchstart", function (ev) {
      for (var i = 0; i < ev.changedTouches.length; i++) { var t = ev.changedTouches[i]; pointers[t.identifier] = { x: t.clientX, y: t.clientY }; }
      var keys = Object.keys(pointers);
      if (keys.length === 2) { pinchStart = pdist(pointers[keys[0]], pointers[keys[1]]); pinchScale = viewerZoom.scale; var im = body.querySelector("img"); if (im) im.classList.add("mv-zooming"); }
      else if (keys.length === 1) panStart = { x: pointers[keys[0]].x - viewerZoom.x, y: pointers[keys[0]].y - viewerZoom.y };
    }, { passive: true });
    body.addEventListener("touchmove", function (ev) {
      for (var i = 0; i < ev.changedTouches.length; i++) { var t = ev.changedTouches[i]; if (pointers[t.identifier]) pointers[t.identifier] = { x: t.clientX, y: t.clientY }; }
      var keys = Object.keys(pointers);
      var im = body.querySelector("img");
      if (keys.length === 2 && pinchStart > 0 && im) {
        viewerZoom.scale = Math.min(4, Math.max(1, pinchScale * pdist(pointers[keys[0]], pointers[keys[1]]) / pinchStart));
        viewerApplyZoom();
      } else if (keys.length === 1 && panStart && viewerZoom.scale > 1 && im) {
        viewerZoom.x = pointers[keys[0]].x - panStart.x; viewerZoom.y = pointers[keys[0]].y - panStart.y; viewerApplyZoom();
      }
      if (viewerZoom.scale > 1) ev.preventDefault();
    }, { passive: false });
    var endTouch = function (ev) {
      for (var i = 0; i < ev.changedTouches.length; i++) delete pointers[ev.changedTouches[i].identifier];
      var im = body.querySelector("img"); if (im) im.classList.remove("mv-zooming");
      if (Object.keys(pointers).length === 0) {
        if (viewerZoom.scale <= 1) { viewerZoom.x = 0; viewerZoom.y = 0; viewerApplyZoom(); }
        var now = Date.now();
        if (now - lastTap < 300) {
          if (tapTimer) { clearTimeout(tapTimer); tapTimer = null; }
          if (im) { viewerZoom.scale = viewerZoom.scale > 1 ? 1 : 2; viewerZoom.x = 0; viewerZoom.y = 0; viewerApplyZoom(); }
          lastTap = 0;
        } else {
          lastTap = now;
          tapTimer = setTimeout(function () { $("media-viewer").classList.toggle("mv-ui-hidden"); tapTimer = null; }, 280);
        }
        panStart = null;
      }
    };
    body.addEventListener("touchend", endTouch);
    body.addEventListener("touchcancel", endTouch);
  }
  function openLinkViewer(url) {
    if (!url) return;
    $("link-viewer-url").textContent = url;
    $("link-viewer-frame").src = url;
    $("link-viewer").classList.remove("hidden");
    pushOverlayState();
  }
  function closeLinkViewer() { if ($("link-viewer").classList.contains("hidden")) return; $("link-viewer").classList.add("hidden"); $("link-viewer-frame").src = "about:blank"; consumeOverlayState(); }
  // "Open in Chrome": in a normal browser this opens a new tab; inside the
  // A4CHAND APK WebView it hands the URL to the system browser when the
  // wrapper allows it, otherwise it opens in the WebView. window.open is
  // the only in-page way to ask for the external browser.
  function openInChrome(url) {
    try { window.open(url, "_blank", "noopener"); } catch (e) { window.location.href = url; }
  }
  function copyText(t) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(t).catch(function () { fallbackCopy(t); });
    fallbackCopy(t);
    return Promise.resolve();
  }
  function fallbackCopy(t) {
    var ta = document.createElement("textarea");
    ta.value = t; ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select();
    try { document.execCommand("copy"); } catch (e) {}
    document.body.removeChild(ta);
  }
  // Wire download buttons + voice player + video auto-download for one
  // rendered message node.
  function wireMsgMedia(node, m) {
    // Tap an image/video bubble -> full-screen viewer (back returns to the chat).
    node.querySelectorAll("[data-viewer-src]").forEach(function (el) {
      el.addEventListener("click", function (ev) {
        ev.stopPropagation();
        var mine = me && String(m.senderId) === String(me.id);
        openMediaViewer(el.getAttribute("data-viewer-src"), el.getAttribute("data-viewer-kind"), el.getAttribute("data-viewer-cap"), fileNameOf(m), { sender: mine ? "You" : (m.senderName || "Someone"), when: m.createdAt, msg: m });
      });
    });
    // View-once photo/video tile: tap opens it exactly once (no download).
    node.querySelectorAll("[data-vo-view]").forEach(function (el) {
      el.addEventListener("click", function (ev) { ev.stopPropagation(); openVoPage(m); });
    });
    // File card (APK / document): tap downloads it (with MB progress) and
    // the browser opens it from the download.
    node.querySelectorAll(".file-card").forEach(function (el) {
      el.addEventListener("click", function (ev) {
        ev.stopPropagation();
        var url = el.getAttribute("data-file-url");
        var name = el.getAttribute("data-file-name") || "file";
        if (!url) return;
        el.style.opacity = ".6";
        downloadWithProgress(url, function () {}).then(function (blob) {
          el.style.opacity = "";
          if (blob) triggerBlobDownload(blob, name);
        }).catch(function () { el.style.opacity = ""; });
      });
    });
    // Link actions under a link message.
    node.querySelectorAll("[data-link-act]").forEach(function (btn) {
      btn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        var url = btn.getAttribute("data-link-url");
        var act = btn.getAttribute("data-link-act");
        if (act === "copy") { copyText(url); btn.textContent = "Copied ✓"; setTimeout(function () { btn.textContent = "Copy link"; }, 1500); }
        else if (act === "chrome") openInChrome(url);
        else if (act === "open") openLinkViewer(url);
      });
    });
    // View-once text: tap opens the full-screen VO page (one view only).
    node.querySelectorAll("[data-vo-text]").forEach(function (el) {
      el.addEventListener("click", function (ev) {
        ev.stopPropagation();
        var id = el.getAttribute("data-vo-text");
        var found = null;
        (state.threadMessages || []).forEach(function (x) { if (String(x.id) === String(id)) found = x; });
        if (found) { openVoPage(found); return; }
        // Fallback (message not in the loaded page): reveal inline once.
        voRevealed[id] = true;
        markViewedOnceText(id);
        el.outerHTML = linkify(voTextCache[id] || "");
      });
    });
    // Quote tap: jump to the quoted message.
    node.querySelectorAll(".msg-quote").forEach(function (el) {
      el.addEventListener("click", function (ev) {
        ev.stopPropagation();
        var tid = el.getAttribute("data-qtarget");
        var target = tid && document.querySelector('#thread-body .msg[data-mid="' + tid + '"]');
        if (target) { target.scrollIntoView({ block: "center" }); target.style.outline = "2px solid var(--wa-teal)"; setTimeout(function () { target.style.outline = ""; }, 1200); }
      });
    });
    var mt = m.mediaType || "text";
    // --- voice player (WhatsApp-style waveform) ---
    var audio = node.querySelector("audio.msg-audio");
    if (audio) {
      var playBtn = node.querySelector(".voice-play");
      var waveEl = node.querySelector(".voice-wave");
      var bars = waveEl ? waveEl.querySelectorAll(".vw-bar") : [];
      var dotEl = node.querySelector(".voice-dot");
      var timeEl = node.querySelector(".voice-time");
      var speedBtn = node.querySelector(".voice-speed");
      var rates = [1, 1.5, 2], rateIdx = 0;
      var fmtVoiceTime = function () {
        var cur = audio.currentTime || 0;
        var tot = (audio.duration && isFinite(audio.duration)) ? audio.duration : (m.durationSec || 0);
        // WhatsApp shows the elapsed time while playing, the total when idle.
        if (timeEl) timeEl.textContent = fmtDur(audio.paused ? (cur > 0 && cur < tot ? cur : tot) : cur);
        var frac = tot > 0 ? Math.max(0, Math.min(1, cur / tot)) : 0;
        for (var bi = 0; bi < bars.length; bi++) bars[bi].classList.toggle("played", (bi + 1) / bars.length <= frac);
        if (dotEl) dotEl.style.left = (frac * 100) + "%";
      };
      var pauseOthers = function () {
        document.querySelectorAll("#thread-body audio.msg-audio").forEach(function (a) { if (a !== audio && !a.paused) a.pause(); });
        document.querySelectorAll("#thread-body .voice-play").forEach(function (b) { if (b !== playBtn) b.innerHTML = svgIcon("play"); });
      };
      audio.addEventListener("loadedmetadata", fmtVoiceTime);
      audio.addEventListener("error", function () {
        // A dead file (e.g. wiped from the server disk by a redeploy)
        // must never silently sit at 0:00 — say so, and do NOT mark a
        // view-once voice opened: the user never heard it.
        if (timeEl) timeEl.textContent = "Couldn't load \u2014 tap play to retry";
      });
      audio.addEventListener("timeupdate", fmtVoiceTime);
      audio.addEventListener("ended", function () {
        if (playBtn) playBtn.innerHTML = svgIcon("play");
        fmtVoiceTime();
        // View-once voice: one listen only — after it ends it is opened.
        if (m.viewOnce) { markVoVoiceOpened(String(m.id)); renderThread(state.openConv); }
      });
      if (playBtn) playBtn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        if (audio.paused) { pauseOthers(); if (audio.error) { try { audio.load(); } catch (e) {} } var p = audio.play(); if (p && p.catch) p.catch(function () {}); playBtn.innerHTML = svgIcon("pause"); }
        else { audio.pause(); playBtn.innerHTML = svgIcon("play"); }
      });
      if (speedBtn) speedBtn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        rateIdx = (rateIdx + 1) % rates.length;
        audio.playbackRate = rates[rateIdx];
        speedBtn.textContent = (rates[rateIdx] === 1 ? "1" : rates[rateIdx]) + "×";
      });
      if (waveEl) waveEl.addEventListener("click", function (ev) {
        ev.stopPropagation();
        var r = waveEl.getBoundingClientRect();
        var tot = (audio.duration && isFinite(audio.duration)) ? audio.duration : (m.durationSec || 0);
        if (tot > 0) { audio.currentTime = Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)) * tot; fmtVoiceTime(); }
      });
      fmtVoiceTime();
    }
    // --- download buttons (photo / video / voice): fetch WITH progress in
    // MB, save a copy to the device, and swap the placeholder for the
    // downloaded blob so a video only plays AFTER it is fully downloaded.
    var startDownload = function (btn) {
      var url = btn.getAttribute("data-dl");
      var name = btn.getAttribute("data-name") || "media";
      if (!url || btn.disabled) return Promise.resolve(null);
      btn.disabled = true;
      // The placeholder TILE is itself the download button now: never
      // overwrite its inner HTML (that would wipe the download circle) —
      // write progress into its .dl-status line instead. A plain
      // Download button keeps the old textContent behaviour.
      var isTile = !!(btn.classList && btn.classList.contains("msg-media-ph"));
      var orig = btn.textContent;
      var setLabel = function (t) {
        if (isTile) { var s = node.querySelector(".dl-status"); if (s) s.textContent = t; }
        else btn.textContent = t;
      };
      setLabel("Downloading… 0%");
      var total = (m.mediaSize != null) ? Number(m.mediaSize) : 0;
      return downloadWithProgress(url, function (loaded, tot) {
        var t = tot || total;
        setLabel(t > 0
          ? "Downloading… " + fmtMB(loaded) + " / " + fmtMB(t) + " · " + Math.round((loaded / t) * 100) + "%"
          : "Downloading… " + fmtMB(loaded));
      }).then(function (blob) {
        btn.disabled = false;
        if (!isTile) btn.textContent = orig;
        var st2 = node.querySelector(".dl-status");
        if (st2) st2.textContent = "Downloaded ✓ — tap to view";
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
        btn.disabled = false;
        if (!isTile) btn.textContent = orig;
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
    if ((mt === "video") && !m.viewOnce && m.mediaUrl && autoDlEnabled("video") && !mediaBlobCache[m.id] && !autoDlStarted[m.id]) {
      autoDlStarted[m.id] = true;
      var btn = node.querySelector("[data-dl]");
      if (btn) startDownload(btn);
    }
  }
  var swipeHintEl = null;
  function showSwipeHint(node, dx) {
    if (!swipeHintEl) {
      swipeHintEl = document.createElement("div");
      swipeHintEl.id = "swipe-hint";
      swipeHintEl.className = "swipe-hint hidden";
      swipeHintEl.innerHTML = svgIcon("reply");
      $("thread-body").appendChild(swipeHintEl);
    }
    swipeHintEl.style.top = (node.offsetTop + node.offsetHeight / 2 - 19) + "px";
    swipeHintEl.style.left = Math.max(8, node.offsetLeft - 46) + "px";
    swipeHintEl.style.opacity = String(Math.min(1, dx / 50));
    swipeHintEl.classList.remove("hidden");
  }
  function hideSwipeHint() { if (swipeHintEl) swipeHintEl.classList.add("hidden"); }
  function resetSwipe(node) {
    node.style.transform = "";
    node.classList.remove("swiping");
    hideSwipeHint();
  }
  function attachLongPress(node, c, m, mine) {
    var timer = null, sx = 0, sy = 0, swiping = false, swipeDx = 0;
    node.addEventListener("contextmenu", function (ev) { ev.preventDefault(); enterSelectionMode(c, m); });
    node.addEventListener("touchstart", function (ev) {
      var t = ev.touches && ev.touches[0]; if (t) { sx = t.clientX; sy = t.clientY; }
      swiping = false; swipeDx = 0;
      timer = setTimeout(function () { enterSelectionMode(c, m); }, 550);
    }, { passive: true });
    node.addEventListener("touchmove", function (ev) {
      clearTimeout(timer);
      var t = ev.touches && ev.touches[0]; if (!t) return;
      var dx = t.clientX - sx, dy = t.clientY - sy;
      // Swipe right = reply, WITH animation: the message slides under the
      // finger and a reply icon appears behind it; only a full swipe opens
      // the reply composer — a short drag snaps back.
      if (selState.ids.length === 0 && dx > 12 && Math.abs(dy) < 40) {
        swiping = true; swipeDx = Math.min(dx, 90);
        node.style.transform = "translateX(" + swipeDx + "px)";
        node.classList.add("swiping");
        showSwipeHint(node, swipeDx);
      } else if (swiping && dx <= 12) { swiping = false; swipeDx = 0; resetSwipe(node); }
    }, { passive: true });
    node.addEventListener("touchend", function (ev) {
      clearTimeout(timer);
      var t = ev.changedTouches && ev.changedTouches[0];
      var wasSwipe = swiping && swipeDx >= 60;
      resetSwipe(node);
      if (t && selState.ids.length === 0 && wasSwipe) setReply(m);
      else if (t && selState.ids.length === 0 && (t.clientX - sx) > 60 && Math.abs(t.clientY - sy) < 30) setReply(m);
    }, { passive: true });
    node.addEventListener("touchcancel", function () { clearTimeout(timer); resetSwipe(node); }, { passive: true });
    node.addEventListener("click", function () {
      // While selection mode is on, a tap toggles the message in/out.
      if (selState.ids.length) toggleSelection(c, m);
    });
  }
  // ---------- reply (quote) ----------
  var replyTarget = null; // {id, name, text} — the message being replied to
  function setReply(m) {
    var c = state.openConv; if (!c || !m) return;
    var mine = me && String(m.senderId) === String(me.id);
    replyTarget = { id: m.id, name: mine ? "You" : (m.senderName || "Someone"), text: replyPreviewText(m) };
    $("reply-preview-name").textContent = replyTarget.name;
    $("reply-preview-text").textContent = replyTarget.text;
    $("reply-preview").classList.remove("hidden");
    $("composer-input").focus();
  }
  function clearReply() { replyTarget = null; $("reply-preview").classList.add("hidden"); }
  // ---------- scheduled messages ----------
  // No server endpoint: stored per user (localStorage) and sent by a
  // 15s timer while Chat V2 is open. If the app is closed at the due
  // time, it sends as soon as Chat V2 opens again.
  function getScheduled() { var o = lsGet("scheduled"); return Array.isArray(o.items) ? o.items : []; }
  function saveScheduled(items) { lsSet("scheduled", { items: items || [] }); }
  function scheduleSend(item) {
    var items = getScheduled(); items.push(item); saveScheduled(items);
  }
  function checkScheduled() {
    var now = Date.now();
    var items = getScheduled();
    var due = items.filter(function (it) { return it.at <= now; });
    if (!due.length) return;
    saveScheduled(items.filter(function (it) { return it.at > now; }));
    due.forEach(function (it) {
      var conv = (state.conversations || []).filter(function (c) { return String(c.id) === String(it.convId); })[0];
      sendMessage(conv || { id: it.convId }, { body: it.body, replyTo: it.replyTo || undefined });
    });
  }
  // ---------- selection mode (long-press a message) ----------
  // No server endpoint for reactions or scheduling — reactions are
  // stored per device (localStorage, per user) and shown on this device;
  // a scheduled send fires while Chat V2 is open (see scheduleSend).
  var selState = { convId: null, ids: [] };
  function selCount() { return selState.ids.length; }
  function enterSelectionMode(c, m) {
    if (selState.convId !== String(c.id)) selState = { convId: String(c.id), ids: [] };
    if (selState.ids.indexOf(String(m.id)) < 0) selState.ids.push(String(m.id));
    showSelBar();
    applySelectionClasses();
  }
  function toggleSelection(c, m) {
    var id = String(m.id), i = selState.ids.indexOf(id);
    if (i >= 0) selState.ids.splice(i, 1); else selState.ids.push(id);
    if (!selState.ids.length) clearSelection(); else { showSelBar(); applySelectionClasses(); }
  }
  function clearSelection() {
    selState = { convId: null, ids: [] };
    $("sel-bar").classList.add("hidden");
    $("react-bar").classList.add("hidden");
    var th = $("thread-head"); if (th) th.classList.remove("hidden");
    applySelectionClasses();
  }
  function showSelBar() {
    $("sel-count").textContent = String(selCount());
    $("sel-bar").classList.remove("hidden");
    $("react-bar").classList.remove("hidden");
    // WhatsApp replaces the chat header with the selection bar (no double header).
    var th = $("thread-head"); if (th) th.classList.add("hidden");
  }
  function applySelectionClasses() {
    document.querySelectorAll("#thread-body .msg").forEach(function (el) {
      el.classList.toggle("selected", selState.ids.indexOf(String(el.dataset.mid)) >= 0);
    });
  }
  function selMessages() {
    var c = state.openConv; if (!c) return [];
    return (state.threadMessages || []).filter(function (m) { return selState.ids.indexOf(String(m.id)) >= 0; });
  }
  function selFirst() { return selMessages()[0] || null; }
  function selReact(emoji) {
    var c = state.openConv; if (!c) return;
    selMessages().forEach(function (m) {
      if (reactGet(c.id, m.id) === emoji) reactSet(c.id, m.id, null);
      else reactSet(c.id, m.id, emoji);
    });
    clearSelection();
    renderThread(c);
  }
  function selStar() {
    var c = state.openConv; if (!c) return;
    selMessages().forEach(function (m) { toggleStarred(c.id, m.id); });
    clearSelection();
    renderThread(c);
  }
  function selInfo() {
    var m = selFirst(); if (!m) return;
    var c = state.openConv;
    var mine = me && String(m.senderId) === String(me.id);
    showModal("Message info", "<p><strong>From:</strong> " + esc(mine ? "You" : (m.senderName || "Someone")) + "<br /><strong>Sent:</strong> " + esc(fmtDateTime(m.createdAt)) + "<br /><strong>Status:</strong> " + esc(m.status || "sent") + (m.edited ? "<br /><strong>Edited</strong>" : "") + "<br /><strong>Type:</strong> " + esc(m.mediaType || "text") + "</p>", "OK");
    clearSelection();
  }
  function selDelete() {
    var m = selFirst(); if (!m) return;
    showSheet($("delete-sheet"));
  }
  // Forward one or more messages (selection mode AND the media viewer share it).
  function forwardMessages(msgs) {
    // View-once messages can never be forwarded (WhatsApp): forwarding
    // would leak media the sender meant to be seen once.
    if (msgs.some(function (x) { return x.viewOnce; })) {
      msgs = msgs.filter(function (x) { return !x.viewOnce; });
      if (!msgs.length) { showModal("Forward", "<p>View once messages can't be forwarded.</p>", "OK"); return; }
      showMiniToast("View once messages were not forwarded");
    }
    var list = $("forward-list"); list.innerHTML = "";
    state.conversations.forEach(function (c) {
      var row = document.createElement("div"); row.className = "chat-row";
      row.innerHTML = '<div class="avatar">' + esc(initials(displayName(c))) + '</div><div class="chat-meta"><div class="chat-top"><span class="chat-name">' + esc(displayName(c)) + "</span></div></div>";
      row.addEventListener("click", function () {
        hideSheets(); clearSelection();
        (function next(i) {
          if (i >= msgs.length) { openChat(c); return; }
          var m = msgs[i];
          sendMessage(c, { body: m.body || "", mediaType: m.mediaType || "text", mediaUrl: m.mediaUrl || undefined, mediaSize: m.mediaSize || undefined, viewOnce: false, durationSec: m.durationSec || undefined }).then(function () { next(i + 1); });
        })(0);
      });
      list.appendChild(row);
    });
    showSheet($("forward-sheet"));
  }
  function selForward() { forwardMessages(selMessages()); }
  var nextViewOnce = false; // set by the send long-press menu
  var msgMenuTarget = null;
  function openMsgMenu(c, m, mine) {
    msgMenuTarget = { conv: c, msg: m, mine: mine };
    var editBtn = document.querySelector('#msg-menu [data-msg-act="edit"]');
    if (editBtn) editBtn.classList.toggle("hidden", !mine);
    var dlBtn = document.querySelector('#msg-menu [data-msg-act="download"]');
    if (dlBtn) dlBtn.classList.toggle("hidden", !m.mediaUrl || !!m.viewOnce);
    showSheet($("msg-menu"));
  }
  function handleMsgAction(act) {
    hideSheets();
    if (!msgMenuTarget) return;
    var c = msgMenuTarget.conv, m = msgMenuTarget.msg;
    if (act === "close") return;
    if (act === "reply") { clearSelection(); setReply(m); return; }
    if (act === "download") {
      if (m.viewOnce) { showMiniToast("View once media can't be downloaded"); return; }
      if (m.mediaUrl) downloadWithProgress(m.mediaUrl, function () {}).then(function (blob) { if (blob) triggerBlobDownload(blob, fileNameOf(m) || "media"); });
      return;
    }
    if (act === "delete-me") {
      apiPost("/api/chat-v2/messages/" + encodeURIComponent(m.id) + "/delete", { mode: "for-me" }).then(function () { clearSelection(); fetchThread(c); });
    } else if (act === "delete-all") {
      apiPost("/api/chat-v2/messages/" + encodeURIComponent(m.id) + "/delete", { mode: "for-everyone" }).then(function () { clearSelection(); fetchThread(c); });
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

  // Search result card: X clears it, and a left/right swipe dismisses it
  // (the full chat list comes back — the search never filtered the list).
  function clearSearchResult() {
    var box = $("contact-search-result");
    if (!box) return;
    box.classList.add("hidden"); box.innerHTML = ""; box.style.transform = ""; box.style.opacity = "";
    var input = $("contact-search-input"); if (input) input.value = "";
    renderChats();
  }
  function armSearchDismiss(box) {
    if (!box || box._dismissArmed) return; box._dismissArmed = true;
    var sx = 0, dx = 0, dragging = false;
    box.addEventListener("touchstart", function (ev) { var t = ev.touches[0]; if (t) { sx = t.clientX; dx = 0; dragging = true; box.classList.remove("dismissing"); } }, { passive: true });
    box.addEventListener("touchmove", function (ev) { if (!dragging) return; var t = ev.touches[0]; if (!t) return; dx = t.clientX - sx; if (Math.abs(dx) > 8) box.style.transform = "translateX(" + dx + "px)"; }, { passive: true });
    var end = function () {
      if (!dragging) return; dragging = false;
      if (Math.abs(dx) > 70) {
        box.classList.add("dismissing");
        box.style.transform = "translateX(" + (dx > 0 ? "110%" : "-110%") + ")"; box.style.opacity = "0";
        setTimeout(function () { box.style.transform = ""; box.style.opacity = ""; clearSearchResult(); }, 220);
      } else box.style.transform = "";
      dx = 0;
    };
    box.addEventListener("touchend", end);
    box.addEventListener("touchcancel", end);
  }
  function addSearchClearBtn(box) {
    var x = document.createElement("button"); x.className = "sr-x"; x.type = "button"; x.setAttribute("aria-label", "Clear search"); x.textContent = "✕";
    x.addEventListener("click", function (ev) { ev.stopPropagation(); clearSearchResult(); });
    box.appendChild(x);
    armSearchDismiss(box);
  }
  // ---------- exact search: username ONLY; found card -> server DM ----------
  // No email search, no email shown: the found card shows name + @username.
  function searchUser() {
    var input = $("contact-search-input");
    var q = input.value.trim();
    var box = $("contact-search-result");
    if (!q) { box.classList.add("hidden"); return; }
    box.classList.remove("hidden");
    box.innerHTML = '<span class="hint">Searching…</span>';
    var url = "/api/chat-v2/search?username=" + encodeURIComponent(q) + "&q=" + encodeURIComponent(q);
    api(url).then(function (j) {
      var user = j && (j.user || null);
      if (user && user.username) {
        box.innerHTML = "";
        var row = document.createElement("div"); row.className = "found";
        row.innerHTML = '<div class="avatar">' + esc(initials(user.name || user.username)) + '</div><div><strong>' + esc(user.name || user.username) + '</strong><br /><span class="hint">@' + esc(user.username || "") + '</span></div>';
        row.addEventListener("click", function () { clearSearchResult(); startChatWith(user); });
        box.appendChild(row);
        addSearchClearBtn(box);
      } else {
        box.innerHTML = '<span class="notfound">user not found</span>';
        addSearchClearBtn(box);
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
      // STALE-SNAPSHOT FIX (2026-12-06): the open thread + profile used
      // the conversation object from when the chat was opened, so new
      // members / DPs never appeared until the chat was closed and
      // reopened. Re-sync the open conversation from the fresh list.
      if (state.openConv) {
        var fresh = null;
        for (var i = 0; i < arr.length; i++) { if (String(arr[i].id) === String(state.openConv.id)) { fresh = arr[i]; break; } }
        if (fresh) {
          state.openConv = fresh;
          if ($("view-profile") && $("view-profile").classList.contains("active")) renderProfileMembers(fresh);
          if (isGroupConv(fresh) && $("thread-presence")) {
            var mnames = (fresh.members || []).map(function (m) { return m.name || m.username || "?"; });
            $("thread-presence").textContent = mnames.length ? mnames.slice(0, 4).join(", ") + (mnames.length > 4 ? ", +" + (mnames.length - 4) : "") : (fresh.bio || "Group");
          }
        }
      }
      renderChats();
    });
  }

  // ---------- send message / outbox (net-off queue, per user) ----------
  function sendMessage(c, payload, tmpId) {
    return apiPost("/api/chat-v2/conversations/" + encodeURIComponent(c.id) + "/messages", payload).then(function (j) {
      if (j) {
        // The POST already returns the real shaped message: swap it in
        // place of the optimistic tmp bubble instead of re-fetching the
        // whole thread (that round-trip is what made sends feel laggy).
        if (tmpId && state.openConv && String(state.openConv.id) === String(c.id) && state.threadMessages) {
          var replaced = false;
          state.threadMessages.forEach(function (m, i) { if (String(m.id) === String(tmpId)) { state.threadMessages[i] = j; replaced = true; } });
          if (!replaced && !state.threadMessages.some(function (m) { return String(m.id) === String(j.id); })) state.threadMessages.push(j);
          animateSentId = j.id;
          renderThread(c);
        } else { fetchThread(c); }
        refreshConversations(); return j;
      }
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
  var animateSentId = null;
  function sendText() {
    var c = state.openConv; if (!c) return;
    var inp = $("composer-input"); var text = inp.value.trim(); if (!text) return;
    inp.value = "";
    autoGrowComposer();
    updateComposerToggle();
    publishTyping("none"); // sent: the "typing..." indicator clears at once
    // Optimistic bubble (status "sent" = single grey tick) then re-fetch for the real tick.
    var rt = replyTarget ? replyTarget.id : null;
    var vo = nextViewOnce; nextViewOnce = false; $("send-vo-badge").classList.add("hidden");
    var tmpId = "tmp-" + uid();
    animateSentId = tmpId;
    state.threadMessages.push({ id: tmpId, conversationId: c.id, senderId: me && me.id, senderName: me && me.name, body: text, mediaType: "text", status: "sent", createdAt: new Date().toISOString(), replyTo: rt || undefined, viewOnce: vo || undefined });
    renderThread(c);
    clearReply();
    playSendSound();
    sendMessage(c, { body: text, replyTo: rt || undefined, viewOnce: vo || undefined }, tmpId);
  }
  function updateComposerToggle() {
    var hasText = $("composer-input").value.trim().length > 0;
    $("btn-send").classList.toggle("hidden", !hasText);
    $("btn-voice").classList.toggle("hidden", hasText);
  }
  // Multi-line auto-grow composer (2026-12-02): the textarea grows as lines
  // fill, up to ~5 lines (105px), then scrolls inside — WhatsApp-style.
  function autoGrowComposer() {
    var inp = $("composer-input"); if (!inp) return;
    inp.style.height = "auto";
    var max = 105;
    inp.style.height = Math.min(inp.scrollHeight, max) + "px";
    inp.style.overflowY = inp.scrollHeight > max ? "auto" : "hidden";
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
  function mapPendingNotif(p) { return { id: "p" + (p.id || p.refId || uid()), title: p.title || "New message", body: p.body || "", actorName: p.actorName || "", actorAvatar: p.actorAvatar || null, createdAt: p.createdAt || Date.now(), section: p.section || "chat-v2", refType: p.refType || "", refId: p.refId || null }; }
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
      // Foreground, different chat: soft receive sound + vibration (deduped by notif id).
      playReceiveSound("msg", "n" + String(n.id));
    });
  }
  function notifySystem(n) {
    // (2026-12-06) Group messages: title = GROUP name (n.title, set by the
    // server), body = "Sender: message". DMs/calls: title = sender name.
    var isGroupNotif = false;
    if (n.refType === "chat_v2_conversation" && n.refId) {
      var nConv = (state.conversations || []).filter(function (x) { return String(x.id) === String(n.refId); })[0];
      isGroupNotif = !!(nConv && isGroupConv(nConv));
    }
    var payload = { type: "notify", title: isGroupNotif ? (n.title || "Group") : (n.actorName ? n.actorName : (n.title || "A4CHAND V2")), body: n.body || n.title || "New message", tag: "a4cv2-" + String(n.id), conversationId: n.refId || n.conversationId || null, notificationId: n.id, url: "./index.html" };
    // Sender's DP (server field actorAvatar; null when the sender has no
    // DP): the service worker shows it as the notification icon.
    if (n.actorAvatar) payload.icon = n.actorAvatar;
    // Avatar URLs may be relative (/uploads/...) — absolutize against the
    // API origin so the icon actually loads in the worker / Notification.
    if (payload.icon && payload.icon.charAt(0) === "/") { try { payload.icon = new URL(payload.icon, location.origin).href; } catch (e) {} }
    if (payload.icon) payload.actorAvatar = payload.icon;
    try {
      if (navigator.serviceWorker && navigator.serviceWorker.controller) navigator.serviceWorker.controller.postMessage(payload);
    } catch (e) {}
    try {
      if ("Notification" in window && Notification.permission === "granted" && !navigator.serviceWorker.controller) {
        var opts = { body: payload.body, tag: payload.tag };
        if (n.actorAvatar) opts.icon = n.actorAvatar;
        if (opts.icon && opts.icon.charAt(0) === "/") { try { opts.icon = new URL(opts.icon, location.origin).href; } catch (e) {} }
        var nn = new Notification(payload.title, opts);
        // Tap the notification -> Chat V2 HOME (chat list), never a chat.
        nn.onclick = function () { try { window.focus(); } catch (e) {} goHome(); try { nn.close(); } catch (e) {} };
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
  var appliedIce = 0, remoteDescSet = false, remoteDescReady = false, pendingIce = [], pendingOutIce = [], incomingShownId = null;
  function renderCalls() {
    var list = $("call-list"); list.innerHTML = "";
    var calls = state.calls;
    $("call-list-empty").classList.toggle("hidden", calls.length > 0);
    var missed = calls.filter(function (x) { return x.status === "missed"; }).length;
    var tb = $("tab-badge-calls"); tb.textContent = missed > 99 ? "99+" : String(missed); tb.classList.toggle("hidden", missed === 0);
    // Recent contacts (from chats): tap to call back.
    var rec = $("call-recent-contacts"); if (rec) {
      rec.innerHTML = "";
      state.conversations.slice(0, 6).forEach(function (c) {
        var chip = document.createElement("button");
        chip.type = "button"; chip.className = "call-contact-chip";
        chip.innerHTML = '<span class="avatar sm">' + esc(initials(displayName(c))) + "</span>" + esc(displayName(c));
        chip.addEventListener("click", function () { openChat(c); });
        rec.appendChild(chip);
      });
    }
    calls.slice().reverse().forEach(function (cl) {
      var row = document.createElement("div"); row.className = "call-row";
      var peer = cl.peerName || cl.peer || cl.callerName || "?";
      var isMissed = cl.status === "missed";
      var isOut = cl.callerId && me && String(cl.callerId) === String(me.id);
      row.innerHTML = '<div class="avatar">' + esc(initials(peer)) + '</div>' +
        '<div class="chat-meta"><div class="chat-top"><span class="chat-name">' + esc(peer) + '</span>' +
        '<span class="call-when">' + esc(fmtDateTime(cl.createdAt || cl.at)) + "</span></div>" +
        '<div class="chat-prev"><span class="' + (isMissed ? "missed" : "answered") + '">' +
        (isMissed ? "✕ Missed " : (isOut ? "↗ Outgoing " : "↙ Incoming ")) + esc(cl.kind || "audio") + " call</span></div></div>" +
        '<button type="button" class="call-back-btn" aria-label="Call back">' + (cl.kind === "video" ? "🎥" : "📞") + "</button>";
      // Tap a row to call back (find the conversation, else search by name).
      row.addEventListener("click", function () {
        var conv = (state.conversations || []).filter(function (c) { return String(c.id) === String(cl.conversationId); })[0];
        if (conv) { openChat(conv); startCall(conv, cl.kind === "video" ? "video" : "audio"); }
        else showModal("Call back", "<p>Open " + esc(peer) + " from your chats first, then tap the call button.</p>", "OK");
      });
      list.appendChild(row);
    });
  }
  // ---------- Communities tab: the user's groups (never blank) ----------
  function renderCommunity() {
    var list = $("community-list"); if (!list) return;
    list.innerHTML = "";
    var groups = state.conversations.filter(function (c) { return isGroupConv(c); });
    var empty = $("community-empty");
    if (empty) empty.classList.toggle("hidden", groups.length > 0);
    groups.forEach(function (c) {
      var row = document.createElement("div"); row.className = "chat-row";
      var count = (c.members && c.members.length) || "";
      row.innerHTML = '<div class="avatar group">' + (c.dpUrl ? '<img src="' + esc(c.dpUrl) + '" alt="" />' : esc(initials(displayName(c)))) + '</div>' +
        '<div class="chat-meta"><div class="chat-top"><span class="chat-name">' + esc(displayName(c)) + '</span>' +
        '<span class="chat-time">' + esc(c.members ? count + " members" : "") + "</span></div>" +
        '<div class="chat-prev">' + esc(c.bio || "Group") + "</div></div>";
      row.addEventListener("click", function () { openChat(c); });
      list.appendChild(row);
    });
    iconizeUI(["#call-list .call-back-btn"]);
  }
  function fetchCalls() {
    api("/api/chat-v2/calls").then(function (j) {
      if (j) { state.calls = Array.isArray(j) ? j : (j.calls || []); if (state.tab === "calls") renderCalls(); }
    });
  }
  function makeCallPc(kind) {
    var peer = new RTCPeerConnection(STUN);
    peer.onicecandidate = function (ev) {
      if (!ev.candidate || !activeCall) return;
      // The caller's id is only known once the invite resolves; candidates
      // gathered before that were silently dropped (no media path). Queue
      // them and flush once the id exists (startCall does the flush).
      if (activeCall.id) apiPost("/api/chat-v2/calls/" + encodeURIComponent(activeCall.id) + "/ice", { candidate: ev.candidate });
      else pendingOutIce.push(ev.candidate);
    };
    // "Connected" ONLY when ICE media is actually flowing — never on
    // signalling "answered" alone (that only means the other side picked up).
    peer.oniceconnectionstatechange = function () {
      if (!activeCall) return;
      var st = peer.iceConnectionState;
      if (st === "connected" || st === "completed") {
        activeCall.mediaConnected = true;
        stopRingtone();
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
      if (sig.status === "declined" || sig.status === "ended") { endCall(true); return; }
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
        stopRingtone();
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
    startRingtone();
  }
  function answerCall(call) {
    var kind = call.kind || "audio";
    var peerName = call.callerName || "Incoming call";
    incomingCall = null; incomingShownId = null;
    stopRingtone();
    var overlay = $("call-overlay"); overlay.classList.remove("hidden");
    $("call-avatar").textContent = initials(peerName);
    $("call-name").textContent = peerName;
    $("call-state").textContent = "Connecting…";
    $("call-accept").classList.add("hidden"); $("call-decline").classList.add("hidden"); $("call-end").classList.remove("hidden");
    setCallShareVisible(call && call.kind === "video");
    var conv = null;
    state.conversations.forEach(function (c) { if (String(c.id) === String(call.conversationId)) conv = c; });
    activeCall = { conv: conv || { id: call.conversationId }, kind: kind, started: Date.now(), id: call.id, answered: true, role: "callee" };
    appliedIce = 0; remoteDescSet = false; remoteDescReady = false; pendingIce = []; pendingOutIce = []; remoteStream = null;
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
    startRingtone();
    $("call-accept").classList.add("hidden"); $("call-decline").classList.add("hidden"); $("call-end").classList.remove("hidden");
    setCallShareVisible(kind === "video");
    $("call-remote-video").classList.add("hidden"); $("call-local-video").classList.add("hidden");
    var started = Date.now();
    activeCall = { conv: conv, kind: kind, started: started, id: null, answered: false, role: "caller" };
    appliedIce = 0; remoteDescSet = false; remoteDescReady = false; pendingIce = []; pendingOutIce = []; remoteStream = null;
    // Invite via the backend with conversationId (not peer name). The id is
    // stored the moment the invite resolves so ICE candidates gathered
    // during createOffer are posted, not dropped for want of an id.
    var invite = apiPost("/api/chat-v2/calls", { conversationId: conv.id, kind: kind }).then(function (j) { var id = j && (j.id || j.callId); if (activeCall) activeCall.id = id || null; return id; });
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
      if (activeCall.id && pendingOutIce.length) { var q = pendingOutIce; pendingOutIce = []; q.forEach(function (cand) { apiPost("/api/chat-v2/calls/" + encodeURIComponent(activeCall.id) + "/ice", { candidate: cand }); }); }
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
  // ---------- screen share during a video call ----------
  // getDisplayMedia swaps the outgoing camera track for the screen track
  // on the live peer connection; stopping restores the camera. In the
  // APK WebView getDisplayMedia is usually missing — then this says so
  // instead of pretending to work.
  var screenStream = null, cameraVideoTrack = null;
  function setCallShareVisible(show) { var b = $("call-share"); if (b) b.classList.toggle("hidden", !show); }
  function toggleScreenShare() {
    if (!activeCall || !pc) { showModal("Screen share", "<p>Start a video call first.</p>", "OK"); return; }
    if (screenStream) { stopScreenShare(false); return; }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      showModal("Screen share", "<p>Screen share is not supported inside this WebView. Open Chat V2 in Chrome to share your screen.</p>", "OK");
      return;
    }
    navigator.mediaDevices.getDisplayMedia({ video: true, audio: false }).then(function (stream) {
      var track = stream.getVideoTracks()[0];
      if (!track) return;
      var sender = pc.getSenders().filter(function (x) { return x.track && x.track.kind === "video"; })[0];
      if (!sender) { stream.getTracks().forEach(function (t) { t.stop(); }); showModal("Screen share", "<p>No video track to replace — start a video call first.</p>", "OK"); return; }
      cameraVideoTrack = sender.track;
      sender.replaceTrack(track).then(function () {
        screenStream = stream;
        var lv = $("call-local-video");
        if (lv) { lv.srcObject = stream; lv.classList.remove("hidden"); }
        var b = $("call-share"); if (b) b.textContent = "⏹ Stop sharing";
        track.onended = function () { stopScreenShare(false); };
      });
    }).catch(function () { /* user cancelled the screen picker */ });
  }
  function stopScreenShare(silent) {
    if (screenStream) { screenStream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} }); screenStream = null; }
    if (pc && cameraVideoTrack) {
      var sender = pc.getSenders().filter(function (x) { return x.track && x.track.kind === "video"; })[0];
      if (sender) { try { sender.replaceTrack(cameraVideoTrack); } catch (e) {} }
      cameraVideoTrack = null;
    }
    var lv = $("call-local-video");
    if (lv && localStream) lv.srcObject = localStream;
    var b = $("call-share"); if (b) b.innerHTML = svgIcon("monitor") + " Share screen";
  }
  function endCall(missed) {
    stopRingtone();
    if (callTimer) clearInterval(callTimer); callTimer = null;
    if (signalTimer) clearInterval(signalTimer); signalTimer = null;
    if (screenStream) stopScreenShare(true);
    setCallShareVisible(false);
    if (pc) { try { pc.close(); } catch (e) {} pc = null; }
    if (localStream) { localStream.getTracks().forEach(function (t) { t.stop(); }); localStream = null; }
    if (remoteStream) { remoteStream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} }); remoteStream = null; }
    var ra = $("call-remote-audio");
    if (ra) { try { ra.pause(); } catch (e) {} try { ra.srcObject = null; } catch (e) {} ra.removeAttribute("src"); }
    var rv = $("call-remote-video");
    if (rv) { try { rv.pause(); } catch (e) {} try { rv.srcObject = null; } catch (e) {} rv.classList.add("hidden"); }
    pendingIce = []; remoteDescReady = false; remoteDescSet = false; appliedIce = 0;
    if (activeCall) {
      // Hangup must reach the other side: an answered call ends as
      // "ended" (pollSignal ends on it), never "answered" again (which
      // changed nothing, so the other side's screen never closed).
      // endedAt is always stamped so a ringing invite also stops ringing
      // on the callee's side at once instead of lingering ~60s.
      if (activeCall.id) apiPatch("/api/chat-v2/calls/" + encodeURIComponent(activeCall.id), { status: activeCall.answered ? "ended" : (missed ? "missed" : "declined"), endedAt: new Date().toISOString() });
      activeCall = null;
    }
    incomingCall = null; incomingShownId = null;
    $("call-overlay").classList.add("hidden");
    fetchCalls();
  }

  // ---------- updates: status (24h, caption-only) + channels ----------
  // ---------- Status / Updates: vertical list, green rings, view more ----------
  var statusItems = [], statusShowAll = false;
  function renderUpdates() {
    api("/api/chat-v2/status").then(function (j) {
      var items = Array.isArray(j) ? j : (j && j.status) || [];
      var now = Date.now();
      statusItems = items.filter(function (s) { return now - new Date(s.createdAt || s.at || s.expiresAt).getTime() < 86400000; });
      renderStatusList();
    });
    var isAdmin = !!(me && me.isMainAdmin); // server decides (GET /me); no email fallback
    $("channel-admin-box").classList.toggle("hidden", !isAdmin);
    renderChannels(false);
  }
  function renderStatusList() {
    var list = $("status-list"); if (!list) return;
    list.innerHTML = "";
    var shown = statusShowAll ? statusItems : statusItems.slice(0, 5);
    shown.forEach(function (s) {
      var d = document.createElement("div"); d.className = "status-item";
      var name = s.name || s.username || "?";
      var when = s.createdAt || s.at;
      d.innerHTML = '<div class="avatar status-ring">' + (s.dpUrl ? '<img src="' + esc(s.dpUrl) + '" alt="" />' : esc(initials(name))) + '</div>' +
        '<div class="status-meta"><strong>' + esc(name) + "</strong><span>" + esc(fmtTime(when)) + "</span></div>";
      d.addEventListener("click", function () { openStatusViewer(s); });
      list.appendChild(d);
    });
    var vm = $("status-view-more");
    if (vm) {
      vm.classList.toggle("hidden", statusItems.length <= 5);
      vm.textContent = statusShowAll ? "Show less" : "View more (" + (statusItems.length - 5) + " more)";
    }
    var empty = $("status-empty");
    if (empty) empty.classList.toggle("hidden", statusItems.length > 0);
  }
  function openStatusViewer(s) {
    var body = $("status-viewer-body"); body.innerHTML = "";
    if (s.mediaUrl) {
      if (/\.(mp4|webm|mov)$/i.test(s.mediaUrl)) {
        var v = document.createElement("video");
        v.src = s.mediaUrl; v.controls = true; v.autoplay = true; v.playsInline = true;
        body.appendChild(v);
      } else {
        var im = document.createElement("img");
        im.src = s.mediaUrl; im.alt = "";
        body.appendChild(im);
      }
    }
    if (s.caption) { var p = document.createElement("p"); p.className = "status-viewer-cap"; p.textContent = s.caption; body.appendChild(p); }
    $("status-viewer-name").textContent = s.name || s.username || "?";
    $("status-viewer-time").textContent = fmtTime(s.createdAt || s.at);
    $("status-viewer").classList.remove("hidden");
    pushOverlayState();
  }
  function closeStatusViewer() {
    if ($("status-viewer").classList.contains("hidden")) return;
    var v = $("status-viewer-body").querySelector("video");
    if (v) { try { v.pause(); } catch (e) {} }
    $("status-viewer").classList.add("hidden");
    $("status-viewer-body").innerHTML = "";
    consumeOverlayState();
  }
  // Post a status (photo / video / text) — 24h expiry is server-side.
  function postStatus() {
    var file = $("status-file").files && $("status-file").files[0];
    var caption = $("status-caption").value.trim();
    var note = $("status-note");
    var done = function (mediaUrl) {
      if (!mediaUrl && !caption) { note.textContent = "Add a photo/video or write some text."; return; }
      apiPost("/api/chat-v2/status", { caption: caption || undefined, mediaUrl: mediaUrl || undefined }).then(function (res) {
        if (!res) { note.textContent = "Could not post — the server did not answer."; return; }
        hideSheets();
        $("status-caption").value = ""; $("status-file").value = "";
        renderUpdates();
      });
    };
    if (file) { note.textContent = "Uploading…"; apiUpload(file).then(function (up) { done(up ? up.url : null); }); }
    else done(null);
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
    if (window.__reactMode) { window.__reactMode = false; hideSheets(); selReact(e); return; }
    var inp = $("composer-input"); inp.value += e; inp.focus();
    autoGrowComposer();
    updateComposerToggle();
    if (!$("emoji-sheet").classList.contains("hidden")) hideSheets();
  }

  // ===== In-app camera (WhatsApp-style) — CAMERA-BLOCK-START =====
  // Composer camera button opens a real in-app camera (getUserMedia):
  // live preview, flash, flip, Photo/Video, gallery strip + Recents grid
  // with multi-select, and a media editor (rotate / crop / text / draw /
  // sticker) before sending. If the camera is unavailable (e.g. APK
  // WebView without getUserMedia) it falls back to the native file picker
  // instead of hanging on a black screen.
  var camStream = null, camFacing = "environment", camMode = "photo", camFlashOn = false;
  var camBound = false, camScreenOpen = false, camGridOpen = false, camEditOpen = false;
  var camRec = null; // {rec, chunks, start, timer}
  var camItems = [], camCurrent = 0, camTool = "move";
  var camEditViewOnce = false; // one-time toggle on the media edit/send screen
  var camTextColor = "#ffffff", camPendingTextPoint = null;
  var camGridSel = [];
  var CAM_FILTERS = [
    { name: "Normal", css: "none" },
    { name: "Warm", css: "sepia(.45) saturate(1.4)" },
    { name: "Cool", css: "saturate(1.2) hue-rotate(160deg)" },
    { name: "B&W", css: "grayscale(1)" },
    { name: "Bright", css: "contrast(1.15) brightness(1.12)" }
  ];
  var camFilterIdx = 0;

  // ---------- send-time upload animation (WhatsApp-style ring) ----------
  // state.uploads: [{id, thumbs:[dataUrl|""], total, loaded, frac, cancelled, xhr}]
  // renderThread appends one bubble per job at the end of the thread; the
  // ring fills with REAL upload bytes (bigger file = slower fill), X cancels.
  function uploadRingSvg(frac) {
    var C = 2 * Math.PI * 26;
    var off = C * (1 - Math.max(0, Math.min(1, frac || 0)));
    return '<svg class="up-ring" viewBox="0 0 60 60"><circle cx="30" cy="30" r="26" class="up-ring-bg"/><circle cx="30" cy="30" r="26" class="up-ring-fg" stroke-dasharray="' + C.toFixed(1) + '" stroke-dashoffset="' + off.toFixed(1) + '"/></svg>';
  }
  function uploadBubbleNode(job) {
    var d = document.createElement("div");
    d.className = "msg out media-msg uploading";
    d.dataset.upid = job.id;
    var tiles = "";
    job.thumbs.slice(0, 4).forEach(function (t, i) {
      var extra = (i === 3 && job.thumbs.length > 4) ? '<span class="up-more">+' + (job.thumbs.length - 4) + '</span>' : "";
      if (t) tiles += '<div class="up-tile"><img src="' + t + '" alt="" />' + extra + '</div>';
      else tiles += '<div class="up-tile up-video-tile">' + svgIcon("video") + extra + '</div>';
    });
    var pct = Math.round((job.frac || 0) * 100);
    d.innerHTML = '<div class="up-grid' + (job.thumbs.length <= 1 ? " single" : "") + '">' + tiles + '<div class="up-overlay">' + uploadRingSvg(job.frac) + '<button class="up-cancel" type="button" data-up-cancel="' + job.id + '" aria-label="Cancel upload">✕</button></div></div>'
      + '<span class="msg-time">Uploading… ' + pct + '%</span>';
    var x = d.querySelector("[data-up-cancel]");
    if (x) x.addEventListener("click", function (ev) { ev.stopPropagation(); cancelUpload(job.id); });
    return d;
  }
  function updateUploadRing(job) {
    var node = document.querySelector('[data-upid="' + job.id + '"]');
    if (!node) return;
    var pct = Math.round((job.frac || 0) * 100);
    var ring = node.querySelector(".up-ring-fg");
    if (ring) { var C = 2 * Math.PI * 26; ring.setAttribute("stroke-dashoffset", (C * (1 - Math.max(0, Math.min(1, job.frac || 0)))).toFixed(1)); }
    var t = node.querySelector(".msg-time"); if (t) t.textContent = "Uploading… " + pct + "%";
  }
  function cancelUpload(id) {
    var jobs = state.uploads || [];
    var job = null;
    jobs.forEach(function (j) { if (j.id === id) job = j; });
    if (!job) return;
    job.cancelled = true;
    if (job.xhr) { try { job.xhr.abort(); } catch (e) {} }
    state.uploads = jobs.filter(function (j) { return j.id !== id; });
    if (state.openConv) renderThread(state.openConv);
  }
  // Upload files one by one; one temp bubble with the progress ring.
  // opts: {caption, viewOnce, replyTo, durationSec}. Resolves when done.
  function sendMediaFiles(files, opts) {
    var c = state.openConv; if (!c || !files || !files.length) return Promise.resolve(false);
    opts = opts || {};
    var caption = (opts.caption || "").trim();
    var total = 0; files.forEach(function (f) { total += f.size || 0; });
    var job = { id: "up-" + uid(), thumbs: [], total: total, loaded: 0, frac: 0, cancelled: false, xhr: null };
    var thumbJobs = files.slice(0, 4).map(function (f) {
      return new Promise(function (res) {
        if (/image/i.test(f.type)) { var r = new FileReader(); r.onload = function () { res(r.result); }; r.onerror = function () { res(""); }; r.readAsDataURL(f); }
        else res("");
      });
    });
    return Promise.all(thumbJobs).then(function (thumbs) {
      job.thumbs = thumbs;
      state.uploads = state.uploads || [];
      state.uploads.push(job);
      if (state.openConv) renderThread(state.openConv);
      var sentBytes = 0, idx = 0;
      var step = function () {
        if (job.cancelled) return Promise.resolve(false);
        if (idx >= files.length) {
          state.uploads = (state.uploads || []).filter(function (j) { return j.id !== job.id; });
          if (state.openConv) fetchThread(state.openConv);
          return Promise.resolve(true);
        }
        var f = files[idx]; idx++;
        if (f.size > CHATV2_MAX_UPLOAD) {
          state.uploads = (state.uploads || []).filter(function (j) { return j.id !== job.id; });
          if (state.openConv) renderThread(state.openConv);
          showModal("Send media", "<p>This file is " + esc(fmtMB(f.size)) + " — the limit is 15 MB.</p>", "OK");
          return Promise.resolve(false);
        }
        var isVideo = /video/i.test(f.type);
        return apiUpload(f, function (loaded) {
          job.loaded = sentBytes + loaded; job.frac = job.total > 0 ? job.loaded / job.total : 0;
          updateUploadRing(job);
        }, function (xhr) { job.xhr = xhr; }).then(function (up) {
          job.xhr = null;
          if (job.cancelled) return false;
          if (!up) {
            state.uploads = (state.uploads || []).filter(function (j) { return j.id !== job.id; });
            if (state.openConv) renderThread(state.openConv);
            showModal("Send media", "<p>Upload failed — " + esc(apiUploadLastError || "check your connection and try again.") + "</p>", "OK");
            return false;
          }
          sentBytes += f.size;
          job.loaded = sentBytes; job.frac = job.total > 0 ? sentBytes / job.total : 0;
          updateUploadRing(job);
          var rt = opts.replyTo || (replyTarget ? replyTarget.id : null);
          if (idx === 1) clearReply();
          sendMessage(c, {
            body: (idx === 1) ? caption : "",  // FILENAME FIX (2026-12-02): never store the file name as the body — no caption means NO text at all
            mediaType: isVideo ? "video" : "image",
            mediaUrl: up.url,
            mediaSize: up.size || f.size,
            viewOnce: !!opts.viewOnce,
            durationSec: opts.durationSec || undefined,
            replyTo: rt || undefined
          });
          return step();
        });
      };
      return step();
    });
  }

  // ---------- in-app camera ----------
  function camStopStream() { if (camStream) { camStream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} }); camStream = null; } }
  function camShow(id) { $(id).classList.remove("hidden"); }
  function camHide(id) { $(id).classList.add("hidden"); }
  function camApplyFilter() { var v = $("cam-video"); if (v) v.style.filter = CAM_FILTERS[camFilterIdx].css; }
  function openInAppCamera() {
    var c = state.openConv;
    if (!c) { showModal("Camera", "<p>Open a chat first, then tap the camera.</p>", "OK"); return; }
    bindCamUI();
    // No getUserMedia at all (old WebView / insecure context): fall back to
    // the native picker instead of hanging on a black screen.
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { handleAttachCameraFallback(); return; }
    if (camScreenOpen) return;
    camShow("cam-screen"); camScreenOpen = true; pushOverlayState();
    camBuildStrip();
    requestMedia({ video: { facingMode: camFacing }, audio: true }, "Camera", function () { openInAppCamera(); }).then(function (stream) {
      camStream = stream;
      var v = $("cam-video");
      v.srcObject = stream;
      v.classList.toggle("mirror", camFacing === "user");
      camApplyFilter();
    }).catch(function () {
      // requestMedia already showed the permission sheet; close the camera
      // screen so the sheet is visible instead of a black screen.
      closeCamera();
    });
  }
  function handleAttachCameraFallback() {
    var fi = $("file-input");
    fi.accept = "image/*,video/*"; fi.setAttribute("capture", "environment"); fi.removeAttribute("multiple");
    fi.onchange = function () {
      var f = fi.files && fi.files[0]; if (!f) return;
      var isVideo = /video/i.test(f.type);
      if (isVideo || /image/i.test(f.type)) {
        var r = new FileReader();
        r.onload = function () { openCamEdit([{ file: f, kind: isVideo ? "video" : "image", dataUrl: r.result }]); };
        r.readAsDataURL(f);
      }
      fi.value = "";
    };
    fi.click();
  }
  function closeCamera() {
    if (!camScreenOpen) return;
    camStopStream();
    if (camRec) camStopRec(true);
    camHide("cam-screen"); camScreenOpen = false;
    consumeOverlayState();
  }
  function camThreadMedia() {
    return (state.threadMessages || []).filter(function (m) { return m.mediaUrl && (m.mediaType === "image" || m.mediaType === "photo" || m.mediaType === "video"); }).slice(-24);
  }
  function camBuildStrip() {
    var strip = $("cam-strip"); strip.innerHTML = "";
    camThreadMedia().slice(-10).forEach(function (m) {
      var t = document.createElement("div"); t.className = "cam-thumb";
      var src = mediaBlobCache[m.id] || m.mediaUrl;
      if (m.mediaType === "video") t.innerHTML = '<span class="cam-thumb-play">' + svgIcon("play") + '</span>';
      else t.innerHTML = '<img src="' + esc(src) + '" alt="" />';
      t.addEventListener("click", function () { camPickThreadMedia(m); });
      strip.appendChild(t);
    });
  }
  function camPickThreadMedia(m) {
    downloadWithProgress(m.mediaUrl, function () {}).then(function (blob) {
      if (!blob) { showModal("Gallery", "<p>Could not load that photo/video.</p>", "OK"); return; }
      var kind = (m.mediaType === "video") ? "video" : "image";
      var file = new File([blob], fileNameOf(m) || ("media-" + Date.now()), { type: blob.type || (kind === "video" ? "video/mp4" : "image/jpeg") });
      var r = new FileReader();
      r.onload = function () { closeCamera(); openCamEdit([{ file: file, kind: kind, dataUrl: r.result }]); };
      r.readAsDataURL(file);
    }).catch(function () { showModal("Gallery", "<p>Could not load that photo/video.</p>", "OK"); });
  }
  function camFlip() {
    camFacing = camFacing === "environment" ? "user" : "environment";
    if (!camStream) return;
    camStopStream();
    requestMedia({ video: { facingMode: camFacing }, audio: true }, "Camera", function () { openInAppCamera(); }).then(function (s) {
      camStream = s;
      var v = $("cam-video");
      v.srcObject = s; v.classList.toggle("mirror", camFacing === "user");
      camApplyFilter();
    }).catch(function () { closeCamera(); });
  }
  function camToggleFlash() {
    camFlashOn = !camFlashOn;
    var b = $("cam-flash"); if (b) b.classList.toggle("on", camFlashOn);
    try {
      var tr = camStream && camStream.getVideoTracks()[0];
      if (tr && tr.applyConstraints) tr.applyConstraints({ advanced: [{ torch: camFlashOn }] }).catch(function () {});
    } catch (e) {}
  }
  function camCycleFilter() {
    camFilterIdx = (camFilterIdx + 1) % CAM_FILTERS.length;
    camApplyFilter();
    var n = $("cam-filter-name");
    if (n) {
      n.textContent = CAM_FILTERS[camFilterIdx].name;
      n.classList.remove("hidden");
      clearTimeout(n._t);
      n._t = setTimeout(function () { n.classList.add("hidden"); }, 1200);
    }
  }
  function camSetMode(mode) {
    camMode = mode;
    $("cam-mode-photo").classList.toggle("active", mode === "photo");
    $("cam-mode-video").classList.toggle("active", mode === "video");
    $("cam-shutter").setAttribute("aria-label", mode === "photo" ? "Take photo" : "Hold to record video");
  }
  var camShutterHeld = false, camShutterTimer = null;
  function camShutterDown() {
    if (!camStream || camRec) return;
    if (camMode === "photo") { camTakePhoto(); return; }
    camShutterHeld = true;
    camShutterTimer = setTimeout(function () { if (camShutterHeld) camStartRec(); }, 250);
  }
  function camShutterUp() {
    camShutterHeld = false;
    if (camShutterTimer) { clearTimeout(camShutterTimer); camShutterTimer = null; }
    if (camRec) camStopRec(false);
  }
  function camTakePhoto() {
    var v = $("cam-video"); if (!v || !v.videoWidth) return;
    var cv = document.createElement("canvas");
    cv.width = v.videoWidth; cv.height = v.videoHeight;
    var cx = cv.getContext("2d");
    if (camFacing === "user") { cx.translate(cv.width, 0); cx.scale(-1, 1); }
    try { cx.filter = CAM_FILTERS[camFilterIdx].css; } catch (e) {}
    cx.drawImage(v, 0, 0);
    var url = cv.toDataURL("image/jpeg", 0.92);
    cv.toBlob(function (blob) {
      if (!blob) return;
      var file = new File([blob], "photo-" + Date.now() + ".jpg", { type: "image/jpeg" });
      closeCamera();
      openCamEdit([{ file: file, kind: "image", dataUrl: url }]);
    }, "image/jpeg", 0.92);
  }
  function camPickVideoMime() {
    if (!window.MediaRecorder || !MediaRecorder.isTypeSupported) return "";
    if (MediaRecorder.isTypeSupported("video/mp4")) return "video/mp4";
    if (MediaRecorder.isTypeSupported("video/webm;codecs=vp9,opus")) return "video/webm;codecs=vp9,opus";
    if (MediaRecorder.isTypeSupported("video/webm")) return "video/webm";
    return "";
  }
  function camStartRec() {
    if (!camStream || camRec) return;
    if (!window.MediaRecorder) { showModal("Video", "<p>Video recording is not supported in this browser.</p>", "OK"); return; }
    var mime = camPickVideoMime();
    var rec;
    try { rec = mime ? new MediaRecorder(camStream, { mimeType: mime }) : new MediaRecorder(camStream); }
    catch (e) { showModal("Video", "<p>Video recording could not start.</p>", "OK"); return; }
    var chunks = [];
    rec.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
    rec.onstop = function () {
      if (!chunks.length) return; // cancelled: nothing to send
      var type = (rec.mimeType || "video/webm").split(";")[0];
      var blob = new Blob(chunks, { type: type });
      var ext = type.indexOf("mp4") >= 0 ? ".mp4" : ".webm";
      var file = new File([blob], "video-" + Date.now() + ext, { type: type });
      var url = URL.createObjectURL(blob);
      closeCamera();
      openCamEdit([{ file: file, kind: "video", dataUrl: url }]);
    };
    rec.start(250);
    var start = Date.now();
    camRec = { rec: rec, chunks: chunks, start: start, timer: null };
    $("cam-rec").classList.remove("hidden");
    $("cam-shutter").classList.add("recording");
    camRec.timer = setInterval(function () {
      var s = Math.floor((Date.now() - start) / 1000);
      $("cam-rec-time").textContent = Math.floor(s / 60) + ":" + pad(s % 60);
      if (s >= 60) camStopRec(false);
    }, 250);
  }
  function camStopRec(cancel) {
    if (!camRec) return;
    var r = camRec; camRec = null;
    if (r.timer) clearInterval(r.timer);
    $("cam-rec").classList.add("hidden");
    $("cam-shutter").classList.remove("recording");
    if (cancel) r.chunks.length = 0; // onstop then sees nothing and skips
    try { if (r.rec.state !== "inactive") r.rec.stop(); } catch (e) {}
  }

  // ---------- Recents grid (multi-select) ----------
  function camOpenGrid() {
    bindCamUI();
    camGridSel = [];
    camRenderGrid();
    if (camGridOpen) return;
    camShow("cam-grid"); camGridOpen = true; pushOverlayState();
  }
  function closeCamGrid() {
    if (!camGridOpen) return;
    camHide("cam-grid"); camGridOpen = false;
    consumeOverlayState();
  }
  function camRenderGrid() {
    var body = $("cam-grid-body"); body.innerHTML = "";
    var dev = document.createElement("div");
    dev.className = "cam-grid-tile cam-grid-device";
    dev.innerHTML = '<span class="cam-grid-dev-ico">' + svgIcon("image") + '</span><span>Device</span>';
    dev.addEventListener("click", function () { $("cam-gallery-input").click(); });
    body.appendChild(dev);
    camThreadMedia().forEach(function (m) {
      var t = document.createElement("div");
      t.className = "cam-grid-tile"; t.dataset.mid = String(m.id);
      var src = mediaBlobCache[m.id] || m.mediaUrl;
      t.innerHTML = (m.mediaType === "video" ? '<span class="cam-grid-play">' + svgIcon("play") + '</span>' : "") + '<img src="' + esc(src) + '" alt="" /><span class="cam-grid-num hidden"></span>';
      t.addEventListener("click", function () { camGridToggle(m, t); });
      body.appendChild(t);
    });
    camGridUpdateSend();
  }
  function camGridToggle(m, tile) {
    var i = camGridSel.indexOf(m);
    if (i >= 0) { camGridSel.splice(i, 1); tile.classList.remove("sel"); }
    else { camGridSel.push(m); tile.classList.add("sel"); }
    var order = {};
    camGridSel.forEach(function (mm, k) { order[String(mm.id)] = k + 1; });
    document.querySelectorAll("#cam-grid-body .cam-grid-tile").forEach(function (t) {
      var n = t.querySelector(".cam-grid-num");
      if (!n) return;
      var num = order[t.dataset.mid];
      if (num) { n.textContent = String(num); n.classList.remove("hidden"); }
      else n.classList.add("hidden");
    });
    camGridUpdateSend();
  }
  function camGridUpdateSend() {
    $("cam-grid-count").textContent = String(camGridSel.length);
    $("cam-grid-send").classList.toggle("hidden", camGridSel.length === 0);
  }
  function camGridSend() {
    var sel = camGridSel.slice();
    if (!sel.length) return;
    closeCamGrid();
    var jobs = sel.map(function (m) {
      return downloadWithProgress(m.mediaUrl, function () {}).then(function (blob) {
        if (!blob) return null;
        var kind = (m.mediaType === "video") ? "video" : "image";
        return new File([blob], fileNameOf(m) || ("media-" + Date.now()), { type: blob.type || (kind === "video" ? "video/mp4" : "image/jpeg") });
      }).catch(function () { return null; });
    });
    Promise.all(jobs).then(function (files) {
      files = files.filter(Boolean);
      if (!files.length) { showModal("Send", "<p>Could not load the selected media.</p>", "OK"); return; }
      sendMediaFiles(files, {});
    });
  }
  function camDevicePicked(files) {
    var arr = [];
    for (var i = 0; i < (files || []).length; i++) arr.push(files[i]);
    if (!arr.length) return;
    var media = arr.filter(function (f) { return /image|video/i.test(f.type); });
    if (!media.length) { showModal("Gallery", "<p>Pick a photo or video.</p>", "OK"); return; }
    var reads = media.map(function (f) {
      return new Promise(function (res) {
        var r = new FileReader();
        r.onload = function () { res({ file: f, kind: /video/i.test(f.type) ? "video" : "image", dataUrl: r.result }); };
        r.onerror = function () { res(null); };
        r.readAsDataURL(f);
      });
    });
    Promise.all(reads).then(function (items) {
      items = items.filter(Boolean);
      if (!items.length) return;
      closeCamGrid(); closeCamera();
      openCamEdit(items);
    });
  }

  // ---------- media editor ----------
  function camMakeItem(raw) {
    return { id: uid(), file: raw.file, kind: raw.kind, dataUrl: raw.dataUrl, rotation: 0, crop: { s: 1, dx: 0, dy: 0 }, texts: [], draws: [], stickers: [], img: null, imgLoaded: false, _rect: null };
  }
  function openCamEdit(rawItems) {
    var c = state.openConv;
    if (!c) { showModal("Send media", "<p>Open a chat first.</p>", "OK"); return; }
    bindCamUI();
    camItems = rawItems.map(camMakeItem);
    camCurrent = 0; camTool = "move";
    camShow("cam-edit"); camEditOpen = true; pushOverlayState();
    camRenderFilm();
    $("cam-edit-caption").value = "";
    camEditViewOnce = false; var voB = $("cam-edit-vo"); if (voB) voB.classList.remove("on");
    $("cam-edit-textrow").classList.add("hidden");
    $("cam-edit-hint").classList.add("hidden");
    camLoadCurrent();
    camSetTool("move");
  }
  function closeCamEdit() {
    if (!camEditOpen) return;
    camHide("cam-edit"); camEditOpen = false;
    var v = $("cam-edit-video");
    if (v) { try { v.pause(); } catch (e) {} v.removeAttribute("src"); try { v.load(); } catch (e) {} }
    consumeOverlayState();
  }
  function camCurrentItem() { return camItems[camCurrent]; }
  function camRenderFilm() {
    var film = $("cam-edit-film"); film.innerHTML = "";
    camItems.forEach(function (it, i) {
      var t = document.createElement("div");
      t.className = "cam-thumb" + (i === camCurrent ? " active" : "");
      t.innerHTML = it.kind === "video" ? '<span class="cam-thumb-play">' + svgIcon("play") + '</span>' : '<img src="' + esc(it.dataUrl) + '" alt="" />';
      t.addEventListener("click", function () { camCurrent = i; camRenderFilm(); camLoadCurrent(); });
      film.appendChild(t);
    });
  }
  function camLoadCurrent() {
    var it = camCurrentItem(); if (!it) return;
    var cv = $("cam-edit-canvas"), vd = $("cam-edit-video");
    if (it.kind === "video") {
      cv.classList.add("hidden"); vd.classList.remove("hidden");
      vd.src = it.dataUrl; try { vd.load(); } catch (e) {}
    } else {
      vd.classList.add("hidden"); cv.classList.remove("hidden");
      if (!it.img) {
        var im = new Image();
        im.onload = function () { it.img = im; it.imgLoaded = true; camRenderEdit(); };
        im.onerror = function () { it.imgLoaded = false; };
        im.src = it.dataUrl;
      } else camRenderEdit();
    }
    camUpdateToolButtons();
  }
  function camSetTool(tool) {
    var it = camCurrentItem();
    if (it && it.kind === "video" && (tool === "draw" || tool === "text" || tool === "crop")) {
      showModal("Edit", "<p>Editing (draw / text / crop) works for photos. Videos send as-is with a caption.</p>", "OK");
      return;
    }
    camTool = tool;
    $("cam-edit-hint").classList.toggle("hidden", tool !== "crop");
    if (tool !== "text") $("cam-edit-textrow").classList.add("hidden");
    camUpdateToolButtons();
  }
  function camUpdateToolButtons() {
    var d = $("cam-edit-draw"), cr = $("cam-edit-crop"), tx = $("cam-edit-text");
    if (d) d.classList.toggle("active", camTool === "draw");
    if (cr) cr.classList.toggle("active", camTool === "crop");
    if (tx) tx.classList.toggle("active", camTool === "text");
  }
  function camRotate() {
    var it = camCurrentItem(); if (!it || it.kind !== "image") return;
    it.rotation = (it.rotation + 90) % 360;
    camRenderEdit();
  }
  // Base image -> canvas (contain fit), rotation + crop applied. Returns the
  // visible image rect; overlays are stored as fractions of that rect so
  // stage and export match exactly.
  function camDrawBase(ctx, it, W, H) {
    var img = it.img; if (!img) return null;
    var iw = img.naturalWidth, ih = img.naturalHeight;
    var rot = ((it.rotation % 360) + 360) % 360;
    var sw = (rot === 90 || rot === 270) ? ih : iw;
    var sh = (rot === 90 || rot === 270) ? iw : ih;
    var scale = Math.min(W / sw, H / sh) * it.crop.s;
    var dw = sw * scale, dh = sh * scale;
    var dx = (W - dw) / 2 + it.crop.dx * dw, dy = (H - dh) / 2 + it.crop.dy * dh;
    ctx.save();
    ctx.translate(dx + dw / 2, dy + dh / 2);
    ctx.rotate(rot * Math.PI / 180);
    ctx.drawImage(img, -iw * scale / 2, -ih * scale / 2, iw * scale, ih * scale);
    ctx.restore();
    return { x: dx, y: dy, w: dw, h: dh };
  }
  function camDrawSticker(ctx, st, rect) {
    var x = rect.x + st.fx * rect.w, y = rect.y + st.fy * rect.h;
    var s = rect.w * 0.16 * (st.scale || 1);
    ctx.save(); ctx.translate(x, y);
    ctx.lineWidth = Math.max(2, s * 0.06); ctx.strokeStyle = st.color || "#ffffff"; ctx.fillStyle = st.color || "#ffffff";
    ctx.lineCap = "round"; ctx.lineJoin = "round";
    if (st.shape === "circle") { ctx.beginPath(); ctx.arc(0, 0, s / 2, 0, Math.PI * 2); ctx.stroke(); }
    else if (st.shape === "square") { ctx.strokeRect(-s / 2, -s / 2, s, s); }
    else if (st.shape === "arrow") {
      ctx.beginPath(); ctx.moveTo(-s / 2, s / 2); ctx.lineTo(s / 2, -s / 2);
      ctx.moveTo(s / 2, -s / 2 + s * 0.32); ctx.lineTo(s / 2, -s / 2); ctx.lineTo(s / 2 - s * 0.32, -s / 2); ctx.stroke();
    }
    else if (st.shape === "heart") {
      ctx.beginPath();
      ctx.moveTo(0, s * 0.35);
      ctx.bezierCurveTo(-s * 0.55, -s * 0.1, -s * 0.3, -s * 0.55, 0, -s * 0.2);
      ctx.bezierCurveTo(s * 0.3, -s * 0.55, s * 0.55, -s * 0.1, 0, s * 0.35);
      ctx.fill();
    }
    else if (st.shape === "star") {
      ctx.beginPath();
      for (var i = 0; i < 10; i++) {
        var r = (i % 2 === 0) ? s / 2 : s / 5;
        var a = -Math.PI / 2 + i * Math.PI / 5;
        var px = Math.cos(a) * r, py = Math.sin(a) * r;
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.closePath(); ctx.fill();
    }
    else if (st.shape === "thought") {
      ctx.beginPath(); ctx.ellipse(0, -s * 0.1, s * 0.42, s * 0.3, 0, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.arc(s * 0.3, s * 0.32, s * 0.09, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.arc(s * 0.45, s * 0.45, s * 0.05, 0, Math.PI * 2); ctx.stroke();
    }
    else if (st.shape === "speech") {
      var w = s * 0.9, h = s * 0.55;
      ctx.beginPath();
      ctx.moveTo(-w / 2 + 8, -h / 2); ctx.lineTo(w / 2 - 8, -h / 2);
      ctx.quadraticCurveTo(w / 2, -h / 2, w / 2, -h / 2 + 8);
      ctx.lineTo(w / 2, h / 2 - 8); ctx.quadraticCurveTo(w / 2, h / 2, w / 2 - 8, h / 2);
      ctx.lineTo(-w / 2 + s * 0.2, h / 2); ctx.lineTo(-w / 2 + s * 0.05, h / 2 + s * 0.25); ctx.lineTo(-w / 2 + s * 0.02, h / 2);
      ctx.lineTo(-w / 2 + 8, h / 2); ctx.quadraticCurveTo(-w / 2, h / 2, -w / 2, h / 2 - 8);
      ctx.lineTo(-w / 2, -h / 2 + 8); ctx.quadraticCurveTo(-w / 2, -h / 2, -w / 2 + 8, -h / 2);
      ctx.stroke();
    }
    else if (st.shape === "clock") {
      ctx.beginPath(); ctx.arc(0, 0, s / 2, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, -s * 0.28); ctx.moveTo(0, 0); ctx.lineTo(s * 0.2, s * 0.1); ctx.stroke();
      ctx.font = "bold " + Math.round(s * 0.22) + "px sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "top";
      ctx.fillText(fmtTime(new Date()), 0, s * 0.62);
    }
    else if (st.shape === "location") {
      ctx.beginPath(); ctx.arc(0, -s * 0.1, s * 0.26, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(-s * 0.2, s * 0.08); ctx.lineTo(0, s * 0.42); ctx.lineTo(s * 0.2, s * 0.08); ctx.closePath(); ctx.stroke();
      ctx.font = "bold " + Math.round(s * 0.2) + "px sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "top";
      ctx.fillText("Location", 0, s * 0.55);
    }
    else if (st.shape === "date") {
      ctx.font = "bold " + Math.round(s * 0.24) + "px sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(new Date().toDateString(), 0, 0);
    }
    ctx.restore();
  }
  function camDrawOverlays(ctx, it, rect) {
    if (!rect) return;
    it.stickers.forEach(function (st) { camDrawSticker(ctx, st, rect); });
    it.texts.forEach(function (t) {
      ctx.save();
      ctx.font = "bold " + Math.round(rect.h * 0.055 * (t.size || 1)) + "px sans-serif";
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.lineWidth = 4; ctx.strokeStyle = "rgba(0,0,0,.55)";
      var x = rect.x + t.fx * rect.w, y = rect.y + t.fy * rect.h;
      ctx.strokeText(t.text, x, y);
      ctx.fillStyle = t.color || "#ffffff"; ctx.fillText(t.text, x, y);
      ctx.restore();
    });
    it.draws.forEach(function (stroke) {
      if (!stroke.pts || stroke.pts.length < 2) return;
      ctx.save();
      ctx.strokeStyle = stroke.color || "#ffffff"; ctx.lineWidth = Math.max(2, rect.w * 0.008);
      ctx.lineCap = "round"; ctx.lineJoin = "round";
      ctx.beginPath();
      stroke.pts.forEach(function (p, i) {
        var x = rect.x + p.fx * rect.w, y = rect.y + p.fy * rect.h;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.stroke(); ctx.restore();
    });
  }
  function camRenderEdit() {
    var it = camCurrentItem(); if (!it || it.kind !== "image" || !it.imgLoaded) return;
    var cv = $("cam-edit-canvas");
    var stage = $("cam-edit-stage");
    var W = stage.clientWidth || 320, H = stage.clientHeight || 320;
    if (W < 10 || H < 10) { setTimeout(camRenderEdit, 60); return; }
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    var ctx = cv.getContext("2d");
    ctx.clearRect(0, 0, W, H);
    var rect = camDrawBase(ctx, it, W, H);
    it._rect = rect;
    camDrawOverlays(ctx, it, rect);
  }
  function camCanvasFrac(ev) {
    var it = camCurrentItem(); if (!it || !it._rect) return null;
    var cv = $("cam-edit-canvas");
    var r = cv.getBoundingClientRect();
    var px = (ev.clientX - r.left) / (r.width || 1) * cv.width;
    var py = (ev.clientY - r.top) / (r.height || 1) * cv.height;
    var rect = it._rect;
    return { fx: (px - rect.x) / (rect.w || 1), fy: (py - rect.y) / (rect.h || 1), px: px, py: py };
  }
  function camArmEditCanvas() {
    var cv = $("cam-edit-canvas");
    if (!cv || cv._camArmed) return; cv._camArmed = true;
    var pointers = {}, dragTarget = null, curStroke = null, panStart = null, pinchStart = 0, pinchS = 1;
    var posOf = function (e) { var r = cv.getBoundingClientRect(); return { x: (e.clientX - r.left) / (r.width || 1) * cv.width, y: (e.clientY - r.top) / (r.height || 1) * cv.height }; };
    cv.addEventListener("pointerdown", function (e) {
      var it = camCurrentItem(); if (!it || it.kind !== "image") return;
      try { cv.setPointerCapture(e.pointerId); } catch (err) {}
      pointers[e.pointerId] = posOf(e);
      var keys = Object.keys(pointers);
      if (keys.length === 2 && camTool === "crop") {
        var a = pointers[keys[0]], b = pointers[keys[1]];
        pinchStart = Math.hypot(a.x - b.x, a.y - b.y); pinchS = it.crop.s;
        panStart = null;
        return;
      }
      if (camTool === "draw") {
        var f0 = camCanvasFrac(e);
        if (!f0) return;
        curStroke = { color: camTextColor, pts: [{ fx: f0.fx, fy: f0.fy }] };
        it.draws.push(curStroke);
        return;
      }
      if (camTool === "crop") {
        panStart = { x: pointers[e.pointerId].x, y: pointers[e.pointerId].y, dx: it.crop.dx, dy: it.crop.dy, rect: it._rect };
        return;
      }
      if (camTool === "text") {
        var f1 = camCanvasFrac(e);
        if (!f1) return;
        camPendingTextPoint = { fx: Math.max(0, Math.min(1, f1.fx)), fy: Math.max(0, Math.min(1, f1.fy)) };
        $("cam-edit-textrow").classList.remove("hidden");
        var inp = $("cam-edit-text-input"); if (inp) inp.focus();
        return;
      }
      // move: hit-test overlays (nearest within threshold)
      var f2 = camCanvasFrac(e); if (!f2) return;
      var best = null, bestD = 0.12;
      it.texts.forEach(function (t) { var d = Math.hypot(t.fx - f2.fx, t.fy - f2.fy); if (d < bestD) { bestD = d; best = { kind: "text", obj: t }; } });
      it.stickers.forEach(function (s) { var d = Math.hypot(s.fx - f2.fx, s.fy - f2.fy); if (d < bestD) { bestD = d; best = { kind: "sticker", obj: s }; } });
      if (best) dragTarget = { obj: best.obj, offx: best.obj.fx - f2.fx, offy: best.obj.fy - f2.fy };
    });
    cv.addEventListener("pointermove", function (e) {
      var it = camCurrentItem(); if (!it || it.kind !== "image") return;
      if (!pointers[e.pointerId]) return;
      pointers[e.pointerId] = posOf(e);
      var keys = Object.keys(pointers);
      if (keys.length === 2 && camTool === "crop" && pinchStart > 0) {
        var a = pointers[keys[0]], b = pointers[keys[1]];
        var d = Math.hypot(a.x - b.x, a.y - b.y);
        it.crop.s = Math.max(1, Math.min(4, pinchS * d / pinchStart));
        camRenderEdit();
        return;
      }
      if (curStroke) {
        var f = camCanvasFrac(e); if (!f) return;
        curStroke.pts.push({ fx: f.fx, fy: f.fy });
        camRenderEdit();
        return;
      }
      if (panStart) {
        var p = pointers[e.pointerId];
        var rect = panStart.rect || { w: 300, h: 300 };
        it.crop.dx = Math.max(-0.5, Math.min(0.5, panStart.dx + (p.x - panStart.x) / (rect.w || 1)));
        it.crop.dy = Math.max(-0.5, Math.min(0.5, panStart.dy + (p.y - panStart.y) / (rect.h || 1)));
        camRenderEdit();
        return;
      }
      if (dragTarget) {
        var f2 = camCanvasFrac(e); if (!f2) return;
        dragTarget.obj.fx = Math.max(0, Math.min(1, f2.fx + dragTarget.offx));
        dragTarget.obj.fy = Math.max(0, Math.min(1, f2.fy + dragTarget.offy));
        camRenderEdit();
      }
    });
    var endPtr = function (e) {
      delete pointers[e.pointerId];
      curStroke = null; dragTarget = null; panStart = null; pinchStart = 0;
    };
    cv.addEventListener("pointerup", endPtr);
    cv.addEventListener("pointercancel", endPtr);
    cv.addEventListener("wheel", function (e) {
      var it = camCurrentItem(); if (!it || it.kind !== "image" || camTool !== "crop") return;
      e.preventDefault();
      it.crop.s = Math.max(1, Math.min(4, it.crop.s * Math.exp(-e.deltaY * 0.0015)));
      camRenderEdit();
    }, { passive: false });
  }
  function camAddText() {
    var it = camCurrentItem(); if (!it || it.kind !== "image") return;
    var v = $("cam-edit-text-input").value.trim(); if (!v) return;
    var p = camPendingTextPoint || { fx: 0.5, fy: 0.5 };
    it.texts.push({ fx: p.fx, fy: p.fy, text: v, color: camTextColor, size: 1 });
    $("cam-edit-text-input").value = "";
    $("cam-edit-textrow").classList.add("hidden");
    camPendingTextPoint = null;
    camRenderEdit();
  }
  // ---------- stickers ----------
  var CAM_STICKERS = {
    content: [
      { id: "clock", label: "🕐 Time", shape: "clock" },
      { id: "loc", label: "📍 Location", shape: "location" },
      { id: "date", label: "📅 Date", shape: "date" }
    ],
    shapes: [
      { id: "arrow", label: "↗ Arrow", shape: "arrow" },
      { id: "circle", label: "○ Circle", shape: "circle" },
      { id: "square", label: "▢ Square", shape: "square" },
      { id: "thought", label: "💭 Thought", shape: "thought" },
      { id: "speech", label: "💬 Speech", shape: "speech" },
      { id: "heart", label: "❤️ Heart", shape: "heart" },
      { id: "star", label: "⭐ Star", shape: "star" }
    ]
  };
  function camStickerStore() { try { return JSON.parse(localStorage.getItem("a4cv2:stickers") || '{"recent":[],"fav":[]}'); } catch (e) { return { recent: [], fav: [] }; } }
  function camStickerSave(s) { try { localStorage.setItem("a4cv2:stickers", JSON.stringify(s)); } catch (e) {} }
  function camStickerById(id) {
    var all = CAM_STICKERS.content.concat(CAM_STICKERS.shapes);
    for (var i = 0; i < all.length; i++) if (all[i].id === id) return all[i];
    return null;
  }
  function openStickerSheet() {
    renderStickers("recent");
    showSheet($("cam-sticker-sheet"));
  }
  function renderStickers(tab) {
    document.querySelectorAll("#cam-sticker-sheet [data-stk-tab]").forEach(function (b) { b.classList.toggle("active", b.dataset.stkTab === tab); });
    var grid = $("cam-sticker-grid"); grid.innerHTML = "";
    var store = camStickerStore();
    var list = [];
    if (tab === "recent") list = store.recent.map(camStickerById).filter(Boolean);
    else if (tab === "fav") list = store.fav.map(camStickerById).filter(Boolean);
    else list = CAM_STICKERS[tab] || [];
    if (!list.length) { grid.innerHTML = '<p class="hint">Nothing here yet — use a sticker and it will show up.</p>'; return; }
    list.forEach(function (st) {
      var b = document.createElement("button");
      b.type = "button"; b.className = "cam-sticker-item";
      b.textContent = st.label;
      b.addEventListener("click", function () { camAddSticker(st); });
      b.addEventListener("dblclick", function () {
        var s2 = camStickerStore();
        var i = s2.fav.indexOf(st.id);
        if (i >= 0) s2.fav.splice(i, 1); else s2.fav.push(st.id);
        camStickerSave(s2);
        renderStickers(tab);
      });
      grid.appendChild(b);
    });
  }
  function camAddSticker(st) {
    var it = camCurrentItem(); if (!it || it.kind !== "image") return;
    it.stickers.push({ shape: st.shape, id: st.id, fx: 0.5, fy: 0.5, scale: 1, color: "#ffffff" });
    var store = camStickerStore();
    store.recent = [st.id].concat(store.recent.filter(function (x) { return x !== st.id; })).slice(0, 12);
    camStickerSave(store);
    hideSheets();
    camRenderEdit();
  }
  function camExportItem(it) {
    return new Promise(function (res) {
      if (it.kind === "video" || !it.img) { res(it.file); return; }
      var iw = it.img.naturalWidth, ih = it.img.naturalHeight;
      var rot = ((it.rotation % 360) + 360) % 360;
      var sw = (rot === 90 || rot === 270) ? ih : iw;
      var sh = (rot === 90 || rot === 270) ? iw : ih;
      var scale = Math.min(1, 1600 / Math.max(sw, sh));
      var cv = document.createElement("canvas");
      cv.width = Math.max(1, Math.round(sw * scale)); cv.height = Math.max(1, Math.round(sh * scale));
      var ctx = cv.getContext("2d");
      ctx.save();
      ctx.translate(cv.width / 2, cv.height / 2);
      ctx.rotate(rot * Math.PI / 180);
      ctx.scale(it.crop.s, it.crop.s);
      ctx.translate(it.crop.dx * cv.width, it.crop.dy * cv.height);
      ctx.drawImage(it.img, -iw * scale / 2, -ih * scale / 2, iw * scale, ih * scale);
      ctx.restore();
      camDrawOverlays(ctx, it, { x: 0, y: 0, w: cv.width, h: cv.height });
      cv.toBlob(function (blob) {
        if (!blob) { res(it.file); return; }
        res(new File([blob], "photo-" + Date.now() + ".jpg", { type: "image/jpeg" }));
      }, "image/jpeg", 0.9);
    });
  }
  function camSendEdit() {
    var c = state.openConv; if (!c) return;
    var items = camItems.slice();
    var caption = $("cam-edit-caption").value.trim();
    var vo = camEditViewOnce;
    camEditViewOnce = false; var voB2 = $("cam-edit-vo"); if (voB2) voB2.classList.remove("on");
    closeCamEdit();
    Promise.all(items.map(camExportItem)).then(function (files) {
      files = files.filter(Boolean);
      if (!files.length) return;
      sendMediaFiles(files, { caption: caption, viewOnce: vo });
    });
  }
  function bindCamUI() {
    if (camBound) return; camBound = true;
    var setIc = function (id, name, txt) { var el = $(id); if (el) el.innerHTML = name ? svgIcon(name) : txt; };
    setIc("cam-close", "close"); setIc("cam-flash", "zap"); setIc("cam-gallery-btn", "image");
    setIc("cam-fx", "sparkles"); setIc("cam-flip", "refreshCw");
    setIc("cam-grid-close", "close");
    setIc("cam-edit-back", "back"); setIc("cam-edit-rotate", "rotateCw");
    setIc("cam-edit-sticker", "smile"); setIc("cam-edit-draw", "edit"); setIc("cam-edit-crop", "crop");
    setIc("cam-edit-send", "send");
    var aa = $("cam-edit-text"); if (aa) aa.innerHTML = '<span class="txt-aa">Aa</span>';
    $("cam-close").addEventListener("click", closeCamera);
    $("cam-flash").addEventListener("click", camToggleFlash);
    $("cam-flip").addEventListener("click", camFlip);
    $("cam-gallery-btn").addEventListener("click", camOpenGrid);
    $("cam-fx").addEventListener("click", camCycleFilter);
    $("cam-mode-photo").addEventListener("click", function () { camSetMode("photo"); });
    $("cam-mode-video").addEventListener("click", function () { camSetMode("video"); });
    var sh = $("cam-shutter");
    sh.addEventListener("pointerdown", function (ev) { ev.preventDefault(); camShutterDown(); });
    ["pointerup", "pointerleave", "pointercancel"].forEach(function (ev2) { sh.addEventListener(ev2, function () { camShutterUp(); }); });
    $("cam-gallery-input").addEventListener("change", function () { camDevicePicked(this.files); this.value = ""; });
    $("cam-grid-close").addEventListener("click", closeCamGrid);
    $("cam-grid-send").addEventListener("click", camGridSend);
    $("cam-edit-back").addEventListener("click", closeCamEdit);
    $("cam-edit-rotate").addEventListener("click", camRotate);
    $("cam-edit-sticker").addEventListener("click", openStickerSheet);
    $("cam-edit-text").addEventListener("click", function () { camSetTool("text"); });
    $("cam-edit-draw").addEventListener("click", function () { camSetTool(camTool === "draw" ? "move" : "draw"); });
    $("cam-edit-crop").addEventListener("click", function () { camSetTool(camTool === "crop" ? "move" : "crop"); });
    $("cam-edit-text-add").addEventListener("click", camAddText);
    $("cam-edit-send").addEventListener("click", camSendEdit);
    var voBtn = $("cam-edit-vo");
    if (voBtn) voBtn.addEventListener("click", function () {
      camEditViewOnce = !camEditViewOnce;
      voBtn.classList.toggle("on", camEditViewOnce);
      showMiniToast(camEditViewOnce ? "View once on \u2014 the receiver can open it once" : "View once off");
    });
    document.querySelectorAll("#cam-sticker-sheet [data-stk-tab]").forEach(function (b) { b.addEventListener("click", function () { renderStickers(b.dataset.stkTab); }); });
    // text colour dots
    var colors = ["#ffffff", "#000000", "#ffeb3b", "#25d366", "#f44336", "#2196f3"];
    var cw = $("cam-edit-colors");
    colors.forEach(function (col, i) {
      var d = document.createElement("span");
      d.className = "cdot" + (i === 0 ? " on" : "");
      d.style.background = col;
      d.addEventListener("click", function () {
        camTextColor = col;
        cw.querySelectorAll(".cdot").forEach(function (x) { x.classList.remove("on"); });
        d.classList.add("on");
      });
      cw.appendChild(d);
    });
    camArmEditCanvas();
    window.addEventListener("resize", function () { if (camEditOpen) camRenderEdit(); });
  }
  // ===== In-app camera — CAMERA-BLOCK-END =====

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
    if (kind === "camera") { openInAppCamera(); return; }
    var fi = $("file-input");
    fi.accept = kind === "gallery" ? "image/*,video/*" : kind === "document" ? "*/*" : "audio/*";
    fi.removeAttribute("capture");
    if (kind === "gallery") fi.setAttribute("multiple", ""); else fi.removeAttribute("multiple");
    fi.onchange = function () {
      var picked = [];
      for (var i = 0; i < (fi.files || []).length; i++) picked.push(fi.files[i]);
      fi.value = "";
      if (!picked.length) return;
      if (kind === "gallery") {
        var media = picked.filter(function (f) { return /image|video/i.test(f.type); });
        if (!media.length) { showModal("Attach", "<p>Pick a photo or video.</p>", "OK"); return; }
        var reads = media.map(function (f) {
          return new Promise(function (res) {
            var r = new FileReader();
            r.onload = function () { res({ file: f, kind: /video/i.test(f.type) ? "video" : "image", dataUrl: r.result }); };
            r.onerror = function () { res(null); };
            r.readAsDataURL(f);
          });
        });
        Promise.all(reads).then(function (items) {
          items = items.filter(Boolean);
          if (items.length) openCamEdit(items);
        });
        return;
      }
      var f = picked[0];
      var isAudio = /audio/i.test(f.type);
      if (f.size > CHATV2_MAX_UPLOAD) { showModal("Attach", "<p>This file is " + esc(fmtMB(f.size)) + " — the limit is 15 MB.</p>", "OK"); return; }
      setMediaProgress(0, 0, f.size);
      apiUpload(f, function (loaded, total) { setMediaProgress(total > 0 ? loaded / total : 0, loaded, total); }).then(function (up) {
        var wrap = $("media-progress"); if (wrap) wrap.classList.add("hidden");
        if (!up) { showModal("Attach", "<p>Upload failed — " + esc(apiUploadLastError || "check your connection and try again.") + "</p>", "OK"); return; }
        sendMessage(c, { body: f.name, mediaType: isAudio ? "audio" : "document", mediaUrl: up.url, mediaSize: up.size || f.size });
      });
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
    var viewOnce = $("preview-view-once").checked || nextViewOnce;
    nextViewOnce = false; $("send-vo-badge").classList.add("hidden");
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
    // Uploads through the progress-ring pipeline: one temp bubble with a
    // WhatsApp-style ring that fills with real upload bytes.
    sendMediaFiles([fileToSend], { caption: caption, viewOnce: viewOnce, durationSec: trim || undefined });
  }
  function pickVoiceMime() {
    if (window.MediaRecorder && MediaRecorder.isTypeSupported) {
      if (MediaRecorder.isTypeSupported("audio/mp4")) return "audio/mp4";
      if (MediaRecorder.isTypeSupported("audio/webm;codecs=opus")) return "audio/webm;codecs=opus";
      if (MediaRecorder.isTypeSupported("audio/webm")) return "audio/webm";
    }
    return "";
  }
  // WhatsApp-style voice recording: live timer + live waveform on the top
  // row, trash / Pause-Resume / green send on the bottom row, and a "1"
  // view-once toggle (a small toast confirms it). The composer row hides
  // while recording so the bar sits at the very bottom, like WhatsApp.
  // Pause uses MediaRecorder.pause()/resume(); the timer freezes with it.
  var voiceTimer = null, voiceStream = null, voiceCancelled = false, voiceLocked = false;
  var voiceViewOnce = false, voicePaused = false, voiceElapsedBase = 0, voiceRecStart = 0;
  var voiceAudioCtx = null, voiceAnalyser = null, voiceWaveSrc = null, voiceWaveRaf = null, voiceWaveLevels = [];
  function fmtRecSecs(ms) { var s = Math.floor(ms / 1000); return Math.floor(s / 60) + ":" + pad(s % 60); }
  function voiceRecElapsedMs() { return voicePaused ? voiceElapsedBase : voiceElapsedBase + (Date.now() - voiceRecStart); }
  // Small transient toast for ACTION feedback only (e.g. view-once set).
  // Incoming messages deliberately still get NO in-app toast/banner.
  function showMiniToast(text) {
    var t = $("mini-toast");
    if (!t) { t = document.createElement("div"); t.id = "mini-toast"; t.className = "mini-toast"; document.body.appendChild(t); }
    t.textContent = text; t.classList.add("show");
    clearTimeout(t._t); t._t = setTimeout(function () { t.classList.remove("show"); }, 1800);
  }
  function showVoiceBar() {
    $("voice-rec-bar").classList.remove("hidden");
    var comp = $("voice-rec-bar").closest(".composer"); if (comp) comp.classList.add("recording");
    $("voice-rec-status").textContent = ""; $("voice-rec-status").classList.add("hidden");
    var wv = $("voice-rec-wave"); if (wv) wv.classList.remove("hidden");
    voiceViewOnce = false; voicePaused = false; voiceElapsedBase = 0; voiceWaveLevels = [];
    var vo = $("voice-rec-vo"); if (vo) vo.classList.remove("on");
    var pl = $("voice-rec-pause-label"); if (pl) pl.textContent = "Pause";
    var pi = $("voice-rec-pause-ico"); if (pi) pi.textContent = "⏸";
  }
  function hideVoiceBar() {
    $("voice-rec-bar").classList.add("hidden");
    var comp = $("voice-rec-bar").closest(".composer"); if (comp) comp.classList.remove("recording");
    if (voiceTimer) clearInterval(voiceTimer); voiceTimer = null;
    voiceStopWave();
  }
  function voiceStopWave() {
    if (voiceWaveRaf) cancelAnimationFrame(voiceWaveRaf); voiceWaveRaf = null;
    try { if (voiceWaveSrc) voiceWaveSrc.disconnect(); } catch (e) {}
    voiceWaveSrc = null; voiceAnalyser = null;
  }
  function voiceDrawWave() {
    var cv = $("voice-rec-wave");
    if (!cv || $("voice-rec-bar").classList.contains("hidden")) { voiceWaveRaf = null; return; }
    var ctx = cv.getContext("2d"); if (!ctx) return;
    var level = 0.25;
    if (voiceAnalyser) {
      var buf = new Uint8Array(voiceAnalyser.fftSize);
      voiceAnalyser.getByteTimeDomainData(buf);
      var sum = 0; for (var i = 0; i < buf.length; i++) { var d = (buf[i] - 128) / 128; sum += d * d; }
      level = Math.min(1, Math.sqrt(sum / buf.length) * 4 + 0.12);
    } else { level = 0.2 + Math.random() * 0.55; }
    if (!voicePaused) { voiceWaveLevels.push(level); if (voiceWaveLevels.length > 48) voiceWaveLevels.shift(); }
    var W = cv.width, H = cv.height;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = document.body.classList.contains("dark") ? "#ffffff" : "#111b21";
    var n = voiceWaveLevels.length, bw = 4, gap = 2;
    for (var j = 0; j < n; j++) {
      var h = Math.max(4, voiceWaveLevels[j] * H);
      ctx.fillRect(W - (n - j) * (bw + gap), (H - h) / 2, bw, h);
    }
    voiceWaveRaf = requestAnimationFrame(voiceDrawWave);
  }
  function voiceStartWave(stream) {
    try {
      voiceAudioCtx = voiceAudioCtx || new (window.AudioContext || window.webkitAudioContext)();
      if (voiceAudioCtx.state === "suspended") voiceAudioCtx.resume();
      voiceWaveSrc = voiceAudioCtx.createMediaStreamSource(stream);
      voiceAnalyser = voiceAudioCtx.createAnalyser(); voiceAnalyser.fftSize = 512;
      voiceWaveSrc.connect(voiceAnalyser);
    } catch (e) { voiceAnalyser = null; }
    voiceDrawWave();
  }
  function toggleVoicePause() {
    if (!mediaRecorder) return;
    try {
      if (mediaRecorder.state === "recording") {
        voiceElapsedBase = voiceElapsedBase + (Date.now() - voiceRecStart);
        voicePaused = true;
        mediaRecorder.pause();
        var pl = $("voice-rec-pause-label"); if (pl) pl.textContent = "Resume";
        var pi = $("voice-rec-pause-ico"); if (pi) pi.textContent = "🎙️";
      } else if (mediaRecorder.state === "paused") {
        mediaRecorder.resume();
        voiceRecStart = Date.now(); voicePaused = false;
        var pl2 = $("voice-rec-pause-label"); if (pl2) pl2.textContent = "Pause";
        var pi2 = $("voice-rec-pause-ico"); if (pi2) pi2.textContent = "⏸";
      }
    } catch (e) {}
  }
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
        var secs = Math.max(1, Math.round(voiceRecElapsedMs() / 1000));
        var sendVO = voiceViewOnce; voiceViewOnce = false;
        var mime = (mediaRecorder && mediaRecorder.mimeType) || "audio/webm";
        mediaRecorder = null;
        if (voiceCancelled) { hideVoiceBar(); return; }
        // Voice messages MUST carry the uploaded audio URL: an empty body
        // with no mediaUrl is rejected by the server (400) — that is why
        // voice messages never arrived before.
        var blob = new Blob(voiceChunks, { type: mime });
        // An empty recording must never be sent as a dead 0:00 message.
        if (!blob.size) { hideVoiceBar(); showModal("Voice message", "<p>Nothing was recorded — hold the mic and try again.</p>", "OK"); return; }
        // Audio extension matches the MIME: .m4a for audio/mp4, .weba for
        // audio/webm — never .webm (served as video/webm, unplayable).
        var vext = mime.indexOf("audio/mp4") === 0 ? ".m4a" : (mime.indexOf("audio/webm") === 0 ? ".weba" : ".webm");
        var file = new File([blob], "voice-" + Date.now() + vext, { type: blob.type });
        if (file.size > CHATV2_MAX_UPLOAD) { hideVoiceBar(); showModal("Voice message", "<p>That recording is " + esc(fmtMB(file.size)) + " — over the 15 MB limit.</p>", "OK"); return; }
        var wvU = $("voice-rec-wave"); if (wvU) wvU.classList.add("hidden");
        var stU = $("voice-rec-status"); stU.classList.remove("hidden"); stU.textContent = "Uploading… 0%";
        apiUpload(file, function (loaded, total) {
          $("voice-rec-status").textContent = total > 0
            ? "Uploading… " + fmtMB(loaded) + " / " + fmtMB(total) + " · " + Math.round((loaded / total) * 100) + "%"
            : "Uploading… " + Math.round((loaded / (file.size || 1)) * 100) + "%";
        }).then(function (up) {
          hideVoiceBar();
          if (!up) { showModal("Voice message", "<p>Upload failed — " + esc(apiUploadLastError || "the voice message was not sent.") + "</p>", "OK"); return; }
          var rt3 = replyTarget ? replyTarget.id : null;
          clearReply();
          sendMessage(c, { body: "", mediaType: "audio", mediaUrl: up.url, mediaSize: up.size || file.size, durationSec: secs, viewOnce: sendVO || undefined, replyTo: rt3 || undefined });
        });
      };
      mediaRecorder.start();
      $("btn-voice").classList.add("recording");
      voiceRecStart = Date.now(); voiceElapsedBase = 0; voicePaused = false;
      showVoiceBar();
      voiceStartWave(stream);
      publishTyping("recording"); // the other side sees "recording voice..."
      $("voice-rec-time").textContent = "0:00";
      voiceTimer = setInterval(function () { $("voice-rec-time").textContent = fmtRecSecs(voiceRecElapsedMs()); }, 250);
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


  // ---------- contact / group profile ----------
  function profileMediaItems() {
    // View-once media never appears in the profile media grid: it is
    // viewable once, in the thread, and must not be re-openable from here.
    return (state.threadMessages || []).filter(function (m) { return !m.viewOnce && (m.mediaUrl || firstUrl(m.body || "")); });
  }
  function renderProfileMedia() {
    var grid = $("profile-media-grid"); if (!grid) return;
    var items = profileMediaItems();
    $("profile-media-count").textContent = String(items.length);
    grid.innerHTML = "";
    items.slice(0, 12).forEach(function (m) {
      var cell = document.createElement("div");
      cell.className = "pm-cell";
      if (m.mediaType === "video") { cell.innerHTML = '<span class="pm-play">' + svgIcon("play") + '</span>'; cell.addEventListener("click", function () { openMediaViewer(m.mediaUrl, "video", m.body || "", fileNameOf(m), { sender: m.senderName || "Someone", when: m.createdAt, msg: m }); }); }
      else if (m.mediaUrl) { cell.innerHTML = '<img src="' + esc(m.mediaUrl) + '" alt="" />'; cell.addEventListener("click", function () { openMediaViewer(m.mediaUrl, "image", m.body || "", fileNameOf(m), { sender: m.senderName || "Someone", when: m.createdAt, msg: m }); }); }
      else { cell.innerHTML = svgIcon("link"); cell.addEventListener("click", function () { openLinkViewer(firstUrl(m.body || "")); }); }
      grid.appendChild(cell);
    });
    var bytes = (state.threadMessages || []).reduce(function (a, m) { return a + (Number(m.mediaSize) || 0); }, 0);
    $("profile-storage").textContent = fmtMB(bytes) + " used in this chat";
  }
  function renderProfileMembers(c) {
    var list = $("profile-members-list"); if (!list) return;
    list.innerHTML = "";
    var members = c.members || [];
    $("gp-members-count").textContent = members.length + " members";
    var add = document.createElement("div"); add.className = "member-row";
    add.innerHTML = '<div class="avatar" style="background:var(--wa-green);color:#fff">' + svgIcon("plus") + '</div><strong>Add members</strong>';
    add.addEventListener("click", function () { openAddMembersSheet(); });
    list.appendChild(add);
    members.forEach(function (m) {
      var row = document.createElement("div"); row.className = "member-row";
      var isMe = me && String(m.id) === String(me.id);
      var isCreator = c.createdBy != null && String(m.id) === String(c.createdBy);
      var name = isMe ? "You" : (m.name || m.username || "?");
      row.innerHTML = '<div class="avatar">' + (m.dpUrl ? '<img src="' + esc(m.dpUrl) + '" alt="" />' : esc(initials(name))) + '</div><div><strong>' + esc(name) + '</strong>' + (isMe ? '<br /><span class="hint" style="color:var(--wa-green)">Add member tag</span>' : "") + "</div>" + (m.role === "admin" ? '<span class="admin-badge">Group Admin</span>' : "");
      // (2026-12-06) Remove member: creator/admin only, never self or the
      // creator. The removed member loses the group and a system message
      // records it in the thread.
      if (canAddMembers(c) && !isMe && !isCreator) {
        var rmBtn = document.createElement("button"); rmBtn.type = "button"; rmBtn.className = "member-remove-btn"; rmBtn.textContent = "Remove";
        rmBtn.addEventListener("click", function (e) {
          e.stopPropagation();
          showModal("Remove " + (m.username || m.name || "this member") + "?", "<p>They will no longer see or send messages in this group.</p>", "Remove", function () {
            apiDelete("/api/chat-v2/conversations/" + encodeURIComponent(c.id) + "/members/" + encodeURIComponent(m.id)).then(function (r) {
              if (r && r.members) { state.openConv = r; refreshConversations(); renderProfileMembers(r); }
              else showModal("Could not remove", "<p>Try again.</p>", "OK", function () {});
            });
          });
        });
        row.appendChild(rmBtn);
      }
      row.addEventListener("click", function () { if (!isMe && m.username) startChatWith({ username: m.username }); });
      list.appendChild(row);
    });
  }
  // ---------- add members to an existing group ----------
  // Picker lists people already chatted with (1:1 DM peers) — NOT a user
  // directory: exact-username search only finds someone new. POSTs to
  // POST /api/chat-v2/conversations/:id/members {usernames:[...]}.
  // This flow NEVER opens the create-group sheet or creates a group.
  var addMembersSelected = {};
  function canAddMembers(c) {
    if (!c || !me) return false;
    // The shaped conversation carries createdBy; the server also marks
    // the group creator as an admin member, so the role check covers
    // the creator even when createdBy is absent from the shape.
    if (c.createdBy != null && String(c.createdBy) === String(me.id)) return true;
    return (c.members || []).some(function (m) { return String(m.id) === String(me.id) && m.role === "admin"; });
  }
  function dmCandidatesForGroup(c) {
    var memberIds = {}, memberNames = {};
    (c.members || []).forEach(function (m) { memberIds[String(m.id)] = true; if (m.username) memberNames[String(m.username).toLowerCase()] = true; });
    var seen = {};
    var out = [];
    (state.conversations || []).forEach(function (conv) {
      if (isGroupConv(conv)) return;
      var p = peerOf(conv); if (!p || !p.username) return;
      if (me && String(p.id) === String(me.id)) return;
      if (memberIds[String(p.id)] || memberNames[String(p.username).toLowerCase()]) return;
      var key = String(p.username).toLowerCase();
      if (seen[key]) return; seen[key] = true;
      // (2026-12-06) Recent contacts FIRST: last activity = the DM's last
      // message time, falling back to the conversation's creation time.
      var lastAt = (conv.lastMessage && conv.lastMessage.createdAt) || conv.createdAt || 0;
      out.push({ id: p.id, username: p.username, name: p.name || p.username, dpUrl: p.dpUrl || null, lastAt: new Date(lastAt).getTime() || 0 });
    });
    out.sort(function (a, b) { return b.lastAt - a.lastAt; });
    return out;
  }
  function openAddMembersSheet() {
    var c = state.openConv; if (!c || !isGroupConv(c)) return;
    addMembersSelected = {};
    var s = $("add-members-search"); if (s) s.value = "";
    var note = $("add-members-note"); if (note) note.textContent = "";
    renderAddMembersList();
    showSheet($("add-members-sheet"));
  }
  function renderAddMembersList() {
    var c = state.openConv; if (!c) return;
    var list = $("add-members-list"); if (!list) return;
    var allowed = canAddMembers(c);
    var q = ($("add-members-search") && $("add-members-search").value || "").trim().toLowerCase();
    var qUser = q.replace(/^@/, "");
    var cands = dmCandidatesForGroup(c).filter(function (p) {
      if (!q) return true;
      return (p.name || "").toLowerCase().indexOf(q) >= 0 || (p.username || "").toLowerCase().indexOf(q) >= 0;
    });
    list.innerHTML = "";
    var note = $("add-members-note");
    if (!allowed && note) note.textContent = "Only the group creator or an admin can add members";
    var submit = $("add-members-submit");
    if (submit) submit.disabled = !allowed;
    // Exact-username row: typed text that exactly matches a username
    // nobody here has chatted with yet is still addable (no directory,
    // no browsing — exact username only, and never yourself).
    if (qUser && !(me && me.username && String(me.username).toLowerCase() === qUser) &&
        !cands.some(function (p) { return String(p.username).toLowerCase() === qUser; }) &&
        !(c.members || []).some(function (m) { return String(m.username || "").toLowerCase() === qUser; })) {
      cands.push({ id: null, username: qUser, name: qUser, dpUrl: null });
    }
    if (!cands.length) {
      var empty = document.createElement("p"); empty.className = "hint";
      empty.textContent = q ? "No chats match that name or username." : "No one to add — start a chat with someone first.";
      list.appendChild(empty);
    }
    cands.forEach(function (p) {
      var row = document.createElement("label"); row.className = "member-row add-member-row";
      var cb = document.createElement("input"); cb.type = "checkbox"; cb.disabled = !allowed;
      cb.checked = !!addMembersSelected[String(p.username).toLowerCase()];
      cb.addEventListener("change", function () {
        if (cb.checked) addMembersSelected[String(p.username).toLowerCase()] = p.username;
        else delete addMembersSelected[String(p.username).toLowerCase()];
      });
      var av = document.createElement("div"); av.className = "avatar";
      av.innerHTML = p.dpUrl ? '<img src="' + esc(p.dpUrl) + '" alt="" />' : esc(initials(p.name || p.username));
      var meta = document.createElement("div");
      meta.innerHTML = "<strong>" + esc(p.name || p.username) + "</strong><br /><span class=\"hint\">@" + esc(p.username) + "</span>";
      // (2026-12-06) One-tap Add per row — no need to tick the checkbox
      // and scroll to the submit button. The sheet stays open afterwards
      // so more people can be added in the same visit.
      var addBtn = document.createElement("button"); addBtn.type = "button"; addBtn.className = "btn-mini"; addBtn.textContent = "Add"; addBtn.disabled = !allowed;
      addBtn.addEventListener("click", function (e) { e.preventDefault(); addMembersNow([p.username], true); });
      row.appendChild(cb); row.appendChild(av); row.appendChild(meta); row.appendChild(addBtn);
      list.appendChild(row);
    });
    // Existing members, read-only, below the candidates.
    var head = document.createElement("div"); head.className = "add-members-head"; head.textContent = "Already in group";
    list.appendChild(head);
    (c.members || []).forEach(function (m) {
      var row = document.createElement("div"); row.className = "member-row";
      var isMe = me && String(m.id) === String(me.id);
      var name = isMe ? "You" : (m.name || m.username || "?");
      row.innerHTML = '<div class="avatar">' + (m.dpUrl ? '<img src="' + esc(m.dpUrl) + '" alt="" />' : esc(initials(name))) + '</div><div><strong>' + esc(name) + "</strong><br /><span class=\"hint\">@" + esc(m.username || "") + "</span></div>" + (m.role === "admin" ? '<span class="admin-badge">Group Admin</span>' : "");
      list.appendChild(row);
    });
  }
  // (2026-12-06) Shared add path: the one-tap per-row Add and the
  // checkbox multi-select both add to the EXISTING group — never a new one.
  // keepOpen: after a one-tap add the sheet stays open (re-rendered, the
  // added person now under "Already in group") so more people can be
  // added; the bulk submit still closes it.
  function addMembersNow(usernames, keepOpen) {
    var c = state.openConv; if (!c || !isGroupConv(c)) return;
    var note = $("add-members-note");
    if (!canAddMembers(c)) { if (note) note.textContent = "Only the group creator or an admin can add members"; return; }
    if (!usernames || !usernames.length) { if (note) note.textContent = "Select at least one person to add."; return; }
    var btn = $("add-members-submit");
    if (btn) { btn.disabled = true; btn.textContent = "Adding…"; }
    if (note) note.textContent = "";
    // apiRaw (not apiPost) so the server's own error message surfaces
    // (403 not creator/admin, 404 unknown username, …) instead of null.
    apiRaw("/api/chat-v2/conversations/" + encodeURIComponent(c.id) + "/members", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ usernames: usernames }) }).then(function (r) {
      if (btn) { btn.disabled = false; btn.textContent = "Add to group"; }
      if (r && r.status >= 200 && r.status < 300) {
        // The POST response already carries the shaped conversation WITH
        // the new members — apply it at once, so the member list visibly
        // updates even if the follow-up list refresh fails (before this,
        // a failed refresh left the old list on screen and it looked like
        // nobody had joined, although the server had added them).
        if (r.data && r.data.id) { state.openConv = r.data; renderProfileMembers(r.data); }
        addMembersSelected = {};
        // Refresh the list, re-sync the open conversation, re-render the
        // profile members list, then close the sheet (bulk submit) or
        // re-render the candidates (one-tap, so more can be added).
        api("/api/chat-v2/conversations").then(function (j) {
          if (j) {
            var arr = Array.isArray(j) ? j : (j.conversations || []);
            applyCustomNames(arr);
            state.conversations = arr;
            renderChats();
            var fresh = arr.filter(function (x) { return String(x.id) === String(c.id); })[0];
            if (fresh) { state.openConv = fresh; renderProfileMembers(fresh); }
          }
          if (keepOpen) { renderAddMembersList(); if (note) note.textContent = "Added " + usernames.join(", ") + "."; }
          else hideSheets();
        }).catch(function () { if (keepOpen) renderAddMembersList(); else hideSheets(); });
        return;
      }
      var msg = (r && r.data && (r.data.error || r.data.message)) || "Could not add members — try again.";
      if (note) note.textContent = msg;
    });
  }
  function submitAddMembers() {
    var usernames = Object.keys(addMembersSelected).map(function (k) { return addMembersSelected[k]; });
    addMembersNow(usernames, false);
  }
  function setProfileTab(tab) {
    document.querySelectorAll("#profile-tabs [data-ptab]").forEach(function (b) { b.classList.toggle("active", b.dataset.ptab === tab); });
    $("gp-members").classList.toggle("hidden", tab !== "members");
    $("profile-media-section").classList.toggle("hidden", tab !== "media");
    $("profile-storage-section").classList.toggle("hidden", tab !== "media");
    $("gp-settings").classList.toggle("hidden", tab !== "settings");
  }
  function openProfile() {
    var c = state.openConv; if (!c) return;
    clearSelection();
    var grp = isGroupConv(c);
    var dp = c.dpUrl || (peerOf(c) && peerOf(c).dpUrl);
    var avHtml = dp ? '<img src="' + esc(dp) + '" alt="" />' : esc(initials(displayName(c)));
    $("profile-avatar").innerHTML = avHtml;
    $("profile-avatar-sm").innerHTML = avHtml;
    // DP viewer: a real DP opens full-screen in the existing media viewer
    // (tap-to-close); initials (no DP) are not clickable.
    var dpName = displayName(c);
    [["profile-avatar", dp], ["profile-avatar-sm", dp]].forEach(function (pair) {
      var el = $(pair[0]); if (!el) return;
      if (pair[1]) {
        el.classList.add("dp-clickable");
        el.title = "Tap to view photo";
        el.onclick = function () { openMediaViewer(pair[1], "image", "", dpName, { sender: dpName, when: null }); };
      } else {
        el.classList.remove("dp-clickable");
        el.title = "";
        el.onclick = null;
      }
    });
    $("profile-name").textContent = displayName(c);
    $("profile-name-sm").textContent = displayName(c);
    if (grp) {
      var count = (c.members && c.members.length) || 0;
      $("profile-sub").textContent = "Group · " + count + " members";
      var p = peerOf(c);
      $("profile-lastseen").textContent = "";
      $("profile-desc").textContent = c.bio || "";
      $("profile-desc-wrap").classList.toggle("hidden", !c.bio);
      $("profile-desc-more").classList.add("hidden");
      renderProfileMembers(c);
      // (2026-12-06) Delete-group row: creator/admin only.
      $("gp-delete-group").style.display = canAddMembers(c) ? "" : "none";
      $("gp-created-by").textContent = c.createdAt ? "Created " + fmtDateTime(c.createdAt) : "";
      // Group tabs: Members / Media / Settings.
      $("profile-tabs").classList.remove("hidden");
      $("profile-dm-actions").classList.add("hidden");
      $("profile-group-actions").classList.remove("hidden");
      $("profile-groups-section").classList.add("hidden");
      $("profile-actions-section").classList.add("hidden");
      $("profile-settings-section").classList.add("hidden");
      setProfileTab("members");
    } else {
      var peer = peerOf(c);
      $("profile-sub").textContent = (peer && peer.username ? "@" + peer.username : ""); // username only — never an email
      var pr = peer && state.presence[String(peer.id)];
      $("profile-lastseen").textContent = pr ? (pr.isOnline ? "online" : fmtLastSeen(pr.lastSeen)) : (peer ? fmtLastSeen(peer.lastSeen) : "");
      $("profile-desc-wrap").classList.add("hidden");
      $("profile-tabs").classList.add("hidden");
      $("profile-dm-actions").classList.remove("hidden");
      $("profile-group-actions").classList.add("hidden");
      $("profile-media-section").classList.remove("hidden");
      $("profile-storage-section").classList.remove("hidden");
      $("profile-settings-section").classList.remove("hidden");
      $("profile-groups-section").classList.remove("hidden");
      $("profile-actions-section").classList.remove("hidden");
      $("gp-members").classList.add("hidden");
      $("gp-settings").classList.add("hidden");
      $("profile-groups-title").textContent = "No groups in common";
      renderProfileMedia();
    }
    $("view-thread").classList.remove("active");
    $("view-profile").classList.add("active");
    pushViewState("profile"); // BACK NAVIGATION: profile is one back step (back -> thread)
  }
  function closeProfile() {
    $("view-profile").classList.remove("active");
    if (state.openConv) { switchView("view-thread"); } else switchTab("chats");
  }
  function exportChat() {
    var c = state.openConv; if (!c) return;
    var lines = (state.threadMessages || []).map(function (m) {
      var who = (me && String(m.senderId) === String(me.id)) ? "You" : (m.senderName || "Someone");
      return "[" + fmtDateTime(m.createdAt) + "] " + who + ": " + msgLabel(m);
    });
    var blob = new Blob([lines.join("\n")], { type: "text/plain" });
    triggerBlobDownload(blob, "chat-" + (displayName(c) || "export").replace(/[^a-z0-9]+/gi, "-") + ".txt");
  }
  function createSimilarGroup() {
    var c = state.openConv; if (!c || !isGroupConv(c)) return;
    hideSheets();
    openGroupSheet();
    $("group-name").value = (c.title || "Group") + " (2)";
    $("group-bio").value = c.bio || "";
    $("group-users").value = (c.members || []).filter(function (m) { return !(me && String(m.id) === String(me.id)); }).map(function (m) { return m.username || ""; }).filter(Boolean).join("\n");
    $("group-note").textContent = "Same members as " + displayName(c) + " — add or remove usernames.";
  }
  function searchInChat() {
    showModal("Search in chat", '<input id="chat-search-q" type="text" placeholder="Search messages…" />', "Search", function () {
      var q = ($("chat-search-q").value || "").trim().toLowerCase(); if (!q) return;
      var hit = (state.threadMessages || []).filter(function (m) { return (m.body || "").toLowerCase().indexOf(q) >= 0; })[0];
      if (!hit) { showModal("Search", "<p>No messages match.</p>", "OK"); return; }
      closeProfile();
      setTimeout(function () {
        var el = document.querySelector('#thread-body .msg[data-mid="' + hit.id + '"]');
        if (el) { el.scrollIntoView({ block: "center" }); el.style.outline = "2px solid var(--wa-teal)"; setTimeout(function () { el.style.outline = ""; }, 1500); }
      }, 100);
    });
  }
  function clearChatConfirm() {
    var c = state.openConv; if (!c) return;
    // No server "clear only" endpoint: DELETE removes the chat for me.
    showModal("Clear chat?", "<p>This deletes the chat for you (the server has no clear-only option). The other side keeps their copy.</p>", "Delete", function () {
      apiDelete("/api/chat-v2/conversations/" + encodeURIComponent(c.id)).then(function () {
        state.openConv = null; closeProfile(); switchTab("chats"); refreshConversations();
      });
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

  // ---------- home three-dot menu ----------
  function handleTopMenu(act) {
    hideSheets();
    if (act === "close") return;
    if (act === "link-device") { showModal("Linked devices", "<p>Coming soon.</p>", "OK"); return; }
    if (act === "new-group") { openGroupSheet(); return; }
    if (act === "new-community") { openGroupSheet(); $("group-note").textContent = "A community is a group here — create it the same way."; return; }
    if (act === "broadcast") { openBroadcastSheet(); return; }
    if (act === "starred") { openStarred(); return; }
    if (act === "read-all") { readAllChats(); return; }
    if (act === "settings") { openSettingsPage(); return; }
  }
  function readAllChats() {
    state.conversations.forEach(function (c) {
      if (convUnread(c) > 0) apiPost("/api/chat-v2/conversations/" + encodeURIComponent(c.id) + "/read", {});
      c.unreadCount = 0;
    });
    renderChats();
  }
  // ---------- Settings page ----------
  function openSettingsPage(fromOwnProfile) {
    hideSheets();
    document.querySelectorAll(".view").forEach(function (v) { v.classList.remove("active"); });
    $("view-settings").classList.add("active");
    $("tabs").classList.add("hidden");
    setHomeChrome(true);
    // BACK NAVIGATION: settings is one back step (back -> home, or back
    // -> the tab it was opened from). Coming back from own-profile only
    // pops the own-profile state — the settings state underneath stays.
    if (fromOwnProfile) { if (topView() === "own-profile") consumeViewState(); }
    else pushViewState("settings");
    var av = $("own-avatar");
    av.innerHTML = (me && me.dpUrl) ? '<img src="' + esc(me.dpUrl) + '" alt="" />' : esc(initials(me && (me.name || me.username)));
    $("own-name").textContent = (me && (me.name || me.username)) || "?";
    $("own-about").textContent = (lsGet("about").text || "Tap to view your profile");
    var lang = lsGet("lang").lang || "en";
    $("lang-current").textContent = lang === "hinglish" ? "Roman Urdu (Hinglish)" : "English (device's language)";
  }
  function openSettingsRow(kind) {
    if (kind === "subscriptions") { showModal("Subscriptions", "<p>Coming soon — no premium plans in Chat V2 yet.</p>", "OK"); return; }
    if (kind === "linked") { showModal("Linked devices", "<p>Coming soon.</p>", "OK"); return; }
    if (kind === "account") { showModal("Account", "<p>Your account is the panel login. Change it from the panel, not from Chat V2.</p>", "OK"); return; }
    if (kind === "privacy") { openPrivacySheet(); return; }
    if (kind === "lists") { openListsSheet(); return; }
    if (kind === "chats") { openChatsSettings(); return; }
    if (kind === "appearance") { openAppearanceSheet(); return; }
    if (kind === "broadcasts") { openBroadcastSheet(); return; }
    if (kind === "notifications") { openNotificationsSheet(); return; }
    if (kind === "agents") { showModal("Agents", "<p>Coming soon — no agents are connected to this account.</p>", "OK"); return; }
    if (kind === "storage") { openSettings(); return; }
    if (kind === "parental") { showModal("Parental controls", "<p>Coming soon.</p>", "OK"); return; }
    if (kind === "accessibility") { openAppearanceSheet(); return; }
    if (kind === "language") { openLanguageSheet(); return; }
    if (kind === "help") { showSheet($("help-sheet")); return; }
  }
  function openPrivacySheet() {
    var list = $("blocked-list"); list.innerHTML = "";
    var bl = lsGet("blocked").list || [];
    bl.forEach(function (b) {
      var row = document.createElement("div"); row.className = "member-row";
      row.innerHTML = '<div class="avatar">' + esc(initials(b.name || "?")) + '</div><strong>' + esc(b.name || "?") + '</strong><button type="button" class="btn-ghost" style="margin-left:auto">Unblock</button>';
      row.querySelector("button").addEventListener("click", function () {
        var cur = lsGet("blocked"); cur.list = (cur.list || []).filter(function (x) { return String(x.id) !== String(b.id); }); lsSet("blocked", cur);
        openPrivacySheet();
        showModal("Unblock", "<p>Removed from this device's blocked list.</p>", "OK");
      });
      list.appendChild(row);
    });
    if (!bl.length) list.innerHTML = '<p class="hint">No blocked accounts.</p>';
    showSheet($("privacy-sheet"));
  }
  function openListsSheet() {
    var fav = $("lists-fav"); fav.innerHTML = "";
    state.conversations.filter(function (c) { return c.isFavorite; }).forEach(function (c) {
      var row = document.createElement("div"); row.className = "member-row";
      row.innerHTML = '<div class="avatar">' + esc(initials(displayName(c))) + '</div><strong>' + esc(displayName(c)) + "</strong>";
      row.addEventListener("click", function () { hideSheets(); openChat(c); });
      fav.appendChild(row);
    });
    var grp = $("lists-groups"); grp.innerHTML = "";
    state.conversations.filter(function (c) { return isGroupConv(c); }).forEach(function (c) {
      var row = document.createElement("div"); row.className = "member-row";
      row.innerHTML = '<div class="avatar group">' + esc(initials(displayName(c))) + '</div><strong>' + esc(displayName(c)) + "</strong>";
      row.addEventListener("click", function () { hideSheets(); openChat(c); });
      grp.appendChild(row);
    });
    showSheet($("lists-sheet"));
  }
  function openChatsSettings() {
    $("cs-history").textContent = "Chat history lives on the server, per account. " + state.conversations.length + " chats on this account.";
    showSheet($("chats-settings-sheet"));
  }
  function exportAllChats() {
    var lines = state.conversations.map(function (c) {
      return displayName(c) + " — " + ((c.lastMessage && c.lastMessage.body) || c.lastMessage || "") + " (" + fmtDateTime(c.updatedAt || c.createdAt) + ")";
    });
    triggerBlobDownload(new Blob([lines.join("\n")], { type: "text/plain" }), "a4chand-chat-history.txt");
  }
  function openAppearanceSheet() {
    var a = appearanceGet();
    $("app-theme").value = a.theme || "dark"; // dark is the default theme
    $("chat-tint").value = a.tint || "default";
    $("font-size-range").value = String(a.fontSize || 16);
    $("font-size-val").textContent = (a.fontSize || 16) + "px";
    showSheet($("appearance-sheet"));
  }
  function applyAppearance() {
    var a = appearanceGet();
    // DARK is the default theme (WhatsApp dark, 2026-12-02). Light is still
    // available in Settings > Appearance — it only applies when chosen.
    var theme = a.theme || "dark";
    document.body.classList.toggle("dark", theme === "dark");
    // System bars blend: paint the status bar the same colour as the app
    // (dark #111b21 / light #ffffff) so there is no visible cut.
    var mc = document.getElementById("meta-theme-color");
    if (mc) mc.setAttribute("content", theme === "dark" ? "#111b21" : "#ffffff");
    try { document.documentElement.style.colorScheme = theme === "dark" ? "dark" : "light"; } catch (e) {}
    var tb = $("thread-body");
    if (tb) { tb.classList.remove("tint-green", "tint-blue", "tint-purple"); if (a.tint && a.tint !== "default") tb.classList.add("tint-" + a.tint); }
    document.body.style.setProperty("--msg-size", (a.fontSize || 16) + "px");
  }
  function saveAppearance() {
    var a = { theme: $("app-theme").value, tint: $("chat-tint").value, fontSize: Number($("font-size-range").value || 16) };
    appearanceSet(a);
    $("font-size-val").textContent = a.fontSize + "px";
    applyAppearance();
    // Server-side too (best-effort): the choice must survive re-login and
    // another device. A failed save never blocks the local change.
    apiPatch("/api/chat-v2/settings", { theme: a.theme });
  }
  function openNotificationsSheet() {
    var t = lsGet("tones") || {};
    $("tone-msg").value = t.msg || "Default";
    $("tone-group").value = t.group || "Default";
    $("tone-call").value = t.call || "Default";
    var ns = lsGet("notifSounds");
    var snd = $("tone-sounds"); if (snd) snd.checked = ns.enabled !== false;
    var vib = $("tone-vibrate"); if (vib) vib.checked = ns.vibrate !== false;
    showSheet($("notifications-sheet"));
  }
  function saveTones() {
    lsSet("tones", { msg: $("tone-msg").value, group: $("tone-group").value, call: $("tone-call").value });
    var ns = lsGet("notifSounds");
    var snd = $("tone-sounds"), vib = $("tone-vibrate");
    lsSet("notifSounds", {
      enabled: snd ? snd.checked : (ns.enabled !== false),
      vibrate: vib ? vib.checked : (ns.vibrate !== false),
      toneMsg: $("tone-msg").value, toneGroup: $("tone-group").value, toneCall: $("tone-call").value
    });
  }
  function openLanguageSheet() {
    var lang = lsGet("lang").lang || "en";
    $("lang-note").textContent = lang === "hinglish" ? "Roman Urdu (Hinglish) is active." : "English (device's language) is active.";
    showSheet($("language-sheet"));
  }
  function setLang(lang) {
    lsSet("lang", { lang: lang });
    $("lang-note").textContent = lang === "hinglish" ? "Roman Urdu (Hinglish) is active." : "English (device's language) is active.";
    var cur = $("lang-current"); if (cur) cur.textContent = lang === "hinglish" ? "Roman Urdu (Hinglish)" : "English (device's language)";
  }
  // ---------- Starred ----------
  function openStarred() {
    var st = lsGet("starred");
    var list = $("starred-list"); list.innerHTML = "";
    var convIds = Object.keys(st).filter(function (id) { return (st[id] || []).length; });
    $("starred-empty").classList.toggle("hidden", convIds.length > 0);
    convIds.forEach(function (cid) {
      var conv = state.conversations.filter(function (c) { return String(c.id) === String(cid); })[0];
      api("/api/chat-v2/conversations/" + encodeURIComponent(cid) + "/messages").then(function (j) {
        var msgs = Array.isArray(j) ? j : (j && j.messages) || [];
        (st[cid] || []).forEach(function (mid) {
          var m = msgs.filter(function (x) { return String(x.id) === String(mid); })[0];
          if (!m) return;
          var row = document.createElement("div"); row.className = "starred-row";
          row.innerHTML = '<div class="s-meta">' + esc(conv ? displayName(conv) : "") + " · " + esc(fmtDateTime(m.createdAt)) + '</div><div class="s-body">' + esc(msgLabel(m)) + "</div>";
          row.addEventListener("click", function () {
            hideSheets();
            if (!conv) return;
            openChat(conv);
            setTimeout(function () { var el = document.querySelector('#thread-body .msg[data-mid="' + m.id + '"]'); if (el) el.scrollIntoView({ block: "center" }); }, 500);
          });
          list.appendChild(row);
        });
      });
    });
    showSheet($("starred-sheet"));
  }
  // ---------- Broadcast lists ----------
  function getBroadcasts() { var o = lsGet("broadcasts"); return Array.isArray(o.lists) ? o.lists : []; }
  function openBroadcastSheet() {
    var list = $("broadcast-list"); list.innerHTML = "";
    getBroadcasts().forEach(function (b, i) {
      var row = document.createElement("div"); row.className = "member-row";
      row.innerHTML = '<div class="avatar">' + svgIcon("megaphone") + '</div><div><strong>' + esc(b.name) + "</strong><br /><span class='hint'>" + esc((b.usernames || []).join(", ")) + "</span></div>";
      row.addEventListener("click", function () { document.querySelectorAll("#broadcast-list .member-row").forEach(function (r) { r.style.background = ""; }); row.style.background = "#e7ffdb"; row.dataset.bcIdx = String(i); });
      list.appendChild(row);
    });
    if (!getBroadcasts().length) list.innerHTML = '<p class="hint">No broadcast lists yet.</p>';
    showSheet($("broadcast-sheet"));
  }
  function createBroadcast() {
    var name = $("bc-name").value.trim();
    var users = $("bc-users").value.split("\n").map(function (x) { return x.trim(); }).filter(Boolean);
    if (!name || !users.length) { $("bc-note").textContent = "Give the list a name and at least one username."; return; }
    var lists = getBroadcasts(); lists.push({ name: name, usernames: users }); lsSet("broadcasts", { lists: lists });
    $("bc-name").value = ""; $("bc-users").value = "";
    $("bc-note").textContent = "List saved.";
    openBroadcastSheet();
  }
  function sendBroadcast() {
    var text = $("bc-text").value.trim(); if (!text) return;
    var sel = document.querySelector("#broadcast-list .member-row[data-bc-idx]");
    var lists = getBroadcasts();
    var b = sel ? lists[Number(sel.dataset.bcIdx)] : lists[lists.length - 1];
    if (!b) { $("bc-note").textContent = "Create a list first."; return; }
    $("bc-note").textContent = "Sending to " + b.usernames.length + " people…";
    var done = 0;
    b.usernames.forEach(function (u) {
      apiPost("/api/chat-v2/conversations", { username: u }).then(function (conv) {
        if (conv) return sendMessage(conv, { body: text });
      }).then(function () {
        done++;
        if (done >= b.usernames.length) { $("bc-text").value = ""; $("bc-note").textContent = "Broadcast sent to " + b.usernames.length + " people."; refreshConversations(); }
      });
    });
  }
  // ---------- Own profile ----------
  function renderOwnProfile() {
    var av = $("ownp-avatar");
    av.innerHTML = (me && me.dpUrl) ? '<img src="' + esc(me.dpUrl) + '" alt="" />' : esc(initials(me && (me.name || me.username)));
    $("ownp-name").textContent = (me && me.name) || "—";
    $("ownp-about").textContent = lsGet("about").text || "Set About";
    $("ownp-username").textContent = (me && me.username) ? "@" + me.username : "Reserve username";
    $("ownp-phone").textContent = (me && me.phone) || "Add number"; // own saved number only — never an email, never another user's number
    var links = lsGet("links").items || [];
    $("ownp-links").textContent = links.length ? links.join(", ") : "Add links";
    $("ownp-note").textContent = "";
  }
  function openOwnProfile() {
    hideSheets();
    document.querySelectorAll(".view").forEach(function (v) { v.classList.remove("active"); });
    $("view-own-profile").classList.add("active");
    $("tabs").classList.add("hidden");
    setHomeChrome(true);
    pushViewState("own-profile"); // BACK NAVIGATION: own profile is one back step (back -> settings)
    renderOwnProfile();
  }
  function saveProfileFields(data, noteEl, cb) {
    apiRaw("/api/chat-v2/profile", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(function (r) {
      var j = (r.status >= 200 && r.status < 300) ? r.data : null;
      if (j) {
        me = Object.assign({}, me, j);
        renderMyAvatar(); renderOwnProfile();
        if (noteEl) noteEl.textContent = "Saved — shows on your panel dashboard and in chats.";
        if (cb) cb(true);
      } else if (r.status === 409) {
        if (noteEl) noteEl.textContent = "That username is already taken — pick a different one.";
        if (cb) cb(false);
      } else {
        if (noteEl) noteEl.textContent = "Could not save — the server did not answer. Nothing was changed.";
        if (cb) cb(false);
      }
    });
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
    applyAppearance();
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
    // AUDIT FIX (2026-12-02): the + filter chip had no binding at all (dead button).
    var fag = $("filter-add-group"); if (fag) fag.addEventListener("click", openGroupSheet);
    // Hamburger drawer (top-left, green) — tap outside or hamburger again closes.
    $("btn-hamburger").addEventListener("click", toggleDrawer);
    $("drawer-close").addEventListener("click", closeDrawer);
    $("drawer-overlay").addEventListener("click", closeDrawer);
    // Header
    $("btn-camera").addEventListener("click", function () { switchTab("calls"); showModal("New call", "<p>Search an exact username first, then call from their chat.</p>", "OK"); });
    // Top-right three-dot (home header) opens ONLY the small V2 menu:
    // Link Device + Edit. The green hamburger (top-left) is the one that
    // opens the real panel sidebar drawer. There is NO three-dot in the
    // thread header at all (removed from the HTML).
    var menuTop = $("btn-menu-top");
    if (menuTop) menuTop.addEventListener("click", function (ev) { ev.stopPropagation(); showSheet($("top-menu")); });
    document.querySelectorAll("#top-menu [data-top-act]").forEach(function (b) { b.addEventListener("click", function () { handleTopMenu(b.dataset.topAct); }); });
    var ma = $("my-avatar"); if (ma) ma.addEventListener("click", openSettingsPage);
    // Contact search (username only)
    $("contact-search-btn").addEventListener("click", searchUser);
    $("contact-search-input").addEventListener("keydown", function (e) { if (e.key === "Enter") searchUser(); });
    // Thread
    $("thread-back").addEventListener("click", function () { closeThread(); });
    $("thread-peer").addEventListener("click", openProfile);
    $("thread-avatar").addEventListener("click", openProfile);
    // Send button: tap = send; long-press (550ms) = Schedule / View once.
    (function () {
      var sb = $("btn-send"), sendTimer = null, sendLong = false;
      sb.addEventListener("pointerdown", function () {
        sendLong = false;
        sendTimer = setTimeout(function () { sendLong = true; showSheet($("send-menu")); }, 550);
      });
      // BUG 3 FIX (2026-12-02): the latch was NEVER reset — after any
      // long-press (or a slow tap past 550ms), every later tap was silently
      // dropped. Reset it right after the click event fires (setTimeout 0
      // runs after click, so the long-press click stays suppressed while
      // later taps work again).
      ["pointerup", "pointerleave", "pointercancel"].forEach(function (ev) { sb.addEventListener(ev, function () { clearTimeout(sendTimer); setTimeout(function () { sendLong = false; }, 0); }); });
      sb.addEventListener("click", function () { if (!sendLong) sendText(); });
    })();
    document.querySelectorAll("#send-menu [data-send-act]").forEach(function (b) {
      b.addEventListener("click", function () {
        var act = b.dataset.sendAct;
        hideSheets();
        // The long-press that opened this menu set the send latch; picking
        // an option ends the gesture — release the latch so the next tap
        // on Send works even on click-only delivery paths.
        try { $("btn-send").dispatchEvent(new PointerEvent("pointerup", { bubbles: true })); } catch (e) {}
        if (act === "schedule") {
          $("schedule-text-preview").textContent = "“" + ($("composer-input").value.trim() || "(empty message)") + "”";
          showSheet($("schedule-sheet"));
        } else if (act === "view-once") {
          nextViewOnce = true;
          $("send-vo-badge").classList.remove("hidden");
        }
      });
    });
    $("schedule-confirm").addEventListener("click", function () {
      var c = state.openConv; if (!c) return;
      var body = $("composer-input").value.trim(); if (!body) { showModal("Schedule message", "<p>Type the message first.</p>", "OK"); return; }
      var at = new Date($("schedule-datetime").value).getTime();
      if (!at || at <= Date.now()) { showModal("Schedule message", "<p>Pick a future date and time.</p>", "OK"); return; }
      scheduleSend({ convId: c.id, body: body, replyTo: replyTarget ? replyTarget.id : null, at: at });
      $("composer-input").value = ""; autoGrowComposer(); updateComposerToggle(); clearReply(); hideSheets();
    });
    // Mic button: tap = record with the bar (Stop & send / Cancel);
    // HOLD (350ms) = record while held, release sends; slide left = cancel.
    (function () {
      var bv = $("btn-voice"), holdTimer = null, holdFired = false, startX = 0;
      bv.addEventListener("pointerdown", function (ev) {
        startX = (ev.clientX || 0); holdFired = false;
        holdTimer = setTimeout(function () { holdFired = true; if (!mediaRecorder || mediaRecorder.state !== "recording") toggleVoice(); }, 350);
      });
      bv.addEventListener("pointermove", function (ev) {
        if (mediaRecorder && mediaRecorder.state === "recording" && (startX - (ev.clientX || 0)) > 70) finishVoice(true);
      });
      bv.addEventListener("pointerup", function () {
        clearTimeout(holdTimer);
        if (holdFired) { if (mediaRecorder && mediaRecorder.state === "recording" && !voiceLocked) finishVoice(false); }
        else toggleVoice();
      });
      bv.addEventListener("pointercancel", function () { clearTimeout(holdTimer); });
    })();
    $("composer-input").addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        // WhatsApp-style: Enter = new line, never send. Send only via the
        // green send button (or the send long-press menu).
        e.preventDefault();
        var inp = $("composer-input");
        var s = inp.selectionStart == null ? inp.value.length : inp.selectionStart;
        var en = inp.selectionEnd == null ? inp.value.length : inp.selectionEnd;
        inp.value = inp.value.slice(0, s) + "\n" + inp.value.slice(en);
        inp.selectionStart = inp.selectionEnd = s + 1;
        autoGrowComposer(); updateComposerToggle();
      }
    });
    $("composer-input").addEventListener("input", function () {
      autoGrowComposer();
      updateComposerToggle();
      // Typing indicator: publish while there is text, clear when emptied.
      if ($("composer-input").value.trim().length > 0) { publishTyping("typing"); publishTypingIdle(); }
      else publishTyping("none");
    });
    $("btn-emoji").addEventListener("click", function () { showSheet($("emoji-sheet")); });
    $("btn-attach").addEventListener("click", openAttach);
    $("btn-camera-send").addEventListener("click", function () { openInAppCamera(); });
    $("btn-voice").addEventListener("click", toggleVoice);
    (function () {
      var r = $("perm-retry"), s = $("perm-settings"), c = $("perm-close");
      if (r) r.addEventListener("click", function () { hideSheets(); if (permRetryFn) permRetryFn(); });
      if (s) s.addEventListener("click", function () { try { if (window.A4PanelBridge && window.A4PanelBridge.openAppSettings) window.A4PanelBridge.openAppSettings(); } catch (e) {} });
      if (c) c.addEventListener("click", function () { hideSheets(); });
    })();
    $("voice-rec-stop").addEventListener("click", function () { voiceLocked = false; finishVoice(false); });
    $("voice-rec-cancel").addEventListener("click", function () { voiceLocked = false; finishVoice(true); });
    $("voice-rec-pause").addEventListener("click", function () { toggleVoicePause(); });
    $("voice-rec-vo").addEventListener("click", function () {
      voiceViewOnce = !voiceViewOnce;
      $("voice-rec-vo").classList.toggle("on", voiceViewOnce);
      showMiniToast(voiceViewOnce ? "Voice message set to view once" : "View once off");
    });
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
        apiPatch("/api/chat-v2/calls/" + encodeURIComponent(id), { status: "declined", endedAt: new Date().toISOString() });
        incomingCall = null; incomingShownId = null;
        $("call-overlay").classList.add("hidden");
        fetchCalls();
        return;
      }
      endCall(true);
    });
    // Selection mode bar + reaction bar
    $("sel-back").addEventListener("click", clearSelection);
    $("sel-reply").addEventListener("click", function () { var m = selFirst(); clearSelection(); if (m) setReply(m); });
    $("sel-star").addEventListener("click", selStar);
    $("sel-info").addEventListener("click", selInfo);
    $("sel-delete").addEventListener("click", selDelete);
    $("sel-forward").addEventListener("click", selForward);
    $("sel-menu").addEventListener("click", function () {
      var m = selFirst(); if (!m) return;
      msgMenuTarget = { conv: state.openConv, msg: m, mine: me && String(m.senderId) === String(me.id) };
      showSheet($("msg-menu"));
    });
    document.querySelectorAll("#react-bar [data-react]").forEach(function (b) {
      b.addEventListener("click", function () {
        if (b.dataset.react === "+") {
          // More emoji: pick from the emoji sheet in reaction mode.
          window.__reactMode = true;
          showSheet($("emoji-sheet"));
          return;
        }
        selReact(b.dataset.react);
      });
    });
    document.querySelectorAll("#delete-sheet [data-del-act]").forEach(function (b) {
      b.addEventListener("click", function () {
        hideSheets();
        var act = b.dataset.delAct;
        if (act === "cancel") return;
        var c = state.openConv; if (!c) return;
        var msgs = selMessages();
        var mode = act === "everyone" ? "for-everyone" : "for-me";
        (function next(i) {
          if (i >= msgs.length) { clearSelection(); fetchThread(c); return; }
          apiPost("/api/chat-v2/messages/" + encodeURIComponent(msgs[i].id) + "/delete", { mode: mode }).then(function () { next(i + 1); });
        })(0);
      });
    });
    // Reply preview cancel
    $("reply-preview-cancel").addEventListener("click", clearReply);
    // VO-SECURE (web side): no context menu / long-press menu, no text
    // selection, no drag, no copy/cut on the view-once page. This stops
    // every in-page Save / Share / Forward path; it cannot block a
    // system screenshot in a browser (the APK wrapper's FLAG_SECURE
    // does that — see voSetSecure).
    (function () {
      var vp = $("vo-page"); if (!vp) return;
      ["contextmenu", "selectstart", "dragstart", "copy", "cut"].forEach(function (ev) {
        vp.addEventListener(ev, function (e) { e.preventDefault(); });
      });
    })();
    // Media viewer / link viewer
    $("media-viewer-close").addEventListener("click", closeMediaViewer);
    $("vo-page-back").addEventListener("click", closeVoPage);
    $("media-viewer-download").addEventListener("click", viewerSave);
    $("media-viewer-forward").addEventListener("click", viewerForward);
    $("media-viewer-more").addEventListener("click", function () { showSheet($("viewer-menu-sheet")); });
    document.querySelectorAll("#viewer-menu-sheet [data-viewer-act]").forEach(function (b) {
      b.addEventListener("click", function () {
        var act = b.dataset.viewerAct; hideSheets();
        if (act === "save") viewerSave();
        else if (act === "forward") viewerForward();
        else if (act === "share") { if (viewerState.viewOnce) { showMiniToast("View once media can't be shared"); return; } if (navigator.share) navigator.share({ url: viewerState.src || "", title: viewerState.name || "Media" }).catch(function () {}); else copyText(viewerState.src || ""); }
        else if (act === "info") showModal("Media info", "<p><strong>File:</strong> " + esc(viewerState.name || "Media") + "<br /><strong>Type:</strong> " + esc(viewerState.kind || "") + "<br /><strong>From:</strong> " + esc($("media-viewer-name").textContent || "") + "</p>", "OK");
      });
    });
    armMediaViewerGestures();
    $("link-viewer-close").addEventListener("click", closeLinkViewer);
    $("link-viewer-chrome").addEventListener("click", function () { openInChrome($("link-viewer-url").textContent); });
    // Status viewer
    $("status-viewer-back").addEventListener("click", closeStatusViewer);
    // Status: Add status opens the post sheet (photo/video/text)
    $("my-status").addEventListener("click", function () { showSheet($("status-sheet")); });
    $("status-file-btn").addEventListener("click", function () { $("status-file").click(); });
    $("status-file").addEventListener("change", function () {
      var f = $("status-file").files && $("status-file").files[0];
      var pv = $("status-preview"); pv.innerHTML = "";
      if (!f) return;
      var url = URL.createObjectURL(f);
      if (f.type.indexOf("video") === 0) { var v = document.createElement("video"); v.src = url; v.controls = true; pv.appendChild(v); }
      else { var im = document.createElement("img"); im.src = url; pv.appendChild(im); }
    });
    $("status-post-btn").addEventListener("click", postStatus);
    $("status-view-more").addEventListener("click", function () { statusShowAll = !statusShowAll; renderStatusList(); });
    // Calls shortcuts + keypad
    $("call-sc-call").addEventListener("click", function () { switchTab("chats"); setTimeout(function () { $("contact-search-input").focus(); }, 50); });
    $("call-sc-schedule").addEventListener("click", function () { showModal("Schedule call", "<p>Scheduling a call is not supported by the server yet — Coming soon.</p>", "OK"); });
    $("call-sc-keypad").addEventListener("click", function () { showSheet($("keypad-sheet")); });
    document.querySelectorAll("#keypad-grid [data-key]").forEach(function (b) {
      b.addEventListener("click", function () { $("keypad-display").textContent += b.dataset.key; });
    });
    $("keypad-clear").addEventListener("click", function () { $("keypad-display").textContent = ""; });
    $("keypad-search").addEventListener("click", function () {
      var q = $("keypad-display").textContent.trim(); hideSheets();
      if (!q) return;
      switchTab("chats");
      $("contact-search-input").value = q;
      searchUser();
    });
    // Thread three-dot menu
    $("thread-menu").addEventListener("click", function () { showSheet($("thread-menu-sheet")); });
    document.querySelectorAll("#thread-menu-sheet [data-thread-act]").forEach(function (b) {
      b.addEventListener("click", function () {
        var act = b.dataset.threadAct;
        hideSheets();
        if (act === "profile") openProfile();
        else if (act === "search") searchInChat();
        else if (act === "clear") clearChatConfirm();
        else if (act === "block") {
          var c = state.openConv; if (!c) return;
          var pid = convPeerId(c);
          if (!pid) { showModal("Block", "<p>Only a DM peer can be blocked.</p>", "OK"); return; }
          apiPost("/api/chat-v2/block", { userId: pid }).then(function () {
            var bl = lsGet("blocked"); bl.list = bl.list || [];
            if (!bl.list.some(function (x) { return String(x.id) === String(pid); })) bl.list.push({ id: pid, name: displayName(c) });
            lsSet("blocked", bl);
            state.openConv = null; switchTab("chats"); refreshConversations();
          });
        }
      });
    });
    // FAB: new chat
    $("fab-new-chat").addEventListener("click", function () { switchTab("chats"); setTimeout(function () { $("contact-search-input").focus(); }, 50); });
    // Profile page
    $("profile-back").addEventListener("click", function () { closeProfile(); if (topView() === "profile") consumeViewState(); afterViewClose(); });
    $("profile-menu").addEventListener("click", function () {
      var c = state.openConv; if (!c) return;
      if (isGroupConv(c)) showSheet($("group-menu-sheet"));
      else openRenameSheet();
    });
    $("profile-voice").addEventListener("click", function () { if (state.openConv) startCall(state.openConv, "audio"); });
    $("profile-video").addEventListener("click", function () { if (state.openConv) startCall(state.openConv, "video"); });
    $("profile-search").addEventListener("click", searchInChat);
    $("profile-edit-name").addEventListener("click", openRenameSheet);
    $("profile-create-group").addEventListener("click", function () {
      var c = state.openConv; if (!c) return;
      var pid = peerOf(c);
      openGroupSheet();
      if (pid && pid.username) $("group-users").value = pid.username;
    });
    $("profile-add-groups").addEventListener("click", function () { showModal("Add to groups", "<p>Open the group, tap its profile, then Add members.</p>", "OK"); });
    $("profile-remove-fav").addEventListener("click", function () {
      var c = state.openConv; if (!c) return;
      apiPost("/api/chat-v2/conversations/" + encodeURIComponent(c.id) + "/favorite", { favorite: false }).then(function () { refreshConversations(); });
    });
    $("profile-add-list").addEventListener("click", openListsSheet);
    $("profile-clear-chat").addEventListener("click", clearChatConfirm);
    [["profile-notif-toggle", "notif"], ["profile-mediavis-toggle", "mediavis"], ["profile-chatlock-toggle", "chatlock"]].forEach(function (pair) {
      var el = $(pair[0]); if (!el) return;
      el.addEventListener("click", function () {
        el.classList.toggle("on");
        var prefs = lsGet("convprefs"); prefs[state.openConv ? state.openConv.id : ""] = prefs[state.openConv ? state.openConv.id : ""] || {};
        prefs[state.openConv ? state.openConv.id : ""][pair[1]] = el.classList.contains("on");
        lsSet("convprefs", prefs);
      });
    });
    $("profile-disappear-row").addEventListener("click", function () {
      var el = $("profile-disappear");
      el.textContent = el.textContent === "Off" ? "24 hours" : el.textContent === "24 hours" ? "7 days" : "Off";
    });
    // Group profile: tabs + actions
    document.querySelectorAll("#profile-tabs [data-ptab]").forEach(function (b) {
      b.addEventListener("click", function () { setProfileTab(b.dataset.ptab); });
    });
    $("profile-desc-more").addEventListener("click", function () { $("profile-desc").style.webkitLineClamp = "unset"; $("profile-desc-more").classList.add("hidden"); });
    $("profile-g-call").addEventListener("click", function () { if (state.openConv) startCall(state.openConv, "video"); });
    $("profile-g-status").addEventListener("click", function () { closeProfile(); switchTab("updates"); });
    $("profile-g-share").addEventListener("click", function () {
      var c = state.openConv; if (!c) return;
      copyText(displayName(c) + " — " + ((c.members && c.members.length) || 0) + " members on A4CHAND V2");
    });
    $("profile-g-search").addEventListener("click", searchInChat);
    $("gp-disappear-row").addEventListener("click", function () {
      var el = $("gp-disappear");
      el.textContent = el.textContent === "Off" ? "24 hours" : el.textContent === "24 hours" ? "7 days" : "Off";
    });
    $("gp-chatlock-toggle").addEventListener("click", function () { $("gp-chatlock-toggle").classList.toggle("on"); });
    $("gp-similar").addEventListener("click", createSimilarGroup);
    $("gp-add-fav").addEventListener("click", function () {
      var c = state.openConv; if (!c) return;
      apiPost("/api/chat-v2/conversations/" + encodeURIComponent(c.id) + "/favorite", { favorite: true }).then(function () { refreshConversations(); });
    });
    $("gp-add-list").addEventListener("click", openListsSheet);
    $("gp-export").addEventListener("click", exportChat);
    $("gp-clear").addEventListener("click", clearChatConfirm);
    $("gp-leave").addEventListener("click", function () {
      var c = state.openConv; if (!c) return;
      showModal("Leave group?", "<p>You will leave this group and stop getting its messages.</p>", "Leave", function () {
        apiDelete("/api/chat-v2/conversations/" + encodeURIComponent(c.id)).then(function () {
          state.openConv = null; closeProfile(); switchTab("chats"); refreshConversations();
        });
      });
    });
    // (2026-12-06) Delete group for EVERYONE — creator/admin only (the row
    // itself is hidden for other members in openProfile).
    $("gp-delete-group").addEventListener("click", function () {
      var c = state.openConv;
      if (!c || !isGroupConv(c) || !canAddMembers(c)) return;
      showModal("Delete group?", "<p>This deletes the group for EVERYONE — every member loses it and all its messages are gone. This cannot be undone.</p>", "Delete group", function () {
        apiDelete("/api/chat-v2/conversations/" + encodeURIComponent(c.id) + "?forEveryone=1").then(function () {
          state.openConv = null; closeProfile(); switchTab("chats"); refreshConversations();
        });
      });
    });
    $("gp-report").addEventListener("click", function () {
      showModal("Report group", '<textarea id="report-text" rows="3" placeholder="What is wrong with this group?"></textarea><p class="hint">Saved on this device — send it to the main admin in Chat V2 if you want action.</p>', "Report", function () {
        var reps = lsGet("reports"); reps.items = reps.items || [];
        reps.items.push({ convId: state.openConv && state.openConv.id, text: $("report-text").value, at: Date.now() });
        lsSet("reports", reps);
      });
    });
    // Group three-dot menu
    document.querySelectorAll("#group-menu-sheet [data-group-act]").forEach(function (b) {
      b.addEventListener("click", function () {
        var act = b.dataset.groupAct;
        hideSheets();
        if (act === "add-members") openAddMembersSheet();
        else if (act === "edit-name" || act === "edit-desc") openRenameSheet();
        else if (act === "similar") createSimilarGroup();
        else if (act === "export") exportChat();
      });
    });
    $("add-members-search").addEventListener("input", renderAddMembersList);
    $("add-members-submit").addEventListener("click", submitAddMembers);
    $("add-members-cancel").addEventListener("click", hideSheets);
    // Settings page + own profile
    $("settings-back").addEventListener("click", function () { switchTab("chats"); });
    $("settings-hero").addEventListener("click", openOwnProfile);
    document.querySelectorAll("#settings-list [data-set]").forEach(function (row) {
      row.addEventListener("click", function () { openSettingsRow(row.dataset.set); });
    });
    $("ownp-back").addEventListener("click", function () { openSettingsPage(true); });
    $("ownp-dp-btn").addEventListener("click", function () { $("ownp-dp-file").click(); });
    $("ownp-dp-file").addEventListener("change", function () {
      var f = $("ownp-dp-file").files && $("ownp-dp-file").files[0]; if (!f) return;
      $("ownp-note").textContent = "Uploading…";
      apiUpload(f).then(function (up) {
        if (!up) { $("ownp-note").textContent = "Upload failed."; return; }
        saveProfileFields({ dpUrl: up.url }, $("ownp-note"));
      });
    });
    $("ownp-name-row").addEventListener("click", function () {
      showModal("Name", '<input id="ownp-name-input" type="text" value="' + esc(me && me.name || "") + '" />', "Save", function () {
        var v = $("ownp-name-input").value.trim(); if (v) saveProfileFields({ name: v }, $("ownp-note"));
      });
    });
    $("ownp-about-row").addEventListener("click", function () {
      showModal("About", '<input id="ownp-about-input" type="text" value="' + esc(lsGet("about").text || "") + '" placeholder="Set About" />', "Save", function () {
        var v = $("ownp-about-input").value.trim();
        var a = lsGet("about"); a.text = v; lsSet("about", a);
        renderOwnProfile();
      });
    });
    $("ownp-username-row").addEventListener("click", function () {
      showModal("Username", '<input id="ownp-username-input" type="text" value="' + esc(me && me.username || "") + '" />', "Save", function () {
        var v = $("ownp-username-input").value.trim(); if (v) saveProfileFields({ username: v }, $("ownp-note"));
      });
    });
    // Phone row (own number only): tap to add/change it; it is saved on the
    // server and shown again every time Settings / Profile is opened.
    // Empty + Save clears it. Nobody else ever sees this number.
    var ownpPhoneRow = $("ownp-phone-row");
    if (ownpPhoneRow) ownpPhoneRow.addEventListener("click", function () {
      showModal("Phone", '<input id="ownp-phone-input" type="tel" inputmode="tel" value="' + esc(me && me.phone || "") + '" placeholder="e.g. +92 300 1234567" />', "Save", function () {
        var v = $("ownp-phone-input").value.trim();
        saveProfileFields({ phone: v }, $("ownp-note"));
      });
    });
    $("ownp-links-row").addEventListener("click", function () {
      showModal("Links", '<input id="ownp-link-input" type="text" placeholder="https://…" />', "Add", function () {
        var v = $("ownp-link-input").value.trim(); if (!v) return;
        var l = lsGet("links"); l.items = l.items || []; l.items.push(v); lsSet("links", l);
        renderOwnProfile();
      });
    });
    // Settings sheets
    $("cs-export").addEventListener("click", exportAllChats);
    $("cs-close").addEventListener("click", hideSheets);
    $("app-theme").addEventListener("change", saveAppearance);
    $("chat-tint").addEventListener("change", saveAppearance);
    $("font-size-range").addEventListener("input", saveAppearance);
    $("tone-msg").addEventListener("change", saveTones);
    $("tone-group").addEventListener("change", saveTones);
    $("tone-call").addEventListener("change", saveTones);
    var ts = $("tone-sounds"); if (ts) ts.addEventListener("change", saveTones);
    var tv = $("tone-vibrate"); if (tv) tv.addEventListener("change", saveTones);
    $("lang-en").addEventListener("click", function () { setLang("en"); });
    $("lang-hinglish").addEventListener("click", function () { setLang("hinglish"); });
    $("help-close").addEventListener("click", hideSheets);
    // No auto-scroll while reading old history: track near-bottom live;
    // scrolling back to the bottom hides the "New messages" pill.
    var threadBodyEl = $("thread-body");
    if (threadBodyEl) threadBodyEl.addEventListener("scroll", function () { if (isThreadNearBottom()) hideNewMsgPill(); }, { passive: true });
    var newMsgPill = $("new-msg-pill");
    if (newMsgPill) newMsgPill.addEventListener("click", function () { scrollThreadToBottom(); hideNewMsgPill(); });
    // Fix pack 2026-12-02: arm every sheet (X / backdrop / swipe-down / back)
    // and swap all emoji UI icons for WhatsApp-style outline SVGs.
    armSheets();
    iconizeUI();
    $("bc-create").addEventListener("click", createBroadcast);
    $("bc-send").addEventListener("click", sendBroadcast);
    // Call screen share
    $("call-share").addEventListener("click", toggleScreenShare);
    // Groups / favorites / rename
    $("group-create-confirm").addEventListener("click", createGroup);
    $("rename-save").addEventListener("click", saveRename);
    // Updates / channels (my-status now opens the post sheet — wired above)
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
      if (!j || (!j.user && !j.id)) { showGate(); return; } // panel /api/auth/me: flat user ({id}) or {user}
      var authUser = j.user || j;
      // Identity from the chat-v2 contract; fall back to the panel auth user.
      api("/api/chat-v2/me").then(function (m2) {
        me = m2 || authUser;
        me.username = me.username || me.name || "";
        // F7: the server-side theme (if any) wins over the device copy, then
        // re-apply — boot() applied the theme before `me` was known, so the
        // per-user choice was never read until now.
        if (me.theme === "light" || me.theme === "dark") {
          var srvA = appearanceGet(); srvA.theme = me.theme; appearanceSet(srvA);
        }
        applyAppearance();
        outbox = loadOutbox(); // per-user key; wipes the previous account's outbox
        $("main").classList.remove("hidden");
        buildPanelMenu(); // re-build now that me is known (Channels: main admin only)
        renderMyAvatar();
        var mp2 = $("my-presence"); if (mp2) { mp2.textContent = navigator.onLine ? "online" : "offline"; mp2.classList.toggle("presence-online", navigator.onLine); }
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
        // Scheduled messages fire while Chat V2 is open.
        setInterval(checkScheduled, 15000);
        checkScheduled();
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
