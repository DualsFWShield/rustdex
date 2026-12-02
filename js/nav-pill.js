/**
 * nav-pill.js — Sliding & interactive drag-to-scrub navigation pill.
 * Provides iOS 26 style spring-animated indicator sliding and 1:1 pointer scrubbing
 * across .bottom-nav tabs, synchronized across all themes, styles, and view changes.
 */

import { Feedback } from './feedback.js';

const DRAG_THRESHOLD_PX = 6;

let _nav = null;
let _pill = null;
let _mutationObserver = null;
let _resizeObserver = null;
let _rafSyncId = 0;
let _pendingImmediate = false;
let _slideTimer = 0;
let _suppressTimer = 0;
let _hasPositioned = false;
let _suppressNextClick = false;
let _isProgrammaticClick = false;
let _drag = null;

let _lastLeft = NaN;
let _lastTop = NaN;
let _lastWidth = NaN;
let _lastHeight = NaN;
let _lastTargetEl = null;

let _boundListeners = false;

function _isReducedMotion() {
    if (typeof document === 'undefined') return true;
    if (document.body?.classList.contains('reduced-motion')) return true;
    return typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function _getVisibleItems(nav) {
    if (!nav) return [];
    const items = nav.querySelectorAll('.nav-item');
    const visible = [];
    for (let i = 0; i < items.length; i++) {
        const el = items[i];
        if (!el.isConnected) continue;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        if (el.offsetWidth <= 0 || el.offsetHeight <= 0) continue;
        visible.push(el);
    }
    return visible;
}

function _measureItem(nav, item) {
    if (item.offsetParent === nav) {
        return {
            left: item.offsetLeft,
            top: item.offsetTop,
            width: item.offsetWidth,
            height: item.offsetHeight
        };
    }
    const navRect = nav.getBoundingClientRect();
    const itemRect = item.getBoundingClientRect();
    return {
        left: itemRect.left - navRect.left - (nav.clientLeft || 0),
        top: itemRect.top - navRect.top - (nav.clientTop || 0),
        width: itemRect.width,
        height: itemRect.height
    };
}

function _applyPillGeometry(left, top, width, height, immediate, targetEl) {
    if (!_pill) return;

    const sameGeometry =
        _hasPositioned &&
        Math.abs(_lastLeft - left) < 0.5 &&
        Math.abs(_lastTop - top) < 0.5 &&
        Math.abs(_lastWidth - width) < 0.5 &&
        Math.abs(_lastHeight - height) < 0.5 &&
        _lastTargetEl === targetEl;

    if (sameGeometry && !_pill.classList.contains('is-hidden')) {
        return;
    }

    const noAnim = immediate || !_hasPositioned || _isReducedMotion() || Boolean(document.hidden);

    if (noAnim) {
        clearTimeout(_slideTimer);
        _pill.classList.remove('is-sliding');
        _pill.classList.add('is-immediate');
    } else {
        _pill.classList.remove('is-immediate');
        _pill.classList.add('is-sliding');
        clearTimeout(_slideTimer);
        _slideTimer = setTimeout(() => {
            if (_pill) _pill.classList.remove('is-sliding');
        }, 360);
    }

    _pill.style.top = `${Math.round(top)}px`;
    _pill.style.height = `${Math.round(height)}px`;
    _pill.style.width = `${Math.round(width)}px`;
    _pill.style.transform = `translate3d(${Math.round(left)}px, 0, 0)`;
    _pill.classList.remove('is-hidden');

    if (noAnim) {
        void _pill.offsetWidth;
        _pill.classList.remove('is-immediate');
    }

    _lastLeft = left;
    _lastTop = top;
    _lastWidth = width;
    _lastHeight = height;
    _lastTargetEl = targetEl;
    _hasPositioned = true;
}

/**
 * Synchronize the sliding pill's position and size to the active visible .nav-item.
 * @param {boolean} [immediate=false] - Snap without transition (initial paint, resize, tab show/hide).
 * @param {HTMLElement|null} [overrideItem=null] - Optional target .nav-item override.
 */
export function syncNavPill(immediate = false, overrideItem = null) {
    if (typeof document === 'undefined') return;
    if (!document.body?.classList.contains('card-style-glass')) {
        if (_nav || _pill) destroyNavPill();
        return;
    }
    if (!_nav || !_pill || !_nav.isConnected) return;
    if (_drag?.isDragging) return;

    const visibleItems = _getVisibleItems(_nav);
    const target = overrideItem && visibleItems.includes(overrideItem)
        ? overrideItem
        : visibleItems.find((el) => el.classList.contains('active'));

    if (!target) {
        _pill.classList.add('is-hidden');
        _pill.classList.remove('is-sliding');
        _hasPositioned = false;
        _lastTargetEl = null;
        return;
    }

    const { left, top, width, height } = _measureItem(_nav, target);
    if (width <= 0 || height <= 0) {
        _pill.classList.add('is-hidden');
        _hasPositioned = false;
        return;
    }

    _applyPillGeometry(left, top, width, height, immediate, target);
}

function _scheduleSync(immediate = false) {
    if (immediate) _pendingImmediate = true;
    if (_rafSyncId) return;
    _rafSyncId = requestAnimationFrame(() => {
        _rafSyncId = 0;
        const imm = _pendingImmediate;
        _pendingImmediate = false;
        syncNavPill(imm);
    });
}

function _onResize() {
    _scheduleSync(true);
}

function _onVisibilityChange() {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        _scheduleSync(true);
    }
}

