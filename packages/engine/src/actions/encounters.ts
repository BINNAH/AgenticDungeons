/**
 * Encounter actions: spawn_enemies (SRD monsters by name) and load_encounter
 * (pre-built encounters from encounters.json).
 */
import { Type } from '@sinclair/typebox';
import { randomUUID } from 'node:crypto';
import { findMonsterByName, getMonster, listMonsters } from '../srd';
import type { Enemy } from '../types';
import { defineAction, NO_CAMPAIGN, textResult } from './types';
import encountersData from '../encounters.json' with { type: 'json' };

interface EncounterTemplate {
    name: string;
    description: string;
    enemies: { name: string; hp: number; ac: number; attack_bonus: number; damage: string; cr: number; srd_index?: string }[];
}

const encounters = encountersData as Record<string, EncounterTemplate>;

function newEnemyId(): string {
    return `enemy-${randomUUID().slice(0, 8)}`;
}

function enemyLine(e: Enemy): string {
    return `- ${e.name}: HP ${e.hp}, AC ${e.ac}, CR ${e.cr}`;
}

const monsterNames = listMonsters().map(m => m.name).join(', ');
const spawnExample = '{"enemies":[{"name":"Guard","count":2,"display_name":"Millhaven Militia"}]}';
const spawnRetry = `Keep name, count, and display_name as separate fields in each enemies object; name must contain only the SRD statblock name, with no XML markup. Example: ${spawnExample}. Correct the arguments and retry spawn_enemies before narrating anyone arriving.`;

export const spawnEnemies = defineAction({
    name: 'spawn_enemies',
    label: 'Spawn Enemies',
    description: `Add enemies (or improvised hostile NPCs) to the current scene, keeping everyone already present. Only available outside combat. Call this when the story reaches a point where enemies appear — a room with goblins, wolves on the trail, village guards, etc. Use separate name, count, and optional display_name fields. Example: ${spawnExample}. Each successful call adds more enemies; do not repeat a successful call unless more should arrive. Available monsters: ${monsterNames}`,
    parameters: Type.Object({
        enemies: Type.Array(
            Type.Object({
                name: Type.String({ minLength: 1, description: 'Only the SRD statblock name (e.g. "Goblin", "Wolf", "Commoner", "Guard", "Thug"); count and display_name are separate fields' }),
                display_name: Type.Optional(Type.String({ description: 'Optional custom name for an improvised NPC (e.g. "Farmer Garrett", "Millhaven Militia")' })),
                count: Type.Optional(Type.Integer({ minimum: 1, description: 'How many of this monster to add (positive whole number, default 1)' })),
            }),
            { minItems: 1, description: 'List of enemies to add to those already present' },
        ),
    }),
    async execute(ctx, params) {
        const { db, campaignId } = ctx;
        if (!campaignId) return NO_CAMPAIGN;

        const state = db.loadGameState(campaignId);
        if (state.combat?.active) {
            return textResult("Can't spawn enemies while combat is active. Continue the current fight and wait until combat ends before spawning a new encounter.");
        }

        const entries = params.enemies.map(entry => ({
            ...entry,
            count: entry.count ?? 1,
            monster: entry.name.trim() ? findMonsterByName(entry.name) : undefined,
        }));
        const notFound = entries.filter(entry => !entry.monster).map(entry => entry.name);
        if (!entries.length || notFound.length || entries.some(entry => !Number.isInteger(entry.count) || entry.count < 1)) {
            return textResult([
                'No enemies added; everyone already present is unchanged.',
                ...(notFound.length ? [`Unknown statblock names: ${notFound.map(name => JSON.stringify(name)).join(', ')}. Available: ${monsterNames}.`] : []),
                'Provide at least one enemy with a positive whole-number count (default 1).',
                spawnRetry,
            ].join('\n'), { refused: true });
        }

        const spawned: Enemy[] = [];
        const usedNames = new Set(state.enemies.map(enemy => enemy.name.toLowerCase()));
        for (const entry of entries) {
            const { count, monster } = entry;
            if (!monster) continue; // Every entry was checked before adding any enemies.
            const baseName = entry.display_name?.trim() || monster.name;
            const primaryAction = monster.actions?.[0];
            let number = count > 1 ? 1 : 2;
            for (let i = 0; i < count; i++) {
                let name = count > 1 ? `${baseName} ${number++}` : baseName;
                while (usedNames.has(name.toLowerCase())) name = `${baseName} ${number++}`;
                usedNames.add(name.toLowerCase());
                spawned.push({
                    id: newEnemyId(),
                    name,
                    hp: monster.hit_points,
                    hp_max: monster.hit_points,
                    ac: monster.armor_class,
                    attack_bonus: primaryAction?.attack_bonus ?? 0,
                    damage: primaryAction?.damage_dice ?? '1d4',
                    cr: monster.challenge_rating,
                    srd_index: monster.index,
                });
            }
        }

        state.enemies.push(...spawned);
        db.saveGameState(campaignId, state);

        const lines = [
            `**Added ${spawned.length} enem${spawned.length === 1 ? 'y' : 'ies'}. ${state.enemies.length} enem${state.enemies.length === 1 ? 'y' : 'ies'} now in the scene:**`,
            ...state.enemies.map(enemyLine),
        ];

        return textResult(lines.join('\n'));
    },
});

