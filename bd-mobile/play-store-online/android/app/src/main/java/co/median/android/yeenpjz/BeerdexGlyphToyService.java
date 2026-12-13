package co.median.android.yeenpjz;

import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.Message;
import android.os.Messenger;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;

/**
 * BeerdexGlyphToyService
 *
 * Official Nothing OS 2.0 Glyph Toy background service for Nothing Phone (3).
 * Uses pure reflection against com.nothing.ketchum.* and reads live BAC / monthly
 * telemetry from "beerdex_widget" SharedPreferences.
 */
public class BeerdexGlyphToyService extends Service {

    private static final String TAG = "BeerdexGlyphToy";
    private static final String PREFS_NAME = "beerdex_widget";
    private static final String CLASS_MANAGER = "com.nothing.ketchum.GlyphMatrixManager";
    private static final String CLASS_CALLBACK = "com.nothing.ketchum.GlyphMatrixManager$Callback";
    private static final String CLASS_GLYPH = "com.nothing.ketchum.Glyph";
    private static final String CLASS_COMMON = "com.nothing.ketchum.Common";
    private static final String CLASS_TOY = "com.nothing.ketchum.GlyphToy";
    private static final int MAX_HARDWARE_BRIGHTNESS = 4095;

    private static final String MODE_BAC = "bac";
    private static final String MODE_PEAK = "peak";
    private static final String MODE_MONTHLY = "monthly";
    private static final String MODE_MUG = "mug";
    private static final List<String> DEFAULT_MODES = Arrays.asList(
        MODE_BAC, MODE_PEAK, MODE_MONTHLY, MODE_MUG
    );

    private Object managerInstance = null;
    private Object callbackProxy = null;
    private volatile boolean serviceConnected = false;
    private volatile int matrixSize = 25;
    private int currentModeIndex = 0;

    private final int msgGlyphToy = readToyInt("MSG_GLYPH_TOY", 1);
    private final String keyToyData = readToyString("MSG_GLYPH_TOY_DATA", "data");
    private final String eventChange = readToyString("EVENT_CHANGE", "change");
    private final String eventAod = readToyString("EVENT_AOD", "aod");
    private final String eventActionDown = readToyString("EVENT_ACTION_DOWN", "action_down");
    private final String eventActionUp = readToyString("EVENT_ACTION_UP", "action_up");

    private final Handler serviceHandler = new Handler(Looper.getMainLooper()) {
        @Override
        public void handleMessage(Message msg) {
            if (msg.what == msgGlyphToy) {
                Bundle bundle = msg.getData();
                String event = bundle != null ? bundle.getString(keyToyData, "") : "";
                if (eventChange.equals(event)) {
                    triggerHaptic(VibrationEffect.EFFECT_HEAVY_CLICK, 35L);
                    SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
                    List<String> modes = parseGlyphModes(readWidgetJson(prefs));
                    currentModeIndex = (currentModeIndex + 1) % modes.size();
                    renderCurrentMode();
                } else if (eventActionDown.equals(event)) {
                    triggerHaptic(VibrationEffect.EFFECT_TICK, 15L);
                } else if (eventActionUp.equals(event)) {
                    Log.d(TAG, "Glyph Toy touch released");
                } else if (eventAod.equals(event)) {
                    renderCurrentMode();
                }
            } else {
                super.handleMessage(msg);
            }
        }
    };

    private final Messenger serviceMessenger = new Messenger(serviceHandler);

    @Override
    public IBinder onBind(Intent intent) {
        initGlyphManager();
        return serviceMessenger.getBinder();
    }

    @Override
    public boolean onUnbind(Intent intent) {
        shutdownGlyphManager();
        return false;
    }

    @Override
    public void onDestroy() {
        shutdownGlyphManager();
        super.onDestroy();
    }

