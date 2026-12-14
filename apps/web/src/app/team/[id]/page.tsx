'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ArrowLeft,
  Calendar,
  MapPin,
  Shield,
  TrendingUp,
  UserCheck,
  Users,
} from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import type { Player } from '@footstats/shared-types';
import { api, type TeamProfileResponse, type TeamRecentMatch } from '@/lib/api';
import { getDemoTeamProfile } from '@/lib/demo-telemetry';
import { RollingNumber } from '@/components/ui/RollingNumber';
import { cn, getTeamInitials } from '@/lib/utils';

type SquadGroupKey = 'ALL' | 'GK' | 'DEF' | 'MID' | 'FWD';

const DEF_SET = new Set(['CB', 'LB', 'RB', 'LWB', 'RWB']);
const MID_SET = new Set(['CDM', 'CM', 'CAM', 'LM', 'RM']);

function classifyPlayerGroup(pos: string | null): Exclude<SquadGroupKey, 'ALL'> {
  const p = (pos ?? '').toUpperCase();
  if (p === 'GK') return 'GK';
  if (DEF_SET.has(p)) return 'DEF';
  if (MID_SET.has(p)) return 'MID';
  return 'FWD';
}

function calcAge(dob: string | null): number | null {
  if (!dob) return null;
  const parsed = new Date(dob);
  if (Number.isNaN(parsed.getTime())) return null;
  const now = new Date();
  let age = now.getUTCFullYear() - parsed.getUTCFullYear();
  const mDiff = now.getUTCMonth() - parsed.getUTCMonth();
  if (mDiff < 0 || (mDiff === 0 && now.getUTCDate() < parsed.getUTCDate())) {
    age -= 1;
  }
  return age > 0 && age < 60 ? age : null;
}

function formatMarketValue(eur: number | null): string {
  if (!eur || eur <= 0) return '—';
  if (eur >= 1_000_000_000) return `€${(eur / 1_000_000_000).toFixed(2)}B`;
  if (eur >= 1_000_000) return `€${(eur / 1_000_000).toFixed(1)}M`;
  return `€${Math.round(eur / 1_000)}K`;
}

function getMatchOutcomeForTeam(
  match: TeamRecentMatch,
  team: TeamProfileResponse,
): 'W' | 'D' | 'L' {
  const nameLower = team.name.toLowerCase();
  const isHome = match.homeTeamName.toLowerCase() === nameLower;
  const gf = isHome ? match.homeScore : match.awayScore;
  const ga = isHome ? match.awayScore : match.homeScore;
  if (gf > ga) return 'W';
  if (gf === ga) return 'D';
  return 'L';
}

