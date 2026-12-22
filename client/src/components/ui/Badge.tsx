import type { BallChipVariant } from '../../lib/cricket';

export type StatusBadgeVariant =
  | 'live'
  | 'replaying'
  | 'reconnecting'
  | 'offline'
  | 'innings_break'
  | 'completed';

interface StatusBadgeProps {
  variant: StatusBadgeVariant;
  label?: string;
  compact?: boolean;
}

const STATUS_STYLES: Record<StatusBadgeVariant, { container: string; dot: string; text: string }> = {
  live: {
    container: 'bg-primary-container text-on-primary-container',
    dot: 'bg-on-primary-container',
    text: 'LIVE',
  },
  replaying: {
    container: 'bg-secondary-container text-on-secondary-container',
    dot: 'bg-on-secondary-container animate-pulse',
    text: 'SYNCING',
  },
  reconnecting: {
    container: 'bg-tertiary-container text-on-tertiary-container',
    dot: 'bg-on-tertiary-container animate-pulse',
    text: 'RECONNECTING',
  },
  offline: {
    container: 'bg-error-container text-on-error-container',
    dot: 'bg-on-error-container',
    text: 'OFFLINE',
  },
  innings_break: {
    container: 'bg-surface-container-highest text-tertiary border border-tertiary/40',
    dot: 'bg-tertiary',
    text: 'BREAK',
  },
  completed: {
    container: 'bg-surface-container-highest text-on-surface-variant border border-outline-variant/50',
    dot: 'bg-on-surface-variant',
    text: 'FINAL',
  },
};

export function StatusBadge({ variant, label, compact = false }: StatusBadgeProps) {
  const style = STATUS_STYLES[variant];
  return (
    <span
      role="status"
      className={`inline-flex items-center gap-1.5 rounded-full font-label text-label-sm uppercase whitespace-nowrap ${
        compact ? 'px-2 py-0.5' : 'px-2.5 py-1'
      } ${style.container}`}
    >
      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${style.dot}`} aria-hidden="true" />
      <span>{label ?? style.text}</span>
    </span>
  );
}

interface LiveDotProps {
  colorClass?: string;
  label: string;
}

export function LiveDot({ colorClass = 'bg-primary', label }: LiveDotProps) {
  return (
    <span
      role="status"
      aria-label={label}
      className={`inline-block w-2.5 h-2.5 rounded-full shrink-0 ${colorClass}`}
    />
  );
}

const BALL_CHIP_STYLES: Record<BallChipVariant, string> = {
  six: 'bg-primary-container text-on-primary-container',
  four: 'bg-secondary-container text-on-secondary-container',
  wicket: 'bg-error-container text-on-error-container',
  dot: 'bg-surface-container-highest text-on-surface-variant',
  run: 'bg-surface-container-highest text-on-surface',
  extra: 'bg-surface-container-highest text-tertiary border border-tertiary/50',
};

interface BallChipProps {
  label: string;
  variant: BallChipVariant;
  ariaLabel: string;
  size?: 'sm' | 'md';
  muted?: boolean;
}

export function BallChip({ label, variant, ariaLabel, size = 'md', muted = false }: BallChipProps) {
  const sizeClass =
    size === 'sm' ? 'min-w-[28px] h-7 px-1.5 text-mono-sm' : 'min-w-[32px] h-8 px-2 text-mono-md';
  const variantClass = muted && variant === 'run'
    ? 'bg-surface-container-low text-on-surface-variant'
    : BALL_CHIP_STYLES[variant];

  return (
    <span
      className={`inline-flex items-center justify-center rounded-sm font-mono tabular-nums shrink-0 ${sizeClass} ${variantClass}`}
    >
      <span aria-hidden="true">{label}</span>
      <span className="visually-hidden">{ariaLabel}</span>
    </span>
  );
}

export function PendingBallSlot({ index }: { index: number }) {
  return (
    <span
      className="inline-flex items-center justify-center min-w-[32px] h-8 px-2 rounded-sm border border-dashed border-primary/60 text-primary font-mono text-mono-sm shrink-0"
    >
      <span aria-hidden="true">·</span>
      <span className="visually-hidden">Pending legal ball {index}</span>
    </span>
  );
}