function _onNavClickCapture(e) {
    if (_suppressNextClick && !_isProgrammaticClick) {
        _suppressNextClick = false;
        clearTimeout(_suppressTimer);
        e.preventDefault();
        e.stopImmediatePropagation();
    }
}

function _onPointerDown(e) {
    if (!_nav || !_pill || _drag) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    const visible = _getVisibleItems(_nav);
    if (visible.length < 2) return;

    const navRect = _nav.getBoundingClientRect();
    const clientLeft = _nav.clientLeft || 0;
    const items = visible.map((el) => {
        const m = _measureItem(_nav, el);
        return {
            el,
            left: m.left,
            top: m.top,
            width: m.width,
            height: m.height,
            centerX: m.left + m.width * 0.5
        };
    });

    const minLeft = items[0].left;
    const lastItem = items[items.length - 1];
    const maxRight = lastItem.left + lastItem.width;

    const activeEntry = items.find((item) => item.el.classList.contains('active')) || items[0];
    const pointerLocalX = e.clientX - navRect.left - clientLeft;

    let grabOffset;
    if (pointerLocalX >= activeEntry.left && pointerLocalX <= activeEntry.left + activeEntry.width) {
        grabOffset = pointerLocalX - activeEntry.left;
    } else {
        grabOffset = activeEntry.width * 0.5;
    }

    _drag = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        isDragging: false,
        items,
        activeEntry,
        hoveredEntry: activeEntry,
        grabOffset,
        minLeft,
        maxRight,
        currentWidth: activeEntry.width,
        currentLeft: activeEntry.left,
        currentTop: activeEntry.top,
        currentHeight: activeEntry.height,
        lastX: e.clientX,
        lastTime: performance.now(),
        velocity: 0
    };
}

function _findClosestItem(items, centerX) {
    let best = items[0];
    let bestDist = Math.abs(centerX - best.centerX);
    for (let i = 1; i < items.length; i++) {
        const dist = Math.abs(centerX - items[i].centerX);
        if (dist < bestDist) {
            bestDist = dist;
            best = items[i];
        }
    }
    return best;
}

