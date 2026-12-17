'use strict';
const crypto = require('node:crypto');

function isContinuation(line) {
  let n = 0;
  for (let i = line.length - 1; i >= 0 && line[i] === '\\'; i--) n++;
  return n % 2 === 1;
}
function splitLogicalLines(text) {
  const physical = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
  const out = [];
  for (let i = 0; i < physical.length; i++) {
    const start = i;
    let raw = physical[i];
    let logical = raw;
    while (isContinuation(logical) && i + 1 < physical.length) {
      logical = logical.slice(0, -1) + physical[++i].replace(/^[ \t\f]+/, '');
      raw += '\n' + physical[i];
    }
    out.push({ raw, logical, line: start + 1 });
  }
  return out;
}
function findSeparator(s) {
  let escaped = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (escaped) { escaped = false; continue; }
    if (c === '\\') { escaped = true; continue; }
    if (c === '=' || c === ':' || c === ' ' || c === '\t' || c === '\f') return i;
  }
  return -1;
}
function decodeJava(s) {
  return s.replace(/\\(u[\da-fA-F]{4}|.)/g, (_, x) => {
    if (x[0] === 'u' && /^[\da-fA-F]{4}$/.test(x.slice(1))) return String.fromCharCode(parseInt(x.slice(1), 16));
    return ({ t: '\t', n: '\n', r: '\r', f: '\f' })[x] ?? x;
  });
}
function encodeJava(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/\t/g, '\\t').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\f/g, '\\f');
}
function parseProperties(text) {
  const lines = splitLogicalLines(text);
  const entries = [];
  const seen = new Map();
  for (const item of lines) {
    const trimmed = item.logical.replace(/^[ \t\f]+/, '');
    if (!trimmed || trimmed[0] === '#' || trimmed[0] === '!') continue;
    const sep = findSeparator(item.logical);
    let keyRaw, valueRaw;
    if (sep < 0) { keyRaw = item.logical.trimStart(); valueRaw = ''; }
    else {
      keyRaw = item.logical.slice(0, sep).trimEnd();
      let p = sep;
      while (item.logical[p] === ' ' || item.logical[p] === '\t' || item.logical[p] === '\f') p++;
      if (item.logical[p] === '=' || item.logical[p] === ':') p++;
      while (item.logical[p] === ' ' || item.logical[p] === '\t' || item.logical[p] === '\f') p++;
      valueRaw = item.logical.slice(p);
    }
    const key = decodeJava(keyRaw);
    const value = decodeJava(valueRaw);
    const entry = { key, value, keyRaw, valueRaw, raw: item.raw, line: item.line, hash: hash(value) };
    if (seen.has(key)) entry.duplicate = true;
    seen.set(key, entry);
    entries.push(entry);
  }
  return { lines, entries, duplicateKeys: [...seen.values()].filter(x => x.duplicate).map(x => x.key) };
}
function hash(s) { return crypto.createHash('sha256').update(String(s), 'utf8').digest('hex'); }
function protectedTokens(s) {
  const patterns = [/\[#\d+\]/g, /\{\[[^}]+\}\??:[^}]*\}/g, /<\/?[A-Za-z][^>]*>/g];
  const out = []; for (const re of patterns) out.push(...(String(s).match(re) || [])); return out.sort();
}
function validateFormatting(source, target) {
  const a = protectedTokens(source), b = protectedTokens(target);
  const count = xs => { const m = new Map(); for (const x of xs) m.set(x,(m.get(x)||0)+1); return m; };
  const aa=count(a), bb=count(b), missing=[], extra=[];
  for(const [k,n] of aa) if((bb.get(k)||0)<n) missing.push(k);
  for(const [k,n] of bb) if((aa.get(k)||0)<n) extra.push(k);
  return { valid: !missing.length && !extra.length, missing, extra };
}
function replaceValue(raw, value) {
  const parsed = parseProperties(raw);
  const e = parsed.entries[0];
  if (!e) return raw;
  const encoded = encodeJava(value);
  const logical = e.raw;
  const first = logical.split('\n')[0];
  const sep = findSeparator(first);
  if (sep < 0) return `${first}=${encoded}`;
  let p = sep;
  while (first[p] === ' ' || first[p] === '\t' || first[p] === '\f') p++;
  if (first[p] === '=' || first[p] === ':') p++;
  while (first[p] === ' ' || first[p] === '\t' || first[p] === '\f') p++;
  return first.slice(0, p) + encoded;
}
module.exports = { parseProperties, hash, encodeJava, replaceValue, validateFormatting };
