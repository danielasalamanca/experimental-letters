// Font export: builds an OpenType (CFF) font with opentype.js, then adds a
// GPOS table with the kerning pairs and a GSUB table with the alternates,
// which opentype.js cannot write.

import { glyphFinalContours, verticalExtent } from "./shapes.js";
import { glyphName, alternateOf } from "./charset.js";
import { advanceWidth, charUnicodes, kerningPairs, syncSpacing } from "./model.js";
import { exportableChars } from "./preflight.js";
import { atWeight, masterPair, normalizeAxis, weightName } from "./masters.js";
import "./autokern.js";

const loadOpentype = () => import("./vendor/opentype.min.js");

// mode: "join" = with the minimum join (as on the canvas), "raw" = as is.
// weight: a weight between the two masters (see masters.js); the Regular
// master when left out.
export async function buildOtf(font, { mode = "join", weight = null } = {}) {
  const opentype = await loadOpentype();
  syncSpacing(font);
  const cu = font.cell;
  const meta = font.meta;
  const axis = normalizeAxis(font.axis);
  const instance = weight !== null && weight !== axis.min;

  const glyphs = [new opentype.Glyph({ name: ".notdef", advanceWidth: Math.round(font.upm / 2), path: contoursPath(opentype, notdefContours(font), 0, 1) })];
  const chars = exportableChars(font);
  for (const char of chars) {
    const g = font.glyphs[char];
    const at = instance ? atWeight(font, char, weight) : null;
    glyphs.push(new opentype.Glyph({
      name: glyphName(char),
      unicodes: charUnicodes(font, char),
      advanceWidth: Math.round(at ? at.advance : advanceWidth(font, g)),
      path: at ? contoursPath(opentype, at.contours, at.lsb, cu) : glyphPath(opentype, font, g, mode),
    }));
  }

  const family = meta.family.trim() || "Letras Experimentales";
  const style = instance ? weightName(weight) : meta.style.trim() || "Regular";
  const names = styleNames(family, style, meta);
  const vertical = verticalBounds(font, chars.map((c) => masterPair(font, c)));

  const otf = new opentype.Font({
    familyName: family,
    styleName: style,
    postScriptName: names.postScriptName,
    weightClass: instance ? weight : axis.min,
    designer: meta.designer.trim() || undefined,
    version: `Version ${meta.version.trim() || "1.000"}`,
    unitsPerEm: font.upm,
    ascender: font.metrics.ascender * cu,
    descender: font.metrics.descender * cu,
    glyphs,
  });

  const index = new Map(chars.map((c, i) => [c, i + 1]));
  const pairs = kerningPairs(font)
    .map(([left, right, value]) => [index.get(left), index.get(right), value])
    .filter(([l, r]) => l && r);

  const { flavor, tables } = readSfnt(otf.toArrayBuffer());
  tables.set("name", buildName(names.records));
  tables.delete("ltag"); // only the replaced name table used it
  setMetrics(tables, font, vertical, names);
  if (pairs.length) tables.set("GPOS", gposKerning(pairs));
  const alts = alternateGroups(chars, index);
  if (alts.length) tables.set("GSUB", gsubAlternates(alts));
  return writeSfnt(flavor, tables);
}

// --- Names ---

// The part of a PostScript name made from `text`: plain letters and figures
// ("Año Ñandú" → "AnoNandu"). Apps reject anything else.
export const psName = (text) => text.normalize("NFD").replace(/[^A-Za-z0-9]/g, "").slice(0, 40) || "Font";

