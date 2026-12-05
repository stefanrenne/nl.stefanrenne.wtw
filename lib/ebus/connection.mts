/**
 * TCP connection to the eBUS adapter with reconnect (exponential backoff) and an
 * idle watchdog. The bus is never silent while healthy (the SYN generator sends
 * 0xAA continuously when idle), so a quiet socket means a dead link.
 *
 * The adapter accepts one client at a time.
 */
import net from 'node:net';

export type ConnectionStatus =
  | { state: 'connecting', attempt: number }
  | { state: 'connected' }
  | { state: 'disconnected', reason: string, retryInMs: number | null };

export type ConnectionOptions = {
  host: string,
  port: number,
  onData: (chunk: Uint8Array) => void,
  onStatus?: (status: ConnectionStatus) => void,
  /** Reconnect when nothing is received for this long. Default 10 s. */
  idleTimeoutMs?: number,
  /** Backoff bounds. Defaults 1 s → 30 s. */
  minRetryMs?: number,
  maxRetryMs?: number,
};

export type Connection = {
  write(bytes: readonly number[]): boolean,
  close(): void,
  readonly connected: boolean,
};

export const backoff = (attempt: number, min: number, max: number): number =>
  Math.min(max, min * 2 ** Math.max(0, attempt - 1));

export const connect = (opts: ConnectionOptions): Connection => {
  const idleTimeoutMs = opts.idleTimeoutMs ?? 10_000;
  const minRetryMs = opts.minRetryMs ?? 1_000;
  const maxRetryMs = opts.maxRetryMs ?? 30_000;
  const status = opts.onStatus ?? (() => {});

  let socket: net.Socket | null = null;
  let connected = false;
  let closed = false;
  let attempt = 0;
  let retryTimer: NodeJS.Timeout | null = null;

  const open = () => {
    attempt++;
    status({ state: 'connecting', attempt });
    const s = net.createConnection({ host: opts.host, port: opts.port });
    socket = s;
    s.setNoDelay(true);
    s.setKeepAlive(true, 5_000);
    s.setTimeout(idleTimeoutMs);

    s.on('connect', () => {
      connected = true;
      attempt = 0;
      status({ state: 'connected' });
    });
    s.on('data', (chunk: Buffer) => opts.onData(chunk));
    s.on('timeout', () => s.destroy(new Error(`no data for ${idleTimeoutMs} ms`)));
    s.on('error', () => { /* reported via 'close' */ });
    s.on('close', () => {
      const reason = (s as net.Socket & { errored?: Error | null }).errored?.message ?? 'closed by peer';
      connected = false;
      socket = null;
      if (closed) {
        status({ state: 'disconnected', reason: 'closed', retryInMs: null });
        return;
      }
      const retryInMs = backoff(attempt + 1, minRetryMs, maxRetryMs);
      status({ state: 'disconnected', reason, retryInMs });
      retryTimer = setTimeout(() => { retryTimer = null; open(); }, retryInMs);
    });
  };

  open();

  return {
    write: (bytes) => (connected && socket ? socket.write(Uint8Array.from(bytes)) : false),
    close: () => {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      socket?.destroy();
    },
    get connected() { return connected; },
  };
};