    private void initGlyphManager() {
        if (Build.VERSION.SDK_INT < 33) {
            return;
        }
        try {
            int detected = readCommonMatrixLength();
            if (detected >= 5 && detected <= 64) {
                matrixSize = detected;
            }

            Class<?> managerCls = Class.forName(CLASS_MANAGER);
            Class<?> callbackCls = Class.forName(CLASS_CALLBACK);
            Method getInstanceMethod = managerCls.getMethod("getInstance", Context.class);
            managerInstance = getInstanceMethod.invoke(null, getApplicationContext());
            if (managerInstance == null) {
                return;
            }

            callbackProxy = Proxy.newProxyInstance(
                callbackCls.getClassLoader(),
                new Class<?>[]{callbackCls},
                (proxy, method, args) -> {
                    String name = method.getName();
                    if ("onServiceConnected".equals(name)) {
                        serviceConnected = true;
                        try {
                            Method registerMethod = managerCls.getMethod("register", String.class);
                            Object regResult = registerMethod.invoke(managerInstance, resolveDeviceTarget());
                            Log.d(TAG, "GlyphMatrixManager.register result=" + regResult);
                        } catch (Throwable t) {
                            Log.e(TAG, "GlyphMatrixManager.register failed", t);
                        }
                        renderCurrentMode();
                        triggerHaptic(VibrationEffect.EFFECT_TICK, 12L);
                        return null;
                    } else if ("onServiceDisconnected".equals(name)) {
                        serviceConnected = false;
                        return null;
                    } else if ("equals".equals(name)) {
                        return args != null && args.length > 0 && proxy == args[0];
                    } else if ("hashCode".equals(name)) {
                        return System.identityHashCode(proxy);
                    } else if ("toString".equals(name)) {
                        return "BeerdexGlyphToyCallback";
                    }
                    return null;
                }
            );

            Method initMethod = managerCls.getMethod("init", callbackCls);
            initMethod.invoke(managerInstance, callbackProxy);
        } catch (Throwable t) {
            Log.e(TAG, "initGlyphManager failed", t);
        }
    }

