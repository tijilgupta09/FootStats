'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Newspaper,
  Radio,
  Search,
} from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import {
  NewsCategory,
  type NewsCategoryType,
  type NewsListResponse,
} from '@footstats/shared-types';
import { api, type CompetitionWithMeta } from '@/lib/api';
import { DEMO_COMPETITIONS_LIST, getDemoNewsList } from '@/lib/demo-telemetry';
import { cn } from '@/lib/utils';

const CATEGORIES: Array<{ key: 'ALL' | NewsCategoryType; label: string }> = [
  { key: 'ALL', label: 'All Intel' },
  { key: NewsCategory.BREAKING, label: 'Breaking' },
  { key: NewsCategory.TRANSFERS, label: 'Transfers' },
  { key: NewsCategory.INJURIES, label: 'Injuries' },
  { key: NewsCategory.MATCH_REPORTS, label: 'Match Reports' },
  { key: NewsCategory.TACTICS, label: 'Tactics' },
  { key: NewsCategory.VAR_WATCH, label: 'VAR Watch' },
  { key: NewsCategory.FEATURES, label: 'Features' },
  { key: NewsCategory.INTERVIEWS, label: 'Interviews' },
];

export default function NewsIntelPage() {
  const [selectedCompId, setSelectedCompId] = useState<string>('ALL');
  const [selectedCategory, setSelectedCategory] = useState<'ALL' | NewsCategoryType>('ALL');
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);

  const { data: competitions } = useQuery<CompetitionWithMeta[]>({
    queryKey: ['competitions', 'news-filter'],
    queryFn: async () => {
      try {
        const res = await api.competitions.list();
        return res.length > 0 ? res : DEMO_COMPETITIONS_LIST;
      } catch {
        return DEMO_COMPETITIONS_LIST;
      }
    },
    staleTime: 60_000,
  });

  const { data: newsData, isFetching } = useQuery<{
    feed: NewsListResponse;
    isDemo: boolean;
  }>({
    queryKey: ['news', selectedCompId, selectedCategory, page],
    queryFn: async () => {
      const compArg = selectedCompId === 'ALL' ? undefined : selectedCompId;
      const catArg = selectedCategory === 'ALL' ? undefined : selectedCategory;
      try {
        const res = await api.news.list({
          competitionId: compArg,
          category: catArg,
          page,
          perPage: 18,
        });
        return { feed: res, isDemo: false };
      } catch {
        return {
          feed: getDemoNewsList({ competitionId: compArg, category: catArg }),
          isDemo: true,
        };
      }
    },
    staleTime: 30_000,
  });

  const feed = newsData?.feed ?? getDemoNewsList();
  const compList = competitions ?? DEMO_COMPETITIONS_LIST;

  const visibleArticles = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    if (!q) return feed.data;
    return feed.data.filter(
      (a) =>
        a.title.toLowerCase().includes(q) ||
        (a.summary?.toLowerCase().includes(q) ?? false) ||
        a.sourceName.toLowerCase().includes(q),
    );
  }, [feed.data, keyword]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/"
          className="inline-flex items-center gap-2 rounded-xl border border-white/[0.08] bg-[#0C1217] px-3 py-1.5 text-xs font-semibold text-slate-300 transition-colors hover:border-emerald-500/40 hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5 text-emerald-400" />
          Back to Broadcast Hub
        </Link>

        <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 font-mono text-[11px] text-emerald-300">
          <Radio className="h-3 w-3" />
          {newsData?.isDemo ? 'DEMO INTEL WIRE' : 'LIVE INTEL WIRE'}
        </span>
      </div>

      {/* Hero */}
      <section className="telemetry-panel relative overflow-hidden rounded-2xl p-5 sm:p-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-widest text-emerald-400">
              <Newspaper className="h-3.5 w-3.5" />
              FootStats Tactical Wire
            </div>
            <h1 className="mt-1 text-2xl font-bold tracking-tight text-white sm:text-3xl">
              Football Intelligence Feed
            </h1>
            <p className="mt-1 max-w-2xl text-sm text-slate-400">
              Real-time tactical briefings, injury bulletins, transfer updates, and match reports
              indexed by competition and category.
            </p>
          </div>

          <div className="relative w-full lg:w-72">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="Filter headlines..."
              className="h-10 w-full rounded-xl border border-white/[0.08] bg-[#070B0E] pl-9 pr-3 text-xs text-white placeholder:text-slate-500 focus:border-emerald-500/50 focus:outline-none"
            />
          </div>
        </div>

        {/* Category & Competition Filters */}
        <div className="mt-5 space-y-3 border-t border-white/[0.06] pt-4">
          <div className="flex flex-wrap items-center gap-1.5">
            {CATEGORIES.map((cat) => {
              const active = selectedCategory === cat.key;
              return (
                <button
                  key={cat.key}
                  type="button"
                  onClick={() => {
                    setSelectedCategory(cat.key);
                    setPage(1);
                  }}
                  className={cn(
                    'rounded-lg px-3 py-1.5 font-mono text-[11px] font-semibold transition-colors',
                    active
                      ? 'bg-emerald-400 text-black'
                      : 'border border-white/[0.08] bg-[#070B0E] text-slate-300 hover:text-white',
                  )}
                >
                  {cat.label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 font-mono text-[10px] uppercase tracking-wider text-slate-500">
              Competition:
            </span>
            <button
              type="button"
              onClick={() => {
                setSelectedCompId('ALL');
                setPage(1);
              }}
              className={cn(
                'rounded-lg px-2.5 py-1 text-xs font-medium transition-colors',
                selectedCompId === 'ALL'
                  ? 'bg-sky-500/20 text-sky-300 border border-sky-400/40'
                  : 'text-slate-400 hover:bg-white/[0.05] hover:text-white',
              )}
            >
              All
            </button>
            {compList.map((comp) => (
              <button
                key={comp.id}
                type="button"
                onClick={() => {
                  setSelectedCompId(comp.id);
                  setPage(1);
                }}
                className={cn(
                  'rounded-lg px-2.5 py-1 text-xs font-medium transition-colors',
                  selectedCompId === comp.id
                    ? 'bg-sky-500/20 text-sky-300 border border-sky-400/40'
                    : 'text-slate-400 hover:bg-white/[0.05] hover:text-white',
                )}
              >
                {comp.shortName || comp.name}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Articles Grid */}
      {isFetching && visibleArticles.length === 0 ? (
        <div className="telemetry-panel rounded-2xl p-10 text-center text-sm text-slate-400">
          Syncing intelligence wire...
        </div>
      ) : visibleArticles.length === 0 ? (
        <div className="telemetry-panel rounded-2xl p-10 text-center">
          <p className="text-sm font-semibold text-slate-300">
            No intelligence reports found for the selected filters.
          </p>
          <button
            type="button"
            onClick={() => {
              setSelectedCompId('ALL');
              setSelectedCategory('ALL');
              setKeyword('');
              setPage(1);
            }}
            className="mt-3 rounded-lg border border-emerald-500/35 bg-emerald-500/15 px-3.5 py-1.5 font-mono text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25"
          >
            Reset Filters
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {visibleArticles.map((article) => (
            <article
              key={article.id}
              className="telemetry-panel flex flex-col justify-between rounded-2xl p-5 transition-colors hover:border-emerald-500/40"
            >
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2 font-mono text-[10px]">
                  <span className="rounded bg-emerald-500/15 px-2 py-0.5 font-bold uppercase text-emerald-300">
                    {(article.category ?? 'INTEL').replace(/_/g, ' ')}
                  </span>
                  <span className="text-slate-400">
                    Tier {article.sourceTier} • {article.sourceName}
                  </span>
                </div>

                <h2 className="text-base font-bold leading-snug text-white">
                  {article.title}
                </h2>

                {article.summary && (
                  <p className="line-clamp-3 text-xs leading-relaxed text-slate-400">
                    {article.summary}
                  </p>
                )}
              </div>

              <div className="mt-4 flex items-center justify-between border-t border-white/[0.06] pt-3 font-mono text-[11px] text-slate-400">
                <span>{new Date(article.publishedAt).toLocaleString()}</span>
                {article.sourceUrl && article.sourceUrl !== '#' && (
                  <a
                    href={article.sourceUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 font-semibold text-emerald-300 hover:text-emerald-200"
                  >
                    Read
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            </article>
          ))}
        </div>
      )}

      {/* Pagination */}
      {feed.meta.totalPages > 1 && (
        <div className="flex items-center justify-center gap-3">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="inline-flex items-center gap-1 rounded-xl border border-white/[0.08] bg-[#0C1217] px-3 py-1.5 font-mono text-xs text-slate-300 disabled:opacity-40"
          >
            <ChevronLeft className="h-3.5 w-3.5" /> Prev
          </button>
          <span className="font-mono text-xs text-slate-400">
            Page {feed.meta.page} of {feed.meta.totalPages}
          </span>
          <button
            type="button"
            disabled={page >= feed.meta.totalPages}
            onClick={() => setPage((p) => p + 1)}
            className="inline-flex items-center gap-1 rounded-xl border border-white/[0.08] bg-[#0C1217] px-3 py-1.5 font-mono text-xs text-slate-300 disabled:opacity-40"
          >
            Next <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
