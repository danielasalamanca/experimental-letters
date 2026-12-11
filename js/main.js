// Editor UI: wires the character map, panels and canvas to the font model.

import { key, parseKey, windingAt } from "./geometry.js";
import {
  METRICS, GUIDE_COLORS, createGlyph, normalizeFont, createBlankFont, defaultGlyph, setMetric, sameMetrics,
  GRIDS, glyphGrid, shapeKey, hasOwnShape, resolvedCorners, resolvedPieces, resolvedOutline, glyphShape,
  planFit, applyFit, ROW_ZONES, zoneRows, setZoneRows, metricColor, advanceWidth, resolvedCells, canUseComponent, dependents,
  kernGroup, setKernGroup, groupMembers, groupNames, capitalOf, centeredDx, componentEdited, alternates, allChars, addAlternate, removeAlternate, dingbats, addDingbat, removeDingbat,
  componentPoint, componentCellFromParent, componentLocalPoint, syncAlternates, syncSpacing, spacingBase, spacingKey,
} from "./model.js";
import { GROUPS, CHARSET, DINGBAT_GROUPS, glyphName, codepoint, alternateOf, baseChar, caseOf, isDingbat, parseDingbat } from "./charset.js";
import { drawGlyph, el, SVG_NS, contoursToPath } from "./render.js";
import {
  openLibrary, loadFont, deleteFont, newId, fontName, createBackup, fontsInFile, addFonts,
  knownState, syncFont, setActive, refreshIndex, isOpenFontKey, isLibraryKey, needsBackup,
} from "./library.js";
import { initHome } from "./home.js";
import { History } from "./history.js";
import { initExport, baseName, downloadBlob, syncExportKinds } from "./export.js";
import { initTestbar } from "./testbar.js";
import { initSpecimen } from "./specimen.js";
import { initGuide } from "./guide.js";
import {
  AXES, axisRows, mirrorKeys, translate, cellsInRect, connectedCells,
  selectionExtras, translateCorner, translatePiece,
  transformMap, cellsBox, transformCells, transformCorner, transformPiece, resizePiece, resampleCells, stretchPoint, boxScale, alignOffsets, distributeOffsets, transformContour, outlineBox, flips,
} from "./tools.js";
import { squareCorners, effectiveRadii, MAX_RADIUS } from "./outline.js";
import {
  commandsToOutline, outlineToCommands, cloneOutline, splitSegment, toggleSmooth, deleteNodes,
  nearestSegment, snapToGrid, isSmooth, straightenCurves, outlineMaxX, outlineExtent,
} from "./nodes.js";
import { knifeCut } from "./knife.js";
import { ownContours, glyphRawContours, componentContours, glyphFinalContours, inkBox } from "./shapes.js";
import {
  refreshBold, makeBold, copyRegular, masterPair, pureComposite, boldGlyph, normalizeAxis, instances, weightName,
  mastersReport, WEIGHTS,
} from "./masters.js";
import {
  pieceContour, pieceContours, normalizePiece, mirrorPiece, PIECE_SHAPES, pieceGlyphCorners, cornerKey, roundedContours,
  pieceHandles, movePieceHandle, STAR_DEFAULT, NGON_DEFAULT, RING_DEFAULT, NGON_SIDES, STAR_POINTS, contourCorners, contourObjects, pathfinder, polygonArea,
} from "./pieces.js";
import { SERIF_STYLES, SERIF_SIDES, SERIF_DEFAULT, serifPieces, applySerifs, removeSerifs, isSerif } from "./serifs.js";


const $ = (id) => document.getElementById(id);
const board = $("board");

// Falls back to an in-memory store if the browser blocks localStorage.
const storage = (() => {
  try {
    const s = window.localStorage;
    s.getItem("x");
    return s;
  } catch {
    const mem = new Map();
    return { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: (k) => mem.delete(k) };
  }
})();

const opened = openLibrary(storage);
let library = opened.index;
// First visit: an empty font on the free grid, the main one.
let font = opened.data ? normalizeFont(opened.data) : createBlankFont({ family: "Letras Experimentales" });
// What this tab last read or wrote of the open font (see syncFont).
let known = opened.data ? knownState(storage, library, font) : null;
// --- Masters: the Regular (the drawing) or the bold one (see masters.js) ---
let master = "regular";
let boldView = null; // read-only bold master of a letter made of components
const glyph = () => (master === "bold" ? boldOf(font.active) : font.glyphs[font.active]);
// A glyph worked on with nodes: edited that way, or on the free grid, which
// has no cells to draw with.
const isNodeGlyph = (g = glyph()) => !!g.outline || glyphGrid(font, g) === "free";
const isFreeGrid = (g = glyph()) => glyphGrid(font, g) === "free";
// The free grid's snap step in cells (0: no snapping).
const freeStep = () => (font.gridSpacing > 0 ? font.gridSpacing / Math.max(1, font.gridSubdiv ?? 1) / font.cell : 0);
// A soft magnet: a point is pulled to a grid line, a metric line (baseline,
// x height, cap height, ascender, descender) or the position of another
// node only when it is within a few screen pixels of it; anywhere else it
// stays where it is. So zooming in always allows a finer placement, and
// shapes can be lined up with each other. `skip` holds the keys of nodes
// that are being moved, which are not targets. Alt turns it off (callers).
const SNAP_PX = 6;
// Where a piece's corner lands: grid points (Alt: half cells), or on the free
// grid the soft magnet (Alt: exactly where the pointer is).
const pieceSnap = (x, y, evt) => {
  if (isFreeGrid()) return evt.altKey ? [x, y] : snapFree([x, y]);
  const step = evt.altKey ? 0.5 : 1;
  return [Math.round(x / step) * step, Math.round(y / step) * step];
};
const snapFree = ([x, y], skip = null) => {
  const step = freeStep();
  if (!step) return [x, y];
  const m = font.metrics;
  const tol = board ? pxToCells(SNAP_PX) : 0.1;
  const xs = [], ys = [0, m.xHeight, m.capHeight, m.ascender, m.descender];
  glyph().outline?.forEach((c, ci) => c.nodes.forEach((n, ni) => {
    if (skip?.has(`${ci}:${ni}`)) return;
    xs.push(n.x); ys.push(n.y);
  }));
  const pull = (v, targets) => {
    let best = v, bestD = tol;
    for (const t of [...targets, Math.round(v / step) * step]) {
      const d = Math.abs(t - v);
      if (d < bestD) { best = t; bestD = d; }
    }
    return best;
  };
  return [pull(x, xs), pull(y, ys)];
};
// The glyph whose sidebearings the margin controls edit: an alternate shares
// those of its letter (see syncAlternates), so they're edited there.
function spacingGlyph() {
  const k = spacingKey(font, font.active);
  if (k === font.active) return glyph();
  const base = font.glyphs[k];
  if (master !== "bold") return base;
  return base.bold && !base.bold.auto ? base.bold : glyph();
}
// Changing the width or margins of an accented letter by hand stops it from
// following those of its letter.
function takeOwnSpacing(key) {
  if (master === "regular" && spacingBase(font, key)) font.glyphs[key].ownSpacing = true;
}
// Margins of an alternate also change its letter and the other alternates.
const spacingScope = () => (spacingKey(font, font.active) === font.active ? "glyph" : "font");
const boldName = () => weightName(normalizeAxis(font.axis).max);

function boldOf(char) {
  const g = font.glyphs[char];
  if (!pureComposite(g)) return g.bold ?? refreshBold(font, char);
  if (boldView?.char !== char) {
    // Built from the bold masters of its parts, so it can't be edited here.
    const pair = masterPair(font, char);
    const growth = pair.advance[1] - pair.advance[0] - (pair.lsb[1] - pair.lsb[0]);
    boldView = boldGlyph(font, g, {
      outline: commandsToOutline(pair.bold ?? pair.regular),
      cols: g.cols + growth / font.cell, lsb: pair.lsb[1], rsb: g.rsb,
    });
    Object.assign(boldView, { char, readOnly: true, composite: true });
  }
  return boldView;
}

// --- Storage: the open font is saved to the library on every change ---
const savedAt = library.fonts.find((f) => f.id === library.active)?.updated;
let lastSaved = savedAt ? new Date(savedAt) : null, saveFailed = false;

// Saving rewrites the whole font in localStorage, so while dragging it waits
// for a pause instead of running on every pointer move; leaving the page
// saves at once.
let persistTimer = null, firstSave = true;
function persist() {
  // The first one is immediate, so the library list is filled on opening.
  if (firstSave) { firstSave = false; persistNow(); return; }
  clearTimeout(persistTimer);
  persistTimer = setTimeout(persistNow, 300);
}
addEventListener("pagehide", () => { if (persistTimer) persistNow(); });
// Coming back to the tab also checks for what other tabs saved.
document.addEventListener("visibilitychange", () => { if (!document.hidden || persistTimer) persistNow(); });
addEventListener("pageshow", (e) => { if (e.persisted) persistNow(); });
// Another tab saved, added or deleted a font.
addEventListener("storage", (e) => {
  if (!isLibraryKey(e.key)) return;
  if (isOpenFontKey(library, e.key)) persistNow();
  else refreshIndex(storage, library);
  syncLibrary();
  if (document.body.dataset.view === "home") {
    homeView.render();
    syncBackupNote();
  } else if (document.body.dataset.view === "specimen") specimen.show();
});

function persistNow() {
  clearTimeout(persistTimer);
  persistTimer = null;
  const result = syncFont(storage, library, font, known);
  known = result.known;
  if (result.status === "failed") {
    if (!saveFailed) toast("No se pudo guardar en el navegador (¿sin espacio?). Descarga el .json para no perder cambios.", 8000);
    saveFailed = true;
  } else if (result.status !== "unchanged") {
    saveFailed = false;
  }
  if (result.status === "saved" || result.status === "copied") lastSaved = new Date();
  if (result.status === "copied") {
    syncMeta();
    toast(`Esta tipografía también cambió en otra pestaña. Para no perder nada, lo de esta pestaña quedó aparte en «${fontName(font)}».`, 9000);
  } else if (result.status === "outdated") reloadOpenFont();
  else if (result.status === "removed") leaveRemovedFont();
  syncLibrary();
}

// Another tab changed the open font: show its version, staying on this letter.
function reloadOpenFont() {
  const data = loadFont(storage, library.active);
  if (!data) return;
  const next = normalizeFont(data);
  if (next.glyphs[font.active]) next.active = font.active;
  openFont(library.active, next);
  toast("Se cargaron los cambios que hiciste en otra pestaña.", 4000);
}

// Another tab deleted the open font: open the next one.
function leaveRemovedFont() {
  const name = fontName(font);
  openNextFont();
  toast(`«${name}» se eliminó en otra pestaña.`, 6000);
}

function openNextFont() {
  refreshIndex(storage, library);
  for (const { id } of library.fonts) {
    const data = loadFont(storage, id);
    if (data) return openFont(id, normalizeFont(data));
  }
  openFont(newId(), createBlankFont());
}

// --- Undo / redo: font snapshots (see history.js), coalesced per control ---
const undoHistory = new History(200);
let lastTag = null, lastTime = 0;

// The first change asks the browser not to clear what is saved here when it
// needs space or the site goes unvisited (not every browser agrees).
let askedToPersist = false;
function keepStorage() {
  if (askedToPersist) return;
  askedToPersist = true;
  navigator.storage?.persist?.().catch(() => {});
}

// --- Backups: the saved fonts exist only in this browser ---
const BACKUP_KEY = "experimental-letters:last-backup";
const EDITS_BEFORE_REMINDER = 25;
let edits = 0;

const lastBackup = () => +storage.getItem(BACKUP_KEY) || null;
function backedUp() {
  try { storage.setItem(BACKUP_KEY, String(Date.now())); } catch {}
  syncBackupNote();
}

// On the home page, while there are drawings newer than an old backup.
function syncBackupNote() {
  const drawn = library.fonts.filter(({ id }) => {
    const data = id === library.active ? font : loadFont(storage, id);
    return Object.values(data?.glyphs ?? {}).some((g) => g.cells?.length || g.outline?.length || g.pieces?.length);
  });
  const last = lastBackup();
  const show = needsBackup(drawn, last);
  $("backupNote").hidden = !show;
  if (!show) return;
  const when = last && new Date(last).toLocaleDateString("es", { day: "numeric", month: "long" });
  $("backupText").textContent = (when ? `Tu último respaldo es del ${when} y hay cambios desde entonces.` : "Todavía no has descargado un respaldo.")
    + " Tus letras solo existen en este navegador, que puede borrarlas.";
}

function checkpoint(tag = null) {
  keepStorage();
  // Once per visit, after some work, in the editor.
  if (++edits === EDITS_BEFORE_REMINDER && needsBackup(library.fonts, lastBackup())) {
    toast("Tus letras solo están en este navegador. Descarga un respaldo desde el inicio.", 7000);
  }
  const now = Date.now();
  if (tag && tag === lastTag && now - lastTime < 1000) { lastTime = now; return; }
  lastTag = tag; lastTime = now;
  undoHistory.push(font);
  // Any change made on the bold master makes it hand-edited: it no longer
  // follows the Regular by itself.
  if (master === "bold" && font.glyphs[font.active]?.bold) font.glyphs[font.active].bold.auto = false;
}

function restore(data) {
  if (!data) return;
  font = normalizeFont(data);
  lastTag = null;
  boldView = null;
  if (master === "bold") refreshBold(font, font.active);
  refreshAll();
}
const undo = () => restore(undoHistory.undo(font));
const redo = () => restore(undoHistory.redo(font));

// --- Rendering ---
let bounds = null;       // what the canvas currently shows
let frozenBounds = null; // kept fixed while dragging so the view doesn't jump
let fitBox = null;       // viewBox that fits the whole glyph
let zoomBox = null;      // explicit viewBox while zoomed or panned; null = fit

// Redraws the canvas. `scope` says which thumbnails are stale:
// "glyph" = the active glyph and the composites using it, "font" = all.
// Free grid: the glyph's width is its drawing's right edge (the sidebearings
// go on top), not a number of columns.
function fitFreeWidth() {
  const g = glyph();
  if (master !== "regular" || g.readOnly || !isFreeGrid(g) || !g.outline?.length) return;
  const max = outlineMaxX(g.outline);
  if (!(max > 0)) return;
  const cols = Math.max(0.2, Math.round(max * 100) / 100);
  if (g.cols !== cols) { g.cols = cols; syncGlyphPanel(); }
}

// --- Medidas: X, Y, ancho and alto, as in Glyphs ---
// What the fields edit: the chosen piece (Piezas, Polígono), or else the
// chosen shapes (or the whole drawing) of a node outline. Boxes in cells.
let sizeRef = { rx: 0, ry: 0 }; // reference point inside the box: 0, .5 or 1
function sizeTarget() {
  const g = glyph();
  if ((tool === "piece" || tool === "poly") && selectedPiece !== null && g.pieces[selectedPiece]) {
    const n = normalizePiece(g.pieces[selectedPiece]);
    return { kind: "piece", name: "pieza", box: { x0: n.x0, y0: n.y0, x1: n.x1, y1: n.y1 } };
  }
  if (g.readOnly || !(g.outline || isFreeGrid(g))) return null;
  // Nodos: only the chosen nodes (their box), as in Glyphs.
  if (tool === "nodes" && nodeSel.size) {
    const outline = editableOutline();
    const pts = [...nodeSel].map((k) => nodeAtKey(outline, k)).filter(Boolean);
    if (pts.length) {
      const xs = pts.map((n) => n.x), ys = pts.map((n) => n.y);
      return { kind: "nodes", name: "selección", box: { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) } };
    }
  }
  const { from } = outlineScaleBox();
  return from && Number.isFinite(from.x0) ? { kind: "outline", name: nodeSel.size ? "selección" : "dibujo", box: from } : null;
}

const round1 = (v) => Math.round(v * 10) / 10;

function updateSizeInfo() {
  const cu = font.cell, t = sizeTarget();
  $("sizeBox").hidden = !t;
  if (t) {
    $("sizeInfo").textContent = "";
    $("sizeTitle").textContent = `Medidas ${t.name === "dibujo" ? "del dibujo" : `de la ${t.name}`} (u)`;
    const { x0, y0, x1, y1 } = t.box;
    const values = {
      sizeX: x0 + (x1 - x0) * sizeRef.rx, sizeY: y0 + (y1 - y0) * sizeRef.ry,
      sizeW: x1 - x0, sizeH: y1 - y0,
    };
    for (const [id, v] of Object.entries(values)) if (document.activeElement !== $(id)) $(id).value = round1(v * cu);
    document.querySelectorAll("#sizeRef button").forEach((b) => b.classList.toggle("on", +b.dataset.rx === sizeRef.rx && +b.dataset.ry === sizeRef.ry));
    return;
  }
  const box = inkBox(glyphFinalContours(font, glyph()));
  $("sizeInfo").textContent = box ? `ancho × alto: dibujo ${round1((box.x1 - box.x0) * cu)} × ${round1((box.y1 - box.y0) * cu)} u` : "";
}

// Applies one edited field: X/Y move the reference point there, ancho/alto
// stretch the box around it (with the lock, both change together).
function applySizeEdit(id, units) {
  const t = sizeTarget();
  if (!t || !Number.isFinite(units)) return;
  const v = units / font.cell;
  const { x0, y0, x1, y1 } = t.box, w = x1 - x0, h = y1 - y0;
  const px = x0 + w * sizeRef.rx, py = y0 + h * sizeRef.ry;
  let dx = 0, dy = 0, fx = 1, fy = 1;
  if (id === "sizeX") dx = v - px;
  else if (id === "sizeY") dy = v - py;
  else if (id === "sizeW") { if (v < 0.05 || !w) return; fx = v / w; if ($("sizeLock").checked) fy = fx; }
  else { if (v < 0.05 || !h) return; fy = v / h; if ($("sizeLock").checked) fx = fy; }
  if (!dx && !dy && fx === 1 && fy === 1) return;
  checkpoint();
  if (t.kind === "piece") {
    const g = glyph(), from = normalizePiece(g.pieces[selectedPiece]);
    const to = {
      x0: px + (x0 - px) * fx + dx, x1: px + (x1 - px) * fx + dx,
      y0: py + (y0 - py) * fy + dy, y1: py + (y1 - py) * fy + dy,
    };
    const q = normalizePiece(resizePiece(from, from, to));
    const partners = mirrorPartners(selectedPiece);
    g.pieces[selectedPiece] = q;
    for (const p of partners) g.pieces[p.index] = normalizePiece(mirrorPiece(q, p.mirror));
    render();
    return;
  }
  ensureOutline();
  if (t.kind === "nodes") {
    // Only the chosen nodes move or stretch; their handles stretch with them.
    const g = glyph();
    const outline = cloneOutline(g.outline), corners = { ...g.corners }, moved = [];
    for (const k of nodeSel) {
      const [ci, ni] = k.split(":").map(Number);
      const n = outline[ci]?.nodes[ni];
      if (!n) continue;
      moved.push([cornerKey(n.x, n.y), n]);
      [n.x, n.y] = [px + (n.x - px) * fx + dx, py + (n.y - py) * fy + dy];
      if (n.in) n.in = [n.in[0] * fx, n.in[1] * fy];
      if (n.out) n.out = [n.out[0] * fx, n.out[1] * fy];
    }
    // Rounded corners travel with their node.
    const carried = moved.filter(([old]) => corners[old] !== undefined).map(([old, n]) => [n, corners[old]]);
    for (const [old] of moved) delete corners[old];
    for (const [n, v] of carried) corners[cornerKey(n.x, n.y)] = v;
    g.outline = outline;
    g.corners = corners;
    const right = Math.max(...outline.flatMap((c) => c.nodes.map((n) => n.x)));
    if (right > g.cols) { g.cols = Math.min(24, Math.ceil(right)); syncControls(); }
    render();
    return;
  }
  const { targets } = outlineScaleBox();
  applyOutlineMap({ orig: cloneOutline(glyph().outline), targets, origCorners: { ...glyph().corners } }, {
    point: ([x, y]) => [px + (x - px) * fx + dx, py + (y - py) * fy + dy],
    vector: ([x, y]) => [x * fx, y * fy],
  }, fx * fy < 0);
}

for (const id of ["sizeX", "sizeY", "sizeW", "sizeH"]) {
  $(id).addEventListener("change", (e) => {
    if (e.target.value === "") { render(null); return; }
    applySizeEdit(id, +e.target.value);
    render(null);
  });
}
$("sizeRef").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  sizeRef = { rx: +b.dataset.rx, ry: +b.dataset.ry };
  updateSizeInfo();
});

// --- Alinear: shapes, nodes, a piece or the selected cells ---
// The things to line up, each with its box in cells: whole shapes (Mover;
// with none chosen, all of them), the chosen nodes (Nodos), or one block (the
// chosen piece, or the selected cells).
function alignItems() {
  const g = glyph();
  if (g.readOnly) return { items: [] };
  if (tool === "piece" || tool === "poly") {
    if (selectedPiece === null || !g.pieces[selectedPiece]) return { items: [] };
    const { x0, y0, x1, y1 } = normalizePiece(g.pieces[selectedPiece]);
    return { kind: "piece", items: [{ box: { x0, y0, x1, y1 } }] };
  }
  if (tool === "select" && !isNodeGlyph(g)) {
    return selection.size ? { kind: "cells", items: [{ box: cellsBox([...selection]) }] } : { items: [] };
  }
  if (tool !== "move" && tool !== "nodes") return { items: [] };
  const outline = editableOutline();
  if (tool === "nodes") {
    const items = [...nodeSel].map((key) => [key, nodeAtKey(outline, key)]).filter(([, n]) => n)
      .map(([key, n]) => ({ keys: [key], box: { x0: n.x, y0: n.y, x1: n.x, y1: n.y } }));
    return { kind: "nodes", items };
  }
  const cmds = outlineToCommands(outline);
  const groups = cmds.length === outline.length ? contourObjects(cmds) : outline.map((_, i) => [i]);
  const picked = new Set([...nodeSel].map((k) => +k.split(":")[0]));
  const items = groups.filter((grp) => !picked.size || grp.some((ci) => picked.has(ci))).map((grp) => ({
    keys: grp.flatMap((ci) => outline[ci].nodes.map((_, ni) => `${ci}:${ni}`)),
    box: outlineExtent(grp.map((ci) => outline[ci])),
  }));
  return { kind: "shapes", items: items.filter((it) => it.keys.length) };
}

// Alinear a la letra: from its first column to its width, and from the
// baseline to the x height or the capital height.
function letterBox() {
  const [y0, y1] = axisRows("auto", font.metrics, font.active);
  return { x0: 0, x1: glyph().cols, y0, y1 };
}

// A single thing has nothing to line up with but the letter.
const alignsToLetter = (items) => items.length === 1 || $("alignTo").value === "letter";

// «Mover como grupo»: the chosen shapes or nodes count as one thing, so they
// keep their places relative to each other.
function groupedItems() {
  const target = alignItems(), { items } = target;
  if (!$("alignGroup").checked || items.length < 2) return target;
  const box = {
    x0: Math.min(...items.map((it) => it.box.x0)), x1: Math.max(...items.map((it) => it.box.x1)),
    y0: Math.min(...items.map((it) => it.box.y0)), y1: Math.max(...items.map((it) => it.box.y1)),
  };
  return { ...target, items: [{ keys: items.flatMap((it) => it.keys), box }] };
}

function updateAlignBox() {
  $("alignGroupBox").hidden = alignItems().items.length < 2;
  const { items } = groupedItems();
  $("alignBox").hidden = !items.length;
  if (!items.length) return;
  $("alignTo").disabled = items.length === 1;
  $("alignTo").options[0].disabled = items.length === 1;
  if (items.length === 1) $("alignTo").value = "letter";
  else if ($("alignTo").dataset.chosen !== "letter") $("alignTo").value = "selection";
  const few = items.length < (alignsToLetter(items) ? 2 : 3);
  $("distributeX").disabled = $("distributeY").disabled = few;
}

function runAlign(kind) {
  const target = groupedItems(), { items } = target;
  if (!items.length) return;
  const boxes = items.map((it) => it.box);
  const to = alignsToLetter(items) ? letterBox() : undefined;
  let offsets = kind === "x" || kind === "y" ? distributeOffsets(boxes, kind, to ?? null) : alignOffsets(boxes, kind, to);
  // Cells only move by whole cells.
  if (target.kind === "cells") offsets = offsets.map(([dx, dy]) => [Math.round(dx), Math.round(dy)]);
  if (offsets.every(([dx, dy]) => Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6)) return;
  if (target.kind === "cells") return nudge(...offsets[0]);
  checkpoint();
  const g = glyph();
  if (target.kind === "piece") {
    const [dx, dy] = offsets[0];
    const partners = mirrorPartners(selectedPiece);
    // Rounded corners on the piece's nodes go with it.
    const keys = pieceHandles(g.pieces[selectedPiece]).map((h) => [h, cornerKey(h.x, h.y)]).filter(([, k]) => k in g.corners);
    const carried = keys.map(([h, k]) => [cornerKey(h.x + dx, h.y + dy), g.corners[k]]);
    for (const [, k] of keys) delete g.corners[k];
    for (const [k, v] of carried) g.corners[k] = v;
    const q = translatePiece(g.pieces[selectedPiece], dx, dy);
    g.pieces[selectedPiece] = q;
    for (const p of partners) g.pieces[p.index] = normalizePiece(mirrorPiece(q, p.mirror));
    render();
    return;
  }
  const outline = ensureOutline();
  const before = { ...g.corners }, carried = [];
  items.forEach((it, i) => {
    const [dx, dy] = offsets[i];
    for (const key of it.keys) {
      const n = nodeAtKey(outline, key);
      const from = cornerKey(n.x, n.y);
      n.x += dx; n.y += dy;
      if (from in before) { delete g.corners[from]; carried.push([cornerKey(n.x, n.y), before[from]]); }
    }
  });
  for (const [k, v] of carried) g.corners[k] = v;
  const right = outlineMaxX(outline);
  if (right > g.cols) { g.cols = Math.min(24, Math.ceil(right)); syncControls(); }
  render();
}

$("alignBox").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-align]");
  if (b) runAlign(b.dataset.align);
});
$("alignGroup").addEventListener("change", updateAlignBox);
$("alignTo").addEventListener("change", (e) => { e.target.dataset.chosen = e.target.value; updateAlignBox(); });

function render(scope = "glyph") {
  fitFreeWidth();
  syncSpacing(font);
  // Placing or deleting the first piece turns the corner tool on or off.
  $("toolCorner").disabled = !cornersAvailable();
  const bgChar = font.view.background;
  if (glyph().readOnly) boldView = null;
  bounds = drawGlyph(board, font, glyph(), {
    guides: font.view.guides,
    metrics: font.view.metrics,
    labels: true,
    components: true,
    userGuides: font.view.userGuides ? font.guides : null,
    bounds: frozenBounds,
    // On the bold master the Regular shows behind, as a reference.
    background: master === "bold" ? font.glyphs[font.active] : bgChar && bgChar !== font.active ? font.glyphs[bgChar] : null,
    placeholder: placeholderChar(),
    placeholderStyle: { weight: font.view.placeholderWeight, width: font.view.placeholderWidth, size: font.view.placeholderSize },
    reference: true,
    preview: spaceDown,
  });
  const vb = board.viewBox.baseVal;
  fitBox = { x: vb.x, y: vb.y, w: vb.width, h: vb.height };
  if (zoomBox) board.setAttribute("viewBox", `${zoomBox.x} ${zoomBox.y} ${zoomBox.w} ${zoomBox.h}`);
  if (!spaceDown) decorate();
  $("zoomLevel").textContent = Math.round((fitBox.w / (zoomBox ?? fitBox).w) * 100) + "%";
  updateInfo();
  updateSizeInfo();
  updateAlignBox();
  paintRanges();
  if (scope === "font") renderCharmap();
  else if (scope === "glyph") dependents(font, font.active).forEach(updateThumb);
  if (scope) testbar.scheduleTest();
  if (master === "bold") syncBoldBar();
  scheduleWeights();
  persist();
}

// Sliders show their filled part through --fill (see style.css).
function paintRange(input) {
  const min = +input.min || 0, max = input.max === "" ? 100 : +input.max;
  const p = max > min ? ((+input.value - min) / (max - min)) * 100 : 0;
  input.style.setProperty("--fill", `${Math.min(100, Math.max(0, p))}%`);
}
const paintRanges = () => document.querySelectorAll('input[type="range"]').forEach(paintRange);
document.addEventListener("input", (e) => { if (e.target.type === "range") paintRange(e.target); });

// Character shown as the gray reference letter, or null.
function placeholderChar() {
  const mode = font.view.placeholder;
  const char = baseChar(font.active);
  if (mode === "off" || !char.trim()) return null;
  if (mode === "empty") {
    const g = font.glyphs[font.active];
    if (resolvedCells(font, g).length || resolvedOutline(font, g).length) return null;
  }
  return char;
}

function refreshAll() {
  selection.clear();
  floating = null;
  nodeSel.clear();
  compSel = null;
  syncControls();
  render("font");
  renderGallery();
}

