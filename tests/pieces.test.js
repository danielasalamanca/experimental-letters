import { test } from "node:test";
import assert from "node:assert/strict";
import { squareGlyphContours, pieceContour, normalizePiece, mirrorPiece, contoursWithPieces } from "../js/pieces.js";
import { glyphContours } from "../js/outline.js";
import { outlineToCommands } from "../js/nodes.js";
import { windingAt } from "../js/geometry.js";
import { normalizeFont } from "../js/model.js";
import { glyphFinalContours } from "../js/shapes.js";

function flatten(contours) {
  return contours.map((cmds) => {
    const pts = [];
    let cur = null;
    for (const c of cmds) {
      if (c.type === "M" || c.type === "L") { cur = [c.x, c.y]; pts.push(cur); }
      else if (c.type === "C") {
        const [x0, y0] = cur;
        for (let i = 1; i <= 64; i++) {
          const t = i / 64, u = 1 - t;
          pts.push([
            u * u * u * x0 + 3 * u * u * t * c.x1 + 3 * u * t * t * c.x2 + t * t * t * c.x,
            u * u * u * y0 + 3 * u * u * t * c.y1 + 3 * u * t * t * c.y2 + t * t * t * c.y,
          ]);
        }
        cur = [c.x, c.y];
      }
    }
    return pts;
  });
}

function winding(polys, [px, py]) {
  let w = 0;
  for (const pts of polys) {
    for (let i = 0; i < pts.length; i++) {
      const [x0, y0] = pts[i], [x1, y1] = pts[(i + 1) % pts.length];
      if (y0 <= py && y1 > py && (x1 - x0) * (py - y0) - (px - x0) * (y1 - y0) > 0) w++;
      else if (y0 > py && y1 <= py && (x1 - x0) * (py - y0) - (px - x0) * (y1 - y0) < 0) w--;
    }
  }
  return w;
}

const area = (polys) => polys.reduce((sum, pts) => sum + pts.reduce((s, [x0, y0], i) => {
  const [x1, y1] = pts[(i + 1) % pts.length];
  return s + (x0 * y1 - x1 * y0) / 2;
}, 0), 0);

const block = (x0, y0, x1, y1) => {
  const out = [];
  for (let c = x0; c < x1; c++) for (let r = y0; r < y1; r++) out.push(`${c},${r}`);
  return out;
};

// A piece, straight from its definition.
function inPiece(piece, [x, y]) {
  const p = normalizePiece(piece);
  if (p.points) {
    // Inside the box around the nodes, on C's side of the diagonal A–B.
    const [C, A, B] = p.points;
    const side = (P) => (B[0] - A[0]) * (P[1] - A[1]) - (B[1] - A[1]) * (P[0] - A[0]);
    return side([x, y]) * side(C) >= 0;
  }
  if (x < p.x0 || x > p.x1 || y < p.y0 || y > p.y1) return false;
  const w = p.x1 - p.x0, h = p.y1 - p.y0;
  const C = { bl: [p.x0, p.y0], br: [p.x1, p.y0], tl: [p.x0, p.y1], tr: [p.x1, p.y1] }[p.corner];
  const O = [p.x0 + p.x1 - C[0], p.y0 + p.y1 - C[1]];
  const u = Math.abs(x - C[0]) / w, v = Math.abs(y - C[1]) / h;
  if (p.shape === "ellipse") {
    const ex = (x - (p.x0 + p.x1) / 2) / (w / 2), ey = (y - (p.y0 + p.y1) / 2) / (h / 2);
    return ex * ex + ey * ey <= 1;
  }
  if (p.shape === "pill") {
    const r = Math.min(w, h) / 2;
    const cx = Math.min(Math.max(x, p.x0 + r), p.x1 - r), cy = Math.min(Math.max(y, p.y0 + r), p.y1 - r);
    return Math.hypot(x - cx, y - cy) <= r;
  }
  if (p.shape === "tri") return u + v <= 1;
  if (p.shape === "quarter") return u * u + v * v <= 1;
  const a = Math.abs(x - O[0]) / w, b = Math.abs(y - O[1]) / h;
  return a * a + b * b >= 1; // spandrel
}

function inside(cells, pieces, pt) {
  let ink = cells.has(`${Math.floor(pt[0])},${Math.floor(pt[1])}`);
  for (const p of pieces) {
    if (inPiece(p, pt)) ink = p.mode !== "cut";
  }
  return ink;
}

function check(cellList, pieces) {
  const cells = new Set(cellList);
  const polys = flatten(squareGlyphContours(cellList, { pieces }));
  let checked = 0;
  for (let i = 0; i < 3000; i++) {
    const p = [((i * 0.6180339887) % 1) * 10 - 1, ((i * 0.7548776662 + 0.1) % 1) * 16 - 1];
    // Points right on an edge are skipped: their neighbours disagree.
    const here = inside(cells, pieces, p);
    if ([[0.006, 0], [-0.006, 0], [0, 0.006], [0, -0.006]].some(([dx, dy]) => inside(cells, pieces, [p[0] + dx, p[1] + dy]) !== here)) continue;
    const w = winding(polys, p);
    assert.ok(w === 0 || w === 1, `superposición en ${p} (winding ${w})`);
    assert.equal(w === 1, here, `forma distinta en ${p}`);
    checked++;
  }
  assert.ok(checked > 2500);
}

