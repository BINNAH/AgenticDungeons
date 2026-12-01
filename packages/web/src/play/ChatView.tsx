/**
 * The scrolling chat: virtualized (long sessions stay fast), follows new
 * output while you're at the bottom, and holds back everything after a
 * combat card until its dice have finished rolling.
 */
import { useCallback, useMemo, useRef, useState } from 'react';
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso';
import { IconChevronDown, IconSword } from '../components/icons';
import { Avatar, cx } from '../components/ui';
import { socket } from '../lib/socket';
import type { StartLocation } from '../lib/types';
import { useAnimations } from '../store/animation';
import { myCharacterIds, usePlay } from '../store/play';
import { useCast } from './cast';
import { EncounterCard } from './EncounterCard';
import { groupEncounters } from './encounters';
import { DmMessage, MarkdownText, Notice, PlayerLine, StartLocationCard, ToolCard } from './items';
import { LocationPicture } from './LocationPicture';
import { holdIndex, type Item } from './transcript';

interface ListContext {
    compact: boolean;
    thinking: boolean;
    holding: boolean;
    startLocation: StartLocation | null;
    startPicture: string | null;
}

function Footer({ context }: { context?: ListContext }) {
    return (
        <div className="max-w-3xl mx-auto px-3 sm:px-5 pt-1 pb-4 min-h-6">
            {context?.holding ? (
                <div className="flex items-center gap-2 text-xs text-dim py-2 animate-pulse"><IconSword size={13} /> Resolving combat…</div>
            ) : context?.thinking ? (
                <div className="flex items-center gap-2.5 text-xs text-dim py-2">
                    <span className="inline-flex gap-1">
                        {[0, 1, 2].map(i => <span key={i} className="w-1.5 h-1.5 rounded-full bg-gold/70 animate-bounce" style={{ animationDelay: `${i * 120}ms` }} />)}
                    </span>
                    The DM is thinking…
                </div>
            ) : null}
        </div>
    );
}

function Header({ context }: { context?: ListContext }) {
    if (context?.compact) return <div className="h-1" />;
    if (context?.startLocation && context.startPicture) {
        return (
            <div className="max-w-3xl mx-auto px-3 sm:px-5 pt-3 pb-1.5">
                <StartLocationCard location={context.startLocation} picture={context.startPicture} />
            </div>
        );
    }
    return <div className="h-3" />;
}

export function Transcript({ compact = false }: { compact?: boolean }) {
    const items = usePlay(s => s.items);
    const party = usePlay(s => s.party);
    const players = usePlay(s => s.players);
    const busy = usePlay(s => s.busy);
    const startLocation = usePlay(s => s.startLocation);
    const scene = usePlay(s => s.scene);
    const pictures = usePlay(s => s.pictures);
    const queue = useAnimations(s => s.queue);
    const cast = useCast();
    const list = useRef<VirtuosoHandle>(null);
    // Follow new output (including a streaming message or combat card growing)
    // until the reader scrolls up; reaching the bottom again resumes following.
    const stick = useRef(true);
    const [following, setFollowing] = useState(true);
    // Keep expanded cards open when virtualization temporarily unmounts them.
    const [openEncounters, setOpenEncounters] = useState<Set<string>>(() => new Set());
    const unstick = () => {
        if (!stick.current) return;
        stick.current = false;
        setFollowing(false);
    };
    const restick = () => {
        stick.current = true;
        setFollowing(true);
    };
    const toBottom = (behavior: 'auto' | 'smooth' = 'auto') => list.current?.scrollToIndex({ index: 'LAST', align: 'end', behavior });
    const touchY = useRef(0);
    const scroller = useCallback((el: HTMLElement | Window | null) => {
        if (!(el instanceof HTMLElement)) return;
        el.addEventListener('wheel', e => { if (e.deltaY < 0) unstick(); }, { passive: true });
        el.addEventListener('touchstart', e => { touchY.current = e.touches[0]?.clientY ?? 0; }, { passive: true });
        el.addEventListener('touchmove', e => { if ((e.touches[0]?.clientY ?? 0) > touchY.current + 8) unstick(); }, { passive: true });
        el.addEventListener('keydown', e => { if (['ArrowUp', 'PageUp', 'Home'].includes(e.key)) unstick(); });
    }, []);

    // Everything after the first still-animating combat card waits for it.
    const holdAt = holdIndex(items, queue);
    const revealed = useMemo(() => holdAt === -1 ? items : items.slice(0, holdAt + 1), [items, holdAt]);
    const grouped = useMemo(() => groupEncounters(revealed, queue), [revealed, queue]);
    // Rolls remain in the battlefield's log; the inset is for the conversation.
    const visible = compact ? grouped.filter(item => item.kind !== 'tool' && (item.kind !== 'dm' || item.text.trim())) : grouped;

    const myNames = useMemo(() => {
        const ids = new Set(myCharacterIds(players));
        return party.filter(c => ids.has(c.id)).map(c => c.name);
    }, [party, players]);
    const portraitByName = useMemo(() => new Map(party.map(c => [c.name.toLowerCase(), c.portraitUrl])), [party]);

    const last = revealed.at(-1);
    const streaming = last?.kind === 'dm' && last.streaming;
    const openingLocation: StartLocation | null = startLocation
        ?? (scene ? { id: scene.location.id, name: scene.location.name, type: scene.location.type, description: '' } : null);
    const openingPicture = openingLocation ? pictures[openingLocation.name] ?? null : null;
    const context: ListContext = {
        compact,
        thinking: busy && !streaming && holdAt === -1,
        holding: holdAt !== -1 && holdAt < items.length - 1,
        startLocation: openingLocation,
        startPicture: openingPicture,
    };

    const render = (item: Item) => {
        if (compact && (item.kind === 'dm' || item.kind === 'player')) return (
            <div className={cx('compact-chat-message', item.kind === 'player' && 'is-player')}>
                <div className="compact-chat-speaker">{item.kind === 'dm' ? 'Dungeon Master' : item.speaker}</div>
                <MarkdownText text={item.text} className={item.kind === 'dm' && item.streaming ? 'stream-caret' : undefined} />
            </div>
        );
        switch (item.kind) {
            case 'player': {
                const mine = item.playerId ? item.playerId === socket.playerId : myNames.length > 0 && item.speaker === myNames.join(' & ');
                const first = item.speaker.split(' & ')[0].toLowerCase();
                return <PlayerLine item={item} mine={mine} portraitUrl={portraitByName.get(first) ?? null} />;
            }
            case 'dm': return <DmMessage item={item} portrait={cast.portrait} />;
            case 'tool': return <ToolCard item={item} />;
            case 'notice': return <Notice item={item} />;
        }
    };

    return (
        <div className="relative flex-1 min-h-0">
            <Virtuoso
                ref={list}
                className="h-full"
                data={visible}
                context={context}
                computeItemKey={(_, item) => item.key}
                initialTopMostItemIndex={{ index: 'LAST', align: 'end' }}
                scrollerRef={scroller}
                followOutput={() => (stick.current ? 'smooth' : false)}
                totalListHeightChanged={() => { if (stick.current) toBottom(); }}
                atBottomStateChange={bottom => { if (bottom) restick(); }}
                atBottomThreshold={120}
                increaseViewportBy={{ top: 800, bottom: 400 }}
                itemContent={(index, item) => <div className="max-w-3xl mx-auto px-3 sm:px-5 py-1.5">
                    {item.kind === 'encounter' ? <EncounterCard encounter={item} cast={cast} open={openEncounters.has(item.key)}
                        onToggle={() => {
                            unstick();
                            setOpenEncounters(previous => {
                                const next = new Set(previous);
                                if (next.has(item.key)) next.delete(item.key); else next.add(item.key);
                                return next;
                            });
                            // Keep the toggle in view as the virtual row changes height.
                            requestAnimationFrame(() => list.current?.scrollToIndex({ index, align: 'start' }));
                        }} renderItem={render} /> : render(item)}
                </div>}
                components={{ Header, Footer }}
            />
            {!following && (
                <button
                    type="button"
                    onClick={() => { restick(); toBottom('smooth'); }}
                    className="absolute bottom-3 left-1/2 -translate-x-1/2 z-10 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-surface2/95 backdrop-blur border border-line text-xs text-ink shadow-lg hover:bg-raised"
                >
                    <IconChevronDown size={14} /> Latest
                </button>
            )}
        </div>
    );
}

