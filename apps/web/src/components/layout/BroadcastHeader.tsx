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
import { cn, formatMinute, getTeamInitials, isLiveMatchStatus } from '@/lib/utils';

export function BroadcastHeader() {
  const pathname = usePathname();
  const connectionStatus = useLiveStore((s) => s.connectionStatus);
  const dataSource = useLiveStore((s) => s.dataSource);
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

  const tickerMatches = useMemo(() => {
    const groups = liveGroups && liveGroups.length > 0 ? liveGroups : DEMO_COMPETITION_GROUPS;
    return groups.flatMap((group) =>
      group.matches.map((m) => {
        const overlay = matchOverrides[m.id];
        return {
          ...m,
          competitionCode: group.competition.code || group.competition.shortName || 'LIVE',
          homeScore: overlay?.homeScore ?? m.homeScore,
          awayScore: overlay?.awayScore ?? m.awayScore,
          status: overlay?.status ?? m.status,
          minute: overlay?.minute ?? m.minute,
          addedTime: overlay?.addedTime ?? m.addedTime,
        };
      }),
    );
  }, [liveGroups, matchOverrides]);

  const activeLiveCount = useMemo(() => {
    if (storeLiveCount > 0) return storeLiveCount;
    return tickerMatches.filter((m) => isLiveMatchStatus(m.status)).length;
  }, [storeLiveCount, tickerMatches]);

  const statusPill =
    connectionStatus === 'connected'
      ? {
          label: 'LIVE WS',
          dot: 'bg-emerald-400',
          border: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
        }
      : connectionStatus === 'reconnecting' || connectionStatus === 'connecting'
        ? {
            label: 'SYNCING',
            dot: 'bg-amber-400',
            border: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
          }
        : {
            label: dataSource === 'live' ? 'REST' : 'DEMO',
            dot: 'bg-slate-400',
            border: 'border-[#30363D] bg-[#161B22] text-slate-300',
          };

  const firstCompId = liveGroups?.[0]?.competition?.id || 'comp-epl';

  const navItems = [
    { href: '/', label: 'Matches', icon: Trophy },
    { href: `/match/${tickerMatches[0]?.id || 'demo-ucl-ars-rma'}`, label: 'Match Center', icon: Activity },
    { href: `/competition/${firstCompId}`, label: 'Tables', icon: Trophy },
    { href: '/news', label: 'News', icon: Newspaper },
    { href: '/search', label: 'Search', icon: Search },
  ];

  return (
    <header className="sticky top-0 z-50 border-b border-[#21262D] bg-[#0D1117]">
      {/* Primary Top Navigation */}
      <div className="mx-auto flex h-13 max-w-[1360px] items-center justify-between gap-4 px-4 py-2 sm:px-6">
        <div className="flex items-center gap-6">
          <Link href="/" className="flex items-center gap-2.5">
            <div className="flex h-7 w-7 items-center justify-center rounded-md border border-emerald-500/40 bg-emerald-500/15 font-mono text-xs font-bold text-emerald-400">
              FS
            </div>
            <span className="text-base font-bold tracking-tight text-white">FootStats</span>
          </Link>

          <nav className="hidden items-center gap-1 md:flex">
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
                    'flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors',
                    isActive
                      ? 'bg-[#161B22] text-white border border-[#30363D]'
                      : 'text-slate-400 hover:bg-[#161B22] hover:text-slate-200 border border-transparent',
                  )}
                >
                  <Icon className={cn('h-3.5 w-3.5', isActive ? 'text-emerald-400' : 'text-slate-500')} />
                  {item.label}
                </Link>
              );
            })}
          </nav>
        </div>

        {/* Right Status Indicators */}
        <div className="flex items-center gap-2">
          <div className="hidden items-center gap-1.5 rounded-md border border-[#21262D] bg-[#161B22] px-2.5 py-1 text-xs sm:flex">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
            <RollingNumber
              value={activeLiveCount}
              className="font-mono text-xs font-bold tabular-nums text-white"
              highlightOnChange
            />
            <span className="text-[11px] font-medium text-slate-400">Live</span>
          </div>

          <div
            className={cn(
              'flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-mono text-[10px] font-semibold tracking-wider',
              statusPill.border,
            )}
          >
            <span className={cn('h-1.5 w-1.5 rounded-full', statusPill.dot)} />
            {statusPill.label}
          </div>
        </div>
      </div>

      {/* Mobile Navigation Bar */}
      <div className="flex items-center gap-1 overflow-x-auto border-t border-[#21262D] bg-[#0D1117] px-4 py-1.5 md:hidden">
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
                'flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors',
                isActive
                  ? 'bg-[#161B22] text-white border border-[#30363D]'
                  : 'text-slate-400 hover:bg-[#161B22] hover:text-white',
              )}
            >
              <Icon className="h-3 w-3" />
              {item.label}
            </Link>
          );
        })}
      </div>

      {/* Compact Live Score Strip (Cricbuzz / FotMob Ticker) */}
      <div className="border-t border-[#21262D] bg-[#161B22]">
        <div className="mx-auto flex h-8 max-w-[1360px] items-center overflow-hidden px-4 sm:px-6">
          <div className="mr-3 flex shrink-0 items-center gap-1.5 border-r border-[#30363D] pr-3">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
            <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-slate-300">
              SCORES
            </span>
          </div>

          <div className="relative flex-1 overflow-hidden">
            <div className="ticker-marquee flex items-center gap-2">
              {[...tickerMatches, ...tickerMatches].map((m, idx) => {
                const live = isLiveMatchStatus(m.status);
                return (
                  <Link
                    key={`${m.id}-${idx}`}
                    href={`/match/${m.id}`}
                    className="group flex shrink-0 items-center gap-1.5 rounded border border-[#21262D] bg-[#0D1117] px-2 py-0.5 text-[11px] transition-colors hover:border-[#30363D]"
                  >
                    <span className="font-mono text-[10px] text-slate-500">
                      {m.competitionCode}
                    </span>
                    <span className="font-semibold text-slate-200 group-hover:text-white">
                      {getTeamInitials(m.homeTeam.name, m.homeTeam.shortName)}
                    </span>
                    <span className="font-mono text-[11px] font-bold tabular-nums text-white">
                      {m.homeScore}-{m.awayScore}
                    </span>
                    <span className="font-semibold text-slate-200 group-hover:text-white">
                      {getTeamInitials(m.awayTeam.name, m.awayTeam.shortName)}
                    </span>
                    <span
                      className={cn(
                        'font-mono text-[10px] font-semibold tabular-nums',
                        live ? 'text-emerald-400' : 'text-slate-400',
                      )}
                    >
                      {formatMinute(m.minute, m.addedTime, m.status)}
                    </span>
                  </Link>
                );
              })}
            </div>
          </div>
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
            className="overflow-hidden border-t border-emerald-500/30 bg-[#121D17]"
          >
            <div className="mx-auto flex max-w-[1360px] flex-col gap-1.5 px-4 py-1.5 sm:px-6">
              {activeFlashes.slice(0, 2).map((flash) => {
                const isGoal = flash.flashType === 'GOAL' || flash.flashType === 'PENALTY';
                return (
                  <div
                    key={flash.id}
                    className="flex items-center justify-between gap-3 rounded border border-[#21262D] bg-[#0D1117] px-3 py-1"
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
                      className="rounded p-1 text-slate-400 transition-colors hover:bg-[#161B22] hover:text-white"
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
