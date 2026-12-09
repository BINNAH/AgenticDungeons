import { useEffect, useId, useMemo, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { IconChevronDown, IconExternalLink, IconSkipForward, IconStop, IconX } from '../components/icons';
import { cx } from '../components/ui';
import { useNarration, usePlay } from '../store/play';
import {
    filterSlimHistory,
    type BattleDmRibbonData,
    type SlimHistoryEntry,
    type SlimHistoryFilter,
} from './battle-chat';
import { rehypeSpokenHighlight, rehypeSpokenReveal, spokenPassage, type SpokenHighlight } from './spoken-text';
import './battle-cinema.css';

function RibbonMarkdown({ text, highlight, through }: { text: string; highlight?: SpokenHighlight; through?: SpokenHighlight }) {
    return (
        <div className="prose-dm">
            <Markdown
                remarkPlugins={[remarkGfm]}
                rehypePlugins={highlight ? [[rehypeSpokenReveal, through], [rehypeSpokenHighlight, highlight]] : [[rehypeSpokenReveal, through]]}
                components={{ a: props => <a {...props} target="_blank" rel="noreferrer" className="text-accent underline" /> }}
            >
                {text}
            </Markdown>
        </div>
    );
}

/**
 * Concept A Cinema Subtitle Ribbon: frosted DM narration docked cleanly above
 * the composer during fullscreen combat, keeping the battlefield unobstructed.
 */
export function BattleDmRibbon({
    data,
    historyOpen,
    onToggleHistory,
    historyCount,
}: {
    data: BattleDmRibbonData | null;
    historyOpen: boolean;
    onToggleHistory: () => void;
    historyCount: number;
}) {
    const [expanded, setExpanded] = useState(false);
    const revealing = usePlay(s => !!s.dmReveal || s.allyReveal.length > 0);
    const stopNarration = usePlay(s => s.stopNarration);
    const narrationActive = useNarration(s => s.key !== null || s.playing);

    if (!data) return null;

    const longText = data.text.length > 140 || data.text.includes('\n');
    const passage = data.speech && data.text
        ? spokenPassage([{ kind: 'narration', text: data.text }], data.speech)
        : null;
    const isNarrating = revealing || narrationActive;

    return (
        <div className="battle-dm-ribbon-wrap">
            <section
                className={cx('battle-dm-ribbon', data.notice?.tone === 'error' && 'has-error')}
                aria-label="Dungeon Master narration"
                aria-live="polite"
            >
                <div className="battle-dm-ribbon-head">
                    <div className="battle-dm-ribbon-meta">
                        <span className={cx('battle-dm-dot', (data.thinking || data.streaming) && 'is-thinking')} aria-hidden="true" />
                        <span className="battle-dm-title">Dungeon Master</span>
                        {data.badge && <span className="battle-dm-badge">· {data.badge}</span>}
                        {isNarrating && (
                            <span className="battle-dm-wave" aria-label="Narrating aloud" title="Narrating aloud">
                                <span /><span /><span />
                            </span>
                        )}
                    </div>
                    <div className="battle-dm-ribbon-actions">
                        {isNarrating && (
                            <button
                                type="button"
                                className="battle-dm-action"
                                onClick={stopNarration}
                                aria-label={revealing ? 'Skip narration and show all' : 'Stop reading'}
                                title={revealing ? 'Skip narration' : 'Stop reading'}
                            >
                                {revealing ? <IconSkipForward size={12} /> : <IconStop size={11} />}
                                <span>{revealing ? 'Skip' : 'Stop'}</span>
                            </button>
                        )}
                        {longText && (
                            <button
                                type="button"
                                className="battle-dm-action"
                                aria-expanded={expanded}
                                onClick={() => setExpanded(prev => !prev)}
                            >
                                <IconChevronDown size={12} className={cx('transition-transform', expanded && 'rotate-180')} />
                                <span>{expanded ? 'Less' : 'More'}</span>
                            </button>
                        )}
                        <button
                            type="button"
                            className="battle-dm-action is-accent"
                            aria-expanded={historyOpen}
                            onClick={onToggleHistory}
                        >
                            <span>History{historyCount > 0 ? ` (${historyCount})` : ''}</span>
                        </button>
                    </div>
                </div>

                <div className={cx('battle-dm-ribbon-body', expanded ? 'is-expanded' : 'is-clamped')}>
                    {data.thinking && !data.text ? (
                        <div className="battle-dm-thinking">
                            <span className="battle-dm-thinking-dots" aria-hidden="true"><span /><span /><span /></span>
                            <span>The DM is thinking…</span>
                        </div>
                    ) : data.text ? (
                        <div className={cx('battle-dm-prose', data.streaming && 'stream-caret')}>
                            <RibbonMarkdown
                                text={data.text}
                                highlight={passage?.highlight}
                                through={revealing ? passage?.highlight : undefined}
                            />
                        </div>
                    ) : data.holding ? (
                        <div className="battle-dm-thinking">Waiting for the dice…</div>
                    ) : null}

                    {data.notice && (
                        <div className={cx('battle-dm-notice', data.notice.tone === 'info' && 'is-info')} role="alert">
                            {data.notice.text}
                        </div>
                    )}
                </div>
            </section>
        </div>
    );
}

const FILTERS: { id: SlimHistoryFilter; label: string }[] = [
    { id: 'all', label: 'All' },
    { id: 'story', label: 'Chat & DM' },
    { id: 'rolls', label: 'Rolls' },
];

/**
 * Slim, image-free battle history drawer.
 * Slides over from the right on desktop and rises as a bottom sheet on mobile.
 */
export function BattleHistoryDrawer({
    open,
    entries,
    onClose,
    onBackToStory,
}: {
    open: boolean;
    entries: readonly SlimHistoryEntry[];
    onClose: () => void;
    onBackToStory?: () => void;
}) {
    const [filter, setFilter] = useState<SlimHistoryFilter>('all');
    const titleId = useId();
    const listRef = useRef<HTMLDivElement>(null);
    const closeBtnRef = useRef<HTMLButtonElement>(null);

    const visible = useMemo(() => filterSlimHistory(entries, filter), [entries, filter]);

    useEffect(() => {
        if (!open) return;
        closeBtnRef.current?.focus();
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                onClose();
            }
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [open, onClose]);

    // Jump to the latest entries whenever opened or filter switches.
    useEffect(() => {
        if (!open) return;
        const el = listRef.current;
        if (!el) return;
        requestAnimationFrame(() => {
            el.scrollTop = el.scrollHeight;
        });
    }, [open, filter, visible.length]);

    if (!open) return null;

    return (
        <div className="battle-history-layer" role="dialog" aria-modal="true" aria-labelledby={titleId}>
            <div className="battle-history-backdrop" onClick={onClose} aria-hidden="true" />
            <aside className="battle-history-drawer">
                <div className="battle-history-handle" aria-hidden="true"><span /></div>
                <div className="battle-history-head">
                    <div>
                        <h2 id={titleId} className="battle-history-title">Battle History</h2>
                        <div className="battle-history-sub">Recent messages &amp; rolls · Text only</div>
                    </div>
                    <button
                        ref={closeBtnRef}
                        type="button"
                        className="battle-history-close"
                        aria-label="Close battle history"
                        onClick={onClose}
                    >
                        <IconX size={16} />
                    </button>
                </div>

                <div className="battle-history-filters" role="group" aria-label="Filter battle history">
                    {FILTERS.map(f => (
                        <button
                            key={f.id}
                            type="button"
                            className="battle-history-filter"
                            aria-pressed={filter === f.id}
                            onClick={() => setFilter(f.id)}
                        >
                            {f.label}
                        </button>
                    ))}
                </div>

                <div ref={listRef} className="battle-history-list" tabIndex={0}>
                    {visible.length === 0 ? (
                        <p className="battle-history-empty">
                            {filter === 'rolls' ? 'No combat rolls recorded yet.' : 'No messages yet.'}
                        </p>
                    ) : visible.map(entry => {
                        if (entry.kind === 'round') {
                            return (
                                <div key={entry.key} className="battle-history-round">
                                    <span>{entry.text}</span>
                                </div>
                            );
                        }
                        return (
                            <div key={entry.key} className={cx('battle-history-row', `is-${entry.kind}`)}>
                                <div className="battle-history-row-head">
                                    <span className="battle-history-speaker">
                                        {entry.speaker}
                                        {entry.direction && <span className="battle-history-direction">({entry.direction})</span>}
                                    </span>
                                    {entry.pill && (
                                        <span className={cx('battle-history-pill', entry.tone && `is-${entry.tone}`)}>
                                            {entry.pill}
                                        </span>
                                    )}
                                </div>
                                <p className="battle-history-text">{entry.text}</p>
                                {entry.roll && <div className="battle-history-roll-meta">{entry.roll}</div>}
                            </div>
                        );
                    })}
                </div>

                <div className="battle-history-footer">
                    <span>Portraits &amp; scene art hidden</span>
                    {onBackToStory && (
                        <button
                            type="button"
                            className="battle-dm-action is-accent"
                            onClick={() => {
                                onClose();
                                onBackToStory();
                            }}
                        >
                            <span>Full story</span>
                            <IconExternalLink size={11} />
                        </button>
                    )}
                </div>
            </aside>
        </div>
    );
}
