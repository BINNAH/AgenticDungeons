import { useEffect, useState } from 'react';
import { DEFAULT_DICE_APPEARANCE, DICE_BACKGROUNDS, DICE_COLORS, type DiceAppearance } from '@agentic-dungeons/engine/dice-appearance';
import { Button } from '../components/ui';
import { api } from '../lib/api';
import type { CharacterView } from '../lib/types';
import { DiceRollCard } from './DiceRollCard';
import { diceBackgrounds, diceThemes } from './themes';
import './dice-appearance.css';

export function DiceAppearancePicker({ value, onChange, disabled = false }: {
    value: DiceAppearance; onChange: (value: DiceAppearance) => void; disabled?: boolean;
}) {
    return <div className="dice-appearance-picker">
        <fieldset disabled={disabled}><legend>Dice color</legend><div className="dice-style-options">
            {DICE_COLORS.map(color => <button type="button" key={color} aria-pressed={value.color === color}
                onClick={() => onChange({ ...value, color })}>
                <span className="dice-color-swatch" aria-hidden="true" style={{ background: diceThemes[color].body, color: diceThemes[color].ink }}>20</span>
                <span>{diceThemes[color].name}</span>
            </button>)}
        </div></fieldset>
        <fieldset disabled={disabled}><legend>Background style</legend><div className="dice-style-options">
            {DICE_BACKGROUNDS.map(background => <button type="button" key={background} aria-pressed={value.background === background}
                onClick={() => onChange({ ...value, background })}>
                <span className="dice-background-swatch" aria-hidden="true" style={{ background: diceBackgrounds[background].preview, borderColor: diceBackgrounds[background].rail }} />
                <span>{diceBackgrounds[background].name}</span>
            </button>)}
        </div></fieldset>
    </div>;
}

export function DiceAppearanceSettings({ character, editable = true, onChanged }: {
    character: CharacterView; editable?: boolean; onChanged?: (character: CharacterView) => void;
}) {
    const [value, setValue] = useState(character.dice_appearance ?? DEFAULT_DICE_APPEARANCE);
    const [saved, setSaved] = useState(character.dice_appearance);
    const [busy, setBusy] = useState(false);
    const [status, setStatus] = useState('');
    const [error, setError] = useState('');
    useEffect(() => {
        setValue(character.dice_appearance ?? DEFAULT_DICE_APPEARANCE);
        setSaved(character.dice_appearance);
    }, [character.id, character.dice_appearance?.color, character.dice_appearance?.background]);
    const dirty = value.color !== saved?.color || value.background !== saved?.background;
    const save = async () => {
        setBusy(true); setStatus(''); setError('');
        try {
            const updated = await api.setDiceAppearance(character.id, value);
            setSaved(updated.dice_appearance);
            setStatus(`Saved for ${character.name}. Everyone will see this style on their next roll.`);
            onChanged?.(updated);
        } catch (err) { setError((err as Error).message); }
        finally { setBusy(false); }
    };
    return <section className="dice-appearance-settings" aria-label={`${character.name}'s dice settings`}>
        <div><h3 className="text-sm font-semibold text-ink">{character.name}’s dice</h3>
            <p className="text-xs text-dim mt-1">Saved with this character. Everyone at the table sees these dice and this background when they roll.</p></div>
        <DiceRollCard roll={{ who: character.name, label: 'Style preview', values: [20], kept: 0, appearance: value }} />
        {editable ? <>
            <DiceAppearancePicker value={value} disabled={busy} onChange={next => { setValue(next); setStatus(''); setError(''); }} />
            <div className="flex gap-3 items-center"><Button tone="violet" busy={busy} disabled={!dirty} onClick={save}>Save dice style</Button>
                {dirty && <span className="text-xs text-dim">Unsaved choices</span>}</div>
            {status && <p role="status" className="text-xs text-emerald-300">{status}</p>}
            {error && <p role="alert" className="text-xs text-red-300">{error}</p>}
        </> : <p className="text-xs text-dim">{diceThemes[value.color].name} · {diceBackgrounds[value.background].name}</p>}
    </section>;
}
