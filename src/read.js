'use strict';
// Reading notes without a Mac: the text of Word (.docx), OpenDocument (.odt), RTF, web pages and PDFs,
// in plain JavaScript (Node's own zlib), so flash reads them on Windows and Linux too. On a Mac, flash
// asks macOS itself (textutil and PDFKit), which reads even more.
//
//   text(file) -> the words in it, paragraph by paragraph

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// ── zip (a .docx or .odt is one) ──
/** The files in a zip: { name: Buffer }, for the names asked for (or all). */
function unzip(buf, want = null) {
  const out = {};
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) if (buf.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error('not a zip');
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  for (let n = 0; n < count && at + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) break;
    const method = buf.readUInt16LE(at + 10);
    const size = buf.readUInt32LE(at + 20);
    const nameLen = buf.readUInt16LE(at + 28), extra = buf.readUInt16LE(at + 30), note = buf.readUInt16LE(at + 32);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.slice(at + 46, at + 46 + nameLen).toString('utf8');
    at += 46 + nameLen + extra + note;
    if (want && !want.includes(name)) continue;
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.slice(start, start + size);
    out[name] = method === 8 ? zlib.inflateRawSync(data) : data;
  }
  return out;
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”' };
function entities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)); try { return String.fromCodePoint(n); } catch { return m; } }
    return ENT[e.toLowerCase()] ?? m;
  });
}
const tidy = (s) => s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

function docx(buf) {
  const z = unzip(buf);
  const parts = Object.keys(z).filter((n) => /^word\/(document|footnotes|endnotes)\.xml$/.test(n)).sort();
  if (!parts.length) throw new Error('no document in it');
  return tidy(parts.map((n) => entities(z[n].toString('utf8')
    .replace(/<w:tab\/>/g, '\t').replace(/<w:(br|cr)\b[^>]*\/>/g, '\n')
    .replace(/<\/w:p>/g, '\n').replace(/<[^>]+>/g, ''))).join('\n\n'));
}

function odt(buf) {
  const z = unzip(buf, ['content.xml']);
  if (!z['content.xml']) throw new Error('no content in it');
  return tidy(entities(z['content.xml'].toString('utf8')
    .replace(/<text:tab\/>/g, '\t').replace(/<text:line-break\/>/g, '\n').replace(/<text:s\/>/g, ' ')
    .replace(/<\/text:(p|h)>/g, '\n').replace(/<[^>]+>/g, '')));
}

function html(s) {
  return tidy(entities(String(s)
    .replace(/<(script|style|head|noscript)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h[1-6]|tr|section|article|blockquote)>/gi, '\n').replace(/<li\b[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '').replace(/[ \t]+/g, ' ')));
}

/** RTF: the words, without its formatting (groups like fonts, colours and pictures are skipped). */
function rtf(s) {
  let out = '', depth = 0;
  const skipAt = [];
  const SKIP = /^(fonttbl|colortbl|stylesheet|info|pict|object|header|footer|footnote|themedata|colorschememapping|latentstyles|datastore|xmlnstbl|listtable|listoverridetable|rsidtbl|generator|\*)$/;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    const skipping = skipAt.length > 0;
    if (c === '{') { depth++; continue; }
    if (c === '}') { if (skipAt.length && skipAt[skipAt.length - 1] === depth) skipAt.pop(); depth--; continue; }
    if (c === '\\') {
      const m = /^\\([a-z]+)(-?\d+)? ?|^\\'([0-9a-f]{2})|^\\(.)/i.exec(s.slice(i, i + 40));
      if (!m) continue;
      i += m[0].length - 1;
      if (m[3]) { if (!skipping) out += Buffer.from([parseInt(m[3], 16)]).toString('latin1'); continue; }
      if (m[4]) { if (m[4] === '*') { if (!skipping) skipAt.push(depth); } else if (!skipping && '\\{}'.includes(m[4])) out += m[4]; else if (!skipping && m[4] === '~') out += ' '; continue; }
      const w = m[1];
      if (SKIP.test(w) && !skipping) { skipAt.push(depth); continue; }
      if (skipping) continue;
      if (w === 'par' || w === 'line' || w === 'sect' || w === 'row') out += '\n';
      else if (w === 'tab' || w === 'cell') out += '\t';
      else if (w === 'u' && m[2]) {
        out += String.fromCharCode((Number(m[2]) + 65536) % 65536);
        // (then the stand-in for readers without Unicode, which is skipped: one letter, or one \'hh)
        if (s[i + 1] === '\\' && s[i + 2] === "'") i += 4; else if (s[i + 1] && !'\\{}'.includes(s[i + 1])) i++;
      }
      continue;
    }
    if (skipping || c === '\r' || c === '\n') continue;
    out += c;
  }
  return tidy(out);
}

