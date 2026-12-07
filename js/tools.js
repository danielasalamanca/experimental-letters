// Drawing-tool helpers: mirroring, selections and strokes. Pure functions
// on cell keys, so they can be tested with `node --test`.

import { isCapital } from "./charset.js";
import { key, parseKey } from "./geometry.js";

// Vertical mirror axis: the middle of a pair of metric lines (in rows).
export const AXES = {
  auto: "Automático",
  x: "Base – altura de x",
  cap: "Base – mayúsculas",
  full: "Descendente – ascendente",
};

export function axisRows(axis, metrics, char) {
  if (axis === "auto") axis = isCapital(char) ? "cap" : "x";
  if (axis === "cap") return [0, metrics.capHeight];
  if (axis === "full") return [metrics.descender, metrics.ascender];
  return [0, metrics.xHeight];
}

// The cell plus its mirror images. `h` mirrors left–right across the glyph's
// columns; `v` mirrors top–bottom across the rows [lo, hi).
export function mirrorKeys(k, { h = false, v = false, cols, rows: [lo, hi] = [0, 0] }) {
  const [c, r] = parseKey(k);
  const cs = h ? [c, cols - 1 - c] : [c];
  const rs = v ? [r, lo + hi - 1 - r] : [r];
  const out = new Set();
  for (const x of cs) for (const y of rs) out.add(key(x, y));
  return [...out];
}

export const translate = (cells, dc, dr) =>
  cells.map((k) => {
    const [c, r] = parseKey(k);
    return key(c + dc, r + dr);
  });

// Cells whose centre falls inside the rectangle (in cell units).
export function cellsInRect(cells, x0, y0, x1, y1) {
  const [ax, bx] = [Math.min(x0, x1), Math.max(x0, x1)];
  const [ay, by] = [Math.min(y0, y1), Math.max(y0, y1)];
  return cells.filter((k) => {
    const [c, r] = parseKey(k);
    return c + 0.5 >= ax && c + 0.5 <= bx && r + 0.5 >= ay && r + 0.5 <= by;
  });
}

// A "stroke": every cell connected to `start` through side neighbours,
// which is how stars join into a continuous line.
export function connectedCells(cells, start) {
  const set = new Set(cells);
  if (!set.has(start)) return [];
  const seen = new Set([start]);
  const queue = [start];
  while (queue.length) {
    const [c, r] = parseKey(queue.pop());
    for (const n of [key(c + 1, r), key(c - 1, r), key(c, r + 1), key(c, r - 1)]) {
      if (set.has(n) && !seen.has(n)) { seen.add(n); queue.push(n); }
    }
  }
  return [...seen];
}

// --- What travels with a selection of cells ---
// Moving, copying or deleting cells also takes the rounded corners and the
// pieces that belong to them: a corner on (or at the edge of) a selected
// cell, and a piece lying inside the selection's area.

const pointKey = (x, y) => {
  const f = (v) => String(Math.round(v * 1000) / 1000);
  return `${f(x)},${f(y)}`;
};

export function selectionExtras(glyph, selected) {
  const cells = [...selected].map(parseKey);
  if (!cells.length) return { corners: [], pieces: [] };
  const onCell = (x, y) => cells.some(([c, r]) => x >= c - 1e-9 && x <= c + 1 + 1e-9 && y >= r - 1e-9 && y <= r + 1 + 1e-9);
  const corners = Object.keys(glyph.corners ?? {}).filter((k) => onCell(...parseKey(k)));
  const minX = Math.min(...cells.map(([c]) => c)), maxX = Math.max(...cells.map(([c]) => c)) + 1;
  const minY = Math.min(...cells.map(([, r]) => r)), maxY = Math.max(...cells.map(([, r]) => r)) + 1;
  const inside = (x, y) => x >= minX - 1e-9 && x <= maxX + 1e-9 && y >= minY - 1e-9 && y <= maxY + 1e-9;
  const pieces = [];
  (glyph.pieces ?? []).forEach((p, i) => {
    const pts = p.points ?? [[p.x0, p.y0], [p.x1, p.y1]];
    if (pts.every(([x, y]) => inside(x, y)) && inside(p.x0, p.y0) && inside(p.x1, p.y1)) pieces.push(i);
  });
  return { corners, pieces };
}

export function translateCorner(k, dc, dr) {
  const [x, y] = parseKey(k);
  return pointKey(x + dc, y + dr);
}

export function translatePiece(p, dc, dr) {
  const q = { ...p, x0: p.x0 + dc, x1: p.x1 + dc, y0: p.y0 + dr, y1: p.y1 + dr };
  if (p.points) q.points = p.points.map(([x, y]) => [x + dc, y + dr]);
  return q;
}

