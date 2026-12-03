/**
 * Level-up resolution rules: validates XP, ASI choices, HP gain (fixed or rolled),
 * spell slot upgrades, new spell learning, and persists the updated character.
 *
 * Used by both the DM `level_up` action and the REST `POST /api/characters/:id/level-up`
 * endpoint so chat-driven and UI-driven leveling follow the exact same rules.
 */
import { lifeDomainAlwaysPrepared, maxPreparedSpells, proficiencyBonus } from '../class-features';
import type { GameDB } from '../db';
import { roll } from '../dice';
import {
    canLevelUp, describeLevelGains, fixedHitDieValue, hitDieSize, isAsiLevel,
    MAX_LEVEL, maxSpellLevelForClass, spellSlotsForLevel, xpForNextLevel,
    type SlotChange,
} from '../progression';
import { findSpellByName, getSpell, listSpells } from '../srd';
import type { Ability, Character, CharacterStats, SpellSlotLevel, SpellSlotState } from '../types';
import { abilityModifier, calculateHpMax, CLASS_ABILITY_PRIORITY, getDefaultSpellState } from './character';

const ABILITIES: readonly Ability[] = ['str', 'dex', 'con', 'int', 'wis', 'cha'];
const PREPARED_CASTERS = new Set(['cleric', 'druid', 'paladin']);

export interface LevelUpOptions {
    /** 'average' (5e fixed: floor(die/2)+1 + CON) or 'roll' (1d<die> + CON). Defaults to 'average'. */
    hpMethod?: 'average' | 'roll';
    /** Ability score increases on ASI levels (total must equal 2, scores capped at 20). */
    abilityIncreases?: Partial<Record<Ability, number>>;
    /** Optional SRD spell names/indices to learn (validated against class and unlocked spell levels). */
    newSpells?: string[];
    /** Optional SRD cantrip names/indices to learn (validated against class). */
    newCantrips?: string[];
    /** Automatically allocate ASI points using class ability priority when omitted (for AI allies). */
    autoAsi?: boolean;
    /** Skip the XP threshold check (tests / special overrides). Default false. */
    ignoreXp?: boolean;
}

export interface LevelUpSummary {
    characterName: string;
    charClass: string | null;
    fromLevel: number;
    toLevel: number;
    hpMethod: 'average' | 'roll';
    hpDie: number;
    hpRoll?: number;
    conMod: number;
    retroactiveHp: number;
    hpGained: number;
    hpMax: number;
    hpCurrent: number;
    proficiencyBonus: number;
    proficiencyIncreased: boolean;
    asiApplied?: Partial<Record<Ability, number>>;
    acChange?: { from: number; to: number };
    newFeatures: string[];
    scalingNotes: string[];
    slotChanges: SlotChange[];
    spellsLearned: string[];
    cantripsLearned: string[];
    xp: number;
    nextLevelXp: number | null;
    canLevelUpAgain: boolean;
}

export type LevelUpOutcome =
    | { ok: true; character: Character; summary: LevelUpSummary; text: string }
    | { ok: false; error: string };

function formatStatsLine(stats: CharacterStats): string {
    return ABILITIES.map(a => `${a.toUpperCase()} ${stats[a]}`).join(', ');
}

function autoPickAsi(charClass: string | null, stats: CharacterStats): Partial<Record<Ability, number>> {
    const order = CLASS_ABILITY_PRIORITY[(charClass ?? '').trim().toLowerCase()] ?? ['str', 'dex', 'con', 'int', 'wis', 'cha'];
    const result: Partial<Record<Ability, number>> = {};
    const working = { ...stats };
    let remaining = 2;

    // Spend points on highest-priority abilities that are still below 20.
    for (const ability of order) {
        while (remaining > 0 && working[ability] < 20) {
            working[ability] += 1;
            result[ability] = (result[ability] ?? 0) + 1;
            remaining -= 1;
        }
        if (remaining === 0) break;
    }
    return result;
}

