package com.kryzen.chat;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Iterator;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/**
 * Phase 37.2 — save image/video into the phone Gallery.
 *
 * Streams the file (no whole-file memory load, so large videos are fine)
 * into MediaStore: Pictures/Kronizen for images, Movies/Kronizen for
 * videos. Android 10+ needs no storage permission for MediaStore inserts;
 * Android 9 and below ask WRITE_EXTERNAL_STORAGE (maxSdkVersion 28 in the
 * manifest) and the file is media-scanned so Gallery shows it at once.
 * In-repo plugin: no third-party dependency, no cost. Lands with the
 * next APK rebuild; older APKs use the web share/download path.
 */
@CapacitorPlugin(
    name = "KronizenGallery",
    permissions = {
        @Permission(alias = "storage", strings = { Manifest.permission.WRITE_EXTERNAL_STORAGE })
    }
)
public class KronizenGalleryPlugin extends Plugin {

    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    @PluginMethod
    public void save(PluginCall call) {
        String mime = call.getString("mime", "");
        if (mime == null || (!mime.startsWith("image/") && !mime.startsWith("video/"))) {
            call.reject("Only images and videos can be saved to the gallery");
            return;
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q
                && getPermissionState("storage") != PermissionState.GRANTED) {
            requestPermissionForAlias("storage", call, "storagePermissionCallback");
            return;
        }
        doSave(call);
    }

    @PermissionCallback
    private void storagePermissionCallback(PluginCall call) {
        if (getPermissionState("storage") == PermissionState.GRANTED) {
            doSave(call);
        } else {
            call.reject("Storage permission denied — cannot save to gallery");
        }
    }

    private void doSave(PluginCall call) {
        String url = call.getString("url");
        String mime = call.getString("mime", "application/octet-stream");
        String filename = sanitize(call.getString("filename", "kronizen-media"));
        JSONObject headers = call.getObject("headers");
        if (url == null || url.isEmpty()) {
            call.reject("Nothing to save");
            return;
        }
        boolean isVideo = mime.startsWith("video/");
        executor.execute(() -> {
            HttpURLConnection conn = null;
            Uri itemUri = null;
            File legacyFile = null;
            try {
                conn = (HttpURLConnection) new URL(url).openConnection();
                conn.setConnectTimeout(30000);
                conn.setReadTimeout(60000);
                conn.setInstanceFollowRedirects(true);
                if (headers != null) {
                    Iterator<String> keys = headers.keys();
                    while (keys.hasNext()) {
                        String k = keys.next();
                        conn.setRequestProperty(k, headers.optString(k));
                    }
                }
                int code = conn.getResponseCode();
                if (code < 200 || code >= 300) {
                    throw new Exception("Download failed (" + code + ")");
                }
                long total = conn.getContentLengthLong();
                OutputStream out;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentResolver resolver = getContext().getContentResolver();
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.MediaColumns.DISPLAY_NAME, filename);
                    values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
                    values.put(
                        MediaStore.MediaColumns.RELATIVE_PATH,
                        (isVideo ? Environment.DIRECTORY_MOVIES : Environment.DIRECTORY_PICTURES)
                            + "/Kronizen"
                    );
                    values.put(MediaStore.MediaColumns.IS_PENDING, 1);
                    Uri collection = isVideo
                        ? MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
                        : MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
                    itemUri = resolver.insert(collection, values);
                    if (itemUri == null) throw new Exception("Gallery refused the file");
                    out = resolver.openOutputStream(itemUri);
                } else {
                    File dir = new File(
                        Environment.getExternalStoragePublicDirectory(
                            isVideo ? Environment.DIRECTORY_MOVIES : Environment.DIRECTORY_PICTURES
                        ),
                        "Kronizen"
                    );
                    if (!dir.exists() && !dir.mkdirs()) {
                        throw new Exception("Could not create Kronizen folder");
                    }
                    legacyFile = uniqueFile(dir, filename);
                    out = new FileOutputStream(legacyFile);
                }
                if (out == null) throw new Exception("Gallery refused the file");
                try (InputStream in = conn.getInputStream(); OutputStream o = out) {
                    byte[] buf = new byte[64 * 1024];
                    long received = 0;
                    int lastPercent = -1;
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        o.write(buf, 0, n);
                        received += n;
                        if (total > 0) {
                            int percent = (int) Math.min(100, (received * 100) / total);
                            if (percent != lastPercent) {
                                lastPercent = percent;
                                JSObject data = new JSObject();
                                data.put("percent", percent);
                                notifyListeners("progress", data);
                            }
                        }
                    }
                }
                JSObject result = new JSObject();
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && itemUri != null) {
                    ContentValues done = new ContentValues();
                    done.put(MediaStore.MediaColumns.IS_PENDING, 0);
                    getContext().getContentResolver().update(itemUri, done, null, null);
                    result.put("uri", itemUri.toString());
                    result.put("path", (isVideo ? "Movies" : "Pictures") + "/Kronizen/" + filename);
                } else if (legacyFile != null) {
                    MediaScannerConnection.scanFile(
                        getContext(),
                        new String[] { legacyFile.getAbsolutePath() },
                        new String[] { mime },
                        null
                    );
                    result.put("uri", Uri.fromFile(legacyFile).toString());
                    result.put("path", legacyFile.getAbsolutePath());
                }
                call.resolve(result);
            } catch (Exception e) {
                // Never leave a half-written pending gallery item behind.
                if (itemUri != null) {
                    try {
                        getContext().getContentResolver().delete(itemUri, null, null);
                    } catch (Exception ignored) {}
                }
                if (legacyFile != null && legacyFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    legacyFile.delete();
                }
                call.reject(e.getMessage() != null ? e.getMessage() : "Could not save to gallery");
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    private static String sanitize(String name) {
        String clean = name.replaceAll("[\\\\/:*?\"<>|]+", "_").trim();
        return clean.isEmpty() ? "kronizen-media" : clean;
    }

    private static File uniqueFile(File dir, String filename) {
        File f = new File(dir, filename);
        if (!f.exists()) return f;
        int dot = filename.lastIndexOf('.');
        String base = dot > 0 ? filename.substring(0, dot) : filename;
        String ext = dot > 0 ? filename.substring(dot) : "";
        for (int i = 1; i < 1000; i++) {
            f = new File(dir, base + " (" + i + ")" + ext);
            if (!f.exists()) return f;
        }
        return f;
    }
}
