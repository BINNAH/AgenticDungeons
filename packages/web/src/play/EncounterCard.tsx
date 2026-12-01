import { IconChevronRight, IconSword } from '../components/icons';
import type { Encounter } from './encounters';

/** A small replay link; the encounter's text and artwork stay in the story. */
export function EncounterCard({ encounter, onOpen }: {
    encounter: Encounter; onOpen: () => void;
}) {
    return (
        <button type="button" className="encounter-replay" onClick={onOpen}
            aria-label={`Replay battle animation (${encounter.outcome.reason === 'victory' ? 'victory' : 'defeat'})`}>
            <IconSword size={14} /> Replay battle animation <IconChevronRight size={14} />
        </button>
    );
}
