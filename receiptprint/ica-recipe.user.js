// ==UserScript==
// @name         ICA recipe → receipt printer (Epson TM-T88VI)
// @namespace    https://example.invalid/ica-kvitto
// @version      1.1.0
// @description  Adds a button to ICA recipe pages that prints the recipe on a network-connected Epson TM-T88VI via ePOS-Print.
// @match        https://www.ica.se/recept/*
// @match        https://ica.se/recept/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM.xmlHttpRequest
// @grant        GM.getValue
// @grant        GM.setValue
// @connect      *
// @run-at       document-idle
// ==/UserScript==

// Replacing "@connect *" with the printer's IP (for example "@connect 192.168.1.50")
// restricts the script to that host.
//
// The button prints. Shift+click (or the Tampermonkey menu entry) shows a text
// preview without printing.

(function () {
  'use strict';

  // ------------------------------------------------------------------ settings
  const COLS = 42;                       // 80 mm paper, Font A. Use 32 for 58 mm.
  const CODEPAGE = 19;                   // ESC t 19 = PC858: å ä ö é ½ ° € and others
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
    .replace(/[\u{10000}-\u{10FFFF}]/gu, '?');       // emoji and other astral characters become '?' (counted as 1 character)
  const encode = s => Array.from(s, ch => { const c = ch.codePointAt(0); return c < 0x80 ? c : (CP858.get(ch) ?? 0x3f); });
  const compact = s => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

  function unescapeHtml(s) {
    return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (m, e) => {
      e = e.toLowerCase();
      if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1));
      return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }[e];
    });
  }
  const ldText = v => clean(unescapeHtml(String(v == null ? '' : v).replace(/<[^>]+>/g, ' ')));

  // Wraps with a hanging indent. Same algorithm as the Python tool.
  function wrap(s, width, indent = '', hang = '') {
    const lines = []; let line = indent, empty = true;
    for (let word of s.split(/\s+/).filter(Boolean)) {
      for (;;) {
        const room = width - line.length - (empty ? 0 : 1);
        if (word.length <= room) { line += (empty ? '' : ' ') + word; empty = false; break; }
        if (!empty) { lines.push(line); line = hang; empty = true; continue; }
        const cut = Math.max(room, 1);                       // word longer than a full line
        lines.push(line + word.slice(0, cut));
        word = word.slice(cut); line = hang; empty = true;
        if (!word) break;
      }
    }
    if (!empty) lines.push(line);
    return lines.length ? lines : [indent.replace(/\s+$/, '')];
  }

  // ------------------------------------------------------------------ DOM -> token stream [[kind, text]]
  // kind = 't' (text) or 'h1'..'h6'. Block elements break the line, inline elements do not.
  const BLOCK = new Set('address article aside blockquote br dd details div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr li main nav ol p section summary table tbody td th thead tr ul'.split(' '));
  const SKIP = new Set(['script', 'style', 'noscript', 'template', 'svg', 'button', 'select']);

  function tokenize(root) {
    const tokens = []; let buf = '', heading = null;
    const flush = () => { const t = clean(buf); buf = ''; if (t) tokens.push([heading || 't', t]); };
    (function walk(node) {
      if (node.nodeType === 3) { buf += node.nodeValue; return; }
      if (node.nodeType !== 1) return;
      const tag = node.nodeName.toLowerCase();
      if (SKIP.has(tag)) return;
      const block = BLOCK.has(tag), isH = /^h[1-6]$/.test(tag);
      if (block) flush();
      if (isH) heading = tag;
      for (const c of node.childNodes) walk(c);
      if (block) flush();
      if (isH) heading = null;
    })(root);
    flush();
    return tokens;
  }

  // ------------------------------------------------------------------ schema.org/Recipe
  function collect(node, out) {
    if (Array.isArray(node)) node.forEach(n => collect(n, out));
    else if (node && typeof node === 'object') {
      const t = node['@type'];
      if (t === 'Recipe' || (Array.isArray(t) && t.includes('Recipe'))) out.push(node);
      collect(node['@graph'], out);
    }
  }
  const asList = v => (Array.isArray(v) ? v : v == null ? [] : [v]);

  function stepsOf(ins) {
    const out = [];
    if (typeof ins === 'string') {
      for (const part of ins.split(/\n+|<br\s*\/?>|<\/p>|<\/li>/i)) if (ldText(part)) out.push(ldText(part));
    } else if (Array.isArray(ins)) {
      for (const it of ins) out.push(...stepsOf(it));
    } else if (ins && typeof ins === 'object') {
      if ('itemListElement' in ins) out.push(...stepsOf(ins.itemListElement));
      else { const t = ldText(ins.text || ins.name); if (t) out.push(t); }
    }
    return out;
  }

  function yieldOf(v) {
    const s = ldText(asList(v)[0]);
    return /^\d+$/.test(s) ? `${s} servings` : s;
  }

  function duration(v) {
    const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/i.exec(String(v || ''));
    if (!m) return '';
    const total = (+m[1] || 0) * 1440 + (+m[2] || 0) * 60 + (+m[3] || 0);
    if (total <= 0) return '';
    if (total < 60) return `${total} min`;
    return `${Math.floor(total / 60)} h` + (total % 60 ? ` ${total % 60} min` : '');
  }

  // Assigns ingredients to the sub-headings (for example "Marinad") on the page.
  // 'ingredienser' matches the Swedish heading text on ica.se.
  function groupIngredients(tokens, ings) {
    const start = tokens.findIndex(([k, t]) => k !== 't' && t.toLowerCase() === 'ingredienser');
    if (start < 0) return ings.map(text => ({ group: null, text }));
    const level = +tokens[start][0][1];
    let flat = ''; const marks = [];
    for (const [k, t] of tokens.slice(start + 1)) {
      if (k !== 't') { if (+k[1] <= level) break; marks.push([flat.length, t]); }
      else flat += compact(t);
    }
    let cursor = 0, group = null;
    return ings.map(text => {
      const key = compact(text);
      let end = -1;
      if (key) {
        const pos = flat.indexOf(key, cursor);
        if (pos >= 0) end = pos + key.length;
        else if (key.length > 8) {                          // page text can differ at the start ("ev ...")
          const suf = key.slice(-20), j = flat.indexOf(suf, cursor);
          end = j >= 0 ? j + suf.length : -1;
        }
      }
      if (end >= 0) {
        cursor = end; group = null;
        for (const [p, name] of marks) if (p < end) group = name;
      }
      return { group, text };
    });
  }

  // STOP, TIMER and the heading regex in findTips match Swedish text on ica.se pages.
  const STOP = /^(har du lagat|markera som|tillagat|vad tyckte|kommentarer|näringsvärde|spara|lägg i inköpslista)/i;
  const TIMER = /^\d{1,2}:\d{2}(:\d{2})?$/;
  // Tips are plain text lines directly after the last step. The "Tips" heading sits in an
  // accordion button, which tokenize skips, so it is absent from the token stream.
  function findTips(tokens, steps) {
    const frm = tokens.findIndex(([k, t]) => k !== 't' && /^gör så här$/i.test(t));
    if (frm < 0) return [];
    const level = +tokens[frm][0][1];
    let to = tokens.findIndex(([k], i) => i > frm && k !== 't' && +k[1] <= level);
    if (to < 0) to = tokens.length;
    const key = compact(steps[steps.length - 1]);
    let last = -1;
    for (let i = frm + 1; i < to; i++) {
      const c = compact(tokens[i][1]);
      if (tokens[i][0] === 't' && c && (c === key || (Math.min(c.length, key.length) >= 12 && (key.includes(c) || c.includes(key))))) last = i;
    }
    if (last < 0) return [];
    const out = [];
    for (const [k, t] of tokens.slice(last + 1, to)) {
      if (k !== 't' || STOP.test(t) || out.length >= 12) break;
      if (!TIMER.test(t)) out.push(t);
    }
    return out;
  }

  function parseRecipe(tokens, lds) {
    if (!lds.length) throw new Error('[recipe error]: Missing schema.org Recipe block (application/ld+json)');
    const h1 = (tokens.find(t => t[0] === 'h1') || ['', ''])[1];
    const ld = lds.find(r => ldText(r.name) === h1) || lds[0];
    const ings = asList(ld.recipeIngredient).map(ldText).filter(Boolean);
    const steps = stepsOf(ld.recipeInstructions);
    if (!ings.length || !steps.length) {
      throw new Error('[recipe error]: Missing ' + (!ings.length ? 'ingredients' : 'instructions') + ' in Recipe data');
    }
    return {
      title: ldText(ld.name) || h1 || 'Recipe',
      yieldText: yieldOf(ld.recipeYield),
      time: duration(ld.totalTime),
      ingredients: groupIngredients(tokens, ings),
      steps,
      tips: findTips(tokens, steps),
    };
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

    qr(data, size = 6) {
      const d = Array.from(new TextEncoder().encode(data));
      const k = p => [GS, 0x28, 0x6b, p.length & 255, p.length >> 8, ...p];
      this.raw(ESC, 0x61, 1,
        ...k([0x31, 0x41, 0x32, 0x00]),                     // model 2
        ...k([0x31, 0x43, size]),                           // module size
        ...k([0x31, 0x45, 0x31]),                           // error correction level M
        ...k([0x31, 0x50, 0x30, ...d]),                     // store data
        ...k([0x31, 0x51, 0x30]),                           // print
        ESC, 0x61, 0);
      this.view.push(`[QR code: ${data}]`);
    }
    cut() { this.raw(LF, LF, GS, 0x56, 0x42, 0); }
  }

  function layout(recipe, url, qr = true) {
    const r = new Receipt();
    r.text(recipe.title, { align: 1, bold: true, big: true });
    const meta = [recipe.yieldText, recipe.time].filter(Boolean).join(' | ');
    if (meta) r.text(meta, { align: 1 });
    r.rule();
    r.header('INGREDIENTS');
    let prev = null;
    for (const { group, text } of recipe.ingredients) {
      if (group && group !== prev) { r.text(group, { bold: true }); prev = group; }
      r.text(text, { indent: '[ ] ', hang: '    ' });
    }
    r.rule();
    r.header('METHOD');
    recipe.steps.forEach((step, i) => {
      if (i) r.blank();
      const prefix = `${i + 1}. `;
      r.text(step, { indent: prefix, hang: ' '.repeat(prefix.length) });
    });
    if (recipe.tips.length) {
      r.rule();
      r.header('TIPS');
      recipe.tips.forEach(t => r.text(t));
    }
    r.rule();
    if (qr) { r.qr(url); r.blank(); }
    r.text(url.replace(/^https?:\/\/(www\.)?/, ''), { align: 1, fontB: true });
    r.cut();
    return r;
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

  function sendEpos(printer, bytes) {
    const base = (/^https?:\/\//i.test(printer) ? printer : 'http://' + printer).replace(/\/+$/, '');
    const url = base + '/cgi-bin/epos/service.cgi?devid=local_printer&timeout=10000';
    const hex = bytes.map(b => b.toString(16).padStart(2, '0')).join('');
    const soap = '<?xml version="1.0" encoding="utf-8"?>'
      + '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>'
      + '<epos-print xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print">'
      + `<command>${hex}</command></epos-print></s:Body></s:Envelope>`;
    return new Promise((resolve, reject) => {
      GMx.xhr({
        method: 'POST', url, data: soap, timeout: 20000,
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

  // ------------------------------------------------------------------ page
  function buildReceipt() {
    const lds = [];
    for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
      try { collect(JSON.parse(s.textContent), lds); } catch (_) { /* skip malformed JSON-LD */ }
    }
    const recipe = parseRecipe(tokenize(document.body), lds);
    return layout(recipe, location.origin + location.pathname);
  }

  function showPreview(text) {
    const ov = document.createElement('div');
    Object.assign(ov.style, { position: 'fixed', inset: '0', zIndex: 2147483647, background: 'rgba(0,0,0,.6)', overflow: 'auto', padding: '24px' });
    const pre = document.createElement('pre');
    pre.textContent = text;
    Object.assign(pre.style, { margin: '0 auto', width: 'fit-content', maxWidth: '100%', background: '#fff', color: '#000', padding: '16px', font: '14px/1.25 ui-monospace, Menlo, Consolas, monospace', boxShadow: '0 4px 24px rgba(0,0,0,.5)' });
    ov.appendChild(pre);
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

  function init() {
    // Recipe pages only (…/recept/<name>-<id>/), not list pages.
    if (!/\/recept\/[^/]+-\d+\/?$/.test(location.pathname)) return;
    const style = document.createElement('style');
    style.textContent = '@media print { .ica-kvitto-btn { display: none !important; } }';
    document.head.appendChild(style);
    const btn = document.createElement('button');
    btn.className = 'ica-kvitto-btn';
    btn.textContent = '\u{1F5A8} Receipt';
    btn.title = 'Print the recipe on the receipt printer (Shift+click = preview)';
    Object.assign(btn.style, {
      position: 'fixed', right: '20px', bottom: '20px', zIndex: 2147483646, padding: '10px 18px',
      border: '0', borderRadius: '24px', background: '#eb1f07', color: '#fff', cursor: 'pointer',
      font: '600 14px system-ui, sans-serif', boxShadow: '0 2px 8px rgba(0,0,0,.35)',
    });
    btn.addEventListener('click', e => action(e.shiftKey, btn));
    document.body.appendChild(btn);
    if (typeof GM_registerMenuCommand === 'function') {
      GM_registerMenuCommand('Preview receipt', () => action(true, null));
      GM_registerMenuCommand('Set printer address…', () => getPrinter(true).catch(e => alert(e.message)));
    }
  }

  if (typeof document === 'undefined' && typeof module !== 'undefined' && module.exports) {
    module.exports = { tokenize, collect, parseRecipe, layout, encode, wrap, norm };   // for tests in Node
  } else {
    init();
  }
})();
