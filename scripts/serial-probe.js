#!/usr/bin/env node
'use strict';

/**
 * 串口自检：不经过 Electron，直接开串口、发一帧 03 读、打印收发原始字节。
 * 用法：node scripts/serial-probe.js /dev/cu.usbserial-0001 [波特率] [从站] [起始] [数量]
 */

const RtuTransport = require('../src/main/transports/rtu');
const {
  buildReadPdu,
  buildRtu,
  parseRtu,
  parseReadPdu,
  expectedResponseLength,
} = require('../src/main/protocol');

const [, , port, baudArg, unitArg, startArg, countArg] = process.argv;

if (!port) {
  console.log('用法: node scripts/serial-probe.js /dev/cu.usbserial-0001 [9600] [1] [0] [10]');
  process.exit(1);
}

const baud = Number(baudArg || 9600);
const unit = Number(unitArg || 1);
const start = Number(startArg || 0);
const count = Number(countArg || 10);

const cfg = { path: port, baud, dataBits: 8, parity: 'none', stopBits: 1, flow: 'none' };
const t = new RtuTransport(cfg);

function hex(buf) {
  return buf.toString('hex').toUpperCase().replace(/(..)/g, '$1 ').trim();
}

(async () => {
  console.log(`端口 ${port}  ${baud} 8N1  从站 ${unit}`);

  try {
    t.open();
    console.log('配置 + 打开: OK');
  } catch (e) {
    console.log('配置/打开失败: ' + e.message);
    process.exit(2);
  }

  const pdu = buildReadPdu(3, start, count);
  const frame = buildRtu(unit, pdu);
  console.log('TX  ' + hex(frame));

  try {
    const res = await t.request(frame, expectedResponseLength(3, count), 1000);
    console.log('RX  ' + hex(res));
    const values = parseReadPdu(3, parseRtu(res, unit), count);
    console.log('值  ' + values.map((v) => v.toString().padStart(5)).join(' '));
  } catch (e) {
    console.log('失败: ' + e.message);
    process.exitCode = 3;
  } finally {
    t.close();
  }
})();
