// "Piezas": geometric pieces placed over the square grid, which add ink or
// cut it away. Each piece fills a rectangle between two lattice points and
// is one of:
//   tri      – right triangle with its right angle at `corner` (diagonals)
//   quarter  – quarter ellipse centred at `corner` (bowls, round arms)
//   spandrel – the bit between `corner` and a quarter ellipse centred at the
//              opposite corner (cutting it rounds a corner with any radii)
//   poly     – any polygon joining grid points, kept in `points`
//   ellipse  – the ellipse inscribed in the box (round dots and counters)
//   pill     – a capsule: the box with its short ends fully round (slits
//              and rounded strokes, like the counters of a bubbly display
//              face); `corner` means nothing for these two
//   star     – a star with `n` points (3–12) and inner radius `inner` (a
//              fraction of the outer one), stretched to fill the box
//   ngon     – a regular polygon with `n` sides (5–12) filling the box
//              (`flip` points them down; `corner` means nothing for these)
// `corner` is "bl", "br", "tl" or "tr" (y up); `mode` is "add" or "cut".
// Pieces apply in order on top of the drawn cells.
//
// Booleans with curves are done with Clipper on finely flattened outlines
// (robust with the many coinciding edges of a grid), then every run of
// points that came from one source curve is turned back into that exact
// curve, so the result keeps real Bézier curves.

import ClipperLib from "./vendor/clipper.js";
import { squareContours, MAX_RADIUS, snapRadius } from "./outline.js";

export const PIECE_SHAPES = { tri: "Triángulo", quarter: "Cuarto de elipse", spandrel: "Esquina curva", ellipse: "Elipse", pill: "Cápsula", rect: "Cuadrado", ring: "Anillo", arc: "Arco", poly: "Polígono", star: "Estrella", ngon: "Polígono regular" };

// Ring and arc thickness: the inner radius as a share of the outer one.
export const RING_DEFAULT = { inner: 0.6 };
export const STAR_DEFAULT = { n: 5, inner: 0.4 };
export const NGON_DEFAULT = { n: 6 };
export const STAR_POINTS = [3, 12], NGON_SIDES = [5, 12], STAR_INNER = [0.1, 0.9];
const clampInt = (v, [lo, hi], d) => Number.isFinite(+v) ? Math.min(hi, Math.max(lo, Math.round(+v))) : d;

const CUT_GROW = 0.05;     // see fillet()
const SCALE = 1e5;          // Clipper works in integers: 1 cell = 100 000
const STEP = 0.05;          // flattening step along curves, in cells
const K = 0.5522847498;     // cubic approximation of a quarter circle/ellipse

const corners = ({ x0, y0, x1, y1 }) => ({ bl: [x0, y0], br: [x1, y0], tl: [x0, y1], tr: [x1, y1] });
const OPPOSITE = { bl: "tr", br: "tl", tl: "br", tr: "bl" };

// A triangle whose nodes were moved by hand keeps them in `points`
// ([[x, y] × 3]); a polygon keeps three or more. Its box just wraps them.
const validPoints = (pts, any = false) =>
  Array.isArray(pts) && (any ? pts.length >= 3 : pts.length === 3) && pts.every((q) => Array.isArray(q) && q.length === 2 && q.every(Number.isFinite));

// Twice the signed area of a polygon.
export const polygonArea = (pts) => pts.reduce((a, [x, y], i) => {
  const [nx, ny] = pts[(i + 1) % pts.length];
  return a + x * ny - nx * y;
}, 0);

export function normalizePiece(p) {
  const shape = PIECE_SHAPES[p.shape] ? p.shape : "tri";
  const out = {
    x0: Math.min(p.x0, p.x1), y0: Math.min(p.y0, p.y1),
    x1: Math.max(p.x0, p.x1), y1: Math.max(p.y0, p.y1),
    corner: OPPOSITE[p.corner] ? p.corner : "bl",
    shape,
    mode: p.mode === "cut" ? "cut" : "add",
  };
  if ((shape === "tri" && validPoints(p.points)) || (shape === "poly" && validPoints(p.points, true))) {
    out.points = p.points.map(([x, y]) => [x, y]);
    const xs = out.points.map((q) => q[0]), ys = out.points.map((q) => q[1]);
    Object.assign(out, { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) });
  }
  if (shape === "ring" || shape === "arc") {
    const r = Number.isFinite(+p.inner) ? +p.inner : RING_DEFAULT.inner;
    out.inner = Math.min(STAR_INNER[1], Math.max(STAR_INNER[0], r));
  }
  if (shape === "star") {
    out.n = clampInt(p.n, STAR_POINTS, STAR_DEFAULT.n);
    const r = Number.isFinite(+p.inner) ? +p.inner : STAR_DEFAULT.inner;
    out.inner = Math.min(STAR_INNER[1], Math.max(STAR_INNER[0], r));
  }
  if (shape === "ngon") out.n = clampInt(p.n, NGON_SIDES, NGON_DEFAULT.n);
  if ((shape === "star" || shape === "ngon") && p.flip) out.flip = true;
  return out;
}

// Nodes that can be dragged: the three corners of a triangle; for curved
// pieces the corner C and both ends of the arc (A moves sideways, B up and
// down).
export function pieceHandles(piece) {
  const p = normalizePiece(piece);
  if (p.shape === "tri") return trianglePoints(p).map(([x, y], i) => ({ id: i, x, y }));
  if (p.shape === "poly") return (p.points ?? []).map(([x, y], i) => ({ id: i, x, y }));
  const box = corners(p);
  const C = box[p.corner], O = box[OPPOSITE[p.corner]];
  return [{ id: "C", x: C[0], y: C[1] }, { id: "A", x: O[0], y: C[1] }, { id: "B", x: C[0], y: O[1] }];
}

function trianglePoints(p) {
  if (p.points) return p.points;
  const box = corners(p);
  const C = box[p.corner], O = box[OPPOSITE[p.corner]];
  return [C, [O[0], C[1]], [C[0], O[1]]];
}

// A diagonal piece covers its box (around its three nodes) on the corner
// C's side of the diagonal A–B. Untouched, that is the right triangle C A B;
// with a node moved it still reaches the box edges, so moving an end of a
// diagonal never leaves a sliver of the edge behind.
export function diagonalPolygon([C, A, B]) {
  const xs = [C[0], A[0], B[0]], ys = [C[1], A[1], B[1]];
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const side = (P) => (B[0] - A[0]) * (P[1] - A[1]) - (B[1] - A[1]) * (P[0] - A[0]);
  const sign = Math.sign(side(C));
  const rect = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  const out = [];
  rect.forEach((P, i) => {
    const Q = rect[(i + 1) % 4];
    const sp = side(P) * sign, sq = side(Q) * sign;
    if (sp >= -1e-12) out.push(P);
    if ((sp > 1e-12 && sq < -1e-12) || (sp < -1e-12 && sq > 1e-12)) {
      const t = sp / (sp - sq);
      out.push([P[0] + (Q[0] - P[0]) * t, P[1] + (Q[1] - P[1]) * t]);
    }
  });
  return out;
}

