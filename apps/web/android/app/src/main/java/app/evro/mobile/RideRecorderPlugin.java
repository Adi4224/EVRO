package app.evro.mobile;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import android.view.WindowManager;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.IOException;
import java.util.HashSet;
import java.util.Set;

/** What the app can ask of the recorder. The other side is apps/web/src/services/native.ts. */
@CapacitorPlugin(
    name = "RideRecorder",
    permissions = {
        @Permission(alias = "location", strings = { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION }),
        @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS }),
        @Permission(alias = "activity", strings = { Manifest.permission.ACTIVITY_RECOGNITION }),
        @Permission(alias = "always", strings = { Manifest.permission.ACCESS_BACKGROUND_LOCATION })
    }
)
public class RideRecorderPlugin extends Plugin {

    /** Android allows asking for location "all the time" only after it was allowed at all. */
    private static final String[] IN_ORDER = { "location", "notifications", "activity", "always" };

    private final Set<String> asked = new HashSet<>();

    private boolean allowed(String alias) {
        if (alias.equals("notifications") && Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return true;
        return getPermissionState(alias) == PermissionState.GRANTED;
    }

    private JSObject state() {
        JSObject state = new JSObject();
        for (String alias : IN_ORDER) state.put(alias, allowed(alias));
        PowerManager power = getContext().getSystemService(PowerManager.class);
        state.put("battery", power.isIgnoringBatteryOptimizations(getContext().getPackageName()));
        return state;
    }

    @PluginMethod
    public void status(PluginCall call) {
        call.resolve(state());
    }

    /** Asks for everything that is still missing, one question after the other. */
    @PluginMethod
    public void allow(PluginCall call) {
        asked.clear();
        askNext(call);
    }

    private void askNext(PluginCall call) {
        for (String alias : IN_ORDER) {
            if (allowed(alias) || asked.contains(alias) || (alias.equals("always") && !allowed("location"))) continue;
            asked.add(alias);
            requestPermissionForAlias(alias, call, "answered");
            return;
        }
        JSObject state = state();
        if (allowed("always") && Boolean.FALSE.equals(state.getBool("battery"))) askToStayAwake();
        if (RideWatcher.isOn(getContext())) begin();
        call.resolve(state);
    }

    @PermissionCallback
    private void answered(PluginCall call) {
        askNext(call);
    }

    /** Many phones stop apps in the background to save power, which would cut rides short. */
    @SuppressLint("BatteryLife")
    private void askToStayAwake() {
        getActivity().startActivity(
            new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getContext().getPackageName()))
        );
    }

    /** Where a permission can still be given after it was refused twice. */
    @PluginMethod
    public void openSettings(PluginCall call) {
        getActivity().startActivity(
            new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getContext().getPackageName()))
        );
        call.resolve();
    }

    private void begin() {
        RideWatcher.set(getContext(), true);
        RideService.start(getContext());
    }

    @PluginMethod
    public void set(PluginCall call) {
        if (Boolean.TRUE.equals(call.getBoolean("on", false))) begin();
        else RideWatcher.set(getContext(), false);
        call.resolve();
    }

    @PluginMethod
    public void read(PluginCall call) {
        try {
            PointLog.Part part = PointLog.read(getContext());
            call.resolve(new JSObject().put("text", part.text).put("upTo", part.upTo));
        } catch (IOException e) {
            call.reject("The recorded positions could not be read.", e);
        }
    }

    @PluginMethod
    public void forget(PluginCall call) {
        try {
            PointLog.forget(getContext(), call.getLong("upTo", 0L));
            call.resolve();
        } catch (IOException e) {
            call.reject("The recorded positions could not be removed.", e);
        }
    }

    @PluginMethod
    public void keepScreenOn(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        getActivity().runOnUiThread(() -> {
            if (on) getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            call.resolve();
        });
    }
}
