/**
 * js/rarity-reveal.js — Per-Rarity Unlock Reveal Engine (60 FPS GPU + Pooled Canvas)
 *
 * 10 radically unique fullscreen choreographies (base -> fondateur) with
 * single DPR-capped canvas, pre-allocated particle pool, procedural Canvas 2D
 * effects, multi-beat Web Audio & haptics, skip/dismiss UX, and
 * low-end / reduced-motion fallbacks.
 */

import { i18n } from './i18n.js';
import { Feedback } from './feedback.js';
import * as Utils from './utils.js';
import { isAlreadyCutoutSrc } from './ui-cards.js';
import { loadVanillaTilt } from './vendor-loader.js';

const POOL_SIZE = 260;
const BUILDUP_SKIP_GUARD_MS = 250;
const REVEAL_CLOSE_GUARD_MS = 650;
const FAST_CLOSE_GUARD_MS = 350;

export const RARITY_ORDER = [
    'base',
    'commun',
    'rare',
    'saisonniere',
    'super_rare',
    'epique',
    'mythique',
    'legendaire',
    'ultra_legendaire',
    'fondateur'
];

export const RARITY_CONFIG = {
    base: {
        color: '#94a3b8',
        glow: 'rgba(148, 163, 184, 0.38)',
        bannerBg: 'linear-gradient(135deg, #64748b, #94a3b8)',
        buildupMs: 0,
        autoCloseMs: 1500,
        particleCount: 10,
        haptic: 'light',
        palette: ['#94a3b8', '#cbd5e1', '#e2e8f0', '#ffffff']
    },
    commun: {
        color: '#2ecc71',
        glow: 'rgba(46, 204, 113, 0.50)',
        bannerBg: '#2ecc71',
        buildupMs: 420,
        autoCloseMs: 2000,
        particleCount: 32,
        haptic: 'light',
        palette: ['#2ecc71', '#82e0aa', '#d5f5e3', '#ffffff']
    },
    rare: {
        color: '#3498db',
        glow: 'rgba(52, 152, 219, 0.55)',
        bannerBg: 'linear-gradient(135deg, #3498db, #5dade2)',
        buildupMs: 780,
        autoCloseMs: 3200,
        particleCount: 40,
        haptic: 'light',
        palette: ['#3498db', '#7dd3fc', '#e0f2fe', '#ffffff']
    },
    saisonniere: {
        color: '#f472b6',
        glow: 'rgba(244, 114, 182, 0.58)',
        bannerBg: 'linear-gradient(135deg, #f472b6, #fbbf24, #38bdf8)',
        buildupMs: 1050,
        autoCloseMs: 3800,
        particleCount: 56,
        haptic: 'medium',
        palette: ['#f472b6', '#fbcfe8', '#fbbf24', '#fef08a', '#bae6fd', '#ffffff']
    },
    super_rare: {
        color: '#00bcd4',
        glow: 'rgba(0, 188, 212, 0.62)',
        bannerBg: 'linear-gradient(135deg, #00bcd4, #4dd0e1)',
        buildupMs: 1150,
        autoCloseMs: 4000,
        particleCount: 68,
        haptic: 'medium',
        palette: ['#00bcd4', '#7ef9ff', '#b2ebf2', '#e0ffff', '#ffffff']
    },
    epique: {
        color: '#9b59b6',
        glow: 'rgba(155, 89, 182, 0.65)',
        bannerBg: 'linear-gradient(135deg, #9b59b6, #8e44ad)',
        buildupMs: 1550,
        autoCloseMs: 4800,
        particleCount: 90,
        haptic: 'medium',
        palette: ['#9b59b6', '#d291ff', '#f3e5f5', '#c084fc', '#ffffff']
    },
    mythique: {
        color: '#e74c3c',
        glow: 'rgba(231, 76, 60, 0.68)',
        bannerBg: 'linear-gradient(135deg, #e74c3c, #ff6b35)',
        buildupMs: 1850,
        autoCloseMs: 5400,
        particleCount: 140,
        haptic: 'heavy',
        palette: ['#e74c3c', '#ff7043', '#ffab40', '#ffd180', '#ffffff']
    },
    legendaire: {
        color: '#f39c12',
        glow: 'rgba(243, 156, 18, 0.72)',
        bannerBg: 'linear-gradient(135deg, #f39c12, #ffd54f)',
        buildupMs: 2200,
        autoCloseMs: 6200,
        particleCount: 180,
        haptic: 'heavy',
        palette: ['#f39c12', '#ffd700', '#ffe082', '#fff8e1', '#ffffff']
    },
    ultra_legendaire: {
        color: '#ff00cc',
        glow: 'rgba(217, 75, 255, 0.72)',
        bannerBg: 'linear-gradient(135deg, #ff00cc, #3333ff, #00ccff)',
        buildupMs: 2650,
        autoCloseMs: 7200,
        particleCount: 200,
        haptic: 'heavy',
        palette: ['#ff00cc', '#3333ff', '#00ccff', '#ff77e9', '#ffffff']
    },
    fondateur: {
        color: '#FFD700',
        glow: 'rgba(255, 215, 0, 0.75)',
        bannerBg: 'linear-gradient(135deg, #FFD700, #FFF8DC, #DAA520)',
        buildupMs: 2850,
        autoCloseMs: 7600,
        particleCount: 220,
        haptic: 'heavy',
        palette: ['#FFD700', '#FFF8DC', '#DAA520', '#E5E4E2', '#ffffff']
    }
};

const RARITY_ALIASES = {
    common: 'commun',
    seasonal: 'saisonniere',
    epic: 'epique',
    mythic: 'mythique',
    legendary: 'legendaire',
    ultra_legendary: 'ultra_legendaire',
    founder: 'fondateur'
};

export function normalizeRarity(rawRarity) {
    if (!rawRarity) return 'commun';
    const cleaned = String(rawRarity)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, '_');
    const mapped = RARITY_ALIASES[cleaned] || cleaned;
    return RARITY_CONFIG[mapped] ? mapped : 'commun';
}

function isLowEndDevice() {
    return Boolean(document.body && document.body.classList.contains('perf-low-end'));
}

