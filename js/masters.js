// Masters and weights: a Regular master (the drawing) and a bold master
// (e.g. ExtraBold) make the font variable. Every weight in between is
// interpolated point by point, as in Glyphs, so both masters of a letter
// must be "compatible": the same contours, with the same points, in the
// same order.
//
// The bold master of a letter lives in `glyph.bold`: a glyph of its own,
// with its own width in columns, drawn on the grid or edited with nodes. It
// starts as the Regular thickened by `font.axis.thicken` units on every side
// (an outline); it can also start as a copy of the Regular's grid drawing,
// to redraw it wider. While it is still `auto` (never edited) it follows the
// Regular when that changes. Contours and start points are matched to the
// Regular's automatically, so only the number of contours and points (and
// which sides are curved) has to agree.

import { glyphFinalContours } from "./shapes.js";
import { commandsToOutline, outlineToCommands, cloneOutline } from "./nodes.js";
import { advanceWidth, componentEdited } from "./model.js";

export const WEIGHTS = [
  [100, "Thin"], [200, "ExtraLight"], [300, "Light"], [400, "Regular"], [500, "Medium"],
  [600, "SemiBold"], [700, "Bold"], [800, "ExtraBold"], [900, "Black"],
];

// thicken: units added on each side of vertical strokes; contrast: how much
// horizontal strokes thicken, as a share of that (real bolds thicken their
// horizontals less, which keeps counters open).
export const DEFAULT_AXIS = { min: 400, max: 800, thicken: 20, contrast: 0.6 };

export function normalizeAxis(axis = {}) {
  const num = (v, fallback) => (Number.isFinite(+v) ? +v : fallback);
  let min = Math.round(Math.min(1000, Math.max(1, num(axis.min, DEFAULT_AXIS.min))));
  let max = Math.round(Math.min(1000, Math.max(1, num(axis.max, DEFAULT_AXIS.max))));
  if (max <= min) max = Math.min(1000, min + 100);
  if (max <= min) min = max - 1;
  const thicken = Math.min(400, Math.max(1, num(axis.thicken, DEFAULT_AXIS.thicken)));
  const contrast = Math.round(Math.min(1, Math.max(0, num(axis.contrast, DEFAULT_AXIS.contrast))) * 100) / 100;
  return { min, max, thicken, contrast };
}

export const weightName = (w) => WEIGHTS.find(([v]) => v === w)?.[1] ?? `Peso ${w}`;

// Named weights between the two masters (the masters included).
export function instances(axis) {
  const { min, max } = normalizeAxis(axis);
  const out = WEIGHTS.filter(([w]) => w >= min && w <= max).map(([weight, name]) => ({ weight, name }));
  if (!out.some((i) => i.weight === min)) out.unshift({ weight: min, name: weightName(min) });
  if (!out.some((i) => i.weight === max)) out.push({ weight: max, name: weightName(max) });
  return out;
}

// 0 at the Regular, 1 at the bold master.
export const weightT = (axis, weight) => {
  const { min, max } = normalizeAxis(axis);
  return Math.min(1, Math.max(0, (weight - min) / (max - min)));
};

// --- Contours ---
// Commands in cells (y up): { type: "M" | "L" | "C" | "Z", x, y, x1, y1, x2, y2 }.

// Contours as the node outline writes them, so both masters compare alike.
export const normalizeContours = (contours) => outlineToCommands(commandsToOutline(contours));

const shift = (contours, dx, dy) => contours.map((cmds) => cmds.map((c) => {
  if (c.type === "Z") return { type: "Z" };
  const q = { ...c, x: c.x + dx, y: c.y + dy };
  if (c.type === "C") Object.assign(q, { x1: c.x1 + dx, y1: c.y1 + dy, x2: c.x2 + dx, y2: c.y2 + dy });
  return q;
}));

export const structure = (contours) => contours.map((cmds) => cmds.map((c) => c.type).join("")).join("|");

export const compatible = (a, b) => structure(a) === structure(b);

