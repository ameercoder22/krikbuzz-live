import type { ReactNode } from 'react';
import type { PublicUser } from '../../types/api';
import { getUserInitials } from '../../lib/cricket';

export type NavRouteId = 'dashboard' | 'match' | 'predictions' | 'leaderboard' | 'chat';

interface NavItem {
  id: NavRouteId;
  label: string;
  mobileLabel: string;
  icon: string;
  href: string;
}

const NAV_ITEMS: NavItem[] = [
  { id: 'dashboard', label: 'Dashboard', mobileLabel: 'Home', icon: 'dashboard', href: '/' },
  {
    id: 'match',
    label: 'Live Match Centre',
    mobileLabel: 'Match',
    icon: 'sports_cricket',
    href: '/matches/demo',
  },
  {
    id: 'predictions',
    label: 'Predictions',
    mobileLabel: 'Predict',
    icon: 'bolt',
    href: '/predictions',
  },
  {
    id: 'leaderboard',
    label: 'Leaderboard',
    mobileLabel: 'Ranks',
    icon: 'leaderboard',
    href: '/leaderboard',
  },
  {
    id: 'chat',
    label: 'Fan Chat & AI',
    mobileLabel: 'Chat',
    icon: 'forum',
    href: '/chat',
  },
];

interface AppShellProps {
  activeRoute: NavRouteId;
  onNavigate: (href: string) => void;
  user: PublicUser | null;
  authLoading?: boolean;
  onSignInClick: () => void;
  onLogoutClick: () => void;
  mobileHeaderTitle?: string;
  liveCount?: number | null;
  children: ReactNode;
}

