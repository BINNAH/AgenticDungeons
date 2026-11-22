/**
 * A dice roll, dramatized center-screen: who's rolling and why, the die
 * tumbling, then the breakdown (roll + modifier vs AC/DC) and the outcome.
 *
 * Your own characters' rolls wait for you to tap "Roll" (unless auto-roll is
 * on); everyone else's roll themselves. The result was decided by the
 * engine before this appears; the tap is for the drama.
 */
import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { playSfx } from '../../audio/sfx';
import { Avatar, cx } from '../ui';
import { DiceAnimation } from './DiceAnimation';
import type { DiceRoll } from './rolls';

const ACCENT: Record<DiceRoll['kind'], { bar: string; glow: string; text: string }> = {
    attack: { bar: 'from-red-500 to-orange-500', glow: 'rgba(239,68,68,0.25)', text: 'text-red-400' },
    damage: { bar: 'from-orange-500 to-yellow-500', glow: 'rgba(249,115,22,0.25)', text: 'text-orange-400' },
    initiative: { bar: 'from-blue-500 to-cyan-500', glow: 'rgba(59,130,246,0.25)', text: 'text-sky-400' },
    save: { bar: 'from-violet-500 to-blue-500', glow: 'rgba(168,85,247,0.25)', text: 'text-violet-400' },
    death_save: { bar: 'from-zinc-400 to-red-600', glow: 'rgba(220,38,38,0.25)', text: 'text-zinc-300' },
    heal: { bar: 'from-emerald-500 to-teal-400', glow: 'rgba(16,185,129,0.25)', text: 'text-emerald-400' },
};

type Phase = 'entering' | 'waiting' | 'rolling' | 'result' | 'exiting';

export function DiceRollModal({ roll, portraitUrl, mine, autoRoll, onDone, onSkip }: {
    roll: DiceRoll;
    portraitUrl: string | null;
    /** The roller is one of this player's characters. */
    mine: boolean;
    autoRoll: boolean;
    onDone: () => void;
    onSkip: () => void;
}) {
    const [phase, setPhase] = useState<Phase>('entering');
    const waitForTap = mine && !autoRoll;

    useEffect(() => {
        setPhase('entering');
        const t = setTimeout(() => setPhase('waiting'), 250);
        return () => clearTimeout(t);
    }, [roll.id]);

    const start = useCallback(() => {
        setPhase(p => {
            if (p !== 'waiting') return p;
            playSfx('diceRoll');
            return 'rolling';
        });
    }, []);

    // Others' rolls (and auto-roll) go by themselves; your own waits for a tap, but not forever.
    useEffect(() => {
        if (phase !== 'waiting') return;
        const t = setTimeout(start, waitForTap ? 10_000 : roll.side === 'npc' ? 350 : 700);
        return () => clearTimeout(t);
    }, [phase, waitForTap, start, roll.side]);

    const landed = useCallback(() => {
        playSfx('diceHit');
        setPhase('result');
    }, []);

    useEffect(() => {
        if (phase !== 'result') return;
        const t = setTimeout(() => setPhase('exiting'), 1300);
        return () => clearTimeout(t);
    }, [phase]);

    useEffect(() => {
        if (phase !== 'exiting') return;
        const t = setTimeout(onDone, 250);
        return () => clearTimeout(t);
    }, [phase, onDone]);

    const accent = ACCENT[roll.kind];
    const dicePhase = phase === 'rolling' ? 'rolling' : phase === 'result' || phase === 'exiting' ? 'landed' : 'idle';
    const showResult = phase === 'result' || phase === 'exiting';

    return createPortal(
        <div className="fixed inset-x-0 top-[16%] z-[60] flex justify-center px-4 pointer-events-none">
            <div
                className={cx(
                    'pointer-events-auto w-[min(24rem,100%)] overflow-hidden rounded-2xl border border-line bg-[#191822]/95 backdrop-blur-md transition-all duration-300',
                    phase === 'entering' ? 'opacity-0 scale-95 -translate-y-3' : phase === 'exiting' ? 'opacity-0 scale-90 -translate-y-3' : 'opacity-100 scale-100',
                )}
                style={{ boxShadow: `0 0 30px 8px ${accent.glow}, 0 20px 60px rgba(0,0,0,0.6)` }}
                onClick={() => phase === 'waiting' && start()}
            >
                <div className={cx('h-1 bg-gradient-to-r', accent.bar)} />
                <div className="p-5">
                    <div className="flex items-center gap-3">
                        <Avatar name={roll.who} url={portraitUrl} size="lg" tone={roll.side === 'npc' ? 'npc' : 'pc'} className="border-2" />
                        <div className="flex-1 min-w-0">
                            <div className="text-sm font-semibold text-ink truncate">{roll.who}</div>
                            <div className={cx('text-[10px] uppercase tracking-widest font-bold', accent.text)}>{roll.purpose}</div>
                            {roll.dc != null && <div className="text-[11px] text-dim">{roll.dcLabel ?? 'DC'} {roll.dc}</div>}
                        </div>
                        <DiceAnimation value={roll.natural} sides={roll.sides} count={roll.count} phase={dicePhase} onLanded={landed} />
                    </div>

                    {phase === 'waiting' && waitForTap && (
                        <div className="mt-5 flex justify-center">
                            <button
                                type="button"
                                onClick={start}
                                autoFocus
                                className="px-8 py-3 rounded-xl bg-gradient-to-r from-amber-500/20 to-orange-500/20 border border-amber-500/30 text-amber-300 font-bold text-sm uppercase tracking-wider hover:from-amber-500/30 hover:to-orange-500/30 transition-all hover:scale-105 active:scale-95"
                            >
                                Roll
                            </button>
                        </div>
                    )}
                    {(phase === 'rolling' || (phase === 'waiting' && !waitForTap)) && (
                        <div className="mt-4 text-center text-xs text-yellow-300/70 animate-pulse">Rolling…</div>
                    )}

                    {showResult && <RollBreakdown roll={roll} />}

                    <div className="mt-3 flex justify-end">
                        <button type="button" onClick={e => { e.stopPropagation(); onSkip(); }}
                            className="text-[10px] uppercase tracking-wider text-dim hover:text-ink px-2 py-1 rounded-md hover:bg-surface2">
                            Skip ⏭
                        </button>
                    </div>
                </div>
            </div>
        </div>,
        document.body,
    );
}

