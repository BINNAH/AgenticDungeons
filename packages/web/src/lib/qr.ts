/**
 * Self-contained ISO/IEC 18004 QR Code encoder (Byte mode, Error Correction Level M,
 * Versions 1–12, up to 287 UTF-8 bytes) for rendering crisp inline SVG QR codes.
 */

interface VersionSpec {
    version: number;
    ecPerBlock: number;
    g1Blocks: number;
    g1Data: number;
    g2Blocks: number;
    g2Data: number;
    alignment: readonly number[];
}

// ISO/IEC 18004 Table 9 (Error Correction Level M) & Annex E Table E.1.
const VERSIONS: readonly VersionSpec[] = [
    { version: 1, ecPerBlock: 10, g1Blocks: 1, g1Data: 16, g2Blocks: 0, g2Data: 0, alignment: [] },
    { version: 2, ecPerBlock: 16, g1Blocks: 1, g1Data: 28, g2Blocks: 0, g2Data: 0, alignment: [6, 18] },
    { version: 3, ecPerBlock: 26, g1Blocks: 1, g1Data: 44, g2Blocks: 0, g2Data: 0, alignment: [6, 22] },
    { version: 4, ecPerBlock: 18, g1Blocks: 2, g1Data: 32, g2Blocks: 0, g2Data: 0, alignment: [6, 26] },
    { version: 5, ecPerBlock: 24, g1Blocks: 2, g1Data: 43, g2Blocks: 0, g2Data: 0, alignment: [6, 30] },
    { version: 6, ecPerBlock: 16, g1Blocks: 4, g1Data: 27, g2Blocks: 0, g2Data: 0, alignment: [6, 34] },
    { version: 7, ecPerBlock: 18, g1Blocks: 4, g1Data: 31, g2Blocks: 0, g2Data: 0, alignment: [6, 22, 38] },
    { version: 8, ecPerBlock: 22, g1Blocks: 2, g1Data: 38, g2Blocks: 2, g2Data: 39, alignment: [6, 24, 42] },
    { version: 9, ecPerBlock: 22, g1Blocks: 3, g1Data: 36, g2Blocks: 2, g2Data: 37, alignment: [6, 26, 46] },
    { version: 10, ecPerBlock: 26, g1Blocks: 4, g1Data: 43, g2Blocks: 1, g2Data: 44, alignment: [6, 28, 50] },
    { version: 11, ecPerBlock: 30, g1Blocks: 1, g1Data: 50, g2Blocks: 4, g2Data: 51, alignment: [6, 30, 54] },
    { version: 12, ecPerBlock: 22, g1Blocks: 6, g1Data: 36, g2Blocks: 2, g2Data: 37, alignment: [6, 32, 58] },
];

// GF(256) with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d).
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
    let x = 1;
    for (let i = 0; i < 255; i++) {
        GF_EXP[i] = x;
        GF_LOG[x] = i;
        x <<= 1;
        if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
}

