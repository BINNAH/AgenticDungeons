import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CombatEvent, GameState, InitiativePrompt, PlayerRollPrompt, ServerMessage } from '../src/lib/types';

const mocks = vi.hoisted(() => ({
    receive: (_message: ServerMessage) => {},
    send: vi.fn(), session: vi.fn(), campaign: vi.fn(),
}));
vi.mock('../src/lib/socket', () => ({ socket: {
    playerId: 'alice', send: mocks.send, join: vi.fn(), leave: vi.fn(),
    subscribe: (listener: (message: ServerMessage) => void) => { mocks.receive = listener; },
} }));
vi.mock('../src/lib/api', () => ({ api: { session: mocks.session, campaign: mocks.campaign } }));

import { usePlay } from '../src/store/play';
import { useSettings } from '../src/store/settings';
import { finishAnimation, useAnimations } from '../src/store/animation';
import { finishDice, presentDice, resetDice, useDiceTray } from '../src/dice/presentation';
import { isHeldBack } from '../src/play/transcript';

const game: GameState = { combat: null, enemies: [] };
const prompt: InitiativePrompt = { id: 'ready', toolCallId: 'fight', opening: [{ type: 'combat_start', round: 1 }], entries: [
    { characterId: 'a', name: 'Aria', characterType: 'pc', playerId: 'alice' },
    { characterId: 'b', name: 'Bram', characterType: 'pc', playerId: 'bob' },
] };
const events: CombatEvent[] = [
    { type: 'combat_start', round: 1 },
    { type: 'initiative', entries: [{ name: 'Aria', characterType: 'pc', roll: 10, modifier: 2, total: 12 }] },
    { type: 'attack', attacker: 'Goblin', target: 'Aria', roll: 18, modifier: 2, total: 20, ac: 12, hit: true },
    { type: 'damage', attacker: 'Goblin', target: 'Aria', amount: 4, formula: '1d6', hp: 8, hp_max: 12, killed: false },
];

beforeEach(async () => {
    vi.useFakeTimers(); vi.clearAllMocks();
    mocks.session.mockResolvedValue({ session: { campaign_id: 'camp', title: 'Ready up' }, transcript: [], busy: false });
    mocks.campaign.mockResolvedValue({ campaign: { name: 'Campaign' }, characters: [], gameState: game, scene: null, tts: { enabled: false } });
    useSettings.setState({ dice: 'full', voice: false, sfx: false });
    await usePlay.getState().open('session');
});
afterEach(() => { usePlay.getState().close(); resetDice(); vi.useRealTimers(); });

const check: PlayerRollPrompt = { id: 'perception', toolCallId: 'check', characterId: 'a', name: 'Aria', playerId: 'alice', label: 'Perception check', dice: '1d20 +2' };

it('restores a requested character roll on reconnect and waits for a click with animations off', async () => {
    useSettings.setState({ dice: 'off' });
    mocks.receive({ type: 'table', sessionId: 'session', campaignId: 'camp', players: [], busy: true, gameState: game, scene: null, playerRoll: check });
    await vi.advanceTimersByTimeAsync(180_000);
    expect(usePlay.getState().playerRoll).toEqual(check);
    expect(mocks.send).not.toHaveBeenCalled();
    usePlay.getState().roll(check.id);
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith({ type: 'roll', rollId: check.id });
    expect(usePlay.getState().playerRoll).toEqual(check);
    mocks.receive({ type: 'player_roll', prompt: null });
    expect(usePlay.getState().playerRoll).toBeNull();
});

it('clears character roll requests on cancellation, errors, and leaving the session', () => {
    mocks.receive({ type: 'player_roll', prompt: check });
    mocks.receive({ type: 'player_roll', prompt: null });
    expect(usePlay.getState().playerRoll).toBeNull();
    mocks.receive({ type: 'player_roll', prompt: check });
    mocks.receive({ type: 'dm_error', error: 'Stopped' });
    expect(usePlay.getState().playerRoll).toBeNull();
    mocks.receive({ type: 'player_roll', prompt: check });
    usePlay.getState().close();
    expect(usePlay.getState().playerRoll).toBeNull();
    expect(mocks.send).not.toHaveBeenCalled();
});

it('waits for a click even with animations off, sends only intent, and never invents a roll', async () => {
    useSettings.setState({ dice: 'off' });
    mocks.receive({ type: 'initiative', prompt });
    await vi.advanceTimersByTimeAsync(180_000);
    expect(usePlay.getState().initiative).toEqual(prompt);
    expect(useAnimations.getState().queue).toEqual([]);
    expect(mocks.send).not.toHaveBeenCalled();
    usePlay.getState().rollInitiative(prompt.id, 'a');
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith({ type: 'roll_initiative', initiativeId: 'ready', characterId: 'a' });
    expect(usePlay.getState().initiative?.entries[0].result).toBeUndefined();
    mocks.receive({ type: 'tool_end', id: 'fight', name: 'start_combat', result: 'Ready', isError: false, events });
    expect(usePlay.getState().initiative).toBeNull();
    expect(useAnimations.getState().queue).toEqual([]);
});

