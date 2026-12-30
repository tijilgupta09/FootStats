import { create } from 'zustand';
import {
  GOAL_EVENTS,
  type CompetitionMatchGroup,
  type ConnectionInfo,
  type DashboardDelta,
  type FlashBannerEvent,
  type FlashBannerPayload,
  type MatchEvent,
  type MatchEventDelta,
  type MatchLineupDelta,
  type MatchLineups,
  type MatchPredictionDelta,
  type MatchPredictions,
  type MatchStats,
  type MatchStatsDelta,
  type MatchStatusDelta,
  type MatchStatusType,
  type ProbabilityTick,
} from '@footstats/shared-types';
import { DEMO_MODE, normalizeMatchEvent, type MomentumTick } from '@/lib/api';
import { isLiveMatchStatus } from '@/lib/utils';

export type ConnectionStatus = 'connected' | 'connecting' | 'reconnecting' | 'offline';
export type DataSourceMode = 'live' | 'simulation';

const SPOILER_MODE_STORAGE_KEY = 'footstats:spoiler-mode';

function readPersistedSpoilerMode(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(SPOILER_MODE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writePersistedSpoilerMode(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SPOILER_MODE_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

export interface LiveMatchOverlay {
  homeScore?: number;
  awayScore?: number;
  status?: MatchStatusType;
  minute?: number | null;
  addedTime?: number;
  period?: string | null;
  stats?: MatchStats;
  predictions?: MatchPredictions;
  lineups?: MatchLineups;
  events: MatchEvent[];
  lastUpdatedAt: string;
}

export interface ActiveFlashBanner {
  id: string;
  matchId: string;
  flashType: 'GOAL' | 'RED_CARD' | 'PENALTY' | 'VAR' | 'VAR_CHECK' | 'VAR_OVERTURN';
  teamSide: 'home' | 'away';
  playerName: string | null;
  message: string;
  homeTeam?: string;
  awayTeam?: string;
  homeScore?: number;
  awayScore?: number;
  competition?: string;
  createdAt: number;
  expiresAt: number;
}

interface LiveStoreState {
  connectionStatus: ConnectionStatus;
  liveMatchCount: number;
  dataSource: DataSourceMode;
  matchOverrides: Record<string, LiveMatchOverlay>;
  probabilityTicksByMatch: Record<string, ProbabilityTick[]>;
  momentumTicksByMatch: Record<string, MomentumTick[]>;
  activeFlashes: ActiveFlashBanner[];
  goalFlashMatchIds: Record<string, number>;
  spoilerMode: boolean;
  revealedMatchIds: Record<string, boolean>;

  setConnectionStatus: (status: ConnectionStatus) => void;
  setConnectionInfo: (info: ConnectionInfo) => void;
  setDataSource: (mode: DataSourceMode) => void;
  hydrateSpoilerMode: () => void;
  setSpoilerMode: (enabled: boolean) => void;
  toggleSpoilerMode: () => void;
  revealMatchScore: (matchId: string) => void;
  hideMatchScore: (matchId: string) => void;
  resetRevealedScores: () => void;
  applyDashboardDelta: (delta: DashboardDelta) => void;
  applyMatchEvent: (delta: MatchEventDelta) => void;
  applyMatchStats: (delta: MatchStatsDelta) => void;
  applyMatchPrediction: (delta: MatchPredictionDelta) => void;
  applyMatchLineup: (delta: MatchLineupDelta) => void;
  applyMatchStatus: (delta: MatchStatusDelta) => void;
  pushMomentumTick: (matchId: string, tick: MomentumTick) => void;
  triggerFlashBanner: (payload: FlashBannerEvent | FlashBannerPayload) => void;
  dismissFlash: (id: string) => void;
  pruneExpiredFlashes: () => void;
}

function getOverlay(
  map: Record<string, LiveMatchOverlay>,
  matchId: string,
): LiveMatchOverlay {
  return (
    map[matchId] ?? {
      events: [],
      lastUpdatedAt: new Date().toISOString(),
    }
  );
}

/**
 * Compute a single authoritative live match count from the shared `/api/v1/matches/live`
 * query combined with real-time Socket.io `matchOverrides`.
 */
export function computeUnifiedLiveCount(
  liveGroups: CompetitionMatchGroup[] | undefined,
  matchOverrides: Record<string, LiveMatchOverlay>,
): number {
  const seen = new Set<string>();
  let count = 0;

  for (const group of liveGroups ?? []) {
    for (const match of group.matches) {
      if (seen.has(match.id)) continue;
      seen.add(match.id);
      const effectiveStatus = matchOverrides[match.id]?.status ?? match.status;
      if (isLiveMatchStatus(effectiveStatus)) {
        count += 1;
      }
    }
  }

  for (const [matchId, override] of Object.entries(matchOverrides)) {
    if (seen.has(matchId)) continue;
    if (override.status && isLiveMatchStatus(override.status)) {
      count += 1;
    }
  }

  return count;
}

export const useLiveStore = create<LiveStoreState>((set, get) => ({
  connectionStatus: 'offline',
  liveMatchCount: 0,
  dataSource: DEMO_MODE ? 'simulation' : 'live',
  matchOverrides: {},
  probabilityTicksByMatch: {},
  momentumTicksByMatch: {},
  activeFlashes: [],
  goalFlashMatchIds: {},
  spoilerMode: false,
  revealedMatchIds: {},

  setConnectionStatus: (connectionStatus) => set({ connectionStatus }),

  setConnectionInfo: (info) =>
    set({
      connectionStatus: 'connected',
      liveMatchCount: info.liveMatchCount,
    }),

  setDataSource: (dataSource) => set({ dataSource }),

  hydrateSpoilerMode: () =>
    set({
      spoilerMode: readPersistedSpoilerMode(),
    }),

  setSpoilerMode: (enabled) => {
    writePersistedSpoilerMode(enabled);
    set({
      spoilerMode: enabled,
      revealedMatchIds: {},
    });
  },

  toggleSpoilerMode: () =>
    set((state) => {
      const next = !state.spoilerMode;
      writePersistedSpoilerMode(next);
      return {
        spoilerMode: next,
        revealedMatchIds: {},
      };
    }),

  revealMatchScore: (matchId) =>
    set((state) => ({
      revealedMatchIds: {
        ...state.revealedMatchIds,
        [matchId]: true,
      },
    })),

  hideMatchScore: (matchId) =>
    set((state) => {
      if (!state.revealedMatchIds[matchId]) return state;
      const next = { ...state.revealedMatchIds };
      delete next[matchId];
      return { revealedMatchIds: next };
    }),

  resetRevealedScores: () => set({ revealedMatchIds: {} }),

  applyDashboardDelta: (delta) =>
    set((state) => {
      const prev = getOverlay(state.matchOverrides, delta.matchId);
      const nextOverlay: LiveMatchOverlay = {
        ...prev,
        homeScore: delta.homeScore ?? prev.homeScore,
        awayScore: delta.awayScore ?? prev.awayScore,
        status: delta.status ?? prev.status,
        minute: delta.minute ?? prev.minute,
        addedTime: delta.addedTime ?? prev.addedTime,
        lastUpdatedAt: delta.timestamp,
      };
      const isGoalScoreJump =
        delta.type === 'SCORE_UPDATE' ||
        (delta.homeScore !== undefined && prev.homeScore !== undefined && delta.homeScore > prev.homeScore) ||
        (delta.awayScore !== undefined && prev.awayScore !== undefined && delta.awayScore > prev.awayScore);

      const nextGoalFlashes = { ...state.goalFlashMatchIds };
      if (isGoalScoreJump) {
        nextGoalFlashes[delta.matchId] = Date.now() + 9000;
      }

      return {
        matchOverrides: {
          ...state.matchOverrides,
          [delta.matchId]: nextOverlay,
        },
        goalFlashMatchIds: nextGoalFlashes,
      };
    }),

  applyMatchEvent: (delta) =>
    set((state) => {
      const prev = getOverlay(state.matchOverrides, delta.matchId);
      const normalizedEvent = normalizeMatchEvent(
        delta.event,
        delta.matchId,
        undefined,
        prev.events.length,
      );
      const exists = prev.events.some((ev) => ev.id === normalizedEvent.id);
      const events = exists ? prev.events : [...prev.events, normalizedEvent];
      const nextGoalFlashes = { ...state.goalFlashMatchIds };

      if (GOAL_EVENTS.has(normalizedEvent.eventType)) {
        nextGoalFlashes[delta.matchId] = Date.now() + 9000;
      }

      return {
        matchOverrides: {
          ...state.matchOverrides,
          [delta.matchId]: {
            ...prev,
            events,
            homeScore: normalizedEvent.homeScoreAtEvent ?? prev.homeScore,
            awayScore: normalizedEvent.awayScoreAtEvent ?? prev.awayScore,
            lastUpdatedAt: delta.timestamp,
          },
        },
        goalFlashMatchIds: nextGoalFlashes,
      };
    }),

  applyMatchStats: (delta) =>
    set((state) => {
      const prev = getOverlay(state.matchOverrides, delta.matchId);
      return {
        matchOverrides: {
          ...state.matchOverrides,
          [delta.matchId]: {
            ...prev,
            stats: delta.stats,
            lastUpdatedAt: delta.timestamp,
          },
        },
      };
    }),

  applyMatchPrediction: (delta) =>
    set((state) => {
      const prev = getOverlay(state.matchOverrides, delta.matchId);
      const existingTicks = state.probabilityTicksByMatch[delta.matchId] ?? [];
      const livePred = delta.predictions.live;

      let nextTicks = existingTicks;
      if (livePred) {
        const latestTick: ProbabilityTick = {
          time: livePred.updatedAt || delta.timestamp,
          matchId: delta.matchId,
          minute: prev.minute ?? null,
          homeWinProb: livePred.homeWin,
          drawProb: livePred.draw,
          awayWinProb: livePred.awayWin,
          homeXgLive: prev.stats?.home?.xg ?? 0,
          awayXgLive: prev.stats?.away?.xg ?? 0,
          triggerEvent: livePred.triggerEvent ?? null,
          modelVersion: delta.predictions.preMatch?.modelVersion ?? 'live-dc-v1',
        };
        nextTicks = [...existingTicks.slice(-59), latestTick];
      }

      return {
        matchOverrides: {
          ...state.matchOverrides,
          [delta.matchId]: {
            ...prev,
            predictions: delta.predictions,
            lastUpdatedAt: delta.timestamp,
          },
        },
        probabilityTicksByMatch: {
          ...state.probabilityTicksByMatch,
          [delta.matchId]: nextTicks,
        },
      };
    }),

  applyMatchLineup: (delta) =>
    set((state) => {
      const prev = getOverlay(state.matchOverrides, delta.matchId);
      return {
        matchOverrides: {
          ...state.matchOverrides,
          [delta.matchId]: {
            ...prev,
            lineups: delta.lineups,
            lastUpdatedAt: delta.timestamp,
          },
        },
      };
    }),

  applyMatchStatus: (delta) =>
    set((state) => {
      const prev = getOverlay(state.matchOverrides, delta.matchId);
      return {
        matchOverrides: {
          ...state.matchOverrides,
          [delta.matchId]: {
            ...prev,
            status: delta.status,
            minute: delta.minute,
            addedTime: delta.addedTime,
            period: delta.period,
            lastUpdatedAt: delta.timestamp,
          },
        },
      };
    }),

  pushMomentumTick: (matchId, tick) =>
    set((state) => {
      const existing = state.momentumTicksByMatch[matchId] ?? [];
      return {
        momentumTicksByMatch: {
          ...state.momentumTicksByMatch,
          [matchId]: [...existing.slice(-39), tick],
        },
      };
    }),

  triggerFlashBanner: (payload) => {
    const now = Date.now();
    const ttlMs = 'ttlMs' in payload ? payload.ttlMs : payload.ttl;
    const clampedTtl = Math.max(4000, Math.min(15000, ttlMs || 8500));
    const id = `${payload.matchId}-${payload.flashType}-${now}`;

    const banner: ActiveFlashBanner = {
      id,
      matchId: payload.matchId,
      flashType: payload.flashType,
      teamSide: payload.teamSide,
      playerName: payload.playerName,
      message: payload.message,
      homeTeam: 'homeTeam' in payload ? payload.homeTeam : undefined,
      awayTeam: 'awayTeam' in payload ? payload.awayTeam : undefined,
      homeScore: 'homeScore' in payload ? payload.homeScore : undefined,
      awayScore: 'awayScore' in payload ? payload.awayScore : undefined,
      competition: 'competition' in payload ? payload.competition : undefined,
      createdAt: now,
      expiresAt: now + clampedTtl,
    };

    set((state) => {
      const nextGoalFlashes = { ...state.goalFlashMatchIds };
      if (payload.flashType === 'GOAL' || payload.flashType === 'PENALTY') {
        nextGoalFlashes[payload.matchId] = now + clampedTtl;
      }

      return {
        activeFlashes: [banner, ...state.activeFlashes].slice(0, 4),
        goalFlashMatchIds: nextGoalFlashes,
      };
    });

    setTimeout(() => {
      get().pruneExpiredFlashes();
    }, clampedTtl + 150);
  },

  dismissFlash: (id) =>
    set((state) => ({
      activeFlashes: state.activeFlashes.filter((flash) => flash.id !== id),
    })),

  pruneExpiredFlashes: () =>
    set((state) => {
      const now = Date.now();
      const nextFlashes = state.activeFlashes.filter((f) => f.expiresAt > now);
      const nextGoalFlashes: Record<string, number> = {};
      for (const [matchId, expiresAt] of Object.entries(state.goalFlashMatchIds)) {
        if (expiresAt > now) {
          nextGoalFlashes[matchId] = expiresAt;
        }
      }
      return {
        activeFlashes: nextFlashes,
        goalFlashMatchIds: nextGoalFlashes,
      };
    }),
}));