function validateAsi(
    raw: Partial<Record<Ability, number>>,
    stats: CharacterStats,
): { ok: true; cleaned: Partial<Record<Ability, number>> } | { ok: false; error: string } {
    const cleaned: Partial<Record<Ability, number>> = {};
    let total = 0;

    for (const [k, v] of Object.entries(raw)) {
        const key = k.toLowerCase() as Ability;
        if (!ABILITIES.includes(key)) {
            return { ok: false, error: `Unknown ability "${k}". Valid abilities: STR, DEX, CON, INT, WIS, CHA.` };
        }
        if (v == null || v === 0) continue;
        if (!Number.isInteger(v) || v < 1 || v > 2) {
            return { ok: false, error: `Ability increase for ${key.toUpperCase()} must be 1 or 2.` };
        }
        if (stats[key] + v > 20) {
            return { ok: false, error: `Can't raise ${key.toUpperCase()} from ${stats[key]} by +${v} (ability scores cap at 20).` };
        }
        cleaned[key] = v;
        total += v;
    }

    // Check if character is nearly maxed across all abilities (edge case: <2 points of headroom total).
    const maxPossible = ABILITIES.reduce((sum, a) => sum + Math.max(0, 20 - stats[a]), 0);
    const expected = Math.min(2, maxPossible);
    if (total !== expected) {
        return {
            ok: false,
            error: `Ability Score Improvement requires exactly +${expected} total point${expected === 1 ? '' : 's'} (+2 to one ability or +1 to two, max 20). Got +${total}.`,
        };
    }

    return { ok: true, cleaned };
}

