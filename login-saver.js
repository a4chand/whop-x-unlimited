/* A4 Chand Multiple Login Saver — in-panel section.
   Entries live ONLINE on the panel server (per signed-in user), and Open
   loads the website INSIDE this panel through a per-entry server-side
   session proxy: entry 1 (Gmail 1) and entry 2 (Gmail 2) of the SAME
   website keep separate logins permanently, until Delete / Logout.
   "Chrome mein kholo" is only a fallback for sites that refuse to work
   inside the panel (heavy bot protection / Google OAuth). */
(function () {
  if (window.__a4LoginSaverInstalled) return;
  window.__a4LoginSaverInstalled = true;

  var LS_KEY = "a4chand_login_saver_entries_v1";
  var LS_IMPORTED = "a4chand_login_saver_imported_v2";
  var ROUTE = "/login-saver";
  var TITLE = "A4 Chand Multiple Login Saver";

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

  /* ---------- sidebar nav injection ---------- */
  function injectNav() {
    if (!token()) return;
    if (document.querySelector('a[data-a4-login-saver-nav="1"]')) return;
    var anchor = document.querySelector('a[href="/slots-items"]') ||
                 document.querySelector('a[href="/history"]');
    if (!anchor || !anchor.parentNode) return;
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
  }

  /* ---------- section page ---------- */
  var editingId = null;
  var entriesCache = [];

  function renderPage() {
    if (location.pathname !== ROUTE) {
      var old = document.getElementById("a4-login-saver-page");
      if (old) old.remove();
      return;
    }
    if (document.getElementById("a4-login-saver-page")) return;
    document.title = TITLE;

    var page = el("div", "position:fixed;inset:0;z-index:9000;overflow-y:auto;background:#050505;color:#f5f5f5;font-family:inherit;padding:20px 16px 60px;");
    page.id = "a4-login-saver-page";
    var wrap = el("div", "max-width:760px;margin:0 auto;");
    page.appendChild(wrap);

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
      "Naam + URL add karo, Open dabao — website isi panel ke andar khulegi. Ek dafa login kar do, login isi entry mein online save rahega."));
    wrap.appendChild(head);

    var note = el("div", "margin:16px 0;padding:12px 14px;border:1px solid rgba(0,255,136,.4);border-radius:12px;background:rgba(0,30,15,.55);font-size:13px;line-height:1.6;",
      "Har entry ka login alag save hota hai: ek hi website do dafa add karke do alag Gmail se login karo — pehli entry mein pehla account, doosri mein doosra account khulega, permanent, jab tak tum khud Delete ya Logout na karo. Kuch websites security ki wajah se panel ke andar open nahi hoti, unke liye andar “Chrome mein kholo” wala button hai.");
    wrap.appendChild(note);

    if (!token()) {
      var warn = el("div", "margin:16px 0;padding:16px;border:1px solid #333;border-radius:12px;background:#111;text-align:center;");
      warn.appendChild(el("p", "margin:0 0 12px;", "Pehle panel mein login karo, phir ye section use karo."));
      var loginLink = el("a", "display:inline-block;padding:10px 22px;border-radius:10px;background:#00ff88;color:#000;font-weight:700;text-decoration:none;", "Login");
      loginLink.href = "/login";
      warn.appendChild(loginLink);
      wrap.appendChild(warn);
      document.body.appendChild(page);
      return;
    }

    /* add / edit form */
    var form = el("div", "margin:16px 0;padding:16px;border:1px solid rgba(0,255,136,.35);border-radius:14px;background:rgba(15,15,15,.95);");
    var formTitle = el("div", "font-weight:700;font-size:17px;margin-bottom:12px;", "＋ Add Login");
    form.appendChild(formTitle);
    var nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.placeholder = "Naam likho (jaise: Account 1)";
    nameInput.style.cssText = "width:100%;box-sizing:border-box;padding:12px;margin-bottom:10px;border-radius:10px;border:1px solid #333;background:#000;color:#fff;font-size:15px;";
    var urlInput = document.createElement("input");
    urlInput.type = "url";
    urlInput.placeholder = "Website ka URL paste karo (Chrome se copy karke)";
    urlInput.style.cssText = nameInput.style.cssText;
    form.appendChild(nameInput);
    form.appendChild(urlInput);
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
    wrap.appendChild(form);

    wrap.appendChild(el("h2", "margin:22px 0 10px;font-size:18px;", "Saved Logins"));
    var list = el("div", "");
    wrap.appendChild(list);
    list.appendChild(el("p", "opacity:.75;font-size:14px;", "Load ho raha hai…"));

    function resetForm() {
      editingId = null;
      nameInput.value = "";
      urlInput.value = "";
      formMsg.textContent = "";
      formTitle.textContent = "＋ Add Login";
      saveBtn.textContent = "Save Karo";
      cancelBtn.style.display = "none";
    }
    cancelBtn.addEventListener("click", resetForm);

    function renderList() {
      list.innerHTML = "";
      if (!entriesCache.length) {
        list.appendChild(el("p", "opacity:.75;font-size:14px;",
          "Abhi koi login save nahi hai. Upar ＋ Add Login se pehla naam + URL add karo."));
        return;
      }
      entriesCache.forEach(function (entry) {
        var card = el("div", "display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:10px;padding:14px;border:1px solid #2a2a2a;border-radius:12px;background:#101010;");
        var info = el("div", "flex:1;min-width:180px;");
        info.appendChild(el("div", "font-weight:700;font-size:16px;word-break:break-word;", entry.name));
        info.appendChild(el("div", "opacity:.7;font-size:12px;word-break:break-all;margin-top:2px;", entry.url));
        if (entry.hasSession) {
          info.appendChild(el("div", "color:#00ff88;font-size:12px;font-weight:700;margin-top:4px;", "● Login save hai"));
        }
        card.appendChild(info);

        var openBtn = el("button", BTN, "Open");
        openBtn.type = "button";
        openBtn.addEventListener("click", function () { openViewer(entry); });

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

        card.appendChild(openBtn);
        card.appendChild(editBtn);
        card.appendChild(logoutBtn);
        card.appendChild(delBtn);
        list.appendChild(card);
      });
    }

    function loadEntries() {
      return api("/api/login-saver/entries")
        .then(function (data) {
          entriesCache = data.entries || [];
          renderList();
        })
        .catch(function (e) {
          list.innerHTML = "";
          list.appendChild(el("p", "color:#ffcc00;font-size:14px;",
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

    saveBtn.addEventListener("click", function () {
      var name = nameInput.value.trim();
      var url = normUrl(urlInput.value);
      if (!name) { formMsg.textContent = "Pehle naam likho."; nameInput.focus(); return; }
      if (!url) { formMsg.textContent = "Sahi URL paste karo (jaise: example.com ya https://example.com)."; urlInput.focus(); return; }
      saveBtn.disabled = true;
      var req = editingId
        ? api("/api/login-saver/entries/" + editingId, { method: "PUT", body: JSON.stringify({ name: name, url: url }) })
        : api("/api/login-saver/entries", { method: "POST", body: JSON.stringify({ name: name, url: url }) });
      req.then(function () { resetForm(); return loadEntries(); })
        .catch(function (e) { formMsg.textContent = e.message; })
        .then(function () { saveBtn.disabled = false; });
    });
    [nameInput, urlInput].forEach(function (inp) {
      inp.addEventListener("keydown", function (e) { if (e.key === "Enter") saveBtn.click(); });
    });

    /* ---------- in-panel viewer ---------- */
    function openViewer(entry) {
      api("/api/login-saver/session", { method: "POST" })
        .then(function () { showViewer(entry); })
        .catch(function (e) { window.alert("Session start nahi hua: " + e.message); });
    }

    function showViewer(entry) {
      var old = document.getElementById("a4-login-saver-viewer");
      if (old) old.remove();
      var viewer = el("div", "position:fixed;inset:0;z-index:9500;display:flex;flex-direction:column;background:#050505;color:#f5f5f5;font-family:inherit;");
      viewer.id = "a4-login-saver-viewer";

      var bar = el("div", "display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:10px 12px;border-bottom:1px solid #2a2a2a;background:#0b0b0b;");
      var backBtn = el("button", BTN2, "← Saved Logins");
      backBtn.type = "button";
      var title = el("div", "flex:1;min-width:140px;font-weight:800;font-size:16px;word-break:break-word;", entry.name);
      var reloadBtn = el("button", BTN2, "↻ Reload");
      reloadBtn.type = "button";
      var chromeBtn = el("button", BTN2, "Chrome mein kholo");
      chromeBtn.type = "button";
      var logoutBtn = el("button", BTN2, "Logout");
      logoutBtn.type = "button";
      var delBtn = el("button", BTN_RED, "Delete");
      delBtn.type = "button";
      bar.appendChild(backBtn);
      bar.appendChild(title);
      bar.appendChild(reloadBtn);
      bar.appendChild(chromeBtn);
      bar.appendChild(logoutBtn);
      bar.appendChild(delBtn);
      viewer.appendChild(bar);

      var hint = el("div", "padding:8px 12px;font-size:12px;opacity:.85;background:#0b0b0b;border-bottom:1px solid #1c1c1c;",
        "Ye website panel ke andar khuli hai. Login kar do — is entry mein permanent save rahega. Agar page blank aaye ya login na ho to “Chrome mein kholo” dabao.");
      viewer.appendChild(hint);

      var frame = document.createElement("iframe");
      frame.src = entry.openPath;
      frame.title = entry.name;
      frame.style.cssText = "flex:1;width:100%;border:0;background:#fff;";
      frame.setAttribute("sandbox",
        "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals allow-pointer-lock allow-presentation");
      frame.setAttribute("allow", "camera; microphone; clipboard-read; clipboard-write; fullscreen; autoplay; encrypted-media; picture-in-picture");
      frame.setAttribute("referrerpolicy", "same-origin");
      viewer.appendChild(frame);
      document.body.appendChild(viewer);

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

    document.body.appendChild(page);
    importLocalOnce().then(loadEntries);
  }

  function tick() { injectNav(); renderPage(); }
  function start() {
    tick();
    new MutationObserver(function () { tick(); })
      .observe(document.body, { childList: true, subtree: true });
    setInterval(tick, 1500);
  }
  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start);
})();