// Why two masters don't match, in words.
export function incompatibility(a, b, boldName = "el máster grueso") {
  if (a.length !== b.length) return `Regular tiene ${a.length} contorno(s) y ${boldName}, ${b.length}.`;
  for (let i = 0; i < a.length; i++) {
    const na = a[i].filter((c) => c.type !== "Z").length, nb = b[i].filter((c) => c.type !== "Z").length;
    if (na !== nb) return `El contorno ${i + 1} tiene ${na} punto(s) en Regular y ${nb} en ${boldName}.`;
    if (structure([a[i]]) !== structure([b[i]])) return `En el contorno ${i + 1} un tramo es recto en un máster y curvo en el otro.`;
  }
  return "";
}

export function interpolateContours(a, b, t) {
  const lerp = (p, q) => p + (q - p) * t;
  return a.map((cmds, i) => cmds.map((c, j) => {
    const d = b[i][j];
    if (c.type === "Z") return { type: "Z" };
    const q = { type: c.type, x: lerp(c.x, d.x), y: lerp(c.y, d.y) };
    if (c.type === "C") Object.assign(q, { x1: lerp(c.x1, d.x1), y1: lerp(c.y1, d.y1), x2: lerp(c.x2, d.x2), y2: lerp(c.y2, d.y2) });
    return q;
  }));
}

// A short fingerprint of contours, to notice when the Regular changed.
export function signature(contours) {
  const text = contours.map((cmds) => cmds.map((c) => c.type + [c.x, c.y, c.x1, c.y1, c.x2, c.y2]
    .filter((v) => v !== undefined).map((v) => Math.round(v * 1000)).join(",")).join(" ")).join("|");
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(36) + ":" + text.length;
}

// --- Thickening ---
// Every node moves away from the ink by `d` (cells), along the bisector of
// its two sides (a miter), and curve handles grow with their segment, so the
// result keeps exactly the same points: it stays compatible. `dy` (default
// `d`) is how far horizontal sides move: less than `d` gives contrast.

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const unit = (v) => {
  const l = Math.hypot(v[0], v[1]);
  return l < 1e-12 ? null : [v[0] / l, v[1] / l];
};

function cubicPoint(p0, p1, p2, p3, t) {
  const u = 1 - t;
  return [0, 1].map((k) => u * u * u * p0[k] + 3 * u * u * t * p1[k] + 3 * u * t * t * p2[k] + t * t * t * p3[k]);
}

// Each contour as a polyline, for winding tests.
function polylines(outline) {
  return outline.map(({ nodes }) => {
    const pts = [];
    nodes.forEach((a, i) => {
      const b = nodes[(i + 1) % nodes.length];
      const p0 = [a.x, a.y], p3 = [b.x, b.y];
      if (a.out || b.in) {
        const p1 = a.out ? [a.x + a.out[0], a.y + a.out[1]] : p0;
        const p2 = b.in ? [b.x + b.in[0], b.y + b.in[1]] : p3;
        for (let s = 0; s < 8; s++) pts.push(cubicPoint(p0, p1, p2, p3, s / 8));
      } else pts.push(p0);
    });
    return pts;
  });
}

function winding([px, py], polys) {
  let w = 0;
  for (const pts of polys) {
    for (let i = 0; i < pts.length; i++) {
      const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % pts.length];
      const cross = (bx - ax) * (py - ay) - (px - ax) * (by - ay);
      if (ay <= py && by > py && cross > 0) w++;
      else if (ay > py && by <= py && cross < 0) w--;
    }
  }
  return w;
}

// +1 if the ink is on the left of the contour's direction, -1 if on the right.
// Asked beside the longest side: a tiny stub left where two roundings meet can
// run backwards, and would thin the whole contour instead of thickening it.
function inkSide(polys, ci) {
  const pts = polys[ci];
  const length = (i) => Math.hypot(...sub(pts[(i + 1) % pts.length], pts[i]));
  let longest = 0;
  for (let i = 1; i < pts.length; i++) if (length(i) > length(longest)) longest = i;
  const a = pts[longest], b = pts[(longest + 1) % pts.length];
  const t = unit(sub(b, a));
  if (!t) return 1;
  const eps = Math.min(1e-3, length(longest) / 4);
  const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  return winding([mid[0] - t[1] * eps, mid[1] + t[0] * eps], polys) !== 0 ? 1 : -1;
}

