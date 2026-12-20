package app.evro.mobile;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;
import androidx.core.location.LocationCompat;
import com.google.android.gms.location.FusedLocationProviderClient;
import com.google.android.gms.location.LocationCallback;
import com.google.android.gms.location.LocationRequest;
import com.google.android.gms.location.LocationResult;
import com.google.android.gms.location.LocationServices;
import com.google.android.gms.location.Priority;
import java.io.IOException;

/**
 * Measures the position once a second and writes it down, for as long as the
 * vehicle drives now and then. A notification is visible all that time. Where a
 * ride begins and ends is decided later by the same code as on the web.
 */
public class RideService extends Service {

    private static final String CHANNEL = "rides";
    private static final String STOP = "app.evro.mobile.STOP";
    private static final int NOTIFICATION = 1;
    /** Longer than the eight minutes after which the app calls a ride over. */
    private static final long QUIET_MS = 10 * 60_000;
    private static final float DRIVING_MPS = 2.5f;

    private final Handler timer = new Handler(Looper.getMainLooper());
    private FusedLocationProviderClient client;
    private LocationCallback callback;
    private long lastDriven;
    /** Since the first clear movement. Until then the notification does not claim that there is a ride. */
    private boolean driving;

    /** Android ends the app with an error if recording starts in the background without location "all the time". */
    static void startWhileClosed(Context context) {
        if (RideWatcher.has(context, Manifest.permission.ACCESS_BACKGROUND_LOCATION)) start(context);
    }

    static void start(Context context) {
        if (!RideWatcher.isOn(context) || !RideWatcher.has(context, Manifest.permission.ACCESS_FINE_LOCATION)) return;
        try {
            ContextCompat.startForegroundService(context, new Intent(context, RideService.class));
        } catch (IllegalStateException e) {
            // Android refuses this when the app was closed again a moment ago.
            Log.w("EVRO", "Recording could not start in the background", e);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        try {
            ServiceCompat.startForeground(this, NOTIFICATION, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
        } catch (IllegalStateException | SecurityException e) {
            Log.w("EVRO", "Recording is not allowed right now", e);
            stopSelf();
            return START_NOT_STICKY;
        }
        if ((intent != null && STOP.equals(intent.getAction())) || !RideWatcher.isOn(this)) {
            stopSelf();
            return START_NOT_STICKY;
        }
        lastDriven = SystemClock.elapsedRealtime();
        if (callback == null) measure();
        return START_STICKY;
    }

    @SuppressLint("MissingPermission")
    private void measure() {
        callback = new LocationCallback() {
            @Override
            public void onLocationResult(LocationResult result) {
                for (Location l : result.getLocations()) keep(l);
            }
        };
        client = LocationServices.getFusedLocationProviderClient(this);
        LocationRequest request = new LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 1000).setMinUpdateIntervalMillis(900).build();
        client.requestLocationUpdates(request, callback, Looper.getMainLooper());
        timer.postDelayed(this::stopWhenQuiet, 60_000);
    }

    private void keep(Location l) {
        // Positions from an app that pretends to be elsewhere are not measurements.
        if (LocationCompat.isMock(l)) return;
        if (l.hasSpeed() && l.getSpeed() >= DRIVING_MPS) {
            lastDriven = SystemClock.elapsedRealtime();
            if (!driving) {
                driving = true;
                getSystemService(NotificationManager.class).notify(NOTIFICATION, notification());
            }
        }
        try {
            PointLog.add(this, l);
        } catch (IOException e) {
            Log.w("EVRO", "A position could not be saved", e);
        }
    }

    /** Looks at the clock instead of waiting for a position, because there are none in a basement. */
    private void stopWhenQuiet() {
        if (SystemClock.elapsedRealtime() - lastDriven > QUIET_MS) stopSelf();
        else timer.postDelayed(this::stopWhenQuiet, 60_000);
    }

    private Notification notification() {
        NotificationChannel channel = new NotificationChannel(CHANNEL, getString(R.string.rides_channel), NotificationManager.IMPORTANCE_LOW);
        getSystemService(NotificationManager.class).createNotificationChannel(channel);
        PendingIntent open = PendingIntent.getActivity(this, 2, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop = PendingIntent.getService(this, 3, new Intent(this, RideService.class).setAction(STOP), PendingIntent.FLAG_IMMUTABLE);
        return new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_ride)
            .setContentTitle(getString(driving ? R.string.rides_title : R.string.rides_waiting))
            .setContentText(getString(R.string.rides_text))
            .setContentIntent(open)
            .addAction(0, getString(R.string.rides_stop), stop)
            .setOngoing(true)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .build();
    }

    @Override
    public void onDestroy() {
        timer.removeCallbacksAndMessages(null);
        if (callback != null) client.removeLocationUpdates(callback);
        callback = null;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
