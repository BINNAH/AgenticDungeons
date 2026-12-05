import { useId, type ReactNode, type Ref } from 'react';
import type { DiceAppearance } from '@agentic-dungeons/engine/dice-appearance';
import { IconChevronDown } from '../components/icons';
import { CheckTarget } from './CheckTarget';
import type { DicePrompt } from './presentation';
import { diceAppearanceStyle } from './themes';

/** Ready, waiting for the server, rolling, and landed all occupy the same frame. */
export function RollTrayFrame({ prompt, appearance, minimized, onMinimize, action, children, footer,
    showStage = true, prompting = false, continuation = false, className = '', trayRef, label,
}: {
    prompt: DicePrompt;
    appearance: DiceAppearance;
    minimized: boolean;
    onMinimize: () => void;
    action: ReactNode;
    children: ReactNode;
    footer: ReactNode;
    showStage?: boolean;
    prompting?: boolean;
    continuation?: boolean;
    className?: string;
    trayRef?: Ref<HTMLElement>;
    label: string;
}) {
    const stageId = useId();
    return <section ref={trayRef} aria-label={label}
        className={`dice-tray${prompting ? ' dice-tray-prompt' : ''} is-mine dice-tray-session${continuation ? ' is-continuation' : ''}${minimized ? ' is-minimized' : ''} ${className}`}
        style={diceAppearanceStyle(appearance)} data-dice-color={appearance.color} data-dice-background={appearance.background}>
        <header className="dice-tray-heading">
            <div><span className="dice-tray-eyebrow">{prompt.eyebrow}</span>
                <p><strong>{prompt.name}</strong><span> · <span className="capitalize">{prompt.label}</span></span></p>
                {prompt.reason && <p className="dice-roll-reason">{prompt.reason}</p>}</div>
            <div className="dice-tray-controls">
                {action}
                {showStage && <button type="button" onClick={onMinimize}
                    aria-label={minimized ? 'Expand dice tray' : 'Minimize dice tray'} aria-expanded={!minimized} aria-controls={stageId}>
                    {minimized ? 'Expand' : 'Minimize'}
                    <IconChevronDown size={14} className={minimized ? 'dice-tray-chevron is-up' : 'dice-tray-chevron'} />
                </button>}
            </div>
        </header>
        {!minimized && prompt.check && <CheckTarget {...prompt.check} />}
        {showStage && <div id={stageId} className="dice-tray-stage has-throw" hidden={minimized}>
            <div className="dice-tray-prompt-bed" aria-hidden="true" />
            {children}
        </div>}
        <div className="dice-tray-session-footer">{footer}</div>
    </section>;
}
