import { test } from "node:test";
import assert from "node:assert/strict";
import {
  thickenOutline, normalizeContours, compatible, incompatibility, interpolateContours, instances,
  normalizeAxis, weightT, masterPair, atWeight, makeBold, refreshBold, mastersReport,
} from "../js/masters.js";
import { commandsToOutline, outlineToCommands } from "../js/nodes.js";
import { normalizeFont, advanceWidth, createGlyph } from "../js/model.js";
import { verticalExtent } from "../js/shapes.js";

const square = (x0, y0, x1, y1, ccw = true) => {
  const pts = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  if (!ccw) pts.reverse();
  return [{ type: "M", x: pts[0][0], y: pts[0][1] }, ...pts.slice(1).map(([x, y]) => ({ type: "L", x, y })), { type: "Z" }];
};
const xs = (outline) => outline.flatMap((c) => c.nodes.map((n) => n.x));
const ys = (outline) => outline.flatMap((c) => c.nodes.map((n) => n.y));
const close = (a, b) => Math.abs(a - b) < 1e-9;

test("thickening a square moves every side out", () => {
  const out = thickenOutline(commandsToOutline([square(0, 0, 2, 3)]), 0.5);
  assert.deepEqual([Math.min(...xs(out)), Math.max(...xs(out)), Math.min(...ys(out)), Math.max(...ys(out))], [-0.5, 2.5, -0.5, 3.5]);
});

test("thickening a ring makes its hole smaller, whatever the direction", () => {
  for (const ccw of [true, false]) {
    const ring = commandsToOutline([square(0, 0, 6, 6, ccw), square(2, 2, 4, 4, !ccw)]);
    const out = thickenOutline(ring, 0.5);
    const outer = out[0].nodes, hole = out[1].nodes;
    assert.ok(close(Math.min(...outer.map((n) => n.x)), -0.5));
    assert.ok(close(Math.min(...hole.map((n) => n.x)), 2.5));
    assert.ok(close(Math.max(...hole.map((n) => n.x)), 3.5));
  }
});

test("a thickened circle stays round", () => {
  const K = 0.5522847498;
  const r = 2;
  const circle = [[
    { type: "M", x: r, y: 0 },
    { type: "C", x1: r, y1: K * r, x2: K * r, y2: r, x: 0, y: r },
    { type: "C", x1: -K * r, y1: r, x2: -r, y2: K * r, x: -r, y: 0 },
    { type: "C", x1: -r, y1: -K * r, x2: -K * r, y2: -r, x: 0, y: -r },
    { type: "C", x1: K * r, y1: -r, x2: r, y2: -K * r, x: r, y: 0 },
    { type: "Z" },
  ]];
  const out = outlineToCommands(thickenOutline(commandsToOutline(circle), 1));
  const first = out[0][1];
  assert.ok(close(first.x, 0) && close(first.y, 3));
  assert.ok(Math.abs(first.x1 - 3) < 1e-9 && Math.abs(first.y1 - K * 3) < 1e-9);
  assert.ok(compatible(normalizeContours(circle), out));
});

test("compatibility and interpolation", () => {
  const a = normalizeContours([square(0, 0, 2, 2)]);
  const b = normalizeContours([square(-1, -1, 3, 3)]);
  assert.ok(compatible(a, b));
  const mid = interpolateContours(a, b, 0.5);
  assert.deepEqual(mid[0].filter((c) => c.type !== "Z").map((c) => [c.x, c.y]), [[-0.5, -0.5], [2.5, -0.5], [2.5, 2.5], [-0.5, 2.5]]);
  const tri = normalizeContours([[{ type: "M", x: 0, y: 0 }, { type: "L", x: 1, y: 0 }, { type: "L", x: 0, y: 1 }, { type: "Z" }]]);
  assert.ok(!compatible(a, tri));
  assert.match(incompatibility(a, tri), /4 punto\(s\) en Regular y 3/);
  assert.match(incompatibility(a, [...b, ...b]), /1 contorno\(s\)/);
});

