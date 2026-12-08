import { useEffect, useRef, useState } from 'react';
import { InitiativeLineup, InitiativePortrait, type InitiativeLayout } from '../components/combat/InitiativeLineup';
import { RollTable } from '../dice/RollTable';
import { Link, useLocation } from '../router';
import { DEMO_PARTICIPANTS, EXTRA_PARTICIPANTS, demoResult } from './initiative-demo-data';
import './initiative-preview-page.css';

const CONCEPTS: { id: InitiativeLayout; title: string; description: string; note: string }[] = [
    { id: 'queue', title: 'Portrait queue', description: 'A party of little tabletop tokens.', note: 'A compact, familiar row. Portraits slide into place above your dice as each result arrives.' },
    { id: 'cards', title: 'Character cards', description: 'Give every entrance a little drama.', note: 'Bigger portraits and bold totals make each roll feel like a character reveal. Scroll sideways for larger encounters.' },
    { id: 'track', title: 'Turn track', description: 'Watch the round take shape.', note: 'A connected route with numbered stations makes the upcoming turn sequence easy to follow.' },
    { id: 'roster', title: 'Compact roster', description: 'The whole encounter at a glance.', note: 'A tidy roster puts names, portraits, roll math, and totals together. More room for large parties and long names.' },
];

function PreviewDie({ value, rolling }: { value?: number; rolling: boolean }) {
    return <svg className={`initiative-preview-die${rolling ? ' is-rolling' : ''}`} viewBox="0 0 100 110" aria-hidden="true">
        <path d="M50 3 94 29 94 81 50 107 6 81 6 29Z" fill="#344f4a" stroke="#ddc697" strokeWidth="1.5" />
        <path d="m50 3 29 73H21Zm0 104L21 76 6 81m88 0L79 76 50 107M6 29l15 47m73-47L79 76" fill="#101e1d55" stroke="#ddc69788" />
        <text x="50" y="59" textAnchor="middle" fill="#f2dfb8" fontFamily="Georgia, serif" fontSize="27">{rolling ? '?' : value ?? '20'}</text>
    </svg>;
}

