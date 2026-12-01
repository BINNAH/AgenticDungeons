/**
 * Where you type what your character does. You sit at the table as the
 * character you chose on the first screen; if you couldn't (they're being
 * played on another device, or they've died), you watch until you choose
 * another.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { IconMic, IconStop, IconSend } from '../components/icons';
import { Avatar, Button, cx } from '../components/ui';
import { useApp } from '../store/app';
import { myCharacterIds, usePlay } from '../store/play';
import { useDictation } from './useDictation';
import type { PlayerInputMode } from '../lib/types';

/** Shown when you're at the table but not as your character. */
export function SeatBar() {
    const me = useApp(s => s.me);
    const forget = useApp(s => s.forgetCharacter);
    const players = usePlay(s => s.players);
    const seated = usePlay(s => s.seated);
    if (!seated || !me || myCharacterIds(players).length > 0) return null;
    const why = me.died_at != null ? `${me.name} has died.`
        : players.some(p => p.online && p.characterIds.includes(me.id)) ? `${me.name} is being played on another device.`
            : `You're not playing ${me.name} here.`;
    return (
        <div className="border-t border-line bg-amber-500/10 px-3 py-2.5">
            <div className="max-w-3xl mx-auto flex items-center gap-3">
                <Avatar name={me.name} url={me.portraitUrl} size="sm" dead={me.died_at != null} />
                <span className="flex-1 min-w-0 text-xs text-amber-100">{why} You're watching.</span>
                <Button size="sm" tone="blue" onClick={forget}>Choose another character</Button>
            </div>
        </div>
    );
}

