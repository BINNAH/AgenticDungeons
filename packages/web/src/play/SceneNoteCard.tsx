import { memo } from 'react';
import { IconNote, IconPin } from '../components/icons';
import { cx } from '../components/ui';
import { useEventHighlight } from './use-event-highlight';

export type ParsedSceneNote =
    | {
        kind: 'added' | 'updated';
        id: number;
        scope: string;
        everywhere: boolean;
        text: string;
        removedIds: number[];
    }
    | {
        kind: 'cleared';
        removedIds: number[];
    };

function parseIds(list: string): number[] {
    return list
        .split(',')
        .map(part => Number(part.trim().replace(/^#/, '')))
        .filter(Number.isInteger);
}

function formatIds(ids: number[]): string {
    return ids.map(id => `#${id}`).join(', ');
}

/** Parse confirmed `scene_note` engine results; refusals or partial warnings return null. */
export function parseSceneNote(result: string): ParsedSceneNote | null {
    const trimmed = result.trim();
    const added = /^(?:Removed (#\d+(?:, #\d+)*)\. )?Noted #(\d+) \((everywhere|here, at [^)]+)\): ([\s\S]+)$/.exec(trimmed);
    if (added) {
        const removedIds = added[1] ? parseIds(added[1]) : [];
        const everywhere = added[3] === 'everywhere';
        return {
            kind: removedIds.length > 0 ? 'updated' : 'added',
            id: Number(added[2]),
            scope: everywhere ? 'Everywhere' : added[3].slice('here, at '.length),
            everywhere,
            text: added[4].trim(),
            removedIds,
        };
    }
    const cleared = /^Removed (#\d+(?:, #\d+)*)\.$/.exec(trimmed);
    if (cleared) {
        return { kind: 'cleared', removedIds: parseIds(cleared[1]) };
    }
    return null;
}

export const SceneNoteCard = memo(function SceneNoteCard({ note, toolKey }: {
    note: ParsedSceneNote;
    toolKey: string;
}) {
    const recent = useEventHighlight(true, toolKey);
    const isCleared = note.kind === 'cleared';
    const label = isCleared
        ? 'Note cleared'
        : note.kind === 'updated'
            ? 'Scene note updated'
            : 'Scene note';
    const body = isCleared
        ? `Removed ${note.removedIds.length === 1 ? 'note' : 'notes'} ${formatIds(note.removedIds)}.`
        : note.text;

    return (
        <aside
            aria-label={label}
            data-event-highlight={recent || undefined}
            className={cx(
                'scene-note-strip flex items-start gap-2.5 max-w-[36rem] rounded-[0.65rem] border border-l-2 bg-surface/75 px-3 py-2 transition-colors',
                isCleared
                    ? 'border-line/75 border-l-dim/65'
                    : recent
                        ? 'border-gold/45 border-l-gold'
                        : 'border-line/75 border-l-gold/65',
            )}
        >
            <IconNote
                size={15}
                className={cx('mt-0.5 shrink-0 opacity-85', isCleared ? 'text-dim' : 'text-gold')}
            />
            <div className="min-w-0 flex-1">
                <div className="mb-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11.5px] leading-snug text-dim">
                    <strong className={cx('text-[10px] font-semibold uppercase tracking-[0.04em]', isCleared ? 'text-dim' : 'text-gold')}>
                        {label}
                    </strong>
                    {note.kind !== 'cleared' && (
                        <>
                            <span aria-hidden="true">·</span>
                            <span className="inline-flex items-center gap-1">
                                <IconPin size={11} className="shrink-0" />
                                {note.scope}
                            </span>
                        </>
                    )}
                    {note.kind === 'updated' && (
                        <>
                            <span aria-hidden="true">·</span>
                            <span>replaced {formatIds(note.removedIds)}</span>
                        </>
                    )}
                </div>
                <p className="text-[13.5px] leading-[1.5] text-ink/90 break-words">
                    {body}
                </p>
            </div>
        </aside>
    );
});