function isReducedMotionPreferred() {
    if (document.body && document.body.classList.contains('reduced-motion')) return true;
    return typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function triggerTieredHaptics(tier) {
    const cfg = RARITY_CONFIG[tier] || RARITY_CONFIG.commun;
    if (cfg.haptic === 'light') {
        Feedback.impactLight();
    } else if (cfg.haptic === 'medium') {
        Feedback.impactMedium();
    } else {
        Feedback.impactHeavy();
        Feedback.vibrateSuccess();
    }
}

function triggerStageShake(stage, intensity, scheduleTimeout) {
    if (!stage) return;
    const cls = intensity === 'heavy'
        ? 'rr-shake-heavy'
        : (intensity === 'medium' ? 'rr-shake-medium' : 'rr-shake-light');
    stage.classList.remove('is-tremoring', 'rr-shake-light', 'rr-shake-medium', 'rr-shake-heavy');
    void stage.offsetWidth;
    stage.classList.add('is-tremoring', cls);
    scheduleTimeout(() => {
        stage.classList.remove('is-tremoring', cls);
    }, intensity === 'heavy' ? 620 : 480);
}

/**
 * Single-Canvas Pooled Particle + Procedural Choreography Engine.
 * Zero per-frame object allocations; halts rAF automatically once idle.
 */
class PooledParticleEngine {
    constructor(canvas) {
        this.canvas = canvas;
        this.ctx = canvas.getContext('2d', { alpha: true });
        this.width = window.innerWidth;
        this.height = window.innerHeight;
        this.isMobile = this.width < 768;
        this.dpr = Math.min(window.devicePixelRatio || 1, this.isMobile ? 1.5 : 2);
        this.rafId = null;
        this.lastTime = 0;
        this.disposed = false;
        this.keepAlive = false;

        this.tier = 'commun';
        this.sequenceStart = 0;
        this.isRevealed = false;
        this.revealAt = 0;
        this.lightningFlash = 0;
        this.lightningSeed = 1;

        // Pre-allocated hyperspace starfield for ultra_legendaire
        this.hyperspaceStars = new Array(64);
        const rgb = ['#ff00cc', '#00ccff', '#6366f1', '#ffffff'];
        for (let i = 0; i < 64; i++) {
            this.hyperspaceStars[i] = {
                angle: (Math.PI * 2 * i) / 64 + (Math.random() - 0.5) * 0.2,
                dist: 0.05 + Math.random() * 0.95,
                speed: 0.6 + Math.random() * 1.4,
                color: rgb[i % rgb.length],
                width: 1.2 + Math.random() * 1.8
            };
        }

        this.pool = new Array(POOL_SIZE);
        for (let i = 0; i < POOL_SIZE; i++) {
            this.pool[i] = {
                active: false,
                kind: 'dot',
                x: 0,
                y: 0,
                vx: 0,
                vy: 0,
                ax: 0,
                ay: 0,
                drag: 0.98,
                size: 4,
                rot: 0,
                vrot: 0,
                life: 0,
                maxLife: 1,
                color: '#ffffff',
                alpha: 1,
                phase: 0,
                wobble: 0,
                cx: 0,
                cy: 0,
                trailX: new Float32Array(5),
                trailY: new Float32Array(5),
                trailCount: 0
            };
        }

        this.resize = this.resize.bind(this);
        this.tick = this.tick.bind(this);
        this.resize();
        window.addEventListener('resize', this.resize, { passive: true });
    }

    setChoreography(tier, startTime) {
        this.tier = tier;
        this.sequenceStart = startTime;
        this.isRevealed = false;
        this.ensureRunning();
    }

    markRevealed(now) {
        this.isRevealed = true;
        this.revealAt = now;
        this.keepAlive = false;
        this.ensureRunning();
    }

    pulseLightning() {
        this.lightningFlash = 1;
        this.lightningSeed = Math.random() * 1000;
        this.ensureRunning();
    }

    resize() {
        if (this.disposed || !this.canvas) return;
        this.width = window.innerWidth;
        this.height = window.innerHeight;
        this.isMobile = this.width < 768;
        this.dpr = Math.min(window.devicePixelRatio || 1, this.isMobile ? 1.5 : 2);
        this.canvas.width = Math.floor(this.width * this.dpr);
        this.canvas.height = Math.floor(this.height * this.dpr);
        if (this.ctx) {
            this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
        }
    }

    _acquire() {
        for (let i = 0; i < POOL_SIZE; i++) {
            if (!this.pool[i].active) return this.pool[i];
        }
        let oldest = this.pool[0];
        let bestRatio = -1;
        for (let i = 0; i < POOL_SIZE; i++) {
            const p = this.pool[i];
            const ratio = p.life / p.maxLife;
            if (ratio > bestRatio) {
                bestRatio = ratio;
                oldest = p;
            }
        }
        return oldest;
    }

    spawn(opts) {
        if (this.disposed) return;
        const p = this._acquire();
        p.active = true;
        p.kind = opts.kind || 'dot';
        p.x = opts.x;
        p.y = opts.y;
        p.vx = opts.vx || 0;
        p.vy = opts.vy || 0;
        p.ax = opts.ax || 0;
        p.ay = opts.ay || 0;
        p.drag = opts.drag !== undefined ? opts.drag : 0.985;
        p.size = opts.size || 4;
        p.rot = opts.rot || 0;
        p.vrot = opts.vrot || 0;
        p.life = 0;
        p.maxLife = opts.maxLife || 1.2;
        p.color = opts.color || '#ffffff';
        p.alpha = opts.alpha !== undefined ? opts.alpha : 1;
        p.phase = opts.phase || Math.random() * Math.PI * 2;
        p.wobble = opts.wobble || 0;
        p.cx = opts.cx !== undefined ? opts.cx : this.width * 0.5;
        p.cy = opts.cy !== undefined ? opts.cy : this.height * 0.5;
        p.trailCount = 0;
        if (p.kind === 'comet') {
            p.trailX[0] = p.x;
            p.trailY[0] = p.y;
            p.trailCount = 1;
        }
        this.ensureRunning();
    }

    ensureRunning() {
        if (this.disposed || this.rafId !== null) return;
        this.lastTime = performance.now();
        this.rafId = requestAnimationFrame(this.tick);
    }

    spawnBuildupPulse(tier) {
        if (this.disposed) return;
        const cfg = RARITY_CONFIG[tier] || RARITY_CONFIG.commun;
        const cx = this.width * 0.5;
        const cy = this.height * 0.5;
        const palette = cfg.palette;
        const pick = () => palette[Math.floor(Math.random() * palette.length)];

        if (tier === 'commun') {
            this.spawn({
                kind: 'bubble',
                x: cx + (Math.random() - 0.5) * 60,
                y: cy + 20,
                vx: (Math.random() - 0.5) * 35,
                vy: -80 - Math.random() * 80,
                drag: 0.99,
                size: 2.5 + Math.random() * 3.5,
                wobble: 1.5,
                maxLife: 0.45,
                color: pick()
            });
        } else if (tier === 'saisonniere') {
            const count = this.isMobile ? 2 : 3;
            const kinds = ['petal', 'leaf', 'snowflake'];
            for (let i = 0; i < count; i++) {
                const angle = Math.random() * Math.PI * 2;
                const dist = 130 + Math.random() * 110;
                const kind = kinds[Math.floor(Math.random() * kinds.length)];
                this.spawn({
                    kind: 'inward',
                    x: cx + Math.cos(angle) * dist,
                    y: cy + Math.sin(angle) * dist,
                    cx,
                    cy,
                    vx: -Math.cos(angle) * 140 - Math.sin(angle) * 115,
                    vy: -Math.sin(angle) * 140 + Math.cos(angle) * 115,
                    drag: 0.99,
                    size: kind === 'snowflake' ? 3.5 : 4.2,
                    rot: Math.random() * Math.PI * 2,
                    vrot: (Math.random() - 0.5) * 6,
                    maxLife: 0.7,
                    color: pick()
                });
            }
        } else if (tier === 'epique' || tier === 'ultra_legendaire') {
            const count = this.isMobile ? 2 : 4;
            for (let i = 0; i < count; i++) {
                const angle = Math.random() * Math.PI * 2;
                const dist = 130 + Math.random() * 140;
                const speed = tier === 'ultra_legendaire' ? 240 : 185;
                this.spawn({
                    kind: 'inward',
                    x: cx + Math.cos(angle) * dist,
                    y: cy + Math.sin(angle) * dist,
                    cx,
                    cy,
                    vx: -Math.cos(angle) * speed - Math.sin(angle) * 75,
                    vy: -Math.sin(angle) * speed + Math.cos(angle) * 75,
                    drag: 0.99,
                    size: 2.4 + Math.random() * 2.6,
                    maxLife: 0.55 + Math.random() * 0.25,
                    color: pick()
                });
            }
        } else if (tier === 'mythique') {
            const count = this.isMobile ? 2 : 4;
            for (let i = 0; i < count; i++) {
                this.spawn({
                    kind: 'ember',
                    x: cx + (Math.random() - 0.5) * 150,
                    y: cy + 50 + Math.random() * 45,
                    vx: (Math.random() - 0.5) * 65,
                    vy: -120 - Math.random() * 130,
                    ay: -65,
                    drag: 0.99,
                    size: 2.4 + Math.random() * 3,
                    maxLife: 0.75 + Math.random() * 0.35,
                    wobble: 2.5,
                    color: pick()
                });
            }
        } else if (tier === 'legendaire' || tier === 'fondateur') {
            const count = this.isMobile ? 2 : 3;
            for (let i = 0; i < count; i++) {
                const angle = Math.random() * Math.PI * 2;
                const r = 80 + Math.random() * 70;
                this.spawn({
                    kind: 'diamond',
                    x: cx + Math.cos(angle) * r,
                    y: cy + Math.sin(angle) * r,
                    vx: -Math.cos(angle) * 45,
                    vy: -Math.sin(angle) * 45 - 25,
                    drag: 0.97,
                    size: 3 + Math.random() * 3,
                    vrot: (Math.random() - 0.5) * 4,
                    maxLife: 0.7 + Math.random() * 0.35,
                    color: pick()
                });
            }
        }
    }

    spawnAnvilSparks(intensity = 1) {
        if (this.disposed) return;
        const cx = this.width * 0.5;
        const cy = this.height * 0.5;
        const palette = RARITY_CONFIG.mythique.palette;
        const count = Math.round((this.isMobile ? 12 : 20) * intensity);
        for (let i = 0; i < count; i++) {
            const angle = Math.random() * Math.PI * 2;
            const speed = 180 + Math.random() * 320 * intensity;
            this.spawn({
                kind: 'streak',
                x: cx + (Math.random() - 0.5) * 30,
                y: cy + (Math.random() - 0.5) * 20,
                vx: Math.cos(angle) * speed,
                vy: Math.sin(angle) * speed - 60,
                ay: 260,
                drag: 0.96,
                size: 2 + Math.random() * 1.8,
                maxLife: 0.45 + Math.random() * 0.35,
                color: palette[Math.floor(Math.random() * palette.length)]
            });
        }
    }

    spawnClimaxBurst(tier) {
        if (this.disposed) return;
        const cfg = RARITY_CONFIG[tier] || RARITY_CONFIG.commun;
        const scale = this.isMobile ? 0.65 : 1;
        const count = Math.max(8, Math.round(cfg.particleCount * scale));
        const cx = this.width * 0.5;
        const cy = this.height * 0.5;
        const palette = cfg.palette;
        const pick = () => palette[Math.floor(Math.random() * palette.length)];

        for (let i = 0; i < count; i++) {
            const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.35;

            if (tier === 'base') {
                this.spawn({
                    kind: 'bubble',
                    x: cx + (Math.random() - 0.5) * 140,
                    y: cy + 50 + (Math.random() - 0.5) * 40,
                    vx: (Math.random() - 0.5) * 24,
                    vy: -55 - Math.random() * 65,
                    ay: -15,
                    drag: 0.99,
                    size: 2.5 + Math.random() * 3.5,
                    wobble: 1.4,
                    maxLife: 0.8 + Math.random() * 0.45,
                    color: pick()
                });
            } else if (tier === 'commun') {
                this.spawn({
                    kind: 'bubble',
                    x: cx + (Math.random() - 0.5) * 130,
                    y: cy + 60 + (Math.random() - 0.5) * 60,
                    vx: (Math.random() - 0.5) * 75,
                    vy: -130 - Math.random() * 180,
                    ay: -35,
                    drag: 0.988,
                    size: 4 + Math.random() * 6,
                    wobble: 2.4,
                    maxLife: 0.95 + Math.random() * 0.6,
                    color: pick()
                });
            } else if (tier === 'rare') {
                const speed = 180 + Math.random() * 270;
                this.spawn({
                    kind: 'diamond',
                    x: cx,
                    y: cy,
                    vx: Math.cos(angle) * speed,
                    vy: Math.sin(angle) * speed,
                    ay: 55,
                    drag: 0.955,
                    size: 4 + Math.random() * 5,
                    vrot: (Math.random() - 0.5) * 6,
                    maxLife: 0.9 + Math.random() * 0.6,
                    color: pick()
                });
            } else if (tier === 'saisonniere') {
                const mod = i % 3;
                const kind = mod === 0 ? 'petal' : (mod === 1 ? 'leaf' : 'snowflake');
                const speed = 110 + Math.random() * 210;
                this.spawn({
                    kind,
                    x: cx + (Math.random() - 0.5) * 60,
                    y: cy + (Math.random() - 0.5) * 40,
                    vx: Math.cos(angle) * speed,
                    vy: Math.sin(angle) * speed - 40,
                    ay: 65,
                    drag: 0.975,
                    size: 4.5 + Math.random() * 4.5,
                    rot: Math.random() * Math.PI * 2,
                    vrot: (Math.random() - 0.5) * 5,
                    wobble: 2.6,
                    maxLife: 1.35 + Math.random() * 0.85,
                    color: pick()
                });
            } else if (tier === 'super_rare') {
                const isChevron = i % 3 === 0;
                const speed = isChevron ? (220 + Math.random() * 300) : (350 + Math.random() * 440);
                this.spawn({
                    kind: isChevron ? 'chevron' : 'streak',
                    x: cx,
                    y: cy,
                    vx: Math.cos(angle) * speed,
                    vy: Math.sin(angle) * speed,
                    drag: 0.945,
                    size: isChevron ? (5 + Math.random() * 4) : (2 + Math.random() * 2.2),
                    rot: angle,
                    vrot: isChevron ? (Math.random() - 0.5) * 4 : 0,
                    maxLife: 0.6 + Math.random() * 0.45,
                    color: pick()
                });
            } else if (tier === 'epique') {
                const isRune = i % 4 === 0;
                const speed = 150 + Math.random() * 260;
                this.spawn({
                    kind: isRune ? 'diamond' : 'mote',
                    x: cx,
                    y: cy,
                    vx: Math.cos(angle) * speed,
                    vy: Math.sin(angle) * speed,
                    drag: 0.965,
                    size: 3.5 + Math.random() * 4.5,
                    wobble: 3.5,
                    vrot: (Math.random() - 0.5) * 5,
                    maxLife: 1.15 + Math.random() * 0.75,
                    color: pick()
                });
            } else if (tier === 'mythique') {
                const isEmber = i % 3 !== 0;
                const speed = isEmber ? (120 + Math.random() * 240) : (260 + Math.random() * 320);
                this.spawn({
                    kind: isEmber ? 'ember' : 'streak',
                    x: cx + (Math.random() - 0.5) * 80,
                    y: cy + (Math.random() - 0.5) * 50,
                    vx: Math.cos(angle) * speed * (isEmber ? 0.85 : 1.1),
                    vy: isEmber ? (-140 - Math.random() * 240) : (Math.sin(angle) * speed),
                    ay: isEmber ? -85 : 90,
                    drag: 0.97,
                    size: isEmber ? (2.8 + Math.random() * 4) : 2.4,
                    wobble: isEmber ? 3.0 : 0,
                    maxLife: 1.15 + Math.random() * 0.9,
                    color: pick()
                });
            } else if (tier === 'legendaire') {
                const mod = i % 3;
                const kind = mod === 0 ? 'ribbon' : (mod === 1 ? 'star' : 'dust');
                const speed = kind === 'ribbon' ? (160 + Math.random() * 260) : (120 + Math.random() * 310);
                this.spawn({
                    kind,
                    x: cx,
                    y: cy - 10,
                    vx: Math.cos(angle) * speed,
                    vy: Math.sin(angle) * speed - (kind === 'ribbon' ? 95 : 30),
                    ay: kind === 'ribbon' ? 185 : 50,
                    drag: kind === 'ribbon' ? 0.975 : 0.96,
                    size: kind === 'ribbon' ? (6 + Math.random() * 5) : (2.8 + Math.random() * 3.5),
                    rot: Math.random() * Math.PI * 2,
                    vrot: (Math.random() - 0.5) * 8,
                    wobble: kind === 'ribbon' ? 2.5 : 1.2,
                    maxLife: 1.45 + Math.random() * 1.1,
                    color: pick()
                });
            } else if (tier === 'ultra_legendaire') {
                const mod = i % 5;
                const kind = mod === 0 ? 'comet' : (mod <= 2 ? 'shard' : 'diamond');
                const speed = kind === 'comet' ? (280 + Math.random() * 360) : (190 + Math.random() * 380);
                this.spawn({
                    kind,
                    x: cx,
                    y: cy,
                    vx: Math.cos(angle) * speed,
                    vy: Math.sin(angle) * speed,
                    ay: kind === 'shard' ? 110 : 30,
                    drag: kind === 'comet' ? 0.975 : 0.96,
                    size: kind === 'shard' ? (5 + Math.random() * 6) : (3 + Math.random() * 3.5),
                    rot: Math.random() * Math.PI * 2,
                    vrot: (Math.random() - 0.5) * 10,
                    maxLife: 1.4 + Math.random() * 1.0,
                    color: pick()
                });
            } else if (tier === 'fondateur') {
                const isLeaf = i % 3 !== 0;
                const fromTop = isLeaf && i % 2 === 0;
                const speed = isLeaf ? (110 + Math.random() * 210) : (170 + Math.random() * 280);
                this.spawn({
                    kind: isLeaf ? 'leaf' : 'star',
                    x: fromTop ? Math.random() * this.width : cx + (Math.random() - 0.5) * 100,
                    y: fromTop ? -15 - Math.random() * 60 : cy - 20,
                    vx: fromTop ? (Math.random() - 0.5) * 55 : Math.cos(angle) * speed,
                    vy: fromTop ? (95 + Math.random() * 130) : (Math.sin(angle) * speed - 90),
                    ay: isLeaf ? 110 : 40,
                    drag: 0.978,
                    size: isLeaf ? (5.5 + Math.random() * 5) : (3.5 + Math.random() * 4),
                    rot: Math.random() * Math.PI * 2,
                    vrot: (Math.random() - 0.5) * 6,
                    wobble: isLeaf ? 3.2 : 0,
                    maxLife: 1.7 + Math.random() * 1.2,
                    color: pick()
                });
            }
        }
    }

    _drawLightningBolt(ctx, x1, y1, x2, y2, displace, depth) {
        if (depth <= 0) {
            ctx.lineTo(x2, y2);
            return;
        }
        const midX = (x1 + x2) * 0.5 + (Math.random() - 0.5) * displace;
        const midY = (y1 + y2) * 0.5 + (Math.random() - 0.5) * displace;
        this._drawLightningBolt(ctx, x1, y1, midX, midY, displace * 0.55, depth - 1);
        this._drawLightningBolt(ctx, midX, midY, x2, y2, displace * 0.55, depth - 1);
    }

    _drawProceduralStage(ctx, now, dt) {
        const cx = this.width * 0.5;
        const cy = this.height * 0.5;
        const elapsed = now - this.sequenceStart;

        // 1. Base: light slate halo right at reveal
        if (this.tier === 'base' && this.isRevealed) {
            const age = now - this.revealAt;
            if (age < 260) {
                const p = age / 260;
                ctx.save();
                ctx.globalAlpha = (1 - p) * 0.45;
                ctx.strokeStyle = '#cbd5e1';
                ctx.lineWidth = 2.5 * (1 - p * 0.5);
                ctx.beginPath();
                ctx.arc(cx, cy, 40 + p * 140, 0, Math.PI * 2);
                ctx.stroke();
                ctx.restore();
            }
            return;
        }

        if (this.isRevealed) return;

        // 2. Rare: Sapphire horizontal laser scanner beam
        if (this.tier === 'rare') {
            const p = Math.min(1, elapsed / RARITY_CONFIG.rare.buildupMs);
            const scanY = cy - 170 + p * 340;
            ctx.save();
            const grad = ctx.createLinearGradient(cx - 160, scanY, cx + 160, scanY);
            grad.addColorStop(0, 'rgba(52, 152, 219, 0)');
            grad.addColorStop(0.5, 'rgba(125, 211, 252, 0.95)');
            grad.addColorStop(1, 'rgba(52, 152, 219, 0)');
            ctx.strokeStyle = grad;
            ctx.lineWidth = 3;
            ctx.beginPath();
            ctx.moveTo(cx - 160, scanY);
            ctx.lineTo(cx + 160, scanY);
            ctx.stroke();
            ctx.restore();
        }

        // 3. Super Rare: Procedural fractal lightning bolts from 4 corners
        if (this.tier === 'super_rare' && this.lightningFlash > 0.02) {
            this.lightningFlash = Math.max(0, this.lightningFlash - dt * 4.5);
            const corners = [
                [0, 0],
                [this.width, 0],
                [0, this.height],
                [this.width, this.height]
            ];
            ctx.save();
            ctx.globalAlpha = this.lightningFlash;
            ctx.strokeStyle = '#7ef9ff';
            ctx.lineWidth = 2.4;
            ctx.shadowColor = '#00bcd4';
            ctx.shadowBlur = 12;
            for (let i = 0; i < corners.length; i++) {
                ctx.beginPath();
                ctx.moveTo(corners[i][0], corners[i][1]);
                this._drawLightningBolt(ctx, corners[i][0], corners[i][1], cx, cy, 70, 4);
                ctx.stroke();
            }
            ctx.restore();
        }

        // 4. Legendaire: Act 1 Descending Golden Light Column
        if (this.tier === 'legendaire') {
            const act1 = Math.min(1, elapsed / 1100);
            const colH = act1 * (cy + 120);
            ctx.save();
            const grad = ctx.createLinearGradient(cx - 75, 0, cx + 75, 0);
            grad.addColorStop(0, 'rgba(243, 156, 18, 0)');
            grad.addColorStop(0.5, 'rgba(255, 240, 180, 0.42)');
            grad.addColorStop(1, 'rgba(243, 156, 18, 0)');
            ctx.fillStyle = grad;
            ctx.fillRect(cx - 75, 0, 150, colH);
            ctx.restore();
        }

        // 5. Ultra Legendaire: Act 1 Hyperspace RGB starfield & Act 3 chromatic fracture
        if (this.tier === 'ultra_legendaire') {
            const isFreeze = elapsed >= 2350;
            const speedMult = isFreeze ? 0.08 : (elapsed < 1000 ? 1.45 : 0.75);
            const maxR = Math.hypot(cx, cy);

            ctx.save();
            ctx.lineCap = 'round';
            for (let i = 0; i < this.hyperspaceStars.length; i++) {
                const s = this.hyperspaceStars[i];
                s.dist += s.speed * speedMult * dt;
                if (s.dist > 1) s.dist -= 0.95;
                const r1 = s.dist * maxR;
                const r2 = Math.max(8, (s.dist - 0.12 * speedMult) * maxR);
                ctx.globalAlpha = Math.min(0.85, s.dist * 1.1);
                ctx.strokeStyle = s.color;
                ctx.lineWidth = s.width;
                ctx.beginPath();
                ctx.moveTo(cx + Math.cos(s.angle) * r2, cy + Math.sin(s.angle) * r2);
                ctx.lineTo(cx + Math.cos(s.angle) * r1, cy + Math.sin(s.angle) * r1);
                ctx.stroke();
            }

            if (isFreeze) {
                const p = Math.min(1, (elapsed - 2350) / 300);
                ctx.globalAlpha = 0.75 * p;
                ctx.lineWidth = 2;
                const angles = [0.25, 1.3, 2.4, 3.6, 4.9, 5.7];
                const colors = ['#ff00cc', '#00ccff', '#ffffff'];
                for (let i = 0; i < angles.length; i++) {
                    ctx.strokeStyle = colors[i % colors.length];
                    ctx.beginPath();
                    ctx.moveTo(cx, cy);
                    this._drawLightningBolt(
                        ctx,
                        cx,
                        cy,
                        cx + Math.cos(angles[i]) * maxR * p,
                        cy + Math.sin(angles[i]) * maxR * p,
                        28,
                        3
                    );
                    ctx.stroke();
                }
            }
            ctx.restore();
        }
    }

    tick(now) {
        if (this.disposed) return;
        const dt = Math.min((now - this.lastTime) / 1000, 0.05);
        this.lastTime = now;

        const ctx = this.ctx;
        ctx.clearRect(0, 0, this.width, this.height);

        this._drawProceduralStage(ctx, now, dt);

        let activeCount = 0;

        for (let i = 0; i < POOL_SIZE; i++) {
            const p = this.pool[i];
            if (!p.active) continue;

            p.life += dt;
            if (p.life >= p.maxLife) {
                p.active = false;
                continue;
            }

            activeCount++;
            const progress = p.life / p.maxLife;

            if (p.kind === 'inward') {
                const dx = p.cx - p.x;
                const dy = p.cy - p.y;
                const distSq = dx * dx + dy * dy;
                if (distSq < 196) {
                    p.active = false;
                    continue;
                }
                p.vx += dx * 2.5 * dt;
                p.vy += dy * 2.5 * dt;
            } else {
                const dragPow = Math.pow(p.drag, dt * 60);
                p.vx = p.vx * dragPow + p.ax * dt;
                p.vy = p.vy * dragPow + p.ay * dt;
                if (p.wobble > 0) {
                    p.vx += Math.sin(p.life * 6 + p.phase) * p.wobble * 24 * dt;
                }
            }

            p.x += p.vx * dt;
            p.y += p.vy * dt;
            p.rot += p.vrot * dt;

            if (p.kind === 'comet') {
                for (let t = Math.min(p.trailCount, 4); t > 0; t--) {
                    p.trailX[t] = p.trailX[t - 1];
                    p.trailY[t] = p.trailY[t - 1];
                }
                p.trailX[0] = p.x;
                p.trailY[0] = p.y;
                if (p.trailCount < 5) p.trailCount++;
            }

            let alpha = p.alpha;
            if (progress < 0.12) {
                alpha *= progress / 0.12;
            } else {
                alpha *= 1 - Math.pow((progress - 0.12) / 0.88, 1.4);
            }
            if (p.kind === 'diamond' || p.kind === 'dust' || p.kind === 'star') {
                alpha *= 0.65 + 0.35 * Math.abs(Math.sin(p.life * 10 + p.phase));
            }

            if (alpha <= 0.01) continue;
            ctx.globalAlpha = alpha;
            ctx.fillStyle = p.color;
            ctx.strokeStyle = p.color;

            if (p.kind === 'bubble') {
                ctx.lineWidth = 1.4;
                ctx.beginPath();
                ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
                ctx.stroke();
                ctx.globalAlpha = alpha * 0.25;
                ctx.fill();
            } else if (p.kind === 'diamond') {
                ctx.save();
                ctx.translate(p.x, p.y);
                ctx.rotate(p.rot);
                const s = p.size;
                ctx.beginPath();
                ctx.moveTo(0, -s * 1.4);
                ctx.lineTo(s * 0.55, 0);
                ctx.lineTo(0, s * 1.4);
                ctx.lineTo(-s * 0.55, 0);
                ctx.closePath();
                ctx.fill();
                ctx.restore();
            } else if (p.kind === 'chevron') {
                ctx.save();
                ctx.translate(p.x, p.y);
                ctx.rotate(p.rot);
                const s = p.size;
                ctx.lineWidth = 2;
                ctx.beginPath();
                ctx.moveTo(-s * 0.7, -s);
                ctx.lineTo(s * 0.5, 0);
                ctx.lineTo(-s * 0.7, s);
                ctx.stroke();
                ctx.restore();
            } else if (p.kind === 'petal') {
                ctx.save();
                ctx.translate(p.x, p.y);
                ctx.rotate(p.rot);
                const s = p.size;
                ctx.beginPath();
                ctx.ellipse(0, 0, s * 1.1, s * 0.55, 0, 0, Math.PI * 2);
                ctx.fill();
                ctx.restore();
            } else if (p.kind === 'snowflake') {
                ctx.save();
                ctx.translate(p.x, p.y);
                ctx.rotate(p.rot);
                const s = p.size;
                ctx.lineWidth = 1.3;
                ctx.beginPath();
                for (let k = 0; k < 3; k++) {
                    const a = (Math.PI / 3) * k;
                    ctx.moveTo(-Math.cos(a) * s, -Math.sin(a) * s);
                    ctx.lineTo(Math.cos(a) * s, Math.sin(a) * s);
                }
                ctx.stroke();
                ctx.restore();
            } else if (p.kind === 'star') {
                ctx.save();
                ctx.translate(p.x, p.y);
                ctx.rotate(p.rot);
                const s = p.size * 1.3;
                ctx.beginPath();
                ctx.moveTo(0, -s);
                ctx.lineTo(s * 0.28, -s * 0.28);
                ctx.lineTo(s, 0);
                ctx.lineTo(s * 0.28, s * 0.28);
                ctx.lineTo(0, s);
                ctx.lineTo(-s * 0.28, s * 0.28);
                ctx.lineTo(-s, 0);
                ctx.lineTo(-s * 0.28, -s * 0.28);
                ctx.closePath();
                ctx.fill();
                ctx.restore();
            } else if (p.kind === 'streak') {
                ctx.lineWidth = p.size;
                ctx.lineCap = 'round';
                ctx.beginPath();
                ctx.moveTo(p.x, p.y);
                ctx.lineTo(p.x - p.vx * 0.032, p.y - p.vy * 0.032);
                ctx.stroke();
            } else if (p.kind === 'mote') {
                ctx.beginPath();
                ctx.arc(p.x, p.y, p.size * 0.6, 0, Math.PI * 2);
                ctx.fill();
                ctx.lineWidth = 1;
                ctx.beginPath();
                ctx.moveTo(p.x - p.size * 1.3, p.y);
                ctx.lineTo(p.x + p.size * 1.3, p.y);
                ctx.moveTo(p.x, p.y - p.size * 1.3);
                ctx.lineTo(p.x, p.y + p.size * 1.3);
                ctx.stroke();
            } else if (p.kind === 'ember') {
                ctx.beginPath();
                ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
                ctx.fill();
                ctx.globalAlpha = alpha * 0.35;
                ctx.beginPath();
                ctx.arc(p.x, p.y, p.size * 1.9, 0, Math.PI * 2);
                ctx.fill();
            } else if (p.kind === 'ribbon' || p.kind === 'leaf') {
                ctx.save();
                ctx.translate(p.x, p.y);
                ctx.rotate(p.rot);
                const flip = Math.cos(p.life * 7 + p.phase);
                ctx.scale(1, Math.max(0.2, Math.abs(flip)));
                ctx.fillRect(-p.size, -p.size * 0.45, p.size * 2, p.size * 0.9);
                ctx.restore();
            } else if (p.kind === 'shard') {
                ctx.save();
                ctx.translate(p.x, p.y);
                ctx.rotate(p.rot);
                const s = p.size;
                ctx.beginPath();
                ctx.moveTo(0, -s);
                ctx.lineTo(s * 0.9, s * 0.65);
                ctx.lineTo(-s * 0.75, s * 0.85);
                ctx.closePath();
                ctx.globalAlpha = alpha * 0.75;
                ctx.fill();
                ctx.globalAlpha = alpha;
                ctx.lineWidth = 1;
                ctx.stroke();
                ctx.restore();
            } else if (p.kind === 'comet') {
                if (p.trailCount > 1) {
                    ctx.lineWidth = p.size * 0.85;
                    ctx.lineCap = 'round';
                    ctx.beginPath();
                    ctx.moveTo(p.trailX[0], p.trailY[0]);
                    for (let t = 1; t < p.trailCount; t++) {
                        ctx.lineTo(p.trailX[t], p.trailY[t]);
                    }
                    ctx.stroke();
                }
                ctx.beginPath();
                ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
                ctx.fill();
            } else {
                ctx.beginPath();
                ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
                ctx.fill();
            }
        }

        ctx.globalAlpha = 1;

        const keepProcedural = !this.isRevealed && ['rare', 'super_rare', 'legendaire', 'ultra_legendaire'].includes(this.tier);
        const keepBaseHalo = this.tier === 'base' && this.isRevealed && (now - this.revealAt < 280);
        if (activeCount > 0 || this.keepAlive || keepProcedural || keepBaseHalo || this.lightningFlash > 0.02) {
            this.rafId = requestAnimationFrame(this.tick);
        } else {
            this.rafId = null;
        }
    }

    destroy() {
        this.disposed = true;
        this.keepAlive = false;
        if (this.rafId !== null) {
            cancelAnimationFrame(this.rafId);
            this.rafId = null;
        }
        window.removeEventListener('resize', this.resize);
        if (this.ctx) {
            this.ctx.clearRect(0, 0, this.width, this.height);
        }
    }
}

function buildBuildupHtml(tier) {
    switch (tier) {
        case 'base':
            return `<div class="rr-buildup rr-buildup-base" aria-hidden="true"></div>`;
        case 'commun':
            return `
                <div class="rr-buildup rr-buildup-commun rr-emblem-commun" aria-hidden="true">
                    <div class="rr-ripple"></div>
                    <div class="rr-ripple r2"></div>
                    <svg class="rr-crown-cap-svg" viewBox="0 0 100 100" width="88" height="88" fill="none">
                        <circle cx="50" cy="50" r="38" fill="#198754" stroke="#2ecc71" stroke-width="3" stroke-dasharray="6 4"/>
                        <circle cx="50" cy="50" r="28" fill="#2ecc71" stroke="#d5f5e3" stroke-width="2"/>
                        <path d="M36 44 Q50 32 64 44" stroke="#ffffff" stroke-width="3" stroke-linecap="round" opacity="0.8"/>
                    </svg>
                </div>`;
        case 'rare':
            return `
                <div class="rr-buildup rr-buildup-rare rr-emblem-rare" aria-hidden="true">
                    <div class="rr-ring-pulse"></div>
                    <div class="rr-scanner-beam"></div>
                    <svg class="rr-wireframe-svg" viewBox="0 0 140 190" width="140" height="190" fill="none">
                        <rect x="8" y="8" width="124" height="174" rx="14" stroke="#3498db" stroke-width="2" stroke-dasharray="8 5"/>
                        <rect x="20" y="24" width="100" height="86" rx="8" stroke="#7dd3fc" stroke-width="1.5" opacity="0.8"/>
                        <line x1="26" y1="132" x2="114" y2="132" stroke="#7dd3fc" stroke-width="2" opacity="0.75"/>
                        <line x1="40" y1="150" x2="100" y2="150" stroke="#3498db" stroke-width="2" opacity="0.65"/>
                    </svg>
                </div>`;
        case 'saisonniere':
            return `
                <div class="rr-buildup rr-buildup-saisonniere rr-emblem-saisonniere" aria-hidden="true">
                    <div class="rr-seasonal-spiral"></div>
                    <svg class="rr-blossom-svg" viewBox="0 0 120 120" width="110" height="110" fill="none">
                        <circle cx="60" cy="60" r="46" stroke="#fbbf24" stroke-width="1.5" stroke-dasharray="6 6"/>
                        <path d="M60 18 C72 34 72 48 60 60 C48 48 48 34 60 18 Z" fill="#f472b6" opacity="0.85"/>
                        <path d="M102 60 C86 72 72 72 60 60 C72 48 86 48 102 60 Z" fill="#fbcfe8" opacity="0.85"/>
                        <path d="M60 102 C48 86 48 72 60 60 C72 72 72 86 60 102 Z" fill="#fbbf24" opacity="0.85"/>
                        <path d="M18 60 C34 48 48 48 60 60 C48 72 34 72 18 60 Z" fill="#38bdf8" opacity="0.85"/>
                        <circle cx="60" cy="60" r="9" fill="#ffffff"/>
                    </svg>
                </div>`;
        case 'super_rare':
            return `
                <div class="rr-buildup rr-buildup-super_rare rr-emblem-super_rare" aria-hidden="true">
                    <div class="rr-arc-orbit a1"></div>
                    <div class="rr-arc-orbit a2"></div>
                    <svg class="rr-cryo-crystal-svg" viewBox="0 0 120 120" width="98" height="98" fill="none">
                        <polygon points="60,8 96,42 84,104 36,104 24,42" fill="rgba(0, 188, 212, 0.25)" stroke="#7ef9ff" stroke-width="2.5"/>
                        <path d="M60,8 L60,104 M24,42 L96,42 M36,104 L60,42 L84,104" fill="none" stroke="#e0ffff" stroke-width="1.4" opacity="0.85"/>
                    </svg>
                </div>`;
        case 'epique':
            return `
                <div class="rr-buildup rr-buildup-epique rr-emblem-epique" aria-hidden="true">
                    <div class="rr-rift-slit"></div>
                    <div class="rr-sigil-wrap">
                        <svg class="rr-sigil-svg" viewBox="0 0 120 120" fill="none">
                            <circle cx="60" cy="60" r="54" stroke="currentColor" stroke-width="1.5" stroke-dasharray="8 6"/>
                            <polygon points="60,10 103,85 17,85" stroke="currentColor" stroke-width="1.5" opacity="0.8"/>
                            <polygon points="60,110 17,35 103,35" stroke="currentColor" stroke-width="1.5" opacity="0.8"/>
                        </svg>
                    </div>
                </div>`;
        case 'mythique':
            return `
                <div class="rr-buildup rr-buildup-mythique rr-emblem-mythique" aria-hidden="true">
                    <div class="rr-forge-ring"></div>
                    <svg class="rr-obsidian-slab-svg" viewBox="0 0 140 160" width="132" height="150" fill="none">
                        <polygon points="24,14 116,14 130,80 110,146 30,146 10,80" fill="#160c0c" stroke="#4a1f18" stroke-width="3"/>
                        <path class="rr-lava-crack c1" d="M70 16 L62 56 L78 82" stroke="#ff7043" stroke-width="3" stroke-linecap="round" opacity="0.2"/>
                        <path class="rr-lava-crack c2" d="M22 64 L58 76 L46 126" stroke="#ffab40" stroke-width="3" stroke-linecap="round" opacity="0.2"/>
                        <path class="rr-lava-crack c3" d="M118 52 L78 82 L102 132" stroke="#ffd180" stroke-width="3.5" stroke-linecap="round" opacity="0.2"/>
                    </svg>
                </div>`;
        case 'legendaire':
            return `
                <div class="rr-buildup rr-buildup-legendaire rr-emblem-legendaire" aria-hidden="true">
                    <div class="rr-solar-column"></div>
                    <div class="rr-astrolabe-outer"></div>
                    <div class="rr-astrolabe-inner"></div>
                    <svg class="rr-astrolabe-svg" viewBox="0 0 120 120" width="96" height="96" fill="none">
                        <circle cx="60" cy="60" r="44" stroke="#ffd54f" stroke-width="2" stroke-dasharray="10 5"/>
                        <circle cx="60" cy="60" r="24" fill="rgba(255, 215, 0, 0.25)" stroke="#fff8e1" stroke-width="2"/>
                        <path d="M60 6 L60 22 M60 98 L60 114 M6 60 L22 60 M98 60 L114 60" stroke="#ffd700" stroke-width="2.5" stroke-linecap="round"/>
                    </svg>
                </div>`;
        case 'ultra_legendaire':
            return `
                <div class="rr-buildup rr-buildup-ultra_legendaire rr-emblem-ultra_legendaire" aria-hidden="true">
                    <div class="rr-vortex-ring r1"></div>
                    <div class="rr-vortex-ring r2"></div>
                    <div class="rr-vortex-ring r3"></div>
                    <div class="rr-singularity-core"></div>
                </div>`;
        case 'fondateur':
            return `
                <div class="rr-buildup rr-buildup-fondateur rr-emblem-fondateur" aria-hidden="true">
                    <div class="rr-seal-halo"></div>
                    <div class="rr-seal-laurel">
                        <svg class="rr-crest-draw-svg" viewBox="0 0 140 140" width="136" height="136" fill="none">
                            <circle class="rr-draw-path" cx="70" cy="70" r="56" stroke="#FFD700" stroke-width="2" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100"/>
                            <path class="rr-draw-path" d="M36 92 L36 48 L52 62 L70 36 L88 62 L104 48 L104 92 Z" stroke="#FFF8DC" stroke-width="2.5" stroke-linejoin="round" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100"/>
                            <path class="rr-draw-path" d="M26 88 C16 64 22 40 42 26 M114 88 C124 64 118 40 98 26" stroke="#DAA520" stroke-width="3" stroke-linecap="round" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100"/>
                        </svg>
                    </div>
                </div>`;
        default:
            return '';
    }
}

function buildFxLayerHtml(tier) {
    let extra = '';
    if (tier === 'rare' || tier === 'ultra_legendaire' || tier === 'fondateur') {
        extra += '<div class="rr-shockwave-2"></div>';
    }
    if (tier === 'super_rare') {
        extra += '<div class="rr-slash-flash"></div>';
    }
    if (tier === 'epique') {
        extra += '<div class="rr-curtain-left"></div><div class="rr-curtain-right"></div>';
    }
    if (tier === 'mythique') {
        extra += '<div class="rr-pillar-flash"></div>';
    }
    if (tier === 'legendaire') {
        extra += '<div class="rr-horizon-flare"></div><div class="rr-rays rr-rays-solar"></div>';
    }
    if (tier === 'ultra_legendaire') {
        extra += '<div class="rr-chroma-split c1"></div><div class="rr-chroma-split c2"></div><div class="rr-chroma-split c3"></div><div class="rr-rays rr-rays-aurora"></div>';
    }
    if (tier === 'fondateur') {
        extra += '<div class="rr-curtain-left"></div><div class="rr-curtain-right"></div><div class="rr-rays rr-rays-imperial"></div>';
    }
    return `<div class="rr-fx-layer" aria-hidden="true"><div class="rr-shockwave"></div>${extra}</div>`;
}

/**
 * Play the per-rarity unlock reveal sequence for a newly unlocked beer.
 * Returns a Promise that resolves once the overlay is completely closed.
 */
export function showRarityReveal(beer, { displayImage, fallbackImage, isKeg, isPreview = false, onComplete } = {}) {
    return new Promise((resolve) => {
        if (!beer) {
            onComplete?.();
            resolve();
            return;
        }

        // Remove any lingering overlay to guarantee single active reveal
        document.querySelectorAll('.rr-overlay').forEach(el => el.remove());

        const rawRarity = beer.rarity || (beer.isSeasonal ? 'saisonniere' : 'base');
        const tier = normalizeRarity(rawRarity);
        const cfg = RARITY_CONFIG[tier];
        const isLowEnd = isLowEndDevice();
        const isReducedMotion = isReducedMotionPreferred();
        const isFastMode = isLowEnd || isReducedMotion;

        const beerIsKeg = typeof isKeg === 'function' ? isKeg(beer.volume) : Boolean(isKeg);
        const resolvedFallback = fallbackImage || (beerIsKeg ? 'images/beer/FUT.jpg' : 'images/beer/default.png');
        const resolvedImage = displayImage || resolvedFallback;

        const rawKey = `rarity_${rawRarity}`;
        const tierKey = `rarity_${tier}`;
        const rarityLabel = i18n.t(rawKey) !== rawKey
            ? i18n.t(rawKey).toUpperCase()
            : (i18n.t(tierKey) !== tierKey ? i18n.t(tierKey).toUpperCase() : tier.toUpperCase());

        const safeTitle = Utils.escapeHtml(beer.title || '');
        const safeBrewery = Utils.escapeHtml(beer.brewery || '');
        const safeRarityLabel = Utils.escapeHtml(rarityLabel);
        const canCutout = !isLowEnd
            && beer.removeBackground
            && resolvedImage !== resolvedFallback
            && !isAlreadyCutoutSrc(resolvedImage);

        const mediaHtml = beer.id === 'NEVER_GONNA_GIVE_YOU_ALE_AMBREE_0.50'
            ? '<video src="images/Rickroll.mp4" autoplay loop muted playsinline></video>'
            : `<img src="${Utils.escapeHtml(resolvedImage)}" alt="${safeTitle}" class="beer-image" ${canCutout ? 'onload="window.removeImageBackground && window.removeImageBackground(this)"' : ''} onerror="if(this.dataset.fb) return; this.dataset.fb='1'; this.src='${Utils.escapeHtml(resolvedFallback)}';">`;

        const previewTagText = i18n.t('reveal_preview_tag') !== 'reveal_preview_tag'
            ? i18n.t('reveal_preview_tag')
            : 'APERÇU';
        const previewBadgeHtml = isPreview
            ? `<span class="rr-preview-badge">${Utils.escapeHtml(previewTagText)}</span>`
            : '';

        const overlay = document.createElement('div');
        overlay.className = `reveal-overlay rr-overlay tier-${tier}`
            + (isFastMode ? ' is-fast-mode' : '')
            + (isReducedMotion ? ' is-reduced-motion' : '');
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.setAttribute('aria-label', `${i18n.t('reveal_new_beer')} ${beer.title || ''}`);
        overlay.style.setProperty('--rr-color', cfg.color);
        overlay.style.setProperty('--rr-glow', cfg.glow);
        overlay.style.setProperty('--rr-banner-bg', cfg.bannerBg);

        overlay.innerHTML = `
            <div class="rr-backdrop rr-backdrop-glow" aria-hidden="true"></div>
            ${isFastMode ? '' : '<canvas class="rr-canvas" aria-hidden="true"></canvas>'}
            ${buildFxLayerHtml(tier)}
            <div class="rr-stage">
                ${isFastMode ? '' : buildBuildupHtml(tier)}
                <div class="rr-revealed">
                    <h2 class="rr-title">${previewBadgeHtml}${Utils.escapeHtml(i18n.t('reveal_new_beer'))}</h2>
                    <div class="rr-card-wrapper">
                        <div class="rr-card">
                            <div class="rr-card-sheen" aria-hidden="true"></div>
                            <div class="rr-card-media">${mediaHtml}</div>
                            <div class="rr-card-info">
                                <h3 class="rr-card-title">${safeTitle}</h3>
                                <p class="rr-card-brewery">${safeBrewery}</p>
                            </div>
                            <div class="rr-rarity-banner">${safeRarityLabel}</div>
                        </div>
                    </div>
                </div>
                <div class="rr-prompt">${Utils.escapeHtml(i18n.t((isFastMode || cfg.buildupMs === 0) ? 'reveal_tap_continue' : 'reveal_tap_skip'))}</div>
            </div>
        `;

        document.body.appendChild(overlay);

        const stage = overlay.querySelector('.rr-stage');
        const promptEl = overlay.querySelector('.rr-prompt');
        const cardWrapper = overlay.querySelector('.rr-card-wrapper');
        const canvas = overlay.querySelector('.rr-canvas');
        const engine = (!isFastMode && canvas) ? new PooledParticleEngine(canvas) : null;

        const timers = new Set();
        let buildupInterval = null;
        let disposed = false;
        let isRevealed = false;
        let isClosing = false;
        const createdAt = performance.now();
        let revealedAt = 0;

        const scheduleTimeout = (fn, ms) => {
            const id = setTimeout(() => {
                timers.delete(id);
                if (!disposed) fn();
            }, ms);
            timers.add(id);
            return id;
        };

        const clearAllTimers = () => {
            timers.forEach(id => clearTimeout(id));
            timers.clear();
            if (buildupInterval !== null) {
                clearInterval(buildupInterval);
                buildupInterval = null;
            }
        };

        const cleanupTilt = () => {
            if (cardWrapper && cardWrapper.vanillaTilt) {
                try {
                    cardWrapper.vanillaTilt.destroy();
                } catch (_) { /* ignore */ }
            }
        };

        const finishClose = () => {
            disposed = true;
            overlay.remove();
            onComplete?.();
            resolve();
        };

        const closeOverlay = () => {
            if (isClosing || disposed) return;
            isClosing = true;
            clearAllTimers();
            document.removeEventListener('keydown', onKeyDown, true);
            cleanupTilt();

            if (engine) {
                engine.destroy();
            }

            if (isReducedMotion) {
                finishClose();
                return;
            }

            overlay.classList.add('is-closing');
            setTimeout(finishClose, 280);
        };

        const triggerReveal = () => {
            if (isRevealed || isClosing || disposed) return;
            isRevealed = true;
            revealedAt = performance.now();

            if (buildupInterval !== null) {
                clearInterval(buildupInterval);
                buildupInterval = null;
            }

            overlay.classList.add('is-revealed');
            if (promptEl) {
                promptEl.textContent = i18n.t('reveal_tap_continue');
            }

            // Audio + Tiered Haptics synced to reveal climax
            Feedback.playRarity(tier);
            triggerTieredHaptics(tier);

            if (engine) {
                engine.markRevealed(revealedAt);
                engine.spawnClimaxBurst(tier);
            }

            // GPU-only container tremor synced to climax
            if (!isFastMode && stage) {
                if (tier === 'super_rare' || tier === 'epique') {
                    triggerStageShake(stage, 'light', scheduleTimeout);
                } else if (tier === 'mythique' || tier === 'legendaire') {
                    triggerStageShake(stage, 'medium', scheduleTimeout);
                } else if (tier === 'ultra_legendaire' || tier === 'fondateur') {
                    triggerStageShake(stage, 'heavy', scheduleTimeout);
                }
            }

            // Desktop non-touch 3D card tilt
            const isTouchPrimary = typeof window.matchMedia === 'function'
                && window.matchMedia('(hover: none) and (pointer: coarse)').matches;
            if (!isFastMode && !isTouchPrimary && cardWrapper) {
                scheduleTimeout(() => {
                    loadVanillaTilt().then(() => {
                        if (!disposed && !isClosing && overlay.isConnected && cardWrapper && typeof window.VanillaTilt !== 'undefined') {
                            window.VanillaTilt.init(cardWrapper, {
                                max: 14,
                                speed: 380,
                                glare: true,
                                'max-glare': 0.55,
                                scale: 1.04,
                                gyroscope: false
                            });
                        }
                    }).catch(() => { /* ignore optional tilt */ });
                }, 380);
            }

            const autoMs = isFastMode ? 2200 : cfg.autoCloseMs;
            scheduleTimeout(closeOverlay, autoMs);
        };

        const onKeyDown = (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopImmediatePropagation();
                closeOverlay();
            }
        };

        document.addEventListener('keydown', onKeyDown, true);

        overlay.addEventListener('click', (e) => {
            if (isClosing || disposed) return;
            const now = performance.now();
            if (!isRevealed) {
                if (now - createdAt >= BUILDUP_SKIP_GUARD_MS) {
                    clearAllTimers();
                    triggerReveal();
                }
                return;
            }
            const closeGuard = isFastMode ? FAST_CLOSE_GUARD_MS : REVEAL_CLOSE_GUARD_MS;
            if (now - revealedAt >= closeGuard) {
                e.stopPropagation();
                closeOverlay();
            }
        });

        const scheduleBuildupChoreography = () => {
            if (engine) {
                engine.setChoreography(tier, createdAt);
                engine.keepAlive = true;
            }

            if (tier === 'commun') {
                Feedback.playRarityBuildup('commun', 0);
                if (engine) {
                    buildupInterval = setInterval(() => {
                        if (!disposed && !isRevealed && !isClosing) engine.spawnBuildupPulse('commun');
                    }, 85);
                }
            } else if (tier === 'rare') {
                Feedback.playRarityBuildup('rare', 0);
            } else if (tier === 'saisonniere') {
                Feedback.playRarityBuildup('saisonniere', 0);
                if (engine) {
                    engine.spawnBuildupPulse('saisonniere');
                    buildupInterval = setInterval(() => {
                        if (!disposed && !isRevealed && !isClosing) engine.spawnBuildupPulse('saisonniere');
                    }, 90);
                }
            } else if (tier === 'super_rare') {
                // 2 cryo-electric pulses at 350ms and 780ms
                engine?.pulseLightning();
                Feedback.playRarityBuildup('super_rare', 0);
                scheduleTimeout(() => {
                    engine?.pulseLightning();
                    Feedback.playRarityBuildup('super_rare', 0);
                    Feedback.impactLight();
                }, 350);
                scheduleTimeout(() => {
                    engine?.pulseLightning();
                    Feedback.playRarityBuildup('super_rare', 1);
                    Feedback.impactMedium();
                    triggerStageShake(stage, 'light', scheduleTimeout);
                }, 780);
            } else if (tier === 'epique') {
                Feedback.playRarityBuildup('epique', 0);
                if (engine) {
                    engine.spawnBuildupPulse('epique');
                    buildupInterval = setInterval(() => {
                        if (!disposed && !isRevealed && !isClosing) engine.spawnBuildupPulse('epique');
                    }, 95);
                }
                // 180ms dramatic contraction/silence before climax (1550 - 180 = 1370ms)
                scheduleTimeout(() => {
                    overlay.classList.add('is-contracting');
                    if (buildupInterval !== null) {
                        clearInterval(buildupInterval);
                        buildupInterval = null;
                    }
                }, 1370);
            } else if (tier === 'mythique') {
                // 3 anvil strikes at 0ms, 550ms, 1100ms
                const strike = (idx, intensity) => {
                    const slab = overlay.querySelector('.rr-buildup-mythique');
                    if (slab) slab.setAttribute('data-strike', String(idx + 1));
                    Feedback.playRarityBuildup('mythique', idx);
                    engine?.spawnAnvilSparks(intensity);
                    if (idx < 2) {
                        Feedback.impactLight();
                        triggerStageShake(stage, 'light', scheduleTimeout);
                    } else {
                        Feedback.impactMedium();
                        triggerStageShake(stage, 'medium', scheduleTimeout);
                    }
                };
                strike(0, 0.8);
                scheduleTimeout(() => strike(1, 1.1), 550);
                scheduleTimeout(() => strike(2, 1.5), 1100);
                if (engine) {
                    buildupInterval = setInterval(() => {
                        if (!disposed && !isRevealed && !isClosing) engine.spawnBuildupPulse('mythique');
                    }, 95);
                }
            } else if (tier === 'legendaire') {
                // Act 1 (0..1100ms) golden column, Act 2 (1100..2200ms) astrolabe
                Feedback.playRarityBuildup('legendaire', 0);
                scheduleTimeout(() => {
                    overlay.querySelector('.rr-buildup-legendaire')?.setAttribute('data-act', '2');
                    Feedback.playRarityBuildup('legendaire', 1);
                    Feedback.impactLight();
                }, 1100);
                if (engine) {
                    buildupInterval = setInterval(() => {
                        if (!disposed && !isRevealed && !isClosing) engine.spawnBuildupPulse('legendaire');
                    }, 95);
                }
            } else if (tier === 'ultra_legendaire') {
                // Act 1 (0..1000ms) hyperspace, Act 2 (1000..2350ms) orbital rings, Act 3 (2350..2650ms) freeze
                Feedback.playRarityBuildup('ultra_legendaire', 0);
                scheduleTimeout(() => {
                    overlay.querySelector('.rr-buildup-ultra_legendaire')?.setAttribute('data-act', '2');
                    Feedback.playRarityBuildup('ultra_legendaire', 1);
                    Feedback.impactLight();
                }, 1000);
                scheduleTimeout(() => {
                    overlay.querySelector('.rr-buildup-ultra_legendaire')?.setAttribute('data-act', '3');
                    Feedback.playRarityBuildup('ultra_legendaire', 2);
                    Feedback.impactMedium();
                }, 2350);
                if (engine) {
                    buildupInterval = setInterval(() => {
                        if (!disposed && !isRevealed && !isClosing) engine.spawnBuildupPulse('ultra_legendaire');
                    }, 95);
                }
            } else if (tier === 'fondateur') {
                // Act 1 (0..1100ms) curtains & SVG crest draw, Act 2 (1100..2850ms) champagne columns & seal
                Feedback.playRarityBuildup('fondateur', 0);
                const paths = overlay.querySelectorAll('.rr-draw-path');
                requestAnimationFrame(() => {
                    paths.forEach((pathEl) => {
                        pathEl.style.transition = 'stroke-dashoffset 1.05s cubic-bezier(0.22, 1, 0.36, 1)';
                        pathEl.style.strokeDashoffset = '0';
                    });
                });
                scheduleTimeout(() => {
                    overlay.querySelector('.rr-buildup-fondateur')?.setAttribute('data-act', '2');
                    Feedback.playRarityBuildup('fondateur', 1);
                    Feedback.impactMedium();
                }, 1100);
                if (engine) {
                    buildupInterval = setInterval(() => {
                        if (!disposed && !isRevealed && !isClosing) engine.spawnBuildupPulse('fondateur');
                    }, 100);
                }
            }
        };

        if (isFastMode || cfg.buildupMs === 0) {
            if (engine) engine.setChoreography(tier, createdAt);
            triggerReveal();
        } else {
            scheduleBuildupChoreography();
            scheduleTimeout(triggerReveal, cfg.buildupMs);
        }
    });
}

export const playRarityReveal = showRarityReveal;
