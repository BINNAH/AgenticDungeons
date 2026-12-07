import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { OrthographicCamera, Quaternion, Vector3 } from 'three';
import { dieShape } from '../src/dice/shapes';
import { canRenderDice, physicalDice, readyDice } from '../src/dice/dice-types';
import { centeredDice, orientResult, simulateThrow } from '../src/dice/physics';
import { combatDiceRolls, diceNotation, eventRoll } from '../src/dice/rolls';
import { diceSnapshotKey } from '../src/dice/snapshots';
import { RollCardResult } from '../src/dice/RollCardResult';
import { formatBattleRollSummary } from '../src/components/combat/BattleDiceOverlay';
import type { CombatEvent } from '../src/lib/types';

const random = (seed: number) => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);

it.each([
    ['2d4 +2', [4, 4]], ['d6', [6]], ['1d8 + 1d10 + 1d12', [8, 10, 12]],
    ['1d20 +2 advantage', [20, 20]], ['2d20 (disadvantage) -2', [20, 20]],
    ['d20 attack + 2d6 damage on a hit', [20, 6, 6]], ['3 × 1d4 +1 damage', [4, 4, 4]],
    ['1d100', [10, 10]], ['1d3', []], ['21d6', []], ['11d100', []], ['0d6', []], ['+2', []],
] as const)('previews the shapes and counts in %s without rolling', (formula, sides) => {
    expect(readyDice(formula).map(d => d.sides)).toEqual(sides);
    expect(readyDice('1d100').map(d => d.percentile)).toEqual(['tens', 'units']);
});

it.each([4, 6, 8, 10, 12, 20])('d%i has the correct hull and preserves every authoritative face', sides => {
    const shape = dieShape(sides);
    expect(shape.faces).toHaveLength(sides);
    expect([...shape.numbers].sort((a, b) => a - b)).toEqual(Array.from({ length: sides }, (_, i) => i + 1));
    shape.faces.forEach((face, i) => {
        const [a, b, c] = face.map(v => shape.vertices[v]);
        expect(b.clone().sub(a).cross(c.clone().sub(a)).normalize().dot(shape.normals[i])).toBeCloseTo(1);
        for (const vertex of shape.vertices) expect(vertex.dot(shape.normals[i])).toBeLessThanOrEqual(shape.height + .00001);
    });
    const camera = new OrthographicCamera(); camera.position.set(0, 12, 6); camera.lookAt(0, .3, 0);
    for (let value = 1; value <= sides; value++) {
        const recording = simulateThrow([value], 6, random(value), undefined, [sides]);
        const last = recording.frames.at(-1)!;
        const rotation = last.rotations[0].clone().multiply(recording.orientations[0]);
        expect(shape.normals[shape.numbers.indexOf(value)].clone().applyQuaternion(rotation).y).toBeGreaterThan(sides === 4 ? .3 : .98);
        for (const vertex of shape.vertices) {
            const rotated = vertex.clone().applyQuaternion(recording.orientations[0]);
            expect(Math.min(...shape.vertices.map(v => v.distanceTo(rotated)))).toBeLessThan(.00001);
            expect(vertex.clone().applyQuaternion(rotation).add(last.positions[0]).y).toBeGreaterThan(-.03);
        }
        const centered = centeredDice([value], camera.quaternion, [sides]);
        expect(shape.normals[shape.numbers.indexOf(value)].clone().applyQuaternion(centered.rotations[0])
            .dot(camera.getWorldDirection(new Vector3()).negate())).toBeCloseTo(1);
    }
    for (const normal of shape.normals) {
        const landed = new Quaternion().setFromUnitVectors(normal, new Vector3(0, 1, 0));
        for (const value of shape.numbers) {
            const orientation = orientResult(landed, value, sides);
            for (const vertex of shape.vertices) expect(Math.min(...shape.vertices.map(v => v.distanceTo(vertex.clone().applyQuaternion(orientation))))).toBeLessThan(.00001);
        }
    }
});

