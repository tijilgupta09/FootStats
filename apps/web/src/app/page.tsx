'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  Calendar,
  ChevronDown,
  ChevronRight,
  Flame,
  Globe,
  RefreshCw,
  Search,
} from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import type { CompetitionMatchGroup, MatchSummary } from '@footstats/shared-types';
import { api, DEMO_MODE } from '@/lib/api';
import { getDemoCompetitionGroupsForDate } from '@/lib/demo-telemetry';
import { computeUnifiedLiveCount, useLiveStore } from '@/store/useLiveStore';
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
type LeagueFilterId =
  | 'ALL'
  | 'EPL'
  | 'UCL'
  | 'LALIGA'
  | 'SERIEA'
  | 'BUNDESLIGA'
  | 'INTERNATIONAL';

const DATE_TABS: Array<{ offset: DateTabOffset; label: string }> = [
  { offset: -1, label: 'Yesterday' },
  { offset: 0, label: 'Today' },
  { offset: 1, label: 'Tomorrow' },
];

const LEAGUE_PILLS: Array<{ id: LeagueFilterId; label: string }> = [
  { id: 'ALL', label: 'All Leagues' },
  { id: 'EPL', label: 'Premier League' },
  { id: 'UCL', label: 'Champions League' },
  { id: 'LALIGA', label: 'La Liga' },
  { id: 'SERIEA', label: 'Serie A' },
  { id: 'BUNDESLIGA', label: 'Bundesliga' },
  { id: 'INTERNATIONAL', label: 'International' },
];

function mergeCompetitionGroups(
  primary: CompetitionMatchGroup[],
  secondary: CompetitionMatchGroup[],
): CompetitionMatchGroup[] {
  const byComp = new Map<string, CompetitionMatchGroup>();
  const seenMatchIds = new Set<string>();

  for (const group of primary) {
    const uniqueMatches: MatchSummary[] = [];
    for (const m of group.matches) {
      if (!seenMatchIds.has(m.id)) {
        seenMatchIds.add(m.id);
        uniqueMatches.push(m);
      }
    }
    if (uniqueMatches.length > 0) {
      byComp.set(group.competition.id, { ...group, matches: uniqueMatches });
    }
  }

  for (const group of secondary) {
    const existing = byComp.get(group.competition.id);
    const additions = group.matches.filter((m) => {
      if (seenMatchIds.has(m.id)) return false;
      seenMatchIds.add(m.id);
      return true;
    });
    if (additions.length === 0) continue;
    if (existing) {
      existing.matches = [...existing.matches, ...additions];
    } else {
      byComp.set(group.competition.id, { ...group, matches: additions });
    }
  }

  return Array.from(byComp.values());
}

function matchesLeagueFilter(
  competition: CompetitionMatchGroup['competition'],
  filterId: LeagueFilterId,
): boolean {
  if (filterId === 'ALL') return true;

  const id = (competition.id || '').toLowerCase();
  const code = (competition.code || '').toUpperCase();
  const name = `${competition.name || ''} ${competition.shortName || ''}`.toLowerCase();
  const tier = ((competition as { tier?: string }).tier || '').toUpperCase();

  switch (filterId) {
    case 'EPL':
      return id.includes('epl') || code === 'EPL' || code === 'PL' || name.includes('premier league');
    case 'UCL':
      return id.includes('ucl') || code === 'UCL' || name.includes('champions league');
    case 'LALIGA':
      return (
        id.includes('laliga') ||
        code === 'LL' ||
        code === 'PD' ||
        name.includes('la liga') ||
        name.includes('laliga')
      );
    case 'SERIEA':
      return id.includes('seriea') || code === 'SA' || name.includes('serie a');
    case 'BUNDESLIGA':
      return (
        id.includes('bundesliga') ||
        code === 'BL' ||
        code === 'BL1' ||
        name.includes('bundesliga')
      );
    case 'INTERNATIONAL':
      return (
        tier === 'INTERNATIONAL' ||
        tier === 'CONTINENTAL' ||
          ['INT', 'INTL', 'WC', 'FWC', 'EURO', 'UNL', 'NL', 'UCL', 'UEL', 'UECL', 'COPA', 'AFCON'].includes(code) ||
          /(international|world cup|euro|nations league|copa|afcon|champions league|europa|conference|uefa|fifa|friendl|qualif)/.test(
            name,
          )
        );
    default:
      return true;
  }
}

