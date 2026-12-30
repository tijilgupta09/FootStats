'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Activity,
  CornerDownLeft,
  Eye,
  EyeOff,
  Flame,
  Newspaper,
  Search,
  Trophy,
  X,
} from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import type { CompetitionMatchGroup } from '@footstats/shared-types';
import { api, DEMO_MODE, type CompetitionWithMeta } from '@/lib/api';
import { DEMO_COMPETITION_GROUPS } from '@/lib/demo-telemetry';
import { computeUnifiedLiveCount, useLiveStore } from '@/store/useLiveStore';
import { RollingNumber } from '@/components/ui/RollingNumber';
import { cn } from '@/lib/utils';

export function BroadcastHeader() {
  const pathname = usePathname();
  const router = useRouter();
  const matchOverrides = useLiveStore((s) => s.matchOverrides);
  const activeFlashes = useLiveStore((s) => s.activeFlashes);
  const dismissFlash = useLiveStore((s) => s.dismissFlash);
  const spoilerMode = useLiveStore((s) => s.spoilerMode);
  const revealedMatchIds = useLiveStore((s) => s.revealedMatchIds);
  const hydrateSpoilerMode = useLiveStore((s) => s.hydrateSpoilerMode);
  const toggleSpoilerMode = useLiveStore((s) => s.toggleSpoilerMode);
  const revealMatchScore = useLiveStore((s) => s.revealMatchScore);

  const [cmdOpen, setCmdOpen] = useState(false);
  const [cmdQuery, setCmdQuery] = useState('');
  const cmdInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    hydrateSpoilerMode();
  }, [hydrateSpoilerMode]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setCmdOpen((prev) => !prev);
      } else if (event.key === 'Escape') {
        setCmdOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (cmdOpen) {
      const id = window.setTimeout(() => cmdInputRef.current?.focus(), 20);
      return () => window.clearTimeout(id);
    }
    setCmdQuery('');
    return undefined;
  }, [cmdOpen]);

  const { data: liveGroups } = useQuery<CompetitionMatchGroup[]>({
    queryKey: ['matches', 'live'],
    queryFn: async () => {
      try {
        const res = await api.matches.getLive();
        if (DEMO_MODE && res.length === 0) {
          return DEMO_COMPETITION_GROUPS;
        }
        return res;
      } catch (err) {
        if (DEMO_MODE) {
          return DEMO_COMPETITION_GROUPS;
        }
        throw err;
      }
    },
    refetchInterval: 15_000,
    staleTime: 10_000,
  });

  const { data: competitions } = useQuery<CompetitionWithMeta[]>({
    queryKey: ['competitions', 'list'],
    queryFn: async () => {
      try {
        return await api.competitions.list();
      } catch {
        return [];
      }
    },
    staleTime: 60_000,
  });

  const liveMatches = useMemo(() => {
    const groups =
      liveGroups && liveGroups.length > 0
        ? liveGroups
        : DEMO_MODE
          ? DEMO_COMPETITION_GROUPS
          : [];
    return groups.flatMap((group) =>
      group.matches.map((m) => {
        const overlay = matchOverrides[m.id];
        return {
          ...m,
          homeScore: overlay?.homeScore ?? m.homeScore,
          awayScore: overlay?.awayScore ?? m.awayScore,
          status: overlay?.status ?? m.status,
          competitionName: group.competition?.name ?? '',
        };
      }),
    );
  }, [liveGroups, matchOverrides]);

  const filteredCmdMatches = useMemo(() => {
    const q = cmdQuery.trim().toLowerCase();
    if (!q) return liveMatches.slice(0, 5);
    return liveMatches
      .filter((m) => {
        const home = (m.homeTeam?.name ?? '').toLowerCase();
        const away = (m.awayTeam?.name ?? '').toLowerCase();
        const comp = (m.competitionName ?? '').toLowerCase();
        return home.includes(q) || away.includes(q) || comp.includes(q);
      })
      .slice(0, 6);
  }, [liveMatches, cmdQuery]);

  const activeLiveCount = useMemo(
    () => computeUnifiedLiveCount(liveGroups, matchOverrides),
    [liveGroups, matchOverrides],
  );

  const firstCompId =
    liveGroups?.[0]?.competition?.id ||
    competitions?.[0]?.id ||
    (DEMO_MODE ? 'comp-epl' : '');
  const featuredMatchId = liveMatches[0]?.id || (DEMO_MODE ? 'demo-ucl-ars-rma' : null);

  const navItems = [
    { href: '/', label: 'Matches', shortLabel: 'Matches', icon: Trophy },
    {
      href: featuredMatchId ? `/match/${featuredMatchId}` : '/',
      label: 'Match Center',
      shortLabel: 'Center',
      icon: Activity,
    },
    {
      href: firstCompId ? `/competition/${firstCompId}` : '/',
      label: 'Tables',
      shortLabel: 'Tables',
      icon: Trophy,
    },
    { href: '/news', label: 'News', shortLabel: 'News', icon: Newspaper },
    { href: '/search', label: 'Search', shortLabel: 'Search', icon: Search },
  ];

  const competitionQuickLinks = useMemo(() => {
    if (competitions && competitions.length > 0) {
      return competitions.slice(0, 5).map((comp) => ({
        href: `/competition/${comp.id}`,
        label: comp.shortName || comp.name,
      }));
    }
    if (DEMO_MODE) {
      return [
        { href: `/competition/${firstCompId || 'comp-epl'}`, label: 'Premier League' },
        { href: '/competition/comp-ucl', label: 'Champions League' },
        { href: '/competition/comp-laliga', label: 'La Liga' },
        { href: '/competition/comp-seriea', label: 'Serie A' },
        { href: '/competition/comp-bundesliga', label: 'Bundesliga' },
      ];
    }
    return [];
  }, [competitions, firstCompId]);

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

        {/* Command Search, Spoiler Guard & Live Status Indicator */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setCmdOpen(true)}
            aria-label="Open command search (Ctrl+K)"
            className="inline-flex items-center gap-2 rounded-lg border border-[#1E2F27] bg-[#0E1713] px-2.5 py-1.5 text-xs text-slate-300 transition-colors hover:border-emerald-500/40 hover:text-white"
          >
            <Search className="h-3.5 w-3.5 text-slate-400" />
            <span className="hidden sm:inline">Search</span>
            <kbd className="hidden rounded border border-[#1E2F27] bg-[#08100D] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-400 sm:inline">
              Ctrl K
            </kbd>
          </button>

          <button
            type="button"
            onClick={toggleSpoilerMode}
            aria-pressed={spoilerMode}
            title={spoilerMode ? 'Spoiler Guard ON — scores blurred until clicked' : 'Enable Spoiler Guard'}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors',
              spoilerMode
                ? 'border-amber-500/45 bg-amber-500/15 text-amber-300 hover:bg-amber-500/20'
                : 'border-[#1E2F27] bg-[#0E1713] text-slate-400 hover:border-emerald-500/40 hover:text-white',
            )}
          >
            {spoilerMode ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            <span className="hidden lg:inline">{spoilerMode ? 'Spoilers Off' : 'Spoiler Guard'}</span>
          </button>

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

          {featuredMatchId && (
            <Link
              href={`/match/${featuredMatchId}`}
              className="hidden shrink-0 items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-emerald-300 transition-colors hover:text-emerald-200 lg:inline-flex"
            >
              <Activity className="h-3 w-3" />
              Featured Match Center →
            </Link>
          )}
        </div>
      </div>

      {/* Ctrl+K Command Search Modal */}
      <AnimatePresence>
        {cmdOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.14 }}
            className="fixed inset-0 z-[70] flex items-start justify-center bg-black/70 px-4 pt-20 backdrop-blur-sm"
            onClick={() => setCmdOpen(false)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.97, y: -8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: -8 }}
              transition={{ duration: 0.15 }}
              onClick={(e) => e.stopPropagation()}
              role="dialog"
              aria-modal="true"
              aria-label="Command search"
              className="w-full max-w-lg overflow-hidden rounded-xl border border-[#1E2F27] bg-[#0B1410] shadow-2xl"
            >
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const q = cmdQuery.trim();
                  setCmdOpen(false);
                  router.push(q ? `/search?q=${encodeURIComponent(q)}` : '/search');
                }}
                className="flex items-center gap-2.5 border-b border-[#1E2F27] px-4 py-3"
              >
                <Search className="h-4 w-4 shrink-0 text-emerald-400" />
                <input
                  ref={cmdInputRef}
                  type="text"
                  value={cmdQuery}
                  onChange={(e) => setCmdQuery(e.target.value)}
                  placeholder="Jump to match, team, player, or league..."
                  className="w-full bg-transparent text-sm text-white placeholder-slate-500 outline-none"
                />
                <button
                  type="button"
                  onClick={() => setCmdOpen(false)}
                  aria-label="Close command search"
                  className="rounded border border-[#1E2F27] bg-[#08100D] px-1.5 py-0.5 font-mono text-[10px] text-slate-400 hover:text-white"
                >
                  ESC
                </button>
              </form>

              <div className="max-h-80 overflow-y-auto p-2">
                {filteredCmdMatches.length > 0 && (
                  <div className="mb-2">
                    <p className="px-2.5 py-1 font-mono text-[10px] font-bold uppercase tracking-wider text-slate-500">
                      Matches
                    </p>
                    <div className="space-y-0.5">
                      {filteredCmdMatches.map((m) => {
                        const isBlurred = spoilerMode && !revealedMatchIds[m.id];
                        return (
                          <div
                            key={m.id}
                            className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-xs text-slate-200 transition-colors hover:bg-[#13221B]"
                          >
                            <Link
                              href={`/match/${m.id}`}
                              onClick={() => setCmdOpen(false)}
                              className="min-w-0 flex-1 truncate font-medium hover:text-emerald-300"
                            >
                              {m.homeTeam?.name ?? 'Home'} vs {m.awayTeam?.name ?? 'Away'}
                              {m.competitionName ? (
                                <span className="ml-2 font-mono text-[10px] text-slate-500">
                                  {m.competitionName}
                                </span>
                              ) : null}
                            </Link>
                            <button
                              type="button"
                              onClick={() => {
                                if (isBlurred) {
                                  revealMatchScore(m.id);
                                } else {
                                  setCmdOpen(false);
                                  router.push(`/match/${m.id}`);
                                }
                              }}
                              title={isBlurred ? 'Click to reveal score' : 'Open match'}
                              className={cn(
                                'shrink-0 rounded border border-[#1E2F27] bg-[#08100D] px-2 py-0.5 font-mono text-[11px] font-bold tabular-nums text-white',
                                isBlurred && 'spoiler-blur cursor-pointer',
                              )}
                            >
                              {m.homeScore}-{m.awayScore}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div>
                  <p className="px-2.5 py-1 font-mono text-[10px] font-bold uppercase tracking-wider text-slate-500">
                    Quick Navigate
                  </p>
                  <div className="space-y-0.5">
                    {navItems.map((item) => {
                      const Icon = item.icon;
                      return (
                        <Link
                          key={`cmd-${item.href}`}
                          href={item.href}
                          onClick={() => setCmdOpen(false)}
                          className="flex items-center justify-between rounded-lg px-2.5 py-2 text-xs text-slate-300 transition-colors hover:bg-[#13221B] hover:text-white"
                        >
                          <span className="flex items-center gap-2">
                            <Icon className="h-3.5 w-3.5 text-emerald-400" />
                            {item.label}
                          </span>
                          <CornerDownLeft className="h-3 w-3 text-slate-600" />
                        </Link>
                      );
                    })}
                  </div>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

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
