#!/usr/bin/env node
/**
 * Read-only eBUS listener. Connects to the adapter, decodes the enhanced protocol,
 * frames telegrams on SYN, checks CRCs and prints them decoded. It never writes to
 * the adapter or the bus.
 *
 *   node bin/ebus-listen.mts [--host 192.168.40.248] [--port 9999]
 *                            [--changes] [--raw] [--stats 60] [--duration 0]
 *                            [--record capture.bin] [--replay capture.bin]
 */
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { connect, createReceiver, formatEvent, hexs, type ReceiverEvent } from '../lib/ebus/index.mts';

const { values: args } = parseArgs({
  options: {
    host: { type: 'string', default: '192.168.40.248' },
    port: { type: 'string', default: '9999' },
    changes: { type: 'boolean', default: false },
    raw: { type: 'boolean', default: false },
    stats: { type: 'string', default: '60' },
    duration: { type: 'string', default: '0' },
    record: { type: 'string' },
    replay: { type: 'string' },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (args.help) {
  console.log(`Usage: node bin/ebus-listen.mts [options]
  --host <ip>         adapter host (default 192.168.40.248)
  --port <n>          adapter port (default 9999)
  --changes           only print a telegram when its content differs from the last one
                      with the same source and PB/SB (target is ignored)
  --raw               also print raw adapter bytes as hex
  --stats <s>         print a summary every <s> seconds, 0 = off (default 60)
  --duration <s>      stop after <s> seconds, 0 = run until Ctrl-C (default 0)
  --record <file>     append raw adapter bytes to <file> (for test fixtures)
  --replay <file>     decode a recorded file instead of connecting`);
  process.exit(0);
}

const ts = () => {
  const d = new Date();
  return `${d.toTimeString().slice(0, 8)}.${String(d.getMilliseconds()).padStart(3, '0')}`;
};
const print = (line: string) => console.log(`${ts()} ${line}`);

// --- statistics (folded over events) ---------------------------------------
type Stats = { telegrams: number, invalid: number, crcFail: number, noAck: number, adapter: number, byPbsb: Map<string, number> };
const stats: Stats = { telegrams: 0, invalid: 0, crcFail: 0, noAck: 0, adapter: 0, byPbsb: new Map() };

const count = (e: ReceiverEvent) => {
  if (e.type === 'adapter') { stats.adapter++; return; }
  if (!e.result.ok) { stats.invalid++; return; }
  const t = e.result.telegram;
  stats.telegrams++;
  if (!t.master.crcOk || (t.response && !t.response.crcOk)) stats.crcFail++;
  if (t.kind !== 'broadcast' && t.master.ack === 'none') stats.noAck++;
  const key = `${hexs([t.source])} ${hexs([t.primary, t.secondary]).replace(' ', '')}`;
  stats.byPbsb.set(key, (stats.byPbsb.get(key) ?? 0) + 1);
};

const printStats = () => {
  const per = [...stats.byPbsb].sort().map(([k, n]) => `${k}×${n}`).join(', ');
  print(`STATS telegrams=${stats.telegrams} invalid=${stats.invalid} crcFail=${stats.crcFail} `
    + `noAck=${stats.noAck} adapterEvents=${stats.adapter} | ${per}`);
};

// --- --changes filter ------------------------------------------------------
const lastSeen = new Map<string, string>();
const isChange = (e: ReceiverEvent): boolean => {
  if (!args.changes || e.type !== 'telegram' || !e.result.ok) return true;
  const t = e.result.telegram;
  const key = `${t.source}:${t.primary}:${t.secondary}:${t.master.data[0] ?? ''}`;
  const content = `${hexs(t.master.data)}|${t.response ? hexs(t.response.data) : '-'}|${t.master.crcOk}`;
  if (lastSeen.get(key) === content) return false;
  lastSeen.set(key, content);
  return true;
};

const receiver = createReceiver((e) => {
  count(e);
  if (isChange(e)) print(formatEvent(e));
});

const record = args.record;
const onChunk = (chunk: Uint8Array) => {
  if (args.raw) print(`RAW ${hexs([...chunk])}`);
  if (record) fs.appendFileSync(record, chunk);
  receiver.push(chunk);
};

// --- replay mode -------------------------------------------------------------
if (args.replay) {
  onChunk(fs.readFileSync(args.replay));
  printStats();
  process.exit(0);
}

// --- live mode ---------------------------------------------------------------
print(`connecting to ${args.host}:${args.port} (read-only)`);
const connection = connect({
  host: args.host,
  port: Number(args.port),
  onData: onChunk,
  onStatus: (s) => {
    if (s.state === 'connecting') print(`connecting (attempt ${s.attempt})`);
    else if (s.state === 'connected') print('connected');
    else {
      receiver.reset();
      print(`disconnected: ${s.reason}${s.retryInMs !== null ? `, retrying in ${s.retryInMs} ms` : ''}`);
    }
  },
});

const statsEvery = Number(args.stats);
const statsTimer = statsEvery > 0 ? setInterval(printStats, statsEvery * 1000) : null;

const stop = () => {
  if (statsTimer) clearInterval(statsTimer);
  printStats();
  connection.close();
  setTimeout(() => process.exit(0), 50);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
const duration = Number(args.duration);
if (duration > 0) setTimeout(stop, duration * 1000);
