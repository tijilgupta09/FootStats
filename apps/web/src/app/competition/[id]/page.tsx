'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMemo, useState } from 'react';
import {
  ArrowLeft,
  Calendar,
  Radio,
  Trophy,
} from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import {
  QualificationZone,
  type QualificationZoneType,
  type StandingRow,
  type StandingsResponse,
} from '@footstats/shared-types';
import {
  api,
  DEMO_MODE,
  type CompetitionFixture,
  type CompetitionWithMeta,
} from '@/lib/api';
import {
  DEMO_COMPETITIONS_LIST,
  getDemoCompetitionFixtures,
  getDemoStandings,
} from '@/lib/demo-telemetry';
import { useCompetitionSocket } from '@/hooks/useSocket';
import { RollingNumber } from '@/components/ui/RollingNumber';
import {
  cn,
  formatKickoffTime,
  formatMinute,
  getTeamInitials,
  isFinishedMatchStatus,
  isLiveMatchStatus,
} from '@/lib/utils';

type FixtureFilter = 'ALL' | 'LIVE' | 'UPCOMING' | 'FT';

function getZoneAccent(zone: QualificationZoneType | null): {
  bar: string;
  label: string | null;
} {
  switch (zone) {
    case QualificationZone.UCL_GROUP:
    case QualificationZone.UCL_QUAL:
    case QualificationZone.PROMOTION:
      return { bar: 'bg-emerald-400', label: 'UCL / Promotion' };
    case QualificationZone.UEL_GROUP:
    case QualificationZone.UEL_QUAL:
    case QualificationZone.PROMOTION_PLAYOFF:
      return { bar: 'bg-sky-400', label: 'UEL / Playoff' };
    case QualificationZone.UECL_GROUP:
    case QualificationZone.UECL_QUAL:
      return { bar: 'bg-amber-400', label: 'UECL' };
    case QualificationZone.RELEGATION_PLAYOFF:
    case QualificationZone.RELEGATION:
      return { bar: 'bg-rose-500', label: 'Relegation' };
    default:
      return { bar: 'bg-transparent', label: null };
  }
}

function parseFormTokens(
  formStr: string | null | undefined,
  teamId: string,
  fixtures: CompetitionFixture[],
): Array<'W' | 'D' | 'L'> {
  if (formStr) {
    const tokens = formStr
      .toUpperCase()
      .replace(/[^WDL]/g, '')
      .split('')
      .slice(-5) as Array<'W' | 'D' | 'L'>;
    if (tokens.length > 0) return tokens;
  }

  const finished = fixtures
    .filter(
      (f) =>
        isFinishedMatchStatus(f.status) &&
        (f.homeTeam.id === teamId || f.awayTeam.id === teamId),
    )
    .slice(-5);

  return finished.map((f) => {
    const isHome = f.homeTeam.id === teamId;
    const gf = isHome ? f.homeScore : f.awayScore;
    const ga = isHome ? f.awayScore : f.homeScore;
    if (gf > ga) return 'W';
    if (gf === ga) return 'D';
    return 'L';
  });
}

function FormBadgeStrip({ tokens }: { tokens: Array<'W' | 'D' | 'L'> }) {
  if (tokens.length === 0) {
    return <span className="font-mono text-[10px] text-slate-600">—</span>;
  }
  return (
    <div className="flex items-center justify-end gap-1">
      {tokens.map((ch, idx) => (
        <span
          key={`${ch}-${idx}`}
          className={cn(
            'flex h-5 w-5 items-center justify-center rounded font-mono text-[10px] font-bold',
            ch === 'W'
              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/35'
              : ch === 'D'
                ? 'bg-amber-500/20 text-amber-300 border border-amber-500/35'
                : 'bg-rose-500/20 text-rose-300 border border-rose-500/35',
          )}
        >
          {ch}
        </span>
      ))}
    </div>
  );
}

