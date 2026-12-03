import { planBorders, applyPlan, SIDES } from './sheet-borders.js';
import { isCurrencyFormat, currencyOf, currencyMask, toCurrencyFormat, currencyOptions } from './sheet-currency.js';
import { MAX_ROWS, MAX_COLS, MIN_ROWS, capGrid, parseCsv, toCsv, sheetToJson, sheetToText, compactSheetText } from './sheet-csv.js';
import { createCollabProvider } from './collab-client.js';
import { REF_COLORS, a1, rangeA1, parseRefs, insertRef, mirrorHtml } from './sheet-fx.js';
import { asWorkbook, packWorkbook, uniqueSheetName, newSheetId, writeWorkbookToY, readWorkbookFromY, normalizeSheet, parseA1Range, colName as a1Name, workbookHasContent } from './sheet-book.js';
import { installSheetFormulas, rewriteFormulas, attachFormulaAutocomplete } from './sheet-formulas.js';
import { mountShapeLayer } from './sheet-shapes.js';
import { mountChartLayer } from './sheet-charts.js';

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
    const id = u && (u.userId || u.id || u.user_id);
    const key = id != null ? 'id:' + id : 'n:' + name;
    if (seen.has(key)) continue;
    seen.add(key);
    list.push({ id, userId: id, name, color: (u && u.color) || '#2563eb', avatarUrl: (u && (u.avatarUrl || u.avatar)) || null });
  }
  return list;
}

function writeY(ycells, ymeta, json) {
  const sheet = sheetToJson(json);
  const extra = typeof json === 'string' ? (() => { try { return JSON.parse(json); } catch { return {}; } })() : (json || {});
  ymeta.set('rows', sheet.rows);
  ymeta.set('cols', sheet.cols);
  const styles = extra.styles || sheet.styles || null;
  const merge = extra.merge || sheet.merge || null;
  if (styles) ymeta.set('styles', typeof styles === 'string' ? styles : JSON.stringify(styles));
  else if (ymeta.get('styles')) ymeta.delete('styles');
  if (merge) ymeta.set('merge', typeof merge === 'string' ? merge : JSON.stringify(merge));
  else if (ymeta.get('merge')) ymeta.delete('merge');
  for (const key of ['formats', 'wrap', 'borders', 'colWidths', 'rowHeights']) {
    const val = extra[key] || sheet[key] || null;
    if (val && Object.keys(val).length) ymeta.set(key, typeof val === 'string' ? val : JSON.stringify(val));
    else if (ymeta.get(key)) ymeta.delete(key);
  }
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
  const rows = Math.max(MIN_ROWS, Math.min(MAX_ROWS, Number(ymeta.get('rows')) || MIN_ROWS));
  const cols = Math.max(1, Math.min(MAX_COLS, Number(ymeta.get('cols')) || 1));
  const data = [];
  for (let r = 0; r < rows; r++) {
    const row = [];
    for (let c = 0; c < cols; c++) row.push(ycells.get(r + ',' + c) || '');
    data.push(row);
  }
  let styles = null, merge = null, formats = null, wrap = null, borders = null;
  try { styles = JSON.parse(ymeta.get('styles') || 'null'); } catch (_) {}
  try { merge = JSON.parse(ymeta.get('merge') || 'null'); } catch (_) {}
  try { formats = JSON.parse(ymeta.get('formats') || 'null'); } catch (_) {}
  try { wrap = JSON.parse(ymeta.get('wrap') || 'null'); } catch (_) {}
  try { borders = JSON.parse(ymeta.get('borders') || 'null'); } catch (_) {}
  let colWidths = null, rowHeights = null;
  try { colWidths = JSON.parse(ymeta.get('colWidths') || 'null'); } catch (_) {}
  try { rowHeights = JSON.parse(ymeta.get('rowHeights') || 'null'); } catch (_) {}
  return {
    rows, cols, data,
    styles: styles || undefined,
    merge: merge || undefined,
    formats: formats || undefined,
    wrap: wrap || undefined,
    borders: borders || undefined,
    colWidths: colWidths || undefined,
    rowHeights: rowHeights || undefined,
  };
}

