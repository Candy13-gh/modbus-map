'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { regs } = require('./slave');
const { formatValue } = require('../src/renderer/layout');
const { encode, decode } = require('../src/main/mbp');
const { checkDocument } = require('../src/validation');
const monitor = require('../examples/monitor.json');
const power = require('../examples/power.json');

function display(doc, offset) {
  const field = doc.fields.find(f => f.offset === offset);
  const start = doc.modbus.start + offset;
  return formatValue(field, regs.slice(start, start + field.words));
}

test('演示点表匹配模拟从站，示例不包含连接配置或导入模板', () => {
  for (const doc of [monitor, power]) {
    checkDocument(doc.modbus);
    assert.deepEqual(Object.keys(doc).sort(), ['device', 'fields', 'modbus', 'names', 'version']);
    assert.ok(doc.modbus.start + doc.modbus.count <= regs.length);
    assert.equal(display(doc, 18 - doc.modbus.start), '0.75');
    assert.equal(display(doc, 10 - doc.modbus.start), '55');
  }
  assert.equal(display(monitor, 2), 'SLAVE-0001');
  assert.equal(display(monitor, 8), '12.5');
  assert.match(display(monitor, 13), /^0{13}101$/);
});

test('纯数值示例可以导出为 7000，导入后地址和数值一致', () => {
  const bytes = encode(power);
  assert.equal(bytes.readUInt32LE(), 7000);
  const copy = decode(bytes);
  assert.deepEqual(copy.modbus, power.modbus);
  assert.deepEqual(copy.names, power.names);
  for (const f of power.fields) assert.equal(display(copy, f.offset), display(power, f.offset));
});
