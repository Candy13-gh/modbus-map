(function () {
  'use strict';

  const L = window.Layout;
  const el = (tag, cls) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    return e;
  };

  /* ============================================================
   * 状态
   *  - names：地址 → 名字。所有格子（含被占用的续行）都有自己的名字
   *  - fields：只描述"值怎么解释"（类型、字节序、缩放…），不参与名字
   * ============================================================ */
  const state = {
    device: '',
    base: 0,
    total: 10,
    perColumn: 10,
    fields: [],          // 值定义
    names: new Map(),    // 地址 → 名字
    words: new Map(),    // 地址 → 原始字
    read: new Set(),     // 已读过的地址
    sel: null,           // { c0, c1, r0, r1 }
    anchor: null,
    editing: false,
    fc: 3,
    addressStyle: 'hex', // hex | dec | plc
  };

  const grid = document.getElementById('grid');
  const wrap = document.getElementById('wrap');
  const selInfo = document.getElementById('selInfo');

  let cellIndex = new Map(); // "r:c" → { el, addr, type }
  let valueCells = new Map(); // addr → 数值格元素
  let lastText = new Map();
  const undoStack = []; // 快照栈：{ label, fields, names }
  let model = null;

  let copyTimer = 0;
  let tipTimer = 0;
  let tipEl = null;
  let activeRename = null;

  /* ---------- 基础工具 ---------- */
  function fmtAddress(addr) {
    if (state.addressStyle === 'plc') return String(40001 + addr);
    if (state.addressStyle === 'dec') return String(addr);
    return L.hexAddr(addr);
  }

  function addrRange(field) {
    return field.words > 1
      ? `${fmtAddress(field.offset)}–${fmtAddress(field.offset + field.words - 1)}`
      : fmtAddress(field.offset);
  }

  function statusNote(text) {
    selInfo.textContent = text;
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      selInfo.textContent = '';
    }, 1600);
  }

  /* ---------- 名称：唯一的读写入口 ---------- */
  function nameOf(addr) {
    return state.names.get(addr) || '';
  }

  function setName(addr, text) {
    const old = nameOf(addr);
    if (text) state.names.set(addr, text);
    else state.names.delete(addr);
    markDirty();
    return old;
  }

  /* ---------- 值定义 ---------- */
  function wordAt(addr) {
    return state.words.get(addr) || 0;
  }

  function valueText(addr, field) {
    if (!state.read.has(addr)) return '—';
    if (!field) return String(wordAt(addr));
    const ws = [];
    for (let k = 0; k < field.words; k++) {
      if (!state.read.has(field.offset + k)) return '—';
      ws.push(wordAt(field.offset + k));
    }
    return L.formatValue(field, ws);
  }

  /* ============================================================
   * 模型：把窗口切成 栏 × 行，每格记录地址和种类
   *   kind: 'value'（有数值） | 'cont'（被占用，打斜杠不显示数值）
   * ============================================================ */
  function buildModel() {
    const span = state.total;
    const kind = new Array(span).fill('value');
    const owner = new Array(span).fill(null);
    const warnings = [];

    for (const f of state.fields) {
      const at = f.offset - state.base;
      const w = f.words || 1;
      if (at >= span || at + w <= 0) continue;
      // 只铺窗口内的部分；不做重叠判定，按数组顺序后者覆盖前者
      const from = Math.max(at, 0);
      const to = Math.min(at + w, span);
      for (let i = from; i < to; i++) {
        kind[i] = i === at ? 'value' : 'cont';
        owner[i] = f;
      }
    }

    const columns = [];
    const colCount = Math.ceil(span / state.perColumn);
    for (let c = 0; c < colCount; c++) {
      const rows = [];
      for (let r = 0; r < state.perColumn; r++) {
        const i = c * state.perColumn + r;
        if (i >= span) {
          rows.push({ empty: true });
          continue;
        }
        const addr = state.base + i;
        rows.push({ addr, kind: kind[i], field: owner[i] });
      }
      columns.push({ base: state.base + c * state.perColumn, rows });
    }
    return { columns, warnings };
  }

  /* ============================================================
   * 渲染
   * ============================================================ */
  function build() {
    hideTip();
    model = buildModel();
    grid.innerHTML = '';
    cellIndex = new Map();
    valueCells = new Map();

    const tracks = model.columns.map(col => {
      const wide = col.rows.some(r => L.WORD_TYPES[r.field?.type]?.kind === 'bigint');
      return 'var(--name-w) ' + (wide ? '174px' : 'var(--data-w)');
    });
    grid.style.gridTemplateColumns = '46px ' + tracks.join(' ');
    grid.style.gridTemplateRows = `var(--head-h) repeat(${state.perColumn}, var(--row-h))`;

    const corner = el('div', 'corner hdr');
    corner.style.gridColumn = '1';
    corner.style.gridRow = '1';
    corner.textContent = '地址';
    grid.appendChild(corner);

    model.columns.forEach((col, ci) => {
      const nc = 2 + ci * 2;

      const baseHdr = el('div', 'hdr base' + (ci ? ' col-start' : ''));
      baseHdr.style.gridColumn = String(nc);
      baseHdr.style.gridRow = '1';
      baseHdr.textContent = fmtAddress(col.base);
      grid.appendChild(baseHdr);

      const dataHdr = el('div', 'hdr datahdr');
      dataHdr.style.gridColumn = String(nc + 1);
      dataHdr.style.gridRow = '1';
      grid.appendChild(dataHdr);

      col.rows.forEach((row, ri) => {
        if (row.empty) return;
        const gr = String(ri + 2);

        const off = el('div', 'offs');
        off.style.gridColumn = '1';
        off.style.gridRow = gr;
        off.textContent = '+' + ri;
        grid.appendChild(off);

        // 名称格：所有格子同一套 —— 一个可省略的文本 span
        const nameEl = el('div', 'cell name' + (ci ? ' col-start' : '') + (row.kind === 'cont' ? ' cont' : ''));
        const nm = el('span', 'nm');
        nm.textContent = nameOf(row.addr);
        nameEl.appendChild(nm);
        if (row.kind === 'value' && row.field && row.field.words > 1) {
          const wc = el('i', 'wc');
          wc.textContent = '×' + row.field.words;
          nameEl.appendChild(wc);
        }

        // 数值格：禁用格只打斜杠、不放数值
        const dataEl = el('div', 'cell data' + (row.kind === 'cont' ? ' cont' : ''));
        if (row.kind !== 'cont') {
          row.style = state.mbpOptions?.styles?.[row.addr - state.base];
          const font = row.style?.font;
          if (font) {
            if (typeof font.lfFaceName === 'string' && font.lfFaceName) {
              dataEl.style.fontFamily = CSS.escape(font.lfFaceName) + ', ui-monospace, monospace';
            }
            if (font.lfWeight) dataEl.style.fontWeight = String(font.lfWeight);
            if (font.lfItalic) dataEl.style.fontStyle = 'italic';
            dataEl.style.textDecoration = [font.lfUnderline && 'underline', font.lfStrikeOut && 'line-through']
              .filter(Boolean).join(' ');
          }
        }
        const val = el('span', 'val');
        dataEl.appendChild(val);
        const unitEl = el('span', 'u');
        dataEl.appendChild(unitEl);

        nameEl.style.gridColumn = String(nc);
        dataEl.style.gridColumn = String(nc + 1);
        nameEl.style.gridRow = gr;
        dataEl.style.gridRow = gr;

        nameEl.dataset.r = gr;
        nameEl.dataset.c = String(nc);
        dataEl.dataset.r = gr;
        dataEl.dataset.c = String(nc + 1);

        nameEl.addEventListener('mouseenter', () => scheduleTip(nameEl));
        nameEl.addEventListener('mouseleave', hideTip);
        dataEl.addEventListener('mouseenter', () => scheduleTip(dataEl));
        dataEl.addEventListener('mouseleave', hideTip);

        // 名称格：双击改名（对 value 和 cont 完全一样）
        nameEl.addEventListener('dblclick', (e) => {
          e.preventDefault();
          startRename(nameEl, row.addr);
        });

        // 数值格：双击打开显示格式
        dataEl.addEventListener('dblclick', (e) => {
          e.preventDefault();
          if (window.FormatDialog) window.FormatDialog.open(row.addr);
        });

        grid.appendChild(nameEl);
        grid.appendChild(dataEl);
        cellIndex.set(`${gr}:${nc}`, { el: nameEl, addr: row.addr, type: 'name' });
        cellIndex.set(`${gr}:${nc + 1}`, { el: dataEl, addr: row.addr, type: 'value', cont: row.kind === 'cont' });
        valueCells.set(row.addr, dataEl);
      });
    });

    if (state.sel) {
      state.sel.r0 = Math.min(state.sel.r0, state.perColumn + 1);
      state.sel.r1 = Math.min(state.sel.r1, state.perColumn + 1);
      if (state.sel.r0 > state.sel.r1) state.sel = null;
    }
    paintSelection();
    lastText.clear();
  }

  function render() {
    if (!model) return;
    model.columns.forEach((col) => {
      col.rows.forEach((row) => {
        if (row.empty) return;
        updateValueCell(row);
      });
    });

    if (tipEl) {
      const info = tipInfo(tipEl);
      if (info) paintTip(info);
    }
  }

  function paintMbpColors(node, row, text) {
    const { style, field } = row;
    let rule = '';
    if (field && text !== '—' && (style.conditional1 || style.conditional2)) {
      const words = Array.from({ length: field.words }, (_, i) => wordAt(field.offset + i));
      rule = L.colorRule(style, field, L.decodeRaw(field, words));
    }
    if (row.rule === rule) return;
    row.rule = rule;
    for (const [name, prop] of [['Text', '--mbp-text'], ['Back', '--mbp-back']]) {
      const c = style[name + rule] ?? style[name];
      if (Number.isInteger(c) && c >= 0 && c <= 0xffffff) {
        node.style.setProperty(prop, `rgb(${c & 255}, ${c >> 8 & 255}, ${c >> 16 & 255})`);
      } else node.style.removeProperty(prop);
    }
  }

  function updateValueCell(row) {
    const node = valueCells.get(row.addr);
    if (!node) return;
    const val = node.querySelector('.val');
    const unit = node.querySelector('.u');

    const text = row.kind === 'cont' ? '' : valueText(row.addr, row.field);
    if (row.style) paintMbpColors(node, row, text);
    const prev = lastText.get(row.addr);
    if (prev === text) return;
    lastText.set(row.addr, text);

    // 只有"原来有值、现在变成另一个值"才闪；初次填充、断开变 —、粘贴重建都不闪
    const shouldFlash = prev !== undefined && prev !== '—' && text !== '—' && text !== '';

    val.textContent = text;
    val.classList.toggle('unread', text === '—');
    // 没值的时候不显示单位
    const showUnit = text !== '—' && text !== '' && row.field && row.field.unit;
    unit.textContent = showUnit ? row.field.unit : '';
    if (shouldFlash) flash(node);
  }

  function flash(node) {
    node.classList.remove('flash');
    void node.offsetWidth;
    node.classList.add('flash');
  }

  /* ============================================================
   * 选区
   * ============================================================ */
  function selRect(a, b) {
    return {
      c0: Math.min(a.c, b.c),
      c1: Math.max(a.c, b.c),
      r0: Math.min(a.r, b.r),
      r1: Math.max(a.r, b.r),
    };
  }

  function paintSelection() {
    cellIndex.forEach((v) => v.el.classList.remove('sel'));
    if (!state.sel) return;
    for (let r = state.sel.r0; r <= state.sel.r1; r++) {
      for (let c = state.sel.c0; c <= state.sel.c1; c++) {
        const v = cellIndex.get(`${r}:${c}`);
        if (v) v.el.classList.add('sel');
      }
    }
  }

  function setSel(rect) {
    state.sel = rect;
    paintSelection();
    syncCaptureMode();
  }

  function syncCaptureMode() {
    if (!window.api || !window.api.ui) return;
    const a = document.activeElement;
    const inField = a && /INPUT|TEXTAREA|SELECT/.test(a.tagName);
    window.api.ui.setCaptureMode(!!state.sel && !inField && !state.editing);
  }

  function selectAll() {
    let maxC = 2;
    let maxR = 2;
    cellIndex.forEach((v) => {
      maxC = Math.max(maxC, v.el.dataset.c | 0);
      maxR = Math.max(maxR, v.el.dataset.r | 0);
    });
    setSel({ c0: 2, c1: maxC, r0: 2, r1: maxR });
  }

  /* ---------- 键盘导航 ---------- */
  function maxGridCol() {
    return 1 + 2 * Math.max(1, Math.ceil(state.total / state.perColumn));
  }

  function selectCellAt(c, r) {
    state.anchor = { c, r };
    setSel({ c0: c, r0: r, c1: c, r1: r });
    const entry = cellIndex.get(`${r}:${c}`);
    if (entry && entry.el) entry.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function moveCursor(dc, dr) {
    const minC = 2;
    const maxC = maxGridCol();
    const minR = 2;
    const maxR = 1 + state.perColumn;

    if (!state.sel) {
      for (let r = minR; r <= maxR; r++) {
        if (cellIndex.has(`${r}:${minC}`)) {
          selectCellAt(minC, r);
          return;
        }
      }
      return;
    }

    let c = state.sel.c1;
    let r = state.sel.r1;
    for (let i = 0; i < 600; i++) {
      c += dc;
      r += dr;
      if (c < minC || c > maxC || r < minR || r > maxR) return;
      if (cellIndex.has(`${r}:${c}`)) {
        selectCellAt(c, r);
        return;
      }
    }
  }

  function renameAtCursor() {
    if (!state.sel) return;
    const r = state.sel.r1;
    let c = state.sel.c1;
    let entry = cellIndex.get(`${r}:${c}`);
    if (entry && entry.type === 'value') {
      c -= 1; // 数值格：改它左边那格的名字
      entry = cellIndex.get(`${r}:${c}`);
    }
    if (entry && entry.type === 'name') startRename(entry.el, entry.addr);
  }

  function onGridKey(e) {
    if (state.editing || titleEditing) return;
    if (!document.getElementById('fmtSheet').hidden) return;
    if (!document.getElementById('sheet').hidden) return;
    const tag = ((e.target && e.target.tagName) || '').toLowerCase();
    if (tag === 'input' || tag === 'select' || tag === 'textarea') return;

    const step = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    }[e.key];

    if (step) {
      e.preventDefault();
      moveCursor(step[0], step[1]);
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      moveCursor(e.shiftKey ? -1 : 1, 0);
      return;
    }
    if (e.key === 'F2') {
      e.preventDefault();
      renameAtCursor();
      return;
    }
    if (e.key === 'Escape' && state.sel) {
      state.sel = null;
      state.anchor = null;
      paintSelection();
      syncCaptureMode();
    }
  }

  function onPointerDown(e) {
    // 点的是正在改名的输入框：交给浏览器处理光标，别抢
    if (activeRename && activeRename.el.contains(e.target)) return;

    // 标题正在改名时点了表格：先提交标题
    if (activeTitleEdit) activeTitleEdit.finish(true);

    const cellEl = e.target.closest && e.target.closest('.cell');
    if (!cellEl) return;
    const c = Number(cellEl.dataset.c);
    const r = Number(cellEl.dataset.r);
    if (Number.isNaN(c) || Number.isNaN(r)) return;

    if (activeRename && !activeRename.el.contains(e.target)) activeRename.finish(true);

    if (e.shiftKey && state.sel) {
      state.anchor = { c: state.sel.c0, r: state.sel.r0 };
      setSel(selRect(state.anchor, { c, r }));
    } else {
      state.anchor = { c, r };
      setSel(selRect(state.anchor, state.anchor));
    }
    e.preventDefault();
  }

  function onPointerMove(e) {
    if (!state.anchor) return;
    const cellEl = e.target && e.target.closest ? e.target.closest('.cell') : null;
    if (!cellEl) return;
    const c = Number(cellEl.dataset.c);
    const r = Number(cellEl.dataset.r);
    if (Number.isNaN(c) || Number.isNaN(r)) return;
    setSel(selRect(state.anchor, { c, r }));
  }

  /* ============================================================
   * 复制 / 粘贴：所有文本格一视同仁
   * ============================================================ */
  function cellText(entry) {
    if (!entry) return '';
    if (entry.type === 'name') return nameOf(entry.addr);
    if (entry.cont) return '';
    const row = findRow(entry.addr);
    return row ? valueText(entry.addr, row.field) : '';
  }

  function findRow(addr) {
    if (!model) return null;
    for (const col of model.columns) {
      for (const row of col.rows) if (!row.empty && row.addr === addr) return row;
    }
    return null;
  }

  function copySelection() {
    if (!state.sel) return;
    const lines = [];
    for (let r = state.sel.r0; r <= state.sel.r1; r++) {
      const cols = [];
      for (let c = state.sel.c0; c <= state.sel.c1; c++) cols.push(cellText(cellIndex.get(`${r}:${c}`)));
      lines.push(cols.join('\t'));
    }
    const text = lines.join('\n');
    if (window.api && window.api.clipboard) window.api.clipboard.write(text).catch(() => {});
    statusNote(`已复制 ${state.sel.r1 - state.sel.r0 + 1} × ${state.sel.c1 - state.sel.c0 + 1} 格`);
  }

  function pasteTargets() {
    const out = [];
    if (!state.sel) return out;
    const single = state.sel.c0 === state.sel.c1 && state.sel.r0 === state.sel.r1;
    if (single) {
      for (let r = state.sel.r0; r <= state.perColumn + 1; r++) {
        const v = cellIndex.get(`${r}:${state.sel.c0}`);
        if (v && v.type === 'name') out.push(v);
      }
    } else {
      for (let r = state.sel.r0; r <= state.sel.r1; r++) {
        for (let c = state.sel.c0; c <= state.sel.c1; c++) {
          const v = cellIndex.get(`${r}:${c}`);
          if (v && v.type === 'name') out.push(v);
        }
      }
    }
    return out;
  }

  /** 改动前存一份快照，撤销时整份还原 */
  function pushUndo(label) {
    undoStack.push({
      label,
      device: state.device,
      fields: JSON.parse(JSON.stringify(state.fields)),
      names: new Map(state.names),
    });
    if (undoStack.length > 50) undoStack.shift();
  }

  async function pasteSelection() {
    if (!state.sel) return;
    let text = '';
    try {
      text = await window.api.clipboard.read();
    } catch (_) {
      return;
    }

    const targets = pasteTargets();
    if (!targets.length) {
      statusNote('这里没有名称格');
      return;
    }

    const lines = String(text)
      .replace(/\r/g, '')
      .split('\n')
      .map((line) => line.split('\t')[0].trim());
    if (lines.length > targets.length && lines[lines.length - 1] === '') lines.pop();

    pushUndo('粘贴');
    let n = 0;
    for (const t of targets) {
      if (n >= lines.length) break;
      setName(t.addr, lines[n]);
      n++;
    }

    build();
    render();
    statusNote(`已粘贴 ${n} 个名字`);
  }

  function undoLast() {
    const snap = undoStack.pop();
    if (!snap) {
      statusNote('没有可撤销的操作');
      return;
    }
    state.fields = JSON.parse(JSON.stringify(snap.fields));
    state.names = new Map(snap.names);
    state.device = snap.device;
    syncInfo();
    markDirty();
    build();
    render();
    statusNote(`已撤销：${snap.label}`);
  }

  /* ============================================================
   * 改名：所有名称格同一套
   * ============================================================ */
  function startRename(nameEl, addr) {
    if (nameEl.querySelector('input')) return;
    const oldName = nameOf(addr);
    state.editing = true;
    hideTip();
    syncCaptureMode();

    const input = el('input');
    input.className = 'name-edit';
    input.value = oldName;
    input.spellcheck = false;
    nameEl.textContent = '';
    nameEl.appendChild(input);
    input.focus();
    input.select();

    let done = false;
    let composing = false;

    const finish = (commit) => {
      if (done) return;
      done = true;
      state.editing = false;
      if (activeRename && activeRename.el === nameEl) activeRename = null;
      if (commit) {
        const name = input.value.trim();
        if (name !== oldName) {
          pushUndo('改名');
          setName(addr, name);
        }
      }
      build();
      render();
      syncCaptureMode();
    };

    input.addEventListener('compositionstart', () => { composing = true; });
    input.addEventListener('compositionend', () => { composing = false; });
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (composing || e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));

    activeRename = { el: nameEl, finish };
  }

  /* ============================================================
   * 悬停提示
   * ============================================================ */
  const tip = el('div', 'tip');
  document.body.appendChild(tip);

  function hideTip() {
    clearTimeout(tipTimer);
    tipEl = null;
    tip.classList.remove('on');
  }

  function tipInfo(cellEl) {
    const entry = [...cellIndex.values()].find((v) => v.el === cellEl);
    if (!entry) return null;

    const row = findRow(entry.addr);
    const own = nameOf(entry.addr);

    // 禁用格不弹提示
    if (row && row.kind === 'cont') return null;

    if (entry.type === 'name') {
      return { a: fmtAddress(entry.addr), t: own || '(未命名)' };
    }

    const f = row ? row.field : null;
    return {
      a: f ? addrRange(f) : fmtAddress(entry.addr),
      t: own || '(未命名)',
      v: valueText(entry.addr, f) + (f && f.unit ? ' ' + f.unit : ''),
    };
  }

  function paintTip(info) {
    tip.textContent = '';
    const a = el('span', 'a');
    a.textContent = info.a;
    const t = el('span', 't');
    t.textContent = info.t;
    tip.append(a, t);
    if (info.v) {
      const v = el('span', 'v');
      v.textContent = '= ' + info.v;
      tip.appendChild(v);
    }
  }

  function placeTip(rect) {
    const pad = 8;
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    let left = rect.left + 16;
    let top = rect.bottom + 7;
    if (left + w > window.innerWidth - pad) left = Math.max(pad, rect.right - w);
    if (top + h > window.innerHeight - pad) top = rect.top - h - 7;
    tip.style.left = left + 'px';
    tip.style.top = top + 'px';
  }

  function scheduleTip(cellEl) {
    if (state.editing) return;
    clearTimeout(tipTimer);
    tip.classList.remove('on');
    tipEl = cellEl;
    tipTimer = setTimeout(() => {
      if (tipEl !== cellEl) return;
      const info = tipInfo(cellEl);
      if (!info) return;
      paintTip(info);
      tip.classList.add('on');
      placeTip(cellEl.getBoundingClientRect());
    }, 500);
  }

  /* ============================================================
   * 头部信息 / 持久化
   * ============================================================ */
  function syncInfo() {
    if (!titleEditing) document.getElementById('deviceName').textContent = state.device;
  }

  const { markDirty, updateDocChrome, saveConfig, loadConfig, exportMbp, applyConfig } =
    window.createDocuments(state, statusNote, () => {
      undoStack.length = 0;
      setSel(null);
      window.FormatDialog?.close();
      state.words.clear();
      state.read.clear();
    });

  function redraw() {
    build();
    render();
    syncInfo();
  }

  /* ============================================================
   * 对外接口
   * ============================================================ */
  window.App = {
    get totalReg() {
      return state.total;
    },
    get baseAddr() {
      return state.base;
    },
    get perColumn() {
      return state.perColumn;
    },
    applyLayout(o) {
      window.FormatDialog?.close();
      if (Number.isFinite(o.fc)) state.fc = Math.round(o.fc);
      if (Number.isFinite(o.base)) {
        const next = Math.max(0, Math.round(o.base));
        const delta = next - state.base;
        if (delta !== 0) {
          // 点表是相对窗口的：起点变了，字段和名字整体平移
          undoStack.length = 0;
          state.base = next;
          for (const f of state.fields) f.offset += delta;
          const moved = new Map();
          for (const [addr, name] of state.names) moved.set(addr + delta, name);
          state.names = moved;
          state.words.clear();
          state.read.clear();
        }
      }
      if (Number.isFinite(o.total)) state.total = Math.min(125, Math.max(1, Math.round(o.total)));
      if (Number.isFinite(o.perColumn)) state.perColumn = Math.max(1, Math.round(o.perColumn));
      if (['hex', 'dec', 'plc'].includes(o.addressing)) state.addressStyle = o.addressing;
      redraw();
    },
    applyWords(start, values) {
      if (!Array.isArray(values)) return;
      for (let i = 0; i < values.length; i++) {
        state.words.set(start + i, values[i] & 0xffff);
        state.read.add(start + i);
      }
      render();
    },
    seedWords(map) {
      for (const [addr, value] of map) {
        state.words.set(addr, value & 0xffff);
        state.read.add(addr);
      }
    },
    resetValues() {
      state.words.clear();
      state.read.clear();
      render();
    },
    redraw,
    state,
    undo: undoLast,
    saveConfig,
    loadConfig,
    markDirty,
    applyConfig,
    engineConnected: false,
    setEngineConnected(v) {
      if (window.App.engineConnected === !!v) return;
      window.App.engineConnected = !!v;
      window.FormatDialog?.refresh();
    },
    /** 当前值：始终按点表里的格式显示，不受写入窗口临时选的类型影响 */
    currentValue(addr) {
      const row = findRow(addr);
      const text = valueText(addr, row ? row.field : null);
      return text === '—' ? null : text;
    },

    /** 按当前地址风格格式化（hex / dec / plc） */
    formatAddress(addr) {
      return fmtAddress(addr);
    },
    addressLabel(start, words) {
      const w = words || 1;
      return w > 1 ? `${fmtAddress(start)}–${fmtAddress(start + w - 1)}` : fmtAddress(start);
    },
    writeRegisters(start, values) {
      if (!window.api || !window.api.engine) return Promise.resolve({ ok: false, error: '不可用' });
      return window.api.engine.write({ start, values, session: window.App.session });
    },

    /** 返回覆盖某地址的字段（含续行），没有则 null */
    fieldAt(addr) {
      return (
        state.fields.findLast((f) => addr >= f.offset && addr < f.offset + (f.words || 1)) || null
      );
    },

    /** 写入显示格式：没有字段就新建一条 */
    setFieldFormat(addr, patch) {
      pushUndo('改格式');
      let f = window.App.fieldAt(addr);
      if (!f) {
        f = { id: 'f' + addr.toString(16), offset: addr, words: 1, type: 'uint16', access: 'rw' };
        state.fields.push(f);
      }
      Object.assign(f, patch);

      // 刚编辑过的字段排到最后：重叠时由它盖住别的字段
      const idx = state.fields.indexOf(f);
      if (idx >= 0 && idx !== state.fields.length - 1) {
        state.fields.splice(idx, 1);
        state.fields.push(f);
      }

      markDirty();
      build();
      render();
      syncInfo();
    },
  };

  /* ============================================================
   * 启动
   * ============================================================ */
  let titleEditing = false;
  let activeTitleEdit = null; // { finish } —— 点表格时先收尾标题编辑

  /** 双击标题栏的设备名就地改名 */
  function startTitleRename(el) {
    if (titleEditing) return;
    titleEditing = true;
    const old = state.device;

    const input = document.createElement('input');
    input.className = 'title-edit';
    input.value = old;
    input.spellcheck = false;
    el.textContent = '';
    el.appendChild(input);
    input.focus();
    input.select();

    let done = false;
    const finish = (commit) => {
      if (done) return;
      done = true;
      titleEditing = false;
      if (activeTitleEdit && activeTitleEdit.el === el) activeTitleEdit = null;
      const v = input.value.trim();
      if (commit && v && v !== old) {
        pushUndo('改设备名');
        state.device = v;
        markDirty();
      }
      syncInfo();
    };

    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));

    activeTitleEdit = { el, finish };
  }

  /** 拖入 JSON 或 Modbus Poll 配置文件 */
  function bindDrop() {
    let depth = 0;

    window.addEventListener('dragenter', (e) => {
      e.preventDefault();
      depth++;
      document.body.classList.add('dropping');
    });
    window.addEventListener('dragover', (e) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    });
    window.addEventListener('dragleave', (e) => {
      e.preventDefault();
      depth = Math.max(0, depth - 1);
      if (!depth) document.body.classList.remove('dropping');
    });
    window.addEventListener('drop', async (e) => {
      e.preventDefault();
      depth = 0;
      document.body.classList.remove('dropping');

      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (!file) return;
      if (!/\.(json|mbp)$/i.test(file.name)) {
        statusNote(`支持 JSON 和 MBP 配置：${file.name}`);
        return;
      }
      await loadConfig(file);
    });
  }

  function init() {
    state.device = window.DEFAULT_TABLE.device;

    // 2. 窗口参数（可被 URL 覆盖，调试用）
    const q = new URLSearchParams(location.search);
    const qn = Number(q.get('n'));
    const qm = Number(q.get('m'));
    const qb = Number(q.get('b'));
    if (Number.isFinite(qn) && qn >= 1) state.perColumn = Math.round(qn);
    if (Number.isFinite(qm) && qm >= 1) state.total = Math.min(125, Math.round(qm));
    if (Number.isFinite(qb) && qb >= 0) state.base = Math.round(qb);

    document.getElementById('deviceName').textContent = state.device;

    // 3. 事件
    grid.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('pointermove', onPointerMove);
    document.addEventListener('pointerup', () => { state.anchor = null; });
    document.addEventListener('pointercancel', () => { state.anchor = null; });
    document.addEventListener('pointerdown', (e) => {
      const t = e.target;
      if (t.closest && (t.closest('.cell') || t.closest('.sheet'))) return;
      setSel(null);
    });
    document.addEventListener('focusin', syncCaptureMode);
    document.addEventListener('focusout', syncCaptureMode);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && state.sel && !state.editing) setSel(null);
    });
    wrap.addEventListener('scroll', hideTip, { passive: true });
    window.addEventListener('mousedown', hideTip);

    document.addEventListener('keydown', onGridKey);

    document.getElementById('deviceName').addEventListener('dblclick', (e) => {
      e.preventDefault();
      startTitleRename(e.currentTarget);
    });
    bindDrop();
    updateDocChrome();

    if (window.api && window.api.onFileMenu) {
      window.api.onFileMenu((action) => {
        if (action === 'open') loadConfig();
        else if (action === 'save') saveConfig(false);
        else if (action === 'saveAs') saveConfig(true);
        else if (action === 'exportMbp') exportMbp();
      });
    }
    document.getElementById('btnSaveCfg').addEventListener('click', () => saveConfig(false));
    document.getElementById('btnSaveAsCfg').addEventListener('click', () => saveConfig(true));
    document.getElementById('btnExportMbp').addEventListener('click', exportMbp);
    document.getElementById('btnLoadCfg').addEventListener('click', () => loadConfig());

    if (window.api && window.api.ui) {
      window.api.ui.onShortcut((k) => {
        if (k === 'c') copySelection();
        else if (k === 'v') pasteSelection();
        else if (k === 'z') undoLast();
        else if (k === 'a') selectAll();
      });
    }

    // 起点没有任何数据，连上以后才会填
    redraw();
  }

  init();
})();
