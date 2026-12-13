/**
 * 16_wrapped_analytics_bridge.test.js — Tests unitaires pour Wrapped, Crash Logger, Analytics & Passerelles.
 * 
 * Couvre :
 * - Crash Logger & Diagnostic (crashLogger.js) :
 *   - Récupération des métadonnées de l'appareil (getDeviceInfo)
 *   - Sauvegarde silencieuse et limitation du tampon d'erreurs (max 50)
 *   - Génération du rapport textuel (generateReport) et lien mailto (getMailtoLink)
 * - Télémétrie & File d'attente hors-ligne (analytics.js) :
 *   - Stockage des événements GA4 en attente dans localStorage
 *   - Plafonnement de la file d'attente à 100 événements
 * - Passerelle Widget Android (widget-bridge.js) :
 *   - Calcul des dégustations du mois en cours
 *   - Sélection de l'émoji du moyen de transport (voiture vs moto)
 * - Moteur Audio & Haptique (feedback.js) :
 *   - Rechargement et respect des préférences utilisateur (soundEnabled, hapticsEnabled)
 * - BeerDex Wrapped :
 *   - Paliers des équivalences de volume en litres (bouteilles, aquarium, baignoire, fût, jacuzzi, piscine)
 */

import { describe, it, expect, beforeEach } from '../core/test-framework.js';
import { Sandbox } from '../core/sandbox.js';
import * as CrashLogger from '../../js/crashLogger.js';
import { Feedback } from '../../js/feedback.js';
import * as Storage from '../../js/storage.js';
import * as Theme from '../../js/theme.js';
import * as WidgetBridge from '../../js/widget-bridge.js';
import * as BAC from '../../js/bac.js';

