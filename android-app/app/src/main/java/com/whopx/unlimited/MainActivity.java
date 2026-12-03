package com.whopx.unlimited;

import android.Manifest;
import android.app.Activity;
import android.app.DownloadManager;
import android.app.NotificationManager;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Message;
import android.provider.MediaStore;
import android.provider.Settings;
import android.view.View;
import android.view.WindowManager;
import android.view.animation.AlphaAnimation;
import android.view.animation.Animation;
import android.view.animation.AnimationSet;
import android.view.animation.ScaleAnimation;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.PermissionRequest;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.widget.Toast;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.Locale;

/**
 * A4CHAND V2 (ex "WHOP X UNLIMITED $") — thin WebView wrapper around the
 * live panel website (https://whop-x-unlimited-production.up.railway.app). Login/API use the hosted
 * server; the bundled assets copy is only a fallback.
 *
 * Token bridging (critical for notifications): the panel web app stores
 * its login token in WebView localStorage under "a4s_token". The
 * background NotifyService cannot read WebView localStorage, so after
 * every page load this activity copies a non-empty token into
 * SharedPreferences (key "panel_token", see ApiClient). The web app can
 * also push the token proactively via the "A4PanelBridge" Javascript
 * interface (window.A4PanelBridge.setToken(token)). When the login page
 * loads with no token, the bridged token is cleared (logged out).
 */
public class MainActivity extends Activity {
    // Points at the live hosted backend on Railway (2026-11-27): the
    // WebView loads the live site, so login/API use the hosted server.
    private static final String BACKEND_URL = "https://whop-x-unlimited-production.up.railway.app";
    /** Intent extra: URL the WebView should open (e.g. "/chat-v2/index.html" from a notification). */
    public static final String EXTRA_OPEN_URL = "openUrl";
    private static final int REQ_PERMISSIONS = 1001;
    private static final int REQ_FILE_CHOOSER = 1002;

    private WebView webView;
    // A4CHAND V2 SPLASH (2026-12-03): animated horror-logo splash shown
    // on every cold launch; WebView loads behind it, splash auto-dismisses
    // after ~3 s (tap skips it early). No in-app mute toggle — the sting
    // only plays when the phone ringer is NORMAL, so Silent/Vibrate mutes
    // it; media volume also controls it (STREAM_MUSIC).
    private View splashView;
    private MediaPlayer splashPlayer;
    private boolean splashDismissed;
    private final Handler splashHandler = new Handler();
    // Pending WebView permission request, held while Android runtime
    // permissions are asked (see onPermissionRequest below).
    private PermissionRequest pendingPermissionRequest;
    private ValueCallback<Uri[]> fileChooserCallback;
    private Uri cameraPhotoUri;
    // Pending download held while WRITE_EXTERNAL_STORAGE is asked on
    // Android 8/9 (API <= 28) — DownloadManager needs it there.
    private static final int REQ_DOWNLOAD_PERMISSION = 1003;
    private String pendingDownloadUrl;
    private String pendingDownloadUserAgent;
    private String pendingDownloadDisposition;
    private String pendingDownloadMimeType;
    private long pendingDownloadLength;

    /** Lets the web app push its login token straight to native storage. */
    public class PanelBridge {
        @JavascriptInterface
        public void setToken(String token) {
            ApiClient.saveToken(MainActivity.this, token);
        }

        /** Lets the Chat V2 permission sheet open this app's system
         *  Settings page, so a user who tapped Block/Deny can Allow
         *  Camera / Microphone again. */
        @JavascriptInterface
        public void openAppSettings() {
            try {
                Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                i.setData(Uri.parse("package:" + getPackageName()));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(i);
            } catch (Exception ignored) { }
        }

