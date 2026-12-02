import { Haptics, ImpactStyle, NotificationType } from './vendor/haptics-shim.js';
import * as Storage from './storage.js';

/*
    Feedback Engine
    - Handles Audio (Native Web Audio API)
    - Handles Haptics (Native/Shim)
*/

class FeedbackEngine {
    constructor() {
        this.ctx = null;
        this.enabledSound = Storage.getPreference('soundEnabled', true);
        this.enabledHaptics = Storage.getPreference('hapticsEnabled', true);

        // Lazy init AudioContext on first interaction to avoid startup warnings
        const initAudio = () => {
            if (!this.ctx) {
                const AudioContext = window.AudioContext || window.webkitAudioContext;
                this.ctx = new AudioContext();
            }
            if (this.ctx && this.ctx.state === 'suspended') {
                this.ctx.resume().then(() => console.log("AudioContext Resumed"));
            }
        };

        document.addEventListener('click', initAudio, { once: true });
        document.addEventListener('touchstart', initAudio, { once: true });
    }

    reloadSettings() {
        this.enabledSound = Storage.getPreference('soundEnabled', true);
        this.enabledHaptics = Storage.getPreference('hapticsEnabled', true);
    }

    // --- Native Web Audio Helpers ---

    _getOrCreateCtx() {
        if (!this.enabledSound) return null;
        if (!this.ctx) {
            const AudioContext = window.AudioContext || window.webkitAudioContext;
            this.ctx = new AudioContext();
        }
        return this.ctx;
    }

    _osc(type, freq, start, duration, vol = 0.1) {
        const ctx = this._getOrCreateCtx();
        if (!ctx) return;

        const osc = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.type = type;
        osc.frequency.value = freq;

        osc.connect(gain);
        gain.connect(ctx.destination);

        const t = ctx.currentTime + start;
        osc.start(t);

        // Envelope
        gain.gain.setValueAtTime(0, t);
        gain.gain.linearRampToValueAtTime(vol, t + 0.05);
        gain.gain.exponentialRampToValueAtTime(0.001, t + duration);

        osc.stop(t + duration + 0.1);
    }

    _kick(start) {
        const ctx = this._getOrCreateCtx();
        if (!ctx) return;

        const osc = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.frequency.setValueAtTime(150, ctx.currentTime + start);
        osc.frequency.exponentialRampToValueAtTime(0.001, ctx.currentTime + start + 0.5);

        gain.gain.setValueAtTime(0.5, ctx.currentTime + start);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + start + 0.5);

        osc.connect(gain);
        gain.connect(ctx.destination);

