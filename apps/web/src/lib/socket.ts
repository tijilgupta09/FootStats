import { io, type Socket } from 'socket.io-client';
import type { ClientSocketEvents, ServerSocketEvents } from '@footstats/shared-types';

export type FootStatsSocket = Socket<ServerSocketEvents, ClientSocketEvents>;

const WS_URL =
  process.env.NEXT_PUBLIC_WS_URL ||
  process.env.NEXT_PUBLIC_API_URL ||
  'http://localhost:4000';

let socketInstance: FootStatsSocket | null = null;

/** Return the singleton Socket.io client connected to FootStats Gateway. */
export function getSocket(): FootStatsSocket {
  if (!socketInstance) {
    socketInstance = io(WS_URL, {
      autoConnect: false,
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: 8,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 10000,
      timeout: 5000,
    });
  }
  return socketInstance;
}

/** Tear down the singleton socket instance cleanly. */
export function disconnectSocket(): void {
  if (socketInstance) {
    socketInstance.disconnect();
    socketInstance = null;
  }
}
