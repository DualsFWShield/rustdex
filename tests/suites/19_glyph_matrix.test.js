/**
 * 19_glyph_matrix.test.js — Unit tests for Nothing Phone (3) Glyph Matrix controller.
 */

import { describe, it, expect, beforeEach, afterEach } from '../core/test-framework.js';
import { Sandbox } from '../core/sandbox.js';
import * as Storage from '../../js/storage.js';
import * as BAC from '../../js/bac.js';
import * as GlyphMatrix from '../../js/glyph-matrix.js';

describe('💡 Glyph Matrix — Nothing Phone (3) 25x25 LED Controller', () => {
    let originalCapacitor;

    beforeEach(() => {
        Sandbox.reset();
        originalCapacitor = window.Capacitor;
        delete window.Capacitor;
        GlyphMatrix._resetSupportCacheForTests();
        Storage.savePreference('feat_glyph_matrix_enabled', true);
        Storage.savePreference('glyph_matrix_after_drink', 'pour_and_bac');
    });

    afterEach(() => {
        GlyphMatrix._resetSupportCacheForTests();
        if (originalCapacitor === undefined) {
            delete window.Capacitor;
        } else {
            window.Capacitor = originalCapacitor;
        }
    });

    it('Web fallback — isSupported() returns false and animations are silent no-ops', async () => {
        const supported = await GlyphMatrix.isSupported();
        expect(supported).toBe(false);
        expect(GlyphMatrix.getMatrixSize()).toBe(25);

        expect(await GlyphMatrix.init()).toBe(false);
        expect(await GlyphMatrix.clear()).toBe(false);
        expect(await GlyphMatrix.playBeerPour()).toBe(false);
        expect(await GlyphMatrix.playBacStatus(0.35)).toBe(false);
        expect(await GlyphMatrix.playMonthlyCount(4)).toBe(false);
        expect(await GlyphMatrix.playRating(16)).toBe(false);
        expect(await GlyphMatrix.playCheckmark()).toBe(false);
        expect(await GlyphMatrix.playAchievement()).toBe(false);
        expect(await GlyphMatrix.playRarityReveal('rare')).toBe(false);
        expect(await GlyphMatrix.playLiveDashboard()).toBe(false);
        expect(await GlyphMatrix.onBeerDrunk()).toBe(false);
        expect(await GlyphMatrix.test('pour')).toBe(false);
    });

    it('Frame builders — createEmptyFrame, bitmapToPixels, canvasToPixels & renderTextPixels', () => {
        const empty = GlyphMatrix.createEmptyFrame(25);
        expect(empty.length).toBe(625);
        expect(empty.every(v => v === 0)).toBe(true);

        const fullRows = Array(25).fill('#'.repeat(25));
        const masked = GlyphMatrix.bitmapToPixels(fullRows, 300, 25, true);
        expect(masked.length).toBe(625);
        // Corner (0,0) is outside 25x25 circle -> must be 0
        expect(masked[0]).toBe(0);
        expect(masked[24]).toBe(0);
        // Center (12,12) is inside circle and clamped to 255
        expect(masked[12 * 25 + 12]).toBe(255);

        const canvas = document.createElement('canvas');
        canvas.width = 25;
        canvas.height = 25;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, 25, 25);
        const fromCanvas = GlyphMatrix.canvasToPixels(canvas, 25, true);
        expect(fromCanvas.length).toBe(625);
        expect(fromCanvas[0]).toBe(0);
        expect(fromCanvas[12 * 25 + 12]).toBe(255);

        const textPixels = GlyphMatrix.renderTextPixels('0.48');
        expect(textPixels.length).toBe(625);
        expect(textPixels.some(v => v > 0)).toBe(true);
    });

    it('Preferences — isEnabled/setEnabled & getAfterDrinkMode/setAfterDrinkMode', async () => {
        const calls = [];
        window.Capacitor = {
            Plugins: {
                GlyphMatrix: {
                    isSupported: async () => ({ supported: true, matrixSize: 25 }),
                    init: async () => ({ initialized: true }),
                    setFrame: async ({ pixels }) => { calls.push(['setFrame', pixels.length]); return { rendered: true }; },
                    clear: async () => { calls.push(['clear']); return { cleared: true }; }
                }
            }
        };

        expect(await GlyphMatrix.isSupported()).toBe(true);
        expect(GlyphMatrix.isEnabled()).toBe(true);
        expect(GlyphMatrix.setEnabled(false)).toBe(false);
        expect(GlyphMatrix.isEnabled()).toBe(false);
        // Wait microtask for clear()
        await new Promise(r => setTimeout(r, 10));
        expect(calls.some(c => c[0] === 'clear')).toBe(true);

        expect(GlyphMatrix.setAfterDrinkMode('dashboard')).toBe('dashboard');
        expect(GlyphMatrix.getAfterDrinkMode()).toBe('dashboard');
        expect(GlyphMatrix.setAfterDrinkMode('invalid_mode')).toBe('pour_and_bac');
    });

    it('Mocked native plugin — executes animations and cancels overlapping runs cleanly', async () => {
        const frames = [];
        let clearedCount = 0;
        window.Capacitor = {
            Plugins: {
                GlyphMatrix: {
                    isSupported: async () => ({ supported: true, matrixSize: 25 }),
                    init: async () => ({ initialized: true }),
                    setFrame: async ({ pixels }) => {
                        frames.push(pixels);
                        return { rendered: true };
                    },
                    clear: async () => {
                        clearedCount++;
                        return { cleared: true };
                    }
                }
            }
        };

        expect(await GlyphMatrix.isSupported()).toBe(true);
        expect(await GlyphMatrix.init()).toBe(true);

        // Start pour and immediately override with bacStatus -> pour should cancel cleanly
        const p1 = GlyphMatrix.playBeerPour({ isFirstTime: true });
        const p2 = GlyphMatrix.playBacStatus(0.32, 0.5);
        const [r1, r2] = await Promise.all([p1, p2]);
        expect(r1).toBe(false);
        expect(r2).toBe(true);

        expect(await GlyphMatrix.playMonthlyCount(7)).toBe(true);
        expect(await GlyphMatrix.playRating(19, 20)).toBe(true);
        expect(await GlyphMatrix.playCheckmark()).toBe(true);
        expect(await GlyphMatrix.playAchievement()).toBe(true);
        expect(await GlyphMatrix.playRarityReveal('legendaire')).toBe(true);

        Storage.savePreference('bac_enabled', true);
        Storage.savePreference('bac_history', []);
        BAC.invalidateBACCache();
        expect(await GlyphMatrix.playLiveDashboard()).toBe(true);

        expect(frames.length > 0).toBe(true);
        expect(frames.every(f => Array.isArray(f) && f.length === 625)).toBe(true);

        await GlyphMatrix.clear();
        expect(clearedCount > 0).toBe(true);
    });

    it('openToysManager() — returns false on web and true when native plugin resolves { opened: true }', async () => {
        expect(await GlyphMatrix.openToysManager()).toBe(false);

        window.Capacitor = {
            Plugins: {
                GlyphMatrix: {
                    openToysManager: async () => ({ opened: true })
                }
            }
        };
        expect(await GlyphMatrix.openToysManager()).toBe(true);
    });

    it('isSupported() — does not permanently cache false when Capacitor plugin is attached later', async () => {
        expect(await GlyphMatrix.isSupported()).toBe(false);

        window.Capacitor = {
            Plugins: {
                GlyphMatrix: {
                    isSupported: async () => ({ supported: true, matrixSize: 25 })
                }
            }
        };

        expect(await GlyphMatrix.isSupported()).toBe(true);
    });
});
