// "Cuchilla", like the knife in Glyphs: a straight cut across the letter.
// Every shape the line goes through is split along it into closed shapes,
// whose cut edges lie exactly on the line; curves stay exact. Works on node
// outlines (see nodes.js), in cells.

import { cloneOutline, splitSegment, outlineToCommands } from "./nodes.js";
import { contourObjects } from "./pieces.js";

// The line is nudged this far sideways, so it never runs exactly through a
// node or along an edge: every closed shape is then crossed an even number
// of times.
const NUDGE = 1.7e-6;
const SAME = 1e-4;   // points closer than this (cells) are one
const SLIVER = 1e-4; // shapes with less area than this (cells²) are dropped

// Cuts `outline` along the segment a → b. Returns { outline, pieces } with
// the new outline and the indices of the contours the cut made, or null if
// the segment doesn't go all the way across any shape.
export function knifeCut(outline, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const length = Math.hypot(dx, dy);
  if (length < SAME) return null;
  const line = {
    // Signed distance to the line, and position along it (0 at a, 1 at b).
    side: (x, y) => ((x - a[0]) * -dy + (y - a[1]) * dx) / length - NUDGE,
    along: (x, y) => ((x - a[0]) * dx + (y - a[1]) * dy) / (length * length),
    length,
  };

  const source = cloneOutline(outline.filter((c) => c.nodes.length >= 2));
  const replaced = new Map(); // first contour of a cut shape -> new contours
  const gone = new Set();
  for (const object of contourObjects(outlineToCommands(source))) {
    const contours = object.map((i) => source[i]);
    const cuts = chords(contours, line);
    if (!cuts.length) continue;
    replaced.set(Math.min(...object), stitch(contours, cuts));
    object.forEach((i) => gone.add(i));
  }
  if (!replaced.size) return null;

  const result = [], pieces = [];
  source.forEach((contour, i) => {
    for (const made of replaced.get(i) ?? []) {
      pieces.push(result.length);
      result.push(made);
    }
    if (!gone.has(i)) result.push(contour);
  });
  return { outline: result, pieces };
}

// The stretches of the line that cross a shape's ink from one edge to
// another, as pairs of crossings. Stretches the segment only goes partly
// into are left out.
function chords(contours, line) {
  const found = [];
  contours.forEach((contour, ci) => {
    const n = contour.nodes.length;
    for (let i = 0; i < n; i++) {
      const p = contour.nodes[i], q = contour.nodes[(i + 1) % n];
      for (const hit of crossings(p, q, line)) found.push({ ...hit, ci, index: i });
    }
  });
  found.sort((p, q) => p.at - q.at);
  const inside = ({ at }) => at >= -1e-6 && at <= 1 + 1e-6;
  const pairs = [];
  for (let i = 0; i + 1 < found.length; i += 2) {
    const p = found[i], q = found[i + 1];
    if (!inside(p) || !inside(q) || p.rising === q.rising) continue;
    if ((q.at - p.at) * line.length < SAME) continue;
    pairs.push([p, q]);
  }
  return pairs;
}

// Where the segment from node p to node q crosses the line: { t, at, rising }.
function crossings(p, q, line) {
  const curved = !!(p.out || q.in);
  const p0 = [p.x, p.y], p3 = [q.x, q.y];
  const p1 = p.out ? [p.x + p.out[0], p.y + p.out[1]] : p0;
  const p2 = q.in ? [q.x + q.in[0], q.y + q.in[1]] : p3;
  const d = [p0, p1, p2, p3].map(([x, y]) => line.side(x, y));
  const point = (t) => {
    // A straight segment is walked evenly (as splitSegment does).
    if (!curved) return [0, 1].map((k) => p0[k] + (p3[k] - p0[k]) * t);
    const u = 1 - t;
    return [0, 1].map((k) => u * u * u * p0[k] + 3 * u * u * t * p1[k] + 3 * u * t * t * p2[k] + t * t * t * p3[k]);
  };
  const dist = (t) => line.side(...point(t));
  // Between the turns of the distance it only goes one way, so each stretch
  // crosses at most once.
  const stops = [0, ...(curved ? turns(d) : []), 1];
  const hits = [];
  for (let i = 0; i + 1 < stops.length; i++) {
    let lo = stops[i], hi = stops[i + 1];
    const before = dist(lo) > 0, after = dist(hi) > 0;
    if (before === after) continue;
    for (let k = 0; k < 60; k++) {
      const mid = (lo + hi) / 2;
      if ((dist(mid) > 0) === before) lo = mid;
      else hi = mid;
    }
    const t = (lo + hi) / 2;
    hits.push({ t, at: line.along(...point(t)), rising: after });
  }
  return hits;
}

