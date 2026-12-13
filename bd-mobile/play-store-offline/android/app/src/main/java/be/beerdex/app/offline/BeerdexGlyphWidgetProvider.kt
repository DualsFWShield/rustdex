package be.beerdex.app.offline

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RadialGradient
import android.graphics.Shader
import android.graphics.drawable.Icon
import android.os.Build
import android.os.Bundle
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.widget.RemoteViews
import co.median.android.yeenpjz.R
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.Locale
import kotlin.math.roundToInt
import kotlin.math.sqrt

/**
 * BeerdexGlyphWidgetProvider
 *
 * Circular 25x25 dot-matrix Android home screen widget replicating Nothing Glyph Toy:
 * Live BAC -> Session Peak BAC -> Monthly Count -> Beer Mug (tap dial to cycle).
 */
class BeerdexGlyphWidgetProvider : AppWidgetProvider() {

    companion object {
        private const val PREFS_NAME = "beerdex_widget"
        private const val PREF_MODE_PREFIX = "glyph_widget_mode_"
        private const val ACTION_GLYPH_TICK = "be.beerdex.widget.ACTION_GLYPH_TICK"
        private const val ACTION_GLYPH_CYCLE = "be.beerdex.widget.ACTION_GLYPH_CYCLE"
        private const val TICK_INTERVAL_MS = 60_000L
        private const val REQ_CODE_GLYPH_TICK = 4301
        private const val REQ_CODE_CYCLE_BASE = 4400
        private const val REQ_CODE_OPEN_APP = 4302

        private const val MATRIX_SIZE = 25
        private const val MIN_BITMAP_SIZE_PX = 560
        private const val MAX_BITMAP_SIZE_PX = 840
        private const val DEFAULT_BITMAP_SIZE_PX = 720

        private const val MODE_BAC = "bac"
        private const val MODE_PEAK = "peak"
        private const val MODE_MONTHLY = "monthly"
        private const val MODE_MUG = "mug"
        private val DEFAULT_MODES = listOf(MODE_BAC, MODE_PEAK, MODE_MONTHLY, MODE_MUG)

        fun updateAllWidgets(context: Context) {
            val appWidgetManager = AppWidgetManager.getInstance(context)
            val provider = ComponentName(context, BeerdexGlyphWidgetProvider::class.java)
            val widgetIds = appWidgetManager.getAppWidgetIds(provider)
            if (widgetIds.isNotEmpty()) {
                val intent = Intent(context, BeerdexGlyphWidgetProvider::class.java).apply {
                    action = AppWidgetManager.ACTION_APPWIDGET_UPDATE
                    putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, widgetIds)
                }
                context.sendBroadcast(intent)
            }
        }
    }

    private data class LiveSnapshot(
        val bac: Double,
        val peakBac: Double,
        val limit: Double,
        val isActive: Boolean
    )

    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        when (intent.action) {
            ACTION_GLYPH_CYCLE -> {
                val appWidgetId = intent.getIntExtra(
                    AppWidgetManager.EXTRA_APPWIDGET_ID,
                    AppWidgetManager.INVALID_APPWIDGET_ID
                )
                if (appWidgetId != AppWidgetManager.INVALID_APPWIDGET_ID) {
                    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                    val modes = parseGlyphModes(parseWidgetJson(prefs))
                    val cur = prefs.getInt(PREF_MODE_PREFIX + appWidgetId, 0)
                    val next = ((cur + 1) % modes.size + modes.size) % modes.size
                    prefs.edit().putInt(PREF_MODE_PREFIX + appWidgetId, next).apply()
                    triggerTapHaptic(context)
                    updateWidget(context, AppWidgetManager.getInstance(context), appWidgetId, null)
                }
            }
            ACTION_GLYPH_TICK,
            Intent.ACTION_TIME_CHANGED,
            Intent.ACTION_TIMEZONE_CHANGED,
            Intent.ACTION_DATE_CHANGED -> {
                val appWidgetManager = AppWidgetManager.getInstance(context)
                val provider = ComponentName(context, BeerdexGlyphWidgetProvider::class.java)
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

    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val editor = prefs.edit()
        for (id in appWidgetIds) {
            editor.remove(PREF_MODE_PREFIX + id)
        }
        editor.apply()
    }

    override fun onDisabled(context: Context) {
        cancelTickAlarm(context)
    }

    private fun updateWidget(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetId: Int,
        optionsOverride: Bundle? = null
    ) {
        try {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val options = optionsOverride ?: appWidgetManager.getAppWidgetOptions(appWidgetId)
            val density = context.resources.displayMetrics.density
            val minW = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 180).coerceAtLeast(110)
            val minH = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 180).coerceAtLeast(110)
            val maxW = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH, minW).coerceAtLeast(minW)
            val maxH = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, minH).coerceAtLeast(minH)
            val dialDp = maxOf(minOf(minW, maxH), minOf(maxW, minH))
            val sizePx = if (dialDp > 0) {
                (dialDp * density).roundToInt().coerceIn(MIN_BITMAP_SIZE_PX, MAX_BITMAP_SIZE_PX)
            } else {
                DEFAULT_BITMAP_SIZE_PX
            }
            val json = parseWidgetJson(prefs)
            val modes = parseGlyphModes(json)

            val styleObj = json?.optJSONObject("style")
            val transparent = styleObj?.optBoolean("transparent", false) ?: false
            val bgOpacity = if (transparent) {
                (styleObj?.optInt("bg_opacity", 0) ?: 0).coerceIn(0, 75)
            } else {
                100
            }

            val live = evaluateLiveSnapshot(json, prefs, System.currentTimeMillis())
            val monthlyCount = json?.optString("monthly_count", "")?.ifEmpty { null }
                ?: prefs.getString("monthly_count", "0")
                ?: "0"

            val rawIdx = prefs.getInt(PREF_MODE_PREFIX + appWidgetId, 0)
            val modeIdx = ((rawIdx % modes.size) + modes.size) % modes.size
            val activeMode = modes[modeIdx]

            val pixels = IntArray(MATRIX_SIZE * MATRIX_SIZE)
            val accentMask = BooleanArray(MATRIX_SIZE * MATRIX_SIZE)
            var isAlertState = false

            when (activeMode) {
                MODE_BAC -> {
                    renderBacFrame(pixels, accentMask, MATRIX_SIZE, live.bac, live.limit)
                    isAlertState = live.bac >= live.limit
                }
                MODE_PEAK -> {
                    renderPeakFrame(pixels, accentMask, MATRIX_SIZE, live.peakBac, live.limit)
                    isAlertState = live.peakBac >= live.limit
                }
                MODE_MONTHLY -> {
                    renderMonthlyFrame(pixels, MATRIX_SIZE, monthlyCount)
                }
                else -> {
                    renderMugFrame(pixels, MATRIX_SIZE)
                }
            }
            applyCircularMask(pixels, accentMask, MATRIX_SIZE)

            val dialBitmap = renderDialBitmap(
                pixels = pixels,
                accentMask = accentMask,
                modeIndex = modeIdx,
                modeCount = modes.size,
                transparent = transparent,
                bgOpacity = bgOpacity,
                isAlertState = isAlertState,
                sizePx = sizePx
            )

            val views = RemoteViews(context.packageName, R.layout.widget_beerdex_glyph)
            setHighResBitmap(views, R.id.glyph_widget_canvas, dialBitmap)

            val cycleIntent = Intent(context, BeerdexGlyphWidgetProvider::class.java).apply {
                action = ACTION_GLYPH_CYCLE
                putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
            }
            val cyclePendingIntent = PendingIntent.getBroadcast(
                context,
                REQ_CODE_CYCLE_BASE + (appWidgetId and 0x0FFF),
                cycleIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            views.setOnClickPendingIntent(R.id.glyph_widget_canvas, cyclePendingIntent)

            context.packageManager.getLaunchIntentForPackage(context.packageName)?.let { launchIntent ->
                launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                val openPendingIntent = PendingIntent.getActivity(
                    context,
                    REQ_CODE_OPEN_APP,
                    launchIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
                views.setOnClickPendingIntent(R.id.glyph_widget_open_btn, openPendingIntent)
            }

            try {
                appWidgetManager.updateAppWidget(appWidgetId, views)
            } catch (_: Throwable) {
                val fallback = RemoteViews(context.packageName, R.layout.widget_beerdex_glyph)
                fallback.setImageViewResource(R.id.glyph_widget_canvas, R.drawable.ic_glyph_toy_beerdex)
                fallback.setOnClickPendingIntent(R.id.glyph_widget_canvas, cyclePendingIntent)
                appWidgetManager.updateAppWidget(appWidgetId, fallback)
            }

            scheduleNextTick(context, live.isActive)
        } catch (e: Exception) {
            e.printStackTrace()
        }
    }

    private fun evaluateLiveSnapshot(
        json: JSONObject?,
        prefs: SharedPreferences,
        nowMs: Long
    ): LiveSnapshot {
        val bacEnabled = json?.optBoolean("bac_enabled", true) ?: true
        if (!bacEnabled) {
            return LiveSnapshot(0.0, 0.0, 0.5, false)
        }

        val liveObj = json?.optJSONObject("live")
        val limit = liveObj?.optDouble("sanction_threshold", 0.5) ?: 0.5
        val curveArray = liveObj?.optJSONArray("curve")
        if (curveArray != null && curveArray.length() > 0) {
            val curve = mutableListOf<Pair<Long, Double>>()
            for (i in 0 until curveArray.length()) {
                val pt = curveArray.optJSONArray(i) ?: continue
                if (pt.length() >= 2) {
                    val t = pt.optLong(0, -1L)
                    val b = pt.optDouble(1, Double.NaN)
                    if (t >= 0L && !b.isNaN()) {
                        curve.add(t to b.coerceAtLeast(0.0))
                    }
                }
            }
            if (curve.isNotEmpty() && nowMs >= curve.first().first && nowMs <= curve.last().first) {
                var currentBac = curve.last().second
                var anchorIdx = 0
                for (i in curve.indices) {
                    if (curve[i].first <= nowMs) anchorIdx = i
                    if (i < curve.size - 1) {
                        val (t0, b0) = curve[i]
                        val (t1, b1) = curve[i + 1]
                        if (nowMs in t0..t1) {
                            currentBac = if (t1 == t0) b1 else b0 + (b1 - b0) * ((nowMs - t0).toDouble() / (t1 - t0).toDouble())
                        }
                    }
                }
                currentBac = currentBac.coerceAtLeast(0.0)
                var startIdx = anchorIdx
                while (startIdx > 0 && curve[startIdx].second > 0.001) {
                    startIdx--
                }
                var peakBac = currentBac
                var hasFuture = false
                for (j in startIdx until curve.size) {
                    val (tMs, b) = curve[j]
                    if (b > peakBac) peakBac = b
                    if (tMs >= nowMs && b > 0.001) hasFuture = true
                }
                val isActive = currentBac > 0.001 || hasFuture
                return LiveSnapshot(
                    bac = currentBac,
                    peakBac = if (isActive) peakBac else 0.0,
                    limit = limit,
                    isActive = isActive
                )
            }
        }

        val snapBac = (json?.optString("bac_value", "")?.ifEmpty { null }
            ?: prefs.getString("bac_value", "0.00")
            ?: "0.00").replace(',', '.').toDoubleOrNull()?.coerceAtLeast(0.0) ?: 0.0
        val snapPeak = (json?.optString("peak_bac_value", "")?.ifEmpty { null } ?: "")
            .replace(',', '.').toDoubleOrNull()?.coerceAtLeast(0.0) ?: snapBac
        return LiveSnapshot(snapBac, snapPeak, limit, snapBac > 0.001)
    }

    private fun renderBacFrame(
        frame: IntArray,
        accentMask: BooleanArray,
        size: Int,
        bac: Double,
        limit: Double
    ) {
        val text = String.format(Locale.US, "%.2f", bac.coerceAtLeast(0.0))
        drawTextCentered(frame, size, text, 7, 255)
        drawGaugeBar(frame, accentMask, size, bac, limit, bac >= limit)
        if (bac >= limit) {
            drawTextCentered(frame, size, "!", 19, 255, accentMask, true)
        }
    }

    private fun renderPeakFrame(
        frame: IntArray,
        accentMask: BooleanArray,
        size: Int,
        peakBac: Double,
        limit: Double
    ) {
        val isOver = peakBac >= limit
        val mid = size / 2
        setPixel(frame, size, mid, 2, 255, accentMask, isOver)
        for (dx in -1..1) setPixel(frame, size, mid + dx, 3, 255, accentMask, isOver)
        for (dx in -2..2) setPixel(frame, size, mid + dx, 4, 255, accentMask, isOver)

        val text = String.format(Locale.US, "%.2f", peakBac.coerceAtLeast(0.0))
        drawTextCentered(frame, size, text, 7, 255)
        drawGaugeBar(frame, accentMask, size, peakBac, limit, isOver)
        if (isOver) {
            drawTextCentered(frame, size, "!", 19, 255, accentMask, true)
        }
    }

    private fun drawGaugeBar(
        frame: IntArray,
        accentMask: BooleanArray,
        size: Int,
        valBac: Double,
        limit: Double,
        isOver: Boolean
    ) {
        val barY = 15
        val barX0 = 5
        val barX1 = size - 6
        val barW = barX1 - barX0 + 1
        val maxScale = maxOf(limit * 1.5, 0.8)
        val filled = ((valBac / maxScale).coerceIn(0.0, 1.0) * barW).roundToInt()
        val limitIdx = ((limit / maxScale).coerceIn(0.0, 1.0) * (barW - 1)).roundToInt()

        for (i in 0 until barW) {
            val x = barX0 + i
            val isFilled = i < filled
            val brightness = when {
                i == limitIdx -> 190
                isFilled -> 255
                else -> 50
            }
            val accent = isOver && isFilled && i != limitIdx
            setPixel(frame, size, x, barY, brightness, accentMask, accent)
            setPixel(frame, size, x, barY + 1, brightness, accentMask, accent)
        }
    }

    private fun renderMonthlyFrame(frame: IntArray, size: Int, countStr: String) {
        for (x in 10..14) {
            setPixel(frame, size, x, 4, 220)
            for (y in 5..9) setPixel(frame, size, x, y, 160)
        }
        setPixel(frame, size, 15, 6, 160)
        setPixel(frame, size, 15, 7, 160)
        setPixel(frame, size, 15, 8, 160)
        drawTextCentered(frame, size, "+$countStr", 13, 255)
    }

    private fun renderMugFrame(frame: IntArray, size: Int) {
        for (x in 7..15) {
            setPixel(frame, size, x, 6, 255)
            setPixel(frame, size, x, 7, 255)
        }
        setPixel(frame, size, 8, 5, 230)
        setPixel(frame, size, 9, 5, 230)
        setPixel(frame, size, 12, 5, 230)
        setPixel(frame, size, 13, 5, 230)
        for (y in 8..18) {
            for (x in 7..15) {
                val hl = (x == 9 || x == 13) && y in 10..16
                setPixel(frame, size, x, y, if (hl) 80 else 200)
            }
        }
        for (x in 16..18) {
            setPixel(frame, size, x, 10, 200)
            setPixel(frame, size, x, 15, 200)
        }
        for (y in 10..15) {
            setPixel(frame, size, 18, y, 200)
        }
    }

    private fun drawTextCentered(
        frame: IntArray,
        size: Int,
        text: String,
        startY: Int,
        brightness: Int,
        accentMask: BooleanArray? = null,
        accent: Boolean = false
    ) {
        var totalW = 0
        for (i in text.indices) {
            totalW += getGlyphWidth(text[i]) + (if (i < text.length - 1) 1 else 0)
        }
        var curX = (size - totalW) / 2
        for (c in text) {
            val glyph = getGlyph3x5(c)
            val gw = getGlyphWidth(c)
            for (row in 0 until 5) {
                val bits = glyph[row]
                for (col in 0 until gw) {
                    if (((bits shr (gw - 1 - col)) and 1) == 1) {
                        setPixel(frame, size, curX + col, startY + row, brightness, accentMask, accent)
                    }
                }
            }
            curX += gw + 1
        }
    }

    private fun getGlyphWidth(c: Char): Int = if (c == '.' || c == '!') 1 else 3

    private fun getGlyph3x5(c: Char): IntArray = when (c) {
        '0' -> intArrayOf(7, 5, 5, 5, 7)
        '1' -> intArrayOf(2, 6, 2, 2, 7)
        '2' -> intArrayOf(7, 1, 7, 4, 7)
        '3' -> intArrayOf(7, 1, 7, 1, 7)
        '4' -> intArrayOf(5, 5, 7, 1, 1)
        '5' -> intArrayOf(7, 4, 7, 1, 7)
        '6' -> intArrayOf(7, 4, 7, 5, 7)
        '7' -> intArrayOf(7, 1, 1, 2, 2)
        '8' -> intArrayOf(7, 5, 7, 5, 7)
        '9' -> intArrayOf(7, 5, 7, 1, 7)
        '.' -> intArrayOf(0, 0, 0, 0, 1)
        '+' -> intArrayOf(0, 2, 7, 2, 0)
        '!' -> intArrayOf(1, 1, 1, 0, 1)
        else -> intArrayOf(0, 0, 0, 0, 0)
    }

    private fun setPixel(
        frame: IntArray,
        size: Int,
        x: Int,
        y: Int,
        brightness: Int,
        accentMask: BooleanArray? = null,
        accent: Boolean = false
    ) {
        if (x in 0 until size && y in 0 until size) {
            val idx = y * size + x
            frame[idx] = brightness.coerceIn(0, 255)
            if (accent && accentMask != null) {
                accentMask[idx] = true
            }
        }
    }

    private fun applyCircularMask(frame: IntArray, accentMask: BooleanArray, size: Int) {
        val center = (size - 1) / 2.0
        val maxR = center + 0.5
        for (y in 0 until size) {
            for (x in 0 until size) {
                val dx = x - center
                val dy = y - center
                if (sqrt(dx * dx + dy * dy) > maxR) {
                    val idx = y * size + x
                    frame[idx] = 0
                    accentMask[idx] = false
                }
            }
        }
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

    private fun parseWidgetJson(prefs: SharedPreferences): JSONObject? {
        val jsonStr = prefs.getString("widget_data_json", "") ?: ""
        return try {
            if (jsonStr.isNotEmpty()) JSONObject(jsonStr) else null
        } catch (_: Exception) {
            null
        }
    }

    private fun parseGlyphModes(json: JSONObject?): List<String> {
        val arr = json?.optJSONArray("glyph_modes") ?: return DEFAULT_MODES
        if (arr.length() == 0) return DEFAULT_MODES
        val modes = mutableListOf<String>()
        for (i in 0 until arr.length()) {
            val m = arr.optString(i, "")
            if ((m == MODE_BAC || m == MODE_PEAK || m == MODE_MONTHLY || m == MODE_MUG) && !modes.contains(m)) {
                modes.add(m)
            }
        }
        return if (modes.isEmpty()) DEFAULT_MODES else modes
    }

    private fun renderDialBitmap(
        pixels: IntArray,
        accentMask: BooleanArray,
        modeIndex: Int,
        modeCount: Int,
        transparent: Boolean,
        bgOpacity: Int,
        isAlertState: Boolean,
        sizePx: Int
    ): Bitmap {
        val bitmap = Bitmap.createBitmap(sizePx, sizePx, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val s = sizePx / 280f
        val cx = sizePx / 2f
        val cy = sizePx / 2f
        val radius = sizePx / 2f - (4f * s)

        val alphaScale = if (transparent) (bgOpacity / 100f).coerceIn(0.18f, 0.85f) else 1f
        val centerAlpha = (242 * alphaScale).roundToInt().coerceIn(0, 255)
        val edgeAlpha = (252 * alphaScale).roundToInt().coerceIn(0, 255)

        val discPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            shader = RadialGradient(
                cx, cy - radius * 0.2f, radius,
                Color.argb(centerAlpha, 22, 22, 28),
                Color.argb(edgeAlpha, 8, 8, 12),
                Shader.TileMode.CLAMP
            )
        }
        canvas.drawCircle(cx, cy, radius, discPaint)

        val bezelPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = 1.6f * s
            color = if (isAlertState) Color.argb(170, 255, 48, 48) else Color.argb(120, 90, 90, 105)
        }
        canvas.drawCircle(cx, cy, radius - (1f * s), bezelPaint)

        val innerRimPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = 0.8f * s
            color = Color.argb(38, 255, 255, 255)
        }
        canvas.drawCircle(cx, cy, radius - (2.2f * s), innerRimPaint)

        val gridOrigin = 34f * s
        val step = (sizePx - gridOrigin * 2f) / (MATRIX_SIZE - 1).toFloat()
        val unlitPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.argb(42, 255, 255, 255)
        }
        val glowPaint = Paint(Paint.ANTI_ALIAS_FLAG)
        val ledPaint = Paint(Paint.ANTI_ALIAS_FLAG)

        val center = (MATRIX_SIZE - 1) / 2.0
        val maxR = center + 0.5
        for (y in 0 until MATRIX_SIZE) {
            for (x in 0 until MATRIX_SIZE) {
                val dx = x - center
                val dy = y - center
                if (sqrt(dx * dx + dy * dy) > maxR) continue

                val px = gridOrigin + x * step
                val py = gridOrigin + y * step
                val idx = y * MATRIX_SIZE + x
                val b = pixels[idx]
                if (b <= 0) {
                    canvas.drawCircle(px, py, 1.65f * s, unlitPaint)
                } else {
                    val ledAlpha = ((b / 255f) * 255f).roundToInt().coerceIn(55, 255)
                    val r = 255
                    val g = if (accentMask[idx]) 48 else 255
                    val bl = if (accentMask[idx]) 48 else 255
                    glowPaint.color = Color.argb((ledAlpha * 0.24f).roundToInt(), r, g, bl)
                    canvas.drawCircle(px, py, 4.3f * s, glowPaint)
                    ledPaint.color = Color.argb(ledAlpha, r, g, bl)
                    canvas.drawCircle(px, py, 2.85f * s, ledPaint)
                }
            }
        }

        // Subtle mode indicator dots at bottom inner rim
        if (modeCount > 1) {
            val dotPaint = Paint(Paint.ANTI_ALIAS_FLAG)
            val halfSpan = (modeCount - 1) / 2f
            for (m in 0 until modeCount) {
                val mx = cx + (m - halfSpan) * (12f * s)
                val my = sizePx - (18f * s)
                val active = (m == modeIndex)
                dotPaint.color = if (active) Color.parseColor("#FF3030") else Color.argb(75, 255, 255, 255)
                canvas.drawCircle(mx, my, if (active) 3.0f * s else 1.8f * s, dotPaint)
            }
        }

        return bitmap
    }

    private fun triggerTapHaptic(context: Context) {
        try {
            val vibrator: Vibrator? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val vm = context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
                vm?.defaultVibrator
            } else {
                @Suppress("DEPRECATION")
                context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
            }
            if (vibrator == null || !vibrator.hasVibrator()) return
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                vibrator.vibrate(VibrationEffect.createPredefined(VibrationEffect.EFFECT_TICK))
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                vibrator.vibrate(VibrationEffect.createOneShot(12L, VibrationEffect.DEFAULT_AMPLITUDE))
            }
        } catch (_: Throwable) {
        }
    }

    private fun getTickPendingIntent(context: Context): PendingIntent {
        val intent = Intent(context, BeerdexGlyphWidgetProvider::class.java).apply {
            action = ACTION_GLYPH_TICK
        }
        return PendingIntent.getBroadcast(
            context,
            REQ_CODE_GLYPH_TICK,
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
}
