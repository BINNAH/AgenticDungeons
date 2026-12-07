import { afterEach, expect, it, vi } from 'vitest';
import { OrthographicCamera, Quaternion, Vector3 } from 'three';
import { centeredDice, DICE_REVEAL_SCALE, diceRevealScale, DIE_RADIUS, faces, normals, numbers, orientResult, simulateThrow, vertices } from '../src/dice/physics';
import { clearThrow, finishDice, initiativeThrowKey, minimizeDice, minimizeRollPrompt, mountDicePresentation, presentDice, promptForTool, rememberThrow, resetDice, throwForTool, useDiceTray, useRollPrompt } from '../src/dice/presentation';
import { eventRoll, initiativeDiceRoll, skillRoll } from '../src/dice/rolls';
import type { ThrowGesture } from '../src/dice/gesture';

afterEach(() => { resetDice(); vi.useRealTimers(); });
const random = (seed: number) => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);

it('reopens only the matching pending roll and carries closing during the server wait into playback', () => {
    const prompt = { name: 'Aria', label: 'Perception', dice: '1d20 +2', eyebrow: '', minimized: false };
    rememberThrow('check', undefined, prompt);
    minimizeRollPrompt('check', true);
    expect(useRollPrompt.getState().minimizedKey).toBe('check');
    expect(promptForTool('check')?.minimized).toBe(true);
    minimizeRollPrompt('older-check', false);
    expect(useRollPrompt.getState().minimizedKey).toBe('check');
    const presentation = presentDice({ who: 'Aria', label: 'Perception', values: [16], kept: 0 }, undefined, { prompt: promptForTool('check') });
    expect(useDiceTray.getState().minimized).toBe(true);
    presentation.cancel();
    minimizeRollPrompt('check', false);
    expect(useRollPrompt.getState().minimizedKey).toBeNull();
    expect(promptForTool('check')?.minimized).toBe(false);
    minimizeRollPrompt('check', true);
    resetDice();
    expect(useRollPrompt.getState().minimizedKey).toBeNull();
});

it('enlarges and centers all result faces square to the camera with upright numerals and no floor or dice overlap', () => {
    const camera = new OrthographicCamera();
    camera.position.set(0, 12, 6); camera.lookAt(0, .3, 0);
    const forward = camera.getWorldDirection(new Vector3()).negate();
    const screenUp = new Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
    expect(DICE_REVEAL_SCALE).toBeGreaterThanOrEqual(2);
    for (let value = 1; value <= 20; value++) {
        for (const values of [[value], [value, 21 - value]]) {
            const scale = diceRevealScale(values.length);
            const centered = centeredDice(values, camera.quaternion);
            expect(centered.positions.reduce((x, p) => x + p.x, 0)).toBeCloseTo(0);
            if (values.length === 2) expect(centered.positions[0].distanceTo(centered.positions[1])).toBeGreaterThan(DIE_RADIUS * scale * 2);
            const recording = simulateThrow(values, 6, random(value));
            values.forEach((result, i) => {
                const face = numbers.indexOf(result);
                const normal = normals[face];
                const up = vertices[faces[face][0]].clone().addScaledVector(normal, -vertices[faces[face][0]].dot(normal)).normalize();
                expect(up.applyQuaternion(centered.rotations[i]).distanceTo(screenUp)).toBeLessThan(.00001);
                expect(normal.clone().applyQuaternion(centered.rotations[i]).dot(forward)).toBeCloseTo(1, 8);
                expect(centered.positions[i].clone().sub(new Vector3(0, .3, 0)).dot(screenUp)).toBeCloseTo(0, 8);
                const rotation = recording.frames.at(-1)!.rotations[i].clone().multiply(recording.orientations[i]);
                for (const t of [0, .25, .5, .75, 1]) {
                    expect(normal.clone().applyQuaternion(rotation.clone().slerp(centered.rotations[i], t)).dot(forward)).toBeGreaterThan(.85);
                }
                for (const vertex of vertices) {
                    const point = vertex.clone().applyQuaternion(centered.rotations[i]).multiplyScalar(scale).add(centered.positions[i]);
                    expect(point.y).toBeGreaterThan(0);
                    expect(Math.abs(point.x)).toBeLessThan(values.length === 1 ? 2.5 : 4.2);
                }
            });
        }
    }
});

