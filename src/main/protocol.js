'use strict';

/**
 * Modbus 协议层：纯函数，不碰 IO。
 * 支持读功能码 0x01/0x02/0x03/0x04。
 */

const EXCEPTION_TEXT = {
  1: '非法功能码',
  2: '非法数据地址',
  3: '非法数据值',
  4: '从站设备故障',
  5: '确认（处理中）',
  6: '从站设备忙',
  7: '否定确认',
  8: '存储奇偶校验错',
  10: '网关路径不可用',
  11: '网关目标设备无响应',
};

class ModbusError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ModbusError';
  }
}

class ModbusException extends ModbusError {
  constructor(code) {
    super(`从站异常 ${String(code).padStart(2, '0')}：${EXCEPTION_TEXT[code] || '未知异常'}`);
    this.name = 'ModbusException';
    this.code = code;
  }
}

// ---------- CRC16 (Modbus) ----------
const CRC_TABLE = (() => {
  const t = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xa001 ^ (c >>> 1) : c >>> 1;
    t[i] = c;
  }
  return t;
})();

function crc16(buf, start = 0, end = buf.length) {
  let crc = 0xffff;
  for (let i = start; i < end; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return crc & 0xffff;
}

// ---------- 写 PDU ----------
function buildWriteSinglePdu(fc, addr, value) {
  const pdu = Buffer.alloc(5);
  pdu[0] = fc;
  pdu.writeUInt16BE(addr, 1);
  pdu.writeUInt16BE(value & 0xffff, 3);
  return pdu;
}

function buildWriteMultiPdu(fc, addr, values) {
  const pdu = Buffer.alloc(6 + values.length * 2);
  pdu[0] = fc;
  pdu.writeUInt16BE(addr, 1);
  pdu.writeUInt16BE(values.length, 3);
  pdu[5] = values.length * 2;
  values.forEach((v, i) => pdu.writeUInt16BE(v & 0xffff, 6 + i * 2));
  return pdu;
}

/** FC06 回显写入的值，FC10 回显寄存器数量。 */
function parseWriteResponse(fc, pdu, addr, values) {
  if (!pdu || pdu.length < 2) throw new ModbusError('写响应过短');
  if (pdu[0] === (fc | 0x80) && pdu.length === 2) throw new ModbusException(pdu[1]);
  if (pdu.length !== 5) throw new ModbusError('写响应长度不符');
  if (pdu[0] !== fc) throw new ModbusError('写响应功能码不符');
  if (pdu.readUInt16BE(1) !== addr) throw new ModbusError('回显地址不符');
  const expected = fc === 6 ? values[0] : values.length;
  if (pdu.readUInt16BE(3) !== expected) {
    throw new ModbusError(fc === 6 ? '回显写入值不符' : '回显数量不符');
  }
  return true;
}

// ---------- PDU ----------
function buildReadPdu(fc, start, count) {
  const pdu = Buffer.alloc(5);
  pdu[0] = fc;
  pdu.writeUInt16BE(start, 1);
  pdu.writeUInt16BE(count, 3);
  return pdu;
}

/** 解析读响应 PDU，返回寄存器数组（或线圈 bool 数组）。 */
function parseReadPdu(fc, pdu, count) {
  if (!pdu || pdu.length < 2) throw new ModbusError('响应过短');
  if (pdu[0] === (fc | 0x80)) {
    if (pdu.length !== 2) throw new ModbusError('异常响应长度不符');
    throw new ModbusException(pdu[1]);
  }
  if (pdu[0] !== fc) throw new ModbusError(`功能码不符：期望 ${fc}，收到 ${pdu[0]}`);

  const byteCount = pdu[1];
  const isBit = fc === 1 || fc === 2;
  const expect = isBit ? Math.ceil(count / 8) : count * 2;
  if (byteCount !== expect) throw new ModbusError(`字节数不符：期望 ${expect}，收到 ${byteCount}`);
  if (pdu.length !== 2 + byteCount) throw new ModbusError('响应长度不符');

  const out = [];
  if (isBit) {
    for (let i = 0; i < count; i++) out.push(Boolean((pdu[2 + (i >> 3)] >> (i & 7)) & 1));
  } else {
    for (let i = 0; i < count; i++) out.push(pdu.readUInt16BE(2 + i * 2));
  }
  return out;
}

/** 期望的响应字节数（用于判断 RTU 帧何时收全）。 */
function expectedResponseLength(fc, count) {
  if (fc === 1 || fc === 2) return 5 + Math.ceil(count / 8); // unit + fc + bc + data + crc
  return 5 + count * 2;
}

// ---------- RTU ----------
function buildRtu(unit, pdu) {
  const adu = Buffer.alloc(1 + pdu.length + 2);
  adu[0] = unit;
  pdu.copy(adu, 1);
  const c = crc16(adu, 0, 1 + pdu.length);
  adu[1 + pdu.length] = c & 0xff;
  adu[2 + pdu.length] = (c >>> 8) & 0xff;
  return adu;
}

function parseRtu(buf, unit) {
  if (buf.length < 5) throw new ModbusError(`响应过短（${buf.length} 字节）`);
  const want = crc16(buf, 0, buf.length - 2);
  const got = buf[buf.length - 2] | (buf[buf.length - 1] << 8);
  if (want !== got) {
    throw new ModbusError(`CRC 校验失败（期望 ${want.toString(16)}，收到 ${got.toString(16)}）`);
  }
  if (buf[0] !== unit) throw new ModbusError(`从站地址不符（期望 ${unit}，收到 ${buf[0]}）`);
  return buf.slice(1, buf.length - 2);
}

// ---------- TCP (MBAP) ----------
function buildTcp(tid, unit, pdu) {
  const buf = Buffer.alloc(7 + pdu.length);
  buf.writeUInt16BE(tid & 0xffff, 0);
  buf.writeUInt16BE(0, 2);
  buf.writeUInt16BE(pdu.length + 1, 4);
  buf[6] = unit;
  pdu.copy(buf, 7);
  return buf;
}

function parseTcp(buf) {
  if (buf.length < 8) throw new ModbusError('MBAP 响应过短');
  const tid = buf.readUInt16BE(0);
  const proto = buf.readUInt16BE(2);
  const len = buf.readUInt16BE(4);
  if (proto !== 0) throw new ModbusError(`协议标识异常：${proto}`);
  if (len < 2 || len > 254 || buf.length !== 6 + len) throw new ModbusError('MBAP 长度不符');
  return { tid, unit: buf[6], pdu: buf.slice(7, 6 + len) };
}

module.exports = {
  ModbusError,
  ModbusException,
  EXCEPTION_TEXT,
  crc16,
  buildReadPdu,
  parseReadPdu,
  buildWriteSinglePdu,
  buildWriteMultiPdu,
  parseWriteResponse,
  expectedResponseLength,
  buildRtu,
  parseRtu,
  buildTcp,
  parseTcp,
};