// ── PDF ──
// Each page's text, from its content streams: the text it draws (Tj, TJ, ' and "), read through each
// font's ToUnicode map when it has one. Scanned pages (pictures of text) have no text to read.

function pdfObjects(buf) {
  const src = buf.toString('latin1');
  const objs = new Map();
  const re = /(\d+)\s+(\d+)\s+obj\b/g;
  let m;
  while ((m = re.exec(src))) {
    const start = m.index + m[0].length;
    const end = src.indexOf('endobj', start);
    if (end < 0) break;
    let body = src.slice(start, end);
    let stream = null;
    const s = body.search(/\bstream\r?\n/);
    if (s >= 0) {
      const head = body.slice(0, s);
      const from = start + s + body.slice(s).match(/^stream\r?\n/)[0].length;
      const len = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(head);
      let to = len ? from + Number(len[1]) : -1;
      if (to < 0 || src.slice(to, to + 30).search(/^\s*endstream/) < 0) to = src.indexOf('endstream', from);
      stream = buf.slice(from, to);
      body = head;
      re.lastIndex = Math.max(re.lastIndex, src.indexOf('endobj', to));
    } else re.lastIndex = end;
    objs.set(Number(m[1]), { dict: body.trim(), stream });
  }
  // objects packed inside object streams (PDF 1.5 and newer)
  for (const o of [...objs.values()]) {
    if (!/\/Type\s*\/ObjStm/.test(o.dict) || !o.stream) continue;
    const data = decode(o.dict, o.stream);
    if (!data) continue;
    const n = Number((/\/N\s+(\d+)/.exec(o.dict) || [])[1] || 0), first = Number((/\/First\s+(\d+)/.exec(o.dict) || [])[1] || 0);
    const text = data.toString('latin1');
    const nums = text.slice(0, first).trim().split(/\s+/).map(Number);
    for (let i = 0; i < n; i++) {
      const num = nums[i * 2], off = nums[i * 2 + 1], next = i + 1 < n ? nums[i * 2 + 3] : text.length - first;
      if (!objs.has(num)) objs.set(num, { dict: text.slice(first + off, first + next).trim(), stream: null });
    }
  }
  return objs;
}

function decode(dict, data) {
  if (!data) return null;
  const f = /\/Filter\s*(\[[^\]]*\]|\/\w+)/.exec(dict);
  const filters = f ? f[1].match(/\/\w+/g) : [];
  let out = data;
  for (const name of filters) {
    if (name === '/FlateDecode' || name === '/Fl') {
      try { out = zlib.inflateSync(out); } catch { try { out = zlib.inflateSync(out, { finishFlush: zlib.constants.Z_SYNC_FLUSH }); } catch { return null; } }
    } else return null; // (pictures and the like: no text in those)
  }
  return out;
}

