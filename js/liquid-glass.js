/**
 * liquid-glass.js — SVG displacement + chromatic aberration Liquid Glass engine
 * Adapted from nikdelvin/liquid-glass (MIT License, Copyright (c) 2025 Nikita Stadnik)
 * https://github.com/nikdelvin/liquid-glass
 */

const FILTER_CACHE_MAX = 64;
const MAX_MAP_DIM = 240;
const LARGE_SURFACE_AREA = 140000;
const _mapCache = new Map();
const _filterCache = new Map();

let _mapCanvas = null;
let _mapCtx = null;
let _mapImageData = null;

let _active = false;
let _quality = 'full'; // 'full' (SVG refraction on modals + bars) | 'light' (fast GPU blur on modals)
let _rafId = 0;
let _resizeObserver = null;
let _mutationObserver = null;
let _windowResizeBound = false;
const _observedEls = new Set();
const _styledEls = new Set();

const GLASS_TARGETS_FULL = [
    {
        selector: '.bottom-nav',
        depth: 11,
        strength: 58,
        chromaticAberration: 3,
        blur: 2.5,
        saturate: 1.78,
        brightness: 1.06
    },
    {
        selector: '.app-header',
        depth: 11,
        strength: 60,
        chromaticAberration: 3,
        blur: 2.5,
        saturate: 1.8,
        brightness: 1.06
    },
    {
        selector: '.search-bar:not(.hidden)',
        depth: 9,
        strength: 46,
        chromaticAberration: 2,
        blur: 3,
        saturate: 1.68,
        brightness: 1.05
    },
    {
        selector: '.modal-content, .modal-dialog',
        depth: 14,
        strength: 66,
        chromaticAberration: 3,
        blur: 3.5,
        saturate: 1.8,
        brightness: 1.05
    }
];

const GLASS_TARGETS_LIGHT = [
    {
        selector: '.bottom-nav',
        depth: 11,
        strength: 58,
        chromaticAberration: 3,
        blur: 2.5,
        saturate: 1.78,
        brightness: 1.06
    },
    {
        selector: '.app-header',
        depth: 11,
        strength: 52,
        chromaticAberration: 0,
        blur: 2.5,
        saturate: 1.72,
        brightness: 1.05
    },
    {
        selector: '.search-bar:not(.hidden)',
        depth: 9,
        strength: 44,
        chromaticAberration: 0,
        blur: 3,
        saturate: 1.65,
        brightness: 1.05
    }
];

let _supportsRefraction = null;

/**
 * Check whether the browser supports SVG filter URLs inside CSS backdrop-filter (Chromium/Blink).
 */
export function supportsLiquidGlassRefraction() {
    if (_supportsRefraction !== null) return _supportsRefraction;
    if (typeof document === 'undefined') {
        _supportsRefraction = false;
        return false;
    }
    const testEl = document.createElement('div');
    testEl.style.cssText = 'backdrop-filter: url(#test)';
    _supportsRefraction =
        testEl.style.backdropFilter === 'url(#test)' ||
        testEl.style.backdropFilter === 'url("#test")';
    return _supportsRefraction;
}

function _normalizeGeometry(height, width, radius, depth) {
    const w = Math.max(16, Math.round(Number(width) || 16));
    const h = Math.max(16, Math.round(Number(height) || 16));
    const d = Math.max(2, Math.min(Math.round(Number(depth) || 8), Math.floor(Math.min(w, h) / 3)));
    const r = Math.max(0, Math.min(Math.round(Number(radius) || 0), Math.floor(Math.min(w, h) / 2)));
    return { w, h, d, r };
}

function _cacheSet(map, key, value) {
    if (map.size >= FILTER_CACHE_MAX) {
        const firstKey = map.keys().next().value;
        if (firstKey !== undefined) map.delete(firstKey);
    }
    map.set(key, value);
}