// The piece with node `id` moved to (x, y). Returns null if the move would
// flatten it.
export function movePieceHandle(piece, id, [x, y]) {
  const p = normalizePiece(piece);
  if (p.shape === "poly") {
    if (!p.points) return null;
    const points = p.points.map((q) => [...q]);
    points[id] = [x, y];
    if (Math.abs(polygonArea(points)) < 1e-9) return null;
    return normalizePiece({ ...p, points });
  }
  if (p.shape === "tri") {
    const points = trianglePoints(p).map((q) => [...q]);
    points[id] = [x, y];
    const [[cx, cy], [ax, ay], [bx, by]] = points;
    if (Math.abs((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)) < 1e-9) return null;
    return normalizePiece({ ...p, points });
  }
  const box = corners(p);
  let C = box[p.corner], O = box[OPPOSITE[p.corner]];
  if (id === "C") C = [x, y];
  if (id === "A") O = [x, O[1]];
  if (id === "B") O = [O[0], y];
  if (C[0] === O[0] || C[1] === O[1]) return null;
  return normalizePiece({
    ...p, x0: C[0], y0: C[1], x1: O[0], y1: O[1],
    corner: (C[1] < O[1] ? "b" : "t") + (C[0] < O[0] ? "l" : "r"),
  });
}

// The piece outline as commands, in cells (y up).
export function pieceContour(piece) {
  const p = normalizePiece(piece);
  const box = corners(p);
  const C = box[p.corner], O = box[OPPOSITE[p.corner]];
  // The two other corners: A shares C's y, B shares C's x.
  const A = [O[0], C[1]], B = [C[0], O[1]];
  const M = (pt) => ({ type: "M", x: pt[0], y: pt[1] });
  const L = (pt) => ({ type: "L", x: pt[0], y: pt[1] });
  if (p.shape === "poly") {
    const pts = p.points ?? [];
    if (pts.length < 3) return [M([p.x0, p.y0]), { type: "Z" }];
    return [M(pts[0]), ...pts.slice(1).map(L), { type: "Z" }];
  }
  // Quarter ellipse from P0 to P3 around `center`.
  const arc = (center, P0, P3) => ({
    type: "C",
    x1: P0[0] + K * (P3[0] - center[0]), y1: P0[1] + K * (P3[1] - center[1]),
    x2: P3[0] + K * (P0[0] - center[0]), y2: P3[1] + K * (P0[1] - center[1]),
    x: P3[0], y: P3[1],
  });
  if (p.shape === "tri") {
    const poly = diagonalPolygon(trianglePoints(p));
    return [M(poly[0]), ...poly.slice(1).map(L), { type: "Z" }];
  }
  if (p.shape === "quarter") return [M(C), L(A), arc(C, A, B), { type: "Z" }];
  if (p.shape === "rect") return [M([p.x0, p.y0]), L([p.x1, p.y0]), L([p.x1, p.y1]), L([p.x0, p.y1]), { type: "Z" }];
  if (p.shape === "ring") return roundBox(p, M, L, arc);
  if (p.shape === "arc") {
    // A quarter of a ring around C: outer arc from A to B, back along the inner one.
    const at = (P) => [C[0] + (P[0] - C[0]) * p.inner, C[1] + (P[1] - C[1]) * p.inner];
    const Ai = at(A), Bi = at(B);
    return [M(A), arc(C, A, B), L(Bi), arc(C, Bi, Ai), { type: "Z" }];
  }
  if (p.shape === "ellipse" || p.shape === "pill") return roundBox(p, M, L, arc);
  if (p.shape === "star" || p.shape === "ngon") return regularPoints(p).map((q, i) => (i ? L(q) : M(q))).concat({ type: "Z" });
  return [M(C), L(A), arc(O, A, B), { type: "Z" }]; // spandrel
}

// All the contours of a piece: a ring also has its hole, running the other
// way round so that a nonzero fill leaves it empty.
export function pieceContours(piece) {
  const p = normalizePiece(piece);
  const outer = pieceContour(p);
  if (p.shape !== "ring") return [outer];
  const w = p.x1 - p.x0, h = p.y1 - p.y0, k = (1 - p.inner) / 2;
  const hole = pieceContour({ ...p, shape: "ellipse", x0: p.x0 + w * k, x1: p.x1 - w * k, y0: p.y0 + h * k, y1: p.y1 - h * k });
  return [outer, reverseCommands(hole)];
}

function reverseCommands(cmds) {
  const pts = cmds.filter((c) => c.type !== "Z");
  const out = [{ type: "M", x: pts[pts.length - 1].x, y: pts[pts.length - 1].y }];
  for (let i = pts.length - 1; i > 0; i--) {
    const c = pts[i], to = pts[i - 1];
    out.push(c.type === "C"
      ? { type: "C", x1: c.x2, y1: c.y2, x2: c.x1, y2: c.y1, x: to.x, y: to.y }
      : { type: "L", x: to.x, y: to.y });
  }
  out.push({ type: "Z" });
  return out;
}

// Vertices (counter-clockwise, y up) of a star or regular polygon with a tip
// pointing up, stretched so that it exactly fills the box.
function regularPoints({ x0, y0, x1, y1, shape, n, inner, flip }) {
  const raw = [];
  const count = shape === "star" ? 2 * n : n;
  for (let i = 0; i < count; i++) {
    const a = Math.PI / 2 + (2 * Math.PI * i) / count;
    const r = shape === "star" && i % 2 ? inner : 1;
    raw.push([r * Math.cos(a), (flip ? -1 : 1) * r * Math.sin(a)]);
  }
  const xs = raw.map((q) => q[0]), ys = raw.map((q) => q[1]);
  const [lx, hx, ly, hy] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return raw.map(([x, y]) => [x0 + ((x - lx) / (hx - lx)) * (x1 - x0), y0 + ((y - ly) / (hy - ly)) * (y1 - y0)]);
}

