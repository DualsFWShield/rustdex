/**
 * js/rarity-reveal.js — Per-Rarity Unlock Reveal Engine (60 FPS GPU + Pooled Canvas)
 *
 * Single DPR-capped canvas with pre-allocated particle pool.
 * Supports all 8 non-base rarities with escalating buildup, climax FX,
 * audio/haptics, skip/dismiss UX, and low-end / reduced-motion fallbacks.
 */

import { i18n } from './i18n.js';
import { Feedback } from './feedback.js';
import * as Utils from './utils.js';
import { isAlreadyCutoutSrc } from './ui-cards.js';
import { loadVanillaTilt } from './vendor-loader.js';

const POOL_SIZE = 180;
const BUILDUP_SKIP_GUARD_MS = 250;
const REVEAL_CLOSE_GUARD_MS = 650;
const FAST_CLOSE_GUARD_MS = 350;

const RARITY_CONFIG = {
    commun: {
        color: '#2ecc71',
        glow: 'rgba(46, 204, 113, 0.50)',
        bannerBg: '#2ecc71',
        buildupMs: 550,
        autoCloseMs: 1600,
        particleCount: 14,
        haptic: 'light',
        palette: ['#2ecc71', '#82e0aa', '#ffffff']
    },
    rare: {
        color: '#3498db',
        glow: 'rgba(52, 152, 219, 0.55)',
        bannerBg: 'linear-gradient(135deg, #3498db, #5dade2)',
        buildupMs: 850,
        autoCloseMs: 3000,
        particleCount: 28,
        haptic: 'light',
        palette: ['#3498db', '#7dd3fc', '#e0f2fe', '#ffffff']
    },
    super_rare: {
        color: '#00bcd4',
        glow: 'rgba(0, 188, 212, 0.60)',
        bannerBg: 'linear-gradient(135deg, #00bcd4, #4dd0e1)',
        buildupMs: 1100,
        autoCloseMs: 3600,
        particleCount: 40,
        haptic: 'medium',
        palette: ['#00bcd4', '#7ef9ff', '#b2ebf2', '#ffffff']
    },
    epique: {
        color: '#9b59b6',
        glow: 'rgba(155, 89, 182, 0.65)',
        bannerBg: 'linear-gradient(135deg, #9b59b6, #8e44ad)',
        buildupMs: 1400,
        autoCloseMs: 4400,
        particleCount: 60,
        haptic: 'medium',
        palette: ['#9b59b6', '#d291ff', '#f3e5f5', '#ffffff']
    },
    mythique: {
        color: '#e74c3c',
        glow: 'rgba(231, 76, 60, 0.68)',
        bannerBg: 'linear-gradient(135deg, #e74c3c, #ff6b35)',
        buildupMs: 1650,
        autoCloseMs: 5200,
        particleCount: 80,
        haptic: 'heavy',
        palette: ['#e74c3c', '#ff7043', '#ffab40', '#ffd180', '#ffffff']
    },
    legendaire: {
        color: '#f39c12',
        glow: 'rgba(243, 156, 18, 0.72)',
        bannerBg: 'linear-gradient(135deg, #f39c12, #ffd54f)',
        buildupMs: 2000,
        autoCloseMs: 6200,
        particleCount: 110,
        haptic: 'heavy',
        palette: ['#f39c12', '#ffd700', '#ffe082', '#fff8e1', '#ffffff']
    },
    ultra_legendaire: {
        color: '#ff00cc',
        glow: 'rgba(217, 75, 255, 0.72)',
        bannerBg: 'linear-gradient(135deg, #ff00cc, #3333ff, #00ccff)',
        buildupMs: 2400,
        autoCloseMs: 7200,
        particleCount: 135,
        haptic: 'heavy',
        palette: ['#ff00cc', '#3333ff', '#00ccff', '#ff77e9', '#ffffff']
    },
    fondateur: {
        color: '#FFD700',
        glow: 'rgba(255, 215, 0, 0.72)',
        bannerBg: 'linear-gradient(135deg, #FFD700, #FFF8DC, #DAA520)',
        buildupMs: 2400,
        autoCloseMs: 7200,
        particleCount: 125,
        haptic: 'heavy',
        palette: ['#FFD700', '#FFF8DC', '#DAA520', '#E5E4E2', '#ffffff']
    }
};

