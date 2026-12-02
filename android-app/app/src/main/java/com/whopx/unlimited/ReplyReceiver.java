package com.whopx.unlimited;

import android.app.RemoteInput;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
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
 */
public class ReplyReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(final Context context, final Intent intent) {
        final String action = intent.getAction();
        final String chatId = intent.getStringExtra(NotifyService.EXTRA_CHAT_ID);
        final String notifId = intent.getStringExtra(NotifyService.EXTRA_NOTIF_ID);
        final String callId = intent.getStringExtra(NotifyService.EXTRA_CALL_ID);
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
                        if (text != null && text.toString().trim().length() > 0) {
                            sendReply(context, chatId, notifId, text.toString().trim());
                        }
                    } else if (NotifyService.ACTION_READ.equals(action)) {
                        markRead(context, chatId, notifId);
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

    private static void answerCall(Context ctx, String callId) {
        if (!ApiClient.isLoggedIn(ctx) || callId == null || callId.isEmpty()) return;
        try {
            JSONObject body = new JSONObject();
            body.put("status", "answered");
            ApiClient.patch(ctx, "/api/chat-v2/calls/" + callId, body);
            Intent i = new Intent(ctx, MainActivity.class);
            i.putExtra(MainActivity.EXTRA_OPEN_URL, Config.BACKEND_URL + "/chat");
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

    private static void sendReply(Context ctx, String convId, String notifId, String text) {
        if (!ApiClient.isLoggedIn(ctx)) return;
        try {
            long conv = Long.parseLong(convId);
            JSONObject body = new JSONObject();
            body.put("conversationId", conv);
            if (notifId != null && !notifId.isEmpty() && !"0".equals(notifId)) {
                try { body.put("notificationId", Long.parseLong(notifId)); }
                catch (Exception ignored) { }
            }
            body.put("body", text);
            ApiClient.post(ctx, "/api/chat-v2/messages/reply", body);
        } catch (Exception ignored) { }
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