function _ensureMapCanvas(mapW, mapH) {
    if (typeof document === 'undefined') return false;
    if (!_mapCanvas) {
        _mapCanvas = document.createElement('canvas');
        _mapCtx = _mapCanvas.getContext('2d');
    }
    if (!_mapCtx) return false;
    if (_mapCanvas.width !== mapW || _mapCanvas.height !== mapH || !_mapImageData) {
        _mapCanvas.width = mapW;
        _mapCanvas.height = mapH;
        _mapImageData = _mapCtx.createImageData(mapW, mapH);
    }
    return true;
}

/**
 * Generate a cached pre-rendered PNG convex-bezel normal displacement map via Canvas 2D.
 * Uses a rounded-rect SDF and smooth superellipse/cosine falloff on the outer bezel band
 * of thickness `depth`, keeping the flat central interior strictly neutral (#808080) so
 * text and icons in the center are never warped.
 */
export function getDisplacementMap({ height, width, radius, depth }) {
    const { w, h, d, r } = _normalizeGeometry(height, width, radius, depth);
    const maxDim = Math.max(w, h);
    const scale = maxDim > MAX_MAP_DIM ? MAX_MAP_DIM / maxDim : 1;
    const mapW = Math.max(16, Math.round(w * scale));
    const mapH = Math.max(16, Math.round(h * scale));
    const mapD = Math.max(2, Math.min(Math.round(d * scale), Math.floor(Math.min(mapW, mapH) / 3)));
    const mapR = Math.max(0, Math.min(Math.round(r * scale), Math.floor(Math.min(mapW, mapH) / 2)));

    const mapKey = `${mapW}x${mapH}:${mapR}:${mapD}`;
    const cached = _mapCache.get(mapKey);
    if (cached) return cached;

    if (_ensureMapCanvas(mapW, mapH)) {
        const data = _mapImageData.data;
        const hx = mapW * 0.5;
        const hy = mapH * 0.5;
        const rc = Math.min(mapR, hx, hy);
        const bx = hx - rc;
        const by = hy - rc;
        const invD = 1 / mapD;

        for (let y = 0; y < mapH; y++) {
            const cy = (y + 0.5) - hy;
            const ay = cy < 0 ? -cy : cy;
            const qy = ay - by;
            const outY = qy > 0 ? qy : 0;
            const sy = cy >= 0 ? 1 : -1;

            for (let x = 0; x < mapW; x++) {
                const idx = (y * mapW + x) << 2;
                const cx = (x + 0.5) - hx;
                const ax = cx < 0 ? -cx : cx;
                const qx = ax - bx;
                const outX = qx > 0 ? qx : 0;

                const outsideDist = (outX > 0 || outY > 0) ? Math.hypot(outX, outY) : 0;
                const insideDist = Math.min(qx > qy ? qx : qy, 0);
                const distFromEdge = -(outsideDist + insideDist - rc);

                if (distFromEdge >= mapD || distFromEdge < -1.5) {
                    data[idx] = 128;
                    data[idx + 1] = 128;
                    data[idx + 2] = 128;
                    data[idx + 3] = 255;
                    continue;
                }

                let gx = 0;
                let gy = 0;
                if (outX > 0 || outY > 0) {
                    const invLen = outsideDist > 1e-6 ? 1 / outsideDist : 0;
                    gx = (cx >= 0 ? 1 : -1) * outX * invLen;
                    gy = sy * outY * invLen;
                } else if (qx > qy) {
                    gx = cx >= 0 ? 1 : -1;
                } else {
                    gy = sy;
                }

                // Smooth convex superellipse/cosine bezel falloff (1 at outer rim -> 0 at flat plateau)
                const t = distFromEdge <= 0 ? 0 : distFromEdge * invD;
                const curvedT = Math.pow(t, 0.78);
                const mag = Math.pow(0.5 * (1 + Math.cos(Math.PI * curvedT)), 1.15);

                // Inward normal (-gx, -gy) bends background rays smoothly around the curved edge
                const rVal = Math.round(128 - gx * mag * 127);
                const gVal = Math.round(128 - gy * mag * 127);
                data[idx] = rVal < 0 ? 0 : (rVal > 255 ? 255 : rVal);
                data[idx + 1] = gVal < 0 ? 0 : (gVal > 255 ? 255 : gVal);
                data[idx + 2] = 128;
                data[idx + 3] = 255;
            }
        }

        _mapCtx.putImageData(_mapImageData, 0, 0);
        const pngUri = _mapCanvas.toDataURL('image/png');
        _cacheSet(_mapCache, mapKey, pngUri);
        return pngUri;
    }

    const svg = `<svg height="${mapH}" width="${mapW}" viewBox="0 0 ${mapW} ${mapH}" xmlns="http://www.w3.org/2000/svg">
    <rect x="0" y="0" height="${mapH}" width="${mapW}" rx="${mapR}" ry="${mapR}" fill="#808080" />
</svg>`;
    const fallbackUri = 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
    _cacheSet(_mapCache, mapKey, fallbackUri);
    return fallbackUri;
}