// The name records of a static font, as [[id, text]], and how it links with
// the rest of its family. Office apps only know four styles per family
// (Regular, Italic, Bold, Bold Italic), so any other style becomes a family of
// its own there (ids 1 and 2), while design apps group them all (16 and 17).
export function styleNames(family, style, meta) {
  const ribbi = ["Regular", "Italic", "Bold", "Bold Italic"].find((s) => s.toLowerCase() === style.toLowerCase());
  let legacyFamily = family, legacyStyle = ribbi;
  if (!ribbi) {
    const italic = /\b(italic|itálica|cursiva)\b/i;
    const rest = style.replace(italic, "").replace(/\s+/g, " ").trim();
    legacyFamily = rest ? `${family} ${rest}` : family;
    legacyStyle = italic.test(style) ? "Italic" : "Regular";
  }
  const typeStyle = ribbi ?? style;
  const version = `Version ${meta.version.trim() || "1.000"}`;
  const postScriptName = `${psName(family)}-${psName(typeStyle)}`.slice(0, 63);
  const records = [
    [1, legacyFamily], [2, legacyStyle], [3, `${version};${postScriptName}`], [4, `${family} ${typeStyle}`],
    [5, version], [6, postScriptName], [16, family], [17, typeStyle],
  ];
  if (meta.designer.trim()) records.push([9, meta.designer.trim()]);
  return {
    records: records.sort((a, b) => a[0] - b[0]), postScriptName,
    italic: legacyStyle.includes("Italic"), bold: legacyStyle.startsWith("Bold"),
  };
}

// A name table with Windows (Unicode, English) records, which every system reads.
export function buildName(records) {
  const strings = records.map(([, text]) => {
    const bytes = [];
    for (const ch of text) {
      const code = ch.codePointAt(0);
      if (code > 0xffff) continue;
      bytes.push(code >> 8, code & 0xff);
    }
    return bytes;
  });
  const w = new Writer();
  w.u16(0); w.u16(records.length); w.u16(6 + records.length * 12);
  let offset = 0;
  records.forEach(([id], i) => {
    w.u16(3); w.u16(1); w.u16(0x0409); w.u16(id); w.u16(strings[i].length); w.u16(offset);
    offset += strings[i].length;
  });
  strings.forEach((s) => w.bytesOf(s));
  return w.bytes();
}

// --- Vertical metrics ---

// How high and low a line of the font must reach, in units: the ascender and
// descender, or further if some ink goes beyond them (an accent over a
// capital), in either master, so every weight of the family gets the same.
export function verticalBounds(font, pairs) {
  const cu = font.cell;
  const extent = verticalExtent(pairs.flatMap((p) => [...p.regular, ...(p.bold ?? [])])) ?? [0, 0];
  return {
    top: Math.ceil(Math.max(font.metrics.ascender, extent[1]) * cu - 1e-6),
    bottom: Math.floor(Math.min(font.metrics.descender, extent[0]) * cu + 1e-6),
  };
}

// Writes what opentype.js gets wrong or leaves to each system: the same line
// height everywhere (hhea, OS/2 "typo" and "win", which on Windows also clips
// what falls outside), the x and cap heights of the guides, and the bits that
// tell bold and italic apart.
export function setMetrics(tables, font, { top, bottom }, { bold = false, italic = false } = {}) {
  const edit = (tag, change) => {
    const data = tables.get(tag).slice();
    change(new DataView(data.buffer));
    tables.set(tag, data);
  };
  edit("hhea", (v) => { v.setInt16(4, top); v.setInt16(6, bottom); v.setInt16(8, 0); });
  edit("OS/2", (v) => {
    v.setUint16(0, 4); // version 4: the first with USE_TYPO_METRICS
    const regular = !bold && !italic;
    v.setUint16(62, (italic ? 1 : 0) | (bold ? 32 : 0) | (regular ? 64 : 0) | 128);
    v.setInt16(68, top); v.setInt16(70, bottom); v.setInt16(72, 0);
    v.setUint16(74, Math.max(0, top)); v.setUint16(76, Math.max(0, -bottom));
    v.setInt16(86, Math.round(font.metrics.xHeight * font.cell));
    v.setInt16(88, Math.round(font.metrics.capHeight * font.cell));
  });
  edit("head", (v) => v.setUint16(44, (bold ? 1 : 0) | (italic ? 2 : 0)));
}

// .notdef as an outlined box as tall as the capitals, in font units: a
// missing character shows up as a box instead of a blank.
export function notdefContours(font) {
  const u = font.upm / 20;
  const top = font.metrics.capHeight > 0 ? font.metrics.capHeight * font.cell : font.upm * 0.7;
  const box = (x0, y0, x1, y1, ccw) => {
    const pts = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    if (!ccw) pts.reverse();
    return [...pts.map(([x, y], i) => ({ type: i ? "L" : "M", x, y })), { type: "Z" }];
  };
  return [box(u, 0, 9 * u, top, true), box(2 * u, u, 8 * u, top - u, false)];
}

