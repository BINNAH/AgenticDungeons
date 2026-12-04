/** Session notes panel: DM-recorded lasting facts plus a per-adventure personal scratchpad. */
import { useEffect, useState, type FormEvent } from 'react';
import { IconBook, IconNote, IconPin, IconPlus, IconTrash } from '../components/icons';
import { Badge, Button, SectionTitle } from '../components/ui';
import type { SceneNote } from '../lib/types';
import { usePlay } from '../store/play';

export interface PersonalNote {
    id: string;
    text: string;
    createdAt: number;
}

function storageKey(scopeId: string): string {
    return `agentic-dungeons.notes.${scopeId}`;
}

function loadPersonalNotes(scopeId: string | null): PersonalNote[] {
    if (!scopeId || typeof window === 'undefined' || !window.localStorage) return [];
    try {
        const raw = window.localStorage.getItem(storageKey(scopeId));
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter(
            (n): n is PersonalNote =>
                !!n && typeof n.id === 'string' && typeof n.text === 'string' && typeof n.createdAt === 'number',
        );
    } catch {
        return [];
    }
}

function savePersonalNotes(scopeId: string | null, notes: PersonalNote[]): void {
    if (!scopeId || typeof window === 'undefined' || !window.localStorage) return;
    try {
        window.localStorage.setItem(storageKey(scopeId), JSON.stringify(notes));
    } catch {
        // Ignore quota / privacy mode failures.
    }
}

function prettyLocationName(sceneId: string, nameMap: Map<string, string>): string {
    const known = nameMap.get(sceneId);
    if (known) return known;
    if (sceneId === 'here') return 'Current scene';
    return sceneId
        .replace(/[_-]+/g, ' ')
        .replace(/\b\w/g, c => c.toUpperCase());
}

function DmNoteList({ notes }: { notes: SceneNote[] }) {
    return (
        <ul className="space-y-2">
            {notes.map(note => (
                <li key={note.id} className="flex items-start gap-2 text-xs leading-relaxed">
                    <span className="px-1.5 py-0.5 rounded bg-surface2 text-[10px] font-mono text-dim shrink-0 mt-0.5">
                        #{note.id}
                    </span>
                    <span className="text-ink/95 flex-1 min-w-0">{note.text}</span>
                </li>
            ))}
        </ul>
    );
}

