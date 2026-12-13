/* A4 Chand Multiple Login Saver (standalone section, no React bundle changes).
   Same add-on pattern as boot-safety.js / notifications-bell.js:
   - Injects an "A4 Chand Multiple Login Saver" item into the sidebar nav
     (cloned from the "New Slots" link so it matches the panel style).
   - Route /login-saver renders the section as a full-screen overlay page.
   - Entries (name + URL only, never passwords/OTPs) persist in localStorage
     on this device/browser. Open launches the site in a new tab; the browser
     itself keeps that website's login session.
   Note: a browser keeps only ONE login per website, so separate accounts of
   the same site cannot be isolated here — that needs a separate app. */
(function () {
  if (window.__a4LoginSaverInstalled) return;
  window.__a4LoginSaverInstalled = true;

  var LS_KEY = "a4chand_login_saver_entries_v1";
  var ROUTE = "/login-saver";
  var TITLE = "A4 Chand Multiple Login Saver";

  function token() {
    try { return localStorage.getItem("a4s_token") || localStorage.getItem("token") || ""; }
    catch (e) { return ""; }
  }
  function load() {
    try {
      var raw = localStorage.getItem(LS_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr.filter(function (x) { return x && x.name && x.url; }) : [];
    } catch (e) { return []; }
  }
  function save(entries) {
    try { localStorage.setItem(LS_KEY, JSON.stringify(entries)); } catch (e) {}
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
    // Replace the label text node(s), keep the icon.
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

    var back = el("a", "color:#00ff88;text-decoration:none;font-size:14px;font-weight:700;", "\u2190 Back to Dashboard");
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
      "Apni websites yahan save karo. Naam + URL add karo, Open dabao, ek dafa login kar do — browser login yaad rakhega."));
    wrap.appendChild(head);

    var note = el("div", "margin:16px 0;padding:12px 14px;border:1px solid rgba(255,215,0,.45);border-radius:12px;background:rgba(30,25,0,.55);font-size:13px;line-height:1.5;",
      "Note: Browser ek website ka ek hi login yaad rakhta hai. Ek hi website ke alag-alag accounts ke login alag save karne ke liye alag app chahiye hogi.");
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
    var formTitle = el("div", "font-weight:700;font-size:17px;margin-bottom:12px;", "\uFF0B Add Login");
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
    var cancelBtn = el("button", "display:none;padding:13px 20px;border:1px solid #444;border-radius:10px;background:transparent;color:#fff;font-weight:700;cursor:pointer;", "Cancel");
    cancelBtn.type = "button";
    btnRow.appendChild(saveBtn);
    btnRow.appendChild(cancelBtn);
    form.appendChild(btnRow);
    wrap.appendChild(form);

    var listTitle = el("h2", "margin:22px 0 10px;font-size:18px;", "Saved Logins");
    wrap.appendChild(listTitle);
    var list = el("div", "");
    wrap.appendChild(list);

    function resetForm() {
      editingId = null;
      nameInput.value = "";
      urlInput.value = "";
      formMsg.textContent = "";
      formTitle.textContent = "\uFF0B Add Login";
      saveBtn.textContent = "Save Karo";
      cancelBtn.style.display = "none";
    }
    cancelBtn.addEventListener("click", resetForm);

    function renderList() {
      list.innerHTML = "";
      var entries = load();
      if (!entries.length) {
        list.appendChild(el("p", "opacity:.75;font-size:14px;",
          "Abhi koi login save nahi hai. Upar \uFF0B Add Login se pehla naam + URL add karo."));
        return;
      }
      entries.forEach(function (entry) {
        var card = el("div", "display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:10px;padding:14px;border:1px solid #2a2a2a;border-radius:12px;background:#101010;");
        var info = el("div", "flex:1;min-width:180px;");
        info.appendChild(el("div", "font-weight:700;font-size:16px;word-break:break-word;", entry.name));
        info.appendChild(el("div", "opacity:.7;font-size:12px;word-break:break-all;margin-top:2px;", entry.url));
        card.appendChild(info);
        var openBtn = el("button", "padding:11px 22px;border:0;border-radius:10px;background:#00ff88;color:#000;font-weight:800;cursor:pointer;", "Open");
        openBtn.type = "button";
        openBtn.addEventListener("click", function () {
          window.open(entry.url, "_blank", "noopener");
        });
        var editBtn = el("button", "padding:11px 16px;border:1px solid #444;border-radius:10px;background:transparent;color:#fff;font-weight:700;cursor:pointer;", "Edit");
        editBtn.type = "button";
        editBtn.addEventListener("click", function () {
          editingId = entry.id;
          nameInput.value = entry.name;
          urlInput.value = entry.url;
          formTitle.textContent = "Edit Login";
          saveBtn.textContent = "Update Karo";
          cancelBtn.style.display = "";
          formMsg.textContent = "";
          window.scrollTo(0, 0);
          page.scrollTop = 0;
          nameInput.focus();
        });
        var delBtn = el("button", "padding:11px 16px;border:1px solid rgba(255,80,80,.6);border-radius:10px;background:transparent;color:#ff8080;font-weight:700;cursor:pointer;", "Delete");
        delBtn.type = "button";
        delBtn.addEventListener("click", function () {
          if (!window.confirm('"' + entry.name + '" delete kar dun?')) return;
          save(load().filter(function (x) { return x.id !== entry.id; }));
          if (editingId === entry.id) resetForm();
          renderList();
        });
        card.appendChild(openBtn);
        card.appendChild(editBtn);
        card.appendChild(delBtn);
        list.appendChild(card);
      });
    }

    saveBtn.addEventListener("click", function () {
      var name = nameInput.value.trim();
      var url = normUrl(urlInput.value);
      if (!name) { formMsg.textContent = "Pehle naam likho."; nameInput.focus(); return; }
      if (!url) { formMsg.textContent = "Sahi URL paste karo (jaise: example.com ya https://example.com)."; urlInput.focus(); return; }
      var entries = load();
      if (editingId) {
        entries = entries.map(function (x) {
          return x.id === editingId ? { id: x.id, name: name, url: url } : x;
        });
      } else {
        entries.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8), name: name, url: url });
      }
      save(entries);
      resetForm();
      renderList();
    });
    [nameInput, urlInput].forEach(function (inp) {
      inp.addEventListener("keydown", function (e) {
        if (e.key === "Enter") saveBtn.click();
      });
    });

    renderList();
    document.body.appendChild(page);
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
