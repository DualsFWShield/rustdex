/**
 * glyph-matrix.js
 * Nothing Phone (3) 25x25 Glyph Matrix LED controller for Beerdex.
 * All calls are hardware-gated, non-throwing, and silent no-ops on unsupported/web platforms.
 */

import * as Storage from './storage.js';
import * as BAC from './bac.js';

export const MATRIX_SIZE = 25;
export const AFTER_DRINK_MODES = ['pour_and_bac', 'pour_and_monthly', 'pour_only', 'dashboard'];

const PREF_ENABLED = 'feat_glyph_matrix_enabled';
const PREF_AFTER_DRINK = 'glyph_matrix_after_drink';

let _supportedCache = null;
let _matrixSizeCache = MATRIX_SIZE;
let _initialized = false;
let _lifecycleBound = false;

let _animToken = 0;
let _autoClearTimer = null;
const _frameTimers = new Set();

function getPlugin() {
    if (typeof window === 'undefined') return null;
    return window.Capacitor?.Plugins?.GlyphMatrix || null;
}

function clampByte(val) {
    const n = Math.round(Number(val) || 0);
    return Math.max(0, Math.min(255, n));
}

function isInsideCircle(x, y, size) {
    const center = (size - 1) / 2;
    const radius = size / 2;
    const dx = x - center;
    const dy = y - center;
    return (dx * dx + dy * dy) <= (radius * radius);
}

function _cancelActiveAnimation() {
    _animToken++;
    if (_autoClearTimer !== null) {
        clearTimeout(_autoClearTimer);
        _autoClearTimer = null;
    }
    for (const t of _frameTimers) {
        clearTimeout(t);
    }
    _frameTimers.clear();
}

function _wait(ms, token) {
    return new Promise((resolve) => {
        if (token !== _animToken) {
            resolve(false);
            return;
        }
        const timer = setTimeout(() => {
            _frameTimers.delete(timer);
            resolve(token === _animToken);
        }, ms);
        _frameTimers.add(timer);
    });
}

function _scheduleAutoClear(delayMs, token) {
    if (_autoClearTimer !== null) {
        clearTimeout(_autoClearTimer);
    }
    _autoClearTimer = setTimeout(() => {
        _autoClearTimer = null;
        if (token === _animToken) {
            clear().catch(() => {});
        }
    }, delayMs);
}

function _bindLifecycleAutoClear() {
    if (_lifecycleBound || typeof document === 'undefined' || typeof window === 'undefined') return;
    _lifecycleBound = true;
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
            clear().catch(() => {});
        }
    });
    window.addEventListener('pagehide', () => {
        clear().catch(() => {});
    });
}

/**
 * Resets cached hardware support state (intended for unit tests).
 */
export function _resetSupportCacheForTests() {
    _cancelActiveAnimation();
    _supportedCache = null;
    _matrixSizeCache = MATRIX_SIZE;
    _initialized = false;
}

/**
 * Checks whether the native GlyphMatrix plugin is supported on this device.
 */
export async function isSupported() {
    if (_supportedCache !== null) return _supportedCache;
    try {
        const plugin = getPlugin();
        if (!plugin || typeof plugin.isSupported !== 'function') {
            _supportedCache = false;
            return false;
        }
        const res = await plugin.isSupported();
        _supportedCache = Boolean(res?.supported);
        const size = Number(res?.matrixSize);
        if (Number.isFinite(size) && size >= 5 && size <= 64) {
            _matrixSizeCache = Math.round(size);
        }
        return _supportedCache;
    } catch {
        _supportedCache = false;
        return false;
    }
}

export function getMatrixSize() {
    return _matrixSizeCache;
}

export function isEnabled() {
    return Boolean(Storage.getPreference(PREF_ENABLED, true));
}

export function setEnabled(enabled) {
    const val = Boolean(enabled);
    Storage.savePreference(PREF_ENABLED, val);
    if (!val) {
        clear().catch(() => {});
    }
    return val;
}

export function getAfterDrinkMode() {
    const mode = Storage.getPreference(PREF_AFTER_DRINK, 'pour_and_bac');
    return AFTER_DRINK_MODES.includes(mode) ? mode : 'pour_and_bac';
}

export function setAfterDrinkMode(mode) {
    const valid = AFTER_DRINK_MODES.includes(mode) ? mode : 'pour_and_bac';
    Storage.savePreference(PREF_AFTER_DRINK, valid);
    return valid;
}

/**
 * Initializes the native GlyphMatrix service if supported.
 */