// Nodes closer together than this (cells) are one corner for thickening: what
// is left where roundings meet are tiny stubs, often running backwards, whose
// own directions would send each node a different way and open a notch.
const STUB = 0.15;

// For every node, the first and last node of the run of stubs it belongs to.
function stubRuns(nodes) {
  const n = nodes.length;
  const short = nodes.map((a, i) => Math.hypot(nodes[(i + 1) % n].x - a.x, nodes[(i + 1) % n].y - a.y) < STUB);
  const first = short.findIndex((_, i) => !short[(i - 1 + n) % n]);
  const runs = nodes.map((_, i) => [i, i]);
  if (first < 0) return runs; // all of it is tiny: nothing to tell apart
  for (let k = 0; k < n;) {
    const s = (first + k) % n;
    let len = 1;
    while (short[(s + len - 1) % n]) len++;
    for (let m = 0; m < len; m++) runs[(s + m) % n] = [s, (s + len - 1) % n];
    k += len;
  }
  return runs;
}

// Where the lines through `p` along `u` and through `q` along `v` cross, as the
// distance to travel from each point; null if they are (nearly) parallel.
function crossing(p, u, q, v) {
  const den = u[0] * v[1] - u[1] * v[0];
  if (Math.abs(den) < 0.05 * Math.hypot(...u) * Math.hypot(...v)) return null;
  const w = sub(q, p);
  return [(w[0] * v[1] - w[1] * v[0]) / den, (w[0] * u[1] - w[1] * u[0]) / den];
}

// Whether the contour goes from node `i` to node `j` (and on to the straight
// side after it) without ever turning back on itself. `a` is the node before
// `i`; stubs are too short to say anything.
function smoothRun(nodes, a, i, j) {
  const n = nodes.length;
  const at = (node) => [node.x, node.y];
  let heading = unit(sub(at(nodes[i]), at(nodes[a])));
  for (let k = i; ; k = (k + 1) % n) {
    const p = nodes[k], q = nodes[(k + 1) % n];
    const chord = sub(at(q), at(p));
    if (Math.hypot(...chord) >= STUB || k === j) {
      for (const t of [unit(p.out ?? chord) ?? unit(chord), unit(q.in ? [-q.in[0], -q.in[1]] : chord) ?? unit(chord)]) {
        if (!t) continue;
        if (heading[0] * t[0] + heading[1] * t[1] < -0.2) return false;
        heading = t;
      }
    }
    if (k === j) return true;
  }
}

// An inner corner rounded more tightly than the weight added: past the point
// where its two straight sides now cross there is no room for the round, and
// its nodes would stick out as little teeth. They all close into that point.
function sharpenTightCorners(nodes, moved, reach, side) {
  const n = nodes.length;
  const at = (node) => [node.x, node.y];
  const length = (i) => Math.hypot(...sub(at(nodes[(i + 1) % n]), at(nodes[i])));
  const anchor = (i) => !nodes[i].out && !nodes[(i + 1) % n].in && length(i) >= STUB;
  for (let a = 0; a < n; a++) {
    if (!anchor(a)) continue;
    const i = (a + 1) % n; // the corner starts where this straight side ends
    let j = i, around = 0;
    while (!anchor(j) && around <= reach) { around += length(j); j = (j + 1) % n; }
    if (j === i || around > reach || !anchor(j)) continue;
    const tin = unit(sub(at(nodes[i]), at(nodes[a])));
    const tout = unit(sub(at(nodes[(j + 1) % n]), at(nodes[j])));
    // Only a corner that turns away from the ink, and rounded smoothly from one side into the other.
    if ((tin[1] * tout[0] - tin[0] * tout[1]) * side <= 0) continue;
    if (!smoothRun(nodes, a, i, j)) continue;
    const t = crossing(at(moved[i]), tin, at(moved[j]), tout);
    // On a corner with room, the first node comes before the crossing and the last one after it.
    if (!t || (t[0] >= -1e-6 && t[1] <= 1e-6)) continue;
    const p = [moved[i].x + tin[0] * t[0], moved[i].y + tin[1] * t[0]];
    if (Math.hypot(...sub(p, at(nodes[i]))) > reach) continue;
    for (let k = i; ; k = (k + 1) % n) {
      [moved[k].x, moved[k].y] = p;
      if (k !== i && moved[k].in) moved[k].in = [0, 0];
      if (k !== j && moved[k].out) moved[k].out = [0, 0];
      if (k === j) break;
    }
  }
}