function _buildColorMatrixValues(saturate, brightness) {
    const s = Number.isFinite(saturate) ? saturate : 1;
    const b = Number.isFinite(brightness) ? brightness : 1;
    const r0 = ((0.2126 + 0.7874 * s) * b).toFixed(4);
    const r1 = ((0.7152 - 0.7152 * s) * b).toFixed(4);
    const r2 = ((0.0722 - 0.0722 * s) * b).toFixed(4);
    const g0 = ((0.2126 - 0.2126 * s) * b).toFixed(4);
    const g1 = ((0.7152 + 0.2848 * s) * b).toFixed(4);
    const g2 = ((0.0722 - 0.0722 * s) * b).toFixed(4);
    const b0 = ((0.2126 - 0.2126 * s) * b).toFixed(4);
    const b1 = ((0.7152 - 0.7152 * s) * b).toFixed(4);
    const b2 = ((0.0722 + 0.9278 * s) * b).toFixed(4);
    return `${r0} ${r1} ${r2} 0 0  ${g0} ${g1} ${g2} 0 0  ${b0} ${b1} ${b2} 0 0  0 0 0 1 0`;
}

/**
 * Generate a cached SVG displacement filter.
 * Merges blur + combined saturate/brightness matrix inside the SVG filter graph, uses
 * Fresnel-balanced rim chromatic dispersion (R/G/B) on chrome bars (only active on the
 * curved outer bezel where the normal map diverges from #808080), and auto-switches to
 * 1-pass refraction on large surfaces (modals) to keep frame times fast.
 */