export async function init() {
    try {
        const supported = await isSupported();
        if (!supported) return false;
        _bindLifecycleAutoClear();
        if (_initialized) return true;
        const plugin = getPlugin();
        if (!plugin || typeof plugin.init !== 'function') return false;
        const res = await plugin.init();
        _initialized = Boolean(res?.initialized ?? true);
        return _initialized;
    } catch {
        return false;
    }
}

/**
 * Cancels any running animation and clears the LED matrix.
 */
export async function clear() {
    _cancelActiveAnimation();
    try {
        const plugin = getPlugin();
        if (!plugin || typeof plugin.clear !== 'function') return false;
        if (_supportedCache === false) return false;
        await plugin.clear();
        return true;
    } catch {
        return false;
    }
}

/**
 * Opens the Nothing OS Glyph Toys manager on supported devices.
 */
export async function openToysManager() {
    try {
        const fn = typeof window !== 'undefined'
            ? window.Capacitor?.Plugins?.GlyphMatrix?.openToysManager
            : null;
        if (typeof fn !== 'function') return false;
        const res = await fn();
        return Boolean(res?.opened);
    } catch {
        return false;
    }
}

async function _ensureReady() {
    if (!isEnabled()) return false;
    const supported = await isSupported();
    if (!supported) return false;
    if (!_initialized) {
        await init();
    }
    return Boolean(getPlugin());
}

async function _sendFrame(pixels, token) {
    if (token !== _animToken) return false;
    try {
        const plugin = getPlugin();
        if (!plugin || typeof plugin.setFrame !== 'function') return false;
        await plugin.setFrame({ pixels });
        return true;
    } catch {
        return false;
    }
}

// --- Frame & Pixel Builders ---

export function createEmptyFrame(size = MATRIX_SIZE) {
    return Array(size * size).fill(0);
}

/**
 * Converts ASCII bitmap rows into a flat 0..255 pixel array with optional circular mask.
 */
export function bitmapToPixels(rows, brightness = 255, size = MATRIX_SIZE, circularMask = true) {
    const pixels = createEmptyFrame(size);
    if (!Array.isArray(rows) || rows.length === 0) return pixels;

    const b = clampByte(brightness);
    const rowCount = rows.length;
    const colCount = Math.max(...rows.map(r => String(r || '').length), 0);
    const offsetY = Math.floor((size - rowCount) / 2);
    const offsetX = Math.floor((size - colCount) / 2);

    for (let r = 0; r < rowCount; r++) {
        const rowStr = String(rows[r] || '');
        const y = offsetY + r;
        if (y < 0 || y >= size) continue;
        for (let c = 0; c < rowStr.length; c++) {
            const x = offsetX + c;
            if (x < 0 || x >= size) continue;
            if (circularMask && !isInsideCircle(x, y, size)) continue;

            const ch = rowStr[c];
            if (ch === '#' || ch === '*' || ch === 'X' || ch === '1') {
                pixels[y * size + x] = b;
            } else if (ch >= '2' && ch <= '9') {
                pixels[y * size + x] = clampByte((Number(ch) / 9) * b);
            }
        }
    }
    return pixels;
}

/**
 * Samples an HTMLCanvasElement into a flat 0..255 pixel array.
 */
export function canvasToPixels(canvas, size = MATRIX_SIZE, circularMask = true) {
    const pixels = createEmptyFrame(size);
    if (!canvas || typeof canvas.getContext !== 'function') return pixels;

    try {
        let srcCtx = null;
        if (canvas.width === size && canvas.height === size) {
            srcCtx = canvas.getContext('2d');
        } else if (typeof document !== 'undefined') {
            const tmp = document.createElement('canvas');
            tmp.width = size;
            tmp.height = size;
            const tCtx = tmp.getContext('2d');
            if (!tCtx) return pixels;
            tCtx.drawImage(canvas, 0, 0, size, size);
            srcCtx = tCtx;
        }
        if (!srcCtx) return pixels;

        const data = srcCtx.getImageData(0, 0, size, size).data;
        for (let y = 0; y < size; y++) {
            for (let x = 0; x < size; x++) {
                if (circularMask && !isInsideCircle(x, y, size)) continue;
                const idx = (y * size + x) * 4;
                const a = data[idx + 3] / 255;
                const lum = 0.2126 * data[idx] + 0.7152 * data[idx + 1] + 0.0722 * data[idx + 2];
                pixels[y * size + x] = clampByte(lum * a);
            }
        }
    } catch {
        return createEmptyFrame(size);
    }
    return pixels;
}

