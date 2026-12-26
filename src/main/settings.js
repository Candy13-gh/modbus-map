'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEFAULTS = {
  version: 1,
  addressing: 'hex', // hex | dec：0 起，按十六进制/十进制显示；plc：40001 起
  connection: {
    type: 'rtu', // rtu | tcp
    tcp: { host: '127.0.0.1', port: 502 },
    rtu: { path: '', baud: 9600, dataBits: 8, parity: 'none', stopBits: 1, flow: 'none' },
  },
  display: {
    perColumn: 10,
  },
  modbus: {
    unit: 1,
    fc: 3,
    start: 0,
    count: 10,
    scanMs: 500,
    timeoutMs: 800,
    retries: 1,
  },
};

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

/** 深合并默认值，保证老配置文件缺字段也能用 */
function merge(base, over) {
  if (!over || typeof over !== 'object') return clone(base);
  const out = clone(base);
  for (const [k, v] of Object.entries(over)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object') {
      out[k] = merge(base[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function load(file) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    return merge(DEFAULTS, JSON.parse(raw));
  } catch (_) {
    return clone(DEFAULTS);
  }
}

function save(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const merged = merge(DEFAULTS, data);
  writeJson(file, merged);
  return merged;
}

// 同目录临时文件完整写入后再原子替换。保留旧文件权限及符号链接。
function writeAtomic(file, bytes) {
  const target = fs.existsSync(file) ? fs.realpathSync(file) : file;
  const mode = fs.statSync(target, { throwIfNoEntry: false })?.mode ?? 0o600;
  const tmp = path.join(path.dirname(target), '.modbus-' + require('node:crypto').randomUUID());
  const fd = fs.openSync(tmp, 'wx', mode & 0o777);
  try {
    try {
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, target);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

function writeJson(file, data) {
  writeAtomic(file, JSON.stringify(data, null, 2) + '\n');
}

module.exports = { DEFAULTS, load, save, writeJson, writeAtomic };