function normalizeRarity(rawRarity) {
    if (!rawRarity) return 'commun';
    if (rawRarity === 'ultra_legendary') return 'ultra_legendaire';
    return RARITY_CONFIG[rawRarity] ? rawRarity : 'commun';
}

function isLowEndDevice() {
    return document.body && document.body.classList.contains('perf-low-end');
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

/**
 * Single-Canvas Pooled Particle Engine.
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
        // Recycle the particle closest to expiration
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
        const cfg = RARITY_CONFIG[tier];
        const cx = this.width * 0.5;
        const cy = this.height * 0.5;
        const palette = cfg.palette;

        if (tier === 'epique' || tier === 'ultra_legendaire') {
            const count = this.isMobile ? 2 : 3;
            for (let i = 0; i < count; i++) {
                const angle = Math.random() * Math.PI * 2;
                const dist = 120 + Math.random() * 140;
                const x = cx + Math.cos(angle) * dist;
                const y = cy + Math.sin(angle) * dist;
                const speed = tier === 'ultra_legendaire' ? 230 : 170;
                this.spawn({
                    kind: 'inward',
                    x,
                    y,
                    cx,
                    cy,
                    vx: -Math.cos(angle) * speed - Math.sin(angle) * 65,
                    vy: -Math.sin(angle) * speed + Math.cos(angle) * 65,
                    drag: 0.99,
                    size: 2.2 + Math.random() * 2.5,
                    maxLife: 0.55 + Math.random() * 0.25,
                    color: palette[Math.floor(Math.random() * palette.length)]
                });
            }
        } else if (tier === 'mythique') {
            const count = this.isMobile ? 2 : 4;
            for (let i = 0; i < count; i++) {
                this.spawn({
                    kind: 'ember',
                    x: cx + (Math.random() - 0.5) * 140,
                    y: cy + 50 + Math.random() * 40,
                    vx: (Math.random() - 0.5) * 55,
                    vy: -110 - Math.random() * 120,
                    ay: -60,
                    drag: 0.99,
                    size: 2.4 + Math.random() * 3,
                    maxLife: 0.7 + Math.random() * 0.4,
                    wobble: 2.5,
                    color: palette[Math.floor(Math.random() * palette.length)]
                });
            }
        } else if (tier === 'legendaire' || tier === 'fondateur') {
            const count = this.isMobile ? 2 : 3;
            for (let i = 0; i < count; i++) {
                const angle = Math.random() * Math.PI * 2;
                const r = 75 + Math.random() * 65;
                this.spawn({
                    kind: 'diamond',
                    x: cx + Math.cos(angle) * r,
                    y: cy + Math.sin(angle) * r,
                    vx: -Math.cos(angle) * 45,
                    vy: -Math.sin(angle) * 45 - 25,
                    drag: 0.97,
                    size: 3 + Math.random() * 3,
                    vrot: (Math.random() - 0.5) * 4,
                    maxLife: 0.65 + Math.random() * 0.35,
                    color: palette[Math.floor(Math.random() * palette.length)]
                });
            }
        }
    }

    spawnClimaxBurst(tier) {
        if (this.disposed) return;
        const cfg = RARITY_CONFIG[tier] || RARITY_CONFIG.commun;
        const count = Math.max(8, Math.round(cfg.particleCount * (this.isMobile ? 0.6 : 1)));
        const cx = this.width * 0.5;
        const cy = this.height * 0.5;
        const palette = cfg.palette;
        const pick = () => palette[Math.floor(Math.random() * palette.length)];

        for (let i = 0; i < count; i++) {
            const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.35;

            if (tier === 'commun') {
                this.spawn({
                    kind: 'bubble',
                    x: cx + (Math.random() - 0.5) * 130,
                    y: cy + 35 + (Math.random() - 0.5) * 60,
                    vx: (Math.random() - 0.5) * 60,
                    vy: -90 - Math.random() * 140,
                    ay: -30,
                    drag: 0.988,
                    size: 4 + Math.random() * 6,
                    wobble: 2.2,
                    maxLife: 0.9 + Math.random() * 0.6,
                    color: pick()
                });
            } else if (tier === 'rare') {
                const speed = 170 + Math.random() * 260;
                this.spawn({
                    kind: 'diamond',
                    x: cx,
                    y: cy,
                    vx: Math.cos(angle) * speed,
                    vy: Math.sin(angle) * speed,
                    ay: 60,
                    drag: 0.955,
                    size: 4 + Math.random() * 5,
                    vrot: (Math.random() - 0.5) * 6,
                    maxLife: 0.85 + Math.random() * 0.6,
                    color: pick()
                });
            } else if (tier === 'super_rare') {
                const speed = 340 + Math.random() * 440;
                this.spawn({
                    kind: 'streak',
                    x: cx,
                    y: cy,
                    vx: Math.cos(angle) * speed,
                    vy: Math.sin(angle) * speed,
                    drag: 0.94,
                    size: 2 + Math.random() * 2.2,
                    maxLife: 0.55 + Math.random() * 0.45,
                    color: pick()
                });
            } else if (tier === 'epique') {
                const speed = 150 + Math.random() * 260;
                this.spawn({
                    kind: 'mote',
                    x: cx,
                    y: cy,
                    vx: Math.cos(angle) * speed,
                    vy: Math.sin(angle) * speed,
                    drag: 0.965,
                    size: 3.5 + Math.random() * 4.5,
                    wobble: 3.5,
                    vrot: (Math.random() - 0.5) * 5,
                    maxLife: 1.1 + Math.random() * 0.7,
                    color: pick()
                });
            } else if (tier === 'mythique') {
                const isEmber = i % 3 !== 0;
                const speed = isEmber ? (120 + Math.random() * 240) : (260 + Math.random() * 320);
                this.spawn({
                    kind: isEmber ? 'ember' : 'streak',
                    x: cx + (Math.random() - 0.5) * 60,
                    y: cy + (Math.random() - 0.5) * 40,
                    vx: Math.cos(angle) * speed * (isEmber ? 0.85 : 1.1),
                    vy: isEmber ? (-140 - Math.random() * 220) : (Math.sin(angle) * speed),
                    ay: isEmber ? -85 : 90,
                    drag: 0.97,
                    size: isEmber ? (2.8 + Math.random() * 4) : 2.4,
                    wobble: isEmber ? 3.0 : 0,
                    maxLife: 1.1 + Math.random() * 0.9,
                    color: pick()
                });
            } else if (tier === 'legendaire') {
                const isRibbon = i % 3 === 0;
                const speed = isRibbon ? (160 + Math.random() * 260) : (120 + Math.random() * 300);
                this.spawn({
                    kind: isRibbon ? 'ribbon' : 'dust',
                    x: cx,
                    y: cy - 10,
                    vx: Math.cos(angle) * speed,
                    vy: Math.sin(angle) * speed - (isRibbon ? 90 : 30),
                    ay: isRibbon ? 185 : 55,
                    drag: isRibbon ? 0.975 : 0.96,
                    size: isRibbon ? (6 + Math.random() * 5) : (2.2 + Math.random() * 3),
                    rot: Math.random() * Math.PI * 2,
                    vrot: (Math.random() - 0.5) * 8,
                    wobble: isRibbon ? 2.5 : 1.2,
                    maxLife: 1.4 + Math.random() * 1.1,
                    color: pick()
                });
            } else if (tier === 'ultra_legendaire') {
                const mod = i % 5;
                const kind = mod === 0 ? 'comet' : (mod <= 2 ? 'shard' : 'diamond');
                const speed = kind === 'comet' ? (280 + Math.random() * 340) : (190 + Math.random() * 360);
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
                    maxLife: 1.35 + Math.random() * 1.0,
                    color: pick()
                });
            } else if (tier === 'fondateur') {
                const isLeaf = i % 2 === 0;
                const speed = isLeaf ? (120 + Math.random() * 230) : (170 + Math.random() * 290);
                this.spawn({
                    kind: isLeaf ? 'leaf' : 'diamond',
                    x: cx + (Math.random() - 0.5) * 80,
                    y: cy - 20,
                    vx: Math.cos(angle) * speed,
                    vy: Math.sin(angle) * speed - (isLeaf ? 110 : 40),
                    ay: isLeaf ? 150 : 45,
                    drag: 0.975,
                    size: isLeaf ? (5.5 + Math.random() * 5) : (3.5 + Math.random() * 4.5),
                    rot: Math.random() * Math.PI * 2,
                    vrot: (Math.random() - 0.5) * 6,
                    wobble: isLeaf ? 2.8 : 0,
                    maxLife: 1.5 + Math.random() * 1.1,
                    color: pick()
                });
            }
        }
    }

    tick(now) {
        if (this.disposed) return;
        const dt = Math.min((now - this.lastTime) / 1000, 0.05);
        this.lastTime = now;

        const ctx = this.ctx;
        ctx.clearRect(0, 0, this.width, this.height);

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

            // Physics update
            if (p.kind === 'inward') {
                const dx = p.cx - p.x;
                const dy = p.cy - p.y;
                const distSq = dx * dx + dy * dy;
                if (distSq < 196) {
                    p.active = false;
                    continue;
                }
                p.vx += dx * 2.4 * dt;
                p.vy += dy * 2.4 * dt;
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

            // Alpha fade curve
            let alpha = p.alpha;
            if (progress < 0.12) {
                alpha *= progress / 0.12;
            } else {
                alpha *= 1 - Math.pow((progress - 0.12) / 0.88, 1.4);
            }
            if (p.kind === 'diamond' || p.kind === 'dust') {
                alpha *= 0.6 + 0.4 * Math.abs(Math.sin(p.life * 10 + p.phase));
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
                // 'dot', 'dust', 'inward'
                ctx.beginPath();
                ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
                ctx.fill();
            }
        }

        ctx.globalAlpha = 1;

        if (activeCount > 0 || this.keepAlive) {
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
        case 'commun':
            return `
                <div class="rr-buildup rr-emblem-commun" aria-hidden="true">
                    <div class="rr-ripple"></div>
                    <div class="rr-ripple r2"></div>
                    <div class="rr-emblem-icon">🍺</div>
                </div>`;
        case 'rare':
            return `
                <div class="rr-buildup rr-emblem-rare" aria-hidden="true">
                    <div class="rr-ring-pulse"></div>
                    <div class="rr-sapphire-crest">
                        <span class="rr-crest-inner">💎</span>
                    </div>
                </div>`;
        case 'super_rare':
            return `
                <div class="rr-buildup rr-emblem-super_rare" aria-hidden="true">
                    <div class="rr-arc-orbit a1"></div>
                    <div class="rr-arc-orbit a2"></div>
                    <div class="rr-emblem-icon">⚡</div>
                </div>`;
        case 'epique':
            return `
                <div class="rr-buildup rr-emblem-epique" aria-hidden="true">
                    <div class="rr-sigil-wrap">
                        <svg class="rr-sigil-svg" viewBox="0 0 120 120" fill="none">
                            <circle cx="60" cy="60" r="54" stroke="currentColor" stroke-width="1.5" stroke-dasharray="8 6"/>
                            <polygon points="60,10 103,85 17,85" stroke="currentColor" stroke-width="1.5" opacity="0.8"/>
                            <polygon points="60,110 17,35 103,35" stroke="currentColor" stroke-width="1.5" opacity="0.8"/>
                        </svg>
                        <div class="rr-emblem-icon">🔮</div>
                    </div>
                </div>`;
        case 'mythique':
            return `
                <div class="rr-buildup rr-emblem-mythique" aria-hidden="true">
                    <div class="rr-forge-ring"></div>
                    <div class="rr-emblem-icon">🔥</div>
                </div>`;
        case 'legendaire':
            return `
                <div class="rr-buildup rr-emblem-legendaire" aria-hidden="true">
                    <div class="rr-astrolabe-outer"></div>
                    <div class="rr-astrolabe-inner"></div>
                    <div class="rr-emblem-icon">☀️</div>
                </div>`;
        case 'ultra_legendaire':
            return `
                <div class="rr-buildup rr-emblem-ultra_legendaire" aria-hidden="true">
                    <div class="rr-vortex-ring r1"></div>
                    <div class="rr-vortex-ring r2"></div>
                    <div class="rr-vortex-ring r3"></div>
                    <div class="rr-emblem-icon">🌌</div>
                </div>`;
        case 'fondateur':
            return `
                <div class="rr-buildup rr-emblem-fondateur" aria-hidden="true">
                    <div class="rr-seal-halo"></div>
                    <div class="rr-seal-laurel">
                        <svg class="rr-seal-svg" viewBox="0 0 120 120" fill="none">
                            <circle cx="60" cy="60" r="52" stroke="#FFD700" stroke-width="2" stroke-dasharray="4 4"/>
                            <circle cx="60" cy="60" r="44" stroke="#FFF8DC" stroke-width="1.5" opacity="0.85"/>
                            <path d="M26 76 C18 58 22 38 38 26 M94 76 C102 58 98 38 82 26" stroke="#FFD700" stroke-width="3" stroke-linecap="round"/>
                        </svg>
                        <div class="rr-emblem-icon">👑</div>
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
        extra += '<div class="rr-rays rr-rays-imperial"></div>';
    }
    return `<div class="rr-fx-layer" aria-hidden="true"><div class="rr-shockwave"></div>${extra}</div>`;
}

/**
 * Play the per-rarity unlock reveal sequence for a newly unlocked beer.
 */
export function playRarityReveal(beer, { displayImage, fallbackImage, isKeg, onComplete } = {}) {
    if (!beer || !beer.rarity || beer.rarity === 'base') {
        onComplete?.();
        return;
    }

    // Remove any lingering overlay to guarantee single active reveal
    document.querySelectorAll('.rr-overlay').forEach(el => el.remove());

    const tier = normalizeRarity(beer.rarity);
    const cfg = RARITY_CONFIG[tier];
    const isLowEnd = isLowEndDevice();
    const isReducedMotion = isReducedMotionPreferred();
    const isFastMode = isLowEnd || isReducedMotion;

    const beerIsKeg = typeof isKeg === 'function' ? isKeg(beer.volume) : Boolean(isKeg);
    const resolvedFallback = fallbackImage || (beerIsKeg ? 'images/beer/FUT.jpg' : 'images/beer/default.png');
    const resolvedImage = displayImage || resolvedFallback;
    const rarityLabel = i18n.t(`rarity_${beer.rarity}`) !== `rarity_${beer.rarity}`
        ? i18n.t(`rarity_${beer.rarity}`).toUpperCase()
        : i18n.t(`rarity_${tier}`).toUpperCase();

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

    const overlay = document.createElement('div');
    overlay.className = `reveal-overlay rr-overlay tier-${tier}`;
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', `${i18n.t('reveal_new_beer')} ${beer.title || ''}`);
    overlay.style.setProperty('--rr-color', cfg.color);
    overlay.style.setProperty('--rr-glow', cfg.glow);
    overlay.style.setProperty('--rr-banner-bg', cfg.bannerBg);

    overlay.innerHTML = `
        <div class="rr-backdrop-glow" aria-hidden="true"></div>
        ${isFastMode ? '' : '<canvas class="rr-canvas" aria-hidden="true"></canvas>'}
        ${buildFxLayerHtml(tier)}
        <div class="rr-stage">
            ${isFastMode ? '' : buildBuildupHtml(tier)}
            <div class="rr-revealed">
                <h2 class="rr-title">${Utils.escapeHtml(i18n.t('reveal_new_beer'))}</h2>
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
            <div class="rr-prompt">${Utils.escapeHtml(i18n.t(isFastMode ? 'reveal_tap_continue' : 'reveal_tap_skip'))}</div>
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
            disposed = true;
            overlay.remove();
            onComplete?.();
            return;
        }

        overlay.classList.add('is-closing');
        setTimeout(() => {
            disposed = true;
            overlay.remove();
            onComplete?.();
        }, 280);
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
        Feedback.playRarity(beer.rarity);
        triggerTieredHaptics(tier);

        if (engine) {
            engine.keepAlive = false;
            engine.spawnClimaxBurst(tier);
        }

        // GPU-only container tremor for mythique (never on body)
        if (!isFastMode && tier === 'mythique' && stage) {
            stage.classList.add('is-tremoring');
            scheduleTimeout(() => stage.classList.remove('is-tremoring'), 500);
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

        // Auto-close fallback (shorter for common, longer for high tiers, instant in fast mode)
        const autoMs = isFastMode ? 2600 : cfg.autoCloseMs;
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

    if (isFastMode) {
        triggerReveal();
    } else {
        if (engine && ['epique', 'mythique', 'legendaire', 'ultra_legendaire', 'fondateur'].includes(tier)) {
            engine.keepAlive = true;
            engine.spawnBuildupPulse(tier);
            buildupInterval = setInterval(() => {
                if (disposed || isRevealed || isClosing) return;
                engine.spawnBuildupPulse(tier);
            }, 95);
        }
        scheduleTimeout(triggerReveal, cfg.buildupMs);
    }
}
