import { memo, useId, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { IconAlert, IconBook, IconChevronDown, IconDice, IconHeart, IconNote, IconPin, IconScroll, IconShield, IconSparkle, IconSword, IconUser } from '../components/icons';
import { Spinner } from '../components/ui';
import { ItemIcon } from '../components/ItemIcon';
import type { ItemIconKind } from '../lib/item-icons';
import { useCast } from './cast';
import { DISPOSITIONS, readableToolResult, storyTile, type ToolItem } from './story-tiles';
import { useEventHighlight } from './use-event-highlight';
import './story-tiles.css';

function TileIcon({ item, mood, itemIcon }: { item: ToolItem; mood?: string; itemIcon?: ItemIconKind }) {
    if (item.result === null) return <Spinner size={22} />;
    if (item.isError) return <IconAlert size={25} />;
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
        : item.name === 'read_character' ? IconBook
        : ['unit_action', 'use_feature', 'start_combat'].includes(item.name) ? IconSword
        : ['skill_check', 'roll_dice', 'saving_throw'].includes(item.name) ? IconDice : IconNote;
    return <Icon size={25} />;
}

function StoryTileButton({ item, id, detailsId, open, onToggle, portrait }: {
    item: ToolItem; id: string; detailsId: string; open: boolean; onToggle: () => void;
    portrait: (name: string) => string | null;
}) {
    const model = storyTile(item);
    const portraitUrl = model.portrait ? portrait(model.portrait) : null;
    const change = model.disposition;
    const recent = useEventHighlight(true, `${item.key}:${model.pending ? 'pending' : 'result'}`);
    return (
        <button type="button" className={`story-tile story-tone-${model.tone}`}
            id={id} aria-expanded={open} aria-controls={detailsId} data-event-highlight={recent || undefined}
            disabled={model.pending} onClick={onToggle}>
            <span className={`story-tile-emblem${model.itemIcon ? ' story-tile-item' : ''}`} aria-hidden="true">
                {portraitUrl ? <img src={portraitUrl} alt="" draggable={false} /> : <TileIcon item={item} mood={change?.after} itemIcon={model.itemIcon} />}
            </span>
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
            {!model.pending && <IconChevronDown size={13} className="story-tile-chevron" />}
        </button>
    );
}

export const StoryTiles = memo(function StoryTiles({ items }: { items: ToolItem[] }) {
    const [expanded, setExpanded] = useState<string | null>(null);
    const id = useId();
    const cast = useCast();
    const selected = items.find(item => item.key === expanded);
    return (
        <div className="story-tiles" role="group" aria-label="Story outcomes">
            <div className="story-tiles-grid">
                {items.map((item, index) => <StoryTileButton key={item.key} item={item}
                    id={`${id}-tile-${index}`} detailsId={`${id}-details`} open={selected?.key === item.key}
                    portrait={cast.portrait} onToggle={() => setExpanded(selected?.key === item.key ? null : item.key)} />)}
            </div>
            <div id={`${id}-details`} hidden={!selected} className="story-tile-details" role="region"
                aria-labelledby={selected ? `${id}-tile-${items.indexOf(selected)}` : undefined}>
                {selected && <>
                    <div className="prose-dm"><Markdown remarkPlugins={[remarkGfm]} components={{ a: props => <a {...props} target="_blank" rel="noreferrer" className="text-accent underline" /> }}>{readableToolResult(selected.result ?? '')}</Markdown></div>
                    <details className="story-tile-technical">
                        <summary>Tool details</summary>
                        <span>{selected.name}</span>
                        {selected.args !== undefined && <pre>{JSON.stringify(selected.args, null, 2)}</pre>}
                    </details>
                </>}
            </div>
        </div>
    );
});