// --- Rotating and flipping shapes ---
// `kind` is "cw" / "ccw" (a quarter turn, y up) or "h" / "v" (flip
// left–right / top–bottom). The shape turns around the middle of `box`
// ({ x0, y0, x1, y1 }, lattice points) and is shifted by whole cells, so
// grid points stay grid points. When that middle is off the grid, a tall
// box rounds one way and a wide one the other, so turning back and forth
// (or four times) lands exactly where it started.
// (`0 - x` rather than `-x`, so a 0 never turns into -0.)
const LINEAR = {
  cw: ([x, y]) => [y, 0 - x],
  ccw: ([x, y]) => [0 - y, x],
  h: ([x, y]) => [0 - x, y],
  v: ([x, y]) => [x, 0 - y],
};
export const TRANSFORM_KINDS = Object.keys(LINEAR);
export const flips = (kind) => kind === "h" || kind === "v";

export function transformMap(kind, { x0, y0, x1, y1 }) {
  const f = LINEAR[kind];
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const [mx, my] = f([cx, cy]);
  const snap = x1 - x0 < y1 - y0 ? Math.ceil : Math.floor;
  const dx = snap(cx - mx), dy = snap(cy - my);
  const point = (p) => {
    const [x, y] = f(p);
    return [x + dx, y + dy];
  };
  return { point, vector: f };
}

export function cellsBox(cells) {
  const pts = cells.map(parseKey);
  return {
    x0: Math.min(...pts.map(([c]) => c)), x1: Math.max(...pts.map(([c]) => c)) + 1,
    y0: Math.min(...pts.map(([, r]) => r)), y1: Math.max(...pts.map(([, r]) => r)) + 1,
  };
}

export function transformCells(cells, point) {
  return cells.map((k) => {
    const [c, r] = parseKey(k);
    const [ax, ay] = point([c, r]), [bx, by] = point([c + 1, r + 1]);
    return key(Math.min(ax, bx), Math.min(ay, by));
  });
}

export const transformCorner = (k, point) => pointKey(...point(parseKey(k)));

// A piece keeps its shape: its corner C and the opposite corner O move, and
// the box and `corner` are rebuilt from them (hand-moved nodes move too).
export function transformPiece(p, point) {
  const box = { bl: [p.x0, p.y0], br: [p.x1, p.y0], tl: [p.x0, p.y1], tr: [p.x1, p.y1] };
  const opposite = { bl: "tr", br: "tl", tl: "br", tr: "bl" };
  const corner = opposite[p.corner] ? p.corner : "bl";
  const [cx, cy] = point(box[corner]), [ox, oy] = point(box[opposite[corner]]);
  const q = {
    ...p,
    x0: Math.min(cx, ox), x1: Math.max(cx, ox), y0: Math.min(cy, oy), y1: Math.max(cy, oy),
    corner: (cy < oy ? "b" : "t") + (cx < ox ? "l" : "r"),
  };
  if (p.points) q.points = p.points.map(point);
  return q;
}

// Stretching a drawing from the box `from` to the box `to` ({ x0, y0, x1, y1 }
// in whole cells; `to` comes reversed when dragged past the opposite corner,
// which flips the drawing). Cells are resampled (each new cell takes the old
// cell under its centre), so any size works; points move proportionally.
export function resampleCells(cells, from, to) {
  const have = new Set(cells);
  const lo = (a, b) => Math.min(a, b), hi = (a, b) => Math.max(a, b);
  const out = [];
  for (let c = lo(to.x0, to.x1); c < hi(to.x0, to.x1); c++) {
    const u = (c + 0.5 - to.x0) / (to.x1 - to.x0);
    for (let r = lo(to.y0, to.y1); r < hi(to.y0, to.y1); r++) {
      const v = (r + 0.5 - to.y0) / (to.y1 - to.y0);
      const k = key(Math.floor(from.x0 + u * (from.x1 - from.x0)), Math.floor(from.y0 + v * (from.y1 - from.y0)));
      if (have.has(k)) out.push(key(c, r));
    }
  }
  return out;
}

// The point map of that stretch, on half cells.
export function stretchPoint(from, to) {
  const half = (n) => Math.round(n * 2) / 2 + 0;
  const fx = (to.x1 - to.x0) / (from.x1 - from.x0), fy = (to.y1 - to.y0) / (from.y1 - from.y0);
  return ([x, y]) => [half(to.x0 + (x - from.x0) * fx), half(to.y0 + (y - from.y0) * fy)];
}

