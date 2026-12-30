'use client';

import { useMemo } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Activity, TrendingUp } from 'lucide-react';
import type { MatchEvent, ProbabilityTick } from '@footstats/shared-types';
import type { MomentumTick } from '@/lib/api';
import { RollingNumber } from '@/components/ui/RollingNumber';
import { cn, normalizePercent } from '@/lib/utils';

export interface ProbabilityMomentumChartProps {
  probabilityTicks: ProbabilityTick[];
  momentumTicks: MomentumTick[];
  events?: MatchEvent[];
  homeTeamName: string;
  awayTeamName: string;
  homeShortName?: string;
  awayShortName?: string;
}

interface ProbabilityChartRow {
  minuteLabel: string;
  minuteNum: number;
  homeWin: number;
  draw: number;
  awayWin: number;
  homeXgLive: number;
  awayXgLive: number;
  triggerEvent: string | null;
}

interface MomentumChartRow {
  minuteLabel: string;
  momentumNet: number;
  momentumHome: number;
  momentumAway: number;
  pressureHome: number;
  pressureAway: number;
  dominantTeam: 'home' | 'away' | 'balanced';
}

function ProbabilityTooltip({
  active,
  payload,
  homeLabel,
  awayLabel,
}: {
  active?: boolean;
  payload?: Array<{ payload: ProbabilityChartRow }>;
  homeLabel: string;
  awayLabel: string;
}) {
  if (!active || !payload || payload.length === 0) return null;
  const row = payload[0].payload;
  return (
    <div className="rounded-xl border border-white/15 bg-[#070B0E]/95 p-3 shadow-2xl backdrop-blur-md">
      <div className="mb-1.5 flex items-center justify-between gap-4 border-b border-white/10 pb-1">
        <span className="font-mono text-xs font-bold text-white">{row.minuteLabel}</span>
        {row.triggerEvent && (
          <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-300">
            {row.triggerEvent}
          </span>
        )}
      </div>
      <div className="space-y-1 font-mono text-[11px]">
        <div className="flex items-center justify-between gap-4 text-emerald-300">
          <span>{homeLabel}</span>
          <span className="font-bold">{row.homeWin.toFixed(1)}%</span>
        </div>
        <div className="flex items-center justify-between gap-4 text-slate-300">
          <span>Draw</span>
          <span className="font-bold">{row.draw.toFixed(1)}%</span>
        </div>
        <div className="flex items-center justify-between gap-4 text-sky-300">
          <span>{awayLabel}</span>
          <span className="font-bold">{row.awayWin.toFixed(1)}%</span>
        </div>
        <div className="mt-1 border-t border-white/10 pt-1 text-[10px] text-slate-400">
          Live xG: {row.homeXgLive.toFixed(2)} – {row.awayXgLive.toFixed(2)}
        </div>
      </div>
    </div>
  );
}

interface XgRaceRow {
  minuteLabel: string;
  homeXg: number;
  awayXg: number;
  triggerEvent: string | null;
}

function XgRaceTooltip({
  active,
  payload,
  homeLabel,
  awayLabel,
}: {
  active?: boolean;
  payload?: Array<{ payload: XgRaceRow }>;
  homeLabel: string;
  awayLabel: string;
}) {
  if (!active || !payload || payload.length === 0) return null;
  const row = payload[0].payload;
  const delta = row.homeXg - row.awayXg;
  return (
    <div className="rounded-xl border border-white/15 bg-[#070B0E]/95 p-3 shadow-2xl backdrop-blur-md">
      <div className="mb-1.5 flex items-center justify-between gap-4 border-b border-white/10 pb-1">
        <span className="font-mono text-xs font-bold text-white">{row.minuteLabel}</span>
        {row.triggerEvent && (
          <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-300">
            {row.triggerEvent}
          </span>
        )}
      </div>
      <div className="space-y-1 font-mono text-[11px]">
        <div className="flex items-center justify-between gap-4 text-emerald-300">
          <span>{homeLabel} Cum. xG</span>
          <span className="font-bold">{row.homeXg.toFixed(2)}</span>
        </div>
        <div className="flex items-center justify-between gap-4 text-sky-300">
          <span>{awayLabel} Cum. xG</span>
          <span className="font-bold">{row.awayXg.toFixed(2)}</span>
        </div>
        <div className="border-t border-white/10 pt-1 text-[10px] text-slate-400">
          xG Delta: {delta >= 0 ? `+${delta.toFixed(2)}` : delta.toFixed(2)}
        </div>
      </div>
    </div>
  );
}

