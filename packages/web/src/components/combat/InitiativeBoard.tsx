import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { DEFAULT_DICE_APPEARANCE, type DiceAppearance } from '@agentic-dungeons/engine/dice-appearance';
import { diceThemes } from '../../dice/themes';
import type { InitiativePrompt } from '../../lib/types';
import { Avatar, cx } from '../ui';
import type { CombatCast } from './CombatEvents';
import type { InitiativeControls } from './InitiativeRoll';

export type InitiativePromptEntry = InitiativePrompt['entries'][number];
export type RolledInitiativeEntry = InitiativePromptEntry & { result: NonNullable<InitiativePromptEntry['result']> };

const TYPE_PRIORITY = { pc: 0, ally: 1, npc: 2 } as const;

const fmtMod = (n: number) => (n >= 0 ? `+${n}` : `−${Math.abs(n)}`);

/** Partition participants into sorted rolled entries (matching engine turn order) and still-rolling/pending entries. */
export function partitionInitiative(
    entries: InitiativePromptEntry[],
    rollingCharacterIds: ReadonlySet<string>,
    playerId: string | null,
): { rolled: RolledInitiativeEntry[]; pending: InitiativePromptEntry[] } {
    const rolled: RolledInitiativeEntry[] = [];
    const pending: InitiativePromptEntry[] = [];
    for (const entry of entries) {
        if (entry.result && !rollingCharacterIds.has(entry.characterId)) {
            rolled.push(entry as RolledInitiativeEntry);
        } else {
            pending.push(entry);
        }
    }
    rolled.sort((a, b) =>
        b.result.total !== a.result.total
            ? b.result.total - a.result.total
            : TYPE_PRIORITY[a.characterType] - TYPE_PRIORITY[b.characterType],
    );
    // Put the local player's pending character(s) first so they stand out in the waiting strip.
    pending.sort((a, b) => {
        const aMine = !!playerId && a.playerId === playerId ? 0 : 1;
        const bMine = !!playerId && b.playerId === playerId ? 0 : 1;
        return aMine - bMine;
    });
    return { rolled, pending };
}

function MiniD20({ label, appearance = DEFAULT_DICE_APPEARANCE, size = 20, rolling = false, natural, modifier = 0 }: {
    label: string | number;
    appearance?: DiceAppearance;
    size?: number;
    rolling?: boolean;
    natural?: number;
    modifier?: number;
}) {
    const colors = diceThemes[appearance.color] ?? diceThemes.obsidian;
    const isCrit = !rolling && natural === 20;
    const isFumble = !rolling && natural === 1;
    const stroke = isCrit ? '#f4cf72' : isFumble ? '#f87171' : colors.ink;
    const textFill = rolling
        ? colors.ink
        : isCrit
            ? '#ffe79e'
            : isFumble
                ? '#ff9ea6'
                : modifier > 0
                    ? '#78f5b5'
                    : modifier < 0
                        ? '#ff9aa2'
                        : colors.ink;
    return (
        <svg
            viewBox="0 0 100 100"
            width={size}
            height={size}
            className={cx('initiative-mini-die', rolling && 'is-rolling')}
            aria-hidden="true"
        >
            <path fill={colors.body} stroke={stroke} strokeWidth={isCrit ? 3.2 : 2.2} d="M50 3 94 26 94 74 50 97 6 74 6 26Z" />
            <path fill="#0004" stroke={stroke} strokeOpacity=".45" strokeWidth="1.5" d="m50 3 32 65H18Zm0 94L18 68 6 74m88 0L82 68 50 97M6 26l12 42m76-42L82 68" />
            <text
                x="50"
                y="54"
                textAnchor="middle"
                dominantBaseline="central"
                fill={textFill}
                stroke={colors.body}
                strokeWidth="3"
                paintOrder="stroke"
            >
                {label}
            </text>
        </svg>
    );
}

