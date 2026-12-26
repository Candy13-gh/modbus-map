// 文档的序列化、脏状态和文件操作。解析和检查全部通过后才替换当前点表。
window.createDocuments = function (state, statusNote, resetTable) {
  'use strict';
  const { api, Validation, Layout } = window;
  let configPath = null;
  let dirty = false;
  let revision = 0;
  let saving = false;
  let note;
  let mbpTemplate;
  let exporting = false;

  function updateDocChrome() {
    const name = configPath ? configPath.split('/').pop() : mbpTemplate ? 'MBP 已导入' : '未命名';
    const btn = document.getElementById('btnSaveCfg');
    btn.classList.toggle('dirty', dirty);
    btn.title = configPath ? `保存到 ${configPath}` : '保存';
    const label = document.getElementById('docName');
    label.textContent = name;
    label.classList.toggle('dirty', dirty);
    api.ui.setDirty(dirty);
    api.ui.setTitle(`${dirty ? '● ' : ''}${name}`);
  }

  function markDirty() {
    revision++;
    if (dirty) return;
    dirty = true;
    updateDocChrome();
  }

  function docPayload() {
    const modbus = window.SettingsBridge.getModbus();
    if (!modbus) throw new Error('设置尚未载入');
    const fields = state.fields.map(({ name, sim, display, ...field }) => ({
      ...field, offset: field.offset - state.base,
    }));
    const names = Object.fromEntries(Array.from(state.names, ([addr, name]) => [addr - state.base, name]));
    return { version: 3, device: state.device, modbus, fields, names, note, mbpTemplate, mbpOptions: state.mbpOptions };
  }

  async function saveConfig(asNew) {
    if (saving) return;
    saving = true;
    const before = revision;
    let ok = false;
    try {
      const data = docPayload();
      const r = asNew || !configPath ? await api.config.save(data) : await api.config.writeTo(configPath, data);
      if (r.canceled) return;
      if (!r.ok) throw new Error(r.error);
      configPath = r.path;
      ok = before === revision;
      dirty = !ok;
      updateDocChrome();
      statusNote(ok ? `已保存：${configPath}` : '保存期间有新修改，请再次保存');
    } catch (e) {
      statusNote(`保存失败：${e.message}`);
    } finally {
      saving = false;
      api.ui.saveResult(ok);
    }
  }

  function applyConfig(data, path = null) {
    if (!Array.isArray(data?.fields)) throw new Error('不是有效的配置文件');
    const current = window.SettingsBridge.getModbus();
    if (!current) throw new Error('设置尚未载入');
    const m = data.modbus ?? data.window ?? {};
    const modbus = { ...current, ...m };
    if (m.enronMode === undefined) delete modbus.enronMode;
    if (m.start === undefined && m.base !== undefined) modbus.start = m.base;
    Validation.checkDocument(modbus);

    // v2 及更早使用绝对地址，v3 使用相对起点的偏移。
    const legacy = (data.version || 0) < 3;
    const address = offset => {
      Validation.integer(offset, 0, 65535, '点表偏移');
      if (legacy && offset < modbus.start) throw new Error('旧版点表地址小于起始地址');
      return legacy ? offset : offset + modbus.start;
    };
    const fields = data.fields.map(f => {
      const { display, scale, ...copy } = f;
      if (display === 'hex') copy.type = copy.type === 'uint32' ? 'hex32' : 'hex16';
      if (!Object.hasOwn(Layout.WORD_TYPES, copy.type)) throw new Error('未知字段类型');
      if (copy.access !== undefined && !['r', 'rw'].includes(copy.access)) throw new Error('字段读写权限无效');
      if (copy.byteOrder && !['ABCD', 'BADC', 'CDAB', 'DCBA', 'GHEFCDAB', 'HGFEDCBA'].includes(copy.byteOrder)) {
        throw new Error('未知字节序');
      }
      copy.offset = address(copy.offset);
      const width = Layout.WORD_TYPES[copy.type].bytes / 2;
      if (copy.words === undefined) copy.words = width;
      Validation.integer(copy.words, 1, 125, '字段格数');
      if (copy.type !== 'ascii' && copy.words !== width) throw new Error('字段类型与格数不符');
      if (copy.bits && (!Array.isArray(copy.bits) || copy.bits.some(b => !b || !Number.isInteger(b.bit)))) {
        throw new Error('位定义无效');
      }
      return copy;
    });
    const names = new Map();
    if (data.names) {
      for (const [k, v] of Object.entries(data.names)) {
        if (!/^\d+$/.test(k) || typeof v !== 'string') throw new Error('点表名称或地址无效');
        names.set(address(Number(k)), v);
      }
    } else {
      for (const f of fields) if (f.name) names.set(f.offset, f.name);
    }

    resetTable();
    state.base = modbus.start;
    state.device = data.device || window.DEFAULT_TABLE.device;
    state.fields = fields;
    state.names = names;
    note = data.note;
    mbpTemplate = data.mbpTemplate;
    state.mbpOptions = data.mbpOptions;
    window.SettingsBridge.setModbus(modbus);
    configPath = path;
    dirty = false;
    revision++;
    updateDocChrome();
  }

  async function exportMbp() {
    if (exporting || saving) return;
    exporting = true;
    try {
      const data = docPayload();
      const r = await api.config.exportMbp(data);
      if (r.canceled) return;
      if (!r.ok) throw new Error(r.error);
      statusNote(`已导出：${r.path}`);
    } catch (e) {
      await api.ui.showError('无法导出 MBP', e.message);
    } finally {
      exporting = false;
    }
  }

  async function readDrop(file) {
    if (/\.mbp$/i.test(file.name)) {
      if (file.size > 4 * 1024 * 1024) throw new Error('MBP 文件过大');
      return api.config.importMbp(file.name, new Uint8Array(await file.arrayBuffer()));
    }
    return { ok: true, data: JSON.parse(await file.text()), path: api.file.pathFor(file) || null };
  }

  async function loadConfig(file) {
    if (saving || exporting) return statusNote('请等待保存完成');
    const before = revision;
    if (dirty && !(await api.ui.confirm({
      message: '当前有未保存的修改',
      detail: '加载新的配置会丢弃这些修改，继续吗？',
      okLabel: '继续加载',
    }))) return;
    try {
      const r = file ? await readDrop(file) : await api.config.load();
      if (r.canceled) return;
      if (!r.ok) throw new Error(r.error);
      if (saving || before !== revision) throw new Error('当前配置已更改，请重新加载');
      applyConfig(r.data, r.path);
      statusNote(`已加载：${r.path || r.source || file.name}`);
    } catch (e) {
      await api.ui.showError('无法加载配置', e.message);
    }
  }

  return { markDirty, updateDocChrome, saveConfig, loadConfig, exportMbp, applyConfig };
};
