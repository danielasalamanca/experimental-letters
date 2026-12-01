// What a font export leaves out and what is worth checking first. Pure
// functions only (no DOM): otf.js and variable.js use them to choose the
// glyphs, and export.js to warn before downloading.

import { exportChars } from "./model.js";
import { caseOf } from "./charset.js";
import { glyphFinalContours, verticalExtent } from "./shapes.js";
import { mastersReport, normalizeAxis } from "./masters.js";

// "ok", "empty" (nothing drawn) or "incomplete": an accented letter missing
// the drawing of one of its parts, listed in `missing`. The space is blank on
// purpose.
export function inkState(font, key, seen = new Set()) {
  if (key === " ") return { status: "ok", missing: [] };
  const glyph = font.glyphs[key];
  if (!glyph || seen.has(key)) return { status: "empty", missing: [] };
  const own = glyph.cells.length || glyph.pieces.length || glyph.outline?.length;
  if (!own && glyph.components.length) {
    const parts = [...new Set(glyph.components.map((c) => c.glyph))];
    const missing = parts.filter((p) => inkState(font, p, new Set([...seen, key])).status !== "ok");
    if (missing.length) return { status: missing.length === parts.length ? "empty" : "incomplete", missing };
  }
  return { status: glyphFinalContours(font, glyph).length ? "ok" : "empty", missing: [] };
}

// The glyphs that go into a font file. A blank one is left out, so apps show
// their fallback for it instead of an invisible letter.
export const exportableChars = (font) => exportChars(font).filter((k) => inkState(font, k).status === "ok");

const shown = (key) => (key === " " ? "␣" : key);
const listed = (keys, max = 24) =>
  keys.slice(0, max).map(shown).join(" ") + (keys.length > max ? ` … y ${keys.length - max} más` : "");
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// What to tell the person before exporting: { ready, issues }, where `ready`
// is false when there isn't a single letter to export. `weight` is the weight
// of a static font, or null for the variable one.
export function preflight(font, { weight = normalizeAxis(font.axis).min } = {}) {
  const states = exportChars(font).map((key) => ({ key, ...inkState(font, key) }));
  const included = states.filter((s) => s.status === "ok").map((s) => s.key);
  const letters = included.filter((k) => k !== " ");
  if (!letters.length) {
    return { ready: false, issues: [{ id: "none", title: "Todavía no hay ninguna letra dibujada", detail: "Dibuja al menos una para exportar la fuente." }] };
  }
  const issues = [];
  const add = (id, title, detail) => issues.push({ id, title, detail });

  const incomplete = states.filter((s) => s.status === "incomplete");
  if (incomplete.length) {
    const parts = [...new Set(incomplete.flatMap((s) => s.missing))];
    add("incomplete", `${count(incomplete.length, "letra compuesta incompleta", "letras compuestas incompletas")}, no se incluye${incomplete.length === 1 ? "" : "n"}`,
      `${listed(incomplete.map((s) => s.key))}. Falta dibujar: ${listed(parts)}`);
  }
  const empty = states.filter((s) => s.status === "empty").map((s) => s.key);
  if (empty.length) {
    add("empty", `${count(empty.length, "letra sin dibujar, no se incluye", "letras sin dibujar, no se incluyen")}`,
      `${listed(empty)}. Donde se escriban, los programas mostrarán otra fuente o un recuadro.`);
  }
  if (weight === null || weight !== normalizeAxis(font.axis).min) {
    const bad = mastersReport(font, included).incompatible;
    if (bad.length) {
      add("incompatible", `${count(bad.length, "letra no compatible entre los dos pesos", "letras no compatibles entre los dos pesos")}`,
        `${listed(bad)}. Quedan con el dibujo del Regular.`);
    }
  }
  const { ascender, descender } = font.metrics;
  // Case marks only exist as parts of the capitals, which are listed themselves.
  const outside = letters.filter((k) => !caseOf(k)).filter((k) => {
    const extent = verticalExtent(glyphFinalContours(font, font.glyphs[k]));
    const slack = 1 / font.cell; // one unit
    return extent && (extent[0] < descender - slack || extent[1] > ascender + slack);
  });
  if (outside.length) {
    add("outside", `${count(outside.length, "letra pasa", "letras pasan")} la ascendente o la descendente`,
      `${listed(outside)}. El interlineado de toda la fuente crece para no recortarlas.`);
  }
  const missing = [];
  if (!font.meta.family.trim() || font.meta.family.trim() === "Letras Experimentales") missing.push("un nombre de familia propio");
  if (!font.meta.designer.trim()) missing.push("quién la diseñó");
  if (missing.length) add("meta", "Faltan datos de la tipografía", `Falta ${missing.join(" y ")} (Toda la fuente › Tipografía).`);
  return { ready: true, issues };
}
