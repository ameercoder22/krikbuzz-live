import type { InningsScore, SerializedBall, SerializedMatch } from '../types/api';

const TEAM_CODE_MAP: Record<string, string> = {
  india: 'IND',
  australia: 'AUS',
  england: 'ENG',
  'south africa': 'SA',
  'new zealand': 'NZ',
  pakistan: 'PAK',
  'sri lanka': 'SL',
  'west indies': 'WI',
  bangladesh: 'BAN',
  afghanistan: 'AFG',
};

export function getTeamCode(teamName: string): string {
  const normalized = teamName.trim().toLowerCase();
  if (TEAM_CODE_MAP[normalized]) {
    return TEAM_CODE_MAP[normalized];
  }
  const lettersOnly = teamName.replace(/[^a-zA-Z]/g, '').toUpperCase();
  return lettersOnly.slice(0, 3) || 'TM';
}

export function getUserInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function formatOversFromLegalBalls(legalBalls: number): string {
  const safe = Math.max(0, Math.floor(legalBalls));
  return `${Math.floor(safe / 6)}.${safe % 6}`;
}

export function formatStrikeRate(runs: number, balls: number): string {
  if (balls <= 0) return '—';
  return ((runs * 100) / balls).toFixed(1);
}

export function formatEconomy(runsConceded: number, legalBalls: number): string {
  if (legalBalls <= 0) return '—';
  return ((runsConceded * 6) / legalBalls).toFixed(2);
}

export function getActiveInningsScore(match: SerializedMatch): InningsScore {
  return match.innings === 1 ? match.innings1 : match.innings2;
}

export function getTeamInningsScore(
  match: SerializedMatch,
  teamName: string
): { score: InningsScore; inningsNumber: 1 | 2; hasBatted: boolean } {
  // Team currently batting in innings 1 -> teamA/battingTeam is innings1; bowlingTeam hasn't batted yet
  if (match.innings === 1) {
    if (teamName === match.battingTeam) {
      return { score: match.innings1, inningsNumber: 1, hasBatted: true };
    }
    return { score: match.innings2, inningsNumber: 2, hasBatted: false };
  }
  // In innings 2, battingTeam is innings2 and bowlingTeam is innings1
  if (teamName === match.battingTeam) {
    return { score: match.innings2, inningsNumber: 2, hasBatted: true };
  }
  return { score: match.innings1, inningsNumber: 1, hasBatted: true };
}

export function getMatchStatusSummary(match: SerializedMatch): string {
  if (match.status === 'completed') {
    if (match.target !== null) {
      if (match.innings2.runs >= match.target) {
        const wicketsLeft = Math.max(0, 10 - match.innings2.wickets);
        return `${match.battingTeam} won by ${wicketsLeft} wicket${wicketsLeft === 1 ? '' : 's'}`;
      }
      const margin = match.target - 1 - match.innings2.runs;
      if (margin > 0) {
        return `${match.bowlingTeam} won by ${margin} run${margin === 1 ? '' : 's'}`;
      }
      return 'Match tied';
    }
    return 'Match completed';
  }

  if (match.status === 'innings_break') {
    if (match.target !== null) {
      return `Innings break · Target ${match.target}`;
    }
    return 'Innings break';
  }

  if (match.innings === 2 && match.target !== null) {
    const needed = Math.max(0, match.target - match.innings2.runs);
    if (needed === 0) {
      return `${match.battingTeam} reached target`;
    }
    return `${match.battingTeam} need ${needed} run${needed === 1 ? '' : 's'}`;
  }

  return '1st Innings in progress';
}

export type BallChipVariant = 'six' | 'four' | 'wicket' | 'dot' | 'run' | 'extra';