const K_CELLS = [...block(0, 0, 2, 14), ...block(2, 7, 8, 14)];
const K_PIECES = [
  { x0: 2, y0: 7, x1: 5, y1: 14, corner: "tl", shape: "spandrel", mode: "cut" },
  { x0: 2, y0: 0, x1: 5, y1: 7, corner: "bl", shape: "quarter", mode: "add" },
];

test("the K from the reference: an elliptical arm tangent to the stem", () => {
  check(K_CELLS, K_PIECES);
  const contours = squareGlyphContours(K_CELLS, { pieces: K_PIECES.slice(0, 1) });
  assert.equal(contours.length, 1);
  // The arc comes back as one exact curve, not as many little lines.
  assert.equal(contours[0].filter((c) => c.type === "C").length, 1);
  const expected = 28 + 42 - (21 - (Math.PI * 3 * 7) / 4);
  assert.ok(Math.abs(area(flatten(contours)) - expected) < 0.01);
});

test("diagonals: an A cut out of a block with two triangles", () => {
  const pieces = [
    { x0: 0, y0: 0, x1: 3, y1: 14, corner: "tl", shape: "tri", mode: "cut" },
    { x0: 5, y0: 0, x1: 8, y1: 14, corner: "tr", shape: "tri", mode: "cut" },
  ];
  check(block(0, 0, 8, 14), pieces);
  const contours = squareGlyphContours(block(0, 0, 8, 14), { pieces });
  assert.ok(Math.abs(area(flatten(contours)) - (112 - 42)) < 1e-6);
  assert.equal(contours[0].filter((c) => c.type === "L").length, 3); // a trapezoid: M + 3 lines + close
});

test("dots and slits: an O block with a round dot and a capsule cut out", () => {
  const pieces = [
    { x0: 2, y0: 9, x1: 4, y1: 11, corner: "bl", shape: "ellipse", mode: "cut" },
    { x0: 2.5, y0: 2, x1: 3.5, y1: 7, corner: "bl", shape: "pill", mode: "cut" },
  ];
  check(block(0, 0, 6, 14), pieces);
  const contours = squareGlyphContours(block(0, 0, 6, 14), { pieces });
  assert.equal(contours.length, 3, "the block and two holes");
  // Holes run the other way round, and keep exact curves.
  const holes = contours.filter((c) => area(flatten([c])) < 0);
  assert.equal(holes.length, 2);
  for (const h of holes) assert.ok(h.filter((c) => c.type === "C").length >= 2);
  const expected = 84 - Math.PI - (4 + Math.PI / 4);
  assert.ok(Math.abs(area(flatten(contours)) - expected) < 0.01);
});

test("a capsule added on top is a stroke with round ends", () => {
  const pieces = [{ x0: 0, y0: 0, x1: 2, y1: 8, corner: "bl", shape: "pill", mode: "add" }];
  check([], pieces);
  const contours = squareGlyphContours([], { pieces });
  assert.equal(contours.length, 1);
  assert.ok(Math.abs(area(flatten(contours)) - (12 + Math.PI)) < 0.01);
});

test("pieces draw on the circle grid too: a disc on its own, a dot cut from stars", () => {
  const disc = contoursWithPieces([], [{ x0: 0, y0: 0, x1: 4, y1: 4, corner: "bl", shape: "ellipse", mode: "add" }]);
  assert.equal(disc.length, 1);
  assert.ok(Math.abs(area(flatten(disc)) - 4 * Math.PI) < 0.01);
  const stars = glyphContours(block(0, 0, 6, 6), { curve: 0.5, joinWidth: 0.2 });
  const before = area(flatten(contoursWithPieces(stars, [])));
  const holed = contoursWithPieces(stars, [{ x0: 2, y0: 2, x1: 4, y1: 4, corner: "bl", shape: "ellipse", mode: "cut" }]);
  const polys = flatten(holed);
  assert.equal(winding(polys, [3, 3]), 0, "the dot is a hole");
  assert.ok(area(polys) < before - 1, "the dot takes ink away");
  for (let i = 0; i < 1500; i++) {
    const p = [((i * 0.6180339887) % 1) * 7 - 0.5, ((i * 0.7548776662 + 0.1) % 1) * 7 - 0.5];
    const w = winding(polys, p);
    assert.ok(w === 0 || w === 1, `superposición en ${p}`);
  }
});

