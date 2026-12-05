# TODO

## eBUS layer
- [ ] Confirm the CRC over escaped symbols on a live telegram that contains A9/AA, and add it as a fixture.
- [ ] Active reading: master/slave request with arbitration (`START 0x31`, wait for `STARTED`/`FAILED`), `SEND` symbol by symbol with echo check, wait for slave ACK + response, ACK it, SYN. Timeouts and retries. First target: `31 → 7C 40 22 <id>` (read-only).
- [ ] Polling scheduler for 40 22 (temperatures, flows, bypass, filter, fan mode).
- [ ] Fan mode write `40 A1` (needs explicit approval first).

## Homey app
- [ ] Device capabilities from active reading: fan mode, outside/inside temperature, bypass, filter alarm.
- [ ] Driver images (`drivers/renovent-excellent/assets/images/`).
- [ ] Flow actions: set mode 0–3, temporary boost. Triggers: mode changed, filter dirty.
- [ ] App images (small/large/xlarge) for publishing.
- [ ] GitHub workflows (validate, version, publish) like the other apps, and `.homeychangelog.json`.

## Later
- [ ] Niko Zigbee 4-button wall switches via Homey flows.
