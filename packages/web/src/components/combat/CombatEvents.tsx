/** A fixed battle formation. The event cursor moves; the combatants do not. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { playSfx, type SoundName } from '../../audio/sfx';
import type { CombatEvent } from '../../lib/types';
import { useSettings } from '../../store/settings';
import { IconPlay, IconSword } from '../icons';
import { Avatar, cx, HpBar } from '../ui';
import { InlineDie } from './DiceAnimation';
import { combatLogRows } from './combat-log';
import { applyBattleEvents, battleBeats, emptyBattle, eventText, prepareBattle, settleBattle, type BattleState, type Fighter, type Side } from './battle';
import './battle.css';

export interface CombatCast {
    portrait(name: string): string | null;
    side(name: string): Side;
    isMine(name: string): boolean;
}
export const hasCombatEvents = (events: CombatEvent[]) => events.some(e => e.type !== 'text');

export function CombatLog({ events, label = 'Combat log' }: { events: CombatEvent[]; label?: string }) {
    const rows = useMemo(() => combatLogRows(events), [events]);
    return (
        <details className="battle-log">
            <summary>{label}<span className="battle-log-hint">Actions & outcomes</span></summary>
            <ol className="max-h-56 overflow-y-auto">
                {rows.map(row => <li key={row.key} className={row.kind === 'round' ? 'battle-log-round' : 'battle-log-row'}>
                    {row.kind === 'round' ? <span>{row.action}</span> : <details className="battle-log-action">
                        <summary>
                            <span className="battle-log-description"><strong>{row.actor}</strong>{row.actor && ' '}{row.action}{row.target && <> <strong>{row.target}</strong></>}</span>
                            {row.result && <span className={`battle-log-result is-${row.tone ?? 'muted'}`}>{row.result}</span>}
                            {row.roll && <span className="battle-log-roll">{row.roll}</span>}
                            <span className="battle-log-expand" aria-hidden="true">⌄</span>
                        </summary>
                        <div className="battle-log-details">{row.details.map((line, i) => <p key={i}>{line}</p>)}</div>
                    </details>}
                </li>)}
            </ol>
        </details>
    );
}

function soundFor(e: CombatEvent, cast: CombatCast): SoundName | undefined {
    switch (e.type) {
        case 'combat_start': return 'combatStart';
        case 'attack': return e.crit ? 'crit' : e.hit ? 'hit' : 'miss';
        case 'damage': return e.killed ? 'slain' : undefined;
        case 'heal': case 'dying_end': return 'heal';
        case 'miss': return 'miss';
        case 'character_died': return 'defeat';
        case 'turn_prompt': return cast.isMine(e.name) ? 'turn' : undefined;
        case 'combat_end': return e.reason === 'victory' ? 'victory' : 'defeat';
    }
}
function roller(e?: CombatEvent) {
    return e?.type === 'initiative' || e?.type === 'attack' || e?.type === 'save' || (e?.type === 'death_save' && e.roll !== undefined);
}

type Feedback = { label: string; value?: string; die?: number; total?: number; tone?: 'good' | 'bad' | 'gold' };
function feedback(e: CombatEvent | undefined, name: string, landed: boolean): Feedback | undefined {
    if (!e) return;
    switch (e.type) {
        case 'initiative': {
            const entry = e.entries.find(i => i.name === name);
            if (entry) return { label: landed ? 'Initiative' : 'Rolling initiative', die: entry.roll, total: entry.total };
            break;
        }
        case 'attack':
            if (e.attacker === name) return { label: e.spell ?? 'Attack', die: e.roll, total: e.total };
            if (e.target === name) return { label: landed ? e.crit ? 'Critical hit!' : e.hit ? 'Hit' : 'Miss' : 'Target', tone: landed && e.hit ? 'bad' : undefined };
            break;
        case 'damage':
            if (e.target === name) return { label: e.killed ? 'Slain' : e.amount === 0 ? 'No damage' : 'Damage', value: `−${e.amount}`, tone: 'bad' };
            if (e.attacker === name) return { label: e.spell ?? 'Damage' };
            break;
        case 'heal':
            if (e.target === name) return { label: 'Healing', value: `+${e.amount}`, tone: 'good' };
            if (e.caster === name) return { label: 'Heal', tone: 'good' };
            break;
        case 'miss': if (e.target === name) return { label: 'Miss' }; break;
        case 'save':
            if (e.target === name) return { label: landed ? e.saved ? 'Saved' : 'Failed save' : `${e.ability.toUpperCase()} save`, die: e.roll, total: e.total, tone: landed ? e.saved ? 'good' : 'bad' : undefined };
            break;
        case 'death_save':
            if (e.name === name) return { label: landed ? e.result === 'nat_20_revive' ? 'Revived!' : e.result === 'success' ? 'Success' : e.result === 'nat_1_fail' ? 'Two failures' : 'Failure' : 'Death save', die: e.roll, tone: landed && e.result === 'nat_20_revive' ? 'gold' : undefined };
            break;
        case 'dying_start': if (e.name === name) return { label: 'Unconscious', tone: 'bad' }; break;
        case 'dying_stable': if (e.name === name) return { label: 'Stabilized', tone: 'good' }; break;
        case 'dying_end': if (e.name === name) return { label: 'Back up!', tone: 'good' }; break;
        case 'character_died': if (e.name === name) return { label: 'Fallen', tone: 'bad' }; break;
    }
}
function actionText(e: CombatEvent | undefined, landed: boolean): string | undefined {
    if (!e) return;
    switch (e.type) {
        case 'initiative': return landed ? 'Initiative set. Let the battle begin.' : 'Everyone rolls initiative…';
        case 'attack': return `${e.attacker} → ${e.target} · ${e.spell ?? 'Attack'}${landed ? ` · ${e.crit ? 'Critical hit!' : e.hit ? 'Hit' : 'Miss'}` : ''}`;
        case 'damage': return `${e.target} takes ${e.amount} damage${e.killed ? ' · Slain' : ''}`;
        case 'heal': return `${e.caster} heals ${e.target} · +${e.amount} HP`;
        case 'save': return `${e.target} · ${e.ability.toUpperCase()} save${landed ? ` · ${e.saved ? 'Saved' : 'Failed'}` : ''}`;
        case 'party_status': case 'enemy_status': case 'text': return;
        case 'death_save': return landed ? eventText(e) : `${e.name} rolls a death save…`;
        default: return eventText(e);
    }
}

function Combatant({ fighter: f, cast, active, effect, rolling, rollMs, beat }: {
    fighter: Fighter; cast: CombatCast; active: boolean; effect?: Feedback; rolling: boolean; rollMs: number; beat: string;
}) {
    const down = f.hp === 0 || !!f.condition;
    return (
        <div className={cx('battle-unit', active && 'is-active', down && 'is-down')} data-side={f.side}>
            <div className="battle-overhead" aria-hidden="true">
                {effect && <div key={beat} className={cx('battle-feedback', effect.tone && `is-${effect.tone}`)}>
                    <span className="battle-effect-label">{effect.label}</span>
                    {effect.die !== undefined && <span className="inline-flex items-center gap-1">
                        <InlineDie value={effect.die} delay={rolling ? rollMs : 0} />
                        {!rolling && effect.total !== undefined && <span className="text-[10px]">= {effect.total}</span>}
                    </span>}
                    {effect.value && <strong className="battle-number">{effect.value}</strong>}
                </div>}
            </div>
            <div className={cx('battle-portrait', effect?.tone === 'bad' && !rolling && 'battle-impact', effect?.tone === 'good' && 'battle-heal')}>
                <Avatar name={f.name} url={cast.portrait(f.name)} size="xl" tone={f.side === 'npc' ? 'npc' : 'pc'} dead={down} />
                {active && <span className="battle-turn-marker" aria-label="Current turn">▼</span>}
                {cast.isMine(f.name) && <span className="battle-you">YOU</span>}
            </div>
            <span className="battle-name" title={f.name}>{f.name}</span>
            <div className="battle-health" aria-label={`${f.name}: ${f.hp ?? '?'} of ${f.max ?? '?'} hit points`}>
                <HpBar hp={f.hp ?? 0} max={f.max ?? 0} height="h-1" />
                <span>{f.hp ?? '—'}<span className="opacity-50"> / {f.max ?? '—'}</span></span>
            </div>
            <span className="battle-condition">{f.condition === 'dead' ? 'Fallen' : f.condition === 'stable' ? 'Stable' : down ? 'Down' : f.side === 'ally' ? 'AI ally' : '\u00a0'}</span>
        </div>
    );
}

export function CombatEvents({ events, cast, initial = emptyBattle(), settled, previous = [], animate, onFinished, onHp }: {
    events: CombatEvent[]; cast: CombatCast; initial?: BattleState; settled?: BattleState; previous?: CombatEvent[]; animate: boolean;
    onFinished?: () => void; onHp?: (name: string, hp: number) => void;
}) {
    const dice = useSettings(s => s.dice);
    const [reducedMotion, setReducedMotion] = useState(() => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches);
    const [playing, setPlaying] = useState(animate && dice !== 'off' && !reducedMotion);
    const [cursor, setCursor] = useState(0);
    const [landed, setLanded] = useState(false);
    const [run, setRun] = useState(0);
    // Freeze the baseline while live HP updates flow back to the table.
    const [baseline] = useState(() => prepareBattle(initial, events, cast.side));
    const steps = useMemo(() => battleBeats(events), [events]);
    const current = playing ? steps[cursor]?.event : undefined;
    const completed = useRef(false);
    const callbacks = useRef({ onFinished, onHp, cast });
    callbacks.current = { onFinished, onHp, cast };
    const rollMs = dice === 'quick' ? 360 : 1200;
    const finish = useCallback(() => {
        setPlaying(false);
        if (!completed.current) { completed.current = true; callbacks.current.onFinished?.(); }
    }, []);
    useEffect(() => {
        const media = matchMedia('(prefers-reduced-motion: reduce)');
        const update = () => setReducedMotion(media.matches);
        media.addEventListener('change', update);
        return () => media.removeEventListener('change', update);
    }, []);
    useEffect(() => {
        if (!playing || dice === 'off' || reducedMotion || (completed.current === false && !animate)) { finish(); return; }
        if (!current) { finish(); return; }
        if (!landed) {
            const t = setTimeout(() => {
                const sound = soundFor(current, callbacks.current.cast);
                if (sound) playSfx(sound);
                if (!completed.current) {
                    if (current.type === 'damage' || current.type === 'heal') callbacks.current.onHp?.(current.target, current.hp);
                    if (current.type === 'death_save' && current.result === 'nat_20_revive') callbacks.current.onHp?.(current.name, 1);
                }
                setLanded(true);
            }, roller(current) ? rollMs : 0);
            return () => clearTimeout(t);
        }
        const quiet = current.type === 'party_status' || current.type === 'enemy_status';
        const t = setTimeout(() => { setCursor(c => c + 1); setLanded(false); }, quiet ? 0 : dice === 'quick' ? 800 : 1600);
        return () => clearTimeout(t);
    }, [playing, cursor, current, landed, dice, reducedMotion, animate, rollMs, finish]);

    const count = playing ? (landed ? steps[cursor + 1]?.index ?? events.length : steps[cursor]?.index ?? events.length) : events.length;
    const revealed = events.slice(0, count);
    const shown = applyBattleEvents(baseline, revealed);
    const state = !playing && settled ? settleBattle(shown, settled) : shown;
    const order = state.fighters.filter(f => f.initiative !== undefined).sort((a, b) =>
        b.initiative! - a.initiative! || ({ pc: 0, ally: 1, npc: 2 }[a.side] - { pc: 0, ally: 1, npc: 2 }[b.side]));
    const actor = current?.type === 'attack' || current?.type === 'damage' || current?.type === 'miss' ? current.attacker : current?.type === 'heal' ? current.caster : state.turn;
    const turnText = state.turn ? `${cast.isMine(state.turn) ? 'Your turn' : 'Up next'} · ${state.turn}` : 'Ready for battle';
    const status = actionText(current, landed) ?? (state.outcome ? state.outcome === 'victory' ? 'Victory' : 'The party has fallen' : turnText);
    return (
        <section className="battle-stage" aria-label="Battlefield">
            <header className="battle-header">
                <span className="inline-flex items-center gap-2"><IconSword size={14} /><strong>{state.outcome ? 'Battle complete' : 'Battle'}</strong><span className="battle-round">ROUND {state.round}</span></span>
                {playing ? <button type="button" onClick={finish}>Skip animation</button> : events.length > 0 && dice !== 'off' && !reducedMotion ?
                    <button type="button" onClick={() => { completed.current = true; setRun(r => r + 1); setCursor(0); setLanded(false); setPlaying(true); }}><IconPlay size={11} /> Replay</button> : null}
            </header>
            <div className="battle-order" aria-label="Initiative order">
                <span className="battle-order-label">TURN ORDER</span>
                {order.length ? order.map(f => <span key={f.name} className={cx('battle-order-entry', f.name === actor && 'is-current', (f.hp === 0 || f.condition === 'dead') && 'opacity-40')}>
                    <span className={f.side === 'npc' ? 'text-red-300' : 'text-sky-200'}>{f.name}</span><span className="opacity-50">{f.initiative}</span>
                </span>) : <span className="text-dim text-[10px]">{playing ? 'Rolling together…' : 'Awaiting initiative'}</span>}
            </div>
            <div className="battle-field">
                {(['party', 'enemies'] as const).map(side => <div key={side} className="battle-side">
                    <div className="battle-side-label">{side === 'party' ? 'YOUR PARTY' : 'ENEMIES'}</div>
                    <div className="battle-formation">
                        {state.fighters.filter(f => side === 'party' ? f.side !== 'npc' : f.side === 'npc').map(f =>
                            <Combatant key={f.name} fighter={f} cast={cast} active={!state.outcome && actor === f.name}
                                effect={feedback(current, f.name, landed)} rolling={!landed && roller(current)} rollMs={rollMs} beat={`${run}-${cursor}-${landed}`} />)}
                    </div>
                </div>)}
                <span className="battle-versus" aria-hidden="true">VS</span>
            </div>
            <div role="status" aria-live="polite" aria-atomic="true" className={cx('battle-status', state.outcome === 'victory' && 'is-victory', !playing && state.turn && cast.isMine(state.turn) && 'is-your-turn')}>{status}</div>
            <CombatLog events={[...previous, ...revealed]} />
        </section>
    );
}
