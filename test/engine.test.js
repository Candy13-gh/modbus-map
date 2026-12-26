'use strict';

const test = require('node:test');
const assert = require('node:assert');
const net = require('node:net');
const Engine = require('../src/main/engine');
const { createSlave, regs } = require('./slave');

function startSlave() {
  const server = createSlave();
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

function cfg(port, over) {
  return {
    connection: { type: 'tcp', tcp: { host: '127.0.0.1', port } },
    modbus: Object.assign(
      { unit: 1, fc: 3, start: 0, count: 48, scanMs: 100, timeoutMs: 1000, retries: 1 },
      over
    ),
  };
}

test('TCP 端到端：读出 48 个寄存器', async () => {
  const { server, port } = await startSlave();
  const data = [];
  const engine = new Engine((type, payload) => {
    if (type === 'data') data.push(payload);
  });

  const r = await engine.start(cfg(port));
  assert.ok(r.ok, r.error);

  await new Promise((res) => setTimeout(res, 500));
  await engine.stop(true);
  server.close();

  assert.ok(data.length >= 1, '没有收到数据');
  assert.strictEqual(data[0].start, 0);
  assert.strictEqual(data[0].values.length, 48);
  assert.strictEqual(data[0].values[0], 0x00aa);
  assert.strictEqual(data[0].values[1], 0x0203);
});

test('TCP 从站一次读取 60 格', async () => {
  const { server, port } = await startSlave();
  const data = [];
  const engine = new Engine((type, payload) => {
    if (type === 'data') data.push(payload);
  });

  // 从站有 64 个寄存器，读 60 格应当一帧完成
  const r = await engine.start(cfg(port, { count: 60 }));
  assert.ok(r.ok, r.error);
  await new Promise((res) => setTimeout(res, 400));
  await engine.stop(true);
  server.close();

  assert.ok(data.length >= 1);
  assert.strictEqual(data[0].values.length, 60);
});

test('超过 125 格直接报错，不拆帧', async () => {
  const { server, port } = await startSlave();
  const errors = [];
  const engine = new Engine((type, payload) => {
    if (type === 'status' && payload.state === 'error') errors.push(payload.message);
  });

  await engine.start(cfg(port, { count: 200 }));
  await new Promise((res) => setTimeout(res, 300));
  await engine.stop(true);
  server.close();

  assert.ok(errors.some((m) => /125/.test(m)), errors.join(' | '));
});

test('从站异常码会带着中文原因上报', async () => {
  const { server, port } = await startSlave();
  const statuses = [];
  const engine = new Engine((type, payload) => {
    if (type === 'status' && payload.state === 'error') statuses.push(payload);
  });

  // 起始地址 60 + 48 格超出从站 64 个寄存器的范围 → 异常码 02
  await engine.start(cfg(port, { start: 60, count: 48 }));
  await new Promise((res) => setTimeout(res, 600));
  await engine.stop(true);
  server.close();

  assert.ok(statuses.length >= 1, '没有收到错误状态');
  assert.match(statuses[0].message, /非法数据地址/);
});

test('连不上时 start 返回失败而不是抛异常', async () => {
  const engine = new Engine(() => {});
  const r = await engine.start(cfg(1)); // 1 端口基本不会有人监听
  assert.strictEqual(r.ok, false);
  assert.ok(r.error);
  await engine.stop(true);
});

test('主动断开时不会把在途请求报成通讯错误', async () => {
  // 一个从不回包的从站，制造"请求还在路上"的状态
  const server = net.createServer((sock) => {
    sock.on('data', () => {});
    sock.on('error', () => {});
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  const statuses = [];
  const engine = new Engine((type, payload) => {
    if (type === 'status') statuses.push(payload.state);
  });

  await engine.start(cfg(port, { timeoutMs: 5000, scanMs: 100 }));
  await new Promise((r) => setTimeout(r, 150)); // 让请求发出去
  await engine.stop();
  await new Promise((r) => setTimeout(r, 120));
  server.close();

  assert.strictEqual(
    statuses.filter((s) => s === 'error').length,
    0,
    `不应出现 error 状态，实际: ${statuses.join(',')}`
  );
  assert.strictEqual(statuses[statuses.length - 1], 'idle');
  assert.strictEqual(engine.stats.fail, 0, '主动断开不应计入异常统计');
});

test('统计：正常回复按"每次回复"计一次，不重复计数', async () => {
  const { server, port } = await startSlave();
  let dataEvents = 0;
  const engine = new Engine((type) => {
    if (type === 'data') dataEvents++;
  });
  await engine.start(cfg(port, { scanMs: 80, retries: 0 }));
  await new Promise((r) => setTimeout(r, 400));
  await engine.stop(true);
  server.close();

  assert.ok(dataEvents >= 2, `至少应有 2 轮扫描，实际 ${dataEvents}`);
  assert.strictEqual(engine.stats.ok, dataEvents, '正常数应等于回复数，不能一轮算两次');
  assert.strictEqual(engine.stats.fail, 0);
});

test('统计：从机异常算异常，不算帧错误', async () => {
  const { server, port } = await startSlave();
  const engine = new Engine(() => {});
  // 起始 60 + 48 格超出从站 64 个寄存器 → 异常码 02
  await engine.start(cfg(port, { start: 60, count: 48, scanMs: 80, retries: 0 }));
  await new Promise((r) => setTimeout(r, 400));
  await engine.stop(true);
  server.close();
  assert.ok(engine.stats.exceptions >= 1);
  assert.strictEqual(engine.stats.timeouts, 0);
  assert.strictEqual(engine.stats.frameErrors, 0);
  assert.strictEqual(engine.stats.fail, engine.stats.exceptions);
});

test('统计：超时归类到超时', async () => {
  const net2 = require('node:net');
  const silent = net2.createServer((sock) => {
    sock.on('data', () => {});
    sock.on('error', () => {});
  });
  await new Promise((r) => silent.listen(0, '127.0.0.1', r));
  const port = silent.address().port;

  const engine = new Engine(() => {});
  await engine.start(cfg(port, { scanMs: 100, timeoutMs: 150, retries: 0 }));
  await new Promise((r) => setTimeout(r, 500));
  await engine.stop(true);
  silent.close();

  assert.ok(engine.stats.timeouts >= 1);
  assert.strictEqual(engine.stats.exceptions, 0);
  assert.strictEqual(engine.stats.frameErrors, 0);
});

test('写入单个寄存器（FC06）', async () => {
  const { server, port } = await startSlave();
  const engine = new Engine(() => {});
  await engine.start(cfg(port, { count: 48, scanMs: 1000 }));
  const r = await engine.write(12, [250]);
  await engine.stop(true);
  server.close();

  assert.ok(r.ok, r.error);
  assert.strictEqual(regs[12], 250);
});

test('写入多个寄存器（FC10）', async () => {
  const { server, port } = await startSlave();
  const engine = new Engine(() => {});
  await engine.start(cfg(port, { count: 48, scanMs: 1000 }));
  const r = await engine.write(20, [0x1234, 0x5678]);
  await engine.stop(true);
  server.close();

  assert.ok(r.ok, r.error);
  assert.strictEqual(regs[20], 0x1234);
  assert.strictEqual(regs[21], 0x5678);
});

test('未连接时写入直接报错', async () => {
  const engine = new Engine(() => {});
  const r = await engine.write(0, [1]);
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /未连接/);
});

test('错误分类：超时 / 异常码 / 帧错误 / 打开失败', () => {
  const { classify } = require('../src/main/engine');
  const { ModbusError, ModbusException } = require('../src/main/protocol');

  assert.deepStrictEqual(classify(new ModbusException(2)), { kind: 'exception', code: 2 });
  assert.strictEqual(classify(new ModbusError('响应超时（800ms）')).kind, 'timeout');
  assert.strictEqual(classify(new ModbusError('CRC 校验失败')).kind, 'frame');
  assert.strictEqual(classify(new ModbusError('打开串口失败（/dev/cu.x）：EPERM')).kind, 'open');
  assert.strictEqual(classify(new ModbusError('别的问题')).kind, 'io');
});
