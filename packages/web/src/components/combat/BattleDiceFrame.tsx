import type { HTMLAttributes, ReactNode, Ref } from 'react';
import type { DiceAppearance } from '@agentic-dungeons/engine/dice-appearance';
import { diceAppearanceStyle } from '../../dice/themes';
import { IconShield, IconSkull, IconSparkle, IconSword, IconTarget } from '../icons';
import { Avatar, cx, HpBar } from '../ui';
import type { BattleRollActor, BattleRollKind, BattleRollMatchup } from './BattleDiceOverlay';

function ActionIcon({ kind }: { kind: BattleRollKind }) {
    const Icon = kind === 'melee' ? IconSword : kind === 'ranged' ? IconTarget : kind === 'spell' ? IconSparkle : kind === 'death_save' ? IconSkull : IconShield;
    return <Icon size={13} className={`battle-dice-action-icon is-${kind === 'death_save' ? 'death' : kind}`} />;
}

function MatchupActor({ actor, side }: { actor: BattleRollActor; side: 'left' | 'right' }) {
    const showHp = actor.hp !== undefined && actor.max !== undefined && actor.max > 0;
    return <div className={cx('battle-dice-actor', `is-${side}`, actor.rolling ? 'is-roller' : 'is-target')} data-side={actor.side}>
        <div className="battle-dice-avatar">
            <Avatar name={actor.name} url={actor.portrait} size="md" tone={actor.side === 'npc' ? 'npc' : 'pc'} dead={actor.down} />
            {actor.mine && <span className="battle-dice-you">YOU</span>}
        </div>
        <div className="battle-dice-actor-meta">
            <span className="battle-dice-actor-name" title={actor.name}>{actor.name}</span>
            {showHp && <div className="battle-dice-hp" aria-label={`${actor.name}: ${actor.hp} of ${actor.max} hit points`}>
                <HpBar hp={actor.hp!} max={actor.max!} height="h-1" />
                <span className="battle-dice-hp-text">{actor.hp}<span>/{actor.max}</span></span>
            </div>}
        </div>
    </div>;
}

/** The same battlefield position and geometry for prompts, our results, and everyone else's. */
export function BattleDiceFrame({ matchup, mine, appearance, mode, target, reason, continuation = false, children, footer, hidden, className, cardRef, ...interaction }: {
    matchup: BattleRollMatchup;
    mine: boolean;
    appearance: DiceAppearance;
    mode?: string;
    target?: ReactNode;
    reason?: string;
    continuation?: boolean;
    children: ReactNode;
    footer: ReactNode;
    cardRef?: Ref<HTMLElement>;
} & HTMLAttributes<HTMLElement>) {
    return <div className={cx('battle-dice-layer', hidden && 'is-hidden')} aria-hidden={hidden || undefined}>
        <div className="battle-dice-anchor">
            <section {...interaction} ref={cardRef} className={cx('battle-dice-card', mine ? 'is-mine' : 'is-other', matchup.right ? 'has-matchup' : 'is-solo', continuation && 'is-continuation', className)}
                style={diceAppearanceStyle(appearance)} aria-label={`${matchup.left.name} · ${matchup.actionLabel}${matchup.right ? ` vs ${matchup.right.name}` : ''}`}>
                <header className="battle-dice-matchup">
                    <MatchupActor actor={matchup.left} side="left" />
                    <div className="battle-dice-action">
                        {(mine || mode) && <div className="battle-dice-badges">
                            {mine && <span className="battle-dice-callout">Your roll</span>}
                            {mode && <span className="battle-dice-mode">{mode}</span>}
                        </div>}
                        <div className="battle-dice-action-line"><ActionIcon kind={matchup.kind} /><strong className="battle-dice-action-label">{matchup.actionLabel}</strong></div>
                        {matchup.actionSublabel && <span className="battle-dice-action-sub">{matchup.actionSublabel}</span>}
                        {target}
                    </div>
                    {matchup.right ? <MatchupActor actor={matchup.right} side="right" /> : <span className="battle-dice-spacer" aria-hidden="true" />}
                </header>
                {reason && <p className="battle-dice-reason">{reason}</p>}
                {children}
                <div className="battle-dice-footer">{footer}</div>
            </section>
        </div>
    </div>;
}
