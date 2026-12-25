import { Button } from './Button';

export function LoadingSkeleton({
  className = '',
  label = 'Loading content',
}: {
  className?: string;
  label?: string;
}) {
  return (
    <div
      role="status"
      aria-label={label}
      className={`animate-pulse rounded-md bg-surface-container-high/80 border border-outline-variant/20 ${className}`.trim()}
    />
  );
}

interface EmptyStateProps {
  icon: string;
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}

export function EmptyState({ icon, title, description, actionLabel, onAction }: EmptyStateProps) {
  return (
    <div className="bg-surface-container rounded-md border border-outline-variant/40 p-8 flex flex-col items-center justify-center text-center gap-3">
      <div className="w-11 h-11 rounded-full bg-surface-container-high border border-outline-variant/40 flex items-center justify-center text-on-surface-variant">
        <span className="material-symbols-outlined text-[22px]" aria-hidden="true">
          {icon}
        </span>
      </div>
      <h2 className="font-title text-title-lg text-on-surface">{title}</h2>
      <p className="font-body text-body-md text-on-surface-variant max-w-md">{description}</p>
      {actionLabel && onAction ? (
        <Button variant="secondary" onClick={onAction} className="mt-2">
          {actionLabel}
        </Button>
      ) : null}
    </div>
  );
}

interface ErrorBannerProps {
  title?: string;
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
}

export function ErrorBanner({
  title = 'Unable to load data',
  message,
  onRetry,
  retryLabel = 'Retry',
}: ErrorBannerProps) {
  return (
    <div
      role="alert"
      className="bg-error-container/30 border border-error/50 rounded-md p-4 flex flex-wrap items-center justify-between gap-4"
    >
      <div className="flex items-start gap-3 min-w-0">
        <span
          className="material-symbols-outlined text-[20px] text-error shrink-0 mt-0.5"
          aria-hidden="true"
        >
          error
        </span>
        <div className="flex flex-col gap-0.5 min-w-0">
          <span className="font-title text-label-lg text-on-error-container">{title}</span>
          <span className="font-body text-body-md text-error break-words">{message}</span>
        </div>
      </div>
      {onRetry ? (
        <Button variant="secondary" onClick={onRetry} className="py-2 px-4 shrink-0">
          {retryLabel}
        </Button>
      ) : null}
    </div>
  );
}
