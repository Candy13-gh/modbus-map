'use strict';

const { SaxesParser } = require('saxes');
const { integer } = require('../validation');
const { COLORS, FONT, WP, LOG } = require('./mbp-options');

// 只读 Modbus Poll 的单窗口 XML。忽略历史值，禁用 DTD，限制深度和节点总量。
function parse(bytes) {
  const parser = new SaxesParser();
  const stack = [];
  let root;
  let nodes = 0;
  parser.on('doctype', () => { throw new Error('MBP XML 不接受 DTD'); });
  parser.on('opentag', ({ name, attributes }) => {
    if (++nodes > 50000 || stack.length >= 24) throw new Error('MBP XML 结构过大');
    const node = { attrs: attributes, text: '', children: Object.create(null) };
    if (!stack.length) {
      if (name !== 'ModbusPoll') throw new Error('不是 Modbus Poll XML');
      root = node;
    } else {
      (stack.at(-1).children[name] ??= []).push(node);
    }
    stack.push(node);
  });
  const text = s => { if (stack.length) stack.at(-1).text += s; };
  parser.on('text', text);
  parser.on('cdata', text);
  parser.on('closetag', () => stack.pop());
  parser.write(new TextDecoder('utf-8', { fatal: true }).decode(bytes)).close();
  return root;
}

function one(node, key) {
  const entries = node?.children[key];
  if (entries?.length > 1) throw new Error('MBP XML 重复字段 ' + key);
  return entries?.[0];
}

function number(value, key, fallback) {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== 'string' || !/^[+-]?\d+$/.test(value.trim())) throw new Error('MBP XML 无效字段 ' + key);
  const n = Number(value);
  integer(n, -2147483648, 2147483647, key);
  return n;
}

const scalar = (node, key, fallback) => number(one(node, key)?.text, key, fallback);

function cellStyle(cell) {
  const result = {};
  const colors = one(cell, 'Colors');
  for (const key of COLORS) {
    const rgb = one(colors, key)?.attrs;
    if (!rgb) continue;
    const channels = ['r', 'g', 'b'].map(k => number(rgb[k], k));
    channels.forEach(n => integer(n, 0, 255, '颜色'));
    result[key] = channels[0] | (channels[1] << 8) | (channels[2] << 16);
  }
  const compare = one(cell, 'Compare')?.attrs;
  for (const i of [1, 2]) {
    const limit = Number(compare?.['compare' + i] ?? 0);
    const rule = number(compare?.['conditional' + i], '条件', 0);
    if (!Number.isFinite(limit)) throw new Error('无效的 MBP XML 阈值');
    if (limit) result['compare' + i] = limit;
    if (rule) result['conditional' + i] = rule;
  }
  const font = one(cell, 'Font')?.attrs;
  if (font?.used === 'true' || font?.used === '1') {
    result.font = Object.fromEntries(FONT.map(key => [key, number(font[key], key, 0)]));
    result.font.lfFaceName = font.lfFaceName ?? '';
  }
  return result;
}

function readXml(bytes) {
  const root = parse(bytes);
  const schema = one(root, 'FileSchema')?.attrs;
  if (schema?.r !== '1' || schema.c !== '2') throw new Error('暂不支持此 MBP XML 版本');
  const data = one(root, 'Data');
  const count = scalar(data, 'Quantity');
  integer(count, 1, 125, 'MBP 格数');
  const fc = scalar(data, 'Function');
  const perColumn = scalar(root, 'RowCount', 20);
  integer(perColumn, 1, 125, 'MBP 行数');
  const params = { count, fc, perColumn, start: scalar(data, 'Address'), unit: scalar(root, 'SlaveID'),
    scanMs: scalar(root, 'ScanRate') };
  if (scalar(data, 'EnronMode', 0)) params.enronMode = true;
  const formats = one(data, 'Formats')?.children.F ?? [];
  if (formats.length !== count && !(fc <= 2 && !formats.length)) throw new Error('MBP XML 格式数量不匹配');
  const codes = Buffer.alloc(count * 4);
  formats.forEach((entry, i) => codes.writeInt32LE(number(entry.attrs.f, '格式'), 4 * i));
  const rows = Array.from({ length: count }, () => ({ name: '' }));
  const styles = {};
  const seen = new Set();
  for (const cell of one(data, 'CellData')?.children.Cell ?? []) {
    const i = number(cell.attrs.idx, '格子偏移');
    integer(i, 0, count - 1, '格子偏移');
    if (seen.has(i)) throw new Error('MBP XML 单元格重复');
    seen.add(i);
    rows[i].name = one(cell, 'Name')?.text ?? '';
    const style = cellStyle(cell);
    if (Object.keys(style).length) styles[i] = style;
  }
  const placement = {};
  const wp = one(root, 'WP')?.attrs;
  for (const key of WP) if (wp?.[key] !== undefined) placement[key] = number(wp[key], key);
  const logNode = one(root, 'LogText');
  const log = { FileName: one(logNode, 'FileName')?.text ?? '' };
  for (const key of [...LOG, 'Append']) {
    if (one(logNode, key)) log[key] = scalar(logNode, key);
  }
  const widths = (one(root, 'ColumnWidth')?.children.CW ?? []).map(n => number(n.text, '列宽'));
  const options = {
    dpi: scalar(root, 'dpi', 96), enable: scalar(root, 'Enable', 1), stopOnError: scalar(root, 'StopOnError', 0),
    oneBased: scalar(root, 'OneBased', 0), minPosition: placement.MinPosX >= 0 ? 1 : 0, placement,
    mode: scalar(root, 'RowsDialog', 1), hideNames: scalar(root, 'HideNames', 0), perColumn, widths,
    displayAddr: scalar(root, 'DisplayAddr', 0), focusRow: scalar(root, 'FocusRow', 1),
    focusCol: scalar(root, 'FocusCol', 1), log, styles,
  };
  return { version: 'xml', count, rows, codes, params, options };
}

module.exports = { readXml };
