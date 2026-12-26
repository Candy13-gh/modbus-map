'use strict';

const test = require('node:test');
const assert = require('node:assert');
const RtuTransport = require('../src/main/transports/rtu');

test('串口写入失败时带 errno 和可操作的提示', async () => {
  const t = new RtuTransport({});
  t.fd = 999999; // 无效描述符
  await assert.rejects(
    t.request(Buffer.from([0x01, 0x03, 0x00, 0x00, 0x00, 0x01, 0x84, 0x0a]), 7, 300),
    (e) => {
      assert.match(e.message, /串口写入失败：EBADF/);
      assert.match(e.message, /串口已关闭/);
      return true;
    }
  );
});

test('串口未打开时直接拒绝', async () => {
  const t = new RtuTransport({});
  await assert.rejects(t.request(Buffer.alloc(8), 7, 100), /串口未打开/);
});

test('EAGAIN 有针对性提示，未知 errno 不加噪音', () => {
  assert.match(RtuTransport.writeHint('EAGAIN'), /不可写/);
  assert.match(RtuTransport.writeHint('EIO'), /拔出|占用/);
  assert.strictEqual(RtuTransport.writeHint('ENOTSOCK'), '');
});
