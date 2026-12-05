import { BoxGeometry, DodecahedronGeometry, IcosahedronGeometry, Matrix4, OctahedronGeometry, TetrahedronGeometry, Vector3, type BufferGeometry } from 'three';
import { ConvexGeometry } from 'three/examples/jsm/geometries/ConvexGeometry.js';

export const DIE_RADIUS = 1.05;
export interface DieShape { vertices: Vector3[]; faces: number[][]; normals: Vector3[]; numbers: number[]; height: number }
const shapes = new Map<number, DieShape>();

/** Merge triangulated planes into the actual numbered faces of a convex die. */
function fromGeometry(geometry: BufferGeometry): DieShape {
    const source = geometry.index ? geometry.toNonIndexed() : geometry;
    const position = source.getAttribute('position');
    const vertices: Vector3[] = [], faces: number[][] = [], normals: Vector3[] = [];
    for (let i = 0; i < position.count; i += 3) {
        const triangle = [0, 1, 2].map(offset => {
            const v = new Vector3().fromBufferAttribute(position, i + offset);
            let index = vertices.findIndex(p => p.distanceToSquared(v) < 1e-10);
            if (index < 0) { index = vertices.length; vertices.push(v); }
            return index;
        });
        const [a, b, c] = triangle.map(index => vertices[index]);
        const normal = b.clone().sub(a).cross(c.clone().sub(a)).normalize();
        const plane = normals.findIndex(n => n.dot(normal) > .99999);
        if (plane < 0) { faces.push(triangle); normals.push(normal); }
        else for (const index of triangle) if (!faces[plane].includes(index)) faces[plane].push(index);
    }
    source.dispose(); if (source !== geometry) geometry.dispose();
    faces.forEach((face, i) => {
        if (face.length === 3) return;
        const center = face.reduce((v, index) => v.add(vertices[index]), new Vector3()).divideScalar(face.length);
        // The pole of a d10 is the same reference point on each kite face.
        const first = face.reduce((best, index) => vertices[index].distanceToSquared(center) > vertices[best].distanceToSquared(center) + 1e-6 ? index : best, face[0]);
        const up = vertices[first].clone().sub(center).normalize();
        const right = up.clone().cross(normals[i]);
        face.sort((a, b) => {
            const angle = (index: number) => {
                const p = vertices[index].clone().sub(center);
                return (Math.atan2(-p.dot(right), p.dot(up)) + Math.PI * 2) % (Math.PI * 2);
            };
            return angle(a) - angle(b);
        });
    });
    const numbers = new Array<number>(faces.length).fill(0);
    let next = 1;
    normals.forEach((normal, i) => {
        if (numbers[i]) return;
        const opposite = normals.findIndex(n => n.dot(normal) < -.99999);
        numbers[i] = next;
        if (opposite >= 0) numbers[opposite] = faces.length + 1 - next;
        next++;
    });
    return { vertices, faces, normals, numbers, height: vertices[faces[0][0]].dot(normals[0]) };
}

export function dieShape(sides: number): DieShape {
    const cached = shapes.get(sides);
    if (cached) return cached;
    let geometry: BufferGeometry;
    switch (sides) {
        case 4: geometry = new TetrahedronGeometry(DIE_RADIUS); break;
        case 6: geometry = new BoxGeometry(2 * DIE_RADIUS / Math.sqrt(3), 2 * DIE_RADIUS / Math.sqrt(3), 2 * DIE_RADIUS / Math.sqrt(3)); break;
        case 8: geometry = new OctahedronGeometry(DIE_RADIUS); break;
        case 12: geometry = new DodecahedronGeometry(DIE_RADIUS); break;
        case 20: geometry = new IcosahedronGeometry(DIE_RADIUS); break;
        case 10: {
            const pole = DIE_RADIUS, radius = DIE_RADIUS * .85;
            const h = pole * (1 - Math.cos(Math.PI / 5)) / (1 + Math.cos(Math.PI / 5));
            geometry = new ConvexGeometry([new Vector3(0, pole, 0), new Vector3(0, -pole, 0),
                ...Array.from({ length: 10 }, (_, i) => new Vector3(radius * Math.cos(i * Math.PI / 5), i % 2 ? -h : h, radius * Math.sin(i * Math.PI / 5)))]);
            break;
        }
        default: throw new Error(`Unsupported die: d${sides}`);
    }
    const shape = fromGeometry(geometry);
    shapes.set(sides, shape);
    return shape;
}

export function faceBasis(shape: DieShape, face: number): Matrix4 {
    const normal = shape.normals[face];
    const vertex = shape.vertices[shape.faces[face][0]];
    const up = vertex.clone().addScaledVector(normal, -vertex.dot(normal)).normalize();
    return new Matrix4().makeBasis(up.clone().cross(normal), up, normal);
}

