#!/usr/bin/env node
/**
 * Sets the fan mode once with `40 A1` (the only write this script can send) and then watches the
 * unit: fan mode (40 22 01), wired switch position (40 22 06) and the flows from 40 A0.
 *
 *   node bin/ebus-set-mode.mts <0|1|2|3> [--watch 360] [--every 15] [--hold 0 --resend 30]
 *
 * --hold N resends the mode every --resend seconds for the first N seconds (the unit drops an
 * eBUS fan mode after ~60 s, measured 2026-12-06).
 *
 * Writing needs the maintainer's approval; see CLAUDE.md "Safety". Disable the Homey app first.
 */
import { parseArgs } from 'node:util';
import {
  RENOVENT_SLAVE, type SettableFanMode, createBus, fanModeWrite, flowsFromTelegram, hexs,
} from '../lib/ebus/index.mts';

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    host: { type: 'string', default: '192.168.40.248' },
    port: { type: 'string', default: '9999' },
    watch: { type: 'string', default: '360' },
    every: { type: 'string', default: '15' },
    hold: { type: 'string', default: '0' },
    resend: { type: 'string', default: '30' },
  },
});
const mode = Number(positionals[0]);
if (![0, 1, 2, 3].includes(mode) || positionals.length !== 1) {
  console.error('Usage: node bin/ebus-set-mode.mts <0|1|2|3> [--watch seconds] [--every seconds]');
  process.exit(2);
}

const t0 = Date.now();
const ts = () => `${new Date().toTimeString().slice(0, 8)} +${String(Math.round((Date.now() - t0) / 1000)).padStart(3)}s`;
let lastFlows = '';
const bus = createBus({
  host: args.host,
  port: Number(args.port),
  onEvent: (e) => {
    if (e.type !== 'telegram' || !e.result.ok) return;
    const f = flowsFromTelegram(e.result.telegram);
    const text = f ? `${f.supply}/${f.exhaust} m³/h` : '';
    if (f && text !== lastFlows) { lastFlows = text; console.log(`${ts()} flows ${text}`); }
  },
});
const u16 = (d: number[]) => (d.length >= 2 ? (d[0] << 8) | d[1] : NaN);
const read = async (id: number) => {
  const r = await bus.request({ target: RENOVENT_SLAVE, primary: 0x40, secondary: 0x22, data: [id] });
  return r.ok ? u16(r.data) : `failed (${r.error})`;
};
const status = async (label: string) =>
  console.log(`${ts()} ${label}: fan mode ${await read(0x01)}, switch ${await read(0x06)}`);

await new Promise((r) => setTimeout(r, 500));
await status('before');
const write = fanModeWrite(mode as SettableFanMode);
const send = async () => {
  const result = await bus.request({ target: RENOVENT_SLAVE, ...write });
  console.log(`${ts()} WRITE 40 A1 [${hexs(write.data)}] (mode ${mode}): ${result.ok ? `ok, answer [${hexs(result.data)}]` : `FAILED ${result.error}`}`);
};
await send();
const holdUntil = t0 + Number(args.hold) * 1000;
let nextSend = Date.now() + Number(args.resend) * 1000;

const every = Number(args.every) * 1000;
const until = t0 + Number(args.watch) * 1000;
while (Date.now() < until) {
  if (Date.now() < holdUntil && Date.now() >= nextSend) {
    await send();
    nextSend = Date.now() + Number(args.resend) * 1000;
  }
  await status('watch');
  await new Promise((r) => setTimeout(r, every));
}
console.log(`${ts()} done, stats ${JSON.stringify(bus.stats)}`);
bus.close();
setTimeout(() => process.exit(0), 100);