function gfMul(a: number, b: number): number {
    if (a === 0 || b === 0) return 0;
    return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGenerator(degree: number): Uint8Array {
    let poly = new Uint8Array([1]);
    for (let i = 0; i < degree; i++) {
        const next = new Uint8Array(poly.length + 1);
        const factor = GF_EXP[i];
        for (let j = 0; j < poly.length; j++) {
            next[j] ^= poly[j];
            next[j + 1] ^= gfMul(poly[j], factor);
        }
        poly = next;
    }
    return poly;
}

function rsRemainder(data: Uint8Array, ecLen: number): Uint8Array {
    const gen = rsGenerator(ecLen);
    const rem = new Uint8Array(ecLen);
    for (let i = 0; i < data.length; i++) {
        const factor = data[i] ^ rem[0];
        rem.copyWithin(0, 1);
        rem[ecLen - 1] = 0;
        if (factor !== 0) {
            for (let j = 0; j < ecLen; j++) {
                rem[j] ^= gfMul(gen[j + 1], factor);
            }
        }
    }
    return rem;
}

function bchRemainder(value: number, poly: number, polyBits: number): number {
    let rem = value << (polyBits - 1);
    for (let bit = 30; bit >= polyBits - 1; bit--) {
        if ((rem >>> bit) & 1) rem ^= poly << (bit - (polyBits - 1));
    }
    return rem;
}

function formatBits(mask: number): number {
    // EC Level M indicator is 00 (0).
    const data = mask & 7;
    return ((data << 10) | bchRemainder(data, 0x537, 11)) ^ 0x5412;
}

function versionBits(version: number): number {
    return (version << 12) | bchRemainder(version, 0x1f25, 13);
}

function chooseVersion(byteLength: number): VersionSpec {
    for (const spec of VERSIONS) {
        const totalData = spec.g1Blocks * spec.g1Data + spec.g2Blocks * spec.g2Data;
        const countBits = spec.version <= 9 ? 8 : 16;
        const requiredBytes = Math.ceil((4 + countBits + byteLength * 8) / 8);
        if (requiredBytes <= totalData) return spec;
    }
    throw new Error(`QR payload too long (${byteLength} bytes; max 287).`);
}

function encodeCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
    const totalData = spec.g1Blocks * spec.g1Data + spec.g2Blocks * spec.g2Data;
    const bits: number[] = [];
    const pushBits = (value: number, width: number) => {
        for (let i = width - 1; i >= 0; i--) bits.push((value >>> i) & 1);
    };

    // Byte mode indicator (0100) + length + payload.
    pushBits(0b0100, 4);
    pushBits(bytes.length, spec.version <= 9 ? 8 : 16);
    for (const b of bytes) pushBits(b, 8);

    // Terminator (up to 4 zero bits) and byte padding.
    const maxBits = totalData * 8;
    const terminator = Math.min(4, maxBits - bits.length);
    for (let i = 0; i < terminator; i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);

    const data = new Uint8Array(totalData);
    let idx = 0;
    for (let i = 0; i < bits.length; i += 8) {
        let byte = 0;
        for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i + b];
        data[idx++] = byte;
    }
    const padBytes = [0xec, 0x11];
    let padIdx = 0;
    while (idx < totalData) {
        data[idx++] = padBytes[padIdx];
        padIdx ^= 1;
    }

    // Split into Reed-Solomon blocks and interleave data + error correction codewords.
    const dataBlocks: Uint8Array[] = [];
    const ecBlocks: Uint8Array[] = [];
    let offset = 0;
    for (let i = 0; i < spec.g1Blocks; i++) {
        const block = data.subarray(offset, offset + spec.g1Data);
        offset += spec.g1Data;
        dataBlocks.push(block);
        ecBlocks.push(rsRemainder(block, spec.ecPerBlock));
    }
    for (let i = 0; i < spec.g2Blocks; i++) {
        const block = data.subarray(offset, offset + spec.g2Data);
        offset += spec.g2Data;
        dataBlocks.push(block);
        ecBlocks.push(rsRemainder(block, spec.ecPerBlock));
    }

    const totalCodewords = totalData + (spec.g1Blocks + spec.g2Blocks) * spec.ecPerBlock;
    const out = new Uint8Array(totalCodewords);
    let outIdx = 0;
    const maxBlockLen = Math.max(spec.g1Data, spec.g2Data);
    for (let col = 0; col < maxBlockLen; col++) {
        for (const block of dataBlocks) {
            if (col < block.length) out[outIdx++] = block[col];
        }
    }
    for (let col = 0; col < spec.ecPerBlock; col++) {
        for (const ec of ecBlocks) out[outIdx++] = ec[col];
    }
    return out;
}

function maskBit(mask: number, r: number, c: number): boolean {
    switch (mask) {
        case 0: return (r + c) % 2 === 0;
        case 1: return r % 2 === 0;
        case 2: return c % 3 === 0;
        case 3: return (r + c) % 3 === 0;
        case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
        case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
        case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
        case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
        default: return false;
    }
}

function drawFormat(modules: Uint8Array, size: number, mask: number): void {
    const bits = formatBits(mask);
    const set = (r: number, c: number, bit: number) => { modules[r * size + c] = bit; };
    const topLeft: readonly [number, number][] = [
        [0, 8], [1, 8], [2, 8], [3, 8], [4, 8], [5, 8], [7, 8], [8, 8],
        [8, 7], [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0],
    ];
    for (let i = 0; i < 15; i++) {
        const bit = (bits >>> i) & 1;
        const [r1, c1] = topLeft[i];
        set(r1, c1, bit);
        if (i < 8) set(8, size - 1 - i, bit);
        else set(size - 15 + i, 8, bit);
    }
}

