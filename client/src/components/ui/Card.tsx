import type { HTMLAttributes, ReactNode } from 'react';

export type CardVariant = 'elevated' | 'action' | 'interactive';

interface CardProps extends HTMLAttributes<HTMLElement> {
  variant?: CardVariant;
  active?: boolean;
  children: ReactNode;
}

const CARD_CLASSES: Record<CardVariant, string> = {
  elevated: 'bg-surface-container rounded-md border border-outline-variant/40 p-5',
  action: 'bg-surface-container-high rounded-lg border border-outline-variant/50 p-5 md:p-6',
  interactive:
    'bg-surface-container rounded-md border border-outline-variant/40 hover:border-primary/60 hover:bg-surface-container-high p-5 transition-colors duration-state-change ease-state-change',
};

export function Card({
  variant = 'elevated',
  active = false,
  className = '',
  children,
  ...rest
}: CardProps) {
  const activeBorder = active ? 'border-primary/40 ring-1 ring-primary/30' : '';
  return (
    <article
      className={`${CARD_CLASSES[variant]} ${activeBorder} ${className}`.trim()}
      {...rest}
    >
      {children}
    </article>
  );
}
