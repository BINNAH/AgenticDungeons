import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import type { InitiativePrompt } from '../../lib/types';
import './initiative-lineup.css';

export type InitiativeLayout = 'queue' | 'cards' | 'track' | 'roster';
export type InitiativeParticipant = InitiativePrompt['entries'][number] & {
    portraitUrl?: string | null;
    subtitle?: string;
};

/** Match the engine: descending totals, then PCs, allies, enemies; stable within ties. */
export function initiativeOrder(entries: readonly InitiativeParticipant[]): InitiativeParticipant[] {
    const priority = { pc: 0, ally: 1, npc: 2 };
    return [...entries].sort((a, b) => {
        if (!a.result) return b.result ? 1 : 0;
        if (!b.result) return -1;
        return b.result.total - a.result.total || priority[a.characterType] - priority[b.characterType];
    });
}

export function InitiativePortrait({ entry }: { entry: InitiativeParticipant }) {
    const [failedUrl, setFailedUrl] = useState<string | null>(null);
    return <span className="initiative-portrait" aria-hidden="true">
        {entry.portraitUrl && entry.portraitUrl !== failedUrl
            ? <img src={entry.portraitUrl} alt="" draggable={false} onError={() => setFailedUrl(entry.portraitUrl ?? null)} />
            : <span>{entry.name.split(/\s+/).slice(0, 2).map(word => word[0]).join('')}</span>}
    </span>;
}

/** A presentation-only lineup. Results and ownership always come from the host. */
export function InitiativeLineup({ entries, layout, playerId, rollingIds = [] }: {
    entries: readonly InitiativeParticipant[];
    layout: InitiativeLayout;
    playerId: string | null;
    rollingIds?: readonly string[];
}) {
    const list = useRef<HTMLOListElement>(null);
    const previous = useRef(new Map<string, { left: number; top: number }>());
    const ordered = initiativeOrder(entries);
    const ready = entries.filter(entry => entry.result).length;
    const complete = ready === entries.length && entries.length > 0;
    const orderKey = ordered.map(entry => `${entry.characterId}:${entry.result?.total ?? '?'}`).join('|');

    // Animate existing portraits to their new places instead of remounting them.
    useLayoutEffect(() => {
        const next = new Map<string, { left: number; top: number }>();
        const animations: Animation[] = [];
        const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        for (const node of list.current?.querySelectorAll<HTMLElement>('[data-participant]') ?? []) {
            const id = node.dataset.participant!;
            const position = { left: node.offsetLeft, top: node.offsetTop };
            const before = previous.current.get(id);
            next.set(id, position);
            if (!reduced && before && node.animate && (before.left !== position.left || before.top !== position.top)) {
                animations.push(node.animate([
                    { transform: `translate(${before.left - position.left}px, ${before.top - position.top}px)` },
                    { transform: 'translate(0, 0)' },
                ], { duration: 460, easing: 'cubic-bezier(.2,.8,.2,1)' }));
            }
        }
        previous.current = next;
        return () => animations.forEach(animation => animation.cancel());
    }, [orderKey, layout]);

    return <section className={`initiative-lineup is-${layout}`} aria-label="Initiative lineup">
        <header className="initiative-lineup-heading">
            <div><span className="initiative-overline">{complete ? 'Ready for round one' : 'The party is assembling'}</span>
                <h2>{complete ? 'The turn order is set.' : 'Every roll finds its place.'}</h2></div>
            <span className={`initiative-progress${complete ? ' is-complete' : ''}`}>{ready}<span> / {entries.length} rolled</span></span>
        </header>
        <div className="initiative-progress-track" aria-hidden="true"><span style={{ width: `${entries.length ? ready / entries.length * 100 : 0}%` }} /></div>
        <div className="initiative-order-caption"><span>{complete ? 'Turn order' : 'Order so far'}</span><span>First to act →</span></div>
        <div className="initiative-lineup-scroll" role="region" aria-label="Participants, scroll for more" tabIndex={0}>
            <ol ref={list} className="initiative-participants" aria-label={complete ? 'Final turn order' : 'Provisional turn order'} style={{ '--participant-count': entries.length } as CSSProperties}>
                {ordered.map((entry, index) => {
                    const mine = !!playerId && entry.playerId === playerId;
                    const rolling = rollingIds.includes(entry.characterId);
                    const result = entry.result;
                    const kind = entry.characterType === 'npc' ? 'Enemy' : entry.characterType === 'ally' ? 'AI ally' : 'Player';
                    const status = result ? `${result.roll} ${result.modifier < 0 ? '−' : '+'} ${Math.abs(result.modifier)}` : rolling ? 'Rolling…' : 'Yet to roll';
                    return <li key={entry.characterId} data-participant={entry.characterId}
                        className={`initiative-person${result ? ' is-ready' : ' is-waiting'}${rolling ? ' is-rolling' : ''}${mine ? ' is-you' : ''}${entry.characterType === 'npc' ? ' is-enemy' : ''}`}
                        aria-label={`${result ? `Position ${index + 1}, ` : ''}${entry.name}${mine ? ', you' : ''}, ${kind}, ${result ? `initiative ${result.total}, rolled ${result.roll}, modifier ${result.modifier}` : status}`}>
                        <span className="initiative-rank" aria-hidden="true">{result ? String(index + 1).padStart(2, '0') : '—'}</span>
                        <div className="initiative-portrait-wrap"><InitiativePortrait entry={entry} />
                            {mine && <span className="initiative-you">You</span>}
                            <span className="initiative-roll-dot" aria-hidden="true" />
                        </div>
                        <div className="initiative-person-meta"><strong title={entry.name}>{entry.name}</strong>
                            <span className="initiative-person-kind">{entry.subtitle ?? kind}</span>
                            <span className="initiative-person-status">{status}</span></div>
                        <div className="initiative-score" aria-hidden="true"><strong key={result?.total ?? 'pending'}>{result ? result.total : rolling ? '···' : '—'}</strong><span>{result ? 'initiative' : rolling ? 'rolling' : 'waiting'}</span></div>
                    </li>;
                })}
            </ol>
        </div>
        <p className="initiative-lineup-note">{complete ? `${ordered[0].name} acts first. Everyone has a place in the order.` : 'Names move into order as rolls land. Unrolled characters wait at the end.'}</p>
        <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">{ready} of {entries.length} rolled.{complete ? ` ${ordered[0].name} acts first.` : ''}</span>
    </section>;
}
