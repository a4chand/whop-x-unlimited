package com.whopx.unlimited;

/**
 * Single place for the backend address and session keys.
 * BACKEND_URL is the live panel on Railway — do NOT change it.
 * The panel token is bridged from the WebView's localStorage key
 * "a4s_token" (see MainActivity) into SharedPreferences under KEY_TOKEN.
 */
public final class Config {
    public static final String BACKEND_URL =
            "https://whop-x-unlimited-production.up.railway.app";

    public static final String PREFS = "whopx_unlimited_prefs";
    public static final String KEY_TOKEN = "panel_token";

    private Config() { }
}
