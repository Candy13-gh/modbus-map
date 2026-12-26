'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const P = require('../src/main/protocol');
const Engine = require('../src/main/engine');
const Tcp = require('../src/main/transports/tcp');
const Rtu = require('../src/main/transports/rtu');
const { checkModbus, checkWrite } = require('../src/validation');
const { DEFAULTS, writeJson } = require('../src/main/settings');
const L = require('../src/renderer/layout');

const cfg = {
  session: 1,
  connection: { type: 'tcp', tcp: DEFAULTS.connection.tcp },
  modbus: { ...DEFAULTS.modbus, count: 1, retries: 3, scanMs: 60000 },
};

// 用可控的传输层替身复现迟到回包、旧会话未完成操作和设备异常。
async function setup(t, onWrite, config = cfg) {
  const writes = [];
  const events = [];
  const engine = new Engine((type, payload) => events.push({ type, ...payload }));
  t.after(() => engine.stop(true));
  t.mock.method(Tcp.prototype, 'open', async () => {});
  t.mock.method(Tcp.prototype, 'request', async req => {
    const { tid, unit, pdu } = P.parseTcp(req);
    if (pdu[0] <= 4) return P.buildTcp(tid, unit, Buffer.from([pdu[0], 2, 0, 1]));
    writes.push(req);
    return onWrite({ tid, unit, pdu });
  });
  assert.ok((await engine.start(config)).ok);
  await engine.queue;
  return { engine, writes, events };
}

test('FC06/FC10 拒绝截断、多余字节、错误回显和异常码', () => {
  for (const frame of ['060007', '06000700', '060007002a00', '0600070000', '060008002a', '1000070001', '860200']) {
    assert.throws(() => P.parseWriteResponse(6, Buffer.from(frame, 'hex'), 7, [42]));
  }
  assert.throws(() => P.parseWriteResponse(16, Buffer.from('1000070001', 'hex'), 7, [1, 2]), /数量/);
  assert.throws(() => P.parseWriteResponse(6, Buffer.from('8602', 'hex'), 7, [42]), P.ModbusException);
});

test('TCP 错误从站不能确认写入，失败只计一次', async t => {
  const { engine, writes } = await setup(t, ({ tid, pdu }) => P.buildTcp(tid, 2, pdu));
  assert.match((await engine.write(0, [42])).error, /从站地址/);
  assert.equal(writes.length, 1);
  assert.equal(engine.stats.fail, 1);
  assert.equal(engine.stats.frameErrors, 1);
});

test('RTU 正确 CRC 也必须校验回显值，写入成功和失败各计一次', async t => {
  const engine = new Engine(() => {});
  t.after(() => engine.stop(true));
  t.mock.method(Rtu.prototype, 'open', () => {});
  t.mock.method(Rtu.prototype, 'request', async req => {
    if (req[1] === 3) return P.buildRtu(1, Buffer.from([3, 2, 0, 0]));
    return P.buildRtu(1, P.buildWriteSinglePdu(6, 0, 42));
  });
  await engine.start({ ...DEFAULTS, modbus: cfg.modbus });
  assert.ok((await engine.write(0, [42])).ok);
  assert.match((await engine.write(0, [43])).error, /回显写入值/);
  assert.equal(engine.stats.ok, 2);
  assert.equal(engine.stats.fail, 1);
});

test('RTU 收发日志保留超时、重试、完整 CRC 和毫秒时间，统计按最终结果计', async t => {
  const frames = [];
  const engine = new Engine((type, payload) => { if (type === 'frame') frames.push(payload); });
  t.after(() => engine.stop(true));
  t.mock.method(Rtu.prototype, 'open', () => {});
  const response = P.buildRtu(1, Buffer.from([3, 2, 0, 42]));
  let requests = 0;
  t.mock.method(Rtu.prototype, 'request', async () => {
    if (++requests === 1) throw new P.ModbusError('响应超时');
    return response;
  });
  await engine.start({ ...DEFAULTS, session: 8, modbus: cfg.modbus });
  await engine.queue;
  assert.deepEqual(frames.map(f => f.dir), ['tx', 'err', 'tx', 'rx']);
  assert.ok(frames.every(f => Number.isInteger(f.at) && f.session === 8));
  assert.equal(frames[0].hex, frames[2].hex);
  assert.equal(frames[1].retry, true);
  assert.equal(frames[3].hex, response.toString('hex').toUpperCase());
  assert.equal(engine.stats.ok, 1);
  assert.equal(engine.stats.fail, 0);
});

test('写入超时不重发，即使读取设置重试三次', async t => {
  const { engine, writes } = await setup(t, () => { throw new P.ModbusError('响应超时'); });
  assert.match((await engine.write(0, [42])).error, /未确认/);
  assert.equal(writes.length, 1);
  assert.equal(engine.stats.timeouts, 1);
});

test('写入在途时拒绝第二次提交，成功读写均计入统计', async t => {
  const { engine, writes } = await setup(t, ({ tid, unit, pdu }) => P.buildTcp(tid, unit, pdu));
  const first = engine.write(0, [42]);
  assert.match((await engine.write(0, [43])).error, /尚未完成/);
  assert.ok((await first).ok);
  assert.equal(writes.length, 1);
  assert.equal(engine.stats.ok, 2);
});

