package com.whopx.unlimited;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.RemoteInput;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;

import org.json.JSONObject;

/**
 * Handles the Reply / Mark as read actions on message notifications posted
 * by NotifyService, plus Accept / Decline on call notifications. Runs on
 * a background thread and calls the panel API with the bridged panel
 * login token — no need to open the app.
 *
 * Reply: POST /api/chat-v2/messages/reply {conversationId, notificationId,
 * body} — the panel marks the notification read and fans the reply out
 * exactly like a normal send.
 * Mark as read: POST /api/notifications/:id/read + POST
 * /api/chat-v2/conversations/:id/read.
 * Accept call: PATCH /api/chat-v2/calls/:id {status:"answered"} then open
 * the panel's Chat view, where the WebRTC media runs.
 * Decline call: PATCH /api/chat-v2/calls/:id {status:"declined"}.
 *
 * REPLY-SPINNER RULE (2026-12-02, the stuck-loading bug): Android keeps
 * the inline-reply spinner visible until the app CANCELS or updates
 * that notification. The old code only POSTed to the server and never
 * cancelled anything — so every notification-bar reply left the spinner
 * stuck forever, even when the reply had actually been sent. Now the
 * notification is ALWAYS cancelled in a finally block (success or
 * failure), and a failed reply posts a "could not be sent" notice that
 * opens Chat V2 so the user can resend from the app.
 */
public class ReplyReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(final Context context, final Intent intent) {
        final String action = intent.getAction();
        final String chatId = intent.getStringExtra(NotifyService.EXTRA_CHAT_ID);
        final String notifId = intent.getStringExtra(NotifyService.EXTRA_NOTIF_ID);
        final String callId = intent.getStringExtra(NotifyService.EXTRA_CALL_ID);
        final int notifyId = intent.getIntExtra(NotifyService.EXTRA_NOTIFY_ID, 0);
        // Call actions carry a call id (chat id may be "0" for group calls).
        if ((chatId == null || chatId.isEmpty())
                && !NotifyService.ACTION_CALL_ACCEPT.equals(action)
                && !NotifyService.ACTION_CALL_DECLINE.equals(action)) return;
        final PendingResult result = goAsync();
        new Thread(new Runnable() {
            @Override public void run() {
                try {
                    if (NotifyService.ACTION_REPLY.equals(action)) {
                        Bundle b = RemoteInput.getResultsFromIntent(intent);
                        CharSequence text = b != null
                                ? b.getCharSequence(NotifyService.KEY_REPLY) : null;
                        boolean ok = false;
                        try {
                            if (text != null && text.toString().trim().length() > 0) {
                                ok = sendReply(context, chatId, notifId, text.toString().trim());
                            } else {
                                // Empty reply: nothing to send, treat as handled.
                                ok = true;
                            }
                        } finally {
                            // ALWAYS dismiss the notification — this is what
                            // clears Android's reply spinner, success or not.
                            cancelNotif(context, notifyId);
                        }
                        if (!ok) postReplyFailed(context, chatId);
                    } else if (NotifyService.ACTION_READ.equals(action)) {
                        try {
                            markRead(context, chatId, notifId);
                        } finally {
                            cancelNotif(context, notifyId);
                        }
                    } else if (NotifyService.ACTION_CALL_ACCEPT.equals(action)) {
                        answerCall(context, callId);
                    } else if (NotifyService.ACTION_CALL_DECLINE.equals(action)) {
                        declineCall(context, callId);
                    }
                } catch (Exception ignored) {
                } finally {
                    result.finish();
                }
            }
        }).start();
    }

    /** Dismiss one posted notification (clears the inline-reply spinner). */
    private static void cancelNotif(Context ctx, int notifyId) {
        if (notifyId == 0) return;
        try {
            NotificationManager nm = (NotificationManager)
                    ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel(notifyId);
        } catch (Exception ignored) { }
    }

    /**
     * Fallback when a notification-bar reply could NOT be sent (logged
     * out, no network, server error): tell the user and let them tap to
     * open Chat V2 home and resend from the app.
     */
    private static void postReplyFailed(Context ctx, String chatId) {
        try {
            Intent open = new Intent(ctx, MainActivity.class);
            open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            open.putExtra(MainActivity.EXTRA_OPEN_URL,
                    Config.BACKEND_URL + "/chat-v2/index.html");
            int flags = PendingIntent.FLAG_UPDATE_CURRENT
                    | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_IMMUTABLE : 0);
            PendingIntent openPi = PendingIntent.getActivity(ctx,
                    ("replyfail" + (chatId == null ? "" : chatId)).hashCode(),
                    open, flags);
            Notification.Builder b;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                b = new Notification.Builder(ctx, PanelApp.CHANNEL_MSGS);
            } else {
                b = new Notification.Builder(ctx);
            }
            b.setContentTitle("WHOP X UNLIMITED $ Chat V2")
                    .setContentText("Reply could not be sent — tap to open Chat V2 and resend.")
                    .setSmallIcon(R.mipmap.ic_launcher)
                    .setContentIntent(openPi)
                    .setAutoCancel(true);
            NotificationManager nm = (NotificationManager)
                    ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.notify(("replyfail" + (chatId == null ? "" : chatId)).hashCode(),
                        b.build());
            }
        } catch (Exception ignored) { }
    }

    private static void answerCall(Context ctx, String callId) {
        if (!ApiClient.isLoggedIn(ctx) || callId == null || callId.isEmpty()) return;
        try {
            JSONObject body = new JSONObject();
            body.put("status", "answered");
            ApiClient.patch(ctx, "/api/chat-v2/calls/" + callId, body);
            Intent i = new Intent(ctx, MainActivity.class);
            i.putExtra(MainActivity.EXTRA_OPEN_URL, Config.BACKEND_URL + "/chat-v2/index.html");
            i.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            ctx.startActivity(i);
        } catch (Exception ignored) { }
    }

    private static void declineCall(Context ctx, String callId) {
        if (!ApiClient.isLoggedIn(ctx) || callId == null || callId.isEmpty()) return;
        try {
            JSONObject body = new JSONObject();
            body.put("status", "declined");
            ApiClient.patch(ctx, "/api/chat-v2/calls/" + callId, body);
        } catch (Exception ignored) { }
    }

    /** POSTs the reply; returns true only when the server accepted it (2xx). */
    private static boolean sendReply(Context ctx, String convId, String notifId, String text) {
        if (!ApiClient.isLoggedIn(ctx)) return false;
        try {
            long conv = Long.parseLong(convId);
            JSONObject body = new JSONObject();
            body.put("conversationId", conv);
            if (notifId != null && !notifId.isEmpty() && !"0".equals(notifId)) {
                try { body.put("notificationId", Long.parseLong(notifId)); }
                catch (Exception ignored) { }
            }
            body.put("body", text);
            ApiClient.Result r = ApiClient.post(ctx, "/api/chat-v2/messages/reply", body);
            return r != null && r.ok();
        } catch (Exception ignored) {
            return false;
        }
    }

    private static void markRead(Context ctx, String convId, String notifId) {
        if (!ApiClient.isLoggedIn(ctx)) return;
        try {
            if (notifId != null && !notifId.isEmpty() && !"0".equals(notifId)) {
                ApiClient.post(ctx, "/api/notifications/" + notifId + "/read",
                        new JSONObject());
            }
            ApiClient.post(ctx,
                    "/api/chat-v2/conversations/" + convId + "/read",
                    new JSONObject());
        } catch (Exception ignored) { }
    }
}
