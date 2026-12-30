'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useMemo } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Activity,
  Flame,
  Newspaper,
  Search,
  Trophy,
  X,
} from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import type { CompetitionMatchGroup } from '@footstats/shared-types';
import { api } from '@/lib/api';
import { DEMO_COMPETITION_GROUPS } from '@/lib/demo-telemetry';
import { useLiveStore } from '@/store/useLiveStore';
import { RollingNumber } from '@/components/ui/RollingNumber';
import { cn, isLiveMatchStatus } from '@/lib/utils';

export function BroadcastHeader() {
  const pathname = usePathname();
  const storeLiveCount = useLiveStore((s) => s.liveMatchCount);
  const matchOverrides = useLiveStore((s) => s.matchOverrides);
  const activeFlashes = useLiveStore((s) => s.activeFlashes);
  const dismissFlash = useLiveStore((s) => s.dismissFlash);

  const { data: liveGroups } = useQuery<CompetitionMatchGroup[]>({
    queryKey: ['matches', 'live', 'ticker'],
    queryFn: async () => {
      try {
        return await api.matches.getLive();
      } catch {
        return DEMO_COMPETITION_GROUPS;
      }
    },
    staleTime: 15_000,
  });

  const liveMatches = useMemo(() => {
    const groups = liveGroups && liveGroups.length > 0 ? liveGroups : DEMO_COMPETITION_GROUPS;
    return groups.flatMap((group) =>
      group.matches.map((m) => {
        const overlay = matchOverrides[m.id];
        return {
          ...m,
          status: overlay?.status ?? m.status,
        };
      }),
    );
  }, [liveGroups, matchOverrides]);

  const activeLiveCount = useMemo(() => {
    if (storeLiveCount > 0) return storeLiveCount;
    return liveMatches.filter((m) => isLiveMatchStatus(m.status)).length;
  }, [storeLiveCount, liveMatches]);

  const firstCompId = liveGroups?.[0]?.competition?.id || 'comp-epl';
  const featuredMatchId = liveMatches[0]?.id || 'demo-ucl-ars-rma';

  const navItems = [
    { href: '/', label: 'Matches', shortLabel: 'Matches', icon: Trophy },
    { href: `/match/${featuredMatchId}`, label: 'Match Center', shortLabel: 'Center', icon: Activity },
    { href: `/competition/${firstCompId}`, label: 'Tables', shortLabel: 'Tables', icon: Trophy },
    { href: '/news', label: 'News', shortLabel: 'News', icon: Newspaper },
    { href: '/search', label: 'Search', shortLabel: 'Search', icon: Search },
  ];

  const competitionQuickLinks = [
    { href: `/competition/${firstCompId}`, label: 'Premier League' },
    { href: '/competition/comp-ucl', label: 'Champions League' },
    { href: '/competition/comp-laliga', label: 'La Liga' },
    { href: '/competition/comp-seriea', label: 'Serie A' },
    { href: '/competition/comp-bundesliga', label: 'Bundesliga' },
  ];

  return (
    <header className="sticky top-0 z-50 border-b border-[#1E2F27] bg-[#08100D]/95 backdrop-blur-md">
      {/* Subtle Stadium Floodlight Top Hairline */}
      <div className="h-[2px] w-full bg-gradient-to-r from-transparent via-emerald-500/70 to-transparent" />

      {/* Primary Top Navigation */}
      <div className="mx-auto flex h-14 max-w-[1360px] items-center justify-between gap-4 px-4 sm:px-6">
        <div className="flex items-center gap-6">
          <Link href="/" className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-emerald-500/45 bg-emerald-500/15 font-mono text-xs font-bold text-emerald-300 shadow-[0_0_14px_rgba(16,185,129,0.2)]">
              FS
            </div>
            <div className="flex flex-col leading-none">
              <span className="text-base font-bold tracking-tight text-white">FootStats</span>
              <span className="hidden font-mono text-[9px] uppercase tracking-[0.18em] text-emerald-400/75 sm:inline">
                Matchday Live
              </span>
            </div>
          </Link>

          <nav className="hidden items-center gap-1 md:flex" aria-label="Main navigation">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive =
                item.href === '/'
                  ? pathname === '/'
                  : pathname?.startsWith(item.href.split('/').slice(0, 2).join('/'));
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={cn(
                    'flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors',
                    isActive
                      ? 'border-emerald-500/35 bg-[#0E1713] text-white'
                      : 'border-transparent text-slate-400 hover:bg-[#0E1713] hover:text-slate-100',
                  )}
                >
                  <Icon className={cn('h-3.5 w-3.5', isActive ? 'text-emerald-400' : 'text-slate-500')} />
                  {item.label}
                </Link>
              );
            })}
          </nav>
        </div>

        {/* Single Clean Live Status Indicator */}
        <div className="flex items-center">
          <div className="flex items-center gap-2 rounded-full border border-emerald-500/30 bg-[#0E1713] px-3 py-1.5 text-xs shadow-[0_0_12px_rgba(16,185,129,0.12)]">
            <span className="relative flex h-2 w-2">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
            </span>
            <RollingNumber
              value={activeLiveCount}
              className="font-mono text-xs font-bold tabular-nums text-white"
              highlightOnChange
            />
            <span className="text-[11px] font-semibold text-emerald-300">Live</span>
          </div>
        </div>
      </div>

      {/* Responsive Mobile Navigation Bar (fits cleanly inside 393px with zero clipping) */}
      <nav
        aria-label="Mobile navigation"
        className="grid grid-cols-5 border-t border-[#1E2F27] bg-[#0A130F] px-1 py-1 md:hidden"
      >
        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive =
            item.href === '/'
              ? pathname === '/'
              : pathname?.startsWith(item.href.split('/').slice(0, 2).join('/'));
          return (
            <Link
              key={`mob-${item.href}`}
              href={item.href}
              className={cn(
                'flex flex-col items-center justify-center gap-0.5 rounded-md px-1 py-1.5 text-[10px] font-semibold transition-colors',
                isActive
                  ? 'bg-[#13221B] text-emerald-300'
                  : 'text-slate-400 hover:bg-[#0E1713] hover:text-white',
              )}
            >
              <Icon className={cn('h-3.5 w-3.5', isActive ? 'text-emerald-400' : 'text-slate-400')} />
              <span className="leading-none">{item.shortLabel}</span>
            </Link>
          );
        })}
      </nav>

      {/* Matchday Quick-Nav Bar (Desktop/Tablet) */}
      <div className="hidden border-t border-[#1E2F27] bg-[#0E1713]/90 sm:block">
        <div className="mx-auto flex h-9 max-w-[1360px] items-center justify-between gap-4 px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-2 overflow-x-auto no-scrollbar">
            <span className="shrink-0 font-mono text-[10px] font-bold uppercase tracking-[0.16em] text-emerald-400/80">
              Matchday
            </span>
            <span className="h-3 w-px shrink-0 bg-[#1E2F27]" />
            {competitionQuickLinks.map((comp) => (
              <Link
                key={comp.href}
                href={comp.href}
                className="shrink-0 rounded-md px-2 py-0.5 text-[11px] font-medium text-slate-300 transition-colors hover:bg-[#13221B] hover:text-white"
              >
                {comp.label}
              </Link>
            ))}
          </div>

          <Link
            href={`/match/${featuredMatchId}`}
            className="hidden shrink-0 items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-emerald-300 transition-colors hover:text-emerald-200 lg:inline-flex"
          >
            <Activity className="h-3 w-3" />
            Featured Match Center →
          </Link>
        </div>
      </div>

      {/* Live Goal / Card / VAR Flash Alert Banner */}
      <AnimatePresence>
        {activeFlashes.length > 0 && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="overflow-hidden border-t border-emerald-500/35 bg-[#0E1E16]"
          >
            <div className="mx-auto flex max-w-[1360px] flex-col gap-1.5 px-4 py-1.5 sm:px-6">
              {activeFlashes.slice(0, 2).map((flash) => {
                const isGoal = flash.flashType === 'GOAL' || flash.flashType === 'PENALTY';
                return (
                  <div
                    key={flash.id}
                    className="flex items-center justify-between gap-3 rounded-lg border border-[#1E2F27] bg-[#08100D] px-3 py-1.5"
                  >
                    <Link
                      href={`/match/${flash.matchId}`}
                      className="flex min-w-0 flex-1 items-center gap-2.5"
                    >
                      <span
                        className={cn(
                          'inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider',
                          isGoal ? 'bg-emerald-500 text-black' : 'bg-amber-500 text-black',
                        )}
                      >
                        <Flame className="h-3 w-3" />
                        {flash.flashType}
                      </span>
                      <span className="truncate text-xs font-semibold text-white">
                        {flash.message}
                      </span>
                      {flash.homeTeam && flash.awayTeam && (
                        <span className="hidden shrink-0 font-mono text-xs font-bold tabular-nums text-emerald-400 sm:inline">
                          {flash.homeTeam} {flash.homeScore ?? 0}-{flash.awayScore ?? 0}{' '}
                          {flash.awayTeam}
                        </span>
                      )}
                    </Link>
                    <button
                      type="button"
                      onClick={() => dismissFlash(flash.id)}
                      aria-label="Dismiss alert"
                      className="rounded p-1 text-slate-400 transition-colors hover:bg-[#0E1713] hover:text-white"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </header>
  );
}