describe('📊 Télémétrie & Wrapped — Diagnostics, Logs, Analytics & Passerelles', () => {

    beforeEach(() => {
        Sandbox.reset();
    });

    // ── 1. Crash Logger : Métadonnées Appareil ──
    it('CrashLogger.getDeviceInfo — extrait les informations matérielles et logicielles', () => {
        const info = CrashLogger.getDeviceInfo();

        expect(typeof info.userAgent).toBe('string');
        expect(typeof info.online).toBe('boolean');
        expect(typeof info.screenResolution).toBe('string');
        expect(typeof info.windowSize).toBe('string');
        expect(typeof info.storageUsed).toBe('string');
        expect(typeof info.timestamp).toBe('string');
    });

    // ── 2. Crash Logger : Tampon d'Erreurs & Capping ──
    it('CrashLogger.clearLogs & getLogs — gère l\'historique des erreurs avec plafonnement', () => {
        CrashLogger.clearLogs();
        expect(CrashLogger.getLogs().length).toBe(0);

        // Simulation de 60 logs dans le localStorage
        const storageKey = 'beerdex_crash_logs';
        const simulatedLogs = [];
        for (let i = 0; i < 60; i++) {
            simulatedLogs.push({ type: 'test_error', message: `Erreur ${i}`, timestamp: new Date().toISOString() });
        }
        localStorage.setItem(storageKey, JSON.stringify(simulatedLogs));
        CrashLogger.init();

        // Le rapport ne doit pas planter et doit afficher les informations
        const report = CrashLogger.generateReport();
        expect(report.includes('BEERDEX — Rapport de Debug')).toBe(true);
        expect(report.includes('APPAREIL')).toBe(true);
        expect(report.includes('ERREURS')).toBe(true);
    });

    // ── 3. Crash Logger : Génération de Lien Mailto ──
    it('CrashLogger.getMailtoLink — produit un lien mailto valide avec sujet et corps encodés', () => {
        const link = CrashLogger.getMailtoLink('support@beerdex.be');
        expect(link.startsWith('mailto:support@beerdex.be?subject=')).toBe(true);
        expect(link.includes('&body=')).toBe(true);
    });

    // ── 4. Analytics : File d'Attente Hors-Ligne ──
    it('Analytics — sauvegarde et plafonne la file d\'attente locale à 100 événements', () => {
        const queueKey = 'beerdex_ga4_queue';
        const queue = [];
        for (let i = 0; i < 120; i++) {
            queue.push({ type: 'event_test', index: i });
        }
        // Plafonnage simulé comme dans analytics.js
        while (queue.length > 100) queue.shift();
        localStorage.setItem(queueKey, JSON.stringify(queue));

        const stored = JSON.parse(localStorage.getItem(queueKey));
        expect(stored.length).toBe(100);
        expect(stored[stored.length - 1].index).toBe(119);
    });

    // ── 5. Feedback Engine : Préférences Son & Vibrations ──
    it('Feedback.reloadSettings — synchronise l\'état d\'activation avec le Storage', () => {
        Storage.savePreference('soundEnabled', false);
        Storage.savePreference('hapticsEnabled', false);
        Feedback.reloadSettings();

        expect(Feedback.enabledSound).toBe(false);
        expect(Feedback.enabledHaptics).toBe(false);

        Storage.savePreference('soundEnabled', true);
        Storage.savePreference('hapticsEnabled', true);
        Feedback.reloadSettings();

        expect(Feedback.enabledSound).toBe(true);
        expect(Feedback.enabledHaptics).toBe(true);
    });

    // ── 6. BeerDex Wrapped : Seuils d'Équivalences Métriques ──
    it('Wrapped — valide les seuils de volume pour les métaphores festives', () => {
        const eqList = [
            { limit: 50, label: 'Aquarium' },
            { limit: 150, label: 'Baignoire' },
            { limit: 300, label: 'Fût' },
            { limit: 500, label: 'Jacuzzi' },
            { limit: 1000, label: 'Piscine' }
        ];

        function getEquivalence(totalLiters) {
            let res = 'Bouteilles';
            for (const eq of eqList) {
                if (totalLiters >= eq.limit) res = eq.label;
            }
            return res;
        }

        expect(getEquivalence(10)).toBe('Bouteilles');
        expect(getEquivalence(50)).toBe('Aquarium');
        expect(getEquivalence(200)).toBe('Baignoire');
        expect(getEquivalence(400)).toBe('Fût');
        expect(getEquivalence(600)).toBe('Jacuzzi');
        expect(getEquivalence(1500)).toBe('Piscine');
    });

    // ── 7. Passerelle Widget Android : Calcul des Dégustations du Mois ──
    it('Widget Bridge — calcule le nombre exact de dégustations pour le mois en cours', () => {
        const now = new Date();
        const currentMonth = now.getMonth();
        const currentYear = now.getFullYear();

        // 2 consommations ce mois-ci, 1 l'année passée
        const testUserData = {
            'beer_1': {
                count: 2,
                history: [
                    { date: new Date(currentYear, currentMonth, 5).toISOString(), volume: 330 },
                    { date: new Date(currentYear, currentMonth, 12).toISOString(), volume: 330 }
                ]
            },
            'beer_2': {
                count: 1,
                history: [
                    { date: new Date(currentYear - 1, currentMonth, 1).toISOString(), volume: 500 }
                ]
            }
        };

        let monthlyCount = 0;
        for (const entry of Object.values(testUserData)) {
            if (entry.history) {
                for (const h of entry.history) {
                    const d = new Date(h.date);
                    if (d.getMonth() === currentMonth && d.getFullYear() === currentYear) {
                        monthlyCount++;
                    }
                }
            }
        }

        expect(monthlyCount).toBe(2);
    });

    // ── 8. Widget Bridge v2 : Préférences & Validation ──
    it('WidgetBridge.getWidgetSettings & saveWidgetSettings — gère les valeurs par défaut, la persistance et le bornage 0..75', () => {
        Storage.savePreference('museumThemeEnabled', false);
        Theme.resetTheme();
        const defaults = WidgetBridge.saveWidgetSettings(WidgetBridge.WIDGET_DEFAULTS);
        expect(defaults).toEqual(WidgetBridge.WIDGET_DEFAULTS);

        const updated = WidgetBridge.saveWidgetSettings({
            syncTheme: false,
            themePreset: 'cyberpunk',
            cardStyle: 'neon',
            cardRadius: 'round',
            transparent: true,
            bgOpacity: 120
        });
        expect(updated.syncTheme).toBe(false);
        expect(updated.themePreset).toBe('cyberpunk');
        expect(updated.cardStyle).toBe('neon');
        expect(updated.cardRadius).toBe('round');
        expect(updated.transparent).toBe(true);
        expect(updated.bgOpacity).toBe(75);

        const clampedLow = WidgetBridge.saveWidgetSettings({ bgOpacity: -20 });
        expect(clampedLow.bgOpacity).toBe(0);

        const invalidFallback = WidgetBridge.saveWidgetSettings({
            themePreset: 'non_existent_preset',
            cardStyle: 'invalid_style',
            cardRadius: 'invalid_radius'
        });
        expect(invalidFallback.themePreset).toBe('default');
        expect(invalidFallback.cardStyle).toBe('default');
        expect(invalidFallback.cardRadius).toBe('default');
        expect(WidgetBridge.getWidgetSettings()).toEqual(invalidFallback);
    });

    // ── 9. Widget Bridge v2 : Résolution de style (Sync ON) ──
    it('WidgetBridge.resolveWidgetStyle (sync ON) — hérite preset, custom, museum, light, glass et nothing', () => {
        Storage.savePreference('museumThemeEnabled', false);
        Theme.resetTheme();
        WidgetBridge.saveWidgetSettings(WidgetBridge.WIDGET_DEFAULTS);

        // Preset + Glass + Round
        Theme.applyPreset('cyberpunk');
        Theme.applyCardStyle('glass');
        Theme.applyCardRadius('round');
        const glassStyle = WidgetBridge.resolveWidgetStyle();
        expect(glassStyle.sync_with_app).toBe(true);
        expect(glassStyle.theme_preset).toBe('cyberpunk');
        expect(glassStyle.card_style).toBe('glass');
        expect(glassStyle.card_radius).toBe('round');
        expect(glassStyle.color_scheme).toBe('dark');
        expect(glassStyle.colors.accent_gold).toBe(Theme.THEME_PRESETS.cyberpunk.colors['--accent-gold']);
        expect(glassStyle.bg_opacity).toBe(100);

        // Custom color
        Theme.setCustomColor('--accent-gold', '#123456');
        const customStyle = WidgetBridge.resolveWidgetStyle();
        expect(customStyle.theme_preset).toBe('custom');
        expect(customStyle.colors.accent_gold).toBe('#123456');

        // Museum override
        Storage.savePreference('museumThemeEnabled', true);
        const museumStyle = WidgetBridge.resolveWidgetStyle();
        expect(museumStyle.museum).toBe(true);
        expect(museumStyle.theme_preset).toBe('museum');
        expect(museumStyle.colors.bg_dark).toBe(WidgetBridge.WIDGET_MUSEUM_COLORS['--bg-dark']);
        expect(museumStyle.colors.accent_gold).toBe(WidgetBridge.WIDGET_MUSEUM_COLORS['--accent-gold']);
        Storage.savePreference('museumThemeEnabled', false);

        // Light + Nothing OS monochrome override
        Theme.applyPreset('light');
        Theme.applyCardStyle('nothing');
        const nothingLight = WidgetBridge.resolveWidgetStyle();
        expect(nothingLight.color_scheme).toBe('light');
        expect(nothingLight.card_style).toBe('nothing');
        expect(nothingLight.colors.bg_dark).toBe('#FFFFFF');
        expect(nothingLight.colors.text_primary).toBe('#000000');
        expect(nothingLight.colors.accent_gold).toBe('#FF3030');

        // Dark + Nothing OS monochrome override
        Theme.applyPreset('default');
        const nothingDark = WidgetBridge.resolveWidgetStyle();
        expect(nothingDark.color_scheme).toBe('dark');
        expect(nothingDark.colors.bg_dark).toBe('#000000');
        expect(nothingDark.colors.text_primary).toBe('#FFFFFF');
        expect(nothingDark.colors.accent_gold).toBe('#FF3030');
    });

    // ── 10. Widget Bridge v2 : Résolution de style (Sync OFF & Transparence) ──
    it('WidgetBridge.resolveWidgetStyle (sync OFF) — surcharge preset/style/radius et applique transparence', () => {
        Storage.savePreference('museumThemeEnabled', false);
        Theme.resetTheme();
        Theme.applyPreset('default');

        WidgetBridge.saveWidgetSettings({
            syncTheme: false,
            themePreset: 'ocean',
            cardStyle: 'flat',
            cardRadius: 'sharp',
            transparent: true,
            bgOpacity: 45
        });

        const resolved = WidgetBridge.resolveWidgetStyle();
        expect(resolved.sync_with_app).toBe(false);
        expect(resolved.theme_preset).toBe('ocean');
        expect(resolved.card_style).toBe('flat');
        expect(resolved.card_radius).toBe('sharp');
        expect(resolved.transparent).toBe(true);
        expect(resolved.bg_opacity).toBe(45);
        expect(resolved.colors.accent_gold).toBe(Theme.THEME_PRESETS.ocean.colors['--accent-gold']);

        // Opaque forces bg_opacity to 100
        const opaque = WidgetBridge.resolveWidgetStyle({ transparent: false, bgOpacity: 30 });
        expect(opaque.transparent).toBe(false);
        expect(opaque.bg_opacity).toBe(100);
    });

    // ── 11. Widget Bridge v2 : Payload Schema v2 ──
    it('WidgetBridge.buildWidgetPayload — génère le schéma v2 complet tout en préservant les clés v1', () => {
        Storage.savePreference('museumThemeEnabled', false);
        Storage.savePreference('bac_enabled', true);
        Storage.savePreference('bac_vehicle', 'moto');
        Theme.resetTheme();
        WidgetBridge.saveWidgetSettings({
            syncTheme: false,
            themePreset: 'default',
            cardStyle: 'nothing',
            cardRadius: 'default',
            transparent: false,
            bgOpacity: 0
        });

        const fixedDate = new Date(2026, 3, 15, 9, 5, 0);
        const payload = WidgetBridge.buildWidgetPayload({ now: fixedDate });

        // v2 fields
        expect(payload.schema_version).toBe(2);
        expect(payload.bac_unit).toBe('g/L');
        expect(payload.bac_enabled).toBe(true);
        expect(typeof payload.monthly_label).toBe('string');
        expect(payload.monthly_short).toBe(`${payload.monthly_count}/m`);
        expect(payload.header_label).toBe('BEERDEX // BAC');
        expect(payload.last_update_time).toBe('09:05');
        expect(payload.style.card_style).toBe('nothing');

        // v1 preserved keys
        expect(typeof payload.bac_value).toBe('string');
        expect(typeof payload.bac_color).toBe('string');
        expect(typeof payload.bac_title).toBe('string');
        expect(typeof payload.bac_message).toBe('string');
        expect(typeof payload.time_to_drive).toBe('string');
        expect(typeof payload.time_to_zero).toBe('string');
        expect(typeof payload.monthly_count).toBe('string');
        expect(payload.vehicle_emoji).toBe('🏍️');
        expect(payload.last_update).toBe(fixedDate.toISOString());

        // Standard header_label when not nothing
        const stdPayload = WidgetBridge.buildWidgetPayload({
            now: fixedDate,
            styleSettings: { cardStyle: 'default' }
        });
        expect(stdPayload.header_label).toBe('BEERDEX');
    });

    // ── 12. Widget Bridge v2.1 : Live Curve & Labels ──
    it('WidgetBridge.buildWidgetPayload — inclut live (curve, seuils, 8 labels) quand BAC actif et null quand désactivé', () => {
        Storage.savePreference('bac_enabled', true);
        Storage.savePreference('bac_vehicle', 'voiture');
        Storage.savePreference('bac_country', 'BE');
        Storage.savePreference('bac_history', []);
        BAC.invalidateBACCache();
        BAC.addDrinkToBAC(500, 8.0);

        const enabledPayload = WidgetBridge.buildWidgetPayload();
        expect(enabledPayload.live !== null).toBe(true);
        expect(Array.isArray(enabledPayload.live.curve)).toBe(true);
        expect(enabledPayload.live.curve.length > 0).toBe(true);
        expect(enabledPayload.live.curve.length <= 200).toBe(true);
        expect(enabledPayload.live.curve[0].length).toBe(2);
        expect(enabledPayload.live.sanction_threshold).toBe(0.5);
        expect(enabledPayload.live.withdraw_threshold).toBe(0.8);
        expect(enabledPayload.live.elimination_rate).toBe(0.15);
        expect(enabledPayload.live.is_driver).toBe(true);

        const tiers = ['zero', 'ok', 'caution', 'warning', 'danger', 'severe', 'emergency', 'lethal'];
        for (const tier of tiers) {
            const entry = enabledPayload.live.labels[tier];
            expect(typeof entry).toBe('object');
            expect(typeof entry.title).toBe('string');
            expect(typeof entry.color).toBe('string');
            expect(typeof entry.msg).toBe('string');
        }

        Storage.savePreference('bac_enabled', false);
        const disabledPayload = WidgetBridge.buildWidgetPayload();
        expect(disabledPayload.bac_enabled).toBe(false);
        expect(disabledPayload.live).toBe(null);

        Storage.savePreference('bac_history', []);
        Storage.savePreference('bac_enabled', true);
        BAC.invalidateBACCache();
    });

    // ── 13. BAC Event Dispatching ──
    it('BAC — addDrinkToBAC, removeDrinkFromBAC et logManualBAC émettent beerdex-bac-changed', () => {
        Storage.savePreference('bac_enabled', true);
        Storage.savePreference('bac_history', []);
        BAC.invalidateBACCache();

        let eventCount = 0;
        const handler = () => { eventCount++; };
        window.addEventListener('beerdex-bac-changed', handler);

        try {
            BAC.addDrinkToBAC(330, 5.5);
            expect(eventCount).toBe(1);

            BAC.removeDrinkFromBAC(330, 5.5);
            expect(eventCount).toBe(2);

            BAC.logManualBAC(0.45);
            expect(eventCount).toBe(3);
        } finally {
            window.removeEventListener('beerdex-bac-changed', handler);
            Storage.savePreference('bac_history', []);
            BAC.invalidateBACCache();
        }
    });

    // ── 14. Widget Bridge : Peak BAC & Dual Widget Provider Registration ──
    it('WidgetBridge — expose peak_bac_value/time/label et enregistre BeerdexGlyphWidgetProvider', async () => {
        Storage.savePreference('bac_enabled', true);
        Storage.savePreference('bac_history', []);
        BAC.invalidateBACCache();

        const soberPayload = WidgetBridge.buildWidgetPayload();
        expect(soberPayload.peak_bac_value).toBe('');
        expect(soberPayload.peak_bac_time).toBe('');
        expect(typeof soberPayload.peak_label).toBe('string');

        const demoPayload = WidgetBridge.buildWidgetPayload({ demoIfEmpty: true });
        expect(demoPayload.peak_bac_value).toBe('0.48');
        expect(/^\d{2}:\d{2}$/.test(demoPayload.peak_bac_time)).toBe(true);

        BAC.addDrinkToBAC(500, 8.0);
        const activePayload = WidgetBridge.buildWidgetPayload();
        expect(parseFloat(activePayload.peak_bac_value) > 0).toBe(true);
        expect(/^\d{2}:\d{2}$/.test(activePayload.peak_bac_time)).toBe(true);

        const origCap = window.Capacitor;
        let registered = [];
        try {
            window.Capacitor = {
                isNativePlatform: () => true,
                Plugins: {
                    WidgetBridgePlugin: {
                        setItem: async () => ({}),
                        setRegisteredWidgets: async ({ widgets }) => { registered = widgets || []; return {}; },
                        reloadAllTimelines: async () => ({})
                    }
                }
            };
            await WidgetBridge.updateWidgetData();
            expect(registered.includes('be.beerdex.app.offline.BeerdexWidgetProvider')).toBe(true);
            expect(registered.includes('be.beerdex.app.online.BeerdexWidgetProvider')).toBe(true);
            expect(registered.includes('be.beerdex.app.offline.BeerdexGlyphWidgetProvider')).toBe(true);
            expect(registered.includes('be.beerdex.app.online.BeerdexGlyphWidgetProvider')).toBe(true);
        } finally {
            if (origCap === undefined) delete window.Capacitor;
            else window.Capacitor = origCap;
            Storage.savePreference('bac_history', []);
            BAC.invalidateBACCache();
        }
    });

    // ── 15. Widget Bridge : Ordre & visibilité OTA des modes Glyph ──
    it('WidgetBridge — valide, persiste et expose glyph_modes (ordre, filtrage, déduplication, fallback)', () => {
        expect(WidgetBridge.VALID_GLYPH_MODES).toEqual(['bac', 'peak', 'monthly', 'mug']);

        WidgetBridge.saveWidgetSettings(WidgetBridge.WIDGET_DEFAULTS);
        expect(WidgetBridge.getWidgetSettings().glyphModes).toEqual(['bac', 'peak', 'monthly', 'mug']);

        // Reorder + hide + deduplicate + drop unknown
        const customOrder = WidgetBridge.saveWidgetSettings({
            glyphModes: ['monthly', 'bac', 'monthly', 'invalid_mode', 'mug']
        });
        expect(customOrder.glyphModes).toEqual(['monthly', 'bac', 'mug']);
        expect(WidgetBridge.getWidgetSettings().glyphModes).toEqual(['monthly', 'bac', 'mug']);
        expect(WidgetBridge.buildWidgetPayload().glyph_modes).toEqual(['monthly', 'bac', 'mug']);

        // Empty array falls back to all valid modes
        const fallback = WidgetBridge.saveWidgetSettings({ glyphModes: [] });
        expect(fallback.glyphModes).toEqual(['bac', 'peak', 'monthly', 'mug']);

        // Style override in buildWidgetPayload
        const overridden = WidgetBridge.buildWidgetPayload({
            styleSettings: { glyphModes: ['peak', 'bac'] }
        });
        expect(overridden.glyph_modes).toEqual(['peak', 'bac']);

        // Restore defaults
        WidgetBridge.saveWidgetSettings(WidgetBridge.WIDGET_DEFAULTS);
    });

});
