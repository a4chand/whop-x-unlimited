#!/bin/bash
# WHOP X UNLIMITED $ panel APK — manual native build (same proven method as original)
# (Gradle unusable in this VM). aapt2 compile/link -> javac (Java 17) ->
# d8 -> zipalign -> apksigner. Follows the proven chat-app-v2 build.sh.
set -euo pipefail
SDK="$HOME/Android/sdk"
BT="$SDK/build-tools/34.0.0"
PLATFORM="$SDK/platforms/android-34/android.jar"
PROJ="$HOME/workspace/whop-x-unlimited-apk"
OUT="$PROJ/build/manual-whopx"
DEST="$HOME/workspace/your_files/whop-x-unlimited.apk"
mkdir -p "$OUT/gen" "$OUT/classes" "$OUT/dex"

echo "== backup previous money APK =="
if [ -f "$DEST" ] && [ ! -f "$HOME/workspace/your_files/whop-x-unlimited.prev.apk" ]; then
  cp "$DEST" "$HOME/workspace/your_files/whop-x-unlimited.prev.apk"
  echo "previous APK backed up to whop-x-unlimited.prev.apk"
elif [ -f "$HOME/workspace/your_files/whop-x-unlimited.prev.apk" ]; then
  echo "existing .prev.apk backup kept untouched"
fi

echo "== aapt2 compile =="
"$BT/aapt2" compile --dir "$PROJ/app/src/main/res" -o "$OUT/compiled-res.zip"

echo "== aapt2 link =="
"$BT/aapt2" link -o "$OUT/app-unsigned.apk" -I "$PLATFORM" \
  --manifest "$PROJ/app/src/main/AndroidManifest.xml" \
  --java "$OUT/gen" --auto-add-overlay "$OUT/compiled-res.zip"

echo "== javac =="
# d8 in build-tools 34 does not accept Java 21 class files (major version 65);
# compile with the Java 17 JDK explicitly.
JAVAC=/usr/lib/jvm/java-17-openjdk-amd64/bin/javac
"$JAVAC" -encoding UTF-8 -cp "$PLATFORM" -d "$OUT/classes" \
  $(find "$OUT/gen" -name "*.java") \
  "$PROJ/app/src/main/java/com/whopx/unlimited/"*.java

echo "== d8 =="
"$BT/d8" --output "$OUT/dex" $(find "$OUT/classes" -name "*.class")

echo "== add dex =="
(cd "$OUT/dex" && zip -q "$OUT/app-unsigned.apk" classes.dex)

echo "== add assets (bundled web copy) =="
# aapt2 link does NOT include assets/ — without this step the APK ships
# with no assets at all.
(cd "$PROJ/app/src/main/assets" && zip -q -r "$OUT/app-unsigned.apk" .)

echo "== zipalign =="
"$BT/zipalign" -f -p 4 "$OUT/app-unsigned.apk" "$OUT/app-aligned.apk"

echo "== apksigner =="
"$BT/apksigner" sign --ks "$PROJ/debug.keystore" \
  --ks-pass pass:android --key-pass pass:android \
  --out "$OUT/whop-x-unlimited.apk" "$OUT/app-aligned.apk"

cp "$OUT/whop-x-unlimited.apk" "$DEST"
echo "== verify =="
"$BT/apksigner" verify --verbose "$DEST" && echo "apksigner verify: OK"
"$BT/aapt2" dump badging "$DEST" | head -8
ls -la "$DEST"
echo "== done: $DEST =="
