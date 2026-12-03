/**
 * The party lives in the sidebar; character sheets and scene details open on demand.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { IconBack, IconScroll, IconUser, IconUsers } from '../components/icons';
import { openSettings } from '../components/SettingsModal';
import { AppShell } from '../components/shell';
import { CharacterSheet } from '../components/sheet/CharacterSheet';
import { Button, IconButton } from '../components/ui';
import { QuestPanel } from '../play/QuestPanel';
import { SessionPanel } from '../play/SessionPanel';
import { TablePanel } from '../play/TablePanel';
import { PlaySurface, type SessionPanelItem } from '../play/PlaySurface';
import { Link, navigate } from '../router';
import { useApp } from '../store/app';
import { myCharacterIds, usePlay } from '../store/play';

type Panel = { kind: 'table' } | { kind: 'quests' } | { kind: 'character'; characterId: string };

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
    const showingTable = panel?.kind === 'table';
    const showingQuests = panel?.kind === 'quests';
    const activeQuestCount = (gameState?.quests ?? []).filter(q => q.status === 'active').length;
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
        {
            id: 'quests',
            label: 'Quests',
            icon: <IconScroll size={17} />,
            badge: activeQuestCount,
            active: showingQuests,
            controlsId: panelId,
            ariaLabel: showingQuests
                ? 'Close quest log'
                : activeQuestCount > 0 ? `Open quest log (${activeQuestCount} active)` : 'Open quest log',
            onSelect: button => {
                launcher.current = button;
                if (showingQuests) closePanel(); else setPanel({ kind: 'quests' });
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
            <AppShell>
                <main className="max-w-3xl mx-auto px-4 sm:px-8 py-16 flex flex-col items-center justify-center gap-4 text-center">
                    <p className="text-sm text-red-300">{loadError}</p>
                    <Button onClick={() => navigate('/campaigns')}>Back to campaigns</Button>
                </main>
            </AppShell>
        );
    }

    return (
        <div className="h-dvh flex flex-col overflow-hidden">
            <PlaySurface key={sessionId} sessionId={sessionId} onOpenSettings={() => openSettings()} panelItems={panelItems} onClosePanel={dismissPanel}
                characterNavigation={{ activeId: character?.id, controlsId: panelId, onSelect: (id, button) => {
                    launcher.current = button;
                    if (character?.id === id) closePanel(); else openCharacter(id);
                } }}
                panel={panel && <SessionPanel id={panelId} title={character?.name ?? (showingQuests ? 'Quests' : 'Your table')} onClose={closePanel}
                    actions={character && <>
                        <IconButton label="Back to table details" onClick={() => setPanel({ kind: 'table' })}><IconBack size={16} /></IconButton>
                        <Link to={`/characters/${character.id}`} className="text-xs text-accent hover:underline px-2">Edit</Link>
                    </>}>
                    {character ? <CharacterSheet character={character} dying={dyingPCs?.[character.id]} gameState={gameState} campaignId={campaignId} />
                        : showingQuests ? <div className="p-3"><QuestPanel /></div>
                            : <div className="p-3"><TablePanel onOpenCharacter={openCharacter} /></div>}
                </SessionPanel>} />
        </div>
    );
}
