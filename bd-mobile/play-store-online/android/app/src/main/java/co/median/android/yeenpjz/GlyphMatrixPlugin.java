package co.median.android.yeenpjz;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * GlyphMatrixPlugin
 *
 * Capacitor plugin for Nothing Phone (3) Glyph Matrix (25x25) LED array.
 * Uses pure reflection against com.nothing.ketchum.* so builds without
 * GlyphMatrixSDK.aar compile cleanly and unsupported devices fail gracefully.
 */
@CapacitorPlugin(name = "GlyphMatrix")
public class GlyphMatrixPlugin extends Plugin {

    private static final String TAG = "GlyphMatrixPlugin";
    private static final String CLASS_MANAGER = "com.nothing.ketchum.GlyphMatrixManager";
    private static final String CLASS_CALLBACK = "com.nothing.ketchum.GlyphMatrixManager$Callback";
    private static final String CLASS_GLYPH = "com.nothing.ketchum.Glyph";
    private static final String CLASS_COMMON = "com.nothing.ketchum.Common";
    private static final int DEFAULT_MATRIX_SIZE = 25;
    private static final int MAX_HARDWARE_BRIGHTNESS = 4095;
    private static final long INIT_TIMEOUT_MS = 2500L;

    private Object managerInstance = null;
    private Object callbackProxy = null;
    private volatile boolean serviceConnected = false;
    private volatile int matrixSize = DEFAULT_MATRIX_SIZE;

    private static int toHardwareBrightness(int val) {
        int clamped = Math.max(0, Math.min(255, val));
        return (clamped * MAX_HARDWARE_BRIGHTNESS) / 255;
    }

    private boolean isSdkPresent() {
        try {
            Class.forName(CLASS_MANAGER);
            return true;
        } catch (Throwable t) {
            Log.w(TAG, "Nothing GlyphMatrix SDK class not found", t);
            return false;
        }
    }

    private boolean isNothingHardwareDevice() {
        String manufacturer = Build.MANUFACTURER != null ? Build.MANUFACTURER.toLowerCase(Locale.ROOT) : "";
        String brand = Build.BRAND != null ? Build.BRAND.toLowerCase(Locale.ROOT) : "";
        return manufacturer.contains("nothing") || brand.contains("nothing");
    }