/** Isolated concept gallery. Fixture results never touch the game, socket, or dice queue. */
export function InitiativePreviewPage() {
    const { query } = useLocation();
    const concept = CONCEPTS.find(item => item.id === query.get('variant')) ?? CONCEPTS[0];
    const [largeParty, setLargeParty] = useState(false);
    const [phone, setPhone] = useState(false);
    const [rolled, setRolled] = useState<string[]>(['bramwell', 'goblin']);
    const [rolling, setRolling] = useState<string[]>([]);
    const [playing, setPlaying] = useState(false);
    const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
    const samples = largeParty ? [...DEMO_PARTICIPANTS, ...EXTRA_PARTICIPANTS] : DEMO_PARTICIPANTS;
    const entries = samples.map(entry => ({ ...entry, ...(rolled.includes(entry.characterId) ? { result: demoResult(entry) } : {}) }));
    const me = entries[0];
    const next = samples.find(entry => entry.characterId !== me.characterId && !rolled.includes(entry.characterId) && !rolling.includes(entry.characterId));
    const complete = entries.every(entry => entry.result);

    const roll = (id: string) => {
        if (rolled.includes(id) || timers.current.has(id)) return;
        setRolling(ids => [...ids, id]);
        const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        timers.current.set(id, setTimeout(() => {
            timers.current.delete(id);
            setRolled(ids => [...ids, id]);
            setRolling(ids => ids.filter(other => other !== id));
        }, reduced ? 0 : 900));
    };
    useEffect(() => () => { timers.current.forEach(clearTimeout); timers.current.clear(); }, []);
    useEffect(() => {
        if (!playing) return;
        if (!next) { setPlaying(false); return; }
        const timer = setTimeout(() => roll(next.characterId), 1400);
        return () => clearTimeout(timer);
    }, [playing, next?.characterId, rolled, rolling]);

    const reset = (reveal = false) => {
        timers.current.forEach(clearTimeout); timers.current.clear();
        setRolling([]); setPlaying(false);
        setRolled(reveal ? samples.map(entry => entry.characterId) : []);
    };

    return <main className="initiative-lab">
        <header className="initiative-lab-header"><Link to="/campaigns" className="initiative-lab-back">← Back to campaigns</Link>
            <span>AgenticDungeons <span className="initiative-lab-divider">/</span> Design playground</span>
            <span className="initiative-lab-local">Local preview</span></header>
        <div className="initiative-lab-intro"><p className="initiative-lab-eyebrow">The moment before the mayhem</p>
            <h1>Roll together. <em>Find your place.</em></h1>
            <p>Four ways to bring everyone’s initiative into view. Pick a look, play the rolls, and watch the party line up.</p></div>
        <div className="initiative-lab-layout">
            <aside className="initiative-lab-options" aria-label="Preview options">
                <p className="initiative-lab-section-label">Choose a direction</p>
                <nav className="initiative-concepts" aria-label="Initiative designs">{CONCEPTS.map((item, index) =>
                    <Link key={item.id} to={`/initiative-preview?variant=${item.id}`} className={`initiative-concept${concept.id === item.id ? ' is-selected' : ''}`}
                        aria-current={concept.id === item.id ? 'page' : undefined}>
                        <span className="initiative-concept-number">0{index + 1}</span>
                        <div><strong>{item.title}</strong><span>{item.description}</span></div>
                        <span className={`initiative-concept-mini is-${item.id}`} aria-hidden="true"><i /><i /><i /><i /></span>
                    </Link>)}</nav>
                <div className="initiative-lab-context"><span className="initiative-lab-section-label">In this encounter</span>
                    <p>Three players, an AI ally, and two enemies. You’re Vespera, the rogue.</p>
                    <label><input type="checkbox" checked={largeParty} onChange={event => { reset(); setLargeParty(event.target.checked); }} />Large encounter · 12 characters</label>
                    <label><input type="checkbox" checked={phone} onChange={event => setPhone(event.target.checked)} />Phone preview</label>
                    <p className="initiative-lab-small">Sample portraits and fixed rolls. Nothing here changes your campaign.</p></div>
                <Link to="/diceroll" className="initiative-lab-back">Open dice playground ↗</Link>
            </aside>
            <section className="initiative-lab-preview" aria-label={`${concept.title} preview`}>
                <div className="initiative-lab-toolbar"><div className="initiative-lab-playback" role="group" aria-label="Preview playback">
                    <button type="button" className="initiative-lab-play" disabled={!next && !playing} onClick={() => setPlaying(value => !value)}>{playing ? 'Ⅱ Pause rolls' : '▶ Play rolls'}</button>
                    <button type="button" disabled={!next} onClick={() => { setPlaying(false); if (next) roll(next.characterId); }}>Next roll</button>
                    <button type="button" disabled={complete} onClick={() => reset(true)}>Show final order</button>
                    <button type="button" onClick={() => reset()}>Reset</button>
                </div><span className="initiative-lab-view-label">{phone ? 'Phone · 390px' : 'Battle preview'}</span></div>
                <div className={`initiative-preview-viewport${phone ? ' is-phone' : ''}`}>
                    <div className="initiative-preview-battle">
                        <div className="initiative-preview-battle-heading"><span><span aria-hidden="true">⚔</span> AMBUSH AT DUSK</span><span>Roll initiative</span></div>
                        <InitiativeLineup entries={entries} layout={concept.id} playerId="preview-you" rollingIds={rolling} />
                        <div className="initiative-preview-tray-wrap"><div className="initiative-preview-tray">
                            <header><div className="initiative-preview-player"><InitiativePortrait entry={me} /><div><span>Your roll</span><strong>{me.name}</strong></div></div>
                                <div><span className="initiative-lab-eyebrow">Initiative</span><strong className="initiative-preview-formula">1d20 + 3</strong></div></header>
                            <RollTable showResult={false} roll={me.result ? { who: me.name, label: 'Initiative', values: [me.result.roll], kept: 0, total: me.result.total, modifier: 3 } : undefined} phase={rolling.includes(me.characterId) ? 'rolling' : 'outcome'}>
                                <PreviewDie value={me.result?.roll} rolling={rolling.includes(me.characterId)} />
                                <span className="initiative-preview-tray-etching" aria-hidden="true">FORTUNE FAVORS THE BOLD</span>
                            </RollTable>
                            <footer><p>{me.result ? `You rolled ${me.result.roll} + 3. ${complete ? 'The party is ready.' : 'Watch the others find their place.'}` : rolling.includes(me.characterId) ? 'Your die is tumbling…' : 'Your party’s rolls appear above. Ready for yours?'}</p>
                                <button type="button" disabled={!!me.result || rolling.includes(me.characterId)} onClick={() => roll(me.characterId)}>
                                    {me.result ? '✓ Initiative locked in' : rolling.includes(me.characterId) ? 'Rolling…' : 'Roll initiative'}</button></footer>
                        </div></div>
                        <div className="initiative-preview-battle-footer" role="status">{complete ? 'Everyone is ready. Let the battle begin.' : rolling.length ? `${entries.filter(entry => rolling.includes(entry.characterId)).map(entry => entry.name).join(' and ')} rolling…` : `${entries.filter(entry => !entry.result).length} still to roll · Everyone can roll together`}</div>
                    </div>
                </div>
                <div className="initiative-lab-design-note"><span>0{CONCEPTS.indexOf(concept) + 1}</span><div><h2>{concept.title}</h2><p>{concept.note}</p></div></div>
            </section>
        </div>
    </main>;
}
