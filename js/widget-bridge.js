/**
 * widget-bridge.js
 * Bridge between Beerdex JS and the native Android home screen widget.
 * Pushes BAC status, time-to-sober, monthly tasting count, and resolved
 * widget styling (schema v2) to SharedPreferences via capacitor-widget-bridge.
 */

import * as BAC from './bac.js';
import * as Storage from './storage.js';
import * as Theme from './theme.js';
import { i18n } from './i18n.js';

const WIDGET_GROUP = 'beerdex_widget';
const VALID_CARD_STYLES = ['default', 'glass', 'nothing', 'flat', 'neon'];
const VALID_CARD_RADII = ['sharp', 'default', 'round'];
export const VALID_GLYPH_MODES = ['bac', 'peak', 'monthly', 'mug'];

export const WIDGET_DEFAULTS = {
    syncTheme: true,
    themePreset: 'default',
    cardStyle: 'default',
    cardRadius: 'default',
    transparent: false,
    bgOpacity: 0,
    glyphModes: [...VALID_GLYPH_MODES]
};

export const WIDGET_MUSEUM_COLORS = {
    '--bg-dark': '#1a1510',
    '--bg-card': '#2a2318',
    '--bg-card-hover': '#3a3228',
    '--text-primary': '#f0e6d2',
    '--text-secondary': '#b8a88a',
    '--accent-gold': '#C9A84C',
    '--accent-amber': '#B8860B',
    '--accent-foam': '#F5F0E8',
    '--border-color': '#8B7349',
    '--success': '#2ecc71',
    '--danger': '#c0392b'
};

const NOTHING_DARK_COLORS = {
    bg_dark: '#000000',
    bg_card: '#0D0D0D',
    bg_card_hover: '#1A1A1A',
    text_primary: '#FFFFFF',
    text_secondary: '#999999',
    accent_gold: '#FF3030',
    accent_amber: '#FFFFFF',
    border_color: '#2E2E2E',
    success: '#FFFFFF',
    danger: '#FF3030'
};

const NOTHING_LIGHT_COLORS = {
    bg_dark: '#FFFFFF',
    bg_card: '#F5F5F5',
    bg_card_hover: '#EAEAEA',
    text_primary: '#000000',
    text_secondary: '#555555',
    accent_gold: '#FF3030',
    accent_amber: '#000000',
    border_color: '#D4D4D4',
    success: '#000000',
    danger: '#FF3030'
};

// --- Settings Validation & Persistence ---

function normalizeThemePreset(preset) {
    if (preset === 'museum' || preset === 'custom') return preset;
    if (typeof preset === 'string' && Object.prototype.hasOwnProperty.call(Theme.THEME_PRESETS, preset)) {
        return preset;
    }
    return WIDGET_DEFAULTS.themePreset;
}

function normalizeCardStyle(style) {
    return VALID_CARD_STYLES.includes(style) ? style : WIDGET_DEFAULTS.cardStyle;
}

function normalizeCardRadius(radius) {
    return VALID_CARD_RADII.includes(radius) ? radius : WIDGET_DEFAULTS.cardRadius;
}

function clampBgOpacity(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return WIDGET_DEFAULTS.bgOpacity;
    const clamped = Math.max(0, Math.min(75, num));
    return Math.round(clamped / 5) * 5;
}

export function normalizeGlyphModes(raw) {
    if (!Array.isArray(raw)) return [...VALID_GLYPH_MODES];
    const seen = new Set();
    const out = [];
    for (const item of raw) {
        if (typeof item === 'string' && VALID_GLYPH_MODES.includes(item) && !seen.has(item)) {
            seen.add(item);
            out.push(item);
        }
    }
    return out.length > 0 ? out : [...VALID_GLYPH_MODES];
}

