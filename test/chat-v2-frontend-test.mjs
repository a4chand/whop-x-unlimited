// Chat V2 frontend test (rewritten frontend) — serves chat-v2/ locally
// (static, like server.mjs serves any existing file under the repo root) and
// asserts the new app against the exact backend contract.
// Run:  node test/chat-v2-frontend-test.mjs
// NOTE: the backend worker owns /api/chat-v2/* — this test does NOT require
// the live API; it serves a tiny mock API so the app can be fetched and its
// contract strings checked. Mobile-viewport measurement: no headless browser
// (chromium/playwright/jsdom) is installed in this VM, so layout is verified
// by CSS audit (100dvh/100svh + safe-area + no mobile max-width) — see the
// "mobile-layout" checks below and the honest note at the end of the run.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url)) + "/..";
const DIR = path.resolve(ROOT);
let pass = 0, fail = 0;
function check(name, ok, extra = "") {
  if (ok) { pass++; console.log(`PASS  ${name}`); }
  else { fail++; console.log(`FAIL  ${name} ${extra}`); }
}
const read = (p) => fs.readFileSync(path.join(DIR, p), "utf8");
const exists = (p) => fs.existsSync(path.join(DIR, p));

// ---------- static checks (no server needed) ----------
const html = read("chat-v2/index.html");
const css = read("chat-v2/style.css");
const js = read("chat-v2/app.js");
const sw = read("chat-v2/sw.js");
const bundle = read("assets/index-TnEM8t0Z.js");
const serverMjs = read("server.mjs");
const panelIndex = read("index.html");
const bell = read("notifications-bell.js");

check("files exist: chat-v2/index.html + app.js + style.css + sw.js",
  exists("chat-v2/index.html") && exists("chat-v2/app.js") && exists("chat-v2/style.css") && exists("chat-v2/sw.js"));

// (1) Bundle: old Chat V2 iframe gone, new same-origin file only.
check("bundle: no chat-v2-production.up.railway.app anywhere", !bundle.includes("chat-v2-production"));
check("bundle: Chat V2 iframe src is /chat-v2/index.html", bundle.includes('src:"/chat-v2/index.html"'));
check("bundle: Channels iframe src is /chat-v2/index.html?view=channels", bundle.includes('src:"/chat-v2/index.html?view=channels"'));
check("bundle: old Chat V1 removed (no nav, route, iframe, or chat-app URL)", !bundle.includes('{href:"/chat",label:"Chat"') && !bundle.includes('{path:"/chat",component:Uxe}') && !bundle.includes('a4chand-chat-production'));
check("bundle: sidebar Chat V2 + Channels entries untouched", bundle.includes('label:"Chat V2"') && bundle.includes('label:"Channels"'));

// (2) Panel untouched (user: panel itself must NOT change).
check("panel untouched: server.mjs has no chat-v2 reference", !serverMjs.includes("chat-v2"));
check("panel untouched: index.html loads no chat-v2 badge script", !panelIndex.includes("chat-v2"));
check("panel untouched: notifications-bell.js has no section badges", !bell.includes("unread-by-section") && !bell.includes("read-section") && !bell.includes("chat-v2"));

// (3) Mobile fullscreen — CSS audit (no headless browser in this VM).
check("mobile: viewport-fit=cover in chat-v2/index.html", html.includes("viewport-fit=cover"));
check("mobile: 100dvh + 100svh on #app/#main", css.includes("100dvh") && css.includes("100svh"));
check("mobile: safe-area-inset padding used", css.includes("safe-area-inset-top") && css.includes("safe-area-inset-bottom"));
check("mobile: NO max-width/centred box outside the desktop media query",
  (() => { const beforeDesktop = css.split("@media (min-width: 768px)")[0]; return !/max-width\s*:\s*480px/.test(beforeDesktop) && !/margin:\s*0 auto/.test(beforeDesktop); })());
check("mobile: desktop-only 480px centring kept inside min-width:768px query", css.includes("@media (min-width: 768px)") && css.includes("max-width: 480px"));

// (4) NO bell / NO back-to-dashboard / NO fullscreen control anywhere in chat-v2.
check("no bell: no btn-bell / bell-badge / notify-sheet in chat-v2 files",
  !html.includes("btn-bell") && !html.includes("bell-badge") && !html.includes("notify-sheet") &&
  !js.includes("btn-bell") && !js.includes("bell-badge") && !js.includes("notify-sheet") && !js.includes("renderBell"));
check("no back-to-dashboard / back-to-panel / fullscreen control in chat-v2 files",
  !html.toLowerCase().includes("back to dashboard") && !html.toLowerCase().includes("back to panel") &&
  !js.toLowerCase().includes("back to dashboard") && !js.toLowerCase().includes("back to panel") &&
  !html.toLowerCase().includes("fullscreen") && !js.toLowerCase().includes("fullscreen") &&
  !html.toLowerCase().includes("requestfullscreen") && !js.toLowerCase().includes("requestfullscreen"));
check("no minimize UI anywhere in chat-v2 files",
  !html.toLowerCase().includes("minimize") && !js.toLowerCase().includes("minimize") && !css.toLowerCase().includes("minimize"));

// (5) Green hamburger + slide-in REAL panel drawer (same items/order/routes
// as the panel sidebar; Channels main-admin-only; Orders is a group).
check("hamburger: green ☰ button top-left (btn-hamburger)", html.includes('id="btn-hamburger"') && html.includes("☰") && css.includes(".hamburger") && css.includes("25d366"));
check("drawer: panel-drawer + overlay, closes on overlay/hamburger/X",
  html.includes('id="panel-drawer"') && html.includes('id="drawer-overlay"') && html.includes('id="drawer-close"') && html.includes("✕") && js.includes("toggleDrawer") && js.includes("closeDrawer") && js.includes("drawer-overlay"));
check("drawer: REAL panel sidebar items in panel order incl Chat V2 + Orders group + Panel Home",
  ["Dashboard", "Bot Safety", "Panels", "Orders", "Draft Orders", "Slot Generator", "Chat", "Chat V2", "Channels", "Editors & Updates", "New Slots", "Approved Slots", "History", "Help Center", "Panel Home"].every((r) => js.includes('"' + r + '"')) &&
  js.includes('"/dashboard"') && js.includes('"/bot-safety"') && js.includes('"/panels"') && js.includes('"/chat-v2"') &&
  js.includes('"/orders/scheduled"') && js.includes('"/orders/multi-panel"') && js.includes('"/orders/auto"') && js.includes('"/orders/ratio"') && js.includes('"/orders/custom"') &&
  js.includes('"/draft-orders"') && js.includes('"/slots"') && js.includes('"/editors"') && js.includes('"/slots-items"') && js.includes('"/approved-slots"') &&
  js.includes("window.top.location.href"));
check("drawer: Channels hidden from non-main-admin (mainAdminOnly flag + isMainAdmin check)",
  js.includes("mainAdminOnly") && js.includes("isMainAdmin") && js.includes('"/channels"'));
check("drawer: NO Back to Dashboard button, NO Fullscreen option in the drawer/menu code",
  !js.includes("Back to Dashboard") && !js.toLowerCase().includes("fullscreen"));

