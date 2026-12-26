'use strict';

const test = require('node:test');
const assert = require('node:assert');
const P = require('../src/main/protocol');

test('CRC16 对标准请求帧的结果', () => {
  // 01 03 00 00 00 0A → CRC = C5 CD
  const buf = Buffer.from([0x01, 0x03, 0x00, 0x00, 0x00, 0x0a]);
  assert.strictEqual(P.crc16(buf), 0xcdc5);
});

test('RTU 组帧后能原样解回来', () => {
  const pdu = P.buildReadPdu(3, 0x0010, 10);
  const adu = P.buildRtu(1, pdu);
  assert.strictEqual(adu.length, 8);
  assert.strictEqual(adu[0], 1);
  const back = P.parseRtu(adu, 1);
  assert.deepStrictEqual(back, pdu);
});

test('RTU CRC 错误会被拒绝', () => {
  const adu = P.buildRtu(1, P.buildReadPdu(3, 0, 1));
  adu[3] ^= 0xff;
  assert.throws(() => P.parseRtu(adu, 1), /CRC/);
});

test('RTU 从站地址不符会被拒绝', () => {
  const adu = P.buildRtu(7, P.buildReadPdu(3, 0, 1));
  assert.throws(() => P.parseRtu(adu, 1), /从站地址不符/);
});

test('读响应解析出寄存器值', () => {
  const pdu = Buffer.from([0x03, 0x04, 0x12, 0x34, 0xab, 0xcd]);
  assert.deepStrictEqual(P.parseReadPdu(3, pdu, 2), [0x1234, 0xabcd]);
});

test('异常响应解析成 ModbusException', () => {
  const pdu = Buffer.from([0x83, 0x02]);
  assert.throws(
    () => P.parseReadPdu(3, pdu, 1),
    (e) => e.name === 'ModbusException' && e.code === 2
  );
});

test('字节数不符会被拒绝', () => {
  const pdu = Buffer.from([0x03, 0x02, 0x12, 0x34]);
  assert.throws(() => P.parseReadPdu(3, pdu, 2), /字节数不符/);
});

test('TCP 组帧/解帧往返', () => {
  const pdu = P.buildReadPdu(3, 0x0020, 4);
  const frame = P.buildTcp(0x1234, 5, pdu);
  const r = P.parseTcp(frame);
  assert.strictEqual(r.tid, 0x1234);
  assert.strictEqual(r.unit, 5);
  assert.deepStrictEqual(r.pdu, pdu);
});

test('响应长度足够判断 RTU 帧边界', () => {
  assert.strictEqual(P.expectedResponseLength(3, 10), 25); // 1+1+1+20+2
  assert.strictEqual(P.expectedResponseLength(1, 8), 6); // 1+1+1+1+2
});
