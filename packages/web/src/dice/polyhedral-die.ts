import * as THREE from 'three';
import { dieShape, faceBasis } from './shapes';
import { diceThemes, type DiceTheme } from './themes';

/** Number every face of the standard non-d20 solids, including percentile d10s. */
export function makePolyhedralDie(theme: DiceTheme, sides: number, value: number, percentile?: 'tens' | 'units') {
    const shape = dieShape(sides), colors = diceThemes[theme];
    const canvas = document.createElement('canvas');
    const size = 256, columns = 4, rows = Math.ceil(sides / columns);
    canvas.width = size * columns; canvas.height = size * rows;
    const ctx = canvas.getContext('2d')!;
    for (let n = 1; n <= sides; n++) {
        const x = (n - 1) % columns * size, y = Math.floor((n - 1) / columns) * size;
        ctx.fillStyle = colors.body; ctx.fillRect(x, y, size, size);
        ctx.fillStyle = colors.ink; ctx.font = 'bold 90px Arial, sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        const label = percentile === 'tens' ? String(n % 10 * 10).padStart(2, '0') : percentile ? String(n % 10) : String(n);
        ctx.fillText(label, x + size / 2, y + size / 2);
        if (label === '6' || label === '9') ctx.fillRect(x + size / 2 - 16, y + size / 2 + 46, 32, 4);
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace; texture.anisotropy = 4;
    const material = new THREE.MeshStandardMaterial({ map: texture, metalness: .1, roughness: .48 });
    const highlight = material.clone();
    highlight.emissive.set('#ffffff'); highlight.emissiveMap = texture; highlight.emissiveIntensity = 0;
    const core = new THREE.MeshStandardMaterial({ color: colors.ink, metalness: .55, roughness: .35 });
    const outline = new THREE.MeshBasicMaterial({ color: '#f4cd84', transparent: true, opacity: 0, depthWrite: false });
    const points: number[] = [], corePoints: number[] = [], uvs: number[] = [], border: THREE.Vector3[] = [];
    const geometry = new THREE.BufferGeometry();
    shape.faces.forEach((face, i) => {
        const normal = shape.normals[i];
        const center = face.reduce((v, index) => v.add(shape.vertices[index]), new THREE.Vector3()).divideScalar(face.length);
        const basis = faceBasis(shape, i).invert();
        const local = face.map(index => shape.vertices[index].clone().sub(center).applyMatrix4(basis));
        const extent = Math.max(...local.flatMap(p => [Math.abs(p.x), Math.abs(p.y)]));
        const n = shape.numbers[i], start = points.length / 3;
        for (let j = 1; j < face.length - 1; j++) {
            for (const k of [0, j, j + 1]) {
                corePoints.push(...shape.vertices[face[k]].toArray());
                points.push(...shape.vertices[face[k]].clone().lerp(center, .035).addScaledVector(normal, .004).toArray());
                uvs.push(((n - 1) % columns + .5 + local[k].x / (2.2 * extent)) / columns,
                    (rows - 1 - Math.floor((n - 1) / columns) + .5 + local[k].y / (2.2 * extent)) / rows);
            }
        }
        geometry.addGroup(start, points.length / 3 - start, n === value ? 1 : 0);
        if (n === value) {
            const ring = [.035, .085].map(inset => face.map(index => shape.vertices[index].clone().lerp(center, inset).addScaledVector(normal, .01)));
            face.forEach((_, j) => {
                const next = (j + 1) % face.length;
                border.push(ring[0][j], ring[0][next], ring[1][next], ring[0][j], ring[1][next], ring[1][j]);
            });
        }
    });
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2)); geometry.computeVertexNormals();
    const coreGeometry = new THREE.BufferGeometry();
    coreGeometry.setAttribute('position', new THREE.Float32BufferAttribute(corePoints, 3)); coreGeometry.computeVertexNormals();
    const group = new THREE.Group();
    const mesh = new THREE.Mesh(geometry, [material, highlight]); mesh.castShadow = true; mesh.receiveShadow = true;
    const hull = new THREE.Mesh(coreGeometry, core); hull.castShadow = true;
    group.add(hull, mesh, new THREE.Mesh(new THREE.BufferGeometry().setFromPoints(border), outline));
    return { group, material, highlight, outline, core };
}
