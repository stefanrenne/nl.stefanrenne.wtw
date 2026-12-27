# Requirements

What the app must do, and the maintainer's decisions.

## Hardware and connection

- Unit: Brink Renovent Excellent 400 (not Plus). Same platform as the Wolf CWL Excellent 400.
- eBUS on connector X1 behind the display cover (2-pin, polarity-sensitive). Menu step 8 = eBUS,
  step 9 = 0 (master).
- Adapter: eBUS Adapter Shield C6 (ESP32-C6), Wi-Fi, ebusd enhanced protocol on TCP port 9999,
  one client at a time. Currently `192.168.40.248` (`ebus-148f5c`).
- The wired 3-position switch (RJ12 on X2) stays installed; the app must coexist with it.
- **No ebusd, Docker or MQTT**: the app talks to the adapter itself.

## eBUS layer

- Separate from Homey (`lib/ebus/`, no `homey` imports), runnable and testable on its own.
- TCP client with reconnect and keepalive; enhanced-protocol decoder/encoder; framer on SYN with
  unescaping and CRC validation; master/slave request/response with arbitration (`START`),
  timeouts and retries. Own master address `0x31`; must not collide with the Renovent's `0x77`.
- Message definitions from https://github.com/dstrigl/ebusd-config-brink-renovent-excellent-300
  (`7c.renovent-excellent-400*.csv`).

## Homey device "Brink Renovent Excellent"

- Capabilities: actual supply and exhaust flow, fan mode, outside temperature, inside
  temperature, bypass status, filter notification.
- Flow actions: set fan mode (0/1/2/3), temporary boost.
- Flow triggers: fan mode changed, filter dirty, filter needs replacing within N days (estimated
  from the filter counters, 0.6.0).
- Settings: adapter IP and port.
- Dashboard widget: mode buttons, flows, temperatures, bypass and filter at a glance (0.7.0).

## Later

- Link Niko Zigbee 4-button wall switches through Homey flows.

## Decisions

- **The last change wins** (2026-12-27): wall switch or Homey, whichever changed last sets the mode,
  within seconds. The unit doesn't allow a mode below the wired switch (docs/ebus.md), so this holds
  fully only with the wired switch on 1.
- **Read-only first**: a listener CLI before anything writes; writing only once reading is stable.
- **Never** send installer-parameter writes (flows, bypass settings, addresses) without explicit
  approval from the maintainer.
- Unit tests for the decoder, framer and CRC, with real telegrams from the unit as fixtures.
- Functional style where it fits.