test("weights between the masters", () => {
  assert.deepEqual(instances({ min: 400, max: 800 }).map((i) => i.name), ["Regular", "Medium", "SemiBold", "Bold", "ExtraBold"]);
  assert.deepEqual(instances({ min: 400, max: 750 }).map((i) => i.weight), [400, 500, 600, 700, 750]);
  assert.equal(weightT({ min: 400, max: 800 }, 600), 0.5);
  assert.deepEqual(normalizeAxis({ min: 800, max: 400 }), { min: 800, max: 900, thicken: 20, contrast: 0.6 });
  assert.equal(normalizeAxis({ contrast: 3 }).contrast, 1);
});

function font() {
  const f = normalizeFont(null);
  f.grid = "squares";
  f.glyphs.l.cells = ["0,0", "0,1", "0,2", "0,3"];
  f.glyphs.l.cols = 1;
  return f;
}

test("a letter gets an automatic bold master: wider ink, same sidebearings", () => {
  const f = font();
  const pair = masterPair(f, "l");
  assert.equal(pair.status, "ok");
  const bx = pair.bold.flatMap((c) => c.filter((q) => q.type !== "Z").map((q) => q.x));
  // 20 u = 0.4 cells per side; drawn from x = 0, so the sidebearing is kept.
  assert.ok(close(Math.min(...bx), 0) && close(Math.max(...bx), 1.8));
  assert.equal(pair.advance[1] - pair.advance[0], 40);
  const mid = atWeight(f, "l", 600);
  assert.equal(mid.advance, pair.advance[0] + 20);
});

test("an automatic bold master follows the Regular; an edited one doesn't", () => {
  const f = font();
  refreshBold(f, "l");
  f.glyphs.l.cells.push("0,4");
  assert.ok(Math.max(...ys(refreshBold(f, "l").outline)) > 5);
  f.glyphs.l.bold.auto = false;
  f.glyphs.l.cells.push("0,5");
  const pair = masterPair(f, "l");
  assert.equal(pair.status, "ok"); // same structure: a taller bar
  f.glyphs.l.cells.push("0,8"); // a separate dot: one more contour
  assert.equal(masterPair(f, "l").status, "incompatible");
  assert.ok(mastersReport(f, ["l"]).incompatible.includes("l"));
});

test("accented letters use the masters of their parts", () => {
  const f = font();
  f.glyphs.i.cells = ["0,0", "0,1", "0,2"];
  f.glyphs.i.cols = 1;
  f.glyphs["´"] = createGlyph({ cols: 1, cells: ["0,0"] });
  f.glyphs["í"] = createGlyph({ cols: 1, components: [{ glyph: "i", dx: 0, dy: 0 }, { glyph: "´", dx: 0, dy: 4 }] });
  const pair = masterPair(f, "í");
  assert.equal(pair.status, "ok");
  assert.equal(pair.regular.length, 2);
  assert.ok(compatible(pair.regular, pair.bold));
  assert.equal(pair.advance[1], advanceWidth(f, f.glyphs["í"]) + 40);
});

test("bold masters survive saving", () => {
  const f = font();
  refreshBold(f, "l");
  f.glyphs.l.bold.auto = false;
  const again = normalizeFont(JSON.parse(JSON.stringify(f)));
  assert.equal(again.glyphs.l.bold.auto, false);
  assert.deepEqual(again.glyphs.l.bold.outline, f.glyphs.l.bold.outline);
  assert.deepEqual(again.axis, { min: 400, max: 800, thicken: 20, contrast: 0.6 });
  assert.equal(makeBold(f, f.glyphs.l).auto, true);
});

import { copyRegular, matchOutline } from "../js/masters.js";

// An "n" on the dot grid: two stems joined by a bar at the top.
function nCells(cols, stem, height = 9, bar = 2) {
  const cells = [];
  for (let r = 0; r < height; r++) {
    for (let c = 0; c < cols; c++) {
      const inStem = c < stem || c >= cols - stem;
      if (inStem || r >= height - bar) cells.push(`${c},${r}`);
    }
  }
  return cells;
}

