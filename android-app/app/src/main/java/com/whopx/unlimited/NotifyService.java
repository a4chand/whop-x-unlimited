package com.whopx.unlimited;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.RemoteInput;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashSet;
import java.util.Set;

/**
 * Background notification service for the A4CHAND V2 panel app.
 *
 * Runs as a foreground service (quiet persistent notification) and polls
 * GET /api/notifications (the panel inbox) every 1 second with the
 * login token bridged from the WebView (see MainActivity). Each NEW
 * unread Chat V2 message notification (section "chat-v2", kind
 * "chat_v2_message", refId = conversation id) is posted as a system
 * notification titled with the sender's name and the message preview as
 * its body — "<sender> ne aapko message kiya hai" — with Reply and
 * Mark as read actions, so messages arrive like WhatsApp even when the
 * app is backgrounded. Call invites post a high-priority incoming-call
 * notification with Accept / Decline. Other fan-out notifications
 * (admin / slots / editors / draft orders, by section/kind) post a plain
 * notification on the admin channel, with no reply action.
 *
 * Limits (honest): if Android kills the service / the user force-stops
 * the app / the phone is off, polling stops and only FCM push can wake
 * the phone — that needs the user's Firebase project
 * (google-services.json + FCM service account), which only he can create.
 * No Firebase keys are bundled or invented here.
 */
public class NotifyService extends Service {
    public static final String ACTION_REPLY = "com.whopx.unlimited.REPLY";
    public static final String ACTION_READ = "com.whopx.unlimited.READ";
    public static final String ACTION_CALL_ACCEPT = "com.whopx.unlimited.CALL_ACCEPT";
    public static final String ACTION_CALL_DECLINE = "com.whopx.unlimited.CALL_DECLINE";
    public static final String EXTRA_CHAT_ID = "chatId";
    public static final String EXTRA_NOTIF_ID = "notifId";
    public static final String EXTRA_CALL_ID = "callId";
    /**
     * The exact int id passed to NotificationManager.notify() for this
     * notification. ReplyReceiver needs it to cancel the notification
     * after handling an inline reply — Android keeps the reply spinner
     * visible until the notification is cancelled/updated, so without
     * this id the spinner sticks forever (2026-12-02 bug: two SAIM
     * replies stuck on loading). Also used as the PendingIntent
     * requestCode so each message's Reply action targets its own
     * receiver intent (a per-conversation code let the newest
     * notification overwrite the older one's extras).
     */
    public static final String EXTRA_NOTIFY_ID = "notifyId";
    public static final String KEY_REPLY = "key_reply";
    /**
     * Poll interval: 1 SECOND (WhatsApp-style). The service polls the
     * panel inbox + incoming calls every 1s while it is running, so a
     * notification lands in the phone's bar within ~1s of the message
     * being sent — as long as the service is alive (app open or
     * backgrounded, foreground service running).
     *
     * TRADE-OFF (honest): 1s polling means ~2 HTTPS requests/second per
     * phone (inbox + calls) while the service runs — noticeable battery
     * use and server load vs the old 45s interval, and Android may still
     * throttle/kill a foreground service under heavy battery saving. It
     * does NOT give 1s delivery when the app is force-stopped or the
     * phone is off — only FCM push can wake a fully-closed app, and that
     * needs the user's Firebase project (google-services.json), which
     * does not exist yet. See the build report for per-state latency.
     */
    private static final long POLL_MS = 1 * 1000;
    private static final int FOREGROUND_ID = 1;

    private Handler handler;
    private HandlerThread thread;

    @Override
    public void onCreate() {
        super.onCreate();
        PanelApp.createChannels(this);
        startForeground(FOREGROUND_ID, buildServiceNotification());
        thread = new HandlerThread("whopx-notify");
        thread.start();
        handler = new Handler(thread.getLooper());
        handler.post(pollRunnable);
    }

    private final Runnable pollRunnable = new Runnable() {
        @Override public void run() {
            try { pollOnce(); } catch (Exception ignored) { }
            if (handler != null) handler.postDelayed(this, POLL_MS);
        }
    };

