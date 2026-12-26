'use strict';

// 真正启动 Electron，替换系统弹窗，所有读写都限定在临时目录和本机模拟从站。
const { app, dialog, ipcMain } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { createSlave, regs } = require('../test/slave');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'modbus-ui-'));
const target = path.join(dir, 'saved.json');
const mbp = require('../src/main/mbp');
const { offlineReason } = require('../src/validation');
let openPath;
let exportPath;
let exportMessage;
let jsonPath;
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [openPath] });
process.env.MODBUS_DATA_DIR = dir;
for (const key of ['CAPTURE', 'SHEET', 'CONNECT', 'PERCOLUMN', 'TOTALCELLS']) delete process.env[key];
const server = createSlave();
let canceled = true;
let dialogs = 0;
dialog.showMessageBox = async (_win, opts) => {
  if (opts.type === 'error') throw new Error(opts.detail);
  return { response: 2 };
};
dialog.showSaveDialog = async (_win, opts) => {
  assert.equal(path.basename(opts.defaultPath), 'modbus-config.' + opts.filters[0].extensions[0]);
  if (opts.filters[0].extensions.includes('mbp')) {
    exportMessage = opts.message || '';
    return { canceled: false, filePath: exportPath };
  }
  if (jsonPath) return { canceled: false, filePath: jsonPath };
  dialogs++;
  return { canceled, filePath: target };
};
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function run(win) {
  win.hide();
  const wc = win.webContents;
  const js = expr => wc.executeJavaScript(expr);
  const errors = [];
  wc.on('console-message', info => {
    if (info.level === 'error') errors.push(info.message);
  });
  await once(wc, 'did-finish-load');
  await js('window.byId = id => document.getElementById(id); void 0');
  async function until(expr) {
    for (let i = 0; i < 100; i++) {
      if (await js(expr)) return;
      await pause(30);
    }
    throw new Error('超时 ' + expr + ' ' + await js("byId('connStatus').textContent + byId('sheetMsg').textContent + byId('fmtMsg').textContent"));
  }
  await until("byId('mbUnit').value === '1'");
  const { productName } = require('../package.json');
  assert.equal(app.getName(), productName);
  assert.equal(await js("byId('deviceName').textContent"), productName);
  assert.equal(win.getTitle(), '未命名 — ' + productName);
  const configs = path.join(__dirname, '..', 'examples');
  for (const file of fs.readdirSync(configs).filter(f => f.endsWith('.json'))) {
    const cfg = JSON.parse(fs.readFileSync(path.join(configs, file)));
    await js('App.applyConfig(' + JSON.stringify(cfg) + ')');
    assert.equal(await js('App.baseAddr'), cfg.modbus.start);
    assert.equal(await js('App.state.device'), cfg.device);
  }
  const previousDevice = await js('App.state.device');
  assert.match(await js(`(() => {
    try { App.applyConfig({fields:[],modbus:{start:65535,count:2}}); }
    catch (e) { return e.message; }
    return '';
  })()`), /65535/);
  assert.equal(await js('App.state.device'), previousDevice);
  const fixture = path.join(dir, '中文测试.MBP');
  fs.writeFileSync(fixture, mbp.encode(require('../examples/power.json')));
  const styled = path.join(dir, '格式验证.mbp');
  fs.writeFileSync(styled, mbp.encode({
    modbus: { ...mbp.decode(fs.readFileSync(fixture)).modbus, count: 10, perColumn: 10 },
    fields: [{ type: 'uint64', offset: 0, words: 4 }],
    mbpOptions: { styles: { 0: { Back: 0x563412, BackRule1: 0x2211ff, conditional1: 2, compare1: 20,
      font: { lfFaceName: 'Arial', lfWeight: 700, lfHeight: -12 } } } },
  }));
  let index = 0;
  for (const sample of [fixture, styled, ...process.argv.slice(2).filter(p => /\.mbp$/i.test(p))]) {
    const original = fs.readFileSync(sample);
    const decoded = mbp.decode(original);
    openPath = sample;
    exportPath = path.join(dir, 'roundtrip-' + index + '.mbp');
    jsonPath = path.join(dir, 'import-' + index + '.json');
    index++;
    await js("byId('btnLoadCfg').click()");
    await until("byId('docName').textContent === 'MBP 已导入'");
    assert.deepEqual(await js('Object.fromEntries([...App.state.names].map(([k,v])=>[k-App.baseAddr,v]))'), decoded.names);
    assert.equal(await js("byId('btnConnectBar').disabled"), !!offlineReason(decoded.modbus));
    assert.equal(await js("byId('mbFc').value"), String(decoded.modbus.fc));
    assert.equal(await js('SettingsBridge.getModbus().unit'), decoded.modbus.unit);
    assert.equal(await js('App.state.read.size'), 0);
    if (sample === styled) {
      const color = "getComputedStyle(document.querySelector('#grid .cell.data')).backgroundColor";
      assert.equal(await js(color), 'rgb(18, 52, 86)');
      await js("App.applyWords(App.baseAddr, [65535,65535,65535,65535])");
      assert.equal(await js('App.currentValue(App.baseAddr)'), '18446744073709551615');
      assert.equal(await js(color), 'rgb(255, 17, 34)');
      await js('App.resetValues()');
      assert.equal(await js(color), 'rgb(18, 52, 86)');
    }
    await js('App.saveConfig(false)');
    assert.ok(fs.existsSync(jsonPath));
    openPath = jsonPath;
    await js("App.loadConfig()");
    await js("byId('btnExportMbp').click()");
    for (let n = 0; n < 60 && !fs.existsSync(exportPath); n++) await pause(30);
    const output = fs.readFileSync(exportPath);
    if (decoded.modbus.fc === 16) assert.match(exportMessage, /FC16.*FC03/);
    else assert.equal(exportMessage, '');
    assert.equal(output.readUInt32LE(), 7000);
    const saved = JSON.parse(fs.readFileSync(jsonPath));
    assert.deepEqual(saved.mbpOptions, decoded.mbpOptions);
    assert.deepEqual(output, mbp.encode(decoded));
    assert.deepEqual(mbp.encode(mbp.decode(output)), output);
    const result = mbp.decode(output);
    assert.deepEqual(result.fields, decoded.fields);
    assert.deepEqual(result.names, decoded.names);
    const outputFc = decoded.modbus.fc === 16 ? 3 : decoded.modbus.fc;
    const perColumn = original.readUInt32LE() === 7000 ? decoded.modbus.perColumn : mbp.exportLayout(decoded.modbus).rows;
    assert.deepEqual(result.modbus, { ...decoded.modbus, fc: outputFc, perColumn });
    assert.deepEqual(fs.readFileSync(sample), original);
    const tag = original.toString('utf8', 0, 64).trimStart().startsWith('<') ? 'XML' : original.readUInt32LE();
    console.log(path.basename(sample), tag, '→ JSON → 7000，功能码', decoded.modbus.fc, '→', outputFc);
    exportPath = path.join(dir, 'edited-' + index + '.mbp');
    const wide = decoded.modbus.fc > 2 && decoded.modbus.count >= 2 &&
      !decoded.fields.some(f => f.offset === 1 && f.words > 1);
    const patch = wide ? { type: 'float32', words: 2, byteOrder: 'CDAB' }
      : { type: 'uint16', words: 1, byteOrder: 'ABCD' };
    await js(`
      App.state.names.set(App.baseAddr, '修改后的名称🌡️');
      App.setFieldFormat(App.baseAddr, ${JSON.stringify(patch)});
      byId('btnExportMbp').click();
    `);
    for (let n = 0; n < 60 && !fs.existsSync(exportPath); n++) await pause(30);
    const editedFile = fs.readFileSync(exportPath);
    assert.equal(editedFile.readUInt32LE(), 7000);
    const edited = mbp.decode(editedFile);
    assert.equal(edited.names[0], '修改后的名称🌡️');
    assert.equal(edited.names[1], decoded.names[1]);
    assert.equal(edited.fields[0].type, patch.type);
    assert.equal(edited.fields[0].byteOrder, patch.byteOrder);
    assert.ok(await js("byId('btnSaveCfg').classList.contains('dirty')"));
    await js('App.saveConfig(false)');
    jsonPath = null;
  }
  await js(`
    const dt = new DataTransfer();
    dt.items.add(new File([Uint8Array.from(atob('${fs.readFileSync(fixture).toString('base64')}'), ch => ch.charCodeAt(0))], '拖放测试.mbp'));
    window.dispatchEvent(new DragEvent('drop', {dataTransfer: dt}));
  `);
  await until("App.state.device === '拖放测试'");
  win.setSize(860, 580);
  await pause(150);
  assert.ok(await js("byId('btnSettings').getBoundingClientRect().right <= innerWidth"));
  win.setSize(1220, 860);
  await js(`
    App.applyConfig({version:3,device:'test',modbus:{unit:1,fc:3,start:0,count:10,scanMs:100},fields:[]});
    byId('btnModbus').click();
    byId('mbStart').value='0xFFxx';
    byId('btnSave').click();
  `);
  assert.match(await js("byId('sheetMsg').textContent"), /地址/);
  await js("byId('btnCancel').click()");
  await pause(150);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  await js(`
    byId('btnSettings').click();
    document.querySelector('#connTabs [data-v=tcp]').click();
    byId('tcpHost').value='127.0.0.1';
    byId('tcpPort').value='${server.address().port}';
    byId('btnSave').click();
  `);
  assert.equal(await js("byId('sheetMsg').textContent"), '');
  await js("byId('btnConnectBar').click()");
  await until('App.engineConnected && App.state.read.size === 10');
  // 使用内存剪贴板，避免测试覆盖用户正在复制的内容。
  let copied;
  ipcMain.removeHandler('clipboard:write');
  ipcMain.handle('clipboard:write', (_e, text) => { copied = text; });
  assert.ok(await js("byId('frameLog').hidden && byId('txInfo').textContent.includes('RX')"));
  await js("byId('txInfo').click()");
  await until("byId('logList').childElementCount >= 10");
  assert.ok(await js("byId('frameLog').offsetHeight + 30 <= innerHeight / 2 + 1"));
  assert.match(await js("byId('logSource').textContent"), /^TCP 127\.0\.0\.1/);
  const frozen = await js(`
    byId('logPause').click();
    window.lastStats = byId('commStats').textContent;
    byId('logList').textContent
  `);
  await until("byId('commStats').textContent !== lastStats && byId('logState').textContent.includes('新增')");
  assert.equal(await js("byId('logList').textContent"), frozen);
  assert.equal(await js("getComputedStyle(document.querySelector('.log-row:not(:hover) .log-actions')).opacity"), '0');
  await js("document.querySelector('.log-row.tx [data-copy=line]').click()");
  await until("byId('logFeedback').textContent === '已复制整行'");
  assert.match(copied, /^\d\d:\d\d:\d\d\.\d{3}  TX  12 B  00 01 00 00 00 06 01 03 00 00 00 0A$/);
  await js("document.querySelector('.log-row.rx [data-copy=hex]').click()");
  await until("byId('logFeedback').textContent === '已复制 HEX'");
  assert.match(copied, /^00 01 00 00 00 17 01 03 14 00 AA /);
  assert.equal(copied.split(' ').length, 29);
  await js("byId('logPause').click()");
  assert.notEqual(await js("byId('logList').textContent"), frozen);
  if (process.env.LOG_PREVIEW) {
    await pause(150);
    const img = await wc.capturePage();
    fs.writeFileSync(path.join(dir, 'log.png'), img.resize({ width: 1150 }).toPNG());
    console.log('预览', dir);
  }
  await js("byId('txInfo').click()");
  assert.ok(await js("byId('frameLog').hidden"));
  await js(`
    App.state.fields.push({offset:2, words:1, type:'uint16', access:'r'});
    FormatDialog.open(2);
  `);
  assert.ok(await js("byId('fmtWriteBtn').disabled"));
  assert.match(await js("byId('fmtMsg').textContent"), /只读/);
  await js(`
    window.chooseType = t => {
      byId('wrTypeSel').value=t;
      byId('wrTypeSel').dispatchEvent(new Event('change'));
    };
    FormatDialog.open(7);
    chooseType('float64');
  `);
  assert.equal(await js("byId('wrAddr').textContent"), '0x0007–0x000A');
  assert.ok(await js("byId('fmtWriteBtn').disabled"));
  await js(`
    chooseType('uint16');
    byId('wrValue').value='0x12zz';
    byId('fmtWriteBtn').click();
  `);
  assert.match(await js("byId('fmtMsg').textContent"), /有效数字/);
  await js(`
    window.sent = 0;
    const write = App.writeRegisters;
    App.writeRegisters = (...args) => { sent++; return write(...args); };
    byId('wrValue').value='1234';
    byId('fmtWriteBtn').click();
    byId('wrValue').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}));
  `);
  await until("byId('fmtMsg').textContent === '写入已确认' && App.currentValue(7) === '1234'");
  assert.equal(await js('sent'), 1);
  assert.equal(regs[7], 1234);
  await js(`
    chooseType('bin16');
    byId('wrValue').value='0b1012';
    byId('fmtWriteBtn').click();
  `);
  assert.match(await js("byId('fmtMsg').textContent"), /二进制/);
  assert.equal(await js('sent'), 1);
  await js("byId('wrValue').value='0b10100101'; byId('fmtWriteBtn').click()");
  await until("byId('fmtMsg').textContent === '写入已确认' && App.currentValue(7) === '165'");
  assert.equal(regs[7], 165);
  await js(`
    FormatDialog.open(6);
    chooseType('uint64');
    byId('wrValue').value='18446744073709551616';
    byId('fmtWriteBtn').click();
  `);
  assert.match(await js("byId('fmtMsg').textContent"), /超出 uint64/);
  await js("byId('wrValue').value='18446744073709551614'; byId('fmtWriteBtn').click()");
  await until("byId('fmtMsg').textContent === '写入已确认'");
  assert.deepEqual(Array.from(regs.slice(6, 10)), [65535, 65535, 65535, 65534]);
  await js("FormatDialog.close(); byId('btnDisconnectBar').click()");
  await until('!App.engineConnected && App.state.read.size === 0');
  await js("byId('txInfo').click()");
  assert.match(await js("byId('logList').textContent"), /01 06 00 07 04 D2/);
  // 断开后模拟密集报文，验证小窗口的长帧换行和暂停期间的容量上限。
  win.setSize(860, 480);
  await pause(120);
  await js(`
    byId('logPause').click();
    byId('frameLog').style.height = '100vh';
    for (let i = 0; i < 505; i++) {
      FrameLog.add({dir: 'tx', at: Date.now(), hex: i.toString(16).padStart(4, '0')});
    }
    FrameLog.add({dir: 'rx', at: Date.now(), hex: '00FF'.repeat(130)});
    byId('logPause').click();
  `);
  assert.ok(await js("byId('frameLog').offsetHeight + 30 <= innerHeight / 2 + 1"));
  assert.equal(await js("byId('logList').childElementCount"), 500);
  assert.equal(await js("byId('logList').querySelector('.log-data').textContent"), '00 06');
  assert.ok(await js("byId('logList').scrollWidth <= byId('logList').clientWidth"));
  assert.equal(await js("byId('logList').lastElementChild.querySelector('.log-data').textContent.split(' ').length"), 260);
  await js("byId('logList').scrollTop = 0");
  await until("byId('logState').textContent.includes('已暂停')");
  await js("byId('logClear').click()");
  assert.equal(await js("byId('logList').childElementCount"), 0);
  await js("byId('frameLog').style.height = ''; byId('logClose').click()");
  win.setSize(1220, 860);
  assert.ok(await js("byId('frameLog').hidden"));
  await js(`
    byId('btnConnectBar').click();
  `);
  await until('App.engineConnected');
  assert.equal(await js("byId('logPause').textContent"), '暂停刷新');
  await js("App.applyConfig({version:3,device:'test',fields:[],modbus:{fc:16,unit:255}})");
  await until("!App.engineConnected && byId('btnConnectBar').disabled && !App.state.read.size");
  assert.equal(await js("byId('connStatus').textContent"), '仅离线编辑');
  await js("App.applyConfig({version:3,device:'test',fields:[],modbus:{fc:3,unit:1,enronMode:true}})");
  assert.equal(await js("byId('btnConnectBar').disabled"), true);
  await js("App.applyConfig({version:3,device:'test',fields:[],modbus:{fc:3,unit:1}})");
  assert.equal(await js("byId('btnConnectBar').disabled"), false);
  await js("App.markDirty()");
  await pause(100);
  win.close();
  await pause(200);
  assert.equal(dialogs, 1);
  assert.ok(!win.isDestroyed());
  canceled = false;
  const closed = once(win, 'closed');
  win.close();
  await closed;
  assert.deepEqual(errors, []);
  assert.equal(dialogs, 2);
  assert.equal(JSON.parse(fs.readFileSync(target)).device, 'test');
  console.log('Electron 通过：示例点表、无效输入、地址范围、防重复提交、TCP 写入读回、日志暂停与复制、长帧与记录上限、断开清屏、取消保存和保存关闭');
  server.close();
  app.exit(0);
}
app.once('browser-window-created', (_e, win) => {
  run(win).catch(e => { console.error(e); app.exit(1); });
});
setTimeout(() => { console.error('Electron 测试超时'); app.exit(1); }, 15000 + process.argv.length * 1000);
require('../src/main');