        osc.start(ctx.currentTime + start);
        osc.stop(ctx.currentTime + start + 0.5);
    }

    // --- Sound Effects ---

    async playUnlock() {
        if (!this.enabledSound) return;
        // Fanfare: Major Triad C5 E5 G5 -> High C6
        this._osc('triangle', 523.25, 0, 0.2); // C5
        this._osc('triangle', 659.25, 0.15, 0.2); // E5
        this._osc('triangle', 783.99, 0.3, 0.4); // G5
        this._osc('square', 1046.50, 0.4, 0.6, 0.05); // C6 (Sparkle)
    }

    async playSuccess() {
        if (!this.enabledSound) return;
        this._osc('sine', 523.25, 0, 0.1); // C5
        this._osc('sine', 659.25, 0.08, 0.1); // E5
    }

    async playError() {
        if (!this.enabledSound) return;
        this._osc('sawtooth', 110, 0, 0.3, 0.2); // Low buzz
        this._kick(0);
    }

    async playScan() {
        if (!this.enabledSound) return;
        this._osc('sine', 1200, 0, 0.05, 0.05); // High blip
    }

    _noiseBurst(start, duration, filterFreq = 2000, vol = 0.06) {
        const ctx = this._getOrCreateCtx();
        if (!ctx) return;

        const bufferSize = Math.max(1, Math.floor(ctx.sampleRate * duration));
        const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
        const data = buffer.getChannelData(0);
        for (let i = 0; i < bufferSize; i++) {
            data[i] = Math.random() * 2 - 1;
        }

        const source = ctx.createBufferSource();
        source.buffer = buffer;

        const filter = ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.value = filterFreq;
        filter.Q.value = 1.4;

        const gain = ctx.createGain();
        const t = ctx.currentTime + start;
        gain.gain.setValueAtTime(0.001, t);
        gain.gain.linearRampToValueAtTime(vol, t + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, t + duration);

        source.connect(filter);
        filter.connect(gain);
        gain.connect(ctx.destination);

        source.start(t);
        source.stop(t + duration + 0.02);
    }

    _sweep(type, startFreq, endFreq, start, duration, vol = 0.08) {
        const ctx = this._getOrCreateCtx();
        if (!ctx) return;

        const osc = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.type = type;
        const t = ctx.currentTime + start;
        osc.frequency.setValueAtTime(startFreq, t);
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t + duration);

        gain.gain.setValueAtTime(0.001, t);
        gain.gain.linearRampToValueAtTime(vol, t + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, t + duration);

        osc.connect(gain);
        gain.connect(ctx.destination);

        osc.start(t);
        osc.stop(t + duration + 0.05);
    }

    async playRarityBuildup(rarity, step = 0) {
        if (!this.enabledSound) return;
        const key = rarity === 'ultra_legendary' ? 'ultra_legendaire' : (rarity || 'commun');

        switch (key) {
            case 'commun':
                this._sweep('triangle', 320, 620, 0, 0.12, 0.06);
                this._noiseBurst(0.05, 0.14, 3400, 0.035);
                break;
            case 'rare':
                this._sweep('sine', 420, 980, 0, 0.45, 0.05);
                this._osc('sine', 1174.66, 0.15, 0.2, 0.035);
                break;
            case 'saisonniere':
                [587.33, 739.99, 880.00].forEach((freq, i) => {
                    this._osc('sine', freq, i * 0.16, 0.45, 0.045);
                });
                break;
            case 'super_rare':
                if (step === 0) {
                    this._sweep('sawtooth', 900, 260, 0, 0.14, 0.055);
                    this._noiseBurst(0, 0.09, 4500, 0.04);
                } else {
                    this._sweep('sawtooth', 1280, 340, 0, 0.18, 0.07);
                    this._noiseBurst(0, 0.12, 5200, 0.05);
                }
                break;
            case 'epique':
                this._sweep('triangle', 110, 260, 0, 0.9, 0.07);
                this._osc('sine', 392.00, 0.25, 0.7, 0.04);
                break;
            case 'mythique': {
                // Anvil strike (3 escalating hits)
                const base = 180 + step * 45;
                this._kick(0);
                this._osc('square', base * 2.1, 0, 0.24, 0.055);
                this._osc('triangle', base * 3.4, 0.01, 0.3, 0.045);
                this._noiseBurst(0, 0.08, 3200, 0.05);
                break;
            }
            case 'legendaire':
                if (step === 0) {
                    this._sweep('sine', 220, 440, 0, 0.85, 0.06);
                } else {
                    [440, 554.37, 659.25].forEach((freq, i) => {
                        this._osc('triangle', freq, i * 0.14, 0.65, 0.05);
                    });
                }
                break;
            case 'ultra_legendaire':
                if (step === 0) {
                    this._sweep('sine', 160, 680, 0, 0.9, 0.065);
                } else if (step === 1) {
                    this._sweep('triangle', 320, 1046.5, 0, 0.9, 0.06);
                } else {
                    // Dramatic compression drop before freeze
                    this._sweep('sine', 880, 110, 0, 0.22, 0.07);
                }
                break;
            case 'fondateur':
                if (step === 0) {
                    this._osc('triangle', 293.66, 0, 0.9, 0.06);
                    this._osc('sine', 587.33, 0.18, 0.85, 0.05);
                } else {
                    [440.00, 587.33, 739.99].forEach((freq, i) => {
                        this._osc('sine', freq, i * 0.16, 0.95, 0.055);
                    });
                }
                break;
        }
    }

    async playRarity(rarity) {
        if (!this.enabledSound) return;
        const key = rarity === 'ultra_legendary' ? 'ultra_legendaire' : (rarity || 'commun');

        switch (key) {
            case 'base':
                this._sweep('sine', 300, 560, 0, 0.14, 0.075);
                this._noiseBurst(0.02, 0.07, 2400, 0.03);
                break;
            case 'commun':
                this._osc('triangle', 440, 0, 0.22, 0.09);
                this._osc('sine', 554.37, 0.06, 0.24, 0.07);
                this._osc('sine', 659.25, 0.12, 0.28, 0.06);
                this._noiseBurst(0, 0.1, 3800, 0.03);
                break;
            case 'rare': // Sapphire crystal major 7th
                this._osc('triangle', 440, 0, 0.45, 0.09);
                this._osc('triangle', 554.37, 0.05, 0.45, 0.08);
                this._osc('triangle', 659.25, 0.1, 0.55, 0.08);
                this._osc('sine', 830.61, 0.16, 0.65, 0.06);
                break;
            case 'saisonniere': // Pastoral seasonal breeze arpeggio
                [587.33, 739.99, 880.00, 987.77, 1174.66].forEach((freq, i) => {
                    this._osc('sine', freq, i * 0.07, 0.85 - i * 0.08, 0.075);
                });
                this._osc('triangle', 1479.98, 0.34, 0.75, 0.04);
                break;
            case 'super_rare': // Cryo-electric snap + high shimmer
                this._kick(0);
                this._noiseBurst(0, 0.14, 4800, 0.055);
                this._osc('sine', 523.25, 0, 0.55, 0.09);
                this._osc('sine', 659.25, 0.08, 0.55, 0.085);
                this._osc('sine', 783.99, 0.16, 0.6, 0.085);
                this._osc('square', 1046.50, 0.2, 0.55, 0.035);
                this._osc('sine', 1567.98, 0.26, 0.65, 0.045);
                break;
            case 'epique': // Arcane rift burst + deep sub + resonant fifth
                this._kick(0);
                this._osc('sine', 130.81, 0, 1.1, 0.11);
                this._osc('triangle', 392.00, 0.04, 1.0, 0.085);
                this._osc('triangle', 466.16, 0.16, 1.0, 0.08);
                this._osc('triangle', 587.33, 0.28, 1.1, 0.08);
                this._osc('sine', 1174.66, 0.38, 0.9, 0.045);
                break;
            case 'mythique': // Forge eruption slam
                this._kick(0);
                this._noiseBurst(0, 0.26, 1800, 0.07);
                this._osc('sawtooth', 261.63, 0, 1.35, 0.075);
                this._osc('sawtooth', 392.00, 0.12, 1.35, 0.075);
                this._osc('sawtooth', 523.25, 0.24, 1.4, 0.08);
                this._osc('square', 1046.50, 0.36, 1.2, 0.045);
                break;
            case 'legendaire': // Warm golden triumphant arpeggio
                this._kick(0);
                [261.63, 392.00, 523.25].forEach((freq, i) => {
                    this._osc('triangle', freq, i * 0.06, 1.35, 0.09);
                });
                [523.25, 659.25, 783.99, 987.77, 1046.50, 1318.51].forEach((freq, i) => {
                    this._osc('triangle', freq, 0.08 + i * 0.09, 1.5 - i * 0.14, 0.1);
                });
                this._osc('sine', 1567.98, 0.62, 1.1, 0.08); // G6 warm crest
                break;
            case 'ultra_legendaire': // Celestial prismatic shimmer chord + rising harmonic cascade
                this._kick(0);
                this._osc('sine', 130.81, 0, 1.8, 0.14); // Deep celestial sub C3
                [523.25, 659.25, 783.99, 987.77, 1174.66, 1567.98, 2093.00].forEach((freq, i) => {
                    const start = i * 0.075;
                    const dur = 1.9 - i * 0.14;
                    this._osc('sine', freq, start, dur, 0.085);
                    this._osc('triangle', freq * 1.004, start + 0.02, dur * 0.9, 0.04); // Shimmer detune
                });
                // Crystalline upper sparkle tail
                [2349.32, 2637.02, 3135.96].forEach((freq, i) => {
                    this._osc('sine', freq, 0.55 + i * 0.09, 0.7, 0.035);
                });
                break;
            case 'fondateur': // Regal ceremonial golden bell/brass triad + sparkle
                this._kick(0);
                // Noble brass-like triad (D major / royal fifth)
                [293.66, 440.00, 587.33, 739.99].forEach((freq, i) => {
                    this._osc('sawtooth', freq, i * 0.05, 1.4, 0.045);
                    this._osc('triangle', freq, i * 0.05, 1.5, 0.085);
                });
                // Ceremonial golden bell partials
                [880.00, 1174.66, 1760.00].forEach((freq, i) => {
                    this._osc('sine', freq, 0.18 + i * 0.11, 1.45, 0.09);
                    this._osc('sine', freq * 2.0, 0.18 + i * 0.11, 0.7, 0.03);
                });
                // Platinum sparkle resolve
                this._osc('sine', 2349.32, 0.6, 0.9, 0.04);
                this._osc('sine', 2959.96, 0.72, 0.85, 0.035);
                break;
        }
    }

    // --- Haptics Logic ---

    async impactLight() {
        if (!this.enabledHaptics) return;
        try {
            await Haptics.impact({ style: ImpactStyle.Light });
        } catch (e) { }
    }

    async impactMedium() {
        if (!this.enabledHaptics) return;
        try {
            await Haptics.impact({ style: ImpactStyle.Medium });
        } catch (e) { }
    }

    async impactHeavy() {
        if (!this.enabledHaptics) return;
        try {
            await Haptics.impact({ style: ImpactStyle.Heavy });
        } catch (e) { }
    }

    async vibrateSuccess() {
        if (!this.enabledHaptics) return;
        try {
            await Haptics.notification({ type: NotificationType.Success });
        } catch (e) { }
    }

    async vibrateError() {
        if (!this.enabledHaptics) return;
        try {
            await Haptics.notification({ type: NotificationType.Error });
        } catch (e) { }
    }
}

export const Feedback = new FeedbackEngine();
