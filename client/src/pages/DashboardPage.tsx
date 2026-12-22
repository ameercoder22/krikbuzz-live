import { useMemo, useState } from 'react';
import {
  getActiveInningsScore,
  getBallChipInfo,
  getMatchStatusSummary,
  getTeamCode,
  getTeamInningsScore,
} from '../lib/cricket';
import type { SerializedBall, SerializedMatch } from '../types/api';
import { BallChip, StatusBadge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { InputField } from '../components/ui/InputField';
import { EmptyState, ErrorBanner, LoadingSkeleton } from '../components/ui/States';

interface DashboardPageProps {
  matches: SerializedMatch[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onOpenMatch: (matchId: string) => void;
  liveBalls?: SerializedBall[];
}

function getBadgeVariant(status: SerializedMatch['status']) {
  if (status === 'completed') return 'completed';
  if (status === 'innings_break') return 'innings_break';
  return 'live';
}

export function DashboardPage({
  matches,
  loading,
  error,
  onRetry,
  onOpenMatch,
  liveBalls = [],
}: DashboardPageProps) {
  const [searchQuery, setSearchQuery] = useState('');

  const filteredMatches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return matches;
    return matches.filter(
      (m) =>
        m.title.toLowerCase().includes(q) ||
        m.teamA.toLowerCase().includes(q) ||
        m.teamB.toLowerCase().includes(q) ||
        m.id.toLowerCase().includes(q)
    );
  }, [matches, searchQuery]);

  const liveCount = useMemo(
    () => matches.filter((m) => m.status === 'live').length,
    [matches]
  );

  const featured = filteredMatches[0] ?? null;
  const secondaryMatches = filteredMatches.slice(1);

  const recentBalls = useMemo(() => {
    if (!featured || liveBalls.length === 0) return [];
    return liveBalls
      .filter((b) => b.matchId === featured.id && b.cycle === featured.cycle)
      .slice(-6);
  }, [featured, liveBalls]);

  return (
    <div className="flex flex-col gap-6 md:gap-section">
      {/* Top Header Bar */}
      <header className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-outline-variant/40">
        <div className="flex flex-col gap-1">
          <h1 className="font-headline text-headline-lg-mobile md:text-headline-lg text-on-surface">
            Match Broadcast Hub
          </h1>
          <p className="font-body text-body-md text-on-surface-variant">
            Real-time cricket scores backed by live ball-by-ball telemetry
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 w-full sm:w-auto">
          <div className="w-full sm:w-64">
            <InputField
              id="dashboard-search"
              label="Search matches"
              hideLabel
              type="search"
              enterKeyHint="search"
              leadingIcon="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search teams or match title..."
              className="py-2 bg-surface-container-low border-outline-variant/50"
            />
          </div>
          {!loading && !error && liveCount > 0 ? (
            <span
              role="status"
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-surface-container-high border border-primary/40 text-primary shrink-0"
            >
              <span className="w-2 h-2 rounded-full bg-primary" aria-hidden="true" />
              <span className="font-mono text-mono-sm uppercase tabular-nums whitespace-nowrap">
                {liveCount} LIVE
              </span>
            </span>
          ) : null}
        </div>
      </header>

      {/* Error State */}
      {error ? (
        <ErrorBanner title="Could not load matches" message={error} onRetry={onRetry} />
      ) : null}

      {/* Loading Skeleton */}
      {loading ? (
        <div className="flex flex-col gap-4" aria-busy="true">
          <LoadingSkeleton className="h-64 w-full" label="Loading featured match" />
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <LoadingSkeleton className="h-40 w-full" label="Loading match summary" />
            <LoadingSkeleton className="h-40 w-full" label="Loading match summary" />
          </div>
        </div>
      ) : null}

      {/* Empty State */}
      {!loading && !error && filteredMatches.length === 0 ? (
        <EmptyState
          icon={searchQuery.trim() ? 'search_off' : 'sports_cricket'}
          title={searchQuery.trim() ? 'No matching fixtures' : 'No matches available'}
          description={
            searchQuery.trim()
              ? `No matches found for "${searchQuery.trim()}". Try clearing your search.`
              : 'Matches will appear here as soon as the server provides active fixtures.'
          }
          actionLabel={searchQuery.trim() ? 'Clear Search' : 'Refresh'}
          onAction={searchQuery.trim() ? () => setSearchQuery('') : onRetry}
        />
      ) : null}

      {/* Featured Match */}
      {!loading && featured ? (
        <section aria-labelledby="featured-heading" className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2
              id="featured-heading"
              className="font-headline text-headline-md text-on-surface"
            >
              Featured Match
            </h2>
            <span className="font-mono text-mono-sm text-on-surface-variant tabular-nums">
              CYCLE {featured.cycle} · SEQ #{featured.seq}
            </span>
          </div>

          <Card variant="action" active className="flex flex-col gap-6">
            <header className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <StatusBadge variant={getBadgeVariant(featured.status)} />
                <span className="font-label text-label-lg text-on-surface-variant truncate">
                  {featured.title}
                </span>
              </div>
              {featured.target !== null ? (
                <span className="font-mono text-mono-md text-secondary tabular-nums shrink-0">
                  TARGET {featured.target}
                </span>
              ) : (
                <span className="font-mono text-mono-sm text-on-surface-variant shrink-0">
                  1ST INNINGS
                </span>
              )}
            </header>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 lg:gap-6 items-center">
              {[featured.battingTeam, featured.bowlingTeam].map((teamName, idx) => {
                const isBatting = idx === 0;
                const info = getTeamInningsScore(featured, teamName);
                const code = getTeamCode(teamName);

                return (
                  <div
                    key={teamName}
                    className={`contents`}
                  >
                    {idx === 1 ? (
                      <div className="lg:col-span-2 flex flex-row lg:flex-col items-center justify-center gap-3 lg:gap-1 text-center">
                        <span className="font-mono text-mono-sm text-on-surface-variant tabular-nums">
                          CRR {getActiveInningsScore(featured).runRate.toFixed(2)}
                        </span>
                        <span className="font-mono text-mono-md text-tertiary tabular-nums">
                          OV {getActiveInningsScore(featured).oversDisplay}
                        </span>
                      </div>
                    ) : null}

                    <div
                      className={`lg:col-span-5 flex items-center justify-between gap-4 bg-surface-container rounded-md p-4 border ${
                        isBatting ? 'border-primary/30' : 'border-outline-variant/40'
                      }`}
                    >
                      <div className="flex items-center gap-3.5 min-w-0">
                        <div
                          className={`w-12 h-12 rounded-md flex items-center justify-center shrink-0 font-mono text-mono-md ${
                            isBatting
                              ? 'bg-secondary-container text-on-secondary-container'
                              : 'bg-tertiary-container text-on-tertiary-container'
                          }`}
                        >
                          {code}
                        </div>
                        <div className="flex flex-col min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-headline text-headline-md text-on-surface truncate">
                              {teamName}
                            </span>
                            {isBatting && featured.status === 'live' ? (
                              <span
                                className="w-2 h-2 rounded-full bg-primary shrink-0"
                                aria-label="Currently batting"
                              />
                            ) : null}
                          </div>
                          <span className="font-mono text-mono-sm text-on-surface-variant">
                            {code} · {info.hasBatted ? `${info.inningsNumber === 1 ? '1ST' : '2ND'} INNINGS` : 'YET TO BAT'}
                          </span>
                        </div>
                      </div>

                      <div className="flex flex-col items-end shrink-0">
                        {info.hasBatted ? (
                          <>
                            <span
                              className={`tabular-nums ${
                                isBatting
                                  ? 'font-display text-display-md-mobile md:text-display-md text-on-surface'
                                  : 'font-headline text-headline-lg-mobile md:text-headline-lg text-on-surface-variant'
                              }`}
                            >
                              {info.score.runs}/{info.score.wickets}
                            </span>
                            <span
                              className={`font-mono text-mono-md tabular-nums ${
                                isBatting ? 'text-primary' : 'text-on-surface-variant'
                              }`}
                            >
                              {info.score.oversDisplay} ov
                            </span>
                          </>
                        ) : (
                          <span className="font-mono text-mono-md text-on-surface-variant">
                            —
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            <footer className="pt-4 border-t border-outline-variant/40 flex flex-wrap items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-3 min-w-0">
                <span className="font-title text-title-md text-primary">
                  {getMatchStatusSummary(featured)}
                </span>
                {recentBalls.length > 0 ? (
                  <div className="flex items-center gap-1.5" aria-label="Recent deliveries">
                    <span className="font-mono text-mono-sm text-on-surface-variant mr-1">
                      Recent:
                    </span>
                    {recentBalls.map((ball) => {
                      const chip = getBallChipInfo(ball);
                      return (
                        <BallChip
                          key={ball.seq}
                          size="sm"
                          label={chip.label}
                          variant={chip.variant}
                          ariaLabel={chip.ariaLabel}
                        />
                      );
                    })}
                  </div>
                ) : null}
              </div>

              <Button
                variant="with-icon"
                icon="bolt"
                onClick={() => onOpenMatch(featured.id)}
                className="w-full sm:w-auto"
              >
                Open Match Centre
              </Button>
            </footer>
          </Card>
        </section>
      ) : null}

      {/* Additional Real Matches (only rendered if backend returns > 1 match) */}
      {!loading && secondaryMatches.length > 0 ? (
        <section aria-labelledby="more-matches-heading" className="flex flex-col gap-4">
          <h2 id="more-matches-heading" className="font-headline text-headline-md text-on-surface">
            More Matches
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5 items-stretch">
            {secondaryMatches.map((m) => {
              const battingInfo = getTeamInningsScore(m, m.battingTeam);
              const bowlingInfo = getTeamInningsScore(m, m.bowlingTeam);
              return (
                <a
                  key={m.id}
                  href={`/matches/${encodeURIComponent(m.id)}`}
                  onClick={(e) => {
                    if (
                      e.defaultPrevented ||
                      e.metaKey ||
                      e.ctrlKey ||
                      e.shiftKey ||
                      e.altKey ||
                      e.button !== 0
                    ) {
                      return;
                    }
                    e.preventDefault();
                    onOpenMatch(m.id);
                  }}
                  className="h-full bg-surface-container rounded-md border border-outline-variant/40 hover:border-primary/60 p-5 flex flex-col justify-between gap-4 transition-colors duration-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <header className="flex items-center justify-between gap-2">
                    <span className="font-label text-label-sm text-on-surface-variant truncate">
                      {m.title}
                    </span>
                    <StatusBadge variant={getBadgeVariant(m.status)} compact />
                  </header>

                  <div className="flex flex-col gap-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-8 h-8 rounded bg-surface-container-highest text-on-surface flex items-center justify-center font-mono text-mono-sm shrink-0">
                          {getTeamCode(m.battingTeam)}
                        </div>
                        <span className="font-title text-title-lg text-on-surface truncate">
                          {m.battingTeam}
                        </span>
                      </div>
                      <div className="flex items-baseline gap-2 shrink-0">
                        <span className="font-headline text-headline-md text-on-surface tabular-nums">
                          {battingInfo.score.runs}/{battingInfo.score.wickets}
                        </span>
                        <span className="font-mono text-mono-sm text-primary tabular-nums">
                          ({battingInfo.score.oversDisplay})
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-8 h-8 rounded bg-surface-container-highest text-on-surface-variant flex items-center justify-center font-mono text-mono-sm shrink-0">
                          {getTeamCode(m.bowlingTeam)}
                        </div>
                        <span className="font-title text-title-lg text-on-surface-variant truncate">
                          {m.bowlingTeam}
                        </span>
                      </div>
                      <div className="flex items-baseline gap-2 shrink-0">
                        {bowlingInfo.hasBatted ? (
                          <>
                            <span className="font-title text-title-lg text-on-surface-variant tabular-nums">
                              {bowlingInfo.score.runs}/{bowlingInfo.score.wickets}
                            </span>
                            <span className="font-mono text-mono-sm text-on-surface-variant tabular-nums">
                              ({bowlingInfo.score.oversDisplay})
                            </span>
                          </>
                        ) : (
                          <span className="font-mono text-mono-sm text-on-surface-variant">
                            Yet to bat
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <p className="font-body text-body-md text-primary pt-3 border-t border-outline-variant/30">
                    {getMatchStatusSummary(m)}
                  </p>
                </a>
              );
            })}
          </div>
        </section>
      ) : null}
    </div>
  );
}
