import { describe, expect, it } from 'vitest';
import { encodeQr, qrSvgPath, type QrMatrix } from '../src/lib/qr';

// Independent ISO/IEC 18004 verifier/decoder to prove every generated matrix is spec-valid.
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
    return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function bchSyndrome(bits: number, poly: number, polyBits: number): number {
    let rem = bits;
    for (let bit = 30; bit >= polyBits - 1; bit--) {
        if ((rem >>> bit) & 1) rem ^= poly << (bit - (polyBits - 1));
    }
    return rem;
}

const ALIGN: readonly (readonly number[])[] = [
    [],
    [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
    [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50], [6, 30, 54], [6, 32, 58],
];

const BLOCKS_M: readonly [number, number, number, number, number][] = [
    [10, 1, 16, 0, 0],
    [16, 1, 28, 0, 0],
    [26, 1, 44, 0, 0],
    [18, 2, 32, 0, 0],
    [24, 2, 43, 0, 0],
    [16, 4, 27, 0, 0],
    [18, 4, 31, 0, 0],
    [22, 2, 38, 2, 39],
    [22, 3, 36, 2, 37],
    [26, 4, 43, 1, 44],
    [30, 1, 50, 4, 51],
    [22, 6, 36, 2, 37],
];

function maskFn(mask: number, r: number, c: number): boolean {
    switch (mask) {
        case 0: return (r + c) % 2 === 0;
        case 1: return r % 2 === 0;
        case 2: return c % 3 === 0;
        case 3: return (r + c) % 3 === 0;
        case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
        case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
        case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
        case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
        default: throw new Error(`Invalid mask ${mask}`);
    }
}

function verifyAndDecodeQr(qr: QrMatrix): string {
    const { version, size, modules } = qr;
    const at = (r: number, c: number) => modules[r * size + c];
    expect(size).toBe(17 + 4 * version);
    expect(modules.length).toBe(size * size);

    // 1. Check all 3 finder patterns.
    for (const [top, left] of [[0, 0], [0, size - 7], [size - 7, 0]]) {
        for (let dr = 0; dr < 7; dr++) {
            for (let dc = 0; dc < 7; dc++) {
                const expected = (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)) ? 1 : 0;
                expect(at(top + dr, left + dc)).toBe(expected);
            }
        }
    }

    // 2. Check timing patterns and dark module.
    for (let i = 8; i < size - 8; i++) {
        expect(at(6, i)).toBe(i % 2 === 0 ? 1 : 0);
        expect(at(i, 6)).toBe(i % 2 === 0 ? 1 : 0);
    }
    expect(at(4 * version + 9, 8)).toBe(1);

    // 3. Read and verify both format info copies.
    const topLeft: readonly [number, number][] = [
        [0, 8], [1, 8], [2, 8], [3, 8], [4, 8], [5, 8], [7, 8], [8, 8],
        [8, 7], [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0],
    ];
    let fmt1 = 0;
    let fmt2 = 0;
    for (let i = 0; i < 15; i++) {
        const [r1, c1] = topLeft[i];
        fmt1 |= at(r1, c1) << i;
        const b2 = i < 8 ? at(8, size - 1 - i) : at(size - 15 + i, 8);
        fmt2 |= b2 << i;
    }
    expect(fmt1).toBe(fmt2);
    const unmaskedFmt = fmt1 ^ 0x5412;
    expect(bchSyndrome(unmaskedFmt, 0x537, 11)).toBe(0);
    const ecIndicator = (unmaskedFmt >>> 13) & 3;
    const mask = (unmaskedFmt >>> 10) & 7;
    expect(ecIndicator).toBe(0); // EC level M

    // 4. Read and verify version info for V7+.
    if (version >= 7) {
        let ver1 = 0;
        let ver2 = 0;
        for (let i = 0; i < 18; i++) {
            const a = Math.floor(i / 3);
            const b = i % 3;
            ver1 |= at(size - 11 + b, a) << i;
            ver2 |= at(a, size - 11 + b) << i;
        }
        expect(ver1).toBe(ver2);
        expect(bchSyndrome(ver1, 0x1f25, 13)).toBe(0);
        expect(ver1 >>> 12).toBe(version);
    }

    // 5. Mark function modules to extract raw data+EC codewords.
    const isFn = new Uint8Array(size * size);
    const markRect = (r0: number, c0: number, h: number, w: number) => {
        for (let r = r0; r < r0 + h; r++) {
            for (let c = c0; c < c0 + w; c++) {
                if (r >= 0 && c >= 0 && r < size && c < size) isFn[r * size + c] = 1;
            }
        }
    };
    markRect(0, 0, 9, 9);
    markRect(0, size - 8, 9, 8);
    markRect(size - 8, 0, 8, 9);
    for (let i = 0; i < size; i++) { isFn[6 * size + i] = 1; isFn[i * size + 6] = 1; }
    const align = ALIGN[version - 1];
    for (let i = 0; i < align.length; i++) {
        for (let j = 0; j < align.length; j++) {
            if ((i === 0 && j === 0) || (i === 0 && j === align.length - 1) || (i === align.length - 1 && j === 0)) continue;
            markRect(align[i] - 2, align[j] - 2, 5, 5);
        }
    }
    if (version >= 7) {
        markRect(size - 11, 0, 3, 6);
        markRect(0, size - 11, 6, 3);
    }

    const [ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data] = BLOCKS_M[version - 1];
    const totalData = g1Blocks * g1Data + g2Blocks * g2Data;
    const totalBlocks = g1Blocks + g2Blocks;
    const totalCodewords = totalData + totalBlocks * ecPerBlock;
    const rawBits: number[] = [];
    let upward = true;
    for (let right = size - 1; right >= 1; right -= 2) {
        if (right === 6) right = 5;
        for (let step = 0; step < size; step++) {
            const r = upward ? size - 1 - step : step;
            for (let offset = 0; offset < 2; offset++) {
                const c = right - offset;
                if (isFn[r * size + c]) continue;
                const bit = at(r, c) ^ (maskFn(mask, r, c) ? 1 : 0);
                rawBits.push(bit);
            }
        }
        upward = !upward;
    }

    const codewords = new Uint8Array(totalCodewords);
    for (let i = 0; i < totalCodewords; i++) {
        let byte = 0;
        for (let b = 0; b < 8; b++) byte = (byte << 1) | rawBits[i * 8 + b];
        codewords[i] = byte;
    }

    // 6. De-interleave blocks and verify Reed-Solomon syndromes = 0 for every block.
    const dataBlocks: Uint8Array[] = [];
    const ecBlocks: Uint8Array[] = [];
    for (let i = 0; i < g1Blocks; i++) dataBlocks.push(new Uint8Array(g1Data));
    for (let i = 0; i < g2Blocks; i++) dataBlocks.push(new Uint8Array(g2Data));
    for (let i = 0; i < totalBlocks; i++) ecBlocks.push(new Uint8Array(ecPerBlock));

    let cwIdx = 0;
    const maxData = Math.max(g1Data, g2Data);
    for (let col = 0; col < maxData; col++) {
        for (const blk of dataBlocks) {
            if (col < blk.length) blk[col] = codewords[cwIdx++];
        }
    }
    for (let col = 0; col < ecPerBlock; col++) {
        for (const ec of ecBlocks) ec[col] = codewords[cwIdx++];
    }

    for (let b = 0; b < totalBlocks; b++) {
        const full = new Uint8Array(dataBlocks[b].length + ecPerBlock);
        full.set(dataBlocks[b], 0);
        full.set(ecBlocks[b], dataBlocks[b].length);
        // Evaluate polynomial at every root alpha^0 .. alpha^(ecPerBlock-1); all must be 0.
        for (let root = 0; root < ecPerBlock; root++) {
            const x = GF_EXP[root];
            let acc = 0;
            for (const coeff of full) acc = gfMul(acc, x) ^ coeff;
            expect(acc).toBe(0);
        }
    }

    // 7. Decode byte-mode payload from concatenated data blocks.
    const dataBytes = new Uint8Array(totalData);
    let pos = 0;
    for (const blk of dataBlocks) { dataBytes.set(blk, pos); pos += blk.length; }

    let bitPos = 0;
    const readBits = (n: number) => {
        let v = 0;
        for (let i = 0; i < n; i++) {
            v = (v << 1) | ((dataBytes[bitPos >>> 3] >>> (7 - (bitPos & 7))) & 1);
            bitPos++;
        }
        return v;
    };
    expect(readBits(4)).toBe(0b0100);
    const len = readBits(version <= 9 ? 8 : 16);
    const payload = new Uint8Array(len);
    for (let i = 0; i < len; i++) payload[i] = readBits(8);
    return new TextDecoder().decode(payload);
}