// A curve whose handles reach past the point where their two directions cross
// turns into a wave: it happens when thickening stretches a small corner much
// more one way than the other. Where the Regular's curve didn't wave, its
// directions are stretched like the curve itself (smooth nodes stay smooth) and
// its handles go back to the same share of the way to where they cross.
function untwist(before, after) {
  const n = after.nodes.length;
  const nodes = after.nodes.map((q) => ({ ...q, in: q.in && [...q.in], out: q.out && [...q.out] }));
  const shares = (a, b) => {
    const u = a.out && unit(a.out), v = b.in && unit(b.in);
    const t = u && v && crossing([a.x, a.y], u, [b.x, b.y], v);
    if (!t || t[0] <= 0 || t[1] <= 0) return null;
    return { u, v, reach: t, share: [Math.hypot(...a.out) / t[0], Math.hypot(...b.in) / t[1]] };
  };
  const waves = (s) => !s || s.share.some((v) => v > 1);
  const aim = (h, dir) => dir && h && [dir[0] * Math.hypot(...h), dir[1] * Math.hypot(...h)];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const a = before.nodes[i], b = before.nodes[j];
    // Only small corners: tilting the end of a long curve would reshape it.
    const curved = (k) => before.nodes[k].out || before.nodes[(k + 1) % n].in;
    const long = (k) => curved(k) && Math.hypot(before.nodes[(k + 1) % n].x - before.nodes[k].x, before.nodes[(k + 1) % n].y - before.nodes[k].y) > 1;
    if ([(i - 1 + n) % n, i, j].some(long)) continue;
    const was = shares(a, b);
    if (waves(was) || !waves(shares(nodes[i], nodes[j]))) continue;
    const ratio = [[b.x - a.x, nodes[j].x - nodes[i].x], [b.y - a.y, nodes[j].y - nodes[i].y]]
      .map(([o, q]) => (o * q > 0 ? q / o : 1));
    const stretch = (v) => unit([v[0] * ratio[0], v[1] * ratio[1]]);
    for (const [k, side, other, dir] of [[i, "out", "in", was.u], [j, "in", "out", was.v]]) {
      const old = before.nodes[k][other] && unit(before.nodes[k][other]);
      const smooth = old && old[0] * dir[0] + old[1] * dir[1] < -0.98;
      const tilted = stretch(dir);
      if (!tilted) continue;
      nodes[k][side] = aim(nodes[k][side], tilted);
      if (smooth) nodes[k][other] = aim(nodes[k][other], [-tilted[0], -tilted[1]]);
    }
    const is = shares(nodes[i], nodes[j]);
    if (!is) continue;
    nodes[i].out = is.u.map((v) => v * was.share[0] * is.reach[0]);
    nodes[j].in = is.v.map((v) => v * was.share[1] * is.reach[1]);
  }
  return { ...after, nodes };
}

