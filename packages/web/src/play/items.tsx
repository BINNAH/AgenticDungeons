/**
 * How each transcript item looks: player lines, DM narration (with its
 * collapsible thinking), tool cards, and notices.
 */
import { memo, useState, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { CombatEvents, hasCombatEvents, type CombatCast } from '../components/combat/CombatEvents';
import { InlineDie } from '../components/combat/DiceAnimation';
import { IconAlert, IconBrain, IconChevronDown, IconChevronRight, IconPin, IconPlay, IconStop } from '../components/icons';
import { Lightbox } from '../components/sheet/Portraits';
import { Avatar, cx, Spinner } from '../components/ui';
import type { StartLocation } from '../lib/types';
import { finishAnimation, hasAnimated, useAnimations } from '../store/animation';
import { useApp } from '../store/app';
import { useNarration, usePlay } from '../store/play';
import { findEntityPortrait } from './cast';
import { splitDialogueBlocks } from './dialogue';
import { LocationPicture } from './LocationPicture';
import { CombatArtwork } from './CombatArtwork';
import { splitThink, type Item } from './transcript';

export function MarkdownText({ text, className }: { text: string; className?: string }) {
    return (
        <div className={cx('prose-dm', className)}>
            <Markdown remarkPlugins={[remarkGfm]} components={{ a: props => <a {...props} target="_blank" rel="noreferrer" className="text-accent underline" /> }}>
                {text}
            </Markdown>
        </div>
    );
}

// ── Player ───────────────────────────────────────────────────────────

export const PlayerLine = memo(function PlayerLine({ item, mine, portraitUrl }: {
    item: Extract<Item, { kind: 'player' }>;
    mine: boolean;
    portraitUrl: string | null;
}) {
    const [open, setOpen] = useState(false);
    const url = item.portraitUrl ?? portraitUrl;
    const avatar = <Avatar name={item.speaker} url={url} size="lg" className="sm:w-14 sm:h-14" />;
    return (
        <>
            <div className={cx('flex gap-3 items-end', mine && 'flex-row-reverse')}>
                {url ? (
                    <button type="button" onClick={() => setOpen(true)} aria-label={`View ${item.speaker}'s portrait`}
                        className="shrink-0 rounded-full cursor-zoom-in transition-opacity hover:opacity-90">
                        {avatar}
                    </button>
                ) : avatar}
                <div className={cx('max-w-[85%] sm:max-w-[75%] min-w-0', mine && 'items-end flex flex-col')}>
                    <div className={cx('text-[11px] font-semibold mb-1 px-1', mine ? 'text-sky-300' : 'text-dim')}>{item.speaker}</div>
                    <div className={cx(
                        'px-3.5 py-2.5 rounded-2xl text-[15px] leading-relaxed whitespace-pre-wrap break-words',
                        mine ? 'bg-sky-500/15 border border-sky-400/20 rounded-br-md' : 'bg-surface2 border border-line rounded-bl-md',
                    )}>
                        {item.text}
                    </div>
                </div>
            </div>
            {open && url && <Lightbox images={[{ key: item.speaker, label: item.speaker, url }]} start={0} onClose={() => setOpen(false)} />}
        </>
    );
});

// ── DM ───────────────────────────────────────────────────────────────

function Thinking({ text, live }: { text: string; live: boolean }) {
    const [open, setOpen] = useState(false);
    return (
        <div className="mb-2">
            <button type="button" onClick={() => setOpen(o => !o)}
                className="inline-flex items-center gap-1.5 text-[11px] text-dim hover:text-ink transition-colors">
                <IconBrain size={13} className={live ? 'animate-pulse text-violet-300' : ''} />
                <span>{live ? 'Thinking…' : 'Thought'}</span>
                {open ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
            </button>
            {open && (
                <div className="mt-1.5 pl-3 border-l-2 border-violet-400/20 text-[13px] text-dim italic whitespace-pre-wrap leading-relaxed max-h-72 overflow-y-auto">
                    {text}
                </div>
            )}
        </div>
    );
}

/** Read this message aloud, or stop. Shown when the campaign's narration is on. */
function VoiceButton({ itemKey, text, streaming }: { itemKey: string; text: string; streaming: boolean }) {
    const serverVoice = useApp(s => !!s.status?.tts.enabled);
    const campaignVoice = usePlay(s => s.ttsEnabled);
    const narrate = usePlay(s => s.narrate);
    const stop = usePlay(s => s.stopNarration);
    const state = useNarration(s => (s.key !== itemKey ? 'idle' : s.playing ? 'playing' : 'loading'));
    if (!serverVoice || !campaignVoice || !text.trim()) return null;
    // The live narration can start before the message has finished streaming: it can be stopped, not replayed yet.
    if (state === 'idle' && streaming) return null;
    const label = state === 'idle' ? 'Read aloud' : 'Stop reading';
    return (
        <button type="button" aria-label={label} title={label}
            onClick={() => (state === 'idle' ? narrate(itemKey, text) : stop())}
            className={cx(
                'ml-auto -my-2 -mr-2 inline-flex items-center justify-center w-8 h-8 rounded-lg transition-colors',
                state === 'idle' ? 'text-dim hover:text-ink hover:bg-surface2' : 'text-gold bg-surface2/60 hover:bg-surface2',
            )}>
            {state === 'idle' ? <IconPlay size={15} /> : state === 'loading' ? <Spinner size={15} /> : <IconStop size={15} />}
        </button>
    );
}

function DialogueCallout({ speaker, text, portraitUrl, streaming }: {
    speaker: string;
    text: string;
    portraitUrl: string | null;
    streaming: boolean;
}) {
    const [open, setOpen] = useState(false);
    return (
        <>
            <div className="flex items-start gap-3 rounded-xl bg-surface2/75 border border-gold/20 px-3 py-2.5">
                {portraitUrl ? (
                    <button
                        type="button"
                        onClick={() => setOpen(true)}
                        aria-label={`View ${speaker}'s portrait`}
                        className="group shrink-0 rounded-xl overflow-hidden border border-gold/30 hover:border-gold/60 shadow-sm transition-colors cursor-zoom-in"
                    >
                        <img
                            src={portraitUrl}
                            alt={speaker}
                            className="w-11 h-11 sm:w-13 sm:h-13 object-cover block group-hover:scale-[1.03] transition-transform duration-200"
                            loading="lazy"
                            draggable={false}
                        />
                    </button>
                ) : (
                    <Avatar name={speaker} size="md" tone="dm" className="mt-0.5" />
                )}
                <div className="min-w-0 flex-1">
                    <div className="font-display text-[13px] font-semibold tracking-wide text-gold leading-tight mb-0.5 truncate">
                        {speaker}
                    </div>
                    <MarkdownText text={text} className={cx('text-[15px] text-ink/95', streaming && 'stream-caret')} />
                </div>
            </div>
            {open && portraitUrl && (
                <Lightbox images={[{ key: speaker, label: speaker, url: portraitUrl }]} start={0} onClose={() => setOpen(false)} />
            )}
        </>
    );
}

export const DmMessage = memo(function DmMessage({ item, portrait }: {
    item: Extract<Item, { kind: 'dm' }>;
    portrait?: (name: string) => string | null;
}) {
    const inline = splitThink(item.text);
    const thinking = [item.thinking, inline.thinking].filter(Boolean).join('\n\n');
    const text = inline.text;
    const stillThinking = item.streaming && !text;
    const blocks = splitDialogueBlocks(text);
    return (
        <div className="rounded-2xl bg-surface border border-line px-4 py-3.5">
            <div className="flex items-center gap-2 mb-1.5">
                <span className="font-display text-[13px] tracking-wide text-gold">Dungeon Master</span>
                <VoiceButton itemKey={item.key} text={text} streaming={item.streaming} />
            </div>
            {thinking && <Thinking text={thinking} live={stillThinking} />}
            {blocks.length > 0 ? (
                <div className="space-y-2.5">
                    {blocks.map((block, idx) => {
                        const isLastStreaming = item.streaming && idx === blocks.length - 1;
                        if (block.kind === 'dialogue') {
                            return (
                                <DialogueCallout
                                    key={idx}
                                    speaker={block.speaker}
                                    text={block.text}
                                    portraitUrl={portrait?.(block.speaker) ?? null}
                                    streaming={isLastStreaming}
                                />
                            );
                        }
                        return (
                            <MarkdownText
                                key={idx}
                                text={block.text}
                                className={cx('text-[15px] text-ink', isLastStreaming && 'stream-caret')}
                            />
                        );
                    })}
                </div>
            ) : (
                item.streaming && !thinking && <span className="stream-caret text-dim text-sm" />
            )}
        </div>
    );
});

// ── Tools ────────────────────────────────────────────────────────────

const TOOL_ICONS: Record<string, string> = {
    read_character: '📖', skill_check: '🎲', move_to: '📍', unit_action: '⚔️', use_feature: '⚡', start_combat: '⚔️',
    equip_item: '🛡️', take_item: '🎒', give_item: '🤝', use_consumable: '🧪', stabilize: '🩹', rest: '🏕️',
    talk_to_npc: '💬', end_conversation: '👋', trade_with_npc: '🪙', spawn_enemies: '👹', load_encounter: '👹',
    drop_item: '⬇️', scene_note: '📝', roll_dice: '🎲',
};

const TOOL_LABELS: Record<string, string> = {
    read_character: 'Character sheet', skill_check: 'Skill check', move_to: 'Travel', unit_action: 'Action', use_feature: 'Class feature',
    start_combat: 'Start combat', equip_item: 'Equip', take_item: 'Take item', give_item: 'Give item',
    use_consumable: 'Use item', stabilize: 'Stabilize', rest: 'Rest', talk_to_npc: 'Conversation',
    end_conversation: 'End conversation', trade_with_npc: 'Trade', spawn_enemies: 'Enemies appear', load_encounter: 'Encounter',
    drop_item: 'Drop item', scene_note: 'Note', roll_dice: 'Roll',
};

const MARKER = '<!--COMBAT_EVENTS-->';

/** The readable part of a tool result (combat results carry a JSON payload with a text summary). */
function readableResult(result: string): string {
    if (!result.startsWith(MARKER)) return result;
    try {
        return (JSON.parse(result.slice(MARKER.length)) as { summary?: string }).summary ?? '';
    } catch {
        return '';
    }
}

function firstLine(text: string): string {
    const line = text.split('\n').map(l => l.replace(/[#*_`>]/g, '').trim()).find(Boolean) ?? '';
    return line.length > 140 ? `${line.slice(0, 137)}…` : line;
}

function argSummary(name: string, args: unknown): string {
    const a = (args ?? {}) as Record<string, unknown>;
    const who = typeof a.character_name === 'string' ? a.character_name : '';
    switch (name) {
        case 'read_character': return who ? `Checks ${who}'s sheet` : 'Checks a sheet';
        case 'move_to': return `Heading to ${a.location ?? '…'}`;
        case 'skill_check': return `${who} · ${a.skill ?? ''} check`;
        case 'unit_action': return [who, a.action_type, a.target ? `→ ${a.target}` : '', a.detail ? `(${a.detail})` : ''].filter(Boolean).join(' ');
        case 'use_feature': return [who, typeof a.feature === 'string' ? a.feature.replace(/_/g, ' ') : '', a.target ? `→ ${a.target}` : ''].filter(Boolean).join(' ');
        case 'trade_with_npc': return [who, a.action, a.item, a.npc ? `(${a.npc})` : ''].filter(Boolean).join(' ');
        default: return [who, a.item_name ?? a.item ?? a.npc_name ?? a.type ?? ''].filter(Boolean).join(' · ');
    }
}

function ToolShell({ icon, title, tone = 'neutral', children, details }: {
    icon: ReactNode;
    title: ReactNode;
    tone?: 'neutral' | 'error' | 'refusal';
    children?: ReactNode;
    details?: ReactNode;
}) {
    const [open, setOpen] = useState(false);
    const t = {
        neutral: 'bg-surface/60 border-line',
        error: 'bg-red-500/[0.06] border-red-500/25',
        refusal: 'bg-amber-500/[0.06] border-amber-500/25',
    }[tone];
    return (
        <div className={cx('rounded-xl border text-[13px]', t)}>
            <button type="button" onClick={() => details && setOpen(o => !o)}
                className={cx('w-full flex items-center gap-2 px-3 py-2 text-left', details ? 'cursor-pointer' : 'cursor-default')}>
                <span className="shrink-0 w-5 text-center">{icon}</span>
                <span className="flex-1 min-w-0 text-dim truncate">{title}</span>
                {details && (open ? <IconChevronDown size={13} className="text-dim shrink-0" /> : <IconChevronRight size={13} className="text-dim shrink-0" />)}
            </button>
            {children && <div className="px-3 pb-2.5 -mt-0.5">{children}</div>}
            {open && details && <div className="px-3 pb-3 border-t border-line/60 pt-2.5">{details}</div>}
        </div>
    );
}

const CHECK = /^\*\*(.+?)\*\* — (.+?) check \(DC (\d+)\)\s*\nd20(?: advantage \(([^)]+)\): \[[^\]]+\] →|:) (\d+) ([+-]\d+) = \*\*(-?\d+)\*\* vs DC \d+\s*\n\*\*(PASS|FAIL)\*\*/;

function SkillCheck({ item }: { item: Extract<Item, { kind: 'tool' }> }) {
    const m = item.result ? CHECK.exec(item.result) : null;
    if (!m) return <GenericTool item={item} />;
    const [, who, skill, dc, advSource, natural, mod, total, outcome] = m;
    const pass = outcome === 'PASS';
    return (
        <ToolShell icon="🎲" title={<span><span className="text-ink font-medium">{who}</span> · <span className="capitalize">{skill}</span> check</span>}>
            <div className="flex items-center gap-2 flex-wrap">
                <InlineDie value={Number(natural)} delay={item.live ? 900 : 0} />
                <span className="font-mono text-xs text-dim">{mod} = <span className="text-ink font-bold">{total}</span> vs DC {dc}</span>
                {advSource && <span className="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase bg-amber-500/20 text-amber-300">Adv · {advSource}</span>}
                <span className={cx('px-1.5 py-0.5 rounded text-[10px] font-bold uppercase', pass ? 'bg-emerald-500/20 text-emerald-300' : 'bg-red-500/20 text-red-300')}>
                    {pass ? 'Success' : 'Fail'}
                </span>
                {natural === '20' && <span className="text-[11px] font-bold text-yellow-300">Natural 20!</span>}
                {natural === '1' && <span className="text-[11px] font-bold text-red-400">Natural 1</span>}
            </div>
        </ToolShell>
    );
}

/** The starting location card shown at the top of the chat when a session opens. */
export function StartLocationCard({ location, picture }: { location: StartLocation; picture: string }) {
    return (
        <ToolShell
            icon={<IconPin size={14} className="text-gold inline" />}
            title={<span>In <span className="text-gold font-display text-[14px]">{location.name}</span></span>}
            details={location.description ? <MarkdownText text={location.description} className="text-[13px] text-dim" /> : undefined}
        >
            <LocationPicture name={location.name} url={picture} className="max-w-xl anim-fade-in" />
        </ToolShell>
    );
}

/** Extract unique monsters with portraits from tool output lines like "- Goblin 1: HP 7, AC 15, CR 0.25". */
function EnemyPortraitStrip({ text }: { text: string }) {
    const portraits = usePlay(s => s.portraits);
    const [open, setOpen] = useState<number | null>(null);
    const seen = new Set<string>();
    const found: { key: string; label: string; url: string }[] = [];
    for (const match of text.matchAll(/^- ([^:\n]+?):\s*HP\s+\d+/gm)) {
        const name = match[1].trim();
        const url = findEntityPortrait(name, portraits);
        if (!url || seen.has(url)) continue;
        seen.add(url);
        const label = name.replace(/\s+\d+$/, '');
        found.push({ key: label, label, url });
    }
    if (!found.length) return null;
    return (
        <>
            <div className="mt-2.5 flex flex-wrap gap-3">
                {found.map((m, idx) => (
                    <button key={m.key} type="button" onClick={() => setOpen(idx)} aria-label={`View ${m.label}'s portrait`}
                        className="group flex flex-col overflow-hidden rounded-2xl bg-red-500/10 hover:bg-red-500/15 border border-red-500/25 hover:border-red-400/50 shadow-sm transition-colors cursor-zoom-in text-left w-32 sm:w-40">
                        <img src={m.url} alt={m.label} className="w-32 h-32 sm:w-40 sm:h-40 object-cover block group-hover:scale-[1.02] transition-transform duration-200" draggable={false} />
                        <span className="px-2.5 py-1.5 text-xs font-medium text-red-200 truncate">{m.label}</span>
                    </button>
                ))}
            </div>
            {open !== null && <Lightbox images={found} start={open} onClose={() => setOpen(null)} />}
        </>
    );
}

function Travel({ item }: { item: Extract<Item, { kind: 'tool' }> }) {
    const result = item.result ?? '';
    const heading = /^##\s+(.+)$/m.exec(result)?.[1]?.trim();
    const picture = usePlay(s => (heading ? s.pictures[heading] : undefined));
    if (!heading || item.isError) return <GenericTool item={item} />;
    return (
        <ToolShell
            icon={<IconPin size={14} className="text-gold inline" />}
            title={<span>Arrived at <span className="text-gold font-display text-[14px]">{heading}</span></span>}
            details={<MarkdownText text={result.replace(/^##\s+.+\n?/m, '')} className="text-[13px] text-dim" />}
        >
            {picture && <LocationPicture name={heading} url={picture} className="max-w-xl anim-fade-in" />}
            <EnemyPortraitStrip text={result} />
        </ToolShell>
    );
}

const NPC_HEADER = /^\*\*(.+?)\*\*\s*[\u2014-]\s*(.+)$/m;

function Conversation({ item }: { item: Extract<Item, { kind: 'tool' }> }) {
    const result = item.result ?? '';
    const portraits = usePlay(s => s.portraits);
    const [open, setOpen] = useState(false);
    const m = NPC_HEADER.exec(result);
    if (!m || item.isError) return <GenericTool item={item} />;
    const [, npcName, rawRole] = m;
    const role = rawRole.trim().replace(/_/g, ' ');
    const portrait = findEntityPortrait(npcName, portraits);
    const intro = firstLine(result);
    return (
        <>
            <ToolShell
                icon="💬"
                title={<span>Talking with <span className="text-gold font-display text-[14px]">{npcName}</span> <span className="text-dim">· {role}</span></span>}
                details={<MarkdownText text={result} className="text-[13px] text-ink/90" />}
            >
                {portrait && (
                    <div className="flex items-center gap-4 pt-1 pb-0.5">
                        <button type="button" onClick={() => setOpen(true)} aria-label={`View ${npcName}'s portrait`}
                            className="group shrink-0 rounded-2xl overflow-hidden border border-gold/30 hover:border-gold/60 shadow-md transition-colors cursor-zoom-in">
                            <img src={portrait} alt={npcName} className="w-36 h-36 sm:w-52 sm:h-52 object-cover block group-hover:scale-[1.02] transition-transform duration-200" draggable={false} />
                        </button>
                        <div className="min-w-0">
                            <div className="font-display text-base sm:text-lg text-ink truncate">{npcName}</div>
                            <div className="text-xs text-dim capitalize">{role}</div>
                            {intro && <div className="text-xs sm:text-sm text-dim/85 mt-1.5 line-clamp-3">{intro}</div>}
                        </div>
                    </div>
                )}
            </ToolShell>
            {open && portrait && <Lightbox images={[{ key: npcName, label: `${npcName} · ${role}`, url: portrait }]} start={0} onClose={() => setOpen(false)} />}
        </>
    );
}

function GenericTool({ item }: { item: Extract<Item, { kind: 'tool' }> }) {
    const label = TOOL_LABELS[item.name] ?? item.name.replace(/_/g, ' ');
    const result = item.result === null ? null : readableResult(item.result);
    const refusal = !!result && /^(can't|cannot|not your turn|you can't|no )/i.test(result.trim());
    const summary = result === null ? argSummary(item.name, item.args) : firstLine(result) || label;
    const showEnemies = !item.isError && result !== null && (item.name === 'spawn_enemies' || item.name === 'load_encounter');
    return (
        <ToolShell
            icon={item.result === null ? <Spinner size={13} className="text-dim inline" /> : item.isError ? <IconAlert size={14} className="text-red-400 inline" /> : TOOL_ICONS[item.name] ?? '⚙️'}
            tone={item.isError ? 'error' : refusal ? 'refusal' : 'neutral'}
            title={<span><span className="text-ink/80 font-medium">{label}</span>{summary && summary !== label ? <span> · {summary}</span> : null}</span>}
            details={result !== null ? (
                <div className="space-y-2">
                    {result && <MarkdownText text={result} className="text-[13px] text-ink/90" />}
                    {item.args !== undefined && (
                        <pre className="text-[11px] text-dim bg-bg rounded-lg p-2 overflow-x-auto whitespace-pre-wrap break-words">{JSON.stringify(item.args, null, 2)}</pre>
                    )}
                </div>
            ) : undefined}
        >
            {showEnemies && <EnemyPortraitStrip text={result} />}
        </ToolShell>
    );
}

export const ToolCard = memo(function ToolCard({ item, cast }: { item: Extract<Item, { kind: 'tool' }>; cast: CombatCast }) {
    // The log is the outcome in words: keep it hidden until the dice have rolled.
    const animating = useAnimations(s => s.queue.includes(item.key));
    const revealHp = usePlay(s => s.revealHp);
    if (item.result !== null && hasCombatEvents(item.events)) {
        const animate = item.live && !hasAnimated(item.key);
        const summary = readableResult(item.result);
        return (
            <div className="rounded-2xl border border-red-500/15 bg-gradient-to-b from-red-500/[0.05] to-transparent px-3 py-3">
                <CombatArtwork toolCallId={item.key} animating={animating} opening />
                <CombatEvents events={item.events} cast={cast} animate={animate} onFinished={() => finishAnimation(item.key)}
                    onHp={animating ? revealHp : undefined} />
                <CombatArtwork toolCallId={item.key} animating={animating} opening={false} />
                {summary && !animating && (
                    <details className="mt-2 text-[11px] text-dim">
                        <summary className="select-none hover:text-ink">Log</summary>
                        <MarkdownText text={summary} className="mt-1.5 text-[12px]" />
                    </details>
                )}
            </div>
        );
    }
    if (item.name === 'skill_check' && item.result !== null) return <SkillCheck item={item} />;
    if (item.name === 'move_to' && item.result !== null) return <Travel item={item} />;
    if (item.name === 'talk_to_npc' && item.result !== null) return <Conversation item={item} />;
    return <GenericTool item={item} />;
});

export function Notice({ item }: { item: Extract<Item, { kind: 'notice' }> }) {
    return (
        <div className={cx('flex items-start gap-2 rounded-xl border px-3 py-2.5 text-[13px]',
            item.tone === 'error' ? 'bg-red-500/[0.07] border-red-500/25 text-red-200' : 'bg-surface2 border-line text-dim')}>
            <IconAlert size={15} className="shrink-0 mt-0.5" />
            <span className="whitespace-pre-wrap">{item.text}</span>
        </div>
    );
}