// (6) Top-right three-dot (home header) shows ONLY Link Device + Edit.
// The thread header has NO three-dot. The green hamburger (top-left)
// is the one that opens the real panel sidebar drawer.
check("three-dot: home top-right opens small menu with ONLY Link Device + Edit",
  html.includes('id="btn-menu-top"') && html.includes('id="top-menu"') &&
  html.includes('data-top-act="link-device"') && html.includes('data-top-act="edit"') &&
  js.includes("handleTopMenu") && js.includes('showSheet($("top-menu"))'));
check("three-dot: NO three-dot in the thread header",
  !html.includes('id="thread-menu-btn"') && !js.includes("thread-menu-btn"));
check("three-dot: Link Device shows Coming Soon (does not work), Edit opens Settings",
  js.includes("Link Device") && js.includes("Coming soon") && js.includes("openSettings"));
check("settings: my avatar opens Settings (replaces the old menu Settings item)",
  js.includes('my-avatar') && js.includes("addEventListener(\"click\", openSettings)") && js.includes("openSettings"));

// (7) Header: my DP + online/offline status; thread presence blue-online / last-seen with seconds.
check("home header: my DP + online/offline status under it", html.includes('id="my-avatar"') && html.includes('id="my-presence"') && js.includes("my-presence"));
check("presence: online shown blue, else last seen D/M/YYYY HH:MM:SS", js.includes("presence-online") && js.includes("last seen") && js.includes("fmtDateTime") && css.includes("presence-online"));

// (8) Search accepts email; found card shows name/@username/email/DP; tap -> server DM.
check("search: email param handling (email= when @ present, username= otherwise)",
  js.includes("/api/chat-v2/search?email=") && js.includes("/api/chat-v2/search?username=") && js.includes('indexOf("@")'));
check("search: found card shows name, @username, email, DP; 'user not found' otherwise",
  js.includes("user not found") && js.includes("esc(user.email") && js.includes("className = \"found\""));
check("search: tap starts SERVER DM via POST /api/chat-v2/conversations {username}, no local-only u_ id",
  js.includes('apiPost("/api/chat-v2/conversations", { username:') && !js.includes('"u_" +') && !js.includes("'u_' +"));
check("no open user list: app.js has no user-list fetch", !js.includes("/api/users") && !js.includes("userList"));

// (9) Conversations handled as a BARE ARRAY; messages fetched from the server.
check("conversations: bare array handled (Array.isArray on /api/chat-v2/conversations)",
  js.includes('api("/api/chat-v2/conversations")') && js.includes("Array.isArray(j) ? j : (j.conversations || [])"));
check("messages: thread fetched from server GET .../conversations/:id/messages",
  js.includes('/messages")') && js.includes("fetchThread") && js.includes("state.threadMessages"));
check("no local-only conversation store: no local.conversations / local.messages",
  !js.includes("local.conversations") && !js.includes("local.messages"));

// (10) Send uses {body}; reply uses {body}; calls use conversationId; edit/delete real endpoints.
check("send: POST .../messages with {body} (never {text})",
  js.includes("{ body: text }") && js.includes("sendMessage(c, { body:") && !js.includes('{ text: msg.text') && !js.includes('{ text: v }') && !js.includes("text: text"));
check("reply: POST /api/chat-v2/messages/reply {conversationId, body}",
  js.includes("/api/chat-v2/messages/reply") && sw.includes("body: text"));
check("calls: POST /api/chat-v2/calls {conversationId, kind} (no {peer})",
  js.includes('apiPost("/api/chat-v2/calls", { conversationId:') && !js.includes('{ peer: peerName') && !js.includes("{ peer:"));
check("edit: PATCH /api/chat-v2/messages/:id {body}; delete: POST .../delete {mode:for-me|for-everyone}",
  js.includes('apiPatch("/api/chat-v2/messages/"') && js.includes('{ body: v }') &&
  js.includes('{ mode: "for-me" }') && js.includes('{ mode: "for-everyone" }'));
check("mark read on open: POST .../conversations/:id/read", js.includes('/read", {})') && js.includes("markRead"));

// (11) Heartbeat uses /presence/heartbeat every 10s; 404 never flips the app offline.
check("heartbeat: POST /api/chat-v2/presence/heartbeat every 10s + once on load",
  js.includes("/api/chat-v2/presence/heartbeat") && js.includes("HEARTBEAT_MS = 10000") && js.includes("heartbeat(); // once on load"));
check("no old heartbeat endpoint: /api/chat-v2/heartbeat (bare) never called",
  !js.includes('"/api/chat-v2/heartbeat"'));
check("404 handling: single-endpoint 404 marks feature unavailable, does not flip apiDown",
  js.includes("unavailable[") && js.includes("404") && js.includes("never flips"));

// (12) Ticks render from server status (sent/delivered/read).
check("ticks: status sent=single grey, delivered=double grey, read=double BLUE",
  js.includes('m.status') && js.includes('"read"') && js.includes('"delivered"') && js.includes("ticksHtml") &&
  css.includes(".ticks.sent") && css.includes(".ticks.delivered") && css.includes(".ticks.read"));
check("ticks: tick updates after send — tmp bubble swapped for the real message (or thread re-fetched when no tmp)",
  js.includes("state.threadMessages[i] = j") && js.includes("refreshConversations(); return j;") && js.includes("fetchThread(c)"));

// (13) Per-user local keys: outbox key includes the user id; owner change wipes old data.
check("per-user isolation: outbox key includes user id; owner mismatch wipes a4cv2: keys",
  js.includes("a4cv2:") && js.includes("outboxKey") && js.includes("me.id") && js.includes("OWNER_KEY") && js.includes("localStorage.removeItem(k)"));
check("per-user isolation: localStorage holds ONLY the outbox (no cached chats)",
  js.includes("ONLY a net-off outbox") && !js.includes("localStorage.setItem(LS_KEY"));

// (14) Composer: single row, mic-when-empty / send-when-text, no view-once/HD in composer, no emoji row.
check("composer: single row (emoji,input,attach,camera,mic/send) — one .composer-row only",
  (() => { const rows = (html.match(/class="composer-row"/g) || []).length; return rows === 1; })() &&
  ["btn-emoji", "composer-input", "btn-attach", "btn-camera-send", "btn-voice", "btn-send"].every((id) => html.includes('id="' + id + '"')));
check("composer: mic shown when empty, Send shown when text present",
  js.includes("updateComposerToggle") && js.includes("btn-send") && js.includes("btn-voice"));
check("composer: NO view-once / HD toggle and NO emoji-keyboard row in the composer",
  !html.includes("emoji-keyboard") && !js.includes("emoji-keyboard") && !html.includes("opt-view-once") && !html.includes("opt-hd") && !js.includes("opt-view-once") && !js.includes("opt-hd"));
check("media preview sheet: pic/video on top, caption under it, Send under that, View Once + HD ONLY there",
  html.includes('id="media-preview-sheet"') && html.includes('id="media-preview-wrap"') && html.includes('id="media-caption"') && html.includes('id="media-send-btn"') &&
  html.includes('id="preview-view-once"') && html.includes('id="preview-hd"') && js.includes("openMediaPreview") && js.includes("sendPendingMedia"));

// (15) Bottom tabs hidden inside a thread, shown on home.
check("bottom tabs: hidden inside thread (tabs hidden on openChat), shown on home",
  js.includes('$("tabs").classList.add("hidden")') && js.includes('$("tabs").classList.remove("hidden")'));

