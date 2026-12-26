/* 版式引擎与数值编解码：纯逻辑，不依赖 DOM，可单测。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Layout = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const WORD_TYPES = {
    int16: { bytes: 2, signed: true, kind: 'int' },
    uint16: { bytes: 2, signed: false, kind: 'int' },
    int32: { bytes: 4, signed: true, kind: 'int' },
    uint32: { bytes: 4, signed: false, kind: 'int' },
    int64: { bytes: 8, signed: true, kind: 'bigint' },
    uint64: { bytes: 8, signed: false, kind: 'bigint' },
    float32: { bytes: 4, kind: 'float' },
    float64: { bytes: 8, kind: 'float' },
    bin16: { bytes: 2, signed: false, kind: 'binary' },
    hex16: { bytes: 2, signed: false, kind: 'hex' },
    hex32: { bytes: 4, signed: false, kind: 'hex' },
    ascii: { bytes: 2, kind: 'ascii' },
    raw: { bytes: 2, kind: 'raw' },
  };

  /** 16 位 word 序列 → 规范的大端字节序列（按字节序重排）。 */
  function toBytes(words, order, byteLength) {
    const be = [];
    for (const w of words) be.push((w >>> 8) & 0xff, w & 0xff);
    const b = be.slice(0, byteLength);
    if (byteLength === 2) {
      return order === 'BADC' || order === 'DCBA' ? [b[1], b[0]] : [b[0], b[1]];
    }
    if (byteLength === 4) {
      switch (order) {
        case 'CDAB': return [b[2], b[3], b[0], b[1]];
        case 'BADC': return [b[1], b[0], b[3], b[2]];
        case 'DCBA': return [b[3], b[2], b[1], b[0]];
        default: return [b[0], b[1], b[2], b[3]];
      }
    }
    if (byteLength === 8) {
      switch (order) {
        case 'BADC': return [b[1], b[0], b[3], b[2], b[5], b[4], b[7], b[6]];
        case 'CDAB':
        case 'GHEFCDAB': return [b[6], b[7], b[4], b[5], b[2], b[3], b[0], b[1]];
        case 'DCBA':
        case 'HGFEDCBA': return b.slice().reverse();
        default: return b;
      }
    }
    return b;
  }

  /** 规范的字节序列 → 16 位 word 序列（toBytes 的逆运算）。 */
  function fromBytes(bytes, order) {
    let b;
    const n = bytes.length;
    if (n === 2) {
      b = order === 'BADC' || order === 'DCBA' ? [bytes[1], bytes[0]] : [bytes[0], bytes[1]];
    } else if (n === 4) {
      switch (order) {
        case 'CDAB': b = [bytes[2], bytes[3], bytes[0], bytes[1]]; break;
        case 'BADC': b = [bytes[1], bytes[0], bytes[3], bytes[2]]; break;
        case 'DCBA': b = [bytes[3], bytes[2], bytes[1], bytes[0]]; break;
        default: b = bytes.slice();
      }
    } else if (n === 8) {
      switch (order) {
        case 'BADC': b = [bytes[1], bytes[0], bytes[3], bytes[2], bytes[5], bytes[4], bytes[7], bytes[6]]; break;
        case 'CDAB':
        case 'GHEFCDAB': b = [bytes[6], bytes[7], bytes[4], bytes[5], bytes[2], bytes[3], bytes[0], bytes[1]]; break;
        case 'DCBA':
        case 'HGFEDCBA': b = bytes.slice().reverse(); break;
        default: b = bytes.slice();
      }
    } else {
      b = bytes.slice();
    }
    const words = [];
    for (let i = 0; i < b.length; i += 2) words.push(((b[i] << 8) | b[i + 1]) & 0xffff);
    return words;
  }

  function decodeRaw(field, words) {
    const t = WORD_TYPES[field.type] || WORD_TYPES.uint16;
    if (t.kind === 'ascii') {
      let s = '';
      for (const w of words) {
        const hi = (w >>> 8) & 0xff;
        const lo = w & 0xff;
        if (hi > 0 && hi < 0x7f) s += String.fromCharCode(hi);
        if (lo > 0 && lo < 0x7f) s += String.fromCharCode(lo);
      }
      return s.trim();
    }
    const bytes = toBytes(words, field.byteOrder || 'ABCD', t.bytes);
    const dv = new DataView(Uint8Array.from(bytes).buffer);
    switch (field.type) {
      case 'int16': return dv.getInt16(0, false);
      case 'uint16': return dv.getUint16(0, false);
      case 'int64': return dv.getBigInt64(0, false);
      case 'uint64': return dv.getBigUint64(0, false);
      case 'int32': return dv.getInt32(0, false);
      case 'uint32': return dv.getUint32(0, false);
      case 'bin16':
      case 'hex16': return dv.getUint16(0, false);
      case 'hex32': return dv.getUint32(0, false);
      case 'float32': return dv.getFloat32(0, false);
      case 'float64': return dv.getFloat64(0, false);
      default: return dv.getUint16(0, false);
    }
  }

  function encodeValue(field, value) {
    const t = WORD_TYPES[field.type] || WORD_TYPES.uint16;
    const buf = new Uint8Array(t.bytes);
    const dv = new DataView(buf.buffer);
    switch (field.type) {
      case 'int16': dv.setInt16(0, value, false); break;
      case 'uint16': dv.setUint16(0, value, false); break;
      case 'int64':
      case 'uint64': {
        const error = checkValue(field.type, value);
        if (error) throw new Error(error);
        if (t.signed) dv.setBigInt64(0, BigInt(value), false);
        else dv.setBigUint64(0, BigInt(value), false);
        break;
      }
      case 'int32': dv.setInt32(0, value, false); break;
      case 'uint32': dv.setUint32(0, value, false); break;
      case 'bin16':
      case 'hex16': dv.setUint16(0, value, false); break;
      case 'hex32': dv.setUint32(0, value, false); break;
      case 'float32': dv.setFloat32(0, value, false); break;
      case 'float64': dv.setFloat64(0, value, false); break;
      default: dv.setUint16(0, value, false);
    }
    return fromBytes(Array.from(buf), field.byteOrder || 'ABCD');
  }

  function fmtNum(v, decimals) {
    if (!Number.isFinite(v)) return '—';
    return decimals > 0 ? v.toFixed(decimals) : String(Math.round(v));
  }

  /** 字段 + 原始字 → 显示字符串。 */
  function formatValue(field, words) {
    if (!words || !words.length) return '';
    if (field.type === 'ascii') {
      const s = decodeRaw(field, words);
      return s.length ? s : '—';
    }
    const raw = decodeRaw(field, words);
    if (typeof raw === 'bigint') return raw.toString();
    if (field.type === 'bin16') return raw.toString(2).padStart(16, '0');
    if (field.type === 'raw') return '0x' + (raw >>> 0).toString(16).toUpperCase().padStart(4, '0');

    if (field.bits && field.bits.length) {
      const on = field.bits.filter((b) => (raw >> b.bit) & 1).map((b) => b.name);
      return on.length ? on.join(' ') : '—';
    }
    const kind = (WORD_TYPES[field.type] || {}).kind;
    if (kind === 'hex') {
      const digits = (WORD_TYPES[field.type] || {}).bytes * 2;
      return '0x' + (raw >>> 0).toString(16).toUpperCase().padStart(digits, '0');
    }

    if (kind === 'float') {
      if (!Number.isFinite(raw)) return String(raw); // NaN / Infinity 原样给出来
      // float32 约 7 位有效数字，float64 约 15 位；去掉多余的 0
      const digits = field.type === 'float64' ? 15 : 7;
      return String(Number(raw.toPrecision(digits)));
    }
    return fmtNum(raw, 0);
  }

  /** 地址输入：支持 0x 前缀，也支持纯十进制（十六进制一律用 0x 标出，避免 10 到底算几的歧义）。 */
  function parseAddress(text) {
    const t = String(text == null ? '' : text).trim().toLowerCase();
    if (!t) return 0;
    if (t.startsWith('0x')) {
      const v = parseInt(t.slice(2), 16);
      return Number.isFinite(v) ? v : 0;
    }
    const v = parseInt(t, 10);
    return Number.isFinite(v) ? v : 0;
  }

  /** PLC 4xxxx 风格 ↔ 协议地址（40001 = 协议地址 0） */
  function plcToProtocol(n) {
    const v = Number(n);
    if (!Number.isFinite(v)) return 0;
    return v >= 40001 ? v - 40001 : v;
  }

  function protocolToPlc(addr) {
    return 40001 + Number(addr);
  }

  const INT_RANGES = {
    uint16: [0, 65535],
    int16: [-32768, 32767],
    uint32: [0, 4294967295],
    int32: [-2147483648, 2147483647],
    bin16: [0, 65535],
    hex16: [0, 65535],
    hex32: [0, 4294967295],
  };

  /** 写值校验：返回错误文字，没问题返回 null */
  function checkValue(type, value) {
    const t = WORD_TYPES[type];
    if (t?.kind === 'bigint') {
      if (typeof value !== 'bigint' && !Number.isSafeInteger(value)) return '请输入精确的 64 位整数';
      const n = BigInt(value);
      if ((t.signed ? BigInt.asIntN(64, n) : BigInt.asUintN(64, n)) !== n) return '超出 ' + type + ' 范围';
      return null;
    }
    if (t && t.kind === 'float') {
      if (!Number.isFinite(value)) return '不是有效数字';
      if (type === 'float32' && !Number.isFinite(Math.fround(value))) return '超出 float32 范围';
      return null;
    }
    const range = INT_RANGES[type];
    if (!range) return null;
    if (!Number.isFinite(value)) return '不是有效数字';
    if (!Number.isInteger(value)) return '整数类型不能带小数';
    if (value < range[0] || value > range[1]) {
      return `超出 ${type} 范围（${range[0]} ~ ${range[1]}）`;
    }
    return null;
  }

  // 比较原始数值，避免显示舍入改变条件色。规则 1 优先，AND 只用于单个字。
  function colorRule(style, field, value) {
    if (typeof value !== 'bigint' && !Number.isFinite(value)) return '';
    for (const i of [1, 2]) {
      const limit = style['compare' + i] ?? 0;
      if (!Number.isFinite(limit)) continue;
      let match;
      switch (style['conditional' + i]) {
        case 1: match = typeof value === 'bigint'
          ? Number.isInteger(limit) && value === BigInt(limit) : value === limit; break;
        case 2: match = value > limit; break;
        case 3: match = value < limit; break;
        case 4: match = value >= limit; break;
        case 5: match = value <= limit; break;
        case 6: match = field.words === 1 && typeof value === 'number' && (value & limit & 0xffff) !== 0; break;
      }
      if (match) return 'Rule' + i;
    }
    return '';
  }

  function hexAddr(v, width) {
    return '0x' + v.toString(16).toUpperCase().padStart(width || 4, '0');
  }

  return {
    WORD_TYPES,
    toBytes,
    fromBytes,
    decodeRaw,
    encodeValue,
    formatValue,
    colorRule,
    hexAddr,
    parseAddress,
    checkValue,
    plcToProtocol,
    protocolToPlc,
  };
});