// Editor-only overlay: mirror axes, selection and the selection rectangle.
function decorate() {
  const cu = font.cell;
  const g = glyph();
  const own = new Set(g.cells);
  for (const k of [...selection]) if (!own.has(k)) selection.delete(k);

  const layer = el("g", { "pointer-events": "none" });
  const top = -bounds.hi * cu, bottom = -bounds.lo * cu;
  const axisStyle = { stroke: "#ff52a9", "stroke-width": 1.5, "stroke-dasharray": "8 5", "vector-effect": "non-scaling-stroke" };
  if (font.view.mirrorH) {
    const x = (g.cols * cu) / 2;
    layer.appendChild(el("line", { x1: x, x2: x, y1: top, y2: bottom, ...axisStyle }));
  }
  if (font.view.mirrorV) {
    const [lo, hi] = axisRows(font.view.mirrorAxis, font.metrics, font.active);
    const y = -((lo + hi) / 2) * cu;
    layer.appendChild(el("line", { x1: 0, x2: g.cols * cu, y1: y, y2: y, ...axisStyle }));
  }
  for (const k of selection) {
    const [c, r] = parseKey(k);
    layer.appendChild(el("rect", {
      x: c * cu, y: -(r + 1) * cu, width: cu, height: cu,
      fill: "#2f80ed", "fill-opacity": 0.18, stroke: "#2f80ed", "stroke-width": 1, "vector-effect": "non-scaling-stroke",
    }));
  }
  if (tool === "select" && selection.size && !action) {
    for (const h of selScaleHandles()) {
      layer.appendChild(el("circle", {
        cx: h.x * cu, cy: -h.y * cu, r: cu * 0.17,
        fill: "#fff", stroke: "#2f80ed", "stroke-width": 2, "vector-effect": "non-scaling-stroke",
      }));
    }
  }
  if (tool === "corner") drawCornerMarkers(layer);
  if (tool === "piece") drawPieceMarkers(layer);
  if (tool === "poly") {
    if (!isNodeGlyph()) drawPieceMarkers(layer);
    if (polyDraft) drawPolyDraft(layer);
    syncPolyBar();
  }
  if (tool === "pen") { drawNodeMarkers(layer, { ghost: true }); drawPenDraft(layer); syncPenHint(); }
  if (tool === "knife") { drawNodeMarkers(layer, { ghost: true }); drawKnife(layer); }
  if (tool === "nodes") drawNodeMarkers(layer);
  if (tool === "move") drawMoveBox(layer);
  if (selectedComponent() && (tool === "select" || tool === "nodes")) drawComponentBox(layer);
  if (action?.type === "marquee" && action.moved) {
    const { x0, y0, x1, y1 } = action;
    layer.appendChild(el("rect", {
      x: Math.min(x0, x1) * cu, y: -Math.max(y0, y1) * cu,
      width: Math.abs(x1 - x0) * cu, height: Math.abs(y1 - y0) * cu,
      fill: "#2f80ed", "fill-opacity": 0.06, stroke: "#2f80ed", "stroke-dasharray": "4 3",
      "vector-effect": "non-scaling-stroke",
    }));
  }
  board.appendChild(layer);
}

let toastTimer = null;
function toast(message, duration = 2500) {
  const t = $("toast");
  t.textContent = message;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, duration);
}

// A glyph with nothing drawn: no cells and no node outline (own or from components).
const isEmptyGlyph = (g) => resolvedCells(font, g).length === 0 && resolvedOutline(font, g).length === 0
  && !resolvedPieces(font, g).some((p) => p.mode !== "cut");

// --- Character map ---
const thumbs = new Map(); // char -> cell element

function renderCharmap() {
  const map = $("charmap");
  if (!thumbs.size) {
    for (const group of GROUPS) map.appendChild(charmapGroup(group.name, group.chars));
  }
  syncAlternateGroup();
  syncDingbatGroup();
  allChars(font).forEach(updateThumb);
}

// One group of the map: its title with a "drawn / total" count, and its cells.
function charmapGroup(name, chars) {
  const box = document.createElement("section");
  box.className = "cm-group";
  const h = document.createElement("h2");
  const title = document.createElement("span");
  title.textContent = name;
  const count = document.createElement("span");
  count.className = "cm-count";
  h.append(title, count);
  const grid = document.createElement("div");
  grid.className = "cm-grid";
  for (const char of chars) {
    const cell = document.createElement("button");
    cell.type = "button";
    cell.className = "cm-cell";
    cell.dataset.char = char;
    cell.addEventListener("click", () => selectGlyph(char));
    thumbs.set(char, cell);
    grid.appendChild(cell);
  }
  box.append(h, grid);
  return box;
}

// Filters of the map: a kind of character and, optionally, a state.
const charFilter = { kind: "all", state: null };
const KINDS = {
  all: () => true,
  upper: (c) => c !== c.toLowerCase(),
  lower: (c) => c !== c.toUpperCase(),
  digits: (c) => /^[0-9]$/.test(c),
  signs: (c) => c.toLowerCase() === c.toUpperCase() && !/^[0-9]$/.test(c) && !isDingbat(c),
  dingbats: (c) => isDingbat(c),
};
const STATES = {
  drawn: (cell) => !cell.classList.contains("empty"),
  empty: (cell) => cell.classList.contains("empty"),
  composite: (cell) => cell.classList.contains("composite"),
};

// Hides the cells (and whole groups) left out by the filters and updates
// each group's count. Batched: updateThumb asks for it on every redraw.
let charmapSyncQueued = false;
function syncCharmapGroups() {
  if (charmapSyncQueued) return;
  charmapSyncQueued = true;
  queueMicrotask(() => {
    charmapSyncQueued = false;
    let shown = 0;
    for (const box of $("charmap").querySelectorAll(".cm-group")) {
      const cells = [...box.querySelectorAll(".cm-cell")];
      let visible = 0;
      for (const cell of cells) {
        const ok = KINDS[charFilter.kind](baseChar(cell.dataset.char)) && (!charFilter.state || STATES[charFilter.state](cell));
        cell.classList.toggle("filtered", !ok);
        if (ok) visible++;
      }
      box.classList.toggle("filtered", visible === 0);
      shown += visible;
      const drawn = cells.filter((c) => !c.classList.contains("empty")).length;
      box.querySelector(".cm-count").textContent = `${drawn} / ${cells.length}`;
    }
    $("charmapEmpty").hidden = shown > 0;
  });
}

document.querySelectorAll("#charFilters .filter").forEach((b) => b.addEventListener("click", () => {
  charFilter.kind = b.dataset.filter;
  document.querySelectorAll("#charFilters .filter").forEach((o) => {
    o.classList.toggle("active", o === b);
    o.setAttribute("aria-pressed", o === b);
  });
  syncCharmapGroups();
}));
document.querySelectorAll("#stateFilters .state").forEach((b) => b.addEventListener("click", () => {
  charFilter.state = charFilter.state === b.dataset.state ? null : b.dataset.state;
  document.querySelectorAll("#stateFilters .state").forEach((o) => {
    o.classList.toggle("active", o.dataset.state === charFilter.state);
    o.setAttribute("aria-pressed", o.dataset.state === charFilter.state);
  });
  syncCharmapGroups();
}));

// The "Alternativas" group at the end of the map, rebuilt when alternates
// are added or deleted.
let alternateSignature = null;
function syncAlternateGroup() {
  const keys = allChars(font).filter((k) => alternateOf(k) && !isDingbat(baseChar(k)));
  const signature = keys.join("\u0000");
  if (signature === alternateSignature) return;
  alternateSignature = signature;
  for (const k of [...thumbs.keys()]) if (alternateOf(k) && !isDingbat(baseChar(k))) thumbs.delete(k);
  $("charmap").querySelector(".cm-alternates")?.remove();
  if (!keys.length) return;
  const box = charmapGroup("Alternativas", keys);
  box.classList.add("cm-alternates");
  $("charmap").appendChild(box);
}

// The "Dingbats" group, which exists only once some have been added; the
// filter button appears with it.
let dingbatSignature = null;
function syncDingbatGroup() {
  const keys = allChars(font).filter((k) => isDingbat(baseChar(k)));
  const signature = keys.join("\u0000");
  if (signature === dingbatSignature) return;
  dingbatSignature = signature;
  for (const k of [...thumbs.keys()]) if (isDingbat(baseChar(k))) thumbs.delete(k);
  $("charmap").querySelector(".cm-dingbats")?.remove();
  $("dingbatFilter").hidden = !keys.length;
  if (!keys.length) {
    if (charFilter.kind === "dingbats") $("charFilters").querySelector('[data-filter="all"]').click();
    return;
  }
  const box = charmapGroup("Dingbats", keys);
  box.classList.add("cm-dingbats");
  $("charmap").appendChild(box);
}

function updateThumb(char) {
  const cell = thumbs.get(char);
  const g = font.glyphs[char];
  if (!cell || !g) return;
  const empty = isEmptyGlyph(g);
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
  drawGlyph(svg, font, g, { frame: "advance" });
  const label = document.createElement("span");
  label.className = "cm-label";
  const alt = alternateOf(char);
  label.textContent = alt ? `${alt.base === " " ? "esp" : alt.base}.${alt.n}` : char === " " ? "esp" : caseOf(char) ? `${caseOf(char)} may` : char;
  cell.replaceChildren(svg, label);
  if (hasOwnShape(font, g)) cell.appendChild(marker("own-dot", "Usa curvatura o redondeo propio"));
  if (g.grid != null) cell.appendChild(marker("grid-mark", `Grilla propia: ${GRIDS[g.grid]}`));
  if (g.outline) cell.appendChild(marker("node-mark", "Editada con nodos"));
  if (g.components.length) cell.appendChild(marker("comp-mark", "Compuesto con componentes"));
  // Only hand-edited bold masters can stop matching the Regular.
  if (g.bold && !g.bold.auto && masterPair(font, char).status === "incompatible") {
    cell.appendChild(marker("bold-mark", `El máster ${boldName()} no es compatible con el Regular`));
  }
  cell.classList.toggle("empty", empty);
  cell.classList.toggle("composite", g.components.length > 0);
  cell.classList.toggle("active", char === font.active);
  const capital = capitalOf(font, char);
  cell.classList.toggle("as-capital", !!capital);
  syncCharmapGroups();
  if (char === font.active) drawGlyph($("glyphThumb"), font, g, { frame: "advance" });
  cell.title = alt ? `${glyphName(char)} · alternativa ${alt.n} de «${alt.base}»`
    : caseOf(char) ? `${glyphName(char)} · acento de las mayúsculas acentuadas`
    : `${glyphName(char)} · ${codepoint(char)}`;
  if (capital) cell.title += ` · se escribe con «${capital}» (solo mayúsculas)`;
}

function marker(className, title) {
  const m = document.createElement("span");
  m.className = className;
  m.title = title;
  return m;
}

function selectGlyph(char) {
  const prev = font.active;
  refMove = false;
  selection.clear();
  floating = null;
  polyDraft = null;
  nodeSel.clear();
  compSel = null;
  font.active = char;
  boldView = null;
  // On a phone, choosing a letter takes you to it.
  if (document.body.dataset.mtab !== "draw") showMobileTab("draw");
  if (master === "bold") refreshBold(font, char);
  updateThumb(prev);
  updateThumb(char);
  thumbs.get(char)?.scrollIntoView({ block: "nearest" });
  syncControls();
  render(null);
}

// --- Drafts (the old "Mis letras") ---
function renderGallery() {
  const gallery = $("gallery");
  gallery.replaceChildren();
  font.drafts.forEach((draft, i) => {
    const item = document.createElement("div");
    item.className = "thumb";
    item.title = "Clic para copiar al glifo actual · doble clic para borrar";
    const svg = document.createElementNS(SVG_NS, "svg");
    drawGlyph(svg, font, draft, { frame: "advance" });
    item.appendChild(svg);
    if (hasOwnShape(font, draft)) item.appendChild(marker("own-dot", "Usa curvatura o redondeo propio"));
    item.addEventListener("click", () => {
      checkpoint();
      const { lsb, rsb } = glyph();
      font.glyphs[font.active] = createGlyph({ ...draft, lsb, rsb, components: [] });
      selection.clear();
      syncControls();
      render();
    });
    item.addEventListener("dblclick", () => {
      checkpoint();
      font.drafts.splice(i, 1);
      renderGallery();
      persist();
    });
    gallery.appendChild(item);
  });
}

// --- Tools and pointer ---
let tool = "draw";           // "draw" | "select"
const selection = new Set(); // selected own cells (never saved)
let clipboard = null;
let action = null;           // the drag in progress
let spaceDown = false;

// The tool's hint floats over the letter, so it only stays for a while: until
// the board is touched or a few seconds go by.
const HINT_TIME = 6000;
let hintKey = null;
let hintTimer = null;

function showHints() {
  clearTimeout(hintTimer);
  document.querySelector(".board-hints").classList.remove("gone");
  hintTimer = setTimeout(hideHints, HINT_TIME);
}

function hideHints() {
  clearTimeout(hintTimer);
  document.querySelector(".board-hints").classList.add("gone");
}

function setTool(next) {
  floating = null;
  polyDraft = null;
  penDraft = null;
  // A glyph edited with nodes has no grid drawing to work on.
  if (isNodeGlyph() && ["draw", "select"].includes(next)) {
    if (tool === "nodes" && !isFreeGrid()) {
      toast(master === "bold"
        ? `Este máster ${boldName()} está en nodos. Para dibujarlo en la grilla usa «Dibujar en la grilla», arriba.`
        : "Esta letra se edita con nodos. Para dibujar en la grilla, usa «Volver a la grilla» en el panel Glifo.");
    }
    next = "nodes";
  }
  if (next === "move" && !isNodeGlyph()) {
    toast("Mover trabaja con figuras de nodos: en la grilla libre, o con Nodos (A) en cualquier letra.");
    next = tool === "move" ? "draw" : tool;
  }
  if (next === "corner" && !cornersAvailable()) {
    toast("En la grilla de círculos, Esquinas redondea las esquinas de piezas y polígonos. Esta letra no tiene ninguno.");
    next = tool === "corner" ? "draw" : tool;
  }
  tool = next;
  $("toolKnife").classList.toggle("active", tool === "knife");
  $("knifeHint").hidden = tool !== "knife";
  $("toolPen").classList.toggle("active", tool === "pen");
  $("penHint").hidden = tool !== "pen";
  $("toolPoly").classList.toggle("active", tool === "poly");
  $("polyGroup").hidden = tool !== "poly";
  if (tool === "poly") syncPolyBar();
  if (tool !== "select") selection.clear();
  if (tool !== "piece" && tool !== "poly") selectedPiece = null;
  if (tool !== "nodes" && tool !== "move") nodeSel.clear();
  $("toolNodes").classList.toggle("active", tool === "nodes");
  $("toolMove").classList.toggle("active", tool === "move");
  $("nodeGroup").hidden = tool !== "nodes";
  $("pathfinderGroup").hidden = tool !== "nodes" && tool !== "move";
  if (tool !== "nodes") { setNodeAdd(false); setShapeMode(null); }
  $("toolPiece").classList.toggle("active", tool === "piece");
  $("pieceGroup").hidden = tool !== "piece";
  $("toolDraw").classList.toggle("active", tool === "draw");
  $("toolSelect").classList.toggle("active", tool === "select");
  $("toolCorner").classList.toggle("active", tool === "corner");
  $("cornerGroup").hidden = tool !== "corner";
  $("transformGroup").hidden = tool !== "select" && tool !== "nodes" && tool !== "move";
  $("boldGroup").hidden = master !== "bold";
  // Hints float over the board instead of taking space in the bar.
  $("boldHint").hidden = master !== "bold";
  $("polyHint").hidden = tool !== "poly";
  $("cornerHint").hidden = tool !== "corner";
  $("pieceHint").hidden = tool !== "piece";
  board.dataset.tool = tool;
  // Not on every call: changing letters keeps the tool and must not bring it back.
  if (hintKey !== `${tool} ${master}`) {
    hintKey = `${tool} ${master}`;
    showHints();
  }
  render(null);
}

function toUnits(evt) {
  const p = new DOMPoint(evt.clientX, evt.clientY).matrixTransform(board.getScreenCTM().inverse());
  return { x: p.x, y: -p.y };
}

// Pointer position in cells (fractional).
function toCells(evt) {
  const { x, y } = toUnits(evt);
  return { x: x / font.cell, y: y / font.cell };
}

const inBounds = (c, r) => c >= 0 && c < bounds.cols && r >= bounds.lo && r < bounds.hi;

function cellAt(evt) {
  const { x, y } = toCells(evt);
  const c = Math.floor(x), r = Math.floor(y);
  return inBounds(c, r) ? key(c, r) : null;
}

// Paints (or erases) a cell and its mirror images.
function paint(k, adding) {
  const g = glyph();
  const targets = mirrorKeys(k, {
    h: font.view.mirrorH, v: font.view.mirrorV, cols: g.cols,
    rows: axisRows(font.view.mirrorAxis, font.metrics, font.active),
  }).filter((t) => inBounds(...parseKey(t)));
  const cells = new Set(g.cells);
  let changed = false;
  for (const t of targets) {
    if (adding) {
      // Painting where a component was erased brings it back.
      if (restoreComponentCell(g, t)) changed = true;
      else if (!cells.has(t)) { cells.add(t); changed = true; }
    } else {
      if (cells.delete(t)) changed = true;
      if (eraseComponentCell(g, t)) changed = true;
    }
  }
  if (!changed) return;
  g.cells = [...cells];
  if (g.components.some(componentEdited)) syncGlyphPanel();
  render();
}

// --- Components on the canvas ---
// A component's position is the letter's own: with Seleccionar or Nodos it
// is dragged (or moved with the arrows) in this letter only. Clicking it
// also picks the part under the pointer (like the dot of an i), which
// Supr erases in this letter only. With Dibujar, clicking its ink erases
// it too: cells one by one; parts made of nodes or pieces whole.
let compSel = null; // index of the selected component of the active glyph
let compPart = null; // { index, at: [x, y] in the component's own cells }: the part clicked

const selectedComponent = () => (compSel === null ? null : glyph().components[compSel] ?? null);

// The contours of the picked part (an outer contour with its holes) as it
// is placed in the letter, or null.
function pickedPart() {
  const comp = selectedComponent();
  if (!comp || compPart?.index !== compSel) return null;
  const g = glyph();
  const pt = componentPoint(font, comp, ...compPart.at);
  const contours = componentContours(font, g, compSel);
  for (const obj of contourObjects(contours)) {
    const part = obj.map((ci) => contours[ci]);
    if (windingAt(part, pt) !== 0) return { part, pt };
  }
  return null;
}

// Erases the picked part of the component in this letter only: its cells
// (by their centres) and, if it is made of nodes or pieces, the part whole.
function erasePickedPart() {
  const picked = pickedPart();
  if (!picked) return false;
  const g = glyph(), comp = selectedComponent();
  checkpoint();
  for (const local of componentOwnCells(g, comp)) {
    const [c, r] = parseKey(local);
    if (comp.erase?.includes(local) || windingAt(picked.part, componentPoint(font, comp, c + 0.5, r + 0.5)) === 0) continue;
    (comp.erase ??= []).push(local);
  }
  if (windingAt(componentContours(font, g, compSel), picked.pt) !== 0) (comp.hide ??= []).push([...compPart.at]);
  compPart = null;
  syncGlyphPanel();
  render();
  toast(`Borrado solo en esta letra · «${comp.glyph}» no cambia (Restaurar en Componentes)`);
  return true;
}

// Where cell key `k` of the glyph falls in the component's own drawing.
const localKey = (comp, k) => {
  const [c, r] = parseKey(k);
  return key(...componentCellFromParent(font, comp, c, r));
};

// The component's own cells (unmoved, nothing erased).
const componentOwnCells = (g, comp) =>
  new Set(resolvedCells(font, { ...g, cells: [], outline: null, components: [{ glyph: comp.glyph, dx: 0, dy: 0 }] }));

function eraseComponentCell(g, k) {
  let changed = false;
  for (const comp of g.components) {
    const local = localKey(comp, k);
    if (comp.erase?.includes(local) || !componentOwnCells(g, comp).has(local)) continue;
    (comp.erase ??= []).push(local);
    changed = true;
  }
  return changed;
}

function restoreComponentCell(g, k) {
  let changed = false;
  for (const comp of g.components) {
    const local = localKey(comp, k);
    if (!comp.erase?.includes(local)) continue;
    comp.erase = comp.erase.filter((e) => e !== local);
    if (!comp.erase.length) delete comp.erase;
    changed = true;
  }
  return changed;
}

// Topmost component with ink under the point, or null.
function componentAt(p) {
  const g = glyph();
  for (let i = g.components.length - 1; i >= 0; i--) {
    if (!font.glyphs[g.components[i].glyph]) continue;
    if (windingAt(componentContours(font, g, i), [p.x, p.y]) !== 0) return i;
  }
  return null;
}

function startComponentDrag(index, p) {
  const comp = glyph().components[index];
  compSel = index;
  compPart = { index, at: componentLocalPoint(font, comp, p.x, p.y) };
  action = { type: "component", index, sx: p.x, sy: p.y, dx0: comp.dx, dy0: comp.dy, moved: false };
  renderComponents();
  render(null);
}

function dragComponent(evt) {
  const comp = glyph().components[action.index];
  if (!comp) return;
  const p = toCells(evt);
  const dx = action.dx0 + Math.round(p.x - action.sx), dy = action.dy0 + Math.round(p.y - action.sy);
  if (dx === comp.dx && dy === comp.dy) return;
  if (!action.moved) { checkpoint(); action.moved = true; }
  comp.dx = dx;
  comp.dy = dy;
  render();
}

function nudgeComponent(dx, dy) {
  const comp = selectedComponent();
  if (!comp) return;
  checkpoint("nudgeComponent");
  comp.dx += dx;
  comp.dy += dy;
  renderComponents();
  render();
}

// With Dibujar: hides the part of a component (made of nodes or pieces)
// under the pointer, in this letter only.
function hideComponentPart(index, p) {
  const comp = glyph().components[index];
  checkpoint();
  (comp.hide ??= []).push([p.x - comp.dx, p.y - comp.dy]);
  syncGlyphPanel();
  render();
  toast(`Borrado en esta letra · «${comp.glyph}» no cambia (Restaurar en Componentes)`);
}

function drawComponentBox(layer) {
  const g = glyph();
  const contours = componentContours(font, g, compSel);
  const xs = [], ys = [];
  for (const cmds of contours) {
    for (const c of cmds) if (c.type !== "Z") { xs.push(c.x); ys.push(c.y); }
  }
  if (!xs.length) return;
  const cu = font.cell, pad = 0.15;
  const picked = pickedPart();
  if (picked) {
    layer.appendChild(el("path", {
      d: contoursToPath(picked.part, cu), fill: NODE_COLOR, "fill-opacity": 0.35, stroke: NODE_COLOR,
      "stroke-width": 1.5, "vector-effect": "non-scaling-stroke",
    }));
  }
  const x0 = Math.min(...xs) - pad, x1 = Math.max(...xs) + pad, y0 = Math.min(...ys) - pad, y1 = Math.max(...ys) + pad;
  layer.appendChild(el("rect", {
    x: x0 * cu, y: -y1 * cu, width: (x1 - x0) * cu, height: (y1 - y0) * cu,
    fill: "none", stroke: NODE_COLOR, "stroke-width": 1.5, "stroke-dasharray": "6 4", "vector-effect": "non-scaling-stroke",
  }));
  const comp = g.components[compSel];
  const t = el("text", {
    x: x0 * cu, y: -y1 * cu - cu * 0.2, fill: NODE_COLOR, "font-size": cu * 0.32, "font-family": "inherit",
  });
  t.textContent = `${comp.glyph} · x ${comp.dx}, y ${comp.dy}` + (picked ? " · Supr borra la parte" : "");
  layer.appendChild(t);
}

let lastGuidePress = { index: -1, time: 0 };
board.addEventListener("pointerdown", (evt) => {
  hideHints();
  if (evt.button === 1 || (evt.button === 0 && (spaceDown || handMode))) {
    evt.preventDefault();
    const box = zoomBox ?? fitBox;
    action = { type: "pan", sx: evt.clientX, sy: evt.clientY, box: { ...box }, scale: board.getScreenCTM().a };
    board.classList.add("panning");
    return;
  }
  if (evt.button !== 0) return;
  if (glyph().readOnly) {
    toast(`Esta letra se arma con componentes: su máster ${boldName()} sale de las letras que la componen.`);
    return;
  }
  frozenBounds = bounds;
  if (refMove && glyph().ref) {
    const r = glyph().ref;
    action = { type: "refMove", start: toCells(evt), x: r.x, y: r.y, moved: false };
    return;
  }
  const guide = evt.target.closest?.(".user-guide-label");
  if (guide) {
    const index = +guide.dataset.guide, now = Date.now();
    // Two presses in a row on the same guide's pill (a double click): delete it.
    // (The board is redrawn between the clicks, so a dblclick event can't be trusted.)
    if (lastGuidePress.index === index && now - lastGuidePress.time < 450) {
      lastGuidePress = { index: -1, time: 0 };
      checkpoint();
      font.guides.splice(index, 1);
      syncControls();
      render(null);
      return;
    }
    lastGuidePress = { index, time: now };
    checkpoint();
    action = { type: "guide", index };
    return;
  }
  const metric = evt.target.closest?.(".metric-label.draggable");
  const side = evt.target.closest?.(".sb-label");
  if (metric || side) {
    checkpoint();
    action = metric ? { type: "metric", metric: metric.dataset.metric } : { type: "side", side: side.dataset.sb };
    return;
  }
  const g = glyph();
  const k = cellAt(evt);

  if (tool === "corner") {
    frozenBounds = null;
    startCorner(evt);
    return;
  }

  if (tool === "nodes") {
    frozenBounds = null;
    startNodeAction(evt);
    return;
  }

  if (tool === "move") {
    frozenBounds = null;
    startMoveAction(evt);
    return;
  }

  if (tool === "pen") { penPress(evt); return; }

  if (tool === "knife") {
    const { x, y } = toCells(evt);
    const at = pieceSnap(x, y, evt);
    action = { type: "knife", a: at, b: at };
    return;
  }

  if (tool === "poly") {
    // A click adds a point; dragging a node of a polygon already placed
    // moves it instead.
    const node = !polyDraft && !isNodeGlyph() ? nodeAt(evt) : null;
    action = { type: "polyPress", at: snapPoly(evt), node, sx: evt.clientX, sy: evt.clientY };
    return;
  }

  if (tool === "piece") {
    const handle = piecesLive() ? scaleHandleAt(evt) : null;
    if (handle) {
      checkpoint();
      action = { type: "scale", ...handle, orig: structuredClone(glyph().pieces) };
      return;
    }
    const node = piecesLive() ? nodeAt(evt) : null;
    if (node) {
      checkpoint();
      selectedPiece = node.index;
      action = { type: "node", ...node, shift: evt.shiftKey, ...nodeOrigin() };
      syncPieceList();
      return;
    }
    const { x, y } = toCells(evt);
    // Grid points; with Alt, half cells (thin slits, small dots). On the free
    // grid, its own soft magnet (Alt: none).
    const [sx, sy] = pieceSnap(x, y, evt);
    action = { type: "piece", x0: sx, y0: sy, x1: sx, y1: sy, moved: false, at: { x, y } };
    return;
  }

  if (tool === "draw") {
    if (!k) { frozenBounds = null; return; }
    const inked = g.cells.includes(k) || g.components.some((comp) => !comp.erase?.includes(localKey(comp, k)) && componentOwnCells(g, comp).has(localKey(comp, k)));
    if (!inked && g.components.length) {
      // A part of a component made of nodes or pieces: erased whole.
      const ci = componentAt(toCells(evt));
      if (ci !== null) { frozenBounds = null; hideComponentPart(ci, toCells(evt)); return; }
    }
    checkpoint();
    // An empty glyph is always drawn against the current metrics.
    if (g.cells.length === 0 && !g.components.length) g.metrics = { ...font.metrics };
    action = { type: "paint", adding: !inked };
    paint(k, action.adding);
    return;
  }

  // Select tool: drag a selected cell to move the selection,
  // otherwise drag a rectangle (or click a cell) to select.
  const p = toCells(evt);
  const grip = selection.size ? selScaleHandles().find((h) => Math.hypot(p.x - h.x, p.y - h.y) < 0.4) : null;
  if (grip) { startSelScale(grip.id); return; }
  if (k && selection.has(k) && !evt.shiftKey) {
    checkpoint();
    const lifted = liftSelection();
    action = { type: "move", sx: Math.floor(p.x), sy: Math.floor(p.y), dc: 0, dr: 0, lifted };
    return;
  }
  // A component (not the letter's own cells): drag it in this letter.
  const ci = k && g.cells.includes(k) ? null : componentAt(p);
  if (ci !== null && !evt.shiftKey) { selection.clear(); startComponentDrag(ci, p); return; }
  if (compSel !== null) { compSel = null; renderComponents(); }
  action = { type: "marquee", x0: p.x, y0: p.y, x1: p.x, y1: p.y, moved: false, additive: evt.shiftKey, cell: k };
});

