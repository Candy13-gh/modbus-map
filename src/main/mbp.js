'use strict';

// Modbus Poll 单窗口文件。所有偏移自前向后计算，名称和位名称是变长的。
const { checkDocument, integer } = require('../validation');
const { DEFAULTS } = require('./settings');
const { WORD_TYPES } = require('../renderer/layout');
const { ints, readOptions, writeSettings, writeStyle, writeFont } = require('./mbp-options');
const { readXml } = require('./mbp-xml');
const MAX_BYTES = 4 * 1024 * 1024;
const EXPORT_VERSION = 7000;
const IMPORT_VERSIONS = [6200, 7000, 7201, 9300, 9800, 10010];
const FORMAT_SLOTS = 125;
const valueBytes = (fc, count) => (fc === 1 || fc === 2 ? count : 2 * count);
const ROW_OPTIONS = [10, 20, 50, 100];
const marker = Buffer.from([0xff, 0xfe, 0xff]);

// Modbus Poll GetFormat 编号。16 占用前一个多寄存器字段的后续格。
const formats = new Map([
  [0, 'int16'], [1, 'uint16'], [2, 'hex16'], [3, 'bin16'],
  [4, 'float32/CDAB'], [5, 'float32/ABCD'], [10, 'float32/DCBA'], [11, 'float32/BADC'],
  [6, 'float64/CDAB'], [7, 'float64/ABCD'], [12, 'float64/DCBA'], [13, 'float64/BADC'],
  [8, 'int32/CDAB'], [9, 'int32/ABCD'], [14, 'int32/DCBA'], [15, 'int32/BADC'],
  [17, 'uint32/ABCD'], [18, 'uint32/CDAB'], [19, 'uint32/BADC'], [20, 'uint32/DCBA'],
  [21, 'int64/ABCD'], [22, 'int64/CDAB'], [23, 'int64/BADC'], [24, 'int64/DCBA'],
  [25, 'uint64/ABCD'], [26, 'uint64/CDAB'], [27, 'uint64/BADC'], [28, 'uint64/DCBA'],
]);
const ids = new Map([...formats].map(([code, key]) => [key, code]));

function readParts(bytes) {
  if (bytes.length > MAX_BYTES) throw new Error('MBP 文件过大');
  const prefix = bytes.subarray(0, 128).toString('utf8').trimStart();
  if (prefix.startsWith('<')) return readXml(bytes);
  let pos = 0;
  function take(n) {
    if (pos + n > bytes.length) throw new Error(`MBP 数据不完整（偏移 ${pos}）`);
    const part = bytes.subarray(pos, pos + n);
    pos += n;
    return part;
  }
  function string() {
    if (!take(3).equals(marker)) throw new Error(`无法识别 MBP 字符串（偏移 ${pos - 3}）`);
    let n = take(1)[0];
    if (n === 255) n = take(2).readUInt16LE();
    if (n >= 0xfffe) throw new Error('MBP 名称过长');
    const text = take(2 * n).toString('utf16le');
    if (!text.isWellFormed() || text.includes('\0')) throw new Error('MBP 名称编码错误');
    return text;
  }

  const version = take(4).readUInt32LE();
  if (!IMPORT_VERSIONS.includes(version)) {
    throw new Error(`暂不支持 MBP 版本 ${version}，已支持 ${IMPORT_VERSIONS.join('、')}`);
  }
  if (version === 6200) return readLegacyGrid(take, string, () => pos === bytes.length);
  if (version === 10010) string(); // 应用版本字符串
  const header = Buffer.concat([bytes.subarray(0, 4), take(20)]);
  const fc = header.readUInt32LE(8);
  const count = header.readUInt32LE(16);
  integer(count, 1, FORMAT_SLOTS, 'MBP 寄存器数量');
  const codes = take(FORMAT_SLOTS * 4);
  const rows = Array.from({ length: count }, () => {
    const style = take(48);
    const name = string();
    const flag = take(4).readUInt32LE();
    if (flag !== 0x55555555 && flag !== 0xaaaaaaaa) {
      throw new Error(`无法识别 MBP 名称记录（偏移 ${pos - 4}）`);
    }
    const font = take(flag === 0xaaaaaaaa ? 92 : 0);
    return { style, name, font };
  });
  const values = take(valueBytes(fc, count));
  if (version >= 9300) {
    // 缩放和位名称按 125 个槽预留，掩码按实际数量保存。
    take(40 * FORMAT_SLOTS + 4 * count);
    for (let i = 0; i < 16 * FORMAT_SLOTS; i++) string();
  }
  const layout = take(80);
  const columns = layout.readUInt32LE(72);
  const perColumn = layout.readUInt32LE(76);
  integer(columns, 1, FORMAT_SLOTS * 2, 'MBP 列数');
  integer(perColumn, 1, FORMAT_SLOTS, 'MBP 行数');
  const settings = Buffer.concat([layout, take(4 * (columns + perColumn + 13))]);
  const fileName = string();
  const append = take(({ 7000: 4, 7201: 20, 9300: 24, 9800: 36, 10010: 36 })[version]).readUInt32LE();
  if (version >= 9800) string();
  if (pos !== bytes.length) throw new Error('MBP 文件尾部布局不匹配');
  const params = {
    fc, count, start: header.readUInt32LE(12), perColumn,
    unit: settings.readUInt32LE(4), scanMs: settings.readUInt32LE(),
  };
  if (header.readUInt32LE(20)) params.enronMode = true;
  const options = readOptions(header, settings, rows, fileName, append);
  return { version, count, codes, rows, values, options, params };
}

