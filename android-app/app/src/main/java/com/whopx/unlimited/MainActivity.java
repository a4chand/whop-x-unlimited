package com.whopx.unlimited;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.MediaStore;
import android.provider.Settings;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.widget.Toast;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.util.ArrayList;

/**
 * WHOP X UNLIMITED $ — thin WebView wrapper around the live panel website
 * (https://whop-x-unlimited-production.up.railway.app). Login/API use the hosted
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
    /** Intent extra: URL the WebView should open (e.g. "/chat" from a notification). */
    public static final String EXTRA_OPEN_URL = "openUrl";
    private static final int REQ_PERMISSIONS = 1001;
    private static final int REQ_FILE_CHOOSER = 1002;

    private WebView webView;
    // Pending WebView permission request, held while Android runtime
    // permissions are asked (see onPermissionRequest below).
    private PermissionRequest pendingPermissionRequest;
    private ValueCallback<Uri[]> fileChooserCallback;
    private Uri cameraPhotoUri;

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
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        webView = new WebView(this);
        setContentView(webView);
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        s.setAllowFileAccessFromFileURLs(true);
        s.setAllowUniversalAccessFromFileURLs(true);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setMediaPlaybackRequiresUserGesture(false);
        webView.addJavascriptInterface(new PanelBridge(), "A4PanelBridge");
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
        });
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                bridgeTokenFromLocalStorage(url);
            }
        });
        requestNeededPermissions();
        startNotifyService();
        String openUrl = getIntent() != null
                ? getIntent().getStringExtra(EXTRA_OPEN_URL) : null;
        if (openUrl != null && !openUrl.isEmpty()) {
            webView.loadUrl(openUrl);
        } else if (BACKEND_URL != null && !BACKEND_URL.isEmpty()) {
            webView.loadUrl(BACKEND_URL);
        } else {
            webView.loadUrl("file:///android_asset/www/index.html");
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (intent != null && webView != null) {
            String openUrl = intent.getStringExtra(EXTRA_OPEN_URL);
            if (openUrl != null && !openUrl.isEmpty()) {
                webView.loadUrl(openUrl);
            }
        }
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
