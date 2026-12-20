package app.evro.mobile;

import android.content.Context;
import android.location.Location;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

/**
 * Positions measured while the app itself may be closed, one per line:
 * time in ms, latitude, longitude, accuracy in m, speed in m/s, heading in degrees.
 * The last two stay empty where the phone did not measure them.
 */
final class PointLog {

    private static final Object LOCK = new Object();
    private static final int MOST_AT_ONCE = 512 * 1024;

    static final class Part {
        final String text;
        final long upTo;

        Part(String text, long upTo) {
            this.text = text;
            this.upTo = upTo;
        }
    }

    private PointLog() {}

    /** Left out of backups, because it says where someone drove. */
    private static File file(Context context) {
        return new File(context.getNoBackupFilesDir(), "points.csv");
    }

    static void add(Context context, Location l) throws IOException {
        String line = String.format(
            Locale.ROOT,
            "%d,%.6f,%.6f,%.1f,%s,%s\n",
            l.getTime(),
            l.getLatitude(),
            l.getLongitude(),
            l.hasAccuracy() ? l.getAccuracy() : 999f,
            l.hasSpeed() ? String.format(Locale.ROOT, "%.2f", l.getSpeed()) : "",
            l.hasBearing() ? String.format(Locale.ROOT, "%.0f", l.getBearing()) : ""
        );
        synchronized (LOCK) {
            try (FileOutputStream out = new FileOutputStream(file(context), true)) {
                out.write(line.getBytes(StandardCharsets.UTF_8));
            }
        }
    }

    /** The oldest positions, in whole lines. Nothing is removed until forget() is called. */
    static Part read(Context context) throws IOException {
        synchronized (LOCK) {
            File file = file(context);
            if (!file.exists()) return new Part("", 0);
            try (RandomAccessFile in = new RandomAccessFile(file, "r")) {
                byte[] bytes = new byte[(int) Math.min(MOST_AT_ONCE, in.length())];
                in.readFully(bytes);
                int end = bytes.length;
                while (end > 0 && bytes[end - 1] != '\n') end--;
                return new Part(new String(bytes, 0, end, StandardCharsets.UTF_8), end);
            }
        }
    }

    /** Removes what the app has taken over. Positions that were added since then stay. */
    static void forget(Context context, long upTo) throws IOException {
        synchronized (LOCK) {
            File file = file(context);
            if (upTo <= 0 || !file.exists()) return;
            byte[] rest;
            try (RandomAccessFile in = new RandomAccessFile(file, "r")) {
                rest = new byte[(int) Math.max(0, in.length() - upTo)];
                in.seek(Math.min(upTo, in.length()));
                in.readFully(rest);
            }
            File next = new File(file.getPath() + ".new");
            try (FileOutputStream out = new FileOutputStream(next)) {
                out.write(rest);
            }
            if (!next.renameTo(file)) throw new IOException("The list of positions could not be shortened.");
        }
    }
}
