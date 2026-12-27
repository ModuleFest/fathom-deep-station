package uk.modulefest.fathom;

import android.Manifest;
import android.app.AlarmManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Log;

import androidx.core.app.NotificationManagerCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Local reminders for Fathom (window.fathomNative.notify). No server: the game works out what to say and when
 * (notifPlan() in index.html) and hands the list over when the app goes to the background. Ported from BloomTide.
 *   state()             -> {state: 'granted'|'denied'|'prompt'}
 *   request()           -> {state}  (Android 13+ system dialog)
 *   schedule({items:[{id, at, title, body}]})  replaces everything still waiting; ids must be 1..MAX_ID
 *   clear()             -> cancels waiting alarms and removes shown reminders, which also clears the icon badge
 *   openSettings()      -> the phone's notification settings for Fathom
 * Alarms are inexact, so no exact-alarm permission is needed. FathomNotifyReceiver shows the reminders and sets the
 * alarms again after a restart or an app update.
 */
@CapacitorPlugin(name = "FathomNotify", permissions = { @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = "display") })
public class FathomNotifyPlugin extends Plugin {
    static final String TAG = "FathomNotify";
    static final String CHANNEL = "fathom_reminders";
    static final int MAX_ID = 20;
    private static final String PREFS = "fathom_notify";
    private static final String ITEMS = "items";

    @Override
    public void load() { ensureChannel(getContext()); }

    @PluginMethod
    public void state(PluginCall call) { answer(call, stateNow()); }

    @PluginMethod
    public void request(PluginCall call) {
        if (Build.VERSION.SDK_INT < 33 || getPermissionState("display") == PermissionState.GRANTED) { answer(call, stateNow()); return; }
        requestPermissionForAlias("display", call, "permissionAnswered");
    }

    @PermissionCallback
    private void permissionAnswered(PluginCall call) {
        // After a refusal always report 'denied', so the game points to the phone's settings instead of asking again.
        answer(call, "granted".equals(stateNow()) ? "granted" : "denied");
    }

    @PluginMethod
    public void schedule(PluginCall call) {
        Context ctx = getContext();
        cancelAlarms(ctx);
        JSONArray keep = new JSONArray();
        JSArray items = call.getArray("items", new JSArray());
        long now = System.currentTimeMillis();
        for (int i = 0; i < items.length(); i++) {
            JSONObject o = items.optJSONObject(i);
            if (o == null || o.optLong("at") <= now || o.optString("body").isEmpty()) continue;
            int id = o.optInt("id");
            if (id < 1 || id > MAX_ID) { Log.w(TAG, "id out of range: " + id); continue; }
            keep.put(o);
        }
        saveItems(ctx, keep);
        setAlarms(ctx);
        JSObject r = new JSObject();
        r.put("count", keep.length());
        call.resolve(r);
    }

    @PluginMethod
    public void clear(PluginCall call) {
        Context ctx = getContext();
        cancelAlarms(ctx);
        saveItems(ctx, new JSONArray());
        NotificationManagerCompat nm = NotificationManagerCompat.from(ctx);
        for (int id = 1; id <= MAX_ID; id++) nm.cancel(id);
        call.resolve();
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        Context ctx = getContext();
        try {
            ctx.startActivity(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, ctx.getPackageName()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        } catch (ActivityNotFoundException e) {
            ctx.startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + ctx.getPackageName()))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        }
        call.resolve();
    }

    private String stateNow() {
        boolean on = NotificationManagerCompat.from(getContext()).areNotificationsEnabled();
        if (Build.VERSION.SDK_INT < 33) return on ? "granted" : "denied";
        PermissionState s = getPermissionState("display");
        if (s == PermissionState.GRANTED) return on ? "granted" : "denied";
        return s == PermissionState.DENIED ? "denied" : "prompt";
    }

    private static void answer(PluginCall call, String state) {
        JSObject r = new JSObject();
        r.put("state", state);
        call.resolve(r);
    }

    // ---------- shared with FathomNotifyReceiver ----------
    static void ensureChannel(Context ctx) {
        NotificationChannel ch = new NotificationChannel(CHANNEL, "Reminders", NotificationManager.IMPORTANCE_DEFAULT);
        ch.setDescription("Daily rewards, events and seasons");
        ch.setShowBadge(true);
        ctx.getSystemService(NotificationManager.class).createNotificationChannel(ch);
    }

    static JSONArray savedItems(Context ctx) {
        try { return new JSONArray(prefs(ctx).getString(ITEMS, "[]")); } catch (JSONException e) { return new JSONArray(); }
    }

    static void saveItems(Context ctx, JSONArray items) { prefs(ctx).edit().putString(ITEMS, items.toString()).apply(); }

    /** Sets one alarm per saved reminder that is still in the future. */
    static void setAlarms(Context ctx) {
        AlarmManager am = ctx.getSystemService(AlarmManager.class);
        JSONArray items = savedItems(ctx);
        long now = System.currentTimeMillis();
        for (int i = 0; i < items.length(); i++) {
            JSONObject o = items.optJSONObject(i);
            if (o == null || o.optLong("at") <= now) continue;
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, o.optLong("at"), alarmIntent(ctx, o.optInt("id"), o));
        }
    }

    private static void cancelAlarms(Context ctx) {
        AlarmManager am = ctx.getSystemService(AlarmManager.class);
        for (int id = 1; id <= MAX_ID; id++) am.cancel(alarmIntent(ctx, id, null));
    }

    private static PendingIntent alarmIntent(Context ctx, int id, JSONObject o) {
        Intent i = new Intent(ctx, FathomNotifyReceiver.class).setAction(FathomNotifyReceiver.FIRE).putExtra("id", id);
        if (o != null) i.putExtra("title", o.optString("title")).putExtra("body", o.optString("body"));
        return PendingIntent.getBroadcast(ctx, 7000 + id, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static SharedPreferences prefs(Context ctx) { return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE); }
}