test("a bold master drawn on the grid, wider, interpolates with the Regular", () => {
  const f = font();
  f.glyphs.n.cells = nCells(9, 1);
  f.glyphs.n.cols = 9;
  const bold = copyRegular(f, f.glyphs.n);
  bold.cells = nCells(13, 3, 9, 3);
  bold.cols = 13;
  f.glyphs.n.bold = bold;
  const again = normalizeFont(JSON.parse(JSON.stringify(f)));
  assert.equal(again.glyphs.n.bold.cols, 13);
  const pair = masterPair(again, "n");
  assert.equal(pair.status, "ok");
  assert.equal(pair.advance[1] - pair.advance[0], 4 * 50);
  const mid = atWeight(again, "n", 600);
  const xs = mid.contours.flat().filter((c) => c.type !== "Z").map((c) => c.x);
  assert.equal(Math.max(...xs), 11); // halfway between 9 and 13 columns
});

test("contours are matched whatever their order, start point and direction", () => {
  const sq = (x0, y0, x1, y1) => commandsToOutline([square(x0, y0, x1, y1)])[0];
  const regular = [sq(0, 0, 1, 1), sq(3, 0, 4, 1)];
  const turned = (c, r) => ({ ...c, nodes: [...c.nodes.slice(r), ...c.nodes.slice(0, r)] });
  const back = (c) => ({ ...c, nodes: [...c.nodes].reverse() });
  const bold = [back(turned(sq(5, 0, 7, 2), 2)), turned(sq(0, 0, 2, 2), 1)];
  const { outline, reason } = matchOutline(regular, bold);
  assert.equal(reason, undefined);
  assert.deepEqual(outline[0].nodes.map((n) => [n.x, n.y]), [[0, 0], [2, 0], [2, 2], [0, 2]]);
  assert.deepEqual(outline[1].nodes.map((n) => [n.x, n.y]), [[5, 0], [7, 0], [7, 2], [5, 2]]);
  const tri = commandsToOutline([[{ type: "M", x: 0, y: 0 }, { type: "L", x: 1, y: 0 }, { type: "L", x: 0, y: 1 }, { type: "Z" }]])[0];
  assert.match(matchOutline(regular, [tri, bold[1]]).reason, /4 punto/);
});

// Heights of the nodes of contours, rounded.
const nodeYs = (contours) => [...new Set(contours.flatMap((c) => c.filter((q) => q.type !== "Z").map((q) => Math.round(q.y * 1000) / 1000)))].sort((a, b) => a - b);

test("the automatic bold keeps heights and thickens horizontals less (contrast)", () => {
  const f = font();
  f.overshoot = 0;
  const { xHeight } = f.metrics;
  // A bar floating between the baseline and the x-height, and a stem from
  // the baseline to the x-height.
  f.glyphs["-"].cells = ["0,4", "1,4", "2,4"];
  f.glyphs["-"].cols = 3;
  f.glyphs.l.cells = Array.from({ length: xHeight }, (_, r) => `0,${r}`);
  const d = 20 / f.cell;
  // The stem keeps its height: from the baseline to the x-height.
  assert.deepEqual(nodeYs(masterPair(f, "l").bold), [0, xHeight]);
  // The bar grows 60 % of the stems' growth, up and down.
  const bar = nodeYs(masterPair(f, "-").bold);
  assert.ok(close(bar[0], 4 - d * 0.6) && close(bar[1], 5 + d * 0.6), bar.join(" "));
  // With contrast 100 % it grows as much as the stems.
  f.axis.contrast = 1;
  const even = nodeYs(masterPair(f, "-").bold);
  assert.ok(close(even[0], 4 - d) && close(even[1], 5 + d), even.join(" "));
});