window.addEventListener("pointermove", (evt) => {
  if (!action && tool === "nodes" && evt.target.closest?.("#board")) showNodeHover(evt);
  if (!action && tool === "pen" && penDraft && evt.target.closest?.("#board")) {
    penDraft.hover = snapPoly(evt);
    penDraft.cursor = toCells(evt);
    render(null);
  }
  if (!action && tool === "poly" && polyDraft && evt.target.closest?.("#board")) {
    const at = snapPoly(evt);
    if (!polyDraft.hover || at[0] !== polyDraft.hover[0] || at[1] !== polyDraft.hover[1]) { polyDraft.hover = at; render(null); }
  }
  if (!action) return;
  const g = glyph();
  switch (action.type) {
    case "pan": {
      const { box, sx, sy, scale } = action;
      zoomBox = { ...box, x: box.x - (evt.clientX - sx) / scale, y: box.y - (evt.clientY - sy) / scale };
      render(null);
      break;
    }
    case "refMove": {
      const p = toCells(evt), r = g.ref;
      if (!r) break;
      if (!action.moved) {
        if (Math.hypot(p.x - action.start.x, p.y - action.start.y) < pxToCells(3)) break;
        action.moved = true;
        checkpoint();
      }
      r.x = action.x + p.x - action.start.x;
      r.y = action.y + p.y - action.start.y;
      render(null);
      break;
    }
    case "guide": {
      const guide = font.guides[action.index];
      if (!guide) break;
      const p = toUnits(evt);
      const pad = font.cell * 2;
      // Dropped well outside the drawing area: the guide is deleted.
      action.out = p.x < bounds.left - pad || p.x > bounds.right + pad || p.y < bounds.lo * font.cell - pad || p.y > bounds.hi * font.cell + pad;
      const step = evt.altKey ? 1 : font.cell / 10;
      const v = guide.axis === "h" ? p.y : p.x;
      const at = Math.round(v / step) * step;
      if (at !== guide.at) action.moved = true;
      guide.at = at;
      board.classList.toggle("guide-out", action.out);
      render(null);
      break;
    }
    case "metric": {
      const rows = Math.round(toUnits(evt).y / font.cell);
      const next = setMetric(font.metrics, action.metric, Math.min(bounds.hi, Math.max(bounds.lo, rows)));
      if (!sameMetrics(next, font.metrics)) {
        font.metrics = next;
        syncMetricInputs();
        render(null);
      }
      break;
    }
    case "side": {
      // Sidebearings snap to tenths of a cell while dragging.
      const step = font.cell / 10;
      const x = Math.min(bounds.right, Math.max(bounds.left, toUnits(evt).x));
      const value = action.side === "lsb"
        ? Math.round(-x / step) * step
        : Math.round((x - g.cols * font.cell) / step) * step;
      const target = spacingGlyph();
      if (value !== target[action.side]) {
        target[action.side] = value;
        takeOwnSpacing(spacingKey(font, font.active));
        syncSpacing(font);
        syncGlyphPanel();
        render(spacingScope());
      }
      break;
    }
    case "corner": {
      dragCorner(evt);
      break;
    }
    case "node": {
      dragNode(evt);
      break;
    }
    case "scale": {
      dragScale(evt);
      break;
    }
    case "outScale": {
      dragOutlineScale(evt);
      break;
    }
    case "outRotate": {
      dragOutlineRotate(evt);
      break;
    }
    case "selScale": {
      dragSelScale(evt);
      break;
    }
    case "knife": {
      dragKnife(evt);
      break;
    }
    case "penDrag": {
      penDragTo(evt);
      break;
    }
    case "polyPress": {
      if (action.node && Math.hypot(evt.clientX - action.sx, evt.clientY - action.sy) > 4) {
        checkpoint();
        selectedPiece = action.node.index;
        action = { type: "node", ...action.node, shift: evt.shiftKey, ...nodeOrigin() };
        dragNode(evt);
      }
      break;
    }
    case "nodes":
    case "handle":
    case "segBend":
    case "shapeDraw":
    case "nodeMarquee": {
      moveNodeAction(evt);
      break;
    }
    case "piece": {
      const { x, y } = toCells(evt);
      let [x1, y1] = pieceSnap(x, y, evt);
      if (evt.shiftKey) {
        // Shift: as wide as tall (a square box: circle, regular star…).
        const side = Math.max(Math.abs(x1 - action.x0), Math.abs(y1 - action.y0));
        x1 = action.x0 + side * (x1 < action.x0 ? -1 : 1);
        y1 = action.y0 + side * (y1 < action.y0 ? -1 : 1);
      }
      if (x1 !== action.x1 || y1 !== action.y1) {
        action.x1 = x1; action.y1 = y1;
        action.moved = x1 !== action.x0 || y1 !== action.y0;
        render(null);
      }
      break;
    }
    case "component": {
      dragComponent(evt);
      break;
    }
    case "paint": {
      const k = cellAt(evt);
      if (k) paint(k, action.adding);
      break;
    }
    case "move": {
      const p = toCells(evt);
      const dc = Math.floor(p.x) - action.sx, dr = Math.floor(p.y) - action.sy;
      if (dc === action.dc && dr === action.dr) break;
      action.dc = dc; action.dr = dr;
      const { lifted } = action;
      applyShift(lifted.base, lifted.dc + dc, lifted.dr + dr);
      render();
      break;
    }
    case "marquee": {
      const p = toCells(evt);
      action.x1 = p.x; action.y1 = p.y;
      action.moved ||= Math.hypot(action.x1 - action.x0, action.y1 - action.y0) > 0.3;
      render(null);
      break;
    }
  }
});

window.addEventListener("pointerup", () => {
  if (!action) return;
  const done = action;
  action = null;
  frozenBounds = null;
  board.classList.remove("panning");
  if (done.type === "marquee") {
    const own = glyph().cells;
    if (!done.additive) selection.clear();
    if (done.moved) {
      cellsInRect(own, done.x0, done.y0, done.x1, done.y1).forEach((k) => selection.add(k));
    } else if (done.cell && own.includes(done.cell)) {
      if (done.additive && selection.has(done.cell)) selection.delete(done.cell);
      else selection.add(done.cell);
    }
    render(null);
    return;
  }
  if (done.type === "refMove") { render("glyph"); return; }
  if (done.type === "polyPress") { polyAdd(done.at); return; }
  if (done.type === "knife") { endKnife(done); return; }
  if (done.type === "penDrag") { if (done.closing) finishPen(); else render(null); return; }
  if (done.type === "component") { renderComponents(); render(done.moved ? "glyph" : null); return; }
  if (done.type === "pan") return;
  if (done.type === "move" && done.lifted === floating && floating) { floating.dc += done.dc; floating.dr += done.dr; }
  if (done.type === "corner") { endCorner(done); return; }
  if (done.type === "piece") { endPiece(done); return; }
  if (done.type === "selScale") {
    if (done.lifted === floating && done.last) floating = { base: done.last, dc: 0, dr: 0 };
    else floating = null;
    render(); syncPieceList(); return;
  }
  if (done.type === "node" || done.type === "scale") { render(); syncPieceList(); return; }
  if (["nodes", "handle", "segBend", "nodeMarquee", "shapeDraw", "outScale", "outRotate"].includes(done.type)) { endNodeAction(done); return; }
  if (done.type === "guide") {
    board.classList.remove("guide-out");
    if (done.out) font.guides.splice(done.index, 1);
    else if (!done.moved && font.guides[done.index]) {
      // A plain click on the pill: next color.
      const g = font.guides[done.index];
      g.color = GUIDE_COLORS[(GUIDE_COLORS.indexOf(g.color) + 1) % GUIDE_COLORS.length];
    }
    syncControls();
    render(null);
    return;
  }
  render(done.type === "metric" ? "font" : "glyph");
});

// --- Node tool (like Illustrator's direct selection) ---
// Shows the anchor points of the glyph's real outline. The first time a
// node is moved (or added, deleted, converted), the glyph's own drawing is
// turned into an editable outline; "Volver a la grilla" undoes that.
const NODE_COLOR = "#ff7133";
const nodeSel = new Set(); // "contour:node"

// The outline being edited: the glyph's own, or a preview of what its
// drawing would become.
function editableOutline() {
  const g = glyph();
  return g.outline ?? commandsToOutline(ownContours(font, g));
}

function ensureOutline() {
  const g = glyph();
  if (g.outline) return g.outline;
  g.outline = commandsToOutline(ownContours(font, g));
  if (!isFreeGrid(g)) toast("La letra ahora se edita con nodos. «Volver a la grilla» (panel Glifo) la devuelve a la grilla.");
  syncGlyphPanel();
  return g.outline;
}

// Pointer tolerance: a few screen pixels, in cells.
const pxToCells = (px) => px / (board.getScreenCTM().a * font.cell);

function nodeHit(outline, p, tol) {
  let best = null, bestDist = tol;
  outline.forEach((c, ci) => c.nodes.forEach((n, ni) => {
    const d = Math.hypot(n.x - p.x, n.y - p.y);
    if (d < bestDist) { best = `${ci}:${ni}`; bestDist = d; }
  }));
  return best;
}

// On the free grid every node shows its handles, as in FontBob, so any of
// them can be grabbed; elsewhere only the chosen nodes' handles are shown.
function handleHit(outline, p, tol) {
  const keys = isFreeGrid() ? outline.flatMap((c, ci) => c.nodes.map((_, ni) => `${ci}:${ni}`)) : [...nodeSel];
  for (const k of keys) {
    const [ci, ni] = k.split(":").map(Number);
    const n = outline[ci]?.nodes[ni];
    if (!n) continue;
    for (const which of ["in", "out"]) {
      if (n[which] && Math.hypot(n.x + n[which][0] - p.x, n.y + n[which][1] - p.y) < tol) return { ci, ni, which };
    }
  }
  return null;
}

const nodeAtKey = (outline, k) => {
  const [ci, ni] = k.split(":").map(Number);
  return outline[ci]?.nodes[ni];
};

// Nodes mirroring the given ones (with the mirror tools on), and how a
// movement maps onto them.
function nodePartners(outline, keys) {
  const g = glyph();
  const [lo, hi] = axisRows(font.view.mirrorAxis, font.metrics, font.active);
  const maps = [];
  if (font.view.mirrorH) maps.push({ pos: (x, y) => [g.cols - x, y], vec: ([dx, dy]) => [-dx, dy] });
  if (font.view.mirrorV) maps.push({ pos: (x, y) => [x, lo + hi - y], vec: ([dx, dy]) => [dx, -dy] });
  if (font.view.mirrorH && font.view.mirrorV) maps.push({ pos: (x, y) => [g.cols - x, lo + hi - y], vec: ([dx, dy]) => [-dx, -dy] });
  const taken = new Set(keys);
  const out = [];
  for (const k of keys) {
    const n = nodeAtKey(outline, k);
    for (const m of maps) {
      const [mx, my] = m.pos(n.x, n.y);
      const hit = nodeHit(outline, { x: mx, y: my }, 1e-6);
      if (hit && !taken.has(hit)) { taken.add(hit); out.push({ key: hit, of: k, vec: m.vec }); }
    }
  }
  return out;
}

// "＋ Agregar nodo": a click on the letter's edge adds a point there.
let nodeAddMode = false;

function setNodeAdd(on) {
  nodeAddMode = on;
  if (on) setShapeMode(null);
  $("nodeAdd").classList.toggle("active", on);
  $("nodeAdd").setAttribute("aria-pressed", on);
  board.classList.toggle("adding-node", on);
  document.getElementById("nodeHover")?.remove();
}

function addNodeAt(evt) {
  const p = toCells(evt);
  const seg = nearestSegment(editableOutline(), [p.x, p.y]);
  if (!seg || seg.dist > pxToCells(12)) {
    toast("Haz clic sobre el borde de la letra para agregar un nodo.");
    return null;
  }
  checkpoint();
  const outline = ensureOutline();
  const ni = splitSegment(outline, seg.contour, seg.index, seg.t);
  const k = `${seg.contour}:${ni}`;
  nodeSel.clear();
  nodeSel.add(k);
  render();
  return k;
}

// While adding nodes, a dot follows the pointer along the edge.
function showNodeHover(evt) {
  const p = toCells(evt);
  const outline = editableOutline();
  const seg = nearestSegment(outline, [p.x, p.y]);
  let dot = document.getElementById("nodeHover");
  // Outside add mode the dot only shows what a drag or double-click on the
  // edge would act on: not over a node, a handle or a drawing shape.
  const near = nodeAddMode ? 12 : 7;
  if (!seg || seg.dist > pxToCells(near) || shapeMode
    || (!nodeAddMode && (nodeHit(outline, p, pxToCells(9)) || handleHit(outline, p, pxToCells(9))))) { dot?.remove(); return; }
  const c = outline[seg.contour];
  const a = c.nodes[seg.index], b = c.nodes[(seg.index + 1) % c.nodes.length];
  const P = [[a.x, a.y], a.out ? [a.x + a.out[0], a.y + a.out[1]] : [a.x, a.y], b.in ? [b.x + b.in[0], b.y + b.in[1]] : [b.x, b.y], [b.x, b.y]];
  const t = seg.t, u = 1 - t;
  const x = u * u * u * P[0][0] + 3 * u * u * t * P[1][0] + 3 * u * t * t * P[2][0] + t * t * t * P[3][0];
  const y = u * u * u * P[0][1] + 3 * u * u * t * P[1][1] + 3 * u * t * t * P[2][1] + t * t * t * P[3][1];
  if (!dot) {
    dot = el("circle", { id: "nodeHover", fill: "#fff", stroke: NODE_COLOR, "stroke-width": 2, "vector-effect": "non-scaling-stroke", "pointer-events": "none" });
    board.appendChild(dot);
  }
  const px = 1 / board.getScreenCTM().a;
  dot.setAttribute("cx", x * font.cell);
  dot.setAttribute("cy", -y * font.cell);
  dot.setAttribute("r", 5 * px);
}

function startNodeAction(evt) {
  if (shapeMode) {
    const [x, y] = shapeSnap([toCells(evt).x, toCells(evt).y]);
    action = { type: "shapeDraw", x0: x, y0: y, x1: x, y1: y };
    return;
  }
  if (nodeAddMode && !handleHit(editableOutline(), toCells(evt), pxToCells(8))) {
    const k = addNodeAt(evt);
    if (!k) return;
    // The new node can be dragged right away.
    action = { type: "nodes", key: k, start: toCells(evt), keys: [k], moved: false, partners: [], orig: cloneOutline(glyph().outline), origCorners: { ...glyph().corners } };
    return;
  }
  const p = toCells(evt);
  const outline = editableOutline();
  const tol = pxToCells(8);
  const h = handleHit(outline, p, tol);
  if (h) {
    checkpoint();
    // Grabbing a handle chooses its node.
    if (!nodeSel.has(`${h.ci}:${h.ni}`)) { nodeSel.clear(); nodeSel.add(`${h.ci}:${h.ni}`); }
    const n = outline[h.ci].nodes[h.ni];
    const partners = nodePartners(outline, [`${h.ci}:${h.ni}`]).map((pt) => {
      // Which handle of the mirrored node mirrors this one.
      const pn = nodeAtKey(outline, pt.key);
      const target = pt.vec(n[h.which]);
      const dist = (v) => (v ? Math.hypot(v[0] - target[0], v[1] - target[1]) : Infinity);
      return { ...pt, which: dist(pn.in) <= dist(pn.out) ? "in" : "out" };
    });
    action = { type: "handle", ...h, smooth: isSmooth(n), partners };
    return;
  }
  const k = nodeHit(outline, p, tol);
  if (k) {
    if (evt.shiftKey) {
      if (nodeSel.has(k)) nodeSel.delete(k); else nodeSel.add(k);
    } else if (!nodeSel.has(k)) {
      nodeSel.clear();
      nodeSel.add(k);
    }
    checkpoint();
    const keys = [...nodeSel];
    action = {
      type: "nodes", key: k, start: p, keys, moved: false,
      partners: nodePartners(outline, keys),
      orig: cloneOutline(outline),
      origCorners: { ...glyph().corners },
    };
    render(null);
    return;
  }
  const corner = evt.shiftKey ? null : roundedCornerAt(p, tol);
  if (corner && evt.altKey) {
    // Alt: the rounded corner becomes real nodes, free to move. Its live
    // radius goes (use "Enderezar" to get the sharp corner back).
    checkpoint();
    const g = glyph();
    const real = outlineCorners();
    const carried = Object.fromEntries(corner.targets.map((t) => [t, real.get(t)?.radius ?? 0]).filter(([, r]) => r > 0));
    g.outline = commandsToOutline(roundedContours(outlineToCommands(ensureOutline()), { corners: carried }));
    for (const t of Object.keys(carried)) delete g.corners[t];
    const k = nodeHit(g.outline, p, tol);
    nodeSel.clear();
    if (k) nodeSel.add(k);
    action = {
      type: "nodes", key: k, start: p, keys: k ? [k] : [], moved: false,
      partners: k ? nodePartners(g.outline, [k]) : [], orig: cloneOutline(g.outline), origCorners: { ...g.corners },
    };
    render(null);
    return;
  }
  if (corner) {
    checkpoint();
    action = { type: "corner", ...corner, shift: false, dragged: false, fromNodes: true, radius: outlineCorners().get(corner.k).radius, before: glyph().corners[corner.k] };
    return;
  }
  // The edge itself: drag it to bend the curve (nothing changes on a plain click).
  const seg = evt.shiftKey ? null : nearestSegment(outline, [p.x, p.y]);
  if (seg && seg.dist < pxToCells(7)) {
    action = { type: "segBend", ...seg, start: p, moved: false, orig: cloneOutline(outline) };
    return;
  }
  // A component, where the letter's own outline has no ink: drag it.
  if (!evt.shiftKey && windingAt(outlineToCommands(outline), [p.x, p.y]) === 0) {
    const ci = componentAt(p);
    if (ci !== null) { nodeSel.clear(); startComponentDrag(ci, p); return; }
  }
  if (compSel !== null) { compSel = null; renderComponents(); }
  action = { type: "nodeMarquee", x0: p.x, y0: p.y, x1: p.x, y1: p.y, moved: false, additive: evt.shiftKey };
}

function moveNodeAction(evt) {
  const p = toCells(evt);
  if (action.type === "shapeDraw") {
    let [x, y] = evt.altKey ? [p.x, p.y] : shapeSnap([p.x, p.y]);
    if (evt.shiftKey) {
      // Square or circle.
      const side = Math.max(Math.abs(x - action.x0), Math.abs(y - action.y0));
      x = action.x0 + Math.sign(x - action.x0 || 1) * side;
      y = action.y0 + Math.sign(y - action.y0 || 1) * side;
    }
    action.x1 = x; action.y1 = y;
    render(null);
    return;
  }
  if (action.type === "nodeMarquee") {
    action.x1 = p.x; action.y1 = p.y;
    action.moved ||= Math.hypot(p.x - action.x0, p.y - action.y0) > pxToCells(4);
    render(null);
    return;
  }
  if (action.type === "segBend") {
    if (!action.moved) {
      if (Math.hypot(p.x - action.start.x, p.y - action.start.y) < pxToCells(3)) return;
      action.moved = true;
      checkpoint();
    }
    bendSegment(evt, p);
    return;
  }
  if (action.type === "handle") {
    const outline = ensureOutline();
    const n = outline[action.ci].nodes[action.ni];
    let v = [p.x - n.x, p.y - n.y];
    if (evt.shiftKey) v = constrain(v);
    n[action.which] = v;
    // A smooth node keeps both handles in line (Alt breaks them apart).
    const other = action.which === "in" ? "out" : "in";
    // Free grid, as in FontBob: each handle is its own; Alt mirrors the other
    // one. Elsewhere a smooth node keeps both in line (Alt breaks them apart).
    if ((isFreeGrid() ? evt.altKey : action.smooth && !evt.altKey) && n[other]) {
      const len = Math.hypot(...n[other]), lv = Math.hypot(...v) || 1;
      n[other] = [-v[0] / lv * len, -v[1] / lv * len];
    }
    for (const pt of action.partners) {
      const pn = nodeAtKey(outline, pt.key);
      pn[pt.which] = pt.vec(n[action.which]);
      const po = pt.which === "in" ? "out" : "in";
      if (n[other] && pn[po]) pn[po] = pt.vec(n[other]);
    }
    render(null);
    return;
  }
  // Moving nodes: the grabbed node snaps to the grid (Alt: no snapping),
  // Shift keeps the move horizontal, vertical or diagonal.
  let d = [p.x - action.start.x, p.y - action.start.y];
  if (!action.moved && Math.hypot(...d) < pxToCells(3)) return;
  if (evt.shiftKey) d = constrain(d);
  const grabbed = nodeAtKey(action.orig, action.key);
  if (!evt.altKey) {
    const to = [grabbed.x + d[0], grabbed.y + d[1]];
    const target = isFreeGrid() ? snapFree(to, new Set([...action.keys, ...action.partners.map((pt) => pt.key)])) : snapToGrid(to);
    d = [target[0] - grabbed.x, target[1] - grabbed.y];
  }
  if (action.lazy && !action.moved) checkpoint();
  action.moved = true;
  const outline = ensureOutline();
  // A rounded corner travels with its node.
  const g = glyph();
  g.corners = { ...action.origCorners };
  const carried = [];
  const place = (k, [dx, dy]) => {
    const o = nodeAtKey(action.orig, k), n = nodeAtKey(outline, k);
    n.x = o.x + dx;
    n.y = o.y + dy;
    const from = cornerKey(o.x, o.y);
    if (from in action.origCorners) {
      delete g.corners[from];
      carried.push([cornerKey(n.x, n.y), action.origCorners[from]]);
    }
  };
  for (const k of action.keys) place(k, d);
  for (const pt of action.partners) place(pt.key, pt.vec(d));
  for (const [k, v] of carried) g.corners[k] = v;
  render(null);
}

// Dragging an edge: the point of the curve under the pointer follows it, by
// moving the two handles of that segment (a straight edge gets handles first).
// A smooth end node keeps its handles in line (Alt breaks them apart).
function bendSegment(evt, p) {
  const { orig, contour, index, start } = action;
  const outline = ensureOutline();
  const c = outline[contour], o = orig[contour];
  const n = o.nodes.length, j = (index + 1) % n;
  const oa = o.nodes[index], ob = o.nodes[j];
  const t = Math.min(0.8, Math.max(0.2, action.t));
  const k = 1 / (3 * (1 - t) * t);
  let d = [p.x - start.x, p.y - start.y];
  if (evt.shiftKey) d = constrain(d);
  const third = [(ob.x - oa.x) / 3, (ob.y - oa.y) / 3];
  const h1 = oa.out ?? third, h2 = ob.in ?? [-third[0], -third[1]];
  const a = c.nodes[index], b = c.nodes[j];
  a.out = [h1[0] + d[0] * k, h1[1] + d[1] * k];
  b.in = [h2[0] + d[0] * k, h2[1] + d[1] * k];
  const keepSmooth = (node, was, which) => {
    const other = which === "out" ? "in" : "out";
    if (evt.altKey || !was[other] || !isSmooth(was)) return;
    const len = Math.hypot(...was[other]), l = Math.hypot(...node[which]) || 1;
    node[other] = [-node[which][0] / l * len, -node[which][1] / l * len];
  };
  keepSmooth(a, oa, "out");
  keepSmooth(b, ob, "in");
  render(null);
}

function endNodeAction(done) {
  if (done.type === "segBend") {
    if (!done.moved) { nodeSel.clear(); render(null); } else render("glyph");
    return;
  }
  if (done.type === "shapeDraw") {
    const w = Math.abs(done.x1 - done.x0), h = Math.abs(done.y1 - done.y0);
    if (w < 0.05 || h < 0.05) { render(null); return; }
    checkpoint();
    const g = glyph();
    let outline = ensureOutline();
    const contour = shapeContour(shapeMode, done);
    // Live radii are keyed by position. If this new rectangle reuses a
    // rounded corner, bake the old curve into the existing outline first so
    // the new corner starts sharp and can be rounded independently.
    const newCorners = new Set(contour.nodes.map((n) => cornerKey(n.x, n.y)));
    const carried = Object.fromEntries(Object.entries(g.corners ?? {}).filter(([k, r]) =>
      newCorners.has(k) && (r === "max" || +r > 0)));
    if (Object.keys(carried).length) {
      g.outline = commandsToOutline(roundedContours(outlineToCommands(outline), { corners: carried }));
      for (const k of Object.keys(carried)) delete g.corners[k];
      outline = g.outline;
    }
    outline.push(contour);
    nodeSel.clear();
    outline[outline.length - 1].nodes.forEach((_, ni) => nodeSel.add(`${outline.length - 1}:${ni}`));
    render();
    return;
  }
  if (done.type === "nodeMarquee") {
    if (!done.additive) nodeSel.clear();
    if (done.moved) {
      const [ax, bx] = [Math.min(done.x0, done.x1), Math.max(done.x0, done.x1)];
      const [ay, by] = [Math.min(done.y0, done.y1), Math.max(done.y0, done.y1)];
      editableOutline().forEach((c, ci) => c.nodes.forEach((n, ni) => {
        if (n.x >= ax && n.x <= bx && n.y >= ay && n.y <= by) nodeSel.add(`${ci}:${ni}`);
      }));
      if (tool === "move") selectWholeShapes();
    }
    render(null);
    return;
  }
  render("glyph");
}

// --- Scale the outline ---
// Four handles just outside the corners of the box around the contours with a
// chosen node (or all of them). Dragging one stretches them freely, the
// opposite corner staying put; Shift keeps the proportions, and dragging past
// the opposite corner flips them.
function outlineScaleBox() {
  const outline = editableOutline();
  const picked = new Set([...nodeSel].map((k) => +k.split(":")[0]));
  const targets = outline.map((_, ci) => ci).filter((ci) => !picked.size || picked.has(ci));
  if (!targets.length || targets.every((ci) => !outline[ci].nodes.length)) return { targets: [], from: null };
  return { targets, from: outlineExtent(targets.map((ci) => outline[ci])) };
}

function dragOutlineScale(evt) {
  const { from, id, orig, targets } = action;
  const left = id.includes("l"), bottom = id.includes("b");
  // Mover's handles sit on the box (offset 0).
  const o = action.offset ?? 0;
  const p = toCells(evt);
  // The pointer is on the handle, which may sit a little outside the corner.
  const px = Math.max(0, p.x + (left ? o : -o)), py = p.y + (bottom ? o : -o);
  const { fixed, fx, fy } = boxScale(from, id, [px, py], evt.shiftKey);
  if (Math.max(...[from.x0, from.x1].map((x) => fixed[0] + (x - fixed[0]) * fx)) > 24) return;
  applyOutlineMap(action, {
    point: ([x, y]) => [fixed[0] + (x - fixed[0]) * fx, fixed[1] + (y - fixed[1]) * fy],
    vector: ([x, y]) => [x * fx, y * fy],
  }, fx * fy < 0);
}

// Turns the chosen shapes around the centre of their box (Shift: 15° steps).
function dragOutlineRotate(evt) {
  const { from, start } = action;
  const cx = (from.x0 + from.x1) / 2, cy = (from.y0 + from.y1) / 2;
  const p = toCells(evt);
  let da = Math.atan2(p.y - cy, p.x - cx) - Math.atan2(start.y - cy, start.x - cx);
  if (evt.shiftKey) da = Math.round(da / (Math.PI / 12)) * (Math.PI / 12);
  const c = Math.cos(da), s = Math.sin(da);
  applyOutlineMap(action, {
    point: ([x, y]) => [cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c],
    vector: ([x, y]) => [x * c - y * s, x * s + y * c],
  }, false);
}

// Redraws the chosen contours of the action's original outline through `map`.
// Rounded corners sitting on those nodes go with them.
function applyOutlineMap({ orig, targets, origCorners }, map, reverse) {
  const g = glyph();
  const outline = orig.map((c, ci) => (targets.includes(ci) ? transformContour(c, map, reverse) : structuredClone(c)));
  const onNodes = new Set(targets.flatMap((ci) => orig[ci].nodes.map((n) => cornerKey(n.x, n.y))));
  const corners = {};
  for (const [k, v] of Object.entries(origCorners)) if (!onNodes.has(k)) corners[k] = v;
  for (const ci of targets) orig[ci].nodes.forEach((n, ni) => {
    const v = origCorners[cornerKey(n.x, n.y)];
    if (v === undefined) return;
    const m = outline[ci].nodes[reverse ? orig[ci].nodes.length - 1 - ni : ni];
    corners[cornerKey(m.x, m.y)] = v;
  });
  g.outline = outline;
  g.corners = corners;
  if (reverse) {
    nodeSel.clear();
    // With Mover the chosen shapes stay chosen (their nodes now run backwards).
    if (tool === "move") targets.forEach((ci) => outline[ci].nodes.forEach((_, ni) => nodeSel.add(`${ci}:${ni}`)));
  }
  const right = Math.max(...targets.flatMap((ci) => outline[ci].nodes.map((n) => n.x)));
  if (right > g.cols) { g.cols = Math.min(24, Math.ceil(right)); syncControls(); }
  render();
}

// --- Mover: whole shapes ---
// A click chooses the shape under the pointer (a letter's outer contour with
// its counters); dragging moves it, the squares of its box stretch it and the
// circle above it turns it. The chosen nodes are in `nodeSel` as in Nodos.
const NODE_BOX_HANDLES = ["tl", "t", "tr", "r", "br", "b", "bl", "l"];

function moveHandles() {
  if (action || !nodeSel.size) return [];
  const { from } = outlineScaleBox();
  if (!from) return [];
  const cx = (from.x0 + from.x1) / 2, cy = (from.y0 + from.y1) / 2;
  const at = { l: from.x0, r: from.x1, t: from.y1, b: from.y0 };
  const list = NODE_BOX_HANDLES.map((id) => ({
    id,
    x: id.includes("l") ? at.l : id.includes("r") ? at.r : cx,
    y: id.includes("t") ? at.t : id.includes("b") ? at.b : cy,
  }));
  list.push({ id: "rot", x: cx, y: from.y1 + pxToCells(26) });
  return list;
}

// The contours (outer + its counters) of the shape at `p`, or null.
function shapeAt(outline, p, tol) {
  const cmds = outlineToCommands(outline);
  if (cmds.length === outline.length) {
    const groups = contourObjects(cmds).filter((grp) => windingAt(grp.map((i) => cmds[i]), [p.x, p.y]) !== 0);
    if (groups.length) return groups[groups.length - 1];
  }
  const seg = nearestSegment(outline, [p.x, p.y]);
  if (!seg || seg.dist > tol) return null;
  const cs = outlineToCommands(outline);
  const grp = cs.length === outline.length ? contourObjects(cs).find((g2) => g2.includes(seg.contour)) : null;
  return grp ?? [seg.contour];
}

// Chooses whole shapes: any contour with a chosen node, and its counters.
function selectWholeShapes() {
  const outline = editableOutline();
  const cmds = outlineToCommands(outline);
  const picked = new Set([...nodeSel].map((k) => +k.split(":")[0]));
  const groups = cmds.length === outline.length ? contourObjects(cmds) : outline.map((_, i) => [i]);
  for (const grp of groups) {
    if (!grp.some((ci) => picked.has(ci))) continue;
    for (const ci of grp) outline[ci].nodes.forEach((_, ni) => nodeSel.add(`${ci}:${ni}`));
  }
}

