// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { expressionForDirection, EXPRESSION_VARIANTS } from '@agentic-dungeons/server/portrait-expressions';
import { CampaignPortraitSettings } from '../src/components/CampaignPortraitSettings';
import type { CampaignPortrait } from '../src/lib/types';
import { DmMessage } from '../src/play/items';
import { splitDialogueBlocks } from '../src/play/dialogue';
import { narrationDirection, portraitForCue, speakerPortrait } from '../src/play/portrait-expressions';
import { applyLive } from '../src/play/transcript';
import { usePlay, useNarration } from '../src/store/play';
import { useApp } from '../src/store/app';
import { api } from '../src/lib/api';

const dm: CampaignPortrait = { subject: 'dm', progressId: 'campaign:c:dm', name: 'Dungeon Master', appearance: 'Silver hair, green cloak',
    enabled: true, generating: false, portraits: [{ key: 'main', label: 'Neutral', url: '/dm.png' }, { key: 'happy', label: 'Happy', url: '/dm-happy.png' }] };
const npc: CampaignPortrait = { ...dm, subject: 'npc:maren', name: 'Elder Maren', portraits: [
    { key: 'main', label: 'Neutral', url: '/maren.png' }, { key: 'scared', label: 'Scared', url: '/maren-scared.png' },
] };
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => {
    await act(async () => root.unmount()); container.remove();
    usePlay.setState({ campaignPortraits: [] }); useNarration.setState({ key: null, playing: false, speech: null });
    useApp.setState({ status: null, portraits: {} }); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

it('separates visible emotion from delivery and falls back to available portraits', () => {
    const available = new Set(EXPRESSION_VARIANTS.map(v => v.key));
    expect(expressionForDirection('panicked, shouting', available)).toBe('scared');
    expect(expressionForDirection('excited, shouting', available)).toBe('excited');
    expect(expressionForDirection('shouting', available)).toBeNull();
    expect(expressionForDirection('not angry, quietly', available)).toBeNull();
    expect(expressionForDirection('neutral', available)).toBeNull();
    expect(expressionForDirection('flat, one eye boring into you', available)).toBe('skeptical');
    expect(expressionForDirection('flat, dangerous', available)).toBe('angry');
    expect(expressionForDirection('dry, unimpressed', available)).toBe('skeptical');
    expect(expressionForDirection('seething', available)).toBe('angry');
    expect(expressionForDirection('growling', available)).toBe('angry');
    expect(expressionForDirection('bellowing', available)).toBe('angry');
    expect(expressionForDirection('hard as flint', available)).toBe('determined');
    expect(expressionForDirection('voice like gravel, very quiet', available)).toBeNull();
    expect(expressionForDirection('awkward, patting the air', available)).toBe('confused');
    expect(portraitForCue(dm.portraits, 'afraid')).toBe('/dm.png');
    expect(portraitForCue(dm.portraits, 'warm smile')).toBe('/dm-happy.png');
    expect(speakerPortrait('Maren', [dm, npc])?.subject).toBe(npc.subject);
    expect(speakerPortrait('Maren', [npc, { ...npc, name: 'Maren the Younger' }])).toBeUndefined();
});

it('shows campaign portrait controls even without an image provider', () => {
    const html = renderToStaticMarkup(createElement(CampaignPortraitSettings, { campaignId: 'c', initial: [dm, npc] }));
    expect(html).toContain('Show DM portrait');
    expect(html).toContain('Silver hair, green cloak');
    expect(html).toContain('Elder Maren');
    expect(html).toContain('/dm.png');
    expect(html).toContain('Settings → Providers');
});

it('uses NPC expression cues on dialogue while rendering narration without a DM portrait', async () => {
    usePlay.setState({ campaignPortraits: [dm, npc] });
    const item = { kind: 'dm' as const, key: 'dm1', text: '*(warm)* Welcome back.\n\n**Maren** *(panicked, shouting)*: "Run!"', thinking: '', streaming: false, timestamp: 1 };
    await act(async () => root.render(createElement(DmMessage, { item })));
    const html = container.innerHTML;
    expect(html).not.toContain('/dm-happy.png');
    expect(html).not.toContain('/dm.png');
    expect(html).toContain('Welcome back.');
    expect(html).toContain('/maren-scared.png');
});

it('uses explicit [mood] tags on NPC dialogue, hides them from chat, and honors [neutral]', async () => {
    usePlay.setState({ campaignPortraits: [npc] });
    const scaredItem = { kind: 'dm' as const, key: 'dm-mood-1', text: '**Maren** [scared] *(voice like gravel, very quiet)*: "They are at the gate."', thinking: '', streaming: false, timestamp: 1 };
    await act(async () => root.render(createElement(DmMessage, { item: scaredItem })));
    expect(container.querySelector('img')?.getAttribute('src')).toBe('/maren-scared.png');
    expect(container.textContent).not.toContain('[scared]');
    expect(container.textContent).toContain('(voice like gravel, very quiet)');

    const neutralItem = { kind: 'dm' as const, key: 'dm-mood-2', text: '**Maren** [neutral] *(panicked)*: "Steady now."', thinking: '', streaming: false, timestamp: 2 };
    await act(async () => root.render(createElement(DmMessage, { item: neutralItem })));
    expect(container.querySelector('img')?.getAttribute('src')).toBe('/maren.png');
    expect(container.textContent).not.toContain('[neutral]');
});

it('follows the currently spoken beat without choosing an emotion from the dialogue text', async () => {
    usePlay.setState({ campaignPortraits: [npc] });
    const item = { kind: 'dm' as const, key: 'dm1', text: '**Maren** *(panicked)*: "Run!"\n**Maren** *(neutral)*: "That frightened man is gone."', thinking: '', streaming: false, timestamp: 1 };
    await act(async () => root.render(createElement(DmMessage, { item })));
    expect(container.querySelector('img')?.getAttribute('src')).toBe('/maren.png');
    await act(async () => { useNarration.setState({ key: 'dm1', playing: true, speech: { speaker: 'Maren', text: 'Run!', previous: [] } }); });
    expect(container.querySelector('img')?.getAttribute('src')).toBe('/maren-scared.png');
    await act(async () => { useNarration.setState({ speech: { speaker: 'Maren', text: 'That frightened man is gone.', previous: [{ speaker: 'Maren', text: 'Run!' }] } }); });
    expect(container.querySelector('img')?.getAttribute('src')).toBe('/maren.png');
});

it('saves the visibility toggle and requests expressions for the chosen campaign subject', async () => {
    vi.spyOn(api, 'campaignPortraits').mockResolvedValue([dm, npc]);
    const update = vi.spyOn(api, 'updateCampaignPortrait').mockResolvedValue([dm, npc]);
    const generate = vi.spyOn(api, 'generateCampaignPortraits').mockResolvedValue({ started: true });
    useApp.setState({ status: { dm: { ready: false, hint: '' }, tts: { enabled: false }, images: { enabled: true, provider: 'test' } } });
    await act(async () => root.render(createElement(CampaignPortraitSettings, { campaignId: 'c', initial: [dm, npc] })));
    await act(async () => { container.querySelector<HTMLButtonElement>('[aria-label="Show DM portrait"]')!.click(); });
    expect(update).toHaveBeenCalledWith('c', 'dm', { appearance: dm.appearance, enabled: false });
    await act(async () => { [...container.querySelectorAll('button')].find(b => b.textContent?.includes('Generate expressions'))!.click(); });
    expect(generate).toHaveBeenCalledWith('c', 'dm', 'expressions');
});

it('splits narrator mood changes into stable beats', () => {
    const blocks = splitDialogueBlocks('*(warm)* Welcome.\n\n*(hushed, ominous)* A shadow passes.');
    expect(blocks).toHaveLength(2);
    expect(blocks.map(b => b.kind === 'narration' ? narrationDirection(b.text) : '')).toEqual(['warm', 'hushed, ominous']);
});

it('clears stale progress when reconnecting after a missed completion event', async () => {
    vi.spyOn(api, 'campaignPortraits').mockResolvedValue([dm]);
    useApp.setState({ portraits: { [dm.progressId]: { done: 3, total: 12, variant: 'happy' } } });
    await act(async () => root.render(createElement(CampaignPortraitSettings, { campaignId: 'c', initial: [{ ...dm, generating: true }] })));
    expect(useApp.getState().portraits[dm.progressId]).toBeUndefined();
    expect(container.querySelector('progress')).toBeNull();
});

it('applies live player_portrait updates to the matching player transcript item', () => {
    const start = applyLive([], {
        type: 'player_message', messageId: 'm1', playerId: 'p1', speaker: 'Poop Man',
        text: 'I tell a super funny joke', portraitUrl: '/portraits/main.png', timestamp: 1,
    });
    const updated = applyLive(start, {
        type: 'player_portrait', messageId: 'm1', portraitUrl: '/portraits/laughing.png',
    });
    expect(updated).toHaveLength(1);
    expect(updated[0].kind === 'player' && updated[0].portraitUrl).toBe('/portraits/laughing.png');
});

it('matches numbered improvised enemies via speakerPortrait and shows a live painting state before the portrait arrives', async () => {
    const militia: CampaignPortrait = {
        subject: 'custom:millhaven-militia',
        progressId: 'campaign:c:custom:millhaven-militia',
        name: 'Millhaven Militia',
        appearance: 'Grim village guard',
        enabled: true,
        generating: false,
        portraits: [{ key: 'main', label: 'Neutral', url: '/militia.png' }],
    };
    expect(speakerPortrait('Millhaven Militia 1', [dm, militia])?.subject).toBe(militia.subject);
    expect(speakerPortrait('Millhaven Militia 2', [dm, militia])?.subject).toBe(militia.subject);

    const farmerPainting: CampaignPortrait = {
        subject: 'custom:outraged-farmer',
        progressId: 'campaign:c:custom:outraged-farmer',
        name: 'Outraged Farmer',
        appearance: 'Sun-weathered outraged farmer',
        enabled: true,
        generating: true,
        portraits: [],
    };
    usePlay.setState({ campaignPortraits: [farmerPainting] });
    const item = { kind: 'dm' as const, key: 'dm2', text: '**Outraged Farmer** *(sputtering)*: "Our drinking water!"', thinking: '', streaming: false, timestamp: 2 };
    await act(async () => root.render(createElement(DmMessage, { item })));
    expect(container.querySelector('[aria-label="Painting portrait for Outraged Farmer"]')).not.toBeNull();
    expect(container.querySelector('img')).toBeNull();

    // Once generation finishes and campaignPortraits updates, the finished portrait pops in live.
    await act(async () => {
        usePlay.setState({
            campaignPortraits: [{
                ...farmerPainting,
                generating: false,
                portraits: [{ key: 'main', label: 'Neutral', url: '/farmer.png' }],
            }],
        });
    });
    expect(container.querySelector('[aria-label="Painting portrait for Outraged Farmer"]')).toBeNull();
    expect(container.querySelector('img')?.getAttribute('src')).toBe('/farmer.png');
});