function drawVersion(modules: Uint8Array, size: number, version: number): void {
    if (version < 7) return;
    const bits = versionBits(version);
    for (let i = 0; i < 18; i++) {
        const bit = (bits >>> i) & 1;
        const a = Math.floor(i / 3);
        const b = i % 3;
        modules[(size - 11 + b) * size + a] = bit;
        modules[a * size + (size - 11 + b)] = bit;
    }
}

function penaltyScore(modules: Uint8Array, size: number): number {
    let score = 0;
    const at = (r: number, c: number) => modules[r * size + c];

    // Rule 1: 5+ consecutive same-color modules in a row or column.
    for (let r = 0; r < size; r++) {
        let runColor = at(r, 0), runLen = 1;
        for (let c = 1; c < size; c++) {
            const v = at(r, c);
            if (v === runColor) runLen++;
            else {
                if (runLen >= 5) score += 3 + (runLen - 5);
                runColor = v;
                runLen = 1;
            }
        }
        if (runLen >= 5) score += 3 + (runLen - 5);
    }
    for (let c = 0; c < size; c++) {
        let runColor = at(0, c), runLen = 1;
        for (let r = 1; r < size; r++) {
            const v = at(r, c);
            if (v === runColor) runLen++;
            else {
                if (runLen >= 5) score += 3 + (runLen - 5);
                runColor = v;
                runLen = 1;
            }
        }
        if (runLen >= 5) score += 3 + (runLen - 5);
    }

    // Rule 2: 2×2 blocks of the same color.
    for (let r = 0; r < size - 1; r++) {
        for (let c = 0; c < size - 1; c++) {
            const v = at(r, c);
            if (v === at(r, c + 1) && v === at(r + 1, c) && v === at(r + 1, c + 1)) score += 3;
        }
    }

    // Rule 3: finder-like 1:1:3:1:1 patterns with 4 light modules on either side.
    const matchesFinder = (get: (i: number) => number, start: number) => {
        const p1 = get(start) === 1 && get(start + 1) === 0 && get(start + 2) === 1 && get(start + 3) === 1
            && get(start + 4) === 1 && get(start + 5) === 0 && get(start + 6) === 1
            && get(start + 7) === 0 && get(start + 8) === 0 && get(start + 9) === 0 && get(start + 10) === 0;
        const p2 = get(start) === 0 && get(start + 1) === 0 && get(start + 2) === 0 && get(start + 3) === 0
            && get(start + 4) === 1 && get(start + 5) === 0 && get(start + 6) === 1 && get(start + 7) === 1
            && get(start + 8) === 1 && get(start + 9) === 0 && get(start + 10) === 1;
        return p1 || p2;
    };
    for (let r = 0; r < size; r++) {
        for (let c = 0; c <= size - 11; c++) {
            if (matchesFinder(i => at(r, i), c)) score += 40;
        }
    }
    for (let c = 0; c < size; c++) {
        for (let r = 0; r <= size - 11; r++) {
            if (matchesFinder(i => at(i, c), r)) score += 40;
        }
    }

    // Rule 4: balance of dark modules vs 50%.
    let dark = 0;
    for (let i = 0; i < modules.length; i++) dark += modules[i];
    const percent = (dark * 100) / modules.length;
    score += Math.floor(Math.abs(percent - 50) / 5) * 10;

    return score;
}

export interface QrMatrix {
    version: number;
    size: number;
    /** Row-major 0/1 module matrix of length `size * size` (1 = dark). */
    modules: Uint8Array;
}