// Crisp 3x5 / 4x5 pixel font glyphs
const FONT_GLYPHS = {
    '0': ['###', '#.#', '#.#', '#.#', '###'],
    '1': ['.#.', '##.', '.#.', '.#.', '###'],
    '2': ['###', '..#', '###', '#..', '###'],
    '3': ['###', '..#', '###', '..#', '###'],
    '4': ['#.#', '#.#', '###', '..#', '..#'],
    '5': ['###', '#..', '###', '..#', '###'],
    '6': ['###', '#..', '###', '#.#', '###'],
    '7': ['###', '..#', '..#', '.#.', '.#.'],
    '8': ['###', '#.#', '###', '#.#', '###'],
    '9': ['###', '#.#', '###', '..#', '###'],
    '.': ['.', '.', '.', '.', '#'],
    '/': ['..#', '..#', '.#.', '#..', '#..'],
    '+': ['...', '.#.', '###', '.#.', '...'],
    '!': ['#', '#', '#', '.', '#'],
    '-': ['...', '...', '###', '...', '...'],
    ':': ['.', '#', '.', '#', '.'],
    'g': ['...', '###', '#.#', '###', '..#'],
    'L': ['#..', '#..', '#..', '#..', '###'],
    ' ': ['..', '..', '..', '..', '..']
};

/**
 * Renders short text into a centered 25x25 pixel array using a crisp pixel font.
 */
export function renderTextPixels(text, options = {}) {
    const size = options.size || MATRIX_SIZE;
    const brightness = clampByte(options.brightness ?? 255);
    const circularMask = options.circularMask !== false;
    const yOffset = Number(options.yOffset) || 0;
    const pixels = createEmptyFrame(size);

    const str = String(text ?? '');
    if (!str) return pixels;

    const glyphs = [];
    for (const ch of str) {
        if (FONT_GLYPHS[ch]) {
            glyphs.push(FONT_GLYPHS[ch]);
        } else if (FONT_GLYPHS[ch.toUpperCase()]) {
            glyphs.push(FONT_GLYPHS[ch.toUpperCase()]);
        } else if (FONT_GLYPHS[ch.toLowerCase()]) {
            glyphs.push(FONT_GLYPHS[ch.toLowerCase()]);
        }
    }
    if (glyphs.length === 0) return pixels;

    const glyphH = 5;
    const totalW = glyphs.reduce((acc, g) => acc + g[0].length, 0) + (glyphs.length - 1);
    let cursorX = Math.floor((size - totalW) / 2);
    const startY = Math.floor((size - glyphH) / 2) + yOffset;

    for (const glyph of glyphs) {
        const gw = glyph[0].length;
        for (let r = 0; r < glyphH; r++) {
            const y = startY + r;
            if (y < 0 || y >= size) continue;
            for (let c = 0; c < gw; c++) {
                const x = cursorX + c;
                if (x < 0 || x >= size) continue;
                if (circularMask && !isInsideCircle(x, y, size)) continue;
                if (glyph[r][c] === '#') {
                    pixels[y * size + x] = brightness;
                }
            }
        }
        cursorX += gw + 1;
    }
    return pixels;
}

// --- Animations ---

function buildBeerMugFrame(fillLevel, foamPhase = 0, size = MATRIX_SIZE) {
    const pixels = createEmptyFrame(size);
    // Mug body: x=7..16, y=7..19; Handle: x=17..19, y=10..16
    for (let y = 7; y <= 19; y++) {
        for (let x = 7; x <= 16; x++) {
            const isBorder = (x === 7 || x === 16 || y === 19);
            if (isBorder) {
                pixels[y * size + x] = 220;
            } else {
                const fillTop = Math.round(18 - fillLevel * 10);
                if (y >= fillTop) {
                    const isFoam = y <= fillTop + 1 && fillLevel > 0.25;
                    pixels[y * size + x] = isFoam ? (foamPhase % 2 === 0 ? 255 : 210) : 140;
                }
            }
        }
    }
    // Handle
    for (let y = 10; y <= 16; y++) {
        for (let x = 17; x <= 19; x++) {
            if (y === 10 || y === 16 || x === 19) {
                if (isInsideCircle(x, y, size)) {
                    pixels[y * size + x] = 200;
                }
            }
        }
    }
    return pixels;
}