export function Composer({ sessionId, panelControls }: { sessionId: string; panelControls?: ReactNode }) {
    const say = usePlay(s => s.say);
    const abort = usePlay(s => s.abort);
    const busy = usePlay(s => s.busy);
    const party = usePlay(s => s.party);
    const players = usePlay(s => s.players);
    const combat = usePlay(s => s.gameState?.combat);
    const dm = useApp(s => s.status?.dm);
    const [text, setText] = useState(() => {
        try { return sessionStorage.getItem(`draft.${sessionId}`) ?? ''; } catch { return ''; }
    });
    const dictation = useDictation(setText);
    const [voiceHelp, setVoiceHelp] = useState(false);
    const [inputMode, setInputMode] = useState<PlayerInputMode>('auto');
    const box = useRef<HTMLTextAreaElement>(null);

    const myIds = myCharacterIds(players);
    const me = party.filter(c => myIds.includes(c.id));
    const current = combat?.active ? combat.initiative[combat.currentTurn] : undefined;
    const myTurn = !!current && myIds.includes(current.id);
    const waitingOn = current && current.type === 'pc' && !myTurn ? current : undefined;

    useEffect(() => {
        try { sessionStorage.setItem(`draft.${sessionId}`, text); } catch { /* ignore */ }
    }, [text, sessionId]);

    // Grow with the text, up to a limit.
    useEffect(() => {
        const el = box.current;
        if (!el) return;
        const resize = () => {
            el.style.height = 'auto';
            el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
        };
        resize();
        window.addEventListener('resize', resize);
        return () => window.removeEventListener('resize', resize);
    }, [text, busy]);

    const send = () => {
        if (!text.trim() || dictation.isActive()) return;
        say(text, inputMode);
        setText('');
        dictation.clearNotice();
        setVoiceHelp(false);
        if (!voiceHelp) box.current?.focus();
    };

    const placeholder = inputMode === 'speech' ? 'Your character’s exact spoken words…'
        : inputMode === 'ooc' ? 'Ask the DM or talk to the table out of character…'
        : myTurn ? `Your turn! What does ${current!.name} do?`
        : me.length ? `What does ${me.map(c => c.name).join(' & ')} do?` : 'Say something to the table…';
    const micLabel = dictation.phase === 'starting' ? 'Cancel microphone access'
        : dictation.phase === 'stopping' ? 'Finishing dictation'
            : dictation.active ? 'Stop dictation' : dictation.available ? 'Start dictation' : 'Voice input help';
    const voiceStatus = dictation.phase === 'starting' ? 'Starting mic… Allow access if your browser asks.'
        : dictation.phase === 'listening' ? 'Listening… Tap the mic to finish.'
            : dictation.phase === 'stopping' ? 'Finishing your words…'
                : dictation.notice;

    return (
        <div className="shrink-0 border-t border-line bg-bg/95 backdrop-blur px-3 pt-2 safe-bottom">
            <div className="max-w-3xl mx-auto">
                {dm && !dm.ready && (
                    <div className="mb-2 text-xs text-amber-200 bg-amber-500/10 border border-amber-500/25 rounded-lg px-3 py-2">
                        No DM model is set up, so nobody will answer. {dm.hint}
                    </div>
                )}
                <div className="flex items-center gap-2 mb-1.5 text-[11px] text-dim min-h-5">
                    <span className="inline-flex items-center gap-1.5 min-w-0">
                        {me.length ? (
                            <>
                                <span className="flex -space-x-1.5">{me.map(c => <Avatar key={c.id} name={c.name} url={c.portraitUrl} size="xs" className="border-bg" />)}</span>
                                <span className="truncate">as <span className="text-ink font-medium">{me.map(c => c.name).join(' & ')}</span></span>
                            </>
                        ) : (
                            <span className="truncate">Watching</span>
                        )}
                    </span>
                    <span className="flex-1" />
                    <select aria-label="Message type" value={inputMode} disabled={dictation.active}
                        title="Say speaks your exact words. Out of character stays silent."
                        onChange={e => setInputMode(e.target.value as PlayerInputMode)}
                        className="bg-surface border border-line rounded-lg px-2 py-1 text-[11px] text-ink max-w-40">
                        <option value="auto">Action / dialogue</option><option value="speech">Say</option><option value="ooc">Out of character</option>
                    </select>
                    {waitingOn && <span className="truncate text-right">Waiting for <span className="text-sky-300">{waitingOn.name}</span></span>}
                </div>
                <div className={cx(
                    'rounded-2xl border bg-surface px-2 py-1.5 transition-colors',
                    myTurn ? 'border-sky-400/60 turn-glow' : 'border-line focus-within:border-sky-400/40',
                )}>
                    <div className="flex items-end gap-2">
                        <textarea
                            ref={box}
                            value={text}
                            readOnly={dictation.active}
                            onChange={e => { setText(e.target.value); setVoiceHelp(false); dictation.clearNotice(); }}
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
                            className="flex-1 min-w-0 resize-none bg-transparent px-2 py-2 text-base text-ink placeholder:text-dim/70 focus:outline-none focus-visible:outline-none max-h-40"
                        />
                        <button type="button" aria-label={micLabel} title={micLabel} aria-pressed={dictation.active}
                            disabled={dictation.phase === 'stopping'}
                            onClick={() => {
                                setVoiceHelp(true);
                                if (!dictation.available) return;
                                if (dictation.phase === 'starting') dictation.cancel();
                                else if (dictation.active) dictation.stop();
                                else { box.current?.blur(); dictation.start(text); }
                            }}
                            className={cx('relative w-11 h-11 shrink-0 rounded-xl flex items-center justify-center touch-manipulation transition-colors disabled:opacity-50',
                                dictation.active ? 'bg-red-500/20 text-red-200 ring-1 ring-red-400/50' : 'text-dim hover:text-ink hover:bg-surface2')}>
                            <IconMic size={20} />
                            {dictation.active && <span aria-hidden="true" className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-red-300 motion-safe:animate-pulse" />}
                        </button>
                        {busy && (
                            <button type="button" onClick={abort} aria-label="Stop the DM" title="Stop the DM"
                                className="w-11 h-11 shrink-0 rounded-xl flex items-center justify-center bg-red-500/15 text-red-300 hover:bg-red-500/25 transition-colors">
                                <IconStop size={15} />
                            </button>
                        )}
                        <button type="button" onClick={send} disabled={!text.trim() || dictation.active} aria-label="Send" title={busy ? 'Send (queued after the current reply)' : 'Send'}
                            className="w-11 h-11 shrink-0 rounded-xl flex items-center justify-center bg-sky-500/20 text-sky-200 hover:bg-sky-500/30 disabled:opacity-30 transition-colors">
                            <IconSend size={16} />
                        </button>
                    </div>
                    {panelControls && <div className="composer-panel-controls" role="group" aria-label="Session panels">{panelControls}</div>}
                </div>
                {(voiceHelp || voiceStatus) && (
                    <div className="px-2 pt-1.5 text-xs text-dim">
                        <div className="flex items-center gap-2">
                            <p role="status" className="flex-1 min-w-0">{dictation.hint ?? voiceStatus ?? 'Tap the mic, speak, then tap again to review and send.'}</p>
                            {dictation.active && <button type="button" onClick={dictation.cancel}
                                className="min-h-11 px-2 text-ink hover:underline touch-manipulation">Cancel</button>}
                        </div>
                        {voiceHelp && dictation.available && <p className="mt-1 text-[11px]">Your browser handles dictation and may use an online speech service.</p>}
                    </div>
                )}
            </div>
        </div>
    );
}
