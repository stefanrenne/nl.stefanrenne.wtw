# Brink Renovent eBUS for Homey

Homey Pro app that reads and controls a Brink Renovent Excellent 400 (= Wolf CWL Excellent 400) heat-recovery ventilation unit directly over eBUS, through an eBUS adapter that speaks the ebusd enhanced protocol over TCP (tested with the eBUS Adapter Shield C6). No ebusd, MQTT or Docker needed.

Status: early development. The eBUS layer can listen and decode; the Homey device comes next.

## Hardware

- eBUS on connector X1 behind the display cover (2-pin, polarity-sensitive). Menu step 8 = eBUS, step 9 = 0 (master).
- Adapter on the LAN, enhanced protocol on TCP port 9999. It accepts one client at a time.

## Listening to the bus

```bash
npm ci
npm run listen -- --host 192.168.40.248 --changes
```

See [docs/ebus.md](docs/ebus.md) for the protocol details and the message table.

## Disclaimer

This app is not made by, affiliated with or endorsed by Brink Climate Systems or Wolf. Use it at
your own risk. The app never changes the installer settings of the unit.

## Credits

- [ebusd](https://github.com/john30/ebusd) by john30, for the enhanced adapter protocol.
- [ebusd-config-brink-renovent-excellent-300](https://github.com/dstrigl/ebusd-config-brink-renovent-excellent-300)
  by dstrigl, for the Renovent message definitions.
