import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import {
  FINISHED_STATUSES,
  LIVE_STATUSES,
  MatchStatus,
  type MatchStatusType,
} from '@footstats/shared-types';

/** Merge Tailwind utility classes cleanly without conflicts. */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

/** Check whether a match status represents an in-progress fixture. */
export function isLiveMatchStatus(status: MatchStatusType): boolean {
  return LIVE_STATUSES.has(status);
}

/** Check whether a match status represents a completed fixture. */
export function isFinishedMatchStatus(status: MatchStatusType): boolean {
  return FINISHED_STATUSES.has(status);
}

/** Format match minute or status label for broadcast pills. */
export function formatMinute(
  minute: number | null | undefined,
  addedTime?: number | null,
  status?: MatchStatusType,
): string {
  if (status === MatchStatus.HALFTIME) return 'HT';
  if (status === MatchStatus.EXTRA_TIME_HALFTIME) return 'ET HT';
  if (status === MatchStatus.BREAK_TIME) return 'BT';
  if (status === MatchStatus.PENALTY_SHOOTOUT) return 'PEN';
  if (status && FINISHED_STATUSES.has(status)) return status;
  if (status === MatchStatus.SCHEDULED) return 'PRE';
  if (status === MatchStatus.POSTPONED) return 'PST';
  if (status === MatchStatus.CANCELLED) return 'CANC';
  if (minute == null) return status ?? '--';
  if (addedTime && addedTime > 0) {
    return `${minute}+${addedTime}'`;
  }
  return `${minute}'`;
}

/** Normalize probability values (0-1 or 0-100) into integer or rounded percentage. */
export function normalizePercent(value: number | null | undefined): number {
  if (value == null || Number.isNaN(value)) return 0;
  const scaled = value <= 1.0001 ? value * 100 : value;
  return Math.max(0, Math.min(100, scaled));
}

/** Format a probability (0-1 or 0-100) into a display string like "64.2%". */
export function formatPercent(prob: number | null | undefined, decimals = 0): string {
  const normalized = normalizePercent(prob);
  return `${normalized.toFixed(decimals)}%`;
}

/** Derive 2-3 character initials for team crest fallbacks. */
export function getTeamInitials(name: string, shortName?: string | null): string {
  const source = (shortName || name || 'FS').trim();
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length === 1) {
    return parts[0].slice(0, 3).toUpperCase();
  }
  return parts
    .slice(0, 3)
    .map((part) => part[0])
    .join('')
    .toUpperCase();
}

/** Format kickoff timestamp in concise 24h broadcast format. */
export function formatKickoffTime(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '--:--';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}
