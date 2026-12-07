import { useEffect, useRef, useState } from 'react';
import { unlockSfx } from '../audio/sfx';
import { Button, Toggle } from '../components/ui';
import { DiceTray } from '../dice/DiceTray';
import { presentDice, reducedDiceMotion, resetDice, useDiceTray } from '../dice/presentation';
import { diceNotation, diceSum, type DiceRoll } from '../dice/rolls';
import { STANDARD_DICE } from '../dice/dice-types';
import type { ThrowGesture } from '../dice/gesture';
import { diceBackgrounds, diceThemes, type DiceTheme } from '../dice/themes';
import type { DiceBackground } from '@agentic-dungeons/engine/dice-appearance';
import { Link } from '../router';
import { useSettings, type DiceMode } from '../store/settings';
import './dice-roll-page.css';

type RollMode = 'normal' | 'advantage' | 'disadvantage';

/** Local test inputs use the production tray; no campaign or engine actions. */
export function DiceRollPage() {
    const settings = useSettings();
    const pending = useDiceTray(s => s.queue.length > 0);
    const shown = useDiceTray(s => !!(s.queue[0] ?? s.last));
    const [original] = useState(() => ({ dice: settings.dice, diceTheme: settings.diceTheme, sfx: settings.sfx }));
    const [rollMode, setRollMode] = useState<RollMode>('normal');
    const [sides, setSides] = useState(20);
    const [count, setCount] = useState(1);
    const [random, setRandom] = useState(true);
    const [first, setFirst] = useState(18);
    const [second, setSecond] = useState(4);
    const [modifier, setModifier] = useState(1);
    const [dc, setDc] = useState(13);
    const [background, setBackground] = useState<DiceBackground>('velvet');
    const [history, setHistory] = useState<DiceRoll[]>([]);
    const generation = useRef(0);
    const tray = useRef<HTMLDivElement>(null);
    useEffect(() => () => {
        generation.current++;
        resetDice();
        useSettings.setState(original);
    }, [original]);

    const run = (values?: number[], mode = rollMode, gesture?: ThrowGesture, dieSides = sides) => {
        if (useDiceTray.getState().queue.length) return;
        unlockSfx();
        const bounds = tray.current?.getBoundingClientRect();
        if (!gesture && bounds && (bounds.top < 0 || bounds.bottom > innerHeight)) {
            tray.current?.scrollIntoView({ block: 'center', behavior: reducedDiceMotion() ? 'auto' : 'smooth' });
        }
        const ticket = ++generation.current;
        const dice = values ?? (random ? Array.from({ length: mode === 'normal' ? count : 2 }, () => 1 + Math.floor(Math.random() * dieSides))
            : mode === 'normal' ? Array.from({ length: count }, () => first) : [first, second]);
        const keptIndices = mode === 'normal' ? dice.map((_, i) => i) : [dice.indexOf(mode === 'disadvantage' ? Math.min(...dice) : Math.max(...dice))];
        const natural = keptIndices.reduce((sum, i) => sum + dice[i], 0);
        const total = natural + modifier;
        const check = dieSides === 20 && keptIndices.length === 1;
        const roll: DiceRoll = { who: 'Test character', label: check ? 'Perception check' : 'Dice roll', values: dice, kept: keptIndices[0],
            keptIndices, sides: dice.map(() => dieSides), modifier, total,
            ...(check && { target: `DC ${dc}`, success: total >= dc, outcome: total >= dc ? 'Success' : 'Failure' }),
            rollMode: mode === 'normal' ? undefined : mode, appearance: { color: settings.diceTheme, background } };
        const record = () => { if (generation.current === ticket) setHistory(rows => [roll, ...rows].slice(0, 8)); };
        if (settings.dice === 'off' || reducedDiceMotion()) { resetDice(); record(); }
        else void presentDice(roll, gesture).done.then(record);
    };
    const clear = () => { generation.current++; resetDice(); setHistory([]); };
    const numberField = (label: string, value: number, change: (value: number) => void, min: number, max: number, disabled = false) => (
        <label className="dice-lab-field">{label}<input type="number" value={value} min={min} max={max} required disabled={disabled}
            onChange={event => change(Math.max(min, Math.min(max, event.target.valueAsNumber || 0)))} /></label>
    );

    return <main className="dice-lab">
        <header className="dice-lab-heading">
            <div><Link to="/campaigns" className="text-xs text-dim hover:text-ink">← Back to campaigns</Link>
                <p className="dice-lab-eyebrow">Component playground</p><h1>Dice rolls</h1>
                <p>Grab the dice, flick across the tray, and let go—or click Roll dice. Your direction and speed control the toss. These rolls stay here and never affect a campaign.</p></div>
            <span className="dice-lab-tag">LOCAL TEST</span>
        </header>
        <div className="dice-lab-layout">
            <form className="dice-lab-controls" onSubmit={event => { event.preventDefault(); run(); }}>
                <h2>Set up a roll</h2>
                <label className="dice-lab-field">Die<select aria-label="Die" value={sides} onChange={event => {
                    const value = Number(event.target.value); setSides(value); setFirst(n => Math.min(n, value)); setSecond(n => Math.min(n, value)); setRollMode('normal');
                }}>{STANDARD_DICE.map(value => <option key={value} value={value}>d{value}{value === 100 ? ' · percentile pair' : ''}</option>)}</select></label>
                <label className="dice-lab-field">Roll type<select aria-label="Roll type" value={rollMode} onChange={event => setRollMode(event.target.value as RollMode)}>
                    <option value="normal">Sum all dice</option><option value="advantage" disabled={sides !== 20}>Advantage · keep highest</option><option value="disadvantage" disabled={sides !== 20}>Disadvantage · keep lowest</option>
                </select></label>
                {rollMode === 'normal' && numberField('Number of dice', count, setCount, 1, 10)}
                <div className="dice-lab-toggle"><span>Random results</span><Toggle label="Random results" checked={random} onChange={setRandom} /></div>
                <div className="dice-lab-pair">
                    {numberField(rollMode === 'normal' ? 'Die result' : 'First die', first, setFirst, 1, sides, random)}
                    {rollMode !== 'normal' && numberField('Second die', second, setSecond, 1, sides, random)}
                </div>
                <div className="dice-lab-pair">{numberField('Modifier', modifier, setModifier, -20, 20)}{numberField('Difficulty (DC)', dc, setDc, 1, 40)}</div>
                <label className="dice-lab-field">Dice finish<select aria-label="Dice finish" value={settings.diceTheme} onChange={event => useSettings.setState({ diceTheme: event.target.value as DiceTheme })}>
                    {Object.entries(diceThemes).map(([key, theme]) => <option key={key} value={key}>{theme.name}</option>)}
                </select></label>
                <label className="dice-lab-field">Background style<select aria-label="Background style" value={background} onChange={event => setBackground(event.target.value as DiceBackground)}>
                    {Object.entries(diceBackgrounds).map(([key, style]) => <option key={key} value={key}>{style.name}</option>)}
                </select></label>
                <label className="dice-lab-field">Animation speed<select aria-label="Animation speed" value={settings.dice} onChange={event => useSettings.setState({ dice: event.target.value as DiceMode })}>
                    <option value="full">Cinematic</option><option value="quick">Quick</option><option value="off">Instant</option>
                </select></label>
                <div className="dice-lab-toggle"><span>Collision sounds</span><Toggle label="Collision sounds" checked={settings.sfx}
                    onChange={sfx => { useSettings.setState({ sfx }); if (sfx) unlockSfx(); }} /></div>
                <Button type="submit" tone="amber" size="lg" disabled={pending}>{pending ? 'Rolling…' : 'Roll dice'}</Button>
                <p className="dice-lab-hint">Preview settings apply only on this page. Your reduced-motion preference is respected.</p>
            </form>
            <section className="dice-lab-preview" aria-label="Dice preview">
                <div className="dice-lab-preview-heading"><div><h2>Your dice tray</h2><p>Results stay on the table. Minimize whenever you like.</p></div>
                    <Button size="sm" tone="ghost" onClick={clear} disabled={!shown && !history.length}>Clear</Button></div>
                <div className="dice-lab-presets" aria-label="Quick test rolls">
                    <Button size="sm" tone="amber" disabled={pending} onClick={() => run([20], 'normal', undefined, 20)}>Natural 20</Button>
                    <Button size="sm" disabled={pending} onClick={() => run([1], 'normal', undefined, 20)}>Natural 1</Button>
                    <Button size="sm" disabled={pending} onClick={() => run([4, 18], 'advantage', undefined, 20)}>Advantage</Button>
                    <Button size="sm" disabled={pending} onClick={() => run([5, 3], 'normal', undefined, 6)}>2d6 damage</Button>
                    <Button size="sm" disabled={pending} onClick={() => run([3, 1, 4], 'normal', undefined, 4)}>3d4 damage</Button>
                </div>
                <div className="dice-lab-table" ref={tray}>
                    <DiceTray playback={false} appearance={{ color: settings.diceTheme, background }} readyFormula={`${rollMode === 'normal' ? count : 2}d${sides}`}
                        readyCheck={sides === 20 && (rollMode !== 'normal' || count === 1) ? { dc, modifier, ...(rollMode !== 'normal' && { rollMode }) } : undefined}
                        onThrow={gesture => run(undefined, rollMode, gesture)} />
                    {!shown && settings.dice === 'off' && <div className="dice-lab-empty"><span aria-hidden="true">◇</span>
                        <p>{history.length ? `Last result: ${history[0].total} · ${history[0].outcome}` : 'The table is ready.'}</p>
                        <small>{history.length ? 'Instant and reduced-motion rolls appear in the results below.' : 'Roll your dice or choose a preset above.'}</small>
                    </div>}
                </div>
                <p className="dice-lab-status" role="status">{pending ? 'Waiting for the reveal…' : history.length ? 'Reveal finished. Ready for another roll.' : 'No campaign or character required.'}</p>
                {history.length > 0 && <div className="dice-lab-history"><h2>Recent test rolls</h2>
                    <ol>{history.map((roll, i) => <li key={history.length - i}>
                        <span>{roll.rollMode ?? diceNotation(roll)} <span className="text-dim">[{roll.values.join(', ')}]</span></span>
                        <span>{diceSum(roll)} {roll.modifier! >= 0 ? '+' : '−'} {Math.abs(roll.modifier!)} = <strong>{roll.total}</strong></span>
                        <span className={roll.success ? 'text-emerald-300' : 'text-red-300'}>{roll.outcome}</span>
                    </li>)}</ol>
                </div>}
            </section>
        </div>
    </main>;
}
