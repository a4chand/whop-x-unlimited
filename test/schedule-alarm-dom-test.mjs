// Schedule alarm/prefill/execute DOM harness — fake DOM, no real panel/DB/orders.
// Run: node test/schedule-alarm-dom-test.mjs
import fs from "node:fs";
import vm from "node:vm";

const src = fs.readFileSync(new URL("../schedule-reminder.js", import.meta.url), "utf8");
let pass = 0, fail = 0;
const check = (n, c) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n); };
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

class El {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase(); this.children = []; this.style = {};
    this._text = ""; this.parentNode = null; this.dataset = {}; this.id = "";
  }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(""); }
  set innerHTML(v) { if (!v) { this.children = []; this._text = ""; } }
  get innerHTML() { return ""; }
  appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
  insertBefore(c) { return this.appendChild(c); }
  remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((x) => x !== this); this.parentNode = null; }
  setAttribute(k, v) { this[k] = v; }
  removeAttribute() {}
  getAttribute() { return null; }
  querySelectorAll() { return []; }
  querySelector() { return null; }
  closest() { return null; }
  click() { if (this.onclick) this.onclick({ preventDefault() {}, stopPropagation() {} }); }
  dispatchEvent() { return true; }
}
class FakeInput extends El {
  constructor(tag, placeholder) {
    super(tag); this.placeholder = placeholder; this.type = tag === "TEXTAREA" ? "textarea" : "text";
    this._value = ""; this.checked = false; this.name = ""; this.parentElement = { querySelector: () => null };
  }
  get value() { return this._value; }
  set value(v) { this._value = String(v); }
}
class HTMLInputElement extends FakeInput {}
class HTMLTextAreaElement extends FakeInput {}
class HTMLSelectElement extends FakeInput {}
// setNative native-setter path ke liye value descriptor prototypes par rakho.
for (const C of [HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement]) {
  Object.defineProperty(C.prototype, "value", {
    get() { return this._value; }, set(v) { this._value = String(v); }, configurable: true,
  });
}