test('会话、写入范围、寄存器值错误均不发帧', async t => {
  const { engine, writes } = await setup(t);
  for (const args of [[0, [1], 2], [-1, [1]], [0, [1, 2]], [0, []], [0, [65536]], [0, [-1]], [0, [1.5]], [0, ['5']]]) {
    assert.equal((await engine.write(...args)).ok, false);
  }
  assert.equal(writes.length, 0);
});

test('FC01、02、04 不允许写入保持寄存器，跨只读字段也拒绝', async t => {
  const { engine, writes } = await setup(t, null, { ...cfg, modbus: { ...cfg.modbus, fc: 4 } });
  assert.match((await engine.write(0, [1])).error, /保持寄存器/);
  assert.equal(writes.length, 0);
  for (const fc of [1, 2, 4]) assert.throws(() => checkWrite({ ...cfg.modbus, fc }, 0, 1));
  assert.throws(() => checkWrite(DEFAULTS.modbus, 2, 4, [{ access: 'r', offset: 5, words: 2 }]), /只读/);
});

test('快速重连取消旧队列，旧响应不会更新新连接', async t => {
  const { engine, writes, events } = await setup(t);
  let unblock;
  engine.transport.request = req => new Promise(resolve => {
    unblock = () => resolve(P.buildTcp(P.parseTcp(req).tid, 1, Buffer.from([3, 2, 0, 99])));
  });
  clearTimeout(engine.timer);
  const poll = engine._tick(engine.transport);
  await Promise.resolve();
  const queued = engine.write(0, [1]);
  await engine.start({ ...cfg, session: 2 });
  await engine.queue;
  unblock();
  await poll;
  assert.equal((await queued).ok, false);
  assert.equal(writes.length, 0);
  assert.equal(engine.stats.ok, 1);
  assert.equal(engine.stats.fail, 0);
  assert.ok(engine.running);
  assert.deepEqual(events.filter(e => e.type === 'data').map(e => e.values), [[1], [1]]);
});

test('打开连接期间主动停止，迟到的连接结果不得重启轮询', async t => {
  const events = [];
  const engine = new Engine(type => events.push(type));
  let finish;
  t.mock.method(Tcp.prototype, 'open', () => new Promise(resolve => { finish = resolve; }));
  const start = engine.start(cfg);
  engine.stop(true);
  finish();
  assert.equal((await start).ok, false);
  assert.equal(engine.running, false);
  assert.deepEqual(events, []);
});

test('TCP 半帧、粘包和超时后迟到的响应按事务号拆分', async () => {
  const tcp = new Tcp({});
  tcp.sock = { write() {} };
  const old = P.buildTcp(1, 1, Buffer.from([3, 2, 0, 1]));
  const next = P.buildTcp(2, 1, Buffer.from([3, 2, 0, 2]));
  const reply = tcp.request(next, null, 100);
  tcp._onData(old.subarray(0, 4));
  tcp._onData(Buffer.concat([old.subarray(4), next]));
  assert.deepEqual(await reply, next);
});

test('配置非法时拒绝启动，公开示例的读取范围都合法', () => {
  for (const patch of [{ unit: 0 }, { fc: 6 }, { start: 65535, count: 2 }, { count: 1.1 }, { retries: -1 }, { timeoutMs: null }]) {
    assert.throws(() => checkModbus({ ...cfg.modbus, ...patch }));
  }
  const dir = path.join(__dirname, '../examples');
  for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.json'))) {
    checkModbus(JSON.parse(fs.readFileSync(path.join(dir, file))).modbus);
  }
});

test('临时文件写入失败时保留原配置并清理临时文件', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-atomic-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'old.json');
  writeJson(file, { version: 3 });
  t.mock.method(fs, 'fsyncSync', () => { throw new Error('磁盘错误'); });
  assert.throws(() => writeJson(file, { version: 4 }), /磁盘错误/);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), { version: 3 });
  assert.deepEqual(fs.readdirSync(dir), ['old.json']);
});

test('float32 溢出被拦截，float64 按界面选择的字节序写入并还原', () => {
  assert.match(L.checkValue('float32', 1e39), /范围/);
  for (const [byteOrder, index, word] of [['ABCD', 0, 0x3ff0], ['CDAB', 3, 0x3ff0], ['BADC', 0, 0xf03f], ['DCBA', 3, 0xf03f]]) {
    const field = { type: 'float64', byteOrder };
    const values = L.encodeValue(field, 1);
    assert.equal(values[index], word);
    assert.equal(L.decodeRaw(field, values), 1);
  }
});

test('125 格读取到地址 65535，整帧解析成功', () => {
  const m = { ...cfg.modbus, start: 65411, count: 125 };
  checkModbus(m);
  const pdu = Buffer.alloc(252);
  pdu[0] = 3;
  pdu[1] = 250;
  pdu.writeUInt16BE(42, 250);
  const rtu = P.buildRtu(1, pdu);
  assert.equal(rtu.length, P.expectedResponseLength(3, 125));
  const values = P.parseReadPdu(3, P.parseRtu(rtu, 1), 125);
  assert.equal(values.length, 125);
  assert.equal(values[124], 42);
  checkWrite(m, m.start + 2, 123);
  assert.throws(() => checkWrite(m, m.start, 124), /123/);
});
