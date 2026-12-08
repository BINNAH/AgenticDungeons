/**
 * Where you type what your character does. You sit at the table as the
 * character you chose on the first screen; if you couldn't (they're being
 * played on another device, or they've died), you watch until you choose
 * another.
 */
import { useEffect, useRef, useState } from 'react';
import { IconMic, IconStop, IconSend } from '../components/icons';
import { Avatar, Button, cx } from '../components/ui';
import { useApp } from '../store/app';
import { myCharacterIds, usePlay } from '../store/play';
import { useDictation } from './useDictation';
import { bindPushToTalk, MicPress } from '../audio/dictation';
import { useSettings } from '../store/settings';
import { socket } from '../lib/socket';
import { chatDraft, type ChatMode } from './table-chat';
import { DraftPresence, presenceText } from './presence';
import { NarrationControl } from './NarrationControl';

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

export function Composer({ sessionId, floating = false }: { sessionId: string; floating?: boolean }) {
    const say = usePlay(s => s.say);
    const tableSay = usePlay(s => s.tableSay);
    const typing = usePlay(s => s.typing);
    const presence = usePlay(s => s.presence);
    const abort = usePlay(s => s.abort);
    const busy = usePlay(s => s.busy);
    const party = usePlay(s => s.party);
    const players = usePlay(s => s.players);
    const combat = usePlay(s => s.gameState?.combat);
    const restoredDraft = usePlay(s => s.restoredDraft);
    const dm = useApp(s => s.status?.dm);
    const [text, setText] = useState(() => {
        try { return sessionStorage.getItem(`draft.${sessionId}`) ?? ''; } catch { return ''; }
    });
    const inputMode = useSettings(s => s.voiceInputMode);
    const pushToTalkKey = useSettings(s => s.pushToTalkKey);
    const dictation = useDictation(sessionId, setText, spoken => {
        // Keep the completed draft if the table disconnected during transcription.
        if (useApp.getState().connection !== 'open') return;
        const completed = chatDraft(spoken, mode);
        if (!completed.text) return;
        activity.current?.clear();
        if (completed.type === 'table_chat') tableSay(completed.text);
        else say(completed.text);
        setText('');
    });
    const [mode, setMode] = useState<ChatMode>(() => {
        try { return sessionStorage.getItem(`draft-mode.${sessionId}`) === 'table' ? 'table' : 'dm'; } catch { return 'dm'; }
    });
    const draft = chatDraft(text, mode);
    const ooc = draft.type === 'table_chat';
    const activity = useRef<DraftPresence | null>(null);
    const otherActivity = presenceText(presence, players, socket.playerId);
    const [voiceHelp, setVoiceHelp] = useState(false);
    const box = useRef<HTMLTextAreaElement>(null);
    const lastRestoredSeq = useRef(0);
    const latest = useRef({ dictation, text });
    latest.current = { dictation, text };
    const [press] = useState(() => new MicPress({
        start: () => { setVoiceHelp(true); box.current?.blur(); latest.current.dictation.start(latest.current.text, true); },
        stop: () => latest.current.dictation.stop(),
        cancel: () => latest.current.dictation.cancel(),
    }));

    useEffect(() => {
        if (!pushToTalkKey) return;
        return bindPushToTalk(window, {
            canStart: () => latest.current.dictation.available && !latest.current.dictation.isActive() && !document.querySelector('[role="dialog"], dialog[open]'),
            start: () => { setVoiceHelp(true); latest.current.dictation.start(latest.current.text, true); },
            stop: () => latest.current.dictation.stop(),
            cancel: () => latest.current.dictation.cancel(),
        });
    }, [pushToTalkKey]);

    useEffect(() => {
        const cancelPress = () => press.cancel();
        const hidden = () => { if (document.hidden) press.cancel(); };
        window.addEventListener('blur', cancelPress);
        document.addEventListener('visibilitychange', hidden);
        return () => { window.removeEventListener('blur', cancelPress); document.removeEventListener('visibilitychange', hidden); cancelPress(); };
    }, [press]);

    const myIds = myCharacterIds(players);
    const me = party.filter(c => myIds.includes(c.id));
    const current = combat?.active ? combat.initiative[combat.currentTurn] : undefined;
    const myTurn = !!current && myIds.includes(current.id);
    const waitingOn = current && current.type === 'pc' && !myTurn ? current : undefined;

    useEffect(() => {
        if (!restoredDraft || restoredDraft.seq === lastRestoredSeq.current) return;
        lastRestoredSeq.current = restoredDraft.seq;
        setMode('dm');
        setText(restoredDraft.text);
        requestAnimationFrame(() => {
            const el = box.current;
            if (!el) return;
            el.focus();
            const end = el.value.length;
            el.setSelectionRange(end, end);
        });
    }, [restoredDraft]);

    useEffect(() => {
        try { sessionStorage.setItem(`draft.${sessionId}`, text); } catch { /* ignore */ }
    }, [text, sessionId]);

    useEffect(() => {
        try { sessionStorage.setItem(`draft-mode.${sessionId}`, mode); } catch { /* ignore */ }
    }, [mode, sessionId]);

    useEffect(() => {
        const controller = new DraftPresence(typing);
        activity.current = controller;
        const hidden = () => { if (document.hidden) controller.clear(); };
        const leaving = () => controller.clear();
        document.addEventListener('visibilitychange', hidden);
        window.addEventListener('pagehide', leaving);
        return () => {
            controller.clear();
            activity.current = null;
            document.removeEventListener('visibilitychange', hidden);
            window.removeEventListener('pagehide', leaving);
        };
    }, [typing, sessionId]);

    const speaking = dictation.phase === 'listening' || dictation.phase === 'stopping';
    useEffect(() => { activity.current?.speak(speaking); }, [speaking]);

    // Grow with the draft, never with a wrapping placeholder.
    useEffect(() => {
        const el = box.current;
        if (!el) return;
        const resize = () => {
            el.style.height = 'auto';
            el.style.height = text ? `${Math.min(el.scrollHeight, 160)}px` : '44px';
        };
        resize();
        window.addEventListener('resize', resize);
        return () => window.removeEventListener('resize', resize);
    }, [text, busy, ooc]);

    const send = () => {
        if (!draft.text || dictation.isActive()) return;
        activity.current?.clear();
        if (ooc) tableSay(draft.text);
        else say(draft.text);
        setText('');
        dictation.clearNotice();
        setVoiceHelp(false);
        // Release the on-screen keyboard after sending on phones and tablets.
        if (window.matchMedia('(pointer: coarse)').matches) box.current?.blur();
        else if (!voiceHelp) box.current?.focus();
    };

    const placeholder = ooc ? 'Players only…' : myTurn ? 'Your turn…' : 'Message DM…';
    const micLabel = dictation.phase === 'starting' ? 'Cancel microphone access'
        : dictation.phase === 'stopping' ? 'Finishing dictation'
            : dictation.active ? 'Stop dictation' : dictation.available ? 'Start dictation' : 'Voice input help';
    const voiceStatus = dictation.phase === 'starting' ? 'Starting mic… Allow access if your browser asks.'
        : dictation.phase === 'listening' ? (inputMode === 'auto' ? 'Listening… Pause or release to send.' : 'Listening… Release or tap the mic to finish.')
            : dictation.phase === 'stopping' ? 'Finishing your words…'
                : dictation.notice;

    return (
        <div className={cx(
            'play-composer shrink-0',
            floating
                ? 'is-floating'
                : 'border-t border-line bg-bg/95 backdrop-blur px-3 pt-2 safe-bottom',
        )}>
            <div className={cx(
                'mx-auto grid items-start gap-x-2 gap-y-1.5',
                floating ? 'max-w-2xl grid-cols-1' : 'max-w-3xl grid-cols-1 sm:grid-cols-[auto_minmax(0,1fr)] sm:gap-x-3',
            )}>
                {dm && !dm.ready && !ooc && (
                    <div className="sm:col-span-2 text-xs text-amber-200 bg-amber-500/10 border border-amber-500/25 rounded-lg px-3 py-2">
                        No DM model is set up, so nobody will answer. {dm.hint}
                    </div>
                )}
                {otherActivity && <div role="status" aria-live="polite" className="sm:col-span-2 text-[11px] text-dim">{otherActivity}</div>}
                {waitingOn && !ooc && <div className="sm:col-span-2 truncate text-right text-[11px] text-dim">Waiting for <span className="text-sky-300">{waitingOn.name}</span></div>}
                {!floating && (
                    <div className="hidden sm:flex w-14 min-h-14 flex-col items-center justify-center gap-1 text-center text-[11px] text-dim">
                        {me.length ? (
                            me.map(c => (
                                <span key={c.id} title={c.name} role="img" aria-label={c.name}>
                                    <Avatar name={c.name} url={c.portraitUrl} size="lg" className="border-bg" />
                                </span>
                            ))
                        ) : (
                            <span>Watching</span>
                        )}
                    </div>
                )}
                <div className={cx(
                    'min-w-0 border transition-colors',
                    floating
                        ? 'play-composer-floating-pill rounded-full px-1.5 py-1'
                        : 'rounded-2xl bg-surface px-1 py-1 sm:px-2 sm:py-1.5',
                    ooc ? 'border-slate-400/40' : myTurn ? 'border-sky-400/60 turn-glow' : 'border-line focus-within:border-sky-400/40',
                )}>
                    <div className="flex items-end gap-1 sm:gap-2">
                        <button type="button" aria-label="Out-of-character (OOC) table chat" aria-pressed={ooc}
                            title={ooc ? 'Players only · DM won’t hear this · Tap to switch to DM' : 'Send to DM · Tap for OOC table chat, or start with //'}
                            onMouseDown={e => e.preventDefault()}
                            onClick={() => {
                                setMode(ooc ? 'dm' : 'table');
                                if (ooc && chatDraft(text, 'dm').type === 'table_chat') setText(draft.text);
                                box.current?.focus();
                            }}
                            className={cx('w-11 h-11 shrink-0 rounded-xl text-[11px] font-semibold transition-colors touch-manipulation',
                                ooc ? 'bg-slate-500/25 text-ink ring-1 ring-inset ring-slate-400/40' : 'text-dim hover:text-ink hover:bg-surface2')}>
                            OOC
                        </button>
                        <textarea
                            ref={box}
                            value={text}
                            readOnly={dictation.active}
                            onChange={e => {
                                setText(e.target.value);
                                activity.current?.type(!!e.target.value.trim());
                                setVoiceHelp(false);
                                dictation.clearNotice();
                            }}
                            onBlur={() => { if (!dictation.isActive()) activity.current?.clear(); }}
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
                            className="flex-1 min-w-0 h-11 resize-none bg-transparent px-1 py-2.5 sm:px-2 text-base text-ink placeholder:text-dim/70 placeholder:truncate focus:outline-none focus-visible:outline-none max-h-40"
                        />
                        <button type="button" aria-label={micLabel} title={micLabel} aria-pressed={dictation.active}
                            disabled={dictation.phase === 'stopping'}
                            onContextMenu={e => e.preventDefault()}
                            onPointerDown={e => {
                                if (!e.isPrimary || e.button !== 0) return;
                                if (!dictation.available || dictation.isActive()) return;
                                e.currentTarget.setPointerCapture(e.pointerId);
                                press.down();
                            }}
                            onPointerUp={() => press.up()}
                            onPointerCancel={() => press.cancel()}
                            onLostPointerCapture={() => press.cancel()}
                            onClick={e => {
                                if (press.consumeClick() && e.detail !== 0) return;
                                setVoiceHelp(true);
                                if (!dictation.available) return;
                                if (dictation.phase === 'starting') dictation.cancel();
                                else if (dictation.active) dictation.stop();
                                else { box.current?.blur(); dictation.start(text); }
                            }}
                            className={cx('relative w-11 h-11 shrink-0 rounded-xl flex items-center justify-center touch-none select-none transition-colors disabled:opacity-50',
                                dictation.active ? 'bg-red-500/20 text-red-200 ring-1 ring-red-400/50' : 'text-dim hover:text-ink hover:bg-surface2')}>
                            <IconMic size={20} />
                            {dictation.active && <span aria-hidden="true" className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-red-300 motion-safe:animate-pulse" />}
                        </button>
                        {busy && !ooc && (
                            <button type="button" onClick={abort} aria-label="Stop the DM" title="Stop the DM"
                                className="w-11 h-11 shrink-0 rounded-xl flex items-center justify-center bg-red-500/15 text-red-300 hover:bg-red-500/25 transition-colors">
                                <IconStop size={15} />
                            </button>
                        )}
                        <NarrationControl />
                        <button type="button" onClick={send} disabled={!draft.text || dictation.active} aria-label={ooc ? 'Send to table' : 'Send to DM'} title={ooc ? 'Send to players only' : busy ? 'Send to DM (queued after the current reply)' : 'Send to DM'}
                            className="w-11 h-11 shrink-0 rounded-xl flex items-center justify-center bg-sky-500/20 text-sky-200 hover:bg-sky-500/30 disabled:opacity-30 transition-colors">
                            <IconSend size={16} />
                        </button>
                    </div>
                </div>
                {(voiceHelp || voiceStatus) && (
                    <div className="sm:col-start-2 px-2 text-xs text-dim">
                        <div className="flex items-center gap-2">
                            <p role="status" className="flex-1 min-w-0">{dictation.hint ?? voiceStatus ?? (inputMode === 'auto' ? 'Tap the mic and speak; pause to send automatically.' : 'Tap to dictate, or hold the mic and release to review.')}{pushToTalkKey && !dictation.hint && ' Hold Space when not typing to talk.'}</p>
                            {dictation.active && <button type="button" onClick={dictation.cancel}
                                className="min-h-11 px-2 text-ink hover:underline touch-manipulation">Cancel</button>}
                        </div>
                        {voiceHelp && dictation.available && <p className="mt-1 text-[11px]">{dictation.server ? 'Audio is transcribed by your game server’s speech provider, with campaign vocabulary.' : 'Your browser handles dictation and may use an online speech service.'}</p>}
                    </div>
                )}
            </div>
        </div>
    );
}