function startMoveAction(evt) {
  const p = toCells(evt);
  const outline = editableOutline();
  const handle = moveHandles().find((hd) => Math.hypot(p.x - hd.x, p.y - hd.y) < pxToCells(9));
  if (handle) {
    checkpoint();
    const { targets, from } = outlineScaleBox();
    ensureOutline();
    action = {
      type: handle.id === "rot" ? "outRotate" : "outScale", id: handle.id, targets, from, start: p, offset: 0,
      orig: cloneOutline(glyph().outline), origCorners: { ...glyph().corners },
    };
    return;
  }
  const grp = shapeAt(outline, p, pxToCells(8));
  if (!grp) {
    if (compSel !== null) { compSel = null; renderComponents(); }
    action = { type: "nodeMarquee", x0: p.x, y0: p.y, x1: p.x, y1: p.y, moved: false, additive: evt.shiftKey };
    return;
  }
  const keysOf = (grp2) => grp2.flatMap((ci) => outline[ci].nodes.map((_, ni) => `${ci}:${ni}`));
  const mine = keysOf(grp);
  if (evt.shiftKey) {
    // Shift: add the shape to the choice, or take it out of it.
    if (mine.every((k) => nodeSel.has(k))) mine.forEach((k) => nodeSel.delete(k)); else mine.forEach((k) => nodeSel.add(k));
    render(null);
    return;
  }
  if (!mine.every((k) => nodeSel.has(k))) { nodeSel.clear(); mine.forEach((k) => nodeSel.add(k)); }
  // The undo step is made at the first real movement: a plain click only chooses.
  const keys = [...nodeSel];
  action = {
    type: "nodes", key: keys[0], start: p, keys, moved: false, lazy: true,
    partners: nodePartners(outline, keys), orig: cloneOutline(outline), origCorners: { ...glyph().corners },
  };
  render(null);
}

function drawMoveBox(layer) {
  const outline = editableOutline();
  const picked = new Set([...nodeSel].map((k) => +k.split(":")[0]));
  const cu = font.cell, px = 1 / board.getScreenCTM().a;
  if (picked.size) {
    layer.appendChild(el("path", {
      d: contoursToPath(outlineToCommands(outline.filter((_, ci) => picked.has(ci))), cu), fill: "none",
      stroke: NODE_COLOR, "stroke-width": 1.5, "vector-effect": "non-scaling-stroke",
    }));
  }
  const { targets, from } = outlineScaleBox();
  if (!from || !picked.size || action?.type === "nodes") return;
  const box = outlineExtent(targets.map((ci) => outline[ci]));
  layer.appendChild(el("rect", {
    x: box.x0 * cu, y: -box.y1 * cu, width: (box.x1 - box.x0) * cu, height: (box.y1 - box.y0) * cu,
    fill: "none", stroke: NODE_COLOR, "stroke-width": 1, "vector-effect": "non-scaling-stroke",
  }));
  const hs = moveHandles();
  const rot = hs.find((hd) => hd.id === "rot"), top = hs.find((hd) => hd.id === "t");
  if (rot && top) {
    layer.appendChild(el("line", { x1: top.x * cu, y1: -top.y * cu, x2: rot.x * cu, y2: -rot.y * cu, stroke: NODE_COLOR, "stroke-width": 1, "vector-effect": "non-scaling-stroke" }));
  }
  for (const hd of hs) {
    if (hd.id === "rot") layer.appendChild(el("circle", { cx: hd.x * cu, cy: -hd.y * cu, r: 5 * px, fill: "#fff", stroke: NODE_COLOR, "stroke-width": 1.5, "vector-effect": "non-scaling-stroke" }));
    else {
      const size = 7 * px;
      layer.appendChild(el("rect", { x: hd.x * cu - size / 2, y: -hd.y * cu - size / 2, width: size, height: size, fill: "#fff", stroke: NODE_COLOR, "stroke-width": 1.2, "vector-effect": "non-scaling-stroke" }));
    }
  }
}

// Shift: snap a vector to multiples of 45°.
function constrain([dx, dy]) {
  const len = Math.hypot(dx, dy);
  const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  return [Math.cos(a) * len, Math.sin(a) * len];
}

// Double-click: on a node, corner ↔ smooth; on a segment, a new node.
function nodeDoubleClick(evt) {
  const p = toCells(evt);
  const tol = pxToCells(8);
  const preview = editableOutline();
  const k = nodeHit(preview, p, tol);
  if (k) {
    checkpoint();
    const outline = ensureOutline();
    const [ci, ni] = k.split(":").map(Number);
    toggleSmooth(outline, ci, ni);
    render();
    return;
  }
  const seg = nearestSegment(preview, [p.x, p.y]);
  if (seg && seg.dist < tol) {
    checkpoint();
    const outline = ensureOutline();
    const ni = splitSegment(outline, seg.contour, seg.index, seg.t);
    nodeSel.clear();
    nodeSel.add(`${seg.contour}:${ni}`);
    render();
  }
}

function deleteSelectedNodes() {
  if (!nodeSel.size) return;
  checkpoint();
  const g = glyph();
  ensureOutline();
  g.outline = deleteNodes(g.outline, [...nodeSel]);
  nodeSel.clear();
  render();
}

function nudgeNodes(dx, dy) {
  if (!nodeSel.size) return;
  checkpoint("nudgeNodes");
  const outline = ensureOutline();
  const keys = [...nodeSel];
  const g = glyph();
  const before = { ...g.corners };
  const carried = [];
  const shift = (n, mx, my) => {
    const from = cornerKey(n.x, n.y);
    n.x += mx; n.y += my;
    if (from in before) { delete g.corners[from]; carried.push([cornerKey(n.x, n.y), before[from]]); }
  };
  for (const k of keys) shift(nodeAtKey(outline, k), dx, dy);
  for (const pt of nodePartners(outline, keys)) shift(nodeAtKey(outline, pt.key), ...pt.vec([dx, dy]));
  for (const [k, v] of carried) g.corners[k] = v;
  render();
}

// --- Rectangle and ellipse (to combine with the pathfinder) ---
// Shapes snap to grid points when close, otherwise to half points.
const shapeSnap = (pt) => isFreeGrid() ? snapFree(pt) : pt.map((v) => (Math.abs(Math.round(v) - v) < 0.25 ? Math.round(v) : Math.round(v * 2) / 2));
let shapeMode = null; // null | "rect" | "ellipse"

function setShapeMode(mode) {
  shapeMode = mode;
  $("shapeRect").classList.toggle("active", mode === "rect");
  $("shapeEllipse").classList.toggle("active", mode === "ellipse");
  if (mode && nodeAddMode) setNodeAdd(false);
  board.classList.toggle("drawing-shape", !!mode);
}

// A new contour (counter-clockwise, so it is ink) from a dragged box.
function shapeContour(mode, { x0, y0, x1, y1 }) {
  const [ax, bx] = [Math.min(x0, x1), Math.max(x0, x1)], [ay, by] = [Math.min(y0, y1), Math.max(y0, y1)];
  if (mode === "rect") {
    return { closed: true, nodes: [[ax, ay], [bx, ay], [bx, by], [ax, by]].map(([x, y]) => ({ x, y, in: null, out: null })) };
  }
  const K = 0.5522847498;
  const cx = (ax + bx) / 2, cy = (ay + by) / 2, rx = (bx - ax) / 2, ry = (by - ay) / 2;
  return { closed: true, nodes: [
    { x: cx + rx, y: cy, in: [0, -K * ry], out: [0, K * ry] },
    { x: cx, y: cy + ry, in: [K * rx, 0], out: [-K * rx, 0] },
    { x: cx - rx, y: cy, in: [0, K * ry], out: [0, -K * ry] },
    { x: cx, y: cy - ry, in: [-K * rx, 0], out: [K * rx, 0] },
  ] };
}

// --- Pathfinder ("Buscatrazos") ---
// Works on the shapes (outer contour + its holes) that have a selected
// node, or on all of them; with a single shape selected, on all of them
// with that one on top. The result replaces them and stays selected.
// Pathfinder options that keep the live rounding of corners an operation
// swallows: they are baked into the outline (see dropBaked).
const keepRounding = () => ({ corners: glyph().corners, baked: [] });

// Baked corners are curves now: their keys no longer apply.
function dropBaked({ baked }) {
  for (const k of baked) delete glyph().corners[k];
}

function runPathfinder(op) {
  const preview = editableOutline();
  const objects = contourObjects(outlineToCommands(preview));
  const picked = new Set([...nodeSel].map((k) => +k.split(":")[0]));
  let chosen = picked.size ? objects.filter((obj) => obj.some((ci) => picked.has(ci))) : objects;
  // One shape selected (e.g. a rectangle just drawn): it works on all the
  // others, as the shape on top.
  if (chosen.length === 1 && objects.length > 1) {
    chosen = [...objects.filter((obj) => obj !== chosen[0]), chosen[0]];
  }
  if (op !== "unite" && chosen.length < 2) {
    toast("Elige al menos dos formas (un punto de cada una, con Shift) o deja todo sin elegir.");
    return;
  }
  checkpoint();
  const outline = ensureOutline();
  const commands = outlineToCommands(outline);
  const keep = keepRounding();
  const result = pathfinder(op, chosen.map((obj) => obj.map((ci) => commands[ci])), keep);
  dropBaked(keep);
  const used = new Set(chosen.flat());
  const at = Math.min(...used);
  const kept = outline.filter((_, ci) => !used.has(ci));
  const before = outline.filter((_, ci) => ci < at && !used.has(ci)).length;
  const added = commandsToOutline(result);
  glyph().outline = [...kept.slice(0, before), ...added, ...kept.slice(before)];
  nodeSel.clear();
  added.forEach((c, i) => c.nodes.forEach((_, ni) => nodeSel.add(`${before + i}:${ni}`)));
  render();
  if (!added.length) toast("No quedó nada: las formas no se superponían.");
}

// Corner nodes are squares, smooth ones (collinear handles) green circles;
// handles are small hollow circles and the first node of each contour carries
// an arrow showing its direction, as in Glyphs.
const SMOOTH_COLOR = "#2ca05a";
const isSmoothNode = (n) => {
  if (!n.in || !n.out) return false;
  const cross = n.in[0] * n.out[1] - n.in[1] * n.out[0];
  const dot = n.in[0] * n.out[0] + n.in[1] * n.out[1];
  return dot < 0 && Math.abs(cross) <= 1e-6 * (Math.hypot(...n.in) * Math.hypot(...n.out) || 1);
};

// A letter with live rounded corners keeps its nodes sharp (that is what
// stays editable), so the nodes of the curves those corners really draw are
// shown too, read-only, as Glyphs would show them: null when it has none.
function roundedNodes() {
  const g = glyph();
  if (!g.outline) return null;
  const shape = glyphShape(font, g);
  const live = shape.rounding > 0 || Object.values(shape.corners).some((r) => r !== 0);
  return live ? commandsToOutline(ownContours(font, g)) : null;
}

const sameSpot = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) < 1e-4;

// A node where a straight edge runs into a curve (or two curves meet) in
// the same direction: smooth although only one side has a handle.
function tangentSmooth(contour, i) {
  const nodes = contour.nodes, n = nodes.length, node = nodes[i];
  if (isSmoothNode(node)) return true;
  if (!!node.in === !!node.out) return false;
  const prev = nodes[(i - 1 + n) % n], next = nodes[(i + 1) % n];
  const a = node.in ? node.in : [prev.x - node.x, prev.y - node.y];
  const b = node.out ? node.out : [next.x - node.x, next.y - node.y];
  const la = Math.hypot(...a), lb = Math.hypot(...b);
  if (la < 1e-9 || lb < 1e-9) return false;
  return Math.abs(a[0] * b[1] - a[1] * b[0]) / (la * lb) < 0.02 && a[0] * b[0] + a[1] * b[1] < 0;
}

function drawRoundedNodes(layer, rounded, sharp) {
  const cu = font.cell;
  const px = 1 / board.getScreenCTM().a;
  const sharpNodes = sharp.flatMap((c) => c.nodes);
  layer.appendChild(el("path", {
    d: contoursToPath(outlineToCommands(rounded), cu), fill: "none", stroke: NODE_COLOR,
    "stroke-width": 1, "vector-effect": "non-scaling-stroke",
  }));
  for (const c of rounded) c.nodes.forEach((n, ni) => {
    // A corner left sharp is already drawn by the editable layer.
    if (!n.in && !n.out && sharpNodes.some((s) => sameSpot(s, n))) return;
    const smooth = tangentSmooth(c, ni);
    const nx = n.x * cu, ny = -n.y * cu;
    for (const which of ["in", "out"]) {
      if (!n[which]) continue;
      const hx = (n.x + n[which][0]) * cu, hy = -(n.y + n[which][1]) * cu;
      layer.appendChild(el("line", { x1: nx, y1: ny, x2: hx, y2: hy, stroke: NODE_COLOR, "stroke-opacity": 0.6, "stroke-width": 0.75, "vector-effect": "non-scaling-stroke" }));
      layer.appendChild(el("circle", { cx: hx, cy: hy, r: 2.5 * px, fill: "#fff", stroke: NODE_COLOR, "stroke-width": 1, "vector-effect": "non-scaling-stroke" }));
    }
    const attrs = { fill: "#fff", stroke: smooth ? SMOOTH_COLOR : NODE_COLOR, "stroke-width": 1.2, "vector-effect": "non-scaling-stroke" };
    if (smooth) layer.appendChild(el("circle", { cx: nx, cy: ny, r: 3 * px, ...attrs }));
    else layer.appendChild(el("rect", { x: nx - 2.75 * px, y: ny - 2.75 * px, width: 5.5 * px, height: 5.5 * px, ...attrs }));
  });
}

// The rounded corner whose curve has a node under the pointer: pressing
// it in the node tool edits that corner's radius, like the corner tool.
function roundedCornerAt(p, tol) {
  const rounded = roundedNodes();
  if (!rounded) return null;
  const sharpNodes = editableOutline().flatMap((c) => c.nodes);
  for (const c of rounded) for (const n of c.nodes) {
    if (Math.hypot(n.x - p.x, n.y - p.y) > tol) continue;
    if (!n.in && !n.out && sharpNodes.some((s) => sameSpot(s, n))) continue;
    let best = null, bestDist = Infinity;
    for (const [k, corner] of outlineCorners()) {
      const d = Math.hypot(corner.x - n.x, corner.y - n.y);
      if (corner.radius > 0 && d <= corner.radius * 1.5 + 0.1 && d < bestDist) { best = { k, ...corner }; bestDist = d; }
    }
    if (best) {
      // The node slides along its edge, away from or towards the corner.
      const len = Math.hypot(n.x - best.x, n.y - best.y) || 1;
      return { ...cornerHit(best), dir: [(n.x - best.x) / len, (n.y - best.y) / len] };
    }
  }
  return null;
}

function drawNodeMarkers(layer, { ghost = false } = {}) {
  const cu = font.cell;
  const outline = editableOutline();
  const px = 1 / board.getScreenCTM().a; // one screen pixel, in units
  const rounded = roundedNodes();
  layer.appendChild(el("path", {
    d: contoursToPath(outlineToCommands(outline), cu), fill: "none", stroke: NODE_COLOR,
    "stroke-width": 1, "vector-effect": "non-scaling-stroke",
    ...(rounded ? { "stroke-dasharray": "3 3", "stroke-opacity": 0.55 } : {}),
  }));
  if (rounded) drawRoundedNodes(layer, rounded, outline);
  // The segments next to a chosen node are drawn heavier, as in FontBob.
  if (isFreeGrid() && nodeSel.size) {
    const hi = new Set();
    outline.forEach((c, ci) => c.nodes.forEach((_, ni) => {
      if (!nodeSel.has(`${ci}:${ni}`)) return;
      const n = c.nodes.length;
      hi.add(`${ci}:${(ni - 1 + n) % n}`);
      hi.add(`${ci}:${ni}`);
    }));
    const parts = [];
    for (const k of hi) {
      const [ci, i] = k.split(":").map(Number);
      const c = outline[ci], n = c.nodes.length;
      if (!c.closed && i >= n - 1) continue;
      const cmds = outlineToCommands([{ closed: false, nodes: [c.nodes[i], c.nodes[(i + 1) % n]] }]).flat().filter((cm) => cm.type !== "Z");
      parts.push(contoursToPath([cmds], cu));
    }
    if (parts.length) layer.appendChild(el("path", { d: parts.join(" "), fill: "none", stroke: NODE_COLOR, "stroke-width": 2.5, "vector-effect": "non-scaling-stroke" }));
  }
  outline.forEach((c, ci) => c.nodes.forEach((n, ni) => {
    const selected = nodeSel.has(`${ci}:${ni}`);
    const nx = n.x * cu, ny = -n.y * cu;
    if (selected || isFreeGrid()) {
      for (const which of ["in", "out"]) {
        if (!n[which]) continue;
        const hx = (n.x + n[which][0]) * cu, hy = -(n.y + n[which][1]) * cu;
        // Free grid: handles of unchosen nodes are quieter.
        const quiet = !selected;
        layer.appendChild(el("line", { x1: nx, y1: ny, x2: hx, y2: hy, stroke: NODE_COLOR, "stroke-width": 0.75, "stroke-opacity": quiet ? 0.45 : 1, "vector-effect": "non-scaling-stroke" }));
        layer.appendChild(el("circle", { cx: hx, cy: hy, r: (quiet ? 2.5 : 3) * px, fill: quiet ? NODE_COLOR : "#fff", "fill-opacity": quiet ? 0.7 : 1, stroke: NODE_COLOR, "stroke-width": 1, "vector-effect": "non-scaling-stroke" }));
      }
    }
    const color = isSmoothNode(n) ? SMOOTH_COLOR : NODE_COLOR;
    const attrs = { fill: selected ? (isFreeGrid() ? "#1d1d1b" : color) : "#fff", stroke: color, "stroke-width": 1.2, "vector-effect": "non-scaling-stroke" };
    if (isSmoothNode(n)) layer.appendChild(el("circle", { cx: nx, cy: ny, r: 3 * px, ...attrs }));
    else {
      const size = 5.5 * px;
      layer.appendChild(el("rect", { x: nx - size / 2, y: ny - size / 2, width: size, height: size, ...attrs }));
    }
    if (ni === 0 && c.nodes.length > 1) {
      const next = c.nodes[1];
      let dx = n.out ? n.out[0] : 0, dy = n.out ? n.out[1] : 0;
      if (Math.hypot(dx, dy) < 1e-9) {
        dx = (next.in ? next.x + next.in[0] : next.x) - n.x;
        dy = (next.in ? next.y + next.in[1] : next.y) - n.y;
      }
      const len = Math.hypot(dx, dy);
      if (len > 1e-9) {
        // screen direction (y is negated)
        const ux = dx / len, uy = -dy / len;
        const tip = 13 * px, back = 6 * px, half = 3.5 * px;
        const bx = nx + ux * back, by = ny + uy * back;
        layer.appendChild(el("polygon", {
          points: `${nx + ux * tip},${ny + uy * tip} ${bx - uy * half},${by + ux * half} ${bx + uy * half},${by - ux * half}`,
          fill: NODE_COLOR,
        }));
      }
    }
  }));
  if (action?.type === "shapeDraw" && action.x1 !== action.x0 && action.y1 !== action.y0) {
    layer.appendChild(el("path", {
      d: contoursToPath(outlineToCommands([shapeContour(shapeMode, action)]), cu),
      fill: NODE_COLOR, "fill-opacity": 0.15, stroke: NODE_COLOR, "stroke-width": 1.5, "vector-effect": "non-scaling-stroke",
    }));
  }
  if (action?.type === "nodeMarquee" && action.moved) {
    const { x0, y0, x1, y1 } = action;
    layer.appendChild(el("rect", {
      x: Math.min(x0, x1) * cu, y: -Math.max(y0, y1) * cu, width: Math.abs(x1 - x0) * cu, height: Math.abs(y1 - y0) * cu,
      fill: NODE_COLOR, "fill-opacity": 0.06, stroke: NODE_COLOR, "stroke-dasharray": "4 3", "vector-effect": "non-scaling-stroke",
    }));
  }
}

// --- Piece tool (square grid) ---
let pieceMode = "add";
let selectedPiece = null; // index in the glyph's own pieces

const PIECE_COLOR = "#ff7133";

// A drag from one lattice point to another places a piece; the corner where
// the drag starts is the piece's corner (right angle, or centre of the
// quarter ellipse; an ellipse or a capsule just fills the box). A click on
// a piece selects it.
function endPiece(done) {
  const g = glyph();
  if (!done.moved || done.x0 === done.x1 || done.y0 === done.y1) {
    if (!piecesLive()) return;
    const { x, y } = done.at;
    const hit = g.pieces.map((p, i) => [normalizePiece(p), i])
      .filter(([p]) => x >= p.x0 && x <= p.x1 && y >= p.y0 && y <= p.y1)
      .map(([, i]) => i).pop();
    selectedPiece = hit ?? null;
    render(null);
    syncPieceList();
    return;
  }
  checkpoint();
  const piece = normalizePiece({
    x0: done.x0, y0: done.y0, x1: done.x1, y1: done.y1,
    corner: (done.y0 <= done.y1 ? "b" : "t") + (done.x0 <= done.x1 ? "l" : "r"),
    shape: $("pieceShape").value, mode: pieceMode, ...pieceParams(),
  });
  if (!piecesLive()) {
    joinOutline(piece);
    return;
  }
  if (piece.mode === "cut" && !g.cells.length && !g.pieces.some((p) => p.mode !== "cut")) {
    toast("«Recortar» quita tinta: en una letra vacía no se ve. Usa «Agregar».");
  }
  placePiece(piece);
}

// Settings of the star and regular polygon pieces (toolbar sliders).
const pieceSettings = { star: { ...STAR_DEFAULT }, ngon: { ...NGON_DEFAULT }, ring: { ...RING_DEFAULT }, arc: { ...RING_DEFAULT } };
const pieceParams = () => pieceSettings[$("pieceShape").value] ?? {};

// Pieces are part of the grid drawing, on either grid, and stay editable;
// only in a letter edited with nodes do they join the outline instead.
const piecesLive = () => !isNodeGlyph();

// Adds a piece (and its mirror images, with the mirror on) and selects it.
function placePiece(piece) {
  const g = glyph();
  const [lo, hi] = axisRows(font.view.mirrorAxis, font.metrics, font.active);
  const placed = [piece];
  if (font.view.mirrorH) placed.push(...placed.map((p) => mirrorPiece(p, { h: g.cols })));
  if (font.view.mirrorV) placed.push(...placed.map((p) => mirrorPiece(p, { v: lo + hi })));
  g.pieces.push(...placed);
  selectedPiece = g.pieces.length - placed.length;
  render();
  syncPieceList();
}

// --- Polygon tool: click grid points to join them ---
// Each click adds a point (Shift: half cells); clicking the first point
// again, double-clicking or Enter closes the figure, Backspace takes back
// the last point and Esc drops it. On the dot grid the figure is a piece
// (the cells stay editable); otherwise it joins the letter's outline.
let polyDraft = null; // { points: [[x, y]], hover: [x, y] | null }
let polyMode = "add";

function snapPoly(evt) {
  const { x, y } = toCells(evt);
  if (isFreeGrid()) return evt.altKey ? [x, y] : snapFree([x, y]);
  const step = evt.shiftKey ? 0.5 : 1;
  return [Math.round(x / step) * step, Math.round(y / step) * step];
}

function polyAdd(pt) {
  const same = (a, b) => a[0] === b[0] && a[1] === b[1];
  if (!polyDraft) {
    polyDraft = { points: [pt], hover: pt };
  } else {
    const pts = polyDraft.points;
    if (pts.length >= 3 && same(pt, pts[0])) { finishPoly(); return; }
    if (!same(pt, pts[pts.length - 1])) pts.push(pt);
  }
  render(null);
}

function finishPoly() {
  const pts = polyDraft?.points ?? [];
  polyDraft = null;
  if (pts.length < 3 || Math.abs(polygonArea(pts)) < 1e-9) {
    render(null);
    toast("Una figura necesita al menos tres puntos que no estén en línea.");
    return;
  }
  const g = glyph();
  if (!isNodeGlyph(g)) {
    checkpoint();
    placePiece(normalizePiece({ shape: "poly", mode: polyMode, points: pts, x0: 0, y0: 0, x1: 0, y1: 0, corner: "bl" }));
    if (polyMode === "cut" && !g.cells.length) toast("«Recortar» quita tinta: en una letra vacía no se ve. Usa «Agregar».");
    return;
  }
  // A letter edited with nodes: the figure joins the outline.
  joinOutline(normalizePiece({ shape: "poly", mode: polyMode, points: pts, x0: 0, y0: 0, x1: 0, y1: 0, corner: "bl" }));
}

// Adds (or cuts) a piece or polygon into the letter's outline, with its
// mirror images when the mirror is on; the letter becomes a node outline.
function joinOutline(piece) {
  const g = glyph();
  const { mode } = piece;
  const commands = outlineToCommands(editableOutline());
  if (mode === "cut" && !commands.length) {
    render(null);
    toast("«Recortar» quita tinta, y esta letra está vacía. Usa «Agregar».");
    return;
  }
  checkpoint();
  const [lo, hi] = axisRows(font.view.mirrorAxis, font.metrics, font.active);
  let placed = [piece];
  if (font.view.mirrorH) placed = [...placed, ...placed.map((p) => mirrorPiece(p, { h: g.cols }))];
  if (font.view.mirrorV) placed = [...placed, ...placed.map((p) => mirrorPiece(p, { v: lo + hi }))];
  // One object per figure: a mirrored copy runs the other way round, and
  // in one object the two would cancel where they overlap.
  const figures = placed.map((p) => pieceContours(p));
  if (mode !== "cut" && isFreeGrid()) {
    // Free grid: a new figure stays a shape of its own, to edit apart; the
    // pathfinder's "Unir" joins it when wanted.
    const outline = ensureOutline();
    const first = outline.length;
    for (const figure of figures) {
      figure.forEach((cmds, i) => {
        let contour = commandsToOutline([cmds])[0];
        if (!contour) return;
        // Ink runs counter-clockwise, a ring's hole the other way.
        if ((polygonArea(contourSamples(cmds)) > 0) !== (i === 0)) contour = reverseContour(contour);
        outline.push(contour);
      });
    }
    nodeSel.clear();
    outline.slice(first).forEach((c, k) => c.nodes.forEach((_, ni) => nodeSel.add(`${first + k}:${ni}`)));
    syncToolbar();
    render();
    return;
  }
  const keep = keepRounding();
  const result = mode === "cut"
    ? figures.reduce((acc, f) => pathfinder("minusFront", [acc, f], keep), commands)
    : pathfinder("unite", commands.length ? [commands, ...figures] : figures, keep);
  dropBaked(keep);
  ensureOutline();
  g.outline = commandsToOutline(result);
  syncToolbar();
  render();
}

// --- Knife ("Cuchilla"): drag a line across the letter to cut it ---
// The ends snap like a piece's (Alt: finer); Shift keeps the line at steps of
// 45°. The letter becomes a node outline.
function dragKnife(evt) {
  const { x, y } = toCells(evt);
  let b = pieceSnap(x, y, evt);
  if (evt.shiftKey) {
    const [dx, dy] = constrain([x - action.a[0], y - action.a[1]]);
    b = [action.a[0] + dx, action.a[1] + dy];
  }
  action.b = b;
  render(null);
}

// The cut line and, with the mirror on, its reflections.
function knifeLines({ a, b }) {
  const g = glyph();
  const [lo, hi] = axisRows(font.view.mirrorAxis, font.metrics, font.active);
  let lines = [[a, b]];
  const reflect = (map) => { lines = [...lines, ...lines.map((line) => line.map(map))]; };
  if (font.view.mirrorH) reflect(([x, y]) => [g.cols - x, y]);
  if (font.view.mirrorV) reflect(([x, y]) => [x, lo + hi - y]);
  // A line that is its own reflection cuts only once.
  const id = (line) => line.map((p) => p.map((v) => v.toFixed(3)).join()).sort().join(" ");
  return [...new Map(lines.map((line) => [id(line), line])).values()];
}

function endKnife(done) {
  // A click without dragging cuts nothing.
  if (Math.hypot(done.b[0] - done.a[0], done.b[1] - done.a[1]) < pxToCells(4)) { render(null); return; }
  let outline = editableOutline();
  let cut = false;
  for (const [a, b] of knifeLines(done)) {
    const result = knifeCut(outline, a, b);
    if (result) { outline = result.outline; cut = true; }
  }
  if (!cut) {
    render(null);
    toast("La línea tiene que atravesar la forma de lado a lado.");
    return;
  }
  checkpoint();
  const g = glyph();
  const wasGrid = !g.outline;
  g.outline = outline;
  nodeSel.clear();
  if (wasGrid) { syncGlyphPanel(); syncToolbar(); }
  render();
  toast(wasGrid && !isFreeGrid()
    ? "Cortada. Ahora la letra se edita con nodos; «Volver a la grilla» (panel Glifo) la devuelve."
    : "Cortada. Con Mover (V) puedes separar las partes.");
}

function drawKnife(layer) {
  if (action?.type !== "knife") return;
  const cu = font.cell;
  const px = 1 / board.getScreenCTM().a;
  for (const [a, b] of knifeLines(action)) {
    layer.appendChild(el("line", {
      x1: a[0] * cu, y1: -a[1] * cu, x2: b[0] * cu, y2: -b[1] * cu,
      stroke: "#2f80ed", "stroke-width": 1.5, "stroke-dasharray": "6 4", "vector-effect": "non-scaling-stroke",
    }));
    for (const [x, y] of [a, b]) {
      layer.appendChild(el("circle", { cx: x * cu, cy: -y * cu, r: 3.5 * px, fill: "#2f80ed" }));
    }
  }
}

// --- Pen tool: click for corner points, drag for curve handles ---
// Closing the figure joins it to the letter: a contour drawn inside the ink
// becomes a counter (opposite direction), otherwise it adds ink, so the
// directions are always right ("Corregir dirección de ruta" in Glyphs).
let penDraft = null; // { nodes: [{ x, y, in, out }], hover: [x, y] | null }

