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

        if (failures > 0) {
            System.out.println(failures + " FAILURES");
            System.exit(1);
        }
        System.out.println("ALL ROUTING CHECKS PASSED");
    }
}
