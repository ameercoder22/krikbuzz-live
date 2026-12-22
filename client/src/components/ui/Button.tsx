import type { ButtonHTMLAttributes, ReactNode } from 'react';

export type ButtonVariant = 'primary' | 'secondary' | 'icon' | 'with-icon';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  icon?: string;
  children?: ReactNode;
}

const BASE_CLASSES =
  'inline-flex items-center justify-center gap-2 transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:bg-surface-container-highest disabled:text-outline disabled:border-transparent disabled:cursor-not-allowed disabled:opacity-60';

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'px-5 py-2.5 rounded bg-primary text-on-primary font-label text-label-lg hover:bg-primary-container hover:text-on-primary-container active:scale-[0.99]',
  'with-icon':
    'px-5 py-2.5 rounded bg-primary text-on-primary font-label text-label-lg hover:bg-primary-container hover:text-on-primary-container active:scale-[0.99]',
  secondary:
    'px-5 py-2.5 rounded bg-surface-container-high text-on-surface border border-outline-variant font-label text-label-lg hover:bg-surface-container-highest',
  icon: 'w-10 h-10 rounded bg-surface-container-high text-on-surface border border-outline-variant/60 hover:bg-surface-container-highest hover:text-primary',
};

export function Button({
  variant = 'primary',
  icon,
  type = 'button',
  className = '',
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={`${BASE_CLASSES} ${VARIANT_CLASSES[variant]} ${className}`.trim()}
      {...rest}
    >
      {icon ? (
        <span
          className={`material-symbols-outlined ${variant === 'icon' ? 'text-[20px]' : 'text-[18px]'}`}
          aria-hidden="true"
        >
          {icon}
        </span>
      ) : null}
      {children}
    </button>
  );
}