function penPress(evt) {
  // Cmd/Ctrl turns the pen into the arrow, as in Illustrator and Glyphs.
  if ((evt.metaKey || evt.ctrlKey) && !penDraft) { startNodeAction(evt); return; }
  // Pressing on a node or a handle of a finished shape edits it, with no
  // need to change tools (as in FontBob).
  if (!penDraft && !evt.altKey) {
    const o = editableOutline(), c = toCells(evt), tol = pxToCells(8);
    if (handleHit(o, c, tol) || nodeHit(o, c, tol)) { startNodeAction(evt); return; }
  }
  const at = snapPoly(evt);
  const start = { sx: evt.clientX, sy: evt.clientY };
  if (!penDraft) penDraft = { nodes: [], hover: at };
  const nodes = penDraft.nodes;
  const c = toCells(evt);
  if (nodes.length >= 3 && Math.hypot(c.x - nodes[0].x, c.y - nodes[0].y) < pxToCells(9)) {
    action = { type: "penDrag", idx: 0, closing: true, moved: false, ...start };
    return;
  }
  const last = nodes[nodes.length - 1];
  if (!last || Math.hypot(last.x - at[0], last.y - at[1]) > 1e-9) nodes.push({ x: at[0], y: at[1], in: null, out: null });
  action = { type: "penDrag", idx: nodes.length - 1, closing: false, moved: false, ...start };
  render(null);
}

// Dragging out of a point pulls its handles (symmetric; Alt: only the
// outgoing one; Shift: 45° steps). On the first point when closing, the
// incoming one.
function penDragTo(evt) {
  if (!action.moved && Math.hypot(evt.clientX - action.sx, evt.clientY - action.sy) < 4) return;
  action.moved = true;
  const n = penDraft.nodes[action.idx];
  const p = toCells(evt);
  let d = [p.x - n.x, p.y - n.y];
  if (evt.shiftKey) d = constrain(d);
  else { const to = snapFree([n.x + d[0], n.y + d[1]]); d = [to[0] - n.x, to[1] - n.y]; }
  if (action.closing) n.in = [-d[0], -d[1]];
  else { n.out = d; if (!evt.altKey) n.in = [-d[0], -d[1]]; }
  render(null);
}

// Points along a contour (ends and curve midpoints), enough for its direction.
const contourSamples = (cmds) => {
  const pts = [];
  let cur = null;
  for (const c of cmds) {
    if (c.type === "Z") continue;
    if (c.type === "C") pts.push([(cur[0] + 3 * c.x1 + 3 * c.x2 + c.x) / 8, (cur[1] + 3 * c.y1 + 3 * c.y2 + c.y) / 8]);
    cur = [c.x, c.y];
    pts.push(cur);
  }
  return pts;
};

const reverseContour = ({ closed, nodes }) => ({
  closed,
  nodes: [...nodes].reverse().map((n) => ({ x: n.x, y: n.y, in: n.out, out: n.in })),
});

function finishPen() {
  const nodes = penDraft?.nodes ?? [];
  penDraft = null;
  action = null;
  if (nodes.length < 3) { render(null); toast("Una figura necesita al menos tres puntos."); return; }
  let contour = { closed: true, nodes };
  const g = glyph();
  const commands = outlineToCommands(editableOutline());
  const inside = commands.length > 0 && nodes.every((n) => windingAt(commands, [n.x, n.y]) !== 0);
  const area = polygonArea(contourSamples(outlineToCommands([contour])[0]));
  if (Math.abs(area) < 1e-9) { render(null); toast("Una figura necesita al menos tres puntos que no estén en línea."); return; }
  if ((area < 0) !== inside) contour = reverseContour(contour);
  checkpoint();
  if (!commands.length) {
    ensureOutline();
    g.outline = [contour];
  } else if (isFreeGrid()) {
    // Free grid: the figure stays apart (inside the ink it is a counter);
    // the pathfinder's "Unir" joins shapes when wanted.
    ensureOutline().push(contour);
  } else {
    const keep = keepRounding();
    const figure = outlineToCommands([contour]);
    const result = pathfinder(inside ? "minusFront" : "unite", [commands, figure], keep);
    dropBaked(keep);
    ensureOutline();
    g.outline = commandsToOutline(result);
  }
  nodeSel.clear();
  // Like FontBob: a finished figure goes straight to its nodes.
  setTool("nodes");
  syncToolbar();
  render();
}

function penKey(k) {
  if (k === "enter") finishPen();
  else if (k === "escape") { penDraft = null; render(null); }
  else if (k === "backspace" || k === "delete") {
    penDraft.nodes.pop();
    if (!penDraft.nodes.length) penDraft = null;
    render(null);
  } else return false;
  return true;
}

function syncPenHint() {
  const n = penDraft?.nodes.length ?? 0;
  $("penHint").textContent = n === 0
    ? "Clic para un punto de esquina · arrastra para sacar manijas y crear una curva · Shift: ángulos de 45° · Alt: manijas independientes · Cmd/Ctrl: mover puntos"
    : n < 3
      ? `${n} punto(s) · sigue haciendo clic · arrastra para curvar`
      : `${n} puntos · clic en el primero (o Enter) para cerrar · Retroceso o Cmd+Z quitan el último · Esc cancela`;
}

function drawPenDraft(layer) {
  if (!penDraft) return;
  const cu = font.cell;
  const { nodes, hover } = penDraft;
  const shown = hover && !(action?.type === "penDrag") ? [...nodes, { x: hover[0], y: hover[1], in: null, out: null }] : nodes;
  if (shown.length >= 2) {
    layer.appendChild(el("path", {
      d: contoursToPath(outlineToCommands([{ closed: false, nodes: shown }]), cu).replace(/Z\s*$/, ""),
      fill: "none", stroke: NODE_COLOR, "stroke-width": 1.5, "vector-effect": "non-scaling-stroke",
    }));
  }
  const px = 1 / board.getScreenCTM().a;
  if (nodes.length >= 3 && penDraft.cursor && Math.hypot(penDraft.cursor.x - nodes[0].x, penDraft.cursor.y - nodes[0].y) < pxToCells(9)) {
    layer.appendChild(el("circle", { cx: nodes[0].x * cu, cy: -nodes[0].y * cu, r: 9 * px, fill: "none", stroke: NODE_COLOR, "stroke-width": 1.5, "vector-effect": "non-scaling-stroke" }));
  }
  nodes.forEach((n, i) => {
    for (const which of ["in", "out"]) {
      if (!n[which]) continue;
      const hx = (n.x + n[which][0]) * cu, hy = -(n.y + n[which][1]) * cu;
      layer.appendChild(el("line", { x1: n.x * cu, y1: -n.y * cu, x2: hx, y2: hy, stroke: NODE_COLOR, "stroke-width": 0.75, "vector-effect": "non-scaling-stroke" }));
      layer.appendChild(el("circle", { cx: hx, cy: hy, r: 3 * px, fill: "#fff", stroke: NODE_COLOR, "stroke-width": 1, "vector-effect": "non-scaling-stroke" }));
    }
    const size = (i === 0 ? 8 : 5.5) * px;
    layer.appendChild(el("rect", {
      x: n.x * cu - size / 2, y: -n.y * cu - size / 2, width: size, height: size,
      fill: i === 0 ? "#fff" : NODE_COLOR, stroke: NODE_COLOR, "stroke-width": 1.2, "vector-effect": "non-scaling-stroke",
    }));
  });
}

function polyKey(k) {
  if (k === "enter") finishPoly();
  else if (k === "escape") { polyDraft = null; render(null); }
  else if (k === "backspace" || k === "delete") {
    polyDraft.points.pop();
    if (!polyDraft.points.length) polyDraft = null;
    render(null);
  } else return false;
  return true;
}

function syncPolyBar() {
  $("polyAdd").classList.toggle("active", polyMode === "add");
  $("polyCut").classList.toggle("active", polyMode === "cut");
  const n = polyDraft?.points.length ?? 0;
  $("polyClose").disabled = n < 3;
  $("polyCancel").disabled = n === 0;
  $("polyHint").textContent = n === 0
    ? "Haz clic en un punto de la grilla para empezar"
    : n < 3
      ? `${n} punto(s) · sigue haciendo clic en otros puntos`
      : `${n} puntos · clic en el primero (o Enter) para cerrar · Retroceso quita el último`;
}

function drawPolyDraft(layer) {
  const cu = font.cell;
  const color = polyMode === "cut" ? "#ff52a9" : PIECE_COLOR;
  const pts = [...polyDraft.points];
  const hover = polyDraft.hover;
  if (hover && (hover[0] !== pts[pts.length - 1][0] || hover[1] !== pts[pts.length - 1][1])) pts.push(hover);
  const d = pts.map(([x, y], i) => `${i ? "L" : "M"}${x * cu} ${-y * cu}`).join(" ");
  if (pts.length >= 3) layer.appendChild(el("path", { d: d + " Z", fill: color, "fill-opacity": 0.22, stroke: "none" }));
  layer.appendChild(el("path", { d, fill: "none", stroke: color, "stroke-width": 2, "vector-effect": "non-scaling-stroke" }));
  polyDraft.points.forEach(([x, y], i) => {
    const r = cu * (i === 0 ? 0.2 : 0.12);
    layer.appendChild(el("circle", {
      cx: x * cu, cy: -y * cu, r, fill: i === 0 ? "#fff" : color, stroke: color, "stroke-width": 2, "vector-effect": "non-scaling-stroke",
    }));
  });
}

// --- Moving piece nodes ---
// The node under the pointer: the piece, which node, and the nodes of its
// mirror images (pieces placed with the mirror), which move along with it.
function nodeAt(evt) {
  const { x, y } = toCells(evt);
  const pieces = glyph().pieces;
  let best = null, bestDist = 0.35;
  // The selected piece wins when nodes overlap.
  const order = [...pieces.keys()].sort((a, b) => (b === selectedPiece) - (a === selectedPiece));
  for (const index of order) {
    for (const h of nodeHandles(pieces[index])) {
      const dist = Math.hypot(x - h.x, y - h.y);
      if (dist < bestDist) { best = { index, id: h.id }; bestDist = dist; }
    }
  }
  if (!best) return null;
  return { ...best, partners: mirrorPartners(best.index) };
}

function mirrorPartners(index) {
  const g = glyph();
  const p = g.pieces[index];
  const [lo, hi] = axisRows(font.view.mirrorAxis, font.metrics, font.active);
  const same = (a, b) => JSON.stringify(normalizePiece(a)) === JSON.stringify(normalizePiece(b));
  const out = [];
  const options = [];
  if (font.view.mirrorH) options.push({ h: g.cols, map: ([x, y]) => [g.cols - x, y] });
  if (font.view.mirrorV) options.push({ v: lo + hi, map: ([x, y]) => [x, lo + hi - y] });
  if (font.view.mirrorH && font.view.mirrorV) options.push({ h: g.cols, v: lo + hi, map: ([x, y]) => [g.cols - x, lo + hi - y] });
  for (const opt of options) {
    const image = mirrorPiece(p, opt);
    const j = g.pieces.findIndex((q, k) => k !== index && same(q, image));
    if (j >= 0) out.push({ index: j, map: opt.map, mirror: { h: opt.h ?? null, v: opt.v ?? null } });
  }
  return out;
}

// Pieces that fill their box (the corner nodes would just stretch it) have
// no nodes: their corners are the scale handles.
const fillsBox = (p) => ["ellipse", "pill", "rect", "ring", "star", "ngon"].includes(normalizePiece(p).shape);
const nodeHandles = (p) => (fillsBox(p) ? [] : pieceHandles(p));

// Scale handles of the selected piece, one on each corner of its box (pushed
// a little outside when the corner holds a node). `id` is the corner.
function scaleHandles(p) {
  const n = normalizePiece(p);
  const off = fillsBox(n) ? 0 : 0.3;
  return [["bl", n.x0, n.y0, -1, -1], ["br", n.x1, n.y0, 1, -1], ["tl", n.x0, n.y1, -1, 1], ["tr", n.x1, n.y1, 1, 1]]
    .map(([id, x, y, sx, sy]) => ({ id, x: x + sx * off, y: y + sy * off }));
}

function scaleHandleAt(evt) {
  if (selectedPiece === null || !glyph().pieces[selectedPiece]) return null;
  const { x, y } = toCells(evt);
  const hit = scaleHandles(glyph().pieces[selectedPiece]).find((h) => Math.hypot(x - h.x, y - h.y) < 0.35);
  return hit ? { index: selectedPiece, id: hit.id, partners: mirrorPartners(selectedPiece) } : null;
}

// Drags a corner of the piece's box with the opposite one fixed. Shift keeps
// the proportions, Alt snaps to half cells; dragging past the opposite
// corner flips the piece. Its mirror images follow.
function dragScale(evt) {
  const g = glyph();
  const from = normalizePiece(action.orig[action.index]);
  const { x, y } = toCells(evt);
  const step = evt.altKey ? 0.5 : 1;
  const left = action.id[1] === "l", bottom = action.id[0] === "b";
  const fixed = [left ? from.x1 : from.x0, bottom ? from.y1 : from.y0];
  let px = Math.round(x / step) * step, py = Math.round(y / step) * step;
  if (evt.shiftKey) {
    const w = from.x1 - from.x0, h = from.y1 - from.y0;
    const f = Math.max(Math.abs(px - fixed[0]) / w, Math.abs(py - fixed[1]) / h);
    px = fixed[0] + Math.sign(px - fixed[0] || (left ? -1 : 1)) * Math.round(f * w / step) * step;
    py = fixed[1] + Math.sign(py - fixed[1] || (bottom ? -1 : 1)) * Math.round(f * h / step) * step;
  }
  if (px === fixed[0] || py === fixed[1]) return;
  const to = {
    x0: left ? px : fixed[0], x1: left ? fixed[0] : px,
    y0: bottom ? py : fixed[1], y1: bottom ? fixed[1] : py,
  };
  const q = normalizePiece(resizePiece(from, from, to));
  g.pieces[action.index] = q;
  for (const p of action.partners) g.pieces[p.index] = normalizePiece(mirrorPiece(q, p.mirror));
  render();
}

function dragNode(evt) {
  const { x, y } = toCells(evt);
  // Nodes snap to grid points; with Shift, to half cells.
  const step = evt.shiftKey ? 0.5 : 1;
  const at = [Math.round(x / step) * step, Math.round(y / step) * step];
  const g = glyph();
  const moved = movePieceHandle(g.pieces[action.index], action.id, at);
  if (!moved) return;
  const before = JSON.stringify(g.pieces[action.index]);
  const partners = action.partners.map((p) => [p.index, movePieceHandle(g.pieces[p.index], action.id, p.map(at))]);
  if (JSON.stringify(moved) === before || partners.some(([, q]) => !q)) return;
  g.pieces[action.index] = moved;
  for (const [j, q] of partners) g.pieces[j] = q;
  carryCorners(g, [[action.index, at], ...action.partners.map((p) => [p.index, p.map(at)])]);
  render();
}

// What a piece node drag starts from: the pieces and rounded corners.
const nodeOrigin = () => ({ origPieces: structuredClone(glyph().pieces), origCorners: { ...glyph().corners } });

// A rounded corner travels with the piece node on it (like with the Nodos
// tool), so pushing two rounded figures together keeps their rounding. It
// stays behind too if another piece still has a node there.
function carryCorners(g, movedNodes) {
  if (!action.origCorners) return;
  g.corners = { ...action.origCorners };
  const handleAt = (index) => pieceHandles(action.origPieces[index]).find((h) => h.id === action.id);
  const carried = [];
  for (const [index, to] of movedNodes) {
    const from = handleAt(index);
    if (!from) continue;
    const k = cornerKey(from.x, from.y);
    if (!(k in action.origCorners)) continue;
    const shared = action.origPieces.some((p, j) => j !== index && pieceHandles(p).some((h) => cornerKey(h.x, h.y) === k));
    if (!shared) delete g.corners[k];
    carried.push([cornerKey(to[0], to[1]), action.origCorners[k]]);
  }
  for (const [k, v] of carried) g.corners[k] = v;
}

// --- Serifs: pieces at the ends of the stems (see serifs.js) ---
const serifSettings = { ...SERIF_DEFAULT };
const SERIF_FIELDS = { serifStyle: "style", serifFootSide: "footSide", serifHeadSide: "headSide", serifExt: "ext", serifHeight: "height", serifWedge: "wedge" };

function syncSerifInfo() {
  const g = glyph();
  $("serifWedgeRow").hidden = serifSettings.style !== "wedge";
  const own = g.pieces.filter(isSerif).length;
  const ends = isNodeGlyph(g) ? 0 : serifPieces(g.cells, font.metrics, { ...serifSettings, footSide: "both", headSide: "both" }).length;
  $("serifInfo").textContent = isNodeGlyph(g) ? "Esta letra se dibuja con nodos: las serifas son para las grillas de puntos y de círculos."
    : `${ends} extremo${ends === 1 ? "" : "s"} de trazo detectado${ends === 1 ? "" : "s"} · ${own} serifa${own === 1 ? "" : "s"} puesta${own === 1 ? "" : "s"}.`;
  $("serifApply").disabled = $("serifApplyAll").disabled = false;
  $("serifRemove").disabled = own === 0;
}

function runSerifs(all) {
  const targets = all
    ? Object.values(font.glyphs).filter((g) => !isNodeGlyph(g) && !g.readOnly && g.cells.length)
    : [glyph()].filter((g) => !isNodeGlyph(g));
  if (!targets.length) { toast("No hay letras dibujadas con la grilla para ponerles serifas."); return; }
  checkpoint();
  let letters = 0;
  for (const g of targets) if (applySerifs(g, font.metrics, serifSettings)) letters++;
  render(all ? "font" : "glyph");
  syncPieceList();
  toast(all ? `Serifas en ${letters} letra${letters === 1 ? "" : "s"}.` : letters ? "Serifas puestas." : "Esta letra no tiene extremos de trazo donde poner serifas.");
}

function clearSerifs() {
  checkpoint();
  removeSerifs(glyph());
  selectedPiece = null;
  render();
  syncPieceList();
}

{
  const fill = (id, options) => { for (const [v, label] of Object.entries(options)) $(id).add(new Option(label, v)); };
  fill("serifStyle", SERIF_STYLES);
  fill("serifFootSide", SERIF_SIDES);
  fill("serifHeadSide", SERIF_SIDES);
  for (const [id, name] of Object.entries(SERIF_FIELDS)) {
    $(id).value = serifSettings[name];
    $(id).addEventListener("change", () => {
      const v = $(id).type === "number" ? Math.min(6, Math.max(0.5, +$(id).value || serifSettings[name])) : $(id).value;
      serifSettings[name] = v;
      $(id).value = v;
      syncSerifInfo();
    });
  }
  $("serifApply").addEventListener("click", () => runSerifs(false));
  $("serifApplyAll").addEventListener("click", () => runSerifs(true));
  $("serifRemove").addEventListener("click", clearSerifs);
}

function removePiece(index) {
  checkpoint();
  glyph().pieces.splice(index, 1);
  selectedPiece = null;
  render();
  syncPieceList();
}

function drawPieceMarkers(layer) {
  const cu = font.cell;
  if (selectedPiece !== null && selectedPiece >= glyph().pieces.length) selectedPiece = null;
  // Elsewhere than the square grid, only the piece being dragged shows.
  const pieces = piecesLive() ? glyph().pieces : [];
  pieces.forEach((p, i) => {
    const n = normalizePiece(p);
    const selected = i === selectedPiece;
    layer.appendChild(el("rect", {
      x: n.x0 * cu, y: -n.y1 * cu, width: (n.x1 - n.x0) * cu, height: (n.y1 - n.y0) * cu,
      fill: "none", stroke: PIECE_COLOR, "stroke-width": selected ? 2.5 : 1, "stroke-dasharray": selected ? "" : "5 4",
      "vector-effect": "non-scaling-stroke",
    }));
    if (selected) {
      layer.appendChild(el("path", {
        d: contoursToPath(pieceContours(n), cu), fill: PIECE_COLOR, "fill-opacity": 0.18,
        stroke: PIECE_COLOR, "stroke-width": 1.5, "vector-effect": "non-scaling-stroke",
      }));
    }
  });
  // Draggable nodes, on top.
  pieces.forEach((p, i) => {
    const selected = i === selectedPiece;
    for (const h of nodeHandles(p)) {
      const size = cu * (selected ? 0.26 : 0.2);
      layer.appendChild(el("rect", {
        x: h.x * cu - size / 2, y: -h.y * cu - size / 2, width: size, height: size,
        fill: selected ? PIECE_COLOR : "#fff", stroke: PIECE_COLOR, "stroke-width": 1.5, "vector-effect": "non-scaling-stroke",
      }));
    }
  });
  // Scale handles of the selected piece.
  if (pieces[selectedPiece]) {
    for (const h of scaleHandles(pieces[selectedPiece])) {
      layer.appendChild(el("circle", {
        cx: h.x * cu, cy: -h.y * cu, r: cu * 0.17,
        fill: "#fff", stroke: PIECE_COLOR, "stroke-width": 2, "vector-effect": "non-scaling-stroke",
      }));
    }
  }
  // Preview while dragging.
  if (action?.type === "piece" && action.moved && action.x0 !== action.x1 && action.y0 !== action.y1) {
    const p = normalizePiece({
      x0: action.x0, y0: action.y0, x1: action.x1, y1: action.y1,
      corner: (action.y0 <= action.y1 ? "b" : "t") + (action.x0 <= action.x1 ? "l" : "r"),
      shape: $("pieceShape").value, mode: pieceMode, ...pieceParams(),
    });
    const color = pieceMode === "cut" ? "#ff52a9" : PIECE_COLOR;
    layer.appendChild(el("path", {
      d: contoursToPath(pieceContours(p), cu), fill: color, "fill-opacity": 0.3,
      stroke: color, "stroke-width": 2, "vector-effect": "non-scaling-stroke",
    }));
  }
}

function syncPieceList() {
  const pieces = glyph().pieces;
  syncSerifInfo();
  if (selectedPiece !== null && selectedPiece >= pieces.length) selectedPiece = null;
  $("pieceListBox").hidden = pieces.length === 0;
  const list = $("pieceList");
  list.replaceChildren();
  pieces.forEach((p, i) => {
    const n = normalizePiece(p);
    const row = document.createElement("div");
    row.className = "piece-row" + (i === selectedPiece ? " active" : "");
    const label = document.createElement("button");
    label.type = "button";
    label.className = "piece-label";
    label.textContent = `${PIECE_SHAPES[n.shape]} · ${n.mode === "cut" ? "recorta" : "agrega"} · ${n.x1 - n.x0}×${n.y1 - n.y0}`;
    label.addEventListener("click", () => {
      setTool("piece");
      selectedPiece = i;
      render(null);
      syncPieceList();
    });
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "comp-remove";
    remove.textContent = "×";
    remove.title = "Quitar pieza";
    remove.addEventListener("click", () => removePiece(i));
    row.append(label, remove);
    list.appendChild(row);
  });
}

// --- Corner tool (square grid) ---
// Corners of the glyph's final outline (after its pieces), keyed by position,
// each with the directions of its two edges and the radius it really gets.
function outlineCorners() {
  const g = glyph();
  const shape = glyphShape(font, g);
  const cells = resolvedCells(font, g);
  const stroke = font.style === "outline" ? font.stroke / font.cell : 0;
  const out = new Map();
  if (shape.outline.length) {
    // Letters edited with nodes: corners of the outline (live rounding).
    const raw = glyphRawContours(font, g);
    for (const c of contourCorners(raw, { rounding: shape.rounding, corners: shape.corners })) {
      out.set(c.key, { x: c.x, y: c.y, back: [-c.din[0], -c.din[1]], fwd: c.dout, radius: c.radius });
    }
    return out;
  }
  if (shape.pieces.length && shape.grid !== "squares") {
    // Circle grid: only the corners the pieces make (star tips are curves;
    // without the "unión mínima", whose bridges would add theirs).
    for (const c of contourCorners(glyphRawContours(font, g, { sharp: true, mode: "raw" }), { corners: shape.corners })) {
      out.set(c.key, { x: c.x, y: c.y, back: [-c.din[0], -c.din[1]], fwd: c.dout, radius: c.radius });
    }
    return out;
  }
  if (shape.pieces.length) {
    for (const c of pieceGlyphCorners(cells, { rounding: shape.rounding, corners: shape.corners, pieces: shape.pieces })) {
      out.set(c.key, { x: c.x, y: c.y, back: [-c.din[0], -c.din[1]], fwd: c.dout, radius: c.radius });
    }
    return out;
  }
  const real = effectiveRadii(cells, { rounding: shape.rounding, corners: shape.corners, stroke });
  for (const v of squareCorners(cells)) {
    const k = key(v.x, v.y);
    out.set(k, { x: v.x, y: v.y, back: DIRS4[(v.din + 2) % 4], fwd: DIRS4[v.dout], radius: real[k] ?? 0 });
  }
  return out;
}

const DIRS4 = [[1, 0], [0, 1], [-1, 0], [0, -1]];

// Radius chosen in the toolbar ("max" at the end of the slider).
const sliderRadius = () => (+$("cornerRadius").value >= MAX_RADIUS ? "max" : +$("cornerRadius").value);

// The corner under the pointer and its mirror images.
function cornerTargets(evt) {
  const { x, y } = toCells(evt);
  let best = null, bestDist = 0.4;
  for (const [k, c] of outlineCorners()) {
    const dist = Math.hypot(x - c.x, y - c.y);
    if (dist < bestDist) { best = { k, ...c }; bestDist = dist; }
  }
  return best ? cornerHit(best) : null;
}

// A corner with its mirror images (the active symmetries).
function cornerHit(best) {
  const g = glyph();
  const [lo, hi] = axisRows(font.view.mirrorAxis, font.metrics, font.active);
  let points = [[best.x, best.y]];
  if (font.view.mirrorH) points = [...points, ...points.map(([px, py]) => [g.cols - px, py])];
  if (font.view.mirrorV) points = [...points, ...points.map(([px, py]) => [px, lo + hi - py])];
  const targets = [...new Set(points.map(([px, py]) => cornerKey(px, py)))];
  return { k: best.k, px: best.x, py: best.y, targets };
}

function setCorners(targets, value) {
  const g = glyph();
  for (const t of targets) {
    if (value === null) delete g.corners[t];
    else g.corners[t] = value;
  }
  render();
}

// Press on a corner: a click applies the toolbar radius (or, if the corner
// already has it, returns it to the global rounding; Shift or a radius of 0
// leaves it sharp); dragging inward sets the radius to the distance dragged.
function startCorner(evt) {
  const hit = cornerTargets(evt);
  if (!hit) {
    toast("Haz clic en un punto de esquina de la letra.");
    return;
  }
  checkpoint();
  action = { type: "corner", ...hit, shift: evt.shiftKey, dragged: false, before: glyph().corners[hit.k] };
}

function dragCorner(evt) {
  const { x, y } = toCells(evt);
  // Grabbed by a node of its curve: how far along that node's edge.
  const reach = action.dir
    ? Math.max(0, (x - action.px) * action.dir[0] + (y - action.py) * action.dir[1])
    : Math.max(Math.abs(x - action.px), Math.abs(y - action.py));
  if (!action.dragged && (action.dir ? Math.abs(reach - action.radius) < 0.1 : reach < 0.3)) return;
  action.dragged = true;
  // Back at the corner (radius 0), it is left sharp.
  const r = Math.min(MAX_RADIUS, Math.max(0, Math.round(reach * 4) / 4));
  if (glyph().corners[action.k] !== r) setCorners(action.targets, r);
}

function endCorner(done) {
  if (done.dragged || done.fromNodes) return;
  const wanted = done.shift ? 0 : sliderRadius();
  setCorners(done.targets, done.before === wanted ? null : wanted);
}

const radiusText = (r) => (Number.isInteger(r * 2) ? String(r).replace(".5", "½").replace(/^0½/, "½") : r.toFixed(1));

function drawCornerMarkers(layer) {
  const cu = font.cell;
  const own = glyph().corners;
  for (const [k, c] of outlineCorners()) {
    // The radius it really got, next to every corner with its own radius.
    if (own[k] !== undefined && own[k] !== 0) {
      const lx = c.x + 0.45 * (c.back[0] + c.fwd[0]), ly = c.y + 0.45 * (c.back[1] + c.fwd[1]);
      const t = el("text", {
        x: lx * cu, y: -ly * cu, "font-size": cu * 0.36, "text-anchor": "middle", "dominant-baseline": "central",
        fill: "#ff52a9", stroke: "#fff", "stroke-width": 3, "paint-order": "stroke", "font-weight": 600,
        "font-family": "ui-sans-serif, system-ui, sans-serif",
      });
      t.textContent = radiusText(c.radius);
      layer.appendChild(t);
    }
    const set = own[k];
    const sharp = set === 0;
    layer.appendChild(el(sharp ? "rect" : "circle", sharp
      ? { x: c.x * cu - cu * 0.11, y: -c.y * cu - cu * 0.11, width: cu * 0.22, height: cu * 0.22, fill: "#1d1d1b", stroke: "#fff", "stroke-width": 1.5, "vector-effect": "non-scaling-stroke" }
      : { cx: c.x * cu, cy: -c.y * cu, r: cu * 0.13, fill: set === undefined ? "#fff" : "#ff52a9", stroke: "#ff52a9", "stroke-width": 1.5, "vector-effect": "non-scaling-stroke" }));
  }
}

// Double-click with the select tool picks the whole stroke.
board.addEventListener("dblclick", (evt) => {
  if (tool === "nodes") { nodeDoubleClick(evt); return; }
  if (tool === "poly" && polyDraft) { finishPoly(); return; }
  if (tool === "pen" && penDraft) { finishPen(); return; }
  if (tool !== "select") return;
  const k = cellAt(evt);
  if (!k) return;
  connectedCells(glyph().cells, k).forEach((c) => selection.add(c));
  render(null);
});

// --- Zoom and pan ---
const ZOOM_MIN = 0.5, ZOOM_MAX = 12;