export default function MatchdayScoreboardPage() {
  const [dateOffset, setDateOffset] = useState<DateTabOffset>(0);
  const [selectedLeague, setSelectedLeague] = useState<LeagueFilterId>('ALL');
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

  // Shared live query key ['matches', 'live'] so BroadcastHeader & scoreboard stay unified
  const liveQuery = useQuery<CompetitionMatchGroup[]>({
    queryKey: ['matches', 'live'],
    queryFn: async () => {
      try {
        const res = await api.matches.getLive();
        if (DEMO_MODE && res.length === 0) {
          return getDemoCompetitionGroupsForDate(0);
        }
        return res;
      } catch (err) {
        if (DEMO_MODE) {
          return getDemoCompetitionGroupsForDate(0);
        }
        throw err;
      }
    },
    refetchInterval: 15_000,
    staleTime: 10_000,
  });

  const dateQuery = useQuery<CompetitionMatchGroup[]>({
    queryKey: ['matches', 'by-date', dateKey],
    queryFn: async () => {
      try {
        const res = await api.matches.getByDate(dateKey);
        if (DEMO_MODE && res.length === 0) {
          return getDemoCompetitionGroupsForDate(dateOffset);
        }
        return res;
      } catch (err) {
        if (DEMO_MODE) {
          return getDemoCompetitionGroupsForDate(dateOffset);
        }
        throw err;
      }
    },
    refetchInterval: dateOffset === 0 ? 15_000 : 60_000,
  });

  const isFetching = (dateOffset === 0 && liveQuery.isFetching) || dateQuery.isFetching;
  const isFeedUnavailable =
    !DEMO_MODE &&
    (dateOffset === 0 ? liveQuery.isError && dateQuery.isError : dateQuery.isError);

  useEffect(() => {
    setDataSource(DEMO_MODE ? 'simulation' : 'live');
  }, [setDataSource]);

  useEffect(() => {
    const interval = setInterval(() => {
      setFlashNow(Date.now());
      pruneExpiredFlashes();
    }, 1000);
    return () => clearInterval(interval);
  }, [pruneExpiredFlashes]);

  const groups = useMemo<CompetitionMatchGroup[]>(() => {
    let raw: CompetitionMatchGroup[];
    if (dateOffset === 0) {
      const merged = mergeCompetitionGroups(liveQuery.data ?? [], dateQuery.data ?? []);
      raw =
        merged.length > 0
          ? merged
          : DEMO_MODE
            ? getDemoCompetitionGroupsForDate(0)
            : [];
    } else {
      const dayGroups = dateQuery.data ?? [];
      raw =
        dayGroups.length > 0
          ? dayGroups
          : DEMO_MODE
            ? getDemoCompetitionGroupsForDate(dateOffset)
            : [];
    }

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
  }, [dateOffset, liveQuery.data, dateQuery.data, matchOverrides]);

  const filteredGroups = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();

    return groups
      .filter((g) => matchesLeagueFilter(g.competition, selectedLeague))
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
  }, [groups, selectedLeague, statusFilter, searchTerm]);

  const totalLiveCount = useMemo(
    () => computeUnifiedLiveCount(liveQuery.data, matchOverrides),
    [liveQuery.data, matchOverrides],
  );

  const totalFixtureCount = useMemo(() => {
    return filteredGroups.reduce((sum, g) => sum + g.matches.length, 0);
  }, [filteredGroups]);

  const handleDateTabSelect = (offset: DateTabOffset) => {
    setDateOffset(offset);
    setSelectedLeague('ALL');
    if (offset === -1) {
      setStatusFilter('FT');
    } else if (offset === 1) {
      setStatusFilter('SCHEDULED');
    } else {
      setStatusFilter('ALL');
    }
  };

  const handleStatusFilterSelect = (nextStatus: StatusFilter) => {
    setStatusFilter(nextStatus);

    if (nextStatus === 'LIVE') {
      if (dateOffset !== 0) {
        setDateOffset(0);
      }
      return;
    }

    if (nextStatus === 'FT') {
      const hasFinishedInCurrent = groups.some((g) =>
        g.matches.some((m) => isFinishedMatchStatus(m.status)),
      );
      if (dateOffset === 1 || (dateOffset === 0 && !hasFinishedInCurrent)) {
        setDateOffset(-1);
      }
      return;
    }

    if (nextStatus === 'SCHEDULED') {
      const hasUpcomingInCurrent = groups.some((g) =>
        g.matches.some((m) => !isLiveMatchStatus(m.status) && !isFinishedMatchStatus(m.status)),
      );
      if (dateOffset === -1 || (dateOffset === 0 && !hasUpcomingInCurrent)) {
        setDateOffset(1);
      }
    }
  };

  const toggleCompetitionCollapse = (compId: string) => {
    setCollapsedCompetitions((prev) => ({
      ...prev,
      [compId]: !prev[compId],
    }));
  };

  return (
    <div className="space-y-5">
      {/* Matchday Stadium Control Bar */}
      <section className="stadium-floodlight overflow-hidden rounded-xl border border-[#1E2F27] p-3.5 shadow-[0_12px_36px_rgba(0,0,0,0.35)] sm:p-5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          {/* Horizontal Date / Matchday Selector */}
          <div className="flex flex-wrap items-center justify-between gap-2 sm:justify-start">
            <div className="inline-flex w-full items-center rounded-lg border border-[#1E2F27] bg-[#08100D] p-1 sm:w-auto">
              {DATE_TABS.map((tab) => {
                const active = dateOffset === tab.offset;
                return (
                  <button
                    key={tab.offset}
                    type="button"
                    onClick={() => handleDateTabSelect(tab.offset)}
                    className={cn(
                      'flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors sm:flex-initial',
                      active
                        ? 'bg-[#13221B] text-white ring-1 ring-emerald-500/35'
                        : 'text-slate-400 hover:text-slate-200',
                    )}
                  >
                    {tab.offset === 0 && (
                      <Calendar className="h-3.5 w-3.5 text-emerald-400" />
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
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 font-semibold text-emerald-300">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  {totalLiveCount} live
                </span>
              )}
            </div>
          </div>

          {/* Status Filter & Full-Width Mobile/Tablet Search */}
          <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center">
            <div className="grid grid-cols-4 items-center rounded-lg border border-[#1E2F27] bg-[#08100D] p-1 sm:inline-flex">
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
                  onClick={() => handleStatusFilterSelect(st.key)}
                  className={cn(
                    'rounded-md px-2.5 py-1.5 text-xs font-semibold transition-colors sm:py-1',
                    statusFilter === st.key
                      ? 'bg-[#13221B] text-white ring-1 ring-emerald-500/35'
                      : 'text-slate-400 hover:text-slate-200',
                  )}
                >
                  {st.label}
                </button>
              ))}
            </div>

            <div className="relative w-full lg:w-64">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400 lg:h-3.5 lg:w-3.5" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Filter club or league..."
                aria-label="Filter club or league"
                className="h-11 w-full rounded-lg border border-[#1E2F27] bg-[#08100D] pl-9 pr-3 text-sm text-white placeholder:text-slate-500 focus:border-emerald-500/50 focus:outline-none lg:h-9 lg:text-xs"
              />
            </div>
          </div>
        </div>

        {/* League Filter Tabs (including International) */}
        <div className="no-scrollbar mt-3.5 flex items-center gap-1.5 overflow-x-auto border-t border-[#1E2F27] pt-3">
          {LEAGUE_PILLS.map((pill) => {
            const active = selectedLeague === pill.id;
            return (
              <button
                key={pill.id}
                type="button"
                onClick={() => setSelectedLeague(pill.id)}
                className={cn(
                  'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors',
                  active
                    ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300 shadow-[0_0_12px_rgba(16,185,129,0.12)]'
                    : 'border-[#1E2F27] bg-[#08100D] text-slate-300 hover:border-emerald-500/30 hover:text-white',
                )}
              >
                {pill.id === 'INTERNATIONAL' && (
                  <Globe className={cn('h-3.5 w-3.5', active ? 'text-emerald-300' : 'text-slate-400')} />
                )}
                {pill.label}
              </button>
            );
          })}
        </div>
      </section>

      {/* Active Goal / Card Flash Strip */}
      {activeFlashes.length > 0 && (
        <section className="flex flex-wrap items-center gap-2 rounded-xl border border-emerald-500/35 bg-[#0E1E16] px-3.5 py-2.5">
          <span className="inline-flex items-center gap-1 font-mono text-[10px] font-bold uppercase tracking-wider text-emerald-400">
            <Flame className="h-3.5 w-3.5 text-amber-400" />
            Live Update
          </span>
          {activeFlashes.map((f) => (
            <Link
              key={f.id}
              href={`/match/${f.matchId}`}
              className="rounded-md border border-[#1E2F27] bg-[#08100D] px-2.5 py-1 text-xs font-medium text-white hover:border-emerald-500/40"
            >
              {f.message}
            </Link>
          ))}
        </section>
      )}

      {/* Non-intrusive Error Banner when API Gateway is unreachable */}
      {isFeedUnavailable && (
        <section
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-amber-200"
        >
          <span className="inline-flex items-center gap-2 font-medium">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
            Live feed unavailable — check API Gateway
          </span>
          <button
            type="button"
            onClick={() => {
              void liveQuery.refetch();
              void dateQuery.refetch();
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-[#08100D] px-3 py-1 font-mono text-[11px] font-semibold text-amber-200 transition-colors hover:bg-amber-500/20"
          >
            <RefreshCw className="h-3 w-3" />
            Retry
          </button>
        </section>
      )}

      {/* Collapsible Competition Scoreboard Groups */}
      {isFetching && groups.length === 0 && !isFeedUnavailable ? (
        <div className="stadium-surface rounded-xl p-10 text-center font-mono text-xs text-slate-400">
          Loading matchday fixtures...
        </div>
      ) : filteredGroups.length === 0 ? (
        <div className="stadium-surface flex flex-col items-center rounded-xl px-6 py-12 text-center">
          <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-full border border-[#1E2F27] bg-[#08100D] text-emerald-400">
            <Calendar className="h-5 w-5" />
          </div>
          <p className="text-base font-semibold text-white">
            {isFeedUnavailable
              ? 'No matches loaded while API Gateway is offline'
              : statusFilter === 'LIVE'
                ? 'No live matches in progress'
                : dateOffset === -1
                  ? 'No finished matches recorded for Yesterday'
                  : dateOffset === 1
                    ? 'No upcoming matches scheduled for Tomorrow'
                    : 'No matches found for this filter'}
          </p>
          <p className="mt-1 max-w-md text-xs text-slate-400">
            {isFeedUnavailable
              ? 'Verify the API Gateway service is running and try again.'
              : 'Switch matchday or status filter to browse recent results and upcoming fixtures.'}
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
            {statusFilter !== 'ALL' && (
              <button
                type="button"
                onClick={() => setStatusFilter('ALL')}
                className="rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-2 text-xs font-semibold text-emerald-300 transition-colors hover:bg-emerald-500/25"
              >
                All
              </button>
            )}
            <button
              type="button"
              onClick={() => handleDateTabSelect(-1)}
              className={cn(
                'rounded-lg border px-3.5 py-2 text-xs font-semibold transition-colors',
                dateOffset === -1
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                  : 'border-[#1E2F27] bg-[#08100D] text-slate-200 hover:border-emerald-500/40 hover:text-white',
              )}
            >
              Yesterday
            </button>
            {dateOffset !== 0 && (
              <button
                type="button"
                onClick={() => handleDateTabSelect(0)}
                className="rounded-lg border border-[#1E2F27] bg-[#08100D] px-3.5 py-2 text-xs font-semibold text-slate-200 transition-colors hover:border-emerald-500/40 hover:text-white"
              >
                Today
              </button>
            )}
            <button
              type="button"
              onClick={() => handleDateTabSelect(1)}
              className={cn(
                'rounded-lg border px-3.5 py-2 text-xs font-semibold transition-colors',
                dateOffset === 1
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                  : 'border-[#1E2F27] bg-[#08100D] text-slate-200 hover:border-emerald-500/40 hover:text-white',
              )}
            >
              Tomorrow
            </button>
            {(selectedLeague !== 'ALL' || searchTerm.trim().length > 0) && (
              <button
                type="button"
                onClick={() => {
                  setSelectedLeague('ALL');
                  setStatusFilter('ALL');
                  setSearchTerm('');
                }}
                className="rounded-lg border border-[#1E2F27] bg-[#08100D] px-3.5 py-2 text-xs font-semibold text-slate-300 transition-colors hover:border-emerald-500/40 hover:text-white"
              >
                Reset Filters
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {filteredGroups.map((group) => {
            const isCollapsed = Boolean(collapsedCompetitions[group.competition.id]);
            const liveInGroup = group.matches.filter((m) => isLiveMatchStatus(m.status)).length;

            return (
              <section
                key={group.competition.id}
                className="overflow-hidden rounded-xl border border-[#1E2F27] bg-[#09110E]"
              >
                {/* Collapsible Competition Header */}
                <div className="flex items-center justify-between border-b border-[#1E2F27] bg-gradient-to-r from-[#0F1B16] via-[#0D1612] to-[#0B120F] px-3.5 py-3">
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
                    <span className="flex h-7 w-9 shrink-0 items-center justify-center rounded-md border border-[#1E2F27] bg-[#08100D] font-mono text-[10px] font-bold text-emerald-300">
                      {group.competition.code || 'INT'}
                    </span>
                    <div className="min-w-0">
                      <h2 className="truncate text-sm font-bold text-white">
                        {group.competition.name}
                      </h2>
                    </div>
                    <span className="rounded-full border border-[#1E2F27] bg-[#08100D] px-2 py-0.5 font-mono text-[10px] tabular-nums text-slate-400">
                      {group.matches.length}
                    </span>
                    {liveInGroup > 0 && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-emerald-300">
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                        {liveInGroup} LIVE
                      </span>
                    )}
                  </button>

                  <Link
                    href={`/competition/${group.competition.id}`}
                    className="ml-3 shrink-0 font-mono text-[11px] font-semibold text-slate-300 transition-colors hover:text-emerald-400"
                  >
                    Table →
                  </Link>
                </div>

                {/* Competition Match Cards Grid */}
                {!isCollapsed && (
                  <div className="grid grid-cols-1 gap-3.5 p-3.5 md:grid-cols-2 xl:grid-cols-3">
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