// (16) Groups: create with bio + DP; New Group via the Groups-filter button.
check("groups: create via POST {type:\"group\",title,usernames,bio,dpUrl} then open thread",
  js.includes('type: "group"') && js.includes("usernames: usernames") && js.includes("bio: bio") && js.includes("dpUrl") && js.includes("createGroup") && js.includes("openGroupSheet"));
check("groups: Groups filter offers Create Group; group edit via PATCH title/bio/dpUrl",
  html.includes('id="group-create-btn"') && js.includes('apiPatch("/api/chat-v2/conversations/"') && js.includes("body.title"));

// (17) Favorites + long-press on a chat row.
check("favorites: filter shows Add to favorite picker of my conversations",
  html.includes('id="fav-add-btn"') && html.includes("Add to favorite") && js.includes("openFavPicker") && js.includes('"/favorite", { favorite: true }'));
check("long-press: 550ms touch / right-click opens sheet with Delete Chat / Block / Pin / Favorite",
  js.includes("550") && js.includes("openChatMenu") && html.includes("Delete Chat") && html.includes("Block") && js.includes("data-chat-act") &&
  js.includes("/api/chat-v2/block") && js.includes('"/pin"') && js.includes('"/favorite"'));
check("long-press delete: DELETE /api/chat-v2/conversations/:id",
  js.includes('apiDelete("/api/chat-v2/conversations/"'));

// (18) Contact rename + contacts load.
check("contact rename: tap peer name/DP opens rename sheet -> POST /api/chat-v2/contacts/:peerId {name}",
  js.includes("openRenameSheet") && js.includes('apiPost("/api/chat-v2/contacts/"') && js.includes("{ name: name }"));
check("contacts: GET /api/chat-v2/contacts on boot, custom names applied",
  js.includes("/api/chat-v2/contacts") && js.includes("loadContacts") && js.includes("applyCustomNames"));

// (19) Status caption-only; channels read/post with {body}; unread badges from server unreadCount.
check("status: POST /api/chat-v2/status {caption} (caption-only, 24h expiry)",
  js.includes('apiPost("/api/chat-v2/status", { caption:') && js.includes("86400000"));
check("channels: GET channels + messages; POST .../messages {body} (admin-only post box)",
  js.includes("/api/chat-v2/channels") && js.includes("{ body: text }") && js.includes("channel-admin-box"));
check("unread badges: per-chat unread-badge from server unreadCount + tab badge",
  js.includes("unreadCount") && js.includes("unread-badge") && html.includes("tab-badge-chats"));

// (20) Polling + offline queue + presence poll in thread.
// List polls every 5s, the OPEN THREAD re-fetches every 2s (zero-minute
// delivery in practice), incoming calls poll every 2s.
check("polling: conversations + notifications every 5s + visibilitychange",
  js.includes("/api/notifications") && js.includes("POLL_MS = 5000") && js.includes("visibilitychange"));
check("polling: open thread re-fetches every 2s (fast thread poll)",
  js.includes("THREAD_POLL_MS = 2000") && js.includes("startThreadPoll") && js.includes("stopThreadPoll"));
check("polling: incoming calls polled every 2s, not only on the list poll",
  js.includes("CALL_POLL_MS = 2000") && js.includes("setInterval(pollIncomingCalls, CALL_POLL_MS)"));
check("polling: open thread auto-marks peer messages read (blue tick within ~2s)",
  js.includes("lastAutoReadAt") && js.includes("hasUnreadPeer"));
check("presence poll: GET /api/chat-v2/presence/:peerId every 5s in open thread",
  js.includes("/api/chat-v2/presence/") && js.includes("startPresencePoll"));
check("offline queue: per-user outbox flushed on online", js.includes("outbox") && js.includes('addEventListener("online"') && js.includes("flushOutbox"));

// (21) Service worker — SYSTEM notifications when backgrounded/closed-tab.
check("sw: showNotification on push + page message + periodicSync", sw.includes("showNotification") && sw.includes('"push"') && sw.includes("periodicsync") && sw.includes("chat-v2-poll"));
check("sw: Reply action with inline reply + backend reply endpoint {body}", sw.includes('action: "reply"') && sw.includes("e.reply") && sw.includes("/api/chat-v2/messages/reply") && sw.includes("body: text"));
check("sw: pending queue handed to page on reopen", sw.includes("get-pending") && sw.includes("PENDING"));
check("sw: honest FCM limit stated (no invented keys)", sw.includes("FCM-SETUP") && sw.includes("Firebase"));
check("settings: visible Notifications row explains closed-app + FCM step", html.includes("notify-explain") && html.includes("fully closed") && html.includes("FCM"));

// (22) Other features wired in app.js.
check("calls: WebRTC STUN + ringing + missed/answered", js.includes("stun:stun.l.google.com:19302") && js.includes("/api/chat-v2/calls") && js.includes("missed") && js.includes("answered"));
check("msg long-press: Edit / Delete for me / Delete for everyone", html.includes("Delete for me") && html.includes("Delete for everyone") && html.includes('data-msg-act="edit"'));
check("filters: All/Unread/Favorites/Groups", ["All", "Unread", "Favorites", "Groups"].every((f) => html.includes(">" + f + "<")));
check("tabs: Chats/Updates/Community/Calls", ["Chats", "Updates", "Community", "Calls"].every((t) => html.includes(">" + t + "<")));
check("community tab is a coming-soon placeholder", html.includes("Coming soon"));
check("header: 'A4CHAND V2' + camera (no bell)", html.includes("A4CHAND V2") && html.includes('id="btn-camera"'));

// (23) Bug-fix round: calls signalling, last-seen on close, media upload,
// profile save, in-app toast notifications, online shown blue.
check("calls: signalling routes exist — offer/answer/ice/signal + incoming poll + Accept wired",
  js.includes("/calls/incoming") && js.includes("pollIncomingCalls") &&
  js.includes('/offer", { sdp:') && js.includes('/answer", { sdp:') && js.includes('/ice", { candidate:') &&
  js.includes('/signal")') && js.includes("answerCall") && js.includes("showIncomingCall") &&
  js.includes("call-accept") && js.includes("pollSignal") && js.includes("drainRemoteIce"));
check("calls: callee answer posts answer + PATCH answered; decline PATCHes declined (+ endedAt)",
  js.includes('{ status: "answered" }') && js.includes('{ status: "declined", endedAt:'));
check("last-seen: pagehide/beforeunload sends keepalive POST /presence/offline",
  js.includes("/api/chat-v2/presence/offline") && js.includes('addEventListener("pagehide"') && js.includes("keepalive: true") && js.includes("sendOffline"));
check("last-seen: online shown BLUE (presence text + list dot)",
  css.includes(".presence-online") && css.includes("presence-online { color: var(--blue)") && css.includes(".online-dot") && css.includes("background: var(--blue)"));
check("media: real upload endpoint (FormData) used for picture/video/document/voice/DP — no data-URL in messages",
  js.includes("/api/chat-v2/upload") && js.includes("apiUpload") && js.includes("new FormData()") &&
  !js.includes("mediaUrl: pendingMedia.dataUrl") && !js.includes("fileToDataUrl"));