function MomentumTooltip({
  active,
  payload,
  homeLabel,
  awayLabel,
}: {
  active?: boolean;
  payload?: Array<{ payload: MomentumChartRow }>;
  homeLabel: string;
  awayLabel: string;
}) {
  if (!active || !payload || payload.length === 0) return null;
  const row = payload[0].payload;
  return (
    <div className="rounded-xl border border-white/15 bg-[#070B0E]/95 p-3 shadow-2xl backdrop-blur-md">
      <p className="mb-1.5 font-mono text-xs font-bold text-white">{row.minuteLabel}</p>
      <div className="space-y-1 font-mono text-[11px]">
        <div className="flex items-center justify-between gap-4 text-emerald-300">
          <span>{homeLabel} Momentum</span>
          <span className="font-bold">{row.momentumHome.toFixed(0)}</span>
        </div>
        <div className="flex items-center justify-between gap-4 text-sky-300">
          <span>{awayLabel} Momentum</span>
          <span className="font-bold">{row.momentumAway.toFixed(0)}</span>
        </div>
        <div className="border-t border-white/10 pt-1 text-[10px] text-slate-400">
          Territorial Pressure: {row.pressureHome.toFixed(0)}% / {row.pressureAway.toFixed(0)}%
        </div>
      </div>
    </div>
  );
}

