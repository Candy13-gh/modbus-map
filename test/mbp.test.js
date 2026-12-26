'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { encode, decode } = require('../src/main/mbp');
const { DEFAULTS } = require('../src/main/settings');
const base = { ...DEFAULTS.modbus, count: 125, perColumn: 20, addressing: 'hex' };

// 独立生成 125 格测试点表，覆盖不同字节序、多栏、多字字段和 UTF-16 名称。
function sample(unit = 1) {
  const fields = [];
  const names = {};
  for (let offset = 0; offset < 125;) {
    const wide = offset % 5 === 3;
    const type = wide ? (offset % 2 ? 'float32' : 'int32')
      : unit === 2 && offset % 3 === 0 ? 'hex16' : 'int16';
    fields.push({ offset, type, byteOrder: wide ? 'CDAB' : 'ABCD', words: wide ? 2 : 1 });
    if (offset % 2 === 0 || offset === 1) names[offset] = '通道 ' + offset;
    offset += wide ? 2 : 1;
  }
  return { version: 3, device: 'Demo', modbus: { ...base, unit }, names, fields };
}

test('7000 合成点表摘要、名称、格式与往返结果一致', () => {
  const data = sample();
  const file = encode(data);
  assert.equal(file.length, 8570);
  assert.equal(createHash('sha256').update(file).digest('hex'), 'b9c48d520e040ce32c9238a3cccc239bf37d4542f31c78051509ea3886a93ab6');
  const { mbpTemplate, mbpOptions, ...result } = decode(file, 'Demo');
  assert.deepEqual(result, data);
  assert.equal(mbpOptions.dpi, 96);
  assert.deepEqual(encode({ ...result, mbpTemplate }), file);
});

function extended() {
  const file = encode(sample(2));
  file.writeUInt32LE(9300);
  const extra = Buffer.concat([Buffer.alloc(40 * 125), Buffer.alloc(4 * 125, 255),
    Buffer.concat(Array(2000).fill(Buffer.from('fffeff00', 'hex')))]);
  return Buffer.concat([file.subarray(0, -276), extra, file.subarray(-276), Buffer.alloc(20)]);
}

test('9300 仅导入，导出 7000 保留基本字段且不混入扩展区', () => {
  const original = extended();
  original.writeUInt32LE(123, 524 + 20);
  const b = Buffer.concat([original.subarray(0, -300), Buffer.from('fffeff010765', 'hex'), original.subarray(-296)]);
  const doc = decode(b);
  assert.deepEqual(doc.names, sample(2).names);
  assert.deepEqual(doc.modbus, sample(2).modbus);
  assert.deepEqual(doc.fields, sample(2).fields);
  assert.deepEqual(Buffer.from(doc.mbpTemplate, 'base64'), b);
  const expected = encode(sample(2));
  expected.writeUInt32LE(123, 524 + 20);
  assert.equal(doc.mbpOptions.styles[0].BackRule2, 123);
  assert.deepEqual(encode(doc), expected);
  doc.names[0] = '压力 🌡️';
  delete doc.names[1];
  doc.names[124] = '末尾';
  const again = encode(JSON.parse(JSON.stringify(doc)));
  assert.deepEqual(decode(again).names, doc.names);
  assert.equal(again.readUInt32LE(), 7000);
  assert.deepEqual(decode(again).fields, doc.fields);
  assert.deepEqual(decode(again).modbus, doc.modbus);
});

test('新建非零地址、多种显示格式、长名称与 Unicode 代理对', () => {
  const modbus = { ...base, start: 256, count: 10, perColumn: 16, fc: 4, scanMs: 750 };
  const names = { 0: '测量'.repeat(150), 1: '保留空格 ', 8: '𠀀🛠' };
  const fields = [{ type: 'uint32', offset: 0, byteOrder: 'BADC' }, { type: 'float64', offset: 2, byteOrder: 'DCBA' }];
  const doc = decode(encode({ modbus, names, fields }));
  assert.deepEqual(doc.names, names);
  assert.deepEqual(doc.modbus, { ...modbus, perColumn: 10 });
  assert.equal(doc.fields[1].words, 4);
  assert.equal(doc.fields[1].byteOrder, 'DCBA');
});

