// ==UserScript==
// @name         Google Keep list → receipt printer (Epson TM-T88VI)
// @namespace    https://example.invalid/keepprint
// @version      2.0.0
// @description  Adds a button to Google Keep that prints the unchecked items of the open list on a network-connected Epson TM-T88VI via ePOS-Print.
// @match        https://keep.google.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM.xmlHttpRequest
// @grant        GM.getValue
// @grant        GM.setValue
// @connect      *
// @run-at       document-idle
// @noframes
// ==/UserScript==

// Replacing "@connect *" with the printer's IP (for example "@connect 192.168.1.50")
// restricts the script to that single host.
//
// The button prints. Shift+click (or the Tampermonkey menu entry) shows a text
// preview without printing.

(function () {
  'use strict';

  // ------------------------------------------------------------------ settings
  const COLS = 42;                       // 80 mm paper, Font A. Use 32 for 58 mm.
  const CODEPAGE = 19;                   // ESC t 19 = PC858: å ä ö é ½ ° € etc.
  const ESC = 0x1b, GS = 0x1d, LF = 0x0a;

  // Bytes 0x80..0xFF in PC858
  const CP858_HIGH = '\u00c7\u00fc\u00e9\u00e2\u00e4\u00e0\u00e5\u00e7\u00ea\u00eb\u00e8\u00ef\u00ee\u00ec\u00c4\u00c5\u00c9\u00e6\u00c6\u00f4\u00f6\u00f2\u00fb\u00f9\u00ff\u00d6\u00dc\u00f8\u00a3\u00d8\u00d7\u0192\u00e1\u00ed\u00f3\u00fa\u00f1\u00d1\u00aa\u00ba\u00bf\u00ae\u00ac\u00bd\u00bc\u00a1\u00ab\u00bb\u2591\u2592\u2593\u2502\u2524\u00c1\u00c2\u00c0\u00a9\u2563\u2551\u2557\u255d\u00a2\u00a5\u2510\u2514\u2534\u252c\u251c\u2500\u253c\u00e3\u00c3\u255a\u2554\u2569\u2566\u2560\u2550\u256c\u00a4\u00f0\u00d0\u00ca\u00cb\u00c8\u20ac\u00cd\u00ce\u00cf\u2518\u250c\u2588\u2584\u00a6\u00cc\u2580\u00d3\u00df\u00d4\u00d2\u00f5\u00d5\u00b5\u00fe\u00de\u00da\u00db\u00d9\u00fd\u00dd\u00af\u00b4\u00ad\u00b1\u2017\u00be\u00b6\u00a7\u00f7\u00b8\u00b0\u00a8\u00b7\u00b9\u00b3\u00b2\u25a0\u00a0';
  const CP858 = new Map(Array.from(CP858_HIGH, (c, i) => [c, 0x80 + i]));

  // ------------------------------------------------------------------ text
  const PUNCT = {
    '\u2013': '-', '\u2014': '-', '\u2018': "'", '\u2019': "'", '\u201c': '"', '\u201d': '"',
    '\u2026': '...', '\u00a0': ' ', '\u2022': '*',
    '\u2153': '1/3', '\u2154': '2/3', '\u215b': '1/8', '\u215c': '3/8', '\u215d': '5/8', '\u215e': '7/8',
  };
  const clean = s => s.replace(/\s+/g, ' ').trim().replace(/\s+([.,;:!?)])/g, '$1');
  const norm = s => s
    .replace(/[\u2013\u2014\u2018\u2019\u201c\u201d\u2026\u00a0\u2022\u2153\u2154\u215b-\u215e]/g, c => PUNCT[c])
    .replace(/[\u{10000}-\u{10FFFF}]/gu, '?');       // Emoji and other astral code points become '?' (counted as 1 character)
  const encode = s => Array.from(s, ch => { const c = ch.codePointAt(0); return c < 0x80 ? c : (CP858.get(ch) ?? 0x3f); });

  // Wraps with a hanging indent. Same algorithm as the Python tool.
  function wrap(s, width, indent = '', hang = '') {
    const lines = []; let line = indent, empty = true;
    for (let word of s.split(/\s+/).filter(Boolean)) {
      for (;;) {
        const room = width - line.length - (empty ? 0 : 1);
        if (word.length <= room) { line += (empty ? '' : ' ') + word; empty = false; break; }
        if (!empty) { lines.push(line); line = hang; empty = true; continue; }
        const cut = Math.max(room, 1);                       // Word longer than a full line
        lines.push(line + word.slice(0, cut));
        word = word.slice(cut); line = hang; empty = true;
        if (!word) break;
      }
    }
    if (!empty) lines.push(line);
    return lines.length ? lines : [indent.replace(/\s+$/, '')];
  }

  // ------------------------------------------------------------------ ESC/POS
  class Receipt {
    constructor(cols = COLS) {
      this.cols = cols; this.colsB = Math.floor(cols * 4 / 3);
      this.bytes = [ESC, 0x40, ESC, 0x74, CODEPAGE];       // init + code page
      this.view = [];                                       // text preview
    }
    raw(...b) { for (const x of b) this.bytes.push(x); }

    text(s, o = {}) {
      const { align = 0, bold = false, big = false, reverse = false, fontB = false, indent = '', hang = '' } = o;
      const cols = fontB ? this.colsB : this.cols;
      const width = Math.floor(cols / (big ? 2 : 1));
      const lines = wrap(norm(s), width, indent, hang);
      this.raw(ESC, 0x61, align, ESC, 0x4d, +fontB, ESC, 0x45, +bold, GS, 0x21, big ? 0x11 : 0, GS, 0x42, +reverse);
      for (let ln of lines) {
        if (reverse) ln = ln.padEnd(width);
        this.raw(...encode(ln), LF);
        const pad = Math.max(0, cols - ln.length);
        this.view.push(align === 1 ? ' '.repeat(pad >> 1) + ln : align === 2 ? ' '.repeat(pad) + ln : ln);
      }
      this.raw(ESC, 0x61, 0, ESC, 0x4d, 0, ESC, 0x45, 0, GS, 0x21, 0, GS, 0x42, 0);
    }
    blank() { this.raw(LF); this.view.push(''); }
    rule() { this.text('-'.repeat(this.cols)); }
    header(s) { this.text(s, { bold: true, reverse: true, indent: ' ' }); }

    cut() { this.raw(LF, LF, GS, 0x56, 0x42, 0); }
  }
  // ------------------------------------------------------------------ printer (ePOS-Print over HTTP)
  const GMx = {
    xhr: o => (typeof GM_xmlhttpRequest === 'function' ? GM_xmlhttpRequest : GM.xmlHttpRequest)(o),
    get: async (k, d) => (typeof GM_getValue === 'function' ? GM_getValue(k, d) : GM.getValue(k, d)),
    set: async (k, v) => (typeof GM_setValue === 'function' ? GM_setValue(k, v) : GM.setValue(k, v)),
  };

  async function getPrinter(forcePrompt) {
    let p = forcePrompt ? '' : await GMx.get('printer', '');
    if (!p) {
      p = (prompt('Printer address (IP, host name, or full URL such as https://192.168.1.50):',
        (await GMx.get('printer', '')) || '192.168.1.50') || '').trim();
      if (!p) throw new Error('[config error]: Missing printer address');
      await GMx.set('printer', p);
    }
    return p;
  }

  const eposUrl = printer => (/^https?:\/\//i.test(printer) ? printer : 'http://' + printer).replace(/\/+$/, '')
    + '/cgi-bin/epos/service.cgi?devid=local_printer&timeout=10000';

  function buildSoap(bytes) {
    const hex = bytes.map(b => b.toString(16).padStart(2, '0')).join('');
    return '<?xml version="1.0" encoding="utf-8"?>'
      + '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>'
      + '<epos-print xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print">'
      + `<command>${hex}</command></epos-print></s:Body></s:Envelope>`;
  }

  function sendEpos(printer, bytes) {
    const base = eposUrl(printer).replace(/\/cgi-bin\/.*$/, '');
    return new Promise((resolve, reject) => {
      GMx.xhr({
        method: 'POST', url: eposUrl(printer), data: buildSoap(bytes), timeout: 20000,
        headers: {
          'Content-Type': 'text/xml; charset=utf-8',
          'SOAPAction': '""',
          'If-Modified-Since': 'Thu, 01 Jan 1970 00:00:00 GMT',
        },
        onload: res => {
          if (res.status !== 200) {
            return reject(new Error(`[printer error]: HTTP ${res.status}, ePOS-Print possibly disabled in printer settings`));
          }
          if (/success="(true|1)"/.test(res.responseText)) return resolve();
          const code = (/code="([^"]*)"/.exec(res.responseText) || [])[1];
          reject(new Error('[printer error]: Print rejected' + (code ? `: ${code}` : '')));
        },
        onerror: () => reject(new Error(`[network error]: Cannot reach printer at ${base}`)),
        ontimeout: () => reject(new Error(`[network error]: Timeout, printer at ${base}`)),
      });
    });
  }
  // ------------------------------------------------------------------ Keep: detection
  // Keep's class names are obfuscated and change between versions. Detection uses
  // only ARIA roles, contenteditable, computed style, and geometry.
  const CHECKBOX = '[role="checkbox"]';
  // Keep sets contenteditable="true" only on the focused item; other items in the
  // open note have "false". Previews in the grid lack the attribute.
  const EDITABLE = '[contenteditable]';
  const OWN = '[data-keepprint]';
  const ROW_MAX_DEPTH = 8;
  const TITLE_MAX_WIDEN = 6;
  const LEVEL_GAP_PX = 8;

  // The script's own elements (button, preview) must not affect detection.
  const isOwn = n => { const e = n && (n.nodeType === 1 ? n : n.parentElement); return !!(e && e.closest(OWN)); };

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    if (typeof el.checkVisibility === 'function') {
      if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, opacityProperty: true, visibilityProperty: true })) return false;
    } else {
      if (getComputedStyle(el).visibility !== 'visible') return false;
      for (let a = el; a && a.nodeType === 1; a = a.parentElement) {
        const cs = getComputedStyle(a);
        if (cs.display === 'none' || parseFloat(cs.opacity) === 0) return false;
      }
    }
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function overlapsVertically(a, b) {
    const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
    return ra.top < rb.bottom && rb.top < ra.bottom;
  }

  // Row = nearest ancestor of the checkbox that holds exactly one checkbox and a visible
  // editable field at the same height. Grid previews lack an editable field; the height
  // requirement prevents a lone checkbox from pairing with, for example, "Take a note".
  function findRow(cb) {
    let el = cb.parentElement;
    for (let depth = 0; el && el !== document.body && depth < ROW_MAX_DEPTH; depth++, el = el.parentElement) {
      if (el.querySelectorAll(CHECKBOX).length > 1) return null;
      for (const ed of el.querySelectorAll(EDITABLE)) {
        if (isVisible(ed) && overlapsVertically(cb, ed)) return { row: el, checkbox: cb, editable: ed };
      }
    }
    return null;
  }

  function findEditorRows() {
    const rows = [];
    for (const cb of document.querySelectorAll(CHECKBOX)) {
      if (isOwn(cb) || !isVisible(cb)) continue;
      const row = findRow(cb);
      if (row) rows.push(row);
    }
    // The open note overlays the home page, where an expanded "Take a note" list can
    // also have rows. Rows in the dialog take precedence.
    const inDialog = rows.filter(r => r.row.closest('[role="dialog"]'));
    return inDialog.length ? inDialog : rows;
  }

  function commonAncestor(nodes) {
    let a = nodes[0];
    while (a && !nodes.every(n => a.contains(n))) a = a.parentElement;
    return a || document.body;
  }

  // Title = first visible editable field outside the rows that precedes the first row.
  // "+ List item" sits between the rows, so the container widens until it reaches a field before the list.
  function findTitle(rows) {
    const first = rows[0].row;
    let el = commonAncestor(rows.map(r => r.row));
    for (let i = 0; el && i <= TITLE_MAX_WIDEN; i++, el = el.parentElement) {
      for (const ed of el.querySelectorAll(EDITABLE)) {
        if (rows.some(r => r.row.contains(ed))) continue;
        if (!(ed.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
        if (isVisible(ed)) return cleanText(ed.innerText);
      }
      if (el === document.body) break;
    }
    return '';
  }

  // Level = rank of the checkbox's left-edge cluster; edges closer than `gap` px share a level.
  function clusterLevels(edges, gap = LEVEL_GAP_PX) {
    const sorted = [...new Set(edges)].sort((a, b) => a - b);
    const starts = []; let prev = null;
    for (const e of sorted) { if (prev === null || e - prev >= gap) starts.push(e); prev = e; }
    return edges.map(e => { let level = 0; for (let i = 0; i < starts.length; i++) if (e >= starts[i]) level = i; return level; });
  }

  // Keeps line breaks (each line becomes its own receipt line) and drops empty lines.
  const cleanText = s => String(s || '').replace(/[\u200b\ufeff]/g, '').split(/\r?\n/).map(clean).filter(Boolean).join('\n');

  function readNote() {
    const rows = findEditorRows();
    if (!rows.length) return null;
    const levels = clusterLevels(rows.map(r => r.checkbox.getBoundingClientRect().left));
    // Checked items follow an expand button ([aria-expanded], "N Completed items").
    // There, unchecked parents repeat as headings above checked sub-items.
    const toggle = commonAncestor(rows.map(r => r.row)).querySelector('[aria-expanded]');
    const completed = r => !!toggle && !!(toggle.compareDocumentPosition(r.row) & Node.DOCUMENT_POSITION_FOLLOWING);
    const items = rows
      .map((r, i) => ({ text: cleanText(r.editable.innerText), level: levels[i], checked: completed(r) || r.checkbox.getAttribute('aria-checked') === 'true' }))
      .filter(it => !it.checked && it.text)
      .map(({ text, level }) => ({ text, level }));
    return { title: findTitle(rows), items };
  }

  // ------------------------------------------------------------------ receipt layout
  function layout(note) {
    if (!note) throw new Error('[keep error]: Missing open list');
    if (!note.items.length) throw new Error('[keep error]: Missing unchecked items');
    const r = new Receipt();
    if (note.title) { r.text(note.title, { align: 1, bold: true, big: true }); r.rule(); }
    for (const { text, level } of note.items) {
      const indent = '  '.repeat(level) + '[ ] ', hang = ' '.repeat(indent.length);
      text.split('\n').forEach((line, i) => r.text(line, { indent: i ? hang : indent, hang }));
    }
    r.cut();
    return r;
  }

  // ------------------------------------------------------------------ page
  const buildReceipt = () => layout(readNote());

  function showPreview(text) {
    const ov = document.createElement('div');
    ov.setAttribute('data-keepprint', '');
    Object.assign(ov.style, { position: 'fixed', inset: '0', zIndex: 2147483647, background: 'rgba(0,0,0,.6)', overflow: 'auto', padding: '24px' });
    const pre = document.createElement('pre');
    pre.textContent = text;
    Object.assign(pre.style, { margin: '0 auto', width: 'fit-content', maxWidth: '100%', background: '#fff', color: '#000', padding: '16px', font: '14px/1.25 ui-monospace, Menlo, Consolas, monospace', boxShadow: '0 4px 24px rgba(0,0,0,.5)' });
    ov.appendChild(pre);
    isolate(ov);
    ov.addEventListener('click', () => ov.remove());
    document.body.appendChild(ov);
  }

  async function action(preview, btn) {
    const label = btn && btn.textContent;
    if (btn) { btn.disabled = true; btn.textContent = preview ? 'Building…' : 'Printing…'; }
    try {
      const rec = buildReceipt();
      if (preview) showPreview(rec.view.join('\n'));
      else {
        await sendEpos(await getPrinter(false), rec.bytes);
        if (btn) { btn.textContent = '✔ Printed'; await new Promise(r => setTimeout(r, 2500)); }
      }
    } catch (err) {
      alert(err.message);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = label; }
    }
  }

  // Keep has single-key shortcuts and closes the open note on outside clicks;
  // events from the script's own elements must not reach Keep's listeners.
  const EVENTS = ['keydown', 'keyup', 'keypress', 'mousedown', 'mouseup', 'click', 'pointerdown', 'pointerup', 'touchstart', 'touchend'];
  const isolate = el => { for (const t of EVENTS) el.addEventListener(t, e => e.stopPropagation()); };

  function init() {
    const btn = document.createElement('button');
    btn.setAttribute('data-keepprint', '');
    btn.type = 'button';
    btn.textContent = '\u{1F5A8} Receipt';
    btn.title = 'Print the unchecked items of the open list on the receipt printer (Shift+click = preview)';
    Object.assign(btn.style, {
      position: 'fixed', right: '20px', bottom: '20px', zIndex: 2147483646, padding: '10px 18px',
      border: '0', borderRadius: '24px', background: '#1a73e8', color: '#fff', cursor: 'pointer',
      font: '600 14px system-ui, sans-serif', boxShadow: '0 2px 8px rgba(0,0,0,.35)', display: 'none',
    });
    isolate(btn);
    btn.addEventListener('click', e => action(e.shiftKey, btn));
    document.body.appendChild(btn);
    if (typeof GM_registerMenuCommand === 'function') {
      GM_registerMenuCommand('Preview receipt', () => action(true, null));
      GM_registerMenuCommand('Set printer address…', () => getPrinter(true).catch(e => alert(e.message)));
    }

    // The button shows only while a list is open.
    const update = () => { btn.style.display = findEditorRows().length ? 'block' : 'none'; };
    let pending = null;
    const schedule = () => { if (pending === null) pending = setTimeout(() => { pending = null; update(); }, 250); };
    new MutationObserver(ms => { if (ms.some(m => !isOwn(m.target))) schedule(); })
      .observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-checked', 'aria-hidden', 'style', 'class', 'contenteditable'] });
    window.addEventListener('hashchange', schedule);
    update();
  }

  if (typeof document === 'undefined' && typeof module !== 'undefined' && module.exports) {
    module.exports = { Receipt, layout, encode, wrap, norm, clean, clusterLevels, cleanText, buildSoap, eposUrl };   // for testing in Node
  } else {
    init();
  }
})();
