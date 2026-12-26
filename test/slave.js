'use strict';

/**
 * 开发用最小 Modbus TCP 从站：支持 FC03/04。
 * 用法：node test/slave.js [port]
 * 也可被测试引用：createSlave() → 未 listen 的 net.Server
 */

const net = require('node:net');
const { parseTcp, buildTcp } = require('../src/main/protocol');
const Layout = require('../src/renderer/layout.js');

const UNIT = 1;
const SIZE = 64;
const regs = new Array(SIZE).fill(0);

const FIELDS = [
  { id: 'deviceId', offset: 0, words: 1, type: 'uint16' },
  { id: 'fwVer', offset: 1, words: 1, type: 'uint16' },
  { id: 'temp', offset: 8, words: 2, type: 'float32', byteOrder: 'CDAB' },
  { id: 'hum', offset: 10, words: 2, type: 'float32', byteOrder: 'ABCD' },
  { id: 'setpoint', offset: 12, words: 1, type: 'int16', scale: 0.1 },
  { id: 'status', offset: 13, words: 1, type: 'uint16' },
  { id: 'alarm', offset: 14, words: 1, type: 'uint16' },
  { id: 'runtime', offset: 15, words: 1, type: 'uint16' },
  { id: 'energy', offset: 16, words: 2, type: 'uint32', scale: 0.01 },
  { id: 'power', offset: 18, words: 2, type: 'float32', byteOrder: 'DCBA' },
  { id: 'coef', offset: 26, words: 1, type: 'int16', scale: 0.001 },
  { id: 'targetHum', offset: 31, words: 2, type: 'float32', byteOrder: 'CDAB' },
];

function set(id, value) {
  const f = FIELDS.find((x) => x.id === id);
  if (!f) return;
  const raw = f.scale ? Math.round(value / f.scale) : value;
  const words = Layout.encodeValue(f, raw);
  words.forEach((w, k) => {
    regs[f.offset + k] = w & 0xffff;
  });
}

function setAscii(text, offset, wc) {
  const p = String(text).padEnd(wc * 2, '\0');
  for (let i = 0; i < wc; i++) {
    const hi = p.charCodeAt(i * 2) & 0xff;
    const lo = p.charCodeAt(i * 2 + 1) & 0xff;
    regs[offset + i] = ((hi << 8) | lo) & 0xffff;
  }
}

function seed() {
  regs.fill(0);
  set('deviceId', 0x00aa);
  set('fwVer', 0x0203);
  setAscii('SLAVE-0001', 2, 6);
  set('temp', 12.5);
  set('hum', 55.0);
  set('setpoint', 15.0);
  set('status', 0b0101);
  set('alarm', 2);
  set('runtime', 999);
  set('energy', 50.0);
  set('power', 0.75);
  set('coef', 0.123);
  set('targetHum', 33.3);
  // 补齐演示点表的环境读数和可写阈值，模拟从站不访问任何设备。
  regs.splice(20, 6, 612, 8, 14, 360, 1013, 7);
  regs.splice(27, 4, 1280, 45, 39, 2);
  regs.splice(33, 7, 35, 5, 80, 20, 1200, 30, 75);
}

seed();

// 调试用：SLAVE_MUTE=1 时先正常应答 3 秒，然后停止应答（连接不断开），用来观察超时计数
let muted = false;
if (process.env.SLAVE_MUTE) setTimeout(() => { muted = true; }, 3000);

function exception(tid, unit, fc, code) {
  return buildTcp(tid, unit, Buffer.from([fc | 0x80, code]));
}

function handle(sock, frame) {
  if (muted) return;
  const { tid, unit, pdu } = parseTcp(frame);
  if (unit !== UNIT && unit !== 0xff) return;

  const fc = pdu[0];

  // 写单寄存器 / 写多寄存器
  if (fc === 6) {
    const addr = pdu.readUInt16BE(1);
    if (addr >= SIZE) return sock.write(exception(tid, unit, fc, 2));
    regs[addr] = pdu.readUInt16BE(3);
    return sock.write(buildTcp(tid, unit, pdu)); // 06 原样回显
  }
  if (fc === 16) {
    const addr = pdu.readUInt16BE(1);
    const count = pdu.readUInt16BE(3);
    if (addr + count > SIZE) return sock.write(exception(tid, unit, fc, 2));
    for (let i = 0; i < count; i++) regs[addr + i] = pdu.readUInt16BE(6 + i * 2);
    const resp = Buffer.alloc(5);
    resp[0] = 16;
    resp.writeUInt16BE(addr, 1);
    resp.writeUInt16BE(count, 3);
    return sock.write(buildTcp(tid, unit, resp));
  }

  if (fc !== 3 && fc !== 4) {
    sock.write(exception(tid, unit, fc, 1));
    return;
  }
  const start = pdu.readUInt16BE(1);
  const count = pdu.readUInt16BE(3);
  if (count < 1 || count > 125) {
    sock.write(exception(tid, unit, fc, 3));
    return;
  }
  if (start + count > SIZE) {
    sock.write(exception(tid, unit, fc, 2));
    return;
  }

  const body = Buffer.alloc(2 + count * 2);
  body[0] = fc;
  body[1] = count * 2;
  for (let i = 0; i < count; i++) body.writeUInt16BE(regs[start + i], 2 + i * 2);
  sock.write(buildTcp(tid, unit, body));
  if (process.env.SLAVE_LOG) console.log(`[slave] fc${fc} start=${start} count=${count} ok`);
}

function createSlave() {
  return net.createServer((sock) => {
    let acc = Buffer.alloc(0);
    sock.on('data', (chunk) => {
      acc = Buffer.concat([acc, chunk]);
      while (acc.length >= 7) {
        const len = acc.readUInt16BE(4);
        const total = 6 + len;
        if (acc.length < total) break;
        const frame = acc.subarray(0, total);
        acc = acc.subarray(total);
        try {
          handle(sock, frame);
        } catch (e) {
          console.error('[slave] 处理失败', e.message);
        }
      }
    });
    sock.on('error', () => {});
  });
}

if (require.main === module) {
  const port = Number(process.argv[2] || 15020);
  const server = createSlave();
  server.listen(port, '127.0.0.1', () => {
    console.log(`[slave] listening 127.0.0.1:${port} unit=${UNIT} size=${SIZE}`);
  });
  const t0 = Date.now();
  const timer = setInterval(() => {
    const t = (Date.now() - t0) / 1000; // 运行秒数，别用纪元秒
    set('temp', 12.5 + Math.sin(t / 3) * 2);
    set('power', 0.75 + Math.sin(t / 2) * 0.2);
    set('energy', 50 + t / 100);
  }, 2000);
  timer.unref();
}

module.exports = { createSlave, regs, set, seed, SIZE, UNIT };
