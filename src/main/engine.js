'use strict';

const {
  ModbusError,
  ModbusException,
  buildReadPdu,
  parseReadPdu,
  buildWriteSinglePdu,
  buildWriteMultiPdu,
  parseWriteResponse,
  expectedResponseLength,
  buildTcp,
  parseTcp,
  buildRtu,
  parseRtu,
} = require('./protocol');
const { checkModbus, checkWrite, integer } = require('../validation');
const TcpTransport = require('./transports/tcp');
const RtuTransport = require('./transports/rtu');

/**
 * 收发引擎：一个连接 + 一个轮询任务。
 * 同一时刻只允许一个请求在途（485 总线的硬约束），仅读取可重试，从站异常不重试。
 */
/** 把异常翻译成状态栏能用的短标签 */
function classify(e) {
  if (e && e.name === 'ModbusException') return { kind: 'exception', code: e.code };
  const m = String((e && e.message) || '');
  if (/响应超时|写入超时|timeout/i.test(m)) return { kind: 'timeout' };
  if (/CRC|帧|不符|长度|过短|协议标识/.test(m)) return { kind: 'frame' };
  if (/打开串口|未选择串口|EPERM|ENOENT|ECONNREFUSED|EHOSTUNREACH|连接被拒绝|连接失败/.test(m)) {
    return { kind: 'open' };
  }
  return { kind: 'io' };
}

class Engine {
  constructor(emit) {
    this.emit = (type, payload) => emit(type, { ...payload, session: this.cfg?.session });
    this.running = false;
    this.timer = null;
    this.transport = null;
    this.tid = 1;
    this.cfg = null;
    this.stats = null;
    this.queue = Promise.resolve();
  }