// 6200 保存整张网格，按列排列。首列为行头，后续每组含名称列和数据列。
// 每格含两个颜色值和一份带变长字体名的字体描述；名称列还多一个字符串。
function readLegacyGrid(take, string, atEnd) {
  const head = take(44);
  const start = head.readUInt32LE(0);
  const fc = head.readUInt32LE(4);
  const count = head.readUInt32LE(8);
  const scanMs = head.readUInt32LE(12);
  const unit = head.readUInt32LE(16);
  integer(count, 1, FORMAT_SLOTS, 'MBP 寄存器数量');
  if (![3, 4].includes(fc)) throw new Error('6200 仅支持寄存器点表');
  take(28);
  string();
  take(44 + 2 * FORMAT_SLOTS + 14);
  const columns = take(4).readUInt32LE();
  const perColumn = take(4).readUInt32LE();
  integer(perColumn, 1, FORMAT_SLOTS, 'MBP 行数');
  if (columns !== 2 * Math.ceil(count / perColumn)) throw new Error('6200 网格尺寸不匹配');
  take((columns + perColumn + 2) * 4);
  const rows = [];
  for (let c = 0; c <= columns; c++) {
    for (let r = 0; r <= perColumn; r++) {
      take(36);
      string();
      if (c % 2) {
        const name = string();
        if (r && rows.length < count) rows.push({ name });
      }
    }
  }
  take(52);
  string(); // 日志路径，不访问
  take(4);
  const codes = take(FORMAT_SLOTS * 4);
  take(16);
  if (!atEnd()) {
    throw new Error('6200 文件尾部布局不匹配');
  }
  return { version: 6200, count, codes, rows, params: { fc, count, start, perColumn, unit, scanMs } };
}

function decode(bytes, device = 'Modbus') {
  const { count, codes, rows, params, options } = readParts(bytes);
  const modbus = { ...DEFAULTS.modbus, ...params, addressing: 'hex' };
  checkDocument(modbus);
  const names = {};
  const fields = [];
  rows.forEach(({ name }, i) => { if (name) names[i] = name; });
  for (let i = 0; i < count;) {
    const code = codes.readUInt32LE(4 * i);
    const format = formats.get(code);
    if (!format) throw new Error(`MBP 偏移 ${i} 的显示格式 ${code} 暂不支持`);
    const [type, byteOrder = 'ABCD'] = format.split('/');
    const words = WORD_TYPES[type].bytes / 2;
    for (let j = 1; j < words; j++) {
      if (i + j >= count || codes.readUInt32LE((i + j) * 4) !== 16) {
        throw new Error(`MBP 偏移 ${i} 的多寄存器字段不完整`);
      }
    }
    fields.push({ offset: i, type, words, byteOrder });
    i += words;
  }
  // 保存原始模板以便 JSON 中转后仍能还原未知设置。绝不把历史采样值当作实时数据。
  return { version: 3, device, modbus, names, fields, mbpOptions: options, mbpTemplate: bytes.toString('base64') };
}

function encodeString(s) {
  if (typeof s !== 'string' || !s.isWellFormed() || s.includes('\0') || s.length >= 0xfffe) {
    throw new Error('名称编码无效或过长');
  }
  const prefix = Buffer.alloc(s.length < 255 ? 4 : 6);
  marker.copy(prefix);
  prefix[3] = Math.min(255, s.length);
  if (s.length >= 255) prefix.writeUInt16LE(s.length, 4);
  return Buffer.concat([prefix, Buffer.from(s, 'utf16le')]);
}