// An ellipse filling the box, or a capsule: the box with half circles on
// its short sides (a circle when the box is square). Counter-clockwise from
// the bottom, whatever the piece's corner, so turning one changes nothing.
function roundBox({ x0, y0, x1, y1, shape }, M, L, arc) {
  const w = x1 - x0, h = y1 - y0;
  // Ellipse: radii are the half sizes; capsule: half the short side.
  const r = shape === "pill" ? Math.min(w, h) / 2 : null;
  const rx = r ?? w / 2, ry = r ?? h / 2;
  // Centres of the four corner arcs and where their straight sides start.
  const L0 = x0 + rx, R0 = x1 - rx, B0 = y0 + ry, T0 = y1 - ry;
  const cmds = [M([L0, y0])];
  const side = (from, to) => { if (Math.hypot(to[0] - from[0], to[1] - from[1]) > 1e-12) cmds.push(L(to)); };
  side([L0, y0], [R0, y0]);
  cmds.push(arc([R0, B0], [R0, y0], [x1, B0]));
  side([x1, B0], [x1, T0]);
  cmds.push(arc([R0, T0], [x1, T0], [R0, y1]));
  side([R0, y1], [L0, y1]);
  cmds.push(arc([L0, T0], [L0, y1], [x0, T0]));
  side([x0, T0], [x0, B0]);
  cmds.push(arc([L0, B0], [x0, B0], [L0, y0]));
  cmds.push({ type: "Z" });
  return cmds;
}

// Square-grid glyph: drawn cells plus pieces, as a filled shape or, with
// `stroke`, as an outline. With pieces, corners are rounded at the end, on
// the final shape, so diagonal corners can be rounded too and a rounding
// never sits where a piece has moved the outline.
export function squareGlyphContours(cells, { rounding = 0, corners: cornerRadii = {}, stroke = 0, pieces = [] }) {
  if (!pieces.length) return squareContours(cells, { rounding, corners: cornerRadii, stroke });
  const { book, shape: raw } = buildShape(cells, pieces, cornerRadii);
  // As an outline, cells touching at a corner stay apart (like without pieces).
  let shape = roundCorners(book, raw, findCorners(book, raw), rounding / 2, cornerRadii, stroke === 0).shape;
  if (stroke > 0) {
    // As an outline: the shape minus a copy inset by the stroke.
    const off = new ClipperLib.ClipperOffset(2, 0.001 * SCALE);
    off.AddPaths(shape, ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon);
    const inset = new ClipperLib.Paths();
    off.Execute(inset, -stroke * SCALE);
    shape = clipperOp(ClipperLib.ClipType.ctDifference, shape, inset);
  }
  return shape.map((path) => book.refit(path));
}

// Corners of a glyph with pieces (where two straight edges meet), for the
// corner tool: { key, x, y, turn } with turn 1 outer, 3 inner. `radii`
// holds the radius each one really gets.
export function pieceGlyphCorners(cells, { rounding = 0, corners: cornerRadii = {}, pieces = [] }) {
  const { book, shape, hidden } = buildShape(cells, pieces, cornerRadii);
  const { radii, corners } = roundCorners(book, shape, findCorners(book, shape), rounding / 2, cornerRadii);
  return [
    ...corners.map((c, i) => ({ key: c.key, x: c.x, y: c.y, turn: c.turn, din: c.a, dout: c.b, radius: radii[i] })),
    ...hidden,
  ];
}

function buildShape(cells, pieces, cornerRadii = {}) {
  const book = new CurveBook();
  return { book, ...piecesOn(book, book.paths(squareContours(cells, { rounding: 0 })), pieces, cornerRadii) };
}

// Pieces on top of a drawing. Corners are rounded on the final shape, but a
// rounded corner of a piece that the union swallows (two figures pushed
// together, so the point ends up on a straight edge) would lose its
// rounding: those pieces are rounded on their own before they are joined,
// as in Illustrator. `hidden` lists those corners, for the corner tool.
function piecesOn(book, base, pieces, cornerRadii) {
  const shape = applyPieces(book, base, pieces);
  const swallowed = swallowedCorners(book, shape, cornerRadii);
  if (!swallowed.size) return { shape, hidden: [] };
  const hidden = new Map();
  const own = (clip) => roundOnly(book, clip, swallowed, cornerRadii, hidden);
  return { shape: applyPieces(book, base, pieces, own), hidden: [...hidden.values()] };
}

// Keys of the rounded corners (radius > 0) that are not corners of `shape`.
function swallowedCorners(book, shape, cornerRadii) {
  const rounded = Object.keys(cornerRadii).filter((k) => cornerRadii[k] === "max" || +cornerRadii[k] > 0);
  if (!rounded.length) return new Set();
  const present = new Set(findCorners(book, shape).map((c) => c.key));
  return new Set(rounded.filter((k) => !present.has(k)));
}

// `shape` with only the corners at `keys` rounded; adds them to `hidden`.
function roundOnly(book, shape, keys, cornerRadii, hidden) {
  const found = findCorners(book, shape).filter((c) => keys.has(c.key));
  if (!found.length) return shape;
  const { shape: done, radii, corners } = roundCorners(book, shape, found, 0, cornerRadii);
  corners.forEach((c, i) => hidden.set(c.key, { key: c.key, x: c.x, y: c.y, turn: c.turn, din: c.a, dout: c.b, radius: radii[i] }));
  return done;
}

// Separate shapes (objects: an outer contour with its holes) keep their own
// rounded corners, like live corners in Illustrator: each one is rounded on
// its own and only then joined, so a shape drawn over another never changes
// the other's rounding. Only the pathfinder makes them one shape.
// `corners` lists every object's corners with the radius it really gets,
// except those buried inside another object, where a rounding is not seen.
function roundObjects(book, objects, base, cornerRadii) {
  const parts = objects.map((obj) => roundCorners(book, obj, findCorners(book, obj), base, cornerRadii));
  const corners = [];
  parts.forEach(({ radii, corners: found }, i) => {
    const others = objects.filter((_, j) => j !== i).flat();
    found.forEach((c, k) => {
      if (!buried(others, c)) corners.push({ key: c.key, x: c.x, y: c.y, turn: c.turn, din: c.a, dout: c.b, radius: radii[k] });
    });
  });
  return { shape: unionPaths(parts.flatMap((p) => p.shape)), corners };
}

// True if the point is strictly inside the ink of `paths` (nonzero).
function buried(paths, { x, y }) {
  const pt = { X: Math.round(x * SCALE), Y: Math.round(y * SCALE) };
  let w = 0;
  for (const p of paths) {
    const at = ClipperLib.Clipper.PointInPolygon(pt, p);
    if (at === -1) return false; // on an edge: still part of the outline
    if (at === 1) w += ClipperLib.Clipper.Orientation(p) ? 1 : -1;
  }
  return w !== 0;
}

const objectPaths = (book, contours) =>
  contourObjects(contours).map((obj) => unionPaths(book.paths(obj.map((ci) => contours[ci]))));

// Any grid drawing (like the stars of the circle grid) with pieces on top,
// cleaned of overlaps, curves kept. `corners` rounds the corners the pieces
// make (radius per corner key), as the corner tool does on squares.
export function contoursWithPieces(contours, pieces, { corners: cornerRadii = {} } = {}) {
  const book = new CurveBook();
  let { shape } = piecesOn(book, unionPaths(book.paths(contours)), pieces, cornerRadii);
  if (Object.keys(cornerRadii).length) shape = roundCorners(book, shape, findCorners(book, shape), 0, cornerRadii).shape;
  return shape.map((path) => book.refit(path));
}