// [[glyph, [alternate 1, alternate 2…]]] by glyph index, for gsubAlternates.
// Alternate n keeps its place even if an earlier one was deleted.
export function alternateGroups(chars, index) {
  const groups = new Map();
  for (const char of chars) {
    const alt = alternateOf(char);
    if (!alt || !index.has(alt.base)) continue;
    if (!groups.has(alt.base)) groups.set(alt.base, []);
    groups.get(alt.base).push([alt.n, index.get(char)]);
  }
  return [...groups].map(([base, list]) => [index.get(base), list.sort((a, b) => a[0] - b[0])]);
}

// The glyph's ink as closed contours, in font units (origin at the left
// sidebearing). Only the columns visible on the canvas are exported.
export function glyphPath(opentype, font, glyph, mode) {
  return contoursPath(opentype, glyphFinalContours(font, glyph, { mode }), glyph.lsb, font.cell);
}

// Contours in cells as an opentype.js path in units, `lsb` units from the origin.
function contoursPath(opentype, contours, lsb, cu) {
  const path = new opentype.Path();
  const X = (x) => Math.round(lsb + x * cu);
  const Y = (y) => Math.round(y * cu);
  for (const contour of contours) {
    let last = null;
    for (const c of contour) {
      if (c.type === "M") { path.moveTo(X(c.x), Y(c.y)); last = [X(c.x), Y(c.y)]; }
      else if (c.type === "L") {
        const p = [X(c.x), Y(c.y)];
        if (p[0] !== last[0] || p[1] !== last[1]) path.lineTo(...p);
        last = p;
      } else if (c.type === "C") {
        path.curveTo(X(c.x1), Y(c.y1), X(c.x2), Y(c.y2), X(c.x), Y(c.y));
        last = [X(c.x), Y(c.y)];
      } else path.close();
    }
  }
  return path;
}

// --- GPOS: one pair-adjustment lookup (format 1) under the "kern" feature,
// for the DFLT and latn scripts. pairs: [[leftGlyph, rightGlyph, xAdvance]].
export function gposKerning(pairs) {
  const byFirst = new Map();
  for (const [l, r, v] of pairs) {
    if (!byFirst.has(l)) byFirst.set(l, new Map());
    byFirst.get(l).set(r, v);
  }
  const firsts = [...byFirst.keys()].sort((a, b) => a - b);

  const w = new Writer();
  // Header
  w.u32(0x00010000); w.u16(10); w.u16(36); w.u16(50);
  // ScriptList (offset 10): DFLT and latn share one Script table.
  w.u16(2);
  w.tag("DFLT"); w.u16(14);
  w.tag("latn"); w.u16(14);
  w.u16(4); w.u16(0);                 // Script: default LangSys at +4, no others
  w.u16(0); w.u16(0xffff); w.u16(1); w.u16(0); // LangSys: feature 0
  // FeatureList (offset 36)
  w.u16(1); w.tag("kern"); w.u16(8);
  w.u16(0); w.u16(1); w.u16(0);       // Feature: lookup 0
  // LookupList (offset 50)
  w.u16(1); w.u16(4);
  w.u16(2); w.u16(0); w.u16(1); w.u16(8); // Lookup: type 2 (pair), 1 subtable at +8
  // PairPosFormat1 (offset 50 + 12 = 62)
  const pairPos = w.length;
  const headerSize = 10 + 2 * firsts.length;
  const setSizes = firsts.map((f) => 2 + 4 * byFirst.get(f).size);
  const coverageOffset = headerSize + setSizes.reduce((a, b) => a + b, 0);
  w.u16(1); w.u16(coverageOffset); w.u16(0x0004); w.u16(0); w.u16(firsts.length);
  let offset = headerSize;
  setSizes.forEach((size) => { w.u16(offset); offset += size; });
  for (const f of firsts) {
    const seconds = [...byFirst.get(f)].sort((a, b) => a[0] - b[0]);
    w.u16(seconds.length);
    for (const [r, v] of seconds) { w.u16(r); w.i16(v); }
  }
  // Coverage format 1
  w.u16(1); w.u16(firsts.length);
  firsts.forEach((f) => w.u16(f));
  if (w.length - pairPos > 0xffff) throw new Error("Demasiados pares de kerning.");
  return w.bytes();
}