const ref = (s, key) => { const m = new RegExp(`/${key}\\s+(\\d+)\\s+\\d+\\s+R`).exec(s || ''); return m ? Number(m[1]) : null; };
/** A dictionary value that is either inline (<< … >>) or a reference to one. */
function sub(objs, s, key) {
  const at = (s || '').search(new RegExp(`/${key}\\s*<<`));
  if (at >= 0) {
    let i = s.indexOf('<<', at), depth = 0;
    for (let j = i; j < s.length - 1; j++) {
      if (s[j] === '<' && s[j + 1] === '<') { depth++; j++; } else if (s[j] === '>' && s[j + 1] === '>') { depth--; j++; if (!depth) return s.slice(i, j + 1); }
    }
  }
  const r = ref(s, key);
  return r != null && objs.has(r) ? objs.get(r).dict : null;
}

/** A ToUnicode map: font codes (as hex) → text, and how many bytes a code is. */
function cmap(text) {
  const map = new Map();
  let bytes = 1;
  const cs = /begincodespacerange\s*<([0-9a-f]+)>/i.exec(text);
  if (cs) bytes = Math.max(1, cs[1].length / 2);
  const u = (hex) => { let s = ''; for (let i = 0; i + 4 <= hex.length; i += 4) s += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16)); return s || String.fromCharCode(parseInt(hex, 16)); };
  for (const block of text.match(/beginbfchar[\s\S]*?endbfchar/g) || []) {
    for (const m of block.matchAll(/<([0-9a-f]+)>\s*<([0-9a-f]*)>/gi)) map.set(m[1].toLowerCase(), u(m[2]));
  }
  for (const block of text.match(/beginbfrange[\s\S]*?endbfrange/g) || []) {
    for (const m of block.matchAll(/<([0-9a-f]+)>\s*<([0-9a-f]+)>\s*(<[0-9a-f]*>|\[[^\]]*\])/gi)) {
      const lo = parseInt(m[1], 16), hi = parseInt(m[2], 16), w = m[1].length;
      if (hi - lo > 65535) continue;
      if (m[3][0] === '[') {
        const list = [...m[3].matchAll(/<([0-9a-f]*)>/gi)].map((x) => u(x[1]));
        for (let c = lo; c <= hi; c++) map.set(c.toString(16).padStart(w, '0'), list[c - lo] || '');
      } else {
        const base = m[3].slice(1, -1);
        const start = parseInt(base.slice(-4) || '0', 16), pre = base.length > 4 ? u(base.slice(0, -4)) : '';
        for (let c = lo; c <= hi; c++) map.set(c.toString(16).padStart(w, '0'), pre + String.fromCharCode(start + c - lo));
      }
    }
  }
  return { map, bytes };
}

/** The bytes of a PDF string, as text through a font's map (or as plain Latin-1 without one), and how
 *  wide it is (in thousandths of the font size, from the font's own widths). */
function show(bytes, font) {
  let out = '', width = 0, spaces = 0;
  const step = font ? font.bytes : 1;
  for (let i = 0; i + step <= bytes.length; i += step) {
    const code = step === 2 ? bytes.readUInt16BE(i) : bytes[i];
    if (step === 1 && code === 32) spaces++;
    width += font ? font.width(code) : 500;
    if (!font || !font.map.size) { out += step === 1 ? String.fromCharCode(code) : ''; continue; }
    const t = font.map.get(bytes.slice(i, i + step).toString('hex'));
    out += t != null ? t : step === 1 ? String.fromCharCode(code) : '';
  }
  return { text: out, width, n: Math.max(1, bytes.length / step), spaces };
}

