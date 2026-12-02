# WHOP X UNLIMITED $ APK — build notes

Project: ~/workspace/whop-x-unlimited-apk/
Package: com.whopx.unlimited — label "WHOP X UNLIMITED $" — aura icon (icon-512.png, $ sign) in all mipmap densities.
Assets: bundled web copy from ~/workspace/whop-x-unlimited-clone/ (index.html, manifest, dp.jpg, icons).

BUILD IS NOT FINAL YET: MainActivity.java + Config.java still contain
BACKEND_URL = "https://REPLACE-WITH-LIVE-CLONE-URL".
Once the live Railway URL is confirmed, replace that placeholder in both files
with the real URL, then run: ./build-whopx.sh
Output: ~/workspace/your_files/whop-x-unlimited.apk (apksigner verify, dex must
contain the new URL and 0x the old money-is-everything URL).
