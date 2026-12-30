'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  Search,
  Shield,
  Trophy,
  User,
} from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import type { SearchResponse, SearchResult } from '@footstats/shared-types';
import { api, DEMO_MODE } from '@/lib/api';
import { searchDemoCatalog } from '@/lib/demo-telemetry';
import { cn, getTeamInitials } from '@/lib/utils';

type EntityFilter = 'ALL' | 'TEAM' | 'PLAYER' | 'COMPETITION';

const QUICK_SUGGESTIONS = [
  'Arsenal',
  'Real Madrid',
  'Bukayo Saka',
  'Premier League',
  'Mbappe',
  'Liverpool',
];

function getEntityHref(item: SearchResult): string {
  switch (item.type) {
    case 'COMPETITION':
      return `/competition/${encodeURIComponent(item.id)}`;
    case 'PLAYER':
      return `/player/${encodeURIComponent(item.id)}`;
    case 'TEAM':
    default:
      return `/team/${encodeURIComponent(item.id)}`;
  }
}

function ScoutSearchContent() {
  const searchParams = useSearchParams();
  const initialQuery = searchParams?.get('q') ?? '';

  const [inputValue, setInputValue] = useState(initialQuery);
  const [debouncedQuery, setDebouncedQuery] = useState(initialQuery);
  const [typeFilter, setTypeFilter] = useState<EntityFilter>('ALL');

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(inputValue.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [inputValue]);

  const {
    data: searchData,
    isFetching,
    isError: isSearchError,
    refetch: refetchSearch,
  } = useQuery<{
    response: SearchResponse;
    isDemo: boolean;
  }>({
    queryKey: ['scout-search', debouncedQuery],
    enabled: debouncedQuery.length >= 2,
    queryFn: async () => {
      try {
        const res = await api.search.query(debouncedQuery, 24);
        return { response: res, isDemo: false };
      } catch (err) {
        if (DEMO_MODE) {
          return { response: searchDemoCatalog(debouncedQuery), isDemo: true };
        }
        throw err;
      }
    },
    staleTime: 20_000,
  });

  const filteredResults = useMemo(() => {
    const all = searchData?.response.results ?? [];
    if (typeFilter === 'ALL') return all;
    return all.filter((r) => r.type === typeFilter);
  }, [searchData?.response.results, typeFilter]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/"
          className="inline-flex items-center gap-2 rounded-md border border-[#21262D] bg-[#161B22] px-3 py-1.5 text-xs font-semibold text-slate-300 transition-colors hover:border-[#30363D] hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5 text-slate-400" />
          Matches
        </Link>

        {debouncedQuery.length >= 2 && searchData && (
          <span className="rounded-lg border border-white/[0.08] bg-[#0C1217] px-2.5 py-1 font-mono text-[11px] text-slate-400">
            {searchData.response.total} matches in {searchData.response.processingTimeMs}ms
            {searchData.isDemo ? ' (Demo)' : ''}
          </span>
        )}
      </div>

      {/* Search Header */}
      <section className="rounded-lg border border-[#21262D] bg-[#161B22] p-4 sm:p-5">
        <h1 className="text-xl font-bold tracking-tight text-white sm:text-2xl">
          Search Teams, Players &amp; Leagues
        </h1>

        <div className="relative mt-4">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-emerald-400" />
          <input
            type="text"
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            placeholder="Search club, player, or competition (min 2 characters)..."
            autoFocus
            className="h-11 w-full rounded-md border border-[#21262D] bg-[#0D1117] pl-10 pr-4 text-sm text-white placeholder:text-slate-500 focus:border-[#30363D] focus:outline-none"
          />
        </div>

        {/* Type Filter Tabs */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 rounded-xl border border-white/[0.08] bg-[#070B0E] p-1">
            {(['ALL', 'TEAM', 'PLAYER', 'COMPETITION'] as EntityFilter[]).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setTypeFilter(tab)}
                className={cn(
                  'rounded-lg px-3 py-1 font-mono text-[11px] font-semibold transition-colors',
                  typeFilter === tab
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : 'text-slate-400 hover:text-white',
                )}
              >
                {tab}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {QUICK_SUGGESTIONS.map((chip) => (
              <button
                key={chip}
                type="button"
                onClick={() => setInputValue(chip)}
                className="rounded-lg border border-white/[0.07] bg-white/[0.03] px-2.5 py-1 font-mono text-[10px] text-slate-300 transition-colors hover:border-emerald-500/40 hover:text-emerald-300"
              >
                {chip}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Search Results */}
      {isSearchError && !DEMO_MODE && (
        <section
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-amber-200"
        >
          <span>Live feed unavailable — check API Gateway</span>
          <button
            type="button"
            onClick={() => void refetchSearch()}
            className="rounded-lg border border-amber-500/40 bg-[#08100D] px-3 py-1 font-mono text-[11px] font-semibold text-amber-200 hover:bg-amber-500/20"
          >
            Retry
          </button>
        </section>
      )}
      {debouncedQuery.length < 2 ? (
        <div className="telemetry-panel rounded-2xl p-10 text-center text-sm text-slate-400">
          Enter at least <span className="font-mono text-emerald-300">2 characters</span> or click a
          quick scout suggestion above to query clubs, players, and leagues.
        </div>
      ) : isFetching && filteredResults.length === 0 ? (
        <div className="telemetry-panel rounded-2xl p-10 text-center text-sm text-slate-400">
          Scanning FootStats scout index for &ldquo;{debouncedQuery}&rdquo;...
        </div>
      ) : filteredResults.length === 0 ? (
        <div className="telemetry-panel rounded-2xl p-10 text-center text-sm text-slate-400">
          No teams, players, or competitions matched &ldquo;{debouncedQuery}&rdquo;.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          {filteredResults.map((item) => {
            const Icon =
              item.type === 'COMPETITION'
                ? Trophy
                : item.type === 'PLAYER'
                  ? User
                  : Shield;

            const badgeColor =
              item.type === 'COMPETITION'
                ? 'border-amber-500/30 bg-amber-500/15 text-amber-300'
                : item.type === 'PLAYER'
                  ? 'border-sky-500/30 bg-sky-500/15 text-sky-300'
                  : 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300';

            return (
              <Link
                key={`${item.type}-${item.id}`}
                href={getEntityHref(item)}
                className="telemetry-panel group flex items-center justify-between gap-3 rounded-xl p-4 transition-all hover:border-emerald-500/45"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-[#070B0E] font-mono text-xs font-bold text-emerald-300">
                    {getTeamInitials(item.name, item.subtitle)}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={cn(
                          'inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase',
                          badgeColor,
                        )}
                      >
                        <Icon className="h-2.5 w-2.5" />
                        {item.type}
                      </span>
                    </div>
                    <p className="mt-1 truncate text-sm font-semibold text-white group-hover:text-emerald-300">
                      {item.name}
                    </p>
                    {item.subtitle && (
                      <p className="truncate font-mono text-[11px] text-slate-400">
                        {item.subtitle}
                      </p>
                    )}
                  </div>
                </div>

                <ArrowUpRight className="h-4 w-4 shrink-0 text-slate-500 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-emerald-400" />
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function ScoutSearchPage() {
  return (
    <Suspense
      fallback={
        <div className="telemetry-panel rounded-2xl p-10 text-center font-mono text-xs text-slate-400">
          Initializing Scout Search...
        </div>
      }
    >
      <ScoutSearchContent />
    </Suspense>
  );
}