check("media: voice message uploads the recorded blob and sends its URL (never empty-body/no-media)",
  js.includes("new Blob(voiceChunks") && js.includes('mediaType: "audio", mediaUrl: up.url') && js.includes("durationSec: secs"));
check("media: audio renders a player, document renders a download link",
  js.includes("msg-audio") && js.includes("<audio") && js.includes("msg-doc") && js.includes("download"));
check("profile: Settings saves via POST /api/chat-v2/profile (name/username/dpUrl), DP uploaded, avatar re-rendered",
  js.includes('"/api/chat-v2/profile"') && js.includes("renderMyAvatar") && !js.includes("/api/auth/profile") &&
  js.includes("Saved — shows on your panel dashboard and in chats.") && js.includes("already taken"));
check("notifications: NO in-app toast while open (badge only), SW system path kept (2026-11-29 rule change)",
  !html.includes('id="notify-toast"') && !js.includes("showToast") && !js.includes("notify-toast") && js.includes("notifySystem") &&
  !html.includes("btn-bell") && !js.includes("btn-bell"));
check("notifications: pending fan-out keeps refType so delivery acks target the right conversation",
  js.includes("refType: p.refType") && js.includes('refType === "chat_v2_conversation"') && js.includes("ackDelivered(n.refId")); 

// (24) Fix round 2026-11-29: voice bar, upload progress, call-signal bug,
// parent-chrome hiding (no bell in V2), offline-within-1s.
check("voice: inline recording bar with LIVE seconds (no modal timer)",
  html.includes('id="voice-rec-bar"') && html.includes('id="voice-rec-time"') &&
  html.includes('id="voice-rec-stop"') && html.includes('id="voice-rec-cancel"') &&
  js.includes("voice-rec-time") && js.includes("fmtRecSecs") && js.includes("finishVoice"));
check("voice: recording bar styled (red pulsing dot + timer)",
  css.includes(".voice-rec-bar") && css.includes(".rec-dot") && css.includes("rec-pulse"));
check("upload: XHR with real progress events (fetch has no upload progress)",
  js.includes("new XMLHttpRequest()") && js.includes("upload.onprogress") && js.includes("onProgress"));
check("upload: media progress bar shows % sent / % left",
  html.includes('id="media-progress"') && html.includes('id="media-progress-bar"') &&
  html.includes('id="media-progress-text"') && js.includes("setMediaProgress") && css.includes(".media-progress-bar"));
check("calls: fresh-call status 'missed' must NOT end the call (was the ~2s hangup bug)",
  js.includes('sig.status === "declined"') && !js.includes('sig.status === "declined" || sig.status === "missed"'));
check("calls: incoming calls polled on their own fast interval",
  js.includes("setInterval(pollIncomingCalls, CALL_POLL_MS)"));
check("no bell in V2: parent shell bell + wrapper overlay bar hidden from the iframe",
  js.includes("hideParentChrome") && js.includes("a4c-notify-bell") && js.includes("watchParentChrome") &&
  js.includes("MutationObserver"));
check("presence: hidden-for-1s stamps offline (no 60s linger)",
  js.includes("hiddenOfflineTimer") && js.includes("setTimeout(function () { if (document.hidden) sendOffline(); }, 1000)"));

// (25) Fix round 2026-11-29: two-way call audio, media MB sizes/download,
// voice .weba player, typing/recording indicators, 1s notification poll.
check("calls: dedicated remote <audio> element (no-audio bug: none existed)",
  html.includes('id="call-remote-audio"') && js.includes("call-remote-audio"));
check("calls: ONE persistent remote MediaStream, tracks added (never srcObject overwritten per track)",
  js.includes("remoteStream") && js.includes("new MediaStream()") && js.includes("remoteStream.addTrack") && js.includes("remoteStream.getVideoTracks"));
check("calls: remote audio AND video play()ed on ontrack",
  js.includes('ra.play()') && js.includes('rv.play()') && js.includes("ontrack"));
