'use client';

import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { getSocket } from '@/lib/socket';
import { useLiveStore } from '@/store/useLiveStore';
import type {
  ConnectionInfo,
  DashboardDelta,
  FlashBannerEvent,
  MatchEventDelta,
  MatchLineupDelta,
  MatchPredictionDelta,
  MatchStatsDelta,
  MatchStatusDelta,
  StandingsShiftDelta,
} from '@footstats/shared-types';

/** Subscribe to global dashboard room (`room:dashboard`) and live flash banners. */
export function useDashboardSocket(): void {
  const setConnectionStatus = useLiveStore((s) => s.setConnectionStatus);
  const setConnectionInfo = useLiveStore((s) => s.setConnectionInfo);
  const applyDashboardDelta = useLiveStore((s) => s.applyDashboardDelta);
  const triggerFlashBanner = useLiveStore((s) => s.triggerFlashBanner);

  useEffect(() => {
    const socket = getSocket();

    const handleConnect = () => {
      setConnectionStatus('connected');
      socket.emit('subscribe:dashboard');
    };

    const handleDisconnect = () => {
      setConnectionStatus('offline');
    };

    const handleConnectError = () => {
      setConnectionStatus('offline');
    };

    const handleReconnectAttempt = () => {
      setConnectionStatus('reconnecting');
    };

    const handleConnectionInfo = (info: ConnectionInfo) => {
      setConnectionInfo(info);
    };

    const handleDashboardDelta = (delta: DashboardDelta) => {
      applyDashboardDelta(delta);
    };

    const handleFlashBanner = (flash: FlashBannerEvent) => {
      triggerFlashBanner(flash);
    };

    socket.on('connect', handleConnect);
    socket.on('disconnect', handleDisconnect);
    socket.on('connect_error', handleConnectError);
    socket.io.on('reconnect_attempt', handleReconnectAttempt);
    socket.on('connection:info', handleConnectionInfo);
    socket.on('dashboard:delta', handleDashboardDelta);
    socket.on('flash:banner', handleFlashBanner);

    if (!socket.connected) {
      setConnectionStatus('connecting');
      socket.connect();
    } else {
      handleConnect();
    }

    return () => {
      if (socket.connected) {
        socket.emit('unsubscribe:dashboard');
      }
      socket.off('connect', handleConnect);
      socket.off('disconnect', handleDisconnect);
      socket.off('connect_error', handleConnectError);
      socket.io.off('reconnect_attempt', handleReconnectAttempt);
      socket.off('connection:info', handleConnectionInfo);
      socket.off('dashboard:delta', handleDashboardDelta);
      socket.off('flash:banner', handleFlashBanner);
    };
  }, [applyDashboardDelta, setConnectionInfo, setConnectionStatus, triggerFlashBanner]);
}

/** Subscribe to real-time match telemetry room (`room:match:<matchId>`). */
export function useMatchSocket(matchId: string | undefined): void {
  const applyMatchEvent = useLiveStore((s) => s.applyMatchEvent);
  const applyMatchStats = useLiveStore((s) => s.applyMatchStats);
  const applyMatchPrediction = useLiveStore((s) => s.applyMatchPrediction);
  const applyMatchLineup = useLiveStore((s) => s.applyMatchLineup);
  const applyMatchStatus = useLiveStore((s) => s.applyMatchStatus);
  const triggerFlashBanner = useLiveStore((s) => s.triggerFlashBanner);

  useEffect(() => {
    if (!matchId) return;
    const socket = getSocket();

    const joinRoom = () => {
      socket.emit('subscribe:match', { matchId });
    };

    const onEvent = (delta: MatchEventDelta) => {
      if (delta.matchId === matchId) applyMatchEvent(delta);
    };
    const onStats = (delta: MatchStatsDelta) => {
      if (delta.matchId === matchId) applyMatchStats(delta);
    };
    const onPrediction = (delta: MatchPredictionDelta) => {
      if (delta.matchId === matchId) applyMatchPrediction(delta);
    };
    const onLineup = (delta: MatchLineupDelta) => {
      if (delta.matchId === matchId) applyMatchLineup(delta);
    };
    const onStatus = (delta: MatchStatusDelta) => {
      if (delta.matchId === matchId) applyMatchStatus(delta);
    };
    const onFlash = (flash: FlashBannerEvent) => {
      if (flash.matchId === matchId) triggerFlashBanner(flash);
    };

    socket.on('connect', joinRoom);
    socket.on('match:event', onEvent);
    socket.on('match:stats', onStats);
    socket.on('match:prediction', onPrediction);
    socket.on('match:lineup', onLineup);
    socket.on('match:status', onStatus);
    socket.on('flash:banner', onFlash);

    if (socket.connected) {
      joinRoom();
    }

    return () => {
      if (socket.connected) {
        socket.emit('unsubscribe:match', { matchId });
      }
      socket.off('connect', joinRoom);
      socket.off('match:event', onEvent);
      socket.off('match:stats', onStats);
      socket.off('match:prediction', onPrediction);
      socket.off('match:lineup', onLineup);
      socket.off('match:status', onStatus);
      socket.off('flash:banner', onFlash);
    };
  }, [
    matchId,
    applyMatchEvent,
    applyMatchStats,
    applyMatchPrediction,
    applyMatchLineup,
    applyMatchStatus,
    triggerFlashBanner,
  ]);
}

/** Subscribe to live competition standings updates (`room:competition:<competitionId>`). */
export function useCompetitionSocket(
  competitionId: string | undefined,
  onStandingsShift?: (delta: StandingsShiftDelta) => void,
): void {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!competitionId) return;
    const socket = getSocket();

    const joinRoom = () => {
      socket.emit('subscribe:competition', { competitionId });
    };

    const onStandings = (delta: StandingsShiftDelta) => {
      if (delta.competitionId === competitionId) {
        onStandingsShift?.(delta);
        void queryClient.invalidateQueries({
          queryKey: ['competition', competitionId, 'standings'],
        });
      }
    };

    socket.on('connect', joinRoom);
    socket.on('match:standings', onStandings);

    if (socket.connected) {
      joinRoom();
    }

    return () => {
      if (socket.connected) {
        socket.emit('unsubscribe:competition', { competitionId });
      }
      socket.off('connect', joinRoom);
      socket.off('match:standings', onStandings);
    };
  }, [competitionId, onStandingsShift, queryClient]);
}
