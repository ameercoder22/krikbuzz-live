import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useAuth, type AuthModalMode } from '../../context/AuthContext';
import { ApiError } from '../../lib/api';
import { Button } from '../ui/Button';
import { InputField } from '../ui/InputField';
import { Tabs } from '../ui/Tabs';

const AUTH_TABS = [
  { id: 'login', label: 'Log In' },
  { id: 'signup', label: 'Sign Up' },
];

export function AuthModal() {
  const { modalOpen, modalMode, setModalMode, closeAuthModal, login, signup } = useAuth();
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (modalOpen) {
      setErrorMessage(null);
      if (!dialog.open) {
        if (typeof dialog.showModal === 'function') {
          dialog.showModal();
        } else {
          dialog.setAttribute('open', '');
        }
        const initialFieldId = modalMode === 'signup' ? 'auth-name' : 'auth-email';
        dialog.querySelector<HTMLInputElement>(`#${initialFieldId}`)?.focus();
      }
    } else if (dialog.open) {
      if (typeof dialog.close === 'function') {
        dialog.close();
      } else {
        dialog.removeAttribute('open');
      }
    }
  }, [modalOpen]);

  // Light-dismiss fallback for browsers without <dialog closedby="any">
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;

    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };

    let pressedOutside = false;
    const onPointerDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e) && dialog.open) {
        dialog.close();
      }
    };

    dialog.addEventListener('pointerdown', onPointerDown);
    dialog.addEventListener('pointerup', onPointerUp);
    return () => {
      dialog.removeEventListener('pointerdown', onPointerDown);
      dialog.removeEventListener('pointerup', onPointerUp);
    };
  }, []);

  function handleModeChange(next: string) {
    setModalMode(next as AuthModalMode);
    setErrorMessage(null);
  }

  function handleDialogClose() {
    const dialog = dialogRef.current;
    if (dialog) {
      dialog.returnValue = '';
    }
    setErrorMessage(null);
    closeAuthModal();
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setErrorMessage(null);

    const trimmedEmail = email.trim();
    const trimmedName = name.trim();

    if (modalMode === 'signup' && trimmedName.length === 0) {
      setErrorMessage('Name is required.');
      return;
    }
    if (!trimmedEmail) {
      setErrorMessage('Email address is required.');
      return;
    }
    if (modalMode === 'signup' && password.length < 6) {
      setErrorMessage('Password must be at least 6 characters.');
      return;
    }
    if (!password) {
      setErrorMessage('Password is required.');
      return;
    }

    setSubmitting(true);
    try {
      if (modalMode === 'login') {
        await login(trimmedEmail, password);
      } else {
        await signup(trimmedName, trimmedEmail, password);
      }
      setName('');
      setEmail('');
      setPassword('');
      setShowPassword(false);
    } catch (err) {
      if (err instanceof ApiError) {
        setErrorMessage(err.message);
      } else {
        setErrorMessage('Unable to complete request. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="auth-dialog-title"
      onClose={handleDialogClose}
      {...({ closedby: 'any' } as Record<string, string>)}
      className="w-full max-w-md rounded-lg bg-surface-container-high text-on-surface border border-outline-variant/50 p-0 backdrop:bg-surface-container-lowest/80"
    >
      <div className="p-6 flex flex-col gap-5">
        <header className="flex items-start justify-between gap-4">
          <div className="flex flex-col gap-1">
            <h1 id="auth-dialog-title" className="font-headline text-headline-md text-on-surface">
              {modalMode === 'login' ? 'Sign in to KRiKBUZZ LIVE' : 'Create your fan account'}
            </h1>
            <p className="font-body text-body-md text-on-surface-variant">
              {modalMode === 'login'
                ? 'Access your account to manage match controls and upcoming fan features.'
                : 'New accounts are created with the fan role.'}
            </p>
          </div>
          <Button
            variant="icon"
            icon="close"
            aria-label="Close sign in dialog"
            onClick={() => dialogRef.current?.close()}
            className="w-9 h-9 shrink-0"
          />
        </header>

        <Tabs
          idPrefix="auth-mode"
          ariaLabel="Authentication mode"
          variant="segmented"
          items={AUTH_TABS}
          activeId={modalMode}
          onChange={handleModeChange}
        />

        <div
          role="tabpanel"
          id={`auth-mode-panel-${modalMode}`}
          aria-labelledby={`auth-mode-tab-${modalMode}`}
          tabIndex={0}
          className="flex flex-col gap-4 focus:outline-none"
        >
          {errorMessage ? (
            <div
              role="alert"
              className="rounded bg-error-container/30 border border-error/50 px-3.5 py-2.5 font-body text-body-md text-error"
            >
              {errorMessage}
            </div>
          ) : null}

          <form onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate={false}>
            {modalMode === 'signup' ? (
              <InputField
                id="auth-name"
                name="name"
                label="Full name"
                type="text"
                autoComplete="name"
                enterKeyHint="next"
                maxLength={80}
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Your display name"
              />
            ) : null}

            <InputField
              id="auth-email"
              name="email"
              label="Email address"
              type="email"
              autoComplete="username"
              spellCheck={false}
              enterKeyHint="next"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
            />

            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="auth-password" className="font-label text-label-lg text-on-surface">
                  Password
                </label>
                <button
                  type="button"
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="font-label text-label-sm text-primary hover:underline rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  {showPassword ? 'Hide password' : 'Show password'}
                </button>
              </div>
              {modalMode === 'signup' ? (
                <span id="auth-password-hint" className="font-body text-label-sm text-on-surface-variant">
                  Must be at least 6 characters.
                </span>
              ) : null}
              <input
                id="auth-password"
                name="password"
                type={showPassword ? 'text' : 'password'}
                autoComplete={modalMode === 'login' ? 'current-password' : 'new-password'}
                enterKeyHint="done"
                minLength={modalMode === 'signup' ? 6 : undefined}
                required
                aria-describedby={modalMode === 'signup' ? 'auth-password-hint' : undefined}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded bg-surface-container-lowest border border-outline-variant text-on-surface placeholder:text-outline font-body text-body-md focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                placeholder={modalMode === 'login' ? 'Enter your password' : 'Create a password'}
              />
            </div>

            <Button
              type="submit"
              variant="primary"
              disabled={submitting}
              className="w-full mt-1"
            >
              {submitting
                ? modalMode === 'login'
                  ? 'Signing in…'
                  : 'Creating account…'
                : modalMode === 'login'
                  ? 'Sign In'
                  : 'Create Account'}
            </Button>
          </form>
        </div>

        <div
          role="tabpanel"
          id={`auth-mode-panel-${modalMode === 'login' ? 'signup' : 'login'}`}
          aria-labelledby={`auth-mode-tab-${modalMode === 'login' ? 'signup' : 'login'}`}
          hidden
        />
      </div>
    </dialog>
  );
}
