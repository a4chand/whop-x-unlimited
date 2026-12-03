# A4CHAND V2 APK — build notes (ex "WHOP X UNLIMITED $")

Project: ~/workspace/whop-x-unlimited-apk/
Package: com.whopx.unlimited — label "A4CHAND V2" — horror logo icon
(green glowing skull, "A4CHAND" neon) in all mipmap densities.
Splash: app khulte hi horror logo splash (fade-in + green glow pulse +
slow zoom, ~3 s, tap skips) + 4 s synthesized horror sting
(res/raw/splash_sting.mp3, ffmpeg/numpy synth — no copyrighted audio).
Sting sirf tab bajta hai jab phone ringer NORMAL ho (Silent/Vibrate =
mute); media volume se bhi control hota hai. Koi in-app mute toggle nahi.
Assets: bundled web copy from ~/workspace/whop-x-unlimited-clone/ (index.html, manifest, dp.jpg, icons).
Backend: https://whop-x-unlimited-production.up.railway.app (Config.java + MainActivity.java).

Current version: 1.2-a4chand-v2 (versionCode 3) — rebrand + splash + song
(2026-12-03). Wrapper 1.7-original plain hi hai (koi edge-to-edge /
bar-colour change nahi); notification titles bhi "A4CHAND V2" kar diye.
Package name com.whopx.unlimited UNCHANGED hai (same app, update install hoga).

Build: ./build-whopx.sh
Output: ~/workspace/your_files/whop-x-unlimited.apk (apksigner verify, dex must
contain the WHOP URL and 0x the old money-is-everything URL).
