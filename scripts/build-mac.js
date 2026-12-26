'use strict';

// 只打包程序源码及运行依赖，不安装到系统目录。
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const pkg = require('../package.json');
const lock = require('../package-lock.json');

if (process.platform !== 'darwin') throw new Error('请在 macOS 上打包');
process.chdir(path.resolve(__dirname, '..'));
const name = pkg.productName;
const bundleId = process.env.MODBUS_BUNDLE_ID || 'org.modbusmap.desktop';
// Electron 在首次加载时按需下载运行时，支持 npm ci 后直接打包。
require('electron');
const runtime = 'node_modules/electron/dist';
const output = path.resolve('dist');
fs.mkdirSync(output, { recursive: true });
const stage = fs.mkdtempSync(path.join(output, '.build-'));
const bundle = path.join(stage, name + '.app');
const contents = path.join(bundle, 'Contents');
const resources = path.join(contents, 'Resources');
const appDir = path.join(resources, 'app');
const run = (tool, ...args) => execFileSync(tool, args, { stdio: 'inherit' });

function renameApp(dir, before, after, identifier, extra = {}) {
  const plist = path.join(dir, 'Info.plist');
  const info = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', plist]));
  delete info.ElectronAsarIntegrity; // 模板中的校验值只对应 default_app.asar
  Object.assign(info, {
    CFBundleName: after,
    CFBundleDisplayName: after,
    CFBundleExecutable: after,
    CFBundleIdentifier: identifier,
    CFBundleVersion: pkg.version,
    CFBundleShortVersionString: pkg.version,
    ...extra,
  });
  execFileSync('plutil', ['-convert', 'xml1', '-o', plist, '-'], { input: JSON.stringify(info) });
  fs.renameSync(path.join(dir, 'MacOS', before), path.join(dir, 'MacOS', after));
}

try {
  run('ditto', '--norsrc', path.join(runtime, 'Electron.app'), bundle);
  renameApp(contents, 'Electron', name, bundleId, {
    CFBundleIconFile: 'Modbus.icns',
    NSLocalNetworkUsageDescription: '通过 Modbus TCP 连接你指定的局域网设备。',
  });
  const frameworks = path.join(contents, 'Frameworks');
  for (const file of fs.readdirSync(frameworks)) {
    if (!file.startsWith('Electron Helper') || !file.endsWith('.app')) continue;
    const before = path.basename(file, '.app');
    const after = before.replace('Electron', name);
    const helper = path.join(frameworks, file);
    const role = before.match(/\((\w+)\)/)?.[1].toLowerCase();
    renameApp(path.join(helper, 'Contents'), before, after, bundleId + '.helper' + (role ? '.' + role : ''));
    fs.renameSync(helper, path.join(frameworks, after + '.app'));
  }
  fs.unlinkSync(path.join(resources, 'default_app.asar'));
  fs.unlinkSync(path.join(resources, 'electron.icns'));
  fs.copyFileSync('assets/Modbus-White.icns', path.join(resources, 'Modbus.icns'));
  for (const file of ['LICENSE', 'LICENSES.chromium.html']) {
    fs.copyFileSync(path.join(runtime, file), path.join(resources, file));
  }
  fs.mkdirSync(appDir);
  fs.copyFileSync('LICENSE', path.join(appDir, 'LICENSE'));
  const { version, main, dependencies } = pkg;
  fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({
    name: pkg.name, productName: name, version, license: pkg.license, main, dependencies,
  }, null, 2));
  const copy = rel => fs.cpSync(rel, path.join(appDir, rel), {
    recursive: true, filter: file => path.basename(file) !== '.DS_Store',
  });
  copy('src');
  for (const [rel, dep] of Object.entries(lock.packages)) {
    if (rel.startsWith('node_modules/') && !dep.dev) copy(rel);
  }

  // 本地临时签名，完成后再替换上次的构建产物。
  run('codesign', '--force', '--deep', '--sign', '-', bundle);
  run('codesign', '--verify', '--deep', '--strict', bundle);
  const target = path.join(output, path.basename(bundle));
  const backup = path.join(stage, 'previous.app');
  if (fs.existsSync(target)) fs.renameSync(target, backup);
  try {
    fs.renameSync(bundle, target);
  } catch (error) {
    if (fs.existsSync(backup)) fs.renameSync(backup, target);
    throw error;
  }
  console.log('已打包', target);
} finally {
  fs.rmSync(stage, { recursive: true, force: true });
}
