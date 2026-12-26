'use strict';

const test = require('node:test');
const assert = require('node:assert');
const L = require('../src/renderer/layout.js');

test('float32 四种字节序往返一致', () => {
  for (const order of ['ABCD', 'CDAB', 'BADC', 'DCBA']) {
    const field = { type: 'float32', byteOrder: order, words: 2 };
    const words = L.encodeValue(field, 25.4);
    assert.strictEqual(words.length, 2);
    const back = L.decodeRaw(field, words);
    assert.ok(Math.abs(back - 25.4) < 0.001, `${order} 回读 ${back}`);
  }
});

test('CDAB 与 ABCD 的字节排列确实不同', () => {
  const be = L.encodeValue({ type: 'float32', byteOrder: 'ABCD' }, 25.4);
  const sw = L.encodeValue({ type: 'float32', byteOrder: 'CDAB' }, 25.4);
  assert.notDeepStrictEqual(be, sw);
  assert.strictEqual(be[0], sw[1]); // 交换字
});

test('int16 负值', () => {
  const f = { type: 'int16', words: 1 };
  const words = L.encodeValue(f, -250);
  assert.strictEqual(L.decodeRaw(f, words), -250);
  assert.strictEqual(L.formatValue(f, words), '-250');
});

test('ascii 解码跳过 0x00 补齐', () => {
  const f = { type: 'ascii', words: 3 };
  const words = L.encodeValue({ type: 'uint16' }, 0); // 只为了拿到 API
  assert.ok(Array.isArray(words));
  const w = [0x5448, 0x3230, 0x3000]; // "TH20" + "0\0"
  assert.strictEqual(L.formatValue(f, w), 'TH200');
});

test('地址输入支持十进制和 0x 两种写法', () => {
  assert.strictEqual(L.parseAddress('16'), 16);
  assert.strictEqual(L.parseAddress(' 16 '), 16);
  assert.strictEqual(L.parseAddress('0x10'), 16);
  assert.strictEqual(L.parseAddress('0X1F'), 31);
  assert.strictEqual(L.parseAddress('0'), 0);
  assert.strictEqual(L.parseAddress(''), 0);
  assert.strictEqual(L.parseAddress('abc'), 0);
  assert.strictEqual(L.parseAddress('40001'), 40001);
});

test('PLC 4xxxx 与协议地址互转', () => {
  assert.strictEqual(L.plcToProtocol(40001), 0);
  assert.strictEqual(L.plcToProtocol(40017), 16);
  assert.strictEqual(L.plcToProtocol(40513), 512);
  assert.strictEqual(L.plcToProtocol(16), 16); // 小于 40001 当协议地址
  assert.strictEqual(L.protocolToPlc(0), 40001);
  assert.strictEqual(L.protocolToPlc(16), 40017);
});

test('写值校验：无符号不能负、整数不能带小数、范围要够', () => {
  assert.strictEqual(L.checkValue('uint16', 0), null);
  assert.strictEqual(L.checkValue('uint16', 65535), null);
  assert.match(L.checkValue('uint16', -1), /超出/);
  assert.match(L.checkValue('uint16', 65536), /超出/);
  assert.match(L.checkValue('uint16', 1.5), /整数/);

  assert.strictEqual(L.checkValue('int16', -32768), null);
  assert.match(L.checkValue('int16', 32768), /超出/);

  assert.strictEqual(L.checkValue('uint32', 4294967295), null);
  assert.match(L.checkValue('int32', -2147483649), /超出/);

  assert.strictEqual(L.checkValue('float32', 1.5), null);
  assert.strictEqual(L.checkValue('float32', 25.4), null);
  assert.match(L.checkValue('float32', NaN), /不是有效数字/);
});

test('hex 是独立类型：编解码、显示、范围', () => {
  const h16 = { type: 'hex16', words: 1 };
  const h32 = { type: 'hex32', words: 2 };

  assert.strictEqual(L.formatValue(h16, L.encodeValue(h16, 0x12)), '0x0012');
  assert.strictEqual(L.formatValue(h32, L.encodeValue(h32, 0x1234abcd)), '0x1234ABCD');
  assert.strictEqual(L.decodeRaw(h16, L.encodeValue(h16, 0xffff)), 65535);
  assert.strictEqual(L.decodeRaw(h32, L.encodeValue(h32, 0xffffffff)), 4294967295);

  assert.strictEqual(L.checkValue('hex16', 0), null);
  assert.strictEqual(L.checkValue('hex16', 0xffff), null);
  assert.match(L.checkValue('hex16', -1), /超出/);
  assert.match(L.checkValue('hex16', 0x10000), /超出/);
  assert.match(L.checkValue('hex32', 0x100000000), /超出/);
});

test('浮点显示：按有效位、去尾零，NaN 原样', () => {
  const f32 = { type: 'float32', words: 2 };
  const f64 = { type: 'float64', words: 4 };
  assert.strictEqual(L.formatValue(f32, L.encodeValue(f32, 0)), '0');
  assert.strictEqual(L.formatValue(f32, L.encodeValue(f32, 2.5)), '2.5');
  assert.strictEqual(L.formatValue(f32, L.encodeValue(f32, 25.4)), '25.4');
  assert.strictEqual(L.formatValue(f32, L.encodeValue(f32, 0.1)), '0.1');
  assert.strictEqual(L.formatValue(f32, L.encodeValue(f32, 1234.5678)), '1234.568');
  assert.strictEqual(L.formatValue(f64, L.encodeValue(f64, 0.1)), '0.1');
  assert.strictEqual(L.formatValue(f32, [0x7fc0, 0x0000]), 'NaN');
});

test('64 位整数精确编解码，拒绝溢出和不安全的 Number', () => {
  for (const [type, min, max] of [['int64', -(1n << 63n), (1n << 63n) - 1n], ['uint64', 0n, (1n << 64n) - 1n]]) {
    for (const byteOrder of ['ABCD', 'CDAB', 'BADC', 'DCBA']) {
      const field = { type, byteOrder, words: 4 };
      for (const n of [min, max, 9007199254740993n]) {
        const words = L.encodeValue(field, n);
        assert.equal(L.decodeRaw(field, words), n);
        assert.equal(L.formatValue(field, words), n.toString());
      }
      assert.throws(() => L.encodeValue(field, max + 1n), /超出/);
      assert.throws(() => L.encodeValue(field, min - 1n), /超出/);
      assert.throws(() => L.encodeValue(field, 2 ** 53), /精确/);
    }
  }
});

test('条件色按原值判断，优先规则一，AND 仅适用 16 位整数', () => {
  const rule = { conditional1: 2, compare1: 10, conditional2: 5, compare2: 12 };
  assert.equal(L.colorRule(rule, { words: 4 }, 11n), 'Rule1');
  assert.equal(L.colorRule(rule, { words: 4 }, 9n), 'Rule2');
  assert.equal(L.colorRule(rule, { words: 2 }, NaN), '');
  const and = { conditional1: 6, compare1: 4 };
  assert.equal(L.colorRule(and, { words: 1 }, 12), 'Rule1');
  assert.equal(L.colorRule(and, { words: 2 }, 12), '');
});