test('9300 修改从站、数量、地址、周期后仍导出 7000，新增格可命名', () => {
  const doc = decode(extended());
  Object.assign(doc.modbus, { count: 120, unit: 12, start: 17, scanMs: 1000 });
  const smaller = decode(encode(doc));
  assert.deepEqual(smaller.modbus, doc.modbus);
  smaller.modbus.count = 125;
  smaller.names[124] = '新增';
  const b = encode(smaller);
  assert.equal(b.readUInt32LE(), 7000);
  assert.equal(decode(b).names[124], '新增');
});

test('拒绝截断、损坏、未知版本、误标续行和无法表达的字段', () => {
  const file = encode(sample());
  for (const n of [0, 24, 575, 1000, file.length - 1]) assert.throws(() => decode(file.subarray(0, n)));
  for (const [pos, val] of [[0, 9999], [16, 500], [572, 0], [24 + 4 * 4, 1], [24, 16]]) {
    const corrupt = Buffer.from(file);
    corrupt.writeUInt32LE(val, pos);
    assert.throws(() => decode(corrupt));
  }
  assert.throws(() => encode({ ...sample(2), fields: [{ type: 'ascii', words: 1, offset: 0 }] }), /无法导出/);
});

test('1 至 125 格的格式区固定占用 500 字节，未使用的槽全为零', () => {
  for (let count = 1; count <= 125; count++) {
    const modbus = { ...base, count, perColumn: 20 };
    const file = encode({ modbus, names: { 0: '首格' } });
    assert.equal(file.readUInt32LE(), 7000);
    assert.equal(file.readUInt32LE(16), count);
    assert.ok(file.subarray(24 + count * 4, 524).every(b => b === 0));
    assert.equal(file.subarray(572, 576).toString('hex'), 'fffeff02');
    assert.equal(decode(file).names[0], '首格');
  }
});

test('布局区长度随物理列数和行数变化，非标准行数回落到 20 或按数量适配', () => {
  for (const [count, perColumn, mode, columns, rows] of [
    [8, 16, 4, 2, 8], [38, 10, 0, 8, 10], [125, 16, 1, 14, 20],
    [113, 50, 2, 6, 50], [125, 100, 3, 4, 100], [72, 72, 4, 2, 72],
  ]) {
    const file = encode({ modbus: { ...base, count, perColumn } });
    const at = 524 + 58 * count; // 每格 56 字节空名称记录和 2 字节历史值
    assert.equal(file.readUInt32LE(at + 64), mode);
    assert.equal(file.readUInt32LE(at + 72), columns);
    assert.equal(file.readUInt32LE(at + 76), rows);
    assert.equal(file.length, at + 132 + (columns + rows) * 4 + 8);
    assert.equal(decode(file).modbus.perColumn, rows);
  }
});

test('布局区非法行列数和未知版本不会静默转换', () => {
  for (const [offset, value] of [[0, 7202], [-276 + 72, 0], [-276 + 76, 500]]) {
    const file = encode(sample());
    file.writeUInt32LE(value, offset < 0 ? file.length + offset : offset);
    assert.throws(() => decode(file), /版本|行数|列数/);
  }
});

const { checkDocument, checkModbus } = require('../src/validation');
const { formatValue } = require('../src/renderer/layout');
const small = { ...base, start: 32, count: 4, perColumn: 4 };

test('7000 的 28 个格式与原版 Modbus Poll 离线另存的数值一致', () => {
  const { words, values } = require('./fixtures/mbp-formats.json');
  for (let code = 0; code <= 28; code++) {
    if (code === 16) continue;
    const width = code < 4 ? 1 : code >= 21 || [6, 7, 12, 13].includes(code) ? 4 : 2;
    const file = encode({ modbus: small });
    file.writeUInt32LE(code, 24);
    for (let i = 1; i < width; i++) file.writeUInt32LE(16, 24 + 4 * i);
    const decoded = decode(file);
    const field = decoded.fields[0];
    assert.equal(field.words, width);
    const actual = formatValue(field, words.slice(0, width));
    // 原版二进制每四位插入一个空格，大浮点数会改用科学计数法。
    const expected = values[code].replaceAll(' ', '');
    if (field.type.startsWith('float')) assert.equal(Number(actual), Number(expected), '格式 ' + code);
    else assert.equal(actual, expected, '格式 ' + code);
    assert.deepEqual(encode(decoded), file);
  }
});