test("a letter with only pieces and no cells has ink, on either grid", () => {
  const font = normalizeFont(null);
  for (const grid of ["squares", "circles"]) {
    const g = { ...font.glyphs.O, grid, cells: [], pieces: [{ x0: 0, y0: 0, x1: 4, y1: 4, corner: "bl", shape: "pill", mode: "add" }] };
    const contours = glyphFinalContours(font, g);
    assert.equal(contours.length, 1, grid);
    assert.ok(Math.abs(area(flatten(contours)) - 4 * Math.PI) < 0.01, grid);
  }
});

test("pieces apply in order", () => {
  const cut = { x0: 0, y0: 0, x1: 4, y1: 4, corner: "tl", shape: "quarter", mode: "cut" };
  const add = { ...cut, shape: "tri", mode: "add" };
  check(block(0, 0, 4, 4), [cut, add]);
  check(block(0, 0, 4, 4), [add, cut]);
});

test("random drawings with random pieces", () => {
  let seed = 5;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const shapes = ["tri", "quarter", "spandrel", "ellipse", "pill"], cornersList = ["bl", "br", "tl", "tr"];
  for (let n = 0; n < 25; n++) {
    const cells = [];
    for (let c = 0; c < 7; c++) for (let r = 0; r < 12; r++) if (rand() < 0.55) cells.push(`${c},${r}`);
    const pieces = [];
    for (let k = 0; k < 1 + Math.floor(rand() * 4); k++) {
      const x0 = Math.floor(rand() * 6), y0 = Math.floor(rand() * 10);
      pieces.push({
        x0, y0, x1: x0 + 1 + Math.floor(rand() * 4), y1: y0 + 1 + Math.floor(rand() * 6),
        corner: cornersList[Math.floor(rand() * 4)], shape: shapes[Math.floor(rand() * shapes.length)],
        mode: rand() < 0.5 ? "cut" : "add",
      });
    }
    check(cells, pieces);
  }
});

test("as an outline the pieces get a band of the stroke width, without overlaps", () => {
  const polys = flatten(squareGlyphContours(K_CELLS, { pieces: K_PIECES, stroke: 0.3 }));
  for (let i = 0; i < 2000; i++) {
    const p = [((i * 0.6180339887) % 1) * 9 - 0.5, ((i * 0.7548776662 + 0.1) % 1) * 15 - 0.5];
    const w = winding(polys, p);
    assert.ok(w === 0 || w === 1, `superposición en ${p}`);
  }
  assert.equal(winding(polys, [1, 3]), 0, "the middle of the stem is hollow");
  assert.equal(winding(polys, [0.1, 3]), 1, "the edge of the stem is ink");
});

test("mirroring a piece flips its corner", () => {
  const p = { x0: 1, y0: 2, x1: 3, y1: 6, corner: "tl", shape: "tri", mode: "cut" };
  assert.deepEqual(mirrorPiece(p, { h: 8 }), { ...p, x0: 5, x1: 7, corner: "tr" });
  assert.deepEqual(mirrorPiece(p, { v: 14 }), { ...p, y0: 8, y1: 12, corner: "bl" });
  assert.equal(pieceContour(p).length, 4);
});

// --- Rounding after the pieces ---
import { pieceGlyphCorners, cornerKey } from "../js/pieces.js";

const A_PIECES = [
  { x0: 0, y0: 0, x1: 2, y1: 14, corner: "tl", shape: "tri", mode: "cut" },
  { x0: 6, y0: 0, x1: 8, y1: 14, corner: "tr", shape: "tri", mode: "cut" },
];

test("corners made by pieces are found where they really are", () => {
  const found = pieceGlyphCorners(block(0, 0, 8, 14), { pieces: A_PIECES });
  const keys = found.map((c) => c.key).sort();
  // The trapezoid: feet at the bottom corners, shoulders where the diagonals end.
  assert.deepEqual(keys, ["0,0", "2,14", "6,14", "8,0"]);
  assert.ok(found.every((c) => c.turn === 1));
});

test("a diagonal corner can be rounded and the rest stays exact", () => {
  const corners = { "2,14": 2 };
  const contours = squareGlyphContours(block(0, 0, 8, 14), { pieces: A_PIECES, corners });
  const polys = flatten(contours);
  const radius = pieceGlyphCorners(block(0, 0, 8, 14), { pieces: A_PIECES, corners }).find((c) => c.key === "2,14").radius;
  assert.ok(Math.abs(radius - 2) < 1e-6);
  assert.equal(winding(polys, [2.02, 13.97]), 0, "the shoulder is rounded off");
  assert.equal(winding(polys, [4, 13.95]), 1, "the top edge further on is untouched");
  assert.equal(contours[0].filter((c) => c.type === "C").length, 1);
  // No little steps: away from the rounded corner, the shape is the trapezoid.
  const cells = new Set(block(0, 0, 8, 14));
  for (let i = 0; i < 2000; i++) {
    const p = [((i * 0.6180339887) % 1) * 9 - 0.5, ((i * 0.7548776662 + 0.1) % 1) * 15 - 0.5];
    if (Math.hypot(p[0] - 2, p[1] - 14) < 4) continue;
    const here = inside(cells, A_PIECES, p);
    if ([[0.006, 0], [-0.006, 0], [0, 0.006], [0, -0.006]].some(([dx, dy]) => inside(cells, A_PIECES, [p[0] + dx, p[1] + dy]) !== here)) continue;
    assert.equal(winding(polys, p) === 1, here, `forma distinta en ${p}`);
  }
});

