'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { motion } from 'framer-motion';
import {
  Activity,
  Flame,
  Radio,
  Search,
  Sparkles,
  Trophy,
  Zap,
} from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import type { CompetitionMatchGroup, MatchSummary } from '@footstats/shared-types';
import { api } from '@/lib/api';
import { DEMO_COMPETITION_GROUPS } from '@/lib/demo-telemetry';
import { useLiveStore } from '@/store/useLiveStore';
import { SpotlightMatchCard } from '@/components/ui/SpotlightMatchCard';
import { RollingNumber } from '@/components/ui/RollingNumber';
import { cn, isFinishedMatchStatus, isLiveMatchStatus } from '@/lib/utils';

type StatusFilter = 'ALL' | 'LIVE' | 'SCHEDULED' | 'FT';

export default function LiveBroadcastDashboardPage() {
  const [selectedCompetitionId, setSelectedCompetitionId] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [searchTerm, setSearchTerm] = useState('');
  const [flashNow, setFlashNow] = useState<number>(() => Date.now());

  const matchOverrides = useLiveStore((s) => s.matchOverrides);
  const goalFlashMatchIds = useLiveStore((s) => s.goalFlashMatchIds);
  const activeFlashes = useLiveStore((s) => s.activeFlashes);
  const dataSource = useLiveStore((s) => s.dataSource);
  const setDataSource = useLiveStore((s) => s.setDataSource);
  const applyDashboardDelta = useLiveStore((s) => s.applyDashboardDelta);
  const triggerFlashBanner = useLiveStore((s) => s.triggerFlashBanner);
  const pruneExpiredFlashes = useLiveStore((s) => s.pruneExpiredFlashes);

  const { data: fetchedGroups } = useQuery<{
    groups: CompetitionMatchGroup[];
    source: 'live' | 'simulation';
  }>({
    queryKey: ['matches', 'live', 'dashboard'],
    queryFn: async () => {
      try {
        const live = await api.matches.getLive();
        if (live && live.length > 0) {
          return { groups: live, source: 'live' };
        }
        return { groups: DEMO_COMPETITION_GROUPS, source: 'simulation' };
      } catch {
        return { groups: DEMO_COMPETITION_GROUPS, source: 'simulation' };
      }
    },
    refetchInterval: 15_000,
  });

  useEffect(() => {
    if (fetchedGroups) {
      setDataSource(fetchedGroups.source);
    }
  }, [fetchedGroups, setDataSource]);

  useEffect(() => {
    const interval = setInterval(() => {
      setFlashNow(Date.now());
      pruneExpiredFlashes();
    }, 1000);
    return () => clearInterval(interval);
  }, [pruneExpiredFlashes]);

  const groups = useMemo<CompetitionMatchGroup[]>(() => {
    const raw = fetchedGroups?.groups ?? DEMO_COMPETITION_GROUPS;
    return raw.map((group) => ({
      ...group,
      matches: group.matches.map((m): MatchSummary => {
        const overlay = matchOverrides[m.id];
        if (!overlay) return m;
        return {
          ...m,
          homeScore: overlay.homeScore ?? m.homeScore,
          awayScore: overlay.awayScore ?? m.awayScore,
          status: overlay.status ?? m.status,
          minute: overlay.minute ?? m.minute,
          addedTime: overlay.addedTime ?? m.addedTime,
          predictions: overlay.predictions?.live
            ? {
                homeWin: overlay.predictions.live.homeWin,
                draw: overlay.predictions.live.draw,
                awayWin: overlay.predictions.live.awayWin,
              }
            : m.predictions,
        };
      }),
    }));
  }, [fetchedGroups, matchOverrides]);

  const filteredGroups = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();

    return groups
      .filter(
        (g) => selectedCompetitionId === 'ALL' || g.competition.id === selectedCompetitionId,
      )
      .map((g) => ({
        ...g,
        matches: g.matches.filter((m) => {
          const matchesQuery =
            !q ||
            m.homeTeam.name.toLowerCase().includes(q) ||
            m.awayTeam.name.toLowerCase().includes(q) ||
            (m.homeTeam.shortName?.toLowerCase().includes(q) ?? false) ||
            (m.awayTeam.shortName?.toLowerCase().includes(q) ?? false) ||
            g.competition.name.toLowerCase().includes(q);

          if (!matchesQuery) return false;

          if (statusFilter === 'LIVE') return isLiveMatchStatus(m.status);
          if (statusFilter === 'FT') return isFinishedMatchStatus(m.status);
          if (statusFilter === 'SCHEDULED') {
            return !isLiveMatchStatus(m.status) && !isFinishedMatchStatus(m.status);
          }
          return true;
        }),
      }))
      .filter((g) => g.matches.length > 0);
  }, [groups, selectedCompetitionId, statusFilter, searchTerm]);

  const kpis = useMemo(() => {
    const allMatches = groups.flatMap((g) => g.matches);
    const liveMatches = allMatches.filter((m) => isLiveMatchStatus(m.status));
    const totalGoals = allMatches.reduce((acc, m) => acc + m.homeScore + m.awayScore, 0);
    const avgFavProb =
      allMatches.length > 0
        ? (allMatches.reduce((acc, m) => {
            const p = m.predictions;
            if (!p) return acc + 0.5;
            return acc + Math.max(p.homeWin, p.awayWin);
          }, 0) /
            allMatches.length) *
          100
        : 0;

    return {
      liveCount: liveMatches.length,
      totalMatches: allMatches.length,
      totalGoals,
      avgFavProb,
    };
  }, [groups]);

  const handleSimulateGoalFlash = () => {
    const firstMatch = groups[0]?.matches[0];
    if (!firstMatch) return;

    const nextHomeScore = firstMatch.homeScore + 1;
    const nextMinute = (firstMatch.minute ?? 68) + 1;

    applyDashboardDelta({
      matchId: firstMatch.id,
      version: Date.now(),
      timestamp: new Date().toISOString(),
      type: 'SCORE_UPDATE',
      homeScore: nextHomeScore,
      awayScore: firstMatch.awayScore,
      minute: nextMinute,
      status: firstMatch.status,
    });

    triggerFlashBanner({
      matchId: firstMatch.id,
      flashType: 'GOAL',
      teamSide: 'home',
      playerName: 'Bukayo Saka',
      message: `GOAL! ${firstMatch.homeTeam.shortName || firstMatch.homeTeam.name} strike at ${nextMinute}'`,
      homeTeam: firstMatch.homeTeam.shortName || firstMatch.homeTeam.name,
      awayTeam: firstMatch.awayTeam.shortName || firstMatch.awayTeam.name,
      homeScore: nextHomeScore,
      awayScore: firstMatch.awayScore,
      competition: groups[0]?.competition.shortName || 'UCL',
      ttl: 8000,
    });
  };

  return (
    <div className="space-y-6">
      {/* Command Center Hero Telemetry Strip */}
      <section className="telemetry-panel relative overflow-hidden rounded-2xl p-5 sm:p-6">
        <div className="pointer-events-none absolute -right-16 -top-16 h-56 w-56 rounded-full bg-emerald-500/10 blur-3xl" />

        <div className="relative z-10 flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/35 bg-emerald-500/12 px-2.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-widest text-emerald-300">
                <Radio className="h-3 w-3" />
                {dataSource === 'live' ? 'LIVE GATEWAY STREAM' : 'DEMO TELEMETRY STREAM'}
              </span>
              <span className="font-mono text-[11px] text-slate-400">
                Dixon-Coles Win Probability • 5s Poller
              </span>
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-white sm:text-3xl">
              Tactical Broadcast Command Center
            </h1>
            <p className="max-w-2xl text-sm text-slate-400">
              Monitor live match momentum, shifting ML win-probability curves, and real-time goal
              flash telemetry across Europe&apos;s top competitions.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={handleSimulateGoalFlash}
              className="inline-flex items-center gap-2 rounded-xl border border-amber-400/40 bg-amber-500/15 px-4 py-2.5 font-mono text-xs font-bold uppercase tracking-wider text-amber-200 shadow-[0_0_24px_rgba(245,158,11,0.2)] transition-all hover:bg-amber-500/25 hover:text-white"
            >
              <Zap className="h-4 w-4 text-amber-400" />
              Trigger Goal Flash
            </button>
          </div>
        </div>

        {/* KPI Metrics Strip */}
        <div className="relative z-10 mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-xl border border-white/[0.07] bg-[#070B0E]/85 p-3.5">
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>LIVE IN PLAY</span>
              <Activity className="h-3.5 w-3.5 text-emerald-400" />
            </div>
            <div className="mt-1.5 text-2xl font-bold text-white">
              <RollingNumber value={kpis.liveCount} highlightOnChange />
            </div>
          </div>

          <div className="rounded-xl border border-white/[0.07] bg-[#070B0E]/85 p-3.5">
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>TRACKED FIXTURES</span>
              <Trophy className="h-3.5 w-3.5 text-sky-400" />
            </div>
            <div className="mt-1.5 text-2xl font-bold text-white">
              <RollingNumber value={kpis.totalMatches} />
            </div>
          </div>

          <div className="rounded-xl border border-white/[0.07] bg-[#070B0E]/85 p-3.5">
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>GOALS BROADCAST</span>
              <Flame className="h-3.5 w-3.5 text-amber-400" />
            </div>
            <div className="mt-1.5 text-2xl font-bold text-emerald-300">
              <RollingNumber value={kpis.totalGoals} highlightOnChange />
            </div>
          </div>

          <div className="rounded-xl border border-white/[0.07] bg-[#070B0E]/85 p-3.5">
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>AVG MODEL CONFIDENCE</span>
              <Sparkles className="h-3.5 w-3.5 text-emerald-400" />
            </div>
            <div className="mt-1.5 text-2xl font-bold text-white">
              <RollingNumber value={kpis.avgFavProb} decimals={1} suffix="%" />
            </div>
          </div>
        </div>
      </section>

      {/* Inline Active Goal Flash Alert Rail */}
      {activeFlashes.length > 0 && (
        <section className="flex flex-wrap items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-950/35 px-4 py-2.5">
          <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-bold uppercase tracking-wider text-emerald-300">
            <Flame className="h-3.5 w-3.5 text-amber-400" />
            ACTIVE FLASHES
          </span>
          {activeFlashes.map((f) => (
            <Link
              key={f.id}
              href={`/match/${f.matchId}`}
              className="rounded-lg border border-amber-400/30 bg-black/40 px-2.5 py-1 text-xs font-medium text-white transition-colors hover:border-emerald-400/50"
            >
              {f.message}
            </Link>
          ))}
        </section>
      )}

      {/* Filter & Competition Selector Bar */}
      <section className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        {/* Competition Filter Pills */}
        <div className="flex flex-wrap items-center gap-1.5">
          {[
            { id: 'ALL', label: 'All Competitions' },
            ...groups.map((g) => ({
              id: g.competition.id,
              label: g.competition.shortName || g.competition.name,
            })),
          ].map((pill) => {
            const active = selectedCompetitionId === pill.id;
            return (
              <button
                key={pill.id}
                type="button"
                onClick={() => setSelectedCompetitionId(pill.id)}
                className={cn(
                  'relative rounded-xl px-3.5 py-1.5 text-xs font-semibold transition-colors',
                  active ? 'text-black' : 'text-slate-300 hover:bg-white/[0.05] hover:text-white',
                )}
              >
                {active && (
                  <motion.span
                    layoutId="comp-pill-active"
                    transition={{ type: 'spring', stiffness: 320, damping: 28 }}
                    className="absolute inset-0 rounded-xl bg-emerald-400 shadow-[0_0_20px_rgba(16,185,129,0.4)]"
                  />
                )}
                <span className="relative z-10">{pill.label}</span>
              </button>
            );
          })}
        </div>

        {/* Status Filter + Team Search */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center rounded-xl border border-white/[0.08] bg-[#0C1217] p-1">
            {(['ALL', 'LIVE', 'SCHEDULED', 'FT'] as StatusFilter[]).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={cn(
                  'rounded-lg px-2.5 py-1 font-mono text-[11px] font-semibold transition-colors',
                  statusFilter === st
                    ? 'bg-white/10 text-emerald-300'
                    : 'text-slate-400 hover:text-white',
                )}
              >
                {st}
              </button>
            ))}
          </div>

          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Filter club or league..."
              className="h-9 w-52 rounded-xl border border-white/[0.08] bg-[#0C1217] pl-8 pr-3 text-xs text-white placeholder:text-slate-500 focus:border-emerald-500/50 focus:outline-none"
            />
          </div>
        </div>
      </section>

      {/* Competition-Grouped Spotlight Match Grid */}
      {filteredGroups.length === 0 ? (
        <div className="telemetry-panel rounded-2xl p-10 text-center">
          <p className="text-sm font-semibold text-slate-300">
            No fixtures match your current telemetry filter.
          </p>
          <button
            type="button"
            onClick={() => {
              setSelectedCompetitionId('ALL');
              setStatusFilter('ALL');
              setSearchTerm('');
            }}
            className="mt-3 rounded-lg border border-emerald-500/35 bg-emerald-500/15 px-3.5 py-1.5 font-mono text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25"
          >
            Reset Filters
          </button>
        </div>
      ) : (
        <div className="space-y-8">
          {filteredGroups.map((group) => (
            <section key={group.competition.id} className="space-y-3">
              <div className="flex items-center justify-between border-b border-white/[0.07] pb-2">
                <div className="flex items-center gap-2.5">
                  <span className="h-2.5 w-2.5 rounded-full bg-emerald-400 shadow-[0_0_10px_#10B981]" />
                  <h2 className="text-base font-bold tracking-wide text-white">
                    {group.competition.name}
                  </h2>
                  <span className="rounded bg-white/[0.06] px-2 py-0.5 font-mono text-[10px] text-slate-400">
                    {group.matches.length} FIXTURES
                  </span>
                </div>
                <Link
                  href={`/competition/${group.competition.id}`}
                  className="font-mono text-[11px] font-semibold uppercase tracking-wider text-slate-400 transition-colors hover:text-emerald-400"
                >
                  Standings Hub →
                </Link>
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                {group.matches.map((match) => {
                  const overlay = matchOverrides[match.id];
                  const isGoalFlash = (goalFlashMatchIds[match.id] ?? 0) > flashNow;

                  return (
                    <SpotlightMatchCard
                      key={match.id}
                      match={match}
                      competitionName={group.competition.shortName || group.competition.name}
                      competitionCode={group.competition.code}
                      isGoalFlash={isGoalFlash}
                      liveOverlay={overlay}
                    />
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
