/** Manual fixture: hover, keyboard focus/Escape, touch, narrow screens, and effects. */
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { RollTrayFrame } from '../../src/dice/RollTrayFrame';
import { ThrowSurface } from '../../src/dice/ThrowSurface';
import type { RollCheck } from '../../src/dice/check-chance';
import '../../src/index.css';
import '../../src/dice/dice.css';

function Preview() {
    const [mode, setMode] = useState<RollCheck['rollMode']>('normal');
    const [bonus, setBonus] = useState(false);
    const [stage, setStage] = useState(true);
    const [dc, setDc] = useState(18);
    const check = { dc, modifier: 0, rollMode: mode, ...(bonus && { bonus: { dice: '1d4', label: 'Guidance' } }) };
    return <main className="min-h-dvh flex flex-col items-center justify-center gap-8 p-3">
        <div className="flex flex-wrap gap-3 text-xs">
            <label>Roll mode <select value={mode} onChange={event => setMode(event.target.value as RollCheck['rollMode'])}>
                <option value="normal">Normal</option><option value="advantage">Advantage</option><option value="disadvantage">Disadvantage</option>
            </select></label>
            <label><input type="checkbox" checked={bonus} onChange={event => setBonus(event.target.checked)} /> Guidance</label>
            <label><input type="checkbox" checked={stage} onChange={event => setStage(event.target.checked)} /> Dice stage</label>
            <label>DC <input className="w-12" type="number" value={dc} onChange={event => setDc(Number(event.target.value))} /></label>
        </div>
        <RollTrayFrame prompt={{ name: 'Aria', label: 'Persuasion check', reason: 'Haggle Elder Maren up from 50gp to 66.67gp for clearing the goblin cave.',
            dice: mode === 'normal' ? '1d20 +0' : `2d20 (${mode}) +0`, check, eyebrow: '', minimized: false }}
            appearance={{ color: 'sapphire', background: 'stars' }} minimized={false} onMinimize={() => {}}
            prompting showStage={stage} label="Requested dice roll" footer={null}
            action={<button type="button" className="dice-tray-roll-btn">Roll dice</button>}>
            <ThrowSurface onThrow={() => {}} empty showHint={false} modifier={0} theme="sapphire" dice={`${mode === 'normal' ? 1 : 2}d20${bonus ? ' + 1d4' : ''}`} />
        </RollTrayFrame>
    </main>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><Preview /></StrictMode>);
