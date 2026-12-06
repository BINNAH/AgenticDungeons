import type { ReactNode } from 'react';
import { findEntityPortrait } from '../play/cast';
import { DEFAULT_DM_PORTRAIT } from '../play/portrait-expressions';
import { usePlay } from '../store/play';

/** Keep the roller above their portrait, with the roll's context alongside it. */
export function RollContext({ name, label, reason, eyebrow, children }: {
    name: string; label: string; reason?: string; eyebrow?: string; children?: ReactNode;
}) {
    const portrait = usePlay(s => {
        if (name === 'Dungeon Master') {
            const dm = s.campaignPortraits?.find(p => p.subject === 'dm');
            return dm?.enabled === false ? null : dm?.portraits.find(p => p.key === 'main')?.url ?? DEFAULT_DM_PORTRAIT;
        }
        return s.party.find(c => c.name === name)?.portraitUrl ?? findEntityPortrait(name, s.portraits ?? {});
    });
    return <div className="dice-roll-context">
        {eyebrow && <span className="dice-tray-eyebrow">{eyebrow}</span>}
        <p><strong>{name}</strong><span> · <span className="capitalize">{label}</span></span></p>
        {(portrait || reason || children) && <div className="dice-roll-context-body">
            {portrait && <img className="dice-roll-portrait" src={portrait} alt={name} loading="lazy" draggable={false} />}
            {(reason || children) && <div className="dice-roll-context-description">
                {reason && <p className="dice-roll-reason">{reason}</p>}
                {children}
            </div>}
        </div>}
    </div>;
}