function zoomAt(factor, point) {
  const box = zoomBox ?? fitBox;
  const level = fitBox.w / box.w;
  const next = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, level * factor));
  const k = next / level;
  if (k === 1) return;
  const p = point ?? { x: box.x + box.w / 2, y: box.y + box.h / 2 };
  zoomBox = { x: p.x - (p.x - box.x) / k, y: p.y - (p.y - box.y) / k, w: box.w / k, h: box.h / k };
  render(null);
}

function zoomFit() {
  zoomBox = null;
  render(null);
}

board.addEventListener("wheel", (evt) => {
  if (evt.ctrlKey || evt.metaKey) {
    evt.preventDefault();
    const { x, y } = toUnits(evt);
    // Clamped so a mouse-wheel notch and a trackpad pinch feel similar.
    const delta = Math.max(-50, Math.min(50, evt.deltaY));
    zoomAt(Math.exp(-delta * 0.006), { x, y: -y });
  } else if (zoomBox) {
    evt.preventDefault();
    const scale = board.getScreenCTM().a;
    zoomBox = { ...zoomBox, x: zoomBox.x + evt.deltaX / scale, y: zoomBox.y + evt.deltaY / scale };
    render(null);
  }
}, { passive: false });

$("zoomIn").addEventListener("click", () => zoomAt(1.25));
$("zoomOut").addEventListener("click", () => zoomAt(0.8));
$("zoomFit").addEventListener("click", zoomFit);

// --- Toolbar ---
$("toolDraw").addEventListener("click", () => setTool("draw"));
$("toolSelect").addEventListener("click", () => setTool("select"));
$("toolCorner").addEventListener("click", () => setTool("corner"));
$("toolPiece").addEventListener("click", () => setTool("piece"));
$("toolPen").addEventListener("click", () => setTool("pen"));
$("toolKnife").addEventListener("click", () => setTool("knife"));
$("toolNodes").addEventListener("click", () => setTool("nodes"));
$("toolMove").addEventListener("click", () => setTool("move"));
for (const id of ["toolCorner", "toolPiece", "toolPen", "toolPoly", "toolKnife"]) $(id).addEventListener("click", showHints);
$("nodeAdd").addEventListener("click", () => setNodeAdd(!nodeAddMode));
$("shapeRect").addEventListener("click", () => setShapeMode(shapeMode === "rect" ? null : "rect"));
$("shapeEllipse").addEventListener("click", () => setShapeMode(shapeMode === "ellipse" ? null : "ellipse"));
$("pfUnite").addEventListener("click", () => runPathfinder("unite"));
$("pfMinus").addEventListener("click", () => runPathfinder("minusFront"));
$("pfIntersect").addEventListener("click", () => runPathfinder("intersect"));
$("pfExclude").addEventListener("click", () => runPathfinder("exclude"));
$("nodeRemove").addEventListener("click", () => {
  if (!nodeSel.size) { toast("Elige uno o más puntos para quitarlos."); return; }
  deleteSelectedNodes();
});
$("nodeToggle").addEventListener("click", () => {
  if (!nodeSel.size) { toast("Elige uno o más puntos para cambiarlos entre esquina y curva."); return; }
  checkpoint();
  const outline = ensureOutline();
  for (const k of nodeSel) {
    const [ci, ni] = k.split(":").map(Number);
    if (outline[ci]?.nodes[ni]) toggleSmooth(outline, ci, ni);
  }
  render();
});
// "Enderezar": curves between chosen nodes go back to sharp corners.
$("nodeStraighten").addEventListener("click", () => {
  if (nodeSel.size < 2) { toast("Elige los dos puntos de una curva (o más) para enderezarla."); return; }
  const outline = editableOutline();
  const picked = new Map();
  for (const k of nodeSel) {
    const [ci, ni] = k.split(":").map(Number);
    if (!picked.has(ci)) picked.set(ci, new Set());
    picked.get(ci).add(ni);
  }
  // Tried on a copy first, so nothing changes (and no undo step) when no
  // chosen pair is a curve.
  const trial = cloneOutline(outline);
  let made = 0;
  for (const [ci, nodes] of picked) if (trial[ci]) made += straightenCurves(trial[ci], nodes);
  if (!made) { toast("No hay curvas entre los puntos elegidos: elige los dos extremos de una curva."); return; }
  checkpoint();
  const g = glyph();
  // A letter still on the grid becomes an outline of nodes here.
  const wasGrid = !g.outline;
  g.outline = trial;
  nodeSel.clear();
  if (wasGrid) syncGlyphPanel();
  render();
  toast(`${made} esquina(s) enderezada(s). Puedes redondearlas de nuevo con Esquinas.`);
});
$("toolPoly").addEventListener("click", () => setTool("poly"));
$("polyAdd").addEventListener("click", () => { polyMode = "add"; syncPolyBar(); render(null); });
$("polyCut").addEventListener("click", () => { polyMode = "cut"; syncPolyBar(); render(null); });
$("polyClose").addEventListener("click", () => finishPoly());
$("polyCancel").addEventListener("click", () => { polyDraft = null; render(null); });
$("pieceAdd").addEventListener("click", () => { pieceMode = "add"; syncToolbar(); });
document.querySelectorAll(".piece-shape").forEach((b) => b.addEventListener("click", () => {
  $("pieceShape").value = b.dataset.shape;
  syncToolbar();
}));
$("pieceCut").addEventListener("click", () => { pieceMode = "cut"; syncToolbar(); });
// The sliders set the next star/polygon and change the selected one if it
// has that shape.
function setPieceParam(key, value) {
  const shape = $("pieceShape").value;
  if (!pieceSettings[shape]) return;
  pieceSettings[shape][key] = value;
  const g = glyph();
  const sel = selectedPiece !== null ? g.pieces[selectedPiece] : null;
  if (sel && piecesLive() && normalizePiece(sel).shape === shape) {
    checkpoint("piece-param");
    g.pieces[selectedPiece] = normalizePiece({ ...sel, [key]: value });
    render();
    syncPieceList();
  }
  syncToolbar();
}
$("pieceN").addEventListener("input", (e) => setPieceParam("n", +e.target.value));
$("pieceInner").addEventListener("input", (e) => setPieceParam("inner", +e.target.value / 100));
const radiusLabel = (r) => {
  const whole = Math.floor(r), frac = { 0.25: "¼", 0.5: "½", 0.75: "¾" }[r - whole] ?? "";
  return whole ? `${whole}${frac}` : frac || "0";
};
$("cornerRadius").addEventListener("input", (e) => {
  $("cornerRadiusOut").textContent = +e.target.value >= MAX_RADIUS ? "máx" : radiusLabel(+e.target.value);
});

for (const id of ["mirrorH", "mirrorV"]) {
  $(id).addEventListener("click", () => {
    font.view[id] = !font.view[id];
    syncToolbar();
    render(null);
  });
}
$("mirrorAxis").addEventListener("change", (e) => {
  font.view.mirrorAxis = e.target.value;
  render(null);
});
$("background").addEventListener("change", (e) => {
  font.view.background = e.target.value;
  render(null);
});
$("placeholder").addEventListener("change", (e) => {
  font.view.placeholder = e.target.value;
  render(null);
});

function buildToolbar() {
  for (const [value, name] of Object.entries(GRIDS)) $("newFontGrid").appendChild(new Option(name, value));
  for (const [value, name] of Object.entries(GRIDS)) $("gridType").appendChild(new Option(name, value));
  for (const [value, name] of Object.entries(AXES)) {
    $("mirrorAxis").appendChild(new Option(name, value));
  }
  $("background").appendChild(new Option("Ninguno", ""));
  for (const char of CHARSET) {
    $("background").appendChild(new Option(charLabel(char), char));
  }
}

// Corners exist on the square grid, on node outlines and, on the circle
// grid, where pieces make them.
const cornersAvailable = () =>
  glyphGrid(font, glyph()) === "squares" || isNodeGlyph() || resolvedPieces(font, glyph()).length > 0;

function syncToolbar() {
  const nodesOnly = isNodeGlyph();
  for (const id of ["toolDraw", "toolSelect"]) {
    $(id).disabled = nodesOnly;
    // Free grid has no cells to draw or select: the buttons aren't offered.
    $(id).hidden = isFreeGrid();
  }
  if (nodesOnly && !["nodes", "move", "pen", "corner", "poly", "piece", "knife"].includes(tool)) setTool("nodes");
  // On the free grid P is the pen (Shift + P, pieces) and V the move tool.
  const free = isFreeGrid();
  $("toolPen").querySelector("kbd").textContent = free ? "P" : "";
  $("toolPiece").querySelector("kbd").textContent = free ? "⇧P" : "P";
  $("toolNodes").querySelector("kbd").textContent = "A";
  $("toolCorner").disabled = !cornersAvailable();
  if (tool === "corner" && !cornersAvailable()) setTool("draw");
  const bold = master === "bold";
  $("masterRegular").classList.toggle("active", !bold);
  $("masterBold").classList.toggle("active", bold);
  $("masterBold").textContent = boldName();
  document.querySelectorAll(".bold-name").forEach((n) => { n.textContent = boldName(); });
  $("pieceAdd").classList.toggle("active", pieceMode === "add");
  $("pieceCut").classList.toggle("active", pieceMode === "cut");
  document.querySelectorAll(".piece-shape").forEach((b) => b.classList.toggle("active", b.dataset.shape === $("pieceShape").value));
  const pieceKind = $("pieceShape").value;
  const hasN = pieceKind === "star" || pieceKind === "ngon", hasInner = pieceKind === "star" || pieceKind === "ring" || pieceKind === "arc";
  $("pieceNBox").hidden = !hasN;
  $("pieceInnerBox").hidden = !hasInner;
  if (hasInner) {
    $("pieceInner").value = Math.round(pieceSettings[pieceKind].inner * 100);
    $("pieceInnerOut").textContent = Math.round(pieceSettings[pieceKind].inner * 100) + "%";
  }
  if (hasN) {
    const [lo, hi] = pieceKind === "star" ? STAR_POINTS : NGON_SIDES;
    Object.assign($("pieceN"), { min: lo, max: hi, value: pieceSettings[pieceKind].n });
    $("pieceNOut").textContent = pieceSettings[pieceKind].n;
    $("pieceNLabel").textContent = pieceKind === "star" ? "Puntas" : "Lados";
    $("pieceNBox").title = pieceKind === "star" ? "Puntas de la estrella" : "Lados del polígono";
    $("pieceN").setAttribute("aria-label", pieceKind === "star" ? "Puntas" : "Lados");
  }
  $("mirrorH").classList.toggle("active", font.view.mirrorH);
  $("mirrorV").classList.toggle("active", font.view.mirrorV);
  $("mirrorH").setAttribute("aria-pressed", font.view.mirrorH);
  $("mirrorV").setAttribute("aria-pressed", font.view.mirrorV);
  $("mirrorAxis").value = font.view.mirrorAxis;
  $("mirrorAxis").disabled = !font.view.mirrorV;
  $("background").value = font.view.background;
  $("placeholder").value = font.view.placeholder;
  for (const [id, key, unit] of [["phWeight", "placeholderWeight", ""], ["phWidth", "placeholderWidth", ""], ["phSize", "placeholderSize", "%"]]) {
    $(id).value = font.view[key];
    $(id + "Out").textContent = font.view[key] + unit;
  }
}

function charLabel(char) {
  const shown = char === " " ? "␣" : char;
  return glyphName(char) === char ? shown : `${shown}  ${glyphName(char)}`;
}

// --- Selection editing ---
// The selected cells together with the rounded corners and pieces that
// belong to them, so moving, copying or deleting a shape keeps them.
// A pasted copy floats over the drawing until the selection changes:
// moving it leaves what was underneath in place.
let floating = null; // { base, dc, dr }

function liftSelection() {
  if (floating) {
    const now = translate(floating.base.moving, floating.dc, floating.dr);
    if (now.length === selection.size && now.every((k) => selection.has(k))) return floating;
  }
  floating = null;
  return { base: captureSelection(), dc: 0, dr: 0 };
}

function captureSelection() {
  const g = glyph();
  const { corners, pieces } = selectionExtras(g, selection);
  const carried = Object.fromEntries(corners.map((k) => [k, g.corners[k]]));
  const restCorners = { ...g.corners };
  corners.forEach((k) => delete restCorners[k]);
  return {
    moving: [...selection],
    rest: g.cells.filter((x) => !selection.has(x)),
    carried, restCorners,
    pieces: pieces.map((i) => [i, { ...g.pieces[i] }]),
  };
}

function applyShift(base, dc, dr) {
  const g = glyph();
  const moved = translate(base.moving, dc, dr);
  g.cells = [...new Set([...base.rest, ...moved])];
  g.corners = { ...base.restCorners };
  for (const [k, v] of Object.entries(base.carried)) g.corners[translateCorner(k, dc, dr)] = v;
  for (const [i, p] of base.pieces) g.pieces[i] = translatePiece(p, dc, dr);
  selection.clear();
  moved.forEach((k) => selection.add(k));
}

function deleteSelection() {
  if (!selection.size) return;
  checkpoint();
  const g = glyph();
  // A floating paste goes away without touching what was underneath.
  const { base } = liftSelection();
  floating = null;
  g.cells = base.rest;
  g.corners = base.restCorners;
  const gone = new Set(base.pieces.map(([i]) => i));
  g.pieces = g.pieces.filter((_, i) => !gone.has(i));
  selection.clear();
  render();
  syncPieceList();
}

function nudge(dc, dr) {
  if (!selection.size) return;
  checkpoint("nudge");
  const lifted = liftSelection();
  applyShift(lifted.base, lifted.dc + dc, lifted.dr + dr);
  if (lifted === floating) { floating.dc += dc; floating.dr += dr; }
  render();
}

// Copies the selection (or the whole drawing) with its corners and pieces.
function copySelection() {
  const g = glyph();
  if (!selection.size) g.cells.forEach((k) => selection.add(k));
  const base = captureSelection();
  clipboard = { cells: base.moving, corners: base.carried, pieces: base.pieces.map(([, p]) => p) };
  lastCopy = "cells";
  if (tool !== "select") selection.clear();
  const extras = Object.keys(clipboard.corners).length + clipboard.pieces.length;
  toast(`${clipboard.cells.length} celda(s) copiadas` + (extras ? ` con ${extras} esquina(s) y pieza(s)` : ""));
}

function paste() {
  if (!clipboard?.cells?.length) return;
  checkpoint();
  const g = glyph();
  setTool("select");
  const first = g.pieces.length;
  g.pieces.push(...clipboard.pieces.map((p) => translatePiece(p, 0, 0)));
  const base = {
    moving: [...clipboard.cells],
    rest: [...g.cells],
    carried: { ...clipboard.corners },
    restCorners: { ...g.corners },
    pieces: clipboard.pieces.map((p, i) => [first + i, translatePiece(p, 0, 0)]),
  };
  applyShift(base, 0, 0);
  floating = { base, dc: 0, dr: 0 };
  render();
  syncPieceList();
  toast("Pegado: arrástralo o muévelo con las flechas; el original queda en su lugar.");
}

// --- Rotate and flip ---
// Turns or flips the selection (or the whole letter) with its corners and
// pieces; with nodes, the contours that have a chosen node (or all of them).
const TRANSFORM_NAMES = { cw: "Girado 90° a la derecha", ccw: "Girado 90° a la izquierda", h: "Espejado izquierda–derecha", v: "Espejado arriba–abajo" };

function transformShape(kind) {
  const g = glyph();
  if (tool === "nodes" || isNodeGlyph(g)) return transformOutline(kind);
  const whole = !selection.size;
  if (whole) g.cells.forEach((k) => selection.add(k));
  if (!selection.size) return;
  checkpoint();
  const lifted = liftSelection();
  const { base, dc, dr } = lifted;
  const moving = translate(base.moving, dc, dr);
  const map = transformMap(kind, cellsBox(moving));
  const moved = transformCells(moving, map.point);
  const carried = {};
  for (const [k, v] of Object.entries(base.carried)) carried[transformCorner(translateCorner(k, dc, dr), map.point)] = v;
  const pieces = base.pieces.map(([i, p]) => [i, transformPiece(translatePiece(p, dc, dr), map.point)]);
  const next = { ...base, moving: moved, carried, pieces };
  const sx = keepInside(cellsBox(moved));
  applyShift(next, sx, 0);
  floating = lifted === floating ? { base: next, dc: sx, dr: 0 } : null;
  if (whole && tool !== "select") selection.clear();
  render();
  syncPieceList();
  toast(TRANSFORM_NAMES[kind]);
}

// --- Scale the selection ---
// Four handles on the corners of the selected cells' box. Dragging one
// stretches the selection (with its rounded corners and pieces) to any size,
// the opposite corner staying put; Shift keeps the proportions, and dragging
// past the opposite corner flips it.
function selScaleHandles() {
  const { x0, y0, x1, y1 } = cellsBox([...selection]);
  return [["bl", x0, y0], ["br", x1, y0], ["tl", x0, y1], ["tr", x1, y1]].map(([id, x, y]) => ({ id, x, y }));
}

function startSelScale(id) {
  checkpoint();
  const lifted = liftSelection();
  const { base, dc, dr } = lifted;
  const moving = translate(base.moving, dc, dr);
  action = {
    type: "selScale", id, lifted, moving, from: cellsBox(moving),
    carried: Object.fromEntries(Object.entries(base.carried).map(([c, v]) => [translateCorner(c, dc, dr), v])),
    pieces: base.pieces.map(([i, p]) => [i, translatePiece(p, dc, dr)]),
  };
}

function dragSelScale(evt) {
  const { from, id } = action;
  const left = id[1] === "l", bottom = id[0] === "b";
  const fixed = [left ? from.x1 : from.x0, bottom ? from.y1 : from.y0];
  const { x, y } = toCells(evt);
  let px = Math.min(24, Math.max(0, Math.round(x))), py = Math.round(y);
  if (evt.shiftKey) {
    const w = from.x1 - from.x0, h = from.y1 - from.y0;
    const f = Math.max(Math.abs(px - fixed[0]) / w, Math.abs(py - fixed[1]) / h);
    px = fixed[0] + Math.sign(px - fixed[0] || (left ? -1 : 1)) * Math.round(f * w);
    py = fixed[1] + Math.sign(py - fixed[1] || (bottom ? -1 : 1)) * Math.round(f * h);
    if (px < 0 || px > 24) return;
  }
  if (px === fixed[0] || py === fixed[1]) return;
  const to = { x0: left ? px : fixed[0], x1: left ? fixed[0] : px, y0: bottom ? py : fixed[1], y1: bottom ? fixed[1] : py };
  const point = stretchPoint(from, to);
  const pieces = action.pieces.map(([i, p]) => [i, transformPiece(p, point)]);
  // A piece squashed flat would vanish: wait for a bigger size.
  if (pieces.some(([, p]) => p.x0 === p.x1 || p.y0 === p.y1)) return;
  const moved = resampleCells(action.moving, from, to);
  if (!moved.length) return;
  const carried = {};
  for (const [c, v] of Object.entries(action.carried)) carried[transformCorner(c, point)] = v;
  const next = { ...action.lifted.base, moving: moved, carried, pieces };
  const g = glyph();
  g.cols = Math.max(g.cols, Math.max(to.x0, to.x1));
  syncControls();
  applyShift(next, 0, 0);
  action.last = next;
  render();
}

// Columns to shift a turned shape by so it doesn't start left of the
// letter's first column; the letter widens if the shape no longer fits.
function keepInside({ x0, x1 }) {
  const g = glyph();
  const sx = Math.max(0, -x0);
  const width = Math.ceil(x1 + sx);
  if (width > g.cols) {
    g.cols = Math.min(24, width);
    syncControls();
  }
  return sx;
}

function transformOutline(kind) {
  const g = glyph();
  const outline = tool === "nodes" ? ensureOutline() : g.outline;
  const picked = new Set([...nodeSel].map((k) => +k.split(":")[0]));
  const targets = outline.map((_, ci) => ci).filter((ci) => !picked.size || picked.has(ci));
  if (!targets.length) return;
  checkpoint();
  const turned = transformMap(kind, outlineBox(targets.map((ci) => outline[ci])));
  const sx = keepInside(outlineBox(targets.map((ci) => transformContour(outline[ci], turned))));
  const map = { point: (p) => { const [x, y] = turned.point(p); return [x + sx, y]; }, vector: turned.vector };
  // Rounded corners sitting on the moved nodes go with them.
  const onNodes = new Set(targets.flatMap((ci) => outline[ci].nodes.map((n) => cornerKey(n.x, n.y))));
  const corners = {}, carried = {};
  for (const [k, v] of Object.entries(g.corners ?? {})) (onNodes.has(k) ? carried : corners)[k] = v;
  for (const [k, v] of Object.entries(carried)) corners[transformCorner(k, map.point)] = v;
  g.corners = corners;
  const reverse = flips(kind);
  for (const ci of targets) {
    const n = outline[ci].nodes.length;
    outline[ci] = transformContour(outline[ci], map, reverse);
    // A reversed contour keeps the same nodes chosen.
    if (reverse) {
      for (let ni = 0; ni < n; ni++) {
        if (nodeSel.has(`${ci}:${ni}`)) { nodeSel.delete(`${ci}:${ni}`); nodeSel.add(`r${ci}:${n - 1 - ni}`); }
      }
      for (const k of [...nodeSel]) if (k.startsWith(`r${ci}:`)) { nodeSel.delete(k); nodeSel.add(k.slice(1)); }
    }
  }
  render();
  toast(TRANSFORM_NAMES[kind]);
}

// Nodos: copy and paste whole outlines (those with a selected node, or all).
// What Cmd/Ctrl + V pastes: "cells" (the grid clipboard) or "nodes".
let lastCopy = null;
let nodeClipboard = null;

function copyNodes() {
  const g = glyph();
  const outline = editableOutline();
  const picked = new Set([...nodeSel].map((k) => +k.split(":")[0]));
  const contours = outline.filter((_, ci) => !picked.size || picked.has(ci));
  // With the live rounded corners on their nodes, so the copy keeps its
  // curves and they can still be changed or removed with Esquinas.
  const onNodes = new Set(contours.flatMap((c) => c.nodes.map((n) => cornerKey(n.x, n.y))));
  const corners = g.outline ? Object.fromEntries(Object.entries(g.corners ?? {}).filter(([k]) => onNodes.has(k))) : {};
  nodeClipboard = { contours: cloneOutline(contours), corners };
  lastCopy = "nodes";
  toast(`${contours.length} contorno(s) copiados`);
  return [...picked];
}

function pasteNodes() {
  if (!nodeClipboard?.contours.length) return;
  if (tool !== "nodes") setTool("nodes");
  checkpoint();
  const outline = ensureOutline();
  const start = outline.length;
  outline.push(...cloneOutline(nodeClipboard.contours));
  const g = glyph();
  g.corners = { ...g.corners, ...nodeClipboard.corners };
  // The pasted copy stays selected, ready to drag or move with the arrows.
  nodeSel.clear();
  for (let ci = start; ci < outline.length; ci++) outline[ci].nodes.forEach((_, ni) => nodeSel.add(`${ci}:${ni}`));
  render();
}

function cutNodes() {
  const picked = copyNodes();
  if (!picked.length) return;
  checkpoint();
  const outline = ensureOutline();
  glyph().outline = outline.filter((_, ci) => !picked.includes(ci));
  nodeSel.clear();
  render();
}

window.addEventListener("keydown", (e) => {
  if (document.body.dataset.view !== "editor") return;
  if (e.target.matches?.("input, select, textarea") || e.target.closest?.(".testbar")) return;
  const mod = e.metaKey || e.ctrlKey;
  const k = e.key.toLowerCase();
  if (!mod && tool === "poly" && polyDraft && polyKey(k)) { e.preventDefault(); return; }
  if (!mod && tool === "pen" && penDraft && penKey(k)) { e.preventDefault(); return; }
  if (k === "escape" && action?.type === "knife") { action = null; frozenBounds = null; render(null); return; }
  if (mod) {
    if (k === "z" && tool === "pen" && penDraft && !e.shiftKey) { e.preventDefault(); penKey("backspace"); }
    else if (k === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    else if (k === "c" && tool === "nodes") { e.preventDefault(); copyNodes(); }
    else if (k === "x" && tool === "nodes") { e.preventDefault(); cutNodes(); }
    // A letter edited with nodes is copied as its outline, with any tool.
    else if (k === "c" && glyph().outline) { e.preventDefault(); copyNodes(); }
    else if (k === "c") { e.preventDefault(); copySelection(); }
    else if (k === "x") { e.preventDefault(); if (!selection.size) return; copySelection(); deleteSelection(); }
    // Pastes what was copied last: outlines (as nodes) or grid cells.
    else if (k === "v" && (lastCopy === "nodes" || ((tool === "nodes" || tool === "move") && !clipboard))) { e.preventDefault(); pasteNodes(); }
    else if (k === "v" && isNodeGlyph()) {
      e.preventDefault();
      toast("Esta letra se edita con nodos: para pegar aquí, copia desde una letra con Nodos (A).");
    }
    else if (k === "v") { e.preventDefault(); paste(); }
    else if (k === "a" && tool === "nodes") {
      e.preventDefault();
      editableOutline().forEach((c, ci) => c.nodes.forEach((_, ni) => nodeSel.add(`${ci}:${ni}`)));
      render(null);
    }
    else if (k === "a") {
      e.preventDefault();
      setTool("select");
      glyph().cells.forEach((c) => selection.add(c));
      render(null);
    }
    return;
  }
  const arrows = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, 1], arrowdown: [0, -1] };
  if ((tool === "nodes" || tool === "move") && arrows[k] && nodeSel.size) {
    // Nodes move a quarter of a cell (Shift: a whole cell).
    e.preventDefault();
    // Free grid: 1 unit (Shift: 10) for precise adjustments.
    const step = isFreeGrid() ? (e.shiftKey ? 10 : 1) / font.cell : e.shiftKey ? 1 : 0.25;
    nudgeNodes(arrows[k][0] * step, arrows[k][1] * step);
  }
  else if ((k === "delete" || k === "backspace") && !nodeSel.size && !selection.size && (tool === "select" || tool === "nodes" || tool === "move") && pickedPart()) {
    e.preventDefault();
    erasePickedPart();
  }
  else if ((tool === "nodes" || tool === "move") && (k === "delete" || k === "backspace")) { e.preventDefault(); deleteSelectedNodes(); }
  else if ((tool === "nodes" || tool === "move") && k === "escape") {
    if (nodeAddMode) setNodeAdd(false);
    else if (shapeMode) setShapeMode(null);
    else { nodeSel.clear(); compSel = null; renderComponents(); render(null); }
  }
  else if (arrows[k] && selection.size) { e.preventDefault(); nudge(...arrows[k]); }
  else if (arrows[k] && selectedComponent() && (tool === "select" || tool === "nodes" || tool === "move")) { e.preventDefault(); nudgeComponent(...arrows[k]); }
  else if ((k === "delete" || k === "backspace") && tool === "piece" && selectedPiece !== null) { e.preventDefault(); removePiece(selectedPiece); }
  else if (k === "delete" || k === "backspace") { if (selection.size) { e.preventDefault(); deleteSelection(); } }
  else if (k === "escape") { selection.clear(); compSel = null; renderComponents(); render(null); }
  else if (k === "b") setTool("draw");
  else if (e.shiftKey && k === "v") transformShape("v");
  else if (k === "v") setTool(isNodeGlyph() ? "move" : "select");
  else if (k === "e") setTool("corner");
  else if (k === "p") setTool(isFreeGrid() && !e.shiftKey ? "pen" : "piece");
  else if (k === "g") setTool("poly");
  else if (k === "c") setTool("knife");
  else if (k === "a") setTool("nodes");
  else if (k === "r") transformShape(e.shiftKey ? "ccw" : "cw");
  else if (e.shiftKey && k === "h") transformShape("h");
  else if (k === "m") setMaster(master === "bold" ? "regular" : "bold");
  else if (k === "l") toggleLetters();
  else if (k === "tab" && !e.shiftKey && document.activeElement === document.body) { e.preventDefault(); togglePanels(); }
  else if (k === "t") testbar.toggle();
  else if (e.key === "?") $("helpDialog").showModal();
  else if (k === "+" || k === "=") zoomAt(1.25);
  else if (k === "-") zoomAt(0.8);
  else if (k === "0") zoomFit();
  else if (k === " ") {
    // Holding space: only the letter is shown (and dragging pans the view).
    e.preventDefault();
    if (spaceDown) return; // key repeat
    spaceDown = true;
    board.classList.add("pan-ready");
    render(null);
  }
});

function endPreview() {
  if (!spaceDown) return;
  spaceDown = false;
  board.classList.toggle("pan-ready", handMode);
  render(null);
}

// "Mano": drag to move the view, for touch screens (there is no Space key).
let handMode = false;
$("handTool").addEventListener("click", () => {
  handMode = !handMode;
  $("handTool").setAttribute("aria-pressed", String(handMode));
  $("handTool").classList.toggle("active", handMode);
  board.classList.toggle("pan-ready", handMode || spaceDown);
});

