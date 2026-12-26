(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);

  const TYPE_WORDS = {
    uint16: 1,
    int16: 1,
    uint32: 2,
    int32: 2,
    int64: 4,
    uint64: 4,
    float32: 2,
    float64: 4,
    bin16: 1,
    hex16: 1,
    hex32: 2,
    ascii: 2,
  };

  let editingAddr = null;
  let pending = false;
  let dialogId = 0;
  let closeTimer;

  function open(addr) {
    const app = window.App;
    if (!app) return;
    clearTimeout(closeTimer);
    dialogId++;
    editingAddr = addr;

    const field = app.fieldAt(addr);

    // 地址跟随表格的地址风格（hex / dec / plc）
    const fStart = field ? field.offset : addr;
    const fWords = field ? field.words || 1 : 1;
    $('fmtAddr').textContent = app.addressLabel(fStart, fWords);
    $('wrAddr').textContent = $('fmtAddr').textContent;
    const initial = field?.type === 'raw' ? 'hex16' : field?.type || 'uint16';
    $('fmtType').value = initial;
    const order = field?.byteOrder || 'ABCD';
    $('fmtOrder').value = ({ GHEFCDAB: 'CDAB', HGFEDCBA: 'DCBA' })[order] || order;
    $('fmtWords').value = String(field ? field.words : 1);
    $('fmtUnit').value = (field && field.unit) || '';
    $('fmtMsg').textContent = '';

    syncFields();
    $('wrTypeSel').value = initial;

    // 输入框只在这里取一次快照，之后不再跟随
    const snap = app.currentValue(addr);
    $('wrValue').value = snap === null ? '' : String(snap);

    $('fmtSheet').classList.remove('closing');
    $('fmtMask').classList.remove('closing');
    $('fmtMask').hidden = false;
    $('fmtSheet').hidden = false;

    // 打开时直接定好内容，不做高度过渡（否则入场动画会跟高度动画一起触发重排）
    $('fmtSheet').style.height = '';
    $('fmtSheet').style.transition = '';
    selectTab('write', false);
    $('wrValue').focus();
  }

  let sizeTimer = null;

  /** 两个页签内容高度不同，切换时把高度过渡过去，别硬跳 */
  function animateSize(el, from, to) {
    el.style.height = from + 'px';
    el.style.transition = 'height .18s cubic-bezier(.2, .8, .2, 1)';
    void el.offsetHeight; // 强制回流，让起始高度生效
    el.style.height = to + 'px';

    clearTimeout(sizeTimer);
    sizeTimer = setTimeout(() => {
      el.style.height = '';
      el.style.transition = '';
    }, 200);
  }

  function selectTab(name, animate) {
    const sheet = $('fmtSheet');
    // 只有用户主动切页签才做高度过渡；打开窗口时不量高度，避免和入场动画抢布局
    const visible = !sheet.hidden && animate !== false && !sheet.classList.contains('closing');
    const from = visible ? sheet.offsetHeight : 0;

    document.querySelectorAll('#fmtTabs .tab-btn').forEach((b) => {
      b.classList.toggle('on', b.dataset.tab === name);
    });
    $('fmtWriteBtn').hidden = name !== 'write';
    // 切回写入页时按当前字段重新算地址/类型
    if (name === 'write' && editingAddr !== null && window.App) {
      syncWritePane();
    } else {
      $('fmtMsg').textContent = '';
    }
    document.querySelectorAll('#fmtSheet .tab-pane').forEach((p) => {
      p.hidden = p.dataset.pane !== name;
    });
    $('fmtSave').hidden = name !== 'format';

    if (visible) {
      const to = sheet.offsetHeight;
      if (from && to && from !== to) animateSize(sheet, from, to);
    }
  }


  function isHexType(type) {
    return type === 'hex16' || type === 'hex32';
  }

  /** 写入用的临时字段：类型可以临时换，不改点表 */
  function writeField(addr, type) {
    const field = window.App.fieldAt(addr);
    const bytes = (window.Layout.WORD_TYPES[type] || {}).bytes || 2;
    const words = type === 'ascii' ? (field ? field.words || 1 : 1) : Math.max(1, bytes / 2);
    return {
      type,
      words,
      byteOrder: field ? field.byteOrder : undefined,
      offset: field ? field.offset : addr,
      unit: field ? field.unit : null,
    };
  }

  function syncWritePane() {
    if (editingAddr === null) return;
    const app = window.App;
    const { offset, words } = writeField(editingAddr, $('wrTypeSel').value);
    $('wrAddr').textContent = app.addressLabel(offset, words);
    let error = '';
    try {
      const { fc, base, total, fields } = app.state;
      window.Validation.checkWrite({ fc, start: base, count: total }, offset, words, fields);
      if (!app.engineConnected) error = '未连接，无法写入';
    } catch (e) {
      error = e.message;
    }
    $('fmtWriteBtn').disabled = pending || !!error;
    $('wrTypeSel').disabled = pending;
    $('wrValue').disabled = pending;
    if (!$('fmtWriteBtn').hidden) $('fmtMsg').textContent = pending ? '写入中…' : error;
    return !pending && !error;
  }

  function close() {
    const sheet = $('fmtSheet');
    dialogId++;
    editingAddr = null;
    if (sheet.hidden) return;
    sheet.classList.add('closing');
    $('fmtMask').classList.add('closing');
    closeTimer = setTimeout(() => {
      sheet.classList.remove('closing');
      $('fmtMask').classList.remove('closing');
      $('fmtMask').hidden = true;
      sheet.hidden = true;
    }, 120);
  }

  /** 根据类型决定字节序/格数/显示这些项是否可用 */
  function syncFields() {
    const type = $('fmtType').value;
    const words = TYPE_WORDS[type] || 1;

    if (type !== 'ascii') $('fmtWords').value = String(words);
    $('fmtWords').disabled = type !== 'ascii';

    const multi = Number($('fmtWords').value) > 1;
    const orderFixed = !multi || type === 'ascii';
    $('fmtOrder').disabled = orderFixed;
    if (orderFixed) $('fmtOrder').value = 'ABCD'; // 16 位没有字节序，固定回默认

    // 十六进制和字符串没有物理单位可言
    const noUnit = type === 'bin16' || type === 'hex16' || type === 'hex32' || type === 'ascii';
    $('fmtUnit').disabled = noUnit;
    if (noUnit) $('fmtUnit').value = '';
  }

  function save() {
    const app = window.App;
    if (!app || editingAddr === null) return;

    const type = $('fmtType').value;
    let words = Number($('fmtWords').value);

    if (!Number.isInteger(words) || words < 1) {
      $('fmtMsg').textContent = '占用格数要填一个正整数';
      return;
    }

    const field = app.fieldAt(editingAddr);
    const newStart = field && editingAddr !== field.offset ? field.offset : editingAddr;

    // 只按协议上限卡：Modbus 单帧最多读 125 个寄存器
    if (words > 125) {
      $('fmtMsg').textContent = '最多 125 格（Modbus 单帧上限）';
      return;
    }

    const patch = { type, words };
    // 16 位/ASCII 没有字节序，存成默认值，免得留下上一次的旧设置
    patch.byteOrder = words > 1 && type !== 'ascii' ? $('fmtOrder').value : 'ABCD';

    const noUnit = type === 'bin16' || type === 'hex16' || type === 'hex32' || type === 'ascii';
    patch.unit = noUnit ? null : $('fmtUnit').value.trim() || null;

    app.setFieldFormat(newStart, patch);
    close();
  }

  async function write() {
    if ($('fmtWriteBtn').hidden || !syncWritePane()) return;
    const app = window.App;
    const id = dialogId;
    const session = app.session;
    const type = $('wrTypeSel').value;
    const tmp = writeField(editingAddr, type);
    const start = tmp.offset;
    const words = tmp.words;

    const raw = $('wrValue').value;
    if (raw.trim() === '') {
      $('fmtMsg').textContent = '请输入要写入的值';
      return;
    }

    let values;
    try {
      values = encodeInput(raw, tmp, words, type);
    } catch (e) {
      $('fmtMsg').textContent = e.message;
      return;
    }

    pending = true;
    syncWritePane();
    let result;
    try {
      result = await app.writeRegisters(start, values);
    } catch (e) {
      result = { ok: false, error: String(e.message || e) };
    } finally {
      pending = false;
      syncWritePane();
    }
    if (dialogId !== id || session !== app.session || $('fmtWriteBtn').hidden) return;
    // 显示值以轮询读回为准，不用请求值覆盖设备数据。
    $('fmtMsg').textContent = result.ok ? '写入已确认' : result.error;
    if (result.ok) {
      $('wrValue').focus();
      $('wrValue').select();
    }
  }

  function encodeInput(raw, field, words, type) {
    const L = window.Layout;
    if (type === 'ascii') {
      if (/[^\x00-\x7f]/.test(raw)) throw new Error('只能写入 ASCII 字符');
      if (String(raw).length > words * 2) throw new Error(`最多 ${words * 2} 个字符`);
      const text = String(raw).padEnd(words * 2, '\0');
      const out = [];
      for (let i = 0; i < words; i++) {
        const hi = text.charCodeAt(i * 2) & 0xff;
        const lo = text.charCodeAt(i * 2 + 1) & 0xff;
        out.push((hi << 8) | lo);
      }
      return out;
    }
    const t = String(raw).trim();
    let num;

    if (type === 'int64' || type === 'uint64') {
      if (!/^(?:[+-]?\d+|0x[0-9a-f]+)$/i.test(t) || t.length > 64) throw new Error('请填写十进制或 0x 开头的 64 位整数');
      return L.encodeValue(field, BigInt(t));
    }
    if (type === 'bin16') {
      const body = t.replace(/^0b/i, '');
      if (!/^[01]{1,16}$/.test(body)) throw new Error('二进制只能填写 1 到 16 个 0 或 1');
      num = parseInt(body, 2);
    } else if (isHexType(type)) {
      // hex 类型只收十六进制
      const body = t.toLowerCase().startsWith('0x') ? t.slice(2) : t;
      if (!/^[0-9a-fA-F]+$/.test(body)) throw new Error('十六进制只能填 0-9 和 A-F');
      num = parseInt(body, 16);
    } else {
      if (!/^(?:0x[0-9a-f]+|[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)$/i.test(t)) throw new Error('不是有效数字');
      num = Number(t);
    }

    if (!Number.isFinite(num)) throw new Error('不是有效数字');

    const err = L.checkValue(type, num);
    if (err) throw new Error(err);

    return L.encodeValue(field, num);
  }

  function bind() {
    $('fmtClose').addEventListener('click', close);
    $('fmtCancel').addEventListener('click', close);
    $('fmtMask').addEventListener('click', close);
    $('fmtSave').addEventListener('click', save);
    $('fmtType').addEventListener('change', syncFields);
    $('wrTypeSel').addEventListener('change', syncWritePane);
    $('fmtWriteBtn').addEventListener('click', write);
    $('wrValue').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        if (!e.repeat) write();
      }
    });
    document.querySelectorAll('#fmtTabs .tab-btn').forEach((b) => {
      b.addEventListener('click', () => selectTab(b.dataset.tab));
    });
    $('fmtWords').addEventListener('input', syncFields);
    // 只有写入页支持回车提交
    $('fmtSheet').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
      if (e.target.id === 'wrValue') return; // 输入框自己有处理
      const onWrite = document.querySelector('#fmtTabs .tab-btn.on').dataset.tab === 'write';
      if (!onWrite) return;
      const tag = (e.target.tagName || '').toLowerCase();
      if (tag !== 'input' && tag !== 'select') return;
      e.preventDefault();
      if (!e.repeat) write();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !$('fmtSheet').hidden) close();
    });
  }

  window.FormatDialog = { open, close, refresh: syncWritePane };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();
})();
