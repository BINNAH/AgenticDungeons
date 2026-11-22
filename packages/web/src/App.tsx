import { lazy, Suspense, useEffect } from 'react';
import { NameGate, Toasts } from './components/shell';
import { ConfirmHost, Spinner } from './components/ui';
import { socket } from './lib/socket';
import { CampaignPage } from './pages/CampaignPage';
import { CharacterPage } from './pages/CharacterPage';
import { HomePage } from './pages/HomePage';
import { NewCharacterPage } from './pages/NewCharacterPage';
import { match, useLocation } from './router';
import { useApp } from './store/app';
import { browserPlayer } from './store/play';

// The play screen (chat, markdown, combat) loads on demand; the lobby stays light.
const PlayPage = lazy(() => import('./pages/PlayPage').then(m => ({ default: m.PlayPage })));

function Loading() {
    return <div className="flex-1 flex items-center justify-center text-dim"><Spinner size={22} /></div>;
}

function Routes() {
    const { path, query } = useLocation();
    let m: Record<string, string> | null;
    if ((m = match('/play/:id', path))) return <Suspense fallback={<Loading />}><PlayPage key={m.id} sessionId={m.id} /></Suspense>;
    if ((m = match('/campaigns/:id', path))) return <CampaignPage key={m.id} id={m.id} />;
    if (match('/characters/new', path)) return <NewCharacterPage campaignId={query.get('campaign')} />;
    if ((m = match('/characters/:id', path))) return <CharacterPage key={m.id} id={m.id} />;
    return <HomePage />;
}

export function App() {
    const loadStatus = useApp(s => s.loadStatus);

    useEffect(() => {
        socket.connect();
        void loadStatus();
        // Phones only allow sound after a tap; use the first one to unlock narration playback.
        const unlock = () => browserPlayer.unlock();
        window.addEventListener('pointerdown', unlock, { once: true });
        window.addEventListener('keydown', unlock, { once: true });
    }, [loadStatus]);

    return (
        <>
            <NameGate>
                <Routes />
            </NameGate>
            <Toasts />
            <ConfirmHost />
        </>
    );
}
