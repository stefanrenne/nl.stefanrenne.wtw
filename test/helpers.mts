import { AdapterCommand, SYN, crcOfData, encode, escape } from '../lib/ebus/index.mts';

export const bytes = (s: string): number[] => s.trim().split(/\s+/).map((h) => parseInt(h, 16));

/** What the adapter sends for these bus symbols: raw when < 0x80, else RECEIVED pairs. */
export const adapterStream = (symbols: readonly number[]): number[] =>
  symbols.flatMap((b) => (b < 0x80 ? [b] : encode(AdapterCommand.RECEIVED, b)));

/** Unescaped bytes + CRC, escaped for the wire. */
export const block = (data: readonly number[]): number[] => [...escape(data), ...escape([crcOfData(data)])];

export const syn = (...segments: number[][]): number[] => [SYN, ...segments.flatMap((s) => [...s, SYN])];

/** Real telegrams observed from the Renovent Excellent 400 (master 0x77). */
export const OBSERVED = {
  stand1: bytes('77 85 40 A0 04 00 32 00 32 E3'),
  stand3: bytes('77 7D 40 A0 04 01 2C 01 2C B1'),
};

/** `homey.__` that returns the key plus its tokens, so tests can assert on both. */
export const fakeHomey = () => ({
  __: (key: string, tokens?: Record<string, unknown>) => (tokens ? `${key} ${JSON.stringify(tokens)}` : key),
});

/**
 * A fake eBUS adapter: a local TCP server that sends what the test writes to its clients.
 * `send(symbols)` sends bus symbols the way the adapter does (enhanced protocol).
 */
export const fakeAdapter = async () => {
  const net = await import('node:net');
  const clients = new Set<import('node:net').Socket>();
  let connections = 0;
  const server = net.createServer((socket) => {
    connections++;
    clients.add(socket);
    socket.on('close', () => clients.delete(socket));
    socket.on('error', () => {});
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as import('node:net').AddressInfo;
  return {
    host: '127.0.0.1',
    port,
    get clients() { return clients.size; },
    get connections() { return connections; },
    send: (symbols: number[]) => clients.forEach((c) => c.write(Uint8Array.from(adapterStream(symbols)))),
    dropClients: () => clients.forEach((c) => c.destroy()),
    close: () => new Promise<void>((resolve) => {
      clients.forEach((c) => c.destroy());
      server.close(() => resolve());
    }),
  };
};

export const waitFor = async (check: () => boolean, timeoutMs = 2_000) => {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
};
