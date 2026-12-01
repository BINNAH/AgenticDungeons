import { useId, type ReactNode } from 'react';
import { CombatEvents, type CombatCast } from '../components/combat/CombatEvents';
import { eventText } from '../components/combat/battle';
import { IconChevronDown, IconSword } from '../components/icons';
import type { Encounter } from './encounters';
import type { Item } from './transcript';

/** Historical playback has no live HP or animation-queue callbacks. */
export function EncounterCard({ encounter, cast, open, onToggle, renderItem }: {
    encounter: Encounter; cast: CombatCast; open: boolean; onToggle: () => void; renderItem: (item: Item) => ReactNode;
}) {
    const id = useId();
    return (
        <section className="encounter-card" aria-label="Completed combat">
            <button type="button" className="encounter-summary" aria-expanded={open} aria-controls={id} onClick={onToggle}>
                <IconSword size={20} />
                <span className="encounter-heading"><strong>Battle complete</strong><span>{eventText(encounter.outcome)}</span></span>
                <span className="encounter-hint">{open ? 'Close replay & chat' : 'Open replay & chat'}</span>
                <IconChevronDown size={16} className={open ? 'rotate-180' : undefined} />
            </button>
            <div id={id} hidden={!open}>
                {open && <>
                    <div className="encounter-replay">
                        <CombatEvents events={encounter.events} cast={cast} animate={false} />
                    </div>
                    <div className="encounter-conversation" role="region" aria-label="Combat conversation" tabIndex={0}>
                        <h3>Combat chat</h3>
                        {encounter.items.map(item => <div key={item.key} className="py-1.5">{renderItem(item)}</div>)}
                    </div>
                </>}
            </div>
        </section>
    );
}
