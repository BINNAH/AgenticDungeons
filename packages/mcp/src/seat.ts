/**
 * Who is at this MCP client's keyboard.
 *
 * The MCP server never sees the chat, so it can't tell who typed a message,
 * and the model's word for it would be no check at all. Instead the server
 * settles, once per opened campaign, which characters the person here plays.
 * That comes from who plays whom in the party data (saved when someone sits
 * down as a character in the web app, under that character's name, or creates
 * one here). If the
 * party names players, the person is asked directly (an elicitation, which the
 * model can't answer); if not, one person plays everyone.
 */
import { createPlayerTurn, samePlayer, type CampaignCharacter, type PlayerTurn } from '@agentic-dungeons/engine';

export type Seat =
    /** Nobody has a character by name, so the person here plays every character. */
    | { kind: 'everyone' }
    /** The person here chose to be the game master: they act for every character. */
    | { kind: 'gm' }
    /** The client can't ask who's playing, so nobody can be held to their own characters. */
    | { kind: 'unasked' }
    /** A player: their own characters, plus any nobody has taken. */
    | { kind: 'player'; name: string };


export interface PartyPlayer {
    name: string;
    characters: string[];
}

/** The players the party data names, each with their characters, in party order. */
export function partyPlayers(party: CampaignCharacter[]): PartyPlayer[] {
    const players: PartyPlayer[] = [];
    for (const c of party) {
        if (!c.player) continue;
        const known = players.find(p => samePlayer(p.name, c.player!));
        if (known) known.characters.push(c.name);
        else players.push({ name: c.player, characters: [c.name] });
    }
    return players;
}

/** Whether the person at this keyboard may act for this character. */
export function plays(seat: Seat, c: CampaignCharacter): boolean {
    return seat.kind !== 'player' || !c.player || samePlayer(c.player, seat.name);
}

/**
 * The PlayerTurn for one tool call. Only a player's seat is gated. A fresh one
 * per call: the server can't see where one message ends and the next begins,
 * so the per-message limits (one combat action, one move) don't apply here.
 */
export function turnFor(seat: Seat, party: CampaignCharacter[]): PlayerTurn | undefined {
    if (seat.kind !== 'player') return undefined;
    return createPlayerTurn(seat.name, party.filter(c => plays(seat, c)).map(c => c.id));
}

/** Other players' characters: their player isn't here, so the engine plays their combat turns. */
export function awayFor(seat: Seat, party: CampaignCharacter[]): (characterId: string) => boolean {
    return id => {
        const c = party.find(m => m.id === id);
        return c !== undefined && !plays(seat, c);
    };
}

/** The seat in plain words, for the DM. */
export function describeSeat(seat: Seat | null, party: CampaignCharacter[]): string {
    if (!seat) return 'Players: not settled yet. The next game tool asks who is playing.';
    const others = partyPlayers(party.filter(c => !plays(seat, c)));
    switch (seat.kind) {
        case 'everyone':
            return 'Players: the person at this keyboard plays every character.';
        case 'gm':
            return 'Players: the person at this keyboard is the game master and can act for every character.';
        case 'unasked': {
            const named = partyPlayers(party).map(p => `${p.name} plays ${p.characters.join(', ')}`).join('; ');
            return `Players: this client can't ask who is playing, so tools act for every character. ${named}: act for a character only when their player says so.`;
        }
        case 'player': {
            const mine = party.filter(c => plays(seat, c)).map(c => c.name);
            const theirs = others.map(p => `${p.name} plays ${p.characters.join(', ')}`).join('; ');
            return [
                `Players: ${seat.name} is at this keyboard, playing ${mine.join(', ') || 'nobody yet (create_character makes one)'}.`,
                theirs && `${theirs}: tools won't act for them, and in combat the engine plays their turns while their player is away.`,
            ].filter(Boolean).join(' ');
        }
    }
}

// ── The question ─────────────────────────────────────────────────────

export const SEAT_KEY = 'seat';
export const GM_CHOICE = 'Game master (every character)';
export const NEW_CHOICE = 'Someone new';

/** "Alice (Aria)", or just "Aria" for a player who goes by their character's name (as web app players do). */
function choiceLabel(p: PartyPlayer): string {
    return p.characters.length === 1 && samePlayer(p.characters[0], p.name) ? p.name : `${p.name} (${p.characters.join(', ')})`;
}

/** The elicitation form asking who's at the keyboard. */
export function seatQuestion(campaignName: string, players: PartyPlayer[], retry?: string) {
    const choices = [...players.map(choiceLabel), NEW_CHOICE, GM_CHOICE];
    return {
        message: `${retry ? `${retry} ` : ''}Who's playing "${campaignName}" here? You'll act for your own characters; the engine plays the others' turns in combat while their players are away.`,
        requestedSchema: {
            type: 'object' as const,
            properties: {
                player: { type: 'string' as const, title: 'Who are you?', enum: choices },
                name: { type: 'string' as const, title: `Your name, if you're ${NEW_CHOICE.toLowerCase()}`, maxLength: 30 },
            },
            required: ['player'],
        },
    };
}

/** Read an accepted answer: the seat, or what to ask again. */
export function seatFromAnswer(content: Record<string, unknown> | undefined, players: PartyPlayer[]): { seat: Seat } | { retry: string } {
    const choice = typeof content?.player === 'string' ? content.player : '';
    if (choice === GM_CHOICE) return { seat: { kind: 'gm' } };
    if (choice === NEW_CHOICE) {
        const name = typeof content?.name === 'string' ? content.name.trim().slice(0, 30) : '';
        if (!name) return { retry: `Type your name to join as ${NEW_CHOICE.toLowerCase()}.` };
        const known = players.find(p => samePlayer(p.name, name));
        return { seat: { kind: 'player', name: known?.name ?? name } };
    }
    const picked = players.find(p => choice === choiceLabel(p));
    return picked ? { seat: { kind: 'player', name: picked.name } } : { retry: 'Pick one of the choices.' };
}