export function NotesPanel() {
    const campaignId = usePlay(s => s.campaignId);
    const sessionId = usePlay(s => s.sessionId);
    const scene = usePlay(s => s.scene);
    const locationKey = usePlay(s => s.gameState?.currentLocationId ?? 'here');
    const dmNotes = usePlay(s => s.gameState?.notes);

    const scopeId = campaignId || sessionId || null;
    const [personal, setPersonal] = useState<PersonalNote[]>(() => loadPersonalNotes(scopeId));
    const [draft, setDraft] = useState('');

    useEffect(() => {
        setPersonal(loadPersonalNotes(scopeId));
    }, [scopeId]);

    const addPersonalNote = (event: FormEvent) => {
        event.preventDefault();
        const text = draft.trim();
        if (!text) return;
        const next: PersonalNote[] = [
            { id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, text, createdAt: Date.now() },
            ...personal,
        ];
        setPersonal(next);
        savePersonalNotes(scopeId, next);
        setDraft('');
    };

    const removePersonalNote = (id: string) => {
        const next = personal.filter(n => n.id !== id);
        setPersonal(next);
        savePersonalNotes(scopeId, next);
    };

    const allDmNotes = dmNotes ?? [];
    const nameMap = new Map<string, string>();
    if (scene?.location) nameMap.set(scene.location.id, scene.location.name);
    for (const loc of scene?.map?.locations ?? []) nameMap.set(loc.id, loc.name);

    const hereNotes = allDmNotes.filter(n => n.scene === locationKey);
    const worldNotes = allDmNotes.filter(n => n.scene === undefined);
    const otherByScene = new Map<string, SceneNote[]>();
    for (const note of allDmNotes) {
        if (note.scene && note.scene !== locationKey) {
            const list = otherByScene.get(note.scene) ?? [];
            list.push(note);
            otherByScene.set(note.scene, list);
        }
    }
    const currentPlaceLabel = scene?.location.name ?? 'Here';

    return (
        <div className="space-y-4">
            {/* DM-recorded world & scene facts */}
            <section className="space-y-2.5">
                <SectionTitle>
                    <span className="inline-flex items-center gap-1.5">
                        <IconNote size={13} /> Tracked by DM{allDmNotes.length > 0 ? ` (${allDmNotes.length})` : ''}
                    </span>
                </SectionTitle>

                {allDmNotes.length === 0 ? (
                    <div className="rounded-2xl bg-surface border border-line px-3.5 py-4 text-xs text-dim leading-relaxed">
                        No world facts recorded yet. Lasting details the DM notes — barred doors, deals struck, clues, and grudges — will track here automatically.
                    </div>
                ) : (
                    <div className="space-y-2.5">
                        {hereNotes.length > 0 && (
                            <article className="rounded-2xl bg-surface border border-gold/25 p-3.5 space-y-2">
                                <div className="flex items-center gap-1.5">
                                    <IconPin size={12} className="text-gold shrink-0" />
                                    <h3 className="text-[11px] uppercase tracking-wider font-semibold text-gold truncate">
                                        Here · {currentPlaceLabel}
                                    </h3>
                                    <Badge tone="amber" className="ml-auto">{hereNotes.length}</Badge>
                                </div>
                                <DmNoteList notes={hereNotes} />
                            </article>
                        )}

                        {worldNotes.length > 0 && (
                            <article className="rounded-2xl bg-surface border border-line p-3.5 space-y-2">
                                <div className="flex items-center gap-1.5">
                                    <IconBook size={12} className="text-sky-300 shrink-0" />
                                    <h3 className="text-[11px] uppercase tracking-wider font-semibold text-ink/90">
                                        World &amp; Ongoing
                                    </h3>
                                    <Badge tone="neutral" className="ml-auto">{worldNotes.length}</Badge>
                                </div>
                                <DmNoteList notes={worldNotes} />
                            </article>
                        )}

                        {[...otherByScene.entries()].map(([sceneId, notes]) => (
                            <article key={sceneId} className="rounded-2xl bg-surface/80 border border-line p-3.5 space-y-2">
                                <div className="flex items-center gap-1.5">
                                    <h3 className="text-[11px] uppercase tracking-wider font-semibold text-dim truncate">
                                        {prettyLocationName(sceneId, nameMap)}
                                    </h3>
                                    <Badge tone="neutral" className="ml-auto">{notes.length}</Badge>
                                </div>
                                <DmNoteList notes={notes} />
                            </article>
                        ))}
                    </div>
                )}
            </section>

            {/* Player personal scratchpad */}
            <section className="space-y-2.5">
                <SectionTitle>
                    <span className="inline-flex items-center gap-1.5">
                        <IconBook size={13} /> Your Scratchpad{personal.length > 0 ? ` (${personal.length})` : ''}
                    </span>
                </SectionTitle>
                <div className="rounded-2xl bg-surface border border-line p-3.5 space-y-3">
                    <form onSubmit={addPersonalNote} className="flex gap-1.5">
                        <input
                            type="text"
                            value={draft}
                            onChange={e => setDraft(e.target.value)}
                            placeholder="Jot down a clue, NPC name, or plan…"
                            aria-label="Add personal note"
                            maxLength={240}
                            className="flex-1 min-w-0 rounded-xl bg-surface2 border border-line px-3 py-1.5 text-xs text-ink placeholder:text-dim/70 focus:outline-none focus:border-gold/50"
                        />
                        <Button type="submit" size="sm" tone="amber" disabled={!draft.trim()} aria-label="Add note">
                            <IconPlus size={14} /> Add
                        </Button>
                    </form>

                    {personal.length > 0 ? (
                        <ul className="space-y-1.5" aria-label="Personal notes">
                            {personal.map(note => (
                                <li key={note.id} className="group flex items-start gap-2 rounded-xl bg-surface2/60 border border-line/70 px-2.5 py-2 text-xs">
                                    <span className="flex-1 min-w-0 text-ink/95 leading-relaxed break-words">{note.text}</span>
                                    <button
                                        type="button"
                                        onClick={() => removePersonalNote(note.id)}
                                        aria-label={`Delete note: ${note.text}`}
                                        title="Delete note"
                                        className="text-dim hover:text-red-300 transition-colors p-0.5 shrink-0"
                                    >
                                        <IconTrash size={13} />
                                    </button>
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <p className="text-[11px] text-dim leading-relaxed">
                            Keep your own reminders here — saved locally in this browser for this adventure.
                        </p>
                    )}
                </div>
            </section>
        </div>
    );
}
