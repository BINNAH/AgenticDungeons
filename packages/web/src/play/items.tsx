/**
 * How each transcript item looks: player lines, DM narration (with its
 * collapsible thinking), tool cards, and notices.
 */
import { memo, useState, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { ActiveSpeech } from '../audio/narration';
import { combatOutcomes } from '@agentic-dungeons/engine/combat-outcomes';
import { DiceRollCard, PendingRollCard } from '../dice/DiceRollCard';
import { freeRoll, saveRoll, skillRoll } from '../dice/rolls';
import { IconAlert, IconBrain, IconChevronDown, IconChevronRight, IconPin } from '../components/icons';
import { Lightbox } from '../components/sheet/Portraits';
import { usePortraitExpression } from '../components/usePortraitExpression';
import { Avatar, cx, Spinner } from '../components/ui';
import { socket } from '../lib/socket';
import type { StartLocation } from '../lib/types';
import { useAnimations } from '../store/animation';
import { useApp } from '../store/app';
import { usePlay } from '../store/play';
import { useSettings, type DmThinkingMode } from '../store/settings';
import { useCast } from './cast';
import { dialogueVoiceText, splitDialogueBlocks, type DialogueBeat } from './dialogue';
import { EnemiesAppearCard, parseEnemiesAppear, parseEnemyLines } from './EnemiesAppearCard';
import { portraitForCue, speakerPortrait } from './portrait-expressions';
import { LocationPicture } from './LocationPicture';
import { PendingPublicVoteCard, ResolvedPublicVoteCard } from './PublicVoteCard';
import { SceneArtwork } from './SceneArtwork';
import { parseSceneNote, SceneNoteCard } from './SceneNoteCard';
import { autoScenePictureForMessage, showScenePicture } from './scene-pictures';
import { StoryTiles } from './StoryTiles';
import { CombatChronicleCard, type CombatBattleAction } from './CombatOutcomeTiles';
import { isStoryTile } from './story-tiles';
import { splitThink, type Item } from './transcript';
import { MessageActions, type TurnActions } from './MessageActions';
import { SpokenPlainText, useSpeaking } from './Speaking';
import { rehypeSpokenHighlight, rehypeSpokenReveal, spokenPassage, type SpokenHighlight } from './spoken-text';

export function MarkdownText({ text, className, highlight, through }: { text: string; className?: string; highlight?: SpokenHighlight; through?: SpokenHighlight }) {
    return (
        <div className={cx('prose-dm', className)}>
            <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={highlight ? [[rehypeSpokenReveal, through], [rehypeSpokenHighlight, highlight]] : [[rehypeSpokenReveal, through]]} components={{ a: props => <a {...props} target="_blank" rel="noreferrer" className="text-accent underline" /> }}>
                {text}
            </Markdown>
        </div>
    );
}

/** Human conversation has no narration or game-turn controls. */
export const TableChatLine = memo(function TableChatLine({ item }: { item: Extract<Item, { kind: 'table_chat' }> }) {
    return (
        <aside className="table-chat flex items-start gap-2 rounded-xl border border-line/60 bg-surface/40 px-3 py-2 text-dim">
            <Avatar name={item.speaker} url={item.portraitUrl} size="sm" />
            <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2 text-[11px]">
                    <span className="font-medium text-ink/80">{item.speaker}</span>
                    <span>Table chat · DM didn’t hear this</span>
                </div>
                <p className="mt-0.5 whitespace-pre-wrap break-words text-[13px] leading-relaxed">{item.text}</p>
            </div>
        </aside>
    );
});

// ── Chat portraits & Player ──────────────────────────────────────────

type SpeakerTone = 'pc' | 'other' | 'ally' | 'npc';

function ChatPortrait({ name, url, tone, painting, onOpen }: {
    name: string;
    url: string | null;
    tone: SpeakerTone;
    painting?: boolean;
    onOpen: () => void;
}) {
    const expression = usePortraitExpression(url);
    if (!url) {
        if (painting) {
            return (
                <div
                    role="status"
                    aria-label={`Painting portrait for ${name}`}
                    title={`Painting portrait for ${name}…`}
                    className="relative shrink-0"
                >
                    <Avatar
                        name={name}
                        size="lg"
                        tone={tone === 'npc' ? 'dm' : 'pc'}
                        className="chat-portrait sm:w-14 sm:h-14 animate-pulse ring-2 ring-gold/45"
                    />
                </div>
            );
        }
        return <Avatar name={name} size="lg" tone={tone === 'npc' ? 'dm' : 'pc'} className="chat-portrait sm:w-14 sm:h-14" />;
    }
    const frameTone = tone === 'npc'
        ? 'border-gold/35 hover:border-gold/65'
        : tone === 'ally'
            ? 'border-[#8fc4a3]/35 hover:border-[#8fc4a3]/65'
            : tone === 'pc'
                ? 'border-sky-400/30 hover:border-sky-300/65'
                : 'border-line hover:border-ink/40';
    return (
        <button
            type="button"
            onClick={onOpen}
            aria-label={`View ${name}'s portrait${expression ? ` — ${expression}` : ''}`}
            className={cx(
                'chat-portrait-frame group/portrait relative shrink-0 rounded-2xl overflow-hidden border shadow-md shadow-black/40 transition-colors cursor-zoom-in',
                frameTone,
            )}
        >
            <img
                src={url}
                alt={expression ? `${name} — ${expression}` : name}
                className="chat-portrait object-cover bg-surface2 block group-hover/portrait:scale-[1.03] transition-transform duration-200 size-[clamp(4.5rem,14cqw,6rem)]"
                loading="lazy"
                draggable={false}
            />
            {expression && <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 truncate bg-black/75 px-1 py-0.5 text-center text-[10px] leading-tight font-medium text-white/90 opacity-0 transition-opacity duration-150 group-hover/portrait:opacity-100 group-focus-visible/portrait:opacity-100 motion-reduce:transition-none">{expression}</span>}
        </button>
    );
}

export const PlayerLine = memo(function PlayerLine({ item, mine, portraitUrl, onRewind, turnActions }: {
    item: Extract<Item, { kind: 'player' }>;
    mine: boolean;
    portraitUrl: string | null;
    onRewind?: () => void;
    turnActions?: TurnActions;
}) {
    const [open, setOpen] = useState(false);
    const serverVoice = useApp(s => !!s.status?.tts.enabled);
    const campaignVoice = usePlay(s => s.ttsEnabled);
    const narratePlayer = usePlay(s => s.narratePlayer);
    const url = item.portraitUrl ?? portraitUrl;
    const { speech } = useSpeaking(item.key);
    const passage = spokenPassage([{ kind: 'dialogue', speaker: speech?.speaker ?? item.speaker, beats: [{ text: item.text }] }], speech);
    const hasVoicePlay = serverVoice && campaignVoice && !!item.speech;
    return (
        <>
            <div className={cx('group/player chat-player flex w-full items-start gap-3.5 sm:gap-4 py-1', speech && 'speech-active')}>
                <ChatPortrait name={item.speaker} url={url} tone={mine ? 'pc' : 'other'} onOpen={() => setOpen(true)} />
                <div className="min-w-0 flex-1 pt-0.5">
                    <div className="flex flex-wrap items-center gap-1.5 mb-1">
                        <MessageActions speaker={item.speaker}
                            nameClassName={cx('chat-message-heading font-display text-[14.5px] font-semibold tracking-wide leading-tight truncate', mine ? 'text-sky-300' : 'text-ink/80')}
                            onRead={hasVoicePlay ? () => narratePlayer(item.key, item.speech!) : undefined}
                            onRewind={onRewind} turnActions={turnActions} />
                    </div>
                    <div className="chat-player-text text-[15px] leading-[1.6] text-ink/90 whitespace-pre-wrap break-words">
                        <SpokenPlainText text={item.text} highlight={passage?.highlight} />
                    </div>
                </div>
            </div>
            {open && url && <Lightbox images={[{ key: item.speaker, label: item.speaker, url }]} start={0} onClose={() => setOpen(false)} />}
        </>
    );
});

// ── DM ───────────────────────────────────────────────────────────────

function ThinkingToggle({ live, open, onToggle, className }: { live: boolean; open: boolean; onToggle: () => void; className?: string }) {
    return (
        <button type="button" onClick={onToggle} aria-expanded={open}
            className={cx('inline-flex items-center gap-1.5 px-1.5 py-0.5 -my-0.5 rounded-md text-[11px] text-dim hover:text-ink hover:bg-surface2/70 transition-colors', className)}>
            <IconBrain size={13} className={live ? 'animate-pulse text-violet-300' : ''} />
            <span>{live ? 'Thinking…' : 'Thought'}</span>
            {open ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
        </button>
    );
}

function DialogueCard({ speaker, beats, portraitUrl, side = 'npc', streaming, voiceKey, voiceText, activeBeat, highlight, through }: {
    speaker: string;
    beats: DialogueBeat[];
    portraitUrl: string | null;
    side?: 'pc' | 'ally' | 'npc';
    streaming: boolean;
    voiceKey: string;
    voiceText: string;
    activeBeat?: number;
    highlight?: SpokenHighlight;
    through?: SpokenHighlight;
}) {
    const [open, setOpen] = useState(false);
    const profiles = usePlay(s => s.campaignPortraits);
    const profile = speakerPortrait(speaker, profiles);
    const beat = beats[activeBeat ?? beats.length - 1];
    const url = profile?.enabled ? portraitForCue(profile.portraits, beat?.direction, portraitUrl, beat?.expression) : portraitUrl;
    const painting = !url && !!profile?.generating;
    const serverVoice = useApp(s => !!s.status?.tts.enabled);
    const campaignVoice = usePlay(s => s.ttsEnabled);
    const narrate = usePlay(s => s.narrate);
    const hasVoicePlay = serverVoice && campaignVoice && !!voiceText.trim() && !streaming;
    const nameTone = side === 'ally' ? 'text-[#8fc4a3]' : side === 'pc' ? 'text-sky-300' : 'text-gold';
    return (
        <>
            <div className={cx('group/dialogue chat-dialogue flex w-full items-start gap-3.5 sm:gap-4 py-1', highlight && 'speech-active', side === 'ally' && 'is-ally')}>
                <ChatPortrait name={speaker} url={url} tone={side} painting={painting} onOpen={() => setOpen(true)} />
                <div className="min-w-0 flex-1 pt-0.5">
                    <div className="flex items-center gap-1.5 mb-1 flex-wrap">
                        <MessageActions speaker={speaker}
                            nameClassName={cx('chat-message-heading font-display text-[14.5px] font-semibold tracking-wide leading-tight truncate', nameTone)}
                            onRead={hasVoicePlay ? () => narrate(voiceKey, voiceText) : undefined} />
                    </div>
                    <div className="chat-dialogue-body space-y-2.5">
                        {beats.map((beat, idx) => (
                            <div key={idx}>
                                {beat.direction && (
                                    <div className="text-[12.5px] italic text-dim leading-snug mb-0.5">
                                        ({beat.direction})
                                    </div>
                                )}
                                <MarkdownText
                                    text={beat.text}
                                    through={idx === beats.length - 1 ? through : undefined}
                                    highlight={activeBeat === idx ? highlight : undefined}
                                    className={cx('text-[15px] leading-[1.6] text-ink/95', streaming && idx === beats.length - 1 && 'stream-caret')}
                                />
                            </div>
                        ))}
                    </div>
                </div>
            </div>
            {open && url && (
                <Lightbox images={[{ key: speaker, label: speaker, url }]} start={0} onClose={() => setOpen(false)} />
            )}
        </>
    );
}

export const DmMessage = memo(function DmMessage({ item, portrait, side, turnActions, reveal }: {
    item: Extract<Item, { kind: 'dm' }>;
    portrait?: (name: string) => string | null;
    side?: (name: string) => 'pc' | 'ally' | 'npc';
    turnActions?: TurnActions;
    reveal?: ActiveSpeech | null;
}) {
    const dmThinking = useSettings(s => s.dmThinking);
    const serverVoice = useApp(s => !!s.status?.tts.enabled);
    const campaignVoice = usePlay(s => s.ttsEnabled);
    const narrate = usePlay(s => s.narrate);
    const autoPicture = usePlay(s => autoScenePictureForMessage(s.scenePictures, item.messageIndex));
    const [thinkingToggle, setThinkingToggle] = useState<{ mode: DmThinkingMode; open: boolean } | null>(null);

    const inline = splitThink(item.text);
    const thinking = [item.thinking, inline.thinking].filter(Boolean).join('\n\n');
    const text = inline.text;
    const stillThinking = item.streaming && !text;
    const blocks = splitDialogueBlocks(text);
    const { speech, block: replayBlock } = useSpeaking(item.key);
    const passage = spokenPassage(blocks, speech, replayBlock);
    const through = spokenPassage(blocks, reveal ?? null);
    const visibleBlocks = reveal === undefined ? blocks : through ? blocks.slice(0, through.block + 1) : [];

    const singleDialogue = blocks.length === 1 && blocks[0].kind === 'dialogue';

    const showThinking = dmThinking !== 'hidden' && !!thinking;
    const thinkingOpen = showThinking && (thinkingToggle?.mode === dmThinking ? thinkingToggle.open : dmThinking === 'expanded');
    const toggleThinking = () => setThinkingToggle({ mode: dmThinking, open: !thinkingOpen });

    const hasTurnVoicePlay = serverVoice && campaignVoice && !!text.trim() && !item.streaming && reveal === undefined;
    const showTurnActions = !!turnActions && !item.streaming && reveal === undefined;
    const hasActions = hasTurnVoicePlay || showTurnActions;

    if (!blocks.length && !showThinking && !item.streaming) return null;

    const thinkingBody = thinkingOpen && (
        <div className="dm-thinking-body mb-2.5 mx-1 pl-3 border-l-2 border-violet-400/25 text-[13px] text-dim italic whitespace-pre-wrap leading-relaxed max-h-72 overflow-y-auto">
            {thinking}
        </div>
    );

    return (
        <div className={cx('group/dm relative', showThinking && 'pt-1')}>
            {hasActions && <div className="absolute right-0 top-0">
                <MessageActions onRead={hasTurnVoicePlay ? () => narrate(item.key, text) : undefined}
                    turnActions={showTurnActions ? turnActions : undefined} />
            </div>}
            {showThinking && (
                <>
                    <div className={cx('px-0.5', hasActions && 'pr-12 min-h-11 flex items-center', thinkingOpen ? 'mb-1.5' : blocks.length > 0 ? 'mb-2' : '')}>
                        <ThinkingToggle live={stillThinking} open={thinkingOpen} onToggle={toggleThinking} className="-ml-1.5" />
                    </div>
                    {thinkingBody}
                </>
            )}
            {visibleBlocks.length > 0 ? (
                <div className={cx('dm-blocks space-y-4', hasActions && !showThinking && '[&>:first-child]:pr-12 [&>:first-child]:min-h-11')}>
                    {visibleBlocks.map((block, idx) => {
                        const isLastStreaming = (item.streaming || reveal !== undefined) && idx === visibleBlocks.length - 1;
                        const limit = through?.block === idx ? through : undefined;
                        if (block.kind === 'dialogue') {
                            return (
                                <DialogueCard
                                    key={idx}
                                    speaker={block.speaker}
                                    beats={limit ? block.beats.slice(0, (limit.beat ?? 0) + 1) : block.beats}
                                    through={limit?.highlight}
                                    portraitUrl={portrait?.(block.speaker) ?? null}
                                    side={side?.(block.speaker)}
                                    streaming={isLastStreaming}
                                    voiceKey={singleDialogue ? item.key : `${item.key}:b${idx}`}
                                    voiceText={singleDialogue ? text : dialogueVoiceText(block.speaker, block.beats)}
                                    activeBeat={passage?.block === idx ? passage.beat : undefined}
                                    highlight={passage?.block === idx ? passage.highlight : undefined}
                                />
                            );
                        }
                        return (
                            <div key={idx} className="chat-narration py-1 px-0.5">
                                <MarkdownText
                                    text={block.text}
                                    through={limit?.highlight}
                                    highlight={passage?.block === idx ? passage.highlight : undefined}
                                    className={cx('text-[15px] leading-[1.68] text-ink/90', isLastStreaming && 'stream-caret', passage?.block === idx && 'speech-narration-active')}
                                />
                            </div>
                        );
                    })}
                </div>
            ) : (
                item.streaming && !showThinking && <span className="px-1 stream-caret text-dim text-sm" />
            )}
            {!item.streaming && reveal === undefined && autoPicture && showScenePicture(autoPicture) && (
                <div className="mt-2">
                    <SceneArtwork toolCallId={autoPicture.toolCallId} running={false} />
                </div>
            )}
        </div>
    );
});

// ── Tools ────────────────────────────────────────────────────────────

const TOOL_ICONS: Record<string, string> = {
    read_character: '📖', skill_check: '🎲', move_to: '📍', unit_action: '⚔️', use_feature: '⚡', start_combat: '⚔️',
    equip_item: '🛡️', take_item: '🎒', give_item: '🤝', use_consumable: '🧪', stabilize: '🩹', rest: '🏕️',
    award_xp: '✨', level_up: '⬆️',
    trade_with_npc: '🪙', set_npc_disposition: '🎭', spawn_enemies: '👹', load_encounter: '👹',
    drop_item: '⬇️', scene_note: '📝', update_quest: '📜', roll_dice: '🎲', generate_image: '🎨', call_vote: '🗳️',
};

const TOOL_LABELS: Record<string, string> = {
    read_character: 'Character sheet', skill_check: 'Skill check', move_to: 'Travel', unit_action: 'Action', use_feature: 'Class feature',
    start_combat: 'Start combat', equip_item: 'Equip', take_item: 'Take item', give_item: 'Give item',
    use_consumable: 'Use item', stabilize: 'Stabilize', rest: 'Rest',
    award_xp: 'Award XP', level_up: 'Level up',
    trade_with_npc: 'Trade', set_npc_disposition: 'NPC attitude', spawn_enemies: 'Enemies appear', load_encounter: 'Encounter',
    drop_item: 'Drop item', scene_note: 'Note', update_quest: 'Quest', roll_dice: 'Roll', generate_image: 'Image', call_vote: 'Public vote',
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
        case 'award_xp': return [typeof a.amount === 'number' ? `+${a.amount} XP` : '', who || 'party', typeof a.reason === 'string' ? a.reason : ''].filter(Boolean).join(' · ');
        case 'level_up': return who ? `Leveling up ${who}` : 'Leveling up';
        case 'trade_with_npc': return [who, a.action, a.item, a.npc ? `(${a.npc})` : ''].filter(Boolean).join(' ');
        case 'set_npc_disposition': return [typeof a.npc === 'string' ? a.npc : '', typeof a.disposition === 'string' ? `→ ${a.disposition}` : '', typeof a.reason === 'string' ? `· ${a.reason}` : ''].filter(Boolean).join(' ');
        case 'update_quest': return [typeof a.action === 'string' ? a.action : '', typeof a.quest === 'string' ? a.quest : ''].filter(Boolean).join(' · ');
        case 'generate_image': return typeof a.caption === 'string' ? a.caption : 'Painting image…';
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

function SkillCheck({ item }: { item: Extract<Item, { kind: 'tool' }> }) {
    const holding = useAnimations(s => s.queue.includes(item.key));
    const roll = skillRoll(item.result, item.diceAppearance, item.diceThrow);
    if (!roll) return <GenericTool item={item} />;
    return <DiceRollCard roll={roll} holding={holding} toolCallId={item.key} />;
}

function FreeRoll({ item }: { item: Extract<Item, { kind: 'tool' }> }) {
    const holding = useAnimations(s => s.queue.includes(item.key));
    const roll = freeRoll(item.result, item.args, item.diceAppearance, item.diceThrow);
    if (!roll) return <GenericTool item={item} />;
    return <DiceRollCard roll={roll} holding={holding} toolCallId={item.key} />;
}

function SavingThrowCard({ item, holding }: { item: Extract<Item, { kind: 'tool' }>; holding: boolean }) {
    const roll = saveRoll(item.events, item.args, item.diceThrow);
    if (!roll) return null;
    const consequences = combatOutcomes(item.events.filter(e => e.type !== 'save'));
    const conditionLines = item.events
        .filter((e): e is Extract<typeof e, { type: 'text' }> => e.type === 'text' && / is now \*\*/.test(e.content))
        .map(e => e.content.replace(/\*\*/g, ''));
    return (
        <div className="space-y-1.5">
            <DiceRollCard roll={roll} holding={holding} toolCallId={item.key} />
            {!holding && (consequences.length > 0 || conditionLines.length > 0) && (
                <div className="border-l-2 border-gold/30 pl-3 py-0.5 space-y-1">
                    {consequences.map(line => (
                        <p key={line.key} className={cx('chat-combat-outcome text-[14px] leading-relaxed',
                            line.tone === 'danger' ? 'text-red-200' : line.tone === 'heal' ? 'text-emerald-200' : 'text-ink')}>
                            {line.actor && <><strong className="font-semibold">{line.actor}</strong>{' '}</>}{line.text}
                        </p>
                    ))}
                    {conditionLines.map((text, idx) => (
                        <p key={`cond-${idx}`} className="text-[13px] text-amber-200/90 leading-relaxed">{text}</p>
                    ))}
                </div>
            )}
        </div>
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

/** Extract every enemy with a portrait from travel output lines like "- Goblin 1: HP 7, AC 15, CR 0.25". */
function EnemyPortraitStrip({ text, overlay = false }: { text: string; overlay?: boolean }) {
    const cast = useCast();
    const [open, setOpen] = useState<number | null>(null);
    const found: { key: string; label: string; url: string }[] = [];
    for (const [idx, enemy] of parseEnemyLines(text).entries()) {
        const url = cast.portrait(enemy.name);
        if (!url) continue;
        found.push({ key: `${idx}-${enemy.name}`, label: enemy.name, url });
    }
    if (!found.length) return null;
    return (
        <>
            <div className={cx('flex flex-wrap justify-center', overlay
                ? 'col-start-1 row-start-1 z-10 self-end gap-2 rounded-b-xl bg-linear-to-t from-black/70 to-transparent p-2 pt-5 sm:gap-3 sm:p-3 sm:pt-6'
                : 'mt-2.5 gap-3')}>
                {found.map((m, idx) => (
                    <button key={m.key} type="button" onClick={() => setOpen(idx)} aria-label={`View ${m.label}'s portrait`} title={m.label}
                        className={cx('group relative flex shrink-0 flex-col overflow-hidden border hover:border-red-400/70 transition-colors cursor-zoom-in text-left', overlay
                            ? 'w-[clamp(5rem,20cqw,7rem)] rounded-xl bg-surface border-red-400/50 shadow-lg shadow-black/50'
                            : 'w-32 sm:w-40 rounded-2xl bg-red-500/10 hover:bg-red-500/15 border-red-500/25 shadow-sm')}>
                        <img src={m.url} alt={m.label} className="w-full aspect-square object-cover block group-hover:scale-[1.02] transition-transform duration-200" draggable={false} />
                        <span className={cx('text-xs font-medium text-red-200', overlay
                            ? 'absolute inset-x-0 bottom-0 bg-linear-to-t from-black/95 via-black/70 to-transparent px-2 pb-1.5 pt-5 leading-tight'
                            : 'px-2.5 py-1.5 truncate')}>
                            <span className={overlay ? 'line-clamp-2 break-words' : undefined}>{m.label}</span>
                        </span>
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
            <div className="@container grid max-w-xl">
                {picture && <LocationPicture name={heading} url={picture} className="col-start-1 row-start-1 h-full min-h-0 anim-fade-in" />}
                <EnemyPortraitStrip text={result} overlay={!!picture} />
            </div>
        </ToolShell>
    );
}

function GenericTool({ item }: { item: Extract<Item, { kind: 'tool' }> }) {
    const label = TOOL_LABELS[item.name] ?? item.name.replace(/_/g, ' ');
    const result = item.result === null ? null : readableResult(item.result);
    const refusal = !!result && /^(can't|cannot|not your turn|you can't|no |not added:)/i.test(result.trim());
    const summary = result === null ? argSummary(item.name, item.args) : firstLine(result) || label;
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
        />
    );
}

export type { CombatBattleAction };

export const ToolCard = memo(function ToolCard({ item, battleAction, battleControlsId }: {
    item: Extract<Item, { kind: 'tool' }>;
    battleAction?: CombatBattleAction;
    battleControlsId?: string;
}) {
    // Outcomes wait for their battlefield animation, just like the following DM text.
    const animating = useAnimations(s => s.queue.includes(item.key));
    const pendingRoll = usePlay(s => item.result === null && s.playerRoll?.toolCallId === item.key ? s.playerRoll : null);
    const pendingVote = usePlay(s => item.result === null && s.publicVote?.toolCallId === item.key ? s.publicVote : null);
    const pendingAppearance = usePlay(s => pendingRoll ? s.party.find(c => c.id === pendingRoll.characterId)?.dice_appearance ?? undefined : undefined);
    if (pendingRoll) return <PendingRollCard prompt={pendingRoll} appearance={pendingAppearance} />;
    if (pendingVote) return <PendingPublicVoteCard prompt={pendingVote} />;
    if (item.voteResult && !item.isError && item.result !== null) return <ResolvedPublicVoteCard result={item.voteResult} />;
    if (isStoryTile(item)) return <StoryTiles items={[item]} />;
    if (item.name === 'saving_throw' && !item.isError && item.result !== null && saveRoll(item.events, item.args)) {
        return <SavingThrowCard item={item} holding={animating} />;
    }
    if (!item.isError && item.result !== null && item.events.some(e => e.type !== 'text')) {
        return (
            <CombatChronicleCard
                events={item.events}
                toolKey={item.key}
                animating={animating}
                battleAction={battleAction}
                battleControlsId={battleControlsId}
            />
        );
    }
    if (item.name === 'skill_check' && item.result !== null) return <SkillCheck item={item} />;
    if (item.name === 'roll_dice' && !item.isError && item.result !== null) return <FreeRoll item={item} />;
    if (item.name === 'move_to' && item.result !== null) return <Travel item={item} />;
    if ((item.name === 'spawn_enemies' || item.name === 'load_encounter') && !item.isError && item.result !== null) {
        const encounter = parseEnemiesAppear(item.name, item.result);
        if (encounter) {
            return (
                <EnemiesAppearCard
                    encounter={encounter}
                    toolKey={item.key}
                    toolName={item.name}
                    args={item.args}
                    rawResult={item.result}
                />
            );
        }
    }
    if (item.name === 'scene_note' && !item.isError && item.result !== null) {
        const note = parseSceneNote(item.result);
        if (note) return <SceneNoteCard note={note} toolKey={item.key} />;
    }
    if (item.name === 'generate_image') {
        const refusal = item.result !== null && /^(can't|cannot)/i.test(item.result.trim());
        if (!item.isError && !refusal) {
            const caption = typeof (item.args as { caption?: unknown } | undefined)?.caption === 'string'
                ? (item.args as { caption: string }).caption
                : undefined;
            return <SceneArtwork toolCallId={item.key} fallbackCaption={caption} running={item.result === null} />;
        }
    }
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