export default function TeamHubPage() {
  const params = useParams<{ id: string }>();
  const teamId = typeof params?.id === 'string' ? params.id : 'team-ars';

  const [posFilter, setPosFilter] = useState<SquadGroupKey>('ALL');

  const { data: teamData } = useQuery<{
    profile: TeamProfileResponse;
    isDemo: boolean;
  }>({
    queryKey: ['team', teamId, 'profile-page'],
    queryFn: async () => {
      try {
        const res = await api.teams.getProfile(teamId);
        return { profile: res, isDemo: false };
      } catch {
        return { profile: getDemoTeamProfile(teamId), isDemo: true };
      }
    },
    staleTime: 60_000,
  });

  const team = teamData?.profile ?? getDemoTeamProfile(teamId);
  const teamCode = team.code || getTeamInitials(team.name, team.shortName);

  const groupedSquad = useMemo(() => {
    const groups: Record<Exclude<SquadGroupKey, 'ALL'>, Player[]> = {
      GK: [],
      DEF: [],
      MID: [],
      FWD: [],
    };
    for (const player of team.squad) {
      groups[classifyPlayerGroup(player.position)].push(player);
    }
    return groups;
  }, [team.squad]);

  const formTokens = useMemo(() => {
    return team.recentMatches
      .slice(0, 5)
      .reverse()
      .map((m) => getMatchOutcomeForTeam(m, team));
  }, [team]);

  const eloChartData = useMemo(() => {
    if (team.eloHistory.length >= 2) {
      return [...team.eloHistory]
        .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())
        .map((pt) => ({
          dateLabel: pt.date.slice(0, 10),
          elo: Math.round(pt.elo),
          delta: pt.eloDelta ?? 0,
        }));
    }

    // Derive chronological ELO trend from recent results when DB history has < 2 points
    let running = team.currentElo;
    const derived = team.recentMatches.slice(0, 6).map((m) => {
      const res = getMatchOutcomeForTeam(m, team);
      const delta = res === 'W' ? 11 : res === 'D' ? 1 : -10;
      const point = {
        dateLabel: m.kickoffAt.slice(0, 10),
        elo: Math.round(running),
        delta,
      };
      running -= delta;
      return point;
    });

    if (derived.length === 0) {
      return [
        { dateLabel: 'Prev', elo: Math.round(team.currentElo - 12), delta: 0 },
        { dateLabel: 'Current', elo: Math.round(team.currentElo), delta: 12 },
      ];
    }
    return derived.reverse();
  }, [team]);

  const visibleGroups: Array<{
    key: Exclude<SquadGroupKey, 'ALL'>;
    title: string;
    accent: string;
  }> = [
    { key: 'GK', title: 'Goalkeepers (GK)', accent: 'text-amber-300 border-amber-500/30 bg-amber-500/10' },
    { key: 'DEF', title: 'Defenders (DEF)', accent: 'text-sky-300 border-sky-500/30 bg-sky-500/10' },
    { key: 'MID', title: 'Midfielders (MID)', accent: 'text-emerald-300 border-emerald-500/30 bg-emerald-500/10' },
    { key: 'FWD', title: 'Forwards (FWD)', accent: 'text-rose-300 border-rose-500/30 bg-rose-500/10' },
  ];

  return (
    <div className="space-y-6">
      {/* Top Back Navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/"
          className="inline-flex items-center gap-2 rounded-xl border border-white/[0.08] bg-[#0C1217] px-3 py-1.5 text-xs font-semibold text-slate-300 transition-colors hover:border-emerald-500/40 hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5 text-emerald-400" />
          Back to Broadcast Hub
        </Link>

        <span className="rounded-lg border border-white/[0.08] bg-[#0C1217] px-2.5 py-1 font-mono text-[11px] text-slate-400">
          {teamData?.isDemo ? 'DEMO CLUB PROFILE' : 'LIVE DATABASE PROFILE'}
        </span>
      </div>

      {/* Club Telemetry Hero */}
      <section className="telemetry-panel relative overflow-hidden rounded-2xl p-5 sm:p-6">
        <div className="pointer-events-none absolute -right-16 -top-16 h-56 w-56 rounded-full bg-emerald-500/10 blur-3xl" />

        <div className="relative z-10 flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-start gap-4">
            <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl border border-emerald-500/35 bg-emerald-500/15 font-mono text-lg font-bold text-emerald-300">
              {teamCode}
            </div>
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                {team.countryName && (
                  <span className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-slate-300">
                    {team.countryName}
                  </span>
                )}
                {team.foundedYear && (
                  <span className="font-mono text-[11px] text-slate-400">
                    Est. {team.foundedYear}
                  </span>
                )}
              </div>
              <h1 className="text-2xl font-bold tracking-tight text-white sm:text-3xl">
                {team.name}
              </h1>
              <div className="flex flex-wrap items-center gap-4 text-xs text-slate-400">
                {team.managerName && (
                  <span className="inline-flex items-center gap-1.5">
                    <UserCheck className="h-3.5 w-3.5 text-emerald-400" />
                    Manager: <span className="font-medium text-slate-200">{team.managerName}</span>
                  </span>
                )}
                {team.venueName && (
                  <span className="inline-flex items-center gap-1.5">
                    <MapPin className="h-3.5 w-3.5 text-sky-400" />
                    {team.venueName}
                    {team.venueCapacity ? ` (${team.venueCapacity.toLocaleString()})` : ''}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-xl border border-white/[0.07] bg-[#070B0E]/85 px-4 py-3">
              <p className="font-mono text-[10px] text-slate-400">ELO RATING</p>
              <p className="mt-1 text-xl font-bold text-emerald-300">
                <RollingNumber value={Math.round(team.currentElo)} />
              </p>
            </div>
            <div className="rounded-xl border border-white/[0.07] bg-[#070B0E]/85 px-4 py-3">
              <p className="font-mono text-[10px] text-slate-400">SQUAD SIZE</p>
              <p className="mt-1 text-xl font-bold text-white">
                <RollingNumber value={team.squad.length} />
              </p>
            </div>
            <div className="rounded-xl border border-white/[0.07] bg-[#070B0E]/85 px-4 py-3">
              <p className="font-mono text-[10px] text-slate-400">VALUATION</p>
              <p className="mt-1 font-mono text-lg font-bold text-sky-300">
                {formatMarketValue(team.marketValueEur)}
              </p>
            </div>
            <div className="rounded-xl border border-white/[0.07] bg-[#070B0E]/85 px-4 py-3">
              <p className="font-mono text-[10px] text-slate-400">RECENT FORM</p>
              <div className="mt-1.5 flex items-center gap-1">
                {formTokens.length > 0 ? (
                  formTokens.map((t, i) => (
                    <span
                      key={`${t}-${i}`}
                      className={cn(
                        'flex h-5 w-5 items-center justify-center rounded font-mono text-[10px] font-bold',
                        t === 'W'
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : t === 'D'
                            ? 'bg-amber-500/20 text-amber-300'
                            : 'bg-rose-500/20 text-rose-300',
                      )}
                    >
                      {t}
                    </span>
                  ))
                ) : (
                  <span className="font-mono text-xs text-slate-500">—</span>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ELO Trend & Recent Results */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <section className="telemetry-panel rounded-2xl p-4 sm:p-5 lg:col-span-7">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <TrendingUp className="h-4 w-4 text-emerald-400" />
              <h2 className="text-sm font-bold tracking-wide text-white">CLUB ELO TRAJECTORY</h2>
            </div>
            <span className="font-mono text-[11px] text-slate-400">
              Current: {Math.round(team.currentElo)}
            </span>
          </div>

          <div className="h-56 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={eloChartData} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                <defs>
                  <linearGradient id="eloFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#10B981" stopOpacity={0.42} />
                    <stop offset="95%" stopColor="#10B981" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="rgba(255,255,255,0.06)" strokeDasharray="3 3" vertical={false} />
                <XAxis
                  dataKey="dateLabel"
                  tick={{ fill: '#64748B', fontSize: 10, fontFamily: 'monospace' }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  domain={['auto', 'auto']}
                  tick={{ fill: '#64748B', fontSize: 10, fontFamily: 'monospace' }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#070B0E',
                    borderColor: 'rgba(255,255,255,0.14)',
                    borderRadius: '12px',
                    fontSize: '12px',
                    fontFamily: 'monospace',
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="elo"
                  stroke="#10B981"
                  strokeWidth={2.2}
                  fill="url(#eloFill)"
                  isAnimationActive={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </section>

        <section className="telemetry-panel rounded-2xl p-4 sm:p-5 lg:col-span-5">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Calendar className="h-4 w-4 text-sky-400" />
              <h2 className="text-sm font-bold tracking-wide text-white">RECENT RESULTS</h2>
            </div>
            <span className="font-mono text-[11px] text-slate-400">
              {team.recentMatches.length} MATCHES
            </span>
          </div>

          {team.recentMatches.length === 0 ? (
            <p className="text-xs text-slate-400">No completed fixtures logged yet.</p>
          ) : (
            <div className="space-y-2">
              {team.recentMatches.slice(0, 6).map((m) => {
                const outcome = getMatchOutcomeForTeam(m, team);
                return (
                  <Link
                    key={m.id}
                    href={`/match/${encodeURIComponent(m.id)}`}
                    className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-[#070B0E]/80 px-3 py-2.5 text-xs transition-colors hover:border-emerald-500/40"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="font-mono text-[10px] text-slate-500">
                        {m.competitionShortName || m.competitionName} • {m.kickoffAt.slice(0, 10)}
                      </p>
                      <p className="mt-0.5 truncate font-medium text-white">
                        {m.homeShortName || m.homeTeamName} vs {m.awayShortName || m.awayTeamName}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <span className="rounded bg-white/[0.06] px-2 py-0.5 font-mono font-bold text-white">
                        {m.homeScore}–{m.awayScore}
                      </span>
                      <span
                        className={cn(
                          'flex h-6 w-6 items-center justify-center rounded font-mono text-[11px] font-bold',
                          outcome === 'W'
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : outcome === 'D'
                              ? 'bg-amber-500/20 text-amber-300'
                              : 'bg-rose-500/20 text-rose-300',
                        )}
                      >
                        {outcome}
                      </span>
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Full Squad Roster Grouped by GK / DEF / MID / FWD */}
      <section className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-emerald-400" />
            <h2 className="text-base font-bold tracking-wide text-white">
              FIRST-TEAM SQUAD ROSTER
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-1 rounded-xl border border-white/[0.08] bg-[#0C1217] p-1">
            {(['ALL', 'GK', 'DEF', 'MID', 'FWD'] as SquadGroupKey[]).map((key) => (
              <button
                key={key}
                type="button"
                onClick={() => setPosFilter(key)}
                className={cn(
                  'rounded-lg px-3 py-1 font-mono text-[11px] font-semibold transition-colors',
                  posFilter === key
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : 'text-slate-400 hover:text-white',
                )}
              >
                {key}
              </button>
            ))}
          </div>
        </div>

        {team.squad.length === 0 ? (
          <div className="telemetry-panel rounded-2xl p-8 text-center text-sm text-slate-400">
            Squad roster telemetry pending synchronization.
          </div>
        ) : (
          <div className="space-y-6">
            {visibleGroups
              .filter((g) => posFilter === 'ALL' || posFilter === g.key)
              .map((group) => {
                const players = groupedSquad[group.key];
                if (players.length === 0) return null;

                return (
                  <div key={group.key} className="space-y-3">
                    <div className="flex items-center justify-between border-b border-white/[0.07] pb-2">
                      <div className="flex items-center gap-2">
                        <Shield className="h-3.5 w-3.5 text-slate-400" />
                        <h3 className="text-sm font-bold text-white">{group.title}</h3>
                      </div>
                      <span className="font-mono text-[11px] text-slate-400">
                        {players.length} PLAYERS
                      </span>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                      {players.map((p) => {
                        const age = calcAge(p.dateOfBirth);
                        return (
                          <Link
                            key={p.id}
                            href={`/player/${encodeURIComponent(p.id)}`}
                            className="telemetry-panel group flex items-center justify-between gap-3 rounded-xl p-3.5 transition-all hover:border-emerald-500/45 hover:bg-[#101820]"
                          >
                            <div className="flex min-w-0 items-center gap-3">
                              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-[#070B0E] font-mono text-sm font-bold text-emerald-300 group-hover:border-emerald-400/50">
                                #{p.shirtNumber ?? '–'}
                              </div>
                              <div className="min-w-0">
                                <p className="truncate text-sm font-semibold text-white group-hover:text-emerald-300">
                                  {p.name}
                                </p>
                                <p className="font-mono text-[11px] text-slate-400">
                                  {age != null ? `Age ${age}` : 'Senior Squad'}
                                  {p.marketValueEur
                                    ? ` • ${formatMarketValue(p.marketValueEur)}`
                                    : ''}
                                </p>
                              </div>
                            </div>

                            <span
                              className={cn(
                                'shrink-0 rounded-md border px-2 py-0.5 font-mono text-[10px] font-bold',
                                group.accent,
                              )}
                            >
                              {p.position ?? group.key}
                            </span>
                          </Link>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
          </div>
        )}
      </section>
    </div>
  );
}
