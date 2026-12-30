'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  BarChart3,
  Clock,
  ListOrdered,
  MapPin,
  Shield,
  TrendingUp,
  Users,
} from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import {
  CARD_EVENTS,
  EventType,
  GOAL_EVENTS,
  QualificationZone,
  type EventTypeValue,
  type MatchDetailResponse,
  type MatchEvent,
  type ProbabilityTick,
  type QualificationZoneType,
  type StandingsResponse,
} from '@footstats/shared-types';
import {
  api,
  computePoissonWinProbabilities,
  DEMO_MODE,
  reconcileMatchLineupsWithSquads,
  type MomentumTick,
  type TeamProfileResponse,
} from '@/lib/api';
import {
  getDemoMatchDetail,
  getDemoMomentumTicks,
  getDemoStandings,
  getDemoTeamProfile,
} from '@/lib/demo-telemetry';
import { useCompetitionSocket, useMatchSocket } from '@/hooks/useSocket';
import { useLiveStore } from '@/store/useLiveStore';
import { RollingNumber } from '@/components/ui/RollingNumber';
import { TacticalPitchSVG } from '@/components/ui/TacticalPitchSVG';
import { ProbabilityMomentumChart } from '@/components/ui/ProbabilityMomentumChart';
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

type MatchCenterTab = 'summary' | 'lineups' | 'stats' | 'odds' | 'table';

const MATCH_TABS: Array<{
  id: MatchCenterTab;
  label: string;
  icon: typeof Clock;
}> = [
  { id: 'summary', label: 'Summary & Timeline', icon: Clock },
  { id: 'lineups', label: 'Lineups & Pitch', icon: Shield },
  { id: 'stats', label: 'Stats & xG', icon: BarChart3 },
  { id: 'odds', label: 'ML Odds & Momentum', icon: TrendingUp },
  { id: 'table', label: 'Table', icon: ListOrdered },
];

function getZoneBarClass(zone: QualificationZoneType | null): string {
  switch (zone) {
    case QualificationZone.UCL_GROUP:
    case QualificationZone.UCL_QUAL:
    case QualificationZone.PROMOTION:
      return 'bg-emerald-400';
    case QualificationZone.UEL_GROUP:
    case QualificationZone.UEL_QUAL:
    case QualificationZone.PROMOTION_PLAYOFF:
      return 'bg-sky-400';
    case QualificationZone.UECL_GROUP:
    case QualificationZone.UECL_QUAL:
      return 'bg-amber-400';
    case QualificationZone.RELEGATION_PLAYOFF:
    case QualificationZone.RELEGATION:
      return 'bg-rose-500';
    default:
      return 'bg-transparent';
  }
}

