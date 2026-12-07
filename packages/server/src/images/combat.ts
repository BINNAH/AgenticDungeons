/** Saved encounter illustrations, selected from resolved engine events. */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import {
    getCampaignTemplate,
    getMonster,
    resolveCampaignAsset,
    type CampaignCharacter,
    type CampaignLocation,
    type CombatEvent,
    type Enemy,
    type GameState,
    type SrdMonster,
} from '@agentic-dungeons/engine';
import { assistantText, completeWith, type LlmBinding } from '../llm';
import type { CombatPicture, PictureProgress } from '../protocol';
import type { SavedCombatPicture, SessionStore } from '../store';
import type { ImageProvider } from './comfyui';
import { stageProgress } from './progress';
import type { ImageQueue } from './queue';

export interface CombatSnapshot {
    state: GameState;
    party: CampaignCharacter[];
    /** Optional PC name who triggered this tool call (placed up front on opening art). */
    instigator?: string;
}

export interface Moment {
    eventIndex: number;
    kind: CombatPicture['kind'];
    caption: string;
    actors: string[];
    allies: string[];
    enemies: string[];
    attacker?: string;
    target?: string;
    spell?: string;
    action: string;
}

const COMBAT_BRIEF_PROMPT = `You are an art director writing a single visual scene prompt for an image generator that paints fantasy tabletop combat illustrations.

Rewrite the structured combat breakdown into ONE vivid, concrete painting description (3-5 sentences, one paragraph).

RULES:
- Show unmistakable visual conflict between the two opposing sides: place the party together on the left or foreground-left and the enemies across an open gap on the right or midground-right, facing and aiming weapons at EACH OTHER — never standing together in a friendly lineup, never looking at the camera.
- Use a dynamic diagonal, three-quarter, or over-the-shoulder combat camera angle with clear separation between allies and foes.
- Give every combatant active, tense battle posture: drawn raised weapons, braced shields, crouched or lunging stances, fierce or snarling expressions.
- Keep each party member's described species, creature form, build, features, attire, and weapons strictly faithful (including non-humanoid heroes like animals, monsters, or constructs — never turn them into humans), so combatants look clearly distinct from one another, and keep enemies visibly hostile (never robed or peaceful unless explicitly described that way).
- Turn setting prose into pure visible environment (rock, moss, torchlight, shadows, props). Omit smells, backstory, mood narration, and literal stamped tracks unless central to the shot.
- Stay strictly faithful to the depicted moment: on an opening standoff, show coiled pre-clash tension before any attacks land (everyone upright and poised, no defeated bodies); on a critical hit, show the mid-clash impact with the target staggering; on a finisher, show the decisive blow dropping the target.
- No character names, game numbers, captions, or negative "do not" phrasing — describe only what IS visually in the frame.
- Output ONLY the paragraph. No preamble, labels, or bullet points.`;

/** Visual cues for classic SRD monsters that image models otherwise mis-style (e.g. robed goblins). */
const MONSTER_VISUAL_CUES: Record<string, string> = {
    goblin: 'scrawny green-skinned goblin with long pointed ears, yellow eyes, and ragged leather scraps',
    hobgoblin: 'tall muscular reddish-skinned hobgoblin soldier in battered iron armor',
    bugbear: 'hulking furry goblinoid brute with wild eyes and jagged fangs',
    kobold: 'small hunched scaly reptilian kobold with a snout and scrappy gear',
    orc: 'hulking tusked green-skinned orc raider in coarse hide and iron',
    gnoll: 'feral hyena-headed gnoll warrior in scavenged armor',
    skeleton: 'animated bleached skeleton warrior in rusted remnants of armor',
    zombie: 'shambling rotting undead zombie with hollow eyes and torn rags',
    bandit: 'rough-looking scowling human bandit in worn leather and cloak',
    cultist: 'sinister hooded cultist in dark tattered vestments',
    wolf: 'snarling gray timber wolf with bared fangs and bristling fur',
    'dire-wolf': 'massive ferocious dire wolf with bared fangs and dark fur',
    'giant-spider': 'giant venomous black cave spider with gleaming eyes and raised fangs',
    'giant-rat': 'snarling oversized sewer rat with bared yellow teeth',
    ogre: 'towering hulking gray-skinned ogre brute in ragged hides',
    troll: 'gaunt towering green-skinned troll with long claws and wicked fangs',
    owlbear: 'ferocious hulking feathered owlbear with hooked beak and sweeping claws',
};

const NON_WEAPON_ACTIONS = /^(multiattack|bite|claw|claws|slam|fist|tentacle|tail|gore|hooves|horns|sting|talons|beak|constrict|web|roar|breath|frightful|swallow|pseudopod|life drain|touch|paralyzing)/i;

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

const IRREGULAR_PLURALS: Record<string, string> = {
    wolf: 'wolves',
    'dire wolf': 'dire wolves',
    elf: 'elves',
    dwarf: 'dwarves',
    thief: 'thieves',
    bandit: 'bandits',
    zombie: 'zombies',
    harpy: 'harpies',
    mummy: 'mummies',
    lizardfolk: 'lizardfolk',
    merfolk: 'merfolk',
};