export function getDisplacementFilter({
    height,
    width,
    radius,
    depth,
    strength = 100,
    chromaticAberration = 0,
    blur = 0,
    saturate = 1,
    brightness = 1
}) {
    const qW = Math.max(16, Math.round((Number(width) || 16) / 8) * 8);
    const qH = Math.max(16, Math.round((Number(height) || 16) / 8) * 8);
    const { w, h, d, r } = _normalizeGeometry(qH, qW, radius, depth);
    const str = Math.max(0, Math.round(Number(strength) || 0));
    const cab = Math.max(0, Math.round(Number(chromaticAberration) || 0));
    const blr = Math.max(0, Number(blur) || 0);
    const sat = Number.isFinite(Number(saturate)) ? Number(saturate) : 1;
    const brt = Number.isFinite(Number(brightness)) ? Number(brightness) : 1;
    const isLargeSurface = w * h > LARGE_SURFACE_AREA;

    const cacheKey = `${w}x${h}:${r}:${d}:${str}:${cab}:${blr}:${sat}:${brt}:${isLargeSurface ? 1 : 0}`;
    const cached = _filterCache.get(cacheKey);
    if (cached) return cached;

    const mapHref = getDisplacementMap({ height: h, width: w, radius: r, depth: d });
    const useDispersion = cab > 0 && !isLargeSurface;

    const displacementStage = useDispersion
        ? `<feImage x="0" y="0" height="${h}" width="${w}" preserveAspectRatio="none" href="${mapHref}" result="displacementMap" />
            <feDisplacementMap in="SourceGraphic" in2="displacementMap" scale="${str + cab}" xChannelSelector="R" yChannelSelector="G" />
            <feColorMatrix type="matrix" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" result="displacedR" />
            <feDisplacementMap in="SourceGraphic" in2="displacementMap" scale="${str}" xChannelSelector="R" yChannelSelector="G" />
            <feColorMatrix type="matrix" values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0" result="displacedG" />
            <feDisplacementMap in="SourceGraphic" in2="displacementMap" scale="${Math.max(0, str - cab)}" xChannelSelector="R" yChannelSelector="G" />
            <feColorMatrix type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0" result="displacedB" />
            <feBlend in="displacedR" in2="displacedG" mode="screen" result="displacedRG" />
            <feBlend in="displacedRG" in2="displacedB" mode="screen" />`
        : `<feImage x="0" y="0" height="${h}" width="${w}" preserveAspectRatio="none" href="${mapHref}" result="displacementMap" />
            <feDisplacementMap in="SourceGraphic" in2="displacementMap" scale="${str}" xChannelSelector="R" yChannelSelector="G" />`;

    const blurStage = blr > 0
        ? `\n            <feGaussianBlur stdDeviation="${blr}" edgeMode="duplicate" />`
        : '';

    const needsColorMatrix = sat !== 1 || brt !== 1;
    const colorStage = needsColorMatrix
        ? `\n            <feColorMatrix type="matrix" values="${_buildColorMatrixValues(sat, brt)}" />`
        : '';

    const svg = `<svg height="${h}" width="${w}" viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg">
    <defs>
        <filter id="displace" color-interpolation-filters="sRGB">
            ${displacementStage}${blurStage}${colorStage}
        </filter>
    </defs>
</svg>`;

    const result = 'data:image/svg+xml;utf8,' + encodeURIComponent(svg) + '#displace';
    _cacheSet(_filterCache, cacheKey, result);
    return result;
}

function _cleanupModalBackdrop(el) {
    if (!el) return;
    el.classList.remove('lg-has-backdrop');
    if (el.__lgBackdrop) {
        el.__lgBackdrop.remove();
        delete el.__lgBackdrop;
    }
}

function _syncModalBackdrop(el, rect, cs, backdropVal) {
    const parent = el.parentElement;
    if (!parent) return;

    let backdrop = el.__lgBackdrop;
    if (!backdrop || !backdrop.isConnected || backdrop.parentElement !== parent) {
        if (backdrop) backdrop.remove();
        backdrop = document.createElement('div');
        backdrop.className = 'lg-modal-backdrop';
        backdrop.setAttribute('aria-hidden', 'true');
        parent.insertBefore(backdrop, el);
        el.__lgBackdrop = backdrop;
    }

    const width = Math.round(rect.width);
    const height = Math.round(rect.height);
    const left = Math.round(rect.left);
    const top = Math.round(rect.top);
    const borderRadius = cs.borderRadius || `${parseFloat(cs.borderTopLeftRadius) || 24}px`;
    const rectKey = `${left},${top},${width},${height},${borderRadius}`;

    if (backdrop.__lgRectKey !== rectKey) {
        backdrop.style.left = `${left}px`;
        backdrop.style.top = `${top}px`;
        backdrop.style.width = `${width}px`;
        backdrop.style.height = `${height}px`;
        backdrop.style.borderRadius = borderRadius;
        backdrop.__lgRectKey = rectKey;
    }

    if (backdrop.__lgFilter !== backdropVal) {
        backdrop.style.setProperty('--lg-backdrop-filter', backdropVal);
        backdrop.__lgFilter = backdropVal;
    }

    el.classList.add('lg-has-backdrop');
    el.style.removeProperty('--lg-backdrop-filter');
}