function normalizeWidgetSettings(raw) {
    return {
        syncTheme: raw.syncTheme === undefined ? WIDGET_DEFAULTS.syncTheme : Boolean(raw.syncTheme),
        themePreset: normalizeThemePreset(raw.themePreset),
        cardStyle: normalizeCardStyle(raw.cardStyle),
        cardRadius: normalizeCardRadius(raw.cardRadius),
        transparent: raw.transparent === undefined ? WIDGET_DEFAULTS.transparent : Boolean(raw.transparent),
        bgOpacity: clampBgOpacity(raw.bgOpacity),
        glyphModes: normalizeGlyphModes(raw.glyphModes)
    };
}

/**
 * Reads persisted widget customization settings from Storage.
 */
export function getWidgetSettings() {
    return normalizeWidgetSettings({
        syncTheme: Storage.getPreference('widget_sync_theme', WIDGET_DEFAULTS.syncTheme),
        themePreset: Storage.getPreference('widget_theme_preset', WIDGET_DEFAULTS.themePreset),
        cardStyle: Storage.getPreference('widget_card_style', WIDGET_DEFAULTS.cardStyle),
        cardRadius: Storage.getPreference('widget_card_radius', WIDGET_DEFAULTS.cardRadius),
        transparent: Storage.getPreference('widget_transparent', WIDGET_DEFAULTS.transparent),
        bgOpacity: Storage.getPreference('widget_bg_opacity', WIDGET_DEFAULTS.bgOpacity),
        glyphModes: Storage.getPreference('widget_glyph_modes', WIDGET_DEFAULTS.glyphModes)
    });
}

/**
 * Validates and persists partial widget settings, then triggers a non-blocking widget sync.
 */
export function saveWidgetSettings(partial = {}) {
    const current = getWidgetSettings();
    const next = normalizeWidgetSettings({ ...current, ...(partial && typeof partial === 'object' ? partial : {}) });

    Storage.savePreference('widget_sync_theme', next.syncTheme);
    Storage.savePreference('widget_theme_preset', next.themePreset);
    Storage.savePreference('widget_card_style', next.cardStyle);
    Storage.savePreference('widget_card_radius', next.cardRadius);
    Storage.savePreference('widget_transparent', next.transparent);
    Storage.savePreference('widget_bg_opacity', next.bgOpacity);
    Storage.savePreference('widget_glyph_modes', next.glyphModes);

    updateWidgetData().catch(() => {});
    return next;
}

// --- Color & Style Resolution ---

function isLightHex(hex) {
    if (!hex || typeof hex !== 'string') return false;
    let h = hex.trim().replace('#', '');
    if (h.length === 3) h = h.split('').map(c => c + c).join('');
    if (h.length !== 6) return false;
    const r = parseInt(h.slice(0, 2), 16) / 255;
    const g = parseInt(h.slice(2, 4), 16) / 255;
    const b = parseInt(h.slice(4, 6), 16) / 255;
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    return lum > 0.55;
}

