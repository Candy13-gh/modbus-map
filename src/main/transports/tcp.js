'use strict';

const net = require('node:net');
const { ModbusError } = require('../protocol');

/** Modbus TCP 传输层：一次只允许一个请求在途。 */
class TcpTransport {
  constructor(cfg) {
    this.kind = 'tcp';
    this.host = cfg.host;
    this.port = Number(cfg.port);
    this.sock = null;
    this.acc = Buffer.alloc(0);
    this.pending = null;
    this.closed = false;
  }

  open() {
    return new Promise((resolve, reject) => {
      const sock = net.createConnection({ host: this.host, port: this.port });
      this.sock = sock;
      sock.setNoDelay(true);
      const onClose = () => onErr(new Error('连接已取消'));
      const timer = setTimeout(() => onErr(new Error('连接超时')), 5000);
      const onErr = (e) => {
        clearTimeout(timer);
        sock.removeListener('close', onClose);
        sock.destroy();
        reject(new ModbusError(`连接 ${this.host}:${this.port} 失败：${e.message}`));
      };
      sock.once('error', onErr);
      sock.once('close', onClose);
      sock.once('connect', () => {
        clearTimeout(timer);
        sock.removeListener('close', onClose);
        sock.removeListener('error', onErr);
        sock.on('error', (e) => this._fail(new ModbusError(`连接异常：${e.message}`)));
        sock.on('close', () => this._fail(new ModbusError('连接已断开')));
        sock.on('data', (d) => this._onData(d));
        resolve();
      });
    });
  }

  _onData(chunk) {
    this.acc = Buffer.concat([this.acc, chunk]);
    while (this.acc.length >= 6) {
      const len = this.acc.readUInt16BE(4);
      if (len < 2 || len > 254) {
        this._fail(new ModbusError('MBAP 长度异常，连接已关闭'));
        this.sock?.destroy();
        return;
      }
      const total = 6 + len;
      if (this.acc.length < total) return;
      const frame = this.acc.subarray(0, total);
      this.acc = this.acc.subarray(total);
      // 跨过已超时事务的迟到回包，继续寻找当前事务。
      if (this.pending && frame.readUInt16BE(0) === this.pending.tid) this._settle(null, frame);
    }
  }

  _settle(err, frame) {
    const p = this.pending;
    if (!p) return;
    clearTimeout(p.timer);
    this.pending = null;
    if (err) p.reject(err);
    else p.resolve(frame);
  }

  _fail(err) {
    err.fatal = true;
    this.failure = err;
    this.acc = Buffer.alloc(0);
    this._settle(err);
  }

  request(buf, _expectedLen, timeout) {
    return new Promise((resolve, reject) => {
      if (this.failure) return reject(this.failure);
      if (!this.sock || this.sock.destroyed) return reject(Object.assign(new ModbusError('TCP 未连接'), { fatal: true }));
      const timer = setTimeout(() => this._settle(new ModbusError(`响应超时（${timeout}ms）`)), timeout);
      this.pending = { resolve, reject, timer, tid: buf.readUInt16BE(0) };
      this.sock.write(buf);
    });
  }

  close() {
    this.closed = true;
    this._fail(new ModbusError('已断开'));
    if (this.sock) this.sock.destroy();
    this.sock = null;
  }
}

module.exports = TcpTransport;
