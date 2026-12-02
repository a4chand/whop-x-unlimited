package com.whopx.unlimited;

import android.app.Application;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;

/**
 * App entry: creates the notification channels and starts the background
 * notification service, so Chat V2 messages arrive as system
 * notifications even when the panel WebView is backgrounded.
 *
 * Channels: messages (high, new chats), calls (high, ringtone),
 * admin (default, admin/slots/editors/draft-order updates),
 * service (low, the quiet persistent foreground-service notice).
 *
 * No Firebase/FCM is bundled: there is no google-services.json — only
 * the user can create that from his own Google account (see the build
 * report). Fully-closed / force-stopped push therefore needs FCM later;
 * until then the foreground service polls while the app is alive.
 */
public class PanelApp extends Application {

    public static final String CHANNEL_MSGS = "whopx_unlimited_msgs";
    public static final String CHANNEL_CALLS = "whopx_unlimited_calls";
    public static final String CHANNEL_ADMIN = "whopx_unlimited_admin";
    public static final String CHANNEL_SERVICE = "whopx_unlimited_service";

    @Override
    public void onCreate() {
        super.onCreate();
        createChannels(this);
        try {
            Intent i = new Intent(this, NotifyService.class);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(i);
            } else {
                startService(i);
            }
        } catch (Exception ignored) { }
    }

    public static void createChannels(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm =
                (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        AudioAttributes attrs = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build();
        NotificationChannel msgs = new NotificationChannel(CHANNEL_MSGS,
                "Messages", NotificationManager.IMPORTANCE_HIGH);
        msgs.setDescription("New chat messages");
        Uri notifSound = RingtoneManager.getDefaultUri(
                RingtoneManager.TYPE_NOTIFICATION);
        if (notifSound != null) msgs.setSound(notifSound, attrs);
        nm.createNotificationChannel(msgs);
        NotificationChannel calls = new NotificationChannel(CHANNEL_CALLS,
                "Calls", NotificationManager.IMPORTANCE_HIGH);
        calls.setDescription("Incoming voice and video calls");
        Uri ringtone = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
        if (ringtone != null) calls.setSound(ringtone, attrs);
        nm.createNotificationChannel(calls);
        NotificationChannel admin = new NotificationChannel(CHANNEL_ADMIN,
                "Panel updates", NotificationManager.IMPORTANCE_DEFAULT);
        admin.setDescription("Admin announcements, slots, editors and order updates");
        nm.createNotificationChannel(admin);
        NotificationChannel svc = new NotificationChannel(CHANNEL_SERVICE,
                "Background service", NotificationManager.IMPORTANCE_LOW);
        svc.setDescription("Keeps message notifications working in the background");
        nm.createNotificationChannel(svc);
    }
}