  /** 串行执行：轮询和写入共用一条总线，不能同时有请求在途 */
  _serial(fn) {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  describe() {
    const c = this.cfg.connection;
    if (c.type === 'tcp') return `TCP ${c.tcp.host}:${c.tcp.port}`;
    const r = c.rtu;
    const parity = { none: 'N', even: 'E', odd: 'O' }[r.parity] || 'N';
    return `串口 ${String(r.path).split('/').pop()} ${r.baud} ${r.dataBits}${parity}${r.stopBits}`;
  }

  async start(cfg) {
    this.stop(true);
    this.cfg = cfg;
    this.tid = 1;
    this.stats = {
      ok: 0, fail: 0, timeouts: 0, exceptions: 0, frameErrors: 0, ioErrors: 0,
      lastMs: 0, lastError: null, lastOkAt: 0,
    };
    let transport;
    try {
      checkModbus(cfg.modbus);
      const c = cfg.connection;
      if (c.type === 'tcp') {
        integer(c.tcp.port, 1, 65535, 'TCP 端口');
        if (!c.tcp.host?.trim()) throw new ModbusError('请输入 TCP 主机地址');
        transport = new TcpTransport(c.tcp);
      } else if (c.type === 'rtu') {
        transport = new RtuTransport(c.rtu);
      } else throw new ModbusError('无效的连接类型');

      this.transport = transport;
      await transport.open();
    } catch (e) {
      if (transport && transport !== this.transport) return { ok: false, error: '连接已取消' };
      this._error(e, true, 'open');
      return { ok: false, error: e.message };
    }

    if (transport !== this.transport) return { ok: false, error: '连接已取消' };
    this.running = true;
    this._connected();
    this._tick(transport);
    return { ok: true };
  }

  stop(silent) {
    this.running = false;
    clearTimeout(this.timer);
    this.timer = null;
    const previous = this.transport;
    this.transport = null;
    this.queue = Promise.resolve();
    this.writing = false;
    previous?.close();
    if (!silent) this.emit('status', { state: 'idle', message: '未连接', stats: this.stats });
  }

  _connected() {
    this.emit('status', { state: 'connected', message: this.describe(), stats: this.stats });
  }

  _error(e, fatal = false, operation = 'read') {
    this.stats.lastError = e.message;
    if (fatal) this.stop(true);
    this.emit('status', { state: 'error', message: e.message, fatal, operation, stats: this.stats, ...classify(e) });
  }

  async _tick(transport) {
    if (transport !== this.transport) return;
    const { fc, start, count, retries, scanMs } = this.cfg.modbus;
    const t0 = Date.now();
    const pdu = buildReadPdu(fc, start, count);
    try {
      const values = await this._serial(() => this._transaction(
        transport, pdu, expectedResponseLength(fc, count), retries,
        reply => parseReadPdu(fc, reply, count)
      ));
      if (transport !== this.transport) return;
      this.stats.lastMs = Date.now() - t0;
      this.emit('data', { start, values, ms: this.stats.lastMs, stats: this.stats });
      this._connected();
    } catch (e) {
      if (transport !== this.transport) return;
      this._error(e, e.fatal);
    }
    if (transport !== this.transport) return;
    const wait = Math.max(10, scanMs - (Date.now() - t0));
    this.timer = setTimeout(() => this._tick(transport), wait);
  }

  async write(start, values, session = this.cfg?.session) {
    const transport = this.transport;
    if (!this.running || !transport || session !== this.cfg.session) return { ok: false, error: '未连接或连接已更换' };
    if (this.writing) return { ok: false, error: '上一次写入尚未完成' };
    try {
      if (!Array.isArray(values)) throw new ModbusError('没有要写入的值');
      checkWrite(this.cfg.modbus, start, values.length);
      for (const v of values) integer(v, 0, 65535, '寄存器值');
    } catch (e) {
      return { ok: false, error: e.message };
    }

    this.writing = true;
    const fc = values.length === 1 ? 6 : 16;
    const pdu = fc === 6 ? buildWriteSinglePdu(fc, start, values[0]) : buildWriteMultiPdu(fc, start, values);
    try {
      // 回包丢失时设备可能已经执行命令。写入不自动重发。
      await this._serial(() => this._transaction(
        transport, pdu, 8, 0, reply => parseWriteResponse(fc, reply, start, values)
      ));
      this._assertCurrent(transport);
      this._connected();
      return { ok: true };
    } catch (e) {
      if (transport === this.transport) this._error(e, e.fatal, 'write');
      const error = e instanceof ModbusException ? e.message : `写入未确认，请核对设备：${e.message}`;
      return { ok: false, error };
    } finally {
      if (transport === this.transport) this.writing = false;
    }
  }

  // 每次连接使用独立的传输实例。排队任务、迟到的回包和重试都归原连接所有。
  _assertCurrent(transport) {
    if (transport !== this.transport) throw new ModbusError('连接已更换');
  }

  async _transaction(transport, pdu, expected, retries, parse) {
    this._assertCurrent(transport);
    const { unit, timeoutMs } = this.cfg.modbus;
    const tcp = transport.kind === 'tcp';
    for (let attempt = 0; ; attempt++) {
      try {
        const tid = this.tid++ & 0xffff;
        const req = tcp ? buildTcp(tid, unit, pdu) : buildRtu(unit, pdu);
        this.emit('frame', { dir: 'tx', at: Date.now(), hex: req.toString('hex').toUpperCase() });
        const frame = await transport.request(req, expected, timeoutMs);
        this._assertCurrent(transport);
        this.emit('frame', { dir: 'rx', at: Date.now(), hex: frame.toString('hex').toUpperCase() });
        let reply;
        if (tcp) {
          const r = parseTcp(frame);
          if (r.tid !== tid) throw new ModbusError('事务号不符');
          if (r.unit !== unit) throw new ModbusError('从站地址不符');
          reply = r.pdu;
        } else {
          reply = parseRtu(frame, unit);
        }
        const result = parse(reply);
        this.stats.ok++;
        this.stats.lastError = null;
        this.stats.lastOkAt = Date.now();
        return result;
      } catch (e) {
        this._assertCurrent(transport);
        const retry = !e.fatal && !(e instanceof ModbusException) && attempt < retries;
        this.emit('frame', { dir: 'err', at: Date.now(), message: e.message, retry });
        if (retry) continue;
        this.stats.fail++;
        if (e instanceof ModbusException) this.stats.exceptions++;
        else if (classify(e).kind === 'timeout') this.stats.timeouts++;
        else if (e.fatal) this.stats.ioErrors++;
        else this.stats.frameErrors++;
        throw e;
      }
    }
  }
}

module.exports = Engine;
module.exports.classify = classify;