        /**
         * Lets the page open an external link through the Android app
         * chooser (see LINK_INTERCEPT_JS). JS-interface methods run on
         * a background thread, so the startActivity happens on the UI
         * thread. This is the ONLY way target="_blank" / window.open()
         * links are routed out — there is deliberately NO temp WebView
         * (see onCreateWindow below).
         */
        @JavascriptInterface
        public void openExternal(final String url) {
            if (url == null || url.isEmpty()) return;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    handleExternalLink(Uri.parse(url));
                }
            });
        }

        /**
         * VO-SECURE (2026-12-03): Chat V2 calls this when a view-once
         * page opens (true) and closes (false). FLAG_SECURE makes the
         * window's content invisible to screenshots and screen
         * recordings (black frames) and hides it from the Recents
         * thumbnail. It applies to the whole window, so it is only
         * ever set while the VO page is open and cleared the moment
         * it closes — the rest of the app stays fully normal.
         * JS-interface methods run on a background thread, so the
         * flag change happens on the UI thread.
         */
        @JavascriptInterface
        public void setSecure(final boolean secure) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (secure) getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
                    else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
                }
            });
        }
    }

    /**
     * Blob-download bridge: the WebView fires DownloadListener with a
     * blob: URL for in-page generated files (e.g. Chat V2 media "Save"),
     * which DownloadManager cannot fetch. The page converts the blob to
     * base64 and hands it here; we write it to the public Downloads
     * folder so EVERY download in the app works the same way, no
     * exceptions.
     */
    public class DownloadBridge {
        @JavascriptInterface
        public void saveBase64File(final String fileName, final String base64, final String mimeType) {
            // Empty payload means the in-page fetch failed — don't write
            // a 0-byte file and don't claim success.
            if (base64 == null || base64.isEmpty()) {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        Toast.makeText(MainActivity.this,
                                "Download fail ho gaya, dobara try karein.",
                                Toast.LENGTH_LONG).show();
                    }
                });
                return;
            }
            new Thread(new Runnable() {
                @Override
                public void run() {
                    boolean ok = writeBase64ToDownloads(fileName, base64, mimeType);
                    final boolean done = ok;
                    final String name = fileName;
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            Toast.makeText(MainActivity.this,
                                    done ? "Download ho gaya: " + name
                                            : "Download fail ho gaya, dobara try karein.",
                                    Toast.LENGTH_LONG).show();
                        }
                    });
                }
            }).start();
        }
    }

    private boolean writeBase64ToDownloads(String fileName, String base64, String mimeType) {
        try {
            byte[] data = android.util.Base64.decode(base64, android.util.Base64.DEFAULT);
            String name = (fileName == null || fileName.isEmpty())
                    ? "whopx_" + System.currentTimeMillis() : fileName;
            String mime = (mimeType == null || mimeType.isEmpty())
                    ? "application/octet-stream" : mimeType;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                android.content.ContentValues cv = new android.content.ContentValues();
                cv.put(MediaStore.Downloads.DISPLAY_NAME, name);
                cv.put(MediaStore.Downloads.MIME_TYPE, mime);
                cv.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                Uri uri = getContentResolver().insert(
                        MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                if (uri == null) return false;
                java.io.OutputStream os = getContentResolver().openOutputStream(uri);
                if (os == null) return false;
                os.write(data);
                os.close();
                return true;
            } else {
                java.io.File dir = Environment.getExternalStoragePublicDirectory(
                        Environment.DIRECTORY_DOWNLOADS);
                if (!dir.exists()) dir.mkdirs();
                java.io.File file = new java.io.File(dir, name);
                java.io.FileOutputStream fos = new java.io.FileOutputStream(file);
                fos.write(data);
                fos.close();
                return true;
            }
        } catch (Exception e) {
            return false;
        }
    }

    /**
     * NOTIF-404 GUARD (2026-12-03, 1.14): purana Chat (V1) section panel
     * se remove ho chuka hai, is liye "/chat" ab SPA 404 dikhata hai.
     * 1.13 ne NAYI notifications ka URL theek kar diya tha, lekin shade
     * mein pehle se padi PURANI notifications apna purana "/chat"
     * PendingIntent lekar baithi rehti hain — nayi APK install karne ke
     * baad bhi un par tap karne se 404 aata hai. Is liye koi bhi "/chat"
     * URL (intent extra, deep link, ya in-page navigation) yahan
     * "/chat-v2/index.html" mein badal diya jata hai — 404 ab kisi bhi
     * raaste se nahi aa sakta. "/chat-v2..." ko haath nahi lagta.
     * Pure string logic hai, JVM test (RoutingTest) se cover hai.
     */
    static String normalizeOpenUrl(String url) {
        if (url == null || url.isEmpty()) return url;
        // Same-origin /chat path dhoondo: scheme+host ke baad ka hissa.
        int schemeEnd = url.indexOf("://");
        String afterHost = url;
        String prefix = "";
        if (schemeEnd >= 0) {
            int slash = url.indexOf('/', schemeEnd + 3);
            if (slash < 0) return url; // sirf host, koi path nahi
            prefix = url.substring(0, slash);
            afterHost = url.substring(slash);
        } else if (!url.startsWith("/")) {
            return url; // relative URL nahi, kuch aur hai
        }
        // Path nikaalo (query/fragment alag rakho, discard karte hain).
        int q = afterHost.indexOf('?');
        int h = afterHost.indexOf('#');
        int end = afterHost.length();
        if (q >= 0) end = Math.min(end, q);
        if (h >= 0) end = Math.min(end, h);
        String path = afterHost.substring(0, end);
        boolean isOldChat = "/chat".equals(path) || path.startsWith("/chat/");
        if (!isOldChat) return url;
        return prefix + "/chat-v2/index.html";
    }

    /**
     * STALE-NOTIFICATION PURGE (2026-12-03, 1.14): APK upgrade hote hi
     * shade mein padi purani notifications (jin ke PendingIntent abhi
     * bhi "/chat" kholte hain) ek dafa saaf kar di jati hain, taaki user
     * galti se bhi kisi mari hui notification par tap na kare. Sirf
     * version badalne par chalta hai — har launch par nahi, taaki is
     * version ki unread notifications barkarar rahen.
     */
    private void purgeStaleNotificationsOnUpgrade() {
        try {
            int current = getPackageManager()
                    .getPackageInfo(getPackageName(), 0).versionCode;
            android.content.SharedPreferences prefs =
                    getSharedPreferences(Config.PREFS, MODE_PRIVATE);
            int last = prefs.getInt("last_version_code", -1);
            if (last != -1 && last != current) {
                NotificationManager nm = (NotificationManager)
                        getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) nm.cancelAll();
            }
            if (last != current) {
                prefs.edit().putInt("last_version_code", current).apply();
            }
        } catch (Exception ignored) { }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        purgeStaleNotificationsOnUpgrade();
        webView = new WebView(this);
        // Splash overlay ON TOP of the WebView: the panel keeps loading
        // behind it, so when the splash lifts the panel is already there.
        // Plain 1.7-original wrapper otherwise untouched (no edge-to-edge
        // or bar-colour change).
        FrameLayout root = new FrameLayout(this);
        root.addView(webView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT));
        splashView = buildSplashView();
        root.addView(splashView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(root);
        startSplash();
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setSupportMultipleWindows(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        s.setAllowFileAccessFromFileURLs(true);
        s.setAllowUniversalAccessFromFileURLs(true);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setMediaPlaybackRequiresUserGesture(false);
        webView.addJavascriptInterface(new PanelBridge(), "A4PanelBridge");
        webView.addJavascriptInterface(new DownloadBridge(), "A4DownloadBridge");
        // ROOT CAUSE FIX (2026-11-29): this app previously had NO
        // WebChromeClient at all, so WebView never granted camera/mic to
        // the page — getUserMedia() was auto-denied even though the user
        // had ALLOWED Camera/Microphone in the phone's app permissions.
        // onPermissionRequest below forwards the phone-level grant into
        // the WebView; onShowFileChooser makes camera/gallery picks work.
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        String[] wanted = request.getResources();
                        java.util.ArrayList<String> granted = new java.util.ArrayList<>();
                        java.util.ArrayList<String> missing = new java.util.ArrayList<>();
                        for (String r : wanted) {
                            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r)) {
                                if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) granted.add(r);
                                else missing.add(Manifest.permission.CAMERA);
                            } else if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r)) {
                                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) granted.add(r);
                                else missing.add(Manifest.permission.RECORD_AUDIO);
                            }
                        }
                        if (missing.isEmpty()) {
                            request.grant(granted.toArray(new String[0]));
                        } else {
                            // Ask Android for the missing runtime permission(s)
                            // and hold this WebView request until the answer.
                            pendingPermissionRequest = request;
                            requestPermissions(missing.toArray(new String[0]), REQ_PERMISSIONS);
                        }
                    }
                });
            }

            @Override
            public void onPermissionRequestCanceled(PermissionRequest request) {
                if (pendingPermissionRequest == request) pendingPermissionRequest = null;
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileChooserCallback != null) fileChooserCallback.onReceiveValue(null);
                fileChooserCallback = callback;
                cameraPhotoUri = null;
                try {
                    Intent content = new Intent(Intent.ACTION_GET_CONTENT);
                    content.addCategory(Intent.CATEGORY_OPENABLE);
                    String accept = (params.getAcceptTypes() != null && params.getAcceptTypes().length > 0)
                            ? params.getAcceptTypes()[0] : "*/*";
                    content.setType(accept == null || accept.isEmpty() ? "*/*" : accept);
                    Intent chooser;
                    if (params.isCaptureEnabled() && accept != null && accept.contains("video")) {
                        // Video capture: MediaStore output Uri (no FileProvider needed).
                        android.content.ContentValues cv = new android.content.ContentValues();
                        cv.put(MediaStore.Video.Media.DISPLAY_NAME, "whopx_" + System.currentTimeMillis() + ".mp4");
                        cv.put(MediaStore.Video.Media.MIME_TYPE, "video/mp4");
                        cameraPhotoUri = getContentResolver().insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, cv);
                        Intent cam = new Intent(MediaStore.ACTION_VIDEO_CAPTURE);
                        if (cameraPhotoUri != null) cam.putExtra(MediaStore.EXTRA_OUTPUT, cameraPhotoUri);
                        chooser = Intent.createChooser(content, "Choose or record a video");
                        chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, new android.os.Parcelable[]{cam});
                    } else if (params.isCaptureEnabled() && accept != null && accept.startsWith("image/")) {
                        // Camera capture: MediaStore output Uri (no FileProvider needed).
                        android.content.ContentValues cv = new android.content.ContentValues();
                        cv.put(MediaStore.Images.Media.DISPLAY_NAME, "whopx_" + System.currentTimeMillis() + ".jpg");
                        cv.put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
                        cameraPhotoUri = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, cv);
                        Intent cam = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
                        if (cameraPhotoUri != null) cam.putExtra(MediaStore.EXTRA_OUTPUT, cameraPhotoUri);
                        chooser = Intent.createChooser(content, "Choose or take a photo");
                        chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, new android.os.Parcelable[]{cam});
                    } else {
                        chooser = Intent.createChooser(content, "Choose a file");
                    }
                    startActivityForResult(chooser, REQ_FILE_CHOOSER);
                    return true;
                } catch (ActivityNotFoundException e) {
                    fileChooserCallback = null;
                    return false;
                }
            }

            /**
             * NEW-WINDOW FIX (2026-12-03, replaces the 1.10 attempt):
             * 1.10 created a temp WebView here and destroyed it right
             * after the transport handshake (cleanupNewWindow). That
             * destroy races Chromium's async popup setup — the native
             * WebContents still references the WebView — and the process
             * dies (native crash). Android then restarts MainActivity,
             * so tapping OPEN WEBSITE looked like "app restart ho jati
             * hai". There is deliberately NO temp WebView anymore:
             * target="_blank" / window.open() links are intercepted in
             * the page itself (LINK_INTERCEPT_JS, injected on every
             * page load) and routed straight to the app chooser via
             * PanelBridge.openExternal, with the main WebViewClient's
             * shouldOverrideUrlLoading as the second layer. Returning
             * false here only swallows anything exotic that still slips
             * through — it can never crash or restart the app.
             */
            @Override
            public boolean onCreateWindow(WebView view, boolean isDialog,
                    boolean isUserGesture, Message resultMsg) {
                return false;
            }
        });
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                // NOTIF-404 GUARD: purana /chat kahin se bhi aaye (stale
                // intent, deep link, in-page link) -> Chat V2 kholo.
                String fixed = normalizeOpenUrl(uri.toString());
                if (!fixed.equals(uri.toString())) {
                    view.loadUrl(fixed);
                    return true;
                }
                // Upload downloads (e.g. Editors "Download APK") are
                // intercepted here — see downloadUploadFile().
                if (isDownloadableUpload(uri)) {
                    downloadUploadFile(uri.toString());
                    return true;
                }
                return handleExternalLink(uri);
            }

            @Override
            @SuppressWarnings("deprecation")
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                String fixed = normalizeOpenUrl(url);
                if (!fixed.equals(url)) {
                    view.loadUrl(fixed);
                    return true;
                }
                Uri uri = Uri.parse(url);
                if (isDownloadableUpload(uri)) {
                    downloadUploadFile(url);
                    return true;
                }
                return handleExternalLink(uri);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                bridgeTokenFromLocalStorage(url);
                injectLinkInterceptor();
                syncSecureFlag();
            }
        });
        // DOWNLOAD FIX (2026-12-02): this app previously had NO
        // DownloadListener at all, so tapping "Download APK" in Editors &
        // Updates (or any download link) did literally nothing. Now every
        // download goes through Android's DownloadManager: the file lands
        // in the public Downloads folder with a system notification, and
        // the user gets a toast that the download started. This is
        // universal — ANY download from ANY section (APK, file, image,
        // video, document) takes this path; blob: downloads go through
        // the A4DownloadBridge instead (DownloadManager can't fetch
        // blob: URLs).
        webView.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent,
                    String contentDisposition, String mimetype, long contentLength) {
                if (url != null && url.startsWith("blob:")) {
                    downloadBlob(url, contentDisposition, mimetype);
                } else {
                    startDownload(url, userAgent, contentDisposition, mimetype, contentLength);
                }
            }
        });
        requestNeededPermissions();
        startNotifyService();
        String openUrl = getIntent() != null
                ? getIntent().getStringExtra(EXTRA_OPEN_URL) : null;
        if (openUrl != null && !openUrl.isEmpty()) {
            webView.loadUrl(normalizeOpenUrl(openUrl));
        } else if (BACKEND_URL != null && !BACKEND_URL.isEmpty()) {
            webView.loadUrl(BACKEND_URL);
        } else {
            webView.loadUrl("file:///android_asset/www/index.html");
        }
    }

    /**
     * A4CHAND V2 SPLASH: black screen, horror logo centre, green glow
     * pulsing behind it. Logo fades in (~0.7 s) and slowly zooms
     * (0.92x -> 1.06x over the 3 s). Tapping anywhere skips it.
     */
    private View buildSplashView() {
        FrameLayout splash = new FrameLayout(this);
        splash.setBackgroundColor(0xFF000000);
        float density = getResources().getDisplayMetrics().density;
        int glowSize = (int) (560 * density);
        View glow = new View(this);
        glow.setBackgroundResource(R.drawable.splash_glow);
        FrameLayout.LayoutParams glowLp = new FrameLayout.LayoutParams(glowSize, glowSize);
        glowLp.gravity = android.view.Gravity.CENTER;
        splash.addView(glow, glowLp);
        AlphaAnimation pulse = new AlphaAnimation(0.35f, 0.95f);
        pulse.setDuration(1200);
        pulse.setRepeatMode(Animation.REVERSE);
        pulse.setRepeatCount(Animation.INFINITE);
        glow.startAnimation(pulse);
        ImageView logo = new ImageView(this);
        logo.setImageResource(R.drawable.splash_logo);
        logo.setScaleType(ImageView.ScaleType.FIT_CENTER);
        int logoSize = (int) (300 * density);
        FrameLayout.LayoutParams logoLp = new FrameLayout.LayoutParams(logoSize, logoSize);
        logoLp.gravity = android.view.Gravity.CENTER;
        splash.addView(logo, logoLp);
        AnimationSet set = new AnimationSet(true);
        AlphaAnimation fadeIn = new AlphaAnimation(0f, 1f);
        fadeIn.setDuration(700);
        ScaleAnimation zoom = new ScaleAnimation(0.92f, 1.06f, 0.92f, 1.06f,
                Animation.RELATIVE_TO_SELF, 0.5f, Animation.RELATIVE_TO_SELF, 0.5f);
        zoom.setDuration(3000);
        zoom.setFillAfter(true);
        set.addAnimation(fadeIn);
        set.addAnimation(zoom);
        logo.startAnimation(set);
        splash.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) { dismissSplash(); }
        });
        return splash;
    }

    /** Plays the 4 s synthesized horror sting (if ringer is NORMAL) and
     * auto-dismisses the splash after 3 s. */
    private void startSplash() {
        try {
            AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
            boolean audible = am == null
                    || am.getRingerMode() == AudioManager.RINGER_MODE_NORMAL;
            if (audible) {
                splashPlayer = MediaPlayer.create(this, R.raw.splash_sting);
                if (splashPlayer != null) {
                    splashPlayer.setOnCompletionListener(
                            new MediaPlayer.OnCompletionListener() {
                                @Override
                                public void onCompletion(MediaPlayer mp) {
                                    releaseSplashPlayer();
                                }
                            });
                    splashPlayer.start();
                }
            }
        } catch (Exception ignored) { }
        splashHandler.postDelayed(new Runnable() {
            @Override
            public void run() { dismissSplash(); }
        }, 3000);
    }

    /** Fades the splash out (~0.4 s) and removes it; stops the sting. */
    private void dismissSplash() {
        if (splashDismissed) return;
        splashDismissed = true;
        releaseSplashPlayer();
        if (splashView == null) return;
        final View v = splashView;
        AlphaAnimation fadeOut = new AlphaAnimation(1f, 0f);
        fadeOut.setDuration(400);
        fadeOut.setFillAfter(true);
        fadeOut.setAnimationListener(new Animation.AnimationListener() {
            @Override public void onAnimationStart(Animation a) { }
            @Override public void onAnimationRepeat(Animation a) { }
            @Override public void onAnimationEnd(Animation a) {
                try {
                    if (v.getParent() instanceof FrameLayout) {
                        ((FrameLayout) v.getParent()).removeView(v);
                    }
                    v.setVisibility(View.GONE);
                } catch (Exception ignored) { }
            }
        });
        v.startAnimation(fadeOut);
    }

    private void releaseSplashPlayer() {
        if (splashPlayer != null) {
            try {
                if (splashPlayer.isPlaying()) splashPlayer.stop();
            } catch (Exception ignored) { }
            try { splashPlayer.release(); } catch (Exception ignored) { }
            splashPlayer = null;
        }
    }

    @Override
    protected void onDestroy() {
        try { splashHandler.removeCallbacksAndMessages(null); } catch (Exception ignored) { }
        releaseSplashPlayer();
        super.onDestroy();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (intent != null && webView != null) {
            String openUrl = intent.getStringExtra(EXTRA_OPEN_URL);
            if (openUrl != null && !openUrl.isEmpty()) {
                webView.loadUrl(normalizeOpenUrl(openUrl));
            }
        }
    }

    /**
     * VO-SECURE safety net: after every full page load, re-sync
     * FLAG_SECURE with whether the view-once page is actually open.
     * This guarantees the flag can never get stuck ON (e.g. the page
     * reloaded while a VO page was open) or stuck OFF.
     */
    private void syncSecureFlag() {
        if (webView == null) return;
        webView.evaluateJavascript(
                "(function(){try{if(window.A4PanelBridge){var p=document.getElementById('vo-page');"
                + "window.A4PanelBridge.setSecure(!!p && !p.classList.contains('hidden'));}}catch(e){}})();",
                null);
    }

    /**
     * Copy the panel login token out of WebView localStorage into
     * SharedPreferences for NotifyService. Tries "a4s_token" first, then
     * the generic "token" key. On the login page with no token, clear the
     * bridged token so a logged-out user gets no notifications.
     */
    private void bridgeTokenFromLocalStorage(final String url) {
        if (webView == null) return;
        webView.evaluateJavascript(
                "(function(){try{return localStorage.getItem('a4s_token')"
                        + "||localStorage.getItem('token')||'';}catch(e){return '';}})();",
                new ValueCallback<String>() {
                    @Override
                    public void onReceiveValue(String value) {
                        if (value == null) return;
                        String tok = value.trim();
                        if (tok.startsWith("\"") && tok.endsWith("\"") && tok.length() >= 2) {
                            tok = tok.substring(1, tok.length() - 1);
                        }
                        if (!tok.isEmpty() && !"null".equals(tok)) {
                            ApiClient.saveToken(MainActivity.this, tok);
                        } else if (url != null && url.contains("/login")) {
                            ApiClient.clearToken(MainActivity.this);
                        }
                    }
                });
    }

    /**
     * EXTERNAL LINKS (2026-12-02): universal — ANY link/website that is
     * not the panel's own domain opens OUTSIDE the app with Android's app
     * chooser ("kis app mein kholna hai" — Chrome, browser, YouTube...).
     * The panel's own pages stay inside the WebView. Returns true when
     * the URL was handled here (WebView must not load it).
     */
    private boolean handleExternalLink(Uri uri) {
        if (uri == null) return false;
        String scheme = uri.getScheme();
        if (scheme == null) return false;
        String host = uri.getHost();
        // Panel's own pages (and local files) stay in the WebView.
        if (("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme))
                && ("whop-x-unlimited-production.up.railway.app".equalsIgnoreCase(host)
                        || host == null || host.isEmpty())) {
            return false;
        }
        // Everything else (any website, tel:, mailto:, geo:, intent:...)
        // goes out through the system app chooser.
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, uri);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            Intent chooser = Intent.createChooser(intent, "Kis app mein kholna hai?");
            startActivity(chooser);
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, "Is link ko kholne wali koi app nahi mili.",
                    Toast.LENGTH_LONG).show();
        } catch (Exception e) {
            Toast.makeText(this, "Link nahi khul saka.", Toast.LENGTH_LONG).show();
        }
        return true;
    }

    /**
     * LINK INTERCEPTION (2026-12-03): WebView NEVER calls
     * shouldOverrideUrlLoading for target="_blank" links or
     * window.open() — it asks for a new window instead. Creating that
     * window (1.10) crashed the app on destroy, so links are now
     * intercepted inside the page itself, before any new window is
     * requested:
     *  - a capture-phase click listener catches _blank anchors and
     *    routes them (external -> chooser via openExternal, internal
     *    -> same-tab navigation);
     *  - window.open is overridden the same way (Chat V2's "Open in
     *    Chrome" uses it; its return value is unused there, so null
     *    is safe);
     *  - a MutationObserver strips target="_blank" from anchors as
     *    they appear, so even a missed click becomes a normal
     *    navigation handled by the main shouldOverrideUrlLoading.
     * Listeners are delegated + observed, so they survive the panel
     * SPA's client-side route changes; injection runs on every full
     * page load (onPageFinished).
     */
    private static final String LINK_INTERCEPT_JS =
            "(function(){"
            + "if(window.__a4LinkFix)return;window.__a4LinkFix=true;"
            + "function isExt(u){try{var a=document.createElement('a');a.href=u;"
            + "return (a.protocol==='http:'||a.protocol==='https:')&&a.hostname"
            + "&&a.hostname!=='whop-x-unlimited-production.up.railway.app';}catch(e){return false;}}"
            + "function isSpecial(u){return u.indexOf('tel:')===0||u.indexOf('mailto:')===0"
            + "||u.indexOf('intent:')===0||u.indexOf('geo:')===0;}"
            + "function route(u){if(!u||typeof u!=='string')return;"
            + "if(isExt(u)||isSpecial(u)){try{window.A4PanelBridge.openExternal(u);}catch(e){}}"
            + "else{window.location.href=u;}}"
            + "document.addEventListener('click',function(e){"
            + "var a=e.target&&e.target.closest?e.target.closest('a[href]'):null;"
            + "if(!a)return;var t=a.getAttribute('target');"
            + "if(t&&t.toLowerCase()==='_blank'){e.preventDefault();e.stopPropagation();route(a.href);}"
            + "},true);"
            + "var _open=window.open;"
            + "window.open=function(url){if(!url||typeof url!=='string')return null;"
            + "if(isExt(url)||isSpecial(url)){try{window.A4PanelBridge.openExternal(url);}catch(e){}return null;}"
            + "window.location.href=url;return window;};"
            + "function strip(){var l=document.querySelectorAll('a[target=\"_blank\"]');"
            + "for(var i=0;i<l.length;i++){l[i].removeAttribute('target');}}"
            + "strip();"
            + "try{var mo=new MutationObserver(function(){strip();});"
            + "mo.observe(document.documentElement,{subtree:true,childList:true,"
            + "attributes:true,attributeFilter:['target']});}catch(e){}"
            + "})();";

    private void injectLinkInterceptor() {
        if (webView == null) return;
        webView.evaluateJavascript(LINK_INTERCEPT_JS, null);
    }

    /**
     * Is this navigation a download of a panel-uploaded file
     * (Editors & Updates APKs, slot files, ...)? Only same-origin
     * /uploads/ links with a file extension are treated as downloads
     * — videos (.mp4/.webm/.mov) are excluded so they keep playing
     * inline, and <img> icons never reach here (subresources).
     */
    private boolean isDownloadableUpload(Uri uri) {
        if (uri == null) return false;
        if (!"whop-x-unlimited-production.up.railway.app".equalsIgnoreCase(uri.getHost())) return false;
        String path = uri.getPath();
        if (path == null || !path.startsWith("/uploads/")) return false;
        String lower = path.toLowerCase(Locale.ROOT);
        return lower.endsWith(".apk") || lower.endsWith(".zip") || lower.endsWith(".pdf")
                || lower.endsWith(".doc") || lower.endsWith(".docx")
                || lower.endsWith(".xls") || lower.endsWith(".xlsx")
                || lower.endsWith(".txt") || lower.endsWith(".png")
                || lower.endsWith(".jpg") || lower.endsWith(".jpeg")
                || lower.endsWith(".webp");
    }

    /**
     * UPLOAD-DOWNLOAD FIX (2026-12-02): why "Download APK" did nothing
     * even with a DownloadListener — the button is a plain
     * <a href="/uploads/x.apk" download>. If the file was wiped from
     * the server's ephemeral disk (Railway redeploy), server.mjs
     * answers ANY missing path with the SPA index.html (HTTP 200,
     * text/html). The WebView then just re-renders the app in place
     * — no DownloadListener, no error, bilkul kuch nahi hota. So this
     * method first checks the file with a 1-byte Range request: real
     * file -> DownloadManager; SPA fallback (text/html) -> clear toast
     * that the file is gone and the admin must re-upload it; anything
     * else -> clear error toast. Never downloads HTML garbage as .apk.
     */
    private void downloadUploadFile(final String url) {
        new Thread(new Runnable() {
            @Override
            public void run() {
                String problem = null;
                String mime = null;
                long length = 0;
                HttpURLConnection conn = null;
                try {
                    conn = (HttpURLConnection) new URL(url).openConnection();
                    conn.setRequestMethod("GET");
                    conn.setRequestProperty("Range", "bytes=0-0");
                    conn.setConnectTimeout(10000);
                    conn.setReadTimeout(10000);
                    String cookie = CookieManager.getInstance().getCookie(url);
                    if (cookie != null && !cookie.isEmpty()) {
                        conn.setRequestProperty("Cookie", cookie);
                    }
                    conn.connect();
                    int code = conn.getResponseCode();
                    mime = conn.getContentType();
                    length = conn.getContentLengthLong();
                    if (code != 200 && code != 206) {
                        problem = "server:" + code;
                    } else if (mime != null && mime.toLowerCase(Locale.ROOT).contains("text/html")) {
                        // SPA fallback = file is gone from the server.
                        problem = "missing";
                    }
                } catch (Exception e) {
                    problem = "network";
                } finally {
                    if (conn != null) conn.disconnect();
                }
                final String err = problem;
                final String type = mime;
                final long len = length;
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        if (err == null) {
                            startDownload(url, "WHOP-X-UNLIMITED", null, type, len);
                        } else if ("missing".equals(err)) {
                            Toast.makeText(MainActivity.this,
                                    "Ye file server par nahi mili — admin ko dobara upload karni hogi.",
                                    Toast.LENGTH_LONG).show();
                        } else if ("network".equals(err)) {
                            Toast.makeText(MainActivity.this,
                                    "Internet/server se connect nahi ho saka — dobara try karein.",
                                    Toast.LENGTH_LONG).show();
                        } else {
                            Toast.makeText(MainActivity.this,
                                    "Download nahi ho saka (" + err + ") — dobara try karein.",
                                    Toast.LENGTH_LONG).show();
                        }
                    }
                });
            }
        }).start();
    }

    /**
     * UNIVERSAL DOWNLOAD (2026-12-02): any http(s) download from any
     * section of the app — APK, file, image, video, document — goes
     * through DownloadManager into the public Downloads folder, with a
     * system notification and a toast. The panel's login cookie is
     * attached so protected files (e.g. admin-uploaded APKs) download
     * while logged in.
     */
    private void startDownload(String url, String userAgent,
            String contentDisposition, String mimetype, long contentLength) {
        if (url == null || url.isEmpty()) {
            Toast.makeText(this, "Download link khaali hai.", Toast.LENGTH_LONG).show();
            return;
        }
        // Android 8/9 need WRITE_EXTERNAL_STORAGE for DownloadManager.
        if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.P
                && checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                        != PackageManager.PERMISSION_GRANTED) {
            pendingDownloadUrl = url;
            pendingDownloadUserAgent = userAgent;
            pendingDownloadDisposition = contentDisposition;
            pendingDownloadMimeType = mimetype;
            pendingDownloadLength = contentLength;
            requestPermissions(
                    new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE},
                    REQ_DOWNLOAD_PERMISSION);
            return;
        }
        enqueueDownload(url, userAgent, contentDisposition, mimetype);
    }

    private void enqueueDownload(String url, String userAgent,
            String contentDisposition, String mimetype) {
        try {
            String fileName = URLUtil.guessFileName(url, contentDisposition, mimetype);
            DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
            req.setMimeType(mimetype);
            req.addRequestHeader("User-Agent",
                    userAgent != null ? userAgent : "WHOP-X-UNLIMITED");
            String cookie = CookieManager.getInstance().getCookie(url);
            if (cookie != null && !cookie.isEmpty()) {
                req.addRequestHeader("Cookie", cookie);
            }
            req.setTitle(fileName);
            req.setDescription("A4CHAND V2 se download ho raha hai");
            req.setNotificationVisibility(
                    DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName);
            req.allowScanningByMediaScanner();
            DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
            dm.enqueue(req);
            Toast.makeText(this, "Download shuru ho gaya: " + fileName,
                    Toast.LENGTH_LONG).show();
        } catch (Exception e) {
            Toast.makeText(this, "Download shuru nahi ho saka, dobara try karein.",
                    Toast.LENGTH_LONG).show();
        }
    }

    /** Fetch a blob: URL in-page, hand the bytes to the DownloadBridge. */
    private void downloadBlob(final String blobUrl, final String contentDisposition,
            final String mimetype) {
        if (webView == null) return;
        String fileName = URLUtil.guessFileName(blobUrl, contentDisposition, mimetype);
        String safeName = fileName.replace("'", "\\'").replace("\n", "");
        String js = "(function(){"
                + "fetch('" + blobUrl.replace("'", "\\'") + "')"
                + ".then(function(r){return r.blob();})"
                + ".then(function(b){var fr=new FileReader();"
                + "fr.onload=function(){var d=fr.result.split(',')[1];"
                + "window.A4DownloadBridge.saveBase64File('" + safeName + "',d,'"
                + (mimetype != null ? mimetype : "") + "');};"
                + "fr.onerror=function(){window.A4DownloadBridge.saveBase64File('','', '');};"
                + "fr.readAsDataURL(b);})"
                + ".catch(function(){window.A4DownloadBridge.saveBase64File('','', '');});"
                + "})();";
        webView.evaluateJavascript(js, null);
    }

    private void startNotifyService() {
        try {
            Intent i = new Intent(this, NotifyService.class);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(i);
            } else {
                startService(i);
            }
        } catch (Exception ignored) { }
    }

    private void requestNeededPermissions() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return;
        ArrayList<String> perms = new ArrayList<>();
        perms.add(Manifest.permission.CAMERA);
        perms.add(Manifest.permission.RECORD_AUDIO);
        if (Build.VERSION.SDK_INT >= 33) {
            perms.add(Manifest.permission.POST_NOTIFICATIONS);
            perms.add(Manifest.permission.READ_MEDIA_IMAGES);
            perms.add(Manifest.permission.READ_MEDIA_VIDEO);
            perms.add(Manifest.permission.READ_MEDIA_AUDIO);
        } else {
            perms.add(Manifest.permission.READ_EXTERNAL_STORAGE);
            perms.add(Manifest.permission.WRITE_EXTERNAL_STORAGE);
        }
        ArrayList<String> missing = new ArrayList<>();
        for (String p : perms) {
            if (checkSelfPermission(p) != PackageManager.PERMISSION_GRANTED) {
                missing.add(p);
            }
        }
        if (!missing.isEmpty()) {
            requestPermissions(missing.toArray(new String[0]), REQ_PERMISSIONS);
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_DOWNLOAD_PERMISSION) {
            // Held download (Android 8/9): storage granted -> start it.
            if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED
                    && pendingDownloadUrl != null) {
                enqueueDownload(pendingDownloadUrl, pendingDownloadUserAgent,
                        pendingDownloadDisposition, pendingDownloadMimeType);
            } else {
                Toast.makeText(this,
                        "Storage permission ke baghair download nahi ho sakta.",
                        Toast.LENGTH_LONG).show();
            }
            pendingDownloadUrl = null;
            pendingDownloadUserAgent = null;
            pendingDownloadDisposition = null;
            pendingDownloadMimeType = null;
            return;
        }
        if (requestCode == REQ_PERMISSIONS && pendingPermissionRequest != null) {
            PermissionRequest req = pendingPermissionRequest;
            pendingPermissionRequest = null;
            java.util.ArrayList<String> granted = new java.util.ArrayList<>();
            for (String r : req.getResources()) {
                if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r)
                        && checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) granted.add(r);
                else if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r)
                        && checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) granted.add(r);
            }
            if (!granted.isEmpty()) req.grant(granted.toArray(new String[0]));
            else {
                req.deny();
                Toast.makeText(this, "Camera / Microphone band hai — Settings me Allow karein, phir dobara try karein.", Toast.LENGTH_LONG).show();
            }
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_FILE_CHOOSER && fileChooserCallback != null) {
            ValueCallback<Uri[]> cb = fileChooserCallback;
            fileChooserCallback = null;
            Uri[] result = null;
            if (resultCode == Activity.RESULT_OK) {
                if (data != null && data.getData() != null) {
                    result = new Uri[]{data.getData()};
                } else if (data != null && data.getClipData() != null) {
                    int n = data.getClipData().getItemCount();
                    result = new Uri[n];
                    for (int i = 0; i < n; i++) result[i] = data.getClipData().getItemAt(i).getUri();
                } else if (cameraPhotoUri != null) {
                    result = new Uri[]{cameraPhotoUri};
                }
            }
            cb.onReceiveValue(result);
            cameraPhotoUri = null;
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }
}
