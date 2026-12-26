'use strict';

const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { ModbusError } = require('../protocol');

/** 把 errno 翻成能对症下药的提示 */
function writeHint(code) {
  switch (code) {
    case 'EAGAIN':
    case 'EWOULDBLOCK':
      return '（端口暂时不可写：设备没上电、开了硬件流控但对方没接 CTS，或驱动还在初始化）';
    case 'EIO':
      return '（USB 转串口可能被拔出、驱动异常，或被别的程序占用）';
    case 'EBADF':
      return '（文件描述符无效，串口已关闭）';
    case 'EACCES':
    case 'EPERM':
      return '（没有权限：系统隐私/沙盒限制）';
    case 'ENXIO':
      return '（设备不存在或已被移除）';
    default:
      return '';
  }
}

const PARITY = {
  none: ['-parenb'],
  even: ['parenb', '-parodd'],
  odd: ['parenb', 'parodd'],
};

/**
 * Modbus RTU 传输层：直接操作 tty 文件描述符。
 * 用 stty 配好线路参数（9600 8N1 + clocal 避免等载波），再用 fs.read/write 收发原始字节，
 * 这样帧边界完全由我们自己控制，不受中间层的缓冲延迟影响。
 */
class RtuTransport {
  constructor(cfg) {
    this.kind = 'rtu';
    this.cfg = cfg;
    this.fd = null;
    this.acc = Buffer.alloc(0);
    this.pending = null;
    this.closed = false;
  }

  open() {
    const c = this.cfg;
    if (!c.path) throw new ModbusError('未选择串口设备');

    const args = ['-f', c.path, String(c.baud), 'raw', Number(c.dataBits) === 7 ? 'cs7' : 'cs8'];
    args.push(...(PARITY[c.parity] || PARITY.none));
    args.push(Number(c.stopBits) === 2 ? 'cstopb' : '-cstopb');
    args.push(c.flow === 'hardware' ? 'crtscts' : '-crtscts');
    args.push('clocal', 'cread', '-echo', '-ixon', '-ixoff');

    try {
      execFileSync('stty', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      const detail = String((e.stderr && e.stderr.toString()) || e.message).trim();
      throw new ModbusError(`串口配置失败（${c.path}）：${detail}`);
    }

    try {
      this.fd = fs.openSync(c.path, fs.constants.O_RDWR | fs.constants.O_NONBLOCK);
    } catch (e) {
      throw new ModbusError(`打开串口失败（${c.path}）：${e.code || e.message}`);
    }

    this.closed = false;
    this._pump();
  }

  _pump() {
    if (this.closed || this.fd === null) return;
    const buf = Buffer.alloc(256);
    fs.read(this.fd, buf, 0, buf.length, null, (err, n, chunk) => {
      if (this.closed) return;
      if (err) {
        if (err.code === 'EAGAIN' || err.code === 'EWOULDBLOCK') {
          setTimeout(() => this._pump(), 2);
          return;
        }
        this._fail(new ModbusError(`串口读取失败：${err.code || err.message}`));
        return;
      }
      if (n > 0 && this.pending) {
        this.acc = Buffer.concat([this.acc, chunk.subarray(0, n)]);
        this._check();
      }
      this._pump();
    });
  }

  _check() {
    const p = this.pending;
    if (!p) return;
    if (this.acc.length >= 2 && (this.acc[1] & 0x80) && this.acc.length >= 5) {
      return this._settle(null, this.acc.subarray(0, 5));
    }
    if (this.acc.length >= p.expectedLen) {
      return this._settle(null, this.acc.subarray(0, p.expectedLen));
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

  /**
   * 写全一帧。tty 是 O_NONBLOCK 打开的，fs.write 可能返回 EAGAIN 或只写一半，
   * 所以这里要循环 + 退避，直到写完或超时。
   */
  async _writeAll(buf, deadline) {
    let off = 0;
    while (off < buf.length) {
      if (this.closed) throw new ModbusError('串口已关闭');
      let n = 0;
      try {
        n = await new Promise((res, rej) =>
          fs.write(this.fd, buf, off, buf.length - off, null, (e, written) => (e ? rej(e) : res(written)))
        );
      } catch (e) {
        const code = e.code || '';
        if (code === 'EAGAIN' || code === 'EWOULDBLOCK' || code === 'EINTR') {
          if (Date.now() >= deadline) {
            throw new ModbusError('串口写入超时：端口一直不可写' + writeHint('EAGAIN'));
          }
          await new Promise((r) => setTimeout(r, 5));
          continue;
        }
        throw new ModbusError(`串口写入失败：${code || e.message}${writeHint(code)}`);
      }
      if (n <= 0) {
        if (Date.now() >= deadline) throw new ModbusError('串口写入超时：一个字节都没写出去');
        await new Promise((r) => setTimeout(r, 5));
        continue;
      }
      off += n;
    }
  }

  request(buf, expectedLen, timeout) {
    if (this.failure) return Promise.reject(this.failure);
    if (this.fd === null) return Promise.reject(new ModbusError('串口未打开'));

    // 先把上一帧残留的字节倒掉，避免串帧
    this.acc = Buffer.alloc(0);

    const p = { resolve: null, reject: null, timer: null, expectedLen };
    const promise = new Promise((resolve, reject) => {
      p.resolve = resolve;
      p.reject = reject;
    });
    this.pending = p;

    const deadline = Date.now() + timeout;
    this._writeAll(buf, deadline)
      .then(() => {
        if (this.pending !== p) return;
        // 响应超时从「写完」开始算，不算写入耗时
        p.timer = setTimeout(
          () => this._settle(new ModbusError(`响应超时（${timeout}ms）`)),
          timeout
        );
      })
      .catch((e) => {
        if (this.pending !== p) return;
        this._fail(e);
      });

    return promise;
  }

  close() {
    this.closed = true;
    this._fail(new ModbusError('已断开'));
    if (this.fd !== null) {
      try { fs.closeSync(this.fd); } catch (_) { /* ignore */ }
      this.fd = null;
    }
  }
}

module.exports = RtuTransport;
module.exports.writeHint = writeHint;