export function thickenOutline(outline, d, dy = d) {
  const polys = polylines(outline);
  return outline.map((contour, ci) => {
    const { nodes } = contour;
    const n = nodes.length;
    const side = inkSide(polys, ci);
    const at = (node) => [node.x, node.y];
    const runs = stubRuns(nodes);
    const moved = nodes.map((own, i) => {
      // A run of stubs moves as one, by what its two outer sides say.
      const [s, e] = runs[i];
      const node = nodes[s], last = nodes[e];
      const prev = nodes[(s - 1 + n) % n], next = nodes[(e + 1) % n];
      const from = prev.out ? [prev.x + prev.out[0], prev.y + prev.out[1]] : at(prev);
      const to = next.in ? [next.x + next.in[0], next.y + next.in[1]] : at(next);
      let tin = unit(node.in ? [-node.in[0], -node.in[1]] : sub(at(node), from)) ?? unit(sub(at(node), at(prev)));
      let tout = unit(last.out ? last.out : sub(to, at(last))) ?? unit(sub(at(next), at(last)));
      tin ??= tout; tout ??= tin;
      if (!tin) return { x: own.x, y: own.y, in: own.in && [...own.in], out: own.out && [...own.out] };
      // Away from the ink: the right of the direction when the ink is on the left.
      const away = (t) => [t[1] * side, -t[0] * side];
      const n1 = away(tin), n2 = away(tout);
      const denom = 1 + n1[0] * n2[0] + n1[1] * n2[1];
      let v;
      if (denom > 0.05) {
        v = [(n1[0] + n2[0]) / denom, (n1[1] + n2[1]) / denom];
        const len = Math.hypot(v[0], v[1]);
        if (len > 2.5) v = [v[0] / len * 2.5, v[1] / len * 2.5]; // sharp points: limit the miter
      } else {
        // A spike (both sides leave almost in opposite directions, like the
        // points of the stars): it moves along itself, out of the ink.
        const near = (a, b, t) => {
          const p1 = a.out ? [a.x + a.out[0], a.y + a.out[1]] : at(a);
          const p2 = b.in ? [b.x + b.in[0], b.y + b.in[1]] : at(b);
          return cubicPoint(at(a), p1, p2, at(b), t);
        };
        const pIn = near(prev, node, 0.9), pOut = near(last, next, 0.1);
        const m = unit(sub([(pIn[0] + pOut[0]) / 2, (pIn[1] + pOut[1]) / 2], at(node))) ?? n1;
        const inside = winding([node.x + m[0] * 1e-3, node.y + m[1] * 1e-3], polys) !== 0;
        v = inside ? [-m[0], -m[1]] : m;
      }
      return { x: own.x + v[0] * d, y: own.y + v[1] * dy, in: own.in && [...own.in], out: own.out && [...own.out] };
    });
    sharpenTightCorners(nodes, moved, 3 * Math.max(d, dy), side);
    // A side shorter than what it shrinks by (the arc of a tight inner corner)
    // comes out backwards, as a little beak: it closes into a single point.
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      if (runs[i][0] === runs[j][0]) continue;
      const was = sub(at(nodes[j]), at(nodes[i])), is = sub(at(moved[j]), at(moved[i]));
      if (was[0] * is[0] + was[1] * is[1] >= 0) continue;
      const mid = [(moved[i].x + moved[j].x) / 2, (moved[i].y + moved[j].y) / 2];
      for (const k of [i, j]) [moved[k].x, moved[k].y] = mid;
      if (moved[i].out) moved[i].out = [0, 0];
      if (moved[j].in) moved[j].in = [0, 0];
    }
    // Handles grow (or shrink) with the distance between their nodes.
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      if (!(nodes[i].out || nodes[j].in)) continue;
      const before = Math.hypot(nodes[j].x - nodes[i].x, nodes[j].y - nodes[i].y);
      if (before < 1e-9) continue;
      const r = Math.hypot(moved[j].x - moved[i].x, moved[j].y - moved[i].y) / before;
      if (moved[i].out) moved[i].out = [moved[i].out[0] * r, moved[i].out[1] * r];
      if (moved[j].in) moved[j].in = [moved[j].in[0] * r, moved[j].in[1] * r];
    }
    return { closed: contour.closed, nodes: moved };
  });
}

// --- Matching the bold master to the Regular ---
// Contours drawn separately (e.g. both masters on the grid) can come out in
// another order, start at another point or run the other way. Each Regular
// contour gets the bold contour, start point and direction that fits it best
// (comparing positions within each master's bounding box).

const segmentKinds = (contour) => contour.nodes.map((a, i) => {
  const b = contour.nodes[(i + 1) % contour.nodes.length];
  return a.out || b.in ? "C" : "L";
}).join("");

const reversed = (c) => ({ ...c, nodes: [...c.nodes].reverse().map((n) => ({ ...n, in: n.out, out: n.in })) });
const rotated = (c, r) => ({ ...c, nodes: [...c.nodes.slice(r), ...c.nodes.slice(0, r)] });

