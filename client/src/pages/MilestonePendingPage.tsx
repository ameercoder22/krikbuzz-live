import { EmptyState } from '../components/ui/States';

interface MilestonePendingPageProps {
  icon: string;
  title: string;
  milestoneLabel: string;
  description: string;
  onGoToMatch: () => void;
}

export function MilestonePendingPage({
  icon,
  title,
  milestoneLabel,
  description,
  onGoToMatch,
}: MilestonePendingPageProps) {
  return (
    <div className="flex flex-col gap-6">
      <header className="pb-4 border-b border-outline-variant/40 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 className="font-headline text-headline-lg-mobile md:text-headline-lg text-on-surface">
            {title}
          </h1>
          <p className="font-body text-body-md text-on-surface-variant">
            Scheduled for {milestoneLabel}
          </p>
        </div>
        <span className="px-2.5 py-1 rounded-full bg-surface-container-high border border-outline-variant/50 font-mono text-mono-sm text-on-surface-variant uppercase">
          {milestoneLabel}
        </span>
      </header>

      <EmptyState
        icon={icon}
        title={`${title} is not enabled yet`}
        description={description}
        actionLabel="Open Live Match Centre"
        onAction={onGoToMatch}
      />
    </div>
  );
}
