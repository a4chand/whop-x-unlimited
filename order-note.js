/* History Order Note/Label — note text ONLY.
   Adds an "✏️ Edit Note" button + saved note display to Order History
   (/history list rows and /history/:id order detail). The note is saved
   server-side per order via /api/order-notes (own orders only, admin all).
   Empty note removes the display. This script never touches timing/DUE,
   quantities, status, BOOT Safety delay/toggles, and never places or
   executes anything — completed stays completed, pending stays pending. */
(function () {
  "use strict";
  var NOTE_MAX = 500;

  function sanitizeNote(v) {
    return String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, NOTE_MAX);
  }
  function campaignIdFromHref(href) {
    var m = String(href || "").match(/^\/history\/(\d+)(?:[/?#]|$)/);
    return m ? m[1] : null;
  }

  var api = { sanitizeNote: sanitizeNote, campaignIdFromHref: campaignIdFromHref };
  if (typeof module !== "undefined" && module.exports) { module.exports = api; return; }
  if (typeof window === "undefined" || typeof document === "undefined") return;
  window.__orderNote = api;
  if (window.__orderNoteInstalled) return;
  window.__orderNoteInstalled = true;

  var notes = {};      // campaignId -> note text
  var loaded = false;
  var fetching = false;

  function token() {
    try { return localStorage.getItem("a4s_token") || localStorage.getItem("token") || ""; }
    catch (e) { return ""; }
  }
  function refresh() {
    if (fetching || !token()) return;
    fetching = true;
    fetch("/api/order-notes", { headers: { Authorization: "Bearer " + token() } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (d && d.notes && typeof d.notes === "object") { notes = d.notes; loaded = true; render(); }
      })
      .catch(function () { /* keep last known notes */ })
      .then(function () { fetching = false; });
  }

  function saveNote(campaignId, note) {
    return fetch("/api/order-notes/" + campaignId, {
      method: "PUT",
      headers: { Authorization: "Bearer " + token(), "content-type": "application/json" },
      body: JSON.stringify({ note: note })
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) throw new Error(d.error || ("Save failed (" + r.status + ")"));
        if (d.note) notes[String(campaignId)] = d.note; else delete notes[String(campaignId)];
        loaded = true;
        render();
        return d.note || "";
      });
    });
  }

  /* ---- editor modal ---- */
  function openEditor(campaignId) {
    closeEditor();
    var current = notes[String(campaignId)] || "";
    var overlay = document.createElement("div");
    overlay.className = "order-note-modal";
    overlay.style.cssText = "position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.72);display:flex;align-items:center;justify-content:center;padding:16px";
    var box = document.createElement("div");
    box.style.cssText = "width:100%;max-width:420px;background:#0b0f0c;border:1px solid rgba(0,255,0,.45);border-radius:12px;padding:16px;color:#e5ffe9;font-family:inherit;box-shadow:0 10px 40px rgba(0,0,0,.6)";
    var title = document.createElement("div");
    title.textContent = "✏️ Order #" + campaignId + " — Note / Label";
    title.style.cssText = "font-size:14px;font-weight:900;letter-spacing:.04em;margin-bottom:4px";
    var hint = document.createElement("div");
    hint.textContent = "Sirf note badlega — timing, quantity aur status bilkul nahi. Khaali chhoro ge to note hat jayega.";
    hint.style.cssText = "font-size:11px;opacity:.75;margin-bottom:10px;line-height:1.5";
    var ta = document.createElement("textarea");
    ta.value = current;
    ta.maxLength = NOTE_MAX;
    ta.rows = 3;
    ta.placeholder = "Note likho… (jaise: client wala order, kal check karna)";
    ta.style.cssText = "width:100%;box-sizing:border-box;background:#050807;color:#e5ffe9;border:1px solid rgba(0,255,0,.35);border-radius:8px;padding:10px;font-size:14px;resize:vertical;outline:none";
    var err = document.createElement("div");
    err.style.cssText = "display:none;margin-top:8px;font-size:12px;color:#f87171;font-weight:700";
    var row = document.createElement("div");
    row.style.cssText = "display:flex;gap:8px;justify-content:flex-end;margin-top:12px";
    var cancel = document.createElement("button");
    cancel.type = "button"; cancel.textContent = "Cancel";
    cancel.style.cssText = "padding:9px 16px;border-radius:8px;border:1px solid rgba(255,255,255,.3);background:transparent;color:#e5ffe9;font-weight:800;font-size:13px;cursor:pointer";
    var save = document.createElement("button");
    save.type = "button"; save.textContent = "Save Note";
    save.style.cssText = "padding:9px 16px;border-radius:8px;border:1px solid rgba(0,255,0,.6);background:rgba(0,255,0,.14);color:#4ade80;font-weight:900;font-size:13px;cursor:pointer";
    cancel.addEventListener("click", closeEditor);
    overlay.addEventListener("click", function (e) { if (e.target === overlay) closeEditor(); });
    save.addEventListener("click", function () {
      save.disabled = true; save.textContent = "Saving…"; err.style.display = "none";
      saveNote(campaignId, sanitizeNote(ta.value))
        .then(closeEditor)
        .catch(function (e) {
          save.disabled = false; save.textContent = "Save Note";
          err.textContent = e.message || "Save nahi hua, dobara try karo";
          err.style.display = "block";
        });
    });
    row.appendChild(cancel); row.appendChild(save);
    box.appendChild(title); box.appendChild(hint); box.appendChild(ta);
    box.appendChild(err); box.appendChild(row);
    overlay.appendChild(box);
    document.body.appendChild(overlay);
    setTimeout(function () { ta.focus(); }, 30);
  }
  function closeEditor() {
    document.querySelectorAll(".order-note-modal").forEach(function (n) { n.remove(); });
  }

  /* ---- note bar (display + Edit Note button) ---- */
  function noteBar(campaignId, inList) {
    var note = notes[String(campaignId)] || "";
    var bar = document.createElement("div");
    bar.className = "order-note-bar";
    bar.dataset.campaignId = String(campaignId);
    bar.dataset.sig = note;
    bar.style.cssText = inList
      ? "display:flex;align-items:center;gap:8px;padding:6px 10px;border-top:1px dashed rgba(0,255,0,.25);background:rgba(0,255,0,.04)"
      : "display:flex;align-items:center;gap:10px;margin:12px 16px;padding:10px 14px;border:1px solid rgba(0,255,0,.35);border-radius:10px;background:rgba(0,40,0,.35)";
    var label = document.createElement("span");
    label.className = "order-note-display";
    label.textContent = note ? "📝 " + note : "📝 Koi note nahi";
    label.style.cssText = "flex:1;min-width:0;font-size:" + (inList ? "11px" : "13px") +
      ";font-weight:700;color:" + (note ? "#bbf7d0" : "rgba(229,255,233,.45)") +
      ";white-space:nowrap;overflow:hidden;text-overflow:ellipsis";
    label.title = note;
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "order-note-btn";
    btn.textContent = "✏️ Edit Note";
    btn.style.cssText = "flex-shrink:0;padding:" + (inList ? "4px 10px" : "7px 14px") +
      ";border-radius:999px;border:1px solid rgba(0,255,0,.55);background:rgba(0,255,0,.1);color:#4ade80;font-size:" +
      (inList ? "10px" : "12px") + ";font-weight:900;cursor:pointer;white-space:nowrap";
    // Capture phase + stop: the row is a link (and has long-press/select
    // handlers) — Edit Note must never navigate or select the order.
    btn.addEventListener("click", function (e) {
      e.preventDefault(); e.stopPropagation();
      openEditor(campaignId);
    }, true);
    bar.addEventListener("click", function (e) {
      if (e.target && String(e.target.className || "").indexOf("order-note-btn") !== -1) return;
      e.preventDefault(); e.stopPropagation();
    }, true);
    bar.appendChild(label); bar.appendChild(btn);
    return bar;
  }
  function syncBar(host, campaignId, inList) {
    var note = notes[String(campaignId)] || "";
    var old = host.querySelector(":scope > .order-note-bar");
    if (old && old.dataset.campaignId === String(campaignId) && old.dataset.sig === note) return;
    if (old) old.remove();
    host.appendChild(noteBar(campaignId, inList));
  }

  function render() {
    if (!document.body || !loaded) return;
    var path = location.pathname;
    var main = document.querySelector("main") || document.body;
    if (path === "/history") {
      main.querySelectorAll('a[href^="/history/"]').forEach(function (a) {
        var id = campaignIdFromHref(a.getAttribute("href"));
        if (id) syncBar(a, id, true);
      });
    } else {
      var m = path.match(/^\/history\/(\d+)\/?$/);
      if (m) {
        var host = main;
        var old = host.querySelector(":scope > .order-note-bar");
        var note = notes[m[1]] || "";
        if (!old || old.dataset.campaignId !== m[1] || old.dataset.sig !== note) {
          if (old) old.remove();
          host.insertBefore(noteBar(m[1], false), host.firstChild);
        }
      }
    }
  }

  refresh();
  setInterval(refresh, 20000);  // notes saved elsewhere / after reload
  setInterval(render, 1500);    // SPA route changes + list re-renders
})();