export function ProbabilityMomentumChart({
  probabilityTicks,
  momentumTicks,
  events = [],
  homeTeamName,
  awayTeamName,
  homeShortName,
  awayShortName,
}: ProbabilityMomentumChartProps) {
  const homeLabel = homeShortName || homeTeamName;
  const awayLabel = awayShortName || awayTeamName;

  const probData = useMemo<ProbabilityChartRow[]>(() => {
    return probabilityTicks.map((t, idx) => {
      const minuteNum = t.minute ?? idx * 5;
      return {
        minuteLabel: `${minuteNum}'`,
        minuteNum,
        homeWin: Number(normalizePercent(t.homeWinProb).toFixed(1)),
        draw: Number(normalizePercent(t.drawProb).toFixed(1)),
        awayWin: Number(normalizePercent(t.awayWinProb).toFixed(1)),
        homeXgLive: t.homeXgLive ?? 0,
        awayXgLive: t.awayXgLive ?? 0,
        triggerEvent: t.triggerEvent,
      };
    });
  }, [probabilityTicks]);

  const momentumData = useMemo<MomentumChartRow[]>(() => {
    return momentumTicks.map((m, idx) => {
      const minuteNum = m.minute ?? idx * 5;
      return {
        minuteLabel: `${minuteNum}'`,
        momentumNet: Number((m.momentumHome - m.momentumAway).toFixed(1)),
        momentumHome: m.momentumHome,
        momentumAway: m.momentumAway,
        pressureHome: m.pressureHome,
        pressureAway: m.pressureAway,
        dominantTeam: m.dominantTeam,
      };
    });
  }, [momentumTicks]);

  const latestProb = probData[probData.length - 1] ?? {
    homeWin: 45,
    draw: 25,
    awayWin: 30,
  };

  const latestMomentum = momentumData[momentumData.length - 1] ?? {
    dominantTeam: 'balanced' as const,
    momentumNet: 0,
  };

  const xgRaceData = useMemo<XgRaceRow[]>(() => {
    let runningHome = 0;
    let runningAway = 0;
    return probData.map((p) => {
      runningHome = Math.max(runningHome, p.homeXgLive);
      runningAway = Math.max(runningAway, p.awayXgLive);
      return {
        minuteLabel: p.minuteLabel,
        homeXg: Number(runningHome.toFixed(2)),
        awayXg: Number(runningAway.toFixed(2)),
        triggerEvent: p.triggerEvent,
      };
    });
  }, [probData]);

  const latestXg = xgRaceData[xgRaceData.length - 1] ?? { homeXg: 0, awayXg: 0 };

  const keyEventMarkers = useMemo(() => {
    const minutes = new Set(probData.map((p) => p.minuteLabel));
    return events
      .filter((e) => e.eventType === 'GOAL' || e.eventType === 'RED_CARD')
      .map((e) => `${e.minute}'`)
      .filter((label) => minutes.has(label));
  }, [events, probData]);

  return (
    <div className="rounded-lg border border-[#21262D] bg-[#161B22] p-4 sm:p-5">
      {/* KPI Header */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-7 w-7 items-center justify-center rounded border border-[#30363D] bg-[#0D1117]">
            <TrendingUp className="h-3.5 w-3.5 text-sky-400" />
          </div>
          <div>
            <h2 className="text-xs font-bold uppercase tracking-wider text-white">
              Win Probability &amp; Momentum Swing
            </h2>
            <p className="font-mono text-[11px] text-slate-400">
              Dixon-Coles time-decay probability + 20-min pressure index
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-3 rounded-md border border-[#21262D] bg-[#0D1117] px-3 py-1 font-mono text-xs tabular-nums">
            <span className="text-emerald-300">
              {homeLabel}{' '}
              <RollingNumber value={latestProb.homeWin} decimals={1} suffix="%" className="font-bold" />
            </span>
            <span className="text-slate-600">|</span>
            <span className="text-slate-300">
              D <RollingNumber value={latestProb.draw} decimals={1} suffix="%" />
            </span>
            <span className="text-slate-600">|</span>
            <span className="text-sky-300">
              {awayLabel}{' '}
              <RollingNumber value={latestProb.awayWin} decimals={1} suffix="%" className="font-bold" />
            </span>
          </div>

          <span
            className={cn(
              'inline-flex items-center gap-1.5 rounded border px-2 py-1 font-mono text-[10px] font-bold uppercase tracking-wider',
              latestMomentum.dominantTeam === 'home'
                ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300'
                : latestMomentum.dominantTeam === 'away'
                  ? 'border-sky-500/35 bg-sky-500/15 text-sky-300'
                  : 'border-[#30363D] bg-[#0D1117] text-slate-300',
            )}
          >
            <Activity className="h-3 w-3" />
            {latestMomentum.dominantTeam === 'home'
              ? `${homeLabel} Surge`
              : latestMomentum.dominantTeam === 'away'
                ? `${awayLabel} Surge`
                : 'Balanced Flow'}
          </span>
        </div>
      </div>

      {/* Top Chart: Live Win Probability Area Curve */}
      <div className="h-56 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={probData} margin={{ top: 8, right: 12, left: -16, bottom: 0 }}>
            <defs>
              <linearGradient id="probHomeFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#10B981" stopOpacity={0.42} />
                <stop offset="95%" stopColor="#10B981" stopOpacity={0.02} />
              </linearGradient>
              <linearGradient id="probAwayFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#38BDF8" stopOpacity={0.36} />
                <stop offset="95%" stopColor="#38BDF8" stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="rgba(255,255,255,0.06)" strokeDasharray="3 3" vertical={false} />
            <XAxis
              dataKey="minuteLabel"
              tick={{ fill: '#64748B', fontSize: 11, fontFamily: 'monospace' }}
              axisLine={false}
              tickLine={false}
            />
            <YAxis
              domain={[0, 100]}
              tickFormatter={(v: number) => `${v}%`}
              tick={{ fill: '#64748B', fontSize: 11, fontFamily: 'monospace' }}
              axisLine={false}
              tickLine={false}
            />
            <Tooltip content={<ProbabilityTooltip homeLabel={homeLabel} awayLabel={awayLabel} />} />
            {keyEventMarkers.map((minuteLabel) => (
              <ReferenceLine
                key={minuteLabel}
                x={minuteLabel}
                stroke="#F59E0B"
                strokeDasharray="3 3"
                strokeOpacity={0.7}
              />
            ))}
            <Area
              type="monotone"
              dataKey="homeWin"
              stroke="#10B981"
              strokeWidth={2.2}
              fill="url(#probHomeFill)"
              isAnimationActive={false}
            />
            <Area
              type="monotone"
              dataKey="draw"
              stroke="#94A3B8"
              strokeWidth={1.5}
              strokeDasharray="4 4"
              fill="transparent"
              isAnimationActive={false}
            />
            <Area
              type="monotone"
              dataKey="awayWin"
              stroke="#38BDF8"
              strokeWidth={2.2}
              fill="url(#probAwayFill)"
              isAnimationActive={false}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>

      {/* Bottom Chart: 20-Minute Exponential Momentum Swing Bar */}
      <div className="mt-4 border-t border-[#21262D] pt-3">
        <div className="mb-2 flex items-center justify-between font-mono text-[10px] uppercase tracking-wider text-slate-400">
          <span>20-Minute Momentum Swing ({homeLabel} ↑ / {awayLabel} ↓)</span>
          <span>Exponential Decay k = 0.08</span>
        </div>
        <div className="h-32 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={momentumData} margin={{ top: 4, right: 12, left: -16, bottom: 0 }}>
              <CartesianGrid stroke="rgba(255,255,255,0.05)" strokeDasharray="3 3" vertical={false} />
              <XAxis
                dataKey="minuteLabel"
                tick={{ fill: '#64748B', fontSize: 10, fontFamily: 'monospace' }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                domain={[-80, 80]}
                tick={{ fill: '#64748B', fontSize: 10, fontFamily: 'monospace' }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip content={<MomentumTooltip homeLabel={homeLabel} awayLabel={awayLabel} />} />
              <ReferenceLine y={0} stroke="rgba(226,232,240,0.28)" />
              <Bar dataKey="momentumNet" radius={[3, 3, 3, 3]} isAnimationActive={false}>
                {momentumData.map((entry, idx) => (
                  <Cell
                    key={`mom-${idx}`}
                    fill={entry.momentumNet >= 0 ? '#10B981' : '#38BDF8'}
                    fillOpacity={0.85}
                  />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Cumulative xG Step Comparison */}
      <div className="mt-4 border-t border-[#21262D] pt-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] uppercase tracking-wider text-slate-400">
          <span>Cumulative xG Step Comparison</span>
          <span className="tabular-nums text-slate-200">
            <span className="text-emerald-300">
              {homeLabel} {latestXg.homeXg.toFixed(2)}
            </span>{' '}
            –{' '}
            <span className="text-sky-300">
              {latestXg.awayXg.toFixed(2)} {awayLabel}
            </span>
          </span>
        </div>
        <div className="h-40 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={xgRaceData} margin={{ top: 6, right: 12, left: -16, bottom: 0 }}>
              <CartesianGrid stroke="rgba(255,255,255,0.05)" strokeDasharray="3 3" vertical={false} />
              <XAxis
                dataKey="minuteLabel"
                tick={{ fill: '#64748B', fontSize: 10, fontFamily: 'monospace' }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                tickFormatter={(v: number) => v.toFixed(1)}
                tick={{ fill: '#64748B', fontSize: 10, fontFamily: 'monospace' }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip content={<XgRaceTooltip homeLabel={homeLabel} awayLabel={awayLabel} />} />
              {keyEventMarkers.map((minuteLabel) => (
                <ReferenceLine
                  key={`xg-${minuteLabel}`}
                  x={minuteLabel}
                  stroke="#F59E0B"
                  strokeDasharray="3 3"
                  strokeOpacity={0.55}
                />
              ))}
              <Line
                type="stepAfter"
                dataKey="homeXg"
                stroke="#10B981"
                strokeWidth={2.2}
                dot={false}
                isAnimationActive={false}
              />
              <Line
                type="stepAfter"
                dataKey="awayXg"
                stroke="#38BDF8"
                strokeWidth={2.2}
                dot={false}
                isAnimationActive={false}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}
