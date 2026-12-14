package de.timostrube.ausschnitt;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * The app's entry point: opens the saved server right away; otherwise - or
 * from the icon's "Change server" shortcut - asks for its address first and
 * checks that it's an Ausschnitt server that lists this app. An
 * ausschnitt:// link (a tap on an ntfy notification) opens that page of the
 * saved server.
 */
public class SetupActivity extends Activity {
    static final String ACTION_CHANGE_SERVER = "de.timostrube.ausschnitt.CHANGE_SERVER";

    private EditText address;
    private Button connect;
    private TextView message;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        String saved = Server.get(this);
        if (saved != null && !ACTION_CHANGE_SERVER.equals(getIntent().getAction())) {
            open(pageOf(saved, getIntent().getData()));
            return;
        }
        buildForm(saved);
    }

    // As a new task, like a launcher icon starts it: otherwise LauncherActivity
    // restarts itself in one, counts its first instance as a running app and
    // closes both without opening the browser.
    private void open(Uri page) {
        Intent intent = new Intent(this, TwaActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        if (page != null) intent.setData(page);
        startActivity(intent);
        finish();
    }

    /**
     * The https page an ausschnitt:// link names, or null for none - and for
     * one on another server, so a link from elsewhere can't open other sites
     * in the app.
     */
    static Uri pageOf(String origin, Uri link) {
        if (link == null || !"ausschnitt".equals(link.getScheme())) return null;
        String page = "https" + link.toString().substring("ausschnitt".length());
        String pageOrigin = Server.parse(page);
        if (pageOrigin == null || !pageOrigin.equals(origin)) return null;
        return Uri.parse(page);
    }

    private void buildForm(String saved) {
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setGravity(Gravity.CENTER_VERTICAL);
        layout.setBackgroundColor(Color.BLACK);
        int pad = dp(24);
        layout.setPadding(pad, pad, pad, pad);

        TextView title = new TextView(this);
        title.setText(R.string.app_name);
        title.setTextColor(Color.WHITE);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 28);
        layout.addView(title);

        TextView hint = new TextView(this);
        hint.setText("Address of your Ausschnitt server");
        hint.setTextColor(Color.LTGRAY);
        hint.setPadding(0, dp(16), 0, dp(8));
        layout.addView(hint);

        address = new EditText(this);
        address.setHint("https://ausschnitt.example.com");
        address.setTextColor(Color.WHITE);
        address.setHintTextColor(Color.GRAY);
        address.setSingleLine(true);
        address.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        address.setImeOptions(EditorInfo.IME_ACTION_GO);
        if (saved != null) address.setText(saved);
        address.setOnEditorActionListener((v, actionId, event) -> {
            check();
            return true;
        });
        layout.addView(address);

        connect = new Button(this);
        connect.setText("Connect");
        connect.setOnClickListener(v -> check());
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        params.topMargin = dp(16);
        layout.addView(connect, params);

        message = new TextView(this);
        message.setTextColor(Color.rgb(255, 120, 120));
        message.setPadding(0, dp(16), 0, 0);
        layout.addView(message);

        setContentView(layout);
    }

    private void check() {
        String origin = Server.parse(address.getText().toString());
        if (origin == null) {
            message.setText("Enter an https address, like https://ausschnitt.example.com");
            return;
        }
        connect.setEnabled(false);
        message.setText("");
        new Thread(() -> {
            String error = verify(origin);
            runOnUiThread(() -> {
                connect.setEnabled(true);
                if (error != null) {
                    message.setText(error);
                    return;
                }
                Server.set(this, origin);
                open(null);
            });
        }).start();
    }

    /** Null when the server lists this app in its assetlinks.json, else why not. */
    private String verify(String origin) {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(origin + "/.well-known/assetlinks.json").openConnection();
            connection.setConnectTimeout(10000);
            connection.setReadTimeout(10000);
            int status = connection.getResponseCode();
            if (status != 200) return "No Ausschnitt server found there (or it needs an update): HTTP " + status;
            ByteArrayOutputStream body = new ByteArrayOutputStream();
            try (InputStream in = connection.getInputStream()) {
                byte[] buffer = new byte[4096];
                for (int n; (n = in.read(buffer)) > 0 && body.size() < 65536; ) body.write(buffer, 0, n);
            }
            if (!body.toString("UTF-8").contains(getPackageName())) {
                return "This server doesn't list this app - it may need an update.";
            }
            return null;
        } catch (Exception e) {
            return "Couldn't reach the server: " + e.getMessage();
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private int dp(int value) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value, getResources().getDisplayMetrics()));
    }
}
