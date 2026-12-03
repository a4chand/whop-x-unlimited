package com.whopx.unlimited;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * JVM unit-style check for NotifyService's routing decision (the pure
 * static part — no Android runtime needed). Run after the APK build:
 *   javac -cp <android.jar>:<build/classes> -d <build/test-classes> RoutingTest.java
 *   java  -cp <android.jar>:<build/classes>:<build/test-classes> \
 *         com.whopx.unlimited.RoutingTest
 * Exits non-zero on any failure. Does NOT test on a device: polling,
 * token bridging, and actual notification delivery need a phone.
 */
public class RoutingTest {

    private static int failures = 0;

    private static void check(String name, Object got, Object want) {
        if (want.equals(got)) {
            System.out.println("PASS " + name + " -> " + got);
        } else {
            failures++;
            System.out.println("FAIL " + name + " -> got " + got + ", want " + want);
        }
    }

    public static void main(String[] args) throws Exception {
        // Direct routing checks (section, kind) -> channel / actions.
        check("chat msg channel",
                NotifyService.routeChannel("chat-v2", "chat_v2_message"),
                PanelApp.CHANNEL_MSGS);
        check("chat msg actions",
                NotifyService.routeWithActions("chat-v2", "chat_v2_message"), true);
        check("admin channel",
                NotifyService.routeChannel("admin", "order_update"),
                PanelApp.CHANNEL_ADMIN);
        check("admin actions",
                NotifyService.routeWithActions("admin", "order_update"), false);
        check("slots channel",
                NotifyService.routeChannel("slots", "slot_update"),
                PanelApp.CHANNEL_ADMIN);
        check("editors channel",
                NotifyService.routeChannel("editors", "editor_added"),
                PanelApp.CHANNEL_ADMIN);
        check("draft order channel",
                NotifyService.routeChannel("orders", "draft_order"),
                PanelApp.CHANNEL_ADMIN);
        check("call channel",
                NotifyService.routeChannel("chat-v2", "call"),
                PanelApp.CHANNEL_CALLS);
        check("call actions",
                NotifyService.routeWithActions("chat-v2", "call"), false);
        check("chat msg w/o section channel",
                NotifyService.routeChannel("", "chat_v2_message"),
                PanelApp.CHANNEL_MSGS);
        check("chat msg w/o section actions",
                NotifyService.routeWithActions("", "chat_v2_message"), true);

        // Reply-spinner fix (2026-12-02): the id ReplyReceiver cancels
        // must be exactly the id NotifyService posted with, and unique
        // per message so each notification's Reply targets its own intent.
        check("notifyId deterministic",
                NotifyService.notifyIdFor("SAIM", "hi", "42"),
                NotifyService.notifyIdFor("SAIM", "hi", "42"));
        check("notifyId differs per message",
                NotifyService.notifyIdFor("SAIM", "hi", "42")
                        != NotifyService.notifyIdFor("SAIM", "jiiii", "42"), true);
        check("notifyId differs per chat",
                NotifyService.notifyIdFor("SAIM", "hi", "42")
                        != NotifyService.notifyIdFor("SAIM", "hi", "43"), true);
        check("notifyId matches notify() id formula",
                NotifyService.notifyIdFor("SAIM", "hi", "42"),
                ("SAIM" + "hi" + "42").hashCode());
        check("notifyId null chatId safe",
                NotifyService.notifyIdFor("SAIM", "hi", null),
                ("SAIM" + "hi").hashCode());

        // Sample panel inbox payload -> same routing the service applies.
        String payload = "{"
                + "\"unreadCount\":3,"
                + "\"notifications\":["
                + "{\"id\":101,\"actorName\":\"Aymen\",\"section\":\"chat-v2\","
                + "\"kind\":\"chat_v2_message\",\"title\":\"Aymen\","
                + "\"body\":\"salam, order ready hai\",\"refType\":\"conversation\","
                + "\"refId\":42,\"isRead\":false},"
                + "{\"id\":102,\"section\":\"admin\",\"kind\":\"announcement\","
                + "\"title\":\"Admin\",\"body\":\"New slot added\",\"refId\":0,"
                + "\"isRead\":false},"
                + "{\"id\":103,\"section\":\"slots\",\"kind\":\"slot_update\","
                + "\"title\":\"Slots\",\"body\":\"Slot price changed\",\"refId\":7,"
                + "\"isRead\":true}"
                + "]}";
        JSONObject root = new JSONObject(payload);
        JSONArray notifs = root.optJSONArray("notifications");
        check("payload count", notifs.length(), 3);
        check("payload row 1 channel",
                NotifyService.routeChannel(
                        notifs.getJSONObject(0).optString("section", ""),
                        notifs.getJSONObject(0).optString("kind", "")),
                PanelApp.CHANNEL_MSGS);
        check("payload row 1 title is sender",
                notifs.getJSONObject(0).optString("title", ""), "Aymen");
        check("payload row 1 body is preview",
                notifs.getJSONObject(0).optString("body", ""),
                "salam, order ready hai");
        check("payload row 1 refId is conversation",
                notifs.getJSONObject(0).optLong("refId", 0), 42L);
        check("payload row 2 channel",
                NotifyService.routeChannel(
                        notifs.getJSONObject(1).optString("section", ""),
                        notifs.getJSONObject(1).optString("kind", "")),
                PanelApp.CHANNEL_ADMIN);
        check("payload row 3 is read (skipped by service)",
                notifs.getJSONObject(2).optBoolean("isRead", false), true);

        // NOTIF-404 GUARD (2026-12-03, 1.14): purana /chat -> Chat V2.
        check("normalize old /chat",
                MainActivity.normalizeOpenUrl(
                        "https://whop-x-unlimited-production.up.railway.app/chat"),
                "https://whop-x-unlimited-production.up.railway.app/chat-v2/index.html");
        check("normalize old /chat/ with trailing slash",
                MainActivity.normalizeOpenUrl(
                        "https://whop-x-unlimited-production.up.railway.app/chat/"),
                "https://whop-x-unlimited-production.up.railway.app/chat-v2/index.html");
        check("normalize old /chat with query",
                MainActivity.normalizeOpenUrl(
                        "https://whop-x-unlimited-production.up.railway.app/chat?x=1"),
                "https://whop-x-unlimited-production.up.railway.app/chat-v2/index.html");
        check("normalize keeps /chat-v2",
                MainActivity.normalizeOpenUrl(
                        "https://whop-x-unlimited-production.up.railway.app/chat-v2/index.html"),
                "https://whop-x-unlimited-production.up.railway.app/chat-v2/index.html");
        check("normalize keeps panel home",
                MainActivity.normalizeOpenUrl(
                        "https://whop-x-unlimited-production.up.railway.app/"),
                "https://whop-x-unlimited-production.up.railway.app/");
        check("normalize keeps /slots",
                MainActivity.normalizeOpenUrl(
                        "https://whop-x-unlimited-production.up.railway.app/slots"),
                "https://whop-x-unlimited-production.up.railway.app/slots");
        check("normalize null stays null",
                String.valueOf(MainActivity.normalizeOpenUrl(null)), "null");
        check("normalize empty stays empty",
                MainActivity.normalizeOpenUrl(""), "");

        if (failures > 0) {
            System.out.println(failures + " FAILURES");
            System.exit(1);
        }
        System.out.println("ALL ROUTING CHECKS PASSED");
    }
}
