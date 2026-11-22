/**
 * Where you type what your character does, plus picking which character(s)
 * you play at this table.
 */
import { useEffect, useRef, useState } from 'react';
import { IconSend, IconStop, IconUsers } from '../components/icons';
import { Avatar, Button, cx, Modal } from '../components/ui';
import { getPlayerName } from '../lib/identity';
import type { PartyMember, PlayerInfo } from '../lib/types';
import { useApp } from '../store/app';
import { myCharacterIds, usePlay } from '../store/play';

function holderOf(players: PlayerInfo[], characterId: string): PlayerInfo | undefined {
    return players.find(p => p.characterIds.includes(characterId));
}

/** Claim or release characters. Several per player is fine (one person running two heroes). */
export function ClaimDialog({ onClose }: { onClose: () => void }) {
    const party = usePlay(s => s.party);
    const players = usePlay(s => s.players);
    const claim = usePlay(s => s.claim);
    const release = usePlay(s => s.release);
    const mine = new Set(myCharacterIds(players));
    return (
        <Modal title="Your characters" onClose={onClose} footer={<Button tone="blue" onClick={onClose}>Done</Button>}>
            <p className="text-sm text-dim mb-3">Pick who you play. The DM only lets you act for your own characters.</p>
            <div className="space-y-2">
                {party.map(c => <ClaimRow key={c.id} c={c} mine={mine.has(c.id)} holder={holderOf(players, c.id)} onClaim={() => claim(c.id)} onRelease={() => release(c.id)} />)}
                {party.length === 0 && <p className="text-sm text-dim">This campaign has no characters yet. Add some on the campaign page.</p>}
            </div>
        </Modal>
    );
}

function ClaimRow({ c, mine, holder, onClaim, onRelease }: { c: PartyMember; mine: boolean; holder?: PlayerInfo; onClaim: () => void; onRelease: () => void }) {
    const takenByOther = !!holder && !mine && holder.online;
    return (
        <div className={cx('flex items-center gap-3 px-3 py-2.5 rounded-xl border', mine ? 'bg-sky-500/10 border-sky-400/30' : 'bg-surface2 border-line')}>
            <Avatar name={c.name} url={c.portraitUrl} size="md" dead={c.died_at != null} />
            <div className="flex-1 min-w-0">
                <div className="text-sm font-medium text-ink truncate">{c.name}</div>
                <div className="text-[11px] text-dim truncate">
                    {[c.race, c.class, `Lv ${c.level}`].filter(Boolean).join(' · ')}
                    {c.auto_combat && ' · AI ally'}
                    {holder && !mine && ` · ${holder.name}${holder.online ? '' : ' (away)'}`}
                </div>
            </div>
            {mine
                ? <Button size="sm" tone="neutral" onClick={onRelease}>Release</Button>
                : <Button size="sm" tone="green" onClick={onClaim} disabled={takenByOther || c.died_at != null}>{takenByOther ? 'Taken' : 'Play'}</Button>}
        </div>
    );
}

/** Shown until you've picked a character (or chosen to just watch). */
export function ClaimBar() {
    const party = usePlay(s => s.party);
    const players = usePlay(s => s.players);
    const seated = usePlay(s => s.seated);
    const claim = usePlay(s => s.claim);
    const [watching, setWatching] = useState(false);
    if (!seated || watching || myCharacterIds(players).length > 0) return null;
    const free = party.filter(c => c.died_at == null && !(holderOf(players, c.id)?.online));
    if (party.length === 0) return null;
    return (
        <div className="border-t border-line bg-surface/80 px-3 py-2.5">
            <div className="max-w-3xl mx-auto">
                <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-semibold text-ink">Who are you playing?</span>
                    <button type="button" onClick={() => setWatching(true)} className="text-[11px] text-dim hover:text-ink">Just watch</button>
                </div>
                {free.length ? (
                    <div className="flex gap-2 overflow-x-auto pb-0.5 -mx-1 px-1">
                        {free.map(c => (
                            <button key={c.id} type="button" onClick={() => claim(c.id)}
                                className="flex items-center gap-2 pl-1.5 pr-3 py-1.5 rounded-full bg-surface2 border border-line hover:border-emerald-400/50 hover:bg-emerald-500/10 transition-colors shrink-0">
                                <Avatar name={c.name} url={c.portraitUrl} size="sm" />
                                <span className="text-sm text-ink">{c.name}</span>
                                <span className="text-[11px] text-dim">{c.class}</span>
                            </button>
                        ))}
                    </div>
                ) : (
                    <p className="text-xs text-dim">Everyone's taken. You can still watch and chat.</p>
                )}
            </div>
        </div>
    );
}

