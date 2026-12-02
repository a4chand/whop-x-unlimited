package com.whopx.unlimited;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/** Minimal JSON-over-HTTPS client for the panel API (Bearer token auth). */
public final class ApiClient {

    public static final class Result {
        public final int code;
        public final JSONObject json;
        public final JSONArray arr;
        public final String error;
        public Result(int code, JSONObject json, String error) {
            this(code, json, null, error);
        }
        public Result(int code, JSONObject json, JSONArray arr, String error) {
            this.code = code; this.json = json; this.arr = arr; this.error = error;
        }
        public boolean ok() { return code >= 200 && code < 300; }
    }

    private ApiClient() { }

    public static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences(Config.PREFS, Context.MODE_PRIVATE);
    }

    public static String token(Context ctx) {
        return prefs(ctx).getString(Config.KEY_TOKEN, "");
    }

    public static boolean isLoggedIn(Context ctx) {
        String t = token(ctx);
        return t != null && !t.isEmpty();
    }

    /** Called by MainActivity's token bridge (WebView localStorage). */
    public static void saveToken(Context ctx, String tok) {
        if (tok == null) return;
        tok = tok.trim();
        if (tok.isEmpty() || "null".equals(tok)) return;
        prefs(ctx).edit().putString(Config.KEY_TOKEN, tok).apply();
    }

    public static void clearToken(Context ctx) {
        prefs(ctx).edit().remove(Config.KEY_TOKEN).apply();
    }

    public static Result get(Context ctx, String path) {
        return call(ctx, "GET", path, null);
    }

    public static Result post(Context ctx, String path, JSONObject body) {
        return call(ctx, "POST", path, body);
    }

    public static Result patch(Context ctx, String path, JSONObject body) {
        return call(ctx, "PATCH", path, body);
    }

    private static Result call(Context ctx, String method, String path, JSONObject body) {
        HttpURLConnection c = null;
        try {
            URL url = new URL(Config.BACKEND_URL + path);
            c = (HttpURLConnection) url.openConnection();
            c.setRequestMethod(method);
            c.setRequestProperty("Accept", "application/json");
            String tok = token(ctx);
            if (tok != null && !tok.isEmpty()) {
                c.setRequestProperty("Authorization", "Bearer " + tok);
            }
            c.setConnectTimeout(15000);
            c.setReadTimeout(20000);
            if (body != null) {
                c.setRequestProperty("Content-Type", "application/json");
                c.setDoOutput(true);
                byte[] bytes = body.toString().getBytes("UTF-8");
                OutputStream os = c.getOutputStream();
                os.write(bytes);
                os.flush();
                os.close();
            }
            int code = c.getResponseCode();
            InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
            String text = "";
            if (in != null) {
                BufferedReader r = new BufferedReader(new InputStreamReader(in, "UTF-8"));
                StringBuilder sb = new StringBuilder();
                String line;
                while ((line = r.readLine()) != null) sb.append(line);
                r.close();
                text = sb.toString();
            }
            JSONObject json = null;
            JSONArray arr = null;
            String err = null;
            try {
                if (!text.isEmpty()) {
                    String t = text.trim();
                    if (t.startsWith("[")) {
                        arr = new JSONArray(t);
                    } else {
                        json = new JSONObject(t);
                    }
                }
            } catch (Exception e) {
                err = text;
            }
            if (json != null && json.has("error")) err = json.optString("error", "");
            return new Result(code, json, arr, err);
        } catch (Exception e) {
            return new Result(0, null, e.getMessage() != null ? e.getMessage() : "Network error");
        } finally {
            if (c != null) c.disconnect();
        }
    }
}
