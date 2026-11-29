/** Saved encounter illustrations, selected from resolved engine events. */
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getCampaignTemplate, type CampaignCharacter, type CombatEvent, type GameState } from '@agentic-dungeons/engine';
import type { CombatPicture } from '../protocol';
import type { SavedCombatPicture, SessionStore } from '../store';
import type { ImageQueue } from './queue';

export interface CombatSnapshot {
    state: GameState;
    party: CampaignCharacter[];
}

interface Moment {
    eventIndex: number;
    kind: CombatPicture['kind'];
    caption: string;
    actors: string[];
    action: string;
}

/** One illustration per tool result; an opening takes precedence over highlights. */
export function combatMoment(events: CombatEvent[]): Moment | null {
    const start = events.findIndex(e => e.type === 'combat_start');
    if (start !== -1) {
        const initiative = events.find(e => e.type === 'initiative');
        return {
            eventIndex: start, kind: 'opening', caption: 'The encounter begins',
            actors: initiative?.type === 'initiative' ? initiative.entries.map(e => e.name) : [],
            action: 'A wide establishing shot as the combatants face off, before any attacks land. Everyone is still standing; do not depict the outcome of the fight.',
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
        eventIndex, kind: finisher !== -1 ? 'finisher' : 'critical',
        caption: `${event.attacker} ${finisher !== -1 ? 'defeats' : 'critically hits'} ${event.target}`,
        actors: [event.attacker, event.target],
        action: `${event.attacker} ${spell ? `casts ${spell}` : 'lands an attack'} on ${event.target}. `
            + (finisher !== -1 ? `${event.target} falls defeated from this finishing blow.` : 'Show the impact of a critical hit. The target is wounded; do not depict them as dead.'),
    };
}

/** No DM-only notes, hidden encounters, loot, or invented outcomes enter the prompt. */
export function combatPrompt(moment: Moment, before: CombatSnapshot, after: GameState): string {
    const template = after.templateId ? getCampaignTemplate(after.templateId) : undefined;
    const location = template?.locations.find(l => l.id === after.currentLocationId);
    const cast = moment.actors.map(name => {
        const pc = before.party.find(c => c.name === name);
        if (pc) {
            const gear = pc.inventory?.equipped;
            return [name, pc.gender, pc.race, pc.class, pc.appearance_expanded || pc.appearance,
                gear?.weapon && `carrying ${gear.weapon}`, gear?.armor && `wearing ${gear.armor}`,
                gear?.shield && 'carrying a shield'].filter(Boolean).join(', ');
        }
        const npc = template?.npcs.find(n => n.name === name);
        if (npc) return `${npc.name}, ${npc.description}`;
        return name;
    });
    return [
        'Fantasy adventure illustration, detailed digital painting, cinematic lighting, rich color, wide composition.',
        location ? `Setting: ${location.name}, a ${location.type}. Background scenery: ${location.description}` : 'Setting: a fantasy battlefield.',
        `The only combatants to depict: ${cast.join('; ') || 'the opposing combatants'}.`,
        `Moment: ${moment.action}`,
        'Preserve the described appearances and equipment. Background history is atmosphere, not extra creatures. No text, numbers, captions, watermark, border, or graphic gore.',
    ].join('\n');
}

interface CombatPicturesDeps {
    store: SessionStore;
    queue: ImageQueue;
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
        const prompt = combatPrompt(moment, before, after);
        const job = this.deps.queue.run(async images => {
            if (this.closed || !this.deps.store.getSession(sessionId)) return;
            if (Date.now() < this.retryAt) { this.save({ ...picture, status: 'failed' }); return; }
            const png = await images.generate({ prompt, width: this.deps.width, height: this.deps.height });
            if (this.closed || !this.deps.store.getSession(sessionId)) return;
            writeFileSync(join(this.deps.dir, picture.file), png);
            this.save({ ...picture, status: 'ready' });
        }).catch(err => {
            if (this.closed) return;
            this.retryAt = Date.now() + (this.deps.retryMs ?? 60_000);
            console.warn(`[images] couldn't paint combat: ${(err as Error).message}`);
            if (this.deps.store.getSession(sessionId)) this.save({ ...picture, status: 'failed' });
        }).finally(() => this.jobs.delete(job));
        this.jobs.add(job);
    }

    async idle(): Promise<void> { await Promise.all(this.jobs); }
    close(): void { this.closed = true; }

    private view(p: SavedCombatPicture): CombatPicture {
        return { toolCallId: p.toolCallId, eventIndex: p.eventIndex, kind: p.kind, caption: p.caption,
            status: p.status, url: p.status === 'ready' ? this.deps.urlFor(p.file) : null };
    }

    private save(p: SavedCombatPicture): void {
        this.deps.store.saveCombatPicture(p);
        this.deps.onUpdate(p.sessionId, this.view(p));
    }
}
