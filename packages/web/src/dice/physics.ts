import { Body, ConvexPolyhedron, Material, ContactMaterial, Plane, Vec3, World } from 'cannon-es';
import { Quaternion, Vector3 } from 'three';
import type { ThrowGesture } from './gesture';
import { DIE_RADIUS, dieShape, faceBasis } from './shapes';

export { DIE_RADIUS } from './shapes';
export const { vertices, faces, normals, numbers, height: FACE_HEIGHT } = dieShape(20);

/** Rotate a numbered mesh to its authoritative result. */
export function orientResult(landed: Quaternion, value: number, sides = 20): Quaternion {
    const shape = dieShape(sides);
    const { normals, numbers } = shape;
    const top = normals.reduce((best, normal, i) => normal.clone().applyQuaternion(landed).y > normals[best].clone().applyQuaternion(landed).y ? i : best, 0);
    return new Quaternion().setFromRotationMatrix(faceBasis(shape, top).multiply(faceBasis(shape, numbers.indexOf(value)).invert()));
}

export interface DiceFrame { positions: Vector3[]; rotations: Quaternion[]; impact: number }
export interface DiceThrow { frames: DiceFrame[]; orientations: Quaternion[]; width: number; depth: number }

export const DICE_REVEAL_SCALE = 2.25;

/** Enlarge landed dice to fill the reveal window without crowding multi-die pools. */
export function diceRevealScale(count: number): number {
    if (count <= 1) return DICE_REVEAL_SCALE;
    if (count === 2) return 1.85;
    return 1.6;
}

/** Lift the results clear of the felt, facing the orthographic camera exactly. */
export function centeredDice(values: number[], cameraRotation: Quaternion, sides?: number[]): DiceFrame {
    const forward = new Vector3(0, 0, 1).applyQuaternion(cameraRotation);
    const right = new Vector3(1, 0, 0).applyQuaternion(cameraRotation);
    const up = new Vector3(0, 1, 0).applyQuaternion(cameraRotation);
    const columns = Math.min(5, values.length), rows = Math.ceil(values.length / columns);
    const scale = diceRevealScale(values.length);
    const spacing = 2.2 * scale;
    const height = DIE_RADIUS * scale + .08 + (rows - 1) * spacing * up.y / 2;
    // Stay on the camera's center line as the dice lift and grow.
    const center = new Vector3(0, .3, 0).addScaledVector(forward, (height - .3) / forward.y);
    return {
        positions: values.map((_, i) => center.clone()
            .addScaledVector(right, (i % columns - (Math.min(columns, values.length - Math.floor(i / columns) * columns) - 1) / 2) * spacing)
            .addScaledVector(up, ((rows - 1) / 2 - Math.floor(i / columns)) * spacing)),
        rotations: values.map((value, i) => {
            const shape = dieShape(sides?.[i] ?? 20);
            return cameraRotation.clone().multiply(new Quaternion().setFromRotationMatrix(faceBasis(shape, shape.numbers.indexOf(value)).invert()));
        }),
        impact: 0,
    };
}

