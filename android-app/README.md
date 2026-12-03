# A4CHAND V2 — Android APK wrapper (`android-app/`)

Thin native Android wrapper around the live A4CHAND V2 panel
(https://whop-x-unlimited-production.up.railway.app). The WebView loads the
live panel — web changes need no APK rebuild; only wrapper changes do.

Package: `com.whopx.unlimited` (unchanged, so the APK installs as an update
over the old one) — label "A4CHAND V2" — current build: **1.3-a4chand-v2**
(versionCode 4, see `app/src/main/AndroidManifest.xml`).

See `README-BUILD.md` for the build notes.

## What the wrapper does

- Plain WebView around the live A4CHAND V2 panel.
- Animated horror splash on launch (logo fade-in + green glow pulse + zoom,
  ~3 s, tap to skip) + ~4 s synthesized horror sting (silent on
  Silent/Vibrate).
- Login-token bridging (panel token from WebView localStorage to native
  storage) so the background notification service can poll while the app is
  closed.
- Native notifications (`NotifyService` + `ReplyReceiver`): Chat V2 messages,
  calls, admin/slot/editor updates, with inline reply from the notification
  shade. Notification tap opens Chat V2 (`/chat-v2/index.html`); a stale
  `/chat` URL is rewritten to Chat V2, and stale notifications are purged on
  upgrade.
- View-once `FLAG_SECURE` screenshot/recording block (`setSecure` bridge).
- DownloadManager / blob-download bridge / external-link chooser.

## Build

Manual native build (Gradle is not used in this VM):

```bash
./build-whopx.sh
```

Needs Android SDK build-tools 34.0.0 + platform android-34 and Java 17.
Output: `whop-x-unlimited.apk` (signed with the local debug keystore).

## NOT in this repo (by design)

- `debug.keystore` — local signing key, never committed.
- `app/src/main/res/mipmap-*/` launcher PNGs — binary; re-add your own
  `ic_launcher` / `ic_launcher_round` PNGs before building.
- `app/src/main/assets/www/` — bundled copy of the panel web app (fallback
  only; the APK loads the live panel). Synced from the rebranded web tree.
- `gradle.properties` — the build VM's copy carries proxy lines with a
  VM-local credential. Use `gradle.properties.example` as a starting point.