// 只输出一种布局。自定义行数不能直接写入 Modbus Poll 的模式枚举。
function exportLayout({ count, perColumn }) {
  const fit = !ROW_OPTIONS.includes(perColumn) && count <= (perColumn ?? 20);
  const rows = fit ? count : ROW_OPTIONS.includes(perColumn) ? perColumn : 20;
  return { rows, columns: 2 * Math.ceil(count / rows), mode: fit ? 4 : ROW_OPTIONS.indexOf(rows) };
}

function encodeFormats(fields, count) {
  const codes = Array(FORMAT_SLOTS).fill(0);
  codes.fill(1, 0, count); // 窗口内空白格按 uint16 展示，剩余位置填零
  const occupied = new Set();
  // 与表格绘制顺序相同。扩成多格时被完整覆盖的旧字段仍留在 JSON 中。
  for (const f of [...fields].reverse()) {
    if (f.offset >= count) continue;
    const span = f.words ?? WORD_TYPES[f.type]?.bytes / 2;
    if (Number.isInteger(span) && span >= 1 && span <= count &&
        Array.from({ length: span }, (_, i) => f.offset + i).every(at => occupied.has(at))) continue;
    const type = f.type === 'raw' ? 'hex16' : f.type;
    const words = WORD_TYPES[type]?.bytes / 2;
    const order = ({ GHEFCDAB: 'CDAB', HGFEDCBA: 'DCBA' })[f.byteOrder] || f.byteOrder || 'ABCD';
    const code = ids.get(words === 1 ? type : type + '/' + order);
    if (code === undefined || (words === 1 && ['BADC', 'DCBA'].includes(order))) {
      throw new Error(`偏移 ${f.offset} 的 ${type} / ${order} 无法导出为 MBP`);
    }
    integer(f.offset, 0, count - 1, '字段偏移');
    if (f.offset + words > count || (f.words ?? words) !== words) {
      throw new Error(`偏移 ${f.offset} 的字段不完整，请调整读取范围`);
    }
    for (let i = 0; i < words; i++) {
      const at = f.offset + i;
      if (occupied.has(at)) throw new Error(`偏移 ${at} 有重叠字段，请先调整格式`);
      occupied.add(at);
      codes[at] = i ? 16 : code;
    }
  }
  return ints(...codes);
}

function sourceTemplate(base64) {
  if (base64 === undefined) return null;
  if (typeof base64 !== 'string' || base64.length > 2 * MAX_BYTES) throw new Error('MBP 模板无效');
  return readParts(Buffer.from(base64, 'base64'));
}

function encode({ modbus: m, names = {}, fields = [], mbpTemplate, mbpOptions }) {
  checkDocument(m);
  const source = sourceTemplate(mbpTemplate);
  const opts = mbpOptions ?? source?.options ?? {};
  const origin = source?.params;
  const keepCache = source?.version === EXPORT_VERSION && m.fc !== 16 &&
    ['count', 'fc', 'start', 'unit', 'enronMode'].every(k => origin[k] === m[k]);
  // 写入表只转换为读取窗口，不携带写入数据。
  if (m.fc === 16) m = { ...m, fc: 3 };
  const { count } = m;
  const dpi = opts.dpi ?? 96;
  integer(dpi, 1, 65535, 'MBP DPI');
  const header = ints(EXPORT_VERSION, dpi, m.fc, m.start, count, m.enronMode ? 1 : 0);
  const chunks = [header, encodeFormats(fields, count)];
  for (let i = 0; i < count; i++) {
    const style = opts.styles?.[i];
    chunks.push(writeStyle(style), encodeString(names[i] ?? ''), writeFont(style?.font));
  }
  // 跨版本和新建文件不向 Windows 传播自动日志任务或本机路径。
  const log = { ...opts.log };
  if (source?.version !== EXPORT_VERSION) {
    log.AutoStart = 0;
    log.FileName = '';
  }
  chunks.push(keepCache ? source.values : Buffer.alloc(valueBytes(m.fc, count)),
    writeSettings(m, exportLayout(m), opts, log), encodeString(log.FileName ?? ''), ints(log.Append ?? 0));
  const bytes = Buffer.concat(chunks);
  if (bytes.length > MAX_BYTES) throw new Error('MBP 文件过大');
  return bytes;
}

module.exports = { decode, encode, MAX_BYTES, EXPORT_VERSION, exportLayout };
