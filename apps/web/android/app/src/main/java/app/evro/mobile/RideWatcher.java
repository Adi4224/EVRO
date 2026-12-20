package app.evro.mobile;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.util.Log;
import androidx.core.content.ContextCompat;
import com.google.android.gms.location.ActivityRecognition;
import com.google.android.gms.location.ActivityTransition;
import com.google.android.gms.location.ActivityTransitionEvent;
import com.google.android.gms.location.ActivityTransitionRequest;
import com.google.android.gms.location.ActivityTransitionResult;
import com.google.android.gms.location.DetectedActivity;
import java.util.ArrayList;
import java.util.List;

/**
 * Starts recording when the phone notices that it is in a moving vehicle, also
 * while the app is closed. The phone does this with its motion sensors, so GPS
 * stays off until then.
 */
public class RideWatcher extends BroadcastReceiver {

    private static final String MOVED = "app.evro.mobile.MOVED";

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent.getAction();
        if (MOVED.equals(action)) {
            ActivityTransitionResult result = ActivityTransitionResult.extractResult(intent);
            if (result == null) return;
            for (ActivityTransitionEvent event : result.getTransitionEvents()) {
                if (event.getTransitionType() == ActivityTransition.ACTIVITY_TRANSITION_ENTER) RideService.startWhileClosed(context);
            }
        } else if (Intent.ACTION_BOOT_COMPLETED.equals(action) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            // The phone forgets what it was asked to watch for when it restarts.
            if (isOn(context)) watch(context);
        }
    }

    private static SharedPreferences saved(Context context) {
        return context.getSharedPreferences("rides", Context.MODE_PRIVATE);
    }

    static boolean isOn(Context context) {
        return saved(context).getBoolean("on", false);
    }

    static void set(Context context, boolean on) {
        saved(context).edit().putBoolean("on", on).apply();
        if (on) {
            watch(context);
        } else {
            unwatch(context);
            context.stopService(new Intent(context, RideService.class));
        }
    }

    static boolean has(Context context, String permission) {
        return ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED;
    }

    @SuppressLint("MissingPermission")
    private static void watch(Context context) {
        if (!has(context, Manifest.permission.ACTIVITY_RECOGNITION)) return;
        List<ActivityTransition> wanted = new ArrayList<>();
        // A motorbike in slow traffic is sometimes taken for a bicycle. A ride on a real one is sorted out later.
        for (int activity : new int[] { DetectedActivity.IN_VEHICLE, DetectedActivity.ON_BICYCLE }) {
            wanted.add(
                new ActivityTransition.Builder()
                    .setActivityType(activity)
                    .setActivityTransition(ActivityTransition.ACTIVITY_TRANSITION_ENTER)
                    .build()
            );
        }
        ActivityRecognition.getClient(context)
            .requestActivityTransitionUpdates(new ActivityTransitionRequest(wanted), pending(context))
            .addOnFailureListener((e) -> Log.w("EVRO", "Rides cannot start by themselves", e));
    }

    @SuppressLint("MissingPermission")
    private static void unwatch(Context context) {
        if (!has(context, Manifest.permission.ACTIVITY_RECOGNITION)) return;
        ActivityRecognition.getClient(context).removeActivityTransitionUpdates(pending(context));
    }

    private static PendingIntent pending(Context context) {
        Intent intent = new Intent(context, RideWatcher.class).setAction(MOVED);
        // The result is written into this intent, so it has to be changeable.
        return PendingIntent.getBroadcast(context, 1, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_MUTABLE);
    }
}
