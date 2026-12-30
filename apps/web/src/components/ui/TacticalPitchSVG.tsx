'use client';

import { useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Activity, Crosshair, Flame, Layers, ShieldAlert, Target, X } from 'lucide-react';
import {
  CARD_EVENTS,
  EventType,
  GOAL_EVENTS,
  type LineupPlayer,
  type MatchEvent,
  type MatchLineups,
} from '@footstats/shared-types';
import { cn } from '@/lib/utils';

export interface TacticalPitchSVGProps {
  lineups: MatchLineups | null;
  events: MatchEvent[];
  homeTeamName: string;
  awayTeamName: string;
  pressureHome?: number;
  pressureAway?: number;
  selectedEventId?: string | null;
  onSelectEvent?: (event: MatchEvent | null) => void;
  onSelectPlayer?: (playerId: string) => void;
}

const PITCH_W = 1050;
const PITCH_H = 680;
const PAD_X = 45;
const PAD_Y = 34;
const FIELD_W = PITCH_W - PAD_X * 2;
const FIELD_H = PITCH_H - PAD_Y * 2;

function toSvgX(pct: number): number {
  const clamped = Math.max(2, Math.min(98, pct));
  return PAD_X + (clamped / 100) * FIELD_W;
}

function toSvgY(pct: number): number {
  const clamped = Math.max(4, Math.min(96, pct));
  return PAD_Y + (clamped / 100) * FIELD_H;
}

/** Deterministic fallback grid layout if a provider omits gridX/gridY coordinates. */
function resolvePlayerCoords(
  player: LineupPlayer,
  index: number,
  formation: string,
  side: 'home' | 'away',
): { x: number; y: number } {
  if (player.gridX > 0 && player.gridY > 0) {
    return {
      x: toSvgX(player.gridX),
      y: toSvgY(player.gridY),
    };
  }

  const lines = formation
    .split('-')
    .map((n) => parseInt(n, 10))
    .filter((n) => Number.isFinite(n) && n > 0);
  const rows = [1, ...(lines.length > 0 ? lines : [4, 3, 3])];

  let remaining = index;
  let lineIdx = 0;
  for (let i = 0; i < rows.length; i += 1) {
    if (remaining < rows[i]) {
      lineIdx = i;
      break;
    }
    remaining -= rows[i];
    lineIdx = i;
  }

  const countInLine = Math.max(1, rows[lineIdx] ?? 1);
  const depthPct = 7 + (lineIdx / Math.max(1, rows.length - 1)) * 37;
  const xPct = side === 'home' ? depthPct : 100 - depthPct;
  const yPct = ((remaining + 1) / (countInLine + 1)) * 100;

  return { x: toSvgX(xPct), y: toSvgY(yPct) };
}

type ShotOutcome = 'goal' | 'on_target' | 'blocked' | 'off_target';

interface ShotMarker {
  event: MatchEvent;
  x: number;
  y: number;
  xg: number;
  radius: number;
  outcome: ShotOutcome;
  color: string;
  target: { x: number; y: number };
}

function clampRating(rating: number): number {
  return Math.max(0, Math.min(10, rating));
}

function getRatingPillStyle(rating: number): { bg: string; text: string; border: string } {
  const r = clampRating(rating);
  if (r >= 8.0) return { bg: '#10B981', text: '#04120E', border: '#6EE7B7' };
  if (r >= 7.0) return { bg: '#2DD4BF', text: '#041210', border: '#99F6E4' };
  if (r >= 6.0) return { bg: '#F59E0B', text: '#160E02', border: '#FDE68A' };
  return { bg: '#F43F5E', text: '#FFFFFF', border: '#FDA4AF' };
}