function WaitingChip({ entry, mine, rolling, portrait, allowInlineRoll, onRoll }: {
    entry: InitiativePromptEntry;
    mine: boolean;
    rolling: boolean;
    portrait: string | null;
    allowInlineRoll: boolean;
    onRoll: () => void;
}) {
    const appearance = entry.diceAppearance ?? entry.result?.diceAppearance;
    const statusText = rolling
        ? 'Rolling…'
        : !entry.playerId
            ? 'Reconnecting…'
            : mine
                ? 'Ready'
                : 'Waiting…';
    const content = (
        <>
            <span className={cx('initiative-chip-avatar', mine && 'is-mine')}>
                <Avatar name={entry.name} url={portrait} size="xs" tone={entry.characterType === 'npc' ? 'npc' : 'pc'} />
            </span>
            <span className="initiative-chip-name">{entry.name}{mine ? ' (You)' : ''}</span>
            {rolling && <MiniD20 label="?" appearance={appearance} size={16} rolling />}
            <span className={cx('initiative-chip-status', rolling && 'is-rolling')}>{statusText}</span>
        </>
    );
    if (allowInlineRoll && mine && !rolling && !entry.result) {
        return (
            <button
                type="button"
                className="initiative-waiting-chip is-mine is-actionable"
                onClick={onRoll}
                aria-label={`Roll initiative for ${entry.name}`}
            >
                {content}
            </button>
        );
    }
    return (
        <span className={cx('initiative-waiting-chip', mine && 'is-mine', rolling && 'is-rolling')}>
            {content}
        </span>
    );
}

/**
 * Responsive live initiative lineup rendered above the player's rolling space:
 * - Wide containers (> 600px): horizontal Turn Ribbon with portraits, rank badges, and a waiting bench.
 * - Narrow containers (<= 600px): vertical proportional Speed Scale with compact waiting chips.
 */
