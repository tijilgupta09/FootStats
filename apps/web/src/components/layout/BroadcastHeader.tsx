'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useMemo } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Activity,
  Flame,
  Newspaper,
  Radio,
  Search,
  Sparkles,
  Trophy,
  X,
  Zap,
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
          label: 'LIVE TELEMETRY',
          dot: 'bg-emerald-400',
          border: 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300',
        }
      : connectionStatus === 'reconnecting' || connectionStatus === 'connecting'
        ? {
            label: 'SYNCING FEED',
            dot: 'bg-amber-400',
            border: 'border-amber-500/35 bg-amber-500/10 text-amber-300',
          }
        : {
            label: dataSource === 'live' ? 'REST POLL' : 'SIMULATION FEED',
            dot: 'bg-sky-400',
            border: 'border-sky-500/35 bg-sky-500/10 text-sky-300',
          };

  const firstCompId = liveGroups?.[0]?.competition?.id || 'comp-epl';

  const navItems = [
    { href: '/', label: 'Broadcast Hub', icon: Radio },
    { href: `/match/${tickerMatches[0]?.id || 'demo-ucl-ars-rma'}`, label: 'Match Center', icon: Activity },
    { href: `/competition/${firstCompId}`, label: 'Competitions', icon: Trophy },
    { href: '/news', label: 'Intel Feed', icon: Newspaper },
    { href: '/search', label: 'Scout Search', icon: Search },
  ];

  return (
    <header className="sticky top-0 z-50 border-b border-white/[0.08] bg-[#070B0E]/90 backdrop-blur-xl">
      {/* Main Broadcast Control Bar */}
      <div className="mx-auto flex h-14 max-w-[1440px] items-center justify-between gap-4 px-4 sm:px-6">
        <div className="flex items-center gap-6">
          <Link href="/" className="group flex items-center gap-2.5">
            <div className="relative flex h-8 w-8 items-center justify-center rounded-lg border border-emerald-400/40 bg-emerald-500/15 shadow-[0_0_20px_rgba(16,185,129,0.25)]">
              <Zap className="h-4 w-4 text-emerald-400 transition-transform duration-300 group-hover:scale-110" />
            </div>
            <div className="leading-none">
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-bold tracking-wider text-white">FOOTSTATS</span>
                <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-widest text-emerald-300">
                  OPTA-SYNC
                </span>
              </div>
              <p className="mt-0.5 text-[10px] uppercase tracking-[0.18em] text-slate-400">
                Tactical Command Center
              </p>
            </div>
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
                    'flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors',
                    isActive
                      ? 'bg-white/[0.08] text-white'
                      : 'text-slate-400 hover:bg-white/[0.04] hover:text-slate-200',
                  )}
                >
                  <Icon className={cn('h-3.5 w-3.5', isActive ? 'text-emerald-400' : 'text-slate-500')} />
                  {item.label}
                </Link>
              );
            })}
          </nav>
        </div>

        {/* Right Telemetry Indicators */}
        <div className="flex items-center gap-2.5">
          <div className="hidden items-center gap-2 rounded-lg border border-white/[0.08] bg-[#0C1217] px-2.5 py-1 sm:flex">
            <Trophy className="h-3.5 w-3.5 text-amber-400" />
            <span className="text-[11px] text-slate-400">ACTIVE FIXTURES</span>
            <RollingNumber
              value={activeLiveCount}
              className="text-xs font-bold text-white"
              highlightOnChange
            />
          </div>

          <div
            className={cn(
              'flex items-center gap-2 rounded-full border px-3 py-1 font-mono text-[11px] font-semibold tracking-wider',
              statusPill.border,
            )}
          >
            <span className="relative flex h-2 w-2">
              <span
                className={cn(
                  'absolute inline-flex h-full w-full animate-ping rounded-full opacity-75',
                  statusPill.dot,
                )}
              />
              <span className={cn('relative inline-flex h-2 w-2 rounded-full', statusPill.dot)} />
            </span>
            {statusPill.label}
          </div>
        </div>
      </div>

      {/* Mobile Quick Navigation Strip */}
      <div className="flex items-center gap-1 overflow-x-auto border-t border-white/[0.05] bg-[#080C10] px-4 py-1.5 md:hidden">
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
                'flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors',
                isActive
                  ? 'bg-emerald-500/15 text-emerald-300'
                  : 'text-slate-400 hover:bg-white/[0.04] hover:text-white',
              )}
            >
              <Icon className="h-3 w-3" />
              {item.label}
            </Link>
          );
        })}
      </div>

      {/* Persistent Live Broadcast Ticker Strip */}
      <div className="border-t border-white/[0.05] bg-[#090E12]">
        <div className="mx-auto flex h-9 max-w-[1440px] items-center overflow-hidden px-4 sm:px-6">
          <div className="mr-3 flex shrink-0 items-center gap-1.5 border-r border-white/[0.08] pr-3">
            <Sparkles className="h-3 w-3 text-emerald-400" />
            <span className="font-mono text-[10px] font-bold uppercase tracking-[0.18em] text-emerald-400">
              WIRE
            </span>
          </div>

          <div className="relative flex-1 overflow-hidden">
            <div className="ticker-marquee flex items-center gap-3">
              {[...tickerMatches, ...tickerMatches].map((m, idx) => {
                const live = isLiveMatchStatus(m.status);
                return (
                  <Link
                    key={`${m.id}-${idx}`}
                    href={`/match/${m.id}`}
                    className="group flex shrink-0 items-center gap-2 rounded-md border border-white/[0.06] bg-[#0E151B] px-2.5 py-1 text-[11px] transition-colors hover:border-emerald-500/40 hover:bg-[#121C24]"
                  >
                    <span className="font-mono text-[10px] font-semibold text-slate-500">
                      {m.competitionCode}
                    </span>
                    <span className="font-semibold text-slate-200 group-hover:text-white">
                      {getTeamInitials(m.homeTeam.name, m.homeTeam.shortName)}
                    </span>
                    <span className="rounded bg-black/50 px-1.5 py-0.5 font-mono text-[11px] font-bold tabular-nums text-white">
                      {m.homeScore}–{m.awayScore}
                    </span>
                    <span className="font-semibold text-slate-200 group-hover:text-white">
                      {getTeamInitials(m.awayTeam.name, m.awayTeam.shortName)}
                    </span>
                    <span
                      className={cn(
                        'font-mono text-[10px] font-bold tabular-nums',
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

      {/* Global Goal / Card / VAR Flash Alert Banner */}
      <AnimatePresence>
        {activeFlashes.length > 0 && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.22 }}
            className="overflow-hidden border-t border-amber-400/30 bg-gradient-to-r from-emerald-950/90 via-[#0C1915] to-amber-950/80"
          >
            <div className="mx-auto flex max-w-[1440px] flex-col gap-1.5 px-4 py-2 sm:px-6">
              {activeFlashes.slice(0, 2).map((flash) => {
                const isGoal = flash.flashType === 'GOAL' || flash.flashType === 'PENALTY';
                return (
                  <div
                    key={flash.id}
                    className="flex items-center justify-between gap-3 rounded-lg border border-white/10 bg-black/35 px-3 py-1.5"
                  >
                    <Link
                      href={`/match/${flash.matchId}`}
                      className="flex min-w-0 flex-1 items-center gap-2.5"
                    >
                      <span
                        className={cn(
                          'inline-flex shrink-0 items-center gap-1 rounded px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider',
                          isGoal
                            ? 'bg-emerald-500 text-black shadow-[0_0_16px_rgba(16,185,129,0.75)]'
                            : 'bg-amber-500 text-black',
                        )}
                      >
                        <Flame className="h-3 w-3" />
                        {flash.flashType}
                      </span>
                      <span className="truncate text-xs font-semibold text-white">
                        {flash.message}
                      </span>
                      {flash.homeTeam && flash.awayTeam && (
                        <span className="hidden shrink-0 font-mono text-xs font-bold text-emerald-300 sm:inline">
                          {flash.homeTeam} {flash.homeScore ?? 0}–{flash.awayScore ?? 0} {flash.awayTeam}
                        </span>
                      )}
                    </Link>
                    <button
                      type="button"
                      onClick={() => dismissFlash(flash.id)}
                      aria-label="Dismiss alert"
                      className="rounded p-1 text-slate-400 transition-colors hover:bg-white/10 hover:text-white"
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