function buildRingFrame(size = MATRIX_SIZE, brightness = 255, thickness = 1.6) {
    const pixels = createEmptyFrame(size);
    const center = (size - 1) / 2;
    const outerR = size / 2 - 0.5;
    const innerR = outerR - thickness;
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const dist = Math.hypot(x - center, y - center);
            if (dist <= outerR && dist >= innerR) {
                pixels[y * size + x] = clampByte(brightness);
            }
        }
    }
    return pixels;
}

function mergeFrames(a, b) {
    return a.map((v, i) => Math.max(v, b[i] || 0));
}

export async function playBeerPour({ isFirstTime = false } = {}) {
    if (!(await _ensureReady())) return false;
    _cancelActiveAnimation();
    const token = _animToken;
    const size = getMatrixSize();
    const steps = [0.15, 0.35, 0.6, 0.85, 1.0];

    for (let i = 0; i < steps.length; i++) {
        let frame = buildBeerMugFrame(steps[i], i, size);
        if (isFirstTime && i >= 3) {
            frame = mergeFrames(frame, buildRingFrame(size, 180, 1.2));
        }
        await _sendFrame(frame, token);
        if (!(await _wait(160, token))) return false;
    }
    _scheduleAutoClear(3500, token);
    return true;
}

export async function playBacStatus(bacValue, limit = 0.5) {
    if (!(await _ensureReady())) return false;
    _cancelActiveAnimation();
    const token = _animToken;
    const size = getMatrixSize();

    const bac = Math.max(0, Number(bacValue) || 0);
    if (bac >= limit) {
        return playBacAlert(bac, limit);
    }

    const text = bac.toFixed(2);
    const frame = mergeFrames(
        buildRingFrame(size, bac > 0 ? 150 : 90, 1.2),
        renderTextPixels(text, { size, brightness: 255 })
    );
    await _sendFrame(frame, token);
    _scheduleAutoClear(4000, token);
    return true;
}

export async function playBacAlert(bacValue, limit = 0.5) {
    if (!(await _ensureReady())) return false;
    _cancelActiveAnimation();
    const token = _animToken;
    const size = getMatrixSize();

    const bac = Math.max(0, Number(bacValue) || 0);
    const text = `${bac.toFixed(2)}!`;
    const alertText = renderTextPixels(text, { size, brightness: 255 });

    for (let pulse = 0; pulse < 3; pulse++) {
        const ring = buildRingFrame(size, pulse % 2 === 0 ? 255 : 100, 2.0);
        await _sendFrame(mergeFrames(ring, alertText), token);
        if (!(await _wait(320, token))) return false;
    }
    _scheduleAutoClear(4500, token);
    return true;
}

export async function playMonthlyCount(count) {
    if (!(await _ensureReady())) return false;
    _cancelActiveAnimation();
    const token = _animToken;
    const size = getMatrixSize();
    const safeCount = Math.max(0, Math.round(Number(count) || 0));

    const frame = mergeFrames(
        buildRingFrame(size, 110, 1.0),
        renderTextPixels(String(safeCount), { size, brightness: 255 })
    );
    await _sendFrame(frame, token);
    _scheduleAutoClear(3500, token);
    return true;
}

export async function playRating(score, maxScore = 20) {
    if (!(await _ensureReady())) return false;
    _cancelActiveAnimation();
    const token = _animToken;
    const size = getMatrixSize();
    const num = Math.max(0, Number(score) || 0);
    const label = Number.isInteger(num) ? `${num}/${maxScore}` : `${num.toFixed(1)}`;

    const frame = renderTextPixels(label, { size, brightness: 255 });
    await _sendFrame(frame, token);
    _scheduleAutoClear(3500, token);
    return true;
}

export async function playCheckmark() {
    if (!(await _ensureReady())) return false;
    _cancelActiveAnimation();
    const token = _animToken;
    const size = getMatrixSize();

    const checkRows = [
        '...........#',
        '..........##',
        '.........##.',
        '.#......##..',
        '.##....##...',
        '..##..##....',
        '...####.....',
        '....##......'
    ];
    const frame = mergeFrames(
        buildRingFrame(size, 140, 1.2),
        bitmapToPixels(checkRows, 255, size, true)
    );
    await _sendFrame(frame, token);
    _scheduleAutoClear(3500, token);
    return true;
}