function RollBreakdown({ roll }: { roll: DiceRoll }) {
    const isDamage = roll.kind === 'damage' || roll.kind === 'heal';
    return (
        <div className="mt-4 space-y-3 anim-fade-up">
            {!isDamage && (
                <div className="flex items-center justify-center gap-2 text-sm flex-wrap">
                    <span className="font-mono text-dim">d{roll.sides}:</span>
                    <span className="font-bold text-ink">{roll.natural}</span>
                    {roll.modifier !== 0 && (
                        <>
                            <span className="text-dim">{roll.modifier >= 0 ? '+' : '−'}</span>
                            <span className="text-dim">{roll.modLabel ? `${roll.modLabel} ` : ''}{Math.abs(roll.modifier)}</span>
                            <span className="text-dim">=</span>
                            <span className="font-bold text-ink text-lg">{roll.total}</span>
                        </>
                    )}
                    {roll.dc != null && <span className="text-dim">vs {roll.dcLabel ?? 'DC'} {roll.dc}</span>}
                </div>
            )}
            {isDamage && (
                <div className="flex flex-col items-center gap-1.5">
                    {roll.dice && roll.dice.length > 1 && (
                        <div className="flex items-center gap-1 flex-wrap justify-center">
                            {roll.dice.map((d, i) => (
                                <span key={i} className="flex items-center gap-1">
                                    {i > 0 && <span className="text-dim text-xs">+</span>}
                                    <span className="inline-flex items-center justify-center w-8 h-8 rounded-lg text-sm font-bold bg-surface2 border border-line text-orange-300">{d}</span>
                                </span>
                            ))}
                        </div>
                    )}
                    <div className="flex items-baseline gap-2 text-sm">
                        <span className={cx('font-bold text-2xl', roll.kind === 'heal' ? 'text-emerald-400' : 'text-red-400')}>
                            {roll.kind === 'heal' ? '+' : ''}{roll.total}
                        </span>
                        <span className="text-dim">{roll.kind === 'heal' ? 'healed' : 'damage'}{roll.target ? ` · ${roll.target}` : ''}</span>
                    </div>
                </div>
            )}
            {roll.outcome && (
                <div className="flex justify-center">
                    <span className={cx('px-4 py-1.5 rounded-lg border font-bold text-sm uppercase tracking-wider', OUTCOME_TONES[roll.outcome.tone])}>
                        {roll.outcome.text}
                    </span>
                </div>
            )}
        </div>
    );
}

const OUTCOME_TONES = {
    gold: 'bg-yellow-500/20 border-yellow-500/40 text-yellow-300 animate-pulse',
    good: 'bg-emerald-500/20 border-emerald-500/40 text-emerald-400',
    bad: 'bg-red-500/20 border-red-500/40 text-red-400',
    dim: 'bg-surface2 border-line text-dim',
};
