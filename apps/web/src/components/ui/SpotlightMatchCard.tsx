'use client';

import Link from 'next/link';
import { ChevronRight, Flame } from 'lucide-react';
import {
  CARD_EVENTS,
  EventType,
  GOAL_EVENTS,
  type MatchSummary,
} from '@footstats/shared-types';
import type { LiveMatchOverlay } from '@/store/useLiveStore';
import { computePoissonWinProbabilities } from '@/lib/api';
import { DEMO_MATCH_XG } from '@/lib/demo-telemetry';
import { RollingNumber } from '@/components/ui/RollingNumber';
import {
  cn,
  formatKickoffTime,
  formatMinute,
  getTeamAccentColor,
  getTeamInitials,
  isFinishedMatchStatus,
  isLiveMatchStatus,
  normalizePercent,
} from '@/lib/utils';

export interface SpotlightMatchCardProps {
  match: MatchSummary;
  competitionName?: string;
  competitionCode?: string | null;
  homeXg?: number | null;
  awayXg?: number | null;
  isGoalFlash?: boolean;
  liveOverlay?: LiveMatchOverlay;
}

function TeamCrest({
  name,
  shortName,
  logoUrl,
  accentColor,
}: {
  name: string;
  shortName: string | null;
  logoUrl: string | null;
  accentColor: string;
}) {
  if (logoUrl) {
    return (
      <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded border border-[#30363D] bg-[#0D1117] p-1">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={logoUrl} alt={name} className="h-full w-full object-contain" />
      </div>
    );
  }

  return (
    <div
      className="flex h-7 w-7 shrink-0 items-center justify-center rounded border border-[#30363D] bg-[#0D1117] font-mono text-[10px] font-bold tracking-tight text-white"
      style={{ borderLeftColor: accentColor, borderLeftWidth: '3px' }}
    >
      {getTeamInitials(name, shortName)}
    </div>
  );
}

export function SpotlightMatchCard({
  match,
  homeXg,
  awayXg,
  isGoalFlash = false,
  liveOverlay,
}: SpotlightMatchCardProps) {
  const status = liveOverlay?.status ?? match.status;
  const minute = liveOverlay?.minute ?? match.minute;
  const addedTime = liveOverlay?.addedTime ?? match.addedTime;
  const homeScore = liveOverlay?.homeScore ?? match.homeScore;
  const awayScore = liveOverlay?.awayScore ?? match.awayScore;

  const homeColor = getTeamAccentColor(match.homeTeam.name, match.homeTeam.shortName, '#10B981');
  const awayColor = getTeamAccentColor(match.awayTeam.name, match.awayTeam.shortName, '#38BDF8');

  const livePred = liveOverlay?.predictions?.live;
  const fallbackPred = computePoissonWinProbabilities(
    1650,
    1600,
    homeScore,
    awayScore,
    minute,
    status,
  );
  const homeProb = normalizePercent(
    livePred?.homeWin ?? match.predictions?.homeWin ?? fallbackPred.homeWin,
  );
  const drawProb = normalizePercent(
    livePred?.draw ?? match.predictions?.draw ?? fallbackPred.draw,
  );
  const awayProb = normalizePercent(
    livePred?.awayWin ?? match.predictions?.awayWin ?? fallbackPred.awayWin,
  );
  const probTotal = Math.max(1, homeProb + drawProb + awayProb);
  const homeWidth = (homeProb / probTotal) * 100;
  const drawWidth = (drawProb / probTotal) * 100;
  const awayWidth = (awayProb / probTotal) * 100;

  const isLive = isLiveMatchStatus(status);
  const isFinished = isFinishedMatchStatus(status);
  const hasStarted = isLive || isFinished;

  // Resolve real xG from live overlay -> explicit prop -> demo match xG -> minute-scaled estimate
  const demoXg = DEMO_MATCH_XG[match.id];
  const elapsedFrac = isFinished
    ? 1
    : isLive
      ? Math.max(0.1, Math.min(1, (minute ?? 45) / 90))
      : 0;
  const resolvedHomeXg =
    liveOverlay?.stats?.home?.xg ??
    homeXg ??
    demoXg?.homeXg ??
    (hasStarted
      ? Number((Math.max(0.18, homeScore * 0.65 + fallbackPred.lambdaHome * elapsedFrac * 0.55)).toFixed(2))
      : null);
  const resolvedAwayXg =
    liveOverlay?.stats?.away?.xg ??
    awayXg ??
    demoXg?.awayXg ??
    (hasStarted
      ? Number((Math.max(0.14, awayScore * 0.65 + fallbackPred.lambdaAway * elapsedFrac * 0.55)).toFixed(2))
      : null);

  const recentEvents =
    liveOverlay?.events && liveOverlay.events.length > 0
      ? liveOverlay.events
      : (match.recentEvents ?? []);
  const latestEvent = recentEvents[recentEvents.length - 1] ?? null;

  const latestEventType = latestEvent?.eventType ?? EventType.KICKOFF;
  const isLatestGoal = latestEvent ? GOAL_EVENTS.has(latestEventType) : false;
  const isLatestCard = latestEvent ? CARD_EVENTS.has(latestEventType) : false;
  const isLatestRed =
    latestEventType === EventType.RED_CARD || latestEventType === EventType.SECOND_YELLOW;

  const homeLabel = match.homeTeam.shortName || match.homeTeam.name;
  const awayLabel = match.awayTeam.shortName || match.awayTeam.name;

  return (
    <Link
      href={`/match/${match.id}`}
      className={cn(
        'group relative flex flex-col justify-between rounded-lg border bg-[#161B22] p-3.5 transition-colors',
        isGoalFlash
          ? 'border-emerald-400 bg-[#15221C]'
          : 'border-[#21262D] hover:border-[#30363D] hover:bg-[#191F27]',
      )}
    >
      {/* Top Row: Match Clock / Status + Live xG Readout */}
      <div className="mb-3 flex items-center justify-between gap-2 border-b border-[#21262D] pb-2">
        <div className="flex items-center gap-2">
          <span
            className={cn(
              'inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 font-mono text-[11px] font-bold tabular-nums',
              isLive
                ? 'bg-emerald-500/15 text-emerald-400'
                : isFinished
                  ? 'bg-[#21262D] text-slate-300'
                  : 'bg-[#0D1117] text-slate-300 border border-[#21262D]',
            )}
          >
            {isLive && <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />}
            {isLive && minute != null ? (
              <span>
                <RollingNumber value={minute} />
                {addedTime > 0 ? `+${addedTime}'` : "'"}
              </span>
            ) : hasStarted ? (
              formatMinute(minute, addedTime, status)
            ) : (
              formatKickoffTime(match.kickoffAt)
            )}
          </span>

          {isGoalFlash && (
            <span className="inline-flex items-center gap-1 rounded bg-amber-400 px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase text-black">
              <Flame className="h-3 w-3" />
              GOAL
            </span>
          )}
        </div>

        {resolvedHomeXg != null && resolvedAwayXg != null ? (
          <span className="font-mono text-[11px] tabular-nums text-slate-400">
            xG{' '}
            <span className="font-semibold text-slate-200">
              {resolvedHomeXg.toFixed(2)} - {resolvedAwayXg.toFixed(2)}
            </span>
          </span>
        ) : (
          <span className="font-mono text-[11px] tabular-nums text-slate-500">
            λ {fallbackPred.lambdaHome.toFixed(2)} - {fallbackPred.lambdaAway.toFixed(2)}
          </span>
        )}
      </div>

      {/* FotMob / SofaScore Stacked Team & Score Rows */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <TeamCrest
              name={match.homeTeam.name}
              shortName={match.homeTeam.shortName}
              logoUrl={match.homeTeam.logoUrl}
              accentColor={homeColor}
            />
            <span
              className={cn(
                'truncate text-sm font-semibold transition-colors',
                hasStarted && homeScore > awayScore
                  ? 'text-white'
                  : 'text-slate-200 group-hover:text-white',
              )}
            >
              {homeLabel}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {hasStarted ? (
              <RollingNumber
                value={homeScore}
                highlightOnChange
                className={cn(
                  'min-w-[1.25rem] text-right font-mono text-base font-bold tabular-nums',
                  homeScore > awayScore ? 'text-white' : 'text-slate-300',
                )}
              />
            ) : (
              <span className="font-mono text-xs tabular-nums text-slate-500">-</span>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <TeamCrest
              name={match.awayTeam.name}
              shortName={match.awayTeam.shortName}
              logoUrl={match.awayTeam.logoUrl}
              accentColor={awayColor}
            />
            <span
              className={cn(
                'truncate text-sm font-semibold transition-colors',
                hasStarted && awayScore > homeScore
                  ? 'text-white'
                  : 'text-slate-200 group-hover:text-white',
              )}
            >
              {awayLabel}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {hasStarted ? (
              <RollingNumber
                value={awayScore}
                highlightOnChange
                className={cn(
                  'min-w-[1.25rem] text-right font-mono text-base font-bold tabular-nums',
                  awayScore > homeScore ? 'text-white' : 'text-slate-300',
                )}
              />
            ) : (
              <span className="font-mono text-xs tabular-nums text-slate-500">-</span>
            )}
          </div>
        </div>
      </div>

      {/* Win-Probability Split Bar */}
      <div className="mt-3 space-y-1">
        <div className="flex items-center justify-between font-mono text-[10px] tabular-nums text-slate-400">
          <span>
            1 <strong className="text-slate-200">{Math.round(homeProb)}%</strong>
          </span>
          <span>
            X <strong className="text-slate-300">{Math.round(drawProb)}%</strong>
          </span>
          <span>
            2 <strong className="text-slate-200">{Math.round(awayProb)}%</strong>
          </span>
        </div>
        <div className="flex h-1 w-full overflow-hidden rounded-sm bg-[#0D1117]">
          <div
            className="h-full transition-all duration-300"
            style={{ width: `${homeWidth}%`, backgroundColor: homeColor }}
          />
          <div
            className="h-full bg-[#484F58] transition-all duration-300"
            style={{ width: `${drawWidth}%` }}
          />
          <div
            className="h-full transition-all duration-300"
            style={{ width: `${awayWidth}%`, backgroundColor: awayColor }}
          />
        </div>
      </div>

      {/* Footer: Latest Event Snippet / Pre-match Note + Match Arrow */}
      <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-[#21262D] pt-2">
        <div className="min-w-0 flex-1 truncate text-[11px]">
          {latestEvent ? (
            <span className="inline-flex max-w-full items-center gap-1.5 truncate">
              <span
                className={cn(
                  'shrink-0 font-mono text-[10px] font-bold tabular-nums',
                  isLatestGoal
                    ? 'text-emerald-400'
                    : isLatestRed
                      ? 'text-rose-400'
                      : isLatestCard
                        ? 'text-amber-400'
                        : 'text-slate-400',
                )}
              >
                {latestEvent.minute}&apos;
              </span>
              <span
                className={cn(
                  'shrink-0 font-mono text-[10px] font-semibold uppercase',
                  isLatestGoal
                    ? 'text-emerald-400'
                    : isLatestRed
                      ? 'text-rose-400'
                      : isLatestCard
                        ? 'text-amber-400'
                        : 'text-slate-400',
                )}
              >
                {isLatestGoal
                  ? 'Goal'
                  : isLatestRed
                    ? 'RC'
                    : isLatestCard
                      ? 'YC'
                      : latestEventType.replace(/_/g, ' ')}
              </span>
              <span className="truncate font-medium text-slate-300">
                {latestEvent.playerName || (latestEvent.isHome ? homeLabel : awayLabel)}
              </span>
            </span>
          ) : (
            <span className="font-mono text-[10px] tabular-nums text-slate-400">
              {hasStarted
                ? match.homeHtScore != null && match.awayHtScore != null
                  ? `HT ${match.homeHtScore}-${match.awayHtScore}`
                  : isFinished
                    ? 'Full Time'
                    : 'In Progress'
                : `O2.5 ${Math.round(fallbackPred.over25 * 100)}% • Proj ${fallbackPred.mostLikelyScoreline[0]}-${fallbackPred.mostLikelyScoreline[1]}`}
            </span>
          )}
        </div>

        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-500 transition-transform group-hover:translate-x-0.5 group-hover:text-white" />
      </div>
    </Link>
  );
}