export function AppShell({
  activeRoute,
  onNavigate,
  user,
  authLoading = false,
  onSignInClick,
  onLogoutClick,
  mobileHeaderTitle,
  liveCount = null,
  children,
}: AppShellProps) {
  function handleNavClick(e: React.MouseEvent<HTMLAnchorElement>, href: string) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
      return;
    }
    e.preventDefault();
    onNavigate(href);
  }

  return (
    <div className="min-h-screen flex flex-col md:flex-row bg-surface text-on-surface">
      <a
        href="#main-content"
        className="visually-hidden fixed top-3 left-3 z-50 px-4 py-2 rounded bg-primary text-on-primary font-label text-label-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-on-surface"
      >
        Skip to main content
      </a>

      {/* Desktop Persistent Left Sidebar (240px) */}
      <aside className="hidden md:flex w-60 shrink-0 min-h-screen bg-surface-container-lowest border-r border-outline-variant/40 flex-col justify-between p-5 sticky top-0 h-screen">
        <div className="flex flex-col gap-8">
          <a
            href="/"
            onClick={(e) => handleNavClick(e, '/')}
            className="flex items-center gap-3 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <div className="w-9 h-9 rounded bg-primary-container text-on-primary-container flex items-center justify-center shrink-0">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path d="M13 2L4 14h7l-1 8 9-12h-7l1-8z" fill="currentColor" />
              </svg>
            </div>
            <div className="flex flex-col leading-tight">
              <span className="font-headline text-title-lg text-on-surface tracking-tight">
                KRiKBUZZ
              </span>
              <span className="font-mono text-mono-sm text-primary uppercase">LIVE</span>
            </div>
          </a>

          <nav aria-label="Primary" className="flex flex-col gap-1.5">
            {NAV_ITEMS.map((item) => {
              const isActive = item.id === activeRoute;
              return (
                <a
                  key={item.id}
                  href={item.href}
                  aria-current={isActive ? 'page' : undefined}
                  onClick={(e) => handleNavClick(e, item.href)}
                  className={`flex items-center gap-3 px-3.5 py-2.5 rounded transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                    isActive
                      ? 'bg-surface-container-high text-primary border border-primary/30'
                      : 'text-on-surface-variant border border-transparent hover:text-on-surface hover:bg-surface-container'
                  }`}
                >
                  <span className="material-symbols-outlined text-[20px]" aria-hidden="true">
                    {item.icon}
                  </span>
                  <span className="font-label text-label-lg">{item.label}</span>
                </a>
              );
            })}
          </nav>
        </div>

        {/* Account Footer */}
        <div className="pt-5 border-t border-outline-variant/40 flex flex-col gap-2.5">
          {authLoading ? (
            <div
              role="status"
              aria-label="Checking session"
              className="h-14 rounded bg-surface-container animate-pulse border border-outline-variant/20"
            />
          ) : user ? (
            <div className="flex flex-col gap-2.5 p-2.5 rounded bg-surface-container border border-outline-variant/30">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-full bg-primary/20 text-primary border border-primary/40 flex items-center justify-center shrink-0 font-headline text-label-lg">
                  {getUserInitials(user.name)}
                </div>
                <div className="flex flex-col min-w-0">
                  <span className="font-title text-label-lg text-on-surface truncate">
                    {user.name}
                  </span>
                  <span className="font-mono text-mono-sm text-primary uppercase">
                    {user.role}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={onLogoutClick}
                className="w-full py-1.5 px-3 rounded-sm bg-surface-container-high border border-outline-variant/40 text-on-surface-variant hover:text-on-surface hover:border-outline font-label text-label-sm transition-colors duration-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                Sign Out
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={onSignInClick}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded bg-primary text-on-primary font-label text-label-lg hover:bg-primary-container hover:text-on-primary-container transition-colors duration-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                login
              </span>
              <span>Sign In</span>
            </button>
          )}
        </div>
      </aside>

      {/* Mobile Sticky Top Header */}
      <header className="md:hidden sticky top-0 z-30 bg-surface-container-lowest border-b border-outline-variant/40 px-4 py-3 flex items-center justify-between gap-3">
        <a
          href="/"
          onClick={(e) => handleNavClick(e, '/')}
          className="flex items-center gap-2.5 min-w-0 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <div className="w-8 h-8 rounded bg-primary-container text-on-primary-container flex items-center justify-center shrink-0">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M13 2L4 14h7l-1 8 9-12h-7l1-8z" fill="currentColor" />
            </svg>
          </div>
          {mobileHeaderTitle ? (
            <span className="font-headline text-title-md text-on-surface truncate">
              {mobileHeaderTitle}
            </span>
          ) : (
            <div className="flex items-baseline gap-1.5">
              <span className="font-headline text-title-md text-on-surface">KRiKBUZZ</span>
              <span className="font-mono text-mono-sm text-primary uppercase">LIVE</span>
            </div>
          )}
        </a>

        <div className="flex items-center gap-2 shrink-0">
          {liveCount !== null && liveCount > 0 ? (
            <span className="px-2.5 py-1 rounded-full bg-surface-container border border-primary/40 font-mono text-mono-sm text-primary tabular-nums whitespace-nowrap">
              {liveCount} LIVE
            </span>
          ) : null}
          {user ? (
            <button
              type="button"
              onClick={onLogoutClick}
              aria-label={`Sign out ${user.name}`}
              className="w-8 h-8 rounded-full bg-primary/20 text-primary border border-primary/40 flex items-center justify-center font-headline text-label-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              {getUserInitials(user.name)}
            </button>
          ) : (
            <button
              type="button"
              onClick={onSignInClick}
              className="px-3 py-1.5 rounded bg-primary text-on-primary font-label text-label-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              Sign In
            </button>
          )}
        </div>
      </header>

      {/* Main Workspace */}
      <main
        id="main-content"
        tabIndex={-1}
        className="flex-1 min-w-0 px-4 py-5 pb-24 md:p-page-margin md:pb-page-margin max-w-6xl w-full flex flex-col gap-6 md:gap-section focus:outline-none"
      >
        {children}
      </main>

      {/* Mobile Fixed 5-Column Bottom Navigation */}
      <nav
        aria-label="Mobile"
        className="md:hidden fixed bottom-0 inset-x-0 z-30 bg-surface-container-lowest border-t border-outline-variant/40 px-2 py-2 grid grid-cols-5"
      >
        {NAV_ITEMS.map((item) => {
          const isActive = item.id === activeRoute;
          return (
            <a
              key={item.id}
              href={item.href}
              aria-current={isActive ? 'page' : undefined}
              onClick={(e) => handleNavClick(e, item.href)}
              className={`flex flex-col items-center gap-1 py-1 rounded-sm transition-colors duration-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                isActive ? 'text-primary' : 'text-on-surface-variant'
              }`}
            >
              <span className="material-symbols-outlined text-[20px]" aria-hidden="true">
                {item.icon}
              </span>
              <span className="font-label text-label-sm">{item.mobileLabel}</span>
            </a>
          );
        })}
      </nav>
    </div>
  );
}
