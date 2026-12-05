// A4CHAND Auto Editor — Google Drive backup client (plain Node, zero npm deps).
// Only Node built-ins + global fetch. Every function is pure w.r.t. env/DB:
// credentials and tokens are passed in, so this file is unit-testable with
// a mock Google server. The panel api-server bundle wires it to Neon + the
// Drive upload watcher; the editor child never touches Drive directly.
//
// Scope is drive.file (files the app itself created only) — the app can
// never see the user's other Drive files, and uploaded files stay PRIVATE
// in his account (no "Anyone with the link" needed).
import fs from "node:fs";

export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
export const DRIVE_FOLDER_MIME = "application/vnd.google-apps.folder";
// Base URLs are overridable via env ONLY so the lib can be tested against a
// local mock Google server. In production they are always the real Google
// endpoints (no env vars set on Railway).
function tokenUrl() { return process.env.GOOGLE_TOKEN_URL || "https://oauth2.googleapis.com/token"; }
function apiBase() { return (process.env.GOOGLE_DRIVE_API_BASE || "https://www.googleapis.com/drive/v3").replace(/\/$/, ""); }
function uploadBase() { return (process.env.GOOGLE_DRIVE_UPLOAD_BASE || "https://www.googleapis.com/upload/drive/v3").replace(/\/$/, ""); }
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";

export function buildAuthUrl({ clientId, redirectUri, state }) {
  const u = new URL(AUTH_URL);
  u.searchParams.set("client_id", clientId);
  u.searchParams.set("redirect_uri", redirectUri);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", DRIVE_SCOPE);
  u.searchParams.set("access_type", "offline");
  u.searchParams.set("prompt", "consent");
  u.searchParams.set("include_granted_scopes", "true");
  u.searchParams.set("state", state);
  return u.toString();
}

async function postForm(url, params) {
  const body = new URLSearchParams(params);
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
    signal: AbortSignal.timeout(30000),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON error body */ }
  if (!res.ok) {
    const msg = (json && (json.error_description || json.error)) || text.slice(0, 200) || `HTTP ${res.status}`;
    throw new Error(`Google token error (${res.status}): ${msg}`);
  }
  return json;
}

export async function exchangeCode({ clientId, clientSecret, redirectUri, code }) {
  const j = await postForm(tokenUrl(), {
    code, client_id: clientId, client_secret: clientSecret,
    redirect_uri: redirectUri, grant_type: "authorization_code",
  });
  return {
    accessToken: j.access_token,
    refreshToken: j.refresh_token || null,
    expiresIn: Number(j.expires_in) || 3600,
    scope: j.scope || "",
  };
}

export async function refreshAccessToken({ clientId, clientSecret, refreshToken }) {
  const j = await postForm(tokenUrl(), {
    refresh_token: refreshToken, client_id: clientId, client_secret: clientSecret,
    grant_type: "refresh_token",
  });
  return {
    accessToken: j.access_token,
    // Google may rotate the refresh token — keep the new one when given.
    refreshToken: j.refresh_token || null,
    expiresIn: Number(j.expires_in) || 3600,
    scope: j.scope || "",
  };
}

// GET https://www.googleapis.com/drive/v3/about?fields=storageQuota —
// Total / Used / Remaining for the connected Drive (limit null = unlimited).
export async function fetchDriveQuota(accessToken) {
  const res = await fetch(`${apiBase()}/about?fields=storageQuota`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`Drive quota failed (${res.status})`);
  const j = await res.json();
  const q = j.storageQuota || {};
  return { limit: q.limit || null, usage: q.usage || "0", usageInDrive: q.usageInDrive || null };
}

// GET https://www.googleapis.com/drive/v3/about?fields=user — the connected account.
export async function fetchDriveUser(accessToken) {
  const res = await fetch(`${apiBase()}/about?fields=user`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`Drive about failed (${res.status})`);
  const j = await res.json();
  return { email: j.user?.emailAddress || "", name: j.user?.displayName || "" };
}