test('修改名称和显示格式不改变 7000 条件色、阈值及日志选项', () => {
  const file = encode({ modbus: small });
  for (let i = 0; i < 6; i++) file.writeUInt32LE(0x563412 + i, 524 + 4 * i);
  file.writeDoubleLE(-17.25, 524 + 24);
  file.writeDoubleLE(1234.5, 524 + 32);
  file.writeUInt32LE(2, 524 + 40);
  file.writeUInt32LE(3, 524 + 44);
  file.writeUInt32LE(7, file.length - 60 + 24); // LogText/Rate
  file.writeUInt32LE(1, file.length - 4); // LogText/Append
  const doc = decode(file);
  doc.names[0] = '新名称';
  doc.fields[0].type = 'hex16';
  const edited = encode(doc);
  assert.deepEqual(edited.subarray(524, 572), file.subarray(524, 572));
  assert.deepEqual(edited.subarray(-60), file.subarray(-60));
  assert.equal(decode(edited).names[0], '新名称');
  assert.equal(edited.readUInt32LE(24), 2);
});

function shortString(s) {
  return Buffer.concat([Buffer.from([255, 254, 255, s.length]), Buffer.from(s, 'utf16le')]);
}

test('7000 的自定义字体只占当前格的额外 92 字节，编辑后仍能还原', () => {
  const base = encode({ modbus: small, names: { 1: '第二格' } });
  const font = Buffer.alloc(92);
  font.write('Microsoft YaHei UI', 28, 'utf16le');
  base.writeUInt32LE(0xaaaaaaaa, 576);
  const file = Buffer.concat([base.subarray(0, 580), font, base.subarray(580)]);
  const doc = decode(file);
  assert.deepEqual(doc.names, { 1: '第二格' });
  assert.deepEqual(encode(doc), file);
  doc.names[0] = '首';
  const edited = encode(doc);
  assert.deepEqual(edited.subarray(582, 674), font);
  assert.deepEqual(decode(edited).names, doc.names);
  assert.throws(() => decode(file.subarray(0, 671)), /不完整/);
  file.writeUInt32LE(1, 576);
  assert.throws(() => decode(file), /名称记录/);
});

test('7201 线圈和离散输入按每格 1 字节读取，导出 7000 不沿用历史值', () => {
  for (const fc of [1, 2]) {
    const modbus = { ...small, fc, scanMs: 200 };
    const file = Buffer.concat([encode({ modbus }), Buffer.alloc(16)]);
    file.writeUInt32LE(7201);
    const at = 524 + 56 * modbus.count;
    file.fill(1, at, at + modbus.count);
    assert.equal(file.readUInt32LE(at + 4), 200);
    const doc = decode(file);
    assert.deepEqual(doc.modbus, modbus);
    assert.deepEqual(encode(doc), encode({ modbus }));
    assert.throws(() => decode(file.subarray(0, -16)), /不完整/);
  }
});

test('FC16 写入表可离线保存，转为 7000 时切换到 FC03 并清零缓存', () => {
  const file = Buffer.concat([encode({ modbus: { ...small, unit: 255 } }), Buffer.alloc(16)]);
  file.writeUInt32LE(7201);
  file.writeUInt32LE(16, 8);
  const at = 524 + 56 * small.count;
  file.fill(255, at, at + 8);
  const doc = JSON.parse(JSON.stringify(decode(file)));
  const result = encode(doc);
  assert.equal(doc.modbus.fc, 16);
  assert.deepEqual(Buffer.from(doc.mbpTemplate, 'base64'), file);
  assert.equal(result.readUInt32LE(), 7000);
  assert.deepEqual(decode(result).modbus, { ...small, fc: 3, unit: 255 });
  assert.deepEqual(result.subarray(at, at + 8), Buffer.alloc(8));
});

