import { Body, ConvexPolyhedron, Material, ContactMaterial, Plane, Vec3, World } from 'cannon-es';
import { IcosahedronGeometry, Matrix4, Quaternion, Vector3 } from 'three';
import type { ThrowGesture } from './gesture';

export const DIE_RADIUS = 1.05;
const geometry = new IcosahedronGeometry(DIE_RADIUS, 0);
const position = geometry.getAttribute('position');
export const vertices: Vector3[] = [];
export const faces: number[][] = [];
for (let i = 0; i < position.count; i += 3) {
    faces.push([0, 1, 2].map(offset => {
        const vertex = new Vector3().fromBufferAttribute(position, i + offset);
        let index = vertices.findIndex(v => v.distanceToSquared(vertex) < 1e-10);
        if (index < 0) { index = vertices.length; vertices.push(vertex); }
        return index;
    }));
}
geometry.dispose();
export const normals = faces.map(([a, b, c]) => new Vector3().subVectors(vertices[b], vertices[a])
    .cross(new Vector3().subVectors(vertices[c], vertices[a])).normalize());
export const FACE_HEIGHT = vertices[faces[0][0]].dot(normals[0]);

// Opposite faces add to 21. Numbering stays fixed across every throw.
export const numbers = new Array<number>(20).fill(0);
let next = 1;
normals.forEach((normal, i) => {
    if (numbers[i]) return;
    const opposite = normals.findIndex(n => n.dot(normal) < -.999);
    numbers[i] = next;
    numbers[opposite] = 21 - next++;
});

function basis(face: number): Matrix4 {
    const normal = normals[face];
    const up = vertices[faces[face][0]].clone().addScaledVector(normal, -vertices[faces[face][0]].dot(normal)).normalize();
    return new Matrix4().makeBasis(up.clone().cross(normal), up, normal);
}

/** An icosahedral symmetry: rotate the numbered mesh without changing its hull. */
export function orientResult(landed: Quaternion, value: number): Quaternion {
    const top = normals.reduce((best, normal, i) => normal.clone().applyQuaternion(landed).y > normals[best].clone().applyQuaternion(landed).y ? i : best, 0);
    return new Quaternion().setFromRotationMatrix(basis(top).multiply(basis(numbers.indexOf(value)).invert()));
}

export interface DiceFrame { positions: Vector3[]; rotations: Quaternion[]; impact: number }
export interface DiceThrow { frames: DiceFrame[]; orientations: Quaternion[]; width: number; depth: number }

export const DICE_REVEAL_SCALE = 1.35;

/** Lift the results clear of the felt, facing the orthographic camera exactly. */
export function centeredDice(values: number[], cameraRotation: Quaternion): DiceFrame {
    const forward = new Vector3(0, 0, 1).applyQuaternion(cameraRotation);
    const right = new Vector3(1, 0, 0).applyQuaternion(cameraRotation);
    const height = DIE_RADIUS * DICE_REVEAL_SCALE + .08;
    // Stay on the camera's center line as the dice lift and grow.
    const center = new Vector3(0, .3, 0).addScaledVector(forward, (height - .3) / forward.y);
    return {
        positions: values.map((_, i) => center.clone().addScaledVector(right, (i - (values.length - 1) / 2) * 2.2 * DICE_REVEAL_SCALE)),
        rotations: values.map(value => cameraRotation.clone().multiply(new Quaternion().setFromRotationMatrix(basis(numbers.indexOf(value)).invert()))),
        impact: 0,
    };
}

