import * as THREE from 'three';
import { diceBackgrounds } from './themes';
import type { DiceBackground } from '@agentic-dungeons/engine/dice-appearance';

const canvases = new Map<DiceBackground, HTMLCanvasElement>();

/** Small procedural surfaces: no downloads, with repeatable artwork on every device. */
export function trayTexture(background: DiceBackground): THREE.CanvasTexture {
    let canvas = canvases.get(background);
    if (!canvas) {
        canvas = document.createElement('canvas'); canvas.width = canvas.height = 256;
        const ctx = canvas.getContext('2d')!;
        const pattern = diceBackgrounds[background].pattern;
        ctx.fillStyle = '#cccccc'; ctx.fillRect(0, 0, 256, 256);
        let seed = 57;
        const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
        for (let i = 0; i < 4000; i++) {
            ctx.fillStyle = i % 2 ? '#ffffff18' : '#00000018';
            ctx.fillRect(random() * 256, random() * 256, 1, pattern === 'felt' ? 2 : 1);
        }
        ctx.strokeStyle = '#ffffff45'; ctx.lineWidth = 1.5;
        const line = (x: number, y: number, x2: number, y2: number) => { ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x2, y2); ctx.stroke(); };
        if (pattern === 'waves' || pattern === 'wood' || pattern === 'marble') {
            ctx.strokeStyle = pattern === 'waves' ? '#ffffff48' : '#00000038';
            for (let y = -32; y < 300; y += pattern === 'wood' ? 7 : 24) {
                ctx.beginPath();
                for (let x = 0; x <= 256; x += 2) {
                    const dy = Math.sin(x / 256 * Math.PI * 4 + y) * (pattern === 'wood' ? 3 : 9);
                    ctx.lineTo(x, y + dy + (pattern === 'marble' ? x * .5 : 0));
                }
                ctx.stroke();
            }
        } else if (pattern === 'runes') {
            for (const r of [46, 72, 92]) { ctx.beginPath(); ctx.arc(128, 128, r, 0, Math.PI * 2); ctx.stroke(); }
            for (let i = 0; i < 12; i++) {
                ctx.save(); ctx.translate(128, 128); ctx.rotate(i * Math.PI / 6);
                line(-5, 79, 0, 88); line(0, 88, 5, 79); ctx.restore();
            }
            line(128, 83, 167, 150); line(167, 150, 89, 150); line(89, 150, 128, 83);
        } else if (pattern === 'stone' || pattern === 'paper') {
            ctx.strokeStyle = '#00000035';
            const step = pattern === 'stone' ? 64 : 32;
            for (let y = 0; y <= 256; y += step) {
                line(0, y, 256, y);
                for (let x = 0; x <= 256; x += step * (pattern === 'stone' ? 2 : 1)) line(x, y, x, y + step);
            }
            if (pattern === 'paper') {
                ctx.strokeStyle = '#00000066';
                line(128, 60, 128, 196); line(60, 128, 196, 128);
                ctx.beginPath(); ctx.arc(128, 128, 48, 0, Math.PI * 2); ctx.stroke();
            }
        } else if (pattern === 'scales') {
            for (let y = -16; y < 272; y += 16) for (let x = -16; x < 288; x += 32) {
                ctx.beginPath(); ctx.arc(x + (y % 32 ? 16 : 0), y, 18, 0, Math.PI); ctx.stroke();
            }
        } else if (pattern === 'stars') {
            for (let i = 0; i < 65; i++) {
                const x = random() * 256, y = random() * 256;
                ctx.fillStyle = '#ffffff'; ctx.fillRect(x, y, 1.6, 1.6);
                if (i % 9 === 0) { line(x - 3, y, x + 3, y); line(x, y - 3, x, y + 3); }
            }
        }
        canvases.set(background, canvas);
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(background === 'arcane' ? 2 : 4, background === 'arcane' ? 1 : 2);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
}
