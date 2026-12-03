import { useId } from 'react';
import { xpProgress } from '@agentic-dungeons/engine/progression';
import { Avatar, cx, HpBar } from '../components/ui';
import type { CharacterView, DyingState, PlayerInfo } from '../lib/types';
import { navigate } from '../router';
import { useApp } from '../store/app';
import { usePlay } from '../store/play';

export interface SessionCharacterNavigation {
    activeId?: string;
    controlsId: string;
    onSelect: (id: string, launcher: HTMLButtonElement) => void;
}

function SidebarCharacter({ character: c, holder, dying, raging, conditions, concentrating, mine, navigation, onSelect }: {
    character: CharacterView; holder?: PlayerInfo; dying?: DyingState; raging: boolean;
    conditions: string[]; concentrating?: string; mine: boolean;
    navigation?: SessionCharacterNavigation; onSelect: (id: string, launcher: HTMLButtonElement) => void;
}) {
    const descriptionId = useId();
    const hp = c.hp_current ?? c.hp_max ?? 0;
    const max = c.hp_max ?? 0;
    const dead = c.died_at != null;
    const active = navigation?.activeId === c.id;
    const status = dead ? 'Dead' : dying ? (dying.stable ? 'Unconscious · stable' : 'Dying')
        : conditions.length > 0 ? conditions.join(', ')
            : concentrating ? `Conc: ${concentrating}`
                : raging ? 'Raging' : xpProgress(c.level || 1, c.xp ?? 0).canLevelUp ? 'Level up available'
                    : !mine && holder && !holder.online ? 'Away' : null;
    const detail = [c.class, `Lv ${c.level}`].filter(Boolean).join(' · ');
    return <button type="button" className="session-sidebar-hero"
        title={[`${c.name} — Character sheet`, detail, `${hp}/${max} HP`, status].filter(Boolean).join('\n')}
        aria-label={`${c.name}'s character sheet`} aria-describedby={descriptionId}
        aria-expanded={navigation ? active : undefined} aria-controls={active ? navigation?.controlsId : undefined}
        onClick={event => onSelect(c.id, event.currentTarget)}>
        <span className="relative shrink-0">
            <Avatar name={c.name} url={c.portraitUrl} size="sm" dead={dead || !!dying} />
            {holder && <span aria-hidden="true" className={cx('session-sidebar-presence', holder.online ? 'bg-emerald-400' : 'bg-zinc-500')} />}
        </span>
        <span className="session-sidebar-label min-w-0 flex-1">
            <span className="block text-xs font-medium text-ink truncate">{c.name}</span>
            <span className="block text-[10px] text-dim truncate">{detail}</span>
            {status && <span className={cx('block text-[10px] truncate', dead || dying ? 'text-red-300' : raging ? 'text-amber-300' : 'text-dim')}>{status}</span>}
        </span>
        <span className="session-sidebar-label session-sidebar-hp" aria-hidden="true">
            <span>{hp}<span className="text-dim">/{max}</span></span>
            <HpBar hp={hp} max={max} height="h-1" />
        </span>
        <span id={descriptionId} className="sr-only">{detail}. {hp} of {max} HP{status ? `. ${status}` : ''}</span>
    </button>;
}

/** The selected hero stays first; absent human players remain in Party. */
export function SidebarParty({ navigation, onSelect }: {
    navigation?: SessionCharacterNavigation; onSelect: () => void;
}) {
    const me = useApp(s => s.me);
    const party = usePlay(s => s.party);
    const players = usePlay(s => s.players);
    const dyingPCs = usePlay(s => s.gameState?.dyingPCs);
    const raging = usePlay(s => s.gameState?.raging);
    const conditionsMap = usePlay(s => s.gameState?.conditions);
    const concentrationMap = usePlay(s => s.gameState?.concentration);
    const hero = party.find(c => c.id === me?.id) ?? me;
    const others = party.filter(c => c.id !== hero?.id);
    // Seat updates arrive before refreshed party data when a player takes an AI ally.
    const claimed = new Set(players.flatMap(p => p.characterIds));
    const groups = [
        { label: 'Playing as', members: hero ? [hero] : [] },
        { label: 'Party', members: others.filter(c => !c.auto_combat || claimed.has(c.id)) },
        { label: 'AI allies', members: others.filter(c => c.auto_combat && !claimed.has(c.id)) },
    ];
    return <>{groups.filter(group => group.members.length > 0).map(group => (
        <section key={group.label} className="session-sidebar-identity" aria-label={group.label}>
            <h3 className="session-sidebar-label session-sidebar-eyebrow">{group.label}</h3>
            {group.members.map(c => <SidebarCharacter key={c.id} character={c} mine={c.id === hero?.id}
                holder={players.find(p => p.characterIds.includes(c.id))} dying={dyingPCs?.[c.id]}
                raging={raging?.includes(c.id) ?? false}
                conditions={(conditionsMap?.[c.id] ?? []).map(x => x.condition)}
                concentrating={concentrationMap?.[c.id]?.spellName}
                navigation={navigation}
                onSelect={(id, launcher) => {
                    onSelect();
                    if (navigation) navigation.onSelect(id, launcher);
                    else navigate(`/characters/${id}`);
                }} />)}
        </section>
    ))}</>;
}
