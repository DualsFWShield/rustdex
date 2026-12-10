# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.

# Keep Capacitor Core and Bridge
-keep public class com.getcapacitor.** { *; }
-keep public class * extends com.getcapacitor.Plugin { *; }
-keep public class * extends com.getcapacitor.BridgeActivity { *; }
-keep public class * extends android.webkit.WebView { *; }

# Keep JavaScript Interfaces for Web-Native communication
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

# Keep annotations and attributes
-keepattributes *Annotation*
-keepattributes JavascriptInterface
-dontwarn com.getcapacitor.**

# Line numbers for crash reporting
-keepattributes SourceFile,LineNumberTable


# Keep Nothing Glyph Matrix SDK (accessed reflectively by GlyphMatrixPlugin)
-keep class com.nothing.ketchum.** { *; }
-dontwarn com.nothing.ketchum.**
-keep class com.nothing.thirdparty.** { *; }
-dontwarn com.nothing.thirdparty.**
-keepclassmembers class * extends com.getcapacitor.Plugin {
    @com.getcapacitor.PluginMethod <methods>;
}
-keep class be.beerdex.app.**.BeerdexWidgetProvider { *; }
-keep class be.beerdex.app.**.BeerdexGlyphWidgetProvider { *; }
-keep class * extends android.app.Service { *; }
