import { useRef, type KeyboardEvent } from 'react';

export interface TabItem {
  id: string;
  label: string;
  icon?: string;
}

interface TabsProps {
  ariaLabel: string;
  items: TabItem[];
  activeId: string;
  onChange: (id: string) => void;
  variant?: 'horizontal' | 'segmented';
  idPrefix: string;
}

export function Tabs({
  ariaLabel,
  items,
  activeId,
  onChange,
  variant = 'horizontal',
  idPrefix,
}: TabsProps) {
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  function handleKeyDown(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex: number | null = null;
    if (e.key === 'ArrowRight') {
      nextIndex = (index + 1) % items.length;
    } else if (e.key === 'ArrowLeft') {
      nextIndex = (index - 1 + items.length) % items.length;
    } else if (e.key === 'Home') {
      nextIndex = 0;
    } else if (e.key === 'End') {
      nextIndex = items.length - 1;
    }

    if (nextIndex !== null) {
      e.preventDefault();
      const targetItem = items[nextIndex];
      onChange(targetItem.id);
      buttonRefs.current[nextIndex]?.focus();
    }
  }

  const listClass =
    variant === 'segmented'
      ? 'inline-flex items-center gap-1 p-1 rounded bg-surface-container-lowest border border-outline-variant/40 w-full sm:w-auto'
      : 'flex items-center gap-1 border-b border-outline-variant/40 overflow-x-auto';

  return (
    <div role="tablist" aria-label={ariaLabel} className={listClass}>
      {items.map((item, index) => {
        const selected = item.id === activeId;
        const tabClass =
          variant === 'segmented'
            ? `flex-1 sm:flex-initial inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-sm font-label text-label-lg whitespace-nowrap transition-colors duration-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                selected
                  ? 'bg-surface-container-high text-primary'
                  : 'text-on-surface-variant hover:text-on-surface'
              }`
            : `inline-flex items-center gap-2 px-4 py-3 border-b-2 font-label text-label-lg whitespace-nowrap transition-colors duration-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset ${
                selected
                  ? 'border-primary text-primary'
                  : 'border-transparent text-on-surface-variant hover:text-on-surface'
              }`;

        return (
          <button
            key={item.id}
            ref={(el) => {
              buttonRefs.current[index] = el;
            }}
            type="button"
            role="tab"
            id={`${idPrefix}-tab-${item.id}`}
            aria-selected={selected}
            aria-controls={`${idPrefix}-panel-${item.id}`}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(item.id)}
            onKeyDown={(e) => handleKeyDown(e, index)}
            className={tabClass}
          >
            {item.icon ? (
              <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                {item.icon}
              </span>
            ) : null}
            <span>{item.label}</span>
          </button>
        );
      })}
    </div>
  );
}
