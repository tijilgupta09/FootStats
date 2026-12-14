'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import {
  ArrowLeft,
  Clock,
  Cpu,
  MapPin,
  Radio,
  Shield,
  Users,
} from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import {
  CARD_EVENTS,
  EventType,
  GOAL_EVENTS,
  type EventTypeValue,
  type MatchDetailResponse,
  type MatchEvent,
  type ProbabilityTick,
} from '@footstats/shared-types';
import {
  api,
  computePoissonWinProbabilities,
  reconcileMatchLineupsWithSquads,
  type MomentumTick,
  type TeamProfileResponse,
} from '@/lib/api';
import {
  getDemoMatchDetail,
  getDemoMomentumTicks,
  getDemoTeamProfile,
} from '@/lib/demo-telemetry';
import { useMatchSocket } from '@/hooks/useSocket';
import { useLiveStore } from '@/store/useLiveStore';
import { RollingNumber } from '@/components/ui/RollingNumber';
import { TacticalPitchSVG } from '@/components/ui/TacticalPitchSVG';
import { ProbabilityMomentumChart } from '@/components/ui/ProbabilityMomentumChart';
import {
  cn,
  formatMinute,
  getTeamInitials,
  isLiveMatchStatus,
  normalizePercent,
} from '@/lib/utils';