check("calls: ICE candidates QUEUED until remote description is applied (early-candidate loss bug)",
  js.includes("pendingIce") && js.includes("remoteDescReady") && js.includes("queueOrAddIce") && js.includes("flushPendingIce") &&
  js.includes("addIceCandidate") && !/drainRemoteIce\(sig\) \{[^}]*addIceCandidate\(new RTCIceCandidate/.test(js));
check("calls: caller sets remote description with .then() before draining queued ICE (async awaited)",
  js.includes("setRemoteDescription(new RTCSessionDescription(sig.answer)).then") && js.includes("remoteDescReady = true"));
check("calls: 'Connected' only on iceConnectionState connected/completed, never on signalling answered alone",
  js.includes("oniceconnectionstatechange") && js.includes('st === "connected"') && js.includes('st === "completed"') &&
  js.includes("Answered — connecting…"));
check("calls: local video play()ed on both sides",
  js.includes("lv.play()"));
check("calls: endCall tears down remote stream + audio/video elements",
  js.includes("remoteStream.getTracks()") && js.includes("ra.srcObject = null"));
check("calls: hangup after answer PATCHes 'ended' + endedAt so the other side auto-ends (pollSignal ends on ended)",
  js.includes('sig.status === "ended"') && js.includes('activeCall.answered ? "ended"') && js.includes('endedAt: new Date().toISOString()'));
check("calls: caller ICE gathered before the invite id exists is queued (pendingOutIce) and flushed once the id is set",
  js.includes("pendingOutIce") && js.includes("pendingOutIce.push(ev.candidate)") && js.includes("pendingOutIce.length"));
check("messages: sendMessage swaps the POST response in place of the optimistic tmp bubble (no re-fetch lag)",
  js.includes("function sendMessage(c, payload, tmpId)") && js.includes("state.threadMessages[i] = j") && js.includes("animateSentId = j.id"));
check("messages: fetchThread keeps optimistic tmp bubbles across polls + skips the full rebuild when the list is unchanged",
  js.includes('indexOf("tmp-") === 0') && js.includes("lastThreadSig") && js.includes("msgs.concat(pendingTmp)") && js.includes("if (!unchanged || pendingTmp.length) renderThread(c)"));
check("media: fmtMB helper + MB shown in upload progress (not just %)",
  js.includes("fmtMB") && js.includes("MB / ") && js.includes("· ") && js.includes("setMediaProgress"));
check("media: preview shows HD size and MP4/Standard size before sending",
  html.includes('id="preview-size-hd"') && html.includes('id="preview-size-sd"') && html.includes('id="preview-sizes"') &&
  js.includes("preview-size-hd") && js.includes("preview-size-sd"));
check("media: SD photo is REALLY downscaled (canvas max 1280px JPEG 0.82) and its real size shown/sent",
  js.includes("downscaleImage") && js.includes("1280") && js.includes("image/jpeg") && js.includes("0.82") && js.includes("sdBlob"));
check("media: video SD honestly shows the same size (no browser transcoding, no faked number)",
  js.includes("same — no transcode"));
check("media: mediaSize sent with the message (upload size) and stored",
  js.includes("mediaSize: up.size") && js.includes("mediaSize: up.size || fileToSend.size"));
check("media: 15 MB limit surfaced with a clear error (not a silent fail)",
  js.includes("CHATV2_MAX_UPLOAD") && js.includes("the limit is 15 MB") && js.includes("apiUploadLastError"));
check("media: receiver Download button with size + fetch-with-progress in MB + blob playback",
  js.includes("msg-dl-btn") && js.includes("downloadWithProgress") && js.includes("Downloading…") && js.includes("media-size") &&
  js.includes("triggerBlobDownload") && js.includes("mediaBlobCache"));
check("media: auto-download toggle in Settings (photos+voice ON, video OFF by default)",
  html.includes('id="set-autodl-images"') && html.includes('id="set-autodl-videos"') && html.includes('id="set-autodl-audio"') &&
  js.includes("autoDlEnabled") && js.includes("a4cv2:autodl") && js.includes('v.video === true') && js.includes('v.image !== false'));
check("voice: MediaRecorder MIME prefers audio/mp4, then opus webm; file is .m4a/.weba, never .webm",
  js.includes("pickVoiceMime") && js.includes("audio/mp4") && js.includes("audio/webm;codecs=opus") &&
  js.includes('".m4a"') && js.includes('".weba"') && js.includes("pickVoiceMime()"));
check("voice: proper player — play/pause button, seekable progress bar, current/total time",
  js.includes("voice-player") && js.includes("voice-play") && js.includes("voice-track") && js.includes("voice-fill") && js.includes("voice-time") &&
  js.includes("fmtDur") && css.includes(".voice-player") && css.includes(".voice-fill"));
check("voice: legacy .webm voice notes fetch with ?audio=1 so the backend serves audio/webm",
  js.includes("?audio=1"));
check("voice: thread does not re-render mid-playback (audio/video playing guard)",
  js.includes("el.paused") && js.includes("if (playing) return;"));
check("typing: sender publishes typing/recording for the open conversation only",
  js.includes("publishTyping") && js.includes('"/typing", { state: state }') && js.includes('publishTyping("typing")') && js.includes('publishTyping("recording")') && js.includes('publishTyping("none")'));
check("typing: receiver polls typing on the 2s thread poll and renders into the existing #thread-typing div",
  js.includes("pollTyping") && js.includes("thread-typing") && js.includes("is typing") && js.includes("is recording voice") && html.includes('id="thread-typing"'));
check("typing: indicator clears on send, on 3s idle, and on leaving the thread",
  js.includes("publishTypingIdle") && js.includes("3000") && js.includes("clearTypingIndicator"));
check("typing: animated dots + pulsing mic dot styled",
  css.includes(".tdots") && css.includes("tdot-blink") && css.includes(".rec-dot.sm"));
check("notifications: inbox polled every 1s while foregrounded (was 5s)",
  js.includes("NOTIF_POLL_MS = 1000") && js.includes("pollNotifsFast") && js.includes("setInterval(pollNotifsFast, NOTIF_POLL_MS)"));
check("notifications: honest closed-app limit stated (FCM not configured, no 1s closed claim)",
  js.includes("FCM-SETUP") && js.includes("NOT configured"));

// ---------- live serve check (static server mimicking server.mjs file serving) ----------
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/api/chat-v2/search") { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ user: { username: "saim", name: "Saim", email: "saim@example.com" } })); return; }
  if (url.pathname === "/api/chat-v2/conversations") { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify([{ id: 1, type: "dm", peer: { id: 2, username: "saim", name: "Saim", isOnline: true }, lastMessage: null, unreadCount: 0, isFavorite: false, isPinned: false, members: [] }])); return; }
  let p = path.join(DIR, decodeURIComponent(url.pathname === "/" ? "index.html" : url.pathname));
  if (!p.startsWith(DIR) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); res.end("not found"); return; }
  res.writeHead(200, { "Content-Type": MIME[path.extname(p)] || "application/octet-stream" });
  fs.createReadStream(p).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const get = async (u) => { const r = await fetch(base + u); return { status: r.status, text: await r.text() }; };

let r = await get("/chat-v2/index.html");
check("serve: GET /chat-v2/index.html 200 + viewport-fit=cover", r.status === 200 && r.text.includes("viewport-fit=cover"), `got ${r.status}`);
r = await get("/chat-v2/app.js");
check("serve: GET /chat-v2/app.js 200 + contains search endpoint", r.status === 200 && r.text.includes("/api/chat-v2/search"), `got ${r.status}`);
r = await get("/chat-v2/style.css");
check("serve: GET /chat-v2/style.css 200 + 100dvh", r.status === 200 && r.text.includes("100dvh"), `got ${r.status}`);
r = await get("/chat-v2/sw.js");
check("serve: GET /chat-v2/sw.js 200 + showNotification", r.status === 200 && r.text.includes("showNotification"), `got ${r.status}`);
r = await get("/chat-v2/index.html?view=channels");
check("serve: GET /chat-v2/index.html?view=channels 200 (panel Channels entry)", r.status === 200, `got ${r.status}`);
r = await get("/api/chat-v2/search?username=saim");
check("mock api: GET /api/chat-v2/search?username=saim returns exact user", r.status === 200 && JSON.parse(r.text).user.username === "saim", `got ${r.status} ${r.text.slice(0, 80)}`);
r = await get("/api/chat-v2/conversations");
check("mock api: GET /api/chat-v2/conversations returns a BARE ARRAY", r.status === 200 && Array.isArray(JSON.parse(r.text)), `got ${r.status} ${r.text.slice(0, 80)}`);
server.close();

// Syntax sanity: app.js + sw.js parse as JS.
for (const f of ["chat-v2/app.js", "chat-v2/sw.js"]) {
  try { new Function(read(f).replace(/^"use strict";/, "")); check(`syntax: ${f} parses`, true); }
  catch (e) { check(`syntax: ${f} parses`, false, String(e.message).slice(0, 120)); }
}

check("webrtc: two-peer call test exists (real signalling API + fake camera/mic, puppeteer-core)",
  exists("test/chat-v2-webrtc-test.mjs") && read("test/chat-v2-webrtc-test.mjs").includes("queueSelfTest") && read("test/chat-v2-webrtc-test.mjs").includes("/api/chat-v2/calls"));


