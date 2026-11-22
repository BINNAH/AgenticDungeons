/**
 * Tooltip bodies for SRD weapons, armor, and spells.
 */
import type { SrdArmor, SrdSpell, SrdWeapon } from '../../lib/types';
import { TipDivider, TipRow } from './Tooltip';

export function weaponTip(w: SrdWeapon) {
    return (
        <div className="space-y-1.5 text-xs">
            <div>
                <div className="font-semibold text-sm text-orange-300">{w.name}</div>
                <div className="text-[10px] text-dim italic">{w.weapon_category} {w.weapon_range} weapon</div>
            </div>
            <TipDivider />
            {w.damage && <TipRow label="Damage" value={<>{w.damage.damage_dice} <span className="text-orange-400/70">{w.damage.damage_type}</span></>} />}
            {w.two_handed_damage && <TipRow label="Two-handed" value={<>{w.two_handed_damage.damage_dice} <span className="text-orange-400/70">{w.two_handed_damage.damage_type}</span></>} />}
            {w.properties.length > 0 && <TipRow label="Properties" value={w.properties.join(', ')} />}
            {w.weapon_range === 'Ranged' && w.range && <TipRow label="Range" value={`${w.range.normal}${w.range.long ? `/${w.range.long}` : ''} ft`} />}
            {w.thrown_range && <TipRow label="Thrown" value={`${w.thrown_range.normal}/${w.thrown_range.long} ft`} />}
            <TipDivider />
            <div className="flex justify-between text-dim"><span>{w.weight} lb</span><span>{w.cost.quantity} {w.cost.unit}</span></div>
        </div>
    );
}

export function armorTip(a: SrdArmor) {
    const ac = a.armor_class.dex_bonus
        ? `${a.armor_class.base} + DEX${a.armor_class.max_bonus != null ? ` (max ${a.armor_class.max_bonus})` : ''}`
        : `${a.armor_class.base}`;
    return (
        <div className="space-y-1.5 text-xs">
            <div>
                <div className="font-semibold text-sm text-sky-300">{a.name}</div>
                <div className="text-[10px] text-dim italic">{a.armor_category} armor</div>
            </div>
            <TipDivider />
            <TipRow label="AC" value={ac} />
            {a.str_minimum > 0 && <TipRow label="Str required" value={a.str_minimum} />}
            {a.stealth_disadvantage && <TipRow label="Stealth" value={<span className="text-red-400">Disadvantage</span>} />}
            <TipDivider />
            <div className="flex justify-between text-dim"><span>{a.weight} lb</span><span>{a.cost.quantity} {a.cost.unit}</span></div>
        </div>
    );
}

export function spellTip(s: SrdSpell) {
    const level = s.level === 0 ? 'Cantrip' : `Level ${s.level}`;
    const school = s.school.charAt(0).toUpperCase() + s.school.slice(1);
    return (
        <div className="space-y-1.5 text-xs">
            <div>
                <div className="font-semibold text-sm text-sky-300">{s.name}</div>
                <div className="text-[10px] text-dim italic">{level} · {school}</div>
            </div>
            <TipDivider />
            <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
                <span className="text-dim">Cast</span><span className="text-ink">{s.casting_time}</span>
                <span className="text-dim">Range</span><span className="text-ink">{s.range}</span>
                <span className="text-dim">Comp.</span><span className="text-ink">{s.components.join(', ')}{s.material ? ` (${s.material})` : ''}</span>
                <span className="text-dim">Duration</span><span className="text-ink">{s.concentration ? 'Conc. ' : ''}{s.duration}</span>
            </div>
            {s.damage && <><TipDivider /><TipRow label="Damage" value={<>{s.damage.damage_dice} <span className="text-red-400/80">{s.damage.damage_type}</span></>} /></>}
            {s.healing && <TipRow label="Healing" value={<>{s.healing.healing_dice}{s.healing.add_modifier ? ' + mod' : ''}</>} />}
            {s.dc && <TipRow label="Save" value={`${s.dc.type.toUpperCase()} (${s.dc.on_success})`} />}
            {s.area_of_effect && <TipRow label="Area" value={`${s.area_of_effect.size}-ft ${s.area_of_effect.type}`} />}
            <TipDivider />
            <p className="text-dim leading-relaxed">{s.desc}</p>
            {s.higher_level && <p className="text-violet-300/70 leading-relaxed text-[10px]">At higher levels: {s.higher_level}</p>}
        </div>
    );
}
