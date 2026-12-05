# Brink Renovent eBUS for Homey

Homey Pro app that reads and controls a Brink Renovent Excellent 400 (= Wolf CWL Excellent 400) heat-recovery ventilation unit directly over eBUS, through an eBUS adapter that speaks the ebusd enhanced protocol over TCP (tested with the eBUS Adapter Shield C6). No ebusd, MQTT or Docker needed.

Status: early development, read-only. The device shows the actual supply and exhaust air flow.
Fan mode, temperatures, bypass and filter status and the flow cards come next.

## Hardware

- eBUS on connector X1 behind the display cover (2-pin, polarity-sensitive). Menu step 8 = eBUS, step 9 = 0 (master).
- Adapter on the LAN, enhanced protocol on TCP port 9999. It accepts one client at a time.

## Adding the device

Add a device "Renovent Excellent" and enter the IP address and port (9999) of the eBUS adapter.
The app checks that the adapter answers before adding the device. You can change the address later
in the device settings.

| Value | Unit | Updated |
|---|---|---|
| Supply air flow | m³/h | when it changes (the unit sends it every ~5 s) |
| Exhaust air flow | m³/h | when it changes |

The adapter accepts one connection at a time. While the device exists, other programs (ebusd, the
listener below) cannot connect.

## Listening to the bus (development)

Disable the app first: the adapter accepts only one client.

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
