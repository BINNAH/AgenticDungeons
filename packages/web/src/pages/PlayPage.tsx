/**
 * The session fills the viewport. Party and scene details open on demand.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { IconBack, IconUser, IconUsers } from '../components/icons';
import { CharacterSheet } from '../components/sheet/CharacterSheet';
import { Button, IconButton, Modal, Toggle } from '../components/ui';
import { SessionPanel } from '../play/SessionPanel';
import { TablePanel } from '../play/TablePanel';
import { PlaySurface, type SessionPanelItem } from '../play/PlaySurface';
import { Link, navigate } from '../router';
import { useApp } from '../store/app';
import { browserPlayer, myCharacterIds, usePlay } from '../store/play';
import { useSettings, type BattleRollAdvance, type DiceMode, type PlayerVoiceMode } from '../store/settings';
import { DiceAppearanceSettings } from '../dice/DiceAppearanceSettings';

function TableSettings({ onClose }: { onClose: () => void }) {
    const s = useSettings();
    const ttsEnabled = usePlay(st => st.ttsEnabled);
    const status = useApp(st => st.status);
    const campaignId = usePlay(st => st.campaignId);
    const party = usePlay(st => st.party);
    const players = usePlay(st => st.players);
    const mine = party.filter(c => myCharacterIds(players).includes(c.id));
    const row = (label: string, hint: string, control: React.ReactNode) => (
        <div className="flex items-center gap-3 py-3 border-b border-line last:border-0">
            <div className="flex-1">
                <div className="text-sm text-ink">{label}</div>
                <div className="text-[11px] text-dim">{hint}</div>
            </div>
            {control}
        </div>
    );
    return (
        <Modal title="Player settings" onClose={onClose}>
            {row('DM and NPC voices', !status?.tts.enabled ? 'Voice is off on the server (TTS_PROVIDER).' : ttsEnabled ? 'Hear narration and NPC dialogue here.' : 'Voice is off for this campaign (campaign settings).',
                <Toggle label="DM voice" checked={s.voice} onChange={v => { s.set({ voice: v }); if (v) browserPlayer.unlock(); }} />)}
            {row('Player voices', 'Hear each player in their character’s selected voice. Out-of-character messages stay silent.', (
                <select aria-label="Player voices" value={s.playerVoice} onChange={e => { s.set({ playerVoice: e.target.value as PlayerVoiceMode }); browserPlayer.unlock(); }}
                    className="bg-bg border border-line rounded-lg px-2 py-1.5 text-sm text-ink">
                    <option value="dialogue">Dialogue only</option><option value="whole">Whole message</option><option value="off">Off</option>
                </select>
            ))}
            {row('Hear my character', 'Play your own submitted dialogue on this device too.',
                <Toggle label="Hear my character" checked={s.hearSelf} onChange={v => s.set({ hearSelf: v })} />)}
            {row('Sound effects', 'Dice, hits, and fanfares.', <Toggle label="Sound effects" checked={s.sfx} onChange={v => s.set({ sfx: v })} />)}
            {row('Dice & battle animations', '3D dice, then the result. Quick speeds up rolls; Instant skips animation.', (
                <select aria-label="Dice animations" value={s.dice} onChange={e => s.set({ dice: e.target.value as DiceMode })} className="bg-bg border border-line rounded-lg px-2 py-1.5 text-sm text-ink">
                    <option value="full">Cinematic</option>
                    <option value="quick">Quick</option>
                    <option value="off">Instant</option>
                </select>
            ))}
            {row('After battle rolls', 'Pause with a Continue button after each combat roll, or advance automatically.', (
                <select aria-label="After battle rolls" value={s.battleRollAdvance} onChange={e => s.set({ battleRollAdvance: e.target.value as BattleRollAdvance })} className="bg-bg border border-line rounded-lg px-2 py-1.5 text-sm text-ink">
                    <option value="confirm">Wait to continue</option>
                    <option value="auto">Auto-continue</option>
                </select>
            ))}
            {mine.map(character => <div key={character.id} className="pt-5"><DiceAppearanceSettings character={character} /></div>)}
            <div className="pt-3"><a href="/diceroll" target="_blank" rel="noopener noreferrer" className="text-xs text-accent hover:underline">Open dice playground ↗</a></div>
            {campaignId && <div className="pt-3"><Link to={`/campaigns/${campaignId}`} className="text-xs text-accent hover:underline">Campaign settings (party, narrator voice) →</Link></div>}
        </Modal>
    );
}

type Panel = { kind: 'table' } | { kind: 'character'; characterId: string };

export function PlayPage({ sessionId }: { sessionId: string }) {
    const open = usePlay(s => s.open);
    const close = usePlay(s => s.close);
    const loadError = usePlay(s => s.loadError);
    const campaignId = usePlay(s => s.campaignId);
    const party = usePlay(s => s.party);
    const players = usePlay(s => s.players);
    const gameState = usePlay(s => s.gameState);
    const dyingPCs = gameState?.dyingPCs;
    const notice = usePlay(s => s.notice);
    const dismissNotice = usePlay(s => s.dismissNotice);
    const toast = useApp(s => s.toast);

    const [panel, setPanel] = useState<Panel | null>(null);
    const [settings, setSettingsOpen] = useState(false);
    const panelId = useId();
    const launcher = useRef<HTMLButtonElement | null>(null);
    const dismissPanel = useCallback(() => setPanel(null), []);
    const closePanel = useCallback(() => {
        dismissPanel();
        if (launcher.current?.isConnected && launcher.current.getClientRects().length) launcher.current.focus();
    }, [dismissPanel]);

    useEffect(() => {
        void open(sessionId);
        return () => close();
    }, [sessionId, open, close]);

    useEffect(() => {
        if (!notice) return;
        toast(notice, 'error');
        dismissNotice();
    }, [notice, toast, dismissNotice]);

    const character = panel?.kind === 'character' ? party.find(c => c.id === panel.characterId) : undefined;
    const myIds = myCharacterIds(players);
    const mine = party.find(c => myIds.includes(c.id));
    const openCharacter = (id: string) => setPanel({ kind: 'character', characterId: id });
    const showingTable = !!panel && !character;
    const panelItems: SessionPanelItem[] = [
        {
            id: 'table',
            label: 'Table',
            icon: <IconUsers size={17} />,
            active: showingTable,
            controlsId: panelId,
            ariaLabel: showingTable ? 'Close table details' : 'Open table details',
            onSelect: button => {
                launcher.current = button;
                if (showingTable) closePanel(); else setPanel({ kind: 'table' });
            },
        },
        ...((mine || character) ? [{
            id: 'character',
            label: 'Character',
            icon: <IconUser size={17} />,
            active: !!character,
            controlsId: panelId,
            ariaLabel: character ? 'Close character sheet' : 'Open your character sheet',
            onSelect: (button: HTMLButtonElement) => {
                launcher.current = button;
                if (character) closePanel(); else if (mine) openCharacter(mine.id);
            },
        }] : []),
    ];

    if (loadError) {
        return (
            <div className="flex-1 flex flex-col items-center justify-center gap-4 p-6 text-center">
                <p className="text-sm text-red-300">{loadError}</p>
                <Button onClick={() => navigate('/campaigns')}>Back to campaigns</Button>
            </div>
        );
    }

    return (
        <div className="h-dvh flex flex-col overflow-hidden">
            <PlaySurface key={sessionId} sessionId={sessionId} onOpenSettings={() => setSettingsOpen(true)} panelItems={panelItems} onClosePanel={dismissPanel}
                panel={panel && <SessionPanel id={panelId} title={character?.name ?? 'Your table'} onClose={closePanel}
                    actions={character && <>
                        <IconButton label="Back to table details" onClick={() => setPanel({ kind: 'table' })}><IconBack size={16} /></IconButton>
                        <Link to={`/characters/${character.id}`} className="text-xs text-accent hover:underline px-2">Edit</Link>
                    </>}>
                    {character ? <CharacterSheet character={character} dying={dyingPCs?.[character.id]} gameState={gameState} campaignId={campaignId} />
                        : <div className="p-3"><TablePanel onOpenCharacter={openCharacter} /></div>}
                </SessionPanel>} />
            {settings && <TableSettings onClose={() => setSettingsOpen(false)} />}
        </div>
    );
}