// --- GSUB: the alternates of each glyph, so design apps list them (in
// Illustrator, the Glyphs panel's "Alternates for Current Selection"):
//   aalt – every alternate of a glyph (alternate substitution)
//   salt – the first alternate         ss01…ss20 – alternate n
// groups: [[glyph, [[n, alternate]…]]] (see alternateGroups).
export function gsubAlternates(groups) {
  const sorted = [...groups].sort((a, b) => a[0] - b[0]);
  const maxN = Math.min(20, Math.max(...sorted.flatMap(([, list]) => list.map(([n]) => n))));
  const lookups = [alternateSubst(sorted.map(([g, list]) => [g, list.map(([, a]) => a)]))];
  const features = [["aalt", 0]];
  const single = new Map(); // n -> lookup index
  for (let n = 1; n <= maxN; n++) {
    const pairs = sorted.flatMap(([g, list]) => list.filter(([m]) => m === n).map(([, a]) => [g, a]));
    if (!pairs.length) continue;
    single.set(n, lookups.push(singleSubst(pairs)) - 1);
  }
  if (single.has(1)) features.push(["salt", single.get(1)]);
  for (const [n, li] of single) features.push([`ss${String(n).padStart(2, "0")}`, li]);
  return layoutTable(features, lookups.map((sub, i) => ({ type: i === 0 ? 3 : 1, sub })));
}

// GSUB/GPOS-style table: header, ScriptList (DFLT and latn, every feature
// on), FeatureList (tags sorted, one lookup each) and LookupList.
function layoutTable(features, lookups) {
  features = [...features].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const F = features.length;
  const scriptList = new Writer();
  scriptList.u16(2);
  scriptList.tag("DFLT"); scriptList.u16(14);
  scriptList.tag("latn"); scriptList.u16(14);
  scriptList.u16(4); scriptList.u16(0);
  scriptList.u16(0); scriptList.u16(0xffff); scriptList.u16(F);
  features.forEach((_, i) => scriptList.u16(i));

  const featureList = new Writer();
  featureList.u16(F);
  features.forEach(([tag], i) => { featureList.tag(tag); featureList.u16(2 + 6 * F + 6 * i); });
  features.forEach(([, lookup]) => { featureList.u16(0); featureList.u16(1); featureList.u16(lookup); });

  const lookupList = new Writer();
  lookupList.u16(lookups.length);
  let offset = 2 + 2 * lookups.length;
  lookups.forEach(({ sub }) => { lookupList.u16(offset); offset += 8 + sub.length; });
  for (const { type, sub } of lookups) {
    lookupList.u16(type); lookupList.u16(0); lookupList.u16(1); lookupList.u16(8);
    lookupList.bytesOf(sub);
  }

  const w = new Writer();
  const scriptAt = 10, featureAt = scriptAt + scriptList.length, lookupAt = featureAt + featureList.length;
  if (lookupAt > 0xffff) throw new Error("Demasiadas alternativas.");
  w.u32(0x00010000); w.u16(scriptAt); w.u16(featureAt); w.u16(lookupAt);
  w.bytesOf(scriptList.data); w.bytesOf(featureList.data); w.bytesOf(lookupList.data);
  return w.bytes();
}

function coverage(glyphs) {
  const w = new Writer();
  w.u16(1); w.u16(glyphs.length);
  glyphs.forEach((g) => w.u16(g));
  return w.data;
}

// SingleSubstFormat2. pairs: [[glyph, substitute]], sorted by glyph.
function singleSubst(pairs) {
  const w = new Writer();
  w.u16(2); w.u16(6 + 2 * pairs.length); w.u16(pairs.length);
  pairs.forEach(([, s]) => w.u16(s));
  w.bytesOf(coverage(pairs.map(([g]) => g)));
  return w.data;
}

