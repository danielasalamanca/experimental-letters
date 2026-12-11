import { test } from "node:test";
import assert from "node:assert/strict";
import { knifeCut } from "../js/knife.js";
import { outlineToCommands } from "../js/nodes.js";

const node = (x, y, i = null, o = null) => ({ x, y, in: i, out: o });
const rect = (x0, y0, x1, y1) => ({ closed: true, nodes: [node(x0, y0), node(x1, y0), node(x1, y1), node(x0, y1)] });
const hole = (x0, y0, x1, y1) => ({ closed: true, nodes: [node(x0, y0), node(x0, y1), node(x1, y1), node(x1, y0)] });
const K = 0.5522847498;
const circle = (cx, cy, r) => ({ closed: true, nodes: [
  node(cx + r, cy, [0, -K * r], [0, K * r]),
  node(cx, cy + r, [K * r, 0], [-K * r, 0]),
  node(cx - r, cy, [0, K * r], [0, -K * r]),
  node(cx, cy - r, [-K * r, 0], [K * r, 0]),
] });

// Each contour as a polygon.
const polygons = (outline) => outlineToCommands(outline).map((cmds) => {
  const pts = [];
  for (const c of cmds) {
    if (c.type === "Z") continue;
    if (c.type === "C") {
      const [x0, y0] = pts[pts.length - 1];
      for (let k = 1; k < 64; k++) {
        const t = k / 64, u = 1 - t;
        pts.push([
          u * u * u * x0 + 3 * u * u * t * c.x1 + 3 * u * t * t * c.x2 + t * t * t * c.x,
          u * u * u * y0 + 3 * u * u * t * c.y1 + 3 * u * t * t * c.y2 + t * t * t * c.y,
        ]);
      }
    }
    pts.push([c.x, c.y]);
  }
  return pts;
});

function winding(polys, [x, y]) {
  let w = 0;
  for (const pts of polys) {
    pts.forEach(([x0, y0], i) => {
      const [x1, y1] = pts[(i + 1) % pts.length];
      const cross = (x1 - x0) * (y - y0) - (x - x0) * (y1 - y0);
      if (y0 <= y && y1 > y && cross > 0) w++;
      else if (y0 > y && y1 <= y && cross < 0) w--;
    });
  }
  return w;
}

// The cut must not change the ink: same winding (0 or 1) everywhere.
function sameInk(before, after) {
  const a = polygons(before), b = polygons(after);
  for (let i = 0; i < 80; i++) {
    for (let j = 0; j < 80; j++) {
      const p = [-0.5 + i * 0.0887, -0.5 + j * 0.0893];
      assert.equal(winding(b, p), winding(a, p), `at ${p}`);
    }
  }
}

const signedArea = (pts) => pts.reduce((s, [x, y], i) => {
  const [px, py] = pts[(i + 1) % pts.length];
  return s + (x * py - px * y) / 2;
}, 0);

test("a square cut across gives two closed halves", () => {
  const before = [rect(0, 0, 4, 4)];
  const { outline, pieces } = knifeCut(before, [-1, 1.5], [5, 1.5]);
  assert.equal(outline.length, 2);
  assert.deepEqual(pieces, [0, 1]);
  const areas = polygons(outline).map(signedArea).sort((p, q) => p - q);
  assert.ok(Math.abs(areas[0] - 6) < 1e-4 && Math.abs(areas[1] - 10) < 1e-4, `${areas}`);
  assert.ok(outline.every((c) => c.nodes.length === 4));
  sameInk(before, outline);
});

test("a cut that doesn't go all the way across does nothing", () => {
  assert.equal(knifeCut([rect(0, 0, 4, 4)], [-1, 2], [2, 2]), null);
  assert.equal(knifeCut([rect(0, 0, 4, 4)], [1, 2], [3, 2]), null);
  assert.equal(knifeCut([rect(0, 0, 4, 4)], [-1, 6], [5, 6]), null);
});

test("a cut corner to corner reuses the corner nodes", () => {
  const before = [rect(0, 0, 4, 4)];
  const { outline } = knifeCut(before, [-1, -1], [5, 5]);
  assert.equal(outline.length, 2);
  assert.deepEqual(outline.map((c) => c.nodes.length), [3, 3]);
  sameInk(before, outline);
});

test("a cut along an edge or past a corner leaves the shape alone", () => {
  for (const [a, b] of [[[-1, 4], [5, 4]], [[-1, 0], [5, 0]], [[-1, 1], [1, -1]]]) {
    const cut = knifeCut([rect(0, 0, 4, 4)], a, b);
    if (cut) {
      assert.equal(cut.outline.length, 1);
      sameInk([rect(0, 0, 4, 4)], cut.outline);
    }
  }
});

test("a circle keeps its curves", () => {
  const before = [circle(3, 3, 2.5)];
  const { outline } = knifeCut(before, [0, 2.2], [6, 4.1]);
  assert.equal(outline.length, 2);
  for (const pts of polygons(outline)) {
    for (const [x, y] of pts) {
      const onCircle = Math.abs(Math.hypot(x - 3, y - 3) - 2.5) < 0.01;
      const onCut = Math.abs((y - 2.2) * 6 - x * 1.9) / Math.hypot(6, 1.9) < 0.01;
      assert.ok(onCircle || onCut, `${x},${y}`);
    }
  }
  sameInk(before, outline);
});

test("cutting through a ring gives two C shapes", () => {
  const before = [rect(0, 0, 6, 6), hole(2, 2, 4, 4)];
  const { outline } = knifeCut(before, [3.1, -1], [3.1, 7]);
  assert.equal(outline.length, 2);
  assert.ok(polygons(outline).every((p) => signedArea(p) > 0));
  sameInk(before, outline);
});

test("cutting one side of a ring opens it into one shape", () => {
  const before = [rect(0, 0, 6, 6), hole(2, 2, 4, 4)];
  const { outline } = knifeCut(before, [3.1, -1], [3.1, 3]);
  assert.equal(outline.length, 1);
  sameInk(before, outline);
});

test("only the shapes the line crosses are cut", () => {
  const before = [rect(0, 0, 2, 2), rect(3, 0, 5, 2), rect(0, 3, 5, 5)];
  const { outline, pieces } = knifeCut(before, [1, -1], [1, 2.5]);
  assert.equal(outline.length, 4);
  assert.deepEqual(pieces, [0, 1]);
  sameInk(before, outline);
});

test("a shape with several arms is cut into all its parts", () => {
  // A U: the line goes through both arms.
  const u = { closed: true, nodes: [[0, 0], [5, 0], [5, 5], [3.5, 5], [3.5, 2], [1.5, 2], [1.5, 5], [0, 5]].map(([x, y]) => node(x, y)) };
  const { outline } = knifeCut([u], [-1, 3.3], [6, 3.3]);
  assert.equal(outline.length, 3);
  sameInk([u], outline);
});