/** The pieces of a content stream: numbers, names, strings (as Buffers), arrays and operators. */
function* tokens(s) {
  let i = 0;
  const n = s.length;
  while (i < n) {
    const c = s[i];
    if (c === ' ' || c === '\n' || c === '\r' || c === '\t' || c === '\f' || c === '\0') { i++; continue; }
    if (c === '%') { while (i < n && s[i] !== '\n' && s[i] !== '\r') i++; continue; }
    if (c === '(') {
      let depth = 1, j = i + 1;
      const bytes = [];
      while (j < n && depth) {
        let ch = s[j];
        if (ch === '\\') {
          const e = s[j + 1];
          const esc = { n: 10, r: 13, t: 9, b: 8, f: 12, '(': 40, ')': 41, '\\': 92 }[e];
          if (esc != null) { bytes.push(esc); j += 2; continue; }
          if (/[0-7]/.test(e)) { const m = /^[0-7]{1,3}/.exec(s.slice(j + 1, j + 4)); bytes.push(parseInt(m[0], 8) & 255); j += 1 + m[0].length; continue; }
          if (e === '\r' || e === '\n') { j += e === '\r' && s[j + 2] === '\n' ? 3 : 2; continue; }
          j++; continue;
        }
        if (ch === '(') depth++;
        else if (ch === ')') { depth--; if (!depth) break; }
        bytes.push(ch.charCodeAt(0) & 255);
        j++;
      }
      yield { str: Buffer.from(bytes) };
      i = j + 1;
      continue;
    }
    if (c === '<' && s[i + 1] !== '<') {
      const j = s.indexOf('>', i);
      let hex = s.slice(i + 1, j).replace(/\s+/g, '');
      if (hex.length % 2) hex += '0';
      yield { str: Buffer.from(hex, 'hex') };
      i = j + 1;
      continue;
    }
    if (c === '[' || c === ']') { yield { op: c }; i++; continue; }
    if (c === '<' || c === '>') { i += 2; yield { op: c + c }; continue; }
    if (c === '{' || c === '}') { i++; continue; }
    if (c === '/') { let j = i + 1; while (j < n && !/[\s/[\]()<>{}%]/.test(s[j])) j++; yield { name: s.slice(i + 1, j) }; i = j; continue; }
    let j = i;
    while (j < n && !/[\s/[\]()<>{}%]/.test(s[j])) j++;
    if (j === i) { i++; continue; }
    const w = s.slice(i, j);
    i = j;
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(w)) { yield { num: Number(w) }; continue; }
    if (w === 'BI') { const e = s.indexOf('EI', i); i = e < 0 ? n : e + 2; continue; } // (a picture: skip it)
    yield { op: w };
  }
}

function pageText(content, fonts) {
  let out = '', font = null, size = 10, tc = 0, tw = 0, args = [], arr = null;
  let lineX = 0, lineY = null, advance = 0; // where this line of text began, and how far along it the text has come
  const newline = () => { if (out && !out.endsWith('\n')) out += '\n'; };
  const space = () => { if (out && !/\s$/.test(out)) out += ' '; };
  const draw = (str) => { const r = show(str, font); out += r.text; advance += (r.width / 1000) * size + tc * r.n + tw * r.spaces; };
  // a move along the same line: a gap wider than a quarter of the letters' size is a space between words
  const moveTo = (x) => { if (x - (lineX + advance) > size * 0.25) space(); };
  for (const t of tokens(content)) {
    if (t.op === '[') { arr = []; continue; }
    if (t.op === ']') { args.push({ arr }); arr = null; continue; }
    if (arr) { arr.push(t); continue; }
    if (!t.op || t.op === '<<' || t.op === '>>') { args.push(t); continue; }
    const op = t.op;
    const nums = args.filter((a) => a.num != null).map((a) => a.num);
    if (op === 'Tf') { const nm = args.find((a) => a.name); font = nm ? fonts[nm.name] || null : null; if (nums.length) size = Math.abs(nums[nums.length - 1]) || size; }
    else if (op === 'Tc') tc = nums[0] || 0;
    else if (op === 'Tw') tw = nums[0] || 0;
    else if (op === 'Tj') { const s = args.find((a) => a.str); if (s) draw(s.str); }
    else if (op === "'" || op === '"') { newline(); advance = 0; const s = args.slice().reverse().find((a) => a.str); if (s) draw(s.str); }
    else if (op === 'TJ') {
      const a = args.find((x) => x.arr);
      for (const p of a ? a.arr : []) {
        if (p.str) draw(p.str);
        else if (p.num != null) { advance -= (p.num / 1000) * size; if (p.num < -200) space(); }
      }
    } else if (op === 'Td' || op === 'TD') {
      const [dx = 0, dy = 0] = nums;
      if (Math.abs(dy) > 0.01) { newline(); lineX += dx; } else { moveTo(lineX + dx); lineX += dx; }
      advance = 0;
    } else if (op === 'Tm') {
      const x = nums[4] || 0, y = nums[5] || 0;
      if (lineY != null && Math.abs(y - lineY) > size * 0.3) newline(); else if (lineY != null) moveTo(x);
      lineX = x; lineY = y; advance = 0;
    } else if (op === 'T*') { newline(); advance = 0; }
    else if (op === 'BT') { lineX = 0; advance = 0; }
    args = [];
  }
  return out;
}

