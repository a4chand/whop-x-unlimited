# WHOP X UNLIMITED $ APK — build notes

Project: ~/workspace/whop-x-unlimited-apk/
Package: com.whopx.unlimited — label "WHOP X UNLIMITED $" — aura icon (icon-512.png, $ sign) in all mipmap densities.
Assets: bundled web copy from ~/workspace/whop-x-unlimited-clone/ (index.html, manifest, dp.jpg, icons).
Backend: https://whop-x-unlimited-production.up.railway.app (Config.java + MainActivity.java).

Current version: 1.1-whopx-allfixes (versionCode 2) — all main-panel wrapper
fixes ported (2026-12-03): notification tap -> /chat-v2/index.html (no more
404), NOTIF-404 guard (any stale /chat URL is rewritten to Chat V2),
VO FLAG_SECURE screenshot/recording block, DownloadListener + blob bridge,
link chooser (onCreateWindow / openExternal, no temp WebView), notification
inline-reply spinner fix (always cancel + failure notice).

Build: ./build-whopx.sh
Output: ~/workspace/your_files/whop-x-unlimited.apk (apksigner verify, dex must
contain the WHOP URL and 0x the old money-is-everything URL).