export default function MatchCenterPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const matchId = typeof params?.id === 'string' ? params.id : 'demo-ucl-ars-rma';

  useMatchSocket(matchId);

  const [activeTab, setActiveTab] = useState<MatchCenterTab>('summary');
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [lineupSide, setLineupSide] = useState<'home' | 'away'>('home');

  const overlay = useLiveStore((s) => s.matchOverrides[matchId]);
  const liveProbTicks = useLiveStore((s) => s.probabilityTicksByMatch[matchId]);
  const liveMomentumTicks = useLiveStore((s) => s.momentumTicksByMatch[matchId]);
  const connectionStatus = useLiveStore((s) => s.connectionStatus);
  const spoilerMode = useLiveStore((s) => s.spoilerMode);
  const isScoreRevealed = useLiveStore((s) => Boolean(s.revealedMatchIds[matchId]));
  const revealMatchScore = useLiveStore((s) => s.revealMatchScore);
  const scoresBlurred = spoilerMode && !isScoreRevealed;

  const {
    data: detailData,
    isLoading: isDetailLoading,
    isError: isDetailError,
    refetch: refetchDetail,
  } = useQuery<{
    detail: MatchDetailResponse;
    isDemo: boolean;
  }>({
    queryKey: ['match', matchId, 'detail'],
    queryFn: async () => {
      try {
        const res = await api.matches.getDetail(matchId);
        return { detail: res, isDemo: false };
      } catch (err) {
        if (DEMO_MODE) {
          return { detail: getDemoMatchDetail(matchId), isDemo: true };
        }
        throw err;
      }
    },
    refetchInterval: 20_000,
  });

  const detail = detailData?.detail ?? (DEMO_MODE ? getDemoMatchDetail(matchId) : null);
  const match = detail?.match ?? null;

  useCompetitionSocket(match?.competitionId);

  const { data: homeProfile } = useQuery<TeamProfileResponse | null>({
    queryKey: ['team', match?.homeTeamId, 'profile'],
    enabled: Boolean(match?.homeTeamId),
    queryFn: async () => {
      if (!match?.homeTeamId) return null;
      try {
        return await api.teams.getProfile(match.homeTeamId);
      } catch {
        return DEMO_MODE ? getDemoTeamProfile(match.homeTeamId) : null;
      }
    },
    staleTime: 60_000,
  });

  const { data: awayProfile } = useQuery<TeamProfileResponse | null>({
    queryKey: ['team', match?.awayTeamId, 'profile'],
    enabled: Boolean(match?.awayTeamId),
    queryFn: async () => {
      if (!match?.awayTeamId) return null;
      try {
        return await api.teams.getProfile(match.awayTeamId);
      } catch {
        return DEMO_MODE ? getDemoTeamProfile(match.awayTeamId) : null;
      }
    },
    staleTime: 60_000,
  });

  const { data: probTicksQuery } = useQuery<ProbabilityTick[]>({
    queryKey: ['match', matchId, 'probability-ticks'],
    enabled: Boolean(detail),
    queryFn: async () => {
      try {
        const ticks = await api.predictions.getProbabilityTicks(matchId);
        if (ticks.length > 0) return ticks;
        return detail?.probabilityTicks ?? [];
      } catch {
        return detail?.probabilityTicks ?? [];
      }
    },
  });

  const { data: momentumTicksQuery } = useQuery<MomentumTick[]>({
    queryKey: ['match', matchId, 'momentum-ticks'],
    enabled: Boolean(detail),
    queryFn: async () => {
      try {
        const ticks = await api.predictions.getMomentum(matchId);
        if (ticks.length > 0) return ticks;
        return DEMO_MODE ? getDemoMomentumTicks(matchId) : [];
      } catch {
        return DEMO_MODE ? getDemoMomentumTicks(matchId) : [];
      }
    },
  });

  const { data: standingsQuery } = useQuery<StandingsResponse>({
    queryKey: ['competition', match?.competitionId, 'standings', 'match-tab'],
    enabled: Boolean(match?.competitionId),
    queryFn: async () => {
      if (!match?.competitionId) {
        return {
          competition: match?.competition ?? {
            id: '',
            name: 'Competition',
            shortName: 'Competition',
            code: null,
            countryId: null,
            tier: 'TIER_1',
            type: 'LEAGUE',
            logoUrl: null,
            isActive: true,
            displayOrder: 1,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
          seasonName: 'Current',
          groups: [],
        };
      }
      try {
        return await api.competitions.getStandings(match.competitionId);
      } catch {
        if (DEMO_MODE) {
          return getDemoStandings(match.competitionId);
        }
        return {
          competition: match.competition ?? {
            id: match.competitionId,
            name: 'Competition',
            shortName: 'Competition',
            code: null,
            countryId: null,
            tier: 'TIER_1',
            type: 'LEAGUE',
            logoUrl: null,
            isActive: true,
            displayOrder: 1,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
          seasonName: 'Current',
          groups: [],
        };
      }
    },
    staleTime: 30_000,
  });

  const homeScore = overlay?.homeScore ?? match?.homeScore ?? 0;
  const awayScore = overlay?.awayScore ?? match?.awayScore ?? 0;
  const status = overlay?.status ?? match?.status ?? 'SCHEDULED';
  const minute = overlay?.minute ?? match?.minute ?? null;
  const addedTime = overlay?.addedTime ?? match?.addedTime ?? 0;
  const stats = overlay?.stats ?? match?.stats ?? null;
  const predictions = overlay?.predictions ?? match?.predictions;

  const events = useMemo<MatchEvent[]>(() => {
    const base = detail?.events ?? [];
    if (!overlay?.events || overlay.events.length === 0) return base;
    const seen = new Set(base.map((e) => e.id));
    const merged = [...base];
    for (const ev of overlay.events) {
      if (!seen.has(ev.id)) merged.push(ev);
    }
    return merged.sort((a, b) => a.minute - b.minute || a.sortOrder - b.sortOrder);
  }, [detail?.events, overlay?.events]);

  const lineups = useMemo(
    () =>
      reconcileMatchLineupsWithSquads(
        overlay?.lineups ?? match?.lineups ?? null,
        homeProfile?.squad ?? [],
        awayProfile?.squad ?? [],
        homeProfile?.managerName ?? match?.homeTeam?.managerName,
        awayProfile?.managerName ?? match?.awayTeam?.managerName,
        events,
      ),
    [
      overlay?.lineups,
      match?.lineups,
      homeProfile?.squad,
      awayProfile?.squad,
      homeProfile?.managerName,
      awayProfile?.managerName,
      match?.homeTeam?.managerName,
      match?.awayTeam?.managerName,
      events,
    ],
  );

  const potmPlayerId = useMemo<string | null>(() => {
    const candidates = [
      ...(lineups?.home?.startingXi ?? []),
      ...(lineups?.away?.startingXi ?? []),
      ...(lineups?.home?.substitutes ?? []),
      ...(lineups?.away?.substitutes ?? []),
    ];
    let bestId: string | null = null;
    let bestRating = -1;
    for (const p of candidates) {
      if (typeof p.rating === 'number' && Number.isFinite(p.rating)) {
        const clamped = Math.max(0, Math.min(10, p.rating));
        if (clamped > bestRating) {
          bestRating = clamped;
          bestId = p.playerId;
        }
      }
    }
    return bestId;
  }, [lineups]);

  const ratingPillClass = (rating: number): string => {
    const r = Math.max(0, Math.min(10, rating));
    if (r >= 8.0) return 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40';
    if (r >= 7.0) return 'bg-teal-500/20 text-teal-300 border border-teal-500/35';
    if (r >= 6.0) return 'bg-amber-500/20 text-amber-300 border border-amber-500/35';
    return 'bg-rose-500/20 text-rose-300 border border-rose-500/35';
  };

  const probabilityTicks = useMemo<ProbabilityTick[]>(() => {
    if (liveProbTicks && liveProbTicks.length > 0) return liveProbTicks;
    if (probTicksQuery && probTicksQuery.length > 0) return probTicksQuery;
    return detail?.probabilityTicks ?? [];
  }, [liveProbTicks, probTicksQuery, detail?.probabilityTicks]);

  const momentumTicks = useMemo<MomentumTick[]>(() => {
    if (liveMomentumTicks && liveMomentumTicks.length > 0) return liveMomentumTicks;
    if (momentumTicksQuery && momentumTicksQuery.length > 0) return momentumTicksQuery;
    return DEMO_MODE ? getDemoMomentumTicks(matchId) : [];
  }, [liveMomentumTicks, momentumTicksQuery, matchId]);

  const latestMomentum = momentumTicks[momentumTicks.length - 1];
  const homeName = homeProfile?.name || match?.homeTeam?.name || 'Home Team';
  const awayName = awayProfile?.name || match?.awayTeam?.name || 'Away Team';
  const homeShort = homeProfile?.shortName || match?.homeTeam?.shortName || homeName;
  const awayShort = awayProfile?.shortName || match?.awayTeam?.shortName || awayName;
  const homeCode = homeProfile?.code || match?.homeTeam?.code || getTeamInitials(homeName, homeShort);
  const awayCode = awayProfile?.code || match?.awayTeam?.code || getTeamInitials(awayName, awayShort);
  const homeElo = homeProfile?.currentElo ?? match?.homeTeam?.currentElo ?? 1700;
  const awayElo = awayProfile?.currentElo ?? match?.awayTeam?.currentElo ?? 1700;
  const homeColor = getTeamAccentColor(homeName, homeShort, '#10B981');
  const awayColor = getTeamAccentColor(awayName, awayShort, '#38BDF8');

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
      { label: 'Ball Possession', home: h.possession ?? 50, away: a.possession ?? 50, decimals: 0, suffix: '%' },
      { label: 'Expected Goals (xG)', home: h.xg ?? 0, away: a.xg ?? 0, decimals: 2, suffix: '' },
      { label: 'xG on Target (xGOT)', home: h.xgot ?? 0, away: a.xgot ?? 0, decimals: 2, suffix: '' },
      { label: 'Total Shots', home: h.totalShots, away: a.totalShots, decimals: 0, suffix: '' },
      { label: 'Shots on Target', home: h.shotsOnTarget, away: a.shotsOnTarget, decimals: 0, suffix: '' },
      { label: 'Shots Inside Box', home: h.shotsInsideBox, away: a.shotsInsideBox, decimals: 0, suffix: '' },
      { label: 'Shots Outside Box', home: h.shotsOutsideBox, away: a.shotsOutsideBox, decimals: 0, suffix: '' },
      { label: 'Big Chances', home: h.bigChancesCreated, away: a.bigChancesCreated, decimals: 0, suffix: '' },
      { label: 'Corner Kicks', home: h.cornerKicks, away: a.cornerKicks, decimals: 0, suffix: '' },
      { label: 'Pass Accuracy', home: h.passAccuracy ?? 0, away: a.passAccuracy ?? 0, decimals: 0, suffix: '%' },
      { label: 'Total Passes', home: h.totalPasses, away: a.totalPasses, decimals: 0, suffix: '' },
      { label: 'Fouls Committed', home: h.fouls, away: a.fouls, decimals: 0, suffix: '' },
      { label: 'Goalkeeper Saves', home: h.saves, away: a.saves, decimals: 0, suffix: '' },
      { label: 'PPDA (Pressing)', home: h.ppda ?? 0, away: a.ppda ?? 0, decimals: 1, suffix: '' },
    ];
  }, [stats]);

  const standings: StandingsResponse = useMemo(() => {
    if (standingsQuery && standingsQuery.groups.some((g) => g.rows.length > 0)) {
      return standingsQuery;
    }
    if (Array.isArray(detail?.standings) && detail.standings.length > 0) {
      return {
        competition: match?.competition ?? {
          id: match?.competitionId ?? '',
          name: 'Competition',
          shortName: 'Competition',
          code: null,
          countryId: null,
          tier: 'TIER_1',
          type: 'LEAGUE',
          logoUrl: null,
          isActive: true,
          displayOrder: 1,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        seasonName: 'Current',
        groups: [{ groupName: null, rows: detail.standings }],
      };
    }
    if (standingsQuery) {
      return standingsQuery;
    }
    if (DEMO_MODE) {
      return getDemoStandings(match?.competitionId ?? 'comp-epl');
    }
    return {
      competition: match?.competition ?? {
        id: match?.competitionId ?? '',
        name: 'Competition',
        shortName: 'Competition',
        code: null,
        countryId: null,
        tier: 'TIER_1',
        type: 'LEAGUE',
        logoUrl: null,
        isActive: true,
        displayOrder: 1,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      seasonName: 'Current',
      groups: [],
    };
  }, [standingsQuery, detail?.standings, match?.competition, match?.competitionId]);
  const isLive = isLiveMatchStatus(status);
  const isFinished = isFinishedMatchStatus(status);
  const hasStarted = isLive || isFinished;

  if (!match) {
    if (isDetailLoading) {
      return (
        <div className="stadium-surface rounded-xl p-10 text-center font-mono text-xs text-slate-400">
          Loading match center...
        </div>
      );
    }
    return (
      <div className="space-y-4">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#1E2F27] bg-[#0E1713] px-3 py-1.5 text-xs font-semibold text-slate-300 transition-colors hover:border-emerald-500/40 hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5 text-emerald-400" />
          Matches
        </Link>
        <div
          role="alert"
          className="stadium-surface flex flex-col items-center rounded-xl px-6 py-12 text-center"
        >
          <p className="text-sm font-semibold text-amber-200">
            {isDetailError ? 'Live feed unavailable — check API Gateway' : 'Match not found'}
          </p>
          <div className="mt-4 flex items-center gap-2">
            {isDetailError && (
              <button
                type="button"
                onClick={() => void refetchDetail()}
                className="rounded-lg border border-amber-500/40 bg-[#08100D] px-3.5 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-500/20"
              >
                Retry
              </button>
            )}
            <Link
              href="/"
              className="rounded-lg border border-[#1E2F27] bg-[#08100D] px-3.5 py-2 text-xs font-semibold text-slate-200 hover:border-emerald-500/40 hover:text-white"
            >
              Back to Scoreboard
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Compact Breadcrumb */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#1E2F27] bg-[#0E1713] px-3 py-1.5 text-xs font-semibold text-slate-300 transition-colors hover:border-emerald-500/40 hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5 text-emerald-400" />
          Matches
        </Link>

        <div className="flex items-center gap-2 font-mono text-[11px]">
          {match.competition && (
            <Link
              href={`/competition/${match.competitionId}`}
              className="rounded-lg border border-[#1E2F27] bg-[#0E1713] px-2.5 py-1 text-slate-300 hover:border-emerald-500/40 hover:text-white"
            >
              {match.competition.name}
            </Link>
          )}
          <span
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-semibold',
              connectionStatus === 'connected'
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
                : 'border-[#1E2F27] bg-[#0E1713] text-slate-400',
            )}
          >
            <span
              className={cn(
                'h-1.5 w-1.5 rounded-full',
                connectionStatus === 'connected' ? 'bg-emerald-400' : 'bg-slate-500',
              )}
            />
            {detailData?.isDemo ? 'DEMO' : 'LIVE FEED'}
          </span>
        </div>
      </div>

      {/* Stadium Night Scoreboard Header */}
      <section className="stadium-floodlight overflow-hidden rounded-xl border border-[#1E2F27] shadow-[0_12px_36px_rgba(0,0,0,0.35)]">
        {/* Metadata Header Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1E2F27] bg-[#08100D]/80 px-4 py-2 text-xs text-slate-400">
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href={`/competition/${match.competitionId}`}
              className="font-semibold text-slate-200 hover:text-emerald-400"
            >
              {match.competition?.name || 'Competition'}
            </Link>
            {match.roundName && <span className="text-slate-500">• {match.roundName}</span>}
          </div>

          <div className="flex flex-wrap items-center gap-3 font-mono text-[11px]">
            {match.venue?.name && (
              <span className="inline-flex items-center gap-1">
                <MapPin className="h-3 w-3 text-slate-500" />
                {match.venue.name}
              </span>
            )}
            {match.attendance && (
              <span className="hidden items-center gap-1 sm:inline-flex">
                <Users className="h-3 w-3 text-slate-500" />
                {match.attendance.toLocaleString()}
              </span>
            )}
            {match.refereeName && <span className="hidden md:inline">Ref: {match.refereeName}</span>}
          </div>
        </div>

        {/* Main Scoreline Row: stacked crest-above-name on mobile (< sm), side-by-side on sm+ */}
        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 px-3 py-5 sm:gap-6 sm:px-6">
          {/* Home Team */}
          <div className="flex min-w-0 flex-col-reverse items-center justify-center gap-2 text-center sm:flex-row sm:items-center sm:justify-end sm:gap-4 sm:text-right">
            <div className="min-w-0 max-w-full">
              <Link
                href={`/team/${match.homeTeamId}`}
                className="block break-words text-sm font-bold leading-tight text-white transition-colors hover:text-emerald-400 sm:truncate sm:text-xl"
              >
                {homeName}
              </Link>
              <p className="mt-0.5 font-mono text-[10px] tabular-nums text-slate-400 sm:text-[11px]">
                {lineups?.home?.formation ?? '4-3-3'} • Elo {Math.round(homeElo)}
              </p>
            </div>
            <Link
              href={`/team/${match.homeTeamId}`}
              className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-[#1E2F27] bg-gradient-to-b from-[#13221B] to-[#08100D] font-mono text-sm font-bold text-white shadow-inner sm:h-14 sm:w-14"
              style={{ borderTopColor: homeColor, borderTopWidth: '3px' }}
            >
              {homeCode}
            </Link>
          </div>

          {/* Center Score & Status */}
          <div className="flex min-w-[84px] flex-col items-center justify-center rounded-xl border border-[#1E2F27] bg-[#08100D]/90 px-2.5 py-2 sm:min-w-[136px] sm:px-4">
            <span
              className={cn(
                'mb-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[10px] font-bold uppercase tabular-nums sm:text-[11px]',
                isLive
                  ? 'bg-emerald-500/15 text-emerald-300'
                  : 'bg-[#131F1A] text-slate-300',
              )}
            >
              {isLive && <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />}
              {hasStarted
                ? formatMinute(minute, addedTime, status)
                : formatKickoffTime(match.kickoffAt)}
            </span>

            <button
              type="button"
              disabled={!scoresBlurred}
              onClick={() => revealMatchScore(matchId)}
              title={scoresBlurred ? 'Click to reveal score' : undefined}
              className={cn(
                'flex items-center gap-1.5 font-mono text-2xl font-bold tabular-nums text-white sm:gap-2 sm:text-3xl',
                scoresBlurred && 'spoiler-blur cursor-pointer',
              )}
            >
              <RollingNumber value={homeScore} highlightOnChange />
              <span className="text-slate-600">-</span>
              <RollingNumber value={awayScore} highlightOnChange />
            </button>
            {scoresBlurred && (
              <button
                type="button"
                onClick={() => revealMatchScore(matchId)}
                className="mt-0.5 font-mono text-[9px] font-semibold uppercase tracking-wider text-amber-300 hover:underline"
              >
                Reveal score
              </button>
            )}

            {stats?.home?.xg != null && stats?.away?.xg != null ? (
              <span className="mt-1 font-mono text-[10px] tabular-nums text-slate-400">
                xG {stats.home.xg.toFixed(2)} - {stats.away.xg.toFixed(2)}
              </span>
            ) : (
              match.homeHtScore != null &&
              match.awayHtScore != null && (
                <span className="mt-1 font-mono text-[10px] tabular-nums text-slate-400">
                  HT {match.homeHtScore}-{match.awayHtScore}
                </span>
              )
            )}
          </div>

          {/* Away Team */}
          <div className="flex min-w-0 flex-col items-center justify-center gap-2 text-center sm:flex-row sm:items-center sm:justify-start sm:gap-4 sm:text-left">
            <Link
              href={`/team/${match.awayTeamId}`}
              className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-[#1E2F27] bg-gradient-to-b from-[#13221B] to-[#08100D] font-mono text-sm font-bold text-white shadow-inner sm:h-14 sm:w-14"
              style={{ borderTopColor: awayColor, borderTopWidth: '3px' }}
            >
              {awayCode}
            </Link>
            <div className="min-w-0 max-w-full">
              <Link
                href={`/team/${match.awayTeamId}`}
                className="block break-words text-sm font-bold leading-tight text-white transition-colors hover:text-sky-400 sm:truncate sm:text-xl"
              >
                {awayName}
              </Link>
              <p className="mt-0.5 font-mono text-[10px] tabular-nums text-slate-400 sm:text-[11px]">
                {lineups?.away?.formation ?? '4-2-3-1'} • Elo {Math.round(awayElo)}
              </p>
            </div>
          </div>
        </div>

        {/* Win-Probability Bar */}
        <div className="border-t border-[#1E2F27] bg-[#08100D]/80 px-4 py-2.5 sm:px-6">
          <div className="mb-1.5 flex items-center justify-between font-mono text-[11px] tabular-nums">
            <span className="text-slate-300">
              {homeShort}{' '}
              <strong className="text-white">
                <RollingNumber value={homeWinPct} decimals={1} suffix="%" />
              </strong>
            </span>
            <span className="text-slate-400">
              Draw <RollingNumber value={drawPct} decimals={1} suffix="%" />
            </span>
            <span className="text-slate-300">
              {awayShort}{' '}
              <strong className="text-white">
                <RollingNumber value={awayWinPct} decimals={1} suffix="%" />
              </strong>
            </span>
          </div>
          <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-[#13221B]">
            <div
              className="h-full transition-all duration-300"
              style={{ width: `${homeWinPct}%`, backgroundColor: homeColor }}
            />
            <div
              className="h-full bg-[#2F4239] transition-all duration-300"
              style={{ width: `${drawPct}%` }}
            />
            <div
              className="h-full transition-all duration-300"
              style={{ width: `${awayWinPct}%`, backgroundColor: awayColor }}
            />
          </div>
        </div>

        {/* Navigation Tabs */}
        <div
          role="tablist"
          aria-label="Match center sections"
          className="no-scrollbar flex items-center gap-1 overflow-x-auto border-t border-[#1E2F27] bg-[#0E1713] px-3 sm:px-6"
        >
          {MATCH_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                role="tab"
                type="button"
                aria-selected={active}
                onClick={() => setActiveTab(tab.id)}
                className={cn(
                  'relative flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-3 text-xs font-semibold transition-colors',
                  active
                    ? 'border-emerald-400 text-white'
                    : 'border-transparent text-slate-400 hover:text-slate-200',
                )}
              >
                <Icon className={cn('h-3.5 w-3.5', active ? 'text-emerald-400' : 'text-slate-500')} />
                {tab.label}
              </button>
            );
          })}
        </div>
      </section>

      {/* TAB 1: Summary & Timeline */}
      {activeTab === 'summary' && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Match Event Timeline */}
          <section className="rounded-lg border border-[#21262D] bg-[#161B22] lg:col-span-8">
            <div className="flex items-center justify-between border-b border-[#21262D] px-4 py-3">
              <h2 className="text-xs font-bold uppercase tracking-wider text-white">
                Match Timeline
              </h2>
              <span className="font-mono text-[11px] tabular-nums text-slate-400">
                {events.length} events
              </span>
            </div>

            {events.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-400">
                No match events recorded yet. Timeline updates live as goals, cards, and substitutions occur.
              </div>
            ) : (
              <div className="divide-y divide-[#21262D]">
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

                  const isGoal = GOAL_EVENTS.has(typedEvent);
                  const isCard = CARD_EVENTS.has(typedEvent);
                  const isRed =
                    typedEvent === EventType.RED_CARD ||
                    typedEvent === EventType.SECOND_YELLOW;
                  const evDetail = ev.detail as Record<string, unknown>;
                  const evXg = typeof evDetail?.xg === 'number' ? evDetail.xg : null;

                  return (
                    <div
                      key={ev.id || `${ev.minute}-${idx}`}
                      className="flex items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-[#1C2128]"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <span
                          className={cn(
                            'w-11 shrink-0 rounded py-1 text-center font-mono text-[11px] font-bold tabular-nums',
                            isGoal
                              ? 'bg-emerald-500/15 text-emerald-400'
                              : isRed
                                ? 'bg-rose-500/15 text-rose-400'
                                : isCard
                                  ? 'bg-amber-500/15 text-amber-400'
                                  : 'bg-[#0D1117] text-slate-300 border border-[#21262D]',
                          )}
                        >
                          {ev.minute}
                          {ev.addedTime > 0 ? `+${ev.addedTime}` : ''}&apos;
                        </span>

                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            {ev.playerId ? (
                              <Link
                                href={`/player/${encodeURIComponent(ev.playerId)}`}
                                className="truncate text-sm font-semibold text-white hover:text-emerald-400"
                              >
                                {ev.playerName || eventLabel}
                              </Link>
                            ) : (
                              <span className="truncate text-sm font-semibold text-white">
                                {ev.playerName || eventLabel}
                              </span>
                            )}
                            <span className="font-mono text-[10px] uppercase text-slate-400">
                              • {ev.isHome === false ? awayShort : homeShort}
                            </span>
                          </div>
                          <p className="text-xs text-slate-400">
                            {eventLabel}
                            {ev.relatedPlayerName ? ` • Assist/Sub: ${ev.relatedPlayerName}` : ''}
                            {evXg != null ? ` • xG ${evXg.toFixed(2)}` : ''}
                          </p>
                        </div>
                      </div>

                      {ev.homeScoreAtEvent != null && ev.awayScoreAtEvent != null && (
                        <button
                          type="button"
                          disabled={!scoresBlurred}
                          onClick={() => revealMatchScore(matchId)}
                          title={scoresBlurred ? 'Click to reveal score' : undefined}
                          className={cn(
                            'shrink-0 rounded border border-[#21262D] bg-[#0D1117] px-2 py-0.5 font-mono text-xs font-bold tabular-nums text-white',
                            scoresBlurred && 'spoiler-blur cursor-pointer',
                          )}
                        >
                          {ev.homeScoreAtEvent}-{ev.awayScoreAtEvent}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Compact Match Facts & Quick Stats */}
          <aside className="space-y-4 lg:col-span-4">
            <div className="rounded-lg border border-[#21262D] bg-[#161B22]">
              <div className="border-b border-[#21262D] px-4 py-3">
                <h3 className="text-xs font-bold uppercase tracking-wider text-white">
                  Match Information
                </h3>
              </div>
              <dl className="divide-y divide-[#21262D] text-xs">
                <div className="flex items-center justify-between px-4 py-2.5">
                  <dt className="text-slate-400">Competition</dt>
                  <dd className="font-semibold text-white">{match.competition?.name ?? 'League'}</dd>
                </div>
                {match.venue?.name && (
                  <div className="flex items-center justify-between px-4 py-2.5">
                    <dt className="text-slate-400">Stadium</dt>
                    <dd className="font-semibold text-white">{match.venue.name}</dd>
                  </div>
                )}
                {match.refereeName && (
                  <div className="flex items-center justify-between px-4 py-2.5">
                    <dt className="text-slate-400">Referee</dt>
                    <dd className="font-semibold text-white">{match.refereeName}</dd>
                  </div>
                )}
                {match.attendance && (
                  <div className="flex items-center justify-between px-4 py-2.5">
                    <dt className="text-slate-400">Attendance</dt>
                    <dd className="font-mono font-semibold tabular-nums text-white">
                      {match.attendance.toLocaleString()}
                    </dd>
                  </div>
                )}
                {match.weather?.condition && (
                  <div className="flex items-center justify-between px-4 py-2.5">
                    <dt className="text-slate-400">Conditions</dt>
                    <dd className="font-semibold text-slate-200">
                      {match.weather.condition}
                      {match.weather.tempC != null ? ` (${match.weather.tempC}°C)` : ''}
                    </dd>
                  </div>
                )}
              </dl>
            </div>

            {statRows.length > 0 && (
              <div className="rounded-lg border border-[#21262D] bg-[#161B22]">
                <div className="flex items-center justify-between border-b border-[#21262D] px-4 py-3">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-white">
                    Key Numbers
                  </h3>
                  <button
                    type="button"
                    onClick={() => setActiveTab('stats')}
                    className="font-mono text-[11px] font-semibold text-emerald-400 hover:underline"
                  >
                    All Stats →
                  </button>
                </div>
                <div className="space-y-3 p-4">
                  {statRows.slice(0, 5).map((row) => {
                    const total = Math.max(0.01, row.home + row.away);
                    const homePct = (row.home / total) * 100;
                    return (
                      <div key={row.label} className="space-y-1">
                        <div className="flex items-center justify-between font-mono text-xs tabular-nums">
                          <span className="font-bold text-white">
                            {row.home.toFixed(row.decimals)}
                            {row.suffix}
                          </span>
                          <span className="font-sans text-[11px] text-slate-400">{row.label}</span>
                          <span className="font-bold text-white">
                            {row.away.toFixed(row.decimals)}
                            {row.suffix}
                          </span>
                        </div>
                        <div className="flex h-1.5 w-full overflow-hidden rounded-sm bg-[#0D1117]">
                          <div
                            className="h-full"
                            style={{ width: `${homePct}%`, backgroundColor: homeColor }}
                          />
                          <div
                            className="h-full"
                            style={{ width: `${100 - homePct}%`, backgroundColor: awayColor }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </aside>
        </div>
      )}

      {/* TAB 2: Lineups & Pitch (clickable players opening /player/[id]) */}
      {activeTab === 'lineups' && (
        <div className="space-y-4">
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

          {/* Mobile Side Toggle */}
          <div className="flex items-center gap-1 rounded-md border border-[#21262D] bg-[#161B22] p-1 lg:hidden">
            <button
              type="button"
              onClick={() => setLineupSide('home')}
              className={cn(
                'flex-1 rounded py-1.5 text-xs font-semibold transition-colors',
                lineupSide === 'home' ? 'bg-[#21262D] text-white' : 'text-slate-400',
              )}
            >
              {homeName}
            </button>
            <button
              type="button"
              onClick={() => setLineupSide('away')}
              className={cn(
                'flex-1 rounded py-1.5 text-xs font-semibold transition-colors',
                lineupSide === 'away' ? 'bg-[#21262D] text-white' : 'text-slate-400',
              )}
            >
              {awayName}
            </button>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {(
              [
                { side: 'home' as const, name: homeName, lineup: lineups?.home, accent: homeColor },
                { side: 'away' as const, name: awayName, lineup: lineups?.away, accent: awayColor },
              ] as const
            ).map((teamCol) => (
              <section
                key={teamCol.side}
                className={cn(
                  'rounded-lg border border-[#21262D] bg-[#161B22]',
                  lineupSide !== teamCol.side && 'hidden lg:block',
                )}
              >
                <div className="flex items-center justify-between border-b border-[#21262D] px-4 py-3">
                  <div className="flex items-center gap-2">
                    <span
                      className="h-3 w-1 rounded-sm"
                      style={{ backgroundColor: teamCol.accent }}
                    />
                    <h3 className="text-sm font-bold text-white">{teamCol.name}</h3>
                  </div>
                  {teamCol.lineup && (
                    <span className="font-mono text-[11px] text-slate-400">
                      {teamCol.lineup.formation}
                      {teamCol.lineup.managerName ? ` • ${teamCol.lineup.managerName}` : ''}
                    </span>
                  )}
                </div>

                {teamCol.lineup ? (
                  <div className="divide-y divide-[#21262D]">
                    <div className="p-3">
                      <p className="mb-2 font-mono text-[10px] font-bold uppercase tracking-wider text-slate-500">
                        Starting XI
                      </p>
                      <div className="space-y-1">
                        {teamCol.lineup.startingXi.map((p) => (
                          <Link
                            key={p.playerId}
                            href={`/player/${encodeURIComponent(p.playerId)}`}
                            className="flex items-center justify-between rounded px-2.5 py-1.5 text-xs transition-colors hover:bg-[#1C2128]"
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <span className="w-6 font-mono text-[11px] font-bold tabular-nums text-slate-400">
                                {p.shirtNumber}
                              </span>
                              <span className="truncate font-medium text-white">
                                {p.playerName}
                                {p.isCaptain ? ' (C)' : ''}
                              </span>
                            </div>
                            <div className="flex items-center gap-2">
                              {p.playerId === potmPlayerId && (
                                <span className="rounded border border-amber-400/50 bg-amber-500/20 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase tracking-wider text-amber-300">
                                  ★ POTM
                                </span>
                              )}
                              <span className="font-mono text-[10px] text-slate-500">
                                {p.position}
                              </span>
                              {p.rating != null && (
                                <span
                                  className={cn(
                                    'rounded px-1.5 py-0.5 font-mono text-[10px] font-bold tabular-nums',
                                    ratingPillClass(p.rating),
                                  )}
                                >
                                  {Math.max(0, Math.min(10, p.rating)).toFixed(1)}
                                </span>
                              )}
                            </div>
                          </Link>
                        ))}
                      </div>
                    </div>

                    {teamCol.lineup.substitutes.length > 0 && (
                      <div className="p-3">
                        <p className="mb-2 font-mono text-[10px] font-bold uppercase tracking-wider text-slate-500">
                          Substitutes
                        </p>
                        <div className="space-y-1">
                          {teamCol.lineup.substitutes.map((s) => (
                            <Link
                              key={s.playerId}
                              href={`/player/${encodeURIComponent(s.playerId)}`}
                              className="flex items-center justify-between rounded px-2.5 py-1.5 text-xs text-slate-300 transition-colors hover:bg-[#1C2128] hover:text-white"
                            >
                              <div className="flex min-w-0 items-center gap-2.5">
                                <span className="w-6 font-mono text-[11px] tabular-nums text-slate-500">
                                  {s.shirtNumber}
                                </span>
                                <span className="truncate">{s.playerName}</span>
                              </div>
                              <div className="flex items-center gap-2">
                                {s.playerId === potmPlayerId && (
                                  <span className="rounded border border-amber-400/50 bg-amber-500/20 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase tracking-wider text-amber-300">
                                    ★ POTM
                                  </span>
                                )}
                                <span className="font-mono text-[10px] text-slate-500">
                                  {s.subbedOnMinute ? `ON ${s.subbedOnMinute}'` : s.position}
                                </span>
                                {s.rating != null && (
                                  <span
                                    className={cn(
                                      'rounded px-1.5 py-0.5 font-mono text-[10px] font-bold tabular-nums',
                                      ratingPillClass(s.rating),
                                    )}
                                  >
                                    {Math.max(0, Math.min(10, s.rating)).toFixed(1)}
                                  </span>
                                )}
                              </div>
                            </Link>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="p-6 text-center text-xs text-slate-400">
                    Lineups will appear once confirmed prior to kickoff.
                  </p>
                )}
              </section>
            ))}
          </div>
        </div>
      )}

      {/* TAB 3: Stats & xG (Side-by-side comparison bars) */}
      {activeTab === 'stats' && (
        <section className="rounded-lg border border-[#21262D] bg-[#161B22]">
          <div className="flex items-center justify-between border-b border-[#21262D] px-4 py-3 sm:px-6">
            <span className="text-xs font-bold text-white">{homeShort}</span>
            <span className="font-mono text-[11px] font-bold uppercase tracking-wider text-slate-400">
              Match Statistics &amp; xG
            </span>
            <span className="text-xs font-bold text-white">{awayShort}</span>
          </div>

          {statRows.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">
              Match statistics are not available for this fixture yet.
            </div>
          ) : (
            <div className="divide-y divide-[#21262D]">
              {statRows.map((row) => {
                const total = Math.max(0.01, row.home + row.away);
                const homePct = (row.home / total) * 100;
                const awayPct = (row.away / total) * 100;
                const lowerIsBetter = row.label.includes('PPDA') || row.label.includes('Fouls');
                const homeLeads = lowerIsBetter ? row.home < row.away : row.home > row.away;
                const awayLeads = lowerIsBetter ? row.away < row.home : row.away > row.home;

                return (
                  <div key={row.label} className="px-4 py-3 sm:px-6">
                    <div className="mb-1.5 flex items-center justify-between font-mono text-xs tabular-nums">
                      <span
                        className={cn(
                          'w-20 font-bold',
                          homeLeads ? 'text-emerald-400' : 'text-slate-300',
                        )}
                      >
                        <RollingNumber value={row.home} decimals={row.decimals} suffix={row.suffix} />
                      </span>
                      <span className="font-sans text-xs font-medium text-slate-400">
                        {row.label}
                      </span>
                      <span
                        className={cn(
                          'w-20 text-right font-bold',
                          awayLeads ? 'text-sky-400' : 'text-slate-300',
                        )}
                      >
                        <RollingNumber value={row.away} decimals={row.decimals} suffix={row.suffix} />
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-1.5">
                      <div className="flex h-1.5 justify-end overflow-hidden rounded-l-sm bg-[#0D1117]">
                        <div
                          className="h-full transition-all duration-500"
                          style={{
                            width: `${homePct}%`,
                            backgroundColor: homeColor,
                            opacity: homeLeads ? 1 : 0.45,
                          }}
                        />
                      </div>
                      <div className="flex h-1.5 justify-start overflow-hidden rounded-r-sm bg-[#0D1117]">
                        <div
                          className="h-full transition-all duration-500"
                          style={{
                            width: `${awayPct}%`,
                            backgroundColor: awayColor,
                            opacity: awayLeads ? 1 : 0.45,
                          }}
                        />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* TAB 4: ML Odds & Momentum (Live Recharts curves + Dixon-Coles projections) */}
      {activeTab === 'odds' && (
        <div className="space-y-4">
          {prePred && (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-lg border border-[#21262D] bg-[#161B22] p-3.5">
                <p className="font-mono text-[10px] uppercase text-slate-400">Expected Goals (λ)</p>
                <p className="mt-1 font-mono text-lg font-bold tabular-nums text-white">
                  {prePred.lambdaHome.toFixed(2)} - {prePred.lambdaAway.toFixed(2)}
                </p>
              </div>
              <div className="rounded-lg border border-[#21262D] bg-[#161B22] p-3.5">
                <p className="font-mono text-[10px] uppercase text-slate-400">Over 2.5 Goals</p>
                <p className="mt-1 font-mono text-lg font-bold tabular-nums text-emerald-400">
                  {normalizePercent(prePred.over25).toFixed(1)}%
                </p>
              </div>
              <div className="rounded-lg border border-[#21262D] bg-[#161B22] p-3.5">
                <p className="font-mono text-[10px] uppercase text-slate-400">Both Teams Score</p>
                <p className="mt-1 font-mono text-lg font-bold tabular-nums text-sky-400">
                  {normalizePercent(prePred.btts).toFixed(1)}%
                </p>
              </div>
              <div className="rounded-lg border border-[#21262D] bg-[#161B22] p-3.5">
                <p className="font-mono text-[10px] uppercase text-slate-400">Top Scoreline</p>
                <p className="mt-1 font-mono text-lg font-bold tabular-nums text-white">
                  {prePred.mostLikelyScoreline[0]} - {prePred.mostLikelyScoreline[1]}
                </p>
              </div>
            </div>
          )}

          <ProbabilityMomentumChart
            probabilityTicks={probabilityTicks}
            momentumTicks={momentumTicks}
            events={events}
            homeTeamName={homeName}
            awayTeamName={awayName}
            homeShortName={homeShort}
            awayShortName={awayShort}
          />
        </div>
      )}

      {/* TAB 5: Table (Live competition standings) */}
      {activeTab === 'table' && (
        <section className="overflow-hidden rounded-lg border border-[#21262D] bg-[#161B22]">
          <div className="flex items-center justify-between border-b border-[#21262D] px-4 py-3">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-emerald-400" />
              <h2 className="text-xs font-bold uppercase tracking-wider text-white">
                {standings.competition.name} Standings ({standings.seasonName})
              </h2>
            </div>
            <Link
              href={`/competition/${match.competitionId}`}
              className="font-mono text-[11px] font-semibold text-emerald-400 hover:underline"
            >
              Full Competition Hub →
            </Link>
          </div>

          {standings.groups.length === 0 || standings.groups.every((g) => g.rows.length === 0) ? (
            <div className="p-8 text-center text-xs text-slate-400">
              Standings table unavailable for this competition.
            </div>
          ) : (
            <div className="divide-y divide-[#21262D]">
              {standings.groups.map((group, gIdx) => (
                <div key={group.groupName ?? `standings-group-${gIdx}`}>
                  {group.groupName && (
                    <div className="border-b border-[#21262D] bg-[#0D1117] px-4 py-2 font-mono text-[11px] font-bold uppercase text-slate-300">
                      {group.groupName}
                    </div>
                  )}
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[640px] border-collapse text-left text-xs">
                      <thead>
                        <tr className="border-b border-[#21262D] bg-[#0D1117] font-mono text-[10px] uppercase text-slate-400">
                          <th className="w-10 py-2.5 pl-4 pr-2">#</th>
                          <th className="py-2.5 pr-4">Team</th>
                          <th className="px-2 py-2.5 text-center">P</th>
                          <th className="px-2 py-2.5 text-center">W</th>
                          <th className="px-2 py-2.5 text-center">D</th>
                          <th className="px-2 py-2.5 text-center">L</th>
                          <th className="px-2 py-2.5 text-center">GF:GA</th>
                          <th className="px-2 py-2.5 text-center">GD</th>
                          <th className="px-3 py-2.5 text-center text-white">PTS</th>
                          <th className="py-2.5 pl-2 pr-4 text-right">Form</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#21262D]">
                        {group.rows.map((row) => {
                          const isMatchTeam =
                            row.teamId === match.homeTeamId || row.teamId === match.awayTeamId;
                          const zoneBar = getZoneBarClass(row.qualificationStatus);
                          const formTokens = (row.form ?? '')
                            .toUpperCase()
                            .replace(/[^WDL]/g, '')
                            .split('')
                            .slice(-5);

                          return (
                            <tr
                              key={`${row.teamId}-${row.position}`}
                              className={cn(
                                'transition-colors hover:bg-[#1C2128]',
                                isMatchTeam && 'bg-emerald-500/[0.07]',
                              )}
                            >
                              <td className="relative py-2.5 pl-4 pr-2 font-mono font-bold tabular-nums text-slate-300">
                                <span
                                  className={cn(
                                    'absolute bottom-1 left-0 top-1 w-1 rounded-r',
                                    zoneBar,
                                  )}
                                />
                                {row.position}
                              </td>
                              <td className="py-2.5 pr-4">
                                <Link
                                  href={`/team/${encodeURIComponent(row.teamId)}`}
                                  className={cn(
                                    'flex items-center gap-2 font-semibold hover:text-emerald-400',
                                    isMatchTeam ? 'text-white' : 'text-slate-200',
                                  )}
                                >
                                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded border border-[#30363D] bg-[#0D1117] font-mono text-[10px] font-bold text-slate-200">
                                    {row.team?.code ||
                                      getTeamInitials(row.team?.name || 'Club', row.team?.shortName)}
                                  </span>
                                  <span className="truncate">{row.team?.name || 'Club'}</span>
                                </Link>
                              </td>
                              <td className="px-2 py-2.5 text-center font-mono tabular-nums text-slate-300">
                                {row.played}
                              </td>
                              <td className="px-2 py-2.5 text-center font-mono tabular-nums text-slate-300">
                                {row.won}
                              </td>
                              <td className="px-2 py-2.5 text-center font-mono tabular-nums text-slate-300">
                                {row.drawn}
                              </td>
                              <td className="px-2 py-2.5 text-center font-mono tabular-nums text-slate-300">
                                {row.lost}
                              </td>
                              <td className="px-2 py-2.5 text-center font-mono tabular-nums text-slate-400">
                                {row.goalsFor}:{row.goalsAgainst}
                              </td>
                              <td
                                className={cn(
                                  'px-2 py-2.5 text-center font-mono font-semibold tabular-nums',
                                  row.goalDifference > 0
                                    ? 'text-emerald-400'
                                    : row.goalDifference < 0
                                      ? 'text-rose-400'
                                      : 'text-slate-400',
                                )}
                              >
                                {row.goalDifference > 0
                                  ? `+${row.goalDifference}`
                                  : row.goalDifference}
                              </td>
                              <td className="px-3 py-2.5 text-center font-mono text-sm font-bold tabular-nums text-white">
                                {row.points}
                              </td>
                              <td className="py-2.5 pl-2 pr-4">
                                <div className="flex items-center justify-end gap-1">
                                  {formTokens.length === 0 ? (
                                    <span className="font-mono text-[10px] text-slate-500">—</span>
                                  ) : (
                                    formTokens.map((ch, i) => (
                                      <span
                                        key={`${ch}-${i}`}
                                        className={cn(
                                          'flex h-4 w-4 items-center justify-center rounded font-mono text-[9px] font-bold',
                                          ch === 'W'
                                            ? 'bg-emerald-500/20 text-emerald-300'
                                            : ch === 'D'
                                              ? 'bg-amber-500/20 text-amber-300'
                                              : 'bg-rose-500/20 text-rose-300',
                                        )}
                                      >
                                        {ch}
                                      </span>
                                    ))
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
