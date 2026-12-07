// Builds glyph SVGs for the editor, thumbnails and exports.
// Font units have y up; SVG has y down, so every y is negated here.

import { starPath, joinBridges, parseKey } from "./geometry.js";
import { squareGlyphContours, roundedContours, contoursWithPieces } from "./pieces.js";
import { METRICS, GUIDE_COLORS, glyphShape, glyphGrid, resolvedCells, resolvedOutline, advanceWidth, layoutText, autoKerner } from "./model.js";
import { outlineToCommands } from "./nodes.js";
import { glyphContours } from "./outline.js";

export const SVG_NS = "http://www.w3.org/2000/svg";

export const SIDEBEARING_COLOR = "#8a8780";
export const BACKGROUND_COLOR = "#2f80ed";

const FONT_FAMILY = '"Courier Prime", ui-monospace, Menlo, monospace';
const LINE_COLOR = "#8a8780";
const ACID = "#e4ff4f";

export function el(name, attrs = {}) {
  const node = document.createElementNS(SVG_NS, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

// Area shown for a glyph, in units: rows cover the metric range (widened if
// the drawing goes beyond it, so nothing is ever hidden) and the width
// covers the drawing and both sidebearing lines.
export function glyphBounds(font, glyph) {
  const cu = font.cell;
  let lo = font.metrics.descender, hi = font.metrics.ascender;
  for (const k of resolvedCells(font, glyph)) {
    const [, r] = parseKey(k);
    lo = Math.min(lo, r);
    hi = Math.max(hi, r + 1);
  }
  for (const contour of resolvedOutline(font, glyph)) {
    for (const n of contour.nodes) {
      lo = Math.min(lo, Math.floor(n.y));
      hi = Math.max(hi, Math.ceil(n.y));
    }
  }
  const right = glyph.cols * cu + glyph.rsb;
  // Free grid: the width follows the drawing, so the working area keeps a
  // minimum size of its own to draw in.
  const work = glyphGrid(font, glyph) === "free" ? WORK_COLS * cu : 0;
  return {
    lo, hi, cols: glyph.cols,
    left: Math.min(-cu / 2, -glyph.lsb) - cu,
    right: Math.max(glyph.cols * cu + cu / 2, right, work) + cu,
  };
}

export const WORK_COLS = 8;
const metricRows = (m) => ({ ...m, baseline: 0 });

// Draws `glyph` into `svg`. Options:
//   guides  – circle grid      metrics – metric lines and overshoot zones
//   labels  – metric and sidebearing labels (the drag handles in the editor)
//   components – tint the cells that come from components
//   bounds  – fixed bounds, used to freeze the view while dragging
//   background – another glyph drawn faintly behind (the background layer)
//   placeholder – a character set in a system font, gray, as a reference
//   frame: "advance" – crop to the advance width and metric range (thumbnails)
//   preview – only the letter, without guides or labels (same framing)
export function drawGlyph(svg, font, glyph, opts = {}) {
  const { guides = false, metrics = false, labels = false, components = false } = opts;
  const cu = font.cell;
  const bounds = opts.bounds ?? glyphBounds(font, glyph);
  const { lo, hi, cols } = bounds;
  const { ink, paper } = font.view;
  const m = metricRows(font.metrics);
  const sbLeft = -glyph.lsb, sbRight = glyph.cols * cu + glyph.rsb;

  let x0, x1, top, bottom;
  if (opts.frame === "advance") {
    x0 = sbLeft; x1 = Math.max(sbRight, sbLeft + 1);
    top = -m.ascender * cu; bottom = -m.descender * cu;
  } else {
    const labelPad = labels && metrics ? cu * 4.2 : 0;
    const sbPad = labels ? cu * 0.9 : 0;
    x0 = bounds.left; x1 = bounds.right + labelPad;
    top = -(hi * cu + cu / 2); bottom = -(lo * cu - cu / 2) + sbPad;
  }
  svg.setAttribute("viewBox", `${x0} ${top} ${x1 - x0} ${bottom - top}`);
  svg.replaceChildren();
  svg.appendChild(el("rect", { x: x0, y: top, width: x1 - x0, height: bottom - top, fill: paper }));

  // Preview (space bar held in the editor): only the letter, same framing.
  if (opts.preview) {
    svg.appendChild(drawShapes(font, resolvedCells(font, glyph), glyphShape(font, glyph), ink, bounds));
    return bounds;
  }

  const contentRight = bounds.right ?? x1;
  const gridBottom = -(lo * cu - cu / 2);

  if (metrics) {
    // Rows outside ascender/descender are shaded.
    const out = el("g", { fill: "#000", opacity: 0.04 });
    if (hi > m.ascender) out.appendChild(el("rect", { x: x0, y: top, width: contentRight - x0, height: (hi - m.ascender) * cu + cu / 2 }));
    if (lo < m.descender) out.appendChild(el("rect", { x: x0, y: -m.descender * cu, width: contentRight - x0, height: (m.descender - lo) * cu + cu / 2 }));
    svg.appendChild(out);

    // Overshoot zones: below the baseline, above the x-height and cap height.
    const os = font.overshoot;
    const zones = el("g", { opacity: 0.08 });
    const zone = (y, h, color) => zones.appendChild(el("rect", { x: x0, y: -(y + h), width: contentRight - x0, height: h, fill: color }));
    zone(-os, os, LINE_COLOR);
    zone(m.xHeight * cu, os, LINE_COLOR);
    zone(m.capHeight * cu, os, METRICS[1].color);
    svg.appendChild(zones);
    // The x-height band of the letter, tinted acid.
    if (labels) {
      svg.appendChild(el("rect", { x: 0, y: -m.xHeight * cu, width: cols * cu, height: m.xHeight * cu, fill: ACID, opacity: 0.3 }));
    }
  }

  if (guides && glyphGrid(font, glyph) === "squares") {
    // Dot grid, like a dotted notebook: a dot on every cell corner.
    const g = el("g", { opacity: font.view.gridOpacity ?? 1 });
    const lines = el("g", { stroke: "#e2e0da", "stroke-width": 1 });
    for (let c = 0; c <= cols; c++) {
      lines.appendChild(el("line", { x1: c * cu, x2: c * cu, y1: -hi * cu, y2: -lo * cu, "vector-effect": "non-scaling-stroke" }));
    }
    for (let r = lo; r <= hi; r++) {
      lines.appendChild(el("line", { x1: 0, x2: cols * cu, y1: -r * cu, y2: -r * cu, "vector-effect": "non-scaling-stroke" }));
    }
    g.appendChild(lines);
    const dots = el("g", { fill: "#8f8d88" });
    for (let c = 0; c <= cols; c++) {
      for (let r = lo; r <= hi; r++) dots.appendChild(el("circle", { cx: c * cu, cy: -r * cu, r: cu * 0.06 }));
    }
    g.appendChild(dots);
    svg.appendChild(g);
  } else if (guides && glyphGrid(font, glyph) === "free") {
    const spacing = font.gridSpacing ?? 0;
    if (spacing > 0) {
      // Lines every `spacing` units (doubled while they would crowd), and
      // fainter ones for each subdivision.
      let step = spacing;
      while (step < cu / 4) step *= 2;
      const sub = Math.max(1, Math.round(font.gridSubdiv ?? 1));
      const minor = spacing / sub;
      const left = bounds.left, right = bounds.right, ylo = lo * cu, yhi = hi * cu;
      const g = el("g", { opacity: font.view.gridOpacity ?? 1 });
      const lines = (at, color) => {
        const group = el("g", { stroke: color, "stroke-width": 1 });
        for (let x = Math.ceil(left / at) * at; x <= right; x += at) group.appendChild(el("line", { x1: x, x2: x, y1: -yhi, y2: -ylo, "vector-effect": "non-scaling-stroke" }));
        for (let y = Math.ceil(ylo / at) * at; y <= yhi; y += at) group.appendChild(el("line", { x1: left, x2: right, y1: -y, y2: -y, "vector-effect": "non-scaling-stroke" }));
        return group;
      };
      if (sub > 1 && minor >= cu / 10) g.appendChild(lines(minor, "#f6f4f0"));
      g.appendChild(lines(step, "#edebe6"));
      svg.appendChild(g);
    }
  } else if (guides) {
    const g = el("g", { fill: "none", stroke: "#d9d6cf", "stroke-width": 1, opacity: font.view.gridOpacity ?? 1 });
    for (let c = 0; c <= cols; c++) {
      for (let r = lo; r <= hi; r++) {
        g.appendChild(el("rect", { x: c * cu - cu / 2, y: -r * cu - cu / 2, width: cu, height: cu, "vector-effect": "non-scaling-stroke" }));
        g.appendChild(el("circle", { cx: c * cu, cy: -r * cu, r: cu / 2, "vector-effect": "non-scaling-stroke" }));
      }
    }
    svg.appendChild(g);
  }

  const sketch = opts.reference && glyph.ref ? referenceImage(font, glyph.ref) : null;
  if (sketch && !glyph.ref.front) svg.appendChild(sketch);

  if (opts.placeholder) svg.appendChild(placeholderLetter(opts.placeholder, m, cols, cu, opts.placeholderStyle));

  if (opts.background) {
    const bg = opts.background;
    const layer = drawShapes(font, resolvedCells(font, bg), glyphShape(font, bg), BACKGROUND_COLOR,
      { lo, hi, cols: Math.max(cols, bg.cols) });
    layer.setAttribute("opacity", 0.25);
    svg.appendChild(layer);
  }

  const shape = glyphShape(font, glyph);
  const all = resolvedCells(font, glyph);
  if (components && all.length > glyph.cells.length) {
    // Component cells are drawn lighter so the glyph's own drawing stands out.
    const faint = drawShapes(font, all, shape, ink, bounds);
    faint.setAttribute("opacity", 0.35);
    svg.appendChild(faint);
    svg.appendChild(drawShapes(font, glyph.cells, shape, ink, bounds));
  } else {
    svg.appendChild(drawShapes(font, all, shape, ink, bounds));
  }

  if (sketch && glyph.ref.front) svg.appendChild(sketch);

  if (metrics) {
    const g = el("g");
    for (const def of METRICS) {
      const y = -m[def.key] * cu;
      const base = def.key === "baseline";
      g.appendChild(el("line", {
        x1: x0, x2: contentRight + (labels ? cu * 0.3 : 0), y1: y, y2: y,
        stroke: base ? "#111111" : LINE_COLOR, "stroke-width": base ? 1.5 : 0.75,
        "vector-effect": "non-scaling-stroke",
      }));
      if (labels) {
        // Pills: white with an ink outline; the x-height acid, the baseline ink.
        const handle = el("g", { class: base ? "metric-label" : "metric-label draggable", "data-metric": def.key });
        const text = `${def.short} ${m[def.key] * cu}`.toUpperCase();
        handle.appendChild(el("rect", {
          x: contentRight + cu * 0.3, y: y - cu * 0.4, width: cu * (1 + text.length * 0.27), height: cu * 0.8, rx: cu * 0.4,
          fill: base ? "#111111" : def.key === "xHeight" ? ACID : "#ffffff",
          stroke: "#111111", "stroke-width": 1, "vector-effect": "non-scaling-stroke",
        }));
        const t = label(contentRight + cu * 0.8, y, text, cu);
        t.setAttribute("fill", base ? "#ffffff" : "#111111");
        handle.appendChild(t);
        g.appendChild(handle);
      }
    }
    svg.appendChild(g);
  }

  if (opts.userGuides?.length) {
    const g = el("g");
    opts.userGuides.forEach((guide, i) => {
      const h = guide.axis === "h";
      const color = guide.color ?? GUIDE_COLORS[0];
      g.appendChild(el("line", {
        x1: h ? x0 : guide.at, x2: h ? contentRight : guide.at,
        y1: h ? -guide.at : top, y2: h ? -guide.at : gridBottom,
        stroke: color, "stroke-width": 1, "vector-effect": "non-scaling-stroke",
      }));
      if (!labels) return;
      // The pill is the handle: drag to move, drag off the board to delete.
      const handle = el("g", { class: "user-guide-label", "data-guide": i });
      const value = String(Math.round(guide.at * 100) / 100);
      const text = guide.name ? `${guide.name} · ${value}` : value;
      const w = cu * (0.8 + text.length * 0.27), ph = cu * 0.7;
      const px = h ? x0 + cu * 0.15 : guide.at - w / 2, py = h ? -guide.at - ph / 2 : top + cu * 0.1;
      handle.appendChild(el("rect", { x: px, y: py, width: w, height: ph, rx: ph / 2, fill: color }));
      const t = label(px + w / 2, py + ph / 2, text, cu);
      t.setAttribute("text-anchor", "middle");
      handle.appendChild(t);
      g.appendChild(handle);
    });
    svg.appendChild(g);
  }

  if (labels) {
    // Sidebearings: vertical lines at the start and end of the advance width.
    const g = el("g");
    for (const [side, x, value] of [["lsb", sbLeft, glyph.lsb], ["rsb", sbRight, glyph.rsb]]) {
      g.appendChild(el("line", {
        x1: x, x2: x, y1: top, y2: gridBottom,
        stroke: SIDEBEARING_COLOR, "stroke-width": 1.25, "stroke-dasharray": "6 4",
        "vector-effect": "non-scaling-stroke",
      }));
      const handle = el("g", { class: "sb-label", "data-sb": side });
      const w = cu * 2.4;
      handle.appendChild(el("rect", { x: x - w / 2, y: gridBottom + cu * 0.1, width: w, height: cu * 0.7, rx: cu * 0.35, fill: SIDEBEARING_COLOR }));
      const t = label(x, gridBottom + cu * 0.45, `${side === "lsb" ? "izq" : "der"} ${value}`, cu);
      t.setAttribute("text-anchor", "middle");
      handle.appendChild(t);
      g.appendChild(handle);
    }
    const adv = label((sbLeft + sbRight) / 2, gridBottom + cu * 0.45, `avance ${Math.round(advanceWidth(font, glyph))}`, cu);
    adv.setAttribute("text-anchor", "middle");
    adv.setAttribute("fill", SIDEBEARING_COLOR);
    if (sbRight - sbLeft > cu * 6) g.appendChild(adv);
    svg.appendChild(g);
  }
  return bounds;
}

// The sketch to trace: its bottom-left corner at (x, y) cells, `h` cells tall.
function referenceImage(font, ref) {
  const cu = font.cell;
  const image = el("image", {
    x: ref.x * cu, y: -(ref.y + ref.h) * cu, width: ref.h * ref.ar * cu, height: ref.h * cu,
    opacity: ref.opacity, preserveAspectRatio: "none", "pointer-events": "none",
  });
  image.setAttribute("href", ref.src);
  return image;
}

// Reference letter: the character in a system font, scaled so its capitals
// reach the cap height (lowercase: the x-height) and centered on the grid.
// It always keeps its proportions, even if it is wider than the grid.
// Roboto Flex is variable (weight and width), so the reference letter can be
// adjusted; the system fonts stand in until it loads or when offline.
const PLACEHOLDER_FONT = '"Roboto Flex", "Helvetica Neue", Helvetica, Arial, sans-serif';
const PLACEHOLDER_COLOR = "#000";
export const PLACEHOLDER_DEFAULTS = { weight: 400, width: 100, size: 100 };
let fallbackRatios = null;

// Height of "H" and "x" as a fraction of the font size. Roboto Flex's are
// known (2048 units: caps 1456, x-height 1082); a fallback font is measured.
function placeholderRatio(lower) {
  if (document.fonts?.check('100px "Roboto Flex"')) return lower ? 0.528 : 0.711;
  if (!fallbackRatios) {
    fallbackRatios = { H: 0.72, x: 0.52 };
    try {
      const ctx = document.createElement("canvas").getContext("2d");
      ctx.font = '100px "Helvetica Neue", Helvetica, Arial, sans-serif';
      for (const ch of ["H", "x"]) {
        const a = ctx.measureText(ch).actualBoundingBoxAscent;
        if (a > 0) fallbackRatios[ch] = a / 100;
      }
    } catch { /* keep the defaults */ }
  }
  return fallbackRatios[lower ? "x" : "H"];
}

// Lowercase letters sit exactly on the x-height, capitals on the cap height
// (size 100%); weight and width are the font's axes.
function placeholderLetter(char, m, cols, cu, style = PLACEHOLDER_DEFAULTS) {
  const lower = char !== char.toUpperCase() && char === char.toLowerCase();
  const size = (((lower ? m.xHeight : m.capHeight) * cu) / placeholderRatio(lower)) * ((style.size ?? 100) / 100);
  const weight = style.weight ?? PLACEHOLDER_DEFAULTS.weight, width = style.width ?? PLACEHOLDER_DEFAULTS.width;
  const t = el("text", {
    x: (cols * cu) / 2, y: 0, "text-anchor": "middle",
    "font-size": size, "font-family": PLACEHOLDER_FONT, "font-weight": weight,
    fill: PLACEHOLDER_COLOR, opacity: 0.13, "pointer-events": "none",
  });
  // Inline, because the board's stylesheet sets the labels' font on every <text>.
  t.style.fontFamily = PLACEHOLDER_FONT;
  t.style.fontVariationSettings = `"wght" ${weight}, "wdth" ${width}, "opsz" 14`;
  t.style.fontStretch = `${width}%`;
  t.textContent = char;
  return t;
}

function label(x, y, text, cu) {
  const t = el("text", { x, y, fill: "#fff", "font-size": cu * 0.38, "font-family": FONT_FAMILY, "dominant-baseline": "central" });
  t.textContent = text;
  return t;
}

// The ink. Circle grid: one path per star plus the "unión mínima" bridges.
// Square grid: a single path with the outline of the rounded squares
// (the same contours the .otf uses).
export function drawShapes(font, cellList, { grid, curve, rounding, corners = {}, pieces = [], outline = [] }, ink, { lo, hi, cols }) {
  const cu = font.cell;
  const cells = cellList.filter((k) => {
    const [c, r] = parseKey(k);
    return c >= 0 && c < cols && r >= lo && r < hi;
  });
  const g = el("g", { fill: ink });
  // Outlines edited node by node.
  // Outlines edited node by node, with their live rounded corners.
  if (outline.length) {
    const contours = roundedContours(outlineToCommands(outline), { rounding, corners });
    g.appendChild(el("path", { d: contoursToPath(contours, cu), "fill-rule": "nonzero" }));
  }
  if (grid === "free") return g;
  if (grid === "squares") {
    const stroke = font.style === "outline" ? font.stroke / cu : 0;
    if (cells.length || pieces.length) g.appendChild(el("path", { d: contoursToPath(squareGlyphContours(cells, { rounding, stroke, corners, pieces }), cu) }));
    return g;
  }
  // Circle grid with pieces: the stars (and bridges) merged with them.
  if (pieces.length) {
    const joinWidth = font.join.enabled ? font.join.width / cu : 0;
    g.appendChild(el("path", { d: contoursToPath(contoursWithPieces(glyphContours(cells, { curve, joinWidth }), pieces, { corners }), cu) }));
    return g;
  }
  for (const k of cells) {
    const [c, r] = parseKey(k);
    g.appendChild(el("path", { d: starPath(c * cu, -(r + 1) * cu, cu, curve) }));
  }
  if (font.join.enabled) {
    for (const b of joinBridges(cells, curve, font.join.width / cu)) {
      g.appendChild(el("rect", { x: b.x * cu, y: -(b.y + b.h) * cu, width: b.w * cu, height: b.h * cu }));
    }
  }
  return g;
}

// --- Test text ---
export const KERN_COLOR = "#ff52a9";
const AUTO_KERN_COLOR = "#2f6bff";

// Ids are shared by the whole page, so every drawing needs its own: with
// repeated ids, <use> takes the letters of the first SVG that has them.
let textDrawings = 0;

// Draws `text` set in the font. Each distinct glyph is drawn once in <defs>
// and placed with <use>. Options: size (em in px), ink, paper,
// pair ({ line, index } of the left character of the selected pair).
// Returns the layout so the caller can map clicks to characters.
// `weighted(char)`, when given, returns the letter at another weight:
// { contours (cells), advance, lsb } (see masters.js atWeight).
// `kernLabel(left, right, selected)`, when given, labels pairs above the
// text with their kerning, like Glyphs' kerning mode: it returns
// { text, kind } ("group", "exception", "pair" or "auto") or null for no
// label. `auto` is the automatic kerner to set the text with (see model.js).
export function drawText(svg, font, text, { size, ink, paper, pair = null, metrics = false, weighted = null, kernLabel = null, auto = autoKerner(font) }) {
  const cu = font.cell;
  const m = font.metrics;
  const asc = m.ascender * cu, desc = m.descender * cu;
  // Room above each line for the kerning labels, about 13 px on screen.
  const labelSpace = kernLabel ? Math.round((13 * font.upm) / size) : 0;
  const lineHeight = Math.round((asc - desc) * 1.15) + labelSpace;
  const pad = cu;
  const atWeight = new Map();
  const weightedOf = (char) => {
    if (!atWeight.has(char)) atWeight.set(char, weighted(char));
    return atWeight.get(char);
  };
  const layout = layoutText(font, text, weighted ? (char) => weightedOf(char).advance : null, auto);
  const w = Math.max(layout.width, cu) + pad * 2;
  const h = layout.lines * lineHeight + pad;
  const top = -asc - pad / 2 - labelSpace;
  const scale = size / font.upm;

  svg.setAttribute("viewBox", `${-pad} ${top} ${w} ${h}`);
  svg.setAttribute("width", Math.ceil(w * scale));
  svg.setAttribute("height", Math.ceil(h * scale));
  svg.replaceChildren();
  svg.appendChild(el("rect", { x: -pad, y: top, width: w, height: h, fill: paper }));

  const defs = el("defs");
  const ids = new Map();
  const drawing = ++textDrawings;
  for (const { char, glyph } of layout.items) {
    if (!glyph || ids.has(char)) continue;
    const id = `t${drawing}-${ids.size}`;
    ids.set(char, id);
    let shapes;
    if (weighted) {
      shapes = el("g", { fill: ink });
      shapes.appendChild(el("path", { d: contoursToPath(weightedOf(char).contours, cu), "fill-rule": "nonzero" }));
    } else {
      const cells = resolvedCells(font, glyph);
      shapes = drawShapes(font, cells, glyphShape(font, glyph), ink, { lo: -1e6, hi: 1e6, cols: glyph.cols });
    }
    shapes.setAttribute("id", id);
    defs.appendChild(shapes);
  }
  svg.appendChild(defs);

  const lineY = (line) => line * lineHeight;
  if (metrics) {
    // Metric lines across every line of text (for presentations).
    const g = el("g");
    for (let line = 0; line < layout.lines; line++) {
      for (const def of METRICS) {
        const y = lineY(line) - (def.key === "baseline" ? 0 : m[def.key] * cu);
        g.appendChild(el("line", {
          x1: -pad, x2: w - pad, y1: y, y2: y, stroke: def.color,
          "stroke-width": def.key === "baseline" ? 2 : 1, "vector-effect": "non-scaling-stroke",
        }));
      }
    }
    svg.appendChild(g);
  }
  for (const item of layout.items) {
    const y = lineY(item.line);
    if (item.glyph) {
      const lsb = weighted ? weightedOf(item.char).lsb : item.glyph.lsb;
      const use = el("use", { href: `#${ids.get(item.char)}`, x: item.x + lsb, y });
      // xlink:href too, for Illustrator and other older SVG readers.
      use.setAttributeNS("http://www.w3.org/1999/xlink", "xlink:href", `#${ids.get(item.char)}`);
      svg.appendChild(use);
    } else {
      svg.appendChild(el("rect", {
        x: item.x + cu / 2, y: y - m.capHeight * cu, width: item.advance - cu, height: m.capHeight * cu,
        fill: "none", stroke: ink, "stroke-opacity": 0.4, "stroke-dasharray": "10 8", "stroke-width": cu / 10,
      }));
    }
  }

  // Selected kerning pair: a marker between the two characters.
  const left = pair && layout.items.find((i) => i.line === pair.line && i.index === pair.index);
  if (left) {
    const x = left.x + left.advance + left.kern / 2;
    const y = lineY(left.line);
    svg.appendChild(el("line", {
      x1: x, x2: x, y1: y - asc, y2: y - desc, stroke: KERN_COLOR, "stroke-width": 2, "vector-effect": "non-scaling-stroke",
    }));
    svg.appendChild(el("rect", {
      x: left.x, y: y - asc, width: left.advance + left.kern, height: asc - desc,
      fill: KERN_COLOR, "fill-opacity": 0.06,
    }));
  }

  // Kerning values above the pairs: group values in ink, exceptions in
  // pink, pairs of letters without groups paler.
  if (kernLabel) {
    const colors = { group: ink, exception: KERN_COLOR, pair: ink, auto: AUTO_KERN_COLOR };
    layout.items.forEach((item, i) => {
      const next = layout.items[i + 1];
      if (!next || next.line !== item.line) return;
      const selected = !!left && left === item;
      const label = kernLabel(item.char, next.char, selected);
      if (!label) return;
      const t = el("text", {
        x: item.x + item.advance + item.kern / 2, y: lineY(item.line) - asc - labelSpace * 0.25,
        "font-size": labelSpace * 0.72, "text-anchor": "middle", "font-family": "Courier Prime, ui-monospace, monospace",
        "font-weight": selected ? 700 : 400, fill: colors[label.kind] ?? ink, "fill-opacity": label.kind === "pair" ? 0.6 : 1,
        class: "kern-value",
      });
      t.textContent = label.text;
      svg.appendChild(t);
    });
  }

  // Invisible hit areas, one per character.
  for (const item of layout.items) {
    svg.appendChild(el("rect", {
      class: "t-hit", "data-line": item.line, "data-index": item.index,
      x: item.x, y: lineY(item.line) - asc, width: Math.max(item.advance + item.kern, 1), height: asc - desc,
      fill: "transparent",
    }));
  }
  return layout;
}

// Contours in cells (y up) as an SVG path in units (y down).
export function contoursToPath(contours, cu) {
  const n = (v) => Math.round(v * cu * 100) / 100;
  const parts = [];
  for (const contour of contours) {
    for (const c of contour) {
      if (c.type === "M" || c.type === "L") parts.push(`${c.type}${n(c.x)},${n(-c.y)}`);
      else if (c.type === "C") parts.push(`C${n(c.x1)},${n(-c.y1)} ${n(c.x2)},${n(-c.y2)} ${n(c.x)},${n(-c.y)}`);
      else parts.push("Z");
    }
  }
  return parts.join(" ");
}