/** What a brand-new session shows before anyone speaks. */
export function SessionIntro({ onPick }: { onPick: (text: string) => void }) {
    const party = usePlay(s => s.party);
    const campaignName = usePlay(s => s.campaignName);
    const scene = usePlay(s => s.scene);
    const startLocation = usePlay(s => s.startLocation);
    const pictures = usePlay(s => s.pictures);
    const locName = startLocation?.name ?? scene?.location.name ?? null;
    const picture = locName ? pictures[locName] : undefined;
    const openers = [
        "Let's begin our adventure!",
        'I look around and take in my surroundings.',
        'What do I know about this place?',
        'Is there anyone nearby I can talk to?',
    ];
    return (
        <div className="flex-1 overflow-y-auto">
            <div className={cx('mx-auto px-4 py-8 flex flex-col items-center gap-6 text-center', picture ? 'max-w-xl' : 'max-w-md py-10')}>
                {picture && locName ? (
                    <LocationPicture name={locName} url={picture} className="w-full anim-fade-in shadow-lg" />
                ) : (
                    <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-red-500/20 to-violet-500/20 flex items-center justify-center text-3xl">🐉</div>
                )}
                <div>
                    <h2 className="font-display text-2xl text-ink">{campaignName || 'A new session'}</h2>
                    <p className="text-sm text-dim mt-1">{scene ? `${scene.adventure} · ${scene.location.name}` : 'Your AI Dungeon Master awaits.'}</p>
                </div>
                {party.length > 0 && (
                    <div className="flex flex-wrap justify-center gap-2">
                        {party.map(c => (
                            <span key={c.id} className="inline-flex items-center gap-1.5 pl-1 pr-2.5 py-1 rounded-full bg-surface border border-line text-xs">
                                <Avatar name={c.name} url={c.portraitUrl} size="sm" />
                                <span className="text-ink">{c.name}</span>
                                <span className="text-dim">{c.class ?? ''}</span>
                            </span>
                        ))}
                    </div>
                )}
                <div className="w-full max-w-md flex flex-col gap-2">
                    {openers.map(text => (
                        <button key={text} type="button" onClick={() => onPick(text)}
                            className="text-left px-4 py-3 rounded-xl bg-surface hover:bg-surface2 border border-line text-sm text-dim hover:text-ink transition-colors">
                            {text}
                        </button>
                    ))}
                </div>
            </div>
        </div>
    );
}
