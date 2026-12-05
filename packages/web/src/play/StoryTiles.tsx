import { memo, useId, useState, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { IconAlert, IconBook, IconChevronDown, IconDice, IconHeart, IconNote, IconPin, IconScroll, IconShield, IconSparkle, IconSword, IconUser } from '../components/icons';
import { Spinner } from '../components/ui';
import { ItemIcon } from '../components/ItemIcon';
import type { ItemIconKind } from '../lib/item-icons';
import { useCast } from './cast';
import { DISPOSITIONS, readableToolResult, storyTile, storyTileHasDetails, type StoryTileModel, type ToolItem } from './story-tiles';
import { useEventHighlight } from './use-event-highlight';
import './story-tiles.css';

function TileIcon({ item, mood, itemIcon, warning }: { item: ToolItem; mood?: string; itemIcon?: ItemIconKind; warning?: boolean }) {
    if (item.result === null) return <Spinner size={22} />;
    if (item.isError || warning) return <IconAlert size={25} />;
    if (itemIcon) return <ItemIcon kind={itemIcon} />;
    if (mood) return <svg width="27" height="27" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
        <circle cx="12" cy="12" r="9" /><path d="M8 9h.01M16 9h.01" strokeWidth="3" />
        <path d={mood === 'hostile' || mood === 'unfriendly' ? 'M8 17q4-5 8 0' : mood === 'neutral' ? 'M8 16h8' : 'M8 14q4 5 8 0'} />
    </svg>;
    const Icon = item.name === 'set_npc_disposition' ? IconUser
        : ['award_xp', 'level_up'].includes(item.name) ? IconSparkle
        : item.name === 'update_quest' ? IconScroll
        : ['equip_item', 'give_item', 'drop_item', 'trade_with_npc'].includes(item.name) ? IconShield
        : ['rest', 'stabilize', 'use_consumable'].includes(item.name) ? IconHeart
        : ['read_character', 'prepare_spells'].includes(item.name) ? IconBook
        : item.name === 'set_condition' ? IconUser
        : ['unit_action', 'use_feature', 'start_combat'].includes(item.name) ? IconSword
        : ['skill_check', 'roll_dice', 'saving_throw'].includes(item.name) ? IconDice : IconNote;
    return <Icon size={25} />;
}

export interface StoryTileEntry {
    key: string;
    model: StoryTileModel;
    icon: ReactNode;
    details?: ReactNode;
}

function StoryTileButton({ entry, id, detailsId, open, onToggle, portrait }: {
    entry: StoryTileEntry; id: string; detailsId: string; open: boolean; onToggle: () => void;
    portrait: (name: string) => string | null;
}) {
    const { model } = entry;
    const portraitUrl = model.portrait ? portrait(model.portrait) : null;
    const paired = model.portrait && model.targetPortrait && model.portrait !== model.targetPortrait;
    const targetUrl = paired ? portrait(model.targetPortrait!) : null;
    const change = model.disposition;
    const recent = useEventHighlight(true, `${entry.key}:${model.pending ? 'pending' : 'result'}`);
    const expandable = !!entry.details && !model.pending;
    const content = <>
            {paired ? <span className="story-tile-pair" aria-hidden="true">
                <span className="story-tile-face">{portraitUrl ? <img src={portraitUrl} alt="" draggable={false} /> : <IconUser size={21} />}</span>
                <span className="story-tile-face">{targetUrl ? <img src={targetUrl} alt="" draggable={false} /> : <IconUser size={21} />}</span>
            </span> : <span className={`story-tile-emblem${model.itemIcon ? ' story-tile-item' : ''}`} aria-hidden="true">
                {portraitUrl ? <img src={portraitUrl} alt="" draggable={false} /> : entry.icon}
            </span>}
            <span className="story-tile-copy">
                {model.category && <span className="story-tile-category">{model.category}</span>}
                <span className="story-tile-title">{model.title}</span>
                <span className="story-tile-outcome">
                    {change && change.before !== change.after && <><span>{change.before}</span><span aria-hidden="true">→</span><span className="sr-only">to</span></>}
                    <strong>{change && change.before === change.after ? `Still ${model.subtitle}` : model.subtitle}</strong>
                </span>
                {change && <span className="story-tile-scale" aria-hidden="true">
                    {DISPOSITIONS.map(value => <span key={value} className={value === change.after ? 'is-current' : value === change.before ? 'is-previous' : undefined} />)}
                </span>}
                {model.context && <span className="story-tile-context"><IconPin size={11} />{model.context}</span>}
            </span>
            {expandable && <IconChevronDown size={13} className="story-tile-chevron" />}
    </>;
    return expandable
        ? <button type="button" className={`story-tile story-tone-${model.tone}`} id={id}
            aria-expanded={open} aria-controls={detailsId} data-event-highlight={recent || undefined} onClick={onToggle}>{content}</button>
        : <div className={`story-tile story-tile-static story-tone-${model.tone}`} id={id}
            data-event-highlight={recent || undefined}>{content}</div>;
}

export function StoryTileGroup({ entries, label = 'Story outcomes' }: { entries: StoryTileEntry[]; label?: string }) {
    const [expanded, setExpanded] = useState<string | null>(null);
    const id = useId();
    const cast = useCast();
    return (
        <div className="story-tiles" role="group" aria-label={label}>
            <div className="story-tiles-grid">
                {entries.map((entry, index) => <div key={entry.key} className="story-tile-cell">
                    <StoryTileButton entry={entry} id={`${id}-tile-${index}`} detailsId={`${id}-details-${index}`} open={expanded === entry.key}
                        portrait={cast.portrait} onToggle={() => setExpanded(expanded === entry.key ? null : entry.key)} />
                    {!!entry.details && !entry.model.pending && <div id={`${id}-details-${index}`} hidden={expanded !== entry.key}
                        className="story-tile-details" role="region" aria-labelledby={`${id}-tile-${index}`}>
                        {expanded === entry.key && entry.details}
                    </div>}
                </div>)}
            </div>
        </div>
    );
}

export const StoryTiles = memo(function StoryTiles({ items }: { items: ToolItem[] }) {
    return <StoryTileGroup entries={items.map(item => {
        const model = storyTile(item);
        return { key: item.key, model,
            icon: <TileIcon item={item} mood={model.disposition?.after} itemIcon={model.itemIcon} warning={model.tone === 'warning'} />,
            details: storyTileHasDetails(item, model) ? <>
                <div className="prose-dm"><Markdown remarkPlugins={[remarkGfm]} components={{ a: props => <a {...props} target="_blank" rel="noreferrer" className="text-accent underline" /> }}>{readableToolResult(item.result ?? '')}</Markdown></div>
                <details className="story-tile-technical">
                    <summary>Tool details</summary>
                    <span>{item.name}</span>
                    {item.args !== undefined && <pre>{JSON.stringify(item.args, null, 2)}</pre>}
                </details>
            </> : undefined,
        };
    })} />;
});