function _onPointerMove(e) {
    if (!_drag || e.pointerId !== _drag.pointerId || !_nav || !_pill) return;

    const dx = e.clientX - _drag.startX;
    if (!_drag.isDragging) {
        if (Math.abs(dx) <= DRAG_THRESHOLD_PX) return;

        _drag.isDragging = true;
        clearTimeout(_slideTimer);
        _pill.classList.remove('is-sliding', 'is-hidden', 'is-immediate');
        _pill.classList.add('is-dragging');
        _nav.classList.add('is-dragging');
        if (_drag.hoveredEntry) {
            _drag.hoveredEntry.el.classList.add('is-pill-hover');
        }
        try {
            if (typeof _nav.setPointerCapture === 'function') {
                _nav.setPointerCapture(e.pointerId);
            }
        } catch (_) {}
    }

    const navRect = _nav.getBoundingClientRect();
    const pointerLocalX = e.clientX - navRect.left - (_nav.clientLeft || 0);

    const now = performance.now();
    const dt = Math.max(8, now - _drag.lastTime);
    const instVel = (e.clientX - _drag.lastX) / dt;
    _drag.velocity = _drag.velocity * 0.65 + instVel * 0.35;
    _drag.lastX = e.clientX;
    _drag.lastTime = now;

    const rawLeft = pointerLocalX - _drag.grabOffset;
    const estCenter = rawLeft + _drag.currentWidth * 0.5;
    const estHover = _findClosestItem(_drag.items, estCenter);

    _drag.currentWidth += (estHover.width - _drag.currentWidth) * 0.35;
    const maxLeft = Math.max(_drag.minLeft, _drag.maxRight - _drag.currentWidth);
    const clampedLeft = Math.max(_drag.minLeft, Math.min(rawLeft, maxLeft));

    const pillCenter = clampedLeft + _drag.currentWidth * 0.5;
    const hovered = _findClosestItem(_drag.items, pillCenter);

    if (hovered !== _drag.hoveredEntry) {
        if (_drag.hoveredEntry) _drag.hoveredEntry.el.classList.remove('is-pill-hover');
        if (hovered) hovered.el.classList.add('is-pill-hover');
        _drag.hoveredEntry = hovered;
        Feedback.impactLight?.();
    }

    let scaleSuffix = '';
    if (!_isReducedMotion()) {
        const stretch = Math.min(0.14, Math.abs(_drag.velocity) * 0.085);
        const scaleX = (1.06 + stretch).toFixed(3);
        const scaleY = (1.12 - stretch * 0.25).toFixed(3);
        scaleSuffix = ` scale(${scaleX}, ${scaleY})`;
    }

    _pill.style.top = `${Math.round(_drag.currentTop)}px`;
    _pill.style.height = `${Math.round(_drag.currentHeight)}px`;
    _pill.style.width = `${Math.round(_drag.currentWidth)}px`;
    _pill.style.transform = `translate3d(${clampedLeft.toFixed(1)}px, 0, 0)${scaleSuffix}`;
    _drag.currentLeft = clampedLeft;
}

function _finishDrag(e) {
    if (!_drag || e.pointerId !== _drag.pointerId) return;

    const drag = _drag;
    _drag = null;

    try {
        if (_nav && typeof _nav.hasPointerCapture === 'function' && _nav.hasPointerCapture(e.pointerId)) {
            _nav.releasePointerCapture(e.pointerId);
        }
    } catch (_) {}

    if (!drag.isDragging) return;

    _suppressNextClick = true;
    clearTimeout(_suppressTimer);
    _suppressTimer = setTimeout(() => {
        _suppressNextClick = false;
    }, 120);

    if (_pill) _pill.classList.remove('is-dragging');
    if (_nav) _nav.classList.remove('is-dragging');
    for (let i = 0; i < drag.items.length; i++) {
        drag.items[i].el.classList.remove('is-pill-hover');
    }

    const isCommit = e.type === 'pointerup';
    const targetEntry = isCommit ? drag.hoveredEntry : drag.activeEntry;

    if (isCommit && targetEntry && targetEntry.el !== drag.activeEntry?.el) {
        syncNavPill(false, targetEntry.el);
        _isProgrammaticClick = true;
        try {
            targetEntry.el.click();
        } finally {
            _isProgrammaticClick = false;
        }
    } else {
        syncNavPill(false);
    }
}