function hexToRgba(hex, alpha) {
    if (!hex || typeof hex !== 'string') return `rgba(255, 192, 0, ${alpha})`;
    let h = hex.trim().replace('#', '');
    if (h.length === 3) h = h.split('').map(c => c + c).join('');
    if (h.length !== 6) return `rgba(255, 192, 0, ${alpha})`;
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function mapCssVarsToWidgetColors(rawColors) {
    const fallback = Theme.THEME_PRESETS.default.colors;
    return {
        bg_dark: rawColors['--bg-dark'] || fallback['--bg-dark'],
        bg_card: rawColors['--bg-card'] || fallback['--bg-card'],
        bg_card_hover: rawColors['--bg-card-hover'] || fallback['--bg-card-hover'],
        text_primary: rawColors['--text-primary'] || fallback['--text-primary'],
        text_secondary: rawColors['--text-secondary'] || fallback['--text-secondary'],
        accent_gold: rawColors['--accent-gold'] || fallback['--accent-gold'],
        accent_amber: rawColors['--accent-amber'] || fallback['--accent-amber'],
        border_color: rawColors['--border-color'] || fallback['--border-color'],
        success: rawColors['--success'] || fallback['--success'],
        danger: rawColors['--danger'] || fallback['--danger']
    };
}

/**
 * Resolves the effective widget style configuration from saved or overridden settings.
 */
export function resolveWidgetStyle(overrideSettings = null) {
    const base = getWidgetSettings();
    const settings = overrideSettings && typeof overrideSettings === 'object'
        ? normalizeWidgetSettings({ ...base, ...overrideSettings })
        : base;

    const syncWithApp = settings.syncTheme;
    let museum = false;
    let themePreset = 'default';
    let cardStyle = 'default';
    let cardRadius = 'default';
    let rawColors;

    if (syncWithApp) {
        museum = Boolean(Storage.getPreference('museumThemeEnabled', false));
        themePreset = museum ? 'museum' : normalizeThemePreset(Theme.getActivePreset());
        rawColors = museum ? { ...WIDGET_MUSEUM_COLORS } : Theme.getActiveColors();
        cardStyle = normalizeCardStyle(Storage.getPreference('pref_card_style', 'default'));
        cardRadius = normalizeCardRadius(Storage.getPreference('pref_card_radius', 'default'));
    } else {
        themePreset = settings.themePreset;
        museum = themePreset === 'museum';
        cardStyle = settings.cardStyle;
        cardRadius = settings.cardRadius;

        if (museum) {
            rawColors = { ...WIDGET_MUSEUM_COLORS };
        } else if (themePreset === 'custom') {
            rawColors = { ...Theme.THEME_PRESETS.default.colors, ...(Theme.getCustomTheme() || {}) };
        } else {
            const presetObj = Theme.THEME_PRESETS[themePreset] || Theme.THEME_PRESETS.default;
            rawColors = { ...presetObj.colors };
        }
    }

    const presetMeta = (!museum && themePreset !== 'custom') ? Theme.THEME_PRESETS[themePreset] : null;
    const isLight = presetMeta?.scheme === 'light' || isLightHex(rawColors['--bg-dark']);
    const colorScheme = isLight ? 'light' : 'dark';

    let colors = mapCssVarsToWidgetColors(rawColors);
    if (cardStyle === 'nothing') {
        colors = isLight ? { ...NOTHING_LIGHT_COLORS } : { ...NOTHING_DARK_COLORS };
    }

    const transparent = Boolean(settings.transparent);
    const bgOpacity = transparent ? clampBgOpacity(settings.bgOpacity) : 100;

    return {
        sync_with_app: syncWithApp,
        theme_preset: themePreset,
        card_style: cardStyle,
        card_radius: cardRadius,
        color_scheme: colorScheme,
        transparent,
        bg_opacity: bgOpacity,
        museum,
        colors
    };
}

// --- Payload & Sync ---

function formatTime(hours) {
    if (hours <= 0) return '✅';
    const h = Math.floor(hours);
    const m = Math.round((hours - h) * 60);
    if (h > 0 && m > 0) return `${h}h${String(m).padStart(2, '0')}`;
    if (h > 0) return `${h}h`;
    return `${m}min`;
}

function getMonthlyTastingCount(now) {
    const allData = Storage.getAllUserData();
    const thisMonth = now.getMonth();
    const thisYear = now.getFullYear();
    let monthlyCount = 0;

    for (const entry of Object.values(allData)) {
        if (entry && entry.history) {
            for (const h of entry.history) {
                const d = new Date(h.date);
                if (d.getMonth() === thisMonth && d.getFullYear() === thisYear) {
                    monthlyCount++;
                }
            }
        }
    }
    return monthlyCount;
}

function getVehicleEmoji() {
    const vehicle = Storage.getPreference('bac_vehicle', 'voiture');
    if (vehicle === 'moto') return '🏍️';
    if (vehicle === 'velo') return '🚲';
    if (vehicle === 'pieton' || vehicle === 'pedestrian' || vehicle === 'ne_conduit_pas' || vehicle === 'none') {
        return '🚶';
    }
    return '🚗';
}

function formatMonthlyLabel(monthlyCount) {
    const key = 'widget_monthly_label';
    const translated = i18n.t(key, { count: monthlyCount });
    if (!translated || translated === key) {
        return `${monthlyCount} ce mois`;
    }
    return translated;
}

function tTemplate(key, fallback) {
    const val = i18n.t(key);
    return (!val || val === key) ? fallback : val;
}

function formatLiveCurve(curve) {
    if (!Array.isArray(curve) || curve.length === 0) return [];
    let sampled = curve;
    if (curve.length > 200) {
        const step = (curve.length - 1) / 199;
        sampled = [];
        for (let i = 0; i < 199; i++) {
            sampled.push(curve[Math.round(i * step)]);
        }
        sampled.push(curve[curve.length - 1]);
    }
    return sampled.map(pt => [Math.round(pt.time), Math.round(pt.bac * 1000) / 1000]);
}

function buildLiveLabels(isDriver, isBike, isBicycle) {
    const warnMsgKey = !isDriver
        ? 'bac_level_warning_msg_other'
        : (isBicycle ? 'bac_level_warning_msg_bike' : (isBike ? 'bac_level_warning_msg_moto' : 'bac_level_warning_msg_drive'));
    const dangerMsgKey = !isDriver
        ? 'bac_level_danger_msg_other'
        : (isBicycle ? 'bac_level_danger_msg_bike' : (isBike ? 'bac_level_danger_msg_moto' : 'bac_level_danger_msg_drive'));

    return {
        zero: {
            title: tTemplate('bac_level_zero_title', 'Sobre'),
            color: '#4CAF50',
            msg: tTemplate(isDriver ? 'bac_level_zero_msg_drive' : 'bac_level_zero_msg_other', '0.00 g/L — Apte')
        },
        ok: {
            title: tTemplate('bac_level_ok_title', 'Effet léger'),
            color: '#8BC34A',
            msg: tTemplate('bac_level_ok_msg', '{bac} g/L — Prudence')
        },
        caution: {
            title: tTemplate('bac_level_caution_title', 'Attention'),
            color: '#CDDC39',
            msg: tTemplate('bac_level_caution_msg', '{bac} g/L — Limite {limit} g/L')
        },
        warning: {
            title: tTemplate('bac_level_warning_title', 'Seuil dépassé'),
            color: '#FF9800',
            msg: tTemplate(warnMsgKey, '{bac} g/L — Attente {wait} ({time})')
        },
        danger: {
            title: tTemplate('bac_level_danger_title', 'Danger'),
            color: '#F44336',
            msg: tTemplate(dangerMsgKey, '{bac} g/L — Attente {wait}')
        },
        severe: {
            title: tTemplate('bac_level_severe_title', 'Ivresse sévère'),
            color: '#D32F2F',
            msg: tTemplate('bac_level_severe_msg', '{bac} g/L — Attente {wait}')
        },
        emergency: {
            title: tTemplate('bac_level_emergency_title', 'Urgence médicale'),
            color: '#ff5252',
            msg: tTemplate('bac_level_emergency_msg', 'Risque vital — Appelez les secours')
        },
        lethal: {
            title: tTemplate('bac_level_lethal_title', 'Dose létale'),
            color: '#ff1744',
            msg: tTemplate('bac_level_lethal_msg', 'Danger extrême — Urgence immédiate')
        }
    };
}

function buildLiveState(sim) {
    const rules = BAC.getCurrentRules() || { sanctionThreshold: 0.5, withdrawThreshold: 0.8 };
    const vehicle = Storage.getPreference('bac_vehicle', 'voiture');
    const isDriver = (vehicle !== 'pieton' && vehicle !== 'ne_conduit_pas' && vehicle !== 'none' && vehicle !== 'pedestrian' && vehicle !== 'gamer');
    const isBike = vehicle === 'velo' || vehicle === 'moto';
    const isBicycle = vehicle === 'velo';

    return {
        curve: formatLiveCurve(sim?.curve),
        sanction_threshold: rules.sanctionThreshold ?? 0.5,
        withdraw_threshold: rules.withdrawThreshold ?? 0.8,
        elimination_rate: 0.15,
        is_driver: isDriver,
        labels: buildLiveLabels(isDriver, isBike, isBicycle)
    };
}

function formatClockHHMM(ms) {
    const d = new Date(ms);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
}

function computeSessionPeak(curve, nowMs) {
    if (!Array.isArray(curve) || curve.length === 0) {
        return { peakBac: 0, peakTimeMs: null };
    }
    const lastPt = curve[curve.length - 1];
    if (!lastPt || nowMs > lastPt.time) {
        return { peakBac: 0, peakTimeMs: null };
    }

    const currentBac = interpolateBacAt(curve, nowMs);
    const hasFuture = curve.some(pt => pt && pt.time >= nowMs && pt.bac > 0.001);
    if (currentBac <= 0.001 && !hasFuture) {
        return { peakBac: 0, peakTimeMs: null };
    }

    let anchorIdx = 0;
    for (let i = 0; i < curve.length; i++) {
        if (curve[i].time <= nowMs) {
            anchorIdx = i;
        } else {
            break;
        }
    }
    let startIdx = anchorIdx;
    while (startIdx > 0 && curve[startIdx].bac > 0.001) {
        startIdx--;
    }

    let peakBac = 0;
    let peakTimeMs = null;
    for (let j = startIdx; j < curve.length; j++) {
        const pt = curve[j];
        if (pt && pt.bac > peakBac) {
            peakBac = pt.bac;
            peakTimeMs = pt.time;
        }
    }

    if (peakBac <= 0.001) {
        return { peakBac: 0, peakTimeMs: null };
    }
    return { peakBac, peakTimeMs };
}

/**
 * Builds the complete v2 widget payload JSON object.
 */
export function buildWidgetPayload(options = {}) {
    const now = options.now instanceof Date ? options.now : new Date();
    const style = resolveWidgetStyle(options.styleSettings || null);
    const glyphModes = normalizeGlyphModes(options.styleSettings?.glyphModes ?? getWidgetSettings().glyphModes);
    const bacEnabled = Boolean(Storage.getPreference('bac_enabled', true));
    const peakLabel = tTemplate('widget_peak_label', 'Pic');

    let bacValue = '0.00';
    let bacColor = '#4CAF50';
    let bacTitle = '';
    let bacMessage = '';
    let timeToDriveStr = '✅';
    let timeToZeroStr = '✅';
    let peakBacValue = '';
    let peakBacTime = '';
    let live = null;

    if (bacEnabled) {
        const sim = BAC.simulateBAC();
        const bacStatus = BAC.getBACStatus(sim);
        bacValue = sim.currentBAC.toFixed(2);
        bacColor = bacStatus.color;
        bacTitle = bacStatus.title;
        bacMessage = bacStatus.message;
        timeToDriveStr = formatTime(BAC.getHoursToDrive(sim));
        timeToZeroStr = formatTime(BAC.getHoursToZero(sim));
        live = buildLiveState(sim);

        const sessionPeak = computeSessionPeak(sim.curve, now.getTime());
        if (sessionPeak.peakBac > 0.001) {
            peakBacValue = sessionPeak.peakBac.toFixed(2);
            peakBacTime = sessionPeak.peakTimeMs ? formatClockHHMM(sessionPeak.peakTimeMs) : '';
        } else if (options.demoIfEmpty) {
            const demoCurve = buildDemoCurve();
            const demoPeak = demoCurve.reduce((best, pt) => (pt.bac > best.bac ? pt : best), demoCurve[0]);
            if (demoPeak && demoPeak.bac > 0.001) {
                peakBacValue = demoPeak.bac.toFixed(2);
                peakBacTime = formatClockHHMM(demoPeak.time);
            }
        }
    }

    const monthlyCount = getMonthlyTastingCount(now);
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');

    return {
        schema_version: 2,
        bac_value: bacValue,
        bac_unit: 'g/L',
        bac_color: bacColor,
        bac_title: bacTitle,
        bac_message: bacMessage,
        bac_enabled: bacEnabled,
        peak_bac_value: peakBacValue,
        peak_bac_time: peakBacTime,
        peak_label: peakLabel,
        time_to_drive: timeToDriveStr,
        time_to_zero: timeToZeroStr,
        monthly_count: String(monthlyCount),
        monthly_label: formatMonthlyLabel(monthlyCount),
        monthly_short: `${monthlyCount}/m`,
        vehicle_emoji: getVehicleEmoji(),
        header_label: style.card_style === 'nothing' ? 'BEERDEX // BAC' : 'BEERDEX',
        last_update: now.toISOString(),
        last_update_time: `${hh}:${mm}`,
        glyph_modes: glyphModes,
        style,
        live
    };
}

let isUpdating = false;
let updatePending = false;

/**
 * Pushes current BAC state, monthly stats, chart, and v2 style to the native Android widget.
 * No-op on web/non-native platforms.
 */
export async function updateWidgetData() {
    if (typeof window === 'undefined' || !window.Capacitor || !window.Capacitor.isNativePlatform()) return;

    if (isUpdating) {
        updatePending = true;
        return;
    }

    isUpdating = true;

    try {
        const WidgetBridgePlugin = window.Capacitor.Plugins?.WidgetBridgePlugin;
        if (!WidgetBridgePlugin) {
            console.warn('[WidgetBridge] Plugin not found');
            isUpdating = false;
            return;
        }

        const payload = buildWidgetPayload();
        const statusData = JSON.stringify(payload);
        const chartBase64 = payload.bac_enabled
            ? drawMiniChart(
                { color: payload.bac_color, title: payload.bac_title, message: payload.bac_message },
                payload.style
            )
            : '';

        await WidgetBridgePlugin.setItem({ key: 'widget_data_json', value: statusData, group: WIDGET_GROUP });
        await WidgetBridgePlugin.setItem({ key: 'bac_chart_base64', value: chartBase64 || '', group: WIDGET_GROUP });

        await WidgetBridgePlugin.setRegisteredWidgets({
            widgets: [
                'be.beerdex.app.offline.BeerdexWidgetProvider',
                'be.beerdex.app.online.BeerdexWidgetProvider',
                'be.beerdex.app.offline.BeerdexGlyphWidgetProvider',
                'be.beerdex.app.online.BeerdexGlyphWidgetProvider'
            ]
        });
        await WidgetBridgePlugin.reloadAllTimelines();
    } catch (e) {
        console.warn('[WidgetBridge] Update failed:', e);
    } finally {
        isUpdating = false;
        if (updatePending) {
            updatePending = false;
            setTimeout(updateWidgetData, 300);
        }
    }
}

// --- Mini-Chart Canvas Rendering ---

function traceSmoothSpline(ctx, points) {
    if (points.length < 2) return;
    ctx.moveTo(points[0].x, points[0].y);
    if (points.length === 2) {
        ctx.lineTo(points[1].x, points[1].y);
        return;
    }
    for (let i = 1; i < points.length - 1; i++) {
        const midX = (points[i].x + points[i + 1].x) / 2;
        const midY = (points[i].y + points[i + 1].y) / 2;
        ctx.quadraticCurveTo(points[i].x, points[i].y, midX, midY);
    }
    const last = points[points.length - 1];
    ctx.lineTo(last.x, last.y);
}

function interpolateBacAt(curve, targetTime) {
    if (targetTime <= curve[0].time) return curve[0].bac;
    if (targetTime >= curve[curve.length - 1].time) return curve[curve.length - 1].bac;
    for (let i = 0; i < curve.length - 1; i++) {
        const a = curve[i];
        const b = curve[i + 1];
        if (targetTime >= a.time && targetTime <= b.time) {
            const span = b.time - a.time || 1;
            const ratio = (targetTime - a.time) / span;
            return a.bac + (b.bac - a.bac) * ratio;
        }
    }
    return curve[0].bac;
}

function buildDemoCurve() {
    const now = Date.now();
    const start = now - 45 * 60 * 1000;
    const totalMs = 5 * 60 * 60 * 1000;
    const steps = 20;
    const points = [];

    for (let i = 0; i <= steps; i++) {
        const ratio = i / steps;
        const time = start + ratio * totalMs;
        // Smooth rise to ~0.48 around 15% of window, then gradual linear/smooth taper to 0
        let bac;
        if (ratio <= 0.15) {
            const rise = ratio / 0.15;
            bac = 0.48 * Math.sin((rise * Math.PI) / 2);
        } else {
            const fall = (ratio - 0.15) / 0.85;
            bac = Math.max(0, 0.48 * (1 - fall));
        }
        points.push({ time, bac });
    }
    return points;
}

/**
 * Draws the 600x200 retina mini-chart and returns raw base64 PNG (without data URL prefix), or ''.
 */
export function drawMiniChart(bacStatus, styleConfig = null, curveOverride = null) {
    if (typeof document === 'undefined') return '';
    const curve = Array.isArray(curveOverride) ? curveOverride : BAC.getBACCurveData();
    if (!curve || curve.length < 2) return '';

    const canvas = document.createElement('canvas');
    const width = 600;
    const height = 200;
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';

    ctx.clearRect(0, 0, width, height);

    const style = styleConfig || resolveWidgetStyle();
    const isLight = style.color_scheme === 'light';
    const isNothing = style.card_style === 'nothing';
    const isNeon = style.card_style === 'neon';

    const padX = 10;
    const padTop = 18;
    const padBottom = 10;
    const plotW = width - padX * 2;
    const plotH = height - padTop - padBottom;
    const plotBottom = height - padBottom;

    const tMin = curve[0].time;
    const tMax = curve[curve.length - 1].time;
    const tRange = tMax - tMin || 1;

    const rules = BAC.getCurrentRules() || { sanctionThreshold: 0.5, withdrawThreshold: 0.8 };
    const maxCurveBac = Math.max(...curve.map(d => d.bac), 0.1);
    const bacMax = Math.max(rules.withdrawThreshold || 0.8, maxCurveBac) * 1.1;

    const toX = (t) => padX + ((t - tMin) / tRange) * plotW;
    const toY = (b) => plotBottom - (Math.max(0, b) / bacMax) * plotH;

    const points = curve.map(pt => ({ x: toX(pt.time), y: toY(pt.bac) }));

    // Subtle baseline
    ctx.beginPath();
    ctx.moveTo(padX, plotBottom);
    ctx.lineTo(width - padX, plotBottom);
    ctx.strokeStyle = isLight ? 'rgba(0, 0, 0, 0.14)' : 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Dashed legal limit line + compact threshold label
    if (rules.sanctionThreshold > 0) {
        const yLimit = toY(rules.sanctionThreshold);
        const limitColor = isNothing
            ? (isLight ? 'rgba(0, 0, 0, 0.45)' : 'rgba(255, 255, 255, 0.45)')
            : '#FF9800';

        ctx.save();
        ctx.beginPath();
        ctx.strokeStyle = limitColor;
        ctx.lineWidth = 2;
        ctx.setLineDash([8, 6]);
        ctx.moveTo(padX, yLimit);
        ctx.lineTo(width - padX, yLimit);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.font = '600 18px sans-serif';
        ctx.fillStyle = limitColor;
        ctx.textAlign = 'right';
        ctx.textBaseline = 'bottom';
        ctx.fillText(String(rules.sanctionThreshold), width - padX - 4, Math.max(18, yLimit - 4));
        ctx.restore();
    }

    const curveColor = isNothing
        ? (isLight ? '#000000' : '#FFFFFF')
        : ((bacStatus && bacStatus.color) || style.colors?.accent_gold || '#FFC000');

    // Gradient area fill
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(points[0].x, plotBottom);
    ctx.lineTo(points[0].x, points[0].y);
    traceSmoothSpline(ctx, points);
    ctx.lineTo(points[points.length - 1].x, plotBottom);
    ctx.closePath();

    const grad = ctx.createLinearGradient(0, padTop, 0, plotBottom);
    grad.addColorStop(0, hexToRgba(curveColor, isNothing ? 0.2 : 0.36));
    grad.addColorStop(1, hexToRgba(curveColor, 0.0));
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.restore();

    // Smooth curve stroke
    ctx.save();
    ctx.beginPath();
    traceSmoothSpline(ctx, points);
    ctx.strokeStyle = curveColor;
    ctx.lineWidth = 5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (isNeon) {
        ctx.shadowColor = curveColor;
        ctx.shadowBlur = 14;
    }
    ctx.stroke();
    ctx.restore();

    // Peak BAC apex marker & label
    const peakPt = curve.reduce((best, pt) => (pt && pt.bac > best.bac ? pt : best), curve[0]);
    if (peakPt && peakPt.bac > 0.01) {
        const px = Math.max(padX + 6, Math.min(width - padX - 6, toX(peakPt.time)));
        const py = Math.max(padTop + 4, Math.min(plotBottom - 4, toY(peakPt.bac)));
        const peakColor = isNothing
            ? (peakPt.bac >= (rules.sanctionThreshold || 0.5) ? '#FF3030' : (isLight ? '#000000' : '#FFFFFF'))
            : (style.colors?.accent_gold || '#FFC000');

        ctx.save();
        ctx.beginPath();
        ctx.moveTo(px, py - 7);
        ctx.lineTo(px + 6, py);
        ctx.lineTo(px, py + 7);
        ctx.lineTo(px - 6, py);
        ctx.closePath();
        ctx.fillStyle = peakColor;
        ctx.fill();
        ctx.strokeStyle = isLight ? '#FFFFFF' : '#0A0A0C';
        ctx.lineWidth = 2;
        ctx.stroke();

        const peakText = `▲ ${peakPt.bac.toFixed(2)}`;
        ctx.font = '700 18px sans-serif';
        const tw = ctx.measureText(peakText).width;
        const labelX = Math.max(padX + 2, Math.min(width - padX - tw - 2, px - tw / 2));
        const labelY = py > padTop + 26 ? py - 10 : Math.min(plotBottom - 4, py + 24);
        ctx.fillStyle = peakColor;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
        ctx.fillText(peakText, labelX, labelY);
        ctx.restore();
    }

    // 'Now' vertical guide
    const nowTime = Math.max(tMin, Math.min(tMax, Date.now()));
    const nowX = toX(nowTime);
    const nowY = toY(interpolateBacAt(curve, nowTime));

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(nowX, padTop - 4);
    ctx.lineTo(nowX, plotBottom);
    ctx.strokeStyle = isLight ? 'rgba(28, 25, 23, 0.35)' : 'rgba(255, 255, 255, 0.45)';
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 5]);
    ctx.stroke();
    ctx.restore();

    // Glowing marker dot
    const dotColor = isNothing ? '#FF3030' : (isLight ? '#1c1917' : '#FFFFFF');
    ctx.save();
    ctx.beginPath();
    ctx.arc(nowX, nowY, 8, 0, 2 * Math.PI);
    ctx.fillStyle = dotColor;
    ctx.shadowColor = isNothing ? '#FF3030' : curveColor;
    ctx.shadowBlur = 10;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = curveColor;
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.restore();

    return canvas.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
}

/**
 * Draws the mini-chart and returns a full PNG data URL (or '' if empty/unavailable).
 */
export function drawMiniChartDataUrl(bacStatus, styleConfig = null, options = {}) {
    let curveOverride = null;
    if (options && options.demoIfEmpty) {
        const currentCurve = BAC.getBACCurveData();
        if (!currentCurve || currentCurve.length < 2) {
            curveOverride = buildDemoCurve();
        }
    }
    const base64 = drawMiniChart(bacStatus, styleConfig, curveOverride);
    return base64 ? `data:image/png;base64,${base64}` : '';
}
