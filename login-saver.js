/* A4 Chand Multiple Login Saver — in-panel section.
   Home = category sections (Content Rewards / Instagram / Whop / Others),
   each with its own saved logins. Entries live ONLINE on the panel server;
   Open loads the website INSIDE this panel through a per-entry server-side
   session proxy: entry 1 (Gmail 1) and entry 2 (Gmail 2) of the SAME
   website keep separate logins permanently, until Delete / Logout.
   Admin entries can be shown to all users or selected users; admin sees
   and can open every user's entries. "Chrome mein kholo" is only a
   fallback for sites that refuse to work inside the panel. */
(function () {
  if (window.__a4LoginSaverInstalled) return;
  window.__a4LoginSaverInstalled = true;

  var LS_KEY = "a4chand_login_saver_entries_v1";
  var LS_IMPORTED = "a4chand_login_saver_imported_v2";
  var ROUTE = "/login-saver";
  var TITLE = "A4 Chand Multiple Login Saver";

  var SECTIONS = [
    { id: "content-rewards", name: "Content Rewards", url: "https://contentrewards.com/",
      desc: "Content Rewards ke saare accounts",
      icon: '<svg viewBox="0 0 48 48" width="54" height="54"><rect x="2" y="2" width="44" height="44" rx="12" fill="#0b0b0b"/><path d="M24 10l3.2 7.4 8 .7-6 5.3 1.8 7.9L24 27l-7 4.3 1.8-7.9-6-5.3 8-.7z" fill="#ff7a00"/><circle cx="24" cy="38" r="2.4" fill="#00ff88"/></svg>' },
    { id: "instagram", name: "Instagram", url: "https://www.instagram.com/",
      desc: "Instagram ke saare accounts",
      icon: '<svg viewBox="0 0 48 48" width="54" height="54"><defs><linearGradient id="a4ig" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#feda75"/><stop offset=".35" stop-color="#fa7e1e"/><stop offset=".65" stop-color="#d62976"/><stop offset="1" stop-color="#4f5bd5"/></linearGradient></defs><rect x="2" y="2" width="44" height="44" rx="13" fill="url(#a4ig)"/><rect x="11" y="11" width="26" height="26" rx="8" fill="none" stroke="#fff" stroke-width="3"/><circle cx="24" cy="24" r="6.5" fill="none" stroke="#fff" stroke-width="3"/><circle cx="33.5" cy="14.5" r="2.2" fill="#fff"/></svg>' },
    { id: "whop", name: "Whop", url: "https://whop.com/",
      desc: "Whop ke saare accounts",
      icon: '<svg viewBox="0 0 48 48" width="54" height="54"><rect x="2" y="2" width="44" height="44" rx="12" fill="#000"/><path d="M8 14l5 20 5.5-13L24 34l5.5-13L35 34l5-20h-6l-2.6 11L26 14h-4l-5.4 11L14 14z" fill="#ff4d2e"/></svg>' },
    { id: "others", name: "Others", url: "",
      desc: "Baaki saari websites",
      icon: '<svg viewBox="0 0 48 48" width="54" height="54"><rect x="2" y="2" width="44" height="44" rx="12" fill="#101820"/><circle cx="24" cy="24" r="13" fill="none" stroke="#00c2ff" stroke-width="3"/><ellipse cx="24" cy="24" rx="6" ry="13" fill="none" stroke="#00c2ff" stroke-width="2.4"/><path d="M11 24h26M13.5 17h21M13.5 31h21" stroke="#00c2ff" stroke-width="2.4" fill="none"/></svg>' },
  ];
  function sectionById(id) {
    for (var i = 0; i < SECTIONS.length; i++) if (SECTIONS[i].id === id) return SECTIONS[i];
    return SECTIONS[3];
  }

  function token() {
    try { return localStorage.getItem("a4s_token") || localStorage.getItem("token") || ""; }
    catch (e) { return ""; }
  }
  function api(path, opts) {
    opts = opts || {};
    opts.headers = Object.assign(
      { Authorization: "Bearer " + token() },
      opts.body ? { "Content-Type": "application/json" } : {},
      opts.headers || {});
    return fetch(path, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        if (!r.ok) throw new Error(data.error || ("Server error " + r.status));
        return data;
      });
    });
  }
  function normUrl(u) {
    u = String(u || "").trim();
    if (!u) return "";
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) u = "https://" + u;
    try {
      var parsed = new URL(u);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
      return parsed.href;
    } catch (e) { return ""; }
  }
  function el(tag, css, text) {
    var n = document.createElement(tag);
    if (css) n.style.cssText = css;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }
  var BTN = "padding:11px 18px;border:0;border-radius:10px;background:#00ff88;color:#000;font-weight:800;cursor:pointer;font-size:14px;";
  var BTN2 = "padding:11px 16px;border:1px solid #444;border-radius:10px;background:transparent;color:#fff;font-weight:700;cursor:pointer;font-size:14px;";
  var BTN_RED = "padding:11px 16px;border:1px solid rgba(255,80,80,.6);border-radius:10px;background:transparent;color:#ff8080;font-weight:700;cursor:pointer;font-size:14px;";
  var INPUT = "width:100%;box-sizing:border-box;padding:12px;margin-bottom:10px;border-radius:10px;border:1px solid #333;background:#000;color:#fff;font-size:15px;";

  /* ---------- sidebar nav injection ---------- */
  /* Panel renders the sidebar twice: desktop (hidden on mobile) and the
     mobile side drawer opened by the three-lines button. Inject the
     Login Saver link into EVERY copy, otherwise it never shows on mobile. */
  function isSidebarNavAnchor(anchor) {
    /* Sidebar links are labelled exactly "New Slots" / "History". The
       Dashboard "Recent Campaigns" header also has a "View All" link to
       /history — Login Saver must NOT be injected next to that one. */
    var label = (anchor.textContent || "").trim();
    return label === "New Slots" || label === "History";
  }
  function fixDashboardViewAll() {
    /* Dashboard "Recent Campaigns" header link: label it
       "View All History" (href /history = orders History, unchanged). */
    document.querySelectorAll('a[href="/history"]').forEach(function (a) {
      var label = (a.textContent || "").trim();
      if (/^View All\b/.test(label) && label.indexOf("View All History") !== 0) {
        a.textContent = "View All History \u2192";
      }
    });
  }
  function injectNav() {
    if (!token()) return;
    /* Remove any Login Saver link an older version injected in the wrong
       place (e.g. next to the Dashboard "View All" link). */
    document.querySelectorAll('a[data-a4-login-saver-nav="1"]').forEach(function (link) {
      var prev = link.previousElementSibling;
      if (!prev || prev.tagName !== "A" || !isSidebarNavAnchor(prev)) link.remove();
    });
    var anchors = document.querySelectorAll('a[href="/slots-items"], a[href="/history"]');
    var doneParents = [];
    anchors.forEach(function (anchor) {
      if (!isSidebarNavAnchor(anchor)) return;
      if (!anchor.parentNode || doneParents.indexOf(anchor.parentNode) !== -1) return;
      if (anchor.parentNode.querySelector('a[data-a4-login-saver-nav="1"]')) return;
      doneParents.push(anchor.parentNode);
      var link = anchor.cloneNode(true);
      link.setAttribute("href", ROUTE);
      link.setAttribute("data-a4-login-saver-nav", "1");
      link.removeAttribute("aria-current");
      var walker = document.createTreeWalker(link, NodeFilter.SHOW_TEXT);
      var replaced = false, node;
      while ((node = walker.nextNode())) {
        if (node.nodeValue && node.nodeValue.trim()) {
          node.nodeValue = replaced ? "" : TITLE;
          replaced = true;
        }
      }
      if (!replaced) link.appendChild(document.createTextNode(TITLE));
      link.title = TITLE;
      anchor.parentNode.insertBefore(link, anchor.nextSibling);
    });
  }

  /* ---------- section page ---------- */
  var editingId = null;
  var entriesCache = [];
  var meCache = null;
  var currentSection = null; // null = sections home
  var adminFilterUserId = "";

  function renderPage() {
    if (location.pathname !== ROUTE) {
      var old = document.getElementById("a4-login-saver-page");
      if (old) old.remove();
      return;
    }
    if (document.getElementById("a4-login-saver-page")) return;
    document.title = TITLE;

    var page = el("div", "position:fixed;inset:0;z-index:9000;overflow-y:auto;background:#050505;color:#f5f5f5;font-family:inherit;padding:20px 16px 40px;");
    page.id = "a4-login-saver-page";
    var wrap = el("div", "max-width:760px;margin:0 auto;");
    page.appendChild(wrap);
    document.body.appendChild(page);

    var back = el("a", "color:#00ff88;text-decoration:none;font-size:14px;font-weight:700;", "← Back to Dashboard");
    back.href = "/dashboard";
    wrap.appendChild(back);

    var head = el("div", "text-align:center;margin:14px 0 6px;");
    var logo = document.createElement("img");
    logo.src = "/login-saver-logo.png";
    logo.alt = "A4CHAND";
    logo.style.cssText = "width:150px;height:150px;object-fit:contain;filter:drop-shadow(0 0 18px rgba(0,255,136,.35));";
    head.appendChild(logo);
    head.appendChild(el("h1", "margin:8px 0 4px;font-size:26px;letter-spacing:.5px;", TITLE));
    head.appendChild(el("p", "margin:0;opacity:.8;font-size:14px;",
      "Section chuno, uske andar apne accounts add karo. Ek dafa login kar do — login isi entry mein online save rahega."));
    wrap.appendChild(head);

    var body = el("div", "");
    wrap.appendChild(body);

    if (!token()) {
      var warn = el("div", "margin:16px 0;padding:16px;border:1px solid #333;border-radius:12px;background:#111;text-align:center;");
      warn.appendChild(el("p", "margin:0 0 12px;", "Pehle panel mein login karo, phir ye section use karo."));
      var loginLink = el("a", "display:inline-block;padding:10px 22px;border-radius:10px;background:#00ff88;color:#000;font-weight:700;text-decoration:none;", "Login");
      loginLink.href = "/login";
      warn.appendChild(loginLink);
      body.appendChild(warn);
      return;
    }
    body.appendChild(el("p", "opacity:.75;font-size:14px;text-align:center;", "Load ho raha hai…"));

    function visibleEntries() {
      return entriesCache.filter(function (e) {
        if (meCache && meCache.isAdmin && adminFilterUserId &&
            String(e.ownerId) !== String(adminFilterUserId)) return false;
        return true;
      });
    }
    function countFor(sectionId) {
      return visibleEntries().filter(function (e) { return e.category === sectionId; }).length;
    }

    function renderBody() {
      body.innerHTML = "";
      /* admin user filter */
      if (meCache && meCache.isAdmin) {
        var fbox = el("div", "margin:16px 0;padding:14px;border:1px solid rgba(255,200,0,.45);border-radius:14px;background:rgba(30,24,0,.5);");
        fbox.appendChild(el("div", "font-weight:800;margin-bottom:8px;", "👑 Admin — User filter"));
        var sel = document.createElement("select");
        sel.style.cssText = INPUT + "margin-bottom:0;";
        var optAll = document.createElement("option");
        optAll.value = ""; optAll.textContent = "Saare users ke logins dikhao";
        sel.appendChild(optAll);
        (meCache.users || []).forEach(function (u) {
          var o = document.createElement("option");
          o.value = String(u.id);
          o.textContent = (u.name || u.email || ("User " + u.id)) + " (" + (u.email || "") + ")" +
            (u.role === "admin" ? " — Admin" : "");
          sel.appendChild(o);
        });
        sel.value = adminFilterUserId;
        sel.addEventListener("change", function () {
          adminFilterUserId = sel.value;
          renderBody();
        });
        fbox.appendChild(sel);
        body.appendChild(fbox);
      }
      if (!currentSection) renderHome(); else renderSection();
    }

    function renderHome() {
      var grid = el("div", "display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:14px;margin-top:18px;");
      SECTIONS.forEach(function (sec) {
        var card = el("button",
          "text-align:center;padding:22px 12px 18px;border:1px solid #2a2a2a;border-radius:18px;" +
          "background:#101010;color:#f5f5f5;cursor:pointer;font-family:inherit;");
        card.type = "button";
        var ic = el("div", "display:flex;justify-content:center;margin-bottom:10px;");
        ic.innerHTML = sec.icon;
        card.appendChild(ic);
        card.appendChild(el("div", "font-weight:800;font-size:18px;", sec.name));
        card.appendChild(el("div", "opacity:.7;font-size:12px;margin-top:4px;", sec.desc));
        card.appendChild(el("div", "color:#00ff88;font-weight:800;font-size:13px;margin-top:10px;",
          countFor(sec.id) + " login save"));
        card.addEventListener("click", function () {
          currentSection = sec.id;
          editingId = null;
          renderBody();
          page.scrollTop = 0;
        });
        grid.appendChild(card);
      });
      body.appendChild(grid);
      body.appendChild(el("p", "opacity:.75;font-size:13px;line-height:1.6;margin-top:16px;text-align:center;",
        "Har entry ka login alag save hota hai: ek hi website do dafa add karke do alag accounts se login karo — pehli entry mein pehla account, doosri mein doosra, permanent, jab tak tum khud Delete ya Logout na karo."));
    }

    function renderSection() {
      var sec = sectionById(currentSection);
      var backBtn = el("button", BTN2 + "margin-top:14px;", "← Saare Sections");
      backBtn.type = "button";
      backBtn.addEventListener("click", function () {
        currentSection = null; editingId = null; renderBody(); page.scrollTop = 0;
      });
      body.appendChild(backBtn);

      var shead = el("div", "display:flex;gap:14px;align-items:center;margin:16px 0 4px;");
      var ic = el("div", "flex:none;");
      ic.innerHTML = sec.icon;
      shead.appendChild(ic);
      var st = el("div", "");
      st.appendChild(el("h2", "margin:0;font-size:24px;", sec.name));
      st.appendChild(el("div", "opacity:.75;font-size:13px;margin-top:2px;", sec.desc));
      shead.appendChild(st);
      body.appendChild(shead);

      /* add / edit form */
      var form = el("div", "margin:16px 0;padding:16px;border:1px solid rgba(0,255,136,.35);border-radius:14px;background:rgba(15,15,15,.95);");
      var formTitle = el("div", "font-weight:700;font-size:17px;margin-bottom:12px;", "＋ " + sec.name + " Login Add Karo");
      form.appendChild(formTitle);
      var nameInput = document.createElement("input");
      nameInput.type = "text";
      nameInput.placeholder = "Naam likho (jaise: Account 1)";
      nameInput.style.cssText = INPUT;
      var urlInput = document.createElement("input");
      urlInput.type = "url";
      urlInput.placeholder = "Website ka URL paste karo (Chrome se copy karke)";
      urlInput.style.cssText = INPUT;
      urlInput.value = sec.url;
      form.appendChild(nameInput);
      form.appendChild(urlInput);

      /* admin sharing controls */
      var visSelect = null, userChecks = null;
      if (meCache && meCache.isAdmin) {
        form.appendChild(el("div", "font-weight:700;font-size:14px;margin:6px 0 8px;",
          "👑 Ye entry kis ko dikhe? (Admin)"));
        visSelect = document.createElement("select");
        visSelect.style.cssText = INPUT;
        [["private", "Sirf mujhe (Admin ko)"],
         ["all", "Saare users ko dikhao"],
         ["selected", "Chune hue users ko dikhao"]].forEach(function (pair) {
          var o = document.createElement("option");
          o.value = pair[0]; o.textContent = pair[1];
          visSelect.appendChild(o);
        });
        form.appendChild(visSelect);
        userChecks = el("div", "display:none;margin-bottom:10px;padding:10px;border:1px solid #333;border-radius:10px;background:#0a0a0a;");
        (meCache.users || []).forEach(function (u) {
          if (String(u.id) === String(meCache.userId)) return;
          var lab = el("label", "display:flex;gap:10px;align-items:center;padding:8px 4px;font-size:15px;cursor:pointer;");
          var cb = document.createElement("input");
          cb.type = "checkbox"; cb.value = String(u.id);
          cb.style.cssText = "width:20px;height:20px;flex:none;";
          lab.appendChild(cb);
          lab.appendChild(el("span", "", (u.name || u.email || ("User " + u.id)) + " (" + (u.email || "") + ")"));
          userChecks.appendChild(lab);
        });
        form.appendChild(userChecks);
        visSelect.addEventListener("change", function () {
          userChecks.style.display = visSelect.value === "selected" ? "" : "none";
        });
      }

      var formMsg = el("div", "min-height:18px;font-size:13px;color:#ffcc00;margin-bottom:8px;");
      form.appendChild(formMsg);
      var btnRow = el("div", "display:flex;gap:10px;flex-wrap:wrap;");
      var saveBtn = el("button", "flex:1;min-width:160px;padding:13px;border:0;border-radius:10px;background:#00ff88;color:#000;font-weight:800;font-size:15px;cursor:pointer;", "Save Karo");
      saveBtn.type = "button";
      var cancelBtn = el("button", "display:none;" + BTN2, "Cancel");
      cancelBtn.type = "button";
      btnRow.appendChild(saveBtn);
      btnRow.appendChild(cancelBtn);
      form.appendChild(btnRow);
      body.appendChild(form);

      body.appendChild(el("h3", "margin:22px 0 10px;font-size:18px;", sec.name + " — Saved Logins"));
      var list = el("div", "");
      body.appendChild(list);

      function resetForm() {
        editingId = null;
        nameInput.value = "";
        urlInput.value = sec.url;
        formMsg.textContent = "";
        formTitle.textContent = "＋ " + sec.name + " Login Add Karo";
        saveBtn.textContent = "Save Karo";
        cancelBtn.style.display = "none";
        if (visSelect) { visSelect.value = "private"; userChecks.style.display = "none";
          userChecks.querySelectorAll("input").forEach(function (cb) { cb.checked = false; }); }
      }
      cancelBtn.addEventListener("click", resetForm);

      function renderList() {
        list.innerHTML = "";
        var mine = visibleEntries().filter(function (e) { return e.category === sec.id; });
        if (!mine.length) {
          list.appendChild(el("p", "opacity:.75;font-size:14px;",
            "Is section mein abhi koi login save nahi hai. Upar se pehla naam + URL add karo."));
          return;
        }
        mine.forEach(function (entry) {
          var card = el("div", "display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:10px;padding:14px;border:1px solid #2a2a2a;border-radius:12px;background:#101010;");
          var info = el("div", "flex:1;min-width:180px;");
          info.appendChild(el("div", "font-weight:700;font-size:16px;word-break:break-word;", entry.name));
          info.appendChild(el("div", "opacity:.7;font-size:12px;word-break:break-all;margin-top:2px;", entry.url));
          if (entry.hasSession) {
            info.appendChild(el("div", "color:#00ff88;font-size:12px;font-weight:700;margin-top:4px;", "● Login save hai"));
          }
          if (!entry.mine) {
            info.appendChild(el("div", "color:#ffcc00;font-size:12px;font-weight:700;margin-top:4px;",
              "👑 " + (entry.ownerName || entry.ownerEmail || "Admin") + " ki entry" +
              (meCache && meCache.isAdmin ? "" : " (shared)")));
          } else if (entry.visibility === "all") {
            info.appendChild(el("div", "color:#7dd3fc;font-size:12px;font-weight:700;margin-top:4px;", "👁 Saare users ko dikh rahi hai"));
          } else if (entry.visibility === "selected") {
            info.appendChild(el("div", "color:#7dd3fc;font-size:12px;font-weight:700;margin-top:4px;",
              "👁 " + (entry.sharedUserIds || []).length + " chune hue users ko dikh rahi hai"));
          }
          card.appendChild(info);

          var openBtn = el("button", BTN, "Open");
          openBtn.type = "button";
          openBtn.addEventListener("click", function () { openViewer(entry); });
          card.appendChild(openBtn);

          if (entry.mine || (meCache && meCache.isAdmin)) {
            var editBtn = el("button", BTN2, "Edit");
            editBtn.type = "button";
            editBtn.addEventListener("click", function () {
              editingId = entry.id;
              nameInput.value = entry.name;
              urlInput.value = entry.url;
              formTitle.textContent = "Edit Login";
              saveBtn.textContent = "Update Karo";
              cancelBtn.style.display = "";
              formMsg.textContent = "";
              if (visSelect) {
                visSelect.value = entry.visibility || "private";
                userChecks.style.display = visSelect.value === "selected" ? "" : "none";
                userChecks.querySelectorAll("input").forEach(function (cb) {
                  cb.checked = (entry.sharedUserIds || []).map(String).includes(cb.value);
                });
              }
              page.scrollTop = 0;
              nameInput.focus();
            });
            var logoutBtn = el("button", BTN2, "Logout");
            logoutBtn.type = "button";
            logoutBtn.addEventListener("click", function () {
              if (!window.confirm('"' + entry.name + '" ka saved login khatam kar dun? Entry rahegi, dobara login karna hoga.')) return;
              api("/api/login-saver/entries/" + entry.id + "/clear-session", { method: "POST" })
                .then(loadEntries)
                .catch(function (e) { window.alert(e.message); });
            });
            var delBtn = el("button", BTN_RED, "Delete");
            delBtn.type = "button";
            delBtn.addEventListener("click", function () {
              if (!window.confirm('"' + entry.name + '" delete kar dun? Uska saved login bhi khatam ho jayega.')) return;
              api("/api/login-saver/entries/" + entry.id, { method: "DELETE" })
                .then(function () { if (editingId === entry.id) resetForm(); loadEntries(); })
                .catch(function (e) { window.alert(e.message); });
            });
            card.appendChild(editBtn);
            card.appendChild(logoutBtn);
            card.appendChild(delBtn);
          }
          list.appendChild(card);
        });
      }
      renderList();

      saveBtn.addEventListener("click", function () {
        var name = nameInput.value.trim();
        var url = normUrl(urlInput.value);
        if (!name) { formMsg.textContent = "Pehle naam likho."; nameInput.focus(); return; }
        if (!url) { formMsg.textContent = "Sahi URL paste karo (jaise: example.com ya https://example.com)."; urlInput.focus(); return; }
        var payload = { name: name, url: url, category: sec.id };
        if (visSelect) {
          payload.visibility = visSelect.value;
          payload.sharedUserIds = [];
          userChecks.querySelectorAll("input:checked").forEach(function (cb) {
            payload.sharedUserIds.push(Number(cb.value));
          });
          if (payload.visibility === "selected" && !payload.sharedUserIds.length) {
            formMsg.textContent = "Pehle wo users chuno jin ko ye entry dikhani hai.";
            return;
          }
        }
        saveBtn.disabled = true;
        var req = editingId
          ? api("/api/login-saver/entries/" + editingId, { method: "PUT", body: JSON.stringify(payload) })
          : api("/api/login-saver/entries", { method: "POST", body: JSON.stringify(payload) });
        req.then(function () { resetForm(); return loadEntries(); })
          .catch(function (e) { formMsg.textContent = e.message; })
          .then(function () { saveBtn.disabled = false; });
      });
      [nameInput, urlInput].forEach(function (inp) {
        inp.addEventListener("keydown", function (e) { if (e.key === "Enter") saveBtn.click(); });
      });
    }

    function loadEntries() {
      return api("/api/login-saver/entries")
        .then(function (data) {
          entriesCache = data.entries || [];
          renderBody();
        })
        .catch(function (e) {
          body.innerHTML = "";
          body.appendChild(el("p", "color:#ffcc00;font-size:14px;",
            "Saved logins load nahi hue: " + e.message + " — page refresh karke dobara try karo."));
        });
    }

    /* one-time import of old on-device entries into online storage */
    function importLocalOnce() {
      try {
        if (localStorage.getItem(LS_IMPORTED)) return Promise.resolve();
        var raw = localStorage.getItem(LS_KEY);
        var arr = raw ? JSON.parse(raw) : [];
        if (!Array.isArray(arr) || !arr.length) {
          localStorage.setItem(LS_IMPORTED, "1");
          return Promise.resolve();
        }
        return api("/api/login-saver/import", {
          method: "POST",
          body: JSON.stringify({ entries: arr.map(function (x) { return { name: x.name, url: x.url }; }) }),
        }).then(function () { localStorage.setItem(LS_IMPORTED, "1"); })
          .catch(function () { /* retry next visit */ });
      } catch (e) { return Promise.resolve(); }
    }

    /* ---------- in-panel viewer ---------- */
    function openViewer(entry) {
      api("/api/login-saver/session", { method: "POST" })
        .then(function () { showViewer(entry); })
        .catch(function (e) { window.alert("Session start nahi hua: " + e.message); });
    }

    function showViewer(entry) {
      var old = document.getElementById("a4-login-saver-viewer");
      if (old) old.remove();
      /* Mobile: website full screen top-to-bottom, header minimized to a
         back arrow + one small options button. Desktop: unchanged. */
      var mq = window.matchMedia("(max-width:820px)");
      var isMobile = mq.matches;
      var viewer = el("div", "position:fixed;inset:0;z-index:9500;display:flex;flex-direction:column;background:#050505;color:#f5f5f5;font-family:inherit;" +
        (isMobile ? "height:100dvh;" : ""));
      viewer.id = "a4-login-saver-viewer";
      viewer.setAttribute("data-mobile", isMobile ? "1" : "0");

      var backBtn = el("button", BTN2, "← Saved Logins");
      backBtn.type = "button";
      backBtn.id = "a4-viewer-back";
      var title = el("div", "flex:1;min-width:110px;font-weight:800;font-size:16px;word-break:break-word;", entry.name);
      var reloadBtn = el("button", BTN2, "↻ Reload");
      reloadBtn.type = "button";
      var chromeBtn = el("button", BTN2, "Chrome mein kholo");
      chromeBtn.type = "button";
      var logoutBtn = null, delBtn = null;
      if (entry.mine || (meCache && meCache.isAdmin)) {
        logoutBtn = el("button", BTN2, "Logout");
        logoutBtn.type = "button";
        delBtn = el("button", BTN_RED, "Delete");
        delBtn.type = "button";
        logoutBtn.addEventListener("click", function () {
          if (!window.confirm('"' + entry.name + '" ka saved login khatam kar dun?')) return;
          api("/api/login-saver/entries/" + entry.id + "/clear-session", { method: "POST" })
            .then(function () { frame.src = entry.openPath; loadEntries(); })
            .catch(function (e) { window.alert(e.message); });
        });
        delBtn.addEventListener("click", function () {
          if (!window.confirm('"' + entry.name + '" delete kar dun? Uska saved login bhi khatam ho jayega.')) return;
          api("/api/login-saver/entries/" + entry.id, { method: "DELETE" })
            .then(function () { viewer.remove(); loadEntries(); })
            .catch(function (e) { window.alert(e.message); });
        });
      }
      var hint = el("div", "padding:8px 12px;font-size:12px;opacity:.85;background:#0b0b0b;border-bottom:1px solid #1c1c1c;",
        "Ye website panel ke andar khuli hai. Login kar do — is entry mein permanent save rahega. Agar page blank aaye ya login na ho to “Chrome mein kholo” dabao.");

      var frame = document.createElement("iframe");
      frame.src = entry.openPath;
      frame.title = entry.name;
      frame.style.cssText = "flex:1;width:100%;border:0;background:#fff;";
      frame.setAttribute("sandbox",
        "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals allow-pointer-lock allow-presentation");
      frame.setAttribute("allow", "camera; microphone; clipboard-read; clipboard-write; fullscreen; autoplay; encrypted-media; picture-in-picture");
      frame.setAttribute("referrerpolicy", "same-origin");

      if (!isMobile) {
        var bar = el("div", "display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:10px 12px;border-bottom:1px solid #2a2a2a;background:#0b0b0b;");
        bar.appendChild(backBtn);
        bar.appendChild(title);
        bar.appendChild(reloadBtn);
        bar.appendChild(chromeBtn);
        if (logoutBtn) { bar.appendChild(logoutBtn); bar.appendChild(delBtn); }
        viewer.appendChild(bar);
        viewer.appendChild(hint);
        viewer.appendChild(frame);
      } else {
        frame.style.cssText = "position:absolute;inset:0;width:100%;height:100%;border:0;background:#fff;";
        viewer.appendChild(frame);

        var FLOAT = "width:42px;height:42px;flex:none;border-radius:50%;border:1px solid rgba(255,255,255,.35);" +
          "background:rgba(0,0,0,.55);color:#fff;font-size:20px;font-weight:800;cursor:pointer;" +
          "display:flex;align-items:center;justify-content:center;padding:0;line-height:1;";
        backBtn.textContent = "←";
        backBtn.style.cssText = FLOAT;
        backBtn.title = "Saved Logins";
        backBtn.setAttribute("aria-label", "Back to Saved Logins");
        var toggleBtn = el("button", FLOAT, "⋮");
        toggleBtn.type = "button";
        toggleBtn.id = "a4-viewer-toggle";
        toggleBtn.title = "Options";
        toggleBtn.setAttribute("aria-label", "Options");
        toggleBtn.setAttribute("aria-expanded", "false");

        var controls = el("div",
          "position:absolute;top:calc(env(safe-area-inset-top,0px) + 8px);left:8px;z-index:3;display:flex;gap:8px;");
        controls.appendChild(backBtn);
        controls.appendChild(toggleBtn);
        viewer.appendChild(controls);

        var options = el("div",
          "position:absolute;top:calc(env(safe-area-inset-top,0px) + 58px);left:8px;right:8px;max-width:340px;z-index:3;" +
          "display:none;flex-direction:column;gap:8px;padding:14px;border:1px solid #2a2a2a;border-radius:14px;" +
          "background:rgba(11,11,11,.97);box-shadow:0 12px 32px rgba(0,0,0,.55);");
        options.id = "a4-viewer-options";
        title.style.cssText = "font-weight:800;font-size:16px;word-break:break-word;";
        hint.style.cssText = "font-size:12px;opacity:.85;line-height:1.5;";
        [reloadBtn, chromeBtn, logoutBtn, delBtn].forEach(function (b) {
          if (b) b.style.cssText += "width:100%;text-align:center;";
        });
        options.appendChild(title);
        options.appendChild(hint);
        options.appendChild(reloadBtn);
        options.appendChild(chromeBtn);
        if (logoutBtn) { options.appendChild(logoutBtn); options.appendChild(delBtn); }
        viewer.appendChild(options);

        toggleBtn.addEventListener("click", function () {
          var open = options.style.display !== "flex";
          options.style.display = open ? "flex" : "none";
          toggleBtn.textContent = open ? "✕" : "⋮";
          toggleBtn.setAttribute("aria-expanded", open ? "true" : "false");
        });
      }
      document.body.appendChild(viewer);
      /* rotate/resize across the breakpoint: re-render in the right layout */
      var onMq = function () {
        if (document.getElementById("a4-login-saver-viewer") === viewer) showViewer(entry);
      };
      if (mq.addEventListener) mq.addEventListener("change", onMq, { once: true });

      backBtn.addEventListener("click", function () {
        viewer.remove();
        loadEntries();
      });
      reloadBtn.addEventListener("click", function () {
        frame.src = entry.openPath;
      });
      chromeBtn.addEventListener("click", function () {
        window.open(entry.url, "_blank", "noopener");
      });
    }

    api("/api/login-saver/me")
      .then(function (me) { meCache = me; })
      .catch(function () { meCache = { isAdmin: false, users: [] }; })
      .then(importLocalOnce)
      .then(loadEntries);
  }

  function tick() {
    ["a4-mobile-nav", "a4-mobile-menu", "a4-mobile-nav-style"].forEach(function (id) {
      var stale = document.getElementById(id);
      if (stale) stale.remove();
    });
    injectNav(); fixDashboardViewAll(); renderPage();
  }
  function start() {
    tick();
    new MutationObserver(function () { tick(); })
      .observe(document.body, { childList: true, subtree: true });
    setInterval(tick, 1500);
  }
  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start);
})();