    private void triggerHaptic(int predefinedEffect, long fallbackMs) {
        try {
            Vibrator vibrator = null;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                VibratorManager vm = (VibratorManager) getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
                if (vm != null) {
                    vibrator = vm.getDefaultVibrator();
                }
            } else {
                vibrator = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
            }
            if (vibrator == null || !vibrator.hasVibrator()) {
                return;
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                vibrator.vibrate(VibrationEffect.createPredefined(predefinedEffect));
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                vibrator.vibrate(VibrationEffect.createOneShot(fallbackMs, VibrationEffect.DEFAULT_AMPLITUDE));
            } else {
                vibrator.vibrate(fallbackMs);
            }
        } catch (Throwable t) {
            Log.w(TAG, "Haptic feedback failed", t);
        }
    }

    private void shutdownGlyphManager() {
        if (managerInstance != null) {
            try {
                Method turnOff = managerInstance.getClass().getMethod("turnOff");
                turnOff.invoke(managerInstance);
            } catch (Throwable ignored) {
            }
            try {
                Method unInit = managerInstance.getClass().getMethod("unInit");
                unInit.invoke(managerInstance);
            } catch (Throwable ignored) {
            }
        }
        serviceConnected = false;
        managerInstance = null;
        callbackProxy = null;
    }

    private JSONObject readWidgetJson(SharedPreferences prefs) {
        String jsonStr = prefs.getString("widget_data_json", "");
        if (jsonStr == null || jsonStr.isEmpty()) {
            return null;
        }
        try {
            return new JSONObject(jsonStr);
        } catch (Throwable ignored) {
            return null;
        }
    }

    private List<String> parseGlyphModes(JSONObject json) {
        if (json == null) {
            return DEFAULT_MODES;
        }
        JSONArray arr = json.optJSONArray("glyph_modes");
        if (arr == null || arr.length() == 0) {
            return DEFAULT_MODES;
        }
        List<String> modes = new ArrayList<>();
        for (int i = 0; i < arr.length(); i++) {
            String m = arr.optString(i, "");
            if ((MODE_BAC.equals(m) || MODE_PEAK.equals(m) || MODE_MONTHLY.equals(m) || MODE_MUG.equals(m))
                && !modes.contains(m)) {
                modes.add(m);
            }
        }
        return modes.isEmpty() ? DEFAULT_MODES : modes;
    }

    private void renderCurrentMode() {
        if (!serviceConnected || managerInstance == null) {
            return;
        }
        int size = matrixSize;
        int[] frame = new int[size * size];

        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        JSONObject json = readWidgetJson(prefs);
        List<String> modes = parseGlyphModes(json);
        int safeIdx = ((currentModeIndex % modes.size()) + modes.size()) % modes.size();
        currentModeIndex = safeIdx;
        String activeMode = modes.get(safeIdx);

        if (MODE_BAC.equals(activeMode) || MODE_PEAK.equals(activeMode)) {
            double limit = 0.5;
            if (json != null) {
                JSONObject live = json.optJSONObject("live");
                if (live != null) {
                    limit = live.optDouble("sanction_threshold", 0.5);
                }
            }
            if (MODE_PEAK.equals(activeMode)) {
                double peakBac = extractSessionPeakBac(json, prefs);
                renderPeakFrame(frame, size, peakBac, limit);
            } else {
                double bac = extractLiveBac(json, prefs);
                renderBacFrame(frame, size, bac, limit);
            }
        } else if (MODE_MONTHLY.equals(activeMode)) {
            String countStr = json != null ? json.optString("monthly_count", "") : "";
            if (countStr.isEmpty()) {
                countStr = prefs.getString("monthly_count", "0");
            }
            if (countStr == null || countStr.isEmpty()) {
                countStr = "0";
            }
            renderMonthlyFrame(frame, size, countStr);
        } else {
            renderMugFrame(frame, size);
        }

        applyCircularMask(frame, size);
        pushFrame(frame);
    }

    private double extractLiveBac(JSONObject json, SharedPreferences prefs) {
        if (json != null) {
            JSONObject live = json.optJSONObject("live");
            if (live != null) {
                JSONArray curve = live.optJSONArray("curve");
                if (curve != null && curve.length() > 0) {
                    long nowMs = System.currentTimeMillis();
                    long firstT = -1L;
                    long lastT = -1L;
                    for (int i = 0; i < curve.length(); i++) {
                        JSONArray pt = curve.optJSONArray(i);
                        if (pt != null && pt.length() >= 2) {
                            long t = pt.optLong(0, -1L);
                            if (t >= 0) {
                                if (firstT < 0) firstT = t;
                                lastT = t;
                            }
                        }
                    }
                    if (firstT >= 0 && nowMs >= firstT && nowMs <= lastT) {
                        for (int i = 0; i < curve.length() - 1; i++) {
                            JSONArray p0 = curve.optJSONArray(i);
                            JSONArray p1 = curve.optJSONArray(i + 1);
                            if (p0 == null || p1 == null || p0.length() < 2 || p1.length() < 2) continue;
                            long t0 = p0.optLong(0, -1L);
                            long t1 = p1.optLong(0, -1L);
                            double b0 = p0.optDouble(1, 0.0);
                            double b1 = p1.optDouble(1, 0.0);
                            if (nowMs >= t0 && nowMs <= t1) {
                                if (t1 == t0) return Math.max(0.0, b1);
                                double ratio = (double) (nowMs - t0) / (double) (t1 - t0);
                                return Math.max(0.0, b0 + (b1 - b0) * ratio);
                            }
                        }
                    }
                    return 0.0;
                }
            }
            String valStr = json.optString("bac_value", "");
            if (!valStr.isEmpty()) {
                try {
                    return Double.parseDouble(valStr.replace(',', '.'));
                } catch (Throwable ignored) {
                }
            }
        }
        String prefBac = prefs.getString("bac_value", "0.00");
        try {
            return prefBac != null ? Double.parseDouble(prefBac.replace(',', '.')) : 0.0;
        } catch (Throwable ignored) {
            return 0.0;
        }
    }

    private double extractSessionPeakBac(JSONObject json, SharedPreferences prefs) {
        if (json != null) {
            JSONObject live = json.optJSONObject("live");
            if (live != null) {
                JSONArray curve = live.optJSONArray("curve");
                if (curve != null && curve.length() > 0) {
                    long nowMs = System.currentTimeMillis();
                    int anchorIdx = 0;
                    long lastT = -1L;
                    for (int i = 0; i < curve.length(); i++) {
                        JSONArray pt = curve.optJSONArray(i);
                        if (pt != null && pt.length() >= 2) {
                            long t = pt.optLong(0, -1L);
                            if (t >= 0) {
                                lastT = t;
                                if (t <= nowMs) {
                                    anchorIdx = i;
                                }
                            }
                        }
                    }
                    if (lastT >= 0 && nowMs <= lastT) {
                        int startIdx = anchorIdx;
                        while (startIdx > 0) {
                            JSONArray pt = curve.optJSONArray(startIdx);
                            double b = pt != null ? pt.optDouble(1, 0.0) : 0.0;
                            if (b <= 0.001) break;
                            startIdx--;
                        }
                        double peak = 0.0;
                        for (int j = startIdx; j < curve.length(); j++) {
                            JSONArray pt = curve.optJSONArray(j);
                            if (pt != null && pt.length() >= 2) {
                                double b = pt.optDouble(1, 0.0);
                                if (b > peak) peak = b;
                            }
                        }
                        if (peak > 0.001) {
                            return peak;
                        }
                    }
                }
            }
            String peakStr = json.optString("peak_bac_value", "");
            if (!peakStr.isEmpty()) {
                try {
                    return Math.max(0.0, Double.parseDouble(peakStr.replace(',', '.')));
                } catch (Throwable ignored) {
                }
            }
        }
        return extractLiveBac(json, prefs);
    }

    private void renderPeakFrame(int[] frame, int size, double peakBac, double limit) {
        if (size < 16) {
            String shortText = String.format(Locale.US, "%.1f", Math.max(0.0, peakBac));
            drawTextCentered(frame, size, shortText, 3, 255);
            return;
        }
        // Upward peak triangle centered at top (y = 2..4)
        int mid = size / 2;
        setPixel(frame, size, mid, 2, 255);
        for (int dx = -1; dx <= 1; dx++) {
            setPixel(frame, size, mid + dx, 3, 255);
        }
        for (int dx = -2; dx <= 2; dx++) {
            setPixel(frame, size, mid + dx, 4, 255);
        }

        String text = String.format(Locale.US, "%.2f", Math.max(0.0, peakBac));
        drawTextCentered(frame, size, text, 7, 255);

        int barY = 15;
        int barX0 = 5;
        int barX1 = size - 6;
        int barW = barX1 - barX0 + 1;
        double maxScale = Math.max(limit * 1.5, 0.8);
        int filled = (int) Math.round(Math.min(1.0, Math.max(0.0, peakBac / maxScale)) * barW);
        int limitIdx = (int) Math.round(Math.min(1.0, limit / maxScale) * (barW - 1));

        for (int i = 0; i < barW; i++) {
            int x = barX0 + i;
            int brightness = i < filled ? 255 : 55;
            if (i == limitIdx) brightness = 180;
            setPixel(frame, size, x, barY, brightness);
            setPixel(frame, size, x, barY + 1, brightness);
        }
        if (peakBac >= limit) {
            drawTextCentered(frame, size, "!", 19, 255);
        }
    }

    private void renderBacFrame(int[] frame, int size, double bac, double limit) {
        String text = String.format(Locale.US, "%.2f", Math.max(0.0, bac));
        if (size < 16) {
            String shortText = String.format(Locale.US, "%.1f", Math.max(0.0, bac));
            drawTextCentered(frame, size, shortText, 3, 255);
            return;
        }
        drawTextCentered(frame, size, text, 7, 255);

        // Legal gauge bar
        int barY = 15;
        int barX0 = 5;
        int barX1 = size - 6;
        int barW = barX1 - barX0 + 1;
        double maxScale = Math.max(limit * 1.5, 0.8);
        int filled = (int) Math.round(Math.min(1.0, Math.max(0.0, bac / maxScale)) * barW);
        int limitIdx = (int) Math.round(Math.min(1.0, limit / maxScale) * (barW - 1));

        for (int i = 0; i < barW; i++) {
            int x = barX0 + i;
            int brightness = i < filled ? 255 : 55;
            if (i == limitIdx) brightness = 180;
            setPixel(frame, size, x, barY, brightness);
            setPixel(frame, size, x, barY + 1, brightness);
        }
        if (bac >= limit) {
            drawTextCentered(frame, size, "!", 19, 255);
        }
    }

    private void renderMonthlyFrame(int[] frame, int size, String countStr) {
        if (size < 16) {
            drawTextCentered(frame, size, countStr, 4, 255);
            return;
        }
        // Mini mug icon at top
        for (int x = 10; x <= 14; x++) {
            setPixel(frame, size, x, 4, 220);
            for (int y = 5; y <= 9; y++) {
                setPixel(frame, size, x, y, 160);
            }
        }
        setPixel(frame, size, 15, 6, 160);
        setPixel(frame, size, 15, 7, 160);
        setPixel(frame, size, 15, 8, 160);

        drawTextCentered(frame, size, "+" + countStr, 13, 255);
    }

    private void renderMugFrame(int[] frame, int size) {
        if (size < 16) {
            for (int y = 3; y <= 9; y++) {
                for (int x = 4; x <= 8; x++) {
                    setPixel(frame, size, x, y, y <= 4 ? 255 : 180);
                }
            }
            return;
        }
        // Foam
        for (int x = 7; x <= 15; x++) {
            setPixel(frame, size, x, 6, 255);
            setPixel(frame, size, x, 7, 255);
        }
        setPixel(frame, size, 8, 5, 230);
        setPixel(frame, size, 9, 5, 230);
        setPixel(frame, size, 12, 5, 230);
        setPixel(frame, size, 13, 5, 230);
        // Body
        for (int y = 8; y <= 18; y++) {
            for (int x = 7; x <= 15; x++) {
                boolean highlight = (x == 9 || x == 13) && y >= 10 && y <= 16;
                setPixel(frame, size, x, y, highlight ? 80 : 200);
            }
        }
        // Handle
        for (int x = 16; x <= 18; x++) {
            setPixel(frame, size, x, 10, 200);
            setPixel(frame, size, x, 15, 200);
        }
        for (int y = 10; y <= 15; y++) {
            setPixel(frame, size, 18, y, 200);
        }
    }

    private void drawTextCentered(int[] frame, int size, String text, int startY, int brightness) {
        int totalW = 0;
        for (int i = 0; i < text.length(); i++) {
            totalW += getGlyphWidth(text.charAt(i)) + (i < text.length() - 1 ? 1 : 0);
        }
        int curX = (size - totalW) / 2;
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            int[] glyph = getGlyph3x5(c);
            int gw = getGlyphWidth(c);
            for (int row = 0; row < 5; row++) {
                int bits = glyph[row];
                for (int col = 0; col < gw; col++) {
                    if (((bits >> (gw - 1 - col)) & 1) == 1) {
                        setPixel(frame, size, curX + col, startY + row, brightness);
                    }
                }
            }
            curX += gw + 1;
        }
    }

    private int getGlyphWidth(char c) {
        return (c == '.' || c == '!') ? 1 : 3;
    }

    private int[] getGlyph3x5(char c) {
        switch (c) {
            case '0': return new int[]{7, 5, 5, 5, 7};
            case '1': return new int[]{2, 6, 2, 2, 7};
            case '2': return new int[]{7, 1, 7, 4, 7};
            case '3': return new int[]{7, 1, 7, 1, 7};
            case '4': return new int[]{5, 5, 7, 1, 1};
            case '5': return new int[]{7, 4, 7, 1, 7};
            case '6': return new int[]{7, 4, 7, 5, 7};
            case '7': return new int[]{7, 1, 1, 2, 2};
            case '8': return new int[]{7, 5, 7, 5, 7};
            case '9': return new int[]{7, 5, 7, 1, 7};
            case '.': return new int[]{0, 0, 0, 0, 1};
            case '+': return new int[]{0, 2, 7, 2, 0};
            case '!': return new int[]{1, 1, 1, 0, 1};
            default:  return new int[]{0, 0, 0, 0, 0};
        }
    }

    private void setPixel(int[] frame, int size, int x, int y, int brightness) {
        if (x >= 0 && x < size && y >= 0 && y < size) {
            int clamped = Math.max(0, Math.min(255, brightness));
            frame[y * size + x] = (clamped * MAX_HARDWARE_BRIGHTNESS) / 255;
        }
    }

    private void applyCircularMask(int[] frame, int size) {
        double center = (size - 1) / 2.0;
        double maxR = center + 0.5;
        for (int y = 0; y < size; y++) {
            for (int x = 0; x < size; x++) {
                double dx = x - center;
                double dy = y - center;
                if (Math.sqrt(dx * dx + dy * dy) > maxR) {
                    frame[y * size + x] = 0;
                }
            }
        }
    }

    private void pushFrame(int[] frame) {
        if (!serviceConnected || managerInstance == null) return;
        try {
            Class<?> cls = managerInstance.getClass();
            try {
                Method m = cls.getMethod("setMatrixFrame", int[].class);
                m.invoke(managerInstance, new Object[]{frame});
            } catch (NoSuchMethodException ignored) {
                Method m2 = cls.getMethod("setAppMatrixFrame", int[].class);
                m2.invoke(managerInstance, new Object[]{frame});
            }
        } catch (Throwable t) {
            Log.e(TAG, "pushFrame failed", t);
        }
    }

    private String resolveDeviceTarget() {
        boolean is25111p = invokeCommonBoolean("is25111p");
        String fieldName = is25111p ? "DEVICE_25111p" : "DEVICE_23112";
        String fallback = is25111p ? "A069P" : "A024";
        try {
            Class<?> glyphCls = Class.forName(CLASS_GLYPH);
            Field f = glyphCls.getField(fieldName);
            Object val = f.get(null);
            if (val instanceof String && !((String) val).isEmpty()) {
                return (String) val;
            }
        } catch (Throwable ignored) {
        }
        return fallback;
    }

    private int readCommonMatrixLength() {
        try {
            Class<?> commonCls = Class.forName(CLASS_COMMON);
            Method m = commonCls.getMethod("getDeviceMatrixLength");
            Object res = m.invoke(null);
            if (res instanceof Number) {
                return ((Number) res).intValue();
            }
        } catch (Throwable ignored) {
        }
        return -1;
    }

    private boolean invokeCommonBoolean(String methodName) {
        try {
            Class<?> commonCls = Class.forName(CLASS_COMMON);
            Method m = commonCls.getMethod(methodName);
            Object res = m.invoke(null);
            return Boolean.TRUE.equals(res);
        } catch (Throwable ignored) {
            return false;
        }
    }

    private static int readToyInt(String fieldName, int fallback) {
        try {
            Class<?> toyCls = Class.forName(CLASS_TOY);
            Field f = toyCls.getField(fieldName);
            Object val = f.get(null);
            if (val instanceof Number) {
                return ((Number) val).intValue();
            }
        } catch (Throwable ignored) {
        }
        return fallback;
    }

    private static String readToyString(String fieldName, String fallback) {
        try {
            Class<?> toyCls = Class.forName(CLASS_TOY);
            Field f = toyCls.getField(fieldName);
            Object val = f.get(null);
            if (val instanceof String && !((String) val).isEmpty()) {
                return (String) val;
            }
        } catch (Throwable ignored) {
        }
        return fallback;
    }
}
