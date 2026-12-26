'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const S = require('../src/main/settings');
const Engine = require('../src/main/engine');

test('配置文件能存能读', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mbx-'));
  const file = path.join(dir, 'settings.json');

  const cfg = {
    connection: { type: 'tcp', tcp: { host: '192.0.2.5', port: 1502 } },
    modbus: { unit: 7, fc: 4, start: 16, scanMs: 250 },
  };
  S.save(file, cfg);
  const back = S.load(file);

  assert.strictEqual(back.connection.type, 'tcp');
  assert.strictEqual(back.connection.tcp.host, '192.0.2.5');
  assert.strictEqual(back.connection.tcp.port, 1502);
  assert.strictEqual(back.modbus.unit, 7);
  assert.strictEqual(back.modbus.fc, 4);
  assert.strictEqual(back.modbus.start, 16);
  // 没写的字段要落回默认值
  assert.strictEqual(back.modbus.timeoutMs, S.DEFAULTS.modbus.timeoutMs);
  assert.strictEqual(back.connection.rtu.baud, 9600);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('配置文件损坏时回落到默认值', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mbx-'));
  const file = path.join(dir, 'settings.json');
  fs.writeFileSync(file, '{ this is not json');
  assert.deepStrictEqual(S.load(file), S.DEFAULTS);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('串口没选设备时给出明确错误', async () => {
  const engine = new Engine(() => {});
  const r = await engine.start({
    connection: { type: 'rtu', rtu: { path: '', baud: 9600, dataBits: 8, parity: 'none', stopBits: 1 } },
    modbus: { unit: 1, fc: 3, start: 0, count: 8, scanMs: 100, timeoutMs: 500, retries: 0 },
  });
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /串口/);
  await engine.stop(true);
});

test('串口设备不存在时不会崩', async () => {
  const engine = new Engine(() => {});
  const r = await engine.start({
    connection: {
      type: 'rtu',
      rtu: { path: '/dev/tty.not-exist-9999', baud: 9600, dataBits: 8, parity: 'none', stopBits: 1 },
    },
    modbus: { unit: 1, fc: 3, start: 0, count: 8, scanMs: 100, timeoutMs: 500, retries: 0 },
  });
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /串口/);
  await engine.stop(true);
});
