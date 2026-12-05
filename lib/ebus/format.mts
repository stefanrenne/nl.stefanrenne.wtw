/** Human-readable one-line rendering of receiver events, shared by the CLI and logging. */
import { hex, hexs } from './escape.mts';
import type { ReceiverEvent } from './receiver.mts';
import type { Part, Telegram } from './telegram.mts';
import { decodeTelegram, describeDecoded } from './renovent.mts';

const part = (p: Part): string =>
  `[${hexs(p.data)}]${p.crcOk ? '' : ` CRC-FAIL(${hex(p.crc)})`}${p.ack === 'ack' ? '' : ` ${p.ack.toUpperCase()}`}`;

export const formatTelegram = (t: Telegram): string => {
  const head = `${hex(t.source)}→${hex(t.target)} ${hex(t.primary)}${hex(t.secondary)} ${t.kind.padEnd(13)}`;
  const req = t.kind === 'broadcast' ? `[${hexs(t.master.data)}]${t.master.crcOk ? '' : ' CRC-FAIL'}` : part(t.master);
  const res = t.response ? ` ⇒ ${part(t.response)}` : '';
  const rep = t.repeats ? ` (${t.repeats} repeat)` : '';
  const decoded = decodeTelegram(t);
  return `${head} ${req}${res}${rep}${decoded ? `  ${describeDecoded(decoded)}` : ''}`;
};

export const formatEvent = (e: ReceiverEvent): string => {
  if (e.type === 'telegram') {
    return e.result.ok
      ? formatTelegram(e.result.telegram)
      : `INVALID ${e.result.reason}: ${hexs(e.result.raw)}`;
  }
  const a = e.event;
  switch (a.type) {
    case 'resetted': return `ADAPTER resetted features=0x${hex(a.features)}`;
    case 'started': return `ADAPTER arbitration won by ${hex(a.master)}`;
    case 'failed': return `ADAPTER arbitration lost to ${hex(a.master)}`;
    case 'info': return `ADAPTER info 0x${hex(a.byte)}`;
    case 'error-ebus': return `ADAPTER eBUS error 0x${hex(a.code)}`;
    case 'error-host': return `ADAPTER host error 0x${hex(a.code)}`;
    case 'unknown': return `ADAPTER unknown cmd=0x${hex(a.command)} data=0x${hex(a.data)}`;
    case 'framing-error': return `ADAPTER framing error: ${a.reason} (${hexs(a.bytes)})`;
  }
};
