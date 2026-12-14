'use client';

import Link from 'next/link';
import { useState, type MouseEvent } from 'react';
import {
  motion,
  useMotionTemplate,
  useMotionValue,
  useSpring,
} from 'framer-motion';
import { ArrowUpRight, Flame, Shield, Sparkles } from 'lucide-react';
import {
  CARD_EVENTS,
  EventType,
  GOAL_EVENTS,
  type MatchSummary,
} from '@footstats/shared-types';
import type { LiveMatchOverlay } from '@/store/useLiveStore';
import { computePoissonWinProbabilities } from '@/lib/api';
import { RollingNumber } from '@/components/ui/RollingNumber';
import {
  cn,
  formatKickoffTime,
  formatMinute,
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

function TeamBadge({
  name,
  shortName,
  logoUrl,
  accent,
}: {
  name: string;
  shortName: string | null;
  logoUrl: string | null;
  accent: 'home' | 'away';
}) {
  if (logoUrl) {
    return (
      <div className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-black/40 p-1.5">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={logoUrl} alt={name} className="h-full w-full object-contain" />
      </div>
    );
  }

  return (
    <div
      className={cn(
        'flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border font-mono text-xs font-bold tracking-wider shadow-inner',
        accent === 'home'
          ? 'border-emerald-500/35 bg-emerald-500/12 text-emerald-300'
          : 'border-sky-400/35 bg-sky-500/12 text-sky-300',
      )}
    >
      {getTeamInitials(name, shortName)}
    </div>
  );
}

export function SpotlightMatchCard({
  match,
  competitionName,
  competitionCode,
  homeXg,
  awayXg,
  isGoalFlash = false,
  liveOverlay,
}: SpotlightMatchCardProps) {
  const [isHovered, setIsHovered] = useState(false);

  const mouseX = useMotionValue(0);
  const mouseY = useMotionValue(0);
  const rotateXRaw = useMotionValue(0);
  const rotateYRaw = useMotionValue(0);

  const rotateX = useSpring(rotateXRaw, { stiffness: 240, damping: 24 });
  const rotateY = useSpring(rotateYRaw, { stiffness: 240, damping: 24 });

  const spotlightBackground = useMotionTemplate`radial-gradient(280px circle at ${mouseX}px ${mouseY}px, rgba(16, 185, 129, 0.17), transparent 72%)`;

  const handleMouseMove = (event: MouseEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    mouseX.set(x);
    mouseY.set(y);

    const nx = (x / rect.width - 0.5) * 2;
    const ny = (y / rect.height - 0.5) * 2;
    rotateXRaw.set(-ny * 3.2);
    rotateYRaw.set(nx * 3.2);
  };

  const handleMouseLeave = () => {
    setIsHovered(false);
    rotateXRaw.set(0);
    rotateYRaw.set(0);
  };

  const status = liveOverlay?.status ?? match.status;
  const minute = liveOverlay?.minute ?? match.minute;
  const addedTime = liveOverlay?.addedTime ?? match.addedTime;
  const homeScore = liveOverlay?.homeScore ?? match.homeScore;
  const awayScore = liveOverlay?.awayScore ?? match.awayScore;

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
  const resolvedHomeXg = liveOverlay?.stats?.home?.xg ?? homeXg;
  const resolvedAwayXg = liveOverlay?.stats?.away?.xg ?? awayXg;

  const recentChips =
    liveOverlay?.events && liveOverlay.events.length > 0
      ? liveOverlay.events.slice(-2).map((ev) => ({
          eventType: ev.eventType ?? EventType.GOAL,
          minute: ev.minute,
          addedTime: ev.addedTime,
          playerName: ev.playerName,
          isHome: ev.isHome,
        }))
      : (match.recentEvents ?? []).slice(-2);

  return (
    <motion.div
      style={{
        transformPerspective: 920,
        rotateX,
        rotateY,
      }}
      animate={isGoalFlash ? { scale: [1, 1.018, 1] } : { scale: 1 }}
      transition={{ duration: 0.45 }}
      onMouseEnter={() => setIsHovered(true)}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
      className={cn(
        'relative rounded-2xl p-[1.5px] transition-shadow duration-300',
        isGoalFlash
          ? 'goal-flash-beam shadow-[0_0_36px_rgba(16,185,129,0.35)]'
          : 'bg-white/[0.08] hover:bg-emerald-500/30 hover:shadow-[0_12px_40px_rgba(0,0,0,0.55)]',
      )}
    >
      <Link
        href={`/match/${match.id}`}
        className="group relative z-10 flex h-full flex-col justify-between overflow-hidden rounded-[15px] bg-[#0B1116] p-4"
      >
        {/* Cursor-tracking emerald spotlight overlay */}
        <motion.div
          className="pointer-events-none absolute inset-0 transition-opacity duration-300"
          style={{
            background: spotlightBackground,
            opacity: isHovered ? 1 : 0,
          }}
        />

        {/* Top Header: Competition + Match Clock */}
        <div className="relative z-10 flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-300">
              {competitionCode || 'MATCH'}
            </span>
            {competitionName && (
              <span className="truncate text-[11px] font-medium text-slate-400">
                {competitionName}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {isGoalFlash && (
              <motion.span
                initial={{ scale: 0.8, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                className="inline-flex items-center gap-1 rounded-full bg-amber-400 px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-black shadow-[0_0_16px_rgba(245,158,11,0.75)]"
              >
                <Flame className="h-3 w-3" />
                GOAL FLASH
              </motion.span>
            )}

            <span
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-bold tabular-nums',
                isLive
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                  : isFinished
                    ? 'border-slate-700 bg-slate-800/60 text-slate-300'
                    : 'border-sky-500/30 bg-sky-500/10 text-sky-300',
              )}
            >
              {isLive && (
                <span className="relative flex h-1.5 w-1.5">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-80" />
                  <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-emerald-400" />
                </span>
              )}
              {isLive && minute != null ? (
                <span>
                  <RollingNumber value={minute} />
                  {addedTime > 0 ? `+${addedTime}'` : "'"}
                </span>
              ) : isLive || isFinished ? (
                formatMinute(minute, addedTime, status)
              ) : (
                formatKickoffTime(match.kickoffAt)
              )}
            </span>
          </div>
        </div>

        {/* Center Matchup & Rolling Scoreline */}
        <div className="relative z-10 my-4 grid grid-cols-[1fr_auto_1fr] items-center gap-3">
          {/* Home Team */}
          <div className="flex min-w-0 flex-col items-start gap-2">
            <TeamBadge
              name={match.homeTeam.name}
              shortName={match.homeTeam.shortName}
              logoUrl={match.homeTeam.logoUrl}
              accent="home"
            />
            <div className="w-full">
              <p className="truncate text-sm font-semibold text-white group-hover:text-emerald-200">
                {match.homeTeam.shortName || match.homeTeam.name}
              </p>
              {resolvedHomeXg != null && (
                <p className="font-mono text-[11px] text-slate-400">
                  xG <RollingNumber value={resolvedHomeXg} decimals={2} className="text-emerald-400" />
                </p>
              )}
            </div>
          </div>

          {/* Score Bug */}
          <div className="flex flex-col items-center justify-center rounded-xl border border-white/[0.08] bg-[#070B0E]/90 px-3.5 py-2 shadow-inner">
            <div className="flex items-center gap-2 text-2xl font-bold tracking-tight text-white">
              <RollingNumber value={homeScore} highlightOnChange />
              <span className="font-mono text-base text-slate-600">:</span>
              <RollingNumber value={awayScore} highlightOnChange />
            </div>
            {match.homeHtScore != null && match.awayHtScore != null && (
              <span className="mt-0.5 font-mono text-[10px] text-slate-500">
                HT {match.homeHtScore}–{match.awayHtScore}
              </span>
            )}
          </div>

          {/* Away Team */}
          <div className="flex min-w-0 flex-col items-end gap-2 text-right">
            <TeamBadge
              name={match.awayTeam.name}
              shortName={match.awayTeam.shortName}
              logoUrl={match.awayTeam.logoUrl}
              accent="away"
            />
            <div className="w-full">
              <p className="truncate text-sm font-semibold text-white group-hover:text-sky-200">
                {match.awayTeam.shortName || match.awayTeam.name}
              </p>
              {resolvedAwayXg != null && (
                <p className="font-mono text-[11px] text-slate-400">
                  xG <RollingNumber value={resolvedAwayXg} decimals={2} className="text-sky-400" />
                </p>
              )}
            </div>
          </div>
        </div>

        {/* Live ML Win Probability Telemetry Bar */}
        <div className="relative z-10 space-y-1.5 rounded-xl border border-white/[0.06] bg-[#080D11] p-2.5">
          <div className="flex items-center justify-between font-mono text-[10px] text-slate-400">
            <span className="flex items-center gap-1 text-emerald-300">
              H <RollingNumber value={homeProb} suffix="%" className="font-bold" />
            </span>
            <span className="flex items-center gap-1 text-slate-400">
              <Sparkles className="h-2.5 w-2.5 text-emerald-400/70" />
              D <RollingNumber value={drawProb} suffix="%" />
            </span>
            <span className="flex items-center gap-1 text-sky-300">
              A <RollingNumber value={awayProb} suffix="%" className="font-bold" />
            </span>
          </div>

          <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-slate-900">
            <motion.div
              className="h-full bg-emerald-500"
              initial={false}
              animate={{ width: `${homeWidth}%` }}
              transition={{ type: 'spring', stiffness: 120, damping: 20 }}
            />
            <motion.div
              className="h-full bg-slate-500"
              initial={false}
              animate={{ width: `${drawWidth}%` }}
              transition={{ type: 'spring', stiffness: 120, damping: 20 }}
            />
            <motion.div
              className="h-full bg-sky-400"
              initial={false}
              animate={{ width: `${awayWidth}%` }}
              transition={{ type: 'spring', stiffness: 120, damping: 20 }}
            />
          </div>
        </div>

        {/* Footer: Recent Event Micro-chips + Match Center CTA */}
        <div className="relative z-10 mt-3 flex items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
            {recentChips.length > 0 ? (
              recentChips.map((ev, i) => {
                const evType = ev.eventType ?? EventType.KICKOFF;
                const isGoal = GOAL_EVENTS.has(evType);
                const isCard = CARD_EVENTS.has(evType);
                const isRed =
                  evType === EventType.RED_CARD ||
                  evType === EventType.SECOND_YELLOW;
                return (
                  <span
                    key={`${ev.minute}-${ev.playerName ?? 'ev'}-${i}`}
                    className={cn(
                      'inline-flex max-w-[145px] items-center gap-1 truncate rounded-md border px-1.5 py-0.5 text-[10px]',
                      isGoal
                        ? 'border-emerald-500/35 bg-emerald-500/12 text-emerald-200'
                        : isRed
                          ? 'border-rose-500/40 bg-rose-500/15 text-rose-200'
                          : isCard
                            ? 'border-amber-500/35 bg-amber-500/12 text-amber-200'
                            : 'border-white/10 bg-white/5 text-slate-300',
                    )}
                  >
                    <span className="font-mono font-bold">{ev.minute}&apos;</span>
                    <span className="truncate">{ev.playerName || evType.replace(/_/g, ' ')}</span>
                  </span>
                );
              })
            ) : (
              <span className="inline-flex items-center gap-1 text-[10px] text-slate-500">
                <Shield className="h-3 w-3" />
                Tactical telemetry ready
              </span>
            )}
          </div>

          <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-400 transition-colors group-hover:text-emerald-400">
            Center
            <ArrowUpRight className="h-3 w-3 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" />
          </span>
        </div>
      </Link>
    </motion.div>
  );
}
