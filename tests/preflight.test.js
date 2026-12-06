import { test } from "node:test";
import assert from "node:assert/strict";
import * as opentype from "../js/vendor/opentype.min.js";
import { buildOtf } from "../js/otf.js";
import { buildVariableTtf } from "../js/variable.js";
import { createBlankFont } from "../js/model.js";
import { preflight, inkState, exportableChars } from "../js/preflight.js";
import { verticalExtent } from "../js/shapes.js";
import { fillAll } from "./fill.js";

function drawn(...keys) {
  const font = createBlankFont({ family: "Prueba", grid: "squares" });
  font.meta.designer = "Alguien";
  for (const k of keys) font.glyphs[k].cells = ["0,0", "0,1"];
  return font;
}

test("blank letters are left out of the font, so apps show a fallback", async () => {
  const font = drawn("a", "n");
  assert.deepEqual(exportableChars(font).sort(), [" ", "a", "n"]);
  for (const build of [buildOtf, buildVariableTtf]) {
    const otf = opentype.parse(await build(font));
    assert.equal(otf.glyphs.length, 4); // .notdef, space, a, n
    assert.equal(otf.charToGlyph("b").index, 0, "b falls back to .notdef");
    assert.ok(otf.charToGlyph("a").index > 0);
    assert.ok(otf.charToGlyph(" ").index > 0);
  }
});

test("an accented letter missing a part is incomplete, not exported half done", async () => {
  const font = drawn("a");
  assert.deepEqual(inkState(font, "á"), { status: "incomplete", missing: ["´"] });
  assert.equal(inkState(font, "é").status, "empty");
  assert.equal(opentype.parse(await buildOtf(font)).charToGlyph("á").index, 0);
  font.glyphs["´"].cells = ["0,10"];
  assert.equal(inkState(font, "á").status, "ok");
  assert.ok(opentype.parse(await buildOtf(font)).charToGlyph("á").index > 0);
});

test("a drawing entirely outside the letter's columns counts as blank", () => {
  const font = drawn();
  font.glyphs.a.cells = ["30,0"];
  assert.equal(inkState(font, "a").status, "empty");
});

test("the preflight lists what is worth checking", () => {
  const ids = (font, options) => preflight(font, options).issues.map((i) => i.id);
  assert.equal(preflight(createBlankFont()).ready, false);
  assert.deepEqual(ids(fillAll(drawn())), []);
  const font = drawn("a");
  assert.deepEqual(ids(font), ["incomplete", "empty"]);
  font.glyphs.a.cells.push("0,20");
  font.meta.designer = "";
  const report = preflight(font);
  assert.equal(report.ready, true);
  assert.deepEqual(report.issues.map((i) => i.id), ["incomplete", "empty", "outside", "meta"]);
  assert.match(report.issues[2].detail, /^a\./);
});

test("the vertical extent follows the curve, not its handles", () => {
  const contour = [
    { type: "M", x: 0, y: 0 },
    { type: "C", x1: 0, y1: 4, x2: 4, y2: 4, x: 4, y: 0 },
    { type: "Z" },
  ];
  assert.deepEqual(verticalExtent([contour]), [0, 3]);
  assert.equal(verticalExtent([]), null);
});

test("the tall-ink warning lists letters, not the case marks that make them tall", () => {
  const font = drawn("A");
  font.glyphs["´"].cells = ["0,10"];
  const outside = preflight(font).issues.find((i) => i.id === "outside");
  assert.match(outside.detail, /^Á\./);
  assert.doesNotMatch(outside.detail, /case/);
  assert.match(outside.title, /^1 letra pasa/);
});

test("inkBox gives the box around the ink, curves included", async () => {
  const { inkBox } = await import("../js/shapes.js");
  const square = [{ type: "M", x: 1, y: 2 }, { type: "L", x: 4, y: 2 }, { type: "L", x: 4, y: 6 }, { type: "L", x: 1, y: 6 }, { type: "Z" }];
  assert.deepEqual(inkBox([square]), { x0: 1, y0: 2, x1: 4, y1: 6 });
  assert.equal(inkBox([]), null);
  // A curve that bulges past its end points: the box follows the curve, not the handles.
  const arc = [{ type: "M", x: 0, y: 0 }, { type: "C", x1: 0, y1: 4, x2: 4, y2: 4, x: 4, y: 0 }, { type: "Z" }];
  const box = inkBox([arc]);
  assert.equal(box.y1, 3);
  assert.equal(box.x1, 4);
});
