# TODO

## eBUS layer
- [ ] Confirm the CRC over escaped symbols on a live telegram that contains A9/AA, and add it as a fixture.
- [ ] Fan mode write `40 A1` (needs explicit approval first).

## Homey app
- [ ] Flow actions: set mode 0–3, temporary boost (need the `40 A1` write).
- [ ] Driver images (`drivers/renovent-excellent/assets/images/`).
- [ ] App images (small/large/xlarge) for publishing.
- [ ] GitHub workflows (validate, version, publish) like the other apps.

## Later
- [ ] Niko Zigbee 4-button wall switches via Homey flows.