function applyPieces(book, shape, pieces, own = (clip) => clip) {
  for (const piece of pieces) {
    const parts = pieceContours(piece);
    let clip = (parts.length > 1 ? unionPaths(book.paths(parts)) : orient(book.paths(parts))).filter((q) => Math.abs(ClipperLib.Clipper.Area(q)) > 1);
    if (!clip.length) continue;
    clip = own(clip);
    shape = clipperOp(piece.mode === "cut" ? ClipperLib.ClipType.ctDifference : ClipperLib.ClipType.ctUnion, shape, clip);
  }
  return shape;
}

// Corner positions are keyed like lattice points ("3,14"), with up to three
// decimals for corners that pieces put between grid points.
export const cornerKey = (x, y) => {
  const f = (v) => String(Math.round(v * 1000) / 1000);
  return `${f(x)},${f(y)}`;
};

// Vertices of the shape where two edges meet at an angle. Edges may be
// curves (a bowl meeting a stem, two arcs meeting in a point): those corners
// are `curved`, and their directions are the curves' tangents there.
function findCorners(book, shape) {
  const found = [];
  shape.forEach((path, pi) => {
    const n = path.length;
    const edges = path.map((P, i) => book.edgeCurve(P, path[(i + 1) % n]));
    for (let i = 0; i < n; i++) {
      const P = path[(i - 1 + n) % n], V = path[i], Q = path[(i + 1) % n];
      const ein = edges[(i - 1 + n) % n], eout = edges[i];
      const curved = !!(ein || eout);
      const dirIn = ein ? book.tangent(ein, "end") : unit(V.X - P.X, V.Y - P.Y);
      const dirOut = eout ? book.tangent(eout, "start") : unit(Q.X - V.X, Q.Y - V.Y);
      if (!dirIn || !dirOut) continue;
      const [ax, ay] = dirIn, [bx, by] = dirOut;
      const dot = ax * bx + ay * by;
      let cross = ax * by - ay * bx;
      if (Math.abs(cross) < (curved ? 5e-3 : 1e-3)) {
        if (dot > 0) continue; // straight on
        // A cusp (the edges turn right back): look further along them.
        cross = curved ? cuspTurn(path, i) : cross;
        if (!cross) continue;
      }
      const x = V.X / SCALE, y = V.Y / SCALE;
      found.push({
        path: pi, index: i, x, y, key: cornerKey(x, y), curved,
        // Ink is on the left of every path, so a left turn is an outer corner.
        turn: cross > 0 ? 1 : 3,
        a: dirIn, b: dirOut,
        la: Math.hypot(V.X - P.X, V.Y - P.Y) / SCALE, lb: Math.hypot(Q.X - V.X, Q.Y - V.Y) / SCALE,
        // Neighbouring corners on the same edges share their length.
        prevCorner: !ein && !book.edgeCurve(path[(i - 2 + n) % n], P), nextCorner: !eout && !book.edgeCurve(Q, path[(i + 2) % n]),
      });
    }
  });
  return found;
}

const unit = (x, y) => {
  const l = Math.hypot(x, y);
  return l ? [x / l, y / l] : null;
};

// Which way a cusp turns, from points a little way along both edges.
function cuspTurn(path, i) {
  const n = path.length, V = path[i];
  let back = null, fwd = null;
  for (let k = 1; k < n; k++) {
    const P = path[(i - k + n) % n], Q = path[(i + k) % n];
    if (!back && Math.hypot(P.X - V.X, P.Y - V.Y) > 0.1 * SCALE) back = P;
    if (!fwd && Math.hypot(Q.X - V.X, Q.Y - V.Y) > 0.1 * SCALE) fwd = Q;
    if (back && fwd) break;
  }
  if (!back || !fwd) return 0;
  const c = (V.X - back.X) * (fwd.Y - V.Y) - (V.Y - back.Y) * (fwd.X - V.X);
  return Math.abs(c) > 1 ? c : 0;
}

// Rounds corners with fillets: an outer corner loses the bit between the
// corner and the arc, an inner one gains it. A radius is shrunk until that
// bit is all ink (outer) or all empty (inner), so it never eats a counter or
// fills another part of the letter.
function roundCorners(book, shape, found, base, wanted, join = true) {
  const want = found.map((c) => {
    const w = wanted[c.key];
    const r = w === undefined ? base : w === "max" ? MAX_RADIUS : +w || 0;
    return Math.min(Math.max(r, 0), MAX_RADIUS);
  });
  if (join) found = joinTouchingCorners(shape, found, want);
  // Distance from the corner to where the arc starts, per unit of radius.
  const per = found.map((c) => {
    if (c.curved) return 1; // its radius is the arc's own (see curvedFillet)
    const cos = Math.min(1, Math.max(-1, c.a[0] * c.b[0] + c.a[1] * c.b[1]));
    return Math.tan(Math.acos(cos) / 2);
  });
  let d = want.map((r, i) => r * per[i]);
  // Never past the edges; corners on the same edge share it.
  found.forEach((c, i) => {
    if (c.curved) return;
    d[i] = Math.min(d[i], c.prevCorner ? Infinity : c.la, c.nextCorner ? Infinity : c.lb);
  });
  const byPos = new Map(found.map((c, i) => [`${c.path}:${c.index}`, i]));
  for (let pass = 0; pass < 2; pass++) {
    found.forEach((c, i) => {
      const j = byPos.get(c.next ?? `${c.path}:${(c.index + 1) % shape[c.path].length}`);
      if (j === undefined || c.curved || found[j].curved) return;
      const L = c.lb;
      if (d[i] + d[j] <= L + 1e-9) return;
      if (d[i] >= L / 2 && d[j] >= L / 2) d[i] = d[j] = L / 2;
      else if (d[i] > d[j]) d[i] = L - d[j];
      else d[j] = L - d[i];
    });
  }
  const radii = d.map((dist, i) => (per[i] > 1e-9 ? dist / per[i] : 0));

  const outer = [], inner = [];
  const cornerAt = new Set(found.map((c) => `${c.path}:${c.index}`));
  const make = (c, r, per, grow = 0) => (c.curved ? curvedFillet(shape, c, r, cornerAt) : fillet(c, r, per, grow));
  found.forEach((c, i) => {
    if (radii[i] < 1e-6) return;
    const fits = (r) => {
      const cmds = make(c, r, per[i]);
      if (!cmds) return false;
      const region = orient(book.paths([cmds]));
      const test = c.turn === 1
        ? clipperOp(ClipperLib.ClipType.ctDifference, region, shape)
        : clipperOp(ClipperLib.ClipType.ctIntersection, region, shape);
      return test.reduce((sum, p) => sum + Math.abs(ClipperLib.Clipper.Area(p)), 0) < 1e-9 * SCALE * SCALE;
    };
    if (!fits(radii[i])) {
      let lo = 0, hi = radii[i];
      for (let k = 0; k < 16; k++) {
        const mid = (lo + hi) / 2;
        if (fits(mid)) lo = mid; else hi = mid;
      }
      // A hair short of touching, so a wall never ends at zero thickness.
      radii[i] = Math.max(0, lo - 0.01);
    }
    if (wanted[c.key] !== undefined) radii[i] = snapRadius(radii[i]);
    if (radii[i] < 1e-6) return;
    const cmds = make(c, radii[i], per[i], CUT_GROW);
    if (!cmds) { radii[i] = 0; return; }
    (c.turn === 1 ? outer : inner).push(...orient(book.paths([cmds])));
  });
  let rounded = shape;
  if (outer.length) rounded = clipperOp(ClipperLib.ClipType.ctDifference, rounded, outer);
  if (inner.length) rounded = clipperOp(ClipperLib.ClipType.ctUnion, rounded, inner);
  return { shape: rounded, radii, corners: found };
}

