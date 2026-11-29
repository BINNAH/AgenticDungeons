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

export const spawnEnemies = defineAction({
    name: 'spawn_enemies',
    label: 'Spawn Enemies',
    description: `Place enemies (or improvised hostile NPCs) into the current scene. Only available outside combat. Call this when the story reaches a point where enemies appear — a room with goblins, wolves on the trail, village guards, etc. Use optional display_name to name an improvised NPC (e.g. name: "Commoner", display_name: "Farmer Garrett"). Available monsters: ${monsterNames}`,
    parameters: Type.Object({
        enemies: Type.Array(
            Type.Object({
                name: Type.String({ description: 'SRD statblock name (e.g. "Goblin", "Wolf", "Commoner", "Guard", "Thug")' }),
                display_name: Type.Optional(Type.String({ description: 'Optional custom name for an improvised NPC (e.g. "Farmer Garrett", "Millhaven Militia")' })),
                count: Type.Optional(Type.Number({ description: 'How many of this monster (default 1)' })),
            }),
            { description: 'List of enemies to place in the scene' },
        ),
    }),
    async execute(ctx, params) {
        const { db, campaignId } = ctx;
        if (!campaignId) return NO_CAMPAIGN;

        const state = db.loadGameState(campaignId);
        if (state.combat?.active) {
            return textResult("Can't spawn enemies while combat is active. Continue the current fight and wait until combat ends before spawning a new encounter.");
        }

        const spawned: Enemy[] = [];
        const notFound: string[] = [];

        for (const entry of params.enemies) {
            const count = entry.count ?? 1;
            const monster = findMonsterByName(entry.name);
            if (!monster) {
                notFound.push(entry.name);
                continue;
            }
            const baseName = entry.display_name?.trim() || monster.name;
            const primaryAction = monster.actions?.[0];
            for (let i = 0; i < count; i++) {
                spawned.push({
                    id: newEnemyId(),
                    name: count > 1 ? `${baseName} ${i + 1}` : baseName,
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

        if (spawned.length === 0) {
            return textResult(`No valid monsters found. ${notFound.length ? `Unknown: ${notFound.join(', ')}.` : ''} Available: ${monsterNames}`);
        }

        state.enemies = spawned;
        db.saveGameState(campaignId, state);

        const lines = [
            `**${spawned.length} enem${spawned.length === 1 ? 'y' : 'ies'} in the scene:**`,
            ...spawned.map(enemyLine),
        ];
        if (notFound.length) lines.push(`\n*Unknown monsters (skipped): ${notFound.join(', ')}*`);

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