function upgradeSpellState(
    char: Character,
    fromLevel: number,
    toLevel: number,
    stats: CharacterStats | null,
    newSpellsInput?: string[],
    newCantripsInput?: string[],
): { ok: true; spellState: SpellSlotState | undefined; spellsLearned: string[]; cantripsLearned: string[] } | { ok: false; error: string } {
    const cls = (char.class ?? '').trim().toLowerCase();
    const newSlotTable = spellSlotsForLevel(cls, toLevel);
    const maxSpellLvl = maxSpellLevelForClass(cls, toLevel);

    if (!newSlotTable) {
        if (newSpellsInput?.length || newCantripsInput?.length) {
            return { ok: false, error: `${char.name} (${char.class || 'no class'}) doesn't have spellcasting at level ${toLevel}.` };
        }
        return { ok: true, spellState: undefined, spellsLearned: [], cantripsLearned: [] };
    }

    const oldMaxSpellLvl = maxSpellLevelForClass(cls, fromLevel);
    const spellsLearned: string[] = [];
    const cantripsLearned: string[] = [];

    let state: SpellSlotState;
    if (!char.spell_state) {
        // Newly unlocked spellcasting (e.g. Paladin/Ranger reaching level 2).
        const initial = getDefaultSpellState(cls, toLevel, stats);
        state = initial
            ? {
                slots: { ...initial.slots },
                knownSpells: [...initial.knownSpells],
                preparedSpells: [...initial.preparedSpells],
                cantrips: [...initial.cantrips],
            }
            : { slots: {}, knownSpells: [], preparedSpells: [], cantrips: [] };
        for (const idx of state.knownSpells) spellsLearned.push(idx);
        for (const idx of state.cantrips) cantripsLearned.push(idx);
    } else {
        const prev = char.spell_state;
        const slots: Record<number, SpellSlotLevel> = {};

        // For Warlock, Pact Magic slots jump to a higher slot level; preserve spent slot count cleanly.
        const warlockPrevUsed = cls === 'warlock'
            ? Object.values(prev.slots).reduce((sum, s) => sum + (s.used ?? 0), 0)
            : 0;

        for (const [lvlStr, max] of Object.entries(newSlotTable)) {
            const lvl = Number(lvlStr);
            const prevUsed = cls === 'warlock' ? warlockPrevUsed : (prev.slots[lvl]?.used ?? 0);
            slots[lvl] = { max, used: Math.min(max, prevUsed) };
        }

        state = {
            slots,
            knownSpells: [...prev.knownSpells],
            preparedSpells: [...prev.preparedSpells],
            cantrips: [...prev.cantrips],
        };
    }

    const prepCap = maxPreparedSpells(cls, toLevel, stats);
    const alwaysPrep = new Set(lifeDomainAlwaysPrepared(cls, toLevel));
    for (const domainSpell of alwaysPrep) {
        if (!state.knownSpells.includes(domainSpell)) {
            state.knownSpells.push(domainSpell);
            spellsLearned.push(domainSpell);
        }
        if (!state.preparedSpells.includes(domainSpell)) state.preparedSpells.push(domainSpell);
    }

    const tryAutoPrepare = (spellIdx: string) => {
        if (state.preparedSpells.includes(spellIdx)) return;
        if (prepCap == null) {
            state.preparedSpells.push(spellIdx);
            return;
        }
        const nonDomainCount = state.preparedSpells.filter(s => !alwaysPrep.has(s)).length;
        if (alwaysPrep.has(spellIdx) || nonDomainCount < prepCap) {
            state.preparedSpells.push(spellIdx);
        }
    };

    // Apply explicitly requested spells
    if (newSpellsInput?.length) {
        for (const raw of newSpellsInput) {
            const spell = findSpellByName(raw);
            if (!spell) return { ok: false, error: `Unknown spell "${raw}".` };
            if (spell.level === 0) return { ok: false, error: `"${spell.name}" is a cantrip — pass it in new_cantrips instead.` };
            if (!spell.classes.includes(cls)) {
                return { ok: false, error: `"${spell.name}" is not on the ${char.class} spell list.` };
            }
            if (spell.level > maxSpellLvl) {
                return { ok: false, error: `${char.name} can only cast up to level-${maxSpellLvl} spells at level ${toLevel} ("${spell.name}" is level ${spell.level}).` };
            }
            if (!state.knownSpells.includes(spell.index)) {
                state.knownSpells.push(spell.index);
                tryAutoPrepare(spell.index);
                spellsLearned.push(spell.index);
            }
        }
    } else if (char.spell_state && cls === 'wizard') {
        // 5e SRD Wizard: add 2 wizard spells to your spellbook on every level-up (highest unlocked level first).
        const candidates = listSpells({ className: 'wizard' })
            .filter(s => s.level >= 1 && s.level <= maxSpellLvl && !state.knownSpells.includes(s.index))
            .sort((a, b) => b.level - a.level);
        for (const spell of candidates.slice(0, 2)) {
            state.knownSpells.push(spell.index);
            tryAutoPrepare(spell.index);
            spellsLearned.push(spell.index);
        }
    } else if (char.spell_state && maxSpellLvl > oldMaxSpellLvl) {
        // Unlocked a new spell level and no explicit choices were given: grant newly available SRD spells.
        const unlocked = listSpells({ className: cls, level: maxSpellLvl })
            .filter(s => !state.knownSpells.includes(s.index));
        const toGrant = PREPARED_CASTERS.has(cls) ? unlocked : unlocked.slice(0, 2);
        for (const spell of toGrant) {
            state.knownSpells.push(spell.index);
            tryAutoPrepare(spell.index);
            spellsLearned.push(spell.index);
        }
    }

    // Apply explicitly requested cantrips
    if (newCantripsInput?.length) {
        for (const raw of newCantripsInput) {
            const spell = findSpellByName(raw);
            if (!spell) return { ok: false, error: `Unknown cantrip "${raw}".` };
            if (spell.level !== 0) return { ok: false, error: `"${spell.name}" is a level ${spell.level} spell, not a cantrip.` };
            if (!spell.classes.includes(cls)) {
                return { ok: false, error: `"${spell.name}" is not on the ${char.class} cantrip list.` };
            }
            if (!state.cantrips.includes(spell.index)) {
                state.cantrips.push(spell.index);
                cantripsLearned.push(spell.index);
            }
        }
    } else if (char.spell_state && toLevel === 4) {
        if (cls === 'cleric' && !state.cantrips.includes('spare-the-dying')) {
            state.cantrips.push('spare-the-dying');
            cantripsLearned.push('spare-the-dying');
        } else if (cls === 'wizard') {
            const nextCantrip = listSpells({ className: 'wizard', level: 0 })
                .find(s => !state.cantrips.includes(s.index));
            if (nextCantrip) {
                state.cantrips.push(nextCantrip.index);
                cantripsLearned.push(nextCantrip.index);
            }
        }
    }

    return { ok: true, spellState: state, spellsLearned, cantripsLearned };
}

function spellDisplayName(index: string): string {
    return getSpell(index)?.name ?? index;
}