function isShotEvent(event: MatchEvent): boolean {
  const evType = (event.eventType ?? '').toUpperCase() as string;
  if (GOAL_EVENTS.has(event.eventType ?? EventType.KICKOFF)) return true;
  if (
    evType === 'SHOT_ON_TARGET' ||
    evType === 'SHOT_OFF_TARGET' ||
    evType === 'SHOT_BLOCKED' ||
    evType === 'PENALTY_MISSED' ||
    evType === 'MISSED_PENALTY' ||
    evType === 'BIG_CHANCE_MISSED'
  ) {
    return true;
  }
  const detail = event.detail as Record<string, unknown>;
  return (
    typeof detail?.xg === 'number' ||
    (typeof detail?.shotX === 'number' && typeof detail?.shotY === 'number')
  );
}

function resolveShotOutcome(event: MatchEvent): ShotOutcome {
  const evType = (event.eventType ?? EventType.KICKOFF);
  const evStr = (evType as string).toUpperCase();
  if (GOAL_EVENTS.has(evType)) return 'goal';
  const detail = event.detail as Record<string, unknown>;
  const rawOutcome = typeof detail?.outcome === 'string' ? detail.outcome.toLowerCase() : '';
  if (rawOutcome === 'goal') return 'goal';
  if (rawOutcome === 'blocked' || evStr === 'SHOT_BLOCKED') return 'blocked';
  if (
    rawOutcome === 'saved' ||
    rawOutcome === 'on_target' ||
    detail?.onTarget === true ||
    evStr === 'SHOT_ON_TARGET'
  ) {
    return 'on_target';
  }
  return 'off_target';
}

function getShotOutcomeColor(outcome: ShotOutcome): string {
  switch (outcome) {
    case 'goal':
      return '#10B981';
    case 'on_target':
      return '#38BDF8';
    case 'blocked':
      return '#F59E0B';
    case 'off_target':
    default:
      return '#F43F5E';
  }
}

function resolveEventCoords(
  event: MatchEvent,
  index: number,
): { x: number; y: number; shotTarget?: { x: number; y: number } } {
  const detail = event.detail as Record<string, unknown>;
  const rawX =
    typeof detail?.shotX === 'number'
      ? detail.shotX
      : typeof detail?.x === 'number'
        ? detail.x
        : null;
  const rawY =
    typeof detail?.shotY === 'number'
      ? detail.shotY
      : typeof detail?.y === 'number'
        ? detail.y
        : null;

  const evType = event.eventType ?? EventType.KICKOFF;
  const isHome = event.isHome !== false;
  if (rawX !== null && rawY !== null) {
    return {
      x: toSvgX(rawX),
      y: toSvgY(rawY),
      shotTarget: GOAL_EVENTS.has(evType)
        ? { x: isHome ? PAD_X + FIELD_W : PAD_X, y: PAD_Y + FIELD_H / 2 }
        : undefined,
    };
  }

  const baseXPct = GOAL_EVENTS.has(evType)
    ? isHome
      ? 86
      : 14
    : CARD_EVENTS.has(evType)
      ? 42 + ((index * 13) % 24)
      : isShotEvent(event)
        ? isHome
          ? 76 + ((index * 7) % 16)
          : 8 + ((index * 7) % 16)
        : 50;
  const baseYPct = 22 + ((index * 19 + event.minute * 7) % 56);

  return {
    x: toSvgX(baseXPct),
    y: toSvgY(baseYPct),
    shotTarget: GOAL_EVENTS.has(evType)
      ? { x: isHome ? PAD_X + FIELD_W : PAD_X, y: PAD_Y + FIELD_H / 2 }
      : undefined,
  };
}

function getLastName(fullName: string): string {
  const parts = fullName.trim().split(/\s+/);
  return parts[parts.length - 1] || fullName;
}

