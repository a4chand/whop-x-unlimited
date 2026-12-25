/* Schedule section — list / cancel / reminder ONLY.
   Time par order AUTO-EXECUTE nahi hota. Reminder milta hai, phir user
   "Open in Multiple Panel" se saved config prefill karke Execute KHUD
   dabata hai. Ye file kabhi koi order submit nahi karti. */
(function () {
  /* Pure helpers (node test ke liye export, browser mein bhi yehi use). */
  function scriptFromConfig(cfg) {
    if (!cfg || typeof cfg !== "object") return "";
    if (typeof cfg.script === "string" && cfg.script) return cfg.script;
    if (cfg.draft && typeof cfg.draft.sequencePaste === "string" && cfg.draft.sequencePaste) return cfg.draft.sequencePaste;
    var f = (cfg.fields || []).filter(function (x) { return x && x.key === "script" && x.value; })[0];
    if (f) return String(f.value);
    f = (cfg.fields || []).filter(function (x) {
      return x && x.tag === "TEXTAREA" && /^LIVE SEQUENCE PREVIEW/.test(x.placeholder || "") && x.value;
    })[0];
    return f ? String(f.value) : "";
  }
  function fieldKeyOf(tag, placeholder, label) {
    var p = placeholder || "", l = label || "";
    if (tag === "TEXTAREA" && /^LIVE SEQUENCE PREVIEW/.test(p)) return "script";
    if (tag === "TEXTAREA" && p.indexOf("Yeh video bohat acha hai") !== -1) return "commentPool";
    if (p === "OP-MULTI" || /^campaign name$/i.test(l.trim())) return "campaignName";
    if (p === "https://..." || /target (video )?url/i.test(l)) return "videoUrl";
    return "";
  }
  // Purana schedule item: device par saved multi-panel draft mein wahi
  // link + lamba script maujood ho to config mein permanent merge karo.
  // Draft na ho / link match na ho to kuch nahi badalta (jhooti recovery nahi).
  function mergeDraftIntoConfig(cfg, draft, link) {
    if (!cfg || typeof cfg !== "object" || !draft || typeof draft !== "object") return null;
    var script = typeof draft.sequencePaste === "string" ? draft.sequencePaste : "";
    if (!script) return null;
    var itemLink = link || cfg.link || "";
    var fieldLink = ((cfg.fields || []).filter(function (x) { return x && x.key === "videoUrl" && x.value; })[0] || {}).value || "";
    if (!draft.videoUrl || (draft.videoUrl !== itemLink && draft.videoUrl !== fieldLink)) return null;
    if (scriptFromConfig(cfg).length >= script.length) return null;
    var out = JSON.parse(JSON.stringify(cfg));
    out.draft = draft;
    out.script = script;
    if (typeof draft.commentPool === "string" && draft.commentPool) out.commentPool = draft.commentPool;
    var has = false;
    (out.fields || []).forEach(function (x) {
      if (x && (x.key === "script" || (x.tag === "TEXTAREA" && /^LIVE SEQUENCE PREVIEW/.test(x.placeholder || "")))) {
        x.key = "script"; x.value = script; has = true;
      }
    });
    if (!has) {
      out.fields = out.fields || [];
      out.fields.push({ tag: "TEXTAREA", type: "textarea", name: "", key: "script",
        placeholder: "LIVE SEQUENCE PREVIEW (78K / 15 Slots)", label: "", section: "Auto Slot Generator",
        context: "", value: script, checked: false, index: out.fields.length });
    }
    return out;
  }
  function linkFromConfig(cfg) {
    if (!cfg || typeof cfg !== "object") return "";
    var f = (cfg.fields || []).filter(function (x) { return x && x.key === "videoUrl" && x.value; })[0];
    if (f) return String(f.value);
    if (cfg.link) return String(cfg.link);
    if (cfg.draft && cfg.draft.videoUrl) return String(cfg.draft.videoUrl);
    return "";
  }
  // Due alarm ka faisla pure hai taake test ho sake: alarmed/snoozed item
  // dobara alarm nahi karega, baaki due items ek saath aayenge.
  function alarmDueItems(items, alarmed, snooze, now) {
    var due = [], nextAt = null;
    (items || []).forEach(function (it) {
      if (!it || it.status !== "pending") return;
      var t = new Date(it.scheduledAt).getTime();
      if (!isFinite(t)) return;
      if (t <= now) {
        if (alarmed && alarmed[it.id] === it.scheduledAt) return;
        if (snooze && snooze[it.id] && snooze[it.id] > now) {
          if (!nextAt || snooze[it.id] < nextAt) nextAt = snooze[it.id];
          return;
        }
        due.push(it);
      } else if (!nextAt || t < nextAt) nextAt = t;
    });
    return { due: due, nextAt: nextAt };
  }
  // Schedule sirf tab delete ho jab user ka apna Execute kamyab ho aur
  // wohi scheduled link execute hua ho. Fail / doosra order / purana
  // pending record schedule ko kabhi delete nahi karega.
  function executeOutcomeDeletesSchedule(ok, pending, now, bodyLink) {
    if (!ok || !pending || !pending.id) return false;
    if (now - (pending.at || 0) > 12 * 3600000) return false;
    if (pending.link && bodyLink && pending.link !== bodyLink) return false;
    return true;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = { scriptFromConfig: scriptFromConfig, fieldKeyOf: fieldKeyOf,
      mergeDraftIntoConfig: mergeDraftIntoConfig, linkFromConfig: linkFromConfig,
      alarmDueItems: alarmDueItems, executeOutcomeDeletesSchedule: executeOutcomeDeletesSchedule };
    return;
  }
  if (window.__a4ScheduleInstalled) return;
  window.__a4ScheduleInstalled = true;
  var ROUTE = "/schedule-reminder";
  var TITLE = "Schedule";
  var PREFILL_KEY = "a4_schedule_prefill_v1";
  // Prefill/pending sirf sessionStorage mein tha: naya tab ya app restart
  // par Execute wala data link se kat jata tha. Ab localStorage mein save
  // rehta hai (schedule item server par bhi waisa hi rehta hai), aur
  // purana session wala record bhi parh liya jata hai.
  function lsGet(k) {
    try { return localStorage.getItem(k) || sessionStorage.getItem(k); } catch (e) { return null; }
  }
  function lsSet(k, v) {
    try { localStorage.setItem(k, v); } catch (e) {}
    try { sessionStorage.setItem(k, v); } catch (e) {}
  }
  function lsRemove(k) {
    try { localStorage.removeItem(k); } catch (e) {}
    try { sessionStorage.removeItem(k); } catch (e) {}
  }
  function setPrefill(item) {
    lsSet(PREFILL_KEY, JSON.stringify({ scheduleId: item.id, link: item.link || linkFromConfig(item.config || {}),
      config: item.config || {}, savedAt: Date.now(), appliedAt: 0 }));
  }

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

  /* ---------- form snapshot / prefill (no submit, ever) ----------
     Generate-slot script Auto Slot Generator ke band (collapsed) section
     mein hota hai: band ho to textarea DOM mein hi nahi hota, is liye
     pehle snapshot mein script miss ho jata tha aur restore par bhi nahi
     bharta tha. Ab save se pehle aur restore par teeno sections
     (Organic / Auto Slot Generator / Comments Pool) khol kar script
     समेत SAARE fields permanent save/restore hote hain. */
  var SECTION_HEADINGS = ["Auto Slot Generator", "Comments Pool", "Organic Growth Generator"];
  function expandSections() {
    var clicked = 0;
    document.querySelectorAll("main h2").forEach(function (h) {
      if (SECTION_HEADINGS.indexOf((h.textContent || "").trim()) === -1) return;
      var btn = h.closest("button");
      var box = btn && btn.parentElement;
      if (!btn || !box) return;
      if (!box.querySelector("textarea, input, select")) { btn.click(); clicked++; }
    });
    return clicked;
  }
  function readLocalDraft() {
    try {
      var platform = localStorage.getItem("a4s_active_platform") || "instagram";
      var raw = localStorage.getItem("a4chand:multi-panel-draft:v1:" + platform) ||
        localStorage.getItem("a4chand:multi-panel-draft:v1");
      var d = raw ? JSON.parse(raw) : null;
      return d && typeof d === "object" ? d : null;
    } catch (e) { return null; }
  }
  function fieldLabel(f) {
    var lab = "";
    if (f.id) { var l = document.querySelector('label[for="' + CSS.escape(f.id) + '"]'); if (l) lab = l.textContent.trim(); }
    if (!lab) { var p = f.closest("label"); if (p) lab = p.textContent.trim(); }
    return (lab || f.getAttribute("aria-label") || "").slice(0, 80);
  }
  function fieldSection(f) {
    var best = "";
    document.querySelectorAll("main h2").forEach(function (h) {
      if (h.compareDocumentPosition(f) & Node.DOCUMENT_POSITION_FOLLOWING) best = (h.textContent || "").trim();
    });
    return best.slice(0, 60);
  }
  function fieldContext(f) {
    var box = f.parentElement;
    if (!box) return "";
    var first = box.querySelector(":scope > div, :scope > span, :scope > label");
    var t = first && first !== f ? (first.textContent || "").trim() : "";
    return t.slice(0, 40);
  }
  function snapshotForm() {
    var fields = [];
    document.querySelectorAll("main input, main select, main textarea").forEach(function (f, idx) {
      var type = (f.type || f.tagName).toLowerCase();
      if (["password", "file", "hidden", "submit", "button"].indexOf(type) !== -1) return;
      var lab = fieldLabel(f);
      fields.push({
        tag: f.tagName, type: type, name: f.name || "", id: f.id || "",
        placeholder: f.placeholder || "", key: fieldKeyOf(f.tagName, f.placeholder || "", lab),
        label: lab, section: fieldSection(f), context: fieldContext(f),
        value: f.value == null ? "" : String(f.value),
        checked: !!f.checked, index: idx,
      });
    });
    var link = "";
    fields.forEach(function (f) { if (!link && f.key === "videoUrl" && f.value) link = f.value; });
    if (!link) fields.forEach(function (f) { if (!link && /https?:\/\/|instagram\.com|tiktok\.com|youtube\.com|youtu\.be|www\./i.test(f.value)) link = f.value; });
    var draft = readLocalDraft();
    if (!link && draft && draft.videoUrl) link = String(draft.videoUrl);
    // Draft sirf tab attach karo jab wahi order ho (link match) — warna
    // purana draft naye order ke script ko overwrite kar sakta hai.
    if (draft && link && draft.videoUrl && draft.videoUrl !== link) draft = null;
    var script = "";
    fields.forEach(function (f) { if (f.key === "script") script = f.value; });
    if (!script && draft && typeof draft.sequencePaste === "string") script = draft.sequencePaste;
    var commentPool = "";
    fields.forEach(function (f) { if (f.key === "commentPool") commentPool = f.value; });
    if (!commentPool && draft && typeof draft.commentPool === "string") commentPool = draft.commentPool;
    fields = fields.slice(0, 1000);
    // Link field snapshot mein na aaya ho to bhi link config mein
    // alag se + field bana kar save karo — open par exact wapas milega.
    if (link && !fields.some(function (f) { return f.key === "videoUrl" && f.value === link; })) {
      fields.push({ tag: "INPUT", type: "url", name: "", id: "", placeholder: "https://...",
        key: "videoUrl", label: "Target Video URL", section: "", context: "",
        value: link, checked: false, index: fields.length });
    }
    return { route: location.pathname, fields: fields, link: link, videoUrl: link,
      script: script, commentPool: commentPool, draft: draft || undefined };
  }
  function setNative(f, value) {
    var proto = f.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype
      : f.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    var desc = Object.getOwnPropertyDescriptor(proto, "value");
    if (desc && desc.set) desc.set.call(f, value); else f.value = value;
    // React controlled input ka value tracker reset karo, warna React
    // change ko ignore karke re-render par link phir khaali kar deta hai.
    try { if (f._valueTracker) f._valueTracker.setValue(""); } catch (e) {}
    f.dispatchEvent(new Event("input", { bubbles: true }));
    f.dispatchEvent(new Event("change", { bubbles: true }));
  }
  function applyPrefill(cfg) {
    var pool = Array.prototype.slice.call(document.querySelectorAll("main input, main select, main textarea"));
    var used = [], filled = 0, total = 0;
    (cfg.fields || []).forEach(function (sf) {
      total++;
      var match = null, best = -1, bestDist = 1e9;
      pool.forEach(function (f, i) {
        if (used.indexOf(i) !== -1) return;
        var type = (f.type || f.tagName).toLowerCase();
        if (["password", "file", "hidden", "submit", "button"].indexOf(type) !== -1) return;
        var score = 0;
        var key = fieldKeyOf(f.tagName, f.placeholder || "", fieldLabel(f));
        // Script/comments/campaign/link field sirf apni jagah bharega,
        // aur koi doosra field unki jagah nahi lega (warna slot comment
        // textarea script wali jagah khaali kar deta tha).
        if (sf.key || key) { if (sf.key !== key) return; score += 10; }
        if (sf.id && f.id === sf.id) score += 6;
        if (sf.name && f.name === sf.name) score += 4;
        if (sf.placeholder && f.placeholder === sf.placeholder) score += 3;
        else if (sf.placeholder && f.placeholder) score -= 4;
        else if (!sf.placeholder && !f.placeholder) score += 1;
        if (sf.label && fieldLabel(f) === sf.label) score += 3;
        var sec = fieldSection(f);
        if (sf.section && sec === sf.section) score += 2;
        else if (sf.section && sec) score -= 2;
        else if (!sf.section && !sec) score += 2;
        var ctx = fieldContext(f);
        if (sf.context && ctx === sf.context) score += 2;
        else if (sf.context && ctx) score -= 2;
        else if (!sf.context && !ctx) score += 1;
        if (type === sf.type) score += 1;
        var dist = Math.abs(i - (sf.index || 0));
        if (score > best || (score === best && dist < bestDist)) { best = score; bestDist = dist; match = i; }
      });
      if (match === null || best < 2) return;
      used.push(match);
      var f = pool[match];
      try {
        if (sf.type === "checkbox" || sf.type === "radio") {
          if (f.checked !== sf.checked) f.click();
          if (f.checked === !!sf.checked) filled++;
        } else if (f.tagName === "SELECT") {
          var ok = Array.prototype.some.call(f.options, function (o) { return o.value === String(sf.value); });
          if (ok) { if (f.value !== String(sf.value)) setNative(f, sf.value); if (f.value === String(sf.value)) filled++; }
        } else {
          var want = String(sf.value == null ? "" : sf.value);
          if (f.value !== want) setNative(f, want);
          if (f.value === want) filled++;
        }
      } catch (e) { /* field changed shape; skip */ }
    });
    return { filled: filled, total: total };
  }
  function scriptTextarea() {
    var found = null;
    document.querySelectorAll("main textarea").forEach(function (t) {
      if (/^LIVE SEQUENCE PREVIEW/.test(t.placeholder || "")) found = t;
    });
    return found;
  }
  function slotRowCount() {
    var offsets = 0, qtys = 0;
    document.querySelectorAll("main input").forEach(function (f) {
      if (f.placeholder === "offset min") offsets++;
      if (f.placeholder === "qty") qtys++;
    });
    return Math.max(offsets, Math.round(qtys / 5));
  }
  function savedSlotCount(cfg) {
    var offsets = 0, qtys = 0;
    (cfg.fields || []).forEach(function (f) {
      if (f.placeholder === "offset min") offsets++;
      if (f.placeholder === "qty") qtys++;
    });
    var draftSlots = cfg.draft && Array.isArray(cfg.draft.slots) ? cfg.draft.slots.length : 0;
    return Math.max(offsets, Math.round(qtys / 5), draftSlots);
  }
  function clickAddSlot() {
    var done = false;
    document.querySelectorAll("main h2").forEach(function (h) {
      if (done || (h.textContent || "").trim() !== "Injection Slots") return;
      var head = h.parentElement && h.parentElement.parentElement;
      var btns = head ? head.querySelectorAll("button") : [];
      // Header: [minus] [count] [plus] — plus aakhri button hai.
      if (btns.length) { btns[btns.length - 1].click(); done = true; }
    });
    return done;
  }
  function clickGenerateSlots() {
    var done = false;
    document.querySelectorAll("main button").forEach(function (b) {
      if (!done && (b.textContent || "").trim() === "GENERATE SLOTS" && !b.disabled) { b.click(); done = true; }
    });
    return done;
  }
  var prefillRunning = false;
  function currentKeyValue(key) {
    var found = "";
    document.querySelectorAll("main input, main textarea").forEach(function (f) {
      if (!found && fieldKeyOf(f.tagName, f.placeholder || "", fieldLabel(f)) === key) found = f.value || "";
    });
    return found;
  }
  function checkPrefill() {
    if (prefillRunning) return;
    var raw = lsGet(PREFILL_KEY);
    if (!raw) return;
    var rec; try { rec = JSON.parse(raw); } catch (e) { return; }
    // Naya record {config,...} hai; purana raw config bhi chalega.
    var cfg = rec && rec.config && typeof rec.config === "object" ? rec.config : rec;
    if (!cfg || typeof cfg !== "object") return;
    if (location.pathname !== (cfg.route || "/orders/multi-panel")) return;
    if (rec.incompleteAt && Date.now() - rec.incompleteAt < 5000) return;
    var script = scriptFromConfig(cfg);
    var wantLink = rec.link || linkFromConfig(cfg);
    // Prefill ho chuka hai aur form mein wahi link/script maujood hai to
    // user ki edits overwrite mat karo. Reload se form khaali ho gaya ho
    // to applied record se wahi data dobara bhar do.
    if (rec.appliedAt) {
      var linkNow = currentKeyValue("videoUrl");
      var taNow = scriptTextarea();
      if ((!wantLink || linkNow === wantLink) && (!script || (taNow && taNow.value === script))) return;
      // 30 min ke andar scheduled link/script hi final hai: draft popup
      // ya reload ne form badal diya ho to exact data dobara bhar do.
      if (Date.now() - rec.appliedAt > 30 * 60000) return;
    }
    prefillRunning = true;
    if (script && !(cfg.fields || []).some(function (f) { return f.key === "script" && f.value; })) {
      cfg.fields = cfg.fields || [];
      cfg.fields.push({ tag: "TEXTAREA", type: "textarea", name: "", key: "script",
        placeholder: "LIVE SEQUENCE PREVIEW (78K / 15 Slots)", label: "", section: "Auto Slot Generator",
        context: "", value: script, checked: false, index: cfg.fields.length });
    }
    var tries = 0, generated = false, modalToasted = false;
    var iv = setInterval(function () {
      tries++;
      var modal = /Saved Slot Setup Found/.test(document.body ? document.body.innerText || "" : "");
      if (modal) {
        if (!modalToasted) {
          modalToasted = true;
          var d = readLocalDraft();
          toast(d && script && d.sequencePaste === script
            ? "Saved setup popup par CONTINUE SAVED dabao — script समेत sara data waisa hi aa jayega."
            : "Saved setup popup par NEW SETUP dabao — Schedule wala script + saare fields phir automatic bhar jayenge.");
        }
        if (tries > 75) { clearInterval(iv); prefillRunning = false; }
        return;
      }
      expandSections();
      var r = applyPrefill(cfg);
      var ta = scriptTextarea();
      var scriptIn = !script || (ta && ta.value === script);
      var linkIn = !wantLink || currentKeyValue("videoUrl") === wantLink;
      if (script && scriptIn && !generated) {
        if (clickGenerateSlots()) generated = true;
        else if (tries > 5) generated = true; // button na ho to slot fields hi final hain, prefill atka na rahe
      } else if (!script && slotRowCount() < savedSlotCount(cfg)) {
        clickAddSlot(); clickAddSlot(); clickAddSlot();
      }
      var slotsOk = slotRowCount() >= Math.min(savedSlotCount(cfg), script ? slotRowCount() : savedSlotCount(cfg));
      var complete = r.filled >= r.total && scriptIn && linkIn && (generated || !script) && slotsOk;
      if (complete) {
        clearInterval(iv); prefillRunning = false;
        // Record delete nahi: reload par wahi data wapas milega. Sirf
        // kamyab Execute ke baad pending ke saath ye saaf hota hai.
        rec.config = cfg; rec.link = wantLink; rec.appliedAt = Date.now(); delete rec.incompleteAt;
        lsSet(PREFILL_KEY, JSON.stringify(rec));
        // Multi-Panel draft mein bhi link/script save karo taake reload
        // ya Saved Setup popup par bhi wahi link rahe, loss na ho.
        try {
          if (wantLink) {
            var platform = localStorage.getItem("a4s_active_platform") || "instagram";
            var draftKey = "a4chand:multi-panel-draft:v1:" + platform;
            var cur = {};
            try { cur = JSON.parse(localStorage.getItem(draftKey) || "{}") || {}; } catch (e) { cur = {}; }
            var camp = ((cfg.fields || []).filter(function (x) { return x.key === "campaignName" && x.value; })[0] || {}).value;
            var mergedDraft = Object.assign({}, cur, cfg.draft || {},
              { version: 1, savedAt: new Date().toISOString(), videoUrl: wantLink });
            if (camp) mergedDraft.campaignName = camp;
            if (script) mergedDraft.sequencePaste = script;
            if (cfg.commentPool) mergedDraft.commentPool = cfg.commentPool;
            localStorage.setItem(draftKey, JSON.stringify(mergedDraft));
          }
        } catch (e) {}
        toast("Schedule data prefill ho gaya (" + r.filled + "/" + r.total + " fields" +
          (script ? ", script " + script.length + " characters permanent saved tha, wapas bhar diya" : "") +
          ") — check karke Execute KHUD dabao, auto submit nahi hua.");
      } else if (tries > 40) {
        clearInterval(iv); prefillRunning = false;
        rec.config = cfg; rec.link = wantLink; rec.incompleteAt = Date.now();
        lsSet(PREFILL_KEY, JSON.stringify(rec));
        toast("⚠️ Kuch fields abhi nahi bhare (" + r.filled + "/" + r.total + ") — schedule data save hai, zaya nahi hua. Schedule se dobara Open/Execute dabao.");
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
  var bannerDismissedCount = -1; // Alarm Band ke baad banner stuck na rahe
  function refreshDue() {
    if (!token()) return;
    api("/api/schedule-reminder/due-count").then(function (d) {
      dueCount = d.due || 0;
      document.querySelectorAll("[data-a4-schedule-badge]").forEach(function (b) {
        b.textContent = dueCount ? " (" + dueCount + ")" : "";
        b.style.color = dueCount ? "#ffcc00" : "";
      });
      if (dueCount === 0) bannerDismissedCount = -1;
      var old = document.getElementById("a4-schedule-due-banner");
      if (dueCount > 0 && dueCount > bannerDismissedCount && !alarmActive && location.pathname !== ROUTE) {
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
    // Band sections kholo taake generate-slot script + comments pool
    // snapshot mein aayein, phir modal kholo.
    var opened = expandSections();
    if (opened) { setTimeout(function () { openScheduleModalNow(executeBtn); }, 450); return; }
    openScheduleModalNow(executeBtn);
  }
  function openScheduleModalNow(executeBtn) {
    var snap = snapshotForm();
    var overlay = el("div", "position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.75);display:flex;align-items:center;justify-content:center;padding:16px;");
    var card = el("div", "background:#0b0b14;border:1px solid #00ff88;border-radius:16px;padding:22px;width:100%;max-width:420px;color:#fff;");
    card.appendChild(el("div", "font-size:19px;font-weight:900;margin-bottom:6px;", "🕐 Schedule mein save karo"));
    card.appendChild(el("div", "font-size:13px;color:#bbb;margin-bottom:14px;line-height:1.5;",
      "Order abhi execute NAHI hoga. Time set karo (24 ghante ya zyada bhi chalega), Schedule section mein save ho jayega. Time par reminder milega, phir Execute tum khud dabao ge."));
    card.appendChild(el("div", "font-size:12px;word-break:break-all;margin-bottom:10px;color:" + (snap.link ? "#8f8" : "#ff8080") + ";",
      snap.link ? "🔗 " + snap.link : "⚠️ Video link nahi mila — pehle Target Video URL mein link daalo, phir Schedule save karo. Bina link save nahi hoga."));
    card.appendChild(el("div", "font-size:13px;color:#ffcc00;margin-bottom:10px;line-height:1.5;",
      "📜 " + snap.fields.length + " fields permanent save honge" +
      (snap.script ? " — generate-slot script समेत (" + snap.script.length + " characters), wapas kholne par script + slots waisay hi milenge."
        : " — script khaali hai, agar script chahiye to pehle Auto Slot Generator mein paste karke phir Schedule save karo.")));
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
      if (!snap.link) { err.textContent = "Video link nahi mila — link daal kar dobara Schedule dabao"; return; }
      primeAudio(); requestNotify(); save.disabled = true; save.textContent = "Save ho raha hai…";
      api("/api/schedule-reminder", {
        method: "POST",
        body: JSON.stringify({
          title: (executeBtn.textContent || "Order plan").trim().slice(0, 120),
          link: snap.link,
          summary: snap.fields.filter(function (f) { return f.value; }).length + " fields saved" +
            (snap.script ? " · script " + snap.script.length + " chars" : " · script nahi") + " · " + snap.route,
          config: snap, scheduledAt: new Date(t).toISOString(),
        }),
      }).then(function (d) {
        var savedLink = d && d.item ? (d.item.link || linkFromConfig(d.item.config || {})) : "";
        var done = function () {
          overlay.remove();
          toast("✅ Schedule save ho gaya, link bhi save hai: " + snap.link + " — " + fmtPKT(new Date(t).toISOString()) + " par alarm aayega. Auto-execute nahi hua.");
          refreshDue();
        };
        if (savedLink === snap.link || !d || !d.item) { done(); return; }
        // Server par link mismatch ho to foran repair karke confirm karo.
        api("/api/schedule-reminder/" + d.item.id, { method: "PATCH",
          body: JSON.stringify({ link: snap.link, config: snap }) }).then(done)
          .catch(function () { err.textContent = "Schedule save hua lekin link verify nahi hua — Schedule list mein check karo"; save.disabled = false; });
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
    if (item.status === "deleted") return ["Deleted — Restore ho sakta hai", "#999"];
    if (new Date(item.scheduledAt).getTime() <= Date.now()) return ["⏰ Time ho gaya — manually execute karo", "#ffcc00"];
    return ["Upcoming", "#00d2ef"];
  }
  // Purane saved items jin ka script pehle truncate/miss ho gaya tha:
  // isi device ke multi-panel draft mein wahi link ka poora script ho to
  // automatic permanent backfill kar do. Draft na ho to kuch nahi hota —
  // card par saaf likha aayega ke script save nahi hai.
  var backfillTried = {};
  function backfillOldItems(items) {
    var draft = readLocalDraft();
    if (!draft) return;
    // Purana item jiska link loss ho gaya tha: device draft ka link sirf
    // tab wapas lagao jab script ya campaign match kare (galat link nahi).
    if (draft.videoUrl) items.forEach(function (item) {
      if (item.status !== "pending" || backfillTried["link" + item.id]) return;
      if (item.link || linkFromConfig(item.config || {})) return;
      var savedScript = scriptFromConfig(item.config || {});
      var camp = (((item.config || {}).fields || []).filter(function (x) { return x.key === "campaignName" && x.value; })[0] || {}).value;
      var match = (savedScript && draft.sequencePaste && savedScript === draft.sequencePaste) ||
        (camp && draft.campaignName && camp === draft.campaignName);
      if (!match) return;
      backfillTried["link" + item.id] = true;
      var cfg2 = JSON.parse(JSON.stringify(item.config || {}));
      cfg2.link = draft.videoUrl; cfg2.videoUrl = draft.videoUrl;
      cfg2.fields = cfg2.fields || [];
      cfg2.fields.push({ tag: "INPUT", type: "url", name: "", id: "", placeholder: "https://...",
        key: "videoUrl", label: "Target Video URL", section: "", context: "",
        value: draft.videoUrl, checked: false, index: cfg2.fields.length });
      api("/api/schedule-reminder/" + item.id, { method: "PATCH",
        body: JSON.stringify({ link: draft.videoUrl, config: cfg2 }) })
        .then(function () { toast("🔗 Purane Schedule item ka video link recover karke permanent save kar diya: " + draft.videoUrl); renderPage(); })
        .catch(function () {});
    });
    if (!draft.sequencePaste) return;
    items.forEach(function (item) {
      if (item.status !== "pending" || backfillTried[item.id]) return;
      var merged = mergeDraftIntoConfig(item.config || {}, draft, item.link);
      if (!merged) return;
      backfillTried[item.id] = true;
      api("/api/schedule-reminder/" + item.id, {
        method: "PATCH",
        body: JSON.stringify({ config: merged,
          summary: (item.summary || "") + " · script backfill " + merged.script.length + " chars" }),
      }).then(function () {
        toast("📜 Purane Schedule item mein script permanent save kar diya (" + merged.script.length + " characters) — ab wapas kholne par script nahi khatam hoga.");
        renderPage();
      }).catch(function () {});
    });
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
    api("/api/schedule-reminder?includeDeleted=1").then(function (d) {
      backfillOldItems(d.items || []);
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
        var itemLink = item.link || linkFromConfig(item.config || {});
        card.appendChild(el("div", "font-size:13px;word-break:break-all;margin-top:6px;color:" + (itemLink ? "#8f8" : "#ff8080") + ";",
          itemLink ? "🔗 " + itemLink : "⚠️ Is item mein video link save nahi hai — Open karke link daalo aur dobara Schedule save karo."));
        card.appendChild(el("div", "color:#ccc;font-size:14px;margin-top:8px;",
          "🕐 " + fmtPKT(item.scheduledAt) + " · " + countdown(item.scheduledAt) + (item.summary ? " · " + item.summary : "")));
        var savedScript = scriptFromConfig(item.config || {});
        card.appendChild(el("div", "font-size:13px;margin-top:6px;line-height:1.5;color:" + (savedScript ? "#00ff88" : "#ffcc00") + ";",
          savedScript
            ? "📜 Script permanent saved hai (" + savedScript.length + " characters) — Open/Execute par script + slots waisay hi bhar jayenge."
            : "⚠️ Is purane item mein script save nahi hai (pehle wala bug). Open karke script paste karo, phir dobara 🕐 SCHEDULE save karo — uske baad script permanent rahega."));
        var actions = el("div", "display:flex;gap:8px;flex-wrap:wrap;margin-top:14px;");
        if (item.status === "pending") {
          var execBtn = el("button", BTN + "flex:1 1 100%;padding:14px;font-size:16px;", "▶ EXECUTE — data open karo");
          execBtn.onclick = function () { openExecute(item); };
          actions.appendChild(execBtn);
          var open = el("button", BTN, "Open in Multiple Panel");
          open.onclick = function () {
            setPrefill(item);
            setPendingExec(item);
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
        } else if (item.status === "deleted") {
          var restore = el("button", BTN, "↩ Restore Karo");
          restore.onclick = function () {
            api("/api/schedule-reminder/" + item.id, { method: "PATCH",
              body: JSON.stringify({ status: "pending", scheduledAt: new Date(Date.now() + 3600000).toISOString() }) })
              .then(function () { toast("↩ Schedule restore ho gaya, link समेत — time Edit Time se set kar lo."); renderPage(); refreshDue(); });
          };
          actions.appendChild(restore);
          var perm = el("button", BTN_RED, "Permanent Delete");
          perm.onclick = function () {
            if (!confirm("Permanent delete kar dun? Link समेत data wapas nahi aayega.")) return;
            api("/api/schedule-reminder/" + item.id + "?permanent=1", { method: "DELETE" }).then(function () { renderPage(); refreshDue(); });
          };
          actions.appendChild(perm);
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
  var alarmCtx = null, alarmGain = null, alarmOsc = [], alarmTimer = null, titleTimer = null;
  var origTitle = document.title, titleBeforeAlarm = null, alarmNotification = null, alarmItemCount = 0;
  var alarmActive = false, nextTimer = null, checkAlarmRunning = false;
  function storeGet(k) { try { return JSON.parse(localStorage.getItem(k) || "{}"); } catch (e) { return {}; } }
  function storeSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  function primeAudio() {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!alarmCtx) alarmCtx = new AC();
      if (!alarmGain) { alarmGain = alarmCtx.createGain(); alarmGain.gain.value = 1; alarmGain.connect(alarmCtx.destination); }
      if (alarmCtx.state === "suspended") { var pr = alarmCtx.resume(); if (pr && pr.catch) pr.catch(function () {}); }
    } catch (e) {}
  }
  function requestNotify() {
    try {
      if ("Notification" in window && Notification.permission === "default") Notification.requestPermission();
    } catch (e) {}
  }
  function beep(freq, start, dur) {
    if (!alarmCtx || !alarmGain || alarmCtx.state !== "running") return;
    var o = alarmCtx.createOscillator(), g = alarmCtx.createGain();
    o.type = "square"; o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, start);
    g.gain.exponentialRampToValueAtTime(0.35, start + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    o.connect(g); g.connect(alarmGain);
    alarmOsc.push(o);
    o.onended = function () { var i = alarmOsc.indexOf(o); if (i !== -1) alarmOsc.splice(i, 1); };
    o.start(start); o.stop(start + dur + 0.05);
  }
  function alarmCycle() {
    if (!alarmActive) return;
    primeAudio();
    // Suspended AudioContext par beep schedule karne se woh queue ho
    // jati thi aur Alarm Band dabane par ek saath burst bajta tha.
    // Ab sirf running context par beep banti hai, queue kabhi nahi.
    if (alarmCtx && alarmCtx.state === "running") {
      var t = alarmCtx.currentTime + 0.05;
      beep(880, t, 0.35); beep(660, t + 0.45, 0.35); beep(880, t + 0.9, 0.35); beep(660, t + 1.35, 0.5);
    }
    try { if (navigator.vibrate) navigator.vibrate([400, 200, 400, 200, 600]); } catch (e) {}
  }
  // Alarm Band / Snooze / Open / Execute — har surat mein panel bilkul
  // normal: sound, vibration, modal, banner, title, notification sab band.
  function stopAlarm() {
    alarmActive = false;
    if (alarmTimer) { clearInterval(alarmTimer); alarmTimer = null; }
    if (titleTimer) { clearInterval(titleTimer); titleTimer = null; }
    alarmOsc.slice().forEach(function (o) { try { o.stop(); } catch (e) {} try { o.disconnect(); } catch (e) {} });
    alarmOsc = [];
    if (alarmGain) { try { alarmGain.disconnect(); } catch (e) {} alarmGain = null; }
    if (alarmCtx && alarmCtx.state === "running") { var sp = alarmCtx.suspend(); if (sp && sp.catch) sp.catch(function () {}); }
    document.title = titleBeforeAlarm || origTitle;
    titleBeforeAlarm = null;
    try { if (navigator.vibrate) navigator.vibrate(0); } catch (e) {}
    if (alarmNotification) { try { alarmNotification.close(); } catch (e) {} alarmNotification = null; }
    var m = document.getElementById("a4-schedule-alarm");
    if (m) m.remove();
    var bar = document.getElementById("a4-schedule-due-banner");
    if (bar) bar.remove();
    bannerDismissedCount = Math.max(dueCount, alarmItemCount);
    alarmItemCount = 0;
  }
  function markAlarmed(items) {
    var a = storeGet(ALARMED_KEY);
    items.forEach(function (it) { a[it.id] = it.scheduledAt; });
    storeSet(ALARMED_KEY, a);
  }
  function startAlarm(items) {
    if (alarmActive || !items.length) return;
    alarmActive = true;
    alarmItemCount = items.length;
    titleBeforeAlarm = document.title;
    var bar0 = document.getElementById("a4-schedule-due-banner");
    if (bar0) bar0.remove();
    // Browser notification (agar permission di hui hai)
    try {
      if ("Notification" in window && Notification.permission === "granted") {
        var n = new Notification("⏰ Schedule time ho gaya!", {
          body: items.map(function (i) { return i.title || "Order plan"; }).join(", ") +
            " — panel kholo, manually execute karo. Auto-execute nahi hua.",
          tag: "a4-schedule-alarm", requireInteraction: true,
        });
        alarmNotification = n;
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
    execNow.onclick = function () { markAlarmed(items); openExecute(items[0]); };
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
      document.title = flip ? "⏰ Schedule time ho gaya!" : (titleBeforeAlarm || origTitle);
    }, 1000);
  }
  function checkAlarm() {
    if (!token() || alarmActive || checkAlarmRunning) return;
    checkAlarmRunning = true;
    api("/api/schedule-reminder?mine=1").then(function (d) {
      checkAlarmRunning = false;
      var now = Date.now();
      var r = alarmDueItems(d.items || [], storeGet(ALARMED_KEY), storeGet(SNOOZE_KEY), now);
      if (nextTimer) { clearTimeout(nextTimer); nextTimer = null; }
      if (r.nextAt) {
        var wait = Math.min(Math.max(r.nextAt - now + 200, 500), 3600000);
        nextTimer = setTimeout(checkAlarm, wait);
      }
      if (r.due.length) startAlarm(r.due);
    }).catch(function () { checkAlarmRunning = false; });
  }


  /* ---------- Schedule se Execute: data Multi-Panel mein open,
     asal EXECUTE user khud dabata hai; execute kamyab ho jaye to
     schedule wala data khud khatam (delete) ho jata hai. ---------- */
  var PENDING_EXEC_KEY = "a4_schedule_pending_exec_v1";
  function setPendingExec(item) {
    var id = item && typeof item === "object" ? item.id : item;
    var link = item && typeof item === "object" ? (item.link || linkFromConfig(item.config || {})) : "";
    lsSet(PENDING_EXEC_KEY, JSON.stringify({ id: id, link: link, at: Date.now() }));
  }
  function openExecute(item) {
    markAlarmed([item]); stopAlarm();
    setPrefill(item);
    setPendingExec(item);
    var route = (item.config && item.config.route) || "/orders/multi-panel";
    history.pushState({}, "", route);
    window.dispatchEvent(new PopStateEvent("popstate"));
    renderPage(); checkPrefill();
    toast("▶ Data open ho gaya — check karke EXECUTE PROTOCOL khud dabao. Execute ke baad ye schedule se khud khatam ho jayega.");
  }
  function bodyLinkOf(init) {
    try {
      if (!init || typeof init.body !== "string") return "";
      var b = JSON.parse(init.body);
      var keys = ["videoUrl", "link", "url", "targetUrl", "postUrl"];
      for (var i = 0; i < keys.length; i++) if (b && typeof b[keys[i]] === "string" && b[keys[i]]) return b[keys[i]];
      if (b && b.order && typeof b.order === "object")
        for (var j = 0; j < keys.length; j++) if (typeof b.order[keys[j]] === "string" && b.order[keys[j]]) return b.order[keys[j]];
    } catch (e) {}
    return "";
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
          var sentLink = bodyLinkOf(init);
          var settle = function (ok) {
            var raw = lsGet(PENDING_EXEC_KEY);
            if (!raw) return;
            var pend; try { pend = JSON.parse(raw); } catch (e) { return; }
            if (!pend.id) return;
            if (Date.now() - (pend.at || 0) > 12 * 3600000) { lsRemove(PENDING_EXEC_KEY); return; }
            if (executeOutcomeDeletesSchedule(ok, pend, Date.now(), sentLink)) {
              api("/api/schedule-reminder/" + pend.id, { method: "DELETE" })
                .then(function () {
                  lsRemove(PENDING_EXEC_KEY); lsRemove(PREFILL_KEY);
                  toast("✅ Execute ho gaya — schedule active list se hata diya, link Schedule page par Restore se wapas mil sakta hai."); refreshDue();
                })
                .catch(function () { toast("Execute ho gaya, lekin schedule delete nahi hua — data save hai, Schedule se khud delete kar do."); });
            } else if (!ok && (!pend.link || !sentLink || pend.link === sentLink)) {
              toast("⚠️ Execute kamyab nahi hua, is liye schedule data abhi rakha hai.");
            }
          };
          p.then(function (res) {
            if (!res || !res.ok) { settle(false); return; }
            // HTTP 200 ke andar success:false bhi fail hai — tab delete nahi.
            try {
              res.clone().json().then(function (d) { settle(!(d && d.success === false)); })
                .catch(function () { settle(true); });
            } catch (e) { settle(true); }
          }, function () { settle(false); });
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
  document.addEventListener("visibilitychange", function () { if (!document.hidden) { checkAlarm(); refreshDue(); } });
  window.addEventListener("focus", checkAlarm);
  window.addEventListener("online", checkAlarm);
  setInterval(refreshDue, 30000);
  setInterval(checkAlarm, 5000);
  document.addEventListener("pointerdown", primeAudio);
  document.addEventListener("keydown", primeAudio);
  installExecuteHook();
  checkAlarm();
  tick(); refreshDue();
})();
