/* Schedule section — list / cancel / reminder ONLY.
   Time par order AUTO-EXECUTE nahi hota. Reminder milta hai, phir user
   "Open in Multiple Panel" se saved config prefill karke Execute KHUD
   dabata hai. Ye file kabhi koi order submit nahi karti. */
(function () {
  if (window.__a4ScheduleInstalled) return;
  window.__a4ScheduleInstalled = true;
  var ROUTE = "/schedule-reminder";
  var TITLE = "Schedule";
  var PREFILL_KEY = "a4_schedule_prefill_v1";

  function token() { try { return localStorage.getItem("a4s_token") || localStorage.getItem("token") || ""; } catch (e) { return ""; } }
  function api(path, opts) {
    opts = opts || {};
    opts.headers = Object.assign({ Authorization: "Bearer " + token() },
      opts.body ? { "Content-Type": "application/json" } : {}, opts.headers || {});
    return fetch(path, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) throw new Error(d.error || ("Server error " + r.status));
        return d;
      });
    });
  }
  function el(tag, css, text) { var n = document.createElement(tag); if (css) n.style.cssText = css; if (text != null) n.textContent = text; return n; }
  var BTN = "padding:10px 16px;border:0;border-radius:10px;background:#00ff88;color:#000;font-weight:800;cursor:pointer;font-size:14px;";
  var BTN2 = "padding:9px 14px;border:1px solid #444;border-radius:10px;background:transparent;color:#fff;font-weight:700;cursor:pointer;font-size:13px;";
  var BTN_RED = "padding:9px 14px;border:1px solid rgba(255,80,80,.6);border-radius:10px;background:transparent;color:#ff8080;font-weight:700;cursor:pointer;font-size:13px;";
  var INPUT = "width:100%;box-sizing:border-box;padding:12px;border-radius:10px;border:1px solid #333;background:#000;color:#fff;font-size:15px;color-scheme:dark;";

  function fmtPKT(iso) {
    try { return new Date(iso).toLocaleString("en-GB", { timeZone: "Asia/Karachi", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: true }) + " PKT"; }
    catch (e) { return iso; }
  }
  function countdown(iso) {
    var ms = new Date(iso).getTime() - Date.now();
    var abs = Math.abs(ms), m = Math.round(abs / 60000);
    var s = m < 60 ? m + " min" : m < 1440 ? Math.floor(m / 60) + "h " + (m % 60) + "m" : Math.floor(m / 1440) + "d " + Math.floor((m % 1440) / 60) + "h";
    return ms >= 0 ? s + " baaki" : s + " pehle time ho gaya";
  }
  // datetime-local value (browser local) <-> ISO. Label says PKT; picker
  // uses device time which for the owner is PKT.
  function toLocalInput(d) {
    var p = function (n) { return String(n).padStart(2, "0"); };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + "T" + p(d.getHours()) + ":" + p(d.getMinutes());
  }

  /* ---------- form snapshot / prefill (no submit, ever) ---------- */
  function fieldLabel(f) {
    var lab = "";
    if (f.id) { var l = document.querySelector('label[for="' + CSS.escape(f.id) + '"]'); if (l) lab = l.textContent.trim(); }
    if (!lab) { var p = f.closest("label"); if (p) lab = p.textContent.trim(); }
    return (lab || f.getAttribute("aria-label") || "").slice(0, 80);
  }
  function snapshotForm() {
    var fields = [];
    document.querySelectorAll("main input, main select, main textarea").forEach(function (f) {
      var type = (f.type || f.tagName).toLowerCase();
      if (["password", "file", "hidden", "submit", "button"].indexOf(type) !== -1) return;
      fields.push({
        tag: f.tagName, type: type, name: f.name || "", placeholder: f.placeholder || "",
        label: fieldLabel(f), value: f.value == null ? "" : String(f.value),
        checked: !!f.checked,
      });
    });
    var link = "";
    fields.forEach(function (f) { if (!link && /https?:\/\/|instagram\.com|tiktok\.com|youtube\.com/i.test(f.value)) link = f.value; });
    return { route: location.pathname, fields: fields.slice(0, 200), link: link };
  }
  function setNative(f, value) {
    var proto = f.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype
      : f.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    var desc = Object.getOwnPropertyDescriptor(proto, "value");
    if (desc && desc.set) desc.set.call(f, value); else f.value = value;
    f.dispatchEvent(new Event("input", { bubbles: true }));
    f.dispatchEvent(new Event("change", { bubbles: true }));
  }
  function applyPrefill(cfg) {
    var pool = Array.prototype.slice.call(document.querySelectorAll("main input, main select, main textarea"));
    var used = [], filled = 0;
    (cfg.fields || []).forEach(function (sf) {
      var match = null, best = -1;
      pool.forEach(function (f, i) {
        if (used.indexOf(i) !== -1) return;
        var type = (f.type || f.tagName).toLowerCase();
        if (["password", "file", "hidden", "submit", "button"].indexOf(type) !== -1) return;
        var score = 0;
        if (sf.name && f.name === sf.name) score += 4;
        if (sf.placeholder && f.placeholder === sf.placeholder) score += 3;
        if (sf.label && fieldLabel(f) === sf.label) score += 3;
        if (type === sf.type) score += 1;
        if (score > best) { best = score; match = i; }
      });
      if (match === null || best < 1) return;
      used.push(match);
      var f = pool[match];
      try {
        if (sf.type === "checkbox" || sf.type === "radio") {
          if (f.checked !== sf.checked) f.click();
        } else if (sf.value !== "") { setNative(f, sf.value); }
        filled++;
      } catch (e) { /* field changed shape; skip */ }
    });
    return filled;
  }
  function checkPrefill() {
    var raw = null;
    try { raw = sessionStorage.getItem(PREFILL_KEY); } catch (e) {}
    if (!raw) return;
    var cfg; try { cfg = JSON.parse(raw); } catch (e) { return; }
    if (location.pathname !== (cfg.route || "/orders/multi-panel")) return;
    var tries = 0;
    var iv = setInterval(function () {
      tries++;
      var n = applyPrefill(cfg);
      if (n > 0 || tries > 20) {
        clearInterval(iv);
        try { sessionStorage.removeItem(PREFILL_KEY); } catch (e) {}
        if (n > 0) toast("Schedule config prefill ho gaya (" + n + " fields) — check karke Execute KHUD dabao, auto submit nahi hua.");
      }
    }, 400);
  }

  /* ---------- toast + due banner ---------- */
  function toast(msg) {
    var t = el("div", "position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:99999;background:#0a2e1a;color:#d1fae0;border:1px solid #00ff88;border-radius:12px;padding:14px 18px;font-weight:700;font-size:14px;max-width:92vw;text-align:center;box-shadow:0 8px 30px rgba(0,0,0,.6);", msg);
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, 6000);
  }
  var dueCount = 0;
  function refreshDue() {
    if (!token()) return;
    api("/api/schedule-reminder/due-count").then(function (d) {
      dueCount = d.due || 0;
      document.querySelectorAll("[data-a4-schedule-badge]").forEach(function (b) {
        b.textContent = dueCount ? " (" + dueCount + ")" : "";
        b.style.color = dueCount ? "#ffcc00" : "";
      });
      var old = document.getElementById("a4-schedule-due-banner");
      if (dueCount > 0 && location.pathname !== ROUTE) {
        if (!old) {
          var bar = el("div", "position:fixed;top:0;left:0;right:0;z-index:99998;background:#3a2b00;color:#ffe9a8;border-bottom:2px solid #ffcc00;padding:10px 14px;font-weight:800;font-size:14px;text-align:center;cursor:pointer;",
            "⏰ Schedule time ho gaya (" + dueCount + ") — manually execute karo. Dekhne ke liye tap karo.");
          bar.id = "a4-schedule-due-banner";
          bar.onclick = function () { history.pushState({}, "", ROUTE); window.dispatchEvent(new PopStateEvent("popstate")); renderPage(); };
          document.body.appendChild(bar);
        }
      } else if (old) old.remove();
    }).catch(function () {});
  }

  /* ---------- nav injection (same pattern as Login Saver) ---------- */
  function injectNav() {
    if (!token()) return;
    document.querySelectorAll('a[data-a4-schedule-nav="1"]').forEach(function (link) {
      var prev = link.previousElementSibling;
      if (!prev || prev.tagName !== "A" || (prev.textContent || "").trim() !== "History") link.remove();
    });
    var doneParents = [];
    document.querySelectorAll('a[href="/history"]').forEach(function (anchor) {
      if ((anchor.textContent || "").trim() !== "History") return;
      if (!anchor.parentNode || doneParents.indexOf(anchor.parentNode) !== -1) return;
      if (anchor.parentNode.querySelector('a[data-a4-schedule-nav="1"]')) return;
      doneParents.push(anchor.parentNode);
      var link = anchor.cloneNode(true);
      link.setAttribute("href", ROUTE);
      link.setAttribute("data-a4-schedule-nav", "1");
      link.removeAttribute("aria-current");
      var walker = document.createTreeWalker(link, NodeFilter.SHOW_TEXT), replaced = false, node;
      while ((node = walker.nextNode())) {
        if (node.nodeValue && node.nodeValue.trim()) { node.nodeValue = replaced ? "" : "🕐 " + TITLE; replaced = true; }
      }
      if (!replaced) link.appendChild(document.createTextNode("🕐 " + TITLE));
      var badge = el("span", "font-weight:900;", dueCount ? " (" + dueCount + ")" : "");
      badge.setAttribute("data-a4-schedule-badge", "1");
      if (dueCount) badge.style.color = "#ffcc00";
      link.appendChild(badge);
      link.title = "Schedule — list, cancel, reminder (auto-execute nahi)";
      anchor.parentNode.insertBefore(link, anchor.nextSibling);
    });
  }

  /* ---------- Schedule button beside Execute ---------- */
  function openScheduleModal(executeBtn) {
    var snap = snapshotForm();
    var overlay = el("div", "position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.75);display:flex;align-items:center;justify-content:center;padding:16px;");
    var card = el("div", "background:#0b0b14;border:1px solid #00ff88;border-radius:16px;padding:22px;width:100%;max-width:420px;color:#fff;");
    card.appendChild(el("div", "font-size:19px;font-weight:900;margin-bottom:6px;", "🕐 Schedule mein save karo"));
    card.appendChild(el("div", "font-size:13px;color:#bbb;margin-bottom:14px;line-height:1.5;",
      "Order abhi execute NAHI hoga. Time set karo (24 ghante ya zyada bhi chalega), Schedule section mein save ho jayega. Time par reminder milega, phir Execute tum khud dabao ge."));
    if (snap.link) card.appendChild(el("div", "font-size:12px;color:#8f8;word-break:break-all;margin-bottom:10px;", snap.link));
    var input = el("input", INPUT); input.type = "datetime-local";
    input.value = toLocalInput(new Date(Date.now() + 3600000));
    input.min = toLocalInput(new Date());
    card.appendChild(input);
    var quick = el("div", "display:flex;gap:8px;margin:12px 0;flex-wrap:wrap;");
    [1, 6, 12, 24].forEach(function (h) {
      var b = el("button", BTN2, "+" + h + " ghante");
      b.onclick = function () { input.value = toLocalInput(new Date(Date.now() + h * 3600000)); };
      quick.appendChild(b);
    });
    card.appendChild(quick);
    var err = el("div", "color:#ff8080;font-size:13px;min-height:18px;margin-bottom:8px;");
    card.appendChild(err);
    var row = el("div", "display:flex;gap:10px;");
    var save = el("button", BTN + "flex:1;", "Schedule Save Karo");
    var cancel = el("button", BTN2, "Cancel");
    cancel.onclick = function () { overlay.remove(); };
    save.onclick = function () {
      var t = new Date(input.value).getTime();
      if (!input.value || !isFinite(t)) { err.textContent = "Date/time select karo"; return; }
      if (t < Date.now() - 60000) { err.textContent = "Time past mein hai — future time set karo"; return; }
      primeAudio(); requestNotify(); save.disabled = true; save.textContent = "Save ho raha hai…";
      api("/api/schedule-reminder", {
        method: "POST",
        body: JSON.stringify({
          title: (executeBtn.textContent || "Order plan").trim().slice(0, 120),
          link: snap.link,
          summary: snap.fields.filter(function (f) { return f.value; }).length + " fields saved · " + snap.route,
          config: snap, scheduledAt: new Date(t).toISOString(),
        }),
      }).then(function () {
        overlay.remove();
        toast("✅ Schedule save ho gaya — " + fmtPKT(new Date(t).toISOString()) + " par alarm + message aayega (panel khula rakho). Auto-execute nahi hoga.");
        refreshDue();
      }).catch(function (e) { save.disabled = false; save.textContent = "Schedule Save Karo"; err.textContent = e.message; });
    };
    row.appendChild(save); row.appendChild(cancel);
    card.appendChild(row);
    overlay.appendChild(card);
    overlay.onclick = function (e) { if (e.target === overlay) overlay.remove(); };
    document.body.appendChild(overlay);
  }
  function injectExecuteButtons() {
    if (!token() || location.pathname.indexOf("/orders/") !== 0) return;
    document.querySelectorAll("button").forEach(function (btn) {
      var text = (btn.textContent || "").trim();
      if (!/^EXECUTE\b.*PROTOCOL/.test(text)) return;
      if (btn.dataset.a4ScheduleBtn) return;
      btn.dataset.a4ScheduleBtn = "1";
      var b = el("button", "margin-top:10px;width:100%;padding:13px;border:2px solid #ffcc00;border-radius:12px;background:rgba(255,204,0,.08);color:#ffcc00;font-weight:900;cursor:pointer;font-size:15px;letter-spacing:.5px;",
        "🕐 SCHEDULE (reminder — auto-execute nahi)");
      b.type = "button";
      b.onclick = function (e) { e.preventDefault(); e.stopPropagation(); openScheduleModal(btn); };
      btn.parentNode.insertBefore(b, btn.nextSibling);
    });
  }

  /* ---------- Schedule section page ---------- */
  function statusOf(item) {
    if (item.status === "done") return ["Done", "#00ff88"];
    if (item.status === "cancelled") return ["Cancelled", "#ff8080"];
    if (new Date(item.scheduledAt).getTime() <= Date.now()) return ["⏰ Time ho gaya — manually execute karo", "#ffcc00"];
    return ["Upcoming", "#00d2ef"];
  }
  function renderPage() {
    var old = document.getElementById("a4-schedule-page");
    if (location.pathname !== ROUTE) { if (old) old.remove(); return; }
    if (!old) {
      old = el("div", "position:fixed;inset:0;z-index:99990;background:#080814;overflow-y:auto;padding:20px 14px 60px;color:#fff;");
      old.id = "a4-schedule-page";
      document.body.appendChild(old);
    }
    old.innerHTML = "";
    var wrap = el("div", "max-width:860px;margin:0 auto;");
    var head = el("div", "display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:6px;");
    head.appendChild(el("div", "font-size:26px;font-weight:900;flex:1;", "🕐 Schedule"));
    var back = el("button", BTN2, "← Wapas");
    back.onclick = function () { history.back(); };
    head.appendChild(back);
    wrap.appendChild(head);
    wrap.appendChild(el("div", "color:#bbb;font-size:14px;line-height:1.6;margin-bottom:18px;",
      "Yahan scheduled orders ki list hai. Time par alarm bajega + message aayega (panel khula rakho) — order AUTO-EXECUTE nahi hoga. " +
      "\"Open in Multiple Panel\" dabao, config prefill ho jayegi, check karke Execute khud dabana hai."));
    var list = el("div", "", "Loading…");
    wrap.appendChild(list);
    old.appendChild(wrap);
    api("/api/schedule-reminder").then(function (d) {
      list.innerHTML = "";
      if (!d.items.length) {
        list.appendChild(el("div", "border:1px dashed #444;border-radius:14px;padding:26px;text-align:center;color:#999;",
          "Abhi koi scheduled order nahi. Multi-Panel mein order set karke Execute ke neeche 🕐 SCHEDULE button dabao."));
        return;
      }
      d.items.forEach(function (item) {
        var st = statusOf(item);
        var due = item.status === "pending" && new Date(item.scheduledAt).getTime() <= Date.now();
        var card = el("div", "border:1px solid " + (due ? "#ffcc00" : "#2a2a3a") + ";background:" + (due ? "rgba(255,204,0,.07)" : "#0e0e1a") + ";border-radius:14px;padding:16px;margin-bottom:12px;");
        var top = el("div", "display:flex;gap:10px;flex-wrap:wrap;align-items:center;");
        top.appendChild(el("div", "font-weight:900;font-size:16px;flex:1;min-width:180px;", item.title || "Order plan"));
        top.appendChild(el("span", "color:" + st[1] + ";font-weight:900;font-size:13px;", st[0]));
        card.appendChild(top);
        if (item.link) card.appendChild(el("div", "color:#8f8;font-size:13px;word-break:break-all;margin-top:6px;", item.link));
        card.appendChild(el("div", "color:#ccc;font-size:14px;margin-top:8px;",
          "🕐 " + fmtPKT(item.scheduledAt) + " · " + countdown(item.scheduledAt) + (item.summary ? " · " + item.summary : "")));
        var actions = el("div", "display:flex;gap:8px;flex-wrap:wrap;margin-top:14px;");
        if (item.status === "pending") {
          var execBtn = el("button", BTN + "flex:1 1 100%;padding:14px;font-size:16px;", "▶ EXECUTE — data open karo");
          execBtn.onclick = function () { openExecute(item); };
          actions.appendChild(execBtn);
          var open = el("button", BTN, "Open in Multiple Panel");
          open.onclick = function () {
            try { sessionStorage.setItem(PREFILL_KEY, JSON.stringify(item.config || {})); } catch (e) {}
            setPendingExec(item.id);
            var route = (item.config && item.config.route) || "/orders/multi-panel";
            history.pushState({}, "", route);
            window.dispatchEvent(new PopStateEvent("popstate"));
            renderPage(); checkPrefill();
          };
          actions.appendChild(open);
          var done = el("button", BTN2, "Mark Done");
          done.onclick = function () { api("/api/schedule-reminder/" + item.id, { method: "PATCH", body: JSON.stringify({ status: "done" }) }).then(function () { renderPage(); refreshDue(); }); };
          actions.appendChild(done);
          var edit = el("button", BTN2, "Edit Time");
          edit.onclick = function () {
            var inp = el("input", INPUT + "margin-top:12px;"); inp.type = "datetime-local";
            inp.value = toLocalInput(new Date(item.scheduledAt));
            var saveT = el("button", BTN + "margin-top:10px;", "Naya Time Save Karo");
            saveT.onclick = function () {
              var t = new Date(inp.value).getTime();
              if (!isFinite(t) || t < Date.now() - 60000) { toast("Future time set karo"); return; }
              api("/api/schedule-reminder/" + item.id, { method: "PATCH", body: JSON.stringify({ scheduledAt: new Date(t).toISOString() }) })
                .then(function () { toast("✅ Time update ho gaya: " + fmtPKT(new Date(t).toISOString())); renderPage(); refreshDue(); })
                .catch(function (e) { toast(e.message); });
            };
            card.appendChild(inp); card.appendChild(saveT); edit.disabled = true;
          };
          actions.appendChild(edit);
          var cancel = el("button", BTN_RED, "Cancel");
          cancel.onclick = function () {
            if (!confirm("Ye scheduled order cancel kar dun?")) return;
            api("/api/schedule-reminder/" + item.id, { method: "PATCH", body: JSON.stringify({ status: "cancelled" }) }).then(function () { renderPage(); refreshDue(); });
          };
          actions.appendChild(cancel);
        } else {
          var del = el("button", BTN_RED, "Delete");
          del.onclick = function () { api("/api/schedule-reminder/" + item.id, { method: "DELETE" }).then(function () { renderPage(); refreshDue(); }); };
          actions.appendChild(del);
        }
        card.appendChild(actions);
        list.appendChild(card);
      });
    }).catch(function (e) { list.textContent = "Error: " + e.message + " (login check karo)"; });
  }

  
  /* ---------- alarm + message jab schedule time ho jaye ----------
     Sirf alarm/message hai. Order AUTO-EXECUTE bilkul nahi hota. */
  var ALARMED_KEY = "a4_schedule_alarmed_v1";
  var SNOOZE_KEY = "a4_schedule_snooze_v1";
  var alarmCtx = null, alarmTimer = null, titleTimer = null, origTitle = document.title;
  var alarmActive = false, nextTimer = null;
  function storeGet(k) { try { return JSON.parse(localStorage.getItem(k) || "{}"); } catch (e) { return {}; } }
  function storeSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  function primeAudio() {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!alarmCtx) alarmCtx = new AC();
      if (alarmCtx.state === "suspended") alarmCtx.resume();
    } catch (e) {}
  }
  function requestNotify() {
    try {
      if ("Notification" in window && Notification.permission === "default") Notification.requestPermission();
    } catch (e) {}
  }
  function beep(freq, start, dur) {
    if (!alarmCtx) return;
    var o = alarmCtx.createOscillator(), g = alarmCtx.createGain();
    o.type = "square"; o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, start);
    g.gain.exponentialRampToValueAtTime(0.35, start + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    o.connect(g); g.connect(alarmCtx.destination);
    o.start(start); o.stop(start + dur + 0.05);
  }
  function alarmCycle() {
    primeAudio();
    if (alarmCtx) {
      var t = alarmCtx.currentTime + 0.05;
      beep(880, t, 0.35); beep(660, t + 0.45, 0.35); beep(880, t + 0.9, 0.35); beep(660, t + 1.35, 0.5);
    }
    try { if (navigator.vibrate) navigator.vibrate([400, 200, 400, 200, 600]); } catch (e) {}
  }
  function stopAlarm() {
    alarmActive = false;
    if (alarmTimer) { clearInterval(alarmTimer); alarmTimer = null; }
    if (titleTimer) { clearInterval(titleTimer); titleTimer = null; }
    document.title = origTitle;
    try { if (navigator.vibrate) navigator.vibrate(0); } catch (e) {}
    var m = document.getElementById("a4-schedule-alarm");
    if (m) m.remove();
  }
  function markAlarmed(items) {
    var a = storeGet(ALARMED_KEY);
    items.forEach(function (it) { a[it.id] = it.scheduledAt; });
    storeSet(ALARMED_KEY, a);
  }
  function startAlarm(items) {
    if (alarmActive) return;
    alarmActive = true;
    // Browser notification (agar permission di hui hai)
    try {
      if ("Notification" in window && Notification.permission === "granted") {
        var n = new Notification("⏰ Schedule time ho gaya!", {
          body: items.map(function (i) { return i.title || "Order plan"; }).join(", ") +
            " — panel kholo, manually execute karo. Auto-execute nahi hua.",
          tag: "a4-schedule-alarm", requireInteraction: true,
        });
        n.onclick = function () { window.focus(); n.close(); };
      }
    } catch (e) {}
    // Bara message modal
    var overlay = el("div", "position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,.85);display:flex;align-items:center;justify-content:center;padding:16px;");
    overlay.id = "a4-schedule-alarm";
    var card = el("div", "background:#1a1200;border:3px solid #ffcc00;border-radius:18px;padding:24px;width:100%;max-width:440px;color:#fff;text-align:center;box-shadow:0 0 60px rgba(255,204,0,.45);");
    card.appendChild(el("div", "font-size:52px;line-height:1;", "⏰"));
    card.appendChild(el("div", "font-size:24px;font-weight:900;margin:10px 0 6px;color:#ffcc00;", "Schedule time ho gaya!"));
    items.forEach(function (it) {
      card.appendChild(el("div", "font-size:16px;font-weight:800;margin-top:8px;", it.title || "Order plan"));
      if (it.link) card.appendChild(el("div", "font-size:12px;color:#8f8;word-break:break-all;margin-top:3px;", it.link));
      card.appendChild(el("div", "font-size:13px;color:#ccc;margin-top:3px;", "🕐 " + fmtPKT(it.scheduledAt)));
    });
    card.appendChild(el("div", "font-size:13px;color:#bbb;margin:14px 0;line-height:1.5;",
      "Order auto-execute NAHI hua. Schedule kholo, Open in Multiple Panel dabao, check karke Execute khud dabao."));
    var open = el("button", BTN + "width:100%;padding:14px;font-size:16px;", "🕐 Schedule Kholo");
    open.onclick = function () {
      markAlarmed(items); stopAlarm();
      history.pushState({}, "", ROUTE);
      window.dispatchEvent(new PopStateEvent("popstate"));
      renderPage(); refreshDue();
    };
    var execNow = el("button", BTN + "width:100%;padding:14px;font-size:16px;margin-bottom:10px;", "▶ EXECUTE — data open karo");
    execNow.onclick = function () { openExecute(items[0]); };
    card.appendChild(execNow);
    card.appendChild(open);
    var row = el("div", "display:flex;gap:10px;margin-top:10px;");
    var snooze = el("button", BTN2 + "flex:1;padding:12px;", "😴 5 min Snooze");
    snooze.onclick = function () {
      var s = storeGet(SNOOZE_KEY);
      items.forEach(function (it) { s[it.id] = Date.now() + 5 * 60000; });
      storeSet(SNOOZE_KEY, s);
      stopAlarm(); toast("😴 Alarm 5 minute baad phir bajega.");
    };
    var off = el("button", BTN_RED + "flex:1;padding:12px;", "🔕 Alarm Band Karo");
    off.onclick = function () { markAlarmed(items); stopAlarm(); refreshDue(); };
    row.appendChild(snooze); row.appendChild(off);
    card.appendChild(row);
    overlay.appendChild(card);
    document.body.appendChild(overlay);
    // Alarm bajna start — Stop/Snooze/Open tak repeat
    alarmCycle();
    alarmTimer = setInterval(alarmCycle, 2500);
    var flip = false;
    titleTimer = setInterval(function () {
      flip = !flip;
      document.title = flip ? "⏰ Schedule time ho gaya!" : origTitle;
    }, 1000);
  }
  function checkAlarm() {
    if (!token() || alarmActive) return;
    api("/api/schedule-reminder?mine=1").then(function (d) {
      var now = Date.now(), alarmed = storeGet(ALARMED_KEY), snooze = storeGet(SNOOZE_KEY);
      var due = [], nextAt = null;
      (d.items || []).forEach(function (it) {
        if (it.status !== "pending") return;
        var t = new Date(it.scheduledAt).getTime();
        if (t <= now) {
          if (alarmed[it.id] === it.scheduledAt) return;
          if (snooze[it.id] && snooze[it.id] > now) { if (!nextAt || snooze[it.id] < nextAt) nextAt = snooze[it.id]; return; }
          due.push(it);
        } else if (!nextAt || t < nextAt) nextAt = t;
      });
      if (nextTimer) { clearTimeout(nextTimer); nextTimer = null; }
      if (nextAt) {
        var wait = Math.min(Math.max(nextAt - now + 200, 500), 3600000);
        nextTimer = setTimeout(checkAlarm, wait);
      }
      if (due.length) startAlarm(due);
    }).catch(function () {});
  }


  /* ---------- Schedule se Execute: data Multi-Panel mein open,
     asal EXECUTE user khud dabata hai; execute kamyab ho jaye to
     schedule wala data khud khatam (delete) ho jata hai. ---------- */
  var PENDING_EXEC_KEY = "a4_schedule_pending_exec_v1";
  function setPendingExec(id) {
    try { sessionStorage.setItem(PENDING_EXEC_KEY, JSON.stringify({ id: id, at: Date.now() })); } catch (e) {}
  }
  function openExecute(item) {
    markAlarmed([item]); stopAlarm();
    try { sessionStorage.setItem(PREFILL_KEY, JSON.stringify(item.config || {})); } catch (e) {}
    setPendingExec(item.id);
    var route = (item.config && item.config.route) || "/orders/multi-panel";
    history.pushState({}, "", route);
    window.dispatchEvent(new PopStateEvent("popstate"));
    renderPage(); checkPrefill();
    toast("▶ Data open ho gaya — check karke EXECUTE PROTOCOL khud dabao. Execute ke baad ye schedule se khud khatam ho jayega.");
  }
  function installExecuteHook() {
    if (window.__a4ScheduleExecHook) return;
    window.__a4ScheduleExecHook = true;
    var origFetch = window.fetch;
    window.fetch = function (input, init) {
      var url = "", method = "GET";
      try {
        url = typeof input === "string" ? input : (input && input.url) || "";
        method = ((init && init.method) || (input && input.method) || "GET").toUpperCase();
      } catch (e) {}
      var p = origFetch.apply(this, arguments);
      try {
        var path = new URL(url, location.origin).pathname;
        if (method === "POST" && path === "/api/orders") {
          p.then(function (res) {
            var raw = null;
            try { raw = sessionStorage.getItem(PENDING_EXEC_KEY); } catch (e) {}
            if (!raw) return;
            var pend; try { pend = JSON.parse(raw); } catch (e) { return; }
            if (!pend.id || Date.now() - (pend.at || 0) > 30 * 60000) {
              try { sessionStorage.removeItem(PENDING_EXEC_KEY); } catch (e) {}
              return;
            }
            if (res && res.ok) {
              try { sessionStorage.removeItem(PENDING_EXEC_KEY); } catch (e) {}
              api("/api/schedule-reminder/" + pend.id, { method: "DELETE" })
                .then(function () { toast("✅ Execute ho gaya — schedule se data khatam kar diya."); refreshDue(); })
                .catch(function () { toast("Execute ho gaya, lekin schedule delete nahi hua — Schedule se khud delete kar do."); });
            } else {
              toast("⚠️ Execute kamyab nahi hua, is liye schedule data abhi rakha hai.");
            }
          }).catch(function () {});
        }
      } catch (e) {}
      return p;
    };
  }

  /* ---------- boot ---------- */
  var lastPath = "";
  function tick() {
    injectNav(); injectExecuteButtons(); checkPrefill();
    if (location.pathname !== lastPath) { lastPath = location.pathname; renderPage(); }
  }
  new MutationObserver(function () { tick(); }).observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener("popstate", tick);
  setInterval(refreshDue, 30000);
  setInterval(checkAlarm, 5000);
  document.addEventListener("pointerdown", primeAudio);
  document.addEventListener("keydown", primeAudio);
  installExecuteHook();
  checkAlarm();
  tick(); refreshDue();
})();