function _applyGlassToElement(el, cfg) {
    if (!el || !el.isConnected) return;
    if (_resizeObserver && !_observedEls.has(el)) {
        _resizeObserver.observe(el);
        _observedEls.add(el);
    }

    const rect = el.getBoundingClientRect();
    const width = Math.round(rect.width);
    const height = Math.round(rect.height);
    if (width < 16 || height < 16) return;

    const cs = getComputedStyle(el);
    const parsedRadius = parseFloat(cs.borderTopLeftRadius);
    const radius = Number.isFinite(parsedRadius) ? Math.round(parsedRadius) : 16;
    const isLight = document.documentElement?.dataset?.colorScheme === 'light';
    const brightness = isLight ? Math.min(cfg.brightness, 1.05) : cfg.brightness;
    const isScrollableModal = el.classList.contains('modal-content');

    const qW = Math.round(width / 8) * 8;
    const qH = Math.round(height / 8) * 8;
    const posKey = isScrollableModal ? `:${Math.round(rect.left)}:${Math.round(rect.top)}` : '';
    const elemKey = `${qW}x${qH}:${radius}:${cfg.depth}:${cfg.strength}:${cfg.chromaticAberration}:${cfg.blur}:${cfg.saturate}:${brightness}${posKey}`;
    if (el.__lgKey === elemKey && (!isScrollableModal || (el.__lgBackdrop && el.__lgBackdrop.isConnected))) return;

    let backdropVal;
    if (supportsLiquidGlassRefraction()) {
        const filterUrl = getDisplacementFilter({
            height,
            width,
            radius,
            depth: cfg.depth,
            strength: cfg.strength,
            chromaticAberration: cfg.chromaticAberration,
            blur: cfg.blur,
            saturate: cfg.saturate,
            brightness
        });
        backdropVal = `url('${filterUrl}')`;
    } else {
        const fallbackBlur = Math.max(16, Math.round(cfg.blur * 4));
        backdropVal = `blur(${fallbackBlur}px) saturate(${Math.max(1.8, cfg.saturate)}) brightness(${brightness})`;
    }

    if (isScrollableModal) {
        _syncModalBackdrop(el, rect, cs, backdropVal);
    } else {
        el.style.setProperty('--lg-backdrop-filter', backdropVal);
    }

    el.__lgKey = elemKey;
    _styledEls.add(el);
}

function _syncModalOpenClass() {
    if (!document.body) return;
    const modalRoot = document.getElementById('modal-container');
    const hasModalRootOpen = !!(modalRoot && !modalRoot.classList.contains('hidden') && modalRoot.children.length > 0);
    const hasActiveOverlay = !!document.querySelector('.modal-overlay:not(.hidden)');
    const isModalOpen = hasModalRootOpen || hasActiveOverlay || document.body.classList.contains('modal-open');
    document.body.classList.toggle('lg-modal-open', isModalOpen);
}

function _updateAllGlassElements() {
    if (!_active || typeof document === 'undefined') return;
    _syncModalOpenClass();

    const targets = _quality === 'light' ? GLASS_TARGETS_LIGHT : GLASS_TARGETS_FULL;
    const handled = new Set();

    for (const cfg of targets) {
        const nodes = document.querySelectorAll(cfg.selector);
        for (let i = 0; i < nodes.length; i++) {
            const el = nodes[i];
            if (handled.has(el)) continue;
            handled.add(el);
            _applyGlassToElement(el, cfg);
        }
    }

    for (const el of _styledEls) {
        if (!el.isConnected || !handled.has(el)) {
            if (el.isConnected) {
                el.style.removeProperty('--lg-backdrop-filter');
                _cleanupModalBackdrop(el);
                delete el.__lgKey;
            } else {
                _cleanupModalBackdrop(el);
            }
            _styledEls.delete(el);
            _observedEls.delete(el);
        }
    }
}

