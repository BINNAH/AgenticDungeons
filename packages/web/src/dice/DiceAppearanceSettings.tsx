import { useEffect, useState, type ReactNode } from 'react';
import { DEFAULT_DICE_APPEARANCE, DICE_BACKGROUNDS, DICE_COLORS, type DiceAppearance } from '@agentic-dungeons/engine/dice-appearance';
import { Button } from '../components/ui';
import { api } from '../lib/api';
import type { CharacterView } from '../lib/types';
import { DiceAppearancePreview } from './DiceAppearancePreview';
import { diceBackgrounds, diceThemes } from './themes';
import './dice-appearance.css';

type PickerGroup = 'color' | 'background';

export function DiceAppearancePicker({ value, onChange, disabled = false, compactTabs = false }: {
    value: DiceAppearance; onChange: (value: DiceAppearance) => void; disabled?: boolean; compactTabs?: boolean;
}) {
    const [activeGroup, setActiveGroup] = useState<PickerGroup>('color');
    return <div className={compactTabs ? 'dice-appearance-picker has-compact-tabs' : 'dice-appearance-picker'} data-group={activeGroup}>
        {compactTabs && (
            <div className="dice-picker-tabs" role="tablist" aria-label="Dice style options">
                <button type="button" role="tab" aria-selected={activeGroup === 'color'} onClick={() => setActiveGroup('color')}>
                    <span>Dice color</span>
                    <small>{diceThemes[value.color].name}</small>
                </button>
                <button type="button" role="tab" aria-selected={activeGroup === 'background'} onClick={() => setActiveGroup('background')}>
                    <span>Background</span>
                    <small>{diceBackgrounds[value.background].name}</small>
                </button>
            </div>
        )}
        <fieldset disabled={disabled} data-group="color"><legend>Dice color</legend><div className="dice-style-options">
            {DICE_COLORS.map(color => <button type="button" key={color} aria-pressed={value.color === color}
                onClick={() => onChange({ ...value, color })}>
                <span className="dice-color-swatch" aria-hidden="true" style={{ background: diceThemes[color].body, color: diceThemes[color].ink }}>20</span>
                <span>{diceThemes[color].name}</span>
            </button>)}
        </div></fieldset>
        <fieldset disabled={disabled} data-group="background"><legend>Background style</legend><div className="dice-style-options">
            {DICE_BACKGROUNDS.map(background => <button type="button" key={background} aria-pressed={value.background === background}
                onClick={() => onChange({ ...value, background })}>
                <span className="dice-background-swatch" aria-hidden="true" style={{ background: diceBackgrounds[background].preview, borderColor: diceBackgrounds[background].rail }} />
                <span>{diceBackgrounds[background].name}</span>
            </button>)}
        </div></fieldset>
    </div>;
}

export function DiceAppearanceSettings({ character, editable = true, showHeading = true, extraControls, onChanged }: {
    character: CharacterView; editable?: boolean; showHeading?: boolean; extraControls?: ReactNode; onChanged?: (character: CharacterView) => void;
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
    const saveBlock = editable ? (
        <div className="dice-appearance-save">
            <div className="flex flex-wrap gap-3 items-center">
                <Button tone="violet" size="sm" busy={busy} disabled={!dirty} onClick={save}>Save dice style</Button>
                {dirty && <span className="text-xs text-dim">Unsaved choices</span>}
            </div>
            {status && <p role="status" className="text-xs text-emerald-300 mt-1.5">{status}</p>}
            {error && <p role="alert" className="text-xs text-red-300 mt-1.5">{error}</p>}
        </div>
    ) : (
        <p className="text-xs text-dim">{diceThemes[value.color].name} · {diceBackgrounds[value.background].name}</p>
    );

    return <section className="dice-appearance-shell" aria-label={`${character.name}'s dice settings`}>
        {showHeading && (
            <div className="dice-appearance-intro">
                <h3 className="text-sm font-semibold text-ink">{character.name}’s dice</h3>
                <p className="text-xs text-dim mt-1">Saved with this character. Everyone at the table sees these dice and this background when they roll.</p>
            </div>
        )}
        <div className={editable ? 'dice-appearance-studio' : 'dice-appearance-readonly'}>
            <div className="dice-appearance-stage-col">
                <DiceAppearancePreview key={character.id} who={character.name} appearance={value} />
                <div className="dice-appearance-stage-save">
                    {saveBlock}
                    {!showHeading && editable && (
                        <p className="text-[11px] text-dim mt-2">Saved with {character.name}. Everyone at the table sees these dice when they roll.</p>
                    )}
                </div>
            </div>
            {editable && (
                <div className="dice-appearance-controls-col">
                    <DiceAppearancePicker value={value} disabled={busy} compactTabs onChange={next => { setValue(next); setStatus(''); setError(''); }} />
                    <div className="dice-appearance-mobile-save">{saveBlock}</div>
                    {extraControls && <div className="dice-appearance-extra">{extraControls}</div>}
                </div>
            )}
        </div>
    </section>;
}