    private boolean checkHardwareSupport() {
        if (Build.VERSION.SDK_INT < 33) {
            return false;
        }
        if (!isSdkPresent()) {
            return false;
        }

        boolean isNothingDevice = isNothingHardwareDevice();
        if (!isNothingDevice) {
            return false;
        }

        int detectedLen = readCommonMatrixLength();
        if (detectedLen >= 5 && detectedLen <= 64) {
            matrixSize = detectedLen;
        } else {
            matrixSize = DEFAULT_MATRIX_SIZE;
        }

        String modelUpper = Build.MODEL != null ? Build.MODEL.toUpperCase(Locale.ROOT) : "";
        boolean isSupportedModel = modelUpper.contains("A024")
            || modelUpper.contains("A069P")
            || invokeCommonBoolean("is23112")
            || invokeCommonBoolean("is25111p")
            || detectedLen > 0
            || hasNothingPackage("com.nothing.thirdparty")
            || hasNothingPackage("com.nothing.glyph");

        Log.d(TAG, "checkHardwareSupport=" + isSupportedModel
            + " model=" + Build.MODEL
            + " matrixSize=" + matrixSize);
        return isSupportedModel;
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

    private boolean hasNothingPackage(String packageName) {
        try {
            Context ctx = getContext();
            if (ctx == null) return false;
            ctx.getPackageManager().getPackageInfo(packageName, 0);
            return true;
        } catch (PackageManager.NameNotFoundException ignored) {
            return false;
        } catch (Throwable ignored) {
            return false;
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

    @PluginMethod
    public void isSupported(PluginCall call) {
        boolean supported = checkHardwareSupport();
        JSObject ret = new JSObject();
        ret.put("supported", supported);
        ret.put("matrixSize", matrixSize);
        ret.put("sdkPresent", isSdkPresent());
        ret.put("isNothingDevice", isNothingHardwareDevice());
        ret.put("model", Build.MODEL != null ? Build.MODEL : "");
        ret.put("manufacturer", Build.MANUFACTURER != null ? Build.MANUFACTURER : "");
        call.resolve(ret);
    }

    @PluginMethod
    public void init(PluginCall call) {
        boolean supported = checkHardwareSupport();
        if (!supported) {
            JSObject ret = new JSObject();
            ret.put("initialized", false);
            ret.put("supported", false);
            ret.put("matrixSize", matrixSize);
            call.resolve(ret);
            return;
        }

        if (serviceConnected && managerInstance != null) {
            JSObject ret = new JSObject();
            ret.put("initialized", true);
            ret.put("supported", true);
            ret.put("matrixSize", matrixSize);
            call.resolve(ret);
            return;
        }

        final AtomicBoolean resolved = new AtomicBoolean(false);
        final Handler mainHandler = new Handler(Looper.getMainLooper());

        try {
            Context appContext = getContext().getApplicationContext();
            Class<?> managerCls = Class.forName(CLASS_MANAGER);
            Class<?> callbackCls = Class.forName(CLASS_CALLBACK);

            Method getInstanceMethod = managerCls.getMethod("getInstance", Context.class);
            managerInstance = getInstanceMethod.invoke(null, appContext);

            if (managerInstance == null) {
                JSObject ret = new JSObject();
                ret.put("initialized", false);
                ret.put("supported", true);
                ret.put("matrixSize", matrixSize);
                call.resolve(ret);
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
                        if (resolved.compareAndSet(false, true)) {
                            JSObject ret = new JSObject();
                            ret.put("initialized", true);
                            ret.put("supported", true);
                            ret.put("matrixSize", matrixSize);
                            call.resolve(ret);
                        }
                        return null;
                    } else if ("onServiceDisconnected".equals(name)) {
                        serviceConnected = false;
                        return null;
                    } else if ("equals".equals(name)) {
                        return args != null && args.length > 0 && proxy == args[0];
                    } else if ("hashCode".equals(name)) {
                        return System.identityHashCode(proxy);
                    } else if ("toString".equals(name)) {
                        return "GlyphMatrixCallbackProxy";
                    }
                    return null;
                }
            );

            mainHandler.postDelayed(() -> {
                if (resolved.compareAndSet(false, true)) {
                    JSObject ret = new JSObject();
                    ret.put("initialized", serviceConnected);
                    ret.put("supported", true);
                    ret.put("matrixSize", matrixSize);
                    call.resolve(ret);
                }
            }, INIT_TIMEOUT_MS);

            Method initMethod = managerCls.getMethod("init", callbackCls);
            initMethod.invoke(managerInstance, callbackProxy);
        } catch (Throwable t) {
            Log.e(TAG, "GlyphMatrixPlugin.init failed", t);
            if (resolved.compareAndSet(false, true)) {
                JSObject ret = new JSObject();
                ret.put("initialized", false);
                ret.put("supported", true);
                ret.put("matrixSize", matrixSize);
                call.resolve(ret);
            }
        }
    }

    @PluginMethod
    public void setFrame(PluginCall call) {
        JSArray pixels = call.getArray("pixels");
        if (pixels == null || !serviceConnected || managerInstance == null) {
            JSObject ret = new JSObject();
            ret.put("rendered", false);
            call.resolve(ret);
            return;
        }

        int total = matrixSize * matrixSize;
        int[] frame = new int[total];
        int len = Math.min(pixels.length(), total);
        for (int i = 0; i < len; i++) {
            try {
                int val = pixels.getInt(i);
                frame[i] = toHardwareBrightness(val);
            } catch (Throwable ignored) {
                frame[i] = 0;
            }
        }

        boolean rendered = invokeSetFrame(frame);
        JSObject ret = new JSObject();
        ret.put("rendered", rendered);
        call.resolve(ret);
    }

    @PluginMethod
    public void clear(PluginCall call) {
        clearMatrixInternal();
        JSObject ret = new JSObject();
        ret.put("cleared", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void openToysManager(PluginCall call) {
        boolean opened = false;
        try {
            Context ctx = getContext();
            if (ctx != null) {
                Intent intent = new Intent();
                intent.setComponent(new ComponentName(
                    "com.nothing.thirdparty",
                    "com.nothing.thirdparty.matrix.toys.manager.ToysManagerActivity"
                ));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
                opened = true;
            }
        } catch (Throwable ignored) {
            opened = false;
        }
        JSObject ret = new JSObject();
        ret.put("opened", opened);
        call.resolve(ret);
    }

    private boolean invokeSetFrame(int[] frame) {
        if (!serviceConnected || managerInstance == null) {
            return false;
        }
        try {
            Class<?> managerCls = managerInstance.getClass();
            try {
                Method setApp = managerCls.getMethod("setAppMatrixFrame", int[].class);
                setApp.invoke(managerInstance, new Object[]{frame});
                return true;
            } catch (NoSuchMethodException ignored) {
                Method setMatrix = managerCls.getMethod("setMatrixFrame", int[].class);
                setMatrix.invoke(managerInstance, new Object[]{frame});
                return true;
            }
        } catch (Throwable t) {
            Log.e(TAG, "invokeSetFrame failed", t);
            return false;
        }
    }

    private void clearMatrixInternal() {
        if (!serviceConnected || managerInstance == null) {
            return;
        }
        int[] blank = new int[matrixSize * matrixSize];
        invokeSetFrame(blank);
        try {
            Method closeMethod = managerInstance.getClass().getMethod("closeAppMatrix");
            closeMethod.invoke(managerInstance);
        } catch (Throwable ignored) {
        }
    }

    @Override
    protected void handleOnPause() {
        super.handleOnPause();
        clearMatrixInternal();
    }

    @Override
    protected void handleOnDestroy() {
        clearMatrixInternal();
        if (managerInstance != null) {
            try {
                Method unInitMethod = managerInstance.getClass().getMethod("unInit");
                unInitMethod.invoke(managerInstance);
            } catch (Throwable ignored) {
            }
        }
        serviceConnected = false;
        managerInstance = null;
        callbackProxy = null;
        super.handleOnDestroy();
    }
}
