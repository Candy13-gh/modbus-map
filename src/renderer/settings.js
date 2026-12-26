(function () {
  'use strict';

  const api = window.api;
  const $ = (id) => document.getElementById(id);
  const App = () => window.App;

  let cfg = null;
  let connected = false;
  let connType = 'rtu';
  let addrStyle = 'hex'; // hex | dec | plc —— 由起始地址写法 + 地址基准决定

  const fmtAddr = (v) =>
    '0x' + (v >>> 0).toString(16).toUpperCase().padStart(4, '0');

  /** 当前表单里"正在生效"的显示风格 */
  function formStyle() {
    if ($('mbAddrBase').value === 'plc') return 'plc';
    return String($('mbStart').value || '').trim().toLowerCase().startsWith('0x') ? 'hex' : 'dec';
  }

  function parseStart(text, style) {
    const t = String(text == null ? '' : text).trim().toLowerCase();
    if ((style || formStyle()) === 'plc') {
      return /^\d+$/.test(t) && Number(t) >= 40001 ? Number(t) - 40001 : NaN;
    }
    return /^(?:0x[0-9a-f]+|\d+)$/.test(t) ? Number(t) : NaN;
  }

  /** 协议地址 → 按指定（或当前表单）风格显示 */
  function dispAddr(proto, style) {
    const s = style || formStyle();
    if (s === 'plc') return String(window.Layout.protocolToPlc(proto));
    if (s === 'dec') return String(proto);
    return fmtAddr(proto);
  }

  // ---------- 面板开合 ----------
  function openSheet(tab) {
    if (cfg) applyToForm(cfg);
    $('sheet').classList.remove('closing');
    $('sheetMask').classList.remove('closing');
    $('sheetMask').hidden = false;
    $('sheet').hidden = false;
    if (tab) selectTab(tab);
    $('sheetMsg').textContent = window.Validation.offlineReason(cfg.modbus);
  }

  function closeSheet() {
    const sheet = $('sheet');
    if (sheet.hidden) return;
    sheet.classList.add('closing');
    $('sheetMask').classList.add('closing');
    setTimeout(() => {
      sheet.classList.remove('closing');
      $('sheetMask').classList.remove('closing');
      $('sheetMask').hidden = true;
      sheet.hidden = true;
    }, 120);
  }

  let sheetKind = 'conn';

  function selectTab(name) {
    sheetKind = name;
    const isModbus = name === 'modbus';
    $('sheetTitle').textContent = isModbus ? 'Modbus 设置' : '连接设置';
    $('connTabs').hidden = isModbus;
    document.querySelectorAll('#sheet .tab-pane').forEach((p) => {
      p.hidden = p.dataset.pane !== name;
    });
  }

  let sizeTimer = null;

  /** 两个分组的行数不同，切换时把面板高度过渡过去 */
  function animateSize(el, from, to) {
    el.style.height = from + 'px';
    el.style.transition = 'height .18s cubic-bezier(.2, .8, .2, 1)';
    void el.offsetHeight;
    el.style.height = to + 'px';
    clearTimeout(sizeTimer);
    sizeTimer = setTimeout(() => {
      el.style.height = '';
      el.style.transition = '';
    }, 200);
  }

  function setType(type) {
    const sheet = $('sheet');
    const visible = !sheet.hidden && !sheet.classList.contains('closing');
    const from = visible ? sheet.offsetHeight : 0;

    connType = type;
    document.querySelectorAll('#connTabs .tab-btn').forEach((b) => {
      b.classList.toggle('on', b.dataset.v === type);
    });
    document.querySelectorAll('[data-group]').forEach((g) => {
      g.hidden = g.dataset.group !== type;
    });

    if (visible) {
      const to = sheet.offsetHeight;
      if (from && to && from !== to) animateSize(sheet, from, to);
    }
  }

  // ---------- 表单 ----------
  function applyToForm(c) {
    setType(c.connection.type);
    $('tcpHost').value = c.connection.tcp.host;
    $('tcpPort').value = c.connection.tcp.port;

    const r = c.connection.rtu;
    const sel = $('rtuPath');
    if (r.path && !Array.from(sel.options).some((o) => o.value === r.path)) {
      sel.add(new Option(r.path.split('/').pop(), r.path));
    }
    sel.value = r.path;
    $('rtuBaud').value = String(r.baud);
    $('rtuDataBits').value = String(r.dataBits);
    $('rtuParity').value = r.parity;
    $('rtuStopBits').value = String(r.stopBits);
    $('rtuFlow').value = r.flow;

    $('mbUnit').value = c.modbus.unit;
    $('mbFc').querySelector('[value="16"]').hidden = c.modbus.fc !== 16;
    $('mbFc').value = String(c.modbus.fc);
    addrStyle = ['hex', 'dec', 'plc'].includes(c.addressing) ? c.addressing : 'hex';
    $('mbAddrBase').value = addrStyle === 'plc' ? 'plc' : 'base0';
    $('mbStart').value = dispAddr(c.modbus.start, addrStyle);
    $('mbCount').value = c.modbus.count;
    $('mbPerColumn').value = c.display.perColumn;
    $('mbScan').value = c.modbus.scanMs;
    $('mbTimeout').value = c.modbus.timeoutMs;
    $('mbRetries').value = c.modbus.retries;

  }

  function gather() {
    const num = id => $(id).value.trim() ? Number($(id).value) : NaN;
    return {
      version: 1,
      connection: {
        type: connType,
        tcp: { host: $('tcpHost').value.trim(), port: num('tcpPort') },
        rtu: {
          path: $('rtuPath').value || '',
          baud: Number($('rtuBaud').value) || 9600,
          dataBits: Number($('rtuDataBits').value) || 8,
          parity: $('rtuParity').value,
          stopBits: Number($('rtuStopBits').value) || 1,
          flow: $('rtuFlow').value,
        },
      },
      addressing: formStyle(),
      display: {
        perColumn: num('mbPerColumn'),
      },
      modbus: {
        ...(cfg.modbus.enronMode && { enronMode: true }),
        unit: num('mbUnit'),
        fc: num('mbFc'),
        start: parseStart($('mbStart').value, formStyle()),
        count: num('mbCount'),
        scanMs: num('mbScan'),
        timeoutMs: num('mbTimeout'),
        retries: num('mbRetries'),
      },
    };
  }

  /** 毫秒显示：本地从站常在 1ms 内返回，别显示成 "0" */
  function fmtMs(v) {
    return v < 1 ? '<1' : String(v);
  }

  let lastResp = null; // 最近一次的响应耗时，切扫描周期时保留

  function updateScanLabel() {
    if (!cfg) return;
    $('scanInfo').textContent =
      `扫描 ${cfg.modbus.scanMs} ms · 响应 ${lastResp === null ? '—' : fmtMs(lastResp) + ' ms'}`;
  }

  // ---------- 通讯统计 ----------
  function updateStats(s) {
    if (!s) return;
    const el = $('commStats');
    el.textContent = '';

    const ok = document.createElement('span');
    ok.className = 'ok';
    ok.textContent = `正常 ${s.ok}`;

    const bad = document.createElement('span');
    bad.className = 'bad' + (s.fail ? '' : ' zero');
    bad.textContent = `异常 ${s.fail}`;

    el.append(ok, document.createTextNode(' · '), bad);
    el.title =
      `成功 ${s.ok} 次\n` +
      `超时 ${s.timeouts} · 从机异常 ${s.exceptions} · 帧错误 ${s.frameErrors} · 连接错误 ${s.ioErrors || 0}`;
  }

  // ---------- 连接状态 ----------
  /** 错误直接显示引擎给的原始描述，太长由 CSS 省略 */
  function errText(e) {
    const msg = (e && e.message) || '';
    return msg || '通讯错误';
  }

  function setConnStatus(state, text, detail, err) {
    const el = $('connStatus');
    el.className = 'conn-status ' + state;
    el.textContent = state === 'ok' ? text : state === 'error' ? errText(err) : text;
    el.title = detail || text;
  }

  async function refreshSerial() {
    const list = await api.serial.list();
    const sel = $('rtuPath');
    const cur = sel.value;
    sel.innerHTML = '';
    if (!list.length) {
      sel.add(new Option('未发现串口设备', ''));
    } else {
      for (const d of list) sel.add(new Option(d.name, d.path));
      sel.value = cur || list[0].path;
    }
    // 选中的设备要同步回配置，否则刚打开面板时 DOM 有值、cfg 里还是空路径
    if (!cfg.connection.rtu.path && !connected && !connecting) cfg.connection.rtu.path = sel.value;
  }

  // ---------- 连接 / 断开 ----------
  let runningSnapshot = null;

  /** 只比较"影响收发"的配置：改每栏格数或地址基准不该打断连接 */
  function snapshot(c) {
    return JSON.stringify({ connection: c.connection, modbus: c.modbus });
  }

  let connecting = false;

  function updateConnButtons() {
    const reason = window.Validation.offlineReason(cfg.modbus);
    $('btnConnectBar').disabled = connected || connecting || !!reason;
    $('btnConnectBar').title = reason;
    if (reason) setConnStatus('idle', '仅离线编辑', reason);
    $('btnDisconnectBar').disabled = !connected && !connecting;
  }

  let session = 0;

  function clearConnection() {
    connected = false;
    runningSnapshot = null;
    App().setEngineConnected(false);
    App().resetValues();
    lastResp = null;
    updateScanLabel();
    window.FrameLog.disconnect();
  }

  function syncConnection(restart) {
    if (window.Validation.offlineReason(cfg.modbus)) {
      if (connected || connecting) return stopEngine();
    } else if (restart) {
      return startEngine();
    } else if (!connected && !connecting) {
      setConnStatus('idle', '未连接');
    }
    updateConnButtons();
  }

  async function startEngine() {
    if (!cfg || window.Validation.offlineReason(cfg.modbus)) return;
    const id = ++session;
    window.FormatDialog?.close();
    clearConnection();
    window.FrameLog.start();
    App().session = id;
    connecting = true;
    updateConnButtons();
    setConnStatus('idle', '连接中…');
    const requested = snapshot(cfg);
    try {
      const r = await api.engine.start({ session: id, connection: cfg.connection, modbus: cfg.modbus });
      if (id !== session) return;
      if (!r.ok) throw new Error(r.error);
      runningSnapshot = requested;
    } catch (e) {
      if (id === session) setConnStatus('error', e.message, e.message, e);
    } finally {
      if (id === session) {
        connecting = false;
        updateConnButtons();
      }
    }
  }

  async function stopEngine() {
    ++session;
    connecting = false;
    clearConnection();
    setConnStatus('idle', '未连接', '已断开');
    updateConnButtons();
    await api.engine.stop();
  }

  /** 保存设置：不主动连接；如果正连着且设置变了，才断开重连 */
  /** 只关心会写进文档的那些参数；连接设置是全局的，不算 */
  function docParams(c) {
    return JSON.stringify({
      unit: c.modbus.unit,
      fc: c.modbus.fc,
      start: c.modbus.start,
      count: c.modbus.count,
      perColumn: c.display.perColumn,
      addressing: c.addressing,
      scanMs: c.modbus.scanMs,
      timeoutMs: c.modbus.timeoutMs,
      retries: c.modbus.retries,
    });
  }

  async function save() {
    const c = gather();
    try {
      if (Number.isNaN(c.modbus.start)) throw new Error('地址无效，PLC 地址请填写从 40001 起的十进制整数');
      window.Validation.checkDocument({ ...c.modbus, ...c.display });
      if (c.connection.type === 'tcp') {
        window.Validation.integer(c.connection.tcp.port, 1, 65535, 'TCP 端口');
        if (!c.connection.tcp.host) throw new Error('请填写 TCP 主机地址');
      }
    } catch (e) {
      $('sheetMsg').textContent = e.message;
      return;
    }
    const wasConnected = connected || connecting;
    const sameAsRunning = runningSnapshot !== null && runningSnapshot === snapshot(c);
    const beforeDoc = cfg ? docParams(cfg) : null;

    cfg = c;
    updateScanLabel(); // 扫描周期可能改了，底部跟着走
    App().applyLayout({
      fc: c.modbus.fc,
      base: c.modbus.start,
      total: c.modbus.count,
      perColumn: c.display.perColumn,
      addressing: c.addressing,
    });
    // 只有文档相关参数变了才标脏；单纯改串口/TCP 不算
    if (beforeDoc !== docParams(c) && App() && App().markDirty) App().markDirty();
    closeSheet();

    await syncConnection(wasConnected && !sameAsRunning);
  }

  // ---------- 事件绑定 ----------
  function bind() {
    $('btnSettings').addEventListener('click', () => openSheet('conn'));
    $('btnModbus').addEventListener('click', () => openSheet('modbus'));
    $('sheetClose').addEventListener('click', closeSheet);
    $('sheetMask').addEventListener('click', closeSheet);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !$('sheet').hidden) closeSheet();
    });

    document.querySelectorAll('#sheetTabs .tab-btn').forEach((b) => {
      b.addEventListener('click', () => selectTab(b.dataset.tab));
    });

    document.querySelectorAll('#connTabs .tab-btn').forEach((b) => {
      b.addEventListener('click', () => setType(b.dataset.v));
    });

    $('rtuRefresh').addEventListener('click', refreshSerial);
    $('mbAddrBase').addEventListener('change', () => {
      const oldStyle = addrStyle;
      const proto = parseStart($('mbStart').value, oldStyle); // 按旧风格解析
      const next = $('mbAddrBase').value === 'plc' ? 'plc' : 'dec';
      if (!Number.isInteger(proto) || proto < 0 || proto > 65535) {
        $('mbAddrBase').value = oldStyle === 'plc' ? 'plc' : 'base0';
        $('sheetMsg').textContent = '请先修正起始地址';
        return;
      }
      $('sheetMsg').textContent = '';
      $('mbStart').value = dispAddr(proto, next);
      addrStyle = next;
    });

    $('btnSave').addEventListener('click', save);
    $('btnCancel').addEventListener('click', () => {
      if (cfg) applyToForm(cfg); // 丢弃未保存的改动
      closeSheet();
    });
    $('btnConnectBar').addEventListener('click', startEngine);
    $('btnDisconnectBar').addEventListener('click', stopEngine);

    api.onMenuSettings((tab) => openSheet(tab));

    api.engine.onStatus((s) => {
      if (s.session !== session) return;
      if (s.state === 'connected') {
        if (!connected) $('logSource').textContent = s.message;
        connected = true;
        if (App()) App().setEngineConnected(true);
        setConnStatus('ok', s.message, `${s.message} · 成功 ${s.stats.ok} 次`);
        lastResp = s.stats.lastMs;
        updateScanLabel();
        updateStats(s.stats);
      } else if (s.state === 'error') {
        if (s.operation === 'open') window.FrameLog.add({ dir: 'err', at: Date.now(), message: s.message });
        if (s.fatal) clearConnection();
        else if (s.operation === 'read') {
          App().resetValues();
          lastResp = null;
          updateScanLabel();
        }
        setConnStatus('error', s.message, s.message, s);
        updateStats(s.stats); // 失败也要把统计刷上去
        if (!$('sheet').hidden) $('sheetMsg').textContent = s.message;
      } else {
        connected = false;
        if (App()) App().setEngineConnected(false);
        setConnStatus('idle', '未连接');
      }
      updateConnButtons();
    });

    api.engine.onFrame(f => { if (f.session === session) window.FrameLog.add(f); });

    api.engine.onData((d) => {
      if (d.session !== session) return;
      App().applyWords(d.start, d.values);
      lastResp = d.ms;
      updateScanLabel();
      updateStats(d.stats);
    });

  }

  /** 供文档读写用的桥：连接设置不在其中 */
  window.SettingsBridge = {
    getModbus() {
      if (!cfg) return null;
      return {
        ...(cfg.modbus.enronMode && { enronMode: true }),
        unit: cfg.modbus.unit,
        fc: cfg.modbus.fc,
        start: cfg.modbus.start,
        count: cfg.modbus.count,
        perColumn: cfg.display.perColumn,
        addressing: cfg.addressing,
        scanMs: cfg.modbus.scanMs,
        timeoutMs: cfg.modbus.timeoutMs,
        retries: cfg.modbus.retries,
      };
    },

    setModbus(m) {
      const next = { ...this.getModbus(), ...m };
      if (m.enronMode === undefined) delete next.enronMode;
      window.Validation.checkDocument(next);
      for (const key of Object.keys(cfg.modbus)) cfg.modbus[key] = next[key];
      if (next.enronMode) cfg.modbus.enronMode = true;
      else delete cfg.modbus.enronMode;
      cfg.display.perColumn = next.perColumn;
      cfg.addressing = next.addressing;

      applyToForm(cfg);
      updateScanLabel();
      App().applyLayout({
        fc: cfg.modbus.fc,
        base: cfg.modbus.start,
        total: cfg.modbus.count,
        perColumn: cfg.display.perColumn,
        addressing: cfg.addressing,
      });
      if (App() && App().markDirty) App().markDirty();

      syncConnection(connected || connecting);
    },
  };

  async function init() {
    cfg = await api.settings.load();
    await refreshSerial();
    applyToForm(cfg);
    bind();

    // 启动时把保存的版式应用到表格（起始地址 + 读取数量 + 每栏格数）
    App().applyLayout({
      fc: cfg.modbus.fc,
      base: cfg.modbus.start,
      total: cfg.modbus.count,
      perColumn: cfg.display.perColumn,
      addressing: cfg.addressing,
    });

    updateStats({ ok: 0, fail: 0, timeouts: 0, exceptions: 0, frameErrors: 0 });
    updateScanLabel();

    const q = new URLSearchParams(location.search).get('sheet');
    if (q) openSheet(q === 'modbus' ? 'modbus' : 'conn');

    // 启动不自动连接，由用户点"连接"
    setConnStatus('idle', '未连接');
    updateConnButtons();

    if (new URLSearchParams(location.search).get('connect')) {
      await startEngine();
    }
  }

  init();
})();