test("global rounding applies to the final corners, and Shift-sharp corners stay sharp", () => {
  const sharpFeet = { "0,0": 0, "8,0": 0 };
  const polys = flatten(squareGlyphContours(block(0, 0, 8, 14), { pieces: A_PIECES, rounding: 0.4, corners: sharpFeet }));
  assert.equal(winding(polys, [0.03, 0.01]), 1, "foot kept sharp");
  assert.equal(winding(polys, [2.01, 13.99]), 0, "shoulder rounded by the global rounding");
});

test("a big radius stops before eating a counter", () => {
  // A block with a 2×2 hole near its top-left corner, and a triangle piece.
  const cells = block(0, 0, 8, 8).filter((k) => !["2,4", "3,4", "2,5", "3,5"].includes(k));
  const pieces = [{ x0: 6, y0: 0, x1: 8, y1: 3, corner: "br", shape: "tri", mode: "cut" }];
  const corners = { "0,8": "max" };
  const radius = pieceGlyphCorners(cells, { pieces, corners }).find((c) => c.key === "0,8").radius;
  // The arc may reach the hole's corner (2, 6) but not go past it:
  // √2 (r − 2) ≤ r  ⇒  r ≤ 2√2 / (√2 − 1) ≈ 6.83, rounded down to a quarter of a
  // cell like every radius set with Esquinas.
  const limit = (2 * Math.SQRT2) / (Math.SQRT2 - 1);
  assert.equal(radius, Math.floor(limit * 4) / 4, `radio ${radius}`);
  const polys = flatten(squareGlyphContours(cells, { pieces, corners }));
  // The wall beside the hole is still there.
  assert.equal(winding(polys, [1, 2]), 1);
  // The hole stays a separate counter, not joined to the outside.
  assert.equal(polys.length, 2);
  assert.equal(winding(polys, [3, 5]), 0, "the hole");
  for (let i = 0; i < 1500; i++) {
    const p = [((i * 0.6180339887) % 1) * 9 - 0.5, ((i * 0.7548776662 + 0.1) % 1) * 9 - 0.5];
    const w = winding(polys, p);
    assert.ok(w === 0 || w === 1, `superposición en ${p}`);
  }
});

test("random drawings with pieces and rounded corners never overlap", () => {
  let seed = 9;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const shapes = ["tri", "quarter", "spandrel", "ellipse", "pill"], cornersList = ["bl", "br", "tl", "tr"];
  for (let n = 0; n < 15; n++) {
    const cells = [];
    for (let c = 0; c < 7; c++) for (let r = 0; r < 10; r++) if (rand() < 0.6) cells.push(`${c},${r}`);
    const pieces = [];
    for (let k = 0; k < 1 + Math.floor(rand() * 3); k++) {
      const x0 = Math.floor(rand() * 6), y0 = Math.floor(rand() * 8);
      pieces.push({ x0, y0, x1: x0 + 1 + Math.floor(rand() * 3), y1: y0 + 1 + Math.floor(rand() * 5),
        corner: cornersList[Math.floor(rand() * 4)], shape: shapes[Math.floor(rand() * shapes.length)], mode: rand() < 0.5 ? "cut" : "add" });
    }
    const corners = {};
    for (const c of pieceGlyphCorners(cells, { pieces })) if (rand() < 0.5) corners[c.key] = rand() < 0.3 ? "max" : [0.5, 1, 2][Math.floor(rand() * 3)];
    const polys = flatten(squareGlyphContours(cells, { pieces, corners, rounding: [0, 0.3][n % 2], stroke: [0, 0.25][Math.floor(n / 2) % 2] }));
    for (let i = 0; i < 1200; i++) {
      const p = [((i * 0.6180339887) % 1) * 9 - 1, ((i * 0.7548776662 + 0.1) % 1) * 12 - 1];
      const w = winding(polys, p);
      assert.ok(w === 0 || w === 1, `superposición en ${p} (dibujo ${n})`);
    }
  }
});

test("corner keys match lattice keys and keep three decimals elsewhere", () => {
  assert.equal(cornerKey(3, 14), "3,14");
  assert.equal(cornerKey(2.33333, 7.5), "2.333,7.5");
});

// --- Moving nodes by hand ---
import { pieceHandles, movePieceHandle } from "../js/pieces.js";