test('离线配置和实际连接的校验分离', () => {
  for (const change of [{ fc: 16 }, { unit: 255 }, { unit: 0 }, { scanMs: 10 }]) {
    const m = { ...small, ...change };
    assert.doesNotThrow(() => checkDocument(m));
    assert.throws(() => checkModbus(m), /离线/);
  }
  for (const change of [{ fc: 6 }, { unit: 256 }, { scanMs: 0 }]) {
    assert.throws(() => checkDocument({ ...small, ...change }));
  }
});

test('9300、9800、10010 短表仍保留 125 组扩展槽和 2000 个位名称', () => {
  const base = encode({ modbus: small, fields: [{ offset: 0, type: 'bin16' }], names: { 1: '第二格' } });
  assert.equal(base.readUInt32LE(24), 3);
  const at = 524 + 58 * 4 + 6;
  for (const version of [9300, 9800, 10010]) {
    const file = Buffer.concat([
      Buffer.alloc(4), version === 10010 ? shortString('10.5.0.1946') : Buffer.alloc(0),
      base.subarray(4, at), Buffer.alloc(5000 + 4 * 4),
      ...Array(1999).fill(shortString('')), shortString('末位'), base.subarray(at),
      version === 9300 ? Buffer.alloc(20) : Buffer.concat([Buffer.alloc(32), shortString('log')]),
    ]);
    file.writeUInt32LE(version);
    const doc = decode(file);
    assert.equal(formatValue(doc.fields[0], [0xa5]), '0000000010100101');
    assert.deepEqual(encode(doc), base);
    assert.throws(() => decode(file.subarray(0, -1)), /不完整/);
  }
});

test('6200 逐列读取，跳过表头、字体和最后一栏的空余格', () => {
  const head = Buffer.alloc(76);
  [6200, 32, 3, 11, 500, 1].forEach((v, i) => head.writeUInt32LE(v, i * 4));
  const grid = Buffer.alloc(8 + (4 + 10 + 2) * 4);
  grid.writeUInt32LE(4);
  grid.writeUInt32LE(10, 4);
  const chunks = [head, shortString('字体'), Buffer.alloc(308), grid];
  for (let col = 0; col <= 4; col++) {
    for (let row = 0; row <= 10; row++) {
      chunks.push(Buffer.alloc(36), shortString('Arial'));
      if (col % 2) chunks.push(shortString(row ? col + '-' + row : '表头'));
    }
  }
  const codes = Buffer.alloc(500);
  codes.writeUInt32LE(2, 40);
  const file = Buffer.concat([...chunks, Buffer.alloc(52), shortString('log'), Buffer.alloc(4), codes, Buffer.alloc(16)]);
  const doc = decode(file);
  assert.equal(doc.names[0], '1-1');
  assert.equal(doc.names[10], '3-1');
  assert.equal(Object.keys(doc.names).length, 11);
  assert.equal(doc.fields[10].type, 'hex16');
  const result = encode(doc);
  assert.equal(result.readUInt32LE(), 7000);
  assert.deepEqual(decode(result).names, doc.names);
  assert.throws(() => decode(file.subarray(0, -1)), /不完整/);
});

test('7000 固定行高、滚动和未知窗口标志，保留已确认的窗口数据和日志参数', () => {
  const file = encode({ modbus: small });
  const w = 524 + small.count * 58;
  const t = file.length - 60;
  file.writeUInt32LE(192, 4);
  file.writeUInt32LE(0x7f, w + 24);
  file.writeUInt32LE(1, w + 16);
  file.writeUInt32LE(1500, w + 80);
  file.writeUInt32LE(456, w + 88);
  file.writeUInt32LE(27, t);
  file.writeUInt32LE(5, t + 4);
  file.writeUInt32LE(2, t + 8);
  file.writeUInt32LE(11, t + 24);
  const doc = decode(file);
  const options = doc.mbpOptions;
  assert.equal(options.dpi, 192);
  assert.equal(options.oneBased, 1);
  assert.equal(options.widths[0], 1500);
  assert.equal(options.log.Rate, 11);
  assert.equal(options.displayAddr, 2);
  const normalized = encode(doc);
  const expected = Buffer.from(file);
  expected.writeUInt32LE(3, w + 24);
  expected.writeUInt32LE(230, w + 88);
  expected.fill(0, t, t + 8);
  assert.deepEqual(normalized, expected);
  assert.deepEqual(encode(decode(normalized)), normalized);
  delete doc.mbpOptions; // 旧 JSON 只携带原始模板
  assert.deepEqual(encode(doc), normalized);
  assert.deepEqual(Buffer.from(doc.mbpTemplate, 'base64'), file);
});

