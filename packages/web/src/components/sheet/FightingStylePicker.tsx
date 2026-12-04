import type { FightingStyle } from '@agentic-dungeons/engine';
import { FIGHTING_STYLES } from '@agentic-dungeons/engine/class-features';
import { cx } from '../ui';

/** Picker for the Fighter's Level 1 Fighting Style, with each style's summary. */
export function FightingStylePicker({ value, onChange, hint }: {
    value: FightingStyle;
    onChange: (style: FightingStyle) => void;
    hint?: string;
}) {
    return (
        <fieldset className="space-y-2">
            <legend className="text-[11px] font-semibold text-dim uppercase tracking-wider">Fighting style</legend>
            {hint && <p className="text-xs text-dim">{hint}</p>}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {FIGHTING_STYLES.map(style => {
                    const selected = value === style.id;
                    return (
                        <button
                            key={style.id}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => onChange(style.id)}
                            className={cx(
                                'text-left px-3 py-2.5 rounded-xl border transition-colors',
                                selected
                                    ? 'bg-violet-500/15 border-violet-400/60'
                                    : 'bg-surface border-line hover:border-dim/50',
                            )}
                        >
                            <div className="text-sm font-medium text-ink">{style.name}</div>
                            <div className="text-[11px] text-dim leading-snug mt-0.5">{style.summary}</div>
                        </button>
                    );
                })}
            </div>
        </fieldset>
    );
}