it('keeps the first attack and later narration gated when a player rejoins during initiative', async () => {
    mocks.receive({ type: 'table', sessionId: 'session', campaignId: 'camp', players: [], busy: true, gameState: game, scene: null, initiative: prompt });
    expect(usePlay.getState().revealedInitiatives).toEqual(['fight']);
    const after: GameState = { ...game, currentLocationId: 'after-combat' };
    mocks.receive({ type: 'game_state', state: after, scene: null });
    expect(usePlay.getState().gameState).toEqual(game);
    mocks.receive({ type: 'tool_end', id: 'fight', name: 'start_combat', result: 'The goblin attacks.', isError: false, events });
    mocks.receive({ type: 'text_delta', delta: 'The blow lands.' });
    mocks.receive({ type: 'dm_done', contextTokens: 10, contextWindow: 1000 });
    mocks.receive({ type: 'busy', busy: false });
    expect(usePlay.getState().initiative).toBeNull();
    expect(useAnimations.getState().queue).toEqual(['fight']);
    expect(usePlay.getState().gameState).toEqual(game);
    const { items } = usePlay.getState();
    expect(isHeldBack(items, ['fight'], items.at(-1)!.key)).toBe(true);
    expect(mocks.session).toHaveBeenCalledTimes(1);
    finishAnimation('fight');
    expect(usePlay.getState().gameState).toEqual(after);
    expect(mocks.session).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(0);
});

it('clears readiness on cancellation and navigation without sending any roll', () => {
    mocks.receive({ type: 'initiative', prompt });
    mocks.receive({ type: 'initiative', prompt: null });
    mocks.receive({ type: 'tool_end', id: 'fight', name: 'start_combat', result: 'Canceled', isError: true });
    expect(usePlay.getState().initiative).toBeNull();
    expect(useAnimations.getState().queue).toEqual([]);
    mocks.receive({ type: 'initiative', prompt });
    usePlay.getState().close();
    expect(usePlay.getState().initiative).toBeNull();
    expect(usePlay.getState().revealedInitiatives).toEqual([]);
    expect(mocks.send).not.toHaveBeenCalled();
});

const checkResult = '**Aria** — perception check (DC 13)\nd20: 18 +2 = **20** vs DC 13\n**PASS**';

it('holds skill-check narration until the tray finishes and never rolls again on completion', () => {
    mocks.receive({ type: 'tool_start', id: 'perception', name: 'skill_check', args: { character_name: 'Aria', skill: 'perception' } });
    mocks.receive({ type: 'tool_end', id: 'perception', name: 'skill_check', result: checkResult, isError: false });
    mocks.receive({ type: 'text_delta', delta: 'You spot the wolves.' });
    expect(useAnimations.getState().queue).toEqual(['perception']);
    const items = usePlay.getState().items;
    expect(isHeldBack(items, useAnimations.getState().queue, items.at(-1)!.key)).toBe(true);
    finishAnimation('perception');
    expect(isHeldBack(items, useAnimations.getState().queue, items.at(-1)!.key)).toBe(false);
    expect(mocks.send).not.toHaveBeenCalled();
});

it('shows checks immediately in Instant mode and does not animate failed or unrecognized tools', () => {
    useSettings.setState({ dice: 'off' });
    mocks.receive({ type: 'tool_end', id: 'instant', name: 'skill_check', result: checkResult, isError: false });
    expect(useAnimations.getState().queue).toEqual([]);
    useSettings.setState({ dice: 'full' });
    mocks.receive({ type: 'tool_end', id: 'error', name: 'skill_check', result: checkResult, isError: true });
    mocks.receive({ type: 'tool_end', id: 'canceled', name: 'skill_check', result: 'Canceled', isError: false });
    expect(useAnimations.getState().queue).toEqual([]);
});

it('dismisses a lingering prior dice tray result when a player initiative prompt arrives', () => {
    const prior = presentDice({ who: 'Aria', label: 'Perception check', values: [15], kept: 0, modifier: 2, total: 17 });
    finishDice(useDiceTray.getState().queue[0].id);
    expect(useDiceTray.getState().last).not.toBeNull();
    mocks.receive({ type: 'initiative', prompt });
    expect(useDiceTray.getState().last).toBeNull();
    prior.cancel();
});