export function TacticalPitchSVG({
  lineups,
  events,
  homeTeamName,
  awayTeamName,
  pressureHome = 54,
  pressureAway = 46,
  selectedEventId = null,
  onSelectEvent,
  onSelectPlayer,
}: TacticalPitchSVGProps) {
  const [showFormations, setShowFormations] = useState(true);
  const [showHeatZones, setShowHeatZones] = useState(true);
  const [showShots, setShowShots] = useState(true);
  const [showEvents, setShowEvents] = useState(true);
  const [internalSelectedId, setInternalSelectedId] = useState<string | null>(null);

  const activeEventId = selectedEventId ?? internalSelectedId;

  const selectedEvent = useMemo(
    () => events.find((e) => e.id === activeEventId) ?? null,
    [events, activeEventId],
  );

  const homeXI = lineups?.home?.startingXi ?? [];
  const awayXI = lineups?.away?.startingXi ?? [];

  const potmPlayerId = useMemo<string | null>(() => {
    let bestId: string | null = null;
    let bestRating = -1;
    for (const p of [...homeXI, ...awayXI]) {
      if (typeof p.rating === 'number' && Number.isFinite(p.rating)) {
        const clamped = clampRating(p.rating);
        if (clamped > bestRating) {
          bestRating = clamped;
          bestId = p.playerId;
        }
      }
    }
    return bestId;
  }, [homeXI, awayXI]);

  const shotMarkers = useMemo<ShotMarker[]>(() => {
    const markers: ShotMarker[] = [];
    events.forEach((ev, idx) => {
      if (!isShotEvent(ev)) return;
      const { x, y } = resolveEventCoords(ev, idx);
      const detail = ev.detail as Record<string, unknown>;
      const rawXg = typeof detail?.xg === 'number' && Number.isFinite(detail.xg) ? detail.xg : 0.14;
      const xg = Math.max(0.02, Math.min(1, rawXg));
      const outcome = resolveShotOutcome(ev);
      const isHome = ev.isHome !== false;
      markers.push({
        event: ev,
        x,
        y,
        xg,
        radius: 6 + Math.sqrt(xg) * 11,
        outcome,
        color: getShotOutcomeColor(outcome),
        target: { x: isHome ? PAD_X + FIELD_W : PAD_X, y: PAD_Y + FIELD_H / 2 },
      });
    });
    return markers;
  }, [events]);

  const handlePinClick = (event: MatchEvent) => {
    const next = activeEventId === event.id ? null : event;
    setInternalSelectedId(next?.id ?? null);
    onSelectEvent?.(next);
  };

  const homeHeatOpacity = Math.min(0.45, Math.max(0.14, pressureHome / 170));
  const awayHeatOpacity = Math.min(0.45, Math.max(0.14, pressureAway / 170));

  return (
    <div className="relative overflow-hidden rounded-lg border border-[#21262D] bg-[#161B22] p-4">
      {/* Header & Layer Controls */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-7 w-7 items-center justify-center rounded border border-[#30363D] bg-[#0D1117]">
            <Crosshair className="h-3.5 w-3.5 text-emerald-400" />
          </div>
          <div>
            <h2 className="text-xs font-bold uppercase tracking-wider text-white">
              Tactical Pitch Map
            </h2>
            <p className="font-mono text-[11px] tabular-nums text-slate-400">
              {homeTeamName} ({lineups?.home?.formation ?? '4-3-3'}) vs {awayTeamName} (
              {lineups?.away?.formation ?? '4-2-3-1'})
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowFormations((v) => !v)}
            className={cn(
              'inline-flex items-center gap-1.5 rounded border px-2.5 py-1 font-mono text-[11px] font-medium transition-colors',
              showFormations
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                : 'border-[#30363D] bg-[#0D1117] text-slate-400 hover:text-white',
            )}
          >
            <Layers className="h-3 w-3" />
            Formations
          </button>
          <button
            type="button"
            onClick={() => setShowHeatZones((v) => !v)}
            className={cn(
              'inline-flex items-center gap-1.5 rounded border px-2.5 py-1 font-mono text-[11px] font-medium transition-colors',
              showHeatZones
                ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                : 'border-[#30363D] bg-[#0D1117] text-slate-400 hover:text-white',
            )}
          >
            <Flame className="h-3 w-3" />
            Pressure
          </button>
          <button
            type="button"
            onClick={() => setShowShots((v) => !v)}
            className={cn(
              'inline-flex items-center gap-1.5 rounded border px-2.5 py-1 font-mono text-[11px] font-medium transition-colors',
              showShots
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                : 'border-[#30363D] bg-[#0D1117] text-slate-400 hover:text-white',
            )}
          >
            <Target className="h-3 w-3" />
            Shots ({shotMarkers.length})
          </button>
          <button
            type="button"
            onClick={() => setShowEvents((v) => !v)}
            className={cn(
              'inline-flex items-center gap-1.5 rounded border px-2.5 py-1 font-mono text-[11px] font-medium transition-colors',
              showEvents
                ? 'border-sky-500/40 bg-sky-500/15 text-sky-300'
                : 'border-[#30363D] bg-[#0D1117] text-slate-400 hover:text-white',
            )}
          >
            <Activity className="h-3 w-3" />
            Events ({events.length})
          </button>
        </div>
      </div>

      {/* Interactive Pitch Viewport */}
      <div className="relative overflow-hidden rounded-md border border-[#21262D] bg-[#060E0B]">
        <svg
          viewBox={`0 0 ${PITCH_W} ${PITCH_H}`}
          className="h-auto w-full select-none"
          role="img"
          aria-label="Interactive tactical football pitch map"
        >
          <defs>
            <radialGradient id="homePressureHeat" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#10B981" stopOpacity={homeHeatOpacity} />
              <stop offset="65%" stopColor="#10B981" stopOpacity={homeHeatOpacity * 0.35} />
              <stop offset="100%" stopColor="#10B981" stopOpacity="0" />
            </radialGradient>
            <radialGradient id="awayPressureHeat" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#38BDF8" stopOpacity={awayHeatOpacity} />
              <stop offset="65%" stopColor="#38BDF8" stopOpacity={awayHeatOpacity * 0.35} />
              <stop offset="100%" stopColor="#38BDF8" stopOpacity="0" />
            </radialGradient>
          </defs>

          {/* Alternating Stadium Mowing Bands */}
          {Array.from({ length: 10 }).map((_, idx) => (
            <rect
              key={`stripe-${idx}`}
              x={PAD_X + (FIELD_W / 10) * idx}
              y={PAD_Y}
              width={FIELD_W / 10}
              height={FIELD_H}
              fill={idx % 2 === 0 ? '#08130F' : '#0A1812'}
            />
          ))}

          {/* Territorial Pressure Heat Zones */}
          {showHeatZones && (
            <g>
              <ellipse
                cx={PAD_X + FIELD_W * 0.72}
                cy={PAD_Y + FIELD_H * 0.5}
                rx={FIELD_W * 0.25}
                ry={FIELD_H * 0.38}
                fill="url(#homePressureHeat)"
              />
              <ellipse
                cx={PAD_X + FIELD_W * 0.28}
                cy={PAD_Y + FIELD_H * 0.5}
                rx={FIELD_W * 0.25}
                ry={FIELD_H * 0.38}
                fill="url(#awayPressureHeat)"
              />
              <text
                x={PAD_X + FIELD_W * 0.74}
                y={PAD_Y + 26}
                textAnchor="middle"
                fill="#6EE7B7"
                fontSize="11"
                fontFamily="monospace"
                opacity="0.85"
              >
                HOME PRESSURE {Math.round(pressureHome)}%
              </text>
              <text
                x={PAD_X + FIELD_W * 0.26}
                y={PAD_Y + 26}
                textAnchor="middle"
                fill="#7DD3FC"
                fontSize="11"
                fontFamily="monospace"
                opacity="0.85"
              >
                AWAY PRESSURE {Math.round(pressureAway)}%
              </text>
            </g>
          )}

          {/* Crisp FIFA Pitch Markings */}
          <g stroke="rgba(226, 232, 240, 0.28)" strokeWidth="2" fill="none">
            {/* Outer touchline & goal lines */}
            <rect x={PAD_X} y={PAD_Y} width={FIELD_W} height={FIELD_H} />
            {/* Halfway line */}
            <line x1={PITCH_W / 2} y1={PAD_Y} x2={PITCH_W / 2} y2={PAD_Y + FIELD_H} />
            {/* Center circle & spot */}
            <circle cx={PITCH_W / 2} cy={PITCH_H / 2} r={82} />
            <circle cx={PITCH_W / 2} cy={PITCH_H / 2} r={3.5} fill="rgba(226,232,240,0.5)" />

            {/* Left Penalty Area & 6-yard box */}
            <rect x={PAD_X} y={PITCH_H / 2 - 182} width={148} height={364} />
            <rect x={PAD_X} y={PITCH_H / 2 - 84} width={50} height={168} />
            <circle cx={PAD_X + 100} cy={PITCH_H / 2} r={3} fill="rgba(226,232,240,0.45)" />
            <path
              d={`M ${PAD_X + 148} ${PITCH_H / 2 - 66} A 82 82 0 0 1 ${PAD_X + 148} ${PITCH_H / 2 + 66}`}
            />
            {/* Left Goal Frame */}
            <rect x={PAD_X - 14} y={PITCH_H / 2 - 36} width={14} height={72} stroke="#10B981" strokeOpacity="0.55" />

            {/* Right Penalty Area & 6-yard box */}
            <rect x={PAD_X + FIELD_W - 148} y={PITCH_H / 2 - 182} width={148} height={364} />
            <rect x={PAD_X + FIELD_W - 50} y={PITCH_H / 2 - 84} width={50} height={168} />
            <circle cx={PAD_X + FIELD_W - 100} cy={PITCH_H / 2} r={3} fill="rgba(226,232,240,0.45)" />
            <path
              d={`M ${PAD_X + FIELD_W - 148} ${PITCH_H / 2 - 66} A 82 82 0 0 0 ${PAD_X + FIELD_W - 148} ${PITCH_H / 2 + 66}`}
            />
            {/* Right Goal Frame */}
            <rect x={PAD_X + FIELD_W} y={PITCH_H / 2 - 36} width={14} height={72} stroke="#38BDF8" strokeOpacity="0.55" />

            {/* Corner Arcs */}
            <path d={`M ${PAD_X + 12} ${PAD_Y} A 12 12 0 0 1 ${PAD_X} ${PAD_Y + 12}`} />
            <path d={`M ${PAD_X + FIELD_W - 12} ${PAD_Y} A 12 12 0 0 0 ${PAD_X + FIELD_W} ${PAD_Y + 12}`} />
            <path d={`M ${PAD_X} ${PAD_Y + FIELD_H - 12} A 12 12 0 0 1 ${PAD_X + 12} ${PAD_Y + FIELD_H}`} />
            <path d={`M ${PAD_X + FIELD_W - 12} ${PAD_Y + FIELD_H} A 12 12 0 0 1 ${PAD_X + FIELD_W} ${PAD_Y + FIELD_H - 12}`} />
          </g>

          {/* Home & Away Tactical Formations */}
          {showFormations && (
            <g>
              {homeXI.map((player, idx) => {
                const { x, y } = resolvePlayerCoords(
                  player,
                  idx,
                  lineups?.home?.formation ?? '4-3-3',
                  'home',
                );
                return (
                  <g
                    key={`home-${player.playerId}`}
                    transform={`translate(${x}, ${y})`}
                    onClick={() => onSelectPlayer?.(player.playerId)}
                    className={onSelectPlayer ? 'group cursor-pointer' : undefined}
                  >
                    <circle
                      r={18}
                      fill="#06281E"
                      stroke="#10B981"
                      strokeWidth="2.2"
                      className={onSelectPlayer ? 'transition-transform group-hover:scale-110' : undefined}
                    />
                    <text
                      y={4}
                      textAnchor="middle"
                      fill="#ECFDF5"
                      fontSize="11.5"
                      fontWeight="700"
                      fontFamily="monospace"
                    >
                      {player.shirtNumber}
                    </text>
                    <text
                      y={31}
                      textAnchor="middle"
                      fill="#CBD5E1"
                      fontSize="10.5"
                      fontWeight="600"
                    >
                      {getLastName(player.playerName)}
                      {player.isCaptain ? ' (C)' : ''}
                    </text>
                    {player.rating != null && (() => {
                      const pill = getRatingPillStyle(player.rating);
                      const isPotm = player.playerId === potmPlayerId;
                      return (
                        <g transform="translate(16, -15)">
                          {isPotm && (
                            <g transform="translate(-16, -13)">
                              <rect
                                x={-21}
                                y={-7}
                                width={42}
                                height={12}
                                rx={3}
                                fill="#F59E0B"
                                stroke="#FDE68A"
                                strokeWidth="0.8"
                              />
                              <text
                                y={2}
                                textAnchor="middle"
                                fill="#160E02"
                                fontSize="7.2"
                                fontWeight="800"
                                fontFamily="monospace"
                              >
                                ★ POTM
                              </text>
                            </g>
                          )}
                          <rect
                            x={-12}
                            y={-8}
                            width={24}
                            height={14}
                            rx={4}
                            fill={pill.bg}
                            stroke={isPotm ? '#FDE68A' : pill.border}
                            strokeWidth={isPotm ? 1.4 : 0.7}
                          />
                          <text
                            y={2}
                            textAnchor="middle"
                            fill={pill.text}
                            fontSize="8.5"
                            fontWeight="800"
                            fontFamily="monospace"
                          >
                            {clampRating(player.rating).toFixed(1)}
                          </text>
                        </g>
                      );
                    })()}
                  </g>
                );
              })}

              {awayXI.map((player, idx) => {
                const { x, y } = resolvePlayerCoords(
                  player,
                  idx,
                  lineups?.away?.formation ?? '4-2-3-1',
                  'away',
                );
                return (
                  <g
                    key={`away-${player.playerId}`}
                    transform={`translate(${x}, ${y})`}
                    onClick={() => onSelectPlayer?.(player.playerId)}
                    className={onSelectPlayer ? 'group cursor-pointer' : undefined}
                  >
                    <circle
                      r={18}
                      fill="#0A2233"
                      stroke="#38BDF8"
                      strokeWidth="2.2"
                      className={onSelectPlayer ? 'transition-transform group-hover:scale-110' : undefined}
                    />
                    <text
                      y={4}
                      textAnchor="middle"
                      fill="#F0F9FF"
                      fontSize="11.5"
                      fontWeight="700"
                      fontFamily="monospace"
                    >
                      {player.shirtNumber}
                    </text>
                    <text
                      y={31}
                      textAnchor="middle"
                      fill="#CBD5E1"
                      fontSize="10.5"
                      fontWeight="600"
                    >
                      {getLastName(player.playerName)}
                      {player.isCaptain ? ' (C)' : ''}
                    </text>
                    {player.rating != null && (() => {
                      const pill = getRatingPillStyle(player.rating);
                      const isPotm = player.playerId === potmPlayerId;
                      return (
                        <g transform="translate(16, -15)">
                          {isPotm && (
                            <g transform="translate(-16, -13)">
                              <rect
                                x={-21}
                                y={-7}
                                width={42}
                                height={12}
                                rx={3}
                                fill="#F59E0B"
                                stroke="#FDE68A"
                                strokeWidth="0.8"
                              />
                              <text
                                y={2}
                                textAnchor="middle"
                                fill="#160E02"
                                fontSize="7.2"
                                fontWeight="800"
                                fontFamily="monospace"
                              >
                                ★ POTM
                              </text>
                            </g>
                          )}
                          <rect
                            x={-12}
                            y={-8}
                            width={24}
                            height={14}
                            rx={4}
                            fill={pill.bg}
                            stroke={isPotm ? '#FDE68A' : pill.border}
                            strokeWidth={isPotm ? 1.4 : 0.7}
                          />
                          <text
                            y={2}
                            textAnchor="middle"
                            fill={pill.text}
                            fontSize="8.5"
                            fontWeight="800"
                            fontFamily="monospace"
                          >
                            {clampRating(player.rating).toFixed(1)}
                          </text>
                        </g>
                      );
                    })()}
                  </g>
                );
              })}
            </g>
          )}

          {/* Shot-Map Coordinate Markers (xG sized, outcome colored) */}
          {showShots && shotMarkers.length > 0 && (
            <g>
              {shotMarkers.map((shot) => {
                const isSelected = activeEventId === shot.event.id;
                return (
                  <g
                    key={`shot-${shot.event.id}`}
                    onClick={() => handlePinClick(shot.event)}
                    className="cursor-pointer"
                  >
                    {(shot.outcome === 'goal' || isSelected) && (
                      <line
                        x1={shot.x}
                        y1={shot.y}
                        x2={shot.target.x}
                        y2={shot.target.y}
                        stroke={shot.color}
                        strokeWidth={isSelected ? 2.2 : 1.4}
                        strokeDasharray="4 4"
                        strokeOpacity={isSelected ? 0.9 : 0.4}
                      />
                    )}
                    <circle
                      cx={shot.x}
                      cy={shot.y}
                      r={shot.radius + (isSelected ? 5 : 2)}
                      fill={shot.color}
                      fillOpacity={isSelected ? 0.28 : 0.14}
                    />
                    <circle
                      cx={shot.x}
                      cy={shot.y}
                      r={shot.radius}
                      fill={shot.color}
                      fillOpacity={shot.outcome === 'goal' ? 0.92 : 0.65}
                      stroke={shot.outcome === 'goal' ? '#ECFDF5' : shot.color}
                      strokeWidth={isSelected ? 2.5 : shot.outcome === 'goal' ? 1.8 : 1.2}
                    />
                    <title>
                      {`${shot.event.playerName || 'Shot'} (${shot.event.minute}') • xG ${shot.xg.toFixed(2)} • ${shot.outcome.replace('_', ' ')}`}
                    </title>
                  </g>
                );
              })}
            </g>
          )}

          {/* Clickable Match Event Pins & Shot Trajectories */}
          {showEvents && (
            <g>
              {events.map((ev, idx) => {
                const { x, y, shotTarget } = resolveEventCoords(ev, idx);
                const isSelected = activeEventId === ev.id;
                const evType = ev.eventType ?? EventType.KICKOFF;
                const isGoal = GOAL_EVENTS.has(evType);
                const isRed =
                  evType === EventType.RED_CARD ||
                  evType === EventType.SECOND_YELLOW;
                const isYellow = evType === EventType.YELLOW_CARD;

                const pinColor = isGoal
                  ? '#F59E0B'
                  : isRed
                    ? '#F43F5E'
                    : isYellow
                      ? '#FACC15'
                      : '#A78BFA';

                return (
                  <g key={ev.id}>
                    {shotTarget && (isGoal || isSelected) && (
                      <line
                        x1={x}
                        y1={y}
                        x2={shotTarget.x}
                        y2={shotTarget.y}
                        stroke={pinColor}
                        strokeWidth={isSelected ? 2.5 : 1.5}
                        strokeDasharray="5 4"
                        strokeOpacity={isSelected ? 0.95 : 0.45}
                      />
                    )}
                    <g
                      transform={`translate(${x}, ${y})`}
                      onClick={() => handlePinClick(ev)}
                      className="cursor-pointer"
                    >
                      {isSelected && (
                        <circle
                          r={21}
                          fill="none"
                          stroke={pinColor}
                          strokeWidth="2"
                          strokeOpacity="0.85"
                        />
                      )}
                      <circle
                        r={isGoal ? 12 : 10}
                        fill="#070B0E"
                        stroke={pinColor}
                        strokeWidth="2.5"
                      />
                      <text
                        y={3.5}
                        textAnchor="middle"
                        fill={pinColor}
                        fontSize="9.5"
                        fontWeight="800"
                        fontFamily="monospace"
                      >
                        {isGoal ? 'G' : isRed ? 'R' : isYellow ? 'Y' : 'E'}
                      </text>
                      <text
                        y={-15}
                        textAnchor="middle"
                        fill="#F8FAFC"
                        fontSize="9"
                        fontWeight="700"
                        fontFamily="monospace"
                      >
                        {ev.minute}&apos;
                      </text>
                    </g>
                  </g>
                );
              })}
            </g>
          )}
        </svg>

        {/* Interactive Event Telemetry Popover */}
        <AnimatePresence>
          {selectedEvent && (
            <motion.div
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 10 }}
              className="absolute bottom-3 left-3 right-3 z-20 flex items-center justify-between gap-4 rounded-xl border border-emerald-500/35 bg-[#070B0E]/95 px-4 py-3 shadow-2xl backdrop-blur-md sm:left-auto sm:w-[380px]"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-2">
                  <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-300">
                    {selectedEvent.minute}
                    {selectedEvent.addedTime > 0 ? `+${selectedEvent.addedTime}` : ''}&apos;
                  </span>
                  <span className="font-mono text-[11px] font-bold uppercase tracking-wider text-emerald-300">
                    {(selectedEvent.eventType ?? 'EVENT').replace(/_/g, ' ')}
                  </span>
                  {selectedEvent.homeScoreAtEvent != null &&
                    selectedEvent.awayScoreAtEvent != null && (
                      <span className="font-mono text-[11px] text-slate-400">
                        ({selectedEvent.homeScoreAtEvent}–{selectedEvent.awayScoreAtEvent})
                      </span>
                    )}
                </div>
                <p className="truncate text-sm font-semibold text-white">
                  {selectedEvent.playerName || 'Match Event'}
                </p>
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                  {selectedEvent.relatedPlayerName && (
                    <span>Assist / Sub: {selectedEvent.relatedPlayerName}</span>
                  )}
                  {typeof (selectedEvent.detail as Record<string, unknown>)?.xg === 'number' && (
                    <span className="font-mono text-emerald-400">
                      xG{' '}
                      {((selectedEvent.detail as Record<string, unknown>).xg as number).toFixed(2)}
                    </span>
                  )}
                  {typeof (selectedEvent.detail as Record<string, unknown>)?.bodyPart ===
                    'string' && (
                    <span>
                      • {(selectedEvent.detail as Record<string, unknown>).bodyPart as string}
                    </span>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setInternalSelectedId(null);
                  onSelectEvent?.(null);
                }}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Pitch Legend */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-emerald-500" />
            {homeTeamName} (L → R)
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-sky-400" />
            {awayTeamName} (R → L)
          </span>
          <span className="hidden h-3 w-px bg-[#30363D] sm:inline-block" />
          <span className="flex items-center gap-1 font-mono text-[10px]">
            <span className="h-2 w-2 rounded-full bg-[#10B981]" /> Goal
          </span>
          <span className="flex items-center gap-1 font-mono text-[10px]">
            <span className="h-2 w-2 rounded-full bg-[#38BDF8]" /> On Target
          </span>
          <span className="flex items-center gap-1 font-mono text-[10px]">
            <span className="h-2 w-2 rounded-full bg-[#F59E0B]" /> Blocked
          </span>
          <span className="flex items-center gap-1 font-mono text-[10px]">
            <span className="h-2 w-2 rounded-full bg-[#F43F5E]" /> Off Target
          </span>
        </div>
        <span className="flex items-center gap-1 font-mono text-[10px] text-slate-500">
          <ShieldAlert className="h-3 w-3 text-amber-400" />
          Shot size = xG • Click player for profile or marker for telemetry
        </span>
      </div>
    </div>
  );
}
