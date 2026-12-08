import { lazy, Suspense, useEffect } from 'react';
import { AppShell, Toasts } from './components/shell';
import { ServerControlHost } from './components/ServerControl';
import { SettingsHost } from './components/SettingsModal';
import { StartupGate } from './components/StartupScreen';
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
const InitiativePreviewPage = lazy(() => import('./pages/InitiativePreviewPage').then(m => ({ default: m.InitiativePreviewPage })));

function Loading() {
    return <div className="h-full min-h-48 flex-1 flex items-center justify-center text-dim"><Spinner size={22} /></div>;
}

function Routes() {
    const { path, query } = useLocation();
    const me = useApp(s => s.me);
    const meLoading = useApp(s => s.meLoading);
    let m: Record<string, string> | null;
    if (match('/diceroll', path)) return <Suspense fallback={<Loading />}><DiceRollPage /></Suspense>;
    if (match('/initiative-preview', path)) return <Suspense fallback={<Loading />}><InitiativePreviewPage /></Suspense>;
    // Live play uses its own PlaySurface + SessionSidebar filling the full viewport.
    if (me && (m = match('/play/:id', path))) {
        return <Suspense fallback={<AppShell><Loading /></AppShell>}><PlayPage key={`${m.id}:${me.id}`} sessionId={m.id} /></Suspense>;
    }
    let screen: React.ReactNode;
    if (match('/characters/new', path)) screen = <NewCharacterPage campaignId={query.get('campaign')} />;
    else if ((m = match('/characters/:id', path))) screen = <CharacterPage key={m.id} id={m.id} />;
    // Everything past the first screen is played as someone: choose first, then carry on.
    else if (path === '/' || (!me && !meLoading)) screen = <ChooseCharacterPage />;
    else if (!me) screen = <Loading />;
    else if ((m = match('/campaigns/:id', path))) screen = <CampaignPage key={m.id} id={m.id} />;
    else if (match('/campaigns', path)) screen = <CampaignsPage />;
    else screen = <ChooseCharacterPage />;
    return <AppShell>{screen}</AppShell>;
}

function ReadyApp() {
    const { path } = useLocation();
    const playground = !!match('/diceroll', path) || !!match('/initiative-preview', path);
    const loadMe = useApp(s => s.loadMe);
    const loadCampaigns = useApp(s => s.loadCampaigns);

    useEffect(() => {
        // Directly opened playgrounds need no server or player connection.
        if (playground) return;
        socket.connect();
        void loadMe();
        void loadCampaigns();
        // Phones only allow sound after a tap; use the first one to unlock narration playback.
        const unlock = () => browserPlayer.unlock();
        window.addEventListener('pointerdown', unlock, { once: true });
        window.addEventListener('keydown', unlock, { once: true });
        return () => {
            window.removeEventListener('pointerdown', unlock);
            window.removeEventListener('keydown', unlock);
        };
    }, [loadMe, loadCampaigns, playground]);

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

export function App() {
    const { path } = useLocation();
    if (match('/diceroll', path) || match('/initiative-preview', path)) return <ReadyApp />;
    return <StartupGate><ReadyApp /></StartupGate>;
}
