import { useId, type InputHTMLAttributes } from 'react';

interface InputFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'id'> {
  id?: string;
  label: string;
  hideLabel?: boolean;
  hint?: string;
  error?: string;
  leadingIcon?: string;
}

export function InputField({
  id: providedId,
  label,
  hideLabel = false,
  hint,
  error,
  leadingIcon,
  className = '',
  ...rest
}: InputFieldProps) {
  const generatedId = useId();
  const inputId = providedId ?? generatedId;
  const hintId = hint ? `${inputId}-hint` : undefined;
  const errorId = error ? `${inputId}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;

  return (
    <div className="flex flex-col gap-1.5 w-full">
      <label
        htmlFor={inputId}
        className={hideLabel ? 'visually-hidden' : 'font-label text-label-lg text-on-surface'}
      >
        {label}
      </label>
      {hint ? (
        <span id={hintId} className="font-body text-label-sm text-on-surface-variant">
          {hint}
        </span>
      ) : null}
      <div className="relative flex items-center">
        {leadingIcon ? (
          <span
            className="material-symbols-outlined text-[18px] text-on-surface-variant absolute left-3 pointer-events-none"
            aria-hidden="true"
          >
            {leadingIcon}
          </span>
        ) : null}
        <input
          id={inputId}
          aria-describedby={describedBy}
          aria-invalid={error ? true : undefined}
          className={`w-full py-2.5 rounded bg-surface-container-lowest border text-on-surface placeholder:text-outline font-body text-body-md focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none ${
            leadingIcon ? 'pl-10 pr-3.5' : 'px-3.5'
          } ${error ? 'border-error' : 'border-outline-variant'} ${className}`.trim()}
          {...rest}
        />
      </div>
      {error ? (
        <span id={errorId} role="alert" className="font-body text-label-sm text-error">
          {error}
        </span>
      ) : null}
    </div>
  );
}
