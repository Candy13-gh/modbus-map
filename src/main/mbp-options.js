'use strict';

// 偏移的实测依据见 docs/mbp-7000.md。只把已确认的字段带到导出文件。
const { integer } = require('../validation');
const FIXED = Object.freeze({ rowHeight: 230, scrollV: 0, scrollH: 0, placementSize: 44, flags: 2 });
const COLORS = ['Text', 'Back', 'TextRule1', 'BackRule1', 'TextRule2', 'BackRule2'];
const FONT = ['lfHeight', 'lfWidth', 'lfEscapement', 'lfOrientation', 'lfWeight',
  'lfItalic', 'lfUnderline', 'lfStrikeOut', 'lfCharSet', 'lfOutPrecision', 'lfClipPrecision',
  'lfQuality', 'lfPitchAndFamily'];
const WP = ['ShowCmd', 'MinPosX', 'MinPosY', 'MaxPosX', 'MaxPosY', 'left', 'top', 'right', 'bottom'];
const LOG = ['Eachread', 'Rate', 'Delimiter', 'LogErrors', 'LogDate', 'LogChangedOnly', 'Flush', 'AutoStart'];
const DEFAULT_WP = [3, 0, 831, -8, -31, 21, 80, 1573, 690];

function ints(...values) {
  const b = Buffer.alloc(4 * values.length);
  values.forEach((v, i) => {
    integer(v, -2147483648, 2147483647, 'MBP 参数');
    b.writeInt32LE(v, 4 * i);
  });
  return b;
}

function readStyle(style, font) {
  const result = {};
  COLORS.forEach((key, i) => {
    const rgb = style.readUInt32LE(i * 4);
    if (rgb !== 0xff000000) result[key] = rgb;
  });
  for (let i = 0; i < 2; i++) {
    const value = style.readDoubleLE(24 + 8 * i);
    const rule = style.readInt32LE(40 + 4 * i);
    if (!Number.isFinite(value)) throw new Error('MBP 条件阈值无效');
    if (value) result['compare' + (i + 1)] = value;
    if (rule) result['conditional' + (i + 1)] = rule;
  }
  if (font.length) {
    const attrs = {};
    FONT.forEach((key, i) => { attrs[key] = i < 5 ? font.readInt32LE(4 * i) : font[15 + i]; });
    attrs.lfFaceName = font.toString('utf16le', 28).split('\0')[0];
    result.font = attrs;
  }
  return result;
}

function writeStyle(cell = {}) {
  const b = Buffer.alloc(48);
  COLORS.forEach((key, i) => {
    const color = cell[key] ?? 0xff000000;
    integer(color, 0, 0xffffffff, 'MBP 颜色');
    b.writeUInt32LE(color, 4 * i);
  });
  for (let i = 0; i < 2; i++) {
    const value = cell['compare' + (i + 1)] ?? 0;
    const rule = cell['conditional' + (i + 1)] ?? 0;
    if (!Number.isFinite(value)) throw new Error('MBP 条件阈值无效');
    integer(rule, 0, 6, 'MBP 条件编号');
    b.writeDoubleLE(value, 24 + 8 * i);
    b.writeInt32LE(rule, 40 + 4 * i);
  }
  return b;
}

function writeFont(font) {
  if (!font) return ints(0x55555555);
  const b = Buffer.alloc(4 + 92);
  b.writeUInt32LE(0xaaaaaaaa);
  FONT.forEach((key, i) => {
    const v = font[key] ?? 0;
    if (i < 5) {
      integer(v, -2147483648, 2147483647, key);
      b.writeInt32LE(v, 4 + i * 4);
    } else {
      integer(v, 0, 255, key);
      b[4 + 15 + i] = v;
    }
  });
  const name = font.lfFaceName ?? '';
  if (typeof name !== 'string' || !name.isWellFormed() || name.includes('\0') || name.length > 31) {
    throw new Error('MBP 字体名无效或超过 31 个 UTF-16 码元');
  }
  b.write(name, 32, 'utf16le');
  return b;
}

function readOptions(header, settings, rows, fileName, append) {
  const w = at => settings.readInt32LE(at);
  const t = at => w(settings.length - 52 + at);
  const styles = {};
  rows.forEach(({ style, font }, i) => {
    const cell = readStyle(style, font);
    if (Object.keys(cell).length) styles[i] = cell;
  });
  return {
    dpi: header.readUInt32LE(4), enable: w(8), stopOnError: w(12), oneBased: w(16),
    minPosition: w(24) & 1, placement: Object.fromEntries(WP.map((k, i) => [k, w(28 + i * 4)])),
    mode: w(64), hideNames: w(68), perColumn: w(76),
    widths: Array.from({ length: w(72) }, (_, i) => w(80 + i * 4)),
    displayAddr: t(8), focusRow: t(12), focusCol: t(16),
    log: { ...Object.fromEntries(LOG.map((k, i) => [k, t(20 + 4 * i)])), FileName: fileName, Append: append },
    styles,
  };
}

function writeSettings(m, layout, opts, log) {
  const { columns, rows, mode } = layout;
  const sameRows = opts.perColumn === rows;
  const sameGrid = sameRows && opts.widths?.length === columns;
  const widths = Array.from({ length: columns }, (_, i) =>
    (sameRows ? opts.widths?.[i] : undefined) ?? (i === 1 ? 1080 : 1040));
  const placement = WP.map((key, i) => opts.placement?.[key] ?? DEFAULT_WP[i]);
  const originalMode = opts.mode;
  const keepMode = sameGrid && (originalMode === mode || (originalMode === 4 && rows === m.count));
  return ints(m.scanMs, m.unit, opts.enable ?? 1, opts.stopOnError ?? 0, opts.oneBased ?? 0,
    FIXED.placementSize, FIXED.flags | (opts.minPosition === 1 ? 1 : 0), ...placement,
    keepMode ? originalMode : mode, opts.hideNames ?? 0, columns, rows,
    ...widths, ...Array(rows).fill(FIXED.rowHeight),
    FIXED.scrollV, FIXED.scrollH, opts.displayAddr ?? 0,
    sameGrid ? opts.focusRow ?? 1 : 1, sameGrid ? opts.focusCol ?? 1 : 1,
    ...LOG.map(key => log[key] ?? (key === 'Rate' ? 1 : 0)));
}

module.exports = { ints, COLORS, FONT, WP, LOG, readOptions, writeSettings, writeStyle, writeFont };