    private Notification buildServiceNotification() {
        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            b = new Notification.Builder(this, PanelApp.CHANNEL_SERVICE);
        } else {
            b = new Notification.Builder(this);
        }
        b.setContentTitle("A4CHAND V2")
                .setContentText("Listening for new messages")
                .setSmallIcon(R.mipmap.ic_launcher)
                .setOngoing(true);
        return b.build();
    }

    private void pollOnce() {
        if (!ApiClient.isLoggedIn(this)) return;
        pollIncomingCalls();
        // Panel inbox: {notifications:[{id, actorName, section, kind, title,
        // body, itemName, refType, refId, isRead, createdAt}], unreadCount}.
        // Unread inbox rows ARE the pending queue.
        ApiClient.Result r = ApiClient.get(this, "/api/notifications");
        if (!r.ok() || r.json == null) return;
        Set<String> seen = new HashSet<>(ApiClient.prefs(this)
                .getStringSet("seen_notif_ids", new HashSet<String>()));
        boolean changed = false;

        JSONArray notifs = r.json.optJSONArray("notifications");
        if (notifs != null) {
            for (int i = 0; i < notifs.length(); i++) {
                JSONObject n = notifs.optJSONObject(i);
                if (n == null) continue;
                String key = "n" + n.optLong("id", 0);
                if (seen.contains(key)) continue;
                seen.add(key);
                changed = true;
                if (n.optBoolean("isRead", false)) continue;
                String section = n.optString("section", "");
                String kind = n.optString("kind", "");
                if ("chat-v2".equals(section) && "chat_v2_message".equals(kind)) {
                    // refId is the conversation id; title = sender name,
                    // body = message preview.
                    String convId = String.valueOf(n.optLong("refId", 0));
                    if (!"0".equals(convId)) {
                        postChatNotification(n, convId);
                        // TICK RULE (2026-11-29): this system notification
                        // reaching the phone IS delivery — ack it so the
                        // sender's single tick becomes double grey. Without
                        // this, a message delivered to the bar while the
                        // app is closed would stay single-ticked forever.
                        // Best-effort: a failed ack just leaves the tick
                        // single until the user opens the chat.
                        try {
                            ApiClient.post(this, "/api/chat-v2/conversations/" + convId + "/delivered", new JSONObject());
                        } catch (Exception ignored) { }
                    }
                } else {
                    postFanoutNotification(n);
                }
            }
        }

        if (seen.size() > 200) {
            Set<String> trimmed = new HashSet<>();
            int skip = seen.size() - 200;
            for (String s : seen) { if (skip-- > 0) continue; trimmed.add(s); }
            seen = trimmed;
        }
        if (changed) ApiClient.prefs(this).edit().putStringSet("seen_notif_ids", seen).apply();
    }

    /**
     * Incoming calls: GET /api/chat-v2/calls/incoming returns only calls
     * ringing FOR ME. Each new one posts a high-priority incoming-call
     * notification (calls channel, ringtone) with Accept / Decline.
     * Accept: PATCH answered + open the panel's Chat V2 view, where the
     * WebRTC media runs (no native WebRTC engine is bundled in this APK).
     * Decline: PATCH declined.
     */
    private void pollIncomingCalls() {
        ApiClient.Result r = ApiClient.get(this, "/api/chat-v2/calls/incoming");
        if (!r.ok() || r.arr == null) return;
        Set<String> seen = new HashSet<>(ApiClient.prefs(this)
                .getStringSet("seen_call_ids", new HashSet<String>()));
        boolean changed = false;
        for (int i = 0; i < r.arr.length(); i++) {
            JSONObject c = r.arr.optJSONObject(i);
            if (c == null) continue;
            String key = "c" + c.optLong("id", 0);
            if (seen.contains(key)) continue;
            seen.add(key);
            changed = true;
            if (!c.optBoolean("ringing", false)) continue;
            postIncomingCall(c);
        }
        if (seen.size() > 100) {
            Set<String> trimmed = new HashSet<>();
            int skip = seen.size() - 100;
            for (String s : seen) { if (skip-- > 0) continue; trimmed.add(s); }
            seen = trimmed;
        }
        if (changed) ApiClient.prefs(this).edit()
                .putStringSet("seen_call_ids", seen).apply();
    }

    private void postIncomingCall(JSONObject c) {
        String callId = String.valueOf(c.optLong("id", 0));
        String from = c.optString("callerName", c.optString("caller", "Someone"));
        String kind = c.optString("kind", "audio");
        String convId = String.valueOf(c.optLong("conversationId", 0));
        int flags = PendingIntent.FLAG_UPDATE_CURRENT
                | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_IMMUTABLE : 0);
        int mutFlags = PendingIntent.FLAG_UPDATE_CURRENT
                | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);

        Intent acceptIntent = new Intent(this, ReplyReceiver.class);
        acceptIntent.setAction(ACTION_CALL_ACCEPT);
        acceptIntent.putExtra(EXTRA_CALL_ID, callId);
        acceptIntent.putExtra(EXTRA_CHAT_ID, convId);
        PendingIntent acceptPi = PendingIntent.getBroadcast(this,
                ("accept" + callId).hashCode(), acceptIntent, mutFlags);

        Intent declineIntent = new Intent(this, ReplyReceiver.class);
        declineIntent.setAction(ACTION_CALL_DECLINE);
        declineIntent.putExtra(EXTRA_CALL_ID, callId);
        declineIntent.putExtra(EXTRA_CHAT_ID, convId);
        PendingIntent declinePi = PendingIntent.getBroadcast(this,
                ("decline" + callId).hashCode(), declineIntent, mutFlags);

        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        open.putExtra(MainActivity.EXTRA_OPEN_URL, Config.BACKEND_URL + "/chat-v2/index.html");
        PendingIntent openPi = PendingIntent.getActivity(this,
                ("open" + callId).hashCode(), open, flags);

        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            b = new Notification.Builder(this, PanelApp.CHANNEL_CALLS);
        } else {
            b = new Notification.Builder(this);
        }
        b.setContentTitle("Incoming " + kind + " call")
                .setContentText(from + " is calling…")
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentIntent(openPi)
                .setAutoCancel(true)
                .setCategory(Notification.CATEGORY_CALL)
                .setPriority(Notification.PRIORITY_HIGH);
        // Caller DP as the large icon (2026-12-06).
        Bitmap callerIcon = downloadAvatar(c.optString("callerAvatar", ""));
        if (callerIcon != null) b.setLargeIcon(callerIcon);
        b.addAction(new Notification.Action.Builder(null, "Accept", acceptPi).build())
                .addAction(new Notification.Action.Builder(null, "Decline", declinePi).build());
        NotificationManager nm =
                (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) nm.notify(("call" + callId).hashCode(), b.build());
    }

    /** System notification for a Chat V2 message, with Reply / Mark as read. */
    private void postChatNotification(JSONObject n, String convId) {
        String from = n.optString("title", "A4CHAND V2");
        if (from.isEmpty()) from = n.optString("actorName", "A4CHAND V2");
        String body = n.optString("body", "");
        if (body.isEmpty()) body = "New message";
        // Sender DP (2026-12-06): the notification shows WHO messaged.
        String avatar = n.optString("actorAvatar", "");
        postNotification(PanelApp.CHANNEL_MSGS, convId,
                String.valueOf(n.optLong("id", 0)), from, body, true, null, avatar);
    }

    /**
     * Download a sender DP for use as the notification large icon.
     * Runs on the poll HandlerThread (already off the main thread), so a
     * short network fetch here is safe. Relative URLs (/uploads/...) are
     * resolved against the backend origin. Any failure returns null and
     * the notification falls back to the app icon — never throws.
     */
    private Bitmap downloadAvatar(String avatarUrl) {
        if (avatarUrl == null || avatarUrl.isEmpty()) return null;
        HttpURLConnection conn = null;
        InputStream in = null;
        try {
            String url = avatarUrl;
            if (url.startsWith("/")) url = Config.BACKEND_URL + url;
            conn = (HttpURLConnection) new URL(url).openConnection();
            conn.setConnectTimeout(4000);
            conn.setReadTimeout(4000);
            conn.setInstanceFollowRedirects(true);
            conn.connect();
            if (conn.getResponseCode() != HttpURLConnection.HTTP_OK) return null;
            in = conn.getInputStream();
            return BitmapFactory.decodeStream(in);
        } catch (Exception ignored) {
            return null;
        } finally {
            try { if (in != null) in.close(); } catch (Exception ignored) { }
            if (conn != null) conn.disconnect();
        }
    }

    /**
     * Pure routing decision for one inbox row, kept static so it can be
     * unit-tested on the JVM without Android: returns the channel id.
     * chat-v2 chat messages -> msgs channel; call rows -> calls channel;
     * everything else (admin/slots/editors/draft orders) -> admin channel.
     */
    static String routeChannel(String section, String kind) {
        if ("chat-v2".equals(section) && "chat_v2_message".equals(kind)) {
            return PanelApp.CHANNEL_MSGS;
        }
        if ("call".equals(kind) || "call".equals(section)) {
            return PanelApp.CHANNEL_CALLS;
        }
        if ("chat_v2_message".equals(kind)) {
            return PanelApp.CHANNEL_MSGS;
        }
        return PanelApp.CHANNEL_ADMIN;
    }

    /** True when the row is a Chat V2 message that gets Reply/Mark-as-read. */
    static boolean routeWithActions(String section, String kind) {
        return "chat_v2_message".equals(kind);
    }

    private void postFanoutNotification(JSONObject n) {
        String kind = n.optString("kind", "");
        String section = n.optString("section", "");
        String channel = routeChannel(section, kind);
        boolean withActions = routeWithActions(section, kind);
        String chatId = "";
        if (withActions) {
            // Reached only if the section/kind routing above missed it:
            // treat as a chat message (refId = conversation id).
            chatId = String.valueOf(n.optLong("refId", 0));
            if ("0".equals(chatId)) chatId = "";
        }
        String title = n.optString("title", "A4CHAND V2");
        String body = n.optString("body", "");
        if (body.isEmpty()) body = title;
        // Auto Editor campaign ready: tapping opens that campaign in Storage.
        String openUrl = null;
        if ("campaign-ready".equals(kind) && n.optLong("refId", 0) > 0) {
            openUrl = Config.BACKEND_URL + "/auto-editor-storage?campaign=" + n.optLong("refId", 0);
        }
        postNotification(channel, chatId,
                String.valueOf(n.optLong("id", 0)), title, body, withActions, openUrl,
                n.optString("actorAvatar", ""));
    }

    /**
     * The NotificationManager id for one posted notification. Pure and
     * static so it can be unit-tested on the JVM (RoutingTest). Must
     * stay identical to the id used in nm.notify() below — ReplyReceiver
     * cancels exactly this id after an inline reply, which is what
     * clears Android's reply spinner.
     */
    static int notifyIdFor(String title, String body, String chatId) {
        return (title + body + (chatId == null ? "" : chatId)).hashCode();
    }

    private void postNotification(String channel, String chatId, String notifId,
                                  String title, String body, boolean withActions, String openUrl,
                                  String avatarUrl) {
        final int notifyId = notifyIdFor(title, body, chatId);
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        if (openUrl != null && !openUrl.isEmpty()) {
            open.putExtra(MainActivity.EXTRA_OPEN_URL, openUrl);
        } else if (chatId != null && !chatId.isEmpty()) {
            open.putExtra(MainActivity.EXTRA_OPEN_URL, Config.BACKEND_URL + "/chat-v2/index.html");
        }
        PendingIntent openPi = PendingIntent.getActivity(this,
                (chatId == null ? 0 : chatId.hashCode()), open,
                PendingIntent.FLAG_UPDATE_CURRENT
                        | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_IMMUTABLE : 0));

        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            b = new Notification.Builder(this, channel);
        } else {
            b = new Notification.Builder(this);
        }
        b.setContentTitle(title)
                .setContentText(body)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentIntent(openPi)
                .setAutoCancel(true);

        // Sender DP as the large icon (2026-12-06): shows WHO messaged in
        // the phone bar. Null when the sender has no DP or the fetch
        // failed — the small app icon remains.
        Bitmap largeIcon = downloadAvatar(avatarUrl);
        if (largeIcon != null) b.setLargeIcon(largeIcon);

        if (withActions && chatId != null && !chatId.isEmpty()) {
            int flags = PendingIntent.FLAG_UPDATE_CURRENT
                    | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
            Intent replyIntent = new Intent(this, ReplyReceiver.class);
            replyIntent.setAction(ACTION_REPLY);
            replyIntent.putExtra(EXTRA_CHAT_ID, chatId);
            replyIntent.putExtra(EXTRA_NOTIF_ID, notifId);
            replyIntent.putExtra(EXTRA_NOTIFY_ID, notifyId);
            PendingIntent replyPi = PendingIntent.getBroadcast(this,
                    notifyId, replyIntent, flags);
            RemoteInput remoteInput = new RemoteInput.Builder(KEY_REPLY)
                    .setLabel("Type a reply…").build();
            Notification.Action replyAction = new Notification.Action.Builder(
                    null, "Reply", replyPi).addRemoteInput(remoteInput).build();
            Intent readIntent = new Intent(this, ReplyReceiver.class);
            readIntent.setAction(ACTION_READ);
            readIntent.putExtra(EXTRA_CHAT_ID, chatId);
            readIntent.putExtra(EXTRA_NOTIF_ID, notifId);
            readIntent.putExtra(EXTRA_NOTIFY_ID, notifyId);
            PendingIntent readPi = PendingIntent.getBroadcast(this,
                    notifyId + 1, readIntent, flags);
            Notification.Action readAction = new Notification.Action.Builder(
                    null, "Mark as read", readPi).build();
            b.addAction(replyAction).addAction(readAction);
        }

        NotificationManager nm =
                (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.notify(notifyId, b.build());
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        if (handler != null) handler.removeCallbacks(pollRunnable);
        if (thread != null) thread.quitSafely();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