export function Composer({ onOpenClaims }: { onOpenClaims: () => void }) {
    const say = usePlay(s => s.say);
    const abort = usePlay(s => s.abort);
    const busy = usePlay(s => s.busy);
    const party = usePlay(s => s.party);
    const players = usePlay(s => s.players);
    const combat = usePlay(s => s.gameState?.combat);
    const sessionId = usePlay(s => s.sessionId);
    const dm = useApp(s => s.status?.dm);
    const [text, setText] = useState(() => sessionStorage.getItem(`draft.${sessionId}`) ?? '');
    const box = useRef<HTMLTextAreaElement>(null);

    const myIds = myCharacterIds(players);
    const me = party.filter(c => myIds.includes(c.id));
    const current = combat?.active ? combat.initiative[combat.currentTurn] : undefined;
    const myTurn = !!current && myIds.includes(current.id);
    const waitingOn = current && current.type === 'pc' && !myTurn ? current : undefined;
    const waitingPlayer = waitingOn ? holderOf(players, waitingOn.id)?.name : undefined;

    useEffect(() => {
        try { sessionStorage.setItem(`draft.${sessionId}`, text); } catch { /* ignore */ }
    }, [text, sessionId]);

    // Grow with the text, up to a limit.
    useEffect(() => {
        const el = box.current;
        if (!el) return;
        el.style.height = 'auto';
        el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
    }, [text]);

    const send = () => {
        if (!text.trim()) return;
        say(text);
        setText('');
        box.current?.focus();
    };

    const placeholder = myTurn ? `Your turn! What does ${current!.name} do?`
        : me.length ? `What does ${me.map(c => c.name).join(' & ')} do?` : 'Say something to the table…';

    return (
        <div className="border-t border-line bg-bg/95 backdrop-blur px-3 pt-2 safe-bottom">
            <div className="max-w-3xl mx-auto">
                {dm && !dm.ready && (
                    <div className="mb-2 text-xs text-amber-200 bg-amber-500/10 border border-amber-500/25 rounded-lg px-3 py-2">
                        No DM model is set up, so nobody will answer. {dm.hint}
                    </div>
                )}
                <div className="flex items-center gap-2 mb-1.5 text-[11px] text-dim min-h-5">
                    <button type="button" onClick={onOpenClaims} className="inline-flex items-center gap-1.5 hover:text-ink transition-colors min-w-0">
                        {me.length ? (
                            <>
                                <span className="flex -space-x-1.5">{me.map(c => <Avatar key={c.id} name={c.name} url={c.portraitUrl} size="xs" className="border-bg" />)}</span>
                                <span className="truncate">as <span className="text-ink font-medium">{me.map(c => c.name).join(' & ')}</span></span>
                            </>
                        ) : (
                            <><IconUsers size={13} /><span className="truncate">as {getPlayerName() || 'Player'} (no character)</span></>
                        )}
                    </button>
                    <span className="flex-1" />
                    {waitingOn && <span className="truncate text-right">Waiting for <span className="text-sky-300">{waitingOn.name}</span>{waitingPlayer ? ` (${waitingPlayer})` : ''}</span>}
                </div>
                <div className={cx(
                    'flex items-end gap-2 rounded-2xl border bg-surface px-2 py-1.5 transition-colors',
                    myTurn ? 'border-sky-400/60 turn-glow' : 'border-line focus-within:border-sky-400/40',
                )}>
                    <textarea
                        ref={box}
                        value={text}
                        onChange={e => setText(e.target.value)}
                        onKeyDown={e => {
                            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                                e.preventDefault();
                                send();
                            }
                        }}
                        rows={1}
                        enterKeyHint="send"
                        placeholder={placeholder}
                        aria-label="Message"
                        className="flex-1 resize-none bg-transparent px-2 py-2 text-[15px] text-ink placeholder:text-dim/70 focus:outline-none focus-visible:outline-none max-h-40"
                    />
                    {busy && (
                        <button type="button" onClick={abort} aria-label="Stop the DM" title="Stop the DM"
                            className="w-10 h-10 shrink-0 rounded-xl flex items-center justify-center bg-red-500/15 text-red-300 hover:bg-red-500/25 transition-colors">
                            <IconStop size={15} />
                        </button>
                    )}
                    <button type="button" onClick={send} disabled={!text.trim()} aria-label="Send" title={busy ? 'Send (queued after the current reply)' : 'Send'}
                        className="w-10 h-10 shrink-0 rounded-xl flex items-center justify-center bg-sky-500/20 text-sky-200 hover:bg-sky-500/30 disabled:opacity-30 transition-colors">
                        <IconSend size={16} />
                    </button>
                </div>
            </div>
        </div>
    );
}