describe('QR code encoder (ISO/IEC 18004)', () => {
    it('encodes short and realistic LAN session URLs with valid RS syndromes across versions', () => {
        const samples = [
            'http://10.0.0.5', // V1
            'http://192.168.1.42:3500/play/abc123', // V3
            'https://192.168.1.42:3443/play/12345678-1234-4123-8123-123456789abc', // V5
            'https://192.168.100.200:3443/play/12345678-1234-4123-8123-123456789abc?campaign=goblin_cave&invite=1&table=tavern', // V7 (tests version info!)
            `https://192.168.1.42:3443/play/${'a'.repeat(160)}`, // V10 (tests 16-bit byte length!)
        ];

        for (const text of samples) {
            const matrix = encodeQr(text);
            expect(verifyAndDecodeQr(matrix)).toBe(text);
        }
    });

    it('builds a crisp SVG path with quiet zone', () => {
        const matrix = encodeQr('http://192.168.1.42:3500/play/sess-1');
        const { viewBoxSize, path } = qrSvgPath(matrix, 4);
        expect(viewBoxSize).toBe(matrix.size + 8);
        expect(path.startsWith('M4 4h7v1h-7z')).toBe(true);
    });

    it('rejects payloads exceeding maximum supported byte capacity', () => {
        expect(() => encodeQr('x'.repeat(300))).toThrow('QR payload too long');
    });
});