/** Format a LevelUpSummary into clear, human- and DM-readable text. */
export function formatLevelUpSummary(s: LevelUpSummary): string {
    const cls = s.charClass ? ` ${s.charClass[0].toUpperCase()}${s.charClass.slice(1)}` : '';
    const lines: string[] = [
        `**${s.characterName}** leveled up to **Level ${s.toLevel}${cls}**! (Level ${s.fromLevel} → ${s.toLevel})`,
    ];

    const conStr = s.conMod >= 0 ? `+${s.conMod}` : `${s.conMod}`;
    const hpSource = s.hpMethod === 'roll'
        ? `rolled 1d${s.hpDie} (${s.hpRoll}) ${conStr} CON`
        : `fixed d${s.hpDie} avg (${Math.floor(s.hpDie / 2) + 1}) ${conStr} CON`;
    const retro = s.retroactiveHp > 0 ? ` + ${s.retroactiveHp} retroactive CON HP` : '';
    lines.push(`- **HP:** +${s.hpGained} (${hpSource}${retro}) → **${s.hpCurrent}/${s.hpMax} HP** (+1 hit die, now ${s.toLevel}d${s.hpDie})`);

    if (s.proficiencyIncreased) {
        lines.push(`- **Proficiency Bonus:** +${s.proficiencyBonus - 1} → **+${s.proficiencyBonus}**`);
    }

    if (s.asiApplied && Object.keys(s.asiApplied).length > 0) {
        const changes = Object.entries(s.asiApplied)
            .map(([k, v]) => `${k.toUpperCase()} +${v}`)
            .join(', ');
        lines.push(`- **Ability Score Improvement:** ${changes}`);
    }

    if (s.acChange) {
        lines.push(`- **Armor Class:** ${s.acChange.from} → **${s.acChange.to}**`);
    }

    if (s.newFeatures.length > 0) {
        lines.push(`- **New Features:** ${s.newFeatures.join(', ')}`);
    }

    if (s.scalingNotes.length > 0) {
        lines.push(`- **Upgrades:** ${s.scalingNotes.join('; ')}`);
    }

    if (s.slotChanges.length > 0) {
        const slotText = s.slotChanges
            .map(c => (c.from === 0 ? `Lv ${c.spellLevel}: ${c.to} new` : `Lv ${c.spellLevel}: ${c.from} → ${c.to}`))
            .join(', ');
        lines.push(`- **Spell Slots:** ${slotText}`);
    }

    if (s.spellsLearned.length > 0) {
        lines.push(`- **Spells Learned:** ${s.spellsLearned.map(spellDisplayName).join(', ')}`);
    }

    if (s.cantripsLearned.length > 0) {
        lines.push(`- **Cantrips Learned:** ${s.cantripsLearned.map(spellDisplayName).join(', ')}`);
    }

    if (s.nextLevelXp != null) {
        const ready = s.canLevelUpAgain ? ` — **ready for level ${s.toLevel + 1} too!**` : '';
        lines.push(`- **XP:** ${s.xp}/${s.nextLevelXp}${ready}`);
    } else {
        lines.push(`- **XP:** ${s.xp} (max level reached)`);
    }

    return lines.join('\n');
}

/**
 * Advance a character by one level, applying 5e SRD HP, ASI, feature, and
 * spell slot rules and saving the updated character to the database.
 */
