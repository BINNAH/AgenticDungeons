import { IconAlert, IconChat, IconHeart, IconSparkle, IconSword } from '../components/icons';
import Markdown from 'react-markdown';
import type { CombatStoryTile } from './combat-story-tiles';
import { StoryTileGroup } from './StoryTiles';

const ICONS = { attack: IconSword, heal: IconHeart, speech: IconChat, milestone: IconSparkle, danger: IconAlert };

export function CombatOutcomeTiles({ tiles, toolKey }: { tiles: CombatStoryTile[]; toolKey: string }) {
    return <StoryTileGroup label="Combat outcomes" entries={tiles.map(tile => {
        const Icon = ICONS[tile.icon];
        return { key: `${toolKey}-${tile.key}`, model: tile.model, icon: <Icon size={25} />,
            details: tile.details.length ? <div className="prose-dm"><Markdown>{tile.details.join('\n\n')}</Markdown></div> : undefined };
    })} />;
}
