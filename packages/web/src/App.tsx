import { lazy, Suspense, useEffect } from 'react';
import { Toasts } from './components/shell';
import { ServerControlHost } from './components/ServerControl';
import { SettingsHost } from './components/SettingsModal';
import { ConfirmHost, Spinner } from './components/ui';
import { socket } from './lib/socket';
import { CampaignPage } from './pages/CampaignPage';
import { CampaignsPage } from './pages/CampaignsPage';
import { CharacterPage } from './pages/CharacterPage';
import { ChooseCharacterPage } from './pages/ChooseCharacterPage';
import { NewCharacterPage } from './pages/NewCharacterPage';
import { match, useLocation } from './router';
import { useApp } from './store/app';
import { browserPlayer } from './store/play';

// The play screen (chat, markdown, combat) loads on demand; the lobby stays light.
const PlayPage = lazy(() => import('./pages/PlayPage').then(m => ({ default: m.PlayPage })));
const DiceRollPage = lazy(() => import('./pages/DiceRollPage').then(m => ({ default: m.DiceRollPage })));

function Loading() {
    return <div className="flex-1 flex items-center justify-center text-dim"><Spinner size={22} /></div>;
}

function Routes() {
    const { path, query } = useLocation();
    const me = useApp(s => s.me);
    const meLoading = useApp(s => s.meLoading);
    let m: Record<string, string> | null;
    if (match('/diceroll', path)) return <Suspense fallback={<Loading />}><DiceRollPage /></Suspense>;
    if (match('/characters/new', path)) return <NewCharacterPage campaignId={query.get('campaign')} />;
    if ((m = match('/characters/:id', path))) return <CharacterPage key={m.id} id={m.id} />;
    // Everything past the first screen is played as someone: choose first, then carry on.
    if (path === '/' || (!me && !meLoading)) return <ChooseCharacterPage />;
    if (!me) return <Loading />;
    if ((m = match('/play/:id', path))) return <Suspense fallback={<Loading />}><PlayPage key={`${m.id}:${me.id}`} sessionId={m.id} /></Suspense>;
    if ((m = match('/campaigns/:id', path))) return <CampaignPage key={m.id} id={m.id} />;
    if (match('/campaigns', path)) return <CampaignsPage />;
    return <ChooseCharacterPage />;
}

export function App() {
    const { path } = useLocation();
    const playground = !!match('/diceroll', path);
    const loadStatus = useApp(s => s.loadStatus);
    const loadMe = useApp(s => s.loadMe);

    useEffect(() => {
        // A directly opened dice playground needs no server or player connection.
        if (playground) return;
        socket.connect();
        void loadStatus();
        void loadMe();
        // Phones only allow sound after a tap; use the first one to unlock narration playback.
        const unlock = () => browserPlayer.unlock();
        window.addEventListener('pointerdown', unlock, { once: true });
        window.addEventListener('keydown', unlock, { once: true });
        return () => {
            window.removeEventListener('pointerdown', unlock);
            window.removeEventListener('keydown', unlock);
        };
    }, [loadStatus, loadMe, playground]);

    return (
        <>
            <Routes />
            <Toasts />
            <ConfirmHost />
            {!playground && <SettingsHost />}
            {!playground && <ServerControlHost />}
        </>
    );
}
