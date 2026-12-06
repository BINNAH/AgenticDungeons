/** Saved encounter illustrations, selected from resolved engine events. */
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
    getCampaignTemplate,
    getMonster,
    type CampaignCharacter,
    type CampaignLocation,
    type CombatEvent,
    type Enemy,
    type GameState,
    type SrdMonster,
} from '@agentic-dungeons/engine';
import { assistantText, completeWith, type LlmBinding } from '../llm';
import type { CombatPicture } from '../protocol';
import type { SavedCombatPicture, SessionStore } from '../store';
import type { ImageQueue } from './queue';

export interface CombatSnapshot {
    state: GameState;
    party: CampaignCharacter[];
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

function compactAppearance(pc: CampaignCharacter): string {
    const expanded = pc.appearance_expanded?.trim();
    if (expanded) {
        const firstSentence = expanded.match(/^[^.!?]+[.!?]?/)?.[0]?.trim() ?? expanded;
        return firstSentence.slice(0, 180);
    }
    const raw = pc.appearance?.trim();
    return raw ? raw.slice(0, 180) : '';
}

function describePc(pc: CampaignCharacter): string {
    const look = compactAppearance(pc);
    const role = [pc.gender, pc.race, pc.class].filter(Boolean).join(' ').trim().toLowerCase() || 'adventurer';
    const gear = pc.inventory?.equipped;
    const gearParts: string[] = [];
    if (gear?.armor) gearParts.push(`wearing ${gear.armor}`);
    if (gear?.weapon && gear?.shield) gearParts.push(`wielding ${gear.weapon} and a shield`);
    else if (gear?.weapon) gearParts.push(`wielding ${gear.weapon}`);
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
        const singular = `hostile ${npc.role || baseLower || 'opponent'}`;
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

interface CombatPicturesDeps {
    store: SessionStore;
    queue: ImageQueue;
    /** Optional LLM that turns the structured breakdown into a single visual painting brief. */
    llm?: LlmBinding | null;
    dir: string;
    width: number;
    height: number;
    urlFor(file: string): string;
    onUpdate(sessionId: string, picture: CombatPicture): void;
    retryMs?: number;
}

export class CombatPictures {
    private readonly jobs = new Set<Promise<void>>();
    private closed = false;
    private retryAt = 0;

    constructor(private readonly deps: CombatPicturesDeps) {
        mkdirSync(deps.dir, { recursive: true });
    }

    list(sessionId: string): CombatPicture[] {
        return this.deps.store.listCombatPictures(sessionId).map(p => this.view(p));
    }

    capture(sessionId: string, toolCallId: string, events: CombatEvent[], before: CombatSnapshot, after: GameState): void {
        if (this.closed || !this.deps.store.getSession(sessionId)) return;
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
        this.save(picture);
        if (picture.status !== 'pending') return;
        // Snapshot the prompt now: later movement, deaths, and equipment changes cannot rewrite this moment.
        const draftPrompt = combatPrompt(moment, before, after);
        const job = this.paintJob(sessionId, picture, moment.kind, draftPrompt)
            .finally(() => this.jobs.delete(job));
        this.jobs.add(job);
    }

    private async paintJob(sessionId: string, picture: SavedCombatPicture, kind: CombatPicture['kind'], draftPrompt: string): Promise<void> {
        let prompt = draftPrompt;
        // Rewrite the brief before entering the GPU image queue, while a shared-GPU local LLM is still loaded.
        if (this.deps.llm) {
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
                const png = await images.generate({ prompt, width: this.deps.width, height: this.deps.height });
                if (this.closed || !this.deps.store.getSession(sessionId)) return;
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

    async idle(): Promise<void> { await Promise.all(this.jobs); }
    close(): void { this.closed = true; }

    private view(p: SavedCombatPicture): CombatPicture {
        return {
            toolCallId: p.toolCallId, eventIndex: p.eventIndex, kind: p.kind, caption: p.caption,
            status: p.status, url: p.status === 'ready' ? this.deps.urlFor(p.file) : null,
        };
    }

    private save(p: SavedCombatPicture): void {
        this.deps.store.saveCombatPicture(p);
        this.deps.onUpdate(p.sessionId, this.view(p));
    }
}