function _scheduleUpdate() {
    if (!_active || _rafId) return;
    _rafId = requestAnimationFrame(() => {
        _rafId = 0;
        _updateAllGlassElements();
    });
}

function _ensureObservers() {
    if (!_resizeObserver && typeof ResizeObserver === 'function') {
        _resizeObserver = new ResizeObserver(() => _scheduleUpdate());
    }
    if (!_windowResizeBound && typeof window !== 'undefined') {
        window.addEventListener('resize', _scheduleUpdate, { passive: true });
        _windowResizeBound = true;
    }
    if (!_mutationObserver && typeof MutationObserver === 'function') {
        _mutationObserver = new MutationObserver((mutations) => {
            const relevant = mutations.some((m) => {
                const t = m.target;
                if (!t || !t.classList) return true;
                if (t.classList.contains('nav-sliding-pill')) return false;
                if (t.classList.contains('nav-item') && m.attributeName === 'class') return false;
                return true;
            });
            if (relevant) _scheduleUpdate();
        });
        const bottomNav = document.querySelector('.bottom-nav');
        const modalRoot = document.getElementById('modal-container');
        const searchBar = document.getElementById('search-bar');
        if (bottomNav) {
            _mutationObserver.observe(bottomNav, { attributes: true, subtree: false, attributeFilter: ['class'] });
        }
        if (modalRoot) {
            _mutationObserver.observe(modalRoot, { childList: true, attributes: true, attributeFilter: ['class'] });
        }
        if (searchBar) {
            _mutationObserver.observe(searchBar, { attributes: true, attributeFilter: ['class'] });
        }
        if (document.body) {
            _mutationObserver.observe(document.body, {
                childList: true,
                subtree: false,
                attributes: true,
                attributeFilter: ['class']
            });
        }
    }
}

/**
 * Switch Liquid Glass quality between 'full' (SVG refraction on modals) and 'light' (fast GPU blur on modals).
 */
export function setLiquidGlassQuality(quality) {
    const next = quality === 'light' ? 'light' : 'full';
    if (_quality === next) return;
    _quality = next;
    if (!_active) return;
    for (const el of _styledEls) {
        delete el.__lgKey;
    }
    _updateAllGlassElements();
    _scheduleUpdate();
}

/**
 * Enable SVG displacement + chromatic aberration Liquid Glass across floating chrome.
 */
export function enableLiquidGlass(quality) {
    if (typeof document === 'undefined') return;
    if (quality === 'light' || quality === 'full') {
        _quality = quality;
    }
    _active = true;
    _ensureObservers();
    _updateAllGlassElements();
    _scheduleUpdate();
}

/**
 * Refresh cached glass filters (e.g. after radius or color scheme changes).
 */
export function refreshLiquidGlass() {
    if (!_active) return;
    for (const el of _styledEls) {
        delete el.__lgKey;
    }
    _scheduleUpdate();
}

/**
 * Disable Liquid Glass and strip generated backdrop-filter overrides.
 */
export function disableLiquidGlass() {
    _active = false;
    if (_rafId) {
        cancelAnimationFrame(_rafId);
        _rafId = 0;
    }
    if (_resizeObserver) {
        _resizeObserver.disconnect();
        _resizeObserver = null;
    }
    if (_mutationObserver) {
        _mutationObserver.disconnect();
        _mutationObserver = null;
    }
    if (_windowResizeBound && typeof window !== 'undefined') {
        window.removeEventListener('resize', _scheduleUpdate);
        _windowResizeBound = false;
    }
    if (typeof document !== 'undefined' && document.body) {
        document.body.classList.remove('lg-modal-open');
    }
    _observedEls.clear();
    for (const el of _styledEls) {
        el.style.removeProperty('--lg-backdrop-filter');
        _cleanupModalBackdrop(el);
        delete el.__lgKey;
    }
    _styledEls.clear();
}
