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

const TEAM_COLOR_MAP: Record<string, string> = {
  arsenal: '#EF0107',
  ars: '#EF0107',
  'real madrid': '#FEBE10',
  rma: '#FEBE10',
  liverpool: '#C8102E',
  liv: '#C8102E',
  'manchester city': '#6CABDD',
  'man city': '#6CABDD',
  mci: '#6CABDD',
  barcelona: '#A50044',
  'fc barcelona': '#A50044',
  bar: '#A50044',
  'inter milan': '#0068A8',
  inter: '#0068A8',
  int: '#0068A8',
  'bayern munich': '#DC052D',
  bayern: '#DC052D',
  bay: '#DC052D',
  'atlético madrid': '#CB3524',
  'atletico madrid': '#CB3524',
  atlético: '#CB3524',
  atm: '#CB3524',
  'ac milan': '#FB090B',
  milan: '#FB090B',
  mil: '#FB090B',
  napoli: '#12A0D7',
  nap: '#12A0D7',
  juventus: '#E2E8F0',
  juv: '#E2E8F0',
  'borussia dortmund': '#FDE100',
  dortmund: '#FDE100',
  bvb: '#FDE100',
  'bayer leverkusen': '#E32221',
  leverkusen: '#E32221',
  b04: '#E32221',
  chelsea: '#034694',
  che: '#034694',
  'manchester united': '#DA291C',
  mun: '#DA291C',
  tottenham: '#132257',
  tot: '#132257',
  psg: '#004170',
  'paris saint-germain': '#004170',
};

/** Return authentic club accent color for crests and probability bars. */
export function getTeamAccentColor(
  name: string,
  shortName?: string | null,
  fallback = '#10B981',
): string {
  const keys = [name, shortName ?? '']
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean);
  for (const k of keys) {
    if (TEAM_COLOR_MAP[k]) return TEAM_COLOR_MAP[k];
  }
  const src = keys[0] ?? 'club';
  let hash = 0;
  for (let i = 0; i < src.length; i += 1) {
    hash = (hash * 31 + src.charCodeAt(i)) % 360;
  }
  return fallback || `hsl(${hash}, 68%, 52%)`;
}

/** Format a local YYYY-MM-DD date string shifted by offsetDays (-1, 0, +1). */
export function getDateKeyWithOffset(offsetDays: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** Format short calendar label e.g. "Dec 14" for date selector tabs. */
export function formatShortCalendarDate(offsetDays: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}