test("a bar on the x-height grows inward, so the letter doesn't get taller", () => {
  const f = font();
  f.overshoot = 0;
  const { xHeight } = f.metrics;
  // A "T"-like shape: a bar at the top (x-height) on a stem.
  f.glyphs.t.cols = 3;
  f.glyphs.t.cells = [...Array.from({ length: xHeight }, (_, r) => `1,${r}`), `0,${xHeight - 1}`, `2,${xHeight - 1}`];
  const ys = nodeYs(masterPair(f, "t").bold);
  assert.equal(ys[0], 0);
  assert.equal(ys[ys.length - 1], xHeight);
  // The underside of the bar moved down: the bar is thicker.
  const d = 20 / f.cell;
  assert.ok(ys.some((y) => close(y, xHeight - 1 - d * 0.6)), ys.join(" "));
});

test("a stored automatic bold master is made again when its settings change", () => {
  const f = font();
  const first = refreshBold(f, "l");
  const width = (b) => Math.max(...b.outline.flatMap((c) => c.nodes.map((n) => n.x)));
  f.axis.thicken = 40;
  const again = refreshBold(f, "l");
  assert.notEqual(again, first);
  assert.ok(width(again) > width(first));
  // An edited one stays as it is.
  again.auto = false;
  f.axis.contrast = 0.2;
  assert.equal(refreshBold(f, "l"), again);
});

// A V drawn with nodes had a tiny stub running backwards at the start of its
// contour: the side of the ink was read from it and the "bold" came out 22 %
// thinner than the Regular.
test("a tiny backwards stub doesn't make thickening thin the letter", () => {
  const nodes = [[2, 1], [2, 0.98], [2, 1.02], [2, 2], [0, 2], [0, 0], [2, 0]]
    .map(([x, y]) => ({ x, y, in: null, out: null }));
  const [out] = thickenOutline([{ closed: true, nodes }], 0.2);
  const xs = out.nodes.map((n) => n.x);
  assert.ok(Math.abs(Math.max(...xs) - 2.2) < 1e-6 && Math.abs(Math.min(...xs) + 0.2) < 1e-6, `${xs}`);
  // The stub moves as one with its side.
  for (const n of out.nodes.slice(0, 3)) assert.ok(Math.abs(n.x - 2.2) < 1e-6, `${n.x}`);
});

// Round corners next to a metric line used to leave a notch: the node on the
// line was put back, the one just under it stayed higher.
test("the automatic bold keeps round corners smooth under the metric lines", () => {
  const f = normalizeFont(null);
  const top = f.metrics.capHeight, r = 0.5;
  const node = (x, y, i = null, o = null) => ({ x, y, in: i, out: o });
  // The top right corner as three arcs, with nodes just below and just inside
  // the overshoot zone of the cap height (12 units, 0.24 cells).
  const angles = [0, 25, 33, 90];
  const arc = angles.map((deg, i) => {
    const t = (deg * Math.PI) / 180;
    const handle = (other) => (4 / 3) * Math.tan(((other - deg) * Math.PI) / 720) * r;
    const along = (h) => h && [-Math.sin(t) * h, Math.cos(t) * h];
    return node(3 - r + r * Math.cos(t), top - r + r * Math.sin(t),
      i > 0 ? along(handle(angles[i - 1])) : null, i < 3 ? along(handle(angles[i + 1])) : null);
  });
  f.glyphs.I.outline = [{ closed: true, nodes: [
    node(0, 0), node(3, 0), ...arc, node(r, top, null, [-0.2761, 0]), node(0, top - r, [0, 0.2761]),
  ] }];
  f.glyphs.I.cols = 3;
  const bold = outlineToCommands(makeBold(f, f.glyphs.I).outline);
  const [lo, hi] = verticalExtent(bold);
  assert.ok(Math.abs(hi - top) < 1e-6 && Math.abs(lo) < 1e-6, `${lo} ${hi}`);
  // Up the right side and round the corner, the outline only ever rises.
  const right = bold[0].filter((c) => c.type !== "Z" && c.x > 2)
    .filter((c, i, all) => i === 0 || Math.hypot(c.x - all[i - 1].x, c.y - all[i - 1].y) > 1e-9);
  const low = right.findIndex((c) => Math.abs(c.y) < 1e-6);
  const upward = [...right.slice(low), ...right.slice(0, low)];
  upward.reduce((y, c) => { assert.ok(c.y >= y - 1e-6, `baja a ${c.y} después de ${y}`); return c.y; }, -1);
});

