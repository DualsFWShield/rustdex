package be.beerdex.app.offline

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RadialGradient
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.drawable.Icon
import android.os.Build
import android.os.Bundle
import android.util.TypedValue
import android.view.View
import android.widget.RemoteViews
import co.median.android.yeenpjz.R
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.floor
import kotlin.math.roundToInt
import kotlin.math.roundToLong

/**
 * BeerdexWidgetProvider
 *
 * Native Android home screen widget for Beerdex.
 * Reads BAC data and style config from SharedPreferences (written by capacitor-widget-bridge)
 * and renders themed card backgrounds, pills, chart, and responsive BAC telemetry.
 */
class BeerdexWidgetProvider : AppWidgetProvider() {

    companion object {
        private const val PREFS_NAME = "beerdex_widget"
        private const val ACTION_WIDGET_TICK = "be.beerdex.widget.ACTION_TICK"
        private const val ACTION_WIDGET_REFRESH = "be.beerdex.widget.ACTION_REFRESH"
        private const val TICK_INTERVAL_MS = 60_000L
        private const val REQ_CODE_TICK = 4201
        private const val REQ_CODE_REFRESH = 4202

        /**
         * Utility to update all existing widget instances.
         * Called by Capacitor bridge plugin on reloadAllTimelines().
         */
        fun updateAllWidgets(context: Context) {
            val appWidgetManager = AppWidgetManager.getInstance(context)
            val provider = ComponentName(context, BeerdexWidgetProvider::class.java)
            val widgetIds = appWidgetManager.getAppWidgetIds(provider)
            if (widgetIds.isNotEmpty()) {
                val intent = Intent(context, BeerdexWidgetProvider::class.java).apply {
                    action = AppWidgetManager.ACTION_APPWIDGET_UPDATE
                    putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, widgetIds)
                }
                context.sendBroadcast(intent)
            }
        }
    }

    private data class WidgetStyle(
        val cardStyle: String,
        val cardRadius: String,
        val colorScheme: String,
        val transparent: Boolean,
        val bgOpacity: Int,
        val museum: Boolean,
        val bgDark: Int,
        val bgCard: Int,
        val bgCardHover: Int,
        val textPrimary: Int,
        val textSecondary: Int,
        val accentGold: Int,
        val accentAmber: Int,
        val borderColor: Int
    )

    private data class LiveBacEvaluation(
        val bacValue: String,
        val bacColor: Int,
        val bacTitle: String,
        val bacMessage: String,
        val timeToDrive: String,
        val timeToZero: String,
        val liveTime: String,
        val isActive: Boolean,
        val curve: List<Pair<Long, Double>>,
        val currentBac: Double,
        val sanctionThreshold: Double,
        val withdrawThreshold: Double,
        val sessionPeakBac: Double,
        val sessionPeakTimeMs: Long?,
        val peakBacValue: String,
        val peakBacTime: String
    )

    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        when (intent.action) {
            ACTION_WIDGET_TICK,
            ACTION_WIDGET_REFRESH,
            Intent.ACTION_TIME_CHANGED,
            Intent.ACTION_TIMEZONE_CHANGED,
            Intent.ACTION_DATE_CHANGED -> {
                val appWidgetManager = AppWidgetManager.getInstance(context)
                val provider = ComponentName(context, BeerdexWidgetProvider::class.java)
                val widgetIds = appWidgetManager.getAppWidgetIds(provider)
                if (widgetIds.isNotEmpty()) {
                    onUpdate(context, appWidgetManager, widgetIds)
                }
            }
        }
    }

    override fun onUpdate(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray
    ) {
        for (appWidgetId in appWidgetIds) {
            updateWidget(context, appWidgetManager, appWidgetId, null)
        }
    }

    override fun onAppWidgetOptionsChanged(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetId: Int,
        newOptions: Bundle
    ) {
        updateWidget(context, appWidgetManager, appWidgetId, newOptions)
    }

    private fun updateWidget(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetId: Int,
        optionsOverride: Bundle?
    ) {
        // Global try-catch blindage so malformed data or resource errors never crash the app
        try {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

            val jsonDataStr = prefs.getString("widget_data_json", "") ?: ""
            val json = try {
                if (jsonDataStr.isNotEmpty()) JSONObject(jsonDataStr) else null
            } catch (e: Exception) {
                null
            }

            // Extract style configuration with safe defaults
            val style = parseWidgetStyle(json?.optJSONObject("style"))
            val nowMs = System.currentTimeMillis()
            val bacEnabled = json?.optBoolean("bac_enabled", true) ?: true
            val liveJson = if (bacEnabled) json?.optJSONObject("live") else null
            val liveEval = if (bacEnabled && liveJson != null) {
                evaluateLiveBac(liveJson, nowMs)
            } else {
                null
            }

            // Extract BAC & telemetry fields (live curve when available, else v1/v2 snapshot)
            val bacValue = liveEval?.bacValue
                ?: optNonEmpty(json, "bac_value")
                ?: prefs.getString("bac_value", "0.00") ?: "0.00"
            val bacUnit = optNonEmpty(json, "bac_unit") ?: "g/L"
            val bacColorStr = optNonEmpty(json, "bac_color")
                ?: prefs.getString("bac_color", "#4CAF50") ?: "#4CAF50"
            val bacTitle = liveEval?.bacTitle
                ?: optNonEmpty(json, "bac_title")
                ?: prefs.getString("bac_title", "") ?: ""
            val bacMessage = liveEval?.bacMessage
                ?: optNonEmpty(json, "bac_message")
                ?: prefs.getString("bac_message", "") ?: ""
            val timeToDrive = liveEval?.timeToDrive
                ?: optNonEmpty(json, "time_to_drive")
                ?: prefs.getString("time_to_drive", "\u2705") ?: "\u2705"
            val timeToZero = liveEval?.timeToZero
                ?: optNonEmpty(json, "time_to_zero") ?: ""
            val monthlyCount = optNonEmpty(json, "monthly_count")
                ?: prefs.getString("monthly_count", "0") ?: "0"
            val monthlyLabel = optNonEmpty(json, "monthly_label") ?: "$monthlyCount ce mois"
            val monthlyShort = optNonEmpty(json, "monthly_short") ?: "$monthlyCount/m"
            val vehicleEmoji = optNonEmpty(json, "vehicle_emoji") ?: "\uD83D\uDE97"
            val headerLabel = optNonEmpty(json, "header_label")
                ?: if (style.cardStyle == "nothing") "BEERDEX // BAC" else "BEERDEX"
            val lastUpdateTime = optNonEmpty(json, "last_update_time") ?: ""
            val displayTime = when {
                liveEval != null -> "\u21BB ${liveEval.liveTime}"
                lastUpdateTime.isNotEmpty() -> "\u21BB $lastUpdateTime"
                else -> ""
            }

            val bacChartBase64 = prefs.getString("bac_chart_base64", "") ?: ""
            val bacColor = liveEval?.bacColor ?: parseColorSafe(bacColorStr, "#4CAF50")

            // Select layout based on card_style
            val layoutRes = if (style.cardStyle == "nothing") {
                R.layout.widget_beerdex_status_nothing
            } else {
                R.layout.widget_beerdex_status
            }
            val views = RemoteViews(context.packageName, layoutRes)

            // Clear fallback XML background so custom rendered card bitmap owns the surface
            views.setInt(R.id.widget_root, "setBackgroundColor", Color.TRANSPARENT)

            // Read widget dimensions in dp
            val options = optionsOverride ?: appWidgetManager.getAppWidgetOptions(appWidgetId)
            val widthDp = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 250).coerceAtLeast(120)
            val heightDp = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 160).coerceAtLeast(80)
            val density = context.resources.displayMetrics.density

            // Render exact-aspect-ratio card background at high DPI (PNG compressed via Icon)
            val rawW = (widthDp * density).roundToInt().coerceAtLeast(240)
            val rawH = (heightDp * density).roundToInt().coerceAtLeast(160)
            val capScale = minOf(900f / rawW, 560f / rawH, 1f)
            val bmpW = (rawW * capScale).roundToInt().coerceAtLeast(240)
            val bmpH = (rawH * capScale).roundToInt().coerceAtLeast(160)
            val dpScale = bmpW.toFloat() / widthDp.toFloat()

            val bgBitmap = renderWidgetBackground(bmpW, bmpH, dpScale, style, bacColor)
            setHighResBitmap(views, R.id.widget_bg_layer, bgBitmap)

            // Brand dot (28px crisp circle)
            val dotSizePx = 28
            val dotColor = if (style.cardStyle == "nothing") {
                Color.parseColor("#FF3030")
            } else {
                style.accentGold
            }
            setHighResBitmap(views, R.id.widget_brand_dot, renderDotBitmap(dotColor, dotSizePx))

            // Header & updated time
            views.setTextViewText(R.id.widget_header, headerLabel)
            views.setTextColor(
                R.id.widget_header,
                if (style.cardStyle == "nothing") style.textPrimary else style.accentGold
            )

            if (displayTime.isNotEmpty()) {
                views.setTextViewText(R.id.widget_updated_time, displayTime)
                views.setTextColor(R.id.widget_updated_time, style.textSecondary)
                views.setViewVisibility(R.id.widget_updated_time, View.VISIBLE)
                val refreshIntent = Intent(context, BeerdexWidgetProvider::class.java).apply {
                    action = ACTION_WIDGET_REFRESH
                }
                val refreshPendingIntent = PendingIntent.getBroadcast(
                    context,
                    REQ_CODE_REFRESH,
                    refreshIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
                views.setOnClickPendingIntent(R.id.widget_updated_time, refreshPendingIntent)
            } else {
                views.setViewVisibility(R.id.widget_updated_time, View.GONE)
            }

            // BAC value & unit
            views.setTextViewText(R.id.widget_bac_value, bacValue)
            views.setTextColor(R.id.widget_bac_value, bacColor)
            views.setTextViewText(
                R.id.widget_bac_unit,
                if (style.cardStyle == "nothing") bacUnit.uppercase() else bacUnit
            )
            views.setTextColor(R.id.widget_bac_unit, style.textSecondary)

            // Peak BAC inline badge
            val peakVal = liveEval?.peakBacValue ?: optNonEmpty(json, "peak_bac_value") ?: ""
            val peakTime = liveEval?.peakBacTime ?: optNonEmpty(json, "peak_bac_time") ?: ""
            val peakLabel = optNonEmpty(json, "peak_label") ?: "Pic"
            val peakNum = liveEval?.sessionPeakBac ?: peakVal.replace(',', '.').toDoubleOrNull() ?: 0.0
            val sanctionLim = liveEval?.sanctionThreshold ?: 0.5
            if (bacEnabled && peakVal.isNotEmpty() && peakNum > 0.001) {
                val rawPeakText = if (widthDp >= 235 && peakTime.isNotEmpty()) {
                    "\u25B2 $peakLabel $peakVal \u00B7 $peakTime"
                } else {
                    "\u25B2 $peakVal"
                }
                val peakText = if (style.cardStyle == "nothing") {
                    rawPeakText.uppercase(Locale.getDefault())
                } else {
                    rawPeakText
                }
                val peakColor = if (style.cardStyle == "nothing") {
                    if (peakNum >= sanctionLim) Color.parseColor("#FF3030") else style.textSecondary
                } else if (peakNum >= sanctionLim) {
                    Color.parseColor("#FF9800")
                } else {
                    style.accentGold
                }
                views.setTextViewText(R.id.widget_peak_bac, peakText)
                views.setTextColor(R.id.widget_peak_bac, peakColor)
                views.setViewVisibility(R.id.widget_peak_bac, View.VISIBLE)
            } else {
                views.setViewVisibility(R.id.widget_peak_bac, View.GONE)
            }

            // Status pill
            val useScrim = style.transparent && style.bgOpacity < 30
            val scrimColor = if (style.colorScheme == "light") {
                Color.parseColor("#A6FFFFFF")
            } else {
                Color.parseColor("#80000000")
            }
            val pillHeightPx = 64
            val pillStrokeDensity = 64f / 22f

            if (bacTitle.isNotEmpty()) {
                views.setViewVisibility(R.id.widget_status_pill, View.VISIBLE)
                views.setTextViewText(R.id.widget_bac_title, bacTitle)
                views.setTextColor(R.id.widget_bac_title, bacColor)
                val statusFill = if (useScrim) scrimColor else withAlpha(bacColor, 46)
                val statusStroke = withAlpha(bacColor, if (useScrim) 160 else 110)
                val statusW = estimatePillWidthPx(bacTitle, 10f)
                setHighResBitmap(
                    views,
                    R.id.widget_status_pill_bg,
                    renderPillBitmap(statusFill, statusStroke, statusW, pillHeightPx, pillStrokeDensity)
                )
            } else {
                views.setViewVisibility(R.id.widget_status_pill, View.GONE)
            }

            // Chart rendering (native live curve when liveJson != null, else base64 fallback)
            val chartBitmap = if (liveEval != null) {
                renderLiveChartBitmap(
                    curve = liveEval.curve,
                    nowMs = nowMs,
                    sanctionThreshold = liveEval.sanctionThreshold,
                    withdrawThreshold = liveEval.withdrawThreshold,
                    bacColor = bacColor,
                    style = style,
                    peakBac = liveEval.sessionPeakBac,
                    peakTimeMs = liveEval.sessionPeakTimeMs
                )
            } else if (bacChartBase64.isNotEmpty()) {
                decodeSampledBitmapFromBase64(bacChartBase64, 600, 200)
            } else {
                null
            }

            // Responsive layout sizing
            val bacTextSizeSp = when {
                heightDp < 125 -> 24f
                heightDp < 185 -> 28f
                else -> 30f
            }
            views.setTextViewTextSize(R.id.widget_bac_value, TypedValue.COMPLEX_UNIT_SP, bacTextSizeSp)

            val showChart = heightDp >= 125 && chartBitmap != null
            val showMessage = when {
                heightDp < 125 -> false
                heightDp < 185 -> !showChart && bacMessage.isNotEmpty()
                else -> bacMessage.isNotEmpty()
            }

            if (showMessage) {
                views.setTextViewText(R.id.widget_bac_message, bacMessage)
                views.setTextColor(R.id.widget_bac_message, style.textPrimary)
                views.setViewVisibility(R.id.widget_bac_message, View.VISIBLE)
            } else {
                views.setViewVisibility(R.id.widget_bac_message, View.GONE)
            }

            if (showChart && chartBitmap != null) {
                setHighResBitmap(views, R.id.widget_chart, chartBitmap)
                views.setViewVisibility(R.id.widget_chart, View.VISIBLE)
                views.setViewVisibility(R.id.widget_footer_spacer, View.GONE)
            } else {
                chartBitmap?.recycle()
                views.setViewVisibility(R.id.widget_chart, View.GONE)
                views.setViewVisibility(R.id.widget_footer_spacer, View.VISIBLE)
            }

            // Footer chips
            val chipFill = if (useScrim) scrimColor else withAlpha(style.bgCardHover, 210)
            val chipStroke = if (style.cardStyle == "nothing" || style.cardStyle == "glass") {
                withAlpha(style.borderColor, 170)
            } else {
                null
            }

            val driveText = "$vehicleEmoji $timeToDrive"
            views.setTextViewText(R.id.widget_time_drive, driveText)
            views.setTextColor(R.id.widget_time_drive, style.textPrimary)
            setHighResBitmap(
                views,
                R.id.widget_drive_pill_bg,
                renderPillBitmap(chipFill, chipStroke, estimatePillWidthPx(driveText, 11f), pillHeightPx, pillStrokeDensity)
            )

            val isNarrow = widthDp < 210
            val showZeroChip = !isNarrow && timeToZero.isNotEmpty() && timeToZero != "\u2705"
            if (showZeroChip) {
                val zeroLabel = "\u23F3 $timeToZero"
                views.setViewVisibility(R.id.widget_zero_chip, View.VISIBLE)
                views.setTextViewText(R.id.widget_time_zero, zeroLabel)
                views.setTextColor(R.id.widget_time_zero, style.textSecondary)
                setHighResBitmap(
                    views,
                    R.id.widget_zero_pill_bg,
                    renderPillBitmap(chipFill, chipStroke, estimatePillWidthPx(zeroLabel, 11f), pillHeightPx, pillStrokeDensity)
                )
            } else {
                views.setViewVisibility(R.id.widget_zero_chip, View.GONE)
            }

            val monthlyText = if (isNarrow) monthlyShort else monthlyLabel
            views.setTextViewText(R.id.widget_monthly, monthlyText)
            views.setTextColor(R.id.widget_monthly, style.textSecondary)
            setHighResBitmap(
                views,
                R.id.widget_monthly_pill_bg,
                renderPillBitmap(chipFill, chipStroke, estimatePillWidthPx(monthlyText, 11f), pillHeightPx, pillStrokeDensity)
            )

            // Click intent on root
            var launchPendingIntent: PendingIntent? = null
            context.packageManager.getLaunchIntentForPackage(context.packageName)?.let { launchIntent ->
                launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                launchPendingIntent = PendingIntent.getActivity(
                    context,
                    0,
                    launchIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
                views.setOnClickPendingIntent(R.id.widget_root, launchPendingIntent)
            }

            try {
                appWidgetManager.updateAppWidget(appWidgetId, views)
            } catch (e: Throwable) {
                // Binder-safe fallback: lightweight text-only RemoteViews with zero bitmaps
                val fallbackViews = RemoteViews(context.packageName, R.layout.widget_beerdex_status)
                fallbackViews.setTextViewText(R.id.widget_bac_value, bacValue)
                fallbackViews.setTextColor(R.id.widget_bac_value, bacColor)
                fallbackViews.setTextViewText(R.id.widget_bac_title, bacTitle)
                fallbackViews.setTextViewText(R.id.widget_time_drive, driveText)
                fallbackViews.setTextViewText(R.id.widget_monthly, monthlyText)
                launchPendingIntent?.let {
                    fallbackViews.setOnClickPendingIntent(R.id.widget_root, it)
                }
                appWidgetManager.updateAppWidget(appWidgetId, fallbackViews)
            }
            scheduleNextTick(context, liveEval?.isActive == true)
        } catch (e: Exception) {
            e.printStackTrace()
        }
    }

    private fun evaluateLiveBac(liveJson: JSONObject, nowMs: Long): LiveBacEvaluation {
        val curveArray = liveJson.optJSONArray("curve")
        val curve = mutableListOf<Pair<Long, Double>>()
        if (curveArray != null) {
            for (i in 0 until curveArray.length()) {
                val pt = curveArray.optJSONArray(i) ?: continue
                if (pt.length() >= 2) {
                    val tMs = pt.optLong(0, -1L)
                    val bac = pt.optDouble(1, Double.NaN)
                    if (tMs >= 0L && !bac.isNaN()) {
                        curve.add(tMs to bac.coerceAtLeast(0.0))
                    }
                }
            }
        }

        val currentBac = when {
            curve.isEmpty() -> 0.0
            nowMs < curve.first().first -> 0.0
            nowMs > curve.last().first -> 0.0
            else -> {
                var interpolated = curve.last().second
                for (i in 0 until curve.size - 1) {
                    val (t0, b0) = curve[i]
                    val (t1, b1) = curve[i + 1]
                    if (nowMs in t0..t1) {
                        interpolated = if (t1 == t0) {
                            b1
                        } else {
                            val ratio = (nowMs - t0).toDouble() / (t1 - t0).toDouble()
                            b0 + (b1 - b0) * ratio
                        }
                        break
                    }
                }
                interpolated.coerceAtLeast(0.0)
            }
        }

        val futurePoints = curve.filter { it.first >= nowMs }
        var peakBac = currentBac
        for (pt in futurePoints) {
            if (pt.second > peakBac) peakBac = pt.second
        }
        val statusBac = maxOf(currentBac, peakBac)

        val sanctionThreshold = liveJson.optDouble("sanction_threshold", 0.5)
        val withdrawThreshold = liveJson.optDouble("withdraw_threshold", 0.8)
        val eliminationRate = liveJson.optDouble("elimination_rate", 0.15).coerceAtLeast(0.01)

        var driveRecoveryTimeMs: Long? = null
        for (i in futurePoints.size - 1 downTo 0) {
            if (futurePoints[i].second >= sanctionThreshold) {
                if (i + 1 < futurePoints.size) {
                    val (t0, b0) = futurePoints[i]
                    val (t1, b1) = futurePoints[i + 1]
                    driveRecoveryTimeMs = if (b0 > b1 && b0 >= sanctionThreshold && b1 < sanctionThreshold) {
                        val frac = (b0 - sanctionThreshold) / (b0 - b1)
                        t0 + ((t1 - t0) * frac).roundToLong()
                    } else {
                        t1
                    }
                } else {
                    val extraHours = (futurePoints[i].second - sanctionThreshold) / eliminationRate
                    driveRecoveryTimeMs = futurePoints[i].first + (extraHours * 3_600_000.0).roundToLong()
                }
                break
            }
        }
        val hoursToDrive = when {
            driveRecoveryTimeMs != null -> maxOf(0.0, (driveRecoveryTimeMs - nowMs) / 3_600_000.0)
            currentBac < sanctionThreshold && futurePoints.all { it.second < sanctionThreshold } -> 0.0
            else -> maxOf(0.0, (currentBac - sanctionThreshold) / eliminationRate)
        }

        var zeroRecoveryTimeMs: Long? = null
        for (i in futurePoints.size - 1 downTo 0) {
            if (futurePoints[i].second > 0.001) {
                zeroRecoveryTimeMs = futurePoints[i].first
                break
            }
        }
        val hoursToZero = when {
            currentBac <= 0.001 && futurePoints.all { it.second <= 0.001 } -> 0.0
            zeroRecoveryTimeMs != null -> maxOf(0.0, (zeroRecoveryTimeMs - nowMs) / 3_600_000.0)
            else -> maxOf(0.0, currentBac / eliminationRate)
        }

        val (tier, defaultColorHex) = when {
            statusBac <= 0.001 -> "zero" to "#4CAF50"
            statusBac < 0.2 -> "ok" to "#8BC34A"
            statusBac < sanctionThreshold -> "caution" to "#CDDC39"
            statusBac < withdrawThreshold -> "warning" to "#FF9800"
            statusBac < 1.5 -> "danger" to "#F44336"
            statusBac < 3.0 -> "severe" to "#D32F2F"
            statusBac < 4.0 -> "emergency" to "#ff5252"
            else -> "lethal" to "#ff1744"
        }

        val waitStr = formatDuration(hoursToDrive)
        val zeroStr = formatDuration(hoursToZero)
        val driveTargetMs = nowMs + (hoursToDrive * 3_600_000.0).roundToLong()
        val timeAtStr = SimpleDateFormat("HH'h'mm", Locale.getDefault()).format(Date(driveTargetMs))
        val liveTime = SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date(nowMs))

        val labels = liveJson.optJSONObject("labels")
        val tierObj = labels?.optJSONObject(tier)
        val tierTitle = tierObj?.optString("title", "") ?: ""
        val tierColor = parseColorSafe(tierObj?.optString("color"), defaultColorHex)
        val rawMsg = tierObj?.optString("msg", "") ?: ""
        val bacFormatted = String.format(Locale.US, "%.2f", statusBac)
        val limitFormatted = if (sanctionThreshold % 1.0 == 0.0) {
            sanctionThreshold.toInt().toString()
        } else {
            String.format(Locale.US, "%.2f", sanctionThreshold).trimEnd('0').trimEnd('.')
        }
        val interpolatedMsg = rawMsg
            .replace("{bac}", bacFormatted)
            .replace("{limit}", limitFormatted)
            .replace("{wait}", waitStr)
            .replace("{time}", timeAtStr)

        val isActive = currentBac > 0.001 || peakBac > 0.001
        var sessionPeakBac = 0.0
        var sessionPeakTimeMs: Long? = null
        if (isActive && curve.isNotEmpty()) {
            var anchorIdx = 0
            for (i in curve.indices) {
                if (curve[i].first <= nowMs) {
                    anchorIdx = i
                } else {
                    break
                }
            }
            var startIdx = anchorIdx
            while (startIdx > 0 && curve[startIdx].second > 0.001) {
                startIdx--
            }
            for (j in startIdx until curve.size) {
                val (tMs, b) = curve[j]
                if (b > sessionPeakBac) {
                    sessionPeakBac = b
                    sessionPeakTimeMs = tMs
                }
            }
        }
        val peakBacValue = if (sessionPeakBac > 0.001) {
            String.format(Locale.US, "%.2f", sessionPeakBac)
        } else {
            ""
        }
        val peakBacTime = if (sessionPeakBac > 0.001 && sessionPeakTimeMs != null) {
            SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date(sessionPeakTimeMs))
        } else {
            ""
        }

        return LiveBacEvaluation(
            bacValue = String.format(Locale.US, "%.2f", currentBac),
            bacColor = tierColor,
            bacTitle = tierTitle,
            bacMessage = interpolatedMsg,
            timeToDrive = waitStr,
            timeToZero = zeroStr,
            liveTime = liveTime,
            isActive = isActive,
            curve = curve,
            currentBac = currentBac,
            sanctionThreshold = sanctionThreshold,
            withdrawThreshold = withdrawThreshold,
            sessionPeakBac = sessionPeakBac,
            sessionPeakTimeMs = sessionPeakTimeMs,
            peakBacValue = peakBacValue,
            peakBacTime = peakBacTime
        )
    }

    private fun formatDuration(hours: Double): String {
        if (hours <= 0.0) return "\u2705"
        val h = floor(hours).toInt()
        val m = ((hours - h) * 60.0).roundToInt()
        val adjH = if (m >= 60) h + 1 else h
        val adjM = if (m >= 60) 0 else m
        return when {
            adjH > 0 && adjM > 0 -> "${adjH}h${String.format(Locale.US, "%02d", adjM)}"
            adjH > 0 -> "${adjH}h"
            else -> "${adjM}min"
        }
    }

    private fun renderLiveChartBitmap(
        curve: List<Pair<Long, Double>>,
        nowMs: Long,
        sanctionThreshold: Double,
        withdrawThreshold: Double,
        bacColor: Int,
        style: WidgetStyle,
        peakBac: Double = 0.0,
        peakTimeMs: Long? = null
    ): Bitmap? {
        if (curve.size < 2 || nowMs > curve.last().first) return null

        val w = 720
        val h = 240
        val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)

        val padL = 20f
        val padR = 20f
        val padT = 24f
        val padB = 24f
        val plotW = w - padL - padR
        val plotH = h - padT - padB

        val minT = curve.first().first.toDouble()
        val maxT = curve.last().first.toDouble()
        val spanT = (maxT - minT).coerceAtLeast(1.0)
        val maxBac = maxOf(
            curve.maxOf { it.second },
            sanctionThreshold * 1.25,
            withdrawThreshold * 0.9,
            0.6
        )

        fun mapX(tMs: Double): Float = padL + (((tMs - minT) / spanT) * plotW).toFloat()
        fun mapY(bac: Double): Float = (h - padB) - ((bac / maxBac) * plotH).toFloat()

        // Subtle baseline
        val baselinePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = withAlpha(style.textSecondary, 45)
            strokeWidth = 3f
        }
        canvas.drawLine(padL, h - padB, w - padR, h - padB, baselinePaint)

        // Dashed legal limit line + compact label
        val limitY = mapY(sanctionThreshold).coerceIn(padT, h - padB)
        val limitPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = withAlpha(style.textSecondary, 130)
            strokeWidth = 3f
            this.style = Paint.Style.STROKE
            pathEffect = DashPathEffect(floatArrayOf(12f, 10f), 0f)
        }
        canvas.drawLine(padL, limitY, w - padR, limitY, limitPaint)

        val limitLabel = if (sanctionThreshold % 1.0 == 0.0) {
            sanctionThreshold.toInt().toString()
        } else {
            String.format(Locale.US, "%.1f", sanctionThreshold)
        }
        val labelPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = withAlpha(style.textSecondary, 185)
            textSize = 24f
        }
        canvas.drawText(limitLabel, padL + 6f, (limitY - 6f).coerceAtLeast(24f), labelPaint)

        // Build smooth quadratic spline path
        val pts = curve.map { mapX(it.first.toDouble()) to mapY(it.second) }
        val linePath = Path().apply {
            moveTo(pts[0].first, pts[0].second)
            for (i in 0 until pts.size - 1) {
                val (x0, y0) = pts[i]
                val (x1, y1) = pts[i + 1]
                val midX = (x0 + x1) / 2f
                val midY = (y0 + y1) / 2f
                if (i == 0) {
                    lineTo(midX, midY)
                } else {
                    quadTo(x0, y0, midX, midY)
                }
            }
            lineTo(pts.last().first, pts.last().second)
        }

        val curveColor = if (style.cardStyle == "nothing") style.textPrimary else bacColor

        // Area fill under spline
        val fillPath = Path(linePath).apply {
            lineTo(pts.last().first, h - padB)
            lineTo(pts.first().first, h - padB)
            close()
        }
        val areaPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            this.style = Paint.Style.FILL
            shader = LinearGradient(
                0f, padT, 0f, h - padB,
                withAlpha(curveColor, if (style.cardStyle == "nothing") 48 else 78),
                Color.TRANSPARENT,
                Shader.TileMode.CLAMP
            )
        }
        canvas.drawPath(fillPath, areaPaint)

        // Neon outer glow on curve when neon style
        if (style.cardStyle == "neon") {
            val neonGlowPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                this.style = Paint.Style.STROKE
                strokeWidth = 11f
                strokeCap = Paint.Cap.ROUND
                strokeJoin = Paint.Join.ROUND
                color = withAlpha(curveColor, 65)
            }
            canvas.drawPath(linePath, neonGlowPaint)
        }

        // Crisp spline stroke
        val strokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            this.style = Paint.Style.STROKE
            strokeWidth = 5f
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
            color = curveColor
        }
        canvas.drawPath(linePath, strokePaint)

        // Peak apex marker & label
        if (peakBac > 0.01 && peakTimeMs != null && peakTimeMs in curve.first().first..curve.last().first) {
            val px = mapX(peakTimeMs.toDouble()).coerceIn(padL + 12f, w - padR - 12f)
            val py = mapY(peakBac).coerceIn(padT + 8f, h - padB - 8f)
            val peakMarkerColor = if (style.cardStyle == "nothing") {
                if (peakBac >= sanctionThreshold) Color.parseColor("#FF3030") else style.textPrimary
            } else {
                style.accentGold
            }
            val diamondPath = Path().apply {
                moveTo(px, py - 9f)
                lineTo(px + 9f, py)
                lineTo(px, py + 9f)
                lineTo(px - 9f, py)
                close()
            }
            val diamondPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                this.style = Paint.Style.FILL
                color = peakMarkerColor
            }
            canvas.drawPath(diamondPath, diamondPaint)

            val peakText = "\u25B2 ${String.format(Locale.US, "%.2f", peakBac)}"
            val peakTextPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = peakMarkerColor
                textSize = 22f
                isFakeBoldText = true
            }
            val tw = peakTextPaint.measureText(peakText)
            val lx = (px - tw / 2f).coerceIn(padL + 4f, (w - padR - tw - 4f).coerceAtLeast(padL + 4f))
            val ly = if (py > padT + 36f) py - 14f else (py + 30f).coerceAtMost(h - padB - 4f)
            canvas.drawText(peakText, lx, ly, peakTextPaint)
        }

        // Vertical dashed "Now" guide + glowing marker dot
        if (nowMs >= curve.first().first) {
            val nowX = mapX(nowMs.toDouble()).coerceIn(padL, w - padR)
            var nowBac = curve.last().second
            for (i in 0 until curve.size - 1) {
                val (t0, b0) = curve[i]
                val (t1, b1) = curve[i + 1]
                if (nowMs in t0..t1) {
                    nowBac = if (t1 == t0) b1 else b0 + (b1 - b0) * ((nowMs - t0).toDouble() / (t1 - t0).toDouble())
                    break
                }
            }
            val nowY = mapY(nowBac).coerceIn(padT, h - padB)

            val dotColor = when {
                style.cardStyle == "nothing" -> Color.parseColor("#FF3030")
                style.colorScheme == "light" -> Color.parseColor("#111111")
                else -> curveColor
            }

            val nowGuidePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = withAlpha(dotColor, 140)
                strokeWidth = 3f
                this.style = Paint.Style.STROKE
                pathEffect = DashPathEffect(floatArrayOf(12f, 10f), 0f)
            }
            canvas.drawLine(nowX, padT, nowX, h - padB, nowGuidePaint)

            val haloPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = withAlpha(dotColor, 70)
            }
            canvas.drawCircle(nowX, nowY, 15f, haloPaint)

            val ringPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = if (style.colorScheme == "light") Color.WHITE else Color.argb(235, 255, 255, 255)
            }
            canvas.drawCircle(nowX, nowY, 9f, ringPaint)

            val dotPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = dotColor
            }
            canvas.drawCircle(nowX, nowY, 6f, dotPaint)
        }

        return bitmap
    }

    private fun getTickPendingIntent(context: Context): PendingIntent {
        val intent = Intent(context, BeerdexWidgetProvider::class.java).apply {
            action = ACTION_WIDGET_TICK
        }
        return PendingIntent.getBroadcast(
            context,
            REQ_CODE_TICK,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    private fun scheduleNextTick(context: Context, isActive: Boolean) {
        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
        val tickPendingIntent = getTickPendingIntent(context)
        if (isActive) {
            val triggerAt = System.currentTimeMillis() + TICK_INTERVAL_MS
            alarmManager.setAndAllowWhileIdle(AlarmManager.RTC, triggerAt, tickPendingIntent)
        } else {
            alarmManager.cancel(tickPendingIntent)
        }
    }

    private fun cancelTickAlarm(context: Context) {
        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
        alarmManager.cancel(getTickPendingIntent(context))
    }

    private fun parseWidgetStyle(styleJson: JSONObject?): WidgetStyle {
        val cardStyle = styleJson?.optString("card_style", "default")?.ifEmpty { "default" } ?: "default"
        val cardRadius = styleJson?.optString("card_radius", "default")?.ifEmpty { "default" } ?: "default"
        val colorScheme = styleJson?.optString("color_scheme", "dark")?.ifEmpty { "dark" } ?: "dark"
        val transparent = styleJson?.optBoolean("transparent", false) ?: false
        val rawOpacity = styleJson?.optInt("bg_opacity", if (transparent) 0 else 100) ?: 100
        val bgOpacity = if (transparent) rawOpacity.coerceIn(0, 75) else 100
        val museum = styleJson?.optBoolean("museum", false) ?: false

        val colors = styleJson?.optJSONObject("colors")
        return WidgetStyle(
            cardStyle = cardStyle,
            cardRadius = cardRadius,
            colorScheme = colorScheme,
            transparent = transparent,
            bgOpacity = bgOpacity,
            museum = museum,
            bgDark = parseColorSafe(colors?.optString("bg_dark"), "#0F0F0F"),
            bgCard = parseColorSafe(colors?.optString("bg_card"), "#1A1A1A"),
            bgCardHover = parseColorSafe(colors?.optString("bg_card_hover"), "#252525"),
            textPrimary = parseColorSafe(colors?.optString("text_primary"), "#FFFFFF"),
            textSecondary = parseColorSafe(colors?.optString("text_secondary"), "#AAAAAA"),
            accentGold = parseColorSafe(colors?.optString("accent_gold"), "#FFCC00"),
            accentAmber = parseColorSafe(colors?.optString("accent_amber"), "#D97706"),
            borderColor = parseColorSafe(colors?.optString("border_color"), "#2D2D2D")
        )
    }

    private fun renderWidgetBackground(
        width: Int,
        height: Int,
        dpScale: Float,
        style: WidgetStyle,
        bacColor: Int
    ): Bitmap {
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)

        val w = width.toFloat()
        val h = height.toFloat()
        val radiusDp = when (style.cardRadius) {
            "sharp" -> 6f
            "round" -> 26f
            else -> 18f
        }
        val radius = (radiusDp * dpScale).coerceAtMost(minOf(w, h) / 2f)
        val stroke1dp = 1f * dpScale
        val inset = stroke1dp * 1.2f
        val rect = RectF(inset, inset, w - inset, h - inset)
        val clipPath = Path().apply { addRoundRect(rect, radius, radius, Path.Direction.CW) }

        val alphaFactor = if (style.transparent) (style.bgOpacity / 100f) else 1f
        val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { this.style = Paint.Style.FILL }
        val strokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { this.style = Paint.Style.STROKE }

        when {
            style.cardStyle == "nothing" -> {
                val baseFill = if (style.colorScheme == "light") Color.WHITE else Color.BLACK
                if (alphaFactor > 0f) {
                    fillPaint.color = scaleAlpha(baseFill, alphaFactor)
                    canvas.drawRoundRect(rect, radius, radius, fillPaint)
                }

                // Dot-matrix micro-dot grid along header strip (7dp pitch)
                canvas.save()
                canvas.clipPath(clipPath)
                val pitch = (7f * dpScale).coerceAtLeast(4f)
                val dotRadius = (0.75f * dpScale).coerceAtLeast(0.8f)
                val headerLimitY = (34f * dpScale).coerceAtMost(h * 0.28f)
                val dotPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                    color = withAlpha(style.textSecondary, if (alphaFactor > 0.1f) 38 else 55)
                }
                var y = pitch * 0.9f
                while (y < headerLimitY) {
                    var x = pitch * 0.9f
                    while (x < w - pitch * 0.5f) {
                        canvas.drawCircle(x, y, dotRadius, dotPaint)
                        x += pitch
                    }
                    y += pitch
                }
                canvas.restore()

                // Crisp 1dp hairline border (kept visible even at 0% opacity)
                strokePaint.strokeWidth = stroke1dp
                strokePaint.color = withAlpha(style.borderColor, if (style.bgOpacity == 0 && style.transparent) 150 else 255)
                canvas.drawRoundRect(rect, radius, radius, strokePaint)
            }

            style.museum -> {
                val mahoganyTop = Color.parseColor("#2A2318")
                val mahoganyBottom = Color.parseColor("#1A1510")
                if (alphaFactor > 0f) {
                    fillPaint.shader = LinearGradient(
                        0f, 0f, w * 0.4f, h,
                        scaleAlpha(mahoganyTop, alphaFactor),
                        scaleAlpha(mahoganyBottom, alphaFactor),
                        Shader.TileMode.CLAMP
                    )
                    canvas.drawRoundRect(rect, radius, radius, fillPaint)
                    fillPaint.shader = null
                }

                // Double gold gallery frame
                val outerGold = Color.parseColor("#C9A84C")
                val innerGold = Color.parseColor("#8B6914")
                strokePaint.strokeWidth = 1.5f * dpScale
                strokePaint.color = outerGold
                canvas.drawRoundRect(rect, radius, radius, strokePaint)

                val frameInset = 4.5f * dpScale
                val innerRect = RectF(
                    rect.left + frameInset,
                    rect.top + frameInset,
                    rect.right - frameInset,
                    rect.bottom - frameInset
                )
                val innerRadius = (radius - frameInset).coerceAtLeast(2f)
                strokePaint.strokeWidth = 1f * dpScale
                strokePaint.color = innerGold
                canvas.drawRoundRect(innerRect, innerRadius, innerRadius, strokePaint)

                drawAccentBar(canvas, rect, dpScale, bacColor, luminous = false)
            }

            style.cardStyle == "glass" -> {
                val glassFactor = if (style.transparent) alphaFactor else 0.84f
                if (glassFactor > 0f) {
                    fillPaint.shader = LinearGradient(
                        0f, 0f, w, h,
                        scaleAlpha(style.bgCard, glassFactor),
                        scaleAlpha(style.bgDark, glassFactor),
                        Shader.TileMode.CLAMP
                    )
                    canvas.drawRoundRect(rect, radius, radius, fillPaint)
                    fillPaint.shader = null
                }

                canvas.save()
                canvas.clipPath(clipPath)

                // Ambient chromatic corner glows
                val glow1 = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                    shader = RadialGradient(
                        w * 0.88f, h * 0.12f, maxOf(w, h) * 0.55f,
                        withAlpha(style.accentGold, (44 * maxOf(glassFactor, 0.25f)).roundToInt()),
                        Color.TRANSPARENT,
                        Shader.TileMode.CLAMP
                    )
                }
                canvas.drawRect(rect, glow1)

                val glow2 = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                    shader = RadialGradient(
                        w * 0.12f, h * 0.90f, maxOf(w, h) * 0.50f,
                        withAlpha(style.accentAmber, (36 * maxOf(glassFactor, 0.25f)).roundToInt()),
                        Color.TRANSPARENT,
                        Shader.TileMode.CLAMP
                    )
                }
                canvas.drawRect(rect, glow2)

                // Luminous top specular highlight arc
                val specPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                    shader = LinearGradient(
                        0f, 0f, 0f, h * 0.35f,
                        Color.argb(if (style.colorScheme == "light") 95 else 55, 255, 255, 255),
                        Color.TRANSPARENT,
                        Shader.TileMode.CLAMP
                    )
                }
                canvas.drawOval(RectF(-w * 0.15f, -h * 0.18f, w * 1.15f, h * 0.32f), specPaint)
                canvas.restore()

                // Luminous glass rim border (retained as subtle hairline at 0% opacity)
                strokePaint.strokeWidth = 1.2f * dpScale
                strokePaint.shader = LinearGradient(
                    0f, 0f, 0f, h,
                    Color.argb(if (style.bgOpacity == 0 && style.transparent) 95 else 130, 255, 255, 255),
                    Color.argb(30, 255, 255, 255),
                    Shader.TileMode.CLAMP
                )
                canvas.drawRoundRect(rect, radius, radius, strokePaint)
                strokePaint.shader = null

                drawAccentBar(canvas, rect, dpScale, bacColor, luminous = true)
            }

            style.cardStyle == "flat" -> {
                if (alphaFactor > 0f) {
                    fillPaint.color = scaleAlpha(style.bgDark, alphaFactor)
                    canvas.drawRoundRect(rect, radius, radius, fillPaint)
                }
                if (!(style.transparent && style.bgOpacity == 0)) {
                    strokePaint.strokeWidth = 1.5f * dpScale
                    strokePaint.color = scaleAlpha(style.borderColor, maxOf(alphaFactor, 0.35f))
                    canvas.drawRoundRect(rect, radius, radius, strokePaint)
                }
                drawAccentBar(canvas, rect, dpScale, bacColor, luminous = false)
            }

            style.cardStyle == "neon" -> {
                if (alphaFactor > 0f) {
                    fillPaint.color = scaleAlpha(style.bgDark, alphaFactor)
                    canvas.drawRoundRect(rect, radius, radius, fillPaint)
                }

                // Soft radial glow behind BAC readout
                canvas.save()
                canvas.clipPath(clipPath)
                val bacGlow = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                    shader = RadialGradient(
                        w * 0.25f, h * 0.38f, maxOf(w, h) * 0.45f,
                        withAlpha(bacColor, 52),
                        Color.TRANSPARENT,
                        Shader.TileMode.CLAMP
                    )
                }
                canvas.drawRect(rect, bacGlow)
                canvas.restore()

                // Multi-pass concentric glowing neon border halo in accentGold
                val haloWidths = floatArrayOf(6f, 3.5f, 1.5f)
                val haloAlphas = intArrayOf(35, 80, 235)
                for (i in haloWidths.indices) {
                    strokePaint.strokeWidth = haloWidths[i] * dpScale
                    strokePaint.color = withAlpha(style.accentGold, haloAlphas[i])
                    canvas.drawRoundRect(rect, radius, radius, strokePaint)
                }

                drawAccentBar(canvas, rect, dpScale, bacColor, luminous = true)
            }

            else -> {
                // Default style: diagonal gradient + top highlight + left radial tint + 1dp border
                if (alphaFactor > 0f) {
                    fillPaint.shader = LinearGradient(
                        0f, 0f, w, h,
                        scaleAlpha(style.bgCard, alphaFactor),
                        scaleAlpha(style.bgDark, alphaFactor),
                        Shader.TileMode.CLAMP
                    )
                    canvas.drawRoundRect(rect, radius, radius, fillPaint)
                    fillPaint.shader = null

                    canvas.save()
                    canvas.clipPath(clipPath)
                    val topHighlight = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                        shader = LinearGradient(
                            0f, 0f, 0f, h * 0.35f,
                            Color.argb((22 * alphaFactor).roundToInt(), 255, 255, 255),
                            Color.TRANSPARENT,
                            Shader.TileMode.CLAMP
                        )
                    }
                    canvas.drawRect(rect, topHighlight)

                    val leftTint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                        shader = RadialGradient(
                            0f, h * 0.5f, maxOf(w, h) * 0.45f,
                            withAlpha(bacColor, (28 * alphaFactor).roundToInt()),
                            Color.TRANSPARENT,
                            Shader.TileMode.CLAMP
                        )
                    }
                    canvas.drawRect(rect, leftTint)
                    canvas.restore()
                }

                if (!(style.transparent && style.bgOpacity == 0)) {
                    strokePaint.strokeWidth = stroke1dp
                    strokePaint.color = scaleAlpha(style.borderColor, maxOf(alphaFactor, 0.35f))
                    canvas.drawRoundRect(rect, radius, radius, strokePaint)
                }

                drawAccentBar(canvas, rect, dpScale, bacColor, luminous = false)
            }
        }

        return bitmap
    }

    private fun drawAccentBar(
        canvas: Canvas,
        cardRect: RectF,
        dpScale: Float,
        bacColor: Int,
        luminous: Boolean
    ) {
        val barWidth = (3.5f * dpScale).coerceAtLeast(2f)
        val left = cardRect.left + (7f * dpScale)
        val top = cardRect.top + (14f * dpScale)
        val bottom = (cardRect.bottom - (14f * dpScale)).coerceAtLeast(top + barWidth * 2f)
        val barRect = RectF(left, top, left + barWidth, bottom)
        val barRadius = barWidth / 2f

        if (luminous) {
            val glowPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = withAlpha(bacColor, 75)
            }
            val glowRect = RectF(
                barRect.left - 2f * dpScale,
                barRect.top - 2f * dpScale,
                barRect.right + 2f * dpScale,
                barRect.bottom + 2f * dpScale
            )
            canvas.drawRoundRect(glowRect, barRadius + 2f * dpScale, barRadius + 2f * dpScale, glowPaint)
        }

        val barPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = bacColor
        }
        canvas.drawRoundRect(barRect, barRadius, barRadius, barPaint)
    }

    private fun renderDotBitmap(color: Int, sizePx: Int): Bitmap {
        val bitmap = Bitmap.createBitmap(sizePx, sizePx, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            this.color = color
        }
        val r = sizePx / 2f
        canvas.drawCircle(r, r, r, paint)
        return bitmap
    }

    private fun renderPillBitmap(
        fillColor: Int,
        strokeColor: Int?,
        widthPx: Int,
        heightPx: Int,
        density: Float
    ): Bitmap {
        val w = widthPx.coerceAtLeast(heightPx)
        val h = heightPx.coerceAtLeast(16)
        val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)

        val strokeW = if (strokeColor != null) (1f * density).coerceAtLeast(1f) else 0f
        val pad = strokeW / 2f + 0.5f
        val rect = RectF(pad, pad, w - pad, h - pad)
        val rx = rect.height() / 2f

        val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = fillColor
        }
        canvas.drawRoundRect(rect, rx, rx, fillPaint)

        if (strokeColor != null) {
            val strokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                style = Paint.Style.STROKE
                strokeWidth = strokeW
                color = strokeColor
            }
            canvas.drawRoundRect(rect, rx, rx, strokePaint)
        }

        return bitmap
    }

    private fun setHighResBitmap(views: RemoteViews, viewId: Int, bitmap: Bitmap) {
        try {
            val pngStream = ByteArrayOutputStream()
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, pngStream)
            var bytes = pngStream.toByteArray()
            if (bytes.size > 160_000) {
                val webpStream = ByteArrayOutputStream()
                val fmt = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    Bitmap.CompressFormat.WEBP_LOSSY
                } else {
                    @Suppress("DEPRECATION")
                    Bitmap.CompressFormat.WEBP
                }
                bitmap.compress(fmt, 88, webpStream)
                bytes = webpStream.toByteArray()
            }
            views.setImageViewIcon(viewId, Icon.createWithData(bytes, 0, bytes.size))
        } finally {
            bitmap.recycle()
        }
    }

    private fun estimatePillWidthPx(text: String, textSizeSp: Float): Int {
        val textWidthDp = text.length * (textSizeSp * 0.62f) + 18f
        return (textWidthDp * (64f / 22f)).roundToInt().coerceIn(72, 260)
    }

    private fun optNonEmpty(json: JSONObject?, key: String): String? {
        if (json == null || !json.has(key) || json.isNull(key)) return null
        val value = json.optString(key, "")
        return value.ifEmpty { null }
    }

    private fun parseColorSafe(colorStr: String?, fallbackHex: String): Int {
        return try {
            if (!colorStr.isNullOrBlank()) {
                Color.parseColor(colorStr.trim())
            } else {
                Color.parseColor(fallbackHex)
            }
        } catch (e: Exception) {
            Color.parseColor(fallbackHex)
        }
    }

    private fun withAlpha(color: Int, alpha: Int): Int {
        return Color.argb(
            alpha.coerceIn(0, 255),
            Color.red(color),
            Color.green(color),
            Color.blue(color)
        )
    }

    private fun scaleAlpha(color: Int, factor: Float): Int {
        val scaled = (Color.alpha(color) * factor.coerceIn(0f, 1f)).roundToInt()
        return withAlpha(color, scaled)
    }

    /**
     * Decodes a Base64 string into a Bitmap with optional downsampling.
     * Prevents TransactionTooLargeException if the input is too large.
     */
    private fun decodeSampledBitmapFromBase64(base64: String, reqWidth: Int, reqHeight: Int): Bitmap? {
        return try {
            val cleanBase64 = base64.substringAfter("base64,", base64)
            val bytes = android.util.Base64.decode(cleanBase64, android.util.Base64.DEFAULT)

            val options = BitmapFactory.Options().apply {
                inJustDecodeBounds = true
            }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)

            options.inSampleSize = calculateInSampleSize(options, reqWidth, reqHeight)
            options.inJustDecodeBounds = false
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
        } catch (e: Exception) {
            null
        }
    }

    private fun calculateInSampleSize(options: BitmapFactory.Options, reqWidth: Int, reqHeight: Int): Int {
        val (height: Int, width: Int) = options.outHeight to options.outWidth
        var inSampleSize = 1

        if (height > reqHeight || width > reqWidth) {
            val halfHeight: Int = height / 2
            val halfWidth: Int = width / 2
            while (halfHeight / inSampleSize >= reqHeight && halfWidth / inSampleSize >= reqWidth) {
                inSampleSize *= 2
            }
        }
        return inSampleSize
    }

    override fun onEnabled(context: Context) {
        // Widget added for the first time - no special action needed
    }

    override fun onDisabled(context: Context) {
        cancelTickAlarm(context)
    }
}
