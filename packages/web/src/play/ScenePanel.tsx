/** Current environment, NPCs, nearby hostiles, ground items, and local notes. */
import { useState, type ReactNode } from 'react';
import { IconCompass, IconDoor, IconMap, IconNote, IconSparkle, IconSword } from '../components/icons';
import { Lightbox } from '../components/sheet/Portraits';
import { Avatar, Badge, cx, HpBar, SectionTitle } from '../components/ui';
import type { GroundItem, PortraitInfo } from '../lib/types';
import { usePlay } from '../store/play';
import { findEntityPortrait } from './cast';
import { LocationPicture } from './LocationPicture';

export const LOCATION_ICONS: Record<string, string> = {
    town: '🏘️',
    wilderness: '🌲',
    dungeon: '🕳️',
    building: '🏛️',
};

function Card({ children, className }: { children: ReactNode; className?: string }) {
    return <section className={cx('rounded-2xl bg-surface border border-line p-3.5', className)}>{children}</section>;
}

function formatGroundItem(item: GroundItem): string {
    if (item.type === 'gold') return `${item.quantity} gp`;
    return item.quantity > 1 ? `${item.name} ×${item.quantity}` : item.name;
}

function LocationCard({ onOpenMap }: { onOpenMap?: () => void }) {
    const scene = usePlay(s => s.scene);
    const campaignName = usePlay(s => s.campaignName);
    const picture = usePlay(s => (s.scene ? s.pictures[s.scene.location.name] : undefined));
    const portraits = usePlay(s => s.portraits);
    const [lightbox, setLightbox] = useState<PortraitInfo | null>(null);

    if (!scene) {
        return (
            <Card>
                <SectionTitle>Where you are</SectionTitle>
                <div className="flex items-center gap-2 text-sm text-dim">
                    <IconCompass size={15} className="shrink-0" />
                    <span>{campaignName || 'Freeform adventure'}: the DM sets the scene.</span>
                </div>
            </Card>
        );
    }

    return (
        <Card>
            {picture && <LocationPicture name={scene.location.name} url={picture} className="mb-3 anim-fade-in" />}
            <div className="text-[10px] uppercase tracking-wider text-dim font-semibold mb-1">{scene.adventure}</div>
            <div className="flex items-center gap-2">
                <span className="text-lg" aria-hidden>{LOCATION_ICONS[scene.location.type] ?? '📍'}</span>
                <h2 className="font-display text-xl text-gold leading-tight">{scene.location.name}</h2>
                <Badge className="ml-auto">{scene.location.type}</Badge>
            </div>
            {scene.location.description && (
                <p className="mt-2 text-xs text-dim leading-relaxed">{scene.location.description}</p>
            )}
            {scene.npcs.length > 0 && (
                <div className="mt-3">
                    <div className="text-[10px] uppercase tracking-wider text-dim font-semibold mb-1.5">Here</div>
                    <div className="flex flex-wrap gap-1.5">
                        {scene.npcs.map(n => {
                            const url = n.portraitUrl ?? findEntityPortrait(n.name, portraits);
                            const role = n.role.replace(/_/g, ' ');
                            return url ? (
                                <button key={n.id} type="button"
                                    onClick={() => setLightbox({ key: n.id, label: `${n.name} · ${role}`, url })}
                                    className={cx(
                                        'inline-flex items-center gap-1.5 pl-1 pr-2.5 py-1 rounded-lg border text-xs transition-colors cursor-zoom-in',
                                        n.hostile
                                            ? 'bg-red-500/10 hover:bg-red-500/15 border-red-500/30 hover:border-red-400/50'
                                            : 'bg-surface2 hover:bg-raised border-transparent hover:border-gold/30',
                                    )}>
                                    <Avatar name={n.name} url={url} size="sm" tone={n.hostile ? 'npc' : 'dm'} />
                                    <span className={n.hostile ? 'text-red-200' : 'text-ink'}>{n.name}</span>
                                    <span className={n.hostile ? 'text-red-300/80' : 'text-dim'}>· {n.hostile ? 'hostile' : role}</span>
                                </button>
                            ) : (
                                <span key={n.id} className={cx(
                                    'inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs border',
                                    n.hostile ? 'bg-red-500/10 border-red-500/30' : 'bg-surface2 border-transparent',
                                )}>
                                    <span className={n.hostile ? 'text-red-200' : 'text-ink'}>{n.name}</span>
                                    <span className={n.hostile ? 'text-red-300/80' : 'text-dim'}>· {n.hostile ? 'hostile' : role}</span>
                                </span>
                            );
                        })}
                    </div>
                </div>
            )}
            {scene.exits.length > 0 && (
                <div className="mt-3">
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                        <div className="text-[10px] uppercase tracking-wider text-dim font-semibold">Exits</div>
                        {onOpenMap && (
                            <button type="button" onClick={onOpenMap}
                                className="inline-flex items-center gap-1 text-[11px] text-gold/85 hover:text-gold transition-colors">
                                <IconMap size={11} /> View map
                            </button>
                        )}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                        {scene.exits.map(e => (
                            <span key={e.id} className={cx(
                                'inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs border',
                                e.visited ? 'border-line text-dim' : 'border-gold/30 text-gold/90',
                            )}>
                                <IconDoor size={12} /> {e.name}{!e.visited && <span className="opacity-60">·new</span>}
                            </span>
                        ))}
                    </div>
                </div>
            )}
            {lightbox && <Lightbox images={[lightbox]} start={0} onClose={() => setLightbox(null)} />}
        </Card>
    );
}

