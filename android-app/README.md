# WHOP X UNLIMITED $ — Android APK wrapper (`android-app/`)

Thin native Android wrapper around the live WHOP X UNLIMITED $ panel
(https://whop-x-unlimited-production.up.railway.app). The WebView loads the
live panel — web changes need no APK rebuild; only wrapper changes do.

Package: `com.whopx.unlimited` — current build: **1.0-whopx**
(versionCode 1, see `app/src/main/AndroidManifest.xml`).

See `README-BUILD.md` for the original build notes.

## What the wrapper does

- Plain WebView around the live WHOP panel.
- Login-token bridging (panel token from WebView localStorage to native
  storage) so the background notification service can poll while the app is
  closed.
- Native notifications (`NotifyService` + `ReplyReceiver`): Chat V2 messages,
  calls, admin/slot/editor updates, with inline reply from the notification
  shade.

## ⚠️ This wrapper is one generation behind the main panel's wrapper

It does **not** yet have these fixes from the A4CHAND Jaan ji wrapper:

- View-once `FLAG_SECURE` screenshot/recording block (`setSecure` bridge).
- DownloadManager / blob-download bridge / external-link chooser.
- Notification tap opens `/chat` — that route was removed when Chat V1 was
  taken out of the panel, so a notification tap currently 404s. It must be
  changed to `/chat-v2/index.html` like the main wrapper (1.13-notif404).

Porting those fixes is a follow-up round — this commit only puts the
existing source on GitHub as-is, with no code changes.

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
- `app/src/main/assets/www/` — stale bundled copy of the panel web app; the
  APK loads the live panel, so this is optional. Create an (empty)
  `app/src/main/assets/` dir before building, or a fresh bundle.
- `gradle.properties` — the build VM's copy carries proxy lines with a
  VM-local credential. Use `gradle.properties.example` as a starting point.