function unitBox(outline) {
  const xs = outline.flatMap((c) => c.nodes.map((n) => n.x)), ys = outline.flatMap((c) => c.nodes.map((n) => n.y));
  const x0 = Math.min(...xs), y0 = Math.min(...ys);
  const w = Math.max(...xs) - x0 || 1, h = Math.max(...ys) - y0 || 1;
  return (n) => [(n.x - x0) / w, (n.y - y0) / h];
}

export function matchOutline(regular, bold, boldName = "el máster grueso") {
  if (regular.length !== bold.length) {
    return { reason: `Regular tiene ${regular.length} contorno(s) y ${boldName}, ${bold.length}.` };
  }
  const nr = unitBox(regular), nb = unitBox(bold);
  const used = new Set();
  const out = [];
  for (const [i, rc] of regular.entries()) {
    const kinds = segmentKinds(rc);
    let best = null;
    for (const [j, bc] of bold.entries()) {
      if (used.has(j) || bc.nodes.length !== rc.nodes.length) continue;
      for (const dir of [bc, reversed(bc)]) {
        for (let r = 0; r < dir.nodes.length; r++) {
          const cand = rotated(dir, r);
          if (segmentKinds(cand) !== kinds) continue;
          let cost = 0;
          cand.nodes.forEach((n, k) => {
            const [ax, ay] = nr(rc.nodes[k]), [bx, by] = nb(n);
            cost += (ax - bx) ** 2 + (ay - by) ** 2;
          });
          if (!best || cost < best.cost) best = { j, cand, cost };
        }
      }
    }
    if (!best) {
      const sizes = bold.filter((_, j) => !used.has(j)).map((c) => c.nodes.length);
      return {
        reason: sizes.includes(rc.nodes.length)
          ? `En el contorno ${i + 1}, las esquinas redondeadas (o las curvas) no coinciden con ${boldName}: redondea las mismas esquinas en los dos másteres.`
          : `El contorno ${i + 1} del Regular tiene ${rc.nodes.length} punto(s); en ${boldName} ningún contorno tiene esa cantidad (${sizes.join(", ")}).`,
      };
    }
    used.add(best.j);
    out.push(best.cand);
  }
  return { outline: out };
}

// The bold master's own contours, as a node outline.
function boldOutline(font, bold) {
  const plain = !bold.cells.length && !(bold.pieces ?? []).length && !Object.keys(bold.corners ?? {}).length;
  if (plain) return cloneOutline(bold.outline ?? []);
  return commandsToOutline(glyphFinalContours(font, bold));
}

// --- Masters of a letter ---

// A letter made only of components (á = a + ´): its masters are built from
// the masters of its parts. One that erased part of a component (the dot
// of the i in í) gets a bold master of its own, like any other letter.
export const pureComposite = (glyph) =>
  glyph.components.length > 0 && !glyph.cells.length && !glyph.outline && !(glyph.pieces ?? []).length &&
  !glyph.components.some(componentEdited);

const cellsOf = (font, units) => units / font.cell;

// Vertical lines (in cells) that a bold master keeps: baseline, x-height,
// cap height, ascender and descender.
const metricLines = (font) => {
  const m = font.metrics;
  return [0, m.xHeight, m.capHeight, m.ascender, m.descender];
};

// What an automatic bold master depends on besides the Regular's drawing:
// when any of it changes, the master is made again.
const boldParams = (font) => {
  const { thicken, contrast } = normalizeAxis(font.axis);
  return `v4:${thicken}:${contrast}:${metricLines(font).join(",")}:${font.overshoot}:${font.cell}`;
};

// How far below (or above) a metric line the thickened drawing is squeezed
// back so that it ends on the line again, in cells.
const BAND = 1;