function HostilesCard({ onOpenLiveBattle }: { onOpenLiveBattle?: () => void }) {
    const combat = usePlay(s => s.gameState?.combat);
    const nearbyEnemies = usePlay(s => s.gameState?.enemies);
    const portraits = usePlay(s => s.portraits);
    const [lightbox, setLightbox] = useState<PortraitInfo | null>(null);

    const inCombat = !!combat?.active;
    const enemies = inCombat
        ? (combat?.enemies ?? []).filter(e => e.hp > 0)
        : (nearbyEnemies ?? []).filter(e => e.hp > 0);
    if (!enemies.length) return null;

    return (
        <Card className="border-red-500/20">
            <SectionTitle action={inCombat && onOpenLiveBattle ? (
                <button type="button" onClick={onOpenLiveBattle}
                    className="text-[11px] font-medium text-gold hover:text-ink transition-colors">
                    Watch battle
                </button>
            ) : undefined}>
                <span className="text-red-300 inline-flex items-center gap-1.5">
                    <IconSword size={12} />
                    {inCombat ? `In combat · Round ${combat?.round ?? 1}` : 'Hostiles nearby'}
                </span>
            </SectionTitle>
            <div className="space-y-1.5">
                {enemies.map(e => {
                    const url = findEntityPortrait(e.name, portraits, e.srd_index);
                    return (
                        <div key={e.id} className="flex items-center gap-2.5">
                            {url ? (
                                <button type="button" onClick={() => setLightbox({ key: e.id, label: e.name, url })}
                                    className="shrink-0 cursor-zoom-in" aria-label={`View ${e.name}'s portrait`}>
                                    <Avatar name={e.name} url={url} size="sm" tone="npc" />
                                </button>
                            ) : (
                                <Avatar name={e.name} size="sm" tone="npc" />
                            )}
                            <span className="text-[13px] text-red-200 flex-1 truncate">{e.name}</span>
                            <HpBar hp={e.hp} max={e.hp_max} className="w-20" />
                            <span className="text-[10px] font-mono text-dim w-10 text-right">{e.hp}/{e.hp_max}</span>
                        </div>
                    );
                })}
            </div>
            {lightbox && <Lightbox images={[lightbox]} start={0} onClose={() => setLightbox(null)} />}
        </Card>
    );
}

function GroundItemsCard() {
    const locationKey = usePlay(s => s.gameState?.currentLocationId ?? 'here');
    const items = usePlay(s => s.gameState?.groundItems?.[s.gameState?.currentLocationId ?? 'here']);
    if (!items?.length) return null;

    return (
        <Card>
            <SectionTitle>
                <span className="inline-flex items-center gap-1.5">
                    <IconSparkle size={12} className="text-gold/80" /> On the ground
                </span>
            </SectionTitle>
            <ul className="space-y-1.5" aria-label={`Items on the ground in ${locationKey}`}>
                {items.map((item, idx) => (
                    <li key={`${item.index}-${item.where ?? ''}-${idx}`} className="flex items-baseline justify-between gap-2 text-xs">
                        <span className={cx('font-medium', item.type === 'gold' ? 'text-gold' : 'text-ink')}>
                            {formatGroundItem(item)}
                        </span>
                        {item.where && <span className="text-[11px] text-dim truncate">{item.where}</span>}
                    </li>
                ))}
            </ul>
        </Card>
    );
}

function LocalNotesCard({ onOpenNotes }: { onOpenNotes?: () => void }) {
    const locationKey = usePlay(s => s.gameState?.currentLocationId ?? 'here');
    const allNotes = usePlay(s => s.gameState?.notes);
    const localNotes = allNotes?.filter(n => n.scene === locationKey) ?? [];
    if (!localNotes.length) return null;

    return (
        <Card>
            <SectionTitle action={onOpenNotes ? (
                <button type="button" onClick={onOpenNotes}
                    className="text-[11px] text-gold/85 hover:text-gold transition-colors">
                    All notes
                </button>
            ) : undefined}>
                <span className="inline-flex items-center gap-1.5">
                    <IconNote size={12} /> Scene notes
                </span>
            </SectionTitle>
            <ul className="space-y-1.5">
                {localNotes.map(note => (
                    <li key={note.id} className="text-xs text-ink/90 leading-relaxed flex items-start gap-2">
                        <span className="text-[10px] font-mono text-dim shrink-0 mt-0.5">#{note.id}</span>
                        <span>{note.text}</span>
                    </li>
                ))}
            </ul>
        </Card>
    );
}

export function ScenePanel({ onOpenMap, onOpenNotes, onOpenLiveBattle }: {
    onOpenMap?: () => void;
    onOpenNotes?: () => void;
    onOpenLiveBattle?: () => void;
}) {
    return (
        <div className="space-y-3">
            <LocationCard onOpenMap={onOpenMap} />
            <HostilesCard onOpenLiveBattle={onOpenLiveBattle} />
            <GroundItemsCard />
            <LocalNotesCard onOpenNotes={onOpenNotes} />
        </div>
    );
}