async function driveJson(accessToken, path, options = {}) {
  const res = await fetch(`${apiBase()}${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json", ...(options.headers || {}) },
    signal: AbortSignal.timeout(60000),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* empty body */ }
  if (!res.ok) {
    const msg = (json && json.error && (json.error.message || json.error.status)) || text.slice(0, 200) || `HTTP ${res.status}`;
    const err = new Error(`Drive API error (${res.status}): ${msg}`);
    err.status = res.status;
    throw err;
  }
  return json;
}

function escName(name) {
  return String(name).replace(/'/g, "\\'");
}

// Find a folder by name under parentId (null = Drive root), create it if missing.
// With the drive.file scope, list only ever sees folders this app created.
export async function findOrCreateFolder(accessToken, name, parentId = null) {
  const q = `mimeType='${DRIVE_FOLDER_MIME}' and name='${escName(name)}' and trashed=false` +
    (parentId ? ` and '${escName(parentId)}' in parents` : "");
  const found = await driveJson(accessToken, `/files?q=${encodeURIComponent(q)}&fields=files(id,name)&spaces=drive&pageSize=10`);
  if (found.files && found.files.length) return found.files[0].id;
  const created = await driveJson(accessToken, `/files?fields=id`, {
    method: "POST",
    body: JSON.stringify({ name, mimeType: DRIVE_FOLDER_MIME, ...(parentId ? { parents: [parentId] } : {}) }),
  });
  return created.id;
}

// Find ONE file by exact name inside a parent folder (or Drive root).
// Returns the file id or null. Used for legacy caption .txt cleanup — the
// .txt file id was not recorded before, so it is found by exact name inside
// the campaign's own folder only (never a whole-folder delete).
export async function findFileByName(accessToken, name, parentId = null) {
  const q = `name='${escName(name)}' and trashed=false` +
    (parentId ? ` and '${escName(parentId)}' in parents` : "");
  const found = await driveJson(accessToken, `/files?q=${encodeURIComponent(q)}&fields=files(id,name)&spaces=drive&pageSize=10`);
  if (found.files && found.files.length) return found.files[0].id;
  return null;
}

export function sanitizeDriveName(name) {
  return String(name || "Campaign").replace(/[\\/:*?"<>|]/g, "-").replace(/\s+/g, " ").trim().slice(0, 100) || "Campaign";
}

export function campaignFolderName(campaignName, createdAt) {
  const d = createdAt instanceof Date ? createdAt : new Date(createdAt || Date.now());
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return `${sanitizeDriveName(campaignName)} — ${date}`;
}

// Create a resumable upload SESSION (init only — no bytes). The caller PUTs
// the file to the returned sessionUrl in chunks, DIRECTLY to Google, so the
// bytes never pass through Railway (no 502 on large uploads). The session URL
// is an opaque capability — no auth header needed on the PUTs.
export async function createResumableSession(accessToken, { name, mimeType, size, parents }) {
  const init = await fetch(`${uploadBase()}/files?uploadType=resumable`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      "X-Upload-Content-Type": mimeType,
      "X-Upload-Content-Length": String(size),
    },
    body: JSON.stringify({ name, mimeType, parents }),
    signal: AbortSignal.timeout(30000),
  });
  if (!init.ok) {
    const t = await init.text().catch(() => "");
    throw new Error(`Drive upload init failed (${init.status}): ${t.slice(0, 200)}`);
  }
  const sessionUrl = init.headers.get("location");
  if (!sessionUrl) throw new Error("Drive upload init returned no session URL");
  return { sessionUrl };
}

// Session URL allowlist (relay-chunk ke liye): sirf Google ke resumable
// upload endpoint (ya test mein configured mock base) par PUT ho — SSRF nahi.
export function isAllowedUploadSessionUrl(url) {
  try {
    const u = new URL(String(url || ""));
    const base = new URL(uploadBase());
    return u.origin === base.origin && u.pathname === base.pathname + "/files" && u.searchParams.get("uploadType") === "resumable" && !!u.searchParams.get("upload_id");
  } catch { return false; }
}

// Read one file's metadata (id / name / size / mimeType / parents). Used to
// verify a browser-direct upload really finished on the uploader's Drive
// before the panel records it. With the drive.file scope this only ever
// sees files the app itself created.
export async function getFileMeta(accessToken, fileId) {
  const res = await fetch(`${apiBase()}/files/${encodeURIComponent(fileId)}?fields=id,name,size,mimeType,parents`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) {
    const t = await res.text().catch(() => "");
    const err = new Error(`Drive file check failed (${res.status}): ${t.slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

// Best-effort delete of one Drive file (panel item deleted -> its Drive file
// goes too, so the Drive does not fill with orphans). Never throws.
export async function deleteDriveFile(accessToken, fileId) {
  try {
    const res = await fetch(`${apiBase()}/files/${encodeURIComponent(fileId)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(20000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

// Resumable upload of a local file. One PUT with the full content (videos are
// ~15–35MB, well within a single resumable chunk). Returns the file resource.
export async function uploadLocalFile(accessToken, { name, mimeType, parents, filePath }) {
  const size = fs.statSync(filePath).size;
  const init = await fetch(`${uploadBase()}/files?uploadType=resumable`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      "X-Upload-Content-Type": mimeType,
      "X-Upload-Content-Length": String(size),
    },
    body: JSON.stringify({ name, mimeType, parents }),
    signal: AbortSignal.timeout(30000),
  });
  if (!init.ok) {
    const t = await init.text().catch(() => "");
    throw new Error(`Drive upload init failed (${init.status}): ${t.slice(0, 200)}`);
  }
  const sessionUrl = init.headers.get("location");
  if (!sessionUrl) throw new Error("Drive upload init returned no session URL");
  const data = fs.readFileSync(filePath);
  const put = await fetch(sessionUrl, {
    method: "PUT",
    headers: { "Content-Type": mimeType, "Content-Length": String(size), "Content-Range": `bytes 0-${size - 1}/${size}` },
    body: data,
    signal: AbortSignal.timeout(10 * 60 * 1000),
  });
  const text = await put.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  if (!put.ok) throw new Error(`Drive upload failed (${put.status}): ${(json && json.error && json.error.message) || text.slice(0, 200)}`);
  return { id: json.id, name: json.name || name, webViewLink: json.webViewLink || "", webContentLink: json.webContentLink || "", size: Number(json.size) || size };
}

// Upload a SMALL file (<=5MB) in ONE multipart request — no resumable
// session, no chunking, no status queries. Single Google round trip.
// Used by the panel server for the /api/drive/upload-small fast path:
// the browser POSTs the small file to the panel (fast — Railway is
// reachable), the panel forwards it to Google in one call. Small files
// never touch the flaky browser->Google direct path, so a 0.1MB image
// cannot stall for minutes on a hung chunk PUT.
export async function uploadSmallFile(accessToken, { name, mimeType, parents, buffer }) {
  const data = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const boundary = "a4chand-drive-small-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const meta = JSON.stringify({ name, mimeType, parents });
  const head = Buffer.from(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
    "utf8"
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
  const body = Buffer.concat([head, data, tail]);
  const res = await fetch(`${uploadBase()}/files?uploadType=multipart&fields=id,name,webViewLink,webContentLink,size`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": `multipart/related; boundary=${boundary}` },
    body,
    signal: AbortSignal.timeout(60000),
  });
  const t = await res.text();
  let json = null;
  try { json = JSON.parse(t); } catch { /* non-JSON */ }
  if (!res.ok) throw new Error(`Drive small upload failed (${res.status}): ${(json && json.error && json.error.message) || t.slice(0, 200)}`);
  return { id: json.id, name: json.name || name, webViewLink: json.webViewLink || "", webContentLink: json.webContentLink || "", size: Number(json.size) || data.length };
}

// Upload a small text file (title/caption sheet) in one multipart request.
export async function uploadTextFile(accessToken, { name, parents, text }) {
  const boundary = "a4chand-drive-" + Date.now().toString(36);
  const meta = JSON.stringify({ name, mimeType: "text/plain", parents });
  const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n${text}\r\n--${boundary}--\r\n`;
  const res = await fetch(`${uploadBase()}/files?uploadType=multipart&fields=id,name,webViewLink,webContentLink,size`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": `multipart/related; boundary=${boundary}` },
    body,
    signal: AbortSignal.timeout(60000),
  });
  const t = await res.text();
  let json = null;
  try { json = JSON.parse(t); } catch { /* non-JSON */ }
  if (!res.ok) throw new Error(`Drive text upload failed (${res.status}): ${(json && json.error && json.error.message) || t.slice(0, 200)}`);
  return { id: json.id, name: json.name || name, webViewLink: json.webViewLink || "", webContentLink: json.webContentLink || "", size: Number(json.size) || Buffer.byteLength(text) };
}

// Stream a Drive file's bytes (alt=media). Returns the raw fetch Response so
// the caller can forward status/headers (Range → 206) and pipe the body.
export async function downloadFileResponse(accessToken, fileId, rangeHeader) {
  const headers = { Authorization: `Bearer ${accessToken}` };
  if (rangeHeader) headers.Range = rangeHeader;
  return fetch(`${apiBase()}/files/${encodeURIComponent(fileId)}?alt=media`, {
    headers,
    signal: AbortSignal.timeout(10 * 60 * 1000),
  });
}

export function driveWebLink(fileId) {
  return `https://drive.google.com/file/d/${fileId}/view`;
}