export default function CompetitionHubPage() {
  const params = useParams<{ id: string }>();
  const competitionId = typeof params?.id === 'string' ? params.id : 'comp-epl';

  useCompetitionSocket(competitionId);

  const [fixtureFilter, setFixtureFilter] = useState<FixtureFilter>('ALL');
  const [selectedMatchday, setSelectedMatchday] = useState<string>('ALL');

  const { data: competitionsList } = useQuery<CompetitionWithMeta[]>({
    queryKey: ['competitions', 'list'],
    queryFn: async () => {
      try {
        const list = await api.competitions.list();
        if (list.length === 0 && DEMO_MODE) return DEMO_COMPETITIONS_LIST;
        return list;
      } catch (err) {
        if (DEMO_MODE) return DEMO_COMPETITIONS_LIST;
        throw err;
      }
    },
    staleTime: 60_000,
  });

  const {
    data: standingsData,
    isLoading: isStandingsLoading,
    isError: isStandingsError,
    refetch: refetchStandings,
  } = useQuery<{
    standings: StandingsResponse;
    isDemo: boolean;
  }>({
    queryKey: ['competition', competitionId, 'standings'],
    queryFn: async () => {
      try {
        const res = await api.competitions.getStandings(competitionId);
        return { standings: res, isDemo: false };
      } catch (err) {
        if (DEMO_MODE) {
          return { standings: getDemoStandings(competitionId), isDemo: true };
        }
        throw err;
      }
    },
    refetchInterval: 30_000,
  });

  const { data: fixturesData } = useQuery<CompetitionFixture[]>({
    queryKey: ['competition', competitionId, 'fixtures'],
    queryFn: async () => {
      try {
        return await api.competitions.getFixtures(competitionId);
      } catch (err) {
        if (DEMO_MODE) return getDemoCompetitionFixtures(competitionId);
        throw err;
      }
    },
    refetchInterval: 20_000,
  });

  const standings = standingsData?.standings ?? (DEMO_MODE ? getDemoStandings(competitionId) : null);
  const fixtures = useMemo(() => fixturesData ?? [], [fixturesData]);
  const competitions = competitionsList ?? (DEMO_MODE ? DEMO_COMPETITIONS_LIST : []);

  const matchdays = useMemo(() => {
    const set = new Set<number>();
    for (const f of fixtures) {
      if (f.matchday != null) set.add(f.matchday);
    }
    return Array.from(set).sort((a, b) => a - b);
  }, [fixtures]);

  const filteredFixtures = useMemo(() => {
    return fixtures.filter((f) => {
      if (selectedMatchday !== 'ALL' && String(f.matchday ?? '') !== selectedMatchday) {
        return false;
      }
      if (fixtureFilter === 'LIVE') return isLiveMatchStatus(f.status);
      if (fixtureFilter === 'FT') return isFinishedMatchStatus(f.status);
      if (fixtureFilter === 'UPCOMING') {
        return !isLiveMatchStatus(f.status) && !isFinishedMatchStatus(f.status);
      }
      return true;
    });
  }, [fixtures, fixtureFilter, selectedMatchday]);

  if (!standings) {
    return (
      <div className="space-y-4">
        <Link
          href="/"
          className="inline-flex items-center gap-2 rounded-md border border-[#21262D] bg-[#161B22] px-3 py-1.5 text-xs font-semibold text-slate-300 transition-colors hover:border-[#30363D] hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5 text-slate-400" />
          Matches
        </Link>
        <div
          role={isStandingsError ? 'alert' : undefined}
          className="stadium-surface flex flex-col items-center rounded-xl px-6 py-12 text-center"
        >
          <p className="text-sm font-semibold text-slate-200">
            {isStandingsLoading
              ? 'Loading competition standings...'
              : isStandingsError
                ? 'Live feed unavailable — check API Gateway'
                : 'Standings not found'}
          </p>
          {isStandingsError && (
            <button
              type="button"
              onClick={() => void refetchStandings()}
              className="mt-4 rounded-lg border border-amber-500/40 bg-[#08100D] px-3.5 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-500/20"
            >
              Retry
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Breadcrumb & Competition Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/"
          className="inline-flex items-center gap-2 rounded-md border border-[#21262D] bg-[#161B22] px-3 py-1.5 text-xs font-semibold text-slate-300 transition-colors hover:border-[#30363D] hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5 text-slate-400" />
          Matches
        </Link>

        <div className="flex flex-wrap items-center gap-1.5">
          {competitions.map((comp) => {
            const active = comp.id === competitionId;
            return (
              <Link
                key={comp.id}
                href={`/competition/${encodeURIComponent(comp.id)}`}
                className={cn(
                  'rounded-xl border px-3 py-1.5 text-xs font-semibold transition-colors',
                  active
                    ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-300'
                    : 'border-white/[0.08] bg-[#0C1217] text-slate-400 hover:text-white',
                )}
              >
                {comp.shortName || comp.name}
              </Link>
            );
          })}
        </div>
      </div>

      {/* Competition Header */}
      <section className="rounded-lg border border-[#21262D] bg-[#161B22] p-4 sm:p-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-4">
            <div className="flex h-12 w-12 items-center justify-center rounded-md border border-[#30363D] bg-[#0D1117] font-mono text-sm font-bold text-white">
              {standings.competition.code ||
                getTeamInitials(standings.competition.name, standings.competition.shortName)}
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 rounded border border-[#30363D] bg-[#0D1117] px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-300">
                  <Radio className="h-3 w-3 text-emerald-400" />
                  {standingsData?.isDemo ? 'DEMO' : 'LIVE'}
                </span>
                <span className="font-mono text-xs text-slate-400">
                  Season {standings.seasonName}
                </span>
              </div>
              <h1 className="mt-1 text-xl font-bold tracking-tight text-white sm:text-2xl">
                {standings.competition.name}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-3 font-mono text-xs tabular-nums">
            <div className="rounded-md border border-[#21262D] bg-[#0D1117] px-3.5 py-2">
              <p className="text-[10px] text-slate-400">CLUBS</p>
              <p className="mt-0.5 text-base font-bold text-white">
                <RollingNumber
                  value={standings.groups.reduce((acc, g) => acc + g.rows.length, 0)}
                />
              </p>
            </div>
            <div className="rounded-md border border-[#21262D] bg-[#0D1117] px-3.5 py-2">
              <p className="text-[10px] text-slate-400">FIXTURES</p>
              <p className="mt-0.5 text-base font-bold text-emerald-400">
                <RollingNumber value={fixtures.length} />
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Interactive League Standings Table(s) */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Trophy className="h-4 w-4 text-emerald-400" />
            <h2 className="text-base font-bold tracking-wide text-white">
              INTERACTIVE LEAGUE STANDINGS
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-3 font-mono text-[10px] text-slate-400">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-1 rounded bg-emerald-400" /> UCL
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-1 rounded bg-sky-400" /> UEL
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-1 rounded bg-amber-400" /> UECL
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-1 rounded bg-rose-500" /> Relegation
            </span>
          </div>
        </div>

        {standings.groups.length === 0 || standings.groups.every((g) => g.rows.length === 0) ? (
          <div className="telemetry-panel rounded-2xl p-8 text-center text-sm text-slate-400">
            Standings table pending initial season sync.
          </div>
        ) : (
          <div className="space-y-6">
            {standings.groups.map((group, gIdx) => (
              <div
                key={group.groupName ?? `group-${gIdx}`}
                className="telemetry-panel overflow-hidden rounded-2xl"
              >
                {group.groupName && (
                  <div className="border-b border-white/[0.07] bg-white/[0.02] px-4 py-2.5 font-mono text-xs font-bold uppercase tracking-wider text-emerald-300">
                    {group.groupName}
                  </div>
                )}

                <div className="overflow-x-auto">
                  <table className="w-full min-w-[720px] border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-white/[0.08] bg-[#070B0E]/80 font-mono text-[10px] uppercase tracking-wider text-slate-400">
                        <th className="w-12 py-3 pl-4 pr-2">#</th>
                        <th className="py-3 pr-4">Club</th>
                        <th className="px-2 py-3 text-center">MP</th>
                        <th className="px-2 py-3 text-center">W</th>
                        <th className="px-2 py-3 text-center">D</th>
                        <th className="px-2 py-3 text-center">L</th>
                        <th className="px-2 py-3 text-center">GF</th>
                        <th className="px-2 py-3 text-center">GA</th>
                        <th className="px-2 py-3 text-center">GD</th>
                        <th className="px-3 py-3 text-center text-white">PTS</th>
                        <th className="py-3 pl-2 pr-4 text-right">Form</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.05]">
                      {group.rows.map((row: StandingRow) => {
                        const zone = getZoneAccent(row.qualificationStatus);
                        const teamName = row.team?.name || 'Club';
                        const teamCode =
                          row.team?.code || getTeamInitials(teamName, row.team?.shortName);
                        const formTokens = parseFormTokens(row.form, row.teamId, fixtures);

                        return (
                          <tr
                            key={`${row.teamId}-${row.position}`}
                            className="group transition-colors hover:bg-emerald-500/[0.06]"
                          >
                            <td className="relative py-3 pl-4 pr-2 font-mono font-bold text-slate-300">
                              <span
                                className={cn(
                                  'absolute bottom-1 left-0 top-1 w-1 rounded-r',
                                  zone.bar,
                                )}
                              />
                              <div className="flex items-center gap-1.5">
                                <span>{row.position}</span>
                                {row.livePositionDelta !== 0 && (
                                  <span
                                    className={cn(
                                      'text-[9px]',
                                      row.livePositionDelta > 0
                                        ? 'text-emerald-400'
                                        : 'text-rose-400',
                                    )}
                                  >
                                    {row.livePositionDelta > 0
                                      ? `▲${row.livePositionDelta}`
                                      : `▼${Math.abs(row.livePositionDelta)}`}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="py-3 pr-4">
                              <Link
                                href={`/team/${encodeURIComponent(row.teamId)}`}
                                className="flex items-center gap-2.5 font-semibold text-white transition-colors group-hover:text-emerald-300"
                              >
                                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-[#070B0E] font-mono text-[10px] font-bold text-emerald-300">
                                  {teamCode}
                                </span>
                                <span className="truncate">{teamName}</span>
                              </Link>
                            </td>
                            <td className="px-2 py-3 text-center font-mono text-slate-300">
                              {row.played}
                            </td>
                            <td className="px-2 py-3 text-center font-mono text-slate-300">
                              {row.won}
                            </td>
                            <td className="px-2 py-3 text-center font-mono text-slate-300">
                              {row.drawn}
                            </td>
                            <td className="px-2 py-3 text-center font-mono text-slate-300">
                              {row.lost}
                            </td>
                            <td className="px-2 py-3 text-center font-mono text-slate-400">
                              {row.goalsFor}
                            </td>
                            <td className="px-2 py-3 text-center font-mono text-slate-400">
                              {row.goalsAgainst}
                            </td>
                            <td
                              className={cn(
                                'px-2 py-3 text-center font-mono font-semibold',
                                row.goalDifference > 0
                                  ? 'text-emerald-300'
                                  : row.goalDifference < 0
                                    ? 'text-rose-300'
                                    : 'text-slate-400',
                              )}
                            >
                              {row.goalDifference > 0
                                ? `+${row.goalDifference}`
                                : row.goalDifference}
                            </td>
                            <td className="px-3 py-3 text-center font-mono text-sm font-bold text-white">
                              <RollingNumber value={row.points} />
                            </td>
                            <td className="py-3 pl-2 pr-4">
                              <FormBadgeStrip tokens={formTokens} />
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

      {/* League Fixtures */}
      <section className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2">
            <Calendar className="h-4 w-4 text-sky-400" />
            <h2 className="text-base font-bold tracking-wide text-white">LEAGUE FIXTURES</h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center rounded-xl border border-white/[0.08] bg-[#0C1217] p-1">
              {(['ALL', 'LIVE', 'UPCOMING', 'FT'] as FixtureFilter[]).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setFixtureFilter(st)}
                  className={cn(
                    'rounded-lg px-2.5 py-1 font-mono text-[11px] font-semibold transition-colors',
                    fixtureFilter === st
                      ? 'bg-white/10 text-emerald-300'
                      : 'text-slate-400 hover:text-white',
                  )}
                >
                  {st}
                </button>
              ))}
            </div>

            {matchdays.length > 0 && (
              <select
                value={selectedMatchday}
                onChange={(e) => setSelectedMatchday(e.target.value)}
                className="h-9 rounded-xl border border-white/[0.08] bg-[#0C1217] px-3 font-mono text-xs text-white focus:border-emerald-500/50 focus:outline-none"
              >
                <option value="ALL">All Matchdays</option>
                {matchdays.map((md) => (
                  <option key={md} value={String(md)}>
                    Matchday {md}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        {filteredFixtures.length === 0 ? (
          <div className="telemetry-panel rounded-2xl p-8 text-center text-xs text-slate-400">
            No fixtures match the selected filter.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
            {filteredFixtures.map((fix) => {
              const live = isLiveMatchStatus(fix.status);
              const finished = isFinishedMatchStatus(fix.status);
              return (
                <Link
                  key={fix.id}
                  href={`/match/${encodeURIComponent(fix.id)}`}
                  className="telemetry-panel group flex flex-col justify-between rounded-xl p-4 transition-colors hover:border-emerald-500/40"
                >
                  <div className="mb-3 flex items-center justify-between font-mono text-[10px] text-slate-400">
                    <span>
                      {fix.roundName || (fix.matchday ? `Matchday ${fix.matchday}` : 'Fixture')}
                    </span>
                    <span
                      className={cn(
                        'rounded-full px-2 py-0.5 font-bold',
                        live
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : finished
                            ? 'bg-white/10 text-slate-300'
                            : 'bg-sky-500/15 text-sky-300',
                      )}
                    >
                      {live || finished
                        ? formatMinute(fix.minute, fix.addedTime, fix.status)
                        : formatKickoffTime(fix.kickoffAt)}
                    </span>
                  </div>

                  <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3">
                    <span className="truncate text-sm font-semibold text-white group-hover:text-emerald-300">
                      {fix.homeTeam.shortName || fix.homeTeam.name}
                    </span>
                    <span className="rounded-lg border border-white/[0.08] bg-[#070B0E] px-2.5 py-1 font-mono text-sm font-bold text-white">
                      {live || finished ? `${fix.homeScore} – ${fix.awayScore}` : 'vs'}
                    </span>
                    <span className="truncate text-right text-sm font-semibold text-white group-hover:text-sky-300">
                      {fix.awayTeam.shortName || fix.awayTeam.name}
                    </span>
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