// AlternateSubstFormat1. sets: [[glyph, [alternates]]], sorted by glyph.
function alternateSubst(sets) {
  const w = new Writer();
  const head = 6 + 2 * sets.length;
  const sizes = sets.map(([, alts]) => 2 + 2 * alts.length);
  w.u16(1); w.u16(head + sizes.reduce((a, b) => a + b, 0)); w.u16(sets.length);
  let offset = head;
  sizes.forEach((size) => { w.u16(offset); offset += size; });
  for (const [, alts] of sets) { w.u16(alts.length); alts.forEach((a) => w.u16(a)); }
  w.bytesOf(coverage(sets.map(([g]) => g)));
  return w.data;
}

export class Writer {
  constructor() { this.data = []; }
  get length() { return this.data.length; }
  u16(v) { this.data.push((v >> 8) & 0xff, v & 0xff); }
  i16(v) { this.u16(v < 0 ? v + 0x10000 : v); }
  u32(v) { this.u16((v >>> 16) & 0xffff); this.u16(v & 0xffff); }
  tag(t) { for (const ch of t) this.data.push(ch.charCodeAt(0)); }
  i8(v) { this.data.push(v < 0 ? v + 0x100 : v); }
  u8(v) { this.data.push(v & 0xff); }
  fixed(v) { this.u32(Math.round(v * 65536) >>> 0); }
  bytesOf(arr) { for (const b of arr) this.data.push(b); }
  pad(n = 4) { while (this.data.length % n) this.data.push(0); }
  bytes() { return new Uint8Array(this.data); }
}

// Adds (or replaces) a table in an sfnt font, rebuilding the table
// directory, checksums and head.checkSumAdjustment.
export function addTable(buffer, tag, data) {
  const { flavor, tables } = readSfnt(buffer);
  tables.set(tag, data);
  return writeSfnt(flavor, tables);
}

// The tables of an sfnt font: { flavor, tables: Map(tag -> bytes) }.
export function readSfnt(buffer) {
  const view = new DataView(buffer);
  const count = view.getUint16(4);
  const tables = new Map();
  for (let i = 0; i < count; i++) {
    const at = 12 + i * 16;
    const tag = String.fromCharCode(...new Uint8Array(buffer, at, 4));
    const offset = view.getUint32(at + 8), length = view.getUint32(at + 12);
    tables.set(tag, new Uint8Array(buffer, offset, length).slice());
  }
  return { flavor: view.getUint32(0), tables };
}

// An sfnt font from its tables (Map tag -> bytes), with checksums and
// head.checkSumAdjustment.
export function writeSfnt(flavor, tableMap) {
  const tables = [...tableMap].map(([tag, data]) => ({ tag, data })).sort((a, b) => (a.tag < b.tag ? -1 : 1));
  const n = tables.length;
  const pad = (len) => (len + 3) & ~3;
  let size = 12 + 16 * n;
  for (const t of tables) size += pad(t.data.length);
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  const selector = Math.floor(Math.log2(n));
  dv.setUint32(0, flavor);
  dv.setUint16(4, n);
  dv.setUint16(6, 2 ** selector * 16);
  dv.setUint16(8, selector);
  dv.setUint16(10, n * 16 - 2 ** selector * 16);

  let offset = 12 + 16 * n;
  let headOffset = -1;
  tables.forEach((t, i) => {
    if (t.tag === "head") { t.data = t.data.slice(); new DataView(t.data.buffer).setUint32(8, 0); headOffset = offset; }
    out.set(t.data, offset);
    const at = 12 + i * 16;
    for (let j = 0; j < 4; j++) out[at + j] = t.tag.charCodeAt(j);
    dv.setUint32(at + 4, checksum(out, offset, pad(t.data.length)));
    dv.setUint32(at + 8, offset);
    dv.setUint32(at + 12, t.data.length);
    offset += pad(t.data.length);
  });
  if (headOffset >= 0) dv.setUint32(headOffset + 8, (0xb1b0afba - checksum(out, 0, size)) >>> 0);
  return out.buffer;
}

function checksum(bytes, start, length) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset);
  let sum = 0;
  for (let i = start; i < start + length; i += 4) sum = (sum + dv.getUint32(i)) >>> 0;
  return sum;
}