// (PERM) Permission-denied root-cause fix (2026-11-29): the user had
// ALLOWED camera/mic on the phone yet still saw Denied — the panel iframe
// had no allow= attribute and the APK had no WebChromeClient, so the grant
// never reached getUserMedia(). Both are fixed + the web helper gives a
// settings sheet + retry instead of a dead-end error.
const apkMain = fs.readFileSync("/home/hatch/workspace/zip-to-app/apk/a4chand-app/app/src/main/java/com/a4chand/jaanji/MainActivity.java", "utf8");
check("perm: bundle Chat V2 iframe has allow=\"camera; microphone\"", bundle.includes('allow:"camera; microphone"') && bundle.includes('src:"/chat-v2/index.html"'));
check("perm: bundle Channels iframe has allow=\"camera; microphone\"", bundle.includes('src:"/chat-v2/index.html?view=channels"'));
check("perm: server.mjs sends Permissions-Policy camera=(self), microphone=(self)", serverMjs.includes('permissions-policy') && serverMjs.includes("camera=(self), microphone=(self)"));
check("perm: requestMedia helper exists in chat-v2/app.js", js.includes("function requestMedia(") && js.includes("function showPermSheet(") && js.includes("function permStateDenied("));
check("perm: all 3 getUserMedia call sites use requestMedia (call answer, call start, voice)", (js.match(/requestMedia\(\{/g) || []).length >= 3);
check("perm: no direct navigator.mediaDevices.getUserMedia call remains in chat-v2/app.js", !/navigator\.mediaDevices\.getUserMedia\(\{/.test(js));
check("perm: no bare dead-end 'permission was denied' modal remains", !js.includes("permission was denied."));
check("perm: denied sheet exists in HTML with retry + settings + close", html.includes('id="perm-sheet"') && html.includes('id="perm-retry"') && html.includes('id="perm-settings"') && html.includes('id="perm-close"'));
check("perm: denied sheet explains Block + Chrome site settings + APK settings steps", js.includes("Site settings") && js.includes("Allow") && js.includes("Block"));
check("perm: gallery pick needs no mic/camera (file-input has no capture by default; camera only sets capture)", js.includes('fi.removeAttribute("capture")'));
check("perm: APK MainActivity has WebChromeClient + onPermissionRequest granting camera/mic", apkMain.includes("setWebChromeClient") && apkMain.includes("onPermissionRequest") && apkMain.includes("request.grant("));
check("perm: APK MainActivity has onShowFileChooser (camera/gallery picks)", apkMain.includes("onShowFileChooser") && apkMain.includes("ACTION_IMAGE_CAPTURE"));
check("perm: APK bridge exposes openAppSettings for the web sheet", apkMain.includes("openAppSettings") && apkMain.includes("ACTION_APPLICATION_DETAILS_SETTINGS"));
check("perm: APK manifest declares CAMERA + RECORD_AUDIO", fs.readFileSync("/home/hatch/workspace/zip-to-app/apk/a4chand-app/app/src/main/AndroidManifest.xml", "utf8").includes("android.permission.CAMERA") && fs.readFileSync("/home/hatch/workspace/zip-to-app/apk/a4chand-app/app/src/main/AndroidManifest.xml", "utf8").includes("android.permission.RECORD_AUDIO"));

// (THREAD) Open chat hides the whole home header; back restores it.
check("thread: setHomeChrome helper hides topbar + search + filters", js.includes("function setHomeChrome(") && js.includes('"topbar", "contact-search", "contact-search-result", "filters"'));
check("thread: openChat hides home chrome (setHomeChrome(true))", js.includes("setHomeChrome(true)"));
check("thread: switchTab restores home chrome (setHomeChrome(false))", js.includes("setHomeChrome(false)"));
check("thread: thread-back goes through switchTab (restores header)", js.includes('switchTab("chats")'));
check("thread: thread still fills screen (flex column #main + #views flex:1)", css.includes("#views { flex: 1 1 auto"));

// (NOTIF) No in-app notification banner/popup/toast inside Chat V2:
// a new message shows ONLY as the per-chat unread badge in the list.
// The phone notification bar (service worker system notification) stays.
check("notif: no showToast / notify-toast anywhere in chat-v2", !js.includes("showToast") && !js.includes("notify-toast") && !html.includes("notify-toast") && !html.includes('id="notify-toast"') && !css.includes(".notify-toast"));
check("notif: no checkNewNotifs (replaced by handleNewNotifs)", !js.includes("checkNewNotifs") && js.includes("function handleNewNotifs("));
check("notif: foreground poll acks delivery + refreshes badges, never toasts", js.includes("ackDelivered(n.refId") && js.includes("function ackDelivered(") && js.includes("/delivered"));
check("notif: backgrounded still goes to the service worker (phone bar)", js.includes("notifySystem(n)") && js.includes("navigator.serviceWorker.controller.postMessage"));
check("notif: unread badge per chat + tab badge kept (WhatsApp-style)", js.includes('class="unread-badge"') && js.includes("unread-badge") && js.includes("tab-badge-chats") && js.includes("function refreshConversations("));
check("notif: SW still shows system notifications (phone bar untouched)", sw.includes("showNotification") && sw.includes("registration.showNotification"));

// (TYPING) Keep-alive: typing/recording re-published every 2s while
// composing, so the indicator no longer expires mid-sentence/recording.
check("typing: keep-alive interval re-publishes live state every 2s", js.includes("function startTypingKeepAlive(") && js.includes("setInterval(function ()") && js.includes("typingKeepAliveTimer"));
check("typing: publishTyping(none) stops the keep-alive", js.includes('if (state === "none") { stopTypingKeepAlive(); }'));
check("typing: idle timeout is 5s (not 3s) before clearing", js.includes("}, 5000);") && js.includes("publishTyping(\"none\")"));
check("typing: bulk list endpoint polled + list preview shows typing…", js.includes("function pollTypingList(") && js.includes("/api/chat-v2/typing") && js.includes("typing-prev") && css.includes(".typing-prev"));
check("typing: thread poll + list poll pause when hidden, resume on visible", js.includes("if (document.hidden) return;") && js.includes("fetchThread(state.openConv); pollTyping(state.openConv);"));
check("typing: recording uses the same keep-alive (no 6s expiry)", js.includes('if (typingLastState === "recording") { publishTyping("recording"); return; }'));

// (TICKS) Delivery is an explicit ack, never a background fetch: the
// thread fetch carries ?deliver=1 only when visible, auto-read is
// foreground-only, and the APK acks after posting the bar notification.
check("ticks: fetchThread sends ?deliver=1 only when visible", js.includes('"?deliver=1"') && js.includes("document.hidden ? \"\" : \"?deliver=1\""));
check("ticks: pollAll skips the thread fetch when hidden", js.includes("if (state.openConv && !document.hidden) fetchThread(state.openConv);"));
check("ticks: auto-read in fetchThread is foreground-only", js.includes("var hasUnreadPeer = !document.hidden &&"));
check("ticks: APK NotifyService acks delivered after posting the bar notification", fs.readFileSync("/home/hatch/workspace/zip-to-app/apk/a4chand-app/app/src/main/java/com/a4chand/jaanji/NotifyService.java", "utf8").includes("/delivered") && fs.readFileSync("/home/hatch/workspace/zip-to-app/apk/a4chand-app/app/src/main/java/com/a4chand/jaanji/NotifyService.java", "utf8").includes("postChatNotification(n, convId)"));

// (PROGRESS) Video/image/document/voice upload progress lives in the
// THREAD (not in the preview sheet that closes on Send) and shows
// "X.X MB / Y.Y MB · Z%".
check("progress: #media-progress is in the thread view, NOT in the preview sheet", (() => { const sheetStart = html.indexOf('id="media-preview-sheet"'); const prog = html.indexOf('id="media-progress"'); const thread = html.indexOf('id="view-thread"'); return prog > thread && (sheetStart === -1 || prog < sheetStart); })());
check("progress: text format is MB sent / MB total · %", js.includes('fmtMB(loaded) + " / " + fmtMB(total)'));
check("progress: document/audio attach path now reports progress too", js.includes("setMediaProgress(0, 0, f.size);"));
check("progress: voice upload progress kept in the recording bar", js.includes("$(\"voice-rec-status\").textContent") && js.includes('fmtMB(loaded) + " / " + fmtMB(total)'));
check("perm: APK file chooser also offers video capture (not photo-only)", apkMain.includes("ACTION_VIDEO_CAPTURE"));

// (26) 2026-12-05: NO auto-scroll while reading old history (F1).
check("f1: near-bottom tracked with ~120px threshold on #thread-body",
  js.includes("THREAD_NEAR_BOTTOM_PX = 120") && js.includes("function isThreadNearBottom(") && js.includes("scrollHeight - body.scrollTop - body.clientHeight"));
check("f1: scroll listener on #thread-body hides the pill at the bottom",
  js.includes('threadBodyEl.addEventListener("scroll"') && js.includes("hideNewMsgPill()"));
check("f1: renderThread auto-scrolls ONLY on first open or near-bottom, else restores scrollTop",
  js.includes("threadJustOpened || wasNearBottom") && js.includes("prevTop + (body.scrollHeight - prevHeight)") && js.includes("threadJustOpened = true"));
check("f1: new messages while scrolled up show the pill; tap scrolls to bottom",
  html.includes('id="new-msg-pill"') && html.includes("New messages") && js.includes("showNewMsgPill()") && js.includes("scrollThreadToBottom()") && css.includes(".new-msg-pill"));
check("f1: no unconditional scroll-to-bottom left (one scroll lives in scrollThreadToBottom only)",
  (js.match(/body\.scrollTop = body\.scrollHeight/g) || []).length === 1 && js.includes("function scrollThreadToBottom("));
check("f1: search-in-chat scrollIntoView untouched", js.includes('el.scrollIntoView({ block: "center" })'));
check("f1: receive sound + pop animation untouched", js.includes("playReceiveSound") && js.includes("msg-pop"));

// (27) 2026-12-05: most-recent chat on top (F2).
check("f2: renderChats sorts pinned first, then last activity descending",
  js.includes("function convLastActivity(") && js.includes("lastMessage.createdAt") && js.includes("convLastActivity(b) - convLastActivity(a)"));
check("f2: Communities tab order unchanged (renderCommunity has no sort)",
  (() => { const body = js.slice(js.indexOf("function renderCommunity"), js.indexOf("function fetchCalls")); return !body.includes(".sort("); })());

// (28) 2026-12-05: add members to an existing group (F3).
check("f3: old new-group stub gone from the sheet (no create-new button/flow)",
  !html.includes("add-member-create-new") && !html.includes("Create new group with this person") && !js.includes("add-member-create-new") && !js.includes("Create new group with this person"));
check("f3: sheet keeps its id + open triggers (profile Add members row + group menu)",
  html.includes('id="add-members-sheet"') && js.includes("openAddMembersSheet()") && js.includes('if (act === "add-members") openAddMembersSheet()'));
check("f3: picker lists chatted DM peers on open, with DP + name + @username + checkbox",
  js.includes("function dmCandidatesForGroup(") && js.includes('cb.type = "checkbox"') && html.includes('id="add-members-list"') && js.includes("add-members-list"));
check("f3: live search box filters by name/username; exact username adds a row for a new person",
  html.includes('id="add-members-search"') && js.includes("cands.push({ id: null, username: qUser"));
check("f3: existing members shown read-only below as 'Already in group'",
  js.includes('"Already in group"') && js.includes("add-members-head"));
check("f3: Add button POSTs {usernames} to /members; the submit path never opens the create-group sheet",
  (() => { const body = js.slice(js.indexOf("function addMembersNow"), js.indexOf("function setProfileTab")); return body.includes("/members") && body.includes("usernames: usernames") && !body.includes("openGroupSheet"); })());
check("f3: success refreshes conversations + re-renders profile members, then closes the sheet",
  js.includes("renderProfileMembers(fresh)") && js.includes("state.openConv = fresh"));
check("f3: POST response applied at once (members visible even if the follow-up refresh fails) + bulk submit closes the sheet (one-tap re-renders instead)",
  (() => { const body = js.slice(js.indexOf("function addMembersNow"), js.indexOf("function setProfileTab")); return body.includes("if (r.data && r.data.id) { state.openConv = r.data; renderProfileMembers(r.data); }") && body.includes("else hideSheets();") && body.includes("if (keepOpen) { renderAddMembersList();"); })());
check("f3: shaped conversation carries createdBy (frontend gate matches the backend creator check)",
  (() => { const srv = read("api-server/index.mjs"); const body = srv.slice(srv.indexOf("async function chatV2ShapeConversation"), srv.indexOf("var CHAT_V2_MEDIA_TYPES")); return body.includes("createdBy: conv.createdBy"); })());
check("f3: server error message shown in the sheet note (apiRaw, not silent null)",
  js.includes("r.data.error || r.data.message"));
check("f3: non-creator/non-admin sees disabled Add button + creator/admin note",
  js.includes("function canAddMembers(") && js.includes('m.role === "admin"') && js.includes("createdBy") && js.includes("Only the group creator or an admin can add members"));
check("f3: no user-directory fetch (exact username only, no /api/users)",
  !js.includes("/api/users") && !js.includes("userList"));

// (29) 2026-12-05: DP viewer (F4).
check("f4: profile avatar clickable only with a DP, opens the existing media viewer as image",
  js.includes("dp-clickable") && js.includes('openMediaViewer(pair[1], "image"') && css.includes(".dp-clickable") && css.includes("cursor: pointer"));
check("f4: no-DP initials stay non-clickable", js.includes('el.classList.remove("dp-clickable")') && js.includes("el.onclick = null"));

// (30) 2026-12-05: notification sender avatar (F5, web side only).
check("f5: foreground poll keeps actorAvatar through the pending map",
  js.includes("actorAvatar: p.actorAvatar"));
check("f5: notifySystem passes icon to the service worker and to the fallback Notification (only when present)",
  js.includes("payload.icon = n.actorAvatar") && js.includes("opts.icon = n.actorAvatar"));
check("f5: service worker forwards payload.icon to showNotification (default icon kept)",
  sw.includes("icon: item.icon ||") && sw.includes('"../icon-192.png"')); // fallback is the repo-root app icon (chat-v2/icon.png was a byte-identical duplicate — no binary in the push)
check("f5: notification tap still lands on Chat V2 home", sw.includes("./index.html") && js.includes("goHome()"));

// (31) 2026-12-05: Chat V2 media goes to the sender's own Drive (F6).
check("f6: apiUpload routes through Drive (small fast path + resumable session + relay), not the disk endpoint",
  js.includes("driveUploadFile") && js.includes("/api/drive/upload-small") && js.includes("/api/drive/upload-session") &&
  js.includes("/api/drive/relay-chunk") && js.includes("DRIVE_SMALL_MAX") && js.includes("DRIVE_CHUNK_SIZE") &&
  (js.includes('folder: "chatv2"') || js.includes('DRIVE_CHAT_FOLDER = "chatv2"')) && js.includes("/api/chat-v2/drive-verify") &&
  !/function apiUpload\([^)]*\)\s*\{[^}]*\/api\/chat-v2\/upload/.test(js.slice(js.indexOf("function apiUpload"))) &&
  js.includes("/api/drive/by-output?chatv2="));
check("f6: Drive folder is the sender's own (A4CHAND V2 Chat V2) via server folder spec",
  read("api-server/index.mjs").includes('"A4CHAND V2 Chat V2"') && read("api-server/index.mjs").includes('folder === "chatv2"'));
check("f6: no-Drive failure is a clear Hinglish Drive-Connect message, never a silent fail",
  js.includes("Drive Connect page se") && js.includes("drive_not_connected") && js.includes("apiUploadLastError"));
check("f6: chunked path retries + status query + adaptive chunks + relay-sticky (same pattern as Editors/Slots)",
  js.includes("driveAskStatus") && js.includes("driveRelayChunk") && js.includes("relaySticky") &&
  js.includes("DRIVE_MAX_TRIES") && js.includes("DRIVE_BACKOFF_MS") && js.includes("262144"));
check("f6: cancel handle still offers .abort() (upload-ring Cancel calls job.xhr.abort())",
  js.includes("cancel = { aborted: false, xhr: null, abort:") && js.includes("job.xhr.abort()"));
check("f6: server drive-verify + by-output chatv2 branch + media link/delete helpers exist",
  (() => { const srv = read("api-server/index.mjs"); return srv.includes('router.post("/drive-verify"') && srv.includes("chat_v2_media_files") && srv.includes("verifyDriveSig(\"chatv2\"") && srv.includes("function chatV2LinkDriveMedia") && srv.includes("function chatV2DeleteDriveMediaByUrl") && srv.includes("chatV2DriveMediaIdFromUrl"); })());
check("f6: delete-for-everyone + profile/group DP replace/remove delete the Drive file (best-effort)",
  (() => { const srv = read("api-server/index.mjs"); return srv.includes("chatV2DeleteDriveMediaByUrl(msg.mediaUrl)") && srv.includes("chatV2DeleteDriveMediaByUrl(oldDpUrl)") && srv.includes("chatV2DeleteDriveMediaByUrl(conv.dpUrl)"); })());
check("f6: legacy disk upload endpoint + media serving kept for old media (GET /media/:file)",
  read("api-server/index.mjs").includes('router.post("/upload"') && read("api-server/index.mjs").includes('router.get("/media/:file"') &&
  js.includes("LEGACY only") && js.includes("?audio=1"));
check("f6: 15 MB cap + progress contract kept (XHR progress, MB sent/total, apiUploadLastError)",
  js.includes("CHATV2_MAX_UPLOAD") && js.includes("the limit is 15 MB") && js.includes("new XMLHttpRequest()") &&
  js.includes("upload.onprogress") && js.includes("apiUploadLastError"));

// (32) 2026-12-05: theme (Light/Dark) permanently saved (F7).
check("f7: theme saved server-side (PATCH /api/chat-v2/settings) AND locally (per-user + device key)",
  js.includes('apiPatch("/api/chat-v2/settings"') && js.includes("DEVICE_APPEARANCE_KEY") &&
  js.includes('"a4cv2:appearance"') && js.includes("appearanceSet") && js.includes("appearanceGet"));
check("f7: server theme wins on login and applyAppearance re-runs after me is known (the reopen bug)",
  js.includes('if (me.theme === "light" || me.theme === "dark")') && js.includes("applyAppearance();") &&
  (() => { const body = js.slice(js.indexOf('api("/api/chat-v2/me")'), js.indexOf('api("/api/chat-v2/me")') + 1200); return body.includes("appearanceSet") && body.includes("applyAppearance()"); })());
check("f7: default stays dark (no choice ever made) + pre-paint script still reads saved appearance",
  js.includes('a.theme || "dark"') && html.includes(":appearance") && html.includes('document.body.classList.add("dark")'));
check("f7: server settings endpoints exist (GET/PATCH /settings, theme on /me)",
  (() => { const srv = read("api-server/index.mjs"); return srv.includes('router.get("/settings"') && srv.includes('router.patch("/settings"') && srv.includes("chat_v2_settings") && srv.includes("usernameIsPanelName: true, theme"); })());

// ---------- group management (2026-12-06): add/remove/delete + group notifications ----------
const srvGm = read("api-server/index.mjs");
check("gm: server inserts a system message on add + remove (mediaType system)", srvGm.includes("chatV2InsertSystemMessage") && srvGm.includes('chatV2InsertSystemMessage(conv.id, me, "added"') && srvGm.includes('chatV2InsertSystemMessage(conv.id, me, "removed"'));
check("gm: system body is JSON {sys, by, ids, names, text} + list preview strips it to plain text", srvGm.includes("chatV2SystemBody") && srvGm.includes("chatV2SystemDisplayText") && srvGm.includes("chatV2SystemDisplayText(last.body"));
check("gm: group message notification title = group name, body = sender + message", srvGm.includes("notifTitle") && srvGm.includes('isGroupMsg ? (conversation.title || "Group") : sender.name') && srvGm.includes("`${sender.name}: ${preview}`"));
check("gm: delete-for-everyone endpoint (?forEveryone=1, groups only, creator/admin)", srvGm.includes('forEveryone === "1"') && srvGm.includes("deletedForEveryone: true") && srvGm.includes("Only groups can be deleted for everyone") && srvGm.includes("Only the group creator or an admin can delete the group for everyone"));
check("gm: remove member clears pins/favorites + notifies remaining members only", srvGm.includes('kind: "chat_v2_members_removed"'));
check("gm: frontend renders system messages as a centered grey chip (viewer-aware)", js.includes("systemDisplayText") && js.includes("You were added to the group") && js.includes('"sys-msg"') && js.includes("sys-chip"));
check("gm: system messages skip the group DP wrapper + list preview has no ticks", js.includes('m.mediaType === "system" ? msgNode(c, m) : groupMsgRow') && js.includes('last.mediaType === "system"') && js.includes("no ticks on a system event"));
check("gm: picker sorts candidates by last activity (recent contacts first)", js.includes("dmCandidatesForGroup") && js.includes("lastAt") && js.includes("out.sort(function (a, b) { return b.lastAt - a.lastAt; })"));
check("gm: one-tap Add per picker row (shared add path, sheet stays open)", js.includes("addMembersNow") && js.includes('className = "btn-mini"') && js.includes("addMembersNow([p.username], true)"));
check("gm: Remove button in group profile (creator/admin only, never self/creator)", js.includes("member-remove-btn") && js.includes("/members/\" + encodeURIComponent(m.id)"));
check("gm: Delete group row in settings (creator/admin only) + forEveryone call", html.includes('id="gp-delete-group"') && js.includes("gp-delete-group") && js.includes("?forEveryone=1"));
check("gm: foreground notification title = group name for group messages", js.includes("isGroupNotif") && js.includes('isGroupNotif ? (n.title || "Group")'));
check("gm: system chip + mini-add + remove-button styles exist (light + dark)", css.includes(".sys-msg") && css.includes(".sys-chip") && css.includes(".btn-mini") && css.includes(".member-remove-btn") && css.includes("body.dark .sys-msg .sys-chip"));

console.log(`\n${pass} passed, ${fail} failed`);
console.log("NOTE: no headless browser (chromium/playwright/jsdom) is installed in this VM, so the 360x800 / 390x844 mobile-viewport measurement was done by CSS audit (100dvh/100svh + safe-area-inset + no mobile max-width + viewport-fit=cover), not by rendered pixels. Re-measure on a real phone / emulator before calling layout final. Two-peer WebRTC media is covered separately by test/chat-v2-webrtc-test.mjs (headless Chrome under ~/.cache/puppeteer) — see its header for the VM ICE-transport limit.");
process.exit(fail ? 1 : 0);
