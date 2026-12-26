// 表单、点表和收发引擎共用同一套边界检查。
(function (root) {
  'use strict';
  function integer(n, min, max, name) {
    if (!Number.isInteger(n) || n < min || n > max) {
      throw new Error(`${name}必须是 ${min} 至 ${max} 的整数`);
    }
  }

  // 文档允许保存离线点表。通讯引擎仍然只接受 checkModbus 校验过的读取参数。
  function checkDocument(m) {
    if (m.enronMode !== undefined && typeof m.enronMode !== 'boolean') throw new Error('Enron 模式参数无效');
    integer(m.unit, 0, 255, '从站地址');
    if (![1, 2, 3, 4, 16].includes(m.fc)) throw new Error('暂不支持功能码 ' + m.fc);
    integer(m.start, 0, 65535, '起始地址');
    integer(m.count, 1, 125, '读取数量');
    if (m.start + m.count > 65536) throw new Error('读取范围超出地址 65535');
    integer(m.scanMs, 1, 2147483647, '扫描周期');
    integer(m.timeoutMs, 100, 2147483647, '响应超时');
    integer(m.retries, 0, 10, '读取重试次数');
    if (m.perColumn !== undefined) integer(m.perColumn, 1, 512, '每栏格数');
    if (m.addressing !== undefined && !['hex', 'dec', 'plc'].includes(m.addressing)) {
      throw new Error('地址风格无效');
    }
  }

  function offlineReason(m) {
    if (m.enronMode) return 'Enron 点表仅供离线编辑，本工具不支持该协议扩展';
    if (m.fc === 16) return 'FC16 写入点表仅供离线编辑，请在 Modbus 设置中选择读取功能码';
    if (m.unit < 1 || m.unit > 247) return `从站 ${m.unit} 仅供离线编辑，连接前请设置 1–247`;
    if (m.scanMs < 50) return '扫描周期小于 50 ms，仅供离线编辑';
    return '';
  }

  function checkModbus(m) {
    checkDocument(m);
    const reason = offlineReason(m);
    if (reason) throw new Error(reason);
  }

  function checkWrite(m, start, count, fields = []) {
    if (m.fc !== 3) throw new Error('仅在 03 保持寄存器模式下允许写入');
    integer(start, 0, 65535, '写入地址');
    integer(count, 1, 123, '写入数量');
    if (start < m.start || start + count > m.start + m.count || start + count > 65536) {
      throw new Error('写入范围超出当前点表窗口');
    }
    if (fields.some(f => f.access === 'r' && f.offset < start + count && f.offset + (f.words || 1) > start)) {
      throw new Error('写入范围包含只读字段');
    }
  }

  const api = { checkDocument, offlineReason, checkModbus, checkWrite, integer };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Validation = api;
})(globalThis);
