import { AskPanel } from '../components/ask/AskPanel';
import { ChatPanel } from '../components/chat/ChatPanel';
import { Button } from '../components/ui/Button';
import { StatusBadge, type StatusBadgeVariant } from '../components/ui/Badge';
import type { ConnectionStatus } from '../hooks/useMatchSocket';
import type { PublicUser, SerializedChatMessage } from '../types/api';

interface FanChatPageProps {
  matchId: string;
  connectionStatus: ConnectionStatus;
  liveChat: SerializedChatMessage[];
  user: PublicUser | null;
  token: string | null;
  onSignInClick: () => void;
  onGoToMatch: () => void;
}

const BADGES: Record<ConnectionStatus, { variant: StatusBadgeVariant; label: string }> = {
  live: { variant: 'live', label: 'LIVE' },
  replaying: { variant: 'replaying', label: 'SYNCING' },
  connecting: { variant: 'replaying', label: 'CONNECTING' },
  reconnecting: { variant: 'reconnecting', label: 'RECONNECTING' },
  offline: { variant: 'offline', label: 'OFFLINE' },
};

export function FanChatPage({
  matchId,
  connectionStatus,
  liveChat,
  user,
  token,
  onSignInClick,
  onGoToMatch,
}: FanChatPageProps) {
  const badge = BADGES[connectionStatus];
  return (
    <div className="flex flex-col gap-5 md:gap-6">
      <header className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-outline-variant/40">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="font-headline text-headline-lg-mobile md:text-headline-lg text-on-surface">
            Fan Chat & AI
          </h1>
          <StatusBadge variant={badge.variant} label={badge.label} compact />
        </div>
        <Button variant="secondary" onClick={onGoToMatch} className="px-4 py-2 text-label-sm">
          Match Centre
        </Button>
      </header>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 md:gap-6 items-start">
        <div className="lg:col-span-7 min-w-0">
          <ChatPanel
            matchId={matchId}
            connectionStatus={connectionStatus}
            liveChat={liveChat}
            user={user}
            token={token}
            onSignInClick={onSignInClick}
          />
        </div>
        <div className="lg:col-span-5 min-w-0 order-first lg:order-none">
          <AskPanel matchId={matchId} token={token} />
        </div>
      </div>
    </div>
  );
}
