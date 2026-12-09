package de.timostrube.ausschnitt;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;

/** The Ausschnitt server this app opens, as an origin ("https://host[:port]"). */
final class Server {
    private static final String PREFS = "server";
    private static final String KEY = "origin";

    private Server() {}

    static String get(Context context) {
        return prefs(context).getString(KEY, null);
    }

    static void set(Context context, String origin) {
        prefs(context).edit().putString(KEY, origin).apply();
    }

    /**
     * The origin of what was typed - "as.example.com", "https://as.example.com/settings" -
     * or null when it isn't an https address (the browser opens only https full screen).
     */
    static String parse(String input) {
        String text = input.trim();
        if (text.isEmpty()) return null;
        if (!text.contains("://")) text = "https://" + text;
        Uri uri = Uri.parse(text);
        if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null || uri.getHost().isEmpty()) return null;
        String origin = "https://" + uri.getHost().toLowerCase();
        return uri.getPort() > 0 && uri.getPort() != 443 ? origin + ":" + uri.getPort() : origin;
    }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }
}