// Two cells touching only at a corner leave two outer corners on the same
// point, facing opposite ways. When that point is rounded they are joined
// instead: the outline runs from one cell into the other, turning into two
// inner corners whose fillets make a neck between the cells (as on squares
// without pieces). Each new corner keeps its incoming edge and takes the
// other one's outgoing edge.
function joinTouchingCorners(shape, found, want) {
  const out = found.slice();
  const opposite = (u, v) => Math.abs(u[0] + v[0]) < 1e-6 && Math.abs(u[1] + v[1]) < 1e-6;
  const nextOf = (c) => `${c.path}:${(c.index + 1) % shape[c.path].length}`;
  for (let i = 0; i < found.length; i++) {
    const c = found[i];
    if (c.turn !== 1 || want[i] <= 0 || out[i] !== c) continue;
    for (let j = i + 1; j < found.length; j++) {
      const d = found[j];
      if (d.turn !== 1 || d.key !== c.key || out[j] !== d || !opposite(c.a, d.a) || !opposite(c.b, d.b)) continue;
      out[i] = { ...c, turn: 3, b: d.b, lb: d.lb, nextCorner: d.nextCorner, next: nextOf(d) };
      out[j] = { ...d, turn: 3, b: c.b, lb: c.lb, nextCorner: c.nextCorner, next: nextOf(c) };
      break;
    }
  }
  return out;
}

// The bit between a corner and its fillet arc of radius r, as a contour.
// `grow` pushes the corner point away from the bit (out of an outer corner,
// into the ink behind an inner one) by that many cells, so the edges that
// close the bit never run along the letter's own edges: cutting it out (or
// adding it) then can't leave a hairline spike there.
function fillet(c, r, per, grow = 0) {
  const d = r * per;
  const V = [c.x, c.y];
  const tip = [...V];
  if (grow) {
    const out = unit(c.a[0] - c.b[0], c.a[1] - c.b[1]);
    if (out) { tip[0] += grow * out[0]; tip[1] += grow * out[1]; }
  }
  const T1 = [V[0] - d * c.a[0], V[1] - d * c.a[1]];
  const T2 = [V[0] + d * c.b[0], V[1] + d * c.b[1]];
  const turn = Math.acos(Math.min(1, Math.max(-1, c.a[0] * c.b[0] + c.a[1] * c.b[1])));
  // One cubic per half of the arc keeps it accurate for sharp corners.
  const side = c.turn === 1 ? 1 : -1;
  const center = [T1[0] - side * c.a[1] * r, T1[1] + side * c.a[0] * r];
  const angle = (p) => Math.atan2(p[1] - center[1], p[0] - center[0]);
  const a0 = angle(T1);
  const sweep = side * turn;
  const cmds = [{ type: "M", x: tip[0], y: tip[1] }, { type: "L", x: T1[0], y: T1[1] }];
  const parts = turn > Math.PI / 2 ? 2 : 1;
  for (let k = 0; k < parts; k++) {
    const s0 = a0 + (sweep * k) / parts, s1 = a0 + (sweep * (k + 1)) / parts;
    const kk = (4 / 3) * Math.tan((s1 - s0) / 4) * r;
    const p0 = [center[0] + r * Math.cos(s0), center[1] + r * Math.sin(s0)];
    const p3 = [center[0] + r * Math.cos(s1), center[1] + r * Math.sin(s1)];
    cmds.push({
      type: "C",
      x1: p0[0] - kk * Math.sin(s0), y1: p0[1] + kk * Math.cos(s0),
      x2: p3[0] + kk * Math.sin(s1), y2: p3[1] - kk * Math.cos(s1),
      x: k === parts - 1 ? T2[0] : p3[0], y: k === parts - 1 ? T2[1] : p3[1],
    });
  }
  cmds.push({ type: "Z" });
  return cmds;
}