test("dragging a triangle node changes the diagonal", () => {
  const cut = { x0: 0, y0: 0, x1: 1, y1: 14, corner: "tl", shape: "tri", mode: "cut" };
  const handles = pieceHandles(cut);
  assert.deepEqual(handles.map((h) => [h.x, h.y]), [[0, 14], [1, 14], [0, 0]]);
  // Move the top node one cell to the right: a steeper slope.
  const moved = movePieceHandle(cut, 1, [2, 14]);
  assert.deepEqual(moved.points, [[0, 14], [2, 14], [0, 0]]);
  assert.deepEqual([moved.x0, moved.x1, moved.y0, moved.y1], [0, 2, 0, 14]);
  check(block(0, 0, 8, 14), [moved]);
  // A node can go anywhere, even off the box (a free triangle).
  const free = movePieceHandle(moved, 2, [1, -1]);
  check(block(0, 0, 8, 14), [free]);
  // …but not where the triangle would collapse.
  assert.equal(movePieceHandle(cut, 1, [0, 7]), null);
});

test("curved pieces get wider or taller from the ends of the arc", () => {
  const p = { x0: 2, y0: 7, x1: 5, y1: 14, corner: "tl", shape: "spandrel", mode: "cut" };
  assert.deepEqual(pieceHandles(p).map((h) => [h.id, h.x, h.y]), [["C", 2, 14], ["A", 5, 14], ["B", 2, 7]]);
  const wider = movePieceHandle(p, "A", [6, 99]); // A only moves sideways
  assert.deepEqual([wider.x0, wider.x1, wider.y0, wider.y1, wider.corner], [2, 6, 7, 14, "tl"]);
  const taller = movePieceHandle(p, "B", [99, 5]);
  assert.deepEqual([taller.y0, taller.y1], [5, 14]);
  const flipped = movePieceHandle(p, "C", [7, 14]); // the corner jumps to the other side
  assert.equal(flipped.corner, "tr");
  check(K_CELLS, [wider]);
});

test("moved nodes survive mirroring and saving", () => {
  const p = movePieceHandle({ x0: 0, y0: 0, x1: 1, y1: 14, corner: "tl", shape: "tri", mode: "cut" }, 1, [2, 14]);
  assert.deepEqual(mirrorPiece(p, { h: 8 }).points, [[8, 14], [6, 14], [8, 0]]);
  assert.deepEqual(normalizePiece(JSON.parse(JSON.stringify(p))).points, p.points);
});

test("moving an end of a diagonal keeps the cut reaching the edge", () => {
  const cut = { x0: 0, y0: 0, x1: 2, y1: 14, corner: "tl", shape: "tri", mode: "cut" };
  // Bottom end moved half a cell inward: the cut becomes a quadrilateral.
  const moved = movePieceHandle(cut, 2, [0.5, 0]);
  const contour = pieceContour(moved);
  assert.equal(contour.filter((c) => c.type === "L").length, 3);
  const polys = flatten(squareGlyphContours(block(0, 0, 8, 14), { pieces: [moved] }));
  assert.equal(winding(polys, [0.1, 0.5]), 0, "no sliver left along the edge");
  assert.equal(winding(polys, [0.6, 0.5]), 1);
  check(block(0, 0, 8, 14), [moved]);
});

import { pieceHandles as polyHandles, movePieceHandle as movePoly, normalizePiece as normPoly, squareGlyphContours as glyphContoursWithPieces, pieceGlyphCorners as cornersWithPieces } from "../js/pieces.js";

const filled = (w, h) => { const out = []; for (let c = 0; c < w; c++) for (let r = 0; r < h; r++) out.push(`${c},${r}`); return out; };
const wedges = [
  { shape: "poly", mode: "cut", points: [[2, 7], [9, 6], [9, 5]], x0: 0, y0: 0, x1: 0, y1: 0, corner: "bl" },
  { shape: "poly", mode: "cut", points: [[7, 4], [0, 3], [0, 2]], x0: 0, y0: 0, x1: 0, y1: 0, corner: "bl" },
];

test("a polygon piece keeps its points and box", () => {
  const p = normPoly({ shape: "poly", mode: "add", points: [[0, 0], [4, 1], [2, 3], [1, 2]] });
  assert.deepEqual([p.x0, p.y0, p.x1, p.y1], [0, 0, 4, 3]);
  assert.equal(polyHandles(p).length, 4);
  assert.deepEqual(movePoly(p, 1, [5, 1]).points[1], [5, 1]);
  assert.equal(movePoly({ shape: "poly", mode: "add", points: [[0, 0], [2, 0], [1, 1]] }, 2, [1, 0]), null);
});

test("wedges cut to the edge open into notches (one S-shaped contour)", () => {
  const out = glyphContoursWithPieces(filled(9, 8), { pieces: wedges });
  assert.equal(out.length, 1);
  const pts = out[0].filter((c) => c.type !== "Z").map((c) => `${Math.round(c.x * 1000) / 1000},${Math.round(c.y * 1000) / 1000}`);
  for (const k of ["2,7", "9,6", "9,5", "7,4", "0,3", "0,2"]) assert.ok(pts.includes(k), k);
});