function stripTrailingNumber(name: string): string {
    return name.trim().replace(/\s+#?\d+$/, '');
}

function articleFor(phrase: string): string {
    return /^[aeiou]/i.test(phrase.trim()) ? `an ${phrase}` : `a ${phrase}`;
}

function countWord(n: number): string {
    return NUMBER_WORDS[n] ?? String(n);
}

function pluralizeNoun(noun: string): string {
    const trimmed = noun.trim();
    const lower = trimmed.toLowerCase();
    if (IRREGULAR_PLURALS[lower]) return IRREGULAR_PLURALS[lower];
    if (/(s|x|z|ch|sh)$/i.test(trimmed)) return `${trimmed}es`;
    if (/[^aeiou]y$/i.test(trimmed)) return `${trimmed.slice(0, -1)}ies`;
    return `${trimmed}s`;
}

const NON_VISUAL_NPC_ROLES = new Set(['quest_giver', 'quest-giver', 'npc', 'ally', 'enemy', 'boss']);

function trimAtWord(text: string, max: number): string {
    const trimmed = text.trim();
    if (trimmed.length <= max) return trimmed;
    const cut = trimmed.slice(0, max);
    const lastSpace = cut.lastIndexOf(' ');
    return (lastSpace > max * 0.5 ? cut.slice(0, lastSpace) : cut).replace(/[,;:\-\s]+$/, '');
}

function compactAppearance(pc: CampaignCharacter): string {
    const expanded = pc.appearance_expanded?.trim();
    if (expanded) {
        const firstSentence = expanded.match(/^[^.!?]+[.!?]?/)?.[0]?.trim() ?? expanded;
        return trimAtWord(firstSentence, 240);
    }
    const raw = pc.appearance?.trim();
    return raw ? trimAtWord(raw, 240) : '';
}

function formatGearLabel(raw: string): string {
    return raw.trim().replace(/[-_]+/g, ' ');
}

function describePc(pc: CampaignCharacter): string {
    const look = compactAppearance(pc);
    const role = [pc.gender, pc.race, pc.class].filter(Boolean).join(' ').trim().toLowerCase() || 'adventurer';
    const gear = pc.inventory?.equipped;
    const gearParts: string[] = [];
    if (gear?.armor) gearParts.push(`wearing ${formatGearLabel(gear.armor)}`);
    if (gear?.weapon && gear?.shield) gearParts.push(`wielding ${articleFor(formatGearLabel(gear.weapon))} and a shield`);
    else if (gear?.weapon) gearParts.push(`wielding ${articleFor(formatGearLabel(gear.weapon))}`);
    else if (gear?.shield) gearParts.push('holding a shield');
    const head = look || articleFor(role);
    return gearParts.length ? `${head}, ${gearParts.join(', ')}` : head;
}

function resolveMonster(
    name: string,
    liveEnemy: Enemy | undefined,
    template: ReturnType<typeof getCampaignTemplate>,
): SrdMonster | undefined {
    if (liveEnemy?.srd_index) {
        const found = getMonster(liveEnemy.srd_index);
        if (found) return found;
    }
    const baseLower = stripTrailingNumber(name).toLowerCase();
    const templateEnemies = template?.locations.flatMap(l => l.encounter?.enemies ?? []) ?? [];
    const matchedTemplate = templateEnemies.find(e => e.name.toLowerCase() === name.toLowerCase())
        ?? templateEnemies.find(e => e.name.toLowerCase() === baseLower);
    if (matchedTemplate?.srd_index) {
        const found = getMonster(matchedTemplate.srd_index);
        if (found) return found;
    }
    const slug = baseLower.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    if (slug) {
        const direct = getMonster(slug);
        if (direct) return direct;
        const firstWord = slug.split('-')[0];
        if (firstWord && firstWord !== slug) {
            const byHead = getMonster(firstWord);
            if (byHead) return byHead;
        }
    }
    return undefined;
}

function monsterGearPhrase(monster: SrdMonster): string {
    const weapons = monster.actions
        .map(a => a.name.trim())
        .filter(n => n && !NON_WEAPON_ACTIONS.test(n))
        .slice(0, 2);
    if (weapons.length === 1) return `armed with a ${weapons[0].toLowerCase()}`;
    if (weapons.length === 2) return `armed with a ${weapons[0].toLowerCase()} and ${weapons[1].toLowerCase()}`;
    const hasNatural = monster.actions.some(a => /^(bite|claw|claws|fang|fangs|gore|talons|beak)/i.test(a.name));
    if (hasNatural) return 'snarling and ready to pounce';
    return 'poised to strike';
}

interface EnemyVisual {
    key: string;
    singular: string;
    plural: string;
    detail: string;
}

function describeEnemyVisual(
    name: string,
    before: CombatSnapshot,
    after: GameState,
    template: ReturnType<typeof getCampaignTemplate>,
): EnemyVisual {
    const pool = [
        ...(after.combat?.enemies ?? []),
        ...(before.state.combat?.enemies ?? []),
        ...(before.state.enemies ?? []),
    ];
    const lower = name.trim().toLowerCase();
    const base = stripTrailingNumber(name);
    const baseLower = base.toLowerCase();
    const liveEnemy = pool.find(e => e.name.toLowerCase() === lower)
        ?? pool.find(e => stripTrailingNumber(e.name).toLowerCase() === baseLower);

    const npc = (liveEnemy?.npcId ? template?.npcs.find(n => n.id === liveEnemy.npcId) : undefined)
        ?? template?.npcs.find(n => n.name.toLowerCase() === lower);
    if (npc) {
        const rawRole = npc.role?.trim().toLowerCase() ?? '';
        const visualRole = rawRole && !NON_VISUAL_NPC_ROLES.has(rawRole)
            ? rawRole.replace(/[_-]+/g, ' ')
            : 'opponent';
        const singular = `hostile ${visualRole}`;
        return {
            key: `npc:${npc.id}`,
            singular,
            plural: pluralizeNoun(singular),
            detail: npc.description.trim(),
        };
    }

    const monster = resolveMonster(name, liveEnemy, template);
    if (monster) {
        const size = monster.size ? monster.size.toLowerCase() : '';
        const species = monster.name.toLowerCase();
        const cue = MONSTER_VISUAL_CUES[monster.index];
        const gear = monsterGearPhrase(monster);
        const singular = [size && size !== 'medium' ? size : '', 'hostile', species].filter(Boolean).join(' ');
        const plural = [size && size !== 'medium' ? size : '', 'hostile', pluralizeNoun(species)].filter(Boolean).join(' ');
        const detail = cue ? `${cue}, ${gear}` : `${monster.type.toLowerCase()}, ${gear}`;
        return { key: `srd:${monster.index}`, singular, plural, detail };
    }

    const label = base || 'hostile creature';
    return {
        key: `raw:${baseLower}`,
        singular: `hostile ${label}`,
        plural: `hostile ${pluralizeNoun(label)}`,
        detail: 'weapons ready and snarling',
    };
}

function formatEnemyGroup(
    names: string[],
    before: CombatSnapshot,
    after: GameState,
    template: ReturnType<typeof getCampaignTemplate>,
): string {
    const groups = new Map<string, { visual: EnemyVisual; count: number }>();
    for (const name of names) {
        const visual = describeEnemyVisual(name, before, after, template);
        const existing = groups.get(visual.key);
        if (existing) existing.count += 1;
        else groups.set(visual.key, { visual, count: 1 });
    }
    return [...groups.values()].map(({ visual, count }) => {
        if (count === 1) return `${articleFor(visual.singular)} (${visual.detail})`;
        return `${countWord(count)} ${visual.plural} (${visual.detail})`;
    }).join('; ');
}

function describeCombatant(
    name: string,
    before: CombatSnapshot,
    after: GameState,
    template: ReturnType<typeof getCampaignTemplate>,
): string {
    const pc = before.party.find(c => c.name.toLowerCase() === name.trim().toLowerCase());
    if (pc) return describePc(pc);
    const visual = describeEnemyVisual(name, before, after, template);
    return `${articleFor(visual.singular)} (${visual.detail})`;
}

function matchingEncounterDescription(
    location: CampaignLocation | undefined,
    enemyNames: string[],
    before: CombatSnapshot,
    after: GameState,
): string | null {
    const encounter = location?.encounter;
    if (!encounter?.description?.trim() || !encounter.enemies.length) return null;
    const pool = [
        ...(after.combat?.enemies ?? []),
        ...(before.state.combat?.enemies ?? []),
        ...(before.state.enemies ?? []),
    ];
    const activeNames = new Set(enemyNames.map(n => stripTrailingNumber(n).toLowerCase()));
    const activeSrd = new Set(
        pool
            .filter(e => activeNames.size === 0 || activeNames.has(stripTrailingNumber(e.name).toLowerCase()))
            .map(e => e.srd_index?.toLowerCase())
            .filter((s): s is string => !!s),
    );
    const matches = encounter.enemies.some(e =>
        activeNames.has(stripTrailingNumber(e.name).toLowerCase())
        || (e.srd_index ? activeSrd.has(e.srd_index.toLowerCase()) : false),
    );
    return matches ? encounter.description.trim() : null;
}

/** One illustration per tool result; an opening takes precedence over highlights. */
export function combatMoment(events: CombatEvent[]): Moment | null {
    const start = events.findIndex(e => e.type === 'combat_start');
    if (start !== -1) {
        const initiative = events.find(e => e.type === 'initiative');
        const entries = initiative?.type === 'initiative' ? initiative.entries : [];
        return {
            eventIndex: start,
            kind: 'opening',
            caption: 'The encounter begins',
            actors: entries.map(e => e.name),
            allies: entries.filter(e => e.characterType !== 'npc').map(e => e.name),
            enemies: entries.filter(e => e.characterType === 'npc').map(e => e.name),
            action: 'The tense standoff just before any attacks land: the opposing sides confront each other across an open gap, weapons drawn and raised, shields up, hostile stances locked on one another.',
        };
    }
    const finisher = events.findIndex(e => e.type === 'damage' && e.killed && e.amount > 0);
    const critical = events.findIndex(e => e.type === 'attack' && e.crit && e.hit);
    const eventIndex = finisher !== -1 ? finisher : critical;
    const event = events[eventIndex];
    if (!event || (event.type !== 'damage' && event.type !== 'attack')) return null;
    const attack = event.type === 'attack' ? event : events.slice(0, eventIndex).reverse()
        .find(e => e.type === 'attack' && e.attacker === event.attacker && e.target === event.target);
    const spell = event.spell ?? (attack?.type === 'attack' ? attack.spell : undefined);
    return {
        eventIndex,
        kind: finisher !== -1 ? 'finisher' : 'critical',
        caption: `${event.attacker} ${finisher !== -1 ? 'defeats' : 'critically hits'} ${event.target}`,
        actors: [event.attacker, event.target],
        allies: [],
        enemies: [],
        attacker: event.attacker,
        target: event.target,
        spell,
        action: `${event.attacker} ${spell ? `casts ${spell} at` : 'strikes'} ${event.target}. `
            + (finisher !== -1
                ? `${event.target} collapses defeated from this decisive finishing blow.`
                : `Show the dramatic impact of a devastating critical hit as ${event.target} staggers back wounded while still fighting.`),
    };
}

/**
 * Structured combat painting prompt with explicit spatial opposition and SRD enemy details.
 * No DM-only notes, hidden encounters, loot, or invented outcomes enter the prompt.
 */
export function combatPrompt(moment: Moment, before: CombatSnapshot, after: GameState): string {
    const template = after.templateId ? getCampaignTemplate(after.templateId) : undefined;
    const location = template?.locations.find(l => l.id === after.currentLocationId);
    const settingLine = location
        ? `Setting: ${location.name} (${location.type}) — ${location.description}`
        : 'Setting: a dark fantasy battlefield.';

    if (moment.kind === 'opening') {
        const init = after.combat?.initiative ?? [];
        const partyNames = moment.allies.length
            ? moment.allies
            : init.filter(e => e.type !== 'npc').map(e => e.name);
        const enemyNames = moment.enemies.length
            ? moment.enemies
            : init.filter(e => e.type === 'npc').map(e => e.name);

        const resolvedPartyNames = partyNames.length ? partyNames : before.party.map(c => c.name);
        const resolvedEnemyNames = enemyNames.length
            ? enemyNames
            : (after.combat?.enemies ?? before.state.enemies ?? []).map(e => e.name);

        const partyDesc = resolvedPartyNames
            .map(name => describeCombatant(name, before, after, template))
            .join('; ') || 'a group of armed fantasy adventurers';
        const enemyDesc = formatEnemyGroup(resolvedEnemyNames, before, after, template)
            || 'hostile monstrous foes';
        const encounterStaging = matchingEncounterDescription(location, resolvedEnemyNames, before, after);

        return [
            'Dramatic fantasy battle illustration, detailed digital painting, dynamic diagonal three-quarter combat angle, cinematic lighting, rich color, wide composition.',
            `Left side of frame (the party, grouped together facing right in battle-ready stances with weapons drawn and shields raised): ${partyDesc}.`,
            `Right side of frame (hostile enemies across an open gap, facing left in menacing confrontation): ${enemyDesc}.`,
            ...(encounterStaging ? [`Enemy positioning: ${encounterStaging}`] : []),
            settingLine,
            `Moment: ${moment.action}`,
            'Composition: Two opposing sides separated across the battlefield, glaring and aiming weapons across the gap at each other, tense coiled energy, combatants facing one another rather than the viewer. No text, numbers, captions, watermark, border, or graphic gore.',
        ].join('\n');
    }

    const attackerName = moment.attacker ?? moment.actors[0] ?? 'the attacker';
    const targetName = moment.target ?? moment.actors[1] ?? 'the target';
    const attackerDesc = describeCombatant(attackerName, before, after, template);
    const targetDesc = describeCombatant(targetName, before, after, template);
    const highlightAction = moment.kind === 'finisher'
        ? `The attacker on the left ${moment.spell ? `unleashes ${moment.spell} into` : 'delivers a decisive finishing blow to'} the target on the right, sending the target collapsing defeated to the ground.`
        : `The attacker on the left ${moment.spell ? `blasts the target on the right with ${moment.spell}` : 'drives a ferocious critical strike into the target on the right'} in mid-clash, sparks and motion blur emphasizing the impact as the wounded target staggers back.`;

    return [
        'Dramatic fantasy combat action painting, tight dynamic diagonal angle, intense motion energy, cinematic lighting, rich color, wide composition.',
        `Attacker (left, lunging forward into the blow): ${attackerDesc}.`,
        `Target (right, reeling from the impact): ${targetDesc}.`,
        settingLine,
        `Moment: ${highlightAction}`,
        'No text, numbers, captions, watermark, border, or graphic gore.',
    ].join('\n');
}

/** Rewrite the structured combat breakdown into one cohesive, painterly visual paragraph. */
export async function writeCombatBrief(llm: LlmBinding, draftPrompt: string): Promise<string> {
    const model = { ...llm.getModel(), reasoning: false };
    const result = await completeWith(
        llm,
        model,
        {
            systemPrompt: COMBAT_BRIEF_PROMPT,
            messages: [{ role: 'user', content: draftPrompt, timestamp: Date.now() }],
        },
        // Plenty of room for models that think first even when asked not to; the brief itself is ~120 tokens.
        { maxTokens: 4000 },
    );
    const text = assistantText(result.content).trim();
    if (!text) throw new Error(`the model wrote no combat brief (${result.errorMessage ?? `stopped: ${result.stopReason}`})`);
    return text;
}

/** Wrap an art-director brief with consistent painterly style framing. */
export function combatPromptFromBrief(brief: string, kind: CombatPicture['kind']): string {
    const style = kind === 'opening'
        ? 'Dramatic fantasy battle illustration, detailed digital painting, dynamic diagonal three-quarter combat angle, cinematic lighting, rich color, wide composition.'
        : 'Dramatic fantasy combat action painting, tight dynamic diagonal angle, intense motion energy, cinematic lighting, rich color, wide composition.';
    return `${style} ${brief.trim()} No text, numbers, captions, watermark, border, or graphic gore.`;
}

interface SharpInstance {
    resize(width: number, height: number, options?: { fit?: 'cover' | 'contain' | 'fill' }): SharpInstance;
    composite(inputs: Array<{ input: Buffer; left: number; top: number }>): SharpInstance;
    png(): SharpInstance;
    toBuffer(): Promise<Buffer>;
}
type SharpFactory = (input: Buffer | { create: { width: number; height: number; channels: 3 | 4; background: { r: number; g: number; b: number } } }) => SharpInstance;

const CONTACT_STRIP_TILE = 384;
const MAX_INDIVIDUAL_ALLY_REFS = 3;
const MAX_ENEMY_PORTRAIT_REFS = 3;

/** Stitch 2+ portrait buffers left-to-right into a single contact strip when sharp is available. */
export async function composeContactStrip(portraits: Buffer[], tileSize = CONTACT_STRIP_TILE): Promise<Buffer | null> {
    if (portraits.length < 2) return null;
    try {
        const mod = await import('sharp' as string) as { default?: SharpFactory };
        const sharp = mod.default;
        if (typeof sharp !== 'function') return null;
        const tiles = await Promise.all(
            portraits.map(buf => sharp(buf).resize(tileSize, tileSize, { fit: 'cover' }).png().toBuffer()),
        );
        return await sharp({
            create: {
                width: tileSize * tiles.length,
                height: tileSize,
                channels: 3,
                background: { r: 24, g: 24, b: 28 },
            },
        })
            .composite(tiles.map((input, i) => ({ input, left: i * tileSize, top: 0 })))
            .png()
            .toBuffer();
    } catch {
        return null;
    }
}

interface PortraitLookupContext {
    portraitDir?: string;
    store?: SessionStore;
    campaignId?: string;
}

function readExistingFile(path: string | null | undefined): Buffer | null {
    if (!path || !existsSync(path)) return null;
    try {
        return readFileSync(path);
    } catch {
        return null;
    }
}

function resolvePcPortraitFile(pc: CampaignCharacter | undefined, portraitDir?: string): string | null {
    if (!pc?.portrait || !portraitDir) return null;
    const full = join(portraitDir, basename(pc.portrait));
    return existsSync(full) ? full : null;
}

function resolveEnemyPortraitFile(
    name: string,
    before: CombatSnapshot,
    after: GameState,
    template: ReturnType<typeof getCampaignTemplate>,
    ctx: PortraitLookupContext,
): string | null {
    const pool = [
        ...(after.combat?.enemies ?? []),
        ...(before.state.combat?.enemies ?? []),
        ...(before.state.enemies ?? []),
    ];
    const lower = name.trim().toLowerCase();
    const baseLower = stripTrailingNumber(name).toLowerCase();
    const liveEnemy = pool.find(e => e.name.toLowerCase() === lower)
        ?? pool.find(e => stripTrailingNumber(e.name).toLowerCase() === baseLower);

    const npc = (liveEnemy?.npcId ? template?.npcs.find(n => n.id === liveEnemy.npcId) : undefined)
        ?? template?.npcs.find(n => n.name.toLowerCase() === lower);
    if (npc) {
        if (ctx.store && ctx.campaignId && ctx.portraitDir) {
            const custom = ctx.store.listPortraits(`campaign:${ctx.campaignId}:npc:${npc.id}`).find(p => p.variant_key === 'main');
            if (custom?.file_path) {
                const customPath = join(ctx.portraitDir, basename(custom.file_path));
                if (existsSync(customPath)) return customPath;
            }
        }
        if (npc.portrait && template) {
            const bundled = resolveCampaignAsset(template.id, npc.portrait);
            if (bundled && existsSync(bundled)) return bundled;
        }
        return null;
    }

    if (ctx.store && ctx.campaignId && ctx.portraitDir) {
        const customNpc = ctx.store.listCustomCampaignPortraits(ctx.campaignId)
            .find(c => c.enabled && (c.name.toLowerCase() === lower || c.name.toLowerCase() === baseLower));
        if (customNpc) {
            const saved = ctx.store.listPortraits(`campaign:${ctx.campaignId}:${customNpc.subject}`).find(p => p.variant_key === 'main');
            if (saved?.file_path) {
                const customPath = join(ctx.portraitDir, basename(saved.file_path));
                if (existsSync(customPath)) return customPath;
            }
        }
    }

    if (!template) return null;
    const templateEnemies = template.locations.flatMap(l => l.encounter?.enemies ?? []);
    const srdLower = liveEnemy?.srd_index?.toLowerCase();
    const matched = templateEnemies.find(e => e.portrait && e.name.toLowerCase() === lower)
        ?? templateEnemies.find(e => e.portrait && stripTrailingNumber(e.name).toLowerCase() === baseLower)
        ?? (srdLower ? templateEnemies.find(e => e.portrait && e.srd_index?.toLowerCase() === srdLower) : undefined);
    if (!matched?.portrait) return null;
    const resolved = resolveCampaignAsset(template.id, matched.portrait);
    return resolved && existsSync(resolved) ? resolved : null;
}

function panelPositionLabel(index: number, total: number): string {
    if (total === 2) return index === 0 ? 'left panel' : 'right panel';
    if (total === 3) return index === 0 ? 'left panel' : index === 1 ? 'middle panel' : 'right panel';
    return `panel ${index + 1} of ${total} from the left`;
}

interface PartyMemberSnapshot {
    name: string;
    desc: string;
    portraitFile: string | null;
}

interface EnemyGroupSnapshot {
    visual: EnemyVisual;
    count: number;
    portraitFile: string | null;
}

export interface OpeningEditSnapshot {
    kind: 'opening';
    locationState: GameState;
    settingLine: string;
    encounterStaging: string | null;
    lead: PartyMemberSnapshot | null;
    allies: PartyMemberSnapshot[];
    enemyGroups: EnemyGroupSnapshot[];
    hasAnyPortrait: boolean;
}

export interface HighlightEditSnapshot {
    kind: 'critical' | 'finisher';
    locationState: GameState;
    settingLine: string;
    spell?: string;
    attackerDesc: string;
    attackerPortraitFile: string | null;
    targetDesc: string;
    targetPortraitFile: string | null;
    hasAnyPortrait: boolean;
}

export type CombatEditSnapshot = OpeningEditSnapshot | HighlightEditSnapshot;

/** Capture all immutable portrait/cast info needed for edit-mode rendering at the exact combat moment. */
export function buildCombatEditSnapshot(
    moment: Moment,
    events: CombatEvent[],
    before: CombatSnapshot,
    after: GameState,
    ctx: PortraitLookupContext = {},
): CombatEditSnapshot {
    const template = after.templateId ? getCampaignTemplate(after.templateId) : undefined;
    const location = template?.locations.find(l => l.id === after.currentLocationId);
    const settingLine = location
        ? `${location.name} (${location.type}) — ${location.description}`
        : 'a dark fantasy battlefield';
    const locationState: GameState = {
        ...after,
        templateId: after.templateId,
        currentLocationId: after.currentLocationId,
    };

    if (moment.kind === 'opening') {
        const init = after.combat?.initiative ?? [];
        const partyNames = moment.allies.length
            ? moment.allies
            : init.filter(e => e.type !== 'npc').map(e => e.name);
        const enemyNames = moment.enemies.length
            ? moment.enemies
            : init.filter(e => e.type === 'npc').map(e => e.name);

        const resolvedPartyNames = partyNames.length ? partyNames : before.party.map(c => c.name);
        const resolvedEnemyNames = enemyNames.length
            ? enemyNames
            : (after.combat?.enemies ?? before.state.enemies ?? []).map(e => e.name);

        const members: PartyMemberSnapshot[] = resolvedPartyNames.map(name => {
            const pc = before.party.find(c => c.name.trim().toLowerCase() === name.trim().toLowerCase());
            return {
                name,
                desc: pc ? describePc(pc) : describeCombatant(name, before, after, template),
                portraitFile: resolvePcPortraitFile(pc, ctx.portraitDir),
            };
        });

        // Put the instigator boldly up front on the left; fall back to first attacking PC or first PC with a portrait.
        const firstAttacker = events.find(e => e.type === 'attack' || e.type === 'damage');
        const preferredNames = [
            before.instigator,
            firstAttacker && (firstAttacker.type === 'attack' || firstAttacker.type === 'damage') ? firstAttacker.attacker : undefined,
        ].filter((n): n is string => Boolean(n?.trim()));
        let leadIdx = -1;
        for (const candidate of preferredNames) {
            const found = members.findIndex(m => m.name.trim().toLowerCase() === candidate.trim().toLowerCase());
            if (found !== -1) { leadIdx = found; break; }
        }
        if (leadIdx === -1) leadIdx = members.findIndex(m => m.portraitFile !== null);
        if (leadIdx === -1 && members.length > 0) leadIdx = 0;

        const lead = leadIdx >= 0 ? members[leadIdx] : null;
        const allies = leadIdx >= 0 ? members.filter((_, i) => i !== leadIdx) : [];

        const grouped = new Map<string, EnemyGroupSnapshot>();
        for (const name of resolvedEnemyNames) {
            const visual = describeEnemyVisual(name, before, after, template);
            const existing = grouped.get(visual.key);
            if (existing) {
                existing.count += 1;
            } else {
                grouped.set(visual.key, {
                    visual,
                    count: 1,
                    portraitFile: resolveEnemyPortraitFile(name, before, after, template, ctx),
                });
            }
        }
        const enemyGroups = [...grouped.values()];
        const hasAnyPortrait = Boolean(lead?.portraitFile)
            || allies.some(a => a.portraitFile !== null)
            || enemyGroups.some(g => g.portraitFile !== null);

        return {
            kind: 'opening',
            locationState,
            settingLine,
            encounterStaging: matchingEncounterDescription(location, resolvedEnemyNames, before, after),
            lead,
            allies,
            enemyGroups,
            hasAnyPortrait,
        };
    }

    const attackerName = moment.attacker ?? moment.actors[0] ?? 'the attacker';
    const targetName = moment.target ?? moment.actors[1] ?? 'the target';
    const attackerPc = before.party.find(c => c.name.trim().toLowerCase() === attackerName.trim().toLowerCase());
    const targetPc = before.party.find(c => c.name.trim().toLowerCase() === targetName.trim().toLowerCase());
    const attackerPortraitFile = attackerPc
        ? resolvePcPortraitFile(attackerPc, ctx.portraitDir)
        : resolveEnemyPortraitFile(attackerName, before, after, template, ctx);
    const targetPortraitFile = targetPc
        ? resolvePcPortraitFile(targetPc, ctx.portraitDir)
        : resolveEnemyPortraitFile(targetName, before, after, template, ctx);

    return {
        kind: moment.kind,
        locationState,
        settingLine,
        spell: moment.spell,
        attackerDesc: describeCombatant(attackerName, before, after, template),
        attackerPortraitFile,
        targetDesc: describeCombatant(targetName, before, after, template),
        targetPortraitFile,
        hasAnyPortrait: Boolean(attackerPortraitFile || targetPortraitFile),
    };
}

export interface EditStep {
    prompt: string;
    images: Buffer[];
}

/** Build Pass 1 (party charging on the left) for a two-pass opening battle illustration. */
export async function buildOpeningPartyEdit(
    snap: OpeningEditSnapshot,
    arenaPng: Buffer,
    composeStrip: (portraits: Buffer[]) => Promise<Buffer | null> = composeContactStrip,
): Promise<EditStep> {
    const images: Buffer[] = [arenaPng];
    const leadBuf = readExistingFile(snap.lead?.portraitFile);
    let leadRef: string | null = null;
    if (leadBuf) {
        images.push(leadBuf);
        leadRef = `image ${images.length}`;
    }

    const allyWithBuf = snap.allies.map(ally => ({ ally, buf: readExistingFile(ally.portraitFile) }));
    const picturedAllies = allyWithBuf.filter((a): a is { ally: PartyMemberSnapshot; buf: Buffer } => a.buf !== null);
    const allyRefByName = new Map<string, string>();
    let stripImageNum: number | null = null;

    if (picturedAllies.length === 1) {
        images.push(picturedAllies[0].buf);
        allyRefByName.set(picturedAllies[0].ally.name, `image ${images.length}`);
    } else if (picturedAllies.length >= 2) {
        const strip = await composeStrip(picturedAllies.map(a => a.buf));
        if (strip) {
            images.push(strip);
            stripImageNum = images.length;
            picturedAllies.forEach((entry, i) => {
                allyRefByName.set(
                    entry.ally.name,
                    `${panelPositionLabel(i, picturedAllies.length)} of image ${stripImageNum}`,
                );
            });
        } else {
            for (const entry of picturedAllies.slice(0, MAX_INDIVIDUAL_ALLY_REFS)) {
                images.push(entry.buf);
                allyRefByName.set(entry.ally.name, `image ${images.length}`);
            }
        }
    }

    const totalHeroes = (snap.lead ? 1 : 0) + snap.allies.length;
    const heroIntro = totalHeroes <= 1
        ? 'an adventurer charging forward into battle'
        : `${countWord(totalHeroes)} adventurers charging forward into battle`;

    const leadLine = snap.lead
        ? `Leading boldly in the front-left foreground, ${snap.lead.desc}${leadRef ? ` (strictly matching ${leadRef})` : ''} lunges aggressively forward to the right.`
        : 'A bold adventurer leads the charge in the front-left foreground, lunging right.';

    let alliesLine = '';
    if (snap.allies.length > 0) {
        const allyClauses = snap.allies.map(ally => {
            const ref = allyRefByName.get(ally.name);
            return ref ? `${ally.desc} (${ref})` : ally.desc;
        });
        const stripHint = stripImageNum
            ? `shown left-to-right in image ${stripImageNum}: `
            : '';
        alliesLine = ` Advancing dynamically behind them on the left ${stripHint}${allyClauses.join('; ')}.`;
    }

    const prompt = [
        `Edit the empty environment in image 1 into a high-energy fantasy RPG battle illustration by placing ${heroIntro} on the LEFT half of the ground, facing right with dust and motion around their feet.`,
        `${leadLine}${alliesLine}`,
        'Keep every pictured character strictly faithful to their reference portrait in full-body dynamic action poses, each holding only their described weapon or shield.',
        'Keep the entire RIGHT half of the scene completely empty and clear. Preserve the setting, architecture, lighting, and painterly fantasy style of image 1. No text, numbers, captions, watermark, or border.',
    ].join(' ');

    return { prompt, images };
}

/** Build Pass 2 (enemies facing left on the right) on top of Pass 1's output. */
export function buildOpeningEnemyEdit(snap: OpeningEditSnapshot, pass1Png: Buffer): EditStep {
    const images: Buffer[] = [pass1Png];
    const enemyClauses: string[] = [];
    let attachedEnemyRefs = 0;

    for (const group of snap.enemyGroups) {
        const buf = attachedEnemyRefs < MAX_ENEMY_PORTRAIT_REFS ? readExistingFile(group.portraitFile) : null;
        let refPhrase = '';
        if (buf) {
            images.push(buf);
            attachedEnemyRefs += 1;
            refPhrase = ` matching the exact appearance from image ${images.length}`;
        }
        const subject = group.count === 1
            ? `${articleFor(group.visual.singular)}${refPhrase} (${group.visual.detail})`
            : `${countWord(group.count).toUpperCase()} ${group.visual.plural}${refPhrase} (${group.visual.detail}), arranged in staggered aggressive battle stances`;
        enemyClauses.push(subject);
    }

    const enemyList = enemyClauses.length ? enemyClauses.join('; ') : 'hostile foes poised for battle';
    const stagingNote = snap.encounterStaging ? ` Staging detail: ${snap.encounterStaging}.` : '';
    const refRule = attachedEnemyRefs > 0
        ? 'Keep every pictured foe strictly faithful to their reference portrait in full-body dynamic action poses, holding only a single weapon or walking stick as described.'
        : 'Render the foes in full-body dynamic battle stances with clear hostile posture.';

    const prompt = [
        'Keep the entire left half of image 1, the background scenery, and all adventurers on the left completely unchanged.',
        `On the RIGHT half of the ground facing left toward the charging party, add ${enemyList} bracing or surging into battle with dynamic posture and motion.${stagingNote}`,
        `${refRule} Match the lighting, natural ground shadows, and painterly fantasy RPG style of image 1. No text, numbers, captions, watermark, or border.`,
    ].join(' ');

    return { prompt, images };
}

/** Build a single-pass multi-reference edit for a 1v1 combat highlight (critical hit or finisher). */
export function buildHighlightEdit(snap: HighlightEditSnapshot, arenaPng: Buffer | null): EditStep | null {
    const attackerBuf = readExistingFile(snap.attackerPortraitFile);
    const targetBuf = readExistingFile(snap.targetPortraitFile);
    if (!attackerBuf && !targetBuf) return null;

    const images: Buffer[] = [];
    let arenaIdx: number | null = null;
    let attackerIdx: number | null = null;
    let targetIdx: number | null = null;
    if (arenaPng) { images.push(arenaPng); arenaIdx = images.length; }
    if (attackerBuf) { images.push(attackerBuf); attackerIdx = images.length; }
    if (targetBuf) { images.push(targetBuf); targetIdx = images.length; }

    const settingPrefix = arenaIdx
        ? `Dramatic fantasy RPG combat action painting set in the environment from image ${arenaIdx}, tight dynamic diagonal camera angle.`
        : `Dramatic fantasy RPG combat action painting set in ${snap.settingLine}, tight dynamic diagonal camera angle.`;

    const attackVerb = snap.spell
        ? `lunges forward unleashing a blazing burst of ${snap.spell} magic across the battlefield`
        : snap.kind === 'finisher'
            ? 'lunges forward delivering a decisive finishing strike'
            : 'lunges forward driving a ferocious critical strike';

    const targetReaction = snap.kind === 'finisher'
        ? 'staggers and collapses backward defeated in a dramatic burst of sparks and dust from the decisive blow'
        : 'reels backward wounded in mid-clash with sparks and motion energy emphasizing the impact';

    const attackerLine = `On the left, ${snap.attackerDesc}${attackerIdx ? ` (strictly matching image ${attackerIdx})` : ''} ${attackVerb}.`;
    const targetLine = `On the right across the open gap, ${snap.targetDesc}${targetIdx ? ` (strictly matching image ${targetIdx})` : ''} ${targetReaction}.`;

    const prompt = [
        settingPrefix,
        attackerLine,
        targetLine,
        'Keep pictured characters strictly faithful to their reference portraits, full-body dynamic action poses, cinematic lighting and impact sparks, detailed digital painting, no text, numbers, captions, watermark, border, or graphic gore.',
    ].join(' ');

    return { prompt, images };
}

interface CombatPicturesDeps {
    store: SessionStore;
    queue: ImageQueue;
    /** Optional LLM that turns the structured breakdown into a single visual painting brief. */
    llm?: LlmBinding | null;
    dir: string;
    /** Folder containing saved character/campaign portraits ("portraits/<file>"). */
    portraitDir?: string;
    /** Resolves the cached empty arena background PNG for a location, if ready on disk. */
    arenaFileFor?(state: GameState): string | null;
    /** Optional horizontal strip composer for 2+ supporting ally portraits (defaults to sharp when available). */
    composeStrip?(portraits: Buffer[]): Promise<Buffer | null>;
    width: number;
    height: number;
    urlFor(file: string): string;
    onUpdate(sessionId: string, picture: CombatPicture): void;
    retryMs?: number;
}

export class CombatPictures {
    private readonly jobs = new Set<Promise<void>>();
    private readonly liveProgress = new Map<string, PictureProgress>();
    private closed = false;
    private retryAt = 0;

    constructor(private readonly deps: CombatPicturesDeps) {
        mkdirSync(deps.dir, { recursive: true });
    }

    list(sessionId: string): CombatPicture[] {
        return this.deps.store.listCombatPictures(sessionId).map(p => this.view(p));
    }

    capture(sessionId: string, toolCallId: string, events: CombatEvent[], before: CombatSnapshot, after: GameState): void {
        const session = this.deps.store.getSession(sessionId);
        if (this.closed || !session) return;
        const moment = combatMoment(events);
        if (!moment) return;
        const saved = this.deps.store.listCombatPictures(sessionId);
        if (saved.some(p => p.toolCallId === toolCallId)) return;
        const encounterId = moment.kind === 'opening' ? toolCallId
            : [...saved].reverse().find(p => p.kind === 'opening')?.encounterId ?? 'ongoing';
        let round = before.state.combat?.round ?? 1;
        for (const event of events.slice(0, moment.eventIndex + 1)) {
            if (event.type === 'combat_start') round = event.round;
            if (event.type === 'round') round = event.number;
        }
        const highlights = saved.filter(p => p.encounterId === encounterId && p.kind !== 'opening');
        // At most two highlights per encounter and one per round, including failed attempts.
        if (moment.kind !== 'opening' && (highlights.length >= 2 || highlights.some(p => p.round === round))) return;
        const picture: SavedCombatPicture = {
            sessionId, toolCallId, encounterId, round, eventIndex: moment.eventIndex,
            kind: moment.kind, caption: moment.caption, file: `combat-${randomUUID()}.png`,
            status: this.jobs.size >= 8 || Date.now() < this.retryAt ? 'failed' : 'pending',
        };
        if (picture.status !== 'pending') {
            this.save(picture);
            return;
        }
        // Snapshot the prompt and portrait refs now: later movement, deaths, and equipment changes cannot rewrite this moment.
        const draftPrompt = combatPrompt(moment, before, after);
        const editSnapshot = buildCombatEditSnapshot(moment, events, before, after, {
            portraitDir: this.deps.portraitDir,
            store: this.deps.store,
            campaignId: session.campaign_id ?? undefined,
        });
        const twoPass = this.deps.queue.supportsEdit
            && editSnapshot.kind === 'opening'
            && editSnapshot.hasAnyPortrait
            && Boolean(this.deps.arenaFileFor);
        this.liveProgress.set(toolCallId, {
            status: twoPass
                ? 'Queued · Painting party (1/2)…'
                : moment.kind === 'opening' ? 'Painting the encounter…' : 'Painting this moment…',
            stage: 0,
            totalStages: twoPass ? 2 : 1,
            percent: 6,
        });
        this.save(picture);
        const job = this.paintJob(sessionId, picture, moment.kind, draftPrompt, editSnapshot)
            .finally(() => this.jobs.delete(job));
        this.jobs.add(job);
    }

    private async paintJob(
        sessionId: string,
        picture: SavedCombatPicture,
        kind: CombatPicture['kind'],
        draftPrompt: string,
        editSnapshot: CombatEditSnapshot,
    ): Promise<void> {
        const canTryEdit = this.deps.queue.supportsEdit
            && editSnapshot.hasAnyPortrait
            && (editSnapshot.kind !== 'opening' || Boolean(this.deps.arenaFileFor));
        let prompt = draftPrompt;
        // Rewrite the brief only for text-to-image renders, before entering the GPU queue while a shared local LLM is loaded.
        if (this.deps.llm && !canTryEdit) {
            this.emitProgress(sessionId, picture, { status: 'Composing scene…', stage: 0, totalStages: 1, percent: 8 });
            try {
                prompt = combatPromptFromBrief(await writeCombatBrief(this.deps.llm, draftPrompt), kind);
            } catch (err) {
                console.warn(`[images] painting combat from structured prompt (${(err as Error).message})`);
            }
        }
        if (this.closed || !this.deps.store.getSession(sessionId)) return;
        try {
            await this.deps.queue.run(async images => {
                if (this.closed || !this.deps.store.getSession(sessionId)) return;
                if (Date.now() < this.retryAt) { this.save({ ...picture, status: 'failed' }); return; }
                const png = await this.renderImage(sessionId, picture, images, prompt, editSnapshot);
                if (!png || this.closed || !this.deps.store.getSession(sessionId)) return;
                writeFileSync(join(this.deps.dir, picture.file), png);
                this.save({ ...picture, status: 'ready' });
            });
        } catch (err) {
            if (this.closed) return;
            this.retryAt = Date.now() + (this.deps.retryMs ?? 60_000);
            console.warn(`[images] couldn't paint combat: ${(err as Error).message}`);
            if (this.deps.store.getSession(sessionId)) this.save({ ...picture, status: 'failed' });
        }
    }

    private async renderImage(
        sessionId: string,
        picture: SavedCombatPicture,
        images: ImageProvider,
        fallbackPrompt: string,
        editSnapshot: CombatEditSnapshot,
    ): Promise<Buffer | null> {
        const { width, height } = this.deps;
        if (images.supportsEdit && editSnapshot.hasAnyPortrait) {
            const arenaPng = readExistingFile(this.deps.arenaFileFor?.(editSnapshot.locationState));
            if (editSnapshot.kind === 'opening' && arenaPng) {
                const pass1 = await buildOpeningPartyEdit(editSnapshot, arenaPng, this.deps.composeStrip ?? composeContactStrip);
                const pass1Png = await images.generate({
                    prompt: pass1.prompt,
                    images: pass1.images,
                    width,
                    height,
                    onProgress: p => this.emitProgress(sessionId, picture, stageProgress('Painting party (1/2)', 0, 2, p)),
                });
                if (this.closed || !this.deps.store.getSession(sessionId)) return null;
                this.emitProgress(sessionId, picture, { status: 'Adding enemies (2/2)…', stage: 1, totalStages: 2, percent: 53 });
                const pass2 = buildOpeningEnemyEdit(editSnapshot, pass1Png);
                return images.generate({
                    prompt: pass2.prompt,
                    images: pass2.images,
                    width,
                    height,
                    onProgress: p => this.emitProgress(sessionId, picture, stageProgress('Adding enemies (2/2)', 1, 2, p)),
                });
            }
            if (editSnapshot.kind !== 'opening') {
                const highlight = buildHighlightEdit(editSnapshot, arenaPng);
                if (highlight) {
                    return images.generate({
                        prompt: highlight.prompt,
                        images: highlight.images,
                        width,
                        height,
                        onProgress: p => this.emitProgress(sessionId, picture, stageProgress('Painting moment', 0, 1, p)),
                    });
                }
            }
        }
        const label = editSnapshot.kind === 'opening' ? 'Painting encounter' : 'Painting moment';
        return images.generate({
            prompt: fallbackPrompt,
            width,
            height,
            onProgress: p => this.emitProgress(sessionId, picture, stageProgress(label, 0, 1, p)),
        });
    }

    async idle(): Promise<void> { await Promise.all(this.jobs); }
    close(): void { this.closed = true; }

    private emitProgress(sessionId: string, picture: SavedCombatPicture, progress: PictureProgress): void {
        if (this.closed || !this.deps.store.getSession(sessionId)) return;
        this.liveProgress.set(picture.toolCallId, progress);
        this.deps.onUpdate(sessionId, this.view(picture));
    }

    private view(p: SavedCombatPicture): CombatPicture {
        const progress = p.status === 'pending' ? this.liveProgress.get(p.toolCallId) : undefined;
        return {
            toolCallId: p.toolCallId, eventIndex: p.eventIndex, kind: p.kind, caption: p.caption,
            status: p.status, url: p.status === 'ready' ? this.deps.urlFor(p.file) : null,
            ...(progress ? { progress } : {}),
        };
    }

    private save(p: SavedCombatPicture): void {
        if (p.status !== 'pending') this.liveProgress.delete(p.toolCallId);
        this.deps.store.saveCombatPicture(p);
        this.deps.onUpdate(p.sessionId, this.view(p));
    }
}
