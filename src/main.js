'use strict';

const { app, BrowserWindow, ipcMain, Menu, clipboard, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const mbp = require('./main/mbp');
const { DEFAULTS, writeJson, writeAtomic } = require('./main/settings');
const Engine = require('./main/engine');

const ROOT = path.join(__dirname, '..');
app.setName(require('../package.json').productName);

// 打包版使用系统的用户数据目录，避免向签名后的 .app 写入缓存。
// 开发版沿用工程目录，测试可用 MODBUS_DATA_DIR 隔离数据。
// 旧安装沿用原用户目录，保留缓存，并与尚在运行的旧版共用单实例锁。
const legacyDir = path.join(app.getPath('appData'), 'Modbus地址表');
const dataDir = process.env.MODBUS_DATA_DIR || (!app.isPackaged ? path.join(ROOT, '.userdata')
  : fs.existsSync(legacyDir) ? legacyDir : null);
if (dataDir) {
  app.setPath('userData', dataDir);
  app.setPath('sessionData', dataDir);
}

let win = null;
const engine = new Engine((type, payload) => {
  if (win && !win.isDestroyed()) win.webContents.send(`engine:${type}`, payload);
});


// 不做全局存储：每次启动都用默认值，靠"保存/加载"手动管理配置
function defaults() {
  return JSON.parse(JSON.stringify(DEFAULTS));
}

// ---------- IPC ----------
ipcMain.handle('settings:load', () => defaults());

ipcMain.handle('engine:start', async (_e, cfg) => {
  const r = await engine.start(cfg);
  return r;
});
ipcMain.handle('engine:stop', async () => {
  await engine.stop();
  return { ok: true };
});

ipcMain.handle('clipboard:write', async (_e, text) => {
  await clipboard.writeText(String(text));
  return { ok: true };
});

ipcMain.handle('clipboard:read', async () => String((await clipboard.readText()) || ''));

ipcMain.handle('engine:write', async (_e, req) => engine.write(req.start, req.values, req.session ?? null));

// ---------- 配置文件存取 ----------
function defaultConfigPath(extension) {
  return path.join(app.getPath('desktop'), `modbus-config.${extension}`);
}

ipcMain.handle('config:save', async (_e, data) => {
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: '保存配置',
    defaultPath: defaultConfigPath('json'),
    filters: [{ name: '点表配置', extensions: ['json'] }],
  });
  if (canceled || !filePath) return { ok: false, canceled: true };
  try {
    if (!/\.json$/i.test(filePath)) throw new Error('请使用 .json 扩展名，MBP 请用「导出 MBP」');
    writeJson(filePath, data);
    return { ok: true, path: filePath };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('config:write', async (_e, filePath, data) => {
  if (typeof filePath !== 'string' || !filePath) return { ok: false, error: '没有文件路径' };
  try {
    if (!/\.json$/i.test(filePath)) throw new Error('请使用 .json 扩展名，MBP 请用「导出 MBP」');
    writeJson(filePath, data);
    return { ok: true, path: filePath };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

function importMbp(filename, bytes) {
  try {
    const stem = path.parse(filename).name;
    return { ok: true, path: null, source: path.basename(filename), data: mbp.decode(bytes, stem) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

ipcMain.handle('config:import-mbp', (_e, name, bytes) => importMbp(name, Buffer.from(bytes)));

ipcMain.handle('config:export-mbp', async (_e, data) => {
  try {
    const bytes = mbp.encode(data);
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: `导出 Modbus Poll 点表（${mbp.EXPORT_VERSION}）`,
      message: data.modbus.fc === 16 ? 'FC16 将转成 FC03 读取点表，不导出写入指令。' : '',
      defaultPath: defaultConfigPath('mbp'),
      filters: [{ name: 'Modbus Poll', extensions: ['mbp'] }],
    });
    if (canceled || !filePath) return { ok: false, canceled: true };
    if (!/\.mbp$/i.test(filePath)) throw new Error('请使用 .mbp 扩展名');
    writeAtomic(filePath, bytes);
    return { ok: true, path: filePath };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('config:load', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: '加载配置',
    properties: ['openFile'],
    filters: [{ name: '点表配置 / Modbus Poll', extensions: ['json', 'mbp'] }],
  });
  if (canceled || !filePaths.length) return { ok: false, canceled: true };
  try {
    const file = filePaths[0];
    if (/\.mbp$/i.test(file)) {
      if (fs.statSync(file).size > mbp.MAX_BYTES) throw new Error('MBP 文件过大');
      return importMbp(file, fs.readFileSync(file));
    }
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { ok: true, path: file, data };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// 有单元格选区时，把 ⌘C/⌘V/⌘Z/⌘A 从菜单手里抢过来交给渲染进程
let cellCaptureMode = false;
ipcMain.on('ui:capture-mode', (_e, v) => {
  cellCaptureMode = !!v;
});

ipcMain.handle('serial:list', () => {
  try {
    // 只列 cu.*：tty.* 是等载波的拨入设备，选错只会得到莫名其妙的通讯错误
    return fs
      .readdirSync('/dev')
      .filter((f) => /^cu\./.test(f))
      .filter((f) => !/Bluetooth|debug-console|\.init$/.test(f))
      .sort((a, b) => {
        const rank = (n) => (/usb|SLAB|serial|wchusb/i.test(n) ? 0 : 1);
        return rank(a) - rank(b) || a.localeCompare(b);
      })
      .map((f) => ({ path: `/dev/${f}`, name: f }));
  } catch (_) {
    return [];
  }
});

// ---------- 菜单 ----------
function buildMenu() {
  const send = (tab) => {
    if (win && !win.isDestroyed()) win.webContents.send('menu:settings', tab);
  };
  const sendFile = (action) => {
    if (win && !win.isDestroyed()) win.webContents.send('menu:file', action);
  };

  const template = [
    { role: 'appMenu' },
    {
      label: '文件',
      submenu: [
        { label: '打开…', accelerator: 'CmdOrCtrl+O', click: () => sendFile('open') },
        { type: 'separator' },
        { label: '保存', accelerator: 'CmdOrCtrl+S', click: () => sendFile('save') },
        { label: `导出 Modbus Poll ${mbp.EXPORT_VERSION} (.mbp)…`, accelerator: 'CmdOrCtrl+Shift+E', click: () => sendFile('exportMbp') },
        { label: '另存为…', accelerator: 'CmdOrCtrl+Shift+S', click: () => sendFile('saveAs') },
      ],
    },
    {
      label: '设置',
      submenu: [
        { label: '连接设置…', accelerator: 'CmdOrCtrl+1', click: () => send('conn') },
        { label: 'Modbus 设置…', accelerator: 'CmdOrCtrl+2', click: () => send('modbus') },
      ],
    },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- 文档状态 ----------
let docDirty = false;
let pendingQuit = false;
let forceClose = false;

ipcMain.on('ui:dirty', (_e, v) => {
  docDirty = !!v;
});

ipcMain.on('ui:title', (_e, t) => {
  if (win && !win.isDestroyed() && typeof t === 'string') win.setTitle(t + ' — ' + app.getName());
});

ipcMain.on('ui:save-result', (_e, ok) => {
  if (!pendingQuit) return;
  pendingQuit = false;
  if (!ok || docDirty) return;
  forceClose = true;
  if (win && !win.isDestroyed()) win.close();
});

ipcMain.handle('ui:error', (_e, message, detail) =>
  dialog.showMessageBox(win, { type: 'error', message, detail, buttons: ['知道了'] }));

ipcMain.handle('ui:confirm', async (_e, opts) => {
  const o = opts || {};
  const { response } = await dialog.showMessageBox(win, {
    type: 'question',
    buttons: ['取消', o.okLabel || '确定'],
    defaultId: 1,
    cancelId: 0,
    message: o.message || '',
    detail: o.detail || '',
  });
  return response === 1;
});

// ---------- 窗口 ----------
function createWindow() {
  win = new BrowserWindow({
    width: 1220,
    height: 860,
    minWidth: 860,
    minHeight: 480,
    title: app.getName(),
    backgroundColor: '#f5f5f7',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const query = {};
  if (process.env.PERCOLUMN) query.n = String(process.env.PERCOLUMN);
  if (process.env.TOTALCELLS) query.m = String(process.env.TOTALCELLS);
  if (process.env.SHEET) query.sheet = String(process.env.SHEET);
  if (process.env.CONNECT) query.connect = '1'; // 仅供截图/调试：启动即连
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'), { query });

  win.webContents.on('before-input-event', (event, input) => {
    if (!cellCaptureMode || input.type !== 'keyDown') return;
    if (!(input.meta || input.control)) return;
    const key = String(input.key || '').toLowerCase();
    if (!['c', 'v', 'z', 'a'].includes(key)) return;
    event.preventDefault();
    win.webContents.send('edit:shortcut', key);
  });

  if (process.env.CAPTURE) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const img = await win.webContents.capturePage();
          const dir = path.join(app.isPackaged ? app.getPath('userData') : ROOT, 'shots');
          fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(path.join(dir, process.env.CAPTURE), img.toPNG());
          console.log('[capture] saved', process.env.CAPTURE);
        } catch (e) {
          console.error('[capture] failed', e);
        }
        app.quit();
      }, Number(process.env.CAPTURE_DELAY || 1800));
    });
  }

  win.on('close', async (e) => {
    if (!docDirty || forceClose) return;
    e.preventDefault();
    if (pendingQuit) return;
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      buttons: ['取消', '不保存', '保存'],
      defaultId: 2,
      cancelId: 0,
      message: '有未保存的修改',
      detail: '关闭前要保存吗？',
    });
    if (response === 1) {
      forceClose = true;
      win.close();
    } else if (response === 2) {
      pendingQuit = true;
      win.webContents.send('menu:file', 'save');
    }
  });

  win.on('closed', () => {
    win = null;
    engine.stop(true);
  });
}

// 串口是独占资源：开两份会互相抢同一个 fd，表现为 EIO/EPERM
const singleInstance = app.requestSingleInstanceLock();

if (!singleInstance) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });

  app.whenReady().then(() => {
    buildMenu();
    createWindow();
  });

  app.on('window-all-closed', () => {
    engine.stop(true);
    app.quit();
  });
}