export async function createProjectSheet(element, opts = {}) {
  const {
    token, documentName, canEdit = false, follow = false, user = { name: 'You', color: '#2563eb' },
    json = '', onUpdate, onReady, onStatus, onAwareness, onStateless, onAuthenticationFailed,
    overlayHost: overlayHostFn,
  } = opts;

  await loadAssets();
  try { sessionStorage.setItem('jexcel', '1'); } catch (_) {}
  const factory = window.jspreadsheet || window.jexcel;
  if (!factory) throw new Error('The spreadsheet library failed to load');

  const bindCollab = !!(documentName && token);
  const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/collab`;
  let provider = null;
  if (bindCollab) {
    provider = createCollabProvider({
      url,
      name: documentName,
      token,
      onStatus,
      onAwarenessChange: ({ states }) => { if (onAwareness) onAwareness(peopleFromStates(states)); },
      onStateless,
      onAuthenticationFailed,
    });
    await waitSynced(provider);
  }

  const ydoc = provider && provider.document;
  let book = asWorkbook(json || {});
  if (ydoc) {
    const fromY = readWorkbookFromY(ydoc);
    const hasBook = !!(ydoc.getMap('book') && ydoc.getMap('book').get('order'));
    const hasLegacy = !!(ydoc.getMap('meta') && (ydoc.getMap('meta').get('rows') || (ydoc.getMap('cells') && ydoc.getMap('cells').size)));
    const yHas = workbookHasContent(fromY);
    const snapHas = workbookHasContent(book);
    if (yHas) book = fromY;
    else if (snapHas) ydoc.transact(() => writeWorkbookToY(ydoc, book));
    else if (hasBook || hasLegacy) book = fromY;
    else if (canEdit) ydoc.transact(() => writeWorkbookToY(ydoc, book));
  }
  let initial = book.sheets[book.active] || book.sheets[0];

  element.replaceChildren();
  const wrap = document.createElement('div');
  wrap.className = 'proj-sheet-wrap';
  const host = document.createElement('div');
  host.className = 'proj-sheet-host';
  const tabsEl = document.createElement('div');
  tabsEl.className = 'proj-sheet-tabs';
  wrap.append(host, tabsEl);
  element.append(wrap);

  let applying = false;
  let boot = true;
  let lastRange = null;
  const startCols = Math.max(1, Number(initial.cols) || 8);
  const startRows = Math.max(initial.rows, MIN_ROWS);
  const initColumns = Array.from({ length: startCols }, (_, i) => {
    const w = initial.colWidths && (initial.colWidths[i] ?? initial.colWidths[String(i)]);
    return { width: w ? Number(w) : 96 };
  });
  const initRows = {};
  for (const [k, v] of Object.entries(initial.rowHeights || {})) {
    const n = parseInt(v, 10);
    if (n > 0) initRows[k] = { height: n + 'px' };
  }
  let inst = null;
  const worksheet = factory(host, {
    data: initial.data.length ? capGrid(initial.data, { maxRows: initial.rows, maxCols: initial.cols }) : [Array(initial.cols).fill('')],
    minDimensions: [initial.cols, startRows],
    style: initial.styles || {},
    mergeCells: initial.merge || {},
    columns: initColumns,
    rows: initRows,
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
    contextMenu: function (el, x, y, ev) { return buildContextMenu(x, y, ev); },
    onafterchanges: function () {
      if (applying || boot || !canEdit) return;
      emit();
      if (ydoc) {
        const next = currentJson();
        ydoc.transact(() => writeWorkbookToY(ydoc, next));
      }
    },
    oninsertrow: function () { if (!boot && canEdit) clampAndEmit(); },
    oninsertcolumn: function () { if (!boot && canEdit) clampAndEmit(); },
    onresizecolumn: function () { if (chartLayer) chartLayer.relayout(); if (shapeLayer) shapeLayer.relayout(); if (!boot && canEdit) persistMeta(); },
    onresizerow: function () { if (chartLayer) chartLayer.relayout(); if (shapeLayer) shapeLayer.relayout(); if (!boot && canEdit) persistMeta(); },
    oneditionstart: function () { armEditor(); syncFx(); },
    oneditionend: function () { clearRefHighlights(); pendingPick = null; fxBarFocused = false; syncFx(); },
    onselection: function () {
      if (inst && inst.selectedCell) lastRange = inst.selectedCell.slice();
      syncFx();
    },
  });
  inst = Array.isArray(worksheet) ? worksheet[0] : worksheet;
  try { host.querySelectorAll('.jexcel_about').forEach((n) => n.remove()); } catch (_) {}
  if (inst && typeof inst.executeFormula === 'function') {
    const origFx = inst.executeFormula.bind(inst);
    inst.executeFormula = function (expression, x, y) {
      return origFx(rewriteFormulas(expression), x, y);
    };
  }
  installSheetFormulas(() => inst);

  let chartLayer = null;
  let shapeLayer = null;
  let paintingTabs = false;

  const formatStore = Object.assign({}, initial.formats || {});
  const wrapStore = Object.assign({}, initial.wrap || {});
  const borderStore = Object.assign({}, initial.borders || {});


  let fxBar = null;
  let fxBarFocused = false;
  let pickActive = false;
  let pendingPick = null;
  let pickStart = null;

  function snapshotColWidths() {
    const out = {};
    try {
      const all = inst.getWidth();
      (all || []).forEach((w, i) => {
        const n = parseInt(w, 10);
        if (n && n !== 96) out[i] = n;
      });
    } catch (_) {}
    return out;
  }
  function snapshotRowHeights() {
    const out = {};
    try {
      const all = inst.getHeight();
      if (all && typeof all === 'object') {
        for (const [k, v] of Object.entries(all)) {
          const n = parseInt(v, 10);
          if (n > 0) out[k] = n;
        }
      }
    } catch (_) {}
    return out;
  }
  function applySizes(colWidths, rowHeights) {
    if (colWidths) {
      for (const [k, v] of Object.entries(colWidths)) {
        const n = parseInt(v, 10);
        if (n > 0) try { inst.setWidth(Number(k), n); } catch (_) {}
      }
    }
    if (rowHeights) {
      for (const [k, v] of Object.entries(rowHeights)) {
        const n = parseInt(v, 10);
        if (n > 0) try { inst.setHeight(Number(k), n); } catch (_) {}
      }
    }
  }

  function overlayRoot() {
    if (typeof overlayHostFn === 'function') {
      try { const n = overlayHostFn(); if (n) return n; } catch (_) {}
    }
    return (typeof document !== 'undefined' && document.fullscreenElement) || document.body;
  }

  function persistY() {
    if (ydoc) ydoc.transact(() => writeWorkbookToY(ydoc, currentJson()));
  }

  function openSizePop({ label, value, onApply, ev }) {
    document.querySelectorAll('.proj-size-pop').forEach((n) => n.remove());
    const pop = document.createElement('div');
    pop.className = 'proj-size-pop';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', label);
    const lab = document.createElement('label');
    lab.className = 'proj-size-label';
    lab.textContent = label;
    const inp = document.createElement('input');
    inp.type = 'number';
    inp.min = '8';
    inp.max = '800';
    inp.step = '1';
    inp.value = String(parseInt(value, 10) || 24);
    inp.className = 'proj-size-input';
    inp.setAttribute('aria-label', label);
    const unit = document.createElement('span');
    unit.className = 'proj-size-unit';
    unit.textContent = 'px';
    const go = () => {
      const n = parseInt(inp.value, 10);
      pop.remove();
      if (Number.isFinite(n) && n > 0 && onApply) onApply(n);
    };
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); go(); }
      if (e.key === 'Escape') { e.preventDefault(); pop.remove(); }
    });
    pop.addEventListener('pointerdown', (e) => e.stopPropagation());
    const row = document.createElement('div');
    row.className = 'proj-size-row';
    row.append(inp, unit);
    pop.append(lab, row);
    overlayRoot().append(pop);
    const px = ev && ev.clientX != null ? ev.clientX : 80;
    const py = ev && ev.clientY != null ? ev.clientY : 80;
    const place = () => {
      if (!pop.isConnected) return;
      const tw = pop.offsetWidth, th = pop.offsetHeight;
      let left = px;
      let top = py + 8;
      if (left + tw > innerWidth - 8) left = Math.max(8, innerWidth - tw - 8);
      if (top + th > innerHeight - 8) top = Math.max(8, py - th - 8);
      pop.style.left = left + 'px';
      pop.style.top = top + 'px';
    };
    const off = (e) => { if (!pop.contains(e.target)) pop.remove(); };
    const onKey = (e) => { if (e.key === 'Escape') pop.remove(); };
    const remove = pop.remove.bind(pop);
    pop.remove = () => {
      remove();
      window.removeEventListener('resize', place);
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', off);
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('keydown', onKey);
    setTimeout(() => { if (pop.isConnected) document.addEventListener('pointerdown', off); }, 0);
    setTimeout(() => inp.focus(), 0);
  }

  function selectedRowIndexes(fallbackY) {
    let ids = [];
    try { ids = inst.getSelectedRows(true) || []; } catch (_) {}
    if (!ids.length) {
      const cells = selectedCells();
      if (cells.length) ids = [...new Set(cells.map((c) => c.y))];
    }
    if (!ids.length && fallbackY != null && fallbackY !== '') ids = [Number(fallbackY)];
    return ids.map(Number).filter(Number.isFinite);
  }
  function selectedColIndexes(fallbackX) {
    let ids = [];
    try { ids = inst.getSelectedColumns() || []; } catch (_) {}
    if (!ids.length) {
      const cells = selectedCells();
      if (cells.length) ids = [...new Set(cells.map((c) => c.x))];
    }
    if (!ids.length && fallbackX != null && fallbackX !== '') ids = [Number(fallbackX)];
    return ids.map(Number).filter(Number.isFinite);
  }

  function currentRowHeight(y) {
    try {
      const h = inst.getHeight(y);
      const n = parseInt(h, 10);
      if (n > 0) return n;
    } catch (_) {}
    try { return Math.round((inst.rows[y] && inst.rows[y].getBoundingClientRect().height) || 24); } catch (_) { return 24; }
  }
  function currentColWidth(x) {
    try {
      const w = inst.getWidth(x);
      const n = parseInt(w, 10);
      if (n > 0) return n;
    } catch (_) {}
    return 96;
  }

  function setRowHeights(px, rows) {
    if (!canEdit) return;
    const n = parseInt(px, 10);
    if (!(n > 0)) return;
    for (const y of rows) try { inst.setHeight(y, n); } catch (_) {}
    persistMeta();
  }
  function setColWidths(px, cols) {
    if (!canEdit) return;
    const n = parseInt(px, 10);
    if (!(n > 0)) return;
    for (const x of cols) try { inst.setWidth(x, n); } catch (_) {}
    persistMeta();
  }

  function buildContextMenu(x, y, ev) {
    const items = [];
    if (!canEdit) {
      items.push({ title: 'Copy', onclick: () => { try { inst.copy(true); } catch (_) {} } });
      return items;
    }
    if (y == null) {
      items.push({ title: 'Insert column before', onclick: () => inst.insertColumn(1, parseInt(x), 1) });
      items.push({ title: 'Insert column after', onclick: () => inst.insertColumn(1, parseInt(x), 0) });
      items.push({ title: 'Delete selected columns', onclick: () => inst.deleteColumn(inst.getSelectedColumns().length ? undefined : parseInt(x)) });
      items.push({ type: 'line' });
      items.push({
        title: 'Column width…',
        onclick: () => {
          const cols = selectedColIndexes(x);
          openSizePop({
            label: 'Column width',
            value: currentColWidth(cols[0]),
            ev,
            onApply: (n) => setColWidths(n, cols),
          });
        },
      });
    } else {
      items.push({ title: 'Insert row before', onclick: () => inst.insertRow(1, parseInt(y), 1) });
      items.push({ title: 'Insert row after', onclick: () => inst.insertRow(1, parseInt(y)) });
      items.push({ title: 'Delete selected rows', onclick: () => inst.deleteRow(inst.getSelectedRows().length ? undefined : parseInt(y)) });
      items.push({ type: 'line' });
      items.push({
        title: 'Row height…',
        onclick: () => {
          const rows = selectedRowIndexes(y);
          openSizePop({
            label: 'Row height',
            value: currentRowHeight(rows[0]),
            ev,
            onApply: (n) => setRowHeights(n, rows),
          });
        },
      });
      if (x != null && x !== '') {
        items.push({
          title: 'Column width…',
          onclick: () => {
            const cols = selectedColIndexes(x);
            openSizePop({
              label: 'Column width',
              value: currentColWidth(cols[0]),
              ev,
              onApply: (n) => setColWidths(n, cols),
            });
          },
        });
      }
    }
    items.push({ type: 'line' });
    items.push({ title: 'Copy', shortcut: 'Ctrl + C', onclick: () => { try { inst.copy(true); } catch (_) {} } });
    if (navigator && navigator.clipboard) {
      items.push({
        title: 'Paste',
        shortcut: 'Ctrl + V',
        onclick: () => {
          if (!inst.selectedCell) return;
          navigator.clipboard.readText().then((text) => {
            if (text) inst.paste(inst.selectedCell[0], inst.selectedCell[1], text);
          });
        },
      });
    }
    items.push({ type: 'line' });
    items.push({ title: 'Clear contents', onclick: () => clearCells('contents') });
    items.push({ title: 'Clear formats', onclick: () => clearCells('formats') });
    items.push({ title: 'Clear all', onclick: () => clearCells('all') });
    return items;
  }

  function activeCoords() {
    const sel = inst.selectedCell;
    if (Array.isArray(sel) && sel.length >= 2) return { x: Number(sel[0]) || 0, y: Number(sel[1]) || 0 };
    return { x: 0, y: 0 };
  }
  function rawValue(x, y) {
    const v = inst.options.data[y] && inst.options.data[y][x];
    return v == null ? '' : String(v);
  }
  function getEditorEl() {
    if (!inst.edition) return null;
    const cell = inst.edition[0];
    return cell && cell.querySelector && cell.querySelector('input,textarea');
  }
  function editText() {
    const ed = getEditorEl();
    if (ed) return ed.value;
    if (fxBar && fxBarFocused) return fxBar.field.value;
    const a = activeCoords();
    return rawValue(a.x, a.y);
  }
  function editCaret() {
    const ed = getEditorEl();
    if (ed && typeof ed.selectionStart === 'number') return ed.selectionStart;
    if (fxBar && typeof fxBar.field.selectionStart === 'number') return fxBar.field.selectionStart;
    return (editText() || '').length;
  }

  function clearRefHighlights() {
    host.querySelectorAll('.proj-sheet-ref').forEach((el) => {
      el.classList.remove('proj-sheet-ref');
      el.style.removeProperty('--ref');
    });
  }
  function applyHighlights(text) {
    clearRefHighlights();
    const src = text == null ? editText() : text;
    if (!String(src).startsWith('=')) {
      if (fxBar) fxBar.mirror.innerHTML = mirrorHtml(src);
      return;
    }
    const refs = parseRefs(src);
    for (const r of refs) {
      for (let y = r.y0; y <= r.y1; y++) {
        for (let x = r.x0; x <= r.x1; x++) {
          let td = null;
          try { td = inst.getCellFromCoords(x, y); } catch (_) {}
          if (td) {
            td.classList.add('proj-sheet-ref');
            td.style.setProperty('--ref', r.color);
          }
        }
      }
    }
    if (fxBar) fxBar.mirror.innerHTML = mirrorHtml(src);
  }

  function writeEditor(text, caret) {
    const ed = getEditorEl();
    if (ed) {
      ed.value = text;
      try { ed.setSelectionRange(caret, caret); } catch (_) {}
    }
    if (fxBar) {
      fxBar.field.value = text;
      try { fxBar.field.setSelectionRange(caret, caret); } catch (_) {}
      fxBar.mirror.innerHTML = mirrorHtml(text);
    }
    applyHighlights(text);
  }

  function isPickMode() {
    if (!canEdit) return false;
    if (!inst.edition && !fxBarFocused) return false;
    const text = editText();
    if (!String(text).startsWith('=')) return false;
    const caret = editCaret();
    return !!insertRef(text, caret, pendingPick, 'A1');
  }

  function cellFromEvent(e) {
    const td = e.target && e.target.closest && e.target.closest('td[data-x][data-y]');
    if (!td || !host.contains(td)) return null;
    if (td.classList.contains('jexcel_row') || td.classList.contains('jexcel_selectall')) return null;
    const x = Number(td.getAttribute('data-x'));
    const y = Number(td.getAttribute('data-y'));
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    if (inst.edition && Number(inst.edition[2]) === x && Number(inst.edition[3]) === y) return null;
    return { x, y, el: td };
  }

  function applyPickedRange(x0, y0, x1, y1) {
    const ref = rangeA1(x0, y0, x1, y1);
    const text = editText();
    const caret = editCaret();
    const next = insertRef(text, caret, pendingPick, ref);
    if (!next) return;
    pendingPick = next.pending;
    writeEditor(next.text, next.caret);
  }

  function onPickDown(e) {
    if (e.button != null && e.button !== 0) return;
    if (!isPickMode()) return;
    const cell = cellFromEvent(e);
    if (!cell) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    pickActive = true;
    pickStart = { x: cell.x, y: cell.y };
    applyPickedRange(cell.x, cell.y, cell.x, cell.y);
  }
  function onPickMove(e) {
    if (!pickActive || !pickStart) return;
    const cell = cellFromEvent(e);
    if (!cell) return;
    e.preventDefault();
    applyPickedRange(pickStart.x, pickStart.y, cell.x, cell.y);
  }
  function onPickUp() {
    pickActive = false;
    pickStart = null;
  }

  host.addEventListener('mousedown', onPickDown, true);
  host.addEventListener('mousemove', onPickMove, true);
  window.addEventListener('mouseup', onPickUp, true);

  function armEditor() {
    const ed = getEditorEl();
    if (!ed) {
      setTimeout(() => {
        const again = getEditorEl();
        if (again) hookEditor(again);
      }, 0);
      return;
    }
    hookEditor(ed);
  }
  function hookEditor(ed) {
    if (ed._projFx) return;
    ed._projFx = true;
    const prevBlur = ed.onblur;
    ed.onblur = function (ev) {
      if (pickActive || fxBarFocused) return;
      if (typeof prevBlur === 'function') prevBlur.call(this, ev);
    };
    ed.addEventListener('input', () => {
      pendingPick = null;
      if (fxBar) {
        fxBar.field.value = ed.value;
        fxBar.mirror.innerHTML = mirrorHtml(ed.value);
      }
      applyHighlights(ed.value);
    });
    ed.addEventListener('keyup', () => applyHighlights(ed.value));
    ed.addEventListener('click', () => applyHighlights(ed.value));
    attachFormulaAutocomplete(ed, {
      onInsert: (text) => {
        if (fxBar) { fxBar.field.value = text; fxBar.mirror.innerHTML = mirrorHtml(text); }
        applyHighlights(text);
      },
    });
    applyHighlights(ed.value);
    if (fxBar) {
      fxBar.field.value = ed.value;
      fxBar.mirror.innerHTML = mirrorHtml(ed.value);
    }
  }

  function ensureEditor() {
    if (inst.edition) { armEditor(); return getEditorEl(); }
    const a = activeCoords();
    let cell = null;
    try { cell = inst.getCellFromCoords(a.x, a.y); } catch (_) {}
    if (cell && inst.openEditor) {
      try { inst.openEditor(cell); } catch (_) {}
      armEditor();
    }
    return getEditorEl();
  }

  function commitFx() {
    const a = activeCoords();
    if (inst.edition) {
      try { inst.closeEditor(inst.edition[0], true); } catch (_) {}
    } else if (fxBar) {
      try { inst.setValueFromCoords ? inst.setValueFromCoords(a.x, a.y, fxBar.field.value) : inst.setValue(a1(a.x, a.y), fxBar.field.value); } catch (_) {}
    }
    clearRefHighlights();
    pendingPick = null;
    fxBarFocused = false;
    try { inst.updateSelectionFromCoords(a.x, a.y + 1, a.x, a.y + 1); } catch (_) {}
    syncFx();
  }
  function cancelFx() {
    if (inst.edition) {
      try { inst.closeEditor(inst.edition[0], false); } catch (_) {}
    }
    clearRefHighlights();
    pendingPick = null;
    fxBarFocused = false;
    syncFx();
  }

  function syncFx() {
    if (!fxBar) return;
    const a = activeCoords();
    fxBar.name.textContent = a1(a.x, a.y);
    if (fxBarFocused || inst.edition) {
      const text = inst.edition ? (getEditorEl() ? getEditorEl().value : fxBar.field.value) : rawValue(a.x, a.y);
      if (document.activeElement !== fxBar.field) {
        fxBar.field.value = text;
        fxBar.mirror.innerHTML = mirrorHtml(text);
      } else {
        fxBar.mirror.innerHTML = mirrorHtml(fxBar.field.value);
      }
      if (String(text).startsWith('=')) applyHighlights(text);
      else clearRefHighlights();
      return;
    }
    const text = rawValue(a.x, a.y);
    fxBar.field.value = text;
    fxBar.mirror.innerHTML = mirrorHtml(text);
    clearRefHighlights();
  }

  function attachFormulaBar(parts) {
    fxBar = parts;
    if (!parts) return;
    const field = parts.field;
    field.addEventListener('pointerdown', () => { fxBarFocused = true; });
    field.addEventListener('focus', () => {
      fxBarFocused = true;
      if (canEdit) ensureEditor();
      const ed = getEditorEl();
      if (ed && field.value !== ed.value && !field.value) {
        field.value = ed.value;
        parts.mirror.innerHTML = mirrorHtml(ed.value);
      }
    });
    field.addEventListener('blur', () => {
      setTimeout(() => {
        if (pickActive) return;
        if (document.activeElement === field) return;
        fxBarFocused = false;
      }, 0);
    });
    field.addEventListener('input', () => {
      if (!canEdit) return;
      pendingPick = null;
      const ed = ensureEditor() || getEditorEl();
      if (ed) ed.value = field.value;
      parts.mirror.innerHTML = mirrorHtml(field.value);
      applyHighlights(field.value);
    });
    field.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        commitFx();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        cancelFx();
      }
    });
    field.addEventListener('keyup', () => applyHighlights(field.value));
    field.addEventListener('click', () => applyHighlights(field.value));
    field.addEventListener('scroll', () => { parts.mirror.scrollLeft = field.scrollLeft; });
    attachFormulaAutocomplete(field, {
      onInsert: (text) => {
        const ed = ensureEditor() || getEditorEl();
        if (ed) ed.value = text;
        parts.mirror.innerHTML = mirrorHtml(text);
        applyHighlights(text);
      },
    });
    if (!canEdit) { field.readOnly = true; }
    syncFx();
  }

  function persistMeta() {
    emit();
    if (ydoc) ydoc.transact(() => writeWorkbookToY(ydoc, currentJson()));
  }

  const maskProbe = (mask) => {
    try { return !!(window.jSuites && window.jSuites.mask.render(1234.5, { mask }, true)); } catch (_) { return true; }
  };
  function resolveMask(mask) {
    return isCurrencyFormat(mask) ? currencyMask(currencyOf(mask), undefined, maskProbe) : mask;
  }

  function applyFormats() {
    if (!inst.options.columns) inst.options.columns = [];
    const colFmt = {};
    for (const [name, mask] of Object.entries(formatStore)) {
      if (name === 'cols' && formatStore.cols) continue;
      const m = String(name).match(/^([A-Z]+)(\d+)$/i);
      if (!m) continue;
      let x = 0;
      for (const ch of m[1].toUpperCase()) x = x * 26 + (ch.charCodeAt(0) - 64);
      x -= 1;
      colFmt[x] = mask;
    }
    if (formatStore.cols) Object.assign(colFmt, formatStore.cols);
    for (const [x, mask] of Object.entries(colFmt)) {
      const i = Number(x);
      inst.options.columns[i] = Object.assign({}, inst.options.columns[i] || {}, { mask: resolveMask(mask) || undefined });
    }
    try { if (inst.updateTable) inst.updateTable(); } catch (_) {}
  }

  // jspreadsheet's setStyle(cell, key, value) ignores an empty value (it falls through to the
  // object form), so a border can never be cleared that way. Clearing uses the object form.
  function paintBorderSide(name, side, css) {
    const key = 'border-' + side;
    try {
      if (css) inst.setStyle(name, key, css, true);
      else inst.setStyle({ [name]: key + ':' }, null, null, true);
    } catch (_) {}
  }

  function applyWrapAndBorders() {
    for (const [name, on] of Object.entries(wrapStore)) {
      try { inst.setStyle(name, 'white-space', on ? 'pre-wrap' : 'nowrap'); } catch (_) {}
    }
    for (const [name, sides] of Object.entries(borderStore)) {
      for (const side of ['top', 'bottom', 'left', 'right']) {
        const spec = sides && sides[side];
        const css = spec && (spec.style || (spec.w ? `${spec.w}px solid ${spec.color || '#111827'}` : ''));
        paintBorderSide(name, side, css || '');
      }
    }
  }

  applyFormats();
  applyWrapAndBorders();

  function snapshotActiveSheet() {
    const data = inst.getData ? inst.getData() : [];
    const grid = capGrid(data);
    let styles = {};
    let merge = {};
    try { styles = (inst.getStyle && inst.getStyle()) || {}; } catch (_) {}
    try { merge = (inst.getMerge && inst.getMerge()) || inst.options.mergeCells || {}; } catch (_) { merge = inst.options.mergeCells || {}; }
    const formats = { ...formatStore };
    const wrapMap = { ...wrapStore };
    const borders = { ...borderStore };
    const out = {
      id: (book.sheets[book.active] && book.sheets[book.active].id) || newSheetId(),
      name: (book.sheets[book.active] && book.sheets[book.active].name) || 'Sheet1',
      rows: Math.max(MIN_ROWS, grid.length),
      cols: grid[0] ? grid[0].length : 0,
      data: grid,
      charts: (book.sheets[book.active] && book.sheets[book.active].charts) || [],
      shapes: (book.sheets[book.active] && book.sheets[book.active].shapes) || [],
    };
    if (styles && Object.keys(styles).length) out.styles = styles;
    if (merge && Object.keys(merge).length) out.merge = merge;
    if (formats && Object.keys(formats).length) out.formats = formats;
    if (wrapMap && Object.keys(wrapMap).length) out.wrap = wrapMap;
    if (borders && Object.keys(borders).length) out.borders = borders;
    const colWidths = snapshotColWidths();
    const rowHeights = snapshotRowHeights();
    if (colWidths && Object.keys(colWidths).length) out.colWidths = colWidths;
    if (rowHeights && Object.keys(rowHeights).length) out.rowHeights = rowHeights;
    return normalizeSheet(out, out.name);
  }

  function currentJson() {
    const cur = snapshotActiveSheet();
    const sheets = book.sheets.slice();
    const idx = Math.max(0, sheets.findIndex((s) => s.id === cur.id));
    if (idx >= 0) sheets[idx] = cur;
    else sheets.push(cur);
    book = packWorkbook(sheets, idx >= 0 ? idx : sheets.length - 1);
    return book;
  }

  function countValues(bookOrSheet) {
    let n = 0;
    const sheets = (bookOrSheet && bookOrSheet.sheets) || [bookOrSheet];
    for (const s of sheets) {
      for (const row of (s && s.data) || []) {
        for (const c of row || []) if (String(c == null ? '' : c).trim()) n += 1;
      }
    }
    return n;
  }

  function emit(opts) {
    const next = currentJson();
    const text = compactSheetText(toCsv(next.data));
    const raw = JSON.stringify(next);
    const words = countValues(next);
    const silent = boot || (opts && opts.silent);
    if (onUpdate) onUpdate({ html: '', text, json: raw, words, chars: text.length, dirty: !silent });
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
    if (ydoc) ydoc.transact(() => writeWorkbookToY(ydoc, currentJson()));
  }

  function applySheetToGrid(sheet, { keepSelection = true } = {}) {
    const sel = keepSelection ? inst.selectedCell : null;
    applying = true;
    try { inst.setData(sheet.data && sheet.data.length ? sheet.data : [['']]); } catch (_) {}
    inst.options.style = sheet.styles || {};
    inst.options.mergeCells = sheet.merge || {};
    Object.keys(formatStore).forEach((k) => { delete formatStore[k]; });
    Object.keys(wrapStore).forEach((k) => { delete wrapStore[k]; });
    Object.keys(borderStore).forEach((k) => { delete borderStore[k]; });
    Object.assign(formatStore, sheet.formats || {});
    Object.assign(wrapStore, sheet.wrap || {});
    Object.assign(borderStore, sheet.borders || {});
    applyFormats();
    applyWrapAndBorders();
    applySizes(sheet.colWidths, sheet.rowHeights);
    applying = false;
    if (sel) {
      try { inst.updateSelectionFromCoords(sel[0], sel[1], sel[2] != null ? sel[2] : sel[0], sel[3] != null ? sel[3] : sel[1]); } catch (_) {}
    }
    if (chartLayer) chartLayer.sync();
    if (shapeLayer) shapeLayer.sync();
    paintTabs();
  }

  function applyRemoteBook() {
    const next = readWorkbookFromY(ydoc);
    const activeId = book.sheets[book.active] && book.sheets[book.active].id;
    book = next;
    let idx = book.sheets.findIndex((s) => s.id === activeId);
    if (idx < 0) idx = book.active;
    book = packWorkbook(book.sheets, idx);
    applySheetToGrid(book.sheets[book.active], { keepSelection: true });
    emit({ silent: true });
  }

  if (ydoc) {
    const onY = (ev) => {
      if (ev.transaction && ev.transaction.local) return;
      applyRemoteBook();
    };
    ydoc.getMap('book').observe(onY);
    const watch = (id) => { try { ydoc.getMap('cells:' + id).observe(onY); } catch (_) {} };
    book.sheets.forEach((s) => watch(s.id));
    wrap._watchSheet = watch;
  }

  function destroy() {
    try { host.removeEventListener('mousedown', onPickDown, true); } catch (_) {}
    try { host.removeEventListener('mousemove', onPickMove, true); } catch (_) {}
    try { window.removeEventListener('mouseup', onPickUp, true); } catch (_) {}
    clearRefHighlights();
    document.querySelectorAll('.proj-size-pop, .proj-fx-ac, .proj-chart-settings, .proj-sheet-tab-menu').forEach((n) => n.remove());
    try { if (chartLayer) chartLayer.destroy(); } catch (_) {}
    try { if (shapeLayer) shapeLayer.destroy(); } catch (_) {}
    try { host.removeEventListener('keydown', onClearKey, true); } catch (_) {}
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
    persistY();
    return parsed;
  }

  function importWorkbook(raw) {
    book = asWorkbook(raw || {});
    applySheetToGrid(book.sheets[book.active] || book.sheets[0], { keepSelection: false });
    emit();
    persistY();
    return book;
  }

  function exportCsv() { return toCsv(currentJson().data); }

  try {
    inst.history = [];
    inst.historyIndex = -1;
  } catch (_) {}
  try {
    const headCol = host.querySelector('colgroup col');
    if (headCol) headCol.setAttribute('width', '40');
  } catch (_) {}
  if (onReady) onReady(inst);
  emit({ silent: true });
  boot = false;


  function colName(x, y) {
    const fn = (window.jexcel || window.jspreadsheet || {}).getColumnNameFromId;
    if (fn) return fn([x, y]);
    let n = Number(x), s = '';
    while (n >= 0) { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1; }
    return s + (Number(y) + 1);
  }

  function cellsFromRange(sel) {
    const cells = [];
    if (!sel || !sel.length) return cells;
    const x1 = Math.min(sel[0], sel[2] != null ? sel[2] : sel[0]);
    const x2 = Math.max(sel[0], sel[2] != null ? sel[2] : sel[0]);
    const y1 = Math.min(sel[1], sel[3] != null ? sel[3] : sel[1]);
    const y2 = Math.max(sel[1], sel[3] != null ? sel[3] : sel[1]);
    for (let y = y1; y <= y2; y++) {
      for (let x = x1; x <= x2; x++) {
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        cells.push({ x, y, name: colName(x, y), el: inst.records && inst.records[y] && inst.records[y][x] });
      }
    }
    return cells;
  }

  function selectedCells() {
    const cells = [];
    const highlighted = inst.getHighlighted ? inst.getHighlighted() : inst.highlighted;
    if (highlighted && highlighted.length) {
      for (const td of highlighted) {
        const x = Number(td.getAttribute && td.getAttribute('data-x'));
        const y = Number(td.getAttribute && td.getAttribute('data-y'));
        if (Number.isFinite(x) && Number.isFinite(y)) cells.push({ x, y, name: colName(x, y), el: td });
      }
      if (cells.length) return cells;
    }
    const sel = (inst.selectedCell && inst.selectedCell.length) ? inst.selectedCell : lastRange;
    return cellsFromRange(sel);
  }

  function applyStyle(props) {
    if (!canEdit) return;
    const cells = selectedCells();
    if (!cells.length) return;
    for (const c of cells) {
      for (const [k, v] of Object.entries(props)) {
        try { inst.setStyle(c.name, k, v); } catch (_) {}
      }
    }
    emit();
    if (ydoc) ydoc.transact(() => writeWorkbookToY(ydoc, currentJson()));
  }

  function toggleStyle(prop, onVal, offVal) {
    const cells = selectedCells();
    if (!cells.length) return;
    let cur = '';
    try { cur = inst.getStyle ? inst.getStyle(cells[0].name, prop) : ''; } catch (_) {}
    const on = String(cur || '').includes(onVal);
    applyStyle({ [prop]: on ? (offVal || '') : onVal });
  }

  function mergeSelected() {
    if (!canEdit) return;
    const cells = selectedCells();
    if (cells.length < 2) return;
    const xs = cells.map((c) => c.x), ys = cells.map((c) => c.y);
    const x0 = Math.min(...xs), y0 = Math.min(...ys);
    const colspan = Math.max(...xs) - x0 + 1;
    const rowspan = Math.max(...ys) - y0 + 1;
    const start = colName(x0, y0);
    try {
      if (inst.getMerge && inst.getMerge(start)) inst.removeMerge(start);
      else inst.setMerge(start, colspan, rowspan);
    } catch (_) {}
    emit();
    if (ydoc) ydoc.transact(() => writeWorkbookToY(ydoc, currentJson()));
  }

  function setNumberFormat(mask) {
    if (!canEdit) return;
    const cells = selectedCells();
    if (!cells.length) return;
    for (const c of cells) {
      if (mask) formatStore[c.name] = mask;
      else delete formatStore[c.name];
    }
    applyFormats();
    persistMeta();
  }

  function setCurrencyFormat(code) {
    return setNumberFormat(code ? toCurrencyFormat(code) : '');
  }

  function isWrapped(name) {
    if (name && wrapStore[name] != null) return !!wrapStore[name];
    if (!name) {
      const cells = selectedCells();
      if (!cells.length) return false;
      return cells.every((c) => isWrapped(c.name));
    }
    try {
      const st = inst.getStyle ? inst.getStyle(name, 'white-space') : '';
      return String(st || '').includes('pre-wrap');
    } catch (_) { return false; }
  }

  function setWrap(on) {
    if (!canEdit) return;
    const cells = selectedCells();
    if (!cells.length) return;
    const next = on == null ? !isWrapped(cells[0].name) : !!on;
    for (const c of cells) wrapStore[c.name] = next;
    applyStyle({ 'white-space': next ? 'pre-wrap' : 'nowrap' });
    persistMeta();
    return next;
  }

  function setBorders({ mode = 'all', color = '#111827', width = 'thin' } = {}) {
    if (!canEdit) return;
    const cells = selectedCells();
    if (!cells.length) return;
    const rows = (inst.options.data || []).length;
    const cols = rows ? inst.options.data[0].length : 0;
    const plan = planBorders({ mode, cells, color: color || '#111827', width, maxX: cols - 1, maxY: rows - 1 });
    const touched = applyPlan(borderStore, plan, (x, y) => colName(x, y));
    for (const name of touched) {
      const cur = borderStore[name] || {};
      for (const side of SIDES) {
        const css = cur[side] ? cur[side].style : '';
        // force=true: never let jspreadsheet's "same value toggles off" rule swallow an update
        paintBorderSide(name, side, css || '');
      }
    }
    persistMeta();
  }

  function setBorder(style) {
    const color = /#([0-9A-Fa-f]{3,8})/.exec(style || '')?.[0] || '#111827';
    const w = /(\d+(?:\.\d+)?)px/.exec(style || '');
    const width = w && Number(w[1]) >= 3 ? 'thick' : w && Number(w[1]) >= 2 ? 'medium' : 'thin';
    setBorders({ mode: 'all', color, width });
  }

  function sendStateless(payload) {
    if (provider && typeof provider.sendStateless === 'function') provider.sendStateless(payload);
  }

  function selectedRangeA1() {
    const cells = selectedCells();
    if (!cells.length) return 'A1';
    const xs = cells.map((c) => c.x), ys = cells.map((c) => c.y);
    return a1Name(Math.min(...xs), Math.min(...ys)) + ':' + a1Name(Math.max(...xs), Math.max(...ys));
  }

  function clearCells(mode = 'contents') {
    if (!canEdit) return;
    const cells = selectedCells();
    if (!cells.length) return;
    for (const c of cells) {
      if (mode === 'contents' || mode === 'all') {
        try { inst.setValueFromCoords ? inst.setValueFromCoords(c.x, c.y, '') : inst.setValue(c.name, ''); } catch (_) {}
      }
      if (mode === 'formats' || mode === 'all') {
        delete formatStore[c.name];
        delete wrapStore[c.name];
        delete borderStore[c.name];
        try { inst.setStyle(c.name, 'font-weight', ''); } catch (_) {}
        try { inst.setStyle(c.name, 'font-style', ''); } catch (_) {}
        try { inst.setStyle(c.name, 'text-decoration', ''); } catch (_) {}
        try { inst.setStyle(c.name, 'color', ''); } catch (_) {}
        try { inst.setStyle(c.name, 'background-color', ''); } catch (_) {}
        try { inst.setStyle(c.name, 'text-align', ''); } catch (_) {}
        try { inst.setStyle(c.name, 'white-space', ''); } catch (_) {}
        for (const side of ['top', 'bottom', 'left', 'right']) {
          try { inst.setStyle(c.name, 'border-' + side, ''); } catch (_) {}
        }
      }
    }
    if (mode !== 'contents') { applyFormats(); applyWrapAndBorders(); }
    emit();
    persistY();
  }

  function onClearKey(e) {
    if (!canEdit) return;
    if (e.key !== 'Delete' && e.key !== 'Backspace') return;
    if (inst.edition || fxBarFocused) return;
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || (e.target && e.target.isContentEditable)) return;
    e.preventDefault();
    clearCells('contents');
  }
  host.addEventListener('keydown', onClearKey, true);
  host.setAttribute('tabindex', '0');

  function paintTabs() {
    if (paintingTabs) return;
    paintingTabs = true;
    tabsEl.replaceChildren();
    book.sheets.forEach((s, i) => {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'proj-sheet-tab' + (i === book.active ? ' on' : '');
      tab.textContent = s.name;
      tab.dataset.id = s.id;
      tab.setAttribute('data-tip', s.name);
      tab.onclick = () => switchSheet(s.id);
      tab.oncontextmenu = (ev) => { ev.preventDefault(); openTabMenu(s, i, ev); };
      tabsEl.append(tab);
    });
    if (canEdit) {
      const add = document.createElement('button');
      add.type = 'button';
      add.className = 'icon-btn sm proj-sheet-add';
      add.setAttribute('data-tip', 'Add sheet');
      add.setAttribute('aria-label', 'Add sheet');
      add.textContent = '+';
      add.onclick = () => addSheet();
      tabsEl.append(add);
    }
    paintingTabs = false;
  }

  function openTabMenu(sheet, index, ev) {
    if (!canEdit) return;
    document.querySelectorAll('.proj-sheet-tab-menu').forEach((n) => n.remove());
    const pop = document.createElement('div');
    pop.className = 'proj-sheet-tab-menu';
    const item = (label, fn, disabled) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.disabled = !!disabled;
      b.onclick = () => { pop.remove(); fn(); };
      pop.append(b);
    };
    item('Rename', () => renameSheet(sheet.id));
    item('Duplicate', () => duplicateSheet(sheet.id));
    item('Delete', () => deleteSheet(sheet.id), book.sheets.length <= 1);
    item('Move left', () => moveSheet(sheet.id, -1), index === 0);
    item('Move right', () => moveSheet(sheet.id, 1), index === book.sheets.length - 1);
    overlayRoot().append(pop);
    const x = ev.clientX || 80, y = ev.clientY || 80;
    pop.style.left = x + 'px';
    pop.style.top = y + 'px';
    const off = (e) => { if (!pop.contains(e.target)) { pop.remove(); document.removeEventListener('pointerdown', off); } };
    setTimeout(() => document.addEventListener('pointerdown', off), 0);
  }

  function switchSheet(id) {
    currentJson();
    const idx = book.sheets.findIndex((s) => s.id === id);
    if (idx < 0 || idx === book.active) return;
    book = packWorkbook(book.sheets, idx);
    applySheetToGrid(book.sheets[idx], { keepSelection: false });
    emit();
    persistY();
    syncFx();
  }

  function addSheet(partial) {
    if (!canEdit) return;
    currentJson();
    const name = uniqueSheetName(book.sheets, (partial && partial.name) || 'Sheet');
    const sheet = normalizeSheet({ id: newSheetId(), name, rows: MIN_ROWS, cols: book.sheets[book.active].cols || 8, data: [], ...(partial || {}) }, name);
    const sheets = book.sheets.concat([sheet]);
    book = packWorkbook(sheets, sheets.length - 1);
    if (ydoc && wrap._watchSheet) wrap._watchSheet(sheet.id);
    applySheetToGrid(sheet, { keepSelection: false });
    emit();
    persistY();
    return sheet;
  }

  function duplicateSheet(id) {
    if (!canEdit) return;
    currentJson();
    const src = book.sheets.find((s) => s.id === id);
    if (!src) return;
    return addSheet({ ...JSON.parse(JSON.stringify(src)), id: newSheetId(), name: uniqueSheetName(book.sheets, src.name) });
  }

  function deleteSheet(id) {
    if (!canEdit || book.sheets.length <= 1) return;
    currentJson();
    const sheets = book.sheets.filter((s) => s.id !== id);
    const idx = Math.min(book.active, sheets.length - 1);
    book = packWorkbook(sheets, idx);
    applySheetToGrid(book.sheets[idx], { keepSelection: false });
    emit();
    persistY();
  }

  function moveSheet(id, dir) {
    if (!canEdit) return;
    currentJson();
    const i = book.sheets.findIndex((s) => s.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= book.sheets.length) return;
    const sheets = book.sheets.slice();
    const [s] = sheets.splice(i, 1);
    sheets.splice(j, 0, s);
    book = packWorkbook(sheets, j);
    paintTabs();
    emit();
    persistY();
  }

  function renameSheet(id) {
    if (!canEdit) return;
    currentJson();
    const sheet = book.sheets.find((s) => s.id === id);
    if (!sheet) return;
    const next = prompt('Sheet name', sheet.name);
    if (next == null) return;
    const name = uniqueSheetName(book.sheets.filter((s) => s.id !== id), String(next).trim().slice(0, 31) || sheet.name);
    sheet.name = name;
    book = packWorkbook(book.sheets, book.active);
    paintTabs();
    emit();
    persistY();
  }

  function insertChart(partial) {
    if (!canEdit || !chartLayer) return null;
    const range = (partial && partial.range) || selectedRangeA1();
    return chartLayer.add({ type: (partial && partial.type) || 'column', range, title: (partial && partial.title) || '' });
  }

  chartLayer = mountChartLayer(host, {
    getSheet: () => book.sheets[book.active],
    canEdit,
    overlayHost: overlayRoot,
    onChange: (list) => {
      if (!book.sheets[book.active]) return;
      book.sheets[book.active].charts = list;
      book = packWorkbook(book.sheets, book.active);
      emit();
      persistY();
    },
  });
  shapeLayer = mountShapeLayer(host, {
    getSheet: () => book.sheets[book.active],
    canEdit,
    onChange: (list) => {
      if (!book.sheets[book.active]) return;
      book.sheets[book.active].shapes = list;
      book = packWorkbook(book.sheets, book.active);
      emit();
      persistY();
    },
  });
  function insertShape(kind) { return shapeLayer && canEdit ? shapeLayer.add(kind) : null; }
  paintTabs();

  return {
    kind: 'sheet',
    insertShape,
    editor: null,
    sheet: inst,
    provider,
    sendStateless,
    destroy,
    setEditable,
    setContent,
    focus: () => { try { inst.updateSelectionFromCoords(0, 0, 0, 0); } catch (_) {} },
    insertImage() {},
    insertComment() {},
    counts: () => ({ words: 0, chars: 0 }),
    importCsv,
    importWorkbook,
    exportCsv,
    getJson: currentJson,
    undo: () => { try { inst.undo(); } catch (_) {} },
    redo: () => { try { inst.redo(); } catch (_) {} },
    applyStyle,
    toggleStyle,
    mergeSelected,
    setBorder,
    setCurrencyFormat,
    currencyOptions: (defaultCode) => currencyOptions(undefined, defaultCode),
    setBorders,
    setWrap,
    isWrapped,
    setNumberFormat,
    selectedCells,
    selectedRangeA1,
    attachFormulaBar,
    commitFx,
    cancelFx,
    setRowHeights,
    setColWidths,
    clearCells,
    insertChart,
    addSheet,
    switchSheet,
    listSheets: () => book.sheets.map((s) => ({ id: s.id, name: s.name })),
    getWorkbook: () => currentJson(),
  };
}

export { parseCsv, toCsv, sheetToJson, sheetToText, compactSheetText, MAX_ROWS, MAX_COLS };
