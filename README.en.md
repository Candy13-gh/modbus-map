# Modbus Map

[中文](README.md) · [User guide (Chinese)](docs/guide.md) · [GPL-3.0-only](LICENSE)

**A Modbus register grid for macOS that follows the layout of your device manual.** The interface is in Chinese.

Read a contiguous block once and display a hexadecimal device ID, an ASCII serial number, a floating-point temperature and a binary status word side by side. Each field has its own data type, byte order and unit. Multi-register values appear in the first cell, with the remaining addresses hatched so you can see which registers they occupy.

![Four columns of simulated registers and a paused TX/RX log](docs/monitor.png)

## Run from source

Use macOS with Node.js 22.12 or newer and npm. Tested on Apple silicon. The first run needs network access to fetch dependencies and the Electron runtime.

```sh
npm ci
npm start
```

## Try it without hardware

1. In a second terminal, run `npm run slave` from the project directory. The simulator listens on loopback only. Press Ctrl+C to stop it.
2. Drag [monitor.json](examples/monitor.json) into the window. It reads 40 holding registers starting at address 0 on unit 1.
3. In **连接设置** (connection settings), select TCP, set the host to `127.0.0.1` and the port to `15020`, confirm, then click **连接** (connect).
4. Look for `SLAVE-0001`, a changing temperature and 55 %RH. The two floats use different byte orders. Click **RX** to open the frame log. Scrolling up pauses the log while polling continues. Hover over a row to copy it or just its hex bytes.
5. With the simulator still selected, double-click the value for **屏幕亮度** (brightness), write `60` and watch the next poll. Restart the simulator to restore the defaults.

## What it supports

- Modbus TCP and serial RTU, FC01–04 reads, up to 125 cells per request. FC03 views support writes with FC06 and FC16 (0x10). Writes are never retried automatically.
- Adjustable columns, hexadecimal, decimal and PLC addressing, spreadsheet paste for labels, 16/32/64-bit integers, floats, doubles, binary, hex and ASCII.
- The last 500 log entries with millisecond timestamps, TX/RX bytes and errors.
- Native JSON documents. Import of single-window Modbus Poll files with markers 6200, 7000, 7201, 9300, 9800 and 10010, plus supported XML files. Export targets 7000 only. Compatibility is based on [sample analysis](docs/mbp-format.md).

Use [power.json](examples/power.json) to test MBP export with ⌘⇧E. The larger demo uses ASCII, which cannot be exported to MBP. An imported FC16 write definition is offline-only and exports as an FC03 read definition without write values. Keep a JSON copy for local settings.

Before connecting to real hardware, check the unit, addressing mode, function and write range. Loading a new document can restart polling on the current connection. Verify device state after a write timeout.

## Build and test

With the Xcode Command Line Tools installed, run `npm run build:mac` after `npm ci`. The result is a locally ad hoc signed `dist/Modbus Map.app` for the host architecture. The script does not install the app, create a ZIP or publish artifacts. This repository distributes source only.

Run `npm test` for protocol, format, example and simulator tests. Run `npm run test:ui` in a macOS desktop session for Electron integration tests. No physical device is required.

Please use synthetic data in issues and pull requests. JSON documents imported from MBP can embed the entire original file in `mbpTemplate`, including historical values and local paths. Renaming visible labels does not remove this data.

## License

[GNU GPL v3.0 only](LICENSE). Third-party components retain their own licenses.
