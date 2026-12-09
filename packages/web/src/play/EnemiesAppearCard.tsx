/**
 * Portrait Showcase card for `spawn_enemies` and `load_encounter`:
 * displays every individual enemy in the scene (never collapsing numbered
 * enemies that share a portrait), styled consistently with StoryTiles and
 * CombatChronicleCard.
 */
import { memo, useId, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { IconChevronDown, IconSkull, IconSword, IconZoomIn } from '../components/icons';
import { Lightbox } from '../components/sheet/Portraits';
import { cx } from '../components/ui';
import type { PortraitInfo } from '../lib/types';
import { useCast } from './cast';
import { useEventHighlight } from './use-event-highlight';
import './enemies-appear-card.css';

export interface ParsedEnemy {
    name: string;
    hp: number;
    hpMax: number;
    ac?: number;
    cr?: string;
}

export interface ParsedEnemiesAppear {
    kind: 'spawn' | 'encounter';
    eyebrow: string;
    summary: string;
    badge: string;
    description?: string;
    enemies: ParsedEnemy[];
}

const ENEMY_LINE_RE = /^- ([^:\n]+?):\s*HP\s+(\d+)(?:\/(\d+))?(?:,\s*AC\s+(\d+))?(?:,\s*CR\s+([0-9./]+))?/gm;

/** Format fractional SRD challenge ratings cleanly (0.25 -> ¼, 0.5 -> ½, 0.125 -> ⅛). */
export function formatChallengeRating(cr: string): string {
    const trimmed = cr.trim();
    if (trimmed === '0.125' || trimmed === '1/8') return '⅛';
    if (trimmed === '0.25' || trimmed === '1/4') return '¼';
    if (trimmed === '0.5' || trimmed === '1/2') return '½';
    return trimmed;
}

/** Extract every individual enemy stat line in order (preserving duplicates like Wolf 1, Wolf 2). */
export function parseEnemyLines(text: string): ParsedEnemy[] {
    const found: ParsedEnemy[] = [];
    for (const match of text.matchAll(ENEMY_LINE_RE)) {
        const name = match[1].trim();
        const hp = Number(match[2]);
        const hpMax = match[3] ? Number(match[3]) : hp;
        const ac = match[4] ? Number(match[4]) : undefined;
        const cr = match[5]?.trim();
        if (!name || !Number.isFinite(hp)) continue;
        found.push({ name, hp, hpMax, ac, cr });
    }
    return found;
}

/** Parse confirmed `spawn_enemies` or `load_encounter` engine results; refusals or lists return null. */
export function parseEnemiesAppear(toolName: string, result: string): ParsedEnemiesAppear | null {
    const trimmed = result.trim();
    const enemies = parseEnemyLines(trimmed);
    if (!enemies.length) return null;

    if (toolName === 'spawn_enemies') {
        const header = /^(?:\*\*)?Added (\d+) enem(?:y|ies)\.\s*(\d+) enem(?:y|ies) now in the scene:(?:\*\*)?/m.exec(trimmed);
        if (!header) return null;
        const added = Number(header[1]);
        const total = Number(header[2]);
        const summary = added === total
            ? (added === 1 ? `${enemies[0].name} entered the scene` : `${added} enemies entered the scene`)
            : `Added ${added} more`;
        return {
            kind: 'spawn',
            eyebrow: 'Enemies appear',
            summary,
            badge: `${total} in scene`,
            enemies,
        };
    }

    if (toolName === 'load_encounter') {
        const header = /^(?:\*\*)?Encounter loaded:\s*(.+?)(?:\*\*)?$/m.exec(trimmed);
        if (!header) return null;
        const title = header[1].trim();
        const afterHeader = trimmed.slice(header.index + header[0].length);
        const enemiesHeading = /\n\s*(?:\*\*)?Enemies:(?:\*\*)?\s*\n/.exec(afterHeader);
        const description = enemiesHeading
            ? afterHeader.slice(0, enemiesHeading.index).trim() || undefined
            : undefined;
        return {
            kind: 'encounter',
            eyebrow: 'Encounter',
            summary: title,
            badge: `${enemies.length} ${enemies.length === 1 ? 'hostile' : 'hostiles'}`,
            description,
            enemies,
        };
    }

    return null;
}

function gridCountClass(count: number): string {
    if (count === 1) return 'count-1';
    if (count === 2) return 'count-2';
    if (count === 3) return 'count-3';
    return 'count-many';
}

function enemyStatText(enemy: ParsedEnemy): string {
    const hpText = enemy.hp !== enemy.hpMax ? `HP ${enemy.hp}/${enemy.hpMax}` : `HP ${enemy.hp}`;
    return enemy.ac !== undefined ? `${hpText} · AC ${enemy.ac}` : hpText;
}

export const EnemiesAppearCard = memo(function EnemiesAppearCard({
    encounter,
    toolKey,
    toolName,
    args,
    rawResult,
}: {
    encounter: ParsedEnemiesAppear;
    toolKey: string;
    toolName: string;
    args?: unknown;
    rawResult: string;
}) {
    const [open, setOpen] = useState(false);
    const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
    const id = useId();
    const detailsId = `${id}-details`;
    const cast = useCast();
    const recent = useEventHighlight(true, toolKey);

    const cards = encounter.enemies.map((enemy, idx) => ({
        key: `${idx}-${enemy.name}`,
        enemy,
        url: cast.portrait(enemy.name),
    }));

    const lightboxImages: PortraitInfo[] = [];
    const lightboxIndexByCard = new Map<string, number>();
    for (const card of cards) {
        if (!card.url) continue;
        lightboxIndexByCard.set(card.key, lightboxImages.length);
        lightboxImages.push({
            key: card.key,
            label: `${card.enemy.name} · ${enemyStatText(card.enemy)}${card.enemy.cr ? ` · CR ${formatChallengeRating(card.enemy.cr)}` : ''}`,
            url: card.url,
        });
    }

    return (
        <>
            <section
                className="enemies-appear-card"
                role="group"
                aria-label={`${encounter.eyebrow}: ${encounter.summary}`}
                data-event-highlight={recent || undefined}
            >
                <button
                    type="button"
                    className="enemies-appear-header"
                    aria-expanded={open}
                    aria-controls={detailsId}
                    onClick={() => setOpen(o => !o)}
                >
                    <span className="enemies-appear-heading">
                        <span className="enemies-appear-eyebrow">
                            <IconSword size={13} />
                            <span>{encounter.eyebrow}</span>
                        </span>
                        <span className="enemies-appear-summary">· {encounter.summary}</span>
                    </span>
                    <span className="enemies-appear-meta">
                        <span className="enemies-appear-badge">{encounter.badge}</span>
                        <IconChevronDown size={13} className="enemies-appear-chevron" />
                    </span>
                </button>

                <div className="enemies-appear-body">
                    {encounter.description && (
                        <p className="enemies-appear-description">{encounter.description}</p>
                    )}

                    <div className={cx('enemies-appear-grid', gridCountClass(cards.length))}>
                        {cards.map(({ key, enemy, url }) => {
                            const lbIdx = lightboxIndexByCard.get(key);
                            const crLabel = enemy.cr ? `CR ${formatChallengeRating(enemy.cr)}` : null;
                            const statLine = enemyStatText(enemy);
                            const inner = (
                                <>
                                    {url ? (
                                        <img
                                            src={url}
                                            alt={enemy.name}
                                            className="enemies-appear-img"
                                            draggable={false}
                                            loading="lazy"
                                        />
                                    ) : (
                                        <span className="enemies-appear-fallback" aria-hidden="true">
                                            <IconSkull size={24} />
                                        </span>
                                    )}
                                    {crLabel && <span className="enemies-appear-cr">{crLabel}</span>}
                                    {url && (
                                        <span className="enemies-appear-zoom" aria-hidden="true">
                                            <IconZoomIn size={12} />
                                        </span>
                                    )}
                                    <span className="enemies-appear-scrim">
                                        <span className="enemies-appear-name block">{enemy.name}</span>
                                        <span className="enemies-appear-stats block">{statLine}</span>
                                    </span>
                                </>
                            );

                            return lbIdx !== undefined ? (
                                <button
                                    key={key}
                                    type="button"
                                    onClick={() => setLightboxIndex(lbIdx)}
                                    aria-label={`View ${enemy.name}'s portrait`}
                                    title={`${enemy.name} (${statLine})`}
                                    className="enemies-appear-portrait"
                                >
                                    {inner}
                                </button>
                            ) : (
                                <div
                                    key={key}
                                    title={`${enemy.name} (${statLine})`}
                                    className="enemies-appear-portrait"
                                >
                                    {inner}
                                </div>
                            );
                        })}
                    </div>
                </div>

                <div id={detailsId} hidden={!open} className="enemies-appear-details" role="region" aria-label={`${encounter.eyebrow} details`}>
                    {open && (
                        <>
                            <div className="enemies-appear-details-inner prose-dm">
                                <Markdown
                                    remarkPlugins={[remarkGfm]}
                                    components={{ a: props => <a {...props} target="_blank" rel="noreferrer" className="text-accent underline" /> }}
                                >
                                    {rawResult}
                                </Markdown>
                            </div>
                            <details className="story-tile-technical">
                                <summary>Tool details</summary>
                                <span>{toolName}</span>
                                {args !== undefined && <pre>{JSON.stringify(args, null, 2)}</pre>}
                            </details>
                        </>
                    )}
                </div>
            </section>

            {lightboxIndex !== null && lightboxImages.length > 0 && (
                <Lightbox images={lightboxImages} start={lightboxIndex} onClose={() => setLightboxIndex(null)} />
            )}
        </>
    );
});
