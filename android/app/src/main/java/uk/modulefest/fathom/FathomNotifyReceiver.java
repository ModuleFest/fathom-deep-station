package uk.modulefest.fathom;

import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

import org.json.JSONArray;
import org.json.JSONObject;

/** Shows a Fathom reminder when its alarm goes off, and sets the alarms again after a restart or an app update. */
public class FathomNotifyReceiver extends BroadcastReceiver {
    static final String FIRE = "uk.modulefest.fathom.NOTIFY";

    @Override
    public void onReceive(Context ctx, Intent intent) {
        String action = intent.getAction();
        if (FIRE.equals(action)) show(ctx, intent);
        else if (Intent.ACTION_BOOT_COMPLETED.equals(action) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)
                || "android.intent.action.QUICKBOOT_POWERON".equals(action)) FathomNotifyPlugin.setAlarms(ctx);
    }

    private void show(Context ctx, Intent intent) {
        int id = intent.getIntExtra("id", 0);
        dropSaved(ctx, id);
        NotificationManagerCompat nm = NotificationManagerCompat.from(ctx);
        if (!nm.areNotificationsEnabled()) return;
        FathomNotifyPlugin.ensureChannel(ctx);

        int shown = ctx.getSystemService(NotificationManager.class).getActiveNotifications().length;
        Intent open = new Intent(ctx, MainActivity.class).setAction(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent tap = PendingIntent.getActivity(ctx, 8000 + id, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        String body = intent.getStringExtra("body");
        NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, FathomNotifyPlugin.CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_fathom)
                .setColor(0xFF3FD0C9)
                .setContentTitle(intent.getStringExtra("title"))
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setContentIntent(tap)
                .setAutoCancel(true)
                .setNumber(shown + 1)
                .setPriority(NotificationCompat.PRIORITY_DEFAULT);
        try { nm.notify(id, b.build()); } catch (SecurityException e) { /* permission withdrawn since the check above */ }
    }

    private void dropSaved(Context ctx, int id) {
        JSONArray old = FathomNotifyPlugin.savedItems(ctx), keep = new JSONArray();
        for (int i = 0; i < old.length(); i++) {
            JSONObject o = old.optJSONObject(i);
            if (o != null && o.optInt("id") != id) keep.put(o);
        }
        FathomNotifyPlugin.saveItems(ctx, keep);
    }
}