it('makes swipe direction and power change the physical trajectory', () => {
    const gesture: ThrowGesture = { origin: { x: .5, y: .5 }, direction: { x: 1, y: 0 }, power: .2, spin: 0 };
    const gentle = simulateThrow([13], 12, random(1), gesture);
    const strong = simulateThrow([13], 12, random(1), { ...gesture, power: 1 });
    const left = simulateThrow([13], 12, random(1), { ...gesture, direction: { x: -1, y: 0 } });
    const down = simulateThrow([13], 12, random(1), { ...gesture, direction: { x: 0, y: 1 } });
    expect(gentle.frames[5].positions[0].x).toBeGreaterThan(0);
    expect(strong.frames[5].positions[0].x).toBeGreaterThan(gentle.frames[5].positions[0].x * 2);
    expect(left.frames[5].positions[0].x).toBeLessThan(0);
    expect(down.frames[5].positions[0].z).toBeGreaterThan(0);
    expect(Math.abs(down.frames[5].positions[0].x)).toBeLessThan(.01);
});

it('preserves authoritative faces across gentle, hard, diagonal, and edge-origin swipes', () => {
    for (let value = 1; value <= 20; value++) {
        for (const power of [0, 1]) {
            const values = [value, 21 - value];
            const gesture: ThrowGesture = { origin: { x: value % 2, y: power }, direction: { x: value % 2 ? -1 : 1, y: power ? -1 : 1 }, power, spin: power ? -1 : 1 };
            const recording = simulateThrow(values, 6, random(value), gesture);
            const last = recording.frames.at(-1)!;
            values.forEach((result, i) => {
                const rotation = last.rotations[i].clone().multiply(recording.orientations[i]);
                expect(normals[numbers.indexOf(result)].clone().applyQuaternion(rotation).y).toBeGreaterThan(.98);
                expect(Math.abs(last.positions[i].x)).toBeLessThan(3);
                expect(Math.abs(last.positions[i].z)).toBeLessThan(2.6);
                expect(last.positions[i].y).toBeLessThan(.9);
            });
        }
    }
});

it('remembers a player swipe for its matching tool call until cleared or reset', () => {
    const gesture: ThrowGesture = { origin: { x: .3, y: .7 }, direction: { x: .6, y: -.8 }, power: .75, spin: .2 };
    rememberThrow('tool-1', gesture);
    expect(throwForTool('tool-1')).toEqual(gesture);
    expect(throwForTool('tool-1')).toEqual(gesture);
    expect(throwForTool('tool-2')).toBeUndefined();
    clearThrow('tool-2');
    expect(throwForTool('tool-1')).toEqual(gesture);
    clearThrow('tool-1');
    expect(throwForTool('tool-1')).toBeUndefined();
    rememberThrow('tool-3', gesture);
    resetDice();
    expect(throwForTool('tool-3')).toBeUndefined();
});

it('keeps throw input with its own presentation without modifying the roll', async () => {
    const roll = { who: 'Aria', label: 'Perception', values: [18], kept: 0 };
    const gesture: ThrowGesture = { origin: { x: .25, y: .75 }, direction: { x: 0, y: -1 }, power: .8, spin: .5 };
    const first = presentDice(roll, gesture), second = presentDice(roll);
    const [a, b] = useDiceTray.getState().queue;
    expect(a.gesture).toEqual(gesture);
    expect(a.roll).toBe(roll);
    expect(b.gesture).toBeUndefined();
    resetDice();
    await Promise.all([first.done, second.done]);
});

it('carries the ready layout and minimized state across a button roll without leaking it to another tool', async () => {
    const prompt = { name: 'Aria', label: 'Perception check', reason: 'Look for tracks near the well.', dice: '1d20 +2', check: { dc: 15, modifier: 2 }, eyebrow: 'Your roll', minimized: true };
    rememberThrow('check', undefined, prompt);
    expect(promptForTool('another-check')).toBeUndefined();
    const presentation = presentDice({ who: 'Aria', label: 'Perception', values: [16], kept: 0 }, throwForTool('check'), {
        toolCallId: 'check', prompt: promptForTool('check'),
    });
    expect(useDiceTray.getState().minimized).toBe(true);
    const job = useDiceTray.getState().queue[0];
    expect(job.prompt).toBe(prompt);
    finishDice(job.id);
    await presentation.done;
    clearThrow('check');
    expect(promptForTool('check')).toBeUndefined();
    expect(useDiceTray.getState().last?.prompt).toBe(prompt);
    const next = presentDice({ who: 'Aria', label: 'Perception', values: [9], kept: 0 });
    expect(useDiceTray.getState().last).toBeNull();
    expect(useDiceTray.getState().minimized).toBe(false);
    next.cancel();
});

