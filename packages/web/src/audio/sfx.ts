/**
 * Retro sound effects synthesized with the Web Audio API (no audio files).
 */
import { useSettings } from '../store/settings';

let ctx: AudioContext | null = null;
function audio(): AudioContext {
    // Created lazily: browsers only allow it after a user gesture.
    ctx ??= new AudioContext();
    if (ctx.state === 'suspended') void ctx.resume();
    return ctx;
}

function tone(freq: number, duration: number, type: OscillatorType = 'square', volume = 0.15, at = 0) {
    const c = audio();
    const start = c.currentTime + at;
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, start);
    gain.gain.setValueAtTime(volume, start);
    gain.gain.exponentialRampToValueAtTime(0.001, start + duration);
    osc.connect(gain).connect(c.destination);
    osc.start(start);
    osc.stop(start + duration);
}

function noise(duration: number, volume = 0.1, at = 0) {
    const c = audio();
    const start = c.currentTime + at;
    const buffer = c.createBuffer(1, Math.ceil(c.sampleRate * duration), c.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    const src = c.createBufferSource();
    src.buffer = buffer;
    const gain = c.createGain();
    gain.gain.setValueAtTime(volume, start);
    gain.gain.exponentialRampToValueAtTime(0.001, start + duration);
    src.connect(gain).connect(c.destination);
    src.start(start);
}

function sweep(from: number, to: number, duration: number, volume: number) {
    const c = audio();
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(from, c.currentTime);
    osc.frequency.exponentialRampToValueAtTime(to, c.currentTime + duration);
    gain.gain.setValueAtTime(volume, c.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, c.currentTime + duration + 0.05);
    osc.connect(gain).connect(c.destination);
    osc.start();
    osc.stop(c.currentTime + duration + 0.05);
}

const sounds = {
    diceRoll() {
        noise(0.8, 0.12);
        for (let i = 0; i < 6; i++) tone(800 + Math.random() * 1200, 0.03, 'square', 0.05, (i * 80 + Math.random() * 40) / 1000);
    },
    diceHit() {
        tone(1200, 0.06, 'square', 0.2);
        noise(0.05, 0.15);
    },
    combatStart() {
        tone(80, 0.6, 'sawtooth', 0.2);
        tone(60, 0.8, 'sine', 0.15);
        tone(120, 0.4, 'sawtooth', 0.12, 0.2);
        tone(200, 0.3, 'square', 0.08, 0.4);
    },
    hit() {
        tone(300, 0.1, 'sawtooth', 0.2);
        tone(150, 0.15, 'square', 0.15);
        noise(0.08, 0.15);
    },
    miss() {
        sweep(400, 100, 0.2, 0.08);
        noise(0.15, 0.06);
    },
    crit() {
        tone(200, 0.15, 'sawtooth', 0.25);
        noise(0.1, 0.2);
        tone(800, 0.1, 'square', 0.12, 0.1);
        tone(1200, 0.1, 'square', 0.1, 0.18);
        tone(1600, 0.15, 'sine', 0.08, 0.26);
    },
    heal() {
        [523, 659, 784].forEach((f, i) => tone(f, 0.3, 'sine', 0.1, i * 0.09));
    },
    victory() {
        [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.25, 'square', 0.12, i * 0.12));
        tone(1047, 0.5, 'sine', 0.1, 0.48);
    },
    defeat() {
        [400, 350, 300, 200].forEach((f, i) => tone(f, 0.3, 'sine', 0.12, i * 0.2));
    },
    slain() {
        tone(100, 0.3, 'sine', 0.2);
        noise(0.15, 0.12);
        tone(60, 0.4, 'sine', 0.1, 0.15);
    },
    turn() {
        tone(660, 0.12, 'sine', 0.1);
        tone(880, 0.18, 'sine', 0.08, 0.1);
    },
};

export type SoundName = keyof typeof sounds;

export function playSfx(name: SoundName): void {
    if (!useSettings.getState().sfx) return;
    try { sounds[name](); } catch { /* no audio available */ }
}