// The piece stretched so that its box `from` ({ x0, y0, x1, y1 }, the piece's
// own) becomes `to`. `to` may come back reversed (a corner dragged past the
// opposite one), which flips the piece.
export function resizePiece(p, from, to) {
  const fx = (to.x1 - to.x0) / (from.x1 - from.x0), fy = (to.y1 - to.y0) / (from.y1 - from.y0);
  const q = transformPiece(p, ([x, y]) => [to.x0 + (x - from.x0) * fx, to.y0 + (y - from.y0) * fy]);
  if (fy < 0 && (p.shape === "star" || p.shape === "ngon")) q.flip = !p.flip;
  return q;
}

// How a box scales when its handle `id` ("t", "bl", "r"…) is dragged to
// (px, py): the opposite side stays at `fixed`, and a factor is negative only
// once the pointer crosses it. `keepRatio` applies to the corner handles.
export function boxScale(from, id, [px, py], keepRatio = false) {
  const left = id.includes("l"), bottom = id.includes("b");
  const moveX = left || id.includes("r"), moveY = bottom || id.includes("t");
  const fixed = [left ? from.x1 : from.x0, bottom ? from.y1 : from.y0];
  const factor = (at, fix, size, back) => {
    const dir = (Math.sign(at - fix) || (back ? -1 : 1)) * (back ? -1 : 1);
    return dir * Math.max(Math.abs(at - fix), 0.1) / (size || 1);
  };
  let fx = moveX ? factor(px, fixed[0], from.x1 - from.x0, left) : 1;
  let fy = moveY ? factor(py, fixed[1], from.y1 - from.y0, bottom) : 1;
  if (keepRatio && moveX && moveY) {
    const f = Math.max(Math.abs(fx), Math.abs(fy));
    fx = Math.sign(fx) * f; fy = Math.sign(fy) * f;
  }
  return { fixed, fx, fy };
}

// Alinear, as in Illustrator. Boxes are { x0, y0, x1, y1 }, y up; both
// functions give the [dx, dy] that moves each box.
const around = (boxes) => ({
  x0: Math.min(...boxes.map((b) => b.x0)), x1: Math.max(...boxes.map((b) => b.x1)),
  y0: Math.min(...boxes.map((b) => b.y0)), y1: Math.max(...boxes.map((b) => b.y1)),
});

// `kind`: "left", "centerX", "right", "top", "middle" or "bottom", against
// `to` (by default the box around them all).
export function alignOffsets(boxes, kind, to = around(boxes)) {
  return boxes.map((b) => {
    if (kind === "left") return [to.x0 - b.x0, 0];
    if (kind === "right") return [to.x1 - b.x1, 0];
    if (kind === "centerX") return [(to.x0 + to.x1 - b.x0 - b.x1) / 2, 0];
    if (kind === "bottom") return [0, to.y0 - b.y0];
    if (kind === "top") return [0, to.y1 - b.y1];
    return [0, (to.y0 + to.y1 - b.y0 - b.y1) / 2];
  });
}

// Equal gaps between neighbours along "x" or "y". The first and last stay
// put, or reach the ends of `to` when given.
export function distributeOffsets(boxes, axis, to = null) {
  const lo = `${axis}0`, hi = `${axis}1`;
  const offsets = boxes.map(() => [0, 0]);
  if (boxes.length < (to ? 2 : 3)) return offsets;
  const order = boxes.map((_, i) => i).sort((a, b) => boxes[a][lo] + boxes[a][hi] - boxes[b][lo] - boxes[b][hi]);
  const start = to ? to[lo] : boxes[order[0]][lo];
  const end = to ? to[hi] : boxes[order.at(-1)][hi];
  const gap = (end - start - boxes.reduce((sum, b) => sum + b[hi] - b[lo], 0)) / (boxes.length - 1);
  let at = start;
  for (const i of order) {
    offsets[i][axis === "x" ? 0 : 1] = at - boxes[i][lo];
    at += boxes[i][hi] - boxes[i][lo] + gap;
  }
  return offsets;
}

// Outline contours (see nodes.js). A flip turns a contour around, so it is
// reversed to keep the ink on the same side of the path.
export function transformContour(contour, { point, vector }, reverse = false) {
  let nodes = contour.nodes.map((n) => {
    const [x, y] = point([n.x, n.y]);
    return { x, y, in: n.in && vector(n.in), out: n.out && vector(n.out) };
  });
  if (reverse) nodes = nodes.reverse().map((n) => ({ ...n, in: n.out, out: n.in }));
  return { ...contour, nodes };
}

export function outlineBox(contours) {
  const xs = contours.flatMap((c) => c.nodes.map((n) => n.x));
  const ys = contours.flatMap((c) => c.nodes.map((n) => n.y));
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
}