it('keeps mixed pools readable and expands percentiles without adding game rolls', () => {
    const values = [4, 6, 8, 10, 12, 20, 100];
    expect(canRenderDice(values, values)).toBe(true);
    expect(canRenderDice([7], [6])).toBe(false);
    expect(canRenderDice([3], [3])).toBe(false);
    expect(canRenderDice(Array(21).fill(6), Array(21).fill(6))).toBe(false);
    expect(physicalDice([100, 42], [100, 100], [0, 1]).map(d => [d.value, d.percentile, d.kept]))
        .toEqual([[10, 'tens', true], [10, 'units', true], [4, 'tens', true], [2, 'units', true]]);
    const physical = physicalDice(values, values, values.map((_, i) => i));
    const camera = new OrthographicCamera(); camera.position.set(0, 12, 6); camera.lookAt(0, .3, 0);
    const centered = centeredDice(physical.map(d => d.value), camera.quaternion, physical.map(d => d.sides));
    centered.positions.forEach((p, i) => centered.positions.forEach((q, j) => {
        if (i !== j) expect(p.distanceTo(q)).toBeGreaterThan(2.8);
    }));
    const recording = simulateThrow(physical.map(d => d.value), 12, random(42), undefined, physical.map(d => d.sides));
    expect(recording.frames.at(-1)?.positions).toHaveLength(8);
});

it('reveals recorded damage after a hit, with real mixed faces and applied damage separate from dice totals', () => {
    const attack: CombatEvent = { type: 'attack', attacker: 'Aria', target: 'Goblin', roll: 20, modifier: 3, total: 23, ac: 12, hit: true, crit: true };
    const damage: CombatEvent = { type: 'damage', attacker: 'Aria', target: 'Goblin', amount: 9, formula: '1d6+1d4', hp: 1, hp_max: 10,
        subRolls: [{ natural: 5, modifier: 0, total: 5, formula: '1d6' }, { natural: 1, modifier: 0, total: 1, formula: '1d4' }] };
    const rolls = combatDiceRolls(attack, [attack, damage]);
    expect(rolls.map(r => r.event.type)).toEqual(['attack', 'damage']);
    const roll = rolls[1].roll;
    expect(roll).toMatchObject({ values: [5, 1], sides: [6, 4], keptIndices: [0, 1], total: 6, outcome: '9 damage dealt' });
    expect(diceNotation(roll)).toBe('1d6 + 1d4');
    expect(formatBattleRollSummary(roll, 'outcome')).toEqual({ headline: '6', outcome: '9 damage dealt', breakdown: '1d6 + 1d4 · 5 + 1' });
    expect(combatDiceRolls({ ...attack, hit: false, roll: 1 }, [])).toHaveLength(1);
    const liveAttack = { ...attack, playerRollId: 'attack-roll' };
    const liveDamage = { ...damage, playerRollId: 'damage-roll' };
    expect(combatDiceRolls(liveAttack, [liveAttack, liveDamage], ['attack-roll']).map(r => r.event.type)).toEqual(['damage']);
    expect(combatDiceRolls(liveAttack, [liveAttack, liveDamage], ['attack-roll', 'damage-roll'])).toEqual([]);
    // Saved replays still show both rolls.
    expect(combatDiceRolls(liveAttack, [liveAttack, liveDamage])).toHaveLength(2);
    expect(eventRoll({ ...damage, subRolls: undefined })).toBeNull();
    expect(eventRoll({ ...damage, subRolls: [{ natural: 7, modifier: 0, total: 7, formula: '1d6' }] })).toBeNull();
    const html = renderToStaticMarkup(createElement(RollCardResult, { roll }));
    expect(html).toContain('dice-tray-canvas'); expect(html).not.toContain('Natural 1'); expect(html).not.toContain('is-failure');
    expect(html).toContain('9 damage dealt');
    const rolling = renderToStaticMarkup(createElement(RollCardResult, { roll, animate: true }));
    expect(rolling).toContain('Rolling 1d6 + 1d4'); expect(rolling).not.toContain('9 damage dealt');
    expect(diceSnapshotKey(roll)).not.toBe(diceSnapshotKey({ ...roll, sides: [20, 20] }));
    expect(diceSnapshotKey(roll)).not.toBe(diceSnapshotKey({ ...roll, keptIndices: [0] }));
});