// The bottom of the counter of a V: rounded more tightly than the weight
// added, its nodes stuck out past the walls as two little teeth.
test("a tight inner corner closes into a sharp one when thickened", () => {
  const node = (x, y, i = null, o = null) => ({ x, y, in: i, out: o });
  const k = 0.3 * 0.5523;
  const nodes = [
    node(0, 0), node(4, 0), node(4, 4), node(3, 4),
    node(3, 1.3, null, [0, -k]), node(2.7, 1, [k, 0]),
    node(1.3, 1, null, [-k, 0]), node(1, 1.3, [0, -k]),
    node(1, 4), node(0, 4),
  ];
  const [out] = thickenOutline([{ closed: true, nodes }], 0.4, 0.24);
  for (const [i, x] of [[4, 2.6], [5, 2.6], [6, 1.4], [7, 1.4]]) {
    const n = out.nodes[i];
    assert.ok(Math.abs(n.x - x) < 1e-6 && Math.abs(n.y - 1.24) < 1e-6, `${i}: ${n.x}, ${n.y}`);
  }
  // Rounded more widely than the weight added, it stays round.
  const [light] = thickenOutline([{ closed: true, nodes }], 0.1);
  assert.ok(light.nodes[4].y - light.nodes[5].y > 0.1 && light.nodes[4].x - light.nodes[5].x > 0.1);
});

// The foot of an X: a small corner on the baseline, stretched three times as
// wide by the bold with its height kept, came out as a wave.
test("a small rounded foot doesn't turn into a wave in the automatic bold", () => {
  const f = normalizeFont(null);
  const node = (x, y, i = null, o = null) => ({ x, y, in: i, out: o });
  const nodes = [
    node(0, 2), node(0, 0.231, null, [0, -0.06]),
    node(0.072, 0.091, [-0.04, 0.03], [0.04, -0.03]),
    node(0.227, 0.066, [-0.05, -0.02], [0.2, 0.066]),
    node(0.9, 0.3), node(0.9, 2),
  ];
  f.glyphs.I = { ...createGlyph(1, f.metrics), outline: [{ closed: true, nodes }] };
  const bold = makeBold(f, f.glyphs.I).outline[0].nodes;
  const a = bold.reduce((best, n) => (n.x < 0.5 && n.y < 0.5 && n.y > best.y ? n : best), { y: -1 });
  const b = bold[(bold.indexOf(a) + 1) % bold.length];
  const p = [[a.x, a.y], [a.x + a.out[0], a.y + a.out[1]], [b.x + b.in[0], b.y + b.in[1]], [b.x, b.y]];
  // No inflection: the curve bends the same way from end to end.
  const bends = [];
  for (let t = 0.05; t < 1; t += 0.05) {
    const d1 = [0, 1].map((c) => 3 * ((1 - t) ** 2 * (p[1][c] - p[0][c]) + 2 * (1 - t) * t * (p[2][c] - p[1][c]) + t * t * (p[3][c] - p[2][c])));
    const d2 = [0, 1].map((c) => 6 * ((1 - t) * (p[2][c] - 2 * p[1][c] + p[0][c]) + t * (p[3][c] - 2 * p[2][c] + p[1][c])));
    bends.push(d1[0] * d2[1] - d1[1] * d2[0]);
  }
  assert.ok(bends.every((v) => v > -1e-9) || bends.every((v) => v < 1e-9), bends.map((v) => v.toFixed(4)).join(" "));
});