/** A font's glyph widths (thousandths of its size): /Widths for a simple font, /W for a CID font. */
function widths(objs, d, type0) {
  const arrayOf = (key, dict) => {
    const m = new RegExp(`/${key}\\s*(\\[|(\\d+)\\s+\\d+\\s+R)`).exec(dict || '');
    if (!m) return null;
    if (m[2]) { const o = objs.get(Number(m[2])); return o ? o.dict : null; }
    // (balanced: a CID font's widths have arrays inside the array)
    let depth = 0;
    for (let i = m.index + m[0].length - 1; i < dict.length; i++) {
      if (dict[i] === '[') depth++;
      else if (dict[i] === ']' && !--depth) return dict.slice(m.index + m[0].length - 1, i + 1);
    }
    return null;
  };
  if (!type0) {
    const first = Number((/\/FirstChar\s+(\d+)/.exec(d) || [])[1] || 0);
    const list = (arrayOf('Widths', d) || '').match(/-?[\d.]+/g) || [];
    if (!list.length) return () => 500;
    const w = list.map(Number);
    return (c) => (c - first >= 0 && c - first < w.length ? w[c - first] : 500);
  }
  const dm = /\/DescendantFonts\s*(\[\s*(\d+)\s+\d+\s+R\s*\]|(\d+)\s+\d+\s+R)/.exec(d);
  let desc = dm ? (objs.get(Number(dm[2] || dm[3])) || {}).dict || '' : '';
  if (/^\s*\[/.test(desc)) { const r = /(\d+)\s+\d+\s+R/.exec(desc); desc = r && objs.has(Number(r[1])) ? objs.get(Number(r[1])).dict : ''; }
  const dw = Number((/\/DW\s+([\d.]+)/.exec(desc) || [])[1] || 1000);
  const map = new Map();
  const w = arrayOf('W', desc);
  if (w) {
    const toks = w.slice(1, -1).match(/\[|\]|-?[\d.]+/g) || [];
    for (let i = 0; i < toks.length;) {
      const c = Number(toks[i]);
      if (toks[i + 1] === '[') {
        let j = i + 2, k = 0;
        for (; j < toks.length && toks[j] !== ']'; j++, k++) map.set(c + k, Number(toks[j]));
        i = j + 1;
      } else {
        const hi = Number(toks[i + 1]), width = Number(toks[i + 2]);
        if (hi - c < 70000) for (let k = c; k <= hi; k++) map.set(k, width);
        i += 3;
      }
    }
  }
  return (c) => (map.has(c) ? map.get(c) : dw);
}

function pdf(buf) {
  if (buf.slice(0, 5).toString('latin1') !== '%PDF-') throw new Error('not a PDF');
  if (/\/Encrypt\s/.test(buf.toString('latin1'))) throw new Error('That PDF is locked (encrypted), so flash can\'t read its text. Copy the text out of it into a .txt file instead.');
  const objs = pdfObjects(buf);
  // the pages, in order: from the page tree (else in the order they're stored)
  const order = [];
  const walk = (num, seen = new Set()) => {
    if (seen.has(num) || !objs.has(num)) return;
    seen.add(num);
    const d = objs.get(num).dict;
    if (/\/Type\s*\/Page\b/.test(d)) { order.push(num); return; }
    const kids = /\/Kids\s*\[([^\]]*)\]/.exec(d);
    if (kids) for (const m of kids[1].matchAll(/(\d+)\s+\d+\s+R/g)) walk(Number(m[1]), seen);
  };
  const root = [...objs.values()].find((o) => /\/Type\s*\/Catalog/.test(o.dict));
  if (root) walk(ref(root.dict, 'Pages'));
  if (!order.length) for (const [num, o] of objs) if (/\/Type\s*\/Page\b/.test(o.dict)) order.push(num);
  const fontCache = new Map();
  const fontFor = (num) => {
    if (fontCache.has(num)) return fontCache.get(num);
    const d = objs.has(num) ? objs.get(num).dict : '';
    const tu = ref(d, 'ToUnicode');
    const type0 = /\/Subtype\s*\/Type0/.test(d);
    const f = { map: new Map(), bytes: type0 ? 2 : 1, width: () => 500 };
    if (tu != null && objs.has(tu)) {
      const data = decode(objs.get(tu).dict, objs.get(tu).stream);
      if (data) { const c = cmap(data.toString('latin1')); f.map = c.map; f.bytes = c.bytes; }
    }
    f.width = widths(objs, d, type0);
    fontCache.set(num, f);
    return f;
  };
  const pages = [];
  for (const num of order) {
    let d = objs.get(num).dict;
    // resources can come from a parent in the page tree
    let res = sub(objs, d, 'Resources');
    for (let p = ref(d, 'Parent'), hops = 0; !res && p != null && objs.has(p) && hops < 20; p = ref(objs.get(p).dict, 'Parent'), hops++) res = sub(objs, objs.get(p).dict, 'Resources');
    const fontDict = sub(objs, res, 'Font') || '';
    const fonts = {};
    for (const m of fontDict.matchAll(/\/([^\s/<>[\]()]+)\s+(\d+)\s+\d+\s+R/g)) fonts[m[1]] = fontFor(Number(m[2]));
    const cs = /\/Contents\s*(\[[^\]]*\]|\d+\s+\d+\s+R)/.exec(d);
    const parts = cs ? [...cs[1].matchAll(/(\d+)\s+\d+\s+R/g)].map((m) => Number(m[1])) : [];
    let content = '';
    for (const c of parts) {
      const o = objs.get(c);
      if (!o) continue;
      const data = decode(o.dict, o.stream);
      if (data) content += data.toString('latin1') + '\n';
    }
    pages.push(pageText(content, fonts));
  }
  const text = tidy(pages.join('\n\n').replace(/\u0000/g, ''));
  return text;
}

/** The words in a file of notes. Throws a friendly Error when it can't. */
function text(file) {
  const ext = path.extname(file).toLowerCase();
  const buf = fs.readFileSync(file);
  const name = path.basename(file);
  try {
    if (ext === '.docx') return docx(buf);
    if (ext === '.odt') return odt(buf);
    if (ext === '.rtf') return rtf(buf.toString('latin1'));
    if (ext === '.html' || ext === '.htm') return html(buf.toString('utf8'));
    if (ext === '.pdf') return pdf(buf);
  } catch (e) {
    if (/locked/.test(e.message)) throw e;
    throw new Error(`flash couldn't read ${name} (${e.message}). Save it as a .txt file instead.`);
  }
  if (ext === '.doc') throw new Error(`${name} is an old Word file (.doc), which flash can only read on a Mac. Save it as .docx (or .txt) instead.`);
  throw new Error(`flash can't read ${ext} files here. Save it as a .txt file instead.`);
}

module.exports = { text, unzip, docx, odt, rtf, html, pdf, cmap, tokens };
