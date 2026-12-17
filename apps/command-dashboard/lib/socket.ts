'use client';

/** Socket.io client singleton with JWT handshake (TRD §3.1). */
import { io, type Socket } from 'socket.io-client';
import { readSession } from './auth';

let socket: Socket | null = null;

export function getSocket(): Socket {
  if (socket?.connected) return socket;
  socket?.disconnect();
  const session = readSession();
  socket = io({
    auth: { token: session?.access_token ?? '' },
    transports: ['websocket', 'polling'],
    reconnection: true,
  });
  return socket;
}

export function disconnectSocket(): void {
  socket?.disconnect();
  socket = null;
}
