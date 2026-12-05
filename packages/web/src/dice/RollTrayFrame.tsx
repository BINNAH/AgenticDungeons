import { type HTMLAttributes, type ReactNode, type Ref } from 'react';
import type { DiceAppearance } from '@agentic-dungeons/engine/dice-appearance';
import { IconX } from '../components/icons';
import { CheckTarget } from './CheckTarget';
import { RollChance } from './RollChance';
import type { DicePrompt } from './presentation';
import { diceAppearanceStyle } from './themes';

/** Ready, waiting for the server, rolling, and landed all occupy the same frame. */
export function RollTrayFrame({ prompt, appearance, minimized, onMinimize, action, children, footer,
    showStage = true, prompting = false, continuation = false, className = '', trayRef, label, interaction,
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
    interaction?: HTMLAttributes<HTMLElement>;
}) {
    const simpleD20 = /^[12]d20\s*(?:[+-]\s*\d+)?$/i.test(prompt.dice);
    return <section {...interaction} ref={trayRef} aria-label={label} hidden={minimized}
        className={`dice-tray${prompting ? ' dice-tray-prompt' : ''} is-mine dice-tray-session${continuation ? ' is-continuation' : ''}${minimized ? ' is-minimized' : ''} ${className}`}
        style={diceAppearanceStyle(appearance)} data-dice-color={appearance.color} data-dice-background={appearance.background}>
        <header className="dice-tray-heading">
            <div><p><strong>{prompt.name}</strong><span> · <span className="capitalize">{prompt.label}</span></span></p>
                {prompt.reason && <p className="dice-roll-reason">{prompt.reason}</p>}
                <span className={simpleD20 && showStage ? 'sr-only' : 'dice-tray-formula'}>{prompt.dice}</span></div>
            <div className="dice-tray-controls">
                {action}
                <button type="button" className="dice-tray-close" onClick={onMinimize}
                    aria-label="Minimize roll to chat" title="Minimize to chat"><IconX size={16} /></button>
            </div>
        </header>
        {(showStage || prompt.check) && <div className="dice-tray-session-body">
            {showStage && <div className="dice-tray-stage">
                <div className="dice-tray-prompt-bed" aria-hidden="true" />
                {children}
            </div>}
            {prompt.check && <CheckTarget {...prompt.check} compact />}
        </div>}
        {prompt.check && <RollChance check={prompt.check} dice={prompt.dice} />}
        {footer && <div className="dice-tray-session-footer">{footer}</div>}
    </section>;
}