export default function MatchCenterPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const matchId = typeof params?.id === 'string' ? params.id : 'demo-ucl-ars-rma';

  useMatchSocket(matchId);

  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [lineupSide, setLineupSide] = useState<'home' | 'away'>('home');

  const overlay = useLiveStore((s) => s.matchOverrides[matchId]);
  const liveProbTicks = useLiveStore((s) => s.probabilityTicksByMatch[matchId]);
  const liveMomentumTicks = useLiveStore((s) => s.momentumTicksByMatch[matchId]);
  const connectionStatus = useLiveStore((s) => s.connectionStatus);

  const { data: detailData } = useQuery<{
    detail: MatchDetailResponse;
    isDemo: boolean;
  }>({
    queryKey: ['match', matchId, 'detail'],
    queryFn: async () => {
      try {
        const res = await api.matches.getDetail(matchId);
        return { detail: res, isDemo: false };
      } catch {
        return { detail: getDemoMatchDetail(matchId), isDemo: true };
      }
    },
    refetchInterval: 20_000,
  });

  const detail = detailData?.detail ?? getDemoMatchDetail(matchId);
  const match = detail.match;

  const { data: homeProfile } = useQuery<TeamProfileResponse>({
    queryKey: ['team', match.homeTeamId, 'profile'],
    enabled: Boolean(match.homeTeamId),
    queryFn: async () => {
      try {
        return await api.teams.getProfile(match.homeTeamId);
      } catch {
        return getDemoTeamProfile(match.homeTeamId);
      }
    },
    staleTime: 60_000,
  });

  const { data: awayProfile } = useQuery<TeamProfileResponse>({
    queryKey: ['team', match.awayTeamId, 'profile'],
    enabled: Boolean(match.awayTeamId),
    queryFn: async () => {
      try {
        return await api.teams.getProfile(match.awayTeamId);
      } catch {
        return getDemoTeamProfile(match.awayTeamId);
      }
    },
    staleTime: 60_000,
  });

  const { data: probTicksQuery } = useQuery<ProbabilityTick[]>({
    queryKey: ['match', matchId, 'probability-ticks'],
    queryFn: async () => {
      try {
        const ticks = await api.predictions.getProbabilityTicks(matchId);
        if (ticks.length > 0) return ticks;
        return detail.probabilityTicks;
      } catch {
        return detail.probabilityTicks;
      }
    },
  });

  const { data: momentumTicksQuery } = useQuery<MomentumTick[]>({
    queryKey: ['match', matchId, 'momentum-ticks'],
    queryFn: async () => {
      try {
        const ticks = await api.predictions.getMomentum(matchId);
        if (ticks.length > 0) return ticks;
        return getDemoMomentumTicks(matchId);
      } catch {
        return getDemoMomentumTicks(matchId);
      }
    },
  });

  const homeScore = overlay?.homeScore ?? match.homeScore;
  const awayScore = overlay?.awayScore ?? match.awayScore;
  const status = overlay?.status ?? match.status;
  const minute = overlay?.minute ?? match.minute;
  const addedTime = overlay?.addedTime ?? match.addedTime;
  const stats = overlay?.stats ?? match.stats;
  const predictions = overlay?.predictions ?? match.predictions;

  const events = useMemo<MatchEvent[]>(() => {
    const base = detail.events ?? [];
    if (!overlay?.events || overlay.events.length === 0) return base;
    const seen = new Set(base.map((e) => e.id));
    const merged = [...base];
    for (const ev of overlay.events) {
      if (!seen.has(ev.id)) merged.push(ev);
    }
    return merged.sort((a, b) => a.minute - b.minute || a.sortOrder - b.sortOrder);
  }, [detail.events, overlay?.events]);

  const lineups = useMemo(
    () =>
      reconcileMatchLineupsWithSquads(
        overlay?.lineups ?? match.lineups,
        homeProfile?.squad ?? [],
        awayProfile?.squad ?? [],
        homeProfile?.managerName ?? match.homeTeam?.managerName,
        awayProfile?.managerName ?? match.awayTeam?.managerName,
        events,
      ),
    [
      overlay?.lineups,
      match.lineups,
      homeProfile?.squad,
      awayProfile?.squad,
      homeProfile?.managerName,
      awayProfile?.managerName,
      match.homeTeam?.managerName,
      match.awayTeam?.managerName,
      events,
    ],
  );

  const probabilityTicks = useMemo<ProbabilityTick[]>(() => {
    if (liveProbTicks && liveProbTicks.length > 0) return liveProbTicks;
    if (probTicksQuery && probTicksQuery.length > 0) return probTicksQuery;
    return detail.probabilityTicks;
  }, [liveProbTicks, probTicksQuery, detail.probabilityTicks]);

  const momentumTicks = useMemo<MomentumTick[]>(() => {
    if (liveMomentumTicks && liveMomentumTicks.length > 0) return liveMomentumTicks;
    if (momentumTicksQuery && momentumTicksQuery.length > 0) return momentumTicksQuery;
    return getDemoMomentumTicks(matchId);
  }, [liveMomentumTicks, momentumTicksQuery, matchId]);

  const latestMomentum = momentumTicks[momentumTicks.length - 1];
  const homeName = homeProfile?.name || match.homeTeam?.name || 'Home Team';
  const awayName = awayProfile?.name || match.awayTeam?.name || 'Away Team';
  const homeShort = homeProfile?.shortName || match.homeTeam?.shortName || homeName;
  const awayShort = awayProfile?.shortName || match.awayTeam?.shortName || awayName;
  const homeCode = homeProfile?.code || match.homeTeam?.code || getTeamInitials(homeName, homeShort);
  const awayCode = awayProfile?.code || match.awayTeam?.code || getTeamInitials(awayName, awayShort);
  const homeElo = homeProfile?.currentElo ?? match.homeTeam?.currentElo ?? 1700;
  const awayElo = awayProfile?.currentElo ?? match.awayTeam?.currentElo ?? 1700;

  const livePred = predictions?.live;
  const prePred = predictions?.preMatch;
  const latestTick = probabilityTicks[probabilityTicks.length - 1];
  const fallbackPoisson = useMemo(
    () =>
      computePoissonWinProbabilities(homeElo, awayElo, homeScore, awayScore, minute, status),
    [homeElo, awayElo, homeScore, awayScore, minute, status],
  );

  const homeWinPct = normalizePercent(
    livePred?.homeWin ?? latestTick?.homeWinProb ?? prePred?.homeWin ?? fallbackPoisson.homeWin,
  );
  const drawPct = normalizePercent(
    livePred?.draw ?? latestTick?.drawProb ?? prePred?.draw ?? fallbackPoisson.draw,
  );
  const awayWinPct = normalizePercent(
    livePred?.awayWin ?? latestTick?.awayWinProb ?? prePred?.awayWin ?? fallbackPoisson.awayWin,
  );

  const statRows = useMemo(() => {
    const h = stats?.home;
    const a = stats?.away;
    if (!h || !a) return [];
    return [
      { label: 'Possession %', home: h.possession ?? 50, away: a.possession ?? 50, decimals: 0, suffix: '%' },
      { label: 'Expected Goals (xG)', home: h.xg ?? 0, away: a.xg ?? 0, decimals: 2, suffix: '' },
      { label: 'xG on Target (xGOT)', home: h.xgot ?? 0, away: a.xgot ?? 0, decimals: 2, suffix: '' },
      { label: 'Total Shots', home: h.totalShots, away: a.totalShots, decimals: 0, suffix: '' },
      { label: 'Shots on Target', home: h.shotsOnTarget, away: a.shotsOnTarget, decimals: 0, suffix: '' },
      { label: 'Big Chances', home: h.bigChancesCreated, away: a.bigChancesCreated, decimals: 0, suffix: '' },
      { label: 'Pass Accuracy', home: h.passAccuracy ?? 0, away: a.passAccuracy ?? 0, decimals: 0, suffix: '%' },
      { label: 'Corners', home: h.cornerKicks, away: a.cornerKicks, decimals: 0, suffix: '' },
      { label: 'PPDA (Pressing)', home: h.ppda ?? 0, away: a.ppda ?? 0, decimals: 1, suffix: '' },
    ];
  }, [stats]);

  const activeLineup = lineupSide === 'home' ? lineups?.home : lineups?.away;

  return (
    <div className="space-y-6">
      {/* Top Breadcrumb & Room Indicator */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/"
          className="inline-flex items-center gap-2 rounded-xl border border-white/[0.08] bg-[#0C1217] px-3 py-1.5 text-xs font-semibold text-slate-300 transition-colors hover:border-emerald-500/40 hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5 text-emerald-400" />
          Back to Broadcast Hub
        </Link>

        <div className="flex items-center gap-2 font-mono text-[11px]">
          <span className="rounded-lg border border-white/[0.08] bg-[#0C1217] px-2.5 py-1 text-slate-400">
            ROOM: <span className="text-emerald-300">room:match:{matchId}</span>
          </span>
          <span
            className={cn(
              'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1',
              connectionStatus === 'connected'
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
                : 'border-sky-500/30 bg-sky-500/10 text-sky-300',
            )}
          >
            <Radio className="h-3 w-3" />
            {detailData?.isDemo ? 'SIMULATION TELEMETRY' : 'LIVE TELEMETRY'}
          </span>
        </div>
      </div>

      {/* Broadcast Scorebug Hero */}
      <section className="telemetry-panel relative overflow-hidden rounded-2xl p-5 sm:p-6">
        <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-emerald-400/60 to-transparent" />

        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href={`/competition/${match.competitionId}`}
              className="rounded bg-emerald-500/15 px-2 py-0.5 font-mono text-[11px] font-bold text-emerald-300 transition-colors hover:bg-emerald-500/25"
            >
              {match.competition?.name || 'Match Center'}
            </Link>
            {match.roundName && <span>• {match.roundName}</span>}
          </div>
          <div className="flex flex-wrap items-center gap-3 font-mono text-[11px]">
            {match.venue?.name && (
              <span className="inline-flex items-center gap-1">
                <MapPin className="h-3 w-3 text-slate-500" />
                {match.venue.name}
              </span>
            )}
            {match.attendance && (
              <span className="inline-flex items-center gap-1">
                <Users className="h-3 w-3 text-slate-500" />
                {match.attendance.toLocaleString()}
              </span>
            )}
            {match.refereeName && <span>REF: {match.refereeName}</span>}
          </div>
        </div>

        {/* Scoreline Grid */}
        <div className="grid grid-cols-1 items-center gap-6 md:grid-cols-[1fr_auto_1fr]">
          {/* Home Club */}
          <div className="flex items-center gap-4">
            <Link
              href={`/team/${match.homeTeamId}`}
              className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border border-emerald-500/35 bg-emerald-500/12 font-mono text-base font-bold text-emerald-300 transition-colors hover:border-emerald-400"
            >
              {homeCode}
            </Link>
            <div>
              <Link
                href={`/team/${match.homeTeamId}`}
                className="text-xl font-bold text-white transition-colors hover:text-emerald-300 sm:text-2xl"
              >
                {homeName}
              </Link>
              <p className="font-mono text-xs text-slate-400">
                Formation {lineups?.home?.formation ?? '4-3-3'} • ELO {Math.round(homeElo)}
              </p>
            </div>
          </div>

          {/* Center Scorebug */}
          <div className="flex flex-col items-center justify-center rounded-2xl border border-white/[0.08] bg-[#070B0E] px-6 py-3">
            <span
              className={cn(
                'mb-1 inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-mono text-[11px] font-bold',
                isLiveMatchStatus(status)
                  ? 'bg-emerald-500/15 text-emerald-300'
                  : 'bg-white/10 text-slate-300',
              )}
            >
              <Clock className="h-3 w-3" />
              {formatMinute(minute, addedTime, status)}
            </span>

            <div className="flex items-center gap-3 text-4xl font-bold tracking-tight text-white sm:text-5xl">
              <RollingNumber value={homeScore} highlightOnChange />
              <span className="font-mono text-2xl text-slate-600">:</span>
              <RollingNumber value={awayScore} highlightOnChange />
            </div>

            {match.homeHtScore != null && match.awayHtScore != null && (
              <span className="mt-1 font-mono text-[11px] text-slate-500">
                HT {match.homeHtScore} – {match.awayHtScore}
              </span>
            )}
          </div>

          {/* Away Club */}
          <div className="flex items-center justify-end gap-4 text-right">
            <div>
              <Link
                href={`/team/${match.awayTeamId}`}
                className="text-xl font-bold text-white transition-colors hover:text-sky-300 sm:text-2xl"
              >
                {awayName}
              </Link>
              <p className="font-mono text-xs text-slate-400">
                Formation {lineups?.away?.formation ?? '4-2-3-1'} • ELO {Math.round(awayElo)}
              </p>
            </div>
            <Link
              href={`/team/${match.awayTeamId}`}
              className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border border-sky-400/35 bg-sky-500/12 font-mono text-base font-bold text-sky-300 transition-colors hover:border-sky-300"
            >
              {awayCode}
            </Link>
          </div>
        </div>

        {/* ML Pre-Match vs Live Probability Telemetry Strip */}
        <div className="mt-5 grid grid-cols-1 gap-3 rounded-xl border border-white/[0.06] bg-[#070B0E]/90 p-3.5 lg:grid-cols-[1fr_auto]">
          <div className="space-y-2">
            <div className="flex items-center justify-between font-mono text-xs">
              <span className="text-emerald-300">
                {homeShort} Win <RollingNumber value={homeWinPct} decimals={1} suffix="%" className="font-bold" />
              </span>
              <span className="text-slate-400">
                Draw <RollingNumber value={drawPct} decimals={1} suffix="%" />
              </span>
              <span className="text-sky-300">
                {awayShort} Win <RollingNumber value={awayWinPct} decimals={1} suffix="%" className="font-bold" />
              </span>
            </div>
            <div className="flex h-2 w-full overflow-hidden rounded-full bg-slate-900">
              <motion.div
                className="h-full bg-emerald-500"
                animate={{ width: `${homeWinPct}%` }}
                transition={{ type: 'spring', stiffness: 120, damping: 20 }}
              />
              <motion.div
                className="h-full bg-slate-500"
                animate={{ width: `${drawPct}%` }}
                transition={{ type: 'spring', stiffness: 120, damping: 20 }}
              />
              <motion.div
                className="h-full bg-sky-400"
                animate={{ width: `${awayWinPct}%` }}
                transition={{ type: 'spring', stiffness: 120, damping: 20 }}
              />
            </div>
          </div>

          {prePred && (
            <div className="flex flex-wrap items-center gap-3 border-t border-white/[0.06] pt-2 font-mono text-[11px] text-slate-300 lg:border-l lg:border-t-0 lg:pl-4 lg:pt-0">
              <span className="inline-flex items-center gap-1 text-emerald-400">
                <Cpu className="h-3.5 w-3.5" />
                λ {prePred.lambdaHome.toFixed(2)} / {prePred.lambdaAway.toFixed(2)}
              </span>
              <span>O2.5 {normalizePercent(prePred.over25).toFixed(0)}%</span>
              <span>BTTS {normalizePercent(prePred.btts).toFixed(0)}%</span>
              <span>
                Top Score {prePred.mostLikelyScoreline[0]}–{prePred.mostLikelyScoreline[1]}
              </span>
            </div>
          )}
        </div>
      </section>

      {/* Main 12-Column Tactical Grid */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Left 8 Columns: Pitch, Probability/Momentum, Match Stats */}
        <div className="space-y-6 xl:col-span-8">
          <TacticalPitchSVG
            lineups={lineups}
            events={events}
            homeTeamName={homeShort}
            awayTeamName={awayShort}
            pressureHome={latestMomentum?.pressureHome ?? 55}
            pressureAway={latestMomentum?.pressureAway ?? 45}
            selectedEventId={selectedEventId}
            onSelectEvent={(ev) => setSelectedEventId(ev?.id ?? null)}
            onSelectPlayer={(playerId) => router.push(`/player/${encodeURIComponent(playerId)}`)}
          />

          <ProbabilityMomentumChart
            probabilityTicks={probabilityTicks}
            momentumTicks={momentumTicks}
            events={events}
            homeTeamName={homeName}
            awayTeamName={awayName}
            homeShortName={homeShort}
            awayShortName={awayShort}
          />

          {/* Match Telemetry Stats Comparison */}
          {statRows.length > 0 && (
            <section className="telemetry-panel rounded-2xl p-4 sm:p-5">
              <h2 className="mb-4 text-sm font-bold tracking-wide text-white">
                MATCH TELEMETRY MATRIX
              </h2>
              <div className="space-y-3">
                {statRows.map((row) => {
                  const total = Math.max(0.01, row.home + row.away);
                  const homePct = (row.home / total) * 100;
                  const awayPct = (row.away / total) * 100;

                  return (
                    <div key={row.label} className="space-y-1">
                      <div className="flex items-center justify-between font-mono text-xs">
                        <span className="font-bold text-emerald-300">
                          <RollingNumber value={row.home} decimals={row.decimals} suffix={row.suffix} />
                        </span>
                        <span className="font-sans text-[11px] font-medium text-slate-400">
                          {row.label}
                        </span>
                        <span className="font-bold text-sky-300">
                          <RollingNumber value={row.away} decimals={row.decimals} suffix={row.suffix} />
                        </span>
                      </div>
                      <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
                        <div
                          className="h-full bg-emerald-500/85 transition-all duration-500"
                          style={{ width: `${homePct}%` }}
                        />
                        <div
                          className="h-full bg-sky-400/85 transition-all duration-500"
                          style={{ width: `${awayPct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>

        {/* Right 4 Columns: Event Timeline & Squad Lineups */}
        <div className="space-y-6 xl:col-span-4">
          {/* Real-Time Event Timeline */}
          <section className="telemetry-panel rounded-2xl p-4 sm:p-5">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-bold tracking-wide text-white">
                REAL-TIME EVENT TIMELINE
              </h2>
              <span className="font-mono text-[11px] text-slate-400">
                {events.length} EVENTS
              </span>
            </div>

            {events.length === 0 ? (
              <p className="rounded-xl border border-white/[0.06] bg-[#070B0E]/60 p-4 text-xs text-slate-400">
                No match events recorded yet. Telemetry updates automatically on live goals, cards, and substitutions.
              </p>
            ) : (
              <div className="space-y-2">
                {[...events].reverse().map((ev, idx) => {
                  const evRecord = ev as unknown as Record<string, unknown>;
                  const rawEventType =
                    evRecord.eventType ?? evRecord.event_type ?? evRecord.type ?? 'EVENT';
                  const safeEventType =
                    typeof rawEventType === 'string' && rawEventType.length > 0
                      ? rawEventType.toUpperCase()
                      : 'EVENT';
                  const eventLabel = safeEventType.replace(/_/g, ' ');
                  const typedEvent = safeEventType as EventTypeValue;

                  const isSelected = selectedEventId === ev.id;
                  const isGoal = GOAL_EVENTS.has(typedEvent);
                  const isCard = CARD_EVENTS.has(typedEvent);
                  const isRed =
                    typedEvent === EventType.RED_CARD ||
                    typedEvent === EventType.SECOND_YELLOW;

                  return (
                    <button
                      key={ev.id || `${ev.minute}-${idx}`}
                      type="button"
                      onClick={() => setSelectedEventId(isSelected ? null : ev.id)}
                      className={cn(
                        'flex w-full items-start justify-between gap-3 rounded-xl border p-3 text-left transition-all',
                        isSelected
                          ? 'border-emerald-400/60 bg-emerald-500/12'
                          : 'border-white/[0.06] bg-[#070B0E]/80 hover:border-white/20',
                      )}
                    >
                      <div className="flex min-w-0 items-start gap-2.5">
                        <span
                          className={cn(
                            'mt-0.5 shrink-0 rounded-md px-1.5 py-0.5 font-mono text-[11px] font-bold',
                            isGoal
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : isRed
                                ? 'bg-rose-500/20 text-rose-300'
                                : isCard
                                  ? 'bg-amber-500/20 text-amber-300'
                                  : 'bg-white/10 text-slate-300',
                          )}
                        >
                          {ev.minute}
                          {ev.addedTime > 0 ? `+${ev.addedTime}` : ''}&apos;
                        </span>
                        <div className="min-w-0">
                          <p className="truncate text-xs font-semibold text-white">
                            {ev.playerName || eventLabel}
                          </p>
                          <p className="truncate text-[11px] text-slate-400">
                            {eventLabel}
                            {ev.relatedPlayerName ? ` • ${ev.relatedPlayerName}` : ''}
                          </p>
                        </div>
                      </div>

                      {ev.homeScoreAtEvent != null && ev.awayScoreAtEvent != null && (
                        <span className="shrink-0 rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[11px] font-bold text-slate-200">
                          {ev.homeScoreAtEvent}–{ev.awayScoreAtEvent}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* Lineups & Squad Sheet */}
          <section className="telemetry-panel rounded-2xl p-4 sm:p-5">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Shield className="h-4 w-4 text-emerald-400" />
                <h2 className="text-sm font-bold tracking-wide text-white">LINEUPS &amp; XI</h2>
              </div>

              <div className="flex rounded-lg border border-white/[0.08] bg-[#070B0E] p-0.5">
                <button
                  type="button"
                  onClick={() => setLineupSide('home')}
                  className={cn(
                    'rounded-md px-2.5 py-1 font-mono text-[11px] font-semibold transition-colors',
                    lineupSide === 'home'
                      ? 'bg-emerald-500/20 text-emerald-300'
                      : 'text-slate-400 hover:text-white',
                  )}
                >
                  {homeShort}
                </button>
                <button
                  type="button"
                  onClick={() => setLineupSide('away')}
                  className={cn(
                    'rounded-md px-2.5 py-1 font-mono text-[11px] font-semibold transition-colors',
                    lineupSide === 'away'
                      ? 'bg-sky-500/20 text-sky-300'
                      : 'text-slate-400 hover:text-white',
                  )}
                >
                  {awayShort}
                </button>
              </div>
            </div>

            {activeLineup ? (
              <div className="space-y-4">
                <div className="flex items-center justify-between rounded-lg border border-white/[0.06] bg-[#070B0E] px-3 py-2 font-mono text-[11px] text-slate-300">
                  <span>Formation: {activeLineup.formation}</span>
                  {activeLineup.managerName && <span>Mgr: {activeLineup.managerName}</span>}
                </div>

                <div className="space-y-1.5">
                  {activeLineup.startingXi.map((p) => (
                    <Link
                      key={p.playerId}
                      href={`/player/${encodeURIComponent(p.playerId)}`}
                      className="flex items-center justify-between rounded-lg border border-white/[0.04] bg-white/[0.02] px-2.5 py-1.5 text-xs transition-colors hover:border-emerald-500/35 hover:bg-emerald-500/[0.06]"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="w-6 font-mono text-[11px] font-bold text-slate-400">
                          #{p.shirtNumber}
                        </span>
                        <span className="truncate font-medium text-white">
                          {p.playerName}
                          {p.isCaptain ? ' (C)' : ''}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[10px] text-slate-500">{p.position}</span>
                        {p.rating != null && (
                          <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] font-bold text-emerald-300">
                            {p.rating.toFixed(1)}
                          </span>
                        )}
                      </div>
                    </Link>
                  ))}
                </div>

                {activeLineup.substitutes.length > 0 && (
                  <div className="space-y-1.5 border-t border-white/[0.07] pt-3">
                    <p className="font-mono text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      Substitutes
                    </p>
                    {activeLineup.substitutes.map((s) => (
                      <Link
                        key={s.playerId}
                        href={`/player/${encodeURIComponent(s.playerId)}`}
                        className="flex items-center justify-between rounded-md px-2 py-1 text-xs text-slate-300 transition-colors hover:bg-white/[0.04] hover:text-white"
                      >
                        <span className="truncate">
                          #{s.shirtNumber} {s.playerName}
                        </span>
                        <span className="font-mono text-[10px] text-slate-500">
                          {s.subbedOnMinute ? `ON ${s.subbedOnMinute}'` : s.position}
                        </span>
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <p className="text-xs text-slate-400">Lineup telemetry pending kickoff.</p>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
