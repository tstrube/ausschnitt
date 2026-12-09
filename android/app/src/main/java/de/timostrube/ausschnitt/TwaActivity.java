package de.timostrube.ausschnitt;

import android.net.Uri;

import com.google.androidbrowserhelper.trusted.LauncherActivity;

/**
 * Opens the chosen server full screen in the browser. The launch URL marks
 * the visit as the app's (public/js/pwa.js), so the server's pages don't
 * offer the app inside it.
 */
public class TwaActivity extends LauncherActivity {
    @Override
    protected Uri getLaunchingUrl() {
        Uri fromIntent = getIntent().getData();
        if (fromIntent != null) return fromIntent;
        return Uri.parse(Server.get(this) + "/?app=android");
    }
}