// The parameters in (0, 1) where a cubic with these control values turns.
function turns([y0, y1, y2, y3]) {
  const a = -y0 + 3 * y1 - 3 * y2 + y3, b = 2 * (y0 - 2 * y1 + y2), c = y1 - y0;
  let roots = [];
  if (Math.abs(a) > 1e-12) {
    const disc = b * b - 4 * a * c;
    if (disc > 0) roots = [(-b - Math.sqrt(disc)) / (2 * a), (-b + Math.sqrt(disc)) / (2 * a)];
  } else if (Math.abs(b) > 1e-12) roots = [-c / b];
  return roots.filter((t) => t > 0 && t < 1).sort((s, t) => s - t);
}

// Adds a node at every end of the cuts, then joins the paths across them:
// a path arriving at one end goes along the cut to the other end and carries
// on from there. That splits a shape in two, or opens a counter into it.
function stitch(contours, cuts) {
  const ends = cuts.flat();
  // From the last segment and the largest t, so earlier indices stay good.
  ends.sort((p, q) => q.ci - p.ci || q.index - p.index || q.t - p.t);
  let last = null;
  for (const end of ends) {
    const same = last && last.ci === end.ci && last.index === end.index;
    // After a split, this segment ends where the previous cut was made.
    const t = same ? end.t / last.t : end.t;
    const at = splitSegment(contours, end.ci, end.index, t);
    end.node = contours[end.ci].nodes[at];
    last = end;
  }
  const partner = new Map();
  for (const [p, q] of cuts) {
    partner.set(p.node, q.node);
    partner.set(q.node, p.node);
  }
  const next = new Map();
  for (const { nodes } of contours) nodes.forEach((n, i) => next.set(n, nodes[(i + 1) % nodes.length]));

  const done = new Set();
  const out = [];
  for (const start of next.keys()) {
    if (done.has(start)) continue;
    const nodes = [];
    let from = start;
    do {
      done.add(from);
      const to = next.get(from);
      const other = partner.get(to);
      if (other) {
        nodes.push({ x: to.x, y: to.y, in: to.in, out: null });
        nodes.push({ x: other.x, y: other.y, in: null, out: other.out });
        from = other;
      } else {
        nodes.push({ ...to });
        from = to;
      }
    } while (from !== start);
    const contour = { closed: true, nodes: merged(nodes) };
    if (area(contour) > SLIVER) out.push(contour);
  }
  return out;
}

// A cut through (or right next to) a node leaves two nodes in one place:
// they become one, keeping the outer handle of each.
function merged(nodes) {
  const out = [];
  const close = (p, q) => Math.hypot(p.x - q.x, p.y - q.y) < SAME;
  for (const n of nodes) {
    const prev = out[out.length - 1];
    if (prev && close(prev, n)) prev.out = n.out;
    else out.push({ ...n });
  }
  if (out.length > 1 && close(out[0], out[out.length - 1])) out[0].in = out.pop().in;
  return out;
}

// Area of a contour, from points along it.
function area(contour) {
  const pts = [];
  for (const c of outlineToCommands([contour])[0] ?? []) {
    if (c.type === "Z") continue;
    if (c.type === "C") {
      const [x0, y0] = pts[pts.length - 1];
      for (let k = 1; k < 12; k++) {
        const t = k / 12, u = 1 - t;
        pts.push([
          u * u * u * x0 + 3 * u * u * t * c.x1 + 3 * u * t * t * c.x2 + t * t * t * c.x,
          u * u * u * y0 + 3 * u * u * t * c.y1 + 3 * u * t * t * c.y2 + t * t * t * c.y,
        ]);
      }
    }
    pts.push([c.x, c.y]);
  }
  return Math.abs(pts.reduce((sum, [x, y], i) => {
    const [px, py] = pts[(i + 1) % pts.length];
    return sum + x * py - px * y;
  }, 0) / 2);
}
