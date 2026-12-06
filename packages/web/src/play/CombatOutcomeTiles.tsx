import { useId, useMemo, useState } from 'react';
import Markdown from 'react-markdown';
import { IconAlert, IconChat, IconChevronDown, IconHeart, IconSparkle, IconSword, IconUser } from '../components/icons';
import { cx, Spinner } from '../components/ui';
import type { CombatEvent } from '../lib/types';
import { usePlay } from '../store/play';
import { useCast } from './cast';
import { showCombatPicture } from './combat-pictures';
import { combatChronicle, type CombatChronicleRow, type CombatStoryTile } from './combat-story-tiles';
import { CombatArtworkBanner } from './CombatArtwork';
import type { Encounter } from './encounters';
import { StoryTileGroup } from './StoryTiles';
import { useEventHighlight } from './use-event-highlight';
import './story-tiles.css';
import './combat-chronicle.css';

export type CombatBattleAction =
    | { kind: 'replay'; encounter: Encounter; onOpen: () => void }
    | { kind: 'live'; onOpen: () => void };

const ICONS = { attack: IconSword, heal: IconHeart, speech: IconChat, milestone: IconSparkle, danger: IconAlert };

function ChronicleRow({ row, id, detailsId, open, onToggle, portrait }: {
    row: CombatChronicleRow;
    id: string;
    detailsId: string;
    open: boolean;
    onToggle: () => void;
    portrait: (name: string) => string | null;
}) {
    const Icon = ICONS[row.icon];
    const portraitUrl = row.portrait ? portrait(row.portrait) : null;
    const paired = !!row.portrait && !!row.targetPortrait && row.portrait !== row.targetPortrait;
    const targetUrl = paired ? portrait(row.targetPortrait!) : null;
    const expandable = row.details.length > 0;
    const avatar = paired ? (
        <span className="story-tile-pair combat-chronicle-pair" aria-hidden="true">
            <span className="story-tile-face">{portraitUrl ? <img src={portraitUrl} alt="" draggable={false} /> : <IconUser size={14} />}</span>
            <span className="story-tile-face">{targetUrl ? <img src={targetUrl} alt="" draggable={false} /> : <IconUser size={14} />}</span>
        </span>
    ) : (
        <span className="combat-chronicle-avatar" aria-hidden="true">
            {portraitUrl ? <img src={portraitUrl} alt="" draggable={false} /> : <Icon size={16} />}
        </span>
    );
    const body = (
        <>
            {avatar}
            <span className="combat-chronicle-copy">
                <span className="combat-chronicle-headline">
                    <span className="combat-chronicle-title">{row.title}</span>
                    {row.kind === 'speech'
                        ? <span className="combat-chronicle-speech-tag">Ally</span>
                        : row.badge && <span className="combat-chronicle-badge">{row.badge}</span>}
                </span>
                {row.subtitle && <span className="combat-chronicle-sub">{row.subtitle}</span>}
                {row.quote && <span className="combat-chronicle-quote">“{row.quote}”</span>}
            </span>
            {expandable && <IconChevronDown size={13} className="combat-chronicle-chevron" />}
        </>
    );

    return (
        <div className="combat-chronicle-item">
            {expandable ? (
                <button
                    type="button"
                    id={id}
                    className={cx('combat-chronicle-row', `row-tone-${row.tone}`)}
                    aria-expanded={open}
                    aria-controls={detailsId}
                    onClick={onToggle}
                >
                    {body}
                </button>
            ) : (
                <div id={id} className={cx('combat-chronicle-row is-static', `row-tone-${row.tone}`)}>
                    {body}
                </div>
            )}
            {expandable && (
                <div id={detailsId} hidden={!open} className="combat-chronicle-details" role="region" aria-labelledby={id}>
                    {open && (
                        <div className="combat-chronicle-details-inner prose-dm">
                            <Markdown>{row.details.join('\n\n')}</Markdown>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}

/** One unified story tile per combat turn: artwork banner, compact chronological beats, outcome & replay. */
export function CombatChronicleCard({ events, toolKey, animating, battleAction, battleControlsId }: {
    events: CombatEvent[];
    toolKey: string;
    animating: boolean;
    battleAction?: CombatBattleAction;
    battleControlsId?: string;
}) {
    const [expanded, setExpanded] = useState<number | null>(null);
    const [endingOpen, setEndingOpen] = useState(false);
    const id = useId();
    const cast = useCast();
    const picture = usePlay(s => s.combatPictures[toolKey]);
    const chronicle = useMemo(() => combatChronicle(events), [events]);
    const recent = useEventHighlight(!animating, `${toolKey}:${animating ? 'anim' : 'settled'}`);

    const visiblePicture = showCombatPicture(picture, animating) ? picture : undefined;
    const openingPicture = visiblePicture?.kind === 'opening' ? visiblePicture : undefined;
    const highlightPicture = visiblePicture && visiblePicture.kind !== 'opening' ? visiblePicture : undefined;
    const hasOpeningBanner = openingPicture?.status === 'ready' && !!openingPicture.url;

    const hasContent = animating || chronicle.started || !!chronicle.ending || chronicle.rows.length > 0 || !!visiblePicture || !!battleAction;
    if (!hasContent) return null;

    const actionLabel = battleAction?.kind === 'replay' ? 'Replay battle' : 'View battle';
    const actionAriaLabel = battleAction?.kind === 'replay'
        ? `Replay battle (${battleAction.encounter.outcome.reason === 'victory' ? 'victory' : 'defeat'})`
        : 'View live battle';
    const actionButton = battleAction && (
        <button
            type="button"
            className="combat-replay-button combat-chronicle-action"
            onClick={battleAction.onOpen}
            aria-controls={battleControlsId}
            aria-label={actionAriaLabel}
        >
            <IconSword size={13} /> {actionLabel}
        </button>
    );

    const showHeader = !hasOpeningBanner && (animating || chronicle.started || chronicle.rows.length > 0 || !!openingPicture);
    const actionInHeader = showHeader && !animating && !chronicle.ending && !!battleAction;
    const showFooter = !animating && (!!chronicle.ending || (!!battleAction && !actionInHeader));
    const ending = chronicle.ending;
    const endingDetailsId = `${id}-ending-details`;

    return (
        <section
            className={cx('combat-chronicle', ending?.reason === 'tpk' && 'is-defeat')}
            role="group"
            aria-label="Combat outcomes"
            data-event-highlight={recent || undefined}
        >
            {hasOpeningBanner && openingPicture && (
                <CombatArtworkBanner picture={openingPicture} position="top" eyebrow={chronicle.headerLabel} />
            )}

            {showHeader && (
                <div className="combat-chronicle-header">
                    <span className="combat-chronicle-eyebrow">
                        <IconSword size={13} />
                        <span>{chronicle.headerLabel}</span>
                    </span>
                    {actionInHeader && actionButton}
                </div>
            )}

            {openingPicture?.status === 'pending' && (
                <CombatArtworkBanner picture={openingPicture} position="top" />
            )}

            {animating ? (
                <div className="combat-chronicle-animating">
                    <Spinner size={13} />
                    <span>Playing on the battlefield…</span>
                    {battleAction?.kind === 'live' && actionButton}
                </div>
            ) : (
                <>
                    {chronicle.rows.length > 0 && (
                        <div className="combat-chronicle-rows">
                            {chronicle.rows.map((row, index) => (
                                <ChronicleRow
                                    key={row.key}
                                    row={row}
                                    id={`${id}-row-${index}`}
                                    detailsId={`${id}-details-${index}`}
                                    open={expanded === row.key}
                                    portrait={cast.portrait}
                                    onToggle={() => setExpanded(expanded === row.key ? null : row.key)}
                                />
                            ))}
                        </div>
                    )}

                    {highlightPicture && (
                        <CombatArtworkBanner picture={highlightPicture} position="bottom" />
                    )}

                    {showFooter && (
                        <div className="combat-chronicle-footer">
                            <div className="combat-chronicle-footer-bar">
                                {ending && (ending.details.length > 0 ? (
                                    <button
                                        type="button"
                                        className="combat-chronicle-outcome-btn"
                                        aria-expanded={endingOpen}
                                        aria-controls={endingDetailsId}
                                        onClick={() => setEndingOpen(o => !o)}
                                    >
                                        <span className="combat-chronicle-outcome-icon" aria-hidden="true">
                                            {ending.reason === 'victory' ? <IconSparkle size={14} /> : <IconAlert size={14} />}
                                        </span>
                                        <span className="combat-chronicle-outcome-title">{ending.title}</span>
                                        <span className="combat-chronicle-outcome-sub">· {ending.subtitle}</span>
                                        <IconChevronDown size={12} className="combat-chronicle-chevron" />
                                    </button>
                                ) : (
                                    <div className="combat-chronicle-outcome">
                                        <span className="combat-chronicle-outcome-icon" aria-hidden="true">
                                            {ending.reason === 'victory' ? <IconSparkle size={14} /> : <IconAlert size={14} />}
                                        </span>
                                        <span className="combat-chronicle-outcome-title">{ending.title}</span>
                                        <span className="combat-chronicle-outcome-sub">· {ending.subtitle}</span>
                                    </div>
                                ))}
                                {!actionInHeader && actionButton}
                            </div>
                            {ending && ending.details.length > 0 && (
                                <div id={endingDetailsId} hidden={!endingOpen} className="combat-chronicle-footer-details">
                                    {endingOpen && (
                                        <div className="prose-dm">
                                            <Markdown>{ending.details.join('\n\n')}</Markdown>
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    )}
                </>
            )}
        </section>
    );
}

export function CombatOutcomeTiles({ tiles, toolKey }: { tiles: CombatStoryTile[]; toolKey: string }) {
    return <StoryTileGroup label="Combat outcomes" entries={tiles.map(tile => {
        const Icon = ICONS[tile.icon];
        return { key: `${toolKey}-${tile.key}`, model: tile.model, icon: <Icon size={25} />,
            details: tile.details.length ? <div className="prose-dm"><Markdown>{tile.details.join('\n\n')}</Markdown></div> : undefined };
    })} />;
}
