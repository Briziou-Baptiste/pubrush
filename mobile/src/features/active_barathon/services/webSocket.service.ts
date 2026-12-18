import { WSMessage } from '../types/webSocker.types';
import { emitPhotoMysteryEvent } from './photoMysteryEvents';

export { WSMessage };

interface SocketChannelState {
  socket: WebSocket | null;
  sessionId: number;
  pingInterval: ReturnType<typeof setInterval> | null;
  reconnectTimeout: ReturnType<typeof setTimeout> | null;
  explicitClose: boolean;
  retryCount: number;
}

interface ConnectChannelOptions {
  buildUrl: () => string;
  label: 'user' | 'barathon';
  onMessage: (message: WSMessage) => void;
  onOpen?: () => void;
  onClose?: (code?: number) => void;
}

function createChannelState(): SocketChannelState {
  return {
    socket: null,
    sessionId: 0,
    pingInterval: null,
    reconnectTimeout: null,
    explicitClose: false,
    retryCount: 0,
  };
}

const userChannel = createChannelState();
const barathonChannel = createChannelState();

function buildWsUrl(path: string, token: string, apiBaseUrl: string) {
  const wsBaseUrl = apiBaseUrl
    .replace(/^http:\/\//, 'ws://')
    .replace(/^https:\/\//, 'wss://');

  return `${wsBaseUrl}${path}?token=${encodeURIComponent(token)}`;
}

function disconnectChannel(channel: SocketChannelState) {
  channel.sessionId += 1;
  channel.explicitClose = true;
  if (channel.reconnectTimeout !== null) {
    clearTimeout(channel.reconnectTimeout);
    channel.reconnectTimeout = null;
  }
  if (channel.pingInterval !== null) {
    clearInterval(channel.pingInterval);
    channel.pingInterval = null;
  }
  const previousSocket = channel.socket;
  channel.socket = null;
  channel.retryCount = 0;
  if (previousSocket) {
    try {
      previousSocket.close();
    } catch {
      // Socket might already be closed
    }
  }
}

function connectChannel(
  channel: SocketChannelState,
  { buildUrl, label, onMessage, onOpen, onClose }: ConnectChannelOptions
) {
  disconnectChannel(channel);
  channel.explicitClose = false;
  const sessionId = ++channel.sessionId;
  const invalidPayloadLabel = `Invalid ${label} websocket payload`;

  function doConnect() {
    if (channel.sessionId !== sessionId || channel.explicitClose) return;

    if (channel.pingInterval !== null) {
      clearInterval(channel.pingInterval);
      channel.pingInterval = null;
    }

    const url = buildUrl();
    const socket = new WebSocket(url);
    channel.socket = socket;
    let socketPingInterval: ReturnType<typeof setInterval> | null = null;

    const isCurrent = () =>
      channel.sessionId === sessionId && channel.socket === socket;

    const clearSocketPing = () => {
      if (socketPingInterval !== null) {
        clearInterval(socketPingInterval);
        if (channel.pingInterval === socketPingInterval) {
          channel.pingInterval = null;
        }
        socketPingInterval = null;
      }
    };

    socket.onopen = () => {
      if (!isCurrent()) return;
      channel.retryCount = 0;
      clearSocketPing();
      onOpen?.();
      if (!isCurrent()) return;

      socketPingInterval = setInterval(() => {
        if (!isCurrent()) {
          clearSocketPing();
          return;
        }
        if (socket.readyState === WebSocket.OPEN) {
          try {
            socket.send(JSON.stringify({ type: 'PING' }));
          } catch {
            // Socket might be closing
          }
        }
      }, 15000);
      channel.pingInterval = socketPingInterval;
    };

    socket.onmessage = (event) => {
      if (!isCurrent()) return;
      try {
        const parsed = JSON.parse(event.data);
        if (parsed.type === 'PONG') {
          return;
        }
        if (parsed.type === 'PHOTO_MYSTERY_UPDATE') {
          emitPhotoMysteryEvent(parsed);
        }
        if (!isCurrent()) return;
        onMessage(parsed as WSMessage);
      } catch (error) {
        console.error(invalidPayloadLabel);
      }
    };

    socket.onerror = () => {
      if (!isCurrent()) return;
      // React Native always emits `onclose` after `onerror` for transport drops or rejections.
      // Avoid console.error (which triggers LogBox overlays and could leak sensitive URLs).
    };

    socket.onclose = (event?: { code?: number }) => {
      if (!isCurrent()) return;
      clearSocketPing();
      channel.socket = null;

      const closeCode = typeof event?.code === 'number' ? event.code : 1006;
      if (closeCode === 1008 || closeCode === 1000) {
        channel.explicitClose = true;
      }
      onClose?.(closeCode);

      if (channel.sessionId === sessionId && !channel.explicitClose) {
        const delay = Math.min(1000 * Math.pow(1.5, channel.retryCount), 15000);
        channel.retryCount++;
        channel.reconnectTimeout = setTimeout(() => {
          if (channel.sessionId !== sessionId || channel.explicitClose) return;
          channel.reconnectTimeout = null;
          doConnect();
        }, delay);
      }
    };
  }

  doConnect();
  return channel.socket;
}

const userSocketListeners = new Set<(message?: WSMessage) => void>();

export function subscribeUserSocket(listener: (message?: WSMessage) => void) {
  userSocketListeners.add(listener);
  return () => { userSocketListeners.delete(listener); };
}

export function connectUserSocket({
  apiBaseUrl,
  token,
  onMessage,
  onOpen,
  onClose,
}: {
  apiBaseUrl: string;
  token: string;
  onMessage: (message: WSMessage) => void;
  onOpen?: () => void;
  onClose?: (code?: number) => void;
}) {
  return connectChannel(userChannel, {
    buildUrl: () => buildWsUrl('/ws/me', token, apiBaseUrl),
    label: 'user',
    onMessage: message => {
      userSocketListeners.forEach(listener => listener(message));
      onMessage(message);
    },
    onOpen: () => {
      userSocketListeners.forEach(listener => listener());
      onOpen?.();
    },
    onClose,
  });
}

export function disconnectUserSocket() {
  disconnectChannel(userChannel);
}

export function connectBarathonSocket({
  apiBaseUrl,
  token,
  barathonId,
  onMessage,
  onOpen,
  onClose,
}: {
  apiBaseUrl: string;
  token: string;
  barathonId: number;
  onMessage: (message: WSMessage) => void;
  onOpen?: () => void;
  onClose?: (code?: number) => void;
}) {
  return connectChannel(barathonChannel, {
    buildUrl: () => buildWsUrl(`/ws/barathons/${barathonId}`, token, apiBaseUrl),
    label: 'barathon',
    onMessage,
    onOpen,
    onClose,
  });
}

export function disconnectBarathonSocket() {
  disconnectChannel(barathonChannel);
}

export function sendBarathonLocation(latitude: number, longitude: number): boolean {
  const socket = barathonChannel.socket;
  if (socket && socket.readyState === WebSocket.OPEN) {
    try {
      socket.send(
        JSON.stringify({
          type: 'UPDATE_LOCATION',
          latitude,
          longitude,
        })
      );
      return true;
    } catch (e) {
      console.error('[WS][BARATHON] Error sending location:', e);
    }
  }
  return false;
}
