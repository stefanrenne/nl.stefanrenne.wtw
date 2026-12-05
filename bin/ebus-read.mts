#!/usr/bin/env node
/**
 * Sends read requests to the Renovent (slave 0x7C) as master 0x31 and prints the answers,
 * together with everything else seen on the bus meanwhile.
 *
 * Only read messages are allowed: 40 22 <id> (status) and 40 50 <id> (parameter value).
 *
 *   node bin/ebus-read.mts [--host 192.168.40.248] [--port 9999] [--pbsb 4022] 01 06 ...
 */
import { parseArgs } from 'node:util';
import {
  RENOVENT_SLAVE, STATUS_FIELDS, createBus, decodeTelegram, describeDecoded, formatEvent, hexs,
} from '../lib/ebus/index.mts';

const READ_ONLY = new Set([0x4022, 0x4050]);

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    host: { type: 'string', default: '192.168.40.248' },
    port: { type: 'string', default: '9999' },
    pbsb: { type: 'string', default: '4022' },
    quiet: { type: 'boolean', default: false },
  },
});

const pbsb = parseInt(args.pbsb, 16);
if (!READ_ONLY.has(pbsb)) {
  console.error(`Refusing PB/SB ${args.pbsb}: only 4022 and 4050 (reads) are allowed.`);
  process.exit(2);
}
const ids = (positionals.length ? positionals : ['01']).map((h) => parseInt(h, 16));
if (ids.some((id) => Number.isNaN(id) || id < 0 || id > 0xff)) {
  console.error('Ids must be hex bytes, e.g. 01 06 0b');
  process.exit(2);
}

const ts = () => new Date().toTimeString().slice(0, 8);
const bus = createBus({
  host: args.host,
  port: Number(args.port),
  onEvent: (e) => {
    if (!args.quiet) console.log(`${ts()}   bus: ${formatEvent(e)}`);
    if (e.type === 'telegram' && e.result.ok && e.result.telegram.source === 0x31) {
      const d = decodeTelegram(e.result.telegram);
      if (d) console.log(`${ts()}   ⇒ ${describeDecoded(d)}`);
    }
  },
  onStatus: (s) => console.log(`${ts()} ${s.state}${'reason' in s ? `: ${s.reason}` : ''}`),
});

const primary = pbsb >> 8;
const secondary = pbsb & 0xff;
const started = Date.now();
for (const id of ids) {
  const name = pbsb === 0x4022 ? STATUS_FIELDS[id]?.name ?? '?' : 'parameter';
  const t0 = Date.now();
  const result = await bus.request({ target: RENOVENT_SLAVE, primary, secondary, data: [id] });
  const ms = Date.now() - t0;
  console.log(result.ok
    ? `${ts()} ${args.pbsb} ${hexs([id])} (${name}): [${hexs(result.data)}] in ${ms} ms`
    : `${ts()} ${args.pbsb} ${hexs([id])} (${name}): FAILED ${result.error} after ${ms} ms`);
}
console.log(`done in ${Date.now() - started} ms`);
bus.close();
setTimeout(() => process.exit(0), 100);
