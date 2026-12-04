/**
 * The party lives in the sidebar; scene, map, quests, notes, battles, and character sheets open on demand.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { IconBack, IconCompass, IconMap, IconNote, IconScroll, IconSword, IconUser } from '../components/icons';
import { openSettings } from '../components/SettingsModal';
import { AppShell } from '../components/shell';
import { CharacterSheet } from '../components/sheet/CharacterSheet';
import { Button, IconButton } from '../components/ui';
import { BattlesPanel } from '../play/BattlesPanel';
import { completedEncounters } from '../play/encounters';
import { MapPanel } from '../play/MapPanel';
import { NotesPanel } from '../play/NotesPanel';
import { PlaySurface, type SessionPanelItem } from '../play/PlaySurface';
import { QuestPanel } from '../play/QuestPanel';
import { ScenePanel } from '../play/ScenePanel';
import { SessionPanel } from '../play/SessionPanel';
import { Link, navigate } from '../router';
import { useApp } from '../store/app';
import { myCharacterIds, usePlay } from '../store/play';

type Panel =
    | { kind: 'scene' }
    | { kind: 'map' }
    | { kind: 'quests' }
    | { kind: 'notes' }
    | { kind: 'battles' }
    | { kind: 'character'; characterId: string };

export function PlayPage({ sessionId }: { sessionId: string }) {
    const open = usePlay(s => s.open);
    const close = usePlay(s => s.close);
    const loadError = usePlay(s => s.loadError);
    const loading = usePlay(s => s.loading);
    const campaignId = usePlay(s => s.campaignId);
    const party = usePlay(s => s.party);
    const players = usePlay(s => s.players);
    const gameState = usePlay(s => s.gameState);
    const scene = usePlay(s => s.scene);
    const items = usePlay(s => s.items);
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
    const showingScene = panel?.kind === 'scene';
    const showingMap = panel?.kind === 'map';
    const showingQuests = panel?.kind === 'quests';
    const showingNotes = panel?.kind === 'notes';
    const showingBattles = panel?.kind === 'battles';

    const activeQuestCount = (gameState?.quests ?? []).filter(q => q.status === 'active').length;
    const dmNotesCount = gameState?.notes?.length ?? 0;
    const battleCount = useMemo(() => {
        const past = loading ? 0 : completedEncounters(items).length;
        return past + (gameState?.combat?.active ? 1 : 0);
    }, [items, loading, gameState?.combat?.active]);

    const panelItems: SessionPanelItem[] = [
        {
            id: 'scene',
            label: 'Scene',
            icon: <IconCompass size={17} />,
            active: showingScene,
            controlsId: panelId,
            ariaLabel: showingScene ? 'Close current scene' : 'Open current scene',
            onSelect: button => {
                launcher.current = button;
                if (showingScene) closePanel(); else setPanel({ kind: 'scene' });
            },
        },
        {
            id: 'map',
            label: 'Map',
            icon: <IconMap size={17} />,
            active: showingMap,
            controlsId: panelId,
            ariaLabel: showingMap ? 'Close adventure map' : 'Open adventure map',
            onSelect: button => {
                launcher.current = button;
                if (showingMap) closePanel(); else setPanel({ kind: 'map' });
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
        {
            id: 'notes',
            label: 'Notes',
            icon: <IconNote size={17} />,
            badge: dmNotesCount,
            active: showingNotes,
            controlsId: panelId,
            ariaLabel: showingNotes
                ? 'Close notes'
                : dmNotesCount > 0 ? `Open notes (${dmNotesCount} tracked)` : 'Open notes',
            onSelect: button => {
                launcher.current = button;
                if (showingNotes) closePanel(); else setPanel({ kind: 'notes' });
            },
        },
        {
            id: 'battles',
            label: 'Battles',
            icon: <IconSword size={17} />,
            badge: battleCount,
            active: showingBattles,
            controlsId: panelId,
            ariaLabel: showingBattles
                ? 'Close battles log'
                : battleCount > 0 ? `Open battles log (${battleCount})` : 'Open battles log',
            onSelect: button => {
                launcher.current = button;
                if (showingBattles) closePanel(); else setPanel({ kind: 'battles' });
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

    const panelMeta = character
        ? { title: character.name, eyebrow: 'Character sheet' }
        : showingMap
            ? { title: 'Map', eyebrow: 'Adventure map' }
            : showingQuests
                ? { title: 'Quests', eyebrow: 'Quest log' }
                : showingNotes
                    ? { title: 'Notes', eyebrow: 'Session notes' }
                    : showingBattles
                        ? { title: 'Battles', eyebrow: 'Combat log' }
                        : { title: scene?.location.name ?? 'Scene', eyebrow: 'Current scene' };

    return (
        <div className="h-dvh flex flex-col overflow-hidden">
            <PlaySurface key={sessionId} sessionId={sessionId} onOpenSettings={() => openSettings()} panelItems={panelItems} onClosePanel={dismissPanel}
                characterNavigation={{ activeId: character?.id, controlsId: panelId, onSelect: (id, button) => {
                    launcher.current = button;
                    if (character?.id === id) closePanel(); else openCharacter(id);
                } }}
                panel={panel ? ({ encounters, openEncounter, openLiveBattle }) => (
                    <SessionPanel
                        id={panelId}
                        title={panelMeta.title}
                        eyebrow={panelMeta.eyebrow}
                        wide={showingMap}
                        onClose={closePanel}
                        actions={character && <>
                            <IconButton label="Back to scene" onClick={() => setPanel({ kind: 'scene' })}><IconBack size={16} /></IconButton>
                            <Link to={`/characters/${character.id}`} className="text-xs text-accent hover:underline px-2">Edit</Link>
                        </>}
                    >
                        {character ? (
                            <CharacterSheet character={character} dying={dyingPCs?.[character.id]} gameState={gameState} campaignId={campaignId} />
                        ) : showingMap ? (
                            <div className="p-3"><MapPanel onOpenNotes={() => setPanel({ kind: 'notes' })} /></div>
                        ) : showingQuests ? (
                            <div className="p-3"><QuestPanel /></div>
                        ) : showingNotes ? (
                            <div className="p-3"><NotesPanel /></div>
                        ) : showingBattles ? (
                            <div className="p-3"><BattlesPanel encounters={encounters} onOpenEncounter={openEncounter} onOpenLiveBattle={openLiveBattle} /></div>
                        ) : (
                            <div className="p-3">
                                <ScenePanel
                                    onOpenMap={() => setPanel({ kind: 'map' })}
                                    onOpenNotes={() => setPanel({ kind: 'notes' })}
                                    onOpenLiveBattle={openLiveBattle}
                                />
                            </div>
                        )}
                    </SessionPanel>
                ) : null}
            />
        </div>
    );
}