// Keeps the heights of a thickened contour. What grew past a metric line is
// brought back by squeezing the strip next to the line, handles included, so
// round corners stay round (moving back only the nodes on the line would leave
// the ones just beside it higher: a notch). Nodes on the line end up exactly
// where they were.
function keepHeights(before, after, lines, zone) {
  const onLine = before.nodes.map((n) => lines.some((line) => Math.abs(n.y - line) <= zone));
  const squeezes = [];
  for (const line of lines) {
    for (const dir of [1, -1]) { // 1: the top of the ink on this line; -1: its bottom
      const pushed = before.nodes.map((n, i) => [n.y, (after.nodes[i].y - n.y) * dir])
        .filter(([y, grown]) => Math.abs(y - line) <= zone && grown > 1e-6);
      if (!pushed.length) continue;
      const edge = dir * Math.max(...pushed.map(([y]) => y * dir));
      squeezes.push({ dir, edge, grown: Math.max(...pushed.map(([, g]) => g)) });
    }
  }
  const height = (y) => squeezes.reduce((v, { dir, edge, grown }) => {
    const from = edge * dir - BAND, up = v * dir;
    // (Handles of small arcs can reach a little further than the nodes grew.)
    if (up <= from || up > edge * dir + grown + BAND) return v;
    return dir * (from + ((up - from) * BAND) / (BAND + grown));
  }, y);
  return {
    ...after,
    nodes: after.nodes.map((n, i) => {
      const y = onLine[i] ? before.nodes[i].y : height(n.y);
      const handle = (h) => h && [h[0], height(n.y + h[1]) - height(n.y)];
      return { ...n, y, in: handle(n.in), out: handle(n.out) };
    }),
  };
}

// A new bold master for a letter: its Regular thickened by `font.axis.thicken`
// on vertical strokes and `contrast` times that on horizontal ones. Points on
// the baseline, x-height, cap height, ascender or descender (or within their
// overshoot) keep their height, so heights match across weights and
// horizontal strokes grow inward. The drawing moves right by `thicken` and
// gets twice that wider, so the sidebearings stay the same.
export function makeBold(font, glyph) {
  const regular = normalizeContours(glyphFinalContours(font, glyph));
  const { thicken, contrast } = normalizeAxis(font.axis);
  const d = cellsOf(font, thicken);
  const regOutline = commandsToOutline(regular);
  const thick = thickenOutline(regOutline, d, d * contrast);
  const lines = metricLines(font);
  const zone = cellsOf(font, font.overshoot ?? 0) + 1e-6;
  const outline = thick.map((c, ci) => {
    const kept = untwist(regOutline[ci], keepHeights(regOutline[ci], c, lines, zone));
    return { ...kept, nodes: kept.nodes.map((n) => ({ ...n, x: n.x + d })) };
  });
  return boldGlyph(font, glyph, {
    outline, cols: glyph.cols + (regular.length ? 2 * d : 0), auto: true, source: boldSource(font, regular),
  });
}

const boldSource = (font, regular) => `${signature(regular)}|${boldParams(font)}`;

// The bold master as a glyph object, so the editor's tools can work on it.
export function boldGlyph(font, glyph, { outline, cols, lsb = glyph.lsb, rsb = glyph.rsb, auto = false, source = null }) {
  return {
    cols, cells: [], curve: null, metrics: { ...font.metrics }, lsb, rsb, grid: null, rounding: 0,
    corners: {}, pieces: [], outline: cloneOutline(outline), components: [],
    auto, source,
  };
}

// A bold master that starts as a copy of the Regular's drawing (cells,
// corners, pieces or nodes), to redraw it on the grid, wider or thicker.
export function copyRegular(font, glyph) {
  const copy = JSON.parse(JSON.stringify({ ...glyph, components: [], bold: null }));
  return { ...copy, metrics: { ...font.metrics }, auto: false, source: null };
}

// The bold master kept in the letter, regenerated if it is automatic and the
// Regular changed. Returns it (or null for pure composites).
export function refreshBold(font, char) {
  const glyph = font.glyphs[char];
  if (!glyph || pureComposite(glyph)) return null;
  if (!glyph.bold) {
    glyph.bold = makeBold(font, glyph);
  } else if (glyph.bold.auto) {
    const regular = normalizeContours(glyphFinalContours(font, glyph));
    if (glyph.bold.source !== boldSource(font, regular)) glyph.bold = makeBold(font, glyph);
  }
  return glyph.bold;
}