export const loadEncounter = defineAction({
    name: 'load_encounter',
    label: 'Load Encounter',
    description: `Load a pre-built encounter into the scene. Only available outside combat. Available encounters: ${Object.keys(encounters).join(', ')}. Use "list" to see all options with descriptions.`,
    parameters: Type.Object({
        encounter_id: Type.String({ description: 'Encounter ID (e.g. "goblin_ambush", "skeleton_guard") or "list" to see all' }),
    }),
    async execute(ctx, params) {
        const { db, campaignId } = ctx;
        if (!campaignId) return NO_CAMPAIGN;

        const state = db.loadGameState(campaignId);
        if (state.combat?.active) {
            return textResult("Can't load an encounter while combat is active. Continue the current fight and wait until combat ends before loading a new encounter.");
        }

        const id = params.encounter_id.toLowerCase().replace(/\s+/g, '_');

        if (id === 'list') {
            const lines = Object.entries(encounters).map(([key, enc]) => `- **${key}**: ${enc.name} — ${enc.enemies.map(e => e.name).join(', ')}`);
            return textResult('Available encounters:\n' + lines.join('\n'));
        }

        const encounter = encounters[id];
        if (!encounter) return textResult(`Unknown encounter "${id}". Available: ${Object.keys(encounters).join(', ')}`);

        // Prefer SRD stats when the entry links a monster
        const enemies: Enemy[] = encounter.enemies.map((e, i) => {
            const srdMonster = e.srd_index ? getMonster(e.srd_index) : undefined;
            const primaryAction = srdMonster?.actions?.[0];
            const duplicates = encounter.enemies.filter(x => x.name === e.name).length > 1;
            return {
                id: newEnemyId(),
                name: duplicates ? `${e.name} ${i + 1}` : e.name,
                hp: srdMonster?.hit_points ?? e.hp,
                hp_max: srdMonster?.hit_points ?? e.hp,
                ac: srdMonster?.armor_class ?? e.ac,
                attack_bonus: primaryAction?.attack_bonus ?? e.attack_bonus,
                damage: primaryAction?.damage_dice ?? e.damage,
                cr: srdMonster?.challenge_rating ?? e.cr,
                srd_index: e.srd_index ?? srdMonster?.index,
            };
        });

        state.enemies = enemies;
        db.saveGameState(campaignId, state);

        return textResult([
            `**Encounter loaded: ${encounter.name}**`,
            '',
            encounter.description,
            '',
            '**Enemies:**',
            ...enemies.map(enemyLine),
        ].join('\n'));
    },
});