export function getBallChipInfo(ball: SerializedBall): {
  label: string;
  variant: BallChipVariant;
  ariaLabel: string;
} {
  const totalRuns = ball.batterRuns + ball.extraRuns;

  if (ball.wicket) {
    const kind = ball.wicketKind ? ` (${ball.wicketKind})` : '';
    return {
      label: 'W',
      variant: 'wicket',
      ariaLabel: `Over ${ball.over}.${ball.ballInOver}: Wicket${kind}`,
    };
  }

  if (ball.extraType === 'wide') {
    const label = ball.extraRuns > 1 ? `${ball.extraRuns}Wd` : 'Wd';
    return {
      label,
      variant: 'extra',
      ariaLabel: `Over ${ball.over}.${ball.ballInOver}: Wide, ${totalRuns} run${totalRuns === 1 ? '' : 's'}`,
    };
  }

  if (ball.extraType === 'noball') {
    const label = totalRuns > 1 ? `${totalRuns}Nb` : 'Nb';
    return {
      label,
      variant: 'extra',
      ariaLabel: `Over ${ball.over}.${ball.ballInOver}: No ball, ${totalRuns} run${totalRuns === 1 ? '' : 's'}`,
    };
  }

  if (ball.extraType === 'bye') {
    return {
      label: `${ball.extraRuns}B`,
      variant: 'extra',
      ariaLabel: `Over ${ball.over}.${ball.ballInOver}: ${ball.extraRuns} bye${ball.extraRuns === 1 ? '' : 's'}`,
    };
  }

  if (ball.extraType === 'legbye') {
    return {
      label: `${ball.extraRuns}Lb`,
      variant: 'extra',
      ariaLabel: `Over ${ball.over}.${ball.ballInOver}: ${ball.extraRuns} leg bye${ball.extraRuns === 1 ? '' : 's'}`,
    };
  }

  if (ball.batterRuns === 6) {
    return {
      label: '6',
      variant: 'six',
      ariaLabel: `Over ${ball.over}.${ball.ballInOver}: Six`,
    };
  }

  if (ball.batterRuns === 4) {
    return {
      label: '4',
      variant: 'four',
      ariaLabel: `Over ${ball.over}.${ball.ballInOver}: Four`,
    };
  }

  if (totalRuns === 0) {
    return {
      label: '0',
      variant: 'dot',
      ariaLabel: `Over ${ball.over}.${ball.ballInOver}: Dot ball`,
    };
  }

  return {
    label: String(totalRuns),
    variant: 'run',
    ariaLabel: `Over ${ball.over}.${ball.ballInOver}: ${totalRuns} run${totalRuns === 1 ? '' : 's'}`,
  };
}

export function formatFactualDelivery(ball: SerializedBall): string {
  const prefix = `${ball.bowler} to ${ball.batter}`;
  const totalRuns = ball.batterRuns + ball.extraRuns;

  if (ball.wicket) {
    const kind = ball.wicketKind ? ` (${ball.wicketKind})` : '';
    const extraText = totalRuns > 0 ? `, ${totalRuns} run${totalRuns === 1 ? '' : 's'}` : '';
    return `${prefix}, WICKET${kind}${extraText}.`;
  }

  if (ball.extraType === 'wide') {
    return `${prefix}, wide, ${totalRuns} run${totalRuns === 1 ? '' : 's'}.`;
  }
  if (ball.extraType === 'noball') {
    return `${prefix}, no ball, ${totalRuns} run${totalRuns === 1 ? '' : 's'}.`;
  }
  if (ball.extraType === 'bye') {
    return `${prefix}, ${ball.extraRuns} bye${ball.extraRuns === 1 ? '' : 's'}.`;
  }
  if (ball.extraType === 'legbye') {
    return `${prefix}, ${ball.extraRuns} leg bye${ball.extraRuns === 1 ? '' : 's'}.`;
  }
  if (ball.batterRuns === 6) {
    return `${prefix}, SIX.`;
  }
  if (ball.batterRuns === 4) {
    return `${prefix}, FOUR.`;
  }
  if (totalRuns === 0) {
    return `${prefix}, no run.`;
  }
  return `${prefix}, ${totalRuns} run${totalRuns === 1 ? '' : 's'}.`;
}