/** Record physics once, then replay it. Frame rate cannot change the landed face. */
export function simulateThrow(values: number[], width: number, random = Math.random, gesture?: ThrowGesture): DiceThrow {
    if (!values.length || values.length > 2 || values.some(v => !Number.isInteger(v) || v < 1 || v > 20)) throw new Error('Invalid d20 result');
    const depth = 5.2;
    // Screen down maps to +z on the tilted table. Clamp energy and spawn points
    // so even an extreme flick stays inside the physics tray.
    const finite = (n: number, fallback = 0) => Number.isFinite(n) ? n : fallback;
    const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, finite(n)));
    const direction = gesture ? new Vector3(finite(gesture.direction.x), 0, finite(gesture.direction.y) / .8944).normalize() : null;
    if (direction?.lengthSq() === 0) direction.set(1, 0, 0);
    const power = gesture ? clamp(gesture.power, 0, 1) : 0;
    const speed = 3 + power * 17;
    const spread = (values.length - 1) * 1.1;
    const margin = DIE_RADIUS + .1;
    const world = new World({ gravity: new Vec3(0, -28, 0), allowSleep: true });
    const material = new Material('dice');
    world.addContactMaterial(new ContactMaterial(material, material, { friction: .48, restitution: .34 }));
    const wall = (at: Vec3, normal: Vec3) => {
        const body = new Body({ mass: 0, shape: new Plane(), material });
        body.position.copy(at);
        body.quaternion.setFromVectors(new Vec3(0, 0, 1), normal);
        world.addBody(body);
    };
    wall(new Vec3(), new Vec3(0, 1, 0));
    wall(new Vec3(-width / 2, 0, 0), new Vec3(1, 0, 0));
    wall(new Vec3(width / 2, 0, 0), new Vec3(-1, 0, 0));
    wall(new Vec3(0, 0, -depth / 2), new Vec3(0, 0, 1));
    wall(new Vec3(0, 0, depth / 2), new Vec3(0, 0, -1));
    let impact = 0;
    const bodies = values.map((_, i) => {
        const shape = new ConvexPolyhedron({ vertices: vertices.map(v => new Vec3(v.x, v.y, v.z)), faces });
        const body = new Body({ mass: 1, shape, material, linearDamping: .25, angularDamping: .22,
            sleepSpeedLimit: .12, sleepTimeLimit: .25 });
        if (gesture && direction) {
            const x = clamp((clamp(gesture.origin.x, 0, 1) - .5) * width, -width / 2 + margin + spread, width / 2 - margin - spread);
            const z = clamp((clamp(gesture.origin.y, 0, 1) - .5) * depth, -depth / 2 + margin, depth / 2 - margin);
            body.position.set(x + i * 2.2 - spread, 1.3 + i * .15, z);
            body.velocity.set(direction.x * speed, 1 + power * 5, direction.z * speed);
            const tumble = 5 + power * 17;
            body.angularVelocity.set(direction.z * tumble, (clamp(gesture.spin, -1, 1) * 1.5 + direction.x * .4) * tumble, -direction.x * tumble);
        } else {
            body.position.set(-width / 2 + 1.2 + i * 2.2, 2.6 + i * .4, -.6 + random() * 1.1);
            body.velocity.set(6 + random() * 4, -1, (random() - .5) * 4);
            body.angularVelocity.set(9 + random() * 9, random() * 14, 5 + random() * 13);
        }
        body.quaternion.setFromEuler(random() * 6, random() * 6, random() * 6);
        body.addEventListener('collide', (event: { contact: { getImpactVelocityAlongNormal(): number } }) => {
            impact = Math.max(impact, Math.abs(event.contact.getImpactVelocityAlongNormal()));
        });
        world.addBody(body);
        return body;
    });
    const frames: DiceFrame[] = [];
    for (let step = 0; step < 720; step++) {
        impact = 0;
        world.step(1 / 120);
        frames.push({ positions: bodies.map(b => new Vector3(b.position.x, b.position.y, b.position.z)),
            rotations: bodies.map(b => new Quaternion(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w)), impact });
        if (step > 100 && bodies.every(b => b.sleepState === Body.SLEEPING)) {
            const cocked = bodies.filter((_, i) => Math.max(...normals.map(normal => normal.clone().applyQuaternion(frames.at(-1)!.rotations[i]).y)) < .999);
            if (!cocked.length) break;
            // A die balanced on an edge gets a tiny physical nudge before playback.
            for (const body of cocked) { body.wakeUp(); body.angularVelocity.set(1.1, .2, .7); }
        }
    }
    let last = frames.at(-1)!;
    // Rare cocked/stacked dice settle gently onto their nearest face. This is a
    // visual correction of the recorded pose, never a second game roll.
    if (last.rotations.some(rotation => Math.max(...normals.map(n => n.clone().applyQuaternion(rotation).y)) < .999)) {
        const from = last;
        const targets = last.rotations.map(rotation => {
            const up = normals.map(n => n.clone().applyQuaternion(rotation)).sort((a, b) => b.y - a.y)[0];
            return new Quaternion().setFromUnitVectors(up, new Vector3(0, 1, 0)).multiply(rotation);
        });
        const clearance = DIE_RADIUS + .02;
        const positions = last.positions.map(p => new Vector3(Math.max(-width / 2 + clearance, Math.min(width / 2 - clearance, p.x)), FACE_HEIGHT,
            Math.max(-depth / 2 + clearance, Math.min(depth / 2 - clearance, p.z))));
        if (positions.length === 2 && positions[0].distanceTo(positions[1]) < 2.1) {
            positions[0].x = -1.1; positions[1].x = 1.1;
        }
        for (let i = 1; i <= 60; i++) {
            const t = i / 60, eased = t * t * (3 - 2 * t);
            frames.push({ rotations: from.rotations.map((r, j) => r.clone().slerp(targets[j], eased)),
                positions: from.positions.map((p, j) => p.clone().lerp(positions[j], eased)), impact: 0 });
        }
        last = frames.at(-1)!;
    }
    return { frames, orientations: values.map((value, i) => orientResult(last.rotations[i], value)), width, depth };
}