/** Record physics once, then replay it. Frame rate cannot change the landed face. */
export function simulateThrow(values: number[], width: number, random = Math.random, gesture?: ThrowGesture, sides?: number[]): DiceThrow {
    if (!values.length || values.length > 20 || values.some((v, i) => !Number.isInteger(v) || v < 1 || v > (sides?.[i] ?? 20))) throw new Error('Invalid dice result');
    const shapes = values.map((_, i) => dieShape(sides?.[i] ?? 20));
    const columns = Math.min(values.length, Math.max(1, Math.floor(width / 2.2)));
    const rows = Math.ceil(values.length / columns);
    const depth = Math.max(5.2, rows * 2.2 + .8);
    // Screen down maps to +z on the tilted table. Clamp energy and spawn points
    // so even an extreme flick stays inside the physics tray.
    const finite = (n: number, fallback = 0) => Number.isFinite(n) ? n : fallback;
    const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, finite(n)));
    const direction = gesture ? new Vector3(finite(gesture.direction.x), 0, finite(gesture.direction.y) / .8944).normalize() : null;
    if (direction?.lengthSq() === 0) direction.set(1, 0, 0);
    const power = gesture ? clamp(gesture.power, 0, 1) : 0;
    const speed = 3 + power * 17;
    const spread = (columns - 1) * 1.1;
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
        const { vertices, faces } = shapes[i];
        const shape = new ConvexPolyhedron({ vertices: vertices.map(v => new Vec3(v.x, v.y, v.z)), faces });
        const body = new Body({ mass: 1, shape, material, linearDamping: .25, angularDamping: .22,
            sleepSpeedLimit: .12, sleepTimeLimit: .25 });
        if (gesture && direction) {
            const x = clamp((clamp(gesture.origin.x, 0, 1) - .5) * width, -width / 2 + margin + spread, width / 2 - margin - spread);
            const z = clamp((clamp(gesture.origin.y, 0, 1) - .5) * depth, -depth / 2 + margin, depth / 2 - margin);
            body.position.set(x + (i % columns) * 2.2 - spread, 1.3 + Math.floor(i / columns) * 2.2 + i * .15, z);
            body.velocity.set(direction.x * speed, 1 + power * 5, direction.z * speed);
            const tumble = 5 + power * 17;
            body.angularVelocity.set(direction.z * tumble, (clamp(gesture.spin, -1, 1) * 1.5 + direction.x * .4) * tumble, -direction.x * tumble);
        } else {
            body.position.set(-width / 2 + 1.2 + (i % columns) * 2.2, 2.6 + i * .4,
                rows === 1 ? -.6 + random() * 1.1 : (Math.floor(i / columns) - (rows - 1) / 2) * 2.2);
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
    const settledFace = (rotation: Quaternion, i: number) => {
        const heights = shapes[i].normals.map(normal => normal.clone().applyQuaternion(rotation).y);
        return shapes[i].faces.length === 4 ? Math.min(...heights) < -.999 : Math.max(...heights) > .999;
    };
    for (let step = 0; step < 720; step++) {
        impact = 0;
        world.step(1 / 120);
        frames.push({ positions: bodies.map(b => new Vector3(b.position.x, b.position.y, b.position.z)),
            rotations: bodies.map(b => new Quaternion(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w)), impact });
        if (step > 100 && bodies.every(b => b.sleepState === Body.SLEEPING)) {
            const cocked = bodies.filter((_, i) => !settledFace(frames.at(-1)!.rotations[i], i));
            if (!cocked.length) break;
            // A die balanced on an edge gets a tiny physical nudge before playback.
            for (const body of cocked) { body.wakeUp(); body.angularVelocity.set(1.1, .2, .7); }
        }
    }
    let last = frames.at(-1)!;
    // Rare cocked/stacked dice settle gently onto their nearest face. This is a
    // visual correction of the recorded pose, never a second game roll.
    if (last.rotations.some((rotation, i) => !settledFace(rotation, i))) {
        const from = last;
        const targets = last.rotations.map((rotation, i) => {
            const direction = shapes[i].faces.length === 4 ? -1 : 1;
            const up = shapes[i].normals.map(n => n.clone().applyQuaternion(rotation)).sort((a, b) => direction * (b.y - a.y))[0];
            return new Quaternion().setFromUnitVectors(up, new Vector3(0, direction, 0)).multiply(rotation);
        });
        const clearance = DIE_RADIUS + .02;
        const positions = last.positions.map((p, i) => new Vector3(Math.max(-width / 2 + clearance, Math.min(width / 2 - clearance, p.x)), shapes[i].height,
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
    return { frames, orientations: values.map((value, i) => orientResult(last.rotations[i], value, sides?.[i] ?? 20)), width, depth };
}
