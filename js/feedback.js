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

    async playRarity(rarity) {
        if (!this.enabledSound) return;

        switch (rarity) {
            case 'commun':
                this._osc('triangle', 440, 0, 0.2);
                break;
            case 'rare': // Major chord
                this._osc('triangle', 440, 0, 0.4);
                this._osc('triangle', 554.37, 0.05, 0.4); // C#
                this._osc('triangle', 659.25, 0.1, 0.6); // E
                break;
            case 'super_rare': // Higher + Sparkle
                this._osc('sine', 523.25, 0, 0.5);
                this._osc('sine', 659.25, 0.1, 0.5);
                this._osc('sine', 783.99, 0.2, 0.5);
                this._osc('square', 1046.50, 0.2, 0.5, 0.03);
                break;
            case 'epique': // Mystery/Suspense (Diminished?)
                this._osc('triangle', 392, 0, 1.0); // G4
                this._osc('triangle', 466.16, 0.2, 1.0); // Bb4
                this._osc('triangle', 554.37, 0.4, 1.0); // Db5
                this._kick(0);
                break;
            case 'mythique': // Epic Sweep
                this._osc('sawtooth', 261.63, 0, 1.5, 0.2); // C4
                this._osc('sawtooth', 392.00, 0.2, 1.5, 0.2); // G4
                this._osc('sawtooth', 523.25, 0.4, 1.5, 0.2); // C5
                this._osc('square', 1046.50, 0.6, 1.5, 0.1); // C6
                this._kick(0.6);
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
            case 'ultra_legendary':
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