function _attachObservers(nav) {
    if (typeof MutationObserver === 'function' && !_mutationObserver) {
        _mutationObserver = new MutationObserver((mutations) => {
            if (_drag?.isDragging) return;
            let needsSync = false;
            let needsImmediate = false;

            for (let i = 0; i < mutations.length; i++) {
                const m = mutations[i];
                const t = m.target;
                if (!t || t === _pill) continue;

                if (t === nav) {
                    if (m.type === 'childList') {
                        needsSync = true;
                        needsImmediate = true;
                    }
                    continue;
                }

                if (t.classList && t.classList.contains('nav-item')) {
                    if (m.attributeName === 'style') {
                        needsSync = true;
                        needsImmediate = true;
                    } else if (m.attributeName === 'class') {
                        const prev = m.oldValue || '';
                        const wasActive = /\bactive\b/.test(prev);
                        const isActive = t.classList.contains('active');
                        if (wasActive !== isActive) {
                            needsSync = true;
                        }
                    }
                }
            }

            if (needsSync) {
                _scheduleSync(needsImmediate);
            }
        });

        _mutationObserver.observe(nav, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeOldValue: true,
            attributeFilter: ['class', 'style']
        });
    }

    if (typeof ResizeObserver === 'function' && !_resizeObserver) {
        _resizeObserver = new ResizeObserver(() => {
            if (!_drag?.isDragging) {
                _scheduleSync(true);
            }
        });
        _resizeObserver.observe(nav);
        nav.querySelectorAll('.nav-item').forEach((item) => _resizeObserver.observe(item));
    }

    if (!_boundListeners && typeof window !== 'undefined') {
        window.addEventListener('resize', _onResize, { passive: true });
        document.addEventListener('visibilitychange', _onVisibilityChange);
        if (document.fonts && document.fonts.ready && typeof document.fonts.ready.then === 'function') {
            document.fonts.ready.then(() => _scheduleSync(true));
        }
        _boundListeners = true;
    }
}

/**
 * Initialize the sliding & draggable nav pill inside .bottom-nav.
 * Safe to call multiple times (idempotent; re-attaches if DOM shell was replaced).
 */
export function initNavPill() {
    if (typeof document === 'undefined') return;
    if (!document.body?.classList.contains('card-style-glass')) {
        destroyNavPill();
        return;
    }
    const nav = document.querySelector('.bottom-nav');
    if (!nav) return;

    if (_nav && _nav !== nav) {
        destroyNavPill();
    }

    _nav = nav;
    let pill = nav.querySelector(':scope > .nav-sliding-pill');
    if (!pill) {
        pill = document.createElement('div');
        pill.className = 'nav-sliding-pill is-hidden';
        pill.setAttribute('aria-hidden', 'true');
        nav.insertBefore(pill, nav.firstChild);
    }
    _pill = pill;
    nav.classList.add('has-sliding-pill');

    if (!nav.__navPillBound) {
        nav.addEventListener('click', _onNavClickCapture, true);
        nav.addEventListener('pointerdown', _onPointerDown);
        nav.addEventListener('pointermove', _onPointerMove);
        nav.addEventListener('pointerup', _finishDrag);
        nav.addEventListener('pointercancel', _finishDrag);
        nav.__navPillBound = true;
    }

    _attachObservers(nav);
    _hasPositioned = false;
    syncNavPill(true);
    _scheduleSync(true);
}

/**
 * Tear down observers, listeners, and the injected sliding pill element.
 */
export function destroyNavPill() {
    if (_rafSyncId) {
        cancelAnimationFrame(_rafSyncId);
        _rafSyncId = 0;
    }
    clearTimeout(_slideTimer);
    clearTimeout(_suppressTimer);
    _slideTimer = 0;
    _suppressTimer = 0;
    _pendingImmediate = false;
    _suppressNextClick = false;
    _isProgrammaticClick = false;
    _drag = null;

    if (_mutationObserver) {
        _mutationObserver.disconnect();
        _mutationObserver = null;
    }
    if (_resizeObserver) {
        _resizeObserver.disconnect();
        _resizeObserver = null;
    }
    if (_boundListeners && typeof window !== 'undefined') {
        window.removeEventListener('resize', _onResize);
        document.removeEventListener('visibilitychange', _onVisibilityChange);
        _boundListeners = false;
    }

    if (_nav) {
        if (_nav.__navPillBound) {
            _nav.removeEventListener('click', _onNavClickCapture, true);
            _nav.removeEventListener('pointerdown', _onPointerDown);
            _nav.removeEventListener('pointermove', _onPointerMove);
            _nav.removeEventListener('pointerup', _finishDrag);
            _nav.removeEventListener('pointercancel', _finishDrag);
            delete _nav.__navPillBound;
        }
        _nav.classList.remove('has-sliding-pill', 'is-dragging');
        _nav.querySelectorAll('.nav-item').forEach((item) => item.classList.remove('is-pill-hover'));
    }

    if (_pill) {
        _pill.remove();
    }

    _nav = null;
    _pill = null;
    _hasPositioned = false;
    _lastLeft = NaN;
    _lastTop = NaN;
    _lastWidth = NaN;
    _lastHeight = NaN;
    _lastTargetEl = null;
}