// The same bit for a corner with a curve on one side or both: the arc of
// radius r tangent to both edges, found where their offset lines (r to the
// ink side for an outer corner, to the other for an inner one) cross. The
// two edges are followed along the flattened outline up to the next corner.
// Returns null if no such arc exists.
function curvedFillet(shape, c, r, cornerAt) {
  const path = shape[c.path], n = path.length;
  const reach = 6 * r + 1;
  const chain = (dir) => {
    const pts = [{ x: c.x, y: c.y }];
    let len = 0;
    for (let k = 1; k < n; k++) {
      const j = (c.index + dir * k + n * k) % n;
      const q = { x: path[j].X / SCALE, y: path[j].Y / SCALE };
      const last = pts[pts.length - 1];
      len += Math.hypot(q.x - last.x, q.y - last.y);
      pts.push(q);
      if (len > reach || cornerAt.has(`${c.path}:${j}`)) break;
    }
    return pts;
  };
  const back = chain(-1), fwd = chain(1);
  const side = c.turn === 1 ? 1 : -1;
  // Offset segments of a chain, each with its own normal (to the left of travel).
  const offsets = (pts, forward) => pts.slice(1).map((q, k) => {
    const p = pts[k];
    const [dx, dy] = forward ? [q.x - p.x, q.y - p.y] : [p.x - q.x, p.y - q.y];
    const l = Math.hypot(dx, dy) || 1;
    const nx = (-dy / l) * side * r, ny = (dx / l) * side * r;
    return { p, q, nx, ny, a: { x: p.x + nx, y: p.y + ny }, b: { x: q.x + nx, y: q.y + ny } };
  });
  const A = offsets(back, false), B = offsets(fwd, true);
  let best = null;
  for (let ia = 0; ia < A.length; ia++) for (let ib = 0; ib < B.length; ib++) {
    const hit = crossSegments(A[ia], B[ib]);
    if (!hit) continue;
    const dist = Math.hypot(hit.x - c.x, hit.y - c.y);
    if (!best || dist < best.dist) best = { ...hit, dist, ia, ib };
  }
  if (!best) return null;
  const sa = A[best.ia], sb = B[best.ib];
  const T1 = { x: best.x - sa.nx, y: best.y - sa.ny }, T2 = { x: best.x - sb.nx, y: best.y - sb.ny };
  const center = { x: best.x, y: best.y };
  // From V back to T1 along the outline, then the arc, then on to T2.
  const cmds = [];
  cmds.push({ type: "M", x: T1.x, y: T1.y });
  for (let k = best.ia - 1; k >= 0; k--) cmds.push({ type: "L", x: back[k + 1].x, y: back[k + 1].y });
  cmds.push({ type: "L", x: c.x, y: c.y });
  for (let k = 1; k <= best.ib; k++) cmds.push({ type: "L", x: fwd[k].x, y: fwd[k].y });
  cmds.push({ type: "L", x: T2.x, y: T2.y });
  // The arc from T2 back to T1, through the side facing the corner.
  const a2 = Math.atan2(T2.y - center.y, T2.x - center.x), a1 = Math.atan2(T1.y - center.y, T1.x - center.x);
  let sweep = a1 - a2;
  while (sweep > Math.PI) sweep -= 2 * Math.PI;
  while (sweep <= -Math.PI) sweep += 2 * Math.PI;
  const toward = Math.atan2(c.y - center.y, c.x - center.x);
  const facing = (s) => {
    const m = a2 + s / 2;
    return Math.cos(m - toward);
  };
  const other = sweep > 0 ? sweep - 2 * Math.PI : sweep + 2 * Math.PI;
  if (facing(other) > facing(sweep)) sweep = other;
  const parts = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2)));
  for (let k = 0; k < parts; k++) {
    const s0 = a2 + (sweep * k) / parts, s1 = a2 + (sweep * (k + 1)) / parts;
    const kk = (4 / 3) * Math.tan((s1 - s0) / 4) * r;
    const p0 = [center.x + r * Math.cos(s0), center.y + r * Math.sin(s0)];
    const p3 = [center.x + r * Math.cos(s1), center.y + r * Math.sin(s1)];
    cmds.push({
      type: "C",
      x1: p0[0] - kk * Math.sin(s0), y1: p0[1] + kk * Math.cos(s0),
      x2: p3[0] + kk * Math.sin(s1), y2: p3[1] - kk * Math.cos(s1),
      x: k === parts - 1 ? T1.x : p3[0], y: k === parts - 1 ? T1.y : p3[1],
    });
  }
  cmds.push({ type: "Z" });
  return cmds;
}

// Where two segments (each from `a` to `b`) cross, a hair of slack allowed
// at the ends since flattened offsets leave tiny gaps.
function crossSegments(s, t) {
  const rx = s.b.x - s.a.x, ry = s.b.y - s.a.y, qx = t.b.x - t.a.x, qy = t.b.y - t.a.y;
  const den = rx * qy - ry * qx;
  if (Math.abs(den) < 1e-12) return null;
  const u = ((t.a.x - s.a.x) * qy - (t.a.y - s.a.y) * qx) / den;
  const v = ((t.a.x - s.a.x) * ry - (t.a.y - s.a.y) * rx) / den;
  const slack = 0.02;
  if (u < -slack || u > 1 + slack || v < -slack || v > 1 + slack) return null;
  return { x: s.a.x + rx * u, y: s.a.y + ry * u };
}

