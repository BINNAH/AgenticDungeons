import { diceThemes, type DiceTheme } from './themes';

const SIZE = 256, COLUMNS = 5, ROWS = 4;
const atlases = new Map<DiceTheme, HTMLCanvasElement>();

export interface FaceLabel { value: number; label: string; ink: string }

/** Cache ordinary faces; result images can relabel one face without changing roll textures. */
export function faceAtlas(theme: DiceTheme, result?: FaceLabel): HTMLCanvasElement {
    const cached = !result && atlases.get(theme);
    if (cached) return cached;
    const canvas = document.createElement('canvas');
    canvas.width = SIZE * COLUMNS; canvas.height = SIZE * ROWS;
    const ctx = canvas.getContext('2d')!;
    const colors = diceThemes[theme];
    for (let value = 1; value <= 20; value++) {
        ctx.save();
        ctx.translate(((value - 1) % COLUMNS) * SIZE, Math.floor((value - 1) / COLUMNS) * SIZE);
        ctx.fillStyle = colors.body; ctx.fillRect(0, 0, SIZE, SIZE);
        const light = ctx.createLinearGradient(0, 0, SIZE, SIZE);
        light.addColorStop(0, '#ffffff18'); light.addColorStop(.5, '#ffffff00'); light.addColorStop(1, '#00000028');
        ctx.fillStyle = light; ctx.fillRect(0, 0, SIZE, SIZE);
        ctx.strokeStyle = `${colors.ink}50`; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(128, 18); ctx.lineTo(237, 229); ctx.lineTo(19, 229); ctx.closePath(); ctx.stroke();
        // Broad, high-contrast numerals survive the small, tilted faces on phones.
        ctx.font = 'bold 108px Arial, sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
        const label = result?.value === value ? result.label : String(value), metrics = ctx.measureText(label);
        const width = metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight;
        const height = metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent;
        // UVs put the triangle's centroid at (1/2, 2/3). Center the visible ink
        // there, accounting for unequal side bearings and the font's baseline.
        ctx.translate(SIZE / 2, SIZE * 2 / 3);
        ctx.scale(Math.min(1, 148 / width), 1);
        const x = (metrics.actualBoundingBoxLeft - metrics.actualBoundingBoxRight) / 2;
        const y = (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2;
        ctx.lineJoin = 'round'; ctx.lineWidth = 5; ctx.strokeStyle = colors.body;
        ctx.strokeText(label, x, y);
        ctx.fillStyle = result?.value === value ? result.ink : colors.ink; ctx.fillText(label, x, y);
        if (label === '6' || label === '9') ctx.fillRect(-18, height / 2 + 8, 36, 4);
        ctx.restore();
    }
    if (!result) atlases.set(theme, canvas);
    return canvas;
}

/** Match the existing triangle orientation, with canvas rows flipped for UVs. */
export function faceUvs(value: number): number[] {
    const column = (value - 1) % COLUMNS, row = Math.floor((value - 1) / COLUMNS);
    return [.5, 1, 0, 0, 1, 0].map((coordinate, i) => i % 2
        ? (ROWS - row - 1 + coordinate) / ROWS : (column + coordinate) / COLUMNS);
}