// Both masters of a letter, in cells, with widths and sidebearings in units.
// status: "ok", "empty" (no ink) or "incompatible" (with `reason`).
export function masterPair(font, char, seen = new Set()) {
  const glyph = font.glyphs[char];
  const regAdvance = advanceWidth(font, glyph);
  if (pureComposite(glyph)) return compositePair(font, char, glyph, seen);
  const regOutline = commandsToOutline(glyphFinalContours(font, glyph));
  const regular = outlineToCommands(regOutline);
  // Letters whose bold master was never opened get the automatic one.
  let bold = glyph.bold;
  if (!bold || (bold.auto && bold.source !== boldSource(font, regular))) bold = makeBold(font, glyph);
  const own = boldOutline(font, bold);
  const pair = { regular, bold: outlineToCommands(own), advance: [regAdvance, advanceWidth(font, bold)], lsb: [glyph.lsb, bold.lsb] };
  if (!regular.length && !own.length) return { ...pair, status: "empty" };
  const match = matchOutline(regOutline, own, weightName(normalizeAxis(font.axis).max));
  if (match.reason) return { ...pair, status: "incompatible", reason: match.reason };
  return { ...pair, bold: outlineToCommands(match.outline), status: "ok" };
}

function compositePair(font, char, glyph, seen) {
  const regAdvance = advanceWidth(font, glyph);
  const parts = glyph.components
    .filter((c) => font.glyphs[c.glyph] && !seen.has(c.glyph) && c.glyph !== char)
    .map((c) => ({ c, pair: masterPair(font, c.glyph, new Set([...seen, char])) }));
  const regular = parts.flatMap(({ c, pair }) => shift(pair.regular, c.dx, c.dy));
  const failed = parts.find(({ pair }) => pair.status === "incompatible");
  const growth = (pair) => (pair.advance[1] - pair.advance[0]) / 2 / font.cell;
  const baseGrowth = parts.length ? growth(parts[0].pair) : 0;
  const advance = [regAdvance, regAdvance + (parts.length ? parts[0].pair.advance[1] - parts[0].pair.advance[0] : 0)];
  const lsb = [glyph.lsb, glyph.lsb + (parts.length ? parts[0].pair.lsb[1] - parts[0].pair.lsb[0] : 0)];
  if (failed) {
    return {
      regular, bold: null, advance: [regAdvance, regAdvance], lsb: [glyph.lsb, glyph.lsb], composite: true,
      status: failed.pair.status, reason: `Depende de «${failed.c.glyph}»: ${failed.pair.reason}`,
    };
  }
  // Accents keep centred over the base, which grew on both sides.
  const bold = parts.flatMap(({ c, pair }, i) =>
    shift(pair.bold ?? [], c.dx + (i === 0 ? 0 : baseGrowth - growth(pair)), c.dy));
  return { regular, bold, advance, lsb, composite: true, status: regular.length || bold.length ? "ok" : "empty" };
}

// The letter at a weight: contours (cells), advance and lsb (units). Letters
// whose masters don't match stay as in the Regular.
export function atWeight(font, char, weight) {
  const pair = masterPair(font, char);
  const t = weightT(font.axis, weight);
  if (pair.status !== "ok" || t === 0) {
    return { contours: pair.regular, advance: pair.advance[0], lsb: pair.lsb[0], status: pair.status };
  }
  return {
    contours: interpolateContours(pair.regular, pair.bold, t),
    advance: pair.advance[0] + (pair.advance[1] - pair.advance[0]) * t,
    lsb: pair.lsb[0] + (pair.lsb[1] - pair.lsb[0]) * t,
    status: pair.status,
  };
}

// How the bold master is going, letter by letter.
export function mastersReport(font, chars) {
  const report = { ok: [], edited: [], incompatible: [], empty: [] };
  for (const char of chars) {
    const glyph = font.glyphs[char];
    if (!glyph) continue;
    const pair = masterPair(font, char);
    report[pair.status].push(char);
    if (pair.status === "ok" && glyph.bold && !glyph.bold.auto) report.edited.push(char);
  }
  return report;
}