it('lands all twenty authoritative results on the upper face without changing the die hull or numbering', () => {
    expect(new Set(numbers).size).toBe(20);
    expect(vertices).toHaveLength(12);
    expect(faces).toHaveLength(20);
    for (let value = 1; value <= 20; value++) {
        const recording = simulateThrow([value], 12, random(value));
        const last = recording.frames.at(-1)!;
        const rotation = last.rotations[0].clone().multiply(recording.orientations[0]);
        expect(normals[numbers.indexOf(value)].clone().applyQuaternion(rotation).y).toBeGreaterThan(.98);
        for (const vertex of vertices) {
            const oriented = vertex.clone().applyQuaternion(recording.orientations[0]);
            expect(Math.min(...vertices.map(v => v.distanceTo(oriented)))).toBeLessThan(.00001);
        }
        expect(last.positions[0].y).toBeGreaterThan(.5);
        expect(last.positions[0].y).toBeLessThan(.9);
        expect(recording.frames.some(f => f.impact > 1)).toBe(true);
    }
});

it('keeps both advantage dice correct across repeated throws in a narrow tray', () => {
    for (let seed = 1; seed <= 8; seed++) {
        const recording = simulateThrow([4, 18], 6, random(seed));
        const last = recording.frames.at(-1)!;
        [4, 18].forEach((value, i) => {
            const rotation = last.rotations[i].clone().multiply(recording.orientations[i]);
            expect(normals[numbers.indexOf(value)].clone().applyQuaternion(rotation).y).toBeGreaterThan(.98);
            expect(Math.abs(last.positions[i].x)).toBeLessThan(3);
            expect(Math.abs(last.positions[i].z)).toBeLessThan(2.6);
        });
    }
});

it('keeps opposite faces adding to 21 and maps any settled face to any requested result', () => {
    normals.forEach((normal, i) => {
        const opposite = normals.findIndex(n => n.dot(normal) < -.999);
        expect(numbers[i] + numbers[opposite]).toBe(21);
        const landed = new Quaternion().setFromUnitVectors(normal, normal.clone().set(0, 1, 0));
        for (const value of numbers) {
            const rotation = landed.clone().multiply(orientResult(landed, value));
            expect(normals[numbers.indexOf(value)].clone().applyQuaternion(rotation).y).toBeCloseTo(1, 6);
        }
    });
});

it('reads the real advantage dice and preserves engine success independently of natural twenties', () => {
    const result = skillRoll('**Aria** — athletics check (DC 25)\nd20 advantage (Rage): [4, 20] → 20 +2 = **22** vs DC 25\n**FAIL**');
    expect(result).toMatchObject({ values: [4, 20], kept: 1, modifier: 2, total: 22, success: false, advantage: 'Rage' });
    expect(skillRoll('**Aria** — perception check (DC 13)\nd20: 18 +1 = **19** vs DC 13\n**PASS**')).toMatchObject({ values: [18], total: 19, success: true });
    expect(skillRoll('Canceled')).toBeNull();
    expect(skillRoll('**Aria** — perception check (DC 13)\nd20: 99 +1 = **100** vs DC 13\n**PASS**')).toBeNull();
});

it('uses engine attack/save results and never manufactures a missing death save or damage die', () => {
    expect(eventRoll({ type: 'attack', attacker: 'Aria', target: 'Goblin', roll: 19, modifier: 2, total: 21, ac: 12, hit: true }))
        .toMatchObject({ values: [19], total: 21, outcome: 'Hit' });
    expect(eventRoll({ type: 'save', target: 'Aria', ability: 'dex', roll: 6, modifier: 2, total: 8, dc: 13, saved: false }))
        .toMatchObject({ values: [6], outcome: 'Failed save' });
    expect(eventRoll({ type: 'attack', attacker: 'Aria', target: 'Goblin', roll: 2, modifier: 3, total: 5, ac: 12, hit: false, rolls: [19, 2], rollMode: 'disadvantage' }))
        .toMatchObject({ values: [19, 2], kept: 1, rollMode: 'disadvantage' });
    expect(eventRoll({ type: 'death_save', characterId: 'a', name: 'Aria', result: 'fail' })).toBeNull();
    expect(eventRoll({ type: 'damage', attacker: 'Aria', target: 'Goblin', amount: 9, formula: '2d6', hp: 1, hp_max: 10 })).toBeNull();
});