export async function playAchievement() {
    if (!(await _ensureReady())) return false;
    _cancelActiveAnimation();
    const token = _animToken;
    const size = getMatrixSize();

    const trophyRows = [
        '#########',
        '#########',
        '.#######.',
        '..#####..',
        '...###...',
        '...###...',
        '..#####..'
    ];
    const trophy = bitmapToPixels(trophyRows, 255, size, true);
    for (let i = 0; i < 3; i++) {
        const ring = buildRingFrame(size, i % 2 === 0 ? 255 : 120, 1.5);
        await _sendFrame(mergeFrames(ring, trophy), token);
        if (!(await _wait(250, token))) return false;
    }
    _scheduleAutoClear(4000, token);
    return true;
}

export async function playRarityReveal(tier) {
    if (!(await _ensureReady())) return false;
    _cancelActiveAnimation();
    const token = _animToken;
    const size = getMatrixSize();
    const highTiers = new Set(['legendaire', 'mythique', 'unique', 'epique', 'rare']);
    const isHigh = highTiers.has(String(tier || '').toLowerCase());

    const diamondRows = [
        '....#....',
        '...###...',
        '..#####..',
        '.#######.',
        '#########',
        '.#######.',
        '..#####..',
        '...###...',
        '....#....'
    ];
    const diamond = bitmapToPixels(diamondRows, 255, size, true);
    const ring = buildRingFrame(size, isHigh ? 255 : 140, isHigh ? 2.0 : 1.2);
    await _sendFrame(mergeFrames(ring, diamond), token);
    _scheduleAutoClear(4000, token);
    return true;
}

function getMonthlyCountFromStorage() {
    const allData = Storage.getAllUserData();
    const now = new Date();
    const m = now.getMonth();
    const y = now.getFullYear();
    let count = 0;
    for (const entry of Object.values(allData)) {
        if (entry && entry.history) {
            for (const h of entry.history) {
                const d = new Date(h.date);
                if (d.getMonth() === m && d.getFullYear() === y) {
                    count++;
                }
            }
        }
    }
    return count;
}

export async function playLiveDashboard() {
    if (!(await _ensureReady())) return false;
    _cancelActiveAnimation();
    const token = _animToken;
    const size = getMatrixSize();

    const sim = BAC.simulateBAC();
    const rules = BAC.getCurrentRules() || { sanctionThreshold: 0.5 };
    const bac = Math.max(0, Number(sim?.currentBAC) || 0);
    const monthly = getMonthlyCountFromStorage();

    // Step 1: BAC readout
    const bacFrame = mergeFrames(
        buildRingFrame(size, bac >= (rules.sanctionThreshold || 0.5) ? 255 : 130, 1.5),
        renderTextPixels(bac.toFixed(2), { size, brightness: 255 })
    );
    await _sendFrame(bacFrame, token);
    if (!(await _wait(1600, token))) return false;

    // Step 2: Monthly count readout
    const monthlyFrame = mergeFrames(
        buildRingFrame(size, 110, 1.0),
        renderTextPixels(String(monthly), { size, brightness: 255 })
    );
    await _sendFrame(monthlyFrame, token);
    _scheduleAutoClear(3500, token);
    return true;
}

export async function onBeerDrunk({ isFirstTime = false, rarity = null } = {}) {
    if (!(await _ensureReady())) return false;
    const mode = getAfterDrinkMode();

    const poured = await playBeerPour({ isFirstTime });
    if (!poured || mode === 'pour_only') return poured;

    const token = _animToken;
    if (!(await _wait(900, token))) return false;

    if (mode === 'pour_and_monthly') {
        return playMonthlyCount(getMonthlyCountFromStorage());
    }
    if (mode === 'dashboard') {
        return playLiveDashboard();
    }
    // Default: 'pour_and_bac'
    const sim = BAC.simulateBAC();
    const rules = BAC.getCurrentRules() || { sanctionThreshold: 0.5 };
    return playBacStatus(sim?.currentBAC || 0, rules.sanctionThreshold || 0.5);
}

export async function test(mode = 'pour') {
    if (!(await _ensureReady())) return false;
    switch (mode) {
        case 'bac': {
            const sim = BAC.simulateBAC();
            const rules = BAC.getCurrentRules() || { sanctionThreshold: 0.5 };
            return playBacStatus(sim?.currentBAC || 0, rules.sanctionThreshold || 0.5);
        }
        case 'monthly':
            return playMonthlyCount(getMonthlyCountFromStorage());
        case 'dashboard':
            return playLiveDashboard();
        case 'rating':
            return playRating(18, 20);
        case 'check':
            return playCheckmark();
        case 'achievement':
            return playAchievement();
        case 'pour':
        default:
            return playBeerPour({ isFirstTime: true });
    }
}
