/**
 * Live-play wrapper around LobbyInviteModal that reads the active session
 * path and campaign name from the play store.
 */
import { LobbyInviteModal } from '../components/InviteModal';
import { usePlay } from '../store/play';

export {
    InviteModalContent,
    LobbyInviteModal,
    QrCodeSvg,
    resolveInviteUrls,
    type InviteAddressEntry,
    type ResolvedInviteUrls,
} from '../components/InviteModal';

export function InviteModal({ onClose, targetPath, campaignName: campaignNameProp, title, description }: {
    onClose: () => void;
    targetPath?: string;
    campaignName?: string;
    title?: string;
    description?: string;
}) {
    const sessionId = usePlay(s => s.sessionId);
    const playCampaignName = usePlay(s => s.campaignName);

    const resolvedPath = targetPath
        ?? (sessionId
            ? `/play/${sessionId}`
            : (typeof window !== 'undefined' ? window.location.pathname : '/'));
    const campaignName = campaignNameProp !== undefined ? campaignNameProp : (playCampaignName || undefined);

    return (
        <LobbyInviteModal
            onClose={onClose}
            targetPath={resolvedPath}
            campaignName={campaignName}
            title={title ?? 'Invite to table'}
            description={description}
        />
    );
}