test("the vertices of a polygon cut can be rounded", () => {
  const found = cornersWithPieces(filled(9, 8), { pieces: wedges });
  const keys = found.map((c) => c.key);
  for (const k of ["2,7", "9,6", "9,5", "7,4", "0,3", "0,2", "0,0", "9,8"]) assert.ok(keys.includes(k), k);
  const corners = Object.fromEntries(keys.map((k) => [k, "max"]));
  const rounded = glyphContoursWithPieces(filled(9, 8), { pieces: wedges, corners });
  assert.equal(rounded.length, 1);
  assert.ok(rounded[0].filter((c) => c.type === "C").length >= 10);
});

test("pieces: cells touching at a rounded corner are joined, as without pieces", () => {
  const cells = ["1,1", "2,2"];
  const far = { x0: 5, y0: 5, x1: 6, y1: 6, corner: "bl", shape: "tri", mode: "add" };
  for (const pieces of [[], [far]]) {
    const polys = flatten(squareGlyphContours(cells, { pieces, rounding: 0.6 }));
    // The notches beside the touching corner are filled; the far corners are rounded.
    for (const p of [[1.95, 2.05], [2.05, 1.95]]) assert.equal(winding(polys, p), 1, `sin unión en ${p}`);
    assert.equal(winding(polys, [1.02, 1.02]), 0);
    // As an outline they stay apart.
    const outline = flatten(squareGlyphContours(cells, { pieces, rounding: 0.6, stroke: 0.1 }));
    assert.equal(winding(outline, [1.98, 2.02]), 0);
  }
});

test("pieces: a rounded corner keeps its rounding when another figure is pushed against it", () => {
  const rect = (y0, y1) => normalizePiece({ shape: "poly", mode: "add", points: [[0, y0], [6, y0], [6, y1], [0, y1]], x0: 0, y0: 0, x1: 0, y1: 0, corner: "bl" });
  const pieces = [rect(2, 4), rect(0, 2)];
  const corners = { "6,2": 2 };
  for (const contours of [squareGlyphContours([], { pieces, corners }), contoursWithPieces([], pieces, { corners })]) {
    const polys = flatten(contours);
    // The two fillets leave a notch where the figures meet.
    assert.equal(winding(polys, [5.5, 2]), 0, "la esquina redondeada desapareció");
    assert.equal(winding(polys, [3, 2]), 1);
    assert.equal(winding(polys, [5.9, 0.1]), 1);
  }
  // The swallowed corner is still offered to the corner tool, with its radius.
  const found = pieceGlyphCorners([], { pieces, corners }).find((c) => c.key === "6,2");
  assert.ok(found && Math.abs(found.radius - 2) < 1e-6);
});

import { roundedContours, pathfinder, contourCorners as outlineCorners } from "../js/pieces.js";

test("outlines: rounded corners survive when shapes are joined", () => {
  const box = (y0, y1) => [{ type: "M", x: 0, y: y0 }, { type: "L", x: 6, y: y0 }, { type: "L", x: 6, y: y1 }, { type: "L", x: 0, y: y1 }, { type: "Z" }];
  const corners = { "6,2": 2 };
  // Live rounding of node outlines pushed together.
  const live = flatten(roundedContours([box(2, 4), box(0, 2)], { corners }));
  assert.equal(winding(live, [5.5, 2]), 0, "la esquina redondeada desapareció");
  assert.equal(winding(live, [3, 2]), 1);
  assert.ok(outlineCorners([box(2, 4), box(0, 2)], { corners }).some((c) => c.key === "6,2" && Math.abs(c.radius - 2) < 1e-6));
  // Unite: the rounding is baked into the result and its key reported.
  const baked = [];
  const united = flatten(pathfinder("unite", [[box(2, 4)], [box(0, 2)]], { corners, baked }));
  assert.equal(winding(united, [5.5, 2]), 0);
  assert.equal(winding(united, [3, 2]), 1);
  assert.deepEqual(baked, ["6,2"]);
  // Nothing swallowed: nothing baked.
  const none = [];
  pathfinder("unite", [[box(0, 2)], [box(4, 6)]], { corners, baked: none });
  assert.deepEqual(none, []);
});