function makeWorld({ pathname = "/dashboard", fields = [], dueItems = [], orderStatus = 200 } = {}) {
  const store = new Map([["a4s_token", "tok"]]);
  const storage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  const body = new El("body"); body.innerText = "";
  const documentEl = new El("html");
  const listeners = {};
  const findById = (node, id) => {
    if (node.id === id) return node;
    for (const c of node.children) { const r = findById(c, id); if (r) return r; }
    return null;
  };
  const document = {
    title: "A4CHAND Panel", body, documentElement: documentEl, hidden: false,
    createElement: (t) => new El(t),
    getElementById: (id) => findById(body, id),
    addEventListener: (ev, cb) => { (listeners[ev] ||= []).push(cb); },
    querySelectorAll: (sel) => {
      if (sel.includes("main input") && sel.includes("textarea")) return fields;
      if (sel === "main textarea") return fields.filter((f) => f.tagName === "TEXTAREA");
      if (sel === "main input") return fields.filter((f) => f.tagName === "INPUT");
      return [];
    },
    querySelector: () => null,
  };
  const intervals = new Map(); let timerId = 0;
  const calls = { deletes: [], vibrate: [], notifications: [], oscillators: [], gainDisconnects: 0 };
  class FakeAudioContext {
    constructor() { this.state = "suspended"; this.currentTime = 0; this.destination = {}; calls.ctx = this; }
    createGain() {
      return { gain: { value: 1, setValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect() {}, disconnect() { calls.gainDisconnects++; } };
    }
    createOscillator() {
      const o = { type: "", frequency: { value: 0 }, stopped: false, disconnected: false,
        connect() {}, disconnect() { o.disconnected = true; },
        start() {}, stop() { o.stopped = true; } };
      calls.oscillators.push(o); return o;
    }
    resume() { return Promise.resolve().then(() => { this.state = "running"; }); }
    suspend() { this.state = "suspended"; return Promise.resolve(); }
  }
  class FakeNotification {
    constructor(title, opts) { this.title = title; this.opts = opts; this.closed = false; calls.notifications.push(this); }
    close() { this.closed = true; }
  }
  FakeNotification.permission = "granted";
  const location = { pathname, origin: "http://panel.test" };
  const fetchStub = async (url, init = {}) => {
    const u = String(url); const method = (init.method || "GET").toUpperCase();
    const jsonRes = (status, data) => ({ ok: status < 300, status,
      json: async () => data, clone() { return this; } });
    if (u.startsWith("/api/schedule-reminder?mine=1")) return jsonRes(200, { items: dueItems });
    if (u.startsWith("/api/schedule-reminder/due-count")) return jsonRes(200, { due: dueItems.length });
    if (method === "DELETE" && u.startsWith("/api/schedule-reminder/")) { calls.deletes.push(u); return jsonRes(200, { ok: true }); }
    if (method === "POST" && u === "/api/orders") return jsonRes(orderStatus, orderStatus < 300 ? { success: true } : { success: false });
    return jsonRes(200, { items: [] });
  };
  const sandbox = {
    console, URL, JSON, Math, Date, Promise, Event: class { constructor(t) { this.type = t; } },
    PopStateEvent: class { constructor(t) { this.type = t; } },
    NodeFilter: { SHOW_TEXT: 4 }, Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
    CSS: { escape: (s) => s }, HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement,
    document, location, localStorage: storage, sessionStorage: storage,
    navigator: { vibrate: (p) => calls.vibrate.push(p) },
    history: { pushState: (_s, _t, url) => { location.pathname = url; }, back() {} },
    MutationObserver: class { observe() {} },
    AudioContext: FakeAudioContext, Notification: FakeNotification,
    fetch: fetchStub,
    setInterval: (cb, ms) => { const id = ++timerId; intervals.set(id, { cb, ms }); return id; },
    clearInterval: (id) => intervals.delete(id),
    setTimeout: (cb, ms) => { const id = ++timerId; intervals.set(id, { cb, ms, once: true }); return id; },
    clearTimeout: (id) => intervals.delete(id),
    confirm: () => true,
  };
  sandbox.window = sandbox;
  sandbox.addEventListener = (ev, cb) => { (listeners[ev] ||= []).push(cb); };
  sandbox.dispatchEvent = () => true;
  sandbox.focus = () => {};
  return { sandbox, store, storage, body, document, location, intervals, calls, listeners,
    tickTimers(ms) { [...intervals.values()].filter((t) => t.ms === ms).forEach((t) => t.cb()); },
    findButton(text) {
      const walk = (n) => {
        if (n.tagName === "BUTTON" && n.textContent.includes(text)) return n;
        for (const c of n.children) { const r = walk(c); if (r) return r; }
        return null;
      };
      return walk(body);
    } };
}

// --- Alarm trigger + Stop par panel normal ---
{
  const due = [{ id: 7, status: "pending", title: "EXECUTE PROTOCOL",
    link: "https://instagram.com/reel/abc", scheduledAt: new Date(Date.now() - 1000).toISOString(), config: {} }];
  const w = makeWorld({ dueItems: due });
  vm.runInNewContext(src, w.sandbox);
  await flush();
  check("due time par alarm modal aaya", !!w.document.getElementById("a4-schedule-alarm"));
  check("notification aayi", w.calls.notifications.length === 1);
  check("vibration chali", w.calls.vibrate.length >= 1);
  check("suspended audio par beep queue nahi bani", w.calls.oscillators.length === 0);
  w.tickTimers(2500); // audio resume ke baad cycle
  check("running audio par beep bani", w.calls.oscillators.length > 0);
  w.tickTimers(1000);
  const off = w.findButton("Alarm Band Karo");
  check("Alarm Band button hai", !!off);
  off.click(); await flush();
  check("Stop par modal gaya", !w.document.getElementById("a4-schedule-alarm"));
  check("Stop par banner nahi (panel normal)", !w.document.getElementById("a4-schedule-due-banner"));
  check("Stop par title normal", w.document.title === "A4CHAND Panel");
  check("Stop par vibration band", w.calls.vibrate[w.calls.vibrate.length - 1] === 0);
  check("Stop par notification band", w.calls.notifications[0].closed === true);
  check("Stop par oscillators band/disconnect", w.calls.oscillators.every((o) => o.stopped && o.disconnected));
  check("Stop par audio suspend", w.calls.ctx.state === "suspended");
  const oscCount = w.calls.oscillators.length;
  w.tickTimers(5000); await flush();
  check("Stop ke baad alarm dobara nahi baja", !w.document.getElementById("a4-schedule-alarm") && w.calls.oscillators.length === oscCount);
  check("schedule data delete nahi hua (sirf alarm band)", w.calls.deletes.length === 0);
}

// --- Prefill exact + reload par wahi data ---
const LINK = "https://instagram.com/reel/xyz";
const SCRIPT = "SLOT 0\nViews: 854\nLikes: 18";
function prefillWorld(store) {
  const link = new HTMLInputElement("INPUT", "https://...");
  link._valueTracker = { value: "purana", setValue(v) { this.value = v; } };
  const script = new HTMLTextAreaElement("TEXTAREA", "LIVE SEQUENCE PREVIEW (78K / 15 Slots)");
  const w = makeWorld({ pathname: "/orders/multi-panel", fields: [link, script] });
  if (store) for (const [k, v] of store) w.store.set(k, v);
  return { w, link, script };
}
{
  const { w, link, script } = prefillWorld();
  w.store.set("a4_schedule_prefill_v1", JSON.stringify({ scheduleId: 9, link: LINK, savedAt: Date.now(), appliedAt: 0,
    config: { route: "/orders/multi-panel", link: LINK, script: SCRIPT, fields: [
      { tag: "INPUT", type: "text", key: "videoUrl", placeholder: "https://...", value: LINK, index: 0 },
      { tag: "TEXTAREA", type: "textarea", key: "script", placeholder: "LIVE SEQUENCE PREVIEW (78K / 15 Slots)", value: SCRIPT, index: 1 },
    ] } }));
  vm.runInNewContext(src, w.sandbox);
  for (let i = 0; i < 8; i++) w.tickTimers(400);
  await flush();
  check("Execute/Open par link exact prefill", link.value === LINK);
  check("Execute/Open par script exact prefill", script.value === SCRIPT);
  const rec = JSON.parse(w.store.get("a4_schedule_prefill_v1"));
  check("prefill record save raha (reload ke liye)", !!rec.appliedAt && rec.link === LINK);
  check("React value tracker reset hua (link gayab nahi hoga)", link._valueTracker.value === "");
  const draftSaved = JSON.parse(w.store.get("a4chand:multi-panel-draft:v1:instagram") || "{}");
  check("multi-panel draft mein bhi link+script save", draftSaved.videoUrl === LINK && draftSaved.sequencePaste === SCRIPT);
  // Reload: naya page, khaali form, wahi storage.
  const again = prefillWorld(w.store);
  vm.runInNewContext(src, again.w.sandbox);
  for (let i = 0; i < 8; i++) again.w.tickTimers(400);
  await flush();
  check("reload ke baad link wapas prefill", again.link.value === LINK);
  check("reload ke baad script wapas prefill", again.script.value === SCRIPT);
}

// --- Execute success par delete, fail par retain ---
async function executeWorld(orderStatus) {
  const w = makeWorld({ pathname: "/orders/multi-panel", orderStatus });
  w.store.set("a4_schedule_pending_exec_v1", JSON.stringify({ id: 9, link: LINK, at: Date.now() }));
  w.store.set("a4_schedule_prefill_v1", JSON.stringify({ scheduleId: 9, link: LINK, appliedAt: Date.now(), config: {} }));
  vm.runInNewContext(src, w.sandbox);
  await flush();
  await w.sandbox.fetch("/api/orders", { method: "POST", body: JSON.stringify({ videoUrl: LINK }) });
  await flush();
  return w;
}
{
  const okW = await executeWorld(200);
  check("execute success par schedule delete", okW.calls.deletes.length === 1 && okW.calls.deletes[0].endsWith("/9"));
  check("execute success par pending/prefill saaf", !okW.store.has("a4_schedule_pending_exec_v1") && !okW.store.has("a4_schedule_prefill_v1"));
  const failW = await executeWorld(500);
  check("execute fail par schedule delete nahi", failW.calls.deletes.length === 0);
  check("execute fail par data save raha", failW.store.has("a4_schedule_pending_exec_v1") && failW.store.has("a4_schedule_prefill_v1"));
}

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