// --- Phone layout: one section at a time (see style.css, "Smaller screens") ---
function showMobileTab(name, redraw = false) {
  document.body.dataset.mtab = name;
  document.querySelectorAll("#mobileTabs button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mtab === name)));
  window.scrollTo(0, 0);
  if (redraw) render(null);
}
document.querySelectorAll("#mobileTabs button").forEach((b) => b.addEventListener("click", () => showMobileTab(b.dataset.mtab, b.dataset.mtab === "draw")));

window.addEventListener("keyup", (e) => { if (e.key === " ") endPreview(); });
// Releasing space while the window lost focus would leave it stuck.
window.addEventListener("blur", endPreview);

// --- Glyph panel ---
function syncGlyphPanel() {
  const g = glyph();
  const char = font.active;
  const alt = alternateOf(char);
  const shown = baseChar(char);
  $("glyphChar").textContent = shown === " " ? "␣" : shown;
  const kind = alt ? "alternativa" : isDingbat(char) ? "dingbat" : caseOf(char) ? "acento de mayúsculas" : /^[0-9]$/.test(shown) ? "número"
    : shown !== shown.toLowerCase() ? "mayúscula" : shown !== shown.toUpperCase() ? "minúscula" : "signo";
  $("glyphName").textContent = glyphName(char) === shown ? kind : `${kind} · ${glyphName(char)}`;
  $("glyphCode").textContent = alt ? `Alternativa ${alt.n} de «${alt.base}» · ${codepoint(char)}` : codepoint(char);
  $("removeDingbat").hidden = !isDingbat(shown);
  $("boardChar").textContent = $("glyphChar").textContent;
  const free = isFreeGrid(g);
  $("boardInfo").textContent = free ? `${codepoint(char)} · ${Math.round(g.cols * font.cell)} u` : `${codepoint(char)} · ${g.cols} col`;
  drawGlyph($("glyphThumb"), font, g, { frame: "advance" });
  const gridSelect = $("glyphGrid");
  gridSelect.replaceChildren(new Option(`Como la fuente (${GRIDS[font.grid]})`, ""));
  for (const [value, name] of Object.entries(GRIDS)) gridSelect.appendChild(new Option(name, value));
  gridSelect.value = g.grid ?? "";
  // Free grid: no width control, the drawing sets it.
  syncReference();
  $("cols").closest(".range-row").hidden = free;
  $("cols").value = g.cols;
  $("colsOut").textContent = g.cols;
  $("lsb").value = g.lsb;
  $("rsb").value = g.rsb;
  const spacing = spacingKey(font, font.active);
  const followed = master === "regular" ? spacingBase(font, font.active) : null;
  $("followBox").hidden = !followed;
  if (followed) {
    $("followSpacing").checked = !font.glyphs[font.active].ownSpacing;
    $("followLabel").textContent = `Mismo ancho y márgenes que «${followed}»`;
  }
  $("advanceInfo").textContent =
    (free ? `avance = ${g.lsb} + dibujo ${Math.round(g.cols * font.cell)} + ${g.rsb} = ${Math.round(advanceWidth(font, g))} u`
      : `avance = ${g.lsb} + ${g.cols} × ${font.cell} + ${g.rsb} = ${advanceWidth(font, g)} u`)
    + (spacing === font.active ? "" : ` · márgenes y kerning de «${spacing}»`);
  renderComponents();
  renderAlternates();
  syncKernGroups();
  syncPieceList();
  const edited = !!g.outline;
  $("editNodes").hidden = edited || free;
  $("backToGrid").hidden = !edited || free;
  $("nodeInfo").textContent = free
    ? "La grilla libre se dibuja con nodos: usa Polígono (G) o Nodos (A); los puntos se ajustan al espaciado de la grilla (Alt: sin ajuste)."
    : edited
    ? "Esta letra se edita con nodos, como en Illustrator (herramienta Nodos, A)."
    : "Convierte la letra en un contorno de nodos para moverlos a mano. También pasa al mover un nodo con la herramienta Nodos.";
}

$("editNodes").addEventListener("click", () => {
  checkpoint();
  ensureOutline();
  setTool("nodes");
  syncControls();
  render();
});

$("backToGrid").addEventListener("click", () => {
  checkpoint();
  glyph().outline = null;
  nodeSel.clear();
  setTool("draw");
  syncControls();
  render();
  toast("La letra volvió a la grilla (los cambios de nodos se pueden recuperar con Cmd/Ctrl + Z).");
});

function renderComponents() {
  const g = glyph();
  const list = $("componentList");
  list.replaceChildren();
  const p = document.createElement("p");
  p.className = "info";
  p.textContent = g.components.length
    ? "Todo esto es solo de esta letra. Mover: arrastra el componente en el lienzo con Seleccionar (V) o Nodos (A), o usa las flechas. Borrar una parte (como el punto de la i): haz clic en ella y pulsa Supr."
    : "Sin componentes. Agrega otro glifo para reutilizar su dibujo: si lo editas, este glifo se actualiza.";
  list.appendChild(p);
  // Letters made with components open the section, so their accents are easy to place.
  if (g.components.length && !$("componentsBox").dataset.seen) {
    $("componentsBox").open = true;
    $("componentsBox").dataset.seen = "1";
  }
  g.components.forEach((comp, i) => {
    const row = document.createElement("div");
    row.className = "component" + (i === compSel ? " selected" : "");
    const name = document.createElement("button");
    name.type = "button";
    name.className = "comp-name";
    name.textContent = `${comp.glyph === " " ? "␣" : comp.glyph}${comp.turn === 180 ? " ↻" : ""}`;
    name.title = comp.turn === 180 ? `Componente girado 180° · editar «${glyphName(comp.glyph)}»` : `Editar «${glyphName(comp.glyph)}»`;
    name.addEventListener("click", () => selectGlyph(comp.glyph));
    row.appendChild(name);
    for (const axis of ["dx", "dy"]) {
      const label = document.createElement("label");
      label.textContent = axis === "dx" ? "x" : "y";
      const input = document.createElement("input");
      input.type = "number";
      input.step = 1;
      input.value = comp[axis];
      input.title = axis === "dx" ? "Desplazamiento horizontal (columnas)" : "Desplazamiento vertical (filas)";
      input.addEventListener("change", () => {
        checkpoint();
        comp[axis] = Math.round(+input.value) || 0;
        render();
      });
      label.appendChild(input);
      row.appendChild(label);
    }
    // Accents and other marks are centered on the letter (the first component).
    const dx = centeredDx(font, g, i);
    if (comp.turn !== 180 && i > 0) {
      const center = document.createElement("button");
      center.type = "button";
      center.className = "comp-center";
      center.textContent = "↔";
      center.disabled = dx === null || dx === comp.dx;
      center.title = dx === null
        ? "Centrar: dibuja primero este componente y el resto de la letra"
        : dx === comp.dx ? "Ya está centrado sobre el resto de la letra" : "Centrar sobre el resto de la letra";
      center.addEventListener("click", () => {
        checkpoint();
        comp.dx = dx;
        renderComponents();
        render();
      });
      row.appendChild(center);
    }
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "comp-remove";
    remove.textContent = "×";
    remove.title = "Quitar componente";
    remove.addEventListener("click", () => {
      checkpoint();
      g.components.splice(i, 1);
      compSel = null;
      syncGlyphPanel();
      render();
    });
    row.appendChild(remove);
    list.appendChild(row);
    if (i === compSel && pickedPart()) {
      const erase = document.createElement("button");
      erase.type = "button";
      erase.className = "ghost wide component-erase";
      erase.textContent = "Borrar la parte elegida (Supr)";
      erase.title = `Borra la parte marcada de «${comp.glyph}» solo en esta letra`;
      erase.addEventListener("click", erasePickedPart);
      list.appendChild(erase);
    }
    if (componentEdited(comp)) {
      const note = document.createElement("div");
      note.className = "component-erased";
      const parts = (comp.erase?.length ?? 0) + (comp.hide?.length ?? 0);
      note.textContent = `${parts === 1 ? "1 parte borrada" : `${parts} partes borradas`} solo en esta letra`;
      const restoreBtn = document.createElement("button");
      restoreBtn.type = "button";
      restoreBtn.className = "ghost";
      restoreBtn.textContent = "Restaurar";
      restoreBtn.title = `Vuelve a mostrar todo «${comp.glyph}» en esta letra`;
      restoreBtn.addEventListener("click", () => {
        checkpoint();
        delete comp.erase;
        delete comp.hide;
        syncGlyphPanel();
        render();
      });
      note.appendChild(restoreBtn);
      list.appendChild(note);
    }
  });

  const select = $("componentSource");
  select.replaceChildren();
  for (const char of allChars(font)) {
    if (!canUseComponent(font, font.active, char)) continue;
    const opt = document.createElement("option");
    opt.value = char;
    opt.textContent = charLabel(char);
    select.appendChild(opt);
  }
  $("decompose").disabled = g.components.length === 0;

  const copy = $("copySource");
  copy.replaceChildren();
  for (const char of allChars(font)) {
    if (char === font.active) continue;
    const empty = isEmptyGlyph(font.glyphs[char]);
    copy.appendChild(new Option(charLabel(char) + (empty ? " (vacío)" : ""), char));
  }
}

// --- Alternates ---
// Other versions of a character ("a.alt1"…), made as copies of it. They are
// listed in the map and exported without a code point, as alternates of the
// character (aalt, salt, ss01…), so Illustrator offers them for it.
function renderAlternates() {
  const char = font.active;
  const base = baseChar(char);
  const list = $("altList");
  list.replaceChildren();
  const keys = [base, ...alternates(font, base)];
  if (keys.length > 1) {
    for (const k of keys) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "alt-chip" + (k === char ? " active" : "");
      const alt = alternateOf(k);
      b.textContent = alt ? `${base}.${alt.n}` : base === " " ? "␣" : base;
      b.title = alt ? `${glyphName(k)} (alternativa ${alt.n})` : `${glyphName(k)} (original)`;
      b.addEventListener("click", () => selectGlyph(k));
      list.appendChild(b);
    }
  }
  const alt = alternateOf(char);
  $("altInfo").textContent = alt
    ? `Alternativa ${alt.n} de «${base}». Usa los márgenes y el kerning de «${base}»: cambiar sus márgenes aquí los cambia para toda la familia. Se exporta como «${glyphName(char)}»: en Illustrator aparece entre las alternativas de «${base}» (aalt, ss${String(alt.n).padStart(2, "0")}).`
    : "Otra versión de esta letra, que empieza como copia de su dibujo y comparte sus márgenes y su kerning. Aparece en «Alternativas» del panel de letras y se exporta como alternativa (Illustrator la muestra en «Alternativas a la selección actual»).";
  $("addAlt").textContent = alt ? "Crear otra alternativa" : "Crear alternativa";
  $("removeAlt").hidden = !alt;
}

// --- Dingbats ---
// Optional glyphs on real Unicode code points. The picker offers a
// catalogue (and any other character by its code); nothing is added unless
// the person chooses it.
const dingbatPick = new Set();

function renderDingbatPicker() {
  const picker = $("dingbatPicker");
  picker.replaceChildren();
  for (const group of DINGBAT_GROUPS) {
    const h = document.createElement("h4");
    h.textContent = group.name;
    const grid = document.createElement("div");
    grid.className = "dingbat-grid";
    for (const char of group.chars) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "dingbat-opt";
      b.textContent = char;
      b.dataset.char = char;
      const have = !!font.glyphs[char];
      b.title = `${codepoint(char)}${have ? " · ya está en la tipografía" : ""}`;
      b.disabled = have;
      b.classList.toggle("have", have);
      b.setAttribute("aria-pressed", dingbatPick.has(char));
      b.addEventListener("click", () => {
        if (dingbatPick.has(char)) dingbatPick.delete(char); else dingbatPick.add(char);
        b.setAttribute("aria-pressed", dingbatPick.has(char));
        syncDingbatDialog();
      });
      grid.appendChild(b);
    }
    picker.append(h, grid);
  }
}

// What the dialog would add: the chosen ones plus the typed character.
function dingbatsToAdd() {
  const typed = $("dingbatCustom").value.trim();
  const extra = typed ? parseDingbat(typed) : null;
  return { typed, extra, chars: [...new Set([...dingbatPick, ...(extra ? [extra] : [])])].filter((c) => !font.glyphs[c]) };
}

function syncDingbatDialog() {
  const { typed, extra, chars } = dingbatsToAdd();
  const bad = typed && !extra;
  $("dingbatCustom").setCustomValidity("");
  $("dingbatCount").textContent = bad ? "Ese carácter o código no vale: usa un símbolo Unicode (por ejemplo ✺ o U+273A) que no sea una letra, número ni signo de la tipografía."
    : chars.length ? `Se añadirán ${chars.length}.` : "Aún no has elegido ninguno.";
  $("dingbatOk").disabled = !chars.length;
}

$("addDingbats").addEventListener("click", () => {
  dingbatPick.clear();
  $("dingbatCustom").value = "";
  renderDingbatPicker();
  syncDingbatDialog();
  const dialog = $("dingbatDialog");
  dialog.returnValue = "";
  dialog.onclose = () => {
    if (dialog.returnValue !== "add") return;
    const { chars } = dingbatsToAdd();
    if (!chars.length) return;
    checkpoint();
    for (const c of chars) addDingbat(font, c);
    renderCharmap();
    selectGlyph(chars[0]);
    toast(chars.length === 1 ? `Añadido «${chars[0]}» (${codepoint(chars[0])})` : `Añadidos ${chars.length} dingbats`);
  };
  dialog.showModal();
});
$("dingbatCustom").addEventListener("input", syncDingbatDialog);

$("removeDingbat").addEventListener("click", async () => {
  const char = baseChar(font.active);
  if (!isDingbat(char)) return;
  const ok = await confirmAction({
    title: "Quitar dingbat",
    message: `Se quita «${char}» (${codepoint(char)}) de la tipografía, con su dibujo y sus alternativas. Se puede deshacer con Cmd/Ctrl + Z.`,
    ok: "Quitar",
  });
  if (!ok) return;
  checkpoint();
  removeDingbat(font, char);
  renderCharmap();
  selectGlyph(font.active);
});

$("addAlt").addEventListener("click", () => {
  checkpoint();
  const k = addAlternate(font, font.active);
  renderCharmap();
  selectGlyph(k);
  toast(`Creada «${glyphName(k)}»: edítala sin cambiar «${baseChar(k)}»`);
});

$("removeAlt").addEventListener("click", async () => {
  const k = font.active;
  if (!alternateOf(k)) return;
  const ok = await confirmAction({
    title: "Eliminar alternativa",
    message: `Se borra «${glyphName(k)}» y su dibujo (se puede deshacer con Cmd/Ctrl + Z).`,
    ok: "Eliminar",
  });
  if (!ok) return;
  checkpoint();
  const base = baseChar(k);
  removeAlternate(font, k);
  renderCharmap();
  selectGlyph(base);
});

// Copies another glyph's drawing as a starting point (e.g. "n" → "h").
$("copyFrom").addEventListener("click", () => {
  const source = $("copySource").value;
  const src = font.glyphs[source];
  if (!src) return;
  checkpoint();
  const g = glyph();
  Object.assign(g, {
    cells: [...src.cells], cols: src.cols, lsb: src.lsb, rsb: src.rsb, curve: src.curve,
    grid: src.grid, rounding: src.rounding, corners: { ...src.corners },
    pieces: src.pieces.map((p) => ({ ...p })),
    metrics: { ...src.metrics },
    components: src.components.filter((c) => canUseComponent(font, font.active, c.glyph)).map((c) => ({ ...c })),
  });
  selection.clear();
  syncControls();
  render();
  toast(`Dibujo copiado desde «${source}» · Cmd/Ctrl + Z para deshacer`);
});

$("addComponent").addEventListener("click", () => {
  const source = $("componentSource").value;
  if (!canUseComponent(font, font.active, source)) return;
  checkpoint();
  glyph().components.push({ glyph: source, dx: 0, dy: 0 });
  syncGlyphPanel();
  render();
});

$("decompose").addEventListener("click", () => {
  checkpoint();
  const g = glyph();
  g.cells = resolvedCells(font, g);
  g.components = [];
  syncGlyphPanel();
  render();
});

// --- Other panels ---
function buildMetricInputs() {
  const box = $("metricInputs");
  for (const def of METRICS) {
    const label = document.createElement("label");
    label.className = "row metric";
    label.innerHTML = `<span><i class="swatch" style="background:${def.color}"></i>${def.name}</span>`;
    const input = document.createElement("input");
    input.type = "number";
    input.id = `m-${def.key}`;
    if (def.key === "baseline") {
      input.value = 0;
      input.disabled = true;
    } else {
      input.addEventListener("change", () => {
        checkpoint();
        font.metrics = setMetric(font.metrics, def.key, +input.value / font.cell);
        syncMetricInputs();
        render("font");
      });
    }
    label.appendChild(input);
    box.appendChild(label);
  }
}

// Rows per zone (Grilla panel): − / number / + for each zone.
const ZONE_COLORS = { top: "ascender", caps: "capHeight", x: "xHeight", desc: "descender" };

function buildRowInputs() {
  const box = $("rowZones");
  for (const def of ROW_ZONES) {
    const row = document.createElement("div");
    row.className = "zone-row";
    row.innerHTML =
      `<span><i class="swatch" style="background:${metricColor(ZONE_COLORS[def.key])}"></i>${def.name}</span>` +
      `<span class="stepper"><button type="button" class="icon-btn small" data-d="-1" aria-label="Quitar una fila">−</button>` +
      `<input type="number" id="rows-${def.key}" min="${def.min}" step="1" aria-label="${def.name} (filas)">` +
      `<button type="button" class="icon-btn small" data-d="1" aria-label="Agregar una fila">+</button></span>`;
    const input = row.querySelector("input");
    const apply = (rows) => {
      const next = setZoneRows(font.metrics, def.key, rows);
      const changed = Object.keys(next).some((k) => next[k] !== font.metrics[k]);
      if (changed) {
        checkpoint(`rows-${def.key}`);
        font.metrics = next;
        render("font");
      }
      syncMetricInputs();
    };
    input.addEventListener("change", () => apply(+input.value));
    row.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => apply(zoneRows(font.metrics)[def.key] + +b.dataset.d)));
    box.appendChild(row);
  }
}

function syncMetricInputs() {
  const z = zoneRows(font.metrics);
  for (const def of ROW_ZONES) $(`rows-${def.key}`).value = z[def.key];
  const total = font.metrics.ascender - font.metrics.descender;
  $("rowsTotal").textContent = `${total} en total`;
  for (const def of METRICS) {
    if (def.key === "baseline") continue;
    const input = $(`m-${def.key}`);
    input.step = font.cell;
    input.value = font.metrics[def.key] * font.cell;
  }
}

function syncControls() {
  const g = glyph();
  syncGlyphPanel();
  $("cell").value = font.cell;
  $("upm").value = font.upm;
  $("guides").checked = font.view.guides;
  $("gridOpacity").value = Math.round(font.view.gridOpacity * 100);
  $("gridOpacityOut").textContent = Math.round(font.view.gridOpacity * 100) + "%";
  $("gridOpacity").disabled = !font.view.guides;
  // The shape controls edit the setting of the active glyph's grid:
  // circle size for circles, corner rounding for squares.
  const squares = glyphGrid(font, g) !== "circles"; // rounding, not circle size
  const k = shapeKey(font, g);
  const word = squares ? "Redondeo" : "Curvatura";
  const pct = (v) => Math.round(v * 100) + "%";
  for (const id of ["curve", "glyphCurve"]) $(id).min = squares ? 0 : 20;
  $("curveLabel").textContent = `${word} global`;
  $("curve").value = Math.round(font[k] * 100);
  // Square grid: the global rounding waits for "Redondear todas las esquinas".
  $("roundAll").checked = font.roundAll;
  $("curve").disabled = squares && !font.roundAll;
  $("roundAllInfo").textContent = font.roundAll
    ? "Todas las esquinas se redondean con el redondeo global."
    : "Las esquinas quedan en punta. Actívalo cuando quieras redondearlas todas (por ejemplo, al final); las esquinas de la herramienta Esquinas se redondean igual.";
  $("curveOut").textContent = pct(font[k]);
  const own = g[k] != null;
  $("glyphCurveGlobal").hidden = own;
  $("glyphCurveOwn").hidden = !own;
  $("glyphCurveText").textContent = squares && !font.roundAll
    ? "Esta letra usa la forma de la fuente: esquinas en punta."
    : `Esta letra usa ${squares ? "el redondeo global" : "la curvatura global"} (${pct(font[k])}).`;
  $("ownCurve").textContent = `${word} propi${squares ? "o" : "a"}`;
  $("glyphCurveLabel").textContent = `${word} propi${squares ? "o" : "a"}`;
  $("useGlobal").textContent = `Usar ${squares ? "redondeo global" : "curvatura global"}`;
  $("glyphCurve").value = Math.round((g[k] ?? font[k]) * 100);
  $("glyphCurveOut").textContent = pct(g[k] ?? font[k]);
  $("circleOptions").hidden = squares;
  $("squareOptions").hidden = glyphGrid(font, g) !== "squares";
  $("style").value = font.style;
  $("stroke").value = font.stroke;
  $("stroke").max = Math.floor(font.cell * 0.45);
  $("stroke").disabled = font.style !== "outline";
  $("gridType").value = font.grid;
  $("gridSpacing").value = font.gridSpacing;
  $("gridSubdiv").value = font.gridSubdiv;
  const anyFree = font.grid === "free" || Object.values(font.glyphs).some((x) => x.grid === "free");
  $("freeGridFields").hidden = !anyFree;
  $("join").checked = font.join.enabled;
  $("allCaps").checked = font.allCaps;
  $("joinWidth").value = font.join.width;
  $("joinWidth").disabled = !font.join.enabled;
  $("ink").value = font.view.ink;
  $("paper").value = font.view.paper;
  $("showMetrics").checked = font.view.metrics;
  $("showUserGuides").checked = font.view.userGuides;
  syncGuideList();
  $("guideColors").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.color === font.view.guideColor));
  $("guidesClear").disabled = !font.guides.length;
  $("guideCount").textContent = font.guides.length ? `${font.guides.length} en la fuente` : "";
  $("overshoot").value = font.overshoot;
  syncMetricInputs();
  syncToolbar();
  syncMeta();
  syncWeights();
  paintRanges();
}

function updateInfo() {
  const m = font.metrics;
  const rows = m.ascender - m.descender;
  $("gridInfo").textContent =
    `${rows} filas de ${font.cell} u = ${rows * font.cell} u (ascendente − descendente)` +
    (rows * font.cell === font.upm ? "" : ` · el UPM es ${font.upm}`);
  const plan = planFit(font);
  $("fit").disabled = plan.pending.length === 0;
  $("fitInfo").textContent = plan.pending.length === 0
    ? "Todos los glifos están dibujados con las métricas actuales."
    : `${plan.pending.length} glifo(s) dibujados con métricas anteriores.`;
  $("rowsFit").hidden = $("rowsFitInfo").hidden = plan.affected === 0;
  $("rowsFitInfo").textContent = `${plan.affected} letra(s) quedaron con las filas anteriores. Ajustarlas inserta o quita filas en sus dibujos.`;
  $("undo").disabled = !undoHistory.canUndo;
  $("redo").disabled = !undoHistory.canRedo;
}

// Small helper for controls that edit the font and re-render.
// scope "glyph" refreshes the active glyph's thumbnails, "font" all of them.
function bind(id, event, apply, scope = "glyph", tag = id) {
  $(id).addEventListener(event, (e) => {
    checkpoint(tag);
    apply(e.target);
    syncControls();
    render(scope);
  });
}

// --- Imagen de fondo: a sketch to trace ---
let refMove = false; // dragging on the board moves the image

function syncReference() {
  const r = glyph().ref;
  $("refControls").hidden = !r;
  $("refAdd").textContent = r ? "Cambiar imagen…" : "Agregar imagen…";
  if (!r) refMove = false;
  $("refMove").classList.toggle("active", refMove);
  $("refMove").setAttribute("aria-pressed", String(refMove));
  board.classList.toggle("moving-ref", refMove);
  if (!r) return;
  $("refOpacity").value = Math.round(r.opacity * 100);
  $("refOpacityOut").textContent = Math.round(r.opacity * 100) + "%";
  $("refSize").value = r.h;
  $("refSizeOut").textContent = r.h;
  $("refFront").checked = r.front;
}

// The image is shrunk (longest side 1200 px) and kept inside the project as
// data, so it saves, undoes and travels with the font.
async function loadSketch(file) {
  if (!file.type.startsWith("image/")) { toast("Elige un archivo de imagen (PNG, JPG…)."); return null; }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = () => reject(new Error("image"));
      im.src = url;
    });
    const scale = Math.min(1, 1200 / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale)), h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext("2d");
    const png = file.type === "image/png";
    if (!png) { ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h); }
    ctx.drawImage(img, 0, 0, w, h);
    let src = canvas.toDataURL(png ? "image/png" : "image/jpeg", 0.85);
    // A heavy PNG (photos) becomes a JPEG on white so it fits in the browser.
    if (png && src.length > 700000) {
      ctx.globalCompositeOperation = "destination-over";
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h);
      src = canvas.toDataURL("image/jpeg", 0.85);
    }
    return { src, ar: w / h };
  } catch {
    toast("No se pudo leer esa imagen.");
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

$("refAdd").addEventListener("click", () => $("refFile").click());
$("refFile").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  const sketch = await loadSketch(file);
  if (!sketch) return;
  checkpoint();
  const g = glyph();
  const old = g.ref;
  // The first one is sized to the letter (cap height) and centred; a new
  // image in its place keeps where the last one was.
  const h = old?.h ?? font.metrics.capHeight;
  const w = h * sketch.ar;
  g.ref = {
    src: sketch.src, ar: sketch.ar, h, opacity: old?.opacity ?? 0.5, front: old?.front ?? false,
    x: old ? old.x : (g.cols - w) / 2, y: old?.y ?? 0,
  };
  syncControls();
  render(null);
  if (!old) toast("Imagen agregada. «Mover la imagen» la coloca; el tamaño se ajusta aquí.");
});
$("refOpacity").addEventListener("input", (e) => {
  checkpoint("ref-opacity");
  glyph().ref.opacity = +e.target.value / 100;
  syncReference();
  render(null);
});
$("refSize").addEventListener("input", (e) => {
  checkpoint("ref-size");
  const r = glyph().ref;
  // Grows from its centre, so it stays where it was placed.
  const cx = r.x + (r.h * r.ar) / 2, cy = r.y + r.h / 2;
  r.h = +e.target.value;
  r.x = cx - (r.h * r.ar) / 2;
  r.y = cy - r.h / 2;
  syncReference();
  render(null);
});
$("refFront").addEventListener("change", (e) => {
  checkpoint();
  glyph().ref.front = e.target.checked;
  render(null);
});
$("refMove").addEventListener("click", () => { refMove = !refMove; syncReference(); });
$("refRemove").addEventListener("click", () => {
  checkpoint();
  glyph().ref = null;
  refMove = false;
  syncControls();
  render(null);
});

bind("cols", "input", (t) => { glyph().cols = +t.value; takeOwnSpacing(font.active); });
$("followSpacing").addEventListener("change", (e) => {
  checkpoint();
  const g = font.glyphs[font.active];
  if (e.target.checked) delete g.ownSpacing;
  else g.ownSpacing = true;
  syncSpacing(font);
  syncControls();
  render();
});
for (const side of ["lsb", "rsb"]) {
  $(side).addEventListener("change", (e) => {
    checkpoint(side);
    const g = spacingGlyph();
    g[side] = clampNum(Math.round(+e.target.value), -1000, 2000, g[side]);
    takeOwnSpacing(spacingKey(font, font.active));
    syncSpacing(font);
    syncControls();
    render(spacingScope());
  });
}
bind("cell", "change", (t) => { font.cell = clampNum(+t.value, 5, 250, font.cell); }, "font");
bind("upm", "change", (t) => { font.upm = clampNum(Math.round(+t.value), 16, 16384, font.upm); }, null);
for (const [id, key] of [["phWeight", "placeholderWeight"], ["phWidth", "placeholderWidth"], ["phSize", "placeholderSize"]]) {
  bind(id, "input", (t) => { font.view[key] = +t.value; }, null);
}
$("phReset").addEventListener("click", () => {
  checkpoint();
  Object.assign(font.view, { placeholderWeight: 400, placeholderWidth: 100, placeholderSize: 100 });
  syncControls();
  render(null);
});
bind("showUserGuides", "change", (t) => { font.view.userGuides = t.checked; }, null);
bind("guideAddH", "click", () => {
  font.view.userGuides = true;
  font.guides.push({ axis: "h", at: Math.round(font.metrics.capHeight / 2) * font.cell, color: font.view.guideColor });
}, null);
bind("guideAddV", "click", () => {
  font.view.userGuides = true;
  font.guides.push({ axis: "v", at: Math.round(glyph().cols * font.cell / 2), color: font.view.guideColor });
}, null);
$("guideColors").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-color]");
  if (!b) return;
  font.view.guideColor = b.dataset.color;
  syncControls();
});
// One row per guide: color (click: next), name, position and delete.
// Not rebuilt while one of its fields has the focus, so typing isn't cut off.
function syncGuideList() {
  const list = $("guideList");
  if (list.contains(document.activeElement)) return;
  list.replaceChildren();
  font.guides.forEach((guide, i) => {
    const row = document.createElement("div");
    row.className = "guide-row";
    const dot = document.createElement("button");
    dot.type = "button"; dot.className = "guide-dot"; dot.style.background = guide.color;
    dot.title = "Cambiar el color";
    dot.addEventListener("click", () => {
      checkpoint();
      guide.color = GUIDE_COLORS[(GUIDE_COLORS.indexOf(guide.color) + 1) % GUIDE_COLORS.length];
      syncControls(); render(null);
    });
    const name = document.createElement("input");
    name.type = "text"; name.maxLength = 24; name.value = guide.name ?? "";
    name.placeholder = guide.axis === "h" ? "Horizontal" : "Vertical";
    name.addEventListener("input", () => {
      checkpoint("guideName" + i);
      guide.name = name.value.trim();
      render(null);
    });
    const at = document.createElement("input");
    at.type = "number"; at.step = 1; at.value = Math.round(guide.at * 100) / 100; at.title = "Posición en unidades";
    at.addEventListener("change", () => {
      if (!Number.isFinite(+at.value) || at.value === "") { at.value = guide.at; return; }
      checkpoint();
      guide.at = +at.value;
      syncControls(); render(null);
    });
    const del = document.createElement("button");
    del.type = "button"; del.className = "guide-del"; del.textContent = "×"; del.title = "Borrar la guía";
    del.addEventListener("click", () => {
      checkpoint();
      font.guides.splice(i, 1);
      syncControls(); render(null);
    });
    row.append(dot, name, at, del);
    list.appendChild(row);
  });
}
bind("guidesClear", "click", () => { font.guides = []; }, null);
bind("guides", "change", (t) => { font.view.guides = t.checked; }, null);
bind("gridOpacity", "input", (t) => { font.view.gridOpacity = t.value / 100; }, null);
bind("curve", "input", (t) => { font[shapeKey(font, glyph())] = t.value / 100; }, "font");
bind("glyphCurve", "input", (t) => { glyph()[shapeKey(font, glyph())] = t.value / 100; });
bind("ownCurve", "click", () => { const k = shapeKey(font, glyph()); glyph()[k] = font[k]; });
bind("useGlobal", "click", () => { glyph()[shapeKey(font, glyph())] = null; });
// Moving to the free grid keeps the drawings: the letters that are drawn
// with cells or pieces become outlines first (while their grid still applies).
const freezeToOutline = (g) => {
  if (g.outline || !(g.cells.length || g.pieces.length)) return;
  g.outline = commandsToOutline(ownContours(font, g));
};
bind("gridType", "change", (t) => {
  if (t.value === "free") {
    for (const g of Object.values(font.glyphs)) {
      if (g.grid == null) { freezeToOutline(g); if (g.bold) freezeToOutline(g.bold); }
    }
  }
  font.grid = t.value;
}, "font");
for (const [id, name, lo, hi] of [["gridSpacing", "gridSpacing", 0, 500], ["gridSubdiv", "gridSubdiv", 1, 10]]) {
  bind(id, "change", (t) => { font[name] = clampNum(Math.round(+t.value), lo, hi, font[name]); }, "font");
}
bind("glyphGrid", "change", (t) => {
  const g = glyph();
  if (t.value === "free") freezeToOutline(g);
  g.grid = t.value || null;
});
bind("style", "change", (t) => { font.style = t.value; }, "font");
bind("roundAll", "change", (t) => { font.roundAll = t.checked; }, "font");
bind("stroke", "change", (t) => { font.stroke = clampNum(Math.round(+t.value), 1, Math.floor(font.cell * 0.45), font.stroke); }, "font");
bind("join", "change", (t) => { font.join.enabled = t.checked; }, "font");
bind("allCaps", "change", (t) => { font.allCaps = t.checked; }, "font");
bind("joinWidth", "change", (t) => { font.join.width = clampNum(+t.value, 1, 250, font.join.width); }, "font");
bind("ink", "input", (t) => { font.view.ink = t.value; }, "font");
bind("paper", "input", (t) => { font.view.paper = t.value; }, "font");
bind("showMetrics", "change", (t) => { font.view.metrics = t.checked; }, null);
bind("overshoot", "change", (t) => { font.overshoot = clampNum(+t.value, 0, 200, font.overshoot); }, null);

