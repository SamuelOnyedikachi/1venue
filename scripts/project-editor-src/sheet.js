import { HocuspocusProvider } from '@hocuspocus/provider';
import { MAX_ROWS, MAX_COLS, capGrid, parseCsv, toCsv, sheetToJson, sheetToText } from './sheet-csv.js';

function loadCss(href) {
  if ([...document.querySelectorAll('link[rel="stylesheet"]')].some((l) => l.getAttribute('href') === href)) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const l = document.createElement('link');
    l.rel = 'stylesheet';
    l.href = href;
    l.onload = () => resolve();
    l.onerror = () => reject(new Error('Could not load ' + href));
    document.head.append(l);
  });
}

function loadScript(src) {
  if ([...document.querySelectorAll('script')].some((s) => s.getAttribute('src') === src)) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('Could not load ' + src));
    document.head.append(s);
  });
}

let assetsPromise = null;
function loadAssets() {
  if (!assetsPromise) {
    assetsPromise = (async () => {
      await loadCss('/vendor/jspreadsheet/jsuites.css');
      await loadCss('/vendor/jspreadsheet/jspreadsheet.css');
      await loadScript('/vendor/jspreadsheet/jsuites.js');
      await loadScript('/vendor/jspreadsheet/jspreadsheet.js');
    })();
  }
  return assetsPromise;
}

function waitSynced(provider, ms = 8000) {
  return new Promise((resolve) => {
    if (provider && (provider.isSynced || provider.synced)) return resolve();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(t);
      try { provider.off('synced', finish); } catch (_) {}
      try { provider.off('sync', finish); } catch (_) {}
      resolve();
    };
    const t = setTimeout(finish, ms);
    provider.on('synced', finish);
    provider.on('sync', finish);
  });
}

function peopleFromStates(states) {
  const list = [];
  const seen = new Set();
  for (const st of states || []) {
    const u = st && (st.user || st);
    const name = (u && (u.name || u.displayName)) || 'Someone';
    const key = (u && u.id) || name;
    if (seen.has(key)) continue;
    seen.add(key);
    list.push({ name, color: (u && u.color) || '#2563eb', avatarUrl: (u && (u.avatarUrl || u.avatar)) || null });
  }
  return list;
}

function writeY(ycells, ymeta, json) {
  const sheet = sheetToJson(json);
  ymeta.set('rows', sheet.rows);
  ymeta.set('cols', sheet.cols);
  const keep = new Set();
  for (let r = 0; r < sheet.rows; r++) {
    for (let c = 0; c < sheet.cols; c++) {
      const v = sheet.data[r][c];
      const k = r + ',' + c;
      keep.add(k);
      const cur = ycells.get(k);
      if ((v || '') !== (cur || '')) {
        if (v) ycells.set(k, v);
        else if (cur != null) ycells.delete(k);
      }
    }
  }
  for (const k of [...ycells.keys()]) {
    if (!keep.has(k)) ycells.delete(k);
  }
}

function readY(ycells, ymeta) {
  const rows = Math.max(1, Math.min(MAX_ROWS, Number(ymeta.get('rows')) || 1));
  const cols = Math.max(1, Math.min(MAX_COLS, Number(ymeta.get('cols')) || 1));
  const data = [];
  for (let r = 0; r < rows; r++) {
    const row = [];
    for (let c = 0; c < cols; c++) row.push(ycells.get(r + ',' + c) || '');
    data.push(row);
  }
  return { rows, cols, data };
}

