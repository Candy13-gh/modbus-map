(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const toggle = $('txInfo');
  const preview = $('framePreview');
  const panel = $('frameLog');
  const list = $('logList');
  const pause = $('logPause');
  const state = $('logState');
  const limit = 500;
  const records = [];
  let paused = false;
  let pending = 0;
  let received = false;
  let feedbackTimer;

  function updateState() {
    state.textContent = paused
      ? '已暂停' + (pending ? ' · 新增 ' + pending + ' 条' : '')
      : records.length + ' 条';
    state.classList.toggle('paused', paused);
    $('logClear').disabled = !records.length;
  }

  function rowFor(f) {
    const row = $('logRow').content.firstElementChild.cloneNode(true);
    const date = new Date(f.at);
    const time = date.toTimeString().slice(0, 8) + '.' + String(date.getMilliseconds()).padStart(3, '0');
    row.classList.add(f.dir);
    row.querySelector('time').textContent = time;
    row.querySelector('.log-dir').textContent = f.dir.toUpperCase();
    row.querySelector('.log-size').textContent = f.hex ? f.hex.length / 2 + ' B' : '';
    row.querySelector('.log-data').textContent = f.text;
    row.querySelector('[data-copy="hex"]').hidden = !f.hex;
    return row;
  }

  // 暂停时保留当前 DOM 快照，继续收集报文。恢复时只补上尚未显示的部分。
  function flush() {
    if (panel.hidden || paused || !pending) return;
    const start = Math.max(0, records.length - pending);
    while (list.childElementCount > start) list.firstElementChild.remove();
    const batch = document.createDocumentFragment();
    for (let i = start; i < records.length; i++) batch.append(rowFor(records[i]));
    list.append(batch);
    pending = 0;
    list.scrollTop = list.scrollHeight;
  }

  function add(f) {
    const text = f.hex ? f.hex.match(/../g).join(' ') : f.message + (f.retry ? '，即将重试' : '');
    records.push({ ...f, text });
    if (records.length > limit) records.shift();
    pending++;
    if (!panel.hidden) {
      updateState();
      flush();
    }
    // 状态栏优先显示最近的响应，避免轮询时 TX 和 RX 来回闪烁。
    if (f.dir === 'err' || (received && f.dir === 'tx')) return;
    received = f.dir === 'rx';
    const dir = document.createElement('span');
    dir.className = 'dir ' + f.dir;
    dir.textContent = f.dir.toUpperCase();
    preview.replaceChildren(dir, text.length > 54 ? text.slice(0, 53) + ' …' : text);
    preview.title = (received ? '接收 ' : '发送 ') + f.hex.length / 2 + ' 字节\n' + text;
  }

  function setPaused(value) {
    paused = value;
    pause.textContent = paused ? '继续刷新' : '暂停刷新';
    pause.title = paused ? '显示最新记录' : '仅暂停日志显示，设备通信继续';
    updateState();
    if (!paused) {
      flush();
      list.scrollTop = list.scrollHeight;
    }
  }

  function setOpen(open) {
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    toggle.title = (open ? '收起' : '展开') + '收发日志';
    if (open) {
      updateState();
      flush();
    } else {
      toggle.focus();
    }
  }

  function clear() {
    records.length = pending = 0;
    list.replaceChildren();
    $('logFeedback').textContent = '';
    resetPreview();
    updateState();
  }

  function resetPreview() {
    received = false;
    preview.textContent = records.length ? '收发记录' : '无收发';
    preview.title = '';
  }

  function start() {
    clear();
    $('logSource').textContent = '';
    setPaused(false);
  }

  toggle.addEventListener('click', () => setOpen(panel.hidden));
  $('logClose').addEventListener('click', () => setOpen(false));
  pause.addEventListener('click', () => setPaused(!paused));
  $('logClear').addEventListener('click', clear);
  panel.addEventListener('keydown', e => {
    if (e.key === 'Escape') setOpen(false);
  });

  list.addEventListener('click', async e => {
    const button = e.target.closest('[data-copy]');
    if (!button) return;
    const row = button.closest('.log-row');
    const text = button.dataset.copy === 'hex' ? row.querySelector('.log-data').textContent
      : Array.from(row.querySelectorAll('time, span'), el => el.textContent).filter(Boolean).join('  ');
    const feedback = $('logFeedback');
    try {
      await window.api.clipboard.write(text);
      feedback.textContent = button.dataset.copy === 'hex' ? '已复制 HEX' : '已复制整行';
    } catch {
      feedback.textContent = '复制失败';
    }
    clearTimeout(feedbackTimer);
    feedbackTimer = setTimeout(() => { feedback.textContent = ''; }, 1400);
  });

  // 翻看历史时停住画面，不让新帧把正在看的行推走。
  list.addEventListener('scroll', () => {
    if (!panel.hidden && !paused && list.scrollTop + list.clientHeight < list.scrollHeight - 2) {
      setPaused(true);
    }
  });
  new ResizeObserver(() => {
    if (!paused && !panel.hidden) list.scrollTop = list.scrollHeight;
  }).observe(list);

  const grip = $('logGrip');
  grip.addEventListener('pointerdown', e => {
    if (e.button === 0) grip.setPointerCapture(e.pointerId);
  });
  grip.addEventListener('pointermove', e => {
    if (!grip.hasPointerCapture(e.pointerId)) return;
    panel.style.height = Math.max(140, panel.getBoundingClientRect().bottom - e.clientY) + 'px';
  });

  window.FrameLog = { start, disconnect: resetPreview, add };
})();