/** Encode a UTF-8 string into an ISO/IEC 18004 QR Code matrix (EC Level M). */
export function encodeQr(text: string): QrMatrix {
    const bytes = new TextEncoder().encode(text);
    const spec = chooseVersion(bytes.length);
    const size = 17 + 4 * spec.version;
    const base = new Uint8Array(size * size);
    const isFunction = new Uint8Array(size * size);

    const setFn = (r: number, c: number, dark: boolean) => {
        if (r < 0 || c < 0 || r >= size || c >= size) return;
        base[r * size + c] = dark ? 1 : 0;
        isFunction[r * size + c] = 1;
    };

    // Finder patterns (7×7) + 1-module light separators.
    const drawFinder = (top: number, left: number) => {
        for (let dr = -1; dr <= 7; dr++) {
            for (let dc = -1; dc <= 7; dc++) {
                const r = top + dr;
                const c = left + dc;
                if (r < 0 || c < 0 || r >= size || c >= size) continue;
                const inside = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
                const dark = inside && (
                    dr === 0 || dr === 6 || dc === 0 || dc === 6
                    || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)
                );
                setFn(r, c, dark);
            }
        }
    };
    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    // Alignment patterns (5×5).
    const align = spec.alignment;
    for (let i = 0; i < align.length; i++) {
        for (let j = 0; j < align.length; j++) {
            const isCorner = (i === 0 && j === 0)
                || (i === 0 && j === align.length - 1)
                || (i === align.length - 1 && j === 0);
            if (isCorner) continue;
            const cr = align[i], cc = align[j];
            for (let dr = -2; dr <= 2; dr++) {
                for (let dc = -2; dc <= 2; dc++) {
                    const dist = Math.max(Math.abs(dr), Math.abs(dc));
                    setFn(cr + dr, cc + dc, dist !== 1);
                }
            }
        }
    }

    // Timing patterns.
    for (let i = 8; i < size - 8; i++) {
        setFn(6, i, i % 2 === 0);
        setFn(i, 6, i % 2 === 0);
    }

    // Dark module + reserve format info areas.
    setFn(4 * spec.version + 9, 8, true);
    for (let i = 0; i < 9; i++) {
        if (i !== 6) {
            isFunction[8 * size + i] = 1;
            isFunction[i * size + 8] = 1;
        }
    }
    for (let i = 0; i < 8; i++) {
        isFunction[8 * size + (size - 1 - i)] = 1;
        isFunction[(size - 1 - i) * size + 8] = 1;
    }

    // Reserve and draw version info (versions 7+).
    if (spec.version >= 7) {
        for (let a = 0; a < 6; a++) {
            for (let b = 0; b < 3; b++) {
                isFunction[(size - 11 + b) * size + a] = 1;
                isFunction[a * size + (size - 11 + b)] = 1;
            }
        }
        drawVersion(base, size, spec.version);
    }

    // Place data + EC bits in standard 2-column zig-zag order.
    const codewords = encodeCodewords(bytes, spec);
    let bitIdx = 0;
    const totalBits = codewords.length * 8;
    let upward = true;
    for (let right = size - 1; right >= 1; right -= 2) {
        if (right === 6) right = 5;
        for (let step = 0; step < size; step++) {
            const r = upward ? size - 1 - step : step;
            for (let offset = 0; offset < 2; offset++) {
                const c = right - offset;
                if (isFunction[r * size + c]) continue;
                let bit = 0;
                if (bitIdx < totalBits) {
                    bit = (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
                    bitIdx++;
                }
                base[r * size + c] = bit;
            }
        }
        upward = !upward;
    }

    // Pick the mask pattern with the lowest ISO penalty score.
    let bestMask = 0;
    let bestScore = Infinity;
    let bestModules = base;
    for (let mask = 0; mask < 8; mask++) {
        const candidate = new Uint8Array(base);
        for (let r = 0; r < size; r++) {
            for (let c = 0; c < size; c++) {
                const idx = r * size + c;
                if (!isFunction[idx] && maskBit(mask, r, c)) candidate[idx] ^= 1;
            }
        }
        drawFormat(candidate, size, mask);
        const score = penaltyScore(candidate, size);
        if (score < bestScore) {
            bestScore = score;
            bestMask = mask;
            bestModules = candidate;
        }
    }
    void bestMask;

    return { version: spec.version, size, modules: bestModules };
}

/** Build a compact SVG path (`d` attribute) merging horizontal dark runs, with quiet zone offset. */
export function qrSvgPath(matrix: QrMatrix, quietZone = 4): { viewBoxSize: number; path: string } {
    const { size, modules } = matrix;
    const parts: string[] = [];
    for (let r = 0; r < size; r++) {
        let c = 0;
        while (c < size) {
            if (!modules[r * size + c]) {
                c++;
                continue;
            }
            const start = c;
            while (c < size && modules[r * size + c]) c++;
            const run = c - start;
            parts.push(`M${start + quietZone} ${r + quietZone}h${run}v1h-${run}z`);
        }
    }
    return {
        viewBoxSize: size + quietZone * 2,
        path: parts.join(''),
    };
}