function clipperOp(type, subject, clip) {
  const c = new ClipperLib.Clipper();
  c.AddPaths(subject, ClipperLib.PolyType.ptSubject, true);
  c.AddPaths(clip, ClipperLib.PolyType.ptClip, true);
  const out = new ClipperLib.Paths();
  c.Execute(type, out, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
  return openTouchingHoles(out);
}

// Clipper leaves a cut that reaches the edge of the shape exactly (a wedge
// whose side lies on the outline) as a hole touching the outline along that
// side, instead of a notch. Two contours running along the same stretch in
// opposite directions are joined there into one, which opens the notch.
export function openTouchingHoles(paths) {
  const out = paths.map((p) => p.slice());
  let merged = true;
  while (merged) {
    merged = false;
    search:
    for (let a = 0; a < out.length; a++) {
      for (let b = 0; b < out.length; b++) {
        if (a === b) continue;
        const joined = joinAlongSharedEdge(out[a], out[b]);
        if (joined) {
          out[a] = joined;
          out.splice(b, 1);
          merged = true;
          break search;
        }
      }
    }
  }
  return out.filter((p) => p.length >= 3);
}

function joinAlongSharedEdge(A, B) {
  const TOL = 2; // Clipper units (1 cell = 100 000)
  for (let i = 0; i < A.length; i++) {
    const P = A[i], Q = A[(i + 1) % A.length];
    const dx = Q.X - P.X, dy = Q.Y - P.Y, len = Math.hypot(dx, dy);
    if (len < TOL) continue;
    const off = (V) => Math.abs(dx * (V.Y - P.Y) - dy * (V.X - P.X)) / len;
    const along = (V) => ((V.X - P.X) * dx + (V.Y - P.Y) * dy) / (len * len);
    for (let j = 0; j < B.length; j++) {
      const R = B[j], S = B[(j + 1) % B.length];
      if (off(R) > TOL || off(S) > TOL) continue;
      if ((S.X - R.X) * dx + (S.Y - R.Y) * dy >= 0) continue; // same direction
      const t0 = Math.max(0, along(S)), t1 = Math.min(1, along(R));
      if ((t1 - t0) * len < TOL) continue;
      const at = (t) => ({ X: Math.round(P.X + dx * t), Y: Math.round(P.Y + dy * t) });
      // A up to P, along the shared edge to where it starts, round B (from
      // S back to R), then on to Q.
      const path = [...A.slice(0, i + 1), at(t0)];
      for (let k = 1; k <= B.length; k++) path.push(B[(j + k) % B.length]);
      path.push(at(t1), ...A.slice(i + 1));
      return dedupe(path);
    }
  }
  return null;
}

function dedupe(path) {
  const out = [];
  for (const p of path) {
    const last = out[out.length - 1];
    if (!last || last.X !== p.X || last.Y !== p.Y) out.push(p);
  }
  while (out.length > 1 && out[0].X === out[out.length - 1].X && out[0].Y === out[out.length - 1].Y) out.pop();
  return out;
}

// Pieces are added with a positive orientation so nonzero filling works.
function orient(paths) {
  return paths.map((p) => (ClipperLib.Clipper.Orientation(p) ? p : p.slice().reverse()));
}

// Flattens contours for Clipper while remembering which curve (and where on
// it) every sample came from, so the curves can be rebuilt afterwards.
class CurveBook {
  constructor() {
    this.curves = [];        // [{ p0, p1, p2, p3, samples: [{ X, Y, t }] }]
    this.at = new Map();     // "X,Y" -> [{ curve, index }]
  }

  paths(contours) {
    const out = [];
    for (const cmds of contours) {
      const path = [];
      let cur = null;
      const push = (X, Y) => {
        const last = path[path.length - 1];
        if (!last || last.X !== X || last.Y !== Y) path.push({ X, Y });
      };
      for (const c of cmds) {
        if (c.type === "M" || c.type === "L") {
          cur = [c.x, c.y];
          push(Math.round(c.x * SCALE), Math.round(c.y * SCALE));
        } else if (c.type === "C") {
          const curve = { p0: cur, p1: [c.x1, c.y1], p2: [c.x2, c.y2], p3: [c.x, c.y], samples: [] };
          const id = this.curves.push(curve) - 1;
          const n = Math.max(4, Math.min(600, Math.ceil(curveLength(curve) / STEP)));
          for (let i = 0; i <= n; i++) {
            const t = i / n;
            const [x, y] = bezier(curve, t);
            const X = Math.round(x * SCALE), Y = Math.round(y * SCALE);
            curve.samples.push({ X, Y, t });
            const k = `${X},${Y}`;
            if (!this.at.has(k)) this.at.set(k, []);
            this.at.get(k).push({ curve: id, index: curve.samples.length - 1 });
            if (i > 0) push(X, Y);
          }
          cur = [c.x, c.y];
        }
      }
      if (path.length > 2) {
        const a = path[0], b = path[path.length - 1];
        if (a.X === b.X && a.Y === b.Y) path.pop();
        out.push(path);
      }
    }
    return out;
  }

  // Where point P sits on curve `id` near sample `index` (it may be a new
  // intersection point on a chord): its t, or null if it is not there.
  locate(id, index, P) {
    const s = this.curves[id].samples;
    for (const j of [index - 1, index]) {
      if (j < 0 || j + 1 >= s.length) continue;
      const a = s[j], b = s[j + 1];
      const dx = b.X - a.X, dy = b.Y - a.Y, len2 = dx * dx + dy * dy;
      if (!len2) continue;
      const u = ((P.X - a.X) * dx + (P.Y - a.Y) * dy) / len2;
      const dist = Math.abs((P.X - a.X) * dy - (P.Y - a.Y) * dx) / Math.sqrt(len2);
      if (u >= -1e-9 && u <= 1 + 1e-9 && dist < 2) return a.t + (b.t - a.t) * u;
    }
    return null;
  }

  // The curve an edge PQ runs along, with the t of both ends.
  edgeCurve(P, Q) {
    const ps = this.at.get(`${P.X},${P.Y}`) ?? [], qs = this.at.get(`${Q.X},${Q.Y}`) ?? [];
    for (const a of ps) for (const b of qs) {
      if (a.curve !== b.curve || a.index === b.index) continue;
      const s = this.curves[a.curve].samples;
      // Clipper may drop samples that are exactly in line; anything else
      // joining two samples of the same curve (a chord) is a straight edge.
      if (Math.abs(a.index - b.index) > 1) {
        const m = s[(a.index + b.index) >> 1];
        const dx = Q.X - P.X, dy = Q.Y - P.Y;
        if (Math.abs((m.X - P.X) * dy - (m.Y - P.Y) * dx) / Math.hypot(dx, dy) > 2) continue;
      }
      return { curve: a.curve, ta: s[a.index].t, tb: s[b.index].t };
    }
    // One end is a new intersection point lying on the curve's chord.
    for (const a of ps) {
      const t = this.locate(a.curve, a.index, Q);
      const ta = this.curves[a.curve].samples[a.index].t;
      if (t !== null && t !== ta) return { curve: a.curve, ta, tb: t };
    }
    for (const b of qs) {
      const t = this.locate(b.curve, b.index, P);
      const tb = this.curves[b.curve].samples[b.index].t;
      if (t !== null && t !== tb) return { curve: b.curve, ta: t, tb };
    }
    return null;
  }

  // Direction of travel along an edge (from `edgeCurve`) at its first or last
  // end: the curve's tangent there.
  tangent(e, at) {
    const c = this.curves[e.curve];
    const dir = Math.sign(e.tb - e.ta) || 1;
    const t = at === "start" ? e.ta : e.tb;
    for (const step of [0, 0.01, 0.05]) {
      // A zero derivative (a control point on the end): look a bit inside.
      const u = Math.min(1, Math.max(0, at === "start" ? t + dir * step : t - dir * step));
      const d = bezierDerivative(c, u);
      const v = unit(d[0] * dir, d[1] * dir);
      if (v) return v;
    }
    return null;
  }

  // A Clipper path back to commands: straight edges stay lines and every run
  // of edges along one source curve becomes that curve's exact piece.
  refit(path) {
    const n = path.length;
    const edges = path.map((P, i) => this.edgeCurve(P, path[(i + 1) % n]));
    // Start where a run begins, so no run wraps around the start.
    let start = edges.findIndex((e, i) => !sameRun(edges[(i - 1 + n) % n], e));
    if (start < 0) start = 0;
    const pt = (P) => [P.X / SCALE, P.Y / SCALE];
    const cmds = [{ type: "M", x: path[start].X / SCALE, y: path[start].Y / SCALE }];
    for (let k = 0; k < n;) {
      const i = (start + k) % n;
      const e = edges[i];
      let len = 1;
      while (e && k + len < n && sameRun(edges[(start + k + len - 1) % n], edges[(start + k + len) % n])) len++;
      const end = path[(i + len) % n];
      if (!e) {
        cmds.push({ type: "L", x: end.X / SCALE, y: end.Y / SCALE });
      } else {
        const last = edges[(i + len - 1) % n];
        const [, c1, c2] = subCurve(this.curves[e.curve], e.ta, last.tb);
        const [x, y] = pt(end);
        cmds.push({ type: "C", x1: c1[0], y1: c1[1], x2: c2[0], y2: c2[1], x, y });
      }
      k += len;
    }
    // The last straight edge back to the start is implied by closing.
    const last = cmds[cmds.length - 1];
    if (last.type === "L" && last.x === cmds[0].x && last.y === cmds[0].y) cmds.pop();
    cmds.push({ type: "Z" });
    return cmds;
  }
}

const sameRun = (a, b) => !!a && !!b && a.curve === b.curve && Math.sign(a.tb - a.ta) === Math.sign(b.tb - b.ta) && Math.abs(a.tb - b.ta) < 1e-9;

function bezier({ p0, p1, p2, p3 }, t) {
  const u = 1 - t;
  return [0, 1].map((i) => u * u * u * p0[i] + 3 * u * u * t * p1[i] + 3 * u * t * t * p2[i] + t * t * t * p3[i]);
}

function bezierDerivative({ p0, p1, p2, p3 }, t) {
  const u = 1 - t;
  return [0, 1].map((i) => 3 * (u * u * (p1[i] - p0[i]) + 2 * u * t * (p2[i] - p1[i]) + t * t * (p3[i] - p2[i])));
}

function curveLength(c) {
  let len = 0, prev = c.p0;
  for (let i = 1; i <= 16; i++) {
    const p = bezier(c, i / 16);
    len += Math.hypot(p[0] - prev[0], p[1] - prev[1]);
    prev = p;
  }
  return len;
}

// Control points of the part of a cubic between t = a and t = b.
function subCurve(c, a, b) {
  if (a > b) return subCurve(c, b, a).reverse();
  const split = (pts, t) => {
    const lerp = (p, q) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
    const [p0, p1, p2, p3] = pts;
    const q0 = lerp(p0, p1), q1 = lerp(p1, p2), q2 = lerp(p2, p3);
    const r0 = lerp(q0, q1), r1 = lerp(q1, q2), s = lerp(r0, r1);
    return [[p0, q0, r0, s], [s, r1, q2, p3]];
  };
  const whole = [c.p0, c.p1, c.p2, c.p3];
  const [, right] = split(whole, a);
  const [mid] = split(right, a >= 1 ? 0 : (b - a) / (1 - a));
  return mid;
}

// Mirror images of a piece (for the mirror tools).
export function mirrorPiece(p, { h = null, v = null } = {}) {
  let q = { ...p };
  if (h !== null) {
    q = { ...q, x0: h - q.x1, x1: h - q.x0, corner: q.corner[0] + (q.corner[1] === "l" ? "r" : "l") };
    if (q.points) q.points = q.points.map(([x, y]) => [h - x, y]);
  }
  if (v !== null) {
    q = { ...q, y0: v - q.y1, y1: v - q.y0, corner: (q.corner[0] === "b" ? "t" : "b") + q.corner[1] };
    if (q.shape === "star" || q.shape === "ngon") q.flip = !q.flip;
    if (q.points) q.points = q.points.map(([x, y]) => [x, v - y]);
  }
  return q;
}

// Merges contours that may overlap (hand-edited outlines, components) into
// clean ones: no overlaps, outer contours counter-clockwise, curves kept.
export function unionContours(contours) {
  const book = new CurveBook();
  const paths = book.paths(contours);
  const c = new ClipperLib.Clipper();
  c.AddPaths(paths, ClipperLib.PolyType.ptSubject, true);
  const out = new ClipperLib.Paths();
  c.Execute(ClipperLib.ClipType.ctUnion, out, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
  return out.map((path) => book.refit(path));
}

// --- Outlines edited with nodes: live corners and the pathfinder ---

function unionPaths(paths) {
  const c = new ClipperLib.Clipper();
  c.AddPaths(paths, ClipperLib.PolyType.ptSubject, true);
  const out = new ClipperLib.Paths();
  c.Execute(ClipperLib.ClipType.ctUnion, out, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
  return openTouchingHoles(out);
}

// Any contours with rounded corners on top (radius per corner key, plus
// the global `rounding`), cleaned of overlaps. Used for node outlines, so
// rounding stays live while the nodes keep their sharp positions. Each
// shape is rounded on its own (see roundObjects).
export function roundedContours(contours, { rounding = 0, corners: cornerRadii = {} } = {}) {
  const book = new CurveBook();
  const objects = objectPaths(book, contours);
  const shape = Object.keys(cornerRadii).length || rounding > 0
    ? roundObjects(book, objects, rounding / 2, cornerRadii).shape
    : unionPaths(objects.flat());
  return shape.map((path) => book.refit(path));
}

// Corners of any contours, for the corner tool (like pieceGlyphCorners).
export function contourCorners(contours, { rounding = 0, corners: cornerRadii = {} } = {}) {
  const book = new CurveBook();
  return roundObjects(book, objectPaths(book, contours), rounding / 2, cornerRadii).corners;
}

// Groups contours into objects, like shapes in Illustrator: each outer
// contour with the holes inside it. Returns lists of contour indices, in
// stacking order (by their outer contour).
export function contourObjects(contours) {
  const book = new CurveBook();
  const paths = contours.map((c) => book.paths([c])[0] ?? []);
  const area = paths.map((p) => (p.length > 2 ? ClipperLib.Clipper.Area(p) : 0));
  const outer = paths.map((_, i) => i).filter((i) => area[i] > 0);
  const groups = new Map(outer.map((i) => [i, [i]]));
  paths.forEach((p, i) => {
    if (area[i] >= 0 || !p.length) return;
    // A hole belongs to the smallest outer contour around it.
    const inside = outer.filter((o) => ClipperLib.Clipper.PointInPolygon(p[0], paths[o]) !== 0);
    const host = inside.sort((a, b) => area[a] - area[b])[0];
    if (host !== undefined) groups.get(host).push(i);
    else groups.set(i, [i]); // a stray reversed contour: its own object
  });
  return [...groups.values()].sort((a, b) => a[0] - b[0]);
}

// Pathfinder on objects (lists of contours), like Illustrator:
//   unite – all of them together      minusFront – the top one cuts the rest
//   intersect – only what all share   exclude – overlaps removed
//
// With `corners` (radius per corner key, the glyph's live rounding), a
// rounded corner the operation swallows is baked into the shapes first, so
// it keeps its curve; its key is added to `baked`, as it no longer applies.
export function pathfinder(op, objects, { corners: cornerRadii = {}, baked = [] } = {}) {
  const book = new CurveBook();
  let regions = objects.map((contours) => unionPaths(book.paths(contours)));
  const run = () => {
    if (op === "unite") return unionPaths(regions.flat());
    if (op === "minusFront") {
      const front = regions[regions.length - 1];
      return clipperOp(ClipperLib.ClipType.ctDifference, unionPaths(regions.slice(0, -1).flat()), front);
    }
    const type = op === "intersect" ? ClipperLib.ClipType.ctIntersection : ClipperLib.ClipType.ctXor;
    return regions.slice(1).reduce((acc, r) => clipperOp(type, acc, r), regions[0]);
  };
  let result = run();
  const swallowed = swallowedCorners(book, result, cornerRadii);
  if (swallowed.size) {
    const hidden = new Map();
    regions = regions.map((r) => roundOnly(book, r, swallowed, cornerRadii, hidden));
    if (hidden.size) {
      result = run();
      baked.push(...hidden.keys());
    }
  }
  return result.map((path) => book.refit(path));
}
