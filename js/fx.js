/* js/fx.js - Premium Visual Effects using Canvas Confetti & Animate.css */

import { i18n } from './i18n.js';
import { loadConfetti, loadVanillaTilt } from './vendor-loader.js';

function _isLowEndPerf() {
    return typeof document !== 'undefined' && document.body && document.body.classList.contains('perf-low-end');
}

function _isReducedMotion() {
    if (typeof document !== 'undefined' && document.body && document.body.classList.contains('reduced-motion')) {
        return true;
    }
    return typeof window !== 'undefined'
        && typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

const ACHIEVEMENT_RARITY_META = {
    base: { color: '#94a3b8', high: false, confetti: false, duration: 3500 },
    commun: { color: '#2ecc71', high: false, confetti: false, duration: 4000 },
    rare: { color: '#3498db', high: false, confetti: false, duration: 4200 },
    saisonniere: { color: '#f472b6', high: false, confetti: false, duration: 4400 },
    super_rare: { color: '#00bcd4', high: false, confetti: false, duration: 4600 },
    epique: { color: '#9b59b6', high: false, confetti: false, duration: 4800 },
    mythique: { color: '#e74c3c', high: true, confetti: false, duration: 6000 },
    legendaire: { color: '#f39c12', high: true, confetti: true, duration: 6200 },
    ultra_legendaire: { color: '#ff00cc', high: true, confetti: true, duration: 6600 },
    fondateur: { color: '#FFD700', high: true, confetti: true, duration: 7000 }
};

function _normalizeAchievementRarity(rawRarity) {
    if (!rawRarity) return 'commun';
    const key = String(rawRarity).trim().toLowerCase();
    if (key === 'ultra_legendary') return 'ultra_legendaire';
    return ACHIEVEMENT_RARITY_META[key] ? key : 'commun';
}

export class FX {
    static burst(x, y, color = '#FFC000') {
        if (_isLowEndPerf()) return;
        const xNorm = x / window.innerWidth;
        const yNorm = y / window.innerHeight;

        const isMobile = window.innerWidth < 768;
        const pCount = isMobile ? 20 : 50;

        loadConfetti().then(() => {
            if (window.confetti) {
                confetti({
                    particleCount: pCount,
                    spread: 70,
                    origin: { x: xNorm, y: yNorm },
                    colors: [color, '#ffffff'],
                    disableForReducedMotion: true,
                    zIndex: 10000
                });
            }
        }).catch(() => {});
    }

    static confetti() {
        if (_isLowEndPerf()) return;
        loadConfetti().then(() => {
            if (!window.confetti) return;
            const isMobile = window.innerWidth < 768;
            var duration = isMobile ? 1000 : 3000;
            var end = Date.now() + duration;
            var pCount = isMobile ? 2 : 5;

            (function frame() {
                confetti({
                    particleCount: pCount,
                    angle: 60,
                    spread: 55,
                    origin: { x: 0 },
                    colors: ['#FFC000', '#FF0000', '#0000FF']
                });
                confetti({
                    particleCount: pCount,
                    angle: 120,
                    spread: 55,
                    origin: { x: 1 },
                    colors: ['#FFC000', '#FF0000', '#0000FF']
                });

                if (Date.now() < end) {
                    requestAnimationFrame(frame);
                }
            }());
        }).catch(() => {});
    }

    static achievementUnlock(title, icon = '🏆', rarity = 'commun') {
        const tier = _normalizeAchievementRarity(rarity);
        const meta = ACHIEVEMENT_RARITY_META[tier];
        const isHighTier = meta.high;
        const lowPerfOrReduced = _isLowEndPerf() || _isReducedMotion();

        const wrapper = document.createElement('div');
        wrapper.className = 'achievement-wrapper';
        wrapper.style.cssText = 'position:fixed; top:20px; left:0; right:0; display:flex; justify-content:center; z-index:2147483647; pointer-events:none;';

        const toastClass = `achievement-toast toast-enter-anim ach-rarity-${tier}`;

        // If high tier, trigger screen shake (skipped on low-end / reduced-motion)
        if (isHighTier && !lowPerfOrReduced) {
            document.body.classList.add('premium-shake');
            setTimeout(() => document.body.classList.remove('premium-shake'), 600);
        }

        const div = document.createElement('div');
        div.className = toastClass;
        div.innerHTML = `
            <div class="ach-item" style="width:40px; height:40px; border:1px solid var(--rarity-${tier}, ${meta.color}); margin-right:0; cursor:default; background:#000 !important; box-shadow:none !important; display:flex; align-items:center; justify-content:center; border-radius:8px;">
                <div class="ach-icon" style="font-size:1.5rem; line-height:1;">${icon}</div>
            </div>
            <div class="ach-content" style="z-index: 10; position:relative;">
                <div class="ach-label" style="color: var(--rarity-${tier}, ${meta.color}); font-weight:bold; text-shadow: 0 0 5px rgba(255,255,255,0.3);">${i18n.t('fx_achievement_unlocked')}</div>
                <div class="ach-title">${title}</div>
            </div>
        `;
        wrapper.appendChild(div);
        document.body.appendChild(wrapper);

        // Add 3D Tilt & Gyroscope support for premium foils (desktop non-touch, non-low-end)
        const isTouchPrimary = window.matchMedia("(hover: none) and (pointer: coarse)").matches;
        if (!isTouchPrimary && !lowPerfOrReduced) {
            loadVanillaTilt().then(() => {
                if (typeof VanillaTilt !== 'undefined' && div.isConnected) {
                    VanillaTilt.init(div, {
                        max: 15,
                        speed: 400,
                        glare: true,
                        "max-glare": 0.2,
                        gyroscope: true,
                        gyroscopeMinAngleX: -45,
                        gyroscopeMaxAngleX: 45,
                        gyroscopeMinAngleY: -45,
                        gyroscopeMaxAngleY: 45
                    });
                }
            }).catch(() => {});
        }

        // Sound & haptics harmonized across all 10 rarities
        import('./feedback.js').then(m => {
            m.Feedback.playUnlock();
            if (isHighTier) {
                setTimeout(() => m.Feedback.impactHeavy(), 100);
            } else if (tier === 'base' || tier === 'commun') {
                m.Feedback.impactLight();
            } else {
                m.Feedback.impactMedium();
            }
        });

        // Particles based on all 10 rarities
        if (!lowPerfOrReduced) {
            setTimeout(() => {
                const cx = window.innerWidth / 2;
                if (tier === 'mythique') {
                    FX.burst(cx, 80, '#e74c3c');
                    FX.burst(cx - 100, 100, '#ff9f43');
                    FX.burst(cx + 100, 100, '#ff9f43');
                } else if (tier === 'legendaire') {
                    FX.confetti();
                    FX.burst(cx, 80, '#f39c12');
                } else if (tier === 'ultra_legendaire') {
                    FX.confetti();
                    FX.burst(cx - 80, 80, '#ff00cc');
                    FX.burst(cx + 80, 80, '#00ccff');
                } else if (tier === 'fondateur') {
                    FX.confetti();
                    FX.burst(cx - 90, 80, '#FFD700');
                    FX.burst(cx + 90, 80, '#FFF8DC');
                } else if (tier === 'saisonniere') {
                    FX.burst(cx, 80, '#f472b6');
                    FX.burst(cx + 60, 95, '#fbbf24');
                } else {
                    FX.burst(cx, 80, meta.color);
                }
            }, 100);
        }

        const duration = meta.duration;
        setTimeout(() => {
            div.classList.replace('toast-enter-anim', 'toast-exit-anim');
            setTimeout(() => {
                if (div.vanillaTilt) {
                    try { div.vanillaTilt.destroy(); } catch {}
                }
                wrapper.remove();
            }, 1000);
        }, duration);
    }
    static particleExplosion(canvas, color, count = 100) {
        if (!canvas || _isLowEndPerf()) return;
        const isMobile = window.innerWidth < 768;
        const finalCount = isMobile ? Math.min(count, 30) : count;
        
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        const resize = () => {
            canvas.width = window.innerWidth;
            canvas.height = window.innerHeight;
        };
        resize();

        const particles = [];
        class Particle {
            constructor() {
                this.x = canvas.width / 2;
                this.y = canvas.height / 2;
                this.size = Math.random() * 8 + 2;
                this.speedX = (Math.random() - 0.5) * 20;
                this.speedY = (Math.random() - 0.5) * 20;
                this.color = color;
                this.alpha = 1;
            }
            update() {
                this.x += this.speedX;
                this.y += this.speedY;
                this.alpha -= 0.015;
                this.size *= 0.98;
            }
            draw() {
                ctx.globalAlpha = this.alpha;
                ctx.fillStyle = this.color;
                ctx.beginPath();
                ctx.arc(this.x, this.y, this.size, 0, Math.PI * 2);
                ctx.fill();
            }
        }

        for (let i = 0; i < finalCount; i++) {
            particles.push(new Particle());
        }

        function animateParticles() {
            if (!canvas.isConnected) return;
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            for (let i = particles.length - 1; i >= 0; i--) {
                particles[i].update();
                particles[i].draw();
                if (particles[i].alpha <= 0) particles.splice(i, 1);
            }
            if (particles.length > 0) requestAnimationFrame(animateParticles);
        }
        animateParticles();
    }
}