test("outlines: a shape drawn over another (not united) leaves its rounding alone", () => {
  const box = (x0, y0, x1, y1) => [{ type: "M", x: x0, y: y0 }, { type: "L", x: x1, y: y0 }, { type: "L", x: x1, y: y1 }, { type: "L", x: x0, y: y1 }, { type: "Z" }];
  const hole = (x0, y0, x1, y1) => [{ type: "M", x: x0, y: y0 }, { type: "L", x: x0, y: y1 }, { type: "L", x: x1, y: y1 }, { type: "L", x: x1, y: y0 }, { type: "Z" }];
  // An O (block with a counter) and a bar crossing its right stem, as in a Q.
  const o = [box(0, 0, 7, 14), hole(1, 1, 6, 13)];
  const bar = box(5, 3, 9, 4);
  const corners = { "7,0": 3.5, "6,1": 2.5 };
  const alone = flatten(roundedContours(o, { corners }));
  const withBar = flatten(roundedContours([...o, bar], { corners }));
  // Points of the O away from the bar look the same with and without it.
  for (const pt of [[6.9, 0.1], [6.5, 0.6], [4, 1.05], [5.95, 2.5], [5.6, 1.4], [6.9, 2.9]]) {
    assert.equal(winding(withBar, pt), winding(alone, pt), `cambió en ${pt}`);
  }
  // The bar is there and its own corners stay sharp.
  assert.equal(winding(withBar, [8.95, 3.05]), 1);
  assert.equal(winding(withBar, [5.05, 3.95]), 1);
  // The corner tool gives the O's corners the radius they had without the
  // bar, and the corners where the bar crosses the stem are not corners of
  // any shape.
  const radius = (list, k) => list.find((c) => c.key === k)?.radius;
  const before = outlineCorners(o, { corners });
  const found = outlineCorners([...o, bar], { corners });
  for (const k of ["7,0", "6,1"]) assert.ok(Math.abs(radius(found, k) - radius(before, k)) < 1e-9, `cambió el radio de ${k}`);
  assert.ok(Math.abs(radius(found, "6,1") - 2.5) < 1e-6);
  assert.ok(found.some((c) => c.key === "9,3"));
  assert.ok(!found.some((c) => c.key === "7,3" || c.key === "6,4"));
});

test("outlines: corners buried inside another shape are not offered", () => {
  const box = (x0, y0, x1, y1) => [{ type: "M", x: x0, y: y0 }, { type: "L", x: x1, y: y0 }, { type: "L", x: x1, y: y1 }, { type: "L", x: x0, y: y1 }, { type: "Z" }];
  const found = outlineCorners([box(0, 0, 6, 6), box(2, 2, 8, 4)], {}).map((c) => c.key);
  assert.ok(!found.includes("2,2") && !found.includes("2,4"));
  assert.ok(found.includes("8,2") && found.includes("6,6"));
});

test("stars and regular polygons fill their box and follow their settings", () => {
  const box = { x0: 1, y0: 2, x1: 5, y1: 6, corner: "bl", mode: "add" };
  const pts = (piece) => pieceContour(piece).filter((c) => c.type !== "Z").map((c) => [c.x, c.y]);
  const star = pts({ ...box, shape: "star" });
  assert.equal(star.length, 10); // five points by default
  assert.equal(pts({ ...box, shape: "star", n: 7 }).length, 14);
  assert.equal(pts({ ...box, shape: "ngon" }).length, 6); // hexagon by default
  assert.equal(pts({ ...box, shape: "ngon", n: 99 }).length, 12); // clamped to 5–12
  assert.equal(pts({ ...box, shape: "ngon", n: 2 }).length, 5);
  for (const shape of ["star", "ngon"]) {
    const q = pts({ ...box, shape });
    assert.deepEqual([Math.min(...q.map((a) => a[0])), Math.max(...q.map((a) => a[0]))], [1, 5]);
    assert.deepEqual([Math.min(...q.map((a) => a[1])), Math.max(...q.map((a) => a[1]))], [2, 6]);
  }
  // A smaller inner radius makes sharper points.
  const inner = (p) => Math.hypot(p[0] - 3, p[1] - 4);
  assert.ok(inner(pts({ ...box, shape: "star", inner: 0.2 })[1]) < inner(pts({ ...box, shape: "star", inner: 0.7 })[1]));
  // Mirrored upside down, the tip points down.
  const flipped = mirrorPiece(normalizePiece({ ...box, shape: "star" }), { v: 8 });
  assert.equal(pts(flipped)[0][1], pts(flipped).reduce((m, q) => Math.min(m, q[1]), 99));
});

test("a star cut from a block leaves a hole with its points", () => {
  const cells = [];
  for (let c = 0; c < 8; c++) for (let r = 0; r < 8; r++) cells.push(`${c},${r}`);
  const out = squareGlyphContours(cells, { pieces: [{ shape: "star", mode: "cut", x0: 1, y0: 1, x1: 7, y1: 7, corner: "bl" }] });
  assert.equal(out.length, 2);
});

test("corners next to curves can be rounded too", () => {
  const cells = block(0, 0, 2, 14);
  const q = (x0, y0, x1, y1, corner) => ({ shape: "quarter", mode: "add", x0, y0, x1, y1, corner });
  // Two bowls overlapping: a straight edge meets an arc, and the tips meet.
  const pieces = [q(2, 0, 7, 8, "tl"), q(2, 6, 8, 14, "bl")];
  const found = pieceGlyphCorners(cells, { pieces });
  const keys = found.map((c) => c.key);
  assert.ok(keys.includes("8,6") && keys.includes("6.842,6"), "line meeting a curve is a corner");
  const corners = { "8,6": 1, "6.842,6": 0.5 };
  const contours = squareGlyphContours(cells, { pieces, corners });
  const rounded = pieceGlyphCorners(cells, { pieces, corners });
  assert.ok(rounded.find((c) => c.key === "8,6").radius > 0.3);
  assert.ok(rounded.find((c) => c.key === "6.842,6").radius > 0.1);
  const polys = flatten(contours);
  for (let i = 0; i < 3000; i++) {
    const p = [((i * 0.6180339887) % 1) * 10 - 1, ((i * 0.7548776662 + 0.1) % 1) * 16 - 1];
    assert.ok([0, 1].includes(winding(polys, p)), `winding ${winding(polys, p)} at ${p}`);
  }
  // The outer corner at (8,6) loses ink; the exact curves stay curves.
  assert.equal(winding(polys, [7.98, 6.02]), 0);
  assert.ok(contours.flat().every((c) => ["M", "L", "C", "Z"].includes(c.type)));
});