export function InitiativeBoard({
    initiative,
    cast,
    rollingCharacterIds,
    trayOccupied,
    trayHost,
    allowInlineRoll = false,
}: {
    initiative: InitiativeControls;
    cast: CombatCast;
    rollingCharacterIds: ReadonlySet<string>;
    trayOccupied: boolean;
    trayHost?: ReactNode;
    allowInlineRoll?: boolean;
}) {
    const { prompt, playerId, roll } = initiative;
    const { rolled, pending } = useMemo(
        () => partitionInitiative(prompt.entries, rollingCharacterIds, playerId),
        [prompt.entries, rollingCharacterIds, playerId],
    );

    // Highlight only participants who land live during this prompt, not pre-rolled enemies/allies.
    const seenPromptId = useRef<string | null>(null);
    const seenRolled = useRef<Set<string>>(new Set());
    const [justLanded, setJustLanded] = useState<Set<string>>(() => new Set());
    const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

    useEffect(() => {
        if (seenPromptId.current !== prompt.id) {
            seenPromptId.current = prompt.id;
            seenRolled.current = new Set(rolled.map(e => e.characterId));
            setJustLanded(new Set());
            timersRef.current.forEach(clearTimeout);
            timersRef.current.clear();
            return;
        }
        const newlyLanded: string[] = [];
        for (const entry of rolled) {
            if (!seenRolled.current.has(entry.characterId)) {
                seenRolled.current.add(entry.characterId);
                newlyLanded.push(entry.characterId);
            }
        }
        if (!newlyLanded.length) return;
        setJustLanded(prev => {
            const next = new Set(prev);
            for (const id of newlyLanded) next.add(id);
            return next;
        });
        for (const id of newlyLanded) {
            const existing = timersRef.current.get(id);
            if (existing) clearTimeout(existing);
            const timer = setTimeout(() => {
                timersRef.current.delete(id);
                setJustLanded(prev => {
                    if (!prev.has(id)) return prev;
                    const next = new Set(prev);
                    next.delete(id);
                    return next;
                });
            }, 1100);
            timersRef.current.set(id, timer);
        }
    }, [prompt.id, rolled]);

    useEffect(() => () => {
        timersRef.current.forEach(clearTimeout);
        timersRef.current.clear();
    }, []);

    const isMine = (entry: InitiativePromptEntry) =>
        (!!playerId && entry.playerId === playerId) || cast.isMine(entry.name);

    const maxScore = Math.max(22, ...rolled.map(e => e.result.total));
    const myPending = pending.find(e => !!playerId && e.playerId === playerId && !e.result);
    const myRolledIndex = rolled.findIndex(isMine);
    const myRolled = myRolledIndex >= 0 ? rolled[myRolledIndex] : undefined;
    const waitingNames = pending.map(e => e.name).join(', ');
    const leader = rolled[0];

    return (
        <div className="initiative-board">
            {/* Desktop / Wide (> 600px): Variant #1 — The Turn Ribbon */}
            <div className="initiative-ribbon-view">
                <div className="initiative-ribbon-panel">
                    <div className="initiative-section-head">
                        <span className="initiative-section-title">Turn order forming</span>
                        <span className="initiative-section-sub">Acts first → last</span>
                    </div>
                    {rolled.length > 0 ? (
                        <ol className="initiative-ribbon-list" aria-label="Initiative turn order">
                            {rolled.map((entry, idx) => {
                                const mine = isMine(entry);
                                const landed = justLanded.has(entry.characterId);
                                const { roll: natural, modifier, total } = entry.result;
                                const appearance = entry.diceAppearance ?? entry.result.diceAppearance;
                                const label = `${idx + 1}. ${entry.name}: rolled ${natural}, modifier ${modifier}, initiative ${total}`;
                                return (
                                    <li key={entry.characterId} className="initiative-ribbon-item" title={label}>
                                        {idx > 0 && <span className="initiative-ribbon-sep" aria-hidden="true">›</span>}
                                        <div
                                            className={cx(
                                                'initiative-ribbon-card',
                                                idx === 0 && 'is-first',
                                                mine && 'is-mine',
                                                entry.characterType === 'npc' && 'is-npc',
                                                entry.characterType === 'ally' && 'is-ally',
                                                landed && 'is-just-landed',
                                            )}
                                        >
                                            <span className={cx('initiative-rank-pill', idx === 0 && 'is-first')}>#{idx + 1}</span>
                                            <div className="initiative-ribbon-avatar">
                                                <Avatar
                                                    name={entry.name}
                                                    url={cast.portrait(entry.name)}
                                                    size="lg"
                                                    tone={entry.characterType === 'npc' ? 'npc' : 'pc'}
                                                />
                                                {mine && <span className="initiative-you-tag">YOU</span>}
                                            </div>
                                            <span className="initiative-card-name">{entry.name}</span>
                                            <span className="initiative-score-pill" aria-label={label}>
                                                <MiniD20
                                                    label={total}
                                                    appearance={appearance}
                                                    size={19}
                                                    natural={natural}
                                                    modifier={modifier}
                                                />
                                                <strong className={cx('initiative-score-total', natural === 20 && 'is-crit', natural === 1 && 'is-fumble')}>
                                                    {total}
                                                </strong>
                                            </span>
                                            <span className="initiative-score-math">{natural}{fmtMod(modifier)}</span>
                                        </div>
                                    </li>
                                );
                            })}
                        </ol>
                    ) : (
                        <p className="initiative-empty">Roll initiative below to claim the first turn…</p>
                    )}
                </div>

                {pending.length > 0 && (
                    <div className="initiative-waiting-bench" aria-label="Waiting to roll initiative">
                        <span className="initiative-waiting-label">Waiting to roll:</span>
                        <div className="initiative-waiting-chips">
                            {pending.map(entry => (
                                <WaitingChip
                                    key={entry.characterId}
                                    entry={entry}
                                    mine={isMine(entry)}
                                    rolling={rollingCharacterIds.has(entry.characterId)}
                                    portrait={cast.portrait(entry.name)}
                                    allowInlineRoll={allowInlineRoll}
                                    onRoll={() => roll(entry.characterId)}
                                />
                            ))}
                        </div>
                    </div>
                )}
            </div>

            {/* Mobile / Narrow (<= 600px): Variant #3 — The Mobile Speed Scale */}
            <div className="initiative-scale-view">
                {pending.length > 0 && (
                    <div className="initiative-scale-waiting" aria-label="Waiting to roll initiative">
                        <span className="initiative-waiting-label">Waiting:</span>
                        <div className="initiative-scale-chips">
                            {pending.map(entry => (
                                <WaitingChip
                                    key={entry.characterId}
                                    entry={entry}
                                    mine={isMine(entry)}
                                    rolling={rollingCharacterIds.has(entry.characterId)}
                                    portrait={cast.portrait(entry.name)}
                                    allowInlineRoll={allowInlineRoll}
                                    onRoll={() => roll(entry.characterId)}
                                />
                            ))}
                        </div>
                    </div>
                )}

                <div className="initiative-scale-panel">
                    <div className="initiative-section-head">
                        <span className="initiative-section-title">Initiative speed scale</span>
                        <span className="initiative-section-sub">Top acts first</span>
                    </div>
                    {rolled.length > 0 ? (
                        <ol className="initiative-scale-list" aria-label="Initiative speed order">
                            {rolled.map((entry, idx) => {
                                const mine = isMine(entry);
                                const landed = justLanded.has(entry.characterId);
                                const { roll: natural, modifier, total } = entry.result;
                                const pct = Math.max(16, Math.round((total / maxScore) * 100));
                                const label = `${idx + 1}. ${entry.name}: rolled ${natural}, modifier ${modifier}, initiative ${total}`;
                                return (
                                    <li
                                        key={entry.characterId}
                                        title={label}
                                        className={cx(
                                            'initiative-scale-row',
                                            idx === 0 && 'is-first',
                                            mine && 'is-mine',
                                            entry.characterType === 'npc' && 'is-npc',
                                            entry.characterType === 'ally' && 'is-ally',
                                            landed && 'is-just-landed',
                                        )}
                                    >
                                        <span
                                            className="initiative-scale-bar"
                                            style={{ '--scale-pct': `${pct}%` } as CSSProperties}
                                            aria-hidden="true"
                                        />
                                        <div className="initiative-scale-left">
                                            <span className={cx('initiative-scale-rank', idx === 0 && 'is-first')}>#{idx + 1}</span>
                                            <span className="initiative-scale-avatar">
                                                <Avatar
                                                    name={entry.name}
                                                    url={cast.portrait(entry.name)}
                                                    size="sm"
                                                    tone={entry.characterType === 'npc' ? 'npc' : 'pc'}
                                                />
                                            </span>
                                            <span className="initiative-scale-name">{entry.name}</span>
                                            {mine && <span className="initiative-you-pill">YOU</span>}
                                        </div>
                                        <div className="initiative-scale-right">
                                            <span className="initiative-scale-math">{natural}{fmtMod(modifier)}</span>
                                            <span className={cx('initiative-scale-total', natural === 20 && 'is-crit', natural === 1 && 'is-fumble')}>
                                                {total}
                                            </span>
                                        </div>
                                    </li>
                                );
                            })}
                        </ol>
                    ) : (
                        <p className="initiative-empty">Roll initiative below to set the turn order…</p>
                    )}
                </div>
            </div>

            {/* Dedicated Lower Rolling Zone: holds the portaled 3D dice tray or post-roll status */}
            <div className={cx('initiative-tray-zone', trayOccupied && 'has-tray')}>
                {trayHost}
                {!trayOccupied && (
                    <div className="initiative-footer-slot" role="status" aria-live="polite" aria-atomic="true">
                        {pending.length === 0 && leader ? (
                            <div className="initiative-footer-card is-complete">
                                <span className="initiative-footer-avatar">
                                    <Avatar
                                        name={leader.name}
                                        url={cast.portrait(leader.name)}
                                        size="md"
                                        tone={leader.characterType === 'npc' ? 'npc' : 'pc'}
                                    />
                                </span>
                                <div className="initiative-footer-copy">
                                    <span className="initiative-footer-eyebrow">Initiative set · Round 1</span>
                                    <strong className="initiative-footer-headline">
                                        {leader.name} acts first ({leader.result.total})! Battle begins…
                                    </strong>
                                </div>
                            </div>
                        ) : myRolled ? (
                            <div className="initiative-footer-card is-waiting">
                                <MiniD20
                                    label={myRolled.result.total}
                                    appearance={myRolled.diceAppearance ?? myRolled.result.diceAppearance}
                                    size={38}
                                    natural={myRolled.result.roll}
                                    modifier={myRolled.result.modifier}
                                />
                                <div className="initiative-footer-copy">
                                    <div className="initiative-footer-row">
                                        <strong className="initiative-footer-headline">You rolled {myRolled.result.total}</strong>
                                        <span className="initiative-footer-rank">Currently #{myRolledIndex + 1}</span>
                                    </div>
                                    <span className="initiative-footer-sub">
                                        d20 ({myRolled.result.roll}) {fmtMod(myRolled.result.modifier)} · Waiting for <strong>{waitingNames}</strong> to roll…
                                    </span>
                                </div>
                            </div>
                        ) : allowInlineRoll && myPending ? (
                            <div className="initiative-footer-card is-prompt">
                                <div className="initiative-footer-copy">
                                    <strong className="initiative-footer-headline">Roll initiative when you’re ready.</strong>
                                    <span className="initiative-footer-sub">Everyone can roll together.</span>
                                </div>
                                <button
                                    type="button"
                                    className="battle-roll-button"
                                    onClick={() => roll(myPending.characterId)}
                                    aria-label={`Roll initiative for ${myPending.name}`}
                                >
                                    Roll initiative
                                </button>
                            </div>
                        ) : (
                            <div className="initiative-footer-card is-waiting">
                                <div className="initiative-footer-copy">
                                    <strong className="initiative-footer-headline">
                                        {waitingNames ? `Waiting for ${waitingNames} to roll…` : 'Initiative set. Let the battle begin.'}
                                    </strong>
                                </div>
                            </div>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
}