export async function createProjectSheet(element, opts = {}) {
  const {
    token, documentName, canEdit = false, follow = false, user = { name: 'You', color: '#2563eb' },
    json = '', onUpdate, onReady, onStatus, onAwareness,
  } = opts;

  await loadAssets();
  const factory = window.jspreadsheet || window.jexcel;
  if (!factory) throw new Error('The spreadsheet library failed to load');

  const bindCollab = !!(token && documentName && (canEdit || follow));
  const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/collab`;
  let provider = null;
  if (bindCollab) {
    provider = new HocuspocusProvider({
      url,
      name: documentName,
      token,
      onStatus: ({ status }) => { if (onStatus) onStatus(status); },
      onAwarenessChange: ({ states }) => { if (onAwareness) onAwareness(peopleFromStates(states)); },
    });
    await waitSynced(provider);
  }

  const ydoc = provider && provider.document;
  const ycells = ydoc ? ydoc.getMap('cells') : null;
  const ymeta = ydoc ? ydoc.getMap('meta') : null;
  let initial = sheetToJson(json || '{"rows":20,"cols":8,"data":[]}');
  if (ycells && ymeta && (ymeta.get('rows') || ycells.size)) {
    initial = readY(ycells, ymeta);
  } else if (ycells && ymeta && canEdit) {
    ydoc.transact(() => writeY(ycells, ymeta, initial));
  }

  element.replaceChildren();
  const host = document.createElement('div');
  host.className = 'proj-sheet-host';
  element.append(host);

  let applying = false;
  const worksheet = factory(host, {
    data: initial.data.length ? capGrid(initial.data, { maxRows: initial.rows, maxCols: initial.cols }) : [Array(initial.cols).fill('')],
    minDimensions: [initial.cols, initial.rows],
    defaultColWidth: 96,
    tableOverflow: true,
    tableWidth: '100%',
    tableHeight: '100%',
    columnSorting: false,
    allowInsertColumn: !!canEdit,
    allowInsertRow: !!canEdit,
    allowDeleteColumn: !!canEdit,
    allowDeleteRow: !!canEdit,
    allowRenameColumn: false,
    about: false,
    editable: !!canEdit,
    onafterchanges: function () {
      if (applying || !canEdit) return;
      emit();
      if (ycells && ymeta) {
        const next = currentJson();
        ydoc.transact(() => writeY(ycells, ymeta, next));
      }
    },
    oninsertrow: function () { if (canEdit) clampAndEmit(); },
    oninsertcolumn: function () { if (canEdit) clampAndEmit(); },
  });
  const inst = Array.isArray(worksheet) ? worksheet[0] : worksheet;

  function currentJson() {
    const data = inst.getData ? inst.getData() : [];
    const grid = capGrid(data);
    return { rows: grid.length, cols: grid[0] ? grid[0].length : 0, data: grid };
  }

  function emit() {
    const next = currentJson();
    const text = toCsv(next.data);
    const raw = JSON.stringify(next);
    if (onUpdate) onUpdate({ html: '', text, json: raw, words: text.split(/\s+/).filter(Boolean).length, chars: text.length });
  }

  function clampAndEmit() {
    const next = currentJson();
    if (next.rows > MAX_ROWS || next.cols > MAX_COLS) {
      const clipped = sheetToJson(next);
      applying = true;
      try { inst.setData(clipped.data); } catch (_) {}
      applying = false;
    }
    emit();
    if (ycells && ymeta) ydoc.transact(() => writeY(ycells, ymeta, currentJson()));
  }

  if (ycells) {
    const onY = (ev) => {
      if (ev.transaction && ev.transaction.local) return;
      const next = readY(ycells, ymeta);
      applying = true;
      try { inst.setData(next.data); } catch (_) {}
      applying = false;
      emit();
    };
    ycells.observe(onY);
    ymeta.observe(onY);
  }

  function destroy() {
    try { if (inst && inst.destroy) inst.destroy(); } catch (_) {}
    try { if (provider) provider.destroy(); } catch (_) {}
    element.replaceChildren();
  }

  function setEditable(v) {
    try { inst.options.editable = !!v; } catch (_) {}
  }

  function setContent() { /* snapshots are not applied to a live Yjs sheet */ }

  function importCsv(text) {
    const parsed = parseCsv(text);
    applying = true;
    try { inst.setData(parsed.data.length ? parsed.data : [['']]); } catch (_) {}
    applying = false;
    emit();
    if (ycells && ymeta) ydoc.transact(() => writeY(ycells, ymeta, currentJson()));
    return parsed;
  }

  function exportCsv() { return toCsv(currentJson().data); }

  if (onReady) onReady(inst);
  emit();

  return {
    kind: 'sheet',
    editor: null,
    provider,
    destroy,
    setEditable,
    setContent,
    focus: () => { try { inst.updateSelectionFromCoords(0, 0, 0, 0); } catch (_) {} },
    insertImage() {},
    insertComment() {},
    counts: () => ({ words: 0, chars: 0 }),
    importCsv,
    exportCsv,
    getJson: currentJson,
  };
}

export { parseCsv, toCsv, sheetToJson, sheetToText, MAX_ROWS, MAX_COLS };