test("two arcs meeting in a point (a cusp) can be rounded", () => {
  const cells = [];
  const pieces = [
    { shape: "ellipse", mode: "add", x0: 0, y0: 0, x1: 6, y1: 6, corner: "bl" },
    { shape: "ellipse", mode: "add", x0: 4, y0: 0, x1: 10, y1: 6, corner: "bl" },
  ];
  const found = pieceGlyphCorners(cells, { pieces });
  const notches = found.filter((c) => c.turn === 3);
  assert.equal(notches.length, 2, "the two notches where the circles cross");
  const corners = Object.fromEntries(notches.map((c) => [c.key, 1]));
  const contours = squareGlyphContours(cells, { pieces, corners });
  const polys = flatten(contours);
  for (const n of notches) {
    const rounded = pieceGlyphCorners(cells, { pieces, corners }).find((c) => c.key === n.key);
    assert.ok(rounded.radius > 0.5, "gets its radius");
    // The pointed notch is filled in a little.
    assert.equal(winding(polys, [n.x, n.y + (n.y > 3 ? -0.05 : 0.05)]), 1);
  }
  for (let i = 0; i < 3000; i++) {
    const p = [((i * 0.6180339887) % 1) * 12 - 1, ((i * 0.7548776662 + 0.1) % 1) * 8 - 1];
    assert.ok([0, 1].includes(winding(polys, p)), `winding ${winding(polys, p)} at ${p}`);
  }
});


test("rect, ring and arc pieces leave the right ink", () => {
  const ring = { shape: "ring", x0: 0, y0: 0, x1: 4, y1: 4, inner: 0.5 };
  const arc = { shape: "arc", corner: "bl", x0: 0, y0: 0, x1: 4, y1: 4, inner: 0.5 };
  const rect = { shape: "rect", x0: 0, y0: 0, x1: 2, y1: 2 };
  const winding = (cs, pt) => windingAt(cs, pt);
  const ringCs = contoursWithPieces([], [ring]);
  assert.equal(winding(ringCs, [2, 2]), 0, "hole");
  assert.notEqual(winding(ringCs, [0.5, 2]), 0, "ring body");
  const arcCs = contoursWithPieces([], [arc]);
  assert.equal(winding(arcCs, [0.5, 0.5]), 0, "inside the inner radius");
  assert.notEqual(winding(arcCs, [3.5, 0.3]), 0, "on the arc band");
  assert.equal(winding(arcCs, [3.5, 3.5]), 0, "outside the arc");
  assert.notEqual(winding(contoursWithPieces([], [rect]), [1, 1]), 0);
});

// Corners with a big radius used to leave a hairline spike of ink: the cut-out
// bit closed along the letter's own edge (the S of Letritas, its diagonal).
test("a rounded corner leaves no spike along the edge it was cut from", () => {
  const nodes = [[0, 0], [8, 0], [8, 5], [3, 9], [8, 9], [8, 14], [0, 14], [0, 9.071], [5, 5], [0, 5]]
    .map(([x, y]) => ({ x, y, in: null, out: null }));
  const raw = outlineToCommands([{ closed: true, nodes }]);
  const corners = { "8,5": 3.5, "0,9.071": 3.5, "8,0": 3.5, "0,14": "max" };
  const [contour] = roundedContours(raw, { rounding: 0, corners });
  const points = contour.filter((c) => c.type !== "Z").map((c) => [c.x, c.y])
    .filter((q, i, all) => Math.hypot(q[0] - all[(i + 1) % all.length][0], q[1] - all[(i + 1) % all.length][1]) > 1e-9);
  // The sharp corners are gone: nothing is left at (8,5) or (0,9.071).
  for (const [x, y] of [[8, 5], [0, 9.071]]) {
    assert.ok(!points.some(([px, py]) => Math.hypot(px - x, py - y) < 0.05), `queda una punta en ${x},${y}`);
  }
  // And no vertex turns straight back on itself.
  points.forEach((q, i) => {
    const p = points[(i - 1 + points.length) % points.length], r = points[(i + 1) % points.length];
    const a = [q[0] - p[0], q[1] - p[1]], b = [r[0] - q[0], r[1] - q[1]];
    const cos = (a[0] * b[0] + a[1] * b[1]) / (Math.hypot(...a) * Math.hypot(...b));
    assert.ok(cos > -0.999, `el contorno vuelve sobre sí mismo en ${q}`);
  });
});
