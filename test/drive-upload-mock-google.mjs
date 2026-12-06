// Mock Google (OAuth token + Drive API + resumable upload) with controllable failure modes.
// Modes: normal | stall-put | reset-put | stall-direct (stall unless X-A4CHAND-Relay) | reset-direct | slow
import http from "node:http";
const PORT = Number(process.env.MOCK_PORT || 19101);
let mode = "normal";
let sessions = new Map();
let files = new Map();
let folders = new Map();
const log = [];
function logReq(kind, detail) { log.push({ t: Date.now(), kind, detail }); }
function send(res, status, obj, headers = {}) {
  const body = typeof obj === "string" ? obj : JSON.stringify(obj);
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(body);
}
const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const body = Buffer.concat(chunks);
    if (u.pathname === "/__control" && req.method === "POST") {
      try { mode = JSON.parse(body.toString()).mode || mode; } catch {}
      return send(res, 200, { mode });
    }
    if (u.pathname === "/__log") return send(res, 200, { mode, log: log.slice(-200) });
    if (u.pathname === "/__reset") { sessions.clear(); files.clear(); folders.clear(); log.length = 0; return send(res, 200, { ok: true }); }
    const run = () => {
      if (u.pathname === "/token" && req.method === "POST") {
        logReq("token", "refresh");
        return send(res, 200, { access_token: "mock-access", expires_in: 3600, token_type: "Bearer" });
      }
      if (u.pathname === "/drive/v3/about") {
        logReq("quota", u.search);
        return send(res, 200, { storageQuota: { limit: "5368709120", usage: "1048576", usageInDrive: "1048576" }, user: { emailAddress: "test@example.com", displayName: "Test" } });
      }
      if (u.pathname === "/drive/v3/files" && req.method === "GET" && u.searchParams.has("q")) {
        const q = u.searchParams.get("q") || "";
        const m = /name='([^']+)'/.exec(q);
        const name = m ? m[1] : "";
        logReq("files-list", name);
        const id = folders.get(name);
        return send(res, 200, { files: id ? [{ id, name }] : [] });
      }
      if (u.pathname === "/drive/v3/files" && req.method === "POST") {
        let meta = {};
        try { meta = JSON.parse(body.toString()); } catch {}
        const id = "folder-" + Math.random().toString(36).slice(2, 8);
        folders.set(meta.name, id);
        logReq("files-create-folder", meta.name);
        return send(res, 200, { id });
      }
      if (u.pathname.startsWith("/drive/v3/files/") && req.method === "GET") {
        const id = decodeURIComponent(u.pathname.split("/").pop());
        const f = files.get(id);
        logReq("files-get", id);
        if (!f) return send(res, 404, { error: { message: "not found" } });
        if (u.searchParams.get("alt") === "media") {
          // Download: deterministic bytes for this file id (the panel's
          // by-output stream test asserts the bytes round-trip).
          logReq("files-download", id);
          const body = Buffer.from("mock-drive-bytes:" + id);
          res.writeHead(200, { "Content-Type": f.mimeType || "application/octet-stream", "Content-Length": body.length });
          return res.end(body);
        }
        return send(res, 200, { id, name: f.name, size: String(f.size), mimeType: f.mimeType, parents: ["folder-x"] });
      }
      if (u.pathname.startsWith("/drive/v3/files/") && req.method === "DELETE") {
        const id = decodeURIComponent(u.pathname.split("/").pop());
        logReq("files-delete", id);
        files.delete(id);
        return send(res, 204, "");
      }
      if (u.pathname === "/upload/drive/v3/files" && u.searchParams.get("uploadType") === "resumable" && req.method === "POST") {
        const id = "sess-" + Math.random().toString(36).slice(2, 10);
        let meta = {};
        try { meta = JSON.parse(body.toString()); } catch {}
        sessions.set(id, { name: meta.name, size: Number(req.headers["x-upload-content-length"] || 0), have: 0, mimeType: req.headers["x-upload-content-type"] || "" });
        logReq("session-init", `${meta.name} size=${sessions.get(id).size}`);
        return send(res, 200, {}, { Location: `http://127.0.0.1:${PORT}/upload/drive/v3/files?uploadType=resumable&upload_id=${id}` });
      }
      if (u.pathname === "/upload/drive/v3/files" && u.searchParams.get("uploadType") === "multipart" && req.method === "POST") {
        const id = "file-" + Math.random().toString(36).slice(2, 8);
        const name = (body.toString("latin1").match(/"name"\s*:\s*"([^"]+)"/) || [])[1] || "file";
        // The file part's Content-Type is the last one in the multipart body
        // (the first is the JSON metadata part) — store the real mime, not
        // a hardcoded octet-stream, so by-output serves the right type.
        const ctMatches = [...body.toString("latin1").matchAll(/Content-Type:\s*([^\r\n;]+)/g)].map(m => m[1].trim());
        const fileMime = ctMatches[ctMatches.length - 1] || "application/octet-stream";
        files.set(id, { name, size: body.length, mimeType: fileMime });
        logReq("multipart-upload", `${name} bytes=${body.length}`);
        return send(res, 200, { id, name, size: String(body.length), webViewLink: "https://drive.google.com/file/d/" + id + "/view", webContentLink: "" });
      }
      if (u.pathname === "/upload/drive/v3/files" && req.method === "PUT") {
        const sid = u.searchParams.get("upload_id");
        const s = sessions.get(sid);
        const range = req.headers["content-range"] || "";
        if (!s) return send(res, 404, { error: { message: "session gone" } });
        if (range.startsWith("bytes */")) {
          if (mode === "stall-direct" || mode === "stall-put") { logReq("status-query-STALL", `have=${s.have}/${s.size} (never responds)`); return; }
          if (mode === "reset-direct" || mode === "reset-put") { logReq("status-query-RESET", `have=${s.have}/${s.size}`); req.socket.destroy(); return; }
          logReq("status-query", `have=${s.have}/${s.size}`);
          if (s.have >= s.size) { const fid = "file-" + Math.random().toString(36).slice(2, 8); files.set(fid, { name: s.name, size: s.size, mimeType: s.mimeType }); return send(res, 200, { id: fid, name: s.name }); }
          return send(res, 308, "", { Range: s.have > 0 ? `bytes=0-${s.have - 1}` : "" });
        }
        const m = /bytes (\d+)-(\d+)\/(\d+)/.exec(range);
        if (!m) return send(res, 400, { error: { message: "bad range" } });
        const start = Number(m[1]), end = Number(m[2]), total = Number(m[3]);
        const viaRelay = !!req.headers["x-a4chand-relay"];
        if (mode === "stall-put") { logReq("chunk-put-STALL", `bytes ${start}-${end}/${total} (never responds)`); return; }
        if (mode === "reset-put") { logReq("chunk-put-RESET", `bytes ${start}-${end}/${total}`); req.socket.destroy(); return; }
        if (mode === "stall-direct" && !viaRelay) { logReq("chunk-put-STALL-DIRECT", `bytes ${start}-${end}/${total} (never responds; relay would work)`); return; }
        if (mode === "reset-direct" && !viaRelay) { logReq("chunk-put-RESET-DIRECT", `bytes ${start}-${end}/${total}`); req.socket.destroy(); return; }
        if (viaRelay) logReq("chunk-put-VIA-RELAY", `bytes ${start}-${end}/${total}`);
        s.have = end + 1;
        logReq("chunk-put", `bytes ${start}-${end}/${total} have=${s.have}`);
        if (s.have >= total) { const fid = "file-" + Math.random().toString(36).slice(2, 8); files.set(fid, { name: s.name, size: s.size, mimeType: s.mimeType }); return send(res, 200, { id: fid, name: s.name, size: String(s.size) }); }
        return send(res, 308, "", { Range: `bytes=0-${s.have - 1}` });
      }
      return send(res, 404, { error: { message: "mock: no route " + req.method + " " + u.pathname } });
    };
    if (mode === "slow") setTimeout(run, 2000); else run();
  });
});
server.listen(PORT, "127.0.0.1", () => console.log(`mock google on ${PORT} mode=${mode}`));
