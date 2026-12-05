/**
 * Keeps a connection to the eBUS adapter and reports the Renovent's state. No Homey imports:
 * the device (drivers/renovent-excellent/device.mts) is a thin wrapper around this.
 *
 * Read-only: it only listens to the bus. For now the state is the actual flows from the
 * periodic `40 A0` telegram; polled values (`40 22`) come with active reading.
 */
import {
  type Connection,
  type ConnectionOptions,
  type ConnectionStatus,
  type Flows,
  connect as defaultConnect,
  createReceiver,
  flowsFromTelegram,
} from './ebus/index.mts';

export type MonitorOptions = {
  host: string,
  port: number,
  onFlows: (flows: Flows) => void,
  onStatus: (status: ConnectionStatus) => void,
  /** Injectable for tests. */
  connect?: (options: ConnectionOptions) => Connection,
};

export type Monitor = { stop(): void };

export const startMonitor = (options: MonitorOptions): Monitor => {
  let stopped = false;
  const receiver = createReceiver((event) => {
    if (event.type !== 'telegram' || !event.result.ok) return;
    const flows = flowsFromTelegram(event.result.telegram);
    if (flows) options.onFlows(flows);
  });
  const connection = (options.connect ?? defaultConnect)({
    host: options.host,
    port: options.port,
    onData: (chunk) => receiver.push(chunk),
    onStatus: (status) => {
      if (status.state !== 'connected') receiver.reset();
      // After stop() the caller has moved on (settings changed, device deleted): stay quiet.
      if (!stopped) options.onStatus(status);
    },
  });
  return {
    stop() {
      stopped = true;
      connection.close();
    },
  };
};
