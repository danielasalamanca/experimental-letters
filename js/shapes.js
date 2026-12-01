// The final outline of a glyph, in cells (y up, x from the drawing's first
// column): its grid drawing (stars or squares, with corners and pieces) plus
// any node-edited outlines. Used by the .otf export and to turn a glyph
// into an editable outline.

import { glyphContours } from "./outline.js";
import { squareGlyphContours, roundedContours, contoursWithPieces } from "./pieces.js";
import { outlineToCommands } from "./nodes.js";
import { resolvedCells, glyphShape } from "./model.js";
import { parseKey } from "./geometry.js";

// mode: "join" = with the minimum join (as on the canvas), "raw" = as is.
export function glyphFinalContours(font, glyph, options = {}) {
  const shape = glyphShape(font, glyph);
  const raw = glyphRawContours(font, glyph, options);
  if (!shape.outline.length) return raw;
  // Node outlines: merged with the rest, with live rounded corners on top.
  return roundedContours(raw, { rounding: shape.rounding, corners: shape.corners });
}

// The grid drawing (already rounded) plus the node outlines as they are.
// `sharp`: the corners pieces make on the circle grid left unrounded (for
// the corner tool, which rounds them itself).
export function glyphRawContours(font, glyph, { mode = "join", sharp = false } = {}) {
  const cu = font.cell;
  const shape = glyphShape(font, glyph);
  // The free grid has no cells or pieces: its drawing is only outlines.
  if (shape.grid === "free") return outlineToCommands(shape.outline);
  const cells = resolvedCells(font, glyph).filter((k) => {
    const [c] = parseKey(k);
    return c >= 0 && c < glyph.cols;
  });
  const joinWidth = mode === "join" && font.join.enabled ? font.join.width / cu : 0;
  // Pieces are drawn on either grid, even on a letter without cells.
  const contours = !cells.length && !shape.pieces.length ? [] : shape.grid === "squares"
    ? squareGlyphContours(cells, {
      rounding: shape.rounding, corners: shape.corners, pieces: shape.pieces,
      stroke: font.style === "outline" ? font.stroke / cu : 0,
    })
    : shape.pieces.length
      ? contoursWithPieces(glyphContours(cells, { curve: shape.curve, joinWidth }), shape.pieces, { corners: sharp ? {} : shape.corners })
      : glyphContours(cells, { curve: shape.curve, joinWidth });
  return [...contours, ...outlineToCommands(shape.outline)];
}

// The glyph's own shape, without components: what "Editar con nodos" turns
// into nodes.
export const ownContours = (font, glyph) =>
  glyphFinalContours(font, { ...glyph, components: [] });

// Component `index` of the glyph as it is placed in it (moved, with what the
// glyph erased of it), in the glyph's cells. Used to pick it on the canvas.
export const componentContours = (font, glyph, index) =>
  glyphFinalContours(font, {
    ...glyph, cells: [], outline: null, pieces: [], corners: {}, components: [glyph.components[index]],
  });

// The lowest and highest point [lo, hi] of some contours, counting how far
// their curves really go (not their handles), or null if there is no ink.
export function verticalExtent(contours) {
  let lo = Infinity, hi = -Infinity, from = 0;
  const add = (y) => { lo = Math.min(lo, y); hi = Math.max(hi, y); };
  for (const contour of contours) {
    for (const c of contour) {
      if (c.type === "Z") continue;
      if (c.type === "C") {
        const y0 = from, { y1, y2, y } = c;
        // Where the curve turns: the roots of its derivative.
        const a = -y0 + 3 * y1 - 3 * y2 + y, b = 2 * (y0 - 2 * y1 + y2), k = y1 - y0;
        const d = Math.sqrt(Math.max(0, b * b - 4 * a * k));
        const roots = Math.abs(a) > 1e-9 ? [(-b + d) / (2 * a), (-b - d) / (2 * a)] : b ? [-k / b] : [];
        for (const t of roots) {
          if (t <= 0 || t >= 1) continue;
          const u = 1 - t;
          add(u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y);
        }
      }
      add(c.y);
      from = c.y;
    }
  }
  return lo <= hi ? [lo, hi] : null;
}