it('releases each presentation exactly once on skip, cancellation, reset, or timeout', async () => {
    vi.useFakeTimers();
    const roll = { who: 'Aria', label: 'Perception', values: [18], kept: 0 };
    const first = presentDice(roll), second = presentDice(roll);
    const done = vi.fn(); void first.done.then(done);
    const id = useDiceTray.getState().queue[0].id;
    finishDice(id); first.cancel();
    await first.done;
    expect(done).toHaveBeenCalledTimes(1);
    expect(useDiceTray.getState().queue).toHaveLength(1);
    resetDice(); await second.done;
    const third = presentDice(roll);
    await vi.advanceTimersByTimeAsync(15_000); await third.done;
    expect(useDiceTray.getState().queue).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
});

it('allows a mounted roll to pause indefinitely and restores recovery if its view disappears', async () => {
    vi.useFakeTimers();
    const presentation = presentDice({ who: 'Aria', label: 'Perception', values: [18], kept: 0 });
    const job = useDiceTray.getState().queue[0];
    const unmount = mountDicePresentation(job.id);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(useDiceTray.getState().queue).toEqual([job]);
    unmount();
    // React StrictMode may mount the same reader again immediately.
    const unmountAgain = mountDicePresentation(job.id);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(useDiceTray.getState().queue).toEqual([job]);
    unmountAgain();
    await vi.advanceTimersByTimeAsync(15_000);
    await presentation.done;
    expect(useDiceTray.getState().queue).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
});

it('completes the dice motion while retaining the same landed presentation until it is dismissed', async () => {
    vi.useFakeTimers();
    const presentation = presentDice({ who: 'Aria', label: 'Perception', values: [18], kept: 0 });
    const job = useDiceTray.getState().queue[0];
    finishDice(job.id);
    await presentation.done;
    expect(useDiceTray.getState().queue).toEqual([]);
    expect(useDiceTray.getState().last).toBe(job);
    // The player's effect cleans up after the dice land; this must not hide the tray.
    presentation.cancel();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(useDiceTray.getState().last).toBe(job);
    expect(useDiceTray.getState().minimized).toBe(false);
    minimizeDice(true);
    expect(useDiceTray.getState()).toMatchObject({ minimized: true, last: job, queue: [] });
    minimizeDice(false);
    expect(useDiceTray.getState().last).toBe(job);
    expect(vi.getTimerCount()).toBe(0);
});

it('opens the next roll after minimization and clears retained dice when leaving the session', async () => {
    const roll = { who: 'Aria', label: 'Perception', values: [18], kept: 0 };
    const first = presentDice(roll);
    const job = useDiceTray.getState().queue[0];
    finishDice(job.id); await first.done;
    minimizeDice(true);
    const second = presentDice({ ...roll, values: [1] });
    expect(useDiceTray.getState().minimized).toBe(false);
    expect(useDiceTray.getState().queue[0].roll.values).toEqual([1]);
    resetDice(); await second.done;
    expect(useDiceTray.getState()).toEqual({ queue: [], last: null, minimized: false, handoffId: null, revealedRolls: [] });
});

it('builds validated 3D initiative dice rolls and preserves initiative tray metadata', async () => {
    expect(initiativeThrowKey('init-1', 'aria')).toBe('initiative:init-1:aria');
    expect(initiativeDiceRoll({ characterId: 'a', name: 'Aria', characterType: 'pc', playerId: 'alice' })).toBeNull();
    const roll = initiativeDiceRoll(
        { characterId: 'a', name: 'Aria', modifier: 3, characterType: 'pc', playerId: 'alice', diceAppearance: { color: 'emerald', background: 'forest' },
            result: { name: 'Aria', characterType: 'pc', roll: 18, modifier: 3, total: 21 } },
    );
    expect(roll).toEqual({
        who: 'Aria', label: 'Initiative', values: [18], kept: 0, modifier: 3, total: 21,
        appearance: { color: 'emerald', background: 'forest' },
    });
    const presentation = presentDice(roll!, undefined, { source: 'initiative', characterId: 'a' });
    expect(useDiceTray.getState().queue[0]).toMatchObject({ source: 'initiative', characterId: 'a', roll });
    resetDice();
    await presentation.done;
});