const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ModbusPoll><FileSchema r="1" c="2"/><ScanRate>250</ScanRate><SlaveID>8</SlaveID>
<RowCount>10</RowCount><LogText><AutoStart>1</AutoStart><FileName>sample.txt</FileName></LogText>
<Data><Function>3</Function><Address>17</Address><Quantity>4</Quantity>
<Formats><F f="25" v="18446744073709551615"/><F f="16"/><F f="16"/><F f="16"/></Formats>
<Bytes><B>255</B></Bytes><CellData><Cell idx="0"><Name>温度 &amp; 压力</Name>
<Colors><Back r="18" g="52" b="86"/></Colors>
<Compare conditional1="2" compare1="-17.25"/><Font used="true" lfFaceName="Arial" lfWeight="700"/>
</Cell></CellData></Data></ModbusPoll>`;

test('XML 1.2 经 JSON 转 7000 传递样式、中文和 64 位格式，清除历史与自动日志', () => {
  const doc = decode(Buffer.from('\ufeff' + xml));
  assert.equal(doc.fields[0].type, 'uint64');
  assert.equal(doc.modbus.start, 17);
  assert.equal(doc.mbpOptions.log.FileName, 'sample.txt');
  assert.equal(doc.mbpOptions.log.AutoStart, 1);
  const out = encode(JSON.parse(JSON.stringify(doc)));
  assert.equal(out.readUInt32LE(), 7000);
  const re = decode(out);
  assert.equal(re.names[0], '温度 & 压力');
  assert.deepEqual(re.mbpOptions.styles, doc.mbpOptions.styles);
  assert.equal(re.mbpOptions.styles[0].Back, 0x563412);
  assert.equal(re.mbpOptions.styles[0].compare1, -17.25);
  assert.equal(re.mbpOptions.styles[0].font.lfWeight, 700);
  assert.equal(re.mbpOptions.log.AutoStart, 0);
  assert.equal(re.mbpOptions.log.FileName, '');
  const pos = 524 + 56 * 4 + 92 + re.names[0].length * 2;
  assert.deepEqual(out.subarray(pos, pos + 8), Buffer.alloc(8));
  assert.deepEqual(encode(re), out);
});

test('XML 位读允许无 Formats，拒绝未知结构、DTD、错位和损坏文档', () => {
  const readBits = xml.replace('<Function>3', '<Function>1').replace(/<Formats>.*<\/Formats>/, '');
  assert.equal(decode(Buffer.from(readBits)).fields.length, 4);
  for (const text of [
    xml.replace('c="2"', 'c="5"'), xml.replace('idx="0"', 'idx="4"'),
    xml.replace('<ModbusPoll>', '<!DOCTYPE ModbusPoll><ModbusPoll>'),
    xml.replace('f="16"', 'f="1"'), xml.replace('<Quantity>4', '<Quantity>3'),
    xml.replace('<Data>', '<Data/><Data>'), xml.slice(0, -3),
  ]) assert.throws(() => decode(Buffer.from(text)));
});

test('Enron 模式往返保留且禁止按常规 Modbus 连接', () => {
  const doc = decode(encode({ modbus: { ...small, enronMode: true } }));
  assert.equal(doc.modbus.enronMode, true);
  assert.throws(() => checkModbus(doc.modbus), /Enron/);
  assert.equal(encode(doc).readUInt32LE(20), 1);
});
