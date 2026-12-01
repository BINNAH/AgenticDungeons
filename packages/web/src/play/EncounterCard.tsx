import { eventText } from '../components/combat/battle';
import { IconChevronRight, IconSword } from '../components/icons';
import type { Encounter } from './encounters';

/** A completed encounter opens in the full battle view. */
export function EncounterCard({ encounter, onOpen }: {
    encounter: Encounter; onOpen: () => void;
}) {
    return (
        <section className="encounter-card" aria-label="Completed combat">
            <button type="button" className="encounter-summary" onClick={onOpen}>
                <IconSword size={20} />
                <span className="encounter-heading"><strong>Battle complete</strong><span>{eventText(encounter.outcome)}</span></span>
                <span className="encounter-hint">Open battle</span>
                <IconChevronRight size={16} />
            </button>
        </section>
    );
}
