'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Calendar,
  ChevronDown,
  ChevronRight,
  Flame,
  Search,
} from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import type { CompetitionMatchGroup, MatchSummary } from '@footstats/shared-types';
import { api } from '@/lib/api';
import { getDemoCompetitionGroupsForDate } from '@/lib/demo-telemetry';
import { useLiveStore } from '@/store/useLiveStore';
import { SpotlightMatchCard } from '@/components/ui/SpotlightMatchCard';
import {
  cn,
  formatShortCalendarDate,
  getDateKeyWithOffset,
  isFinishedMatchStatus,
  isLiveMatchStatus,
} from '@/lib/utils';

type StatusFilter = 'ALL' | 'LIVE' | 'FT' | 'SCHEDULED';
type DateTabOffset = -1 | 0 | 1;

const DATE_TABS: Array<{ offset: DateTabOffset; label: string }> = [
  { offset: -1, label: 'Yesterday' },
  { offset: 0, label: 'Today' },
  { offset: 1, label: 'Tomorrow' },
];

export default function MatchdayScoreboardPage() {
  const [dateOffset, setDateOffset] = useState<DateTabOffset>(0);
  const [selectedCompetitionId, setSelectedCompetitionId] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [searchTerm, setSearchTerm] = useState('');
  const [collapsedCompetitions, setCollapsedCompetitions] = useState<Record<string, boolean>>({});
  const [flashNow, setFlashNow] = useState<number>(() => Date.now());

  const matchOverrides = useLiveStore((s) => s.matchOverrides);
  const goalFlashMatchIds = useLiveStore((s) => s.goalFlashMatchIds);
  const activeFlashes = useLiveStore((s) => s.activeFlashes);
  const setDataSource = useLiveStore((s) => s.setDataSource);
  const pruneExpiredFlashes = useLiveStore((s) => s.pruneExpiredFlashes);

  const dateKey = useMemo(() => getDateKeyWithOffset(dateOffset), [dateOffset]);

  const { data: fetchedGroups, isFetching } = useQuery<{
    groups: CompetitionMatchGroup[];
    source: 'live' | 'simulation';
  }>({
    queryKey: ['matches', 'scoreboard', dateOffset, dateKey],
    queryFn: async () => {
      try {
        const res =
          dateOffset === 0
            ? await api.matches.getLive()
            : await api.matches.getByDate(dateKey);
        if (res && res.length > 0) {
          return { groups: res, source: 'live' };
        }
        return {
          groups: getDemoCompetitionGroupsForDate(dateOffset),
          source: 'simulation',
        };
      } catch {
        return {
          groups: getDemoCompetitionGroupsForDate(dateOffset),
          source: 'simulation',
        };
      }
    },
    refetchInterval: dateOffset === 0 ? 15_000 : 60_000,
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
    const raw = fetchedGroups?.groups ?? getDemoCompetitionGroupsForDate(dateOffset);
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
  }, [fetchedGroups, matchOverrides, dateOffset]);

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

  const totalLiveCount = useMemo(() => {
    return groups.reduce(
      (sum, g) => sum + g.matches.filter((m) => isLiveMatchStatus(m.status)).length,
      0,
    );
  }, [groups]);

  const totalFixtureCount = useMemo(() => {
    return filteredGroups.reduce((sum, g) => sum + g.matches.length, 0);
  }, [filteredGroups]);

  const toggleCompetitionCollapse = (compId: string) => {
    setCollapsedCompetitions((prev) => ({
      ...prev,
      [compId]: !prev[compId],
    }));
  };

  return (
    <div className="space-y-4">
      {/* Matchday Scoreboard Control Bar */}
      <section className="rounded-lg border border-[#21262D] bg-[#161B22] p-3 sm:p-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          {/* Horizontal Date / Matchday Selector */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center rounded-md border border-[#21262D] bg-[#0D1117] p-0.5">
              {DATE_TABS.map((tab) => {
                const active = dateOffset === tab.offset;
                return (
                  <button
                    key={tab.offset}
                    type="button"
                    onClick={() => {
                      setDateOffset(tab.offset);
                      setSelectedCompetitionId('ALL');
                    }}
                    className={cn(
                      'flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-semibold transition-colors',
                      active
                        ? 'bg-[#21262D] text-white'
                        : 'text-slate-400 hover:text-slate-200',
                    )}
                  >
                    {tab.offset === 0 && (
                      <Calendar className="h-3 w-3 text-emerald-400" />
                    )}
                    <span>{tab.label}</span>
                    <span className="hidden font-mono text-[10px] tabular-nums text-slate-500 sm:inline">
                      {formatShortCalendarDate(tab.offset)}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-2 pl-1 font-mono text-[11px] tabular-nums text-slate-400">
              <span>{totalFixtureCount} matches</span>
              {totalLiveCount > 0 && (
                <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 font-semibold text-emerald-400">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  {totalLiveCount} live
                </span>
              )}
            </div>
          </div>

          {/* Status Filter & Quick Search */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center rounded-md border border-[#21262D] bg-[#0D1117] p-0.5">
              {(
                [
                  { key: 'ALL', label: 'All' },
                  { key: 'LIVE', label: 'Live' },
                  { key: 'FT', label: 'Finished' },
                  { key: 'SCHEDULED', label: 'Upcoming' },
                ] as Array<{ key: StatusFilter; label: string }>
              ).map((st) => (
                <button
                  key={st.key}
                  type="button"
                  onClick={() => setStatusFilter(st.key)}
                  className={cn(
                    'rounded px-2.5 py-1 text-xs font-medium transition-colors',
                    statusFilter === st.key
                      ? 'bg-[#21262D] text-white'
                      : 'text-slate-400 hover:text-slate-200',
                  )}
                >
                  {st.label}
                </button>
              ))}
            </div>

            <div className="relative flex-1 sm:flex-initial">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Filter club or league..."
                className="h-8 w-full rounded-md border border-[#21262D] bg-[#0D1117] pl-8 pr-3 text-xs text-white placeholder:text-slate-500 focus:border-[#30363D] focus:outline-none sm:w-48"
              />
            </div>
          </div>
        </div>

        {/* League Filter Tabs */}
        <div className="mt-3 flex items-center gap-1.5 overflow-x-auto border-t border-[#21262D] pt-2.5">
          {[
            { id: 'ALL', label: 'All Leagues' },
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
                  'shrink-0 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors',
                  active
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                    : 'border-[#21262D] bg-[#0D1117] text-slate-400 hover:border-[#30363D] hover:text-white',
                )}
              >
                {pill.label}
              </button>
            );
          })}
        </div>
      </section>

      {/* Active Goal / Card Flash Strip */}
      {activeFlashes.length > 0 && (
        <section className="flex flex-wrap items-center gap-2 rounded-lg border border-emerald-500/35 bg-[#121D17] px-3 py-2">
          <span className="inline-flex items-center gap-1 font-mono text-[10px] font-bold uppercase tracking-wider text-emerald-400">
            <Flame className="h-3.5 w-3.5 text-amber-400" />
            Live Update
          </span>
          {activeFlashes.map((f) => (
            <Link
              key={f.id}
              href={`/match/${f.matchId}`}
              className="rounded border border-[#30363D] bg-[#0D1117] px-2 py-0.5 text-xs font-medium text-white hover:border-emerald-500/40"
            >
              {f.message}
            </Link>
          ))}
        </section>
      )}

      {/* Collapsible Competition Scoreboard Groups */}
      {isFetching && groups.length === 0 ? (
        <div className="rounded-lg border border-[#21262D] bg-[#161B22] p-10 text-center font-mono text-xs text-slate-400">
          Loading matchday fixtures...
        </div>
      ) : filteredGroups.length === 0 ? (
        <div className="rounded-lg border border-[#21262D] bg-[#161B22] p-10 text-center">
          <p className="text-sm font-semibold text-slate-300">
            No matches found for this filter.
          </p>
          <button
            type="button"
            onClick={() => {
              setSelectedCompetitionId('ALL');
              setStatusFilter('ALL');
              setSearchTerm('');
            }}
            className="mt-3 rounded-md border border-[#30363D] bg-[#0D1117] px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-[#21262D]"
          >
            Reset Filters
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          {filteredGroups.map((group) => {
            const isCollapsed = Boolean(collapsedCompetitions[group.competition.id]);
            const liveInGroup = group.matches.filter((m) => isLiveMatchStatus(m.status)).length;

            return (
              <section
                key={group.competition.id}
                className="overflow-hidden rounded-lg border border-[#21262D] bg-[#0D1117]"
              >
                {/* Collapsible Competition Header */}
                <div className="flex items-center justify-between border-b border-[#21262D] bg-[#161B22] px-3.5 py-2.5">
                  <button
                    type="button"
                    onClick={() => toggleCompetitionCollapse(group.competition.id)}
                    className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                    aria-expanded={!isCollapsed}
                  >
                    {isCollapsed ? (
                      <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
                    ) : (
                      <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
                    )}
                    <span className="flex h-6 w-8 shrink-0 items-center justify-center rounded border border-[#30363D] bg-[#0D1117] font-mono text-[10px] font-bold text-slate-200">
                      {group.competition.code || 'INT'}
                    </span>
                    <div className="min-w-0">
                      <h2 className="truncate text-sm font-bold text-white">
                        {group.competition.name}
                      </h2>
                    </div>
                    <span className="rounded bg-[#0D1117] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-slate-400">
                      {group.matches.length}
                    </span>
                    {liveInGroup > 0 && (
                      <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-emerald-400">
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                        {liveInGroup} LIVE
                      </span>
                    )}
                  </button>

                  <Link
                    href={`/competition/${group.competition.id}`}
                    className="ml-3 shrink-0 font-mono text-[11px] font-semibold text-slate-400 transition-colors hover:text-emerald-400"
                  >
                    Table →
                  </Link>
                </div>

                {/* Competition Match Cards Grid */}
                {!isCollapsed && (
                  <div className="grid grid-cols-1 gap-3 p-3 md:grid-cols-2 xl:grid-cols-3">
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
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