function clampNum(v, lo, hi, fallback) {
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
}

// --- Actions ---
$("undo").addEventListener("click", undo);
$("redo").addEventListener("click", redo);

// Starts one letter over: exactly as it is in a new font (empty, default
// width and margins; accented letters back to letter + accent).
$("resetGlyph").addEventListener("click", async () => {
  const char = font.active;
  const shown = char === " " ? "el espacio" : `«${char}»`;
  const sure = await confirmAction({
    title: "Reiniciar letra",
    message: `¿Reiniciar ${shown}? Se borran su dibujo, nodos, esquinas y piezas, y vuelve al ancho y márgenes iniciales. Las demás letras no cambian. Puedes deshacerlo con Cmd/Ctrl + Z.`,
    ok: "Reiniciar",
  });
  if (!sure) return;
  checkpoint();
  font.glyphs[char] = defaultGlyph(font, char);
  selection.clear();
  nodeSel.clear();
  floating = null;
  if (tool === "nodes" || tool === "corner" || tool === "piece") setTool("draw");
  syncControls();
  render("glyph");
  toast(`${shown[0].toUpperCase()}${shown.slice(1)} quedó como nueva.`);
});

$("clear").addEventListener("click", () => {
  checkpoint();
  selection.clear();
  if (glyph().outline) { glyph().outline = isFreeGrid() ? [] : null; nodeSel.clear(); syncControls(); }
  glyph().cells = [];
  glyph().metrics = { ...font.metrics };
  render();
});

$("invert").addEventListener("click", () => {
  checkpoint();
  const g = glyph();
  const has = new Set(g.cells);
  const next = [];
  for (let c = 0; c < bounds.cols; c++) {
    for (let r = bounds.lo; r < bounds.hi; r++) {
      if (!has.has(key(c, r))) next.push(key(c, r));
    }
  }
  g.cells = next;
  selection.clear();
  render();
});

$("save").addEventListener("click", () => {
  checkpoint();
  const g = glyph();
  font.drafts.push(createGlyph({
    ...g, ref: null, cells: resolvedCells(font, g), corners: resolvedCorners(font, g), pieces: resolvedPieces(font, g), components: [],
  }));
  renderGallery();
  persist();
});

$("rowsFit").addEventListener("click", () => $("fit").click());
$("fit").addEventListener("click", () => {
  const plan = planFit(font);
  if (plan.affected === 0) {
    checkpoint();
    applyFit(font, plan);
    render(null);
    return;
  }
  const total = plan.pending.length;
  $("fitMessage").textContent =
    `Se modificarán ${plan.affected} de ${total} glifo(s) dibujados con métricas anteriores: ` +
    `se insertarán o quitarán filas enteras en las zonas que cambiaron. Puedes deshacerlo.`;
  const dialog = $("fitDialog");
  dialog.onclose = () => {
    if (dialog.returnValue !== "apply") return;
    checkpoint();
    applyFit(font, planFit(font));
    render("font");
    renderGallery();
  };
  dialog.showModal();
});

// --- Text test bar and kerning (see testbar.js) ---
const testbar = initTestbar({
  getFont: () => font, checkpoint, persist, updateInfo, toast, selectGlyph, isEmptyGlyph,
  // A letter's kerning groups: "Esta letra › Grupos de kerning", on the field of that side.
  editGroups: (char, side) => {
    selectGlyph(char);
    showMobileTab("props");
    showPanel("glyph");
    $("kernGroupsBox").open = true;
    const field = $(side === "left" ? "groupLeft" : "groupRight");
    field.scrollIntoView({ block: "nearest" });
    field.focus();
  },
});

// --- Kerning groups of the active letter ---
const GROUP_FIELDS = { left: "groupLeft", right: "groupRight" };
const GROUP_USE = { left: "cuando va segunda (la V de AV)", right: "cuando va primera (la A de AV)" };

function syncKernGroups() {
  const char = font.active;
  const alt = alternateOf(char);
  for (const [side, id] of Object.entries(GROUP_FIELDS)) {
    const own = font.groups[side][char] ?? "";
    const group = kernGroup(font, char, side);
    const input = $(id);
    // Alternates always kern like their letter.
    input.disabled = !!alt;
    if (document.activeElement !== input) input.value = alt ? "" : own;
    input.placeholder = group && !own ? `${group} (heredado)` : "sin grupo";
    const list = $(side === "left" ? "groupNamesLeft" : "groupNamesRight");
    list.replaceChildren(...groupNames(font, side).map((n) => new Option(n, n)));
    const members = group ? groupMembers(font, side, group).filter((k) => !alternateOf(k)) : [];
    const shown = members.slice(0, 16).map((k) => (k === " " ? "␣" : k)).join(" ") + (members.length > 16 ? " …" : "");
    $(`${id}Info`).textContent = alt
      ? `Usa los grupos de «${alt.base}».`
      : group
        ? `Se usa ${GROUP_USE[side]}. Grupo @${group}${own ? "" : ", heredado de su letra"}: ${shown}.`
        : `Se usa ${GROUP_USE[side]}. Sin grupo: solo kerning por pares.`;
  }
}

for (const [side, id] of Object.entries(GROUP_FIELDS)) {
  $(id).addEventListener("change", (e) => {
    checkpoint();
    setKernGroup(font, font.active, side, e.target.value);
    syncKernGroups();
    testbar.renderTest();
    updateInfo();
    persist();
  });
}

// --- Font panel: metadata, project files and .otf ---
const META_FIELDS = { metaFamily: "family", metaStyle: "style", metaDesigner: "designer", metaVersion: "version" };

for (const [id, field] of Object.entries(META_FIELDS)) {
  $(id).addEventListener("change", (e) => {
    checkpoint();
    font.meta[field] = e.target.value.trim();
    updateInfo();
    persist();
  });
}

function syncMeta() {
  for (const [id, field] of Object.entries(META_FIELDS)) $(id).value = font.meta[field];
}

const downloadJson = (data, name) =>
  downloadBlob(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }), `${name}.json`);

function downloadProject(data) {
  downloadJson(data, baseName(data));
  toast("Proyecto guardado como archivo .json");
}

$("saveProject").addEventListener("click", () => {
  downloadProject(font);
  // With a single font, its file is the whole backup.
  if (library.fonts.length === 1) backedUp();
});
$("backupNow").addEventListener("click", () => $("homeBackup").click());

// Every saved font in one file; "Abrir archivo .json" brings them all back.
$("homeBackup").addEventListener("click", () => {
  persistNow();
  const backup = createBackup(storage, library, font);
  const n = backup.fonts.length;
  const d = new Date();
  const day = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((x) => String(x).padStart(2, "0")).join("-");
  downloadJson(backup, `ExperimentalLetters-respaldo-${day}`);
  backedUp();
  toast(`Respaldo con ${n} tipografía${n === 1 ? "" : "s"} descargado`);
});

$("openProject").addEventListener("click", () => $("projectFile").click());

$("projectFile").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    toast("No se pudo leer el archivo: no es un JSON válido.");
    return;
  }
  const found = fontsInFile(data);
  if (!found.length) {
    toast("Ese archivo no es un proyecto de Experimental Letters.");
    return;
  }
  if (found[0].font !== data) {
    restoreBackup(found);
    return;
  }
  switchTo(newId(), normalizeFont(data));
  goTo("editor");
  toast(`«${fontName(font)}» se abrió como una tipografía nueva de tu biblioteca`);
});

function restoreBackup(found) {
  persistNow();
  const items = found.map(({ font: data, updated }) => ({ font: normalizeFont(data), updated }));
  const added = addFonts(storage, library, items);
  goTo("home");
  syncLibrary();
  toast(added < items.length
    ? `Solo cupieron ${added} de ${items.length} tipografías en el navegador. Guarda el archivo.`
    : added === 1 ? "Se recuperó 1 tipografía del respaldo" : `Se recuperaron ${added} tipografías del respaldo`);
}

// --- Library: Nueva, Guardar, Duplicar, Eliminar and switching fonts ---
let librarySignature = "";

function syncLibrary() {
  const time = lastSaved?.toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" });
  const count = `${library.fonts.length} tipografía${library.fonts.length === 1 ? "" : "s"} en este navegador`;
  $("fontTitle").textContent = font.meta.family?.trim() || "Sin nombre";
  $("saveStatus").textContent = saveFailed
    ? "no se pudo guardar · descarga el .json"
    : time ? `guardada ${time}` : "";
  $("saveStatus").classList.toggle("failed", saveFailed);
  $("saveStatus").title = count;
  const style = font.meta.style?.trim() || "Regular";
  $("fontStyleName").textContent = style;
}

// --- Help and first-use tip ---
$("helpBtn").addEventListener("click", () => $("helpDialog").showModal());

for (const [id, kind] of [["rotCcw", "ccw"], ["rotCw", "cw"], ["flipH", "h"], ["flipV", "v"]]) {
  $(id).addEventListener("click", () => transformShape(kind));
}

// --- Masters and weights ---
function setMaster(next) {
  if (next === master) return;
  master = next;
  boldView = null;
  nodeSel.clear();
  document.body.classList.toggle("master-bold", master === "bold");
  if (master === "bold") {
    refreshBold(font, font.active);
    setTool(isNodeGlyph() ? "nodes" : tool);
    toast(`Máster ${boldName()}: el Regular se ve detrás como referencia.`);
  } else {
    setTool(isNodeGlyph() ? "nodes" : "draw");
  }
  syncControls();
  render(null);
}

$("masterRegular").addEventListener("click", () => setMaster("regular"));
$("masterBold").addEventListener("click", () => setMaster("bold"));
$("editBold").addEventListener("click", () => setMaster("bold"));

// The bold master's status in the context bar.
function syncBoldBar() {
  const g = font.glyphs[font.active];
  const status = $("boldStatus");
  const pair = masterPair(font, font.active);
  let text, kind;
  if (pureComposite(g)) {
    text = pair.status === "incompatible" ? `⚠ ${pair.reason}` : "Se arma con sus componentes";
    kind = pair.status === "incompatible" ? "bad" : "auto";
  } else if (pair.status === "incompatible") {
    text = `⚠ No compatible: ${pair.reason}`;
    kind = "bad";
  } else if (g.bold?.auto) {
    text = "Automático: sigue al Regular";
    kind = "auto";
  } else {
    text = "✓ Compatible con el Regular";
    kind = "ok";
  }
  // The column is narrow: a short label, the full text on hover (and in the
  // hint over the board when something is wrong).
  status.textContent = { ok: "✓ Compatible", bad: "⚠ Revisar", auto: "Automático" }[kind];
  status.title = text;
  status.className = `bold-status ${kind}`;
  $("boldRegen").hidden = $("boldGrid").hidden = pureComposite(g);
  const onGrid = g.bold && !g.bold.outline;
  $("boldHint").textContent = (kind === "bad" ? `${text}. ` : "") + (pureComposite(g)
    ? "Edita las letras que la componen."
    : onGrid
      ? "Dibuja con cualquier herramienta y cambia el ancho en columnas. Para interpolar, necesita los mismos contornos y puntos que el Regular."
      : "Ajusta los puntos con Nodos, o usa «Dibujar en la grilla» para redibujarlo con más columnas.");
}

$("boldGrid").addEventListener("click", async () => {
  const g = font.glyphs[font.active];
  if (g.bold && !g.bold.auto) {
    const ok = await confirmAction({
      title: "Dibujar en la grilla",
      message: `El máster ${boldName()} de esta letra se reemplaza por una copia del dibujo del Regular, para redibujarlo (se puede deshacer).`,
      ok: "Copiar el Regular",
    });
    if (!ok) return;
  }
  checkpoint();
  g.bold = copyRegular(font, g);
  nodeSel.clear();
  setTool(g.bold.outline ? "nodes" : "draw");
  syncControls();
  render();
  toast("Ahora cambia el ancho (columnas) en el panel Letra y redibuja los trazos más gruesos.");
});

$("boldRegen").addEventListener("click", async () => {
  const g = font.glyphs[font.active];
  if (g.bold && !g.bold.auto) {
    const ok = await confirmAction({
      title: "Regenerar el máster",
      message: `Se perderán los ajustes hechos a mano en el máster ${boldName()} de esta letra (se puede deshacer).`,
      ok: "Regenerar",
    });
    if (!ok) return;
  }
  checkpoint();
  g.bold = makeBold(font, g);
  nodeSel.clear();
  setTool("nodes");
  syncControls();
  render();
});

// "Engrosar": regenerates every automatic bold master.
document.querySelectorAll("input.thicken").forEach((input) => input.addEventListener("change", () => {
  const b = font.glyphs[font.active]?.bold;
  const wasAuto = b?.auto;
  checkpoint("thicken");
  if (b) b.auto = wasAuto;
  font.axis = normalizeAxis({ ...font.axis, thicken: +input.value });
  if (master === "bold") refreshBold(font, font.active);
  syncWeights();
  render("font");
}));

$("axisContrast").addEventListener("change", (e) => {
  const b = font.glyphs[font.active]?.bold;
  const wasAuto = b?.auto;
  checkpoint("contrast");
  if (b) b.auto = wasAuto;
  font.axis = normalizeAxis({ ...font.axis, contrast: +e.target.value / 100 });
  if (master === "bold") refreshBold(font, font.active);
  syncWeights();
  render("font");
});

$("axisMin").addEventListener("change", (e) => {
  checkpoint("axis");
  font.axis = normalizeAxis({ ...font.axis, min: +e.target.value });
  syncWeights();
  syncToolbar();
  render(null);
});

$("axisMax").addEventListener("change", (e) => {
  checkpoint("axis");
  font.axis = normalizeAxis({ ...font.axis, max: +e.target.value });
  syncWeights();
  syncToolbar();
  render(null);
});

function syncWeights() {
  const axis = normalizeAxis(font.axis);
  $("axisMin").value = axis.min;
  const maxSelect = $("axisMax");
  const options = WEIGHTS.filter(([w]) => w > axis.min);
  if (!options.some(([w]) => w === axis.max)) options.push([axis.max, weightName(axis.max)]);
  maxSelect.replaceChildren(...options.sort((a, b) => a[0] - b[0]).map(([w, name]) => new Option(`${name} (${w})`, w)));
  maxSelect.value = axis.max;
  document.querySelectorAll("input.thicken").forEach((i) => { i.value = axis.thicken; });
  $("axisContrast").value = Math.round(axis.contrast * 100);
  const range = $("testWeight");
  range.min = axis.min;
  range.max = axis.max;
  const weight = Math.min(axis.max, Math.max(axis.min, font.view.test.weight ?? axis.min));
  range.value = weight;
  paintRange(range);
  const named = instances(axis).find((i) => i.weight === weight);
  $("testWeightOut").textContent = named ? named.name : String(weight);
  syncExportKinds(font);
}

// Summary of the bold master, recomputed a moment after changes while the
// panel is open.
let weightsTimer = 0;
function scheduleWeights() {
  if (!$("weightsPanel").open) return;
  clearTimeout(weightsTimer);
  weightsTimer = setTimeout(syncMastersInfo, 400);
}
$("weightsPanel").addEventListener("toggle", () => { if ($("weightsPanel").open) syncMastersInfo(); });

function syncMastersInfo() {
  const chars = Object.keys(font.glyphs);
  const report = mastersReport(font, chars);
  const name = boldName();
  const drawn = report.ok.length + report.incompatible.length;
  $("mastersInfo").textContent = !drawn
    ? `Dibuja letras en el Regular: su máster ${name} se crea solo, engrosándolas.`
    : `${drawn} letra(s) con dibujo: ${report.edited.length} con el ${name} ajustado a mano, ` +
      `${report.ok.length - report.edited.length} automáticas` +
      (report.incompatible.length ? ` y ${report.incompatible.length} no compatibles (no cambiarán de peso):` : ".");
  $("mastersBad").replaceChildren(...report.incompatible.map((char) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = char;
    b.title = masterPair(font, char).reason;
    b.addEventListener("click", () => { selectGlyph(char); setMaster("bold"); });
    return b;
  }));
}

// --- Collapsible letters panel ---
const LETTERS_KEY = "experimental-letters:letters-hidden";
function setLettersHidden(hidden) {
  document.querySelector(".app").classList.toggle("letters-hidden", hidden);
  const btn = $("toggleLetters");
  const label = hidden ? "Mostrar las letras (L)" : "Ocultar las letras (L)";
  btn.title = label;
  btn.setAttribute("aria-label", label.replace(" (L)", ""));
  btn.setAttribute("aria-expanded", String(!hidden));
  try { localStorage.setItem(LETTERS_KEY, hidden ? "1" : "0"); } catch {}
}
function toggleLetters() {
  setLettersHidden(!document.querySelector(".app").classList.contains("letters-hidden"));
}
$("toggleLetters").addEventListener("click", toggleLetters);
try { if (localStorage.getItem(LETTERS_KEY) === "1") setLettersHidden(true); } catch {}

// The right panel hides on its own with its button; Tab hides both side
// panels (or brings them back) to give the board the room.
const PROPS_KEY = "experimental-letters:props-hidden";
function setPropsHidden(hidden) {
  document.querySelector(".app").classList.toggle("props-hidden", hidden);
  const btn = $("toggleProps");
  const label = hidden ? "Mostrar las propiedades" : "Ocultar las propiedades";
  btn.title = `${label} (Tab oculta los dos paneles)`;
  btn.setAttribute("aria-label", label);
  btn.setAttribute("aria-expanded", String(!hidden));
  try { localStorage.setItem(PROPS_KEY, hidden ? "1" : "0"); } catch {}
}
$("toggleProps").addEventListener("click", () => setPropsHidden(!document.querySelector(".app").classList.contains("props-hidden")));
try { if (localStorage.getItem(PROPS_KEY) === "1") setPropsHidden(true); } catch {}
function togglePanels() {
  const app = document.querySelector(".app");
  const hide = !app.classList.contains("letters-hidden") || !app.classList.contains("props-hidden");
  setLettersHidden(hide);
  setPropsHidden(hide);
}

// The board fills what the header and the test bar leave.
{
  const top = document.querySelector(".topbar"), test = $("testbar"), app = document.querySelector(".app");
  const measure = () => {
    const tm = getComputedStyle(test);
    const chrome = top.offsetHeight + test.offsetHeight + parseFloat(tm.marginTop) + parseFloat(tm.marginBottom)
      + parseFloat(getComputedStyle(app).paddingTop);
    document.documentElement.style.setProperty("--chrome-h", `${chrome}px`);
  };
  new ResizeObserver(measure).observe(top);
  new ResizeObserver(measure).observe(test);
  measure();
}

// --- Right panel: "Esta letra" and "Toda la fuente" ---
// Settings of the active letter and settings of the whole font live on
// separate tabs, so a global change is never made by mistake.
const PANEL_KEY = "experimental-letters:panel";
const PANEL_TABS = { glyph: ["tabGlyph", "panelGlyph"], font: ["tabFont", "panelFont"] };
function showPanel(name) {
  for (const [key, [tab, panel]] of Object.entries(PANEL_TABS)) {
    const on = key === name;
    $(tab).classList.toggle("active", on);
    $(tab).setAttribute("aria-selected", String(on));
    $(tab).tabIndex = on ? 0 : -1;
    $(panel).hidden = !on;
  }
  try { localStorage.setItem(PANEL_KEY, name); } catch {}
}
$("tabGlyph").addEventListener("click", () => showPanel("glyph"));
$("tabFont").addEventListener("click", () => showPanel("font"));
// Arrow keys move between the tabs (and don't reach the canvas shortcuts).
document.querySelector(".panel-tabs").addEventListener("keydown", (e) => {
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
  e.preventDefault();
  e.stopPropagation();
  const next = $("tabGlyph").classList.contains("active") ? "font" : "glyph";
  showPanel(next);
  $(PANEL_TABS[next][0]).focus();
});
// Links between the tabs ("Cambiar la forma de toda la fuente").
document.querySelectorAll("[data-goto]").forEach((b) => b.addEventListener("click", () => {
  const target = $(b.dataset.goto);
  showPanel(target.closest("#panelFont") ? "font" : "glyph");
  target.open = true;
  target.scrollIntoView({ block: "nearest" });
}));
try { if (localStorage.getItem(PANEL_KEY) === "font") showPanel("font"); } catch {}

// The editor changed address: say so on opening, until asked not to.
const MOVED_KEY = "experimental-letters:moved-hidden";
$("movedDialog").addEventListener("close", (e) => {
  if (e.target.returnValue !== "never") return;
  try { localStorage.setItem(MOVED_KEY, "1"); } catch {}
});
let movedHidden = false;
try { movedHidden = !!localStorage.getItem(MOVED_KEY); } catch {}
if (!movedHidden) $("movedDialog").showModal();

const TIP_KEY = "experimental-letters:tip-seen";
try {
  if (!localStorage.getItem(TIP_KEY)) $("tip").hidden = false;
} catch {}
$("tipClose").addEventListener("click", () => {
  $("tip").hidden = true;
  try { localStorage.setItem(TIP_KEY, "1"); } catch {}
});

// Saves the open font, then opens `data` under `id` with a fresh history.
function switchTo(id, data) {
  persistNow();
  openFont(id, data);
}

// Shows `data` as the open font, without saving the one that was open.
function openFont(id, data) {
  clearTimeout(persistTimer);
  persistTimer = null;
  library.active = id;
  font = data;
  known = knownState(storage, library, font);
  if (known) setActive(storage, library);
  const entry = library.fonts.find((f) => f.id === id);
  lastSaved = entry?.updated ? new Date(entry.updated) : null;
  undoHistory.clear();
  lastTag = null;
  boldView = null;
  action = null;
  polyDraft = null;
  penDraft = null;
  testbar.clearPair();
  zoomBox = null;
  refreshAll();
}

function confirmAction({ title, message, ok }) {
  $("confirmTitle").textContent = title;
  $("confirmMessage").textContent = message;
  $("confirmOk").textContent = ok;
  const dialog = $("confirmDialog");
  return new Promise((resolve) => {
    dialog.onclose = () => resolve(dialog.returnValue === "ok");
    dialog.returnValue = "";
    dialog.showModal();
  });
}

$("newFont").addEventListener("click", () => {
  $("newFontName").value = "Nueva tipografía";
  $("newFontGrid").value = "free"; // the main grid; points and circles can be chosen here
  const dialog = $("newFontDialog");
  dialog.returnValue = "";
  dialog.onclose = () => {
    if (dialog.returnValue !== "create") return;
    const family = $("newFontName").value.trim() || "Nueva tipografía";
    switchTo(newId(), createBlankFont({ family, grid: $("newFontGrid").value }));
    goTo("editor");
    toast(`Nueva tipografía «${family}». La anterior quedó guardada en el inicio.`);
  };
  dialog.showModal();
  $("newFontName").select();
});

$("saveFont").addEventListener("click", () => {
  persistNow();
  if (!saveFailed) toast(`«${fontName(font)}» guardada en este navegador`);
});

$("duplicateFont").addEventListener("click", () => {
  const copy = normalizeFont(JSON.parse(JSON.stringify(font)));
  copy.meta.family = `${copy.meta.family} copia`;
  switchTo(newId(), copy);
  toast(`Ahora trabajas en «${fontName(font)}»; el original quedó guardado`);
});

// Deletes a saved font (the open one or any other) after asking.
async function removeFont(id) {
  const name = library.fonts.find((f) => f.id === id)?.name ?? fontName(font);
  const sure = await confirmAction({
    title: "Eliminar tipografía",
    message: `¿Eliminar «${name}» de este navegador? No se puede deshacer. Si quieres conservarla, descarga antes el .json.`,
    ok: "Eliminar",
  });
  if (!sure) return;
  deleteFont(storage, library, id);
  if (id === library.active) openNextFont();
  if (document.body.dataset.view === "home") {
    homeView.render();
    syncBackupNote();
  }
  toast(`Eliminada «${name}»`);
}
$("deleteFont").addEventListener("click", () => removeFont(library.active));

// Switches to a saved font; false when it can't be read.
function openSaved(id) {
  if (id === library.active) return true;
  const data = loadFont(storage, id);
  if (!data) { toast("No se pudo abrir esa tipografía."); return false; }
  switchTo(id, normalizeFont(data));
  return true;
}

// --- Home page and the way in and out of the editor ---
const homeView = initHome({
  grid: $("homeGrid"),
  empty: $("homeEmpty"),
  getLibrary: () => library,
  getFont: (id) => {
    if (id === library.active) return font;
    const data = loadFont(storage, id);
    try { return data ? normalizeFont(data) : null; } catch { return null; }
  },
  onOpen: (id) => { if (openSaved(id)) goTo("editor"); },
  onTry: (id) => { if (openSaved(id)) goTo("specimen"); },
  onDuplicate: (id) => {
    const data = id === library.active ? font : loadFont(storage, id);
    if (!data) { toast("No se pudo duplicar esa tipografía."); return; }
    const copy = normalizeFont(JSON.parse(JSON.stringify(data)));
    copy.meta.family = `${copy.meta.family} copia`;
    switchTo(newId(), copy);
    persistNow();
    homeView.render();
    toast(`«${fontName(copy)}» creada; el original sigue guardado`);
  },
  onDownload: (id) => {
    const data = id === library.active ? font : loadFont(storage, id);
    if (!data) { toast("No se pudo descargar esa tipografía."); return; }
    downloadProject(normalizeFont(JSON.parse(JSON.stringify(data))));
    if (library.fonts.length === 1) backedUp();
  },
  onDelete: removeFont,
});

function showView(view) {
  document.body.dataset.view = view;
  if (view !== "specimen") specimen.hide();
  if (view === "specimen") {
    persistNow();
    specimen.show();
    window.scrollTo(0, 0);
  } else if (view === "home") {
    persistNow();
    homeView.render();
    syncBackupNote();
    window.scrollTo(0, 0);
  } else {
    syncLibrary();
    render(null);
  }
}

// The view lives in the address (#editor, #pruebas) so reloading and the
// browser's back button keep their place.
const VIEW_HASH = { editor: "#editor", specimen: "#pruebas" };
const viewFromHash = () => Object.keys(VIEW_HASH).find((v) => VIEW_HASH[v] === location.hash) ?? "home";

function goTo(view) {
  const url = VIEW_HASH[view] ?? location.pathname + location.search;
  if (document.body.dataset.view !== view) history.pushState({ view }, "", url);
  showView(view);
}
addEventListener("popstate", () => showView(viewFromHash()));
for (const id of ["specimenBtn", "specimenMobile"]) $(id).addEventListener("click", () => goTo("specimen"));
$("specHome").addEventListener("click", () => goTo("home"));
$("specBack").addEventListener("click", () => goTo("editor"));
$("homeBtn").addEventListener("click", () => goTo("home"));
$("homeOpen").addEventListener("click", () => $("projectFile").click());
$("homeHelp").addEventListener("click", () => $("helpDialog").showModal());

initExport({ getFont: () => font, getGlyph: glyph, toast });
const specimen = initSpecimen({
  getFont: () => font,
  getLibrary: () => library,
  openFont: openSaved,
  toast,
});
initGuide({ getFont: () => font, isEmptyGlyph, selectGlyph });

buildMetricInputs();
buildRowInputs();
buildToolbar();
setTool(isFreeGrid() ? "pen" : "draw");
refreshAll();
showView(viewFromHash());
// The reference letter is drawn again once its variable font has loaded.
document.fonts?.load('400 100px "Roboto Flex"').then(() => render(null)).catch(() => {});