export function applyLevelUp(
    db: GameDB,
    characterId: string,
    options: LevelUpOptions = {},
): LevelUpOutcome {
    const char = db.getCharacter(characterId);
    if (!char) return { ok: false, error: `Character "${characterId}" not found.` };
    if (char.died_at != null) {
        return { ok: false, error: `${char.name} is dead and can't level up. Only a revivify spell brings them back.` };
    }

    const fromLevel = Math.max(1, char.level || 1);
    if (fromLevel >= MAX_LEVEL) {
        return { ok: false, error: `${char.name} is already at max level (${MAX_LEVEL}).` };
    }

    const nextThreshold = xpForNextLevel(fromLevel)!;
    if (!options.ignoreXp && (char.xp ?? 0) < nextThreshold) {
        const needed = nextThreshold - (char.xp ?? 0);
        return {
            ok: false,
            error: `${char.name} doesn't have enough XP to reach level ${fromLevel + 1} (${char.xp ?? 0}/${nextThreshold} XP; needs ${needed} more XP). Use award_xp first if a quest or milestone reward is due.`,
        };
    }

    const toLevel = fromLevel + 1;
    const hpMethod = options.hpMethod ?? 'average';
    const asiLevel = isAsiLevel(char.class, toLevel);
    const baseStats: CharacterStats = char.stats
        ? { ...char.stats }
        : { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 };

    let asiApplied: Partial<Record<Ability, number>> | undefined;
    const newStats: CharacterStats = { ...baseStats };

    if (asiLevel) {
        if (options.abilityIncreases && Object.keys(options.abilityIncreases).length > 0) {
            const validated = validateAsi(options.abilityIncreases, baseStats);
            if (!validated.ok) return validated;
            asiApplied = validated.cleaned;
        } else if (options.autoAsi) {
            asiApplied = autoPickAsi(char.class, baseStats);
        } else if (char.stats) {
            return {
                ok: false,
                error: `Level ${toLevel} grants an Ability Score Improvement (+2 to one ability or +1 to two, max 20). Current scores for ${char.name}: ${formatStatsLine(baseStats)}. Ask ${char.name}'s player which ability score(s) to increase, then call level_up with ability_increases.`,
            };
        }
        if (asiApplied) {
            for (const [k, v] of Object.entries(asiApplied)) {
                newStats[k as Ability] += v ?? 0;
            }
        }
    } else if (options.abilityIncreases && Object.keys(options.abilityIncreases).length > 0) {
        return {
            ok: false,
            error: `Level ${toLevel} doesn't grant an Ability Score Improvement for ${char.class || 'this class'}. Call level_up without ability_increases.`,
        };
    }

    // Spell upgrades (validate before rolling dice or writing to DB)
    const spellUpgrade = upgradeSpellState(char, fromLevel, toLevel, newStats, options.newSpells, options.newCantrips);
    if (!spellUpgrade.ok) return spellUpgrade;

    // HP calculation
    const hpDie = hitDieSize(char.class);
    const oldConMod = char.stats ? abilityModifier(char.stats.con) : 0;
    const newConMod = char.stats || asiApplied ? abilityModifier(newStats.con) : 0;
    const retroactiveHp = Math.max(0, newConMod - oldConMod) * fromLevel;

    let hpRoll: number | undefined;
    let levelHp: number;
    if (hpMethod === 'roll') {
        const r = roll(`1d${hpDie}`, `${char.name} level ${toLevel} HP`);
        hpRoll = r.total;
        levelHp = Math.max(1, r.total + newConMod);
    } else {
        levelHp = Math.max(1, fixedHitDieValue(char.class) + newConMod);
    }

    const hpGained = levelHp + retroactiveHp;
    const oldHpMax = char.hp_max ?? calculateHpMax(char.class, fromLevel, char.stats);
    const oldHpCurrent = char.hp_current ?? oldHpMax;
    const newHpMax = oldHpMax + hpGained;
    const newHpCurrent = Math.min(newHpMax, oldHpCurrent + hpGained);

    const oldAc = char.ac;
    const updated = db.updateCharacter(char.id, {
        level: toLevel,
        stats: char.stats || asiApplied ? newStats : undefined,
        hp_max: newHpMax,
        hp_current: newHpCurrent,
        spell_state: spellUpgrade.spellState,
    });
    if (!updated) return { ok: false, error: `Failed to save level up for ${char.name}.` };

    const gains = describeLevelGains(char.class, fromLevel, toLevel);
    const acChange = oldAc != null && updated.ac != null && updated.ac !== oldAc
        ? { from: oldAc, to: updated.ac }
        : undefined;
    const nextLevelXp = xpForNextLevel(toLevel);

    const summary: LevelUpSummary = {
        characterName: updated.name,
        charClass: updated.class,
        fromLevel,
        toLevel,
        hpMethod,
        hpDie,
        hpRoll,
        conMod: newConMod,
        retroactiveHp,
        hpGained,
        hpMax: newHpMax,
        hpCurrent: newHpCurrent,
        proficiencyBonus: proficiencyBonus(toLevel),
        proficiencyIncreased: gains.proficiencyChange !== null,
        asiApplied,
        acChange,
        newFeatures: gains.newFeatures.map(f => f.name),
        scalingNotes: gains.scalingNotes,
        slotChanges: gains.slotChanges,
        spellsLearned: spellUpgrade.spellsLearned,
        cantripsLearned: spellUpgrade.cantripsLearned,
        xp: updated.xp,
        nextLevelXp,
        canLevelUpAgain: canLevelUp(toLevel, updated.xp),
    };

    return {
        ok: true,
        character: updated,
        summary,
        text: formatLevelUpSummary(summary),
    };
}
