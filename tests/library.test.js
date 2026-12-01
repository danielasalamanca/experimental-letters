import { test } from "node:test";
import assert from "node:assert/strict";
import {
  openLibrary, saveFont, loadFont, deleteFont, fontName, newId, createBackup, fontsInFile, addFonts,
  knownState, syncFont, setActive, needsBackup,
} from "../js/library.js";
import { normalizeFont, createBlankFont } from "../js/model.js";

const memory = (initial = {}) => {
  const m = new Map(Object.entries(initial));
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m };
};

test("a project from the single-font version becomes the first font", () => {
  const old = normalizeFont(null);
  old.meta.family = "Mi Grilla";
  const storage = memory({ "experimental-letters:v2": JSON.stringify(old) });
  const { index, data } = openLibrary(storage);
  assert.equal(data.meta.family, "Mi Grilla");
  assert.ok(saveFont(storage, index, normalizeFont(data)));
  const again = openLibrary(storage);
  assert.equal(again.index.fonts.length, 1);
  assert.equal(again.index.fonts[0].name, "Mi Grilla");
  assert.equal(again.data.meta.family, "Mi Grilla");
});

test("several fonts are kept separately and the open one is remembered", () => {
  const storage = memory();
  const { index } = openLibrary(storage);
  const first = createBlankFont({ family: "Uno" });
  saveFont(storage, index, first);
  const firstId = index.active;
  index.active = newId();
  const second = createBlankFont({ family: "Dos", grid: "squares" });
  second.glyphs.a.cells = ["0,0"];
  saveFont(storage, index, second);

  assert.equal(index.fonts.length, 2);
  assert.equal(loadFont(storage, firstId).meta.family, "Uno");
  const reopened = openLibrary(storage);
  assert.equal(reopened.data.meta.family, "Dos");
  assert.equal(reopened.data.grid, "squares");
  assert.deepEqual(reopened.data.glyphs.a.cells, ["0,0"]);
});

test("deleting a font removes it and its data", () => {
  const storage = memory();
  const { index } = openLibrary(storage);
  saveFont(storage, index, createBlankFont({ family: "Borrar" }));
  const id = index.active;
  deleteFont(storage, index, id);
  assert.equal(index.fonts.length, 0);
  assert.equal(loadFont(storage, id), null);
});

test("a full browser storage is reported, not thrown", () => {
  const storage = { getItem: () => null, setItem: () => { throw new Error("QuotaExceededError"); }, removeItem: () => {} };
  const { index } = openLibrary(storage);
  assert.equal(saveFont(storage, index, createBlankFont()), false);
});

test("blank fonts have no drawing and a name", () => {
  const font = createBlankFont({ family: "Nueva", grid: "squares" });
  assert.equal(font.glyphs.a.cells.length, 0);
  assert.equal(font.grid, "squares");
  assert.equal(fontName(font), "Nueva");
  font.meta.style = "Bold";
  assert.equal(fontName(font), "Nueva Bold");
  assert.ok(font.glyphs["á"].components.length === 2);
});

test("a backup brings every font back into another browser", () => {
  const storage = memory();
  const { index } = openLibrary(storage);
  saveFont(storage, index, createBlankFont({ family: "Uno" }));
  index.active = newId();
  const second = createBlankFont({ family: "Dos" });
  saveFont(storage, index, second);

  const file = JSON.parse(JSON.stringify(createBackup(storage, index, second)));
  const other = memory();
  const { index: target } = openLibrary(other);
  const found = fontsInFile(file);
  assert.equal(addFonts(other, target, found), 2);
  assert.deepEqual(target.fonts.map((f) => f.name).sort(), ["Dos", "Uno"]);
  assert.deepEqual(target.fonts.map((f) => loadFont(other, f.id).meta.family).sort(), ["Dos", "Uno"]);
});

test("a project file counts as one font; other files as none", () => {
  const font = createBlankFont();
  assert.equal(fontsInFile(font)[0].font, font);
  assert.deepEqual(fontsInFile({ hello: 1 }), []);
  assert.deepEqual(fontsInFile(null), []);
  assert.deepEqual(fontsInFile({ format: "experimental-letters-backup" }), []);
});

test("restoring stops when storage is full and keeps the index consistent", () => {
  const storage = memory();
  const { index } = openLibrary(storage);
  const set = storage.setItem;
  let writes = 0;
  storage.setItem = (k, v) => { if (++writes > 2) throw new Error("QuotaExceededError"); set(k, v); };
  const items = [{ font: createBlankFont({ family: "Cabe" }) }, { font: createBlankFont({ family: "No" }) }];
  assert.equal(addFonts(storage, index, items), 1);
  assert.deepEqual(index.fonts.map((f) => f.name), ["Cabe"]);
  assert.equal(storage.m.size, 2);
});

// A tab: its own list, font and knowledge of what is saved.
function tab(storage, family) {
  const { index, data } = openLibrary(storage);
  const t = { index, font: data ? normalizeFont(data) : createBlankFont({ family }) };
  t.known = data ? knownState(storage, index, t.font) : null;
  t.sync = () => { const r = syncFont(storage, t.index, t.font, t.known); t.known = r.known; return r.status; };
  return t;
}
const names = (storage) => openLibrary(storage).index.fonts.map((f) => f.name).sort();

test("saving in one tab keeps the fonts created in another", () => {
  const storage = memory();
  const a = tab(storage, "Primera");
  a.sync();
  const b = tab(storage);
  b.index.active = newId();
  b.font = createBlankFont({ family: "Segunda" });
  b.known = null;
  assert.equal(b.sync(), "saved");
  a.font.glyphs.a.cells = ["0,0"];
  assert.equal(a.sync(), "saved");
  assert.deepEqual(names(storage), ["Primera", "Segunda"]);
});

test("a tab with nothing new never overwrites what another saved", () => {
  const storage = memory();
  const a = tab(storage, "Fuente");
  a.sync();
  const b = tab(storage);
  assert.equal(b.sync(), "unchanged");
  a.font.glyphs.a.cells = ["0,0"];
  a.sync();
  assert.equal(b.sync(), "outdated");
  assert.deepEqual(loadFont(storage, a.index.active).glyphs.a.cells, ["0,0"]);
});

test("changes made in two tabs at once are both kept", () => {
  const storage = memory();
  const a = tab(storage, "Fuente");
  a.sync();
  const b = tab(storage);
  const id = a.index.active;
  a.font.glyphs.a.cells = ["0,0"];
  b.font.glyphs.b.cells = ["1,1"];
  a.sync();
  assert.equal(b.sync(), "copied");
  assert.notEqual(b.index.active, id);
  assert.deepEqual(loadFont(storage, id).glyphs.a.cells, ["0,0"]);
  assert.deepEqual(loadFont(storage, b.index.active).glyphs.b.cells, ["1,1"]);
  assert.deepEqual(names(storage), ["Fuente", "Fuente (copia)"]);
  assert.equal(b.sync(), "unchanged");
});

test("a font deleted in another tab stays deleted, unless there is new work in it", () => {
  const storage = memory();
  const a = tab(storage, "Fuente");
  a.sync();
  const b = tab(storage);
  const c = tab(storage);
  deleteFont(storage, a.index, a.index.active);
  assert.equal(b.sync(), "removed");
  assert.deepEqual(names(storage), []);
  c.font.glyphs.a.cells = ["0,0"];
  assert.equal(c.sync(), "copied");
  assert.deepEqual(names(storage), ["Fuente (copia)"]);
});

test("another tab's deletions and additions survive delete, restore and backup", () => {
  const storage = memory();
  const a = tab(storage, "Uno");
  a.sync();
  const b = tab(storage);
  assert.equal(addFonts(storage, b.index, [{ font: createBlankFont({ family: "Dos" }) }]), 1);
  assert.equal(createBackup(storage, a.index, a.font).fonts.length, 2);
  deleteFont(storage, a.index, a.index.active);
  assert.equal(addFonts(storage, b.index, [{ font: createBlankFont({ family: "Tres" }) }]), 1);
  assert.deepEqual(names(storage), ["Dos", "Tres"]);
});

test("if the open font is gone, the others are still listed and one opens", () => {
  const storage = memory();
  const { index } = openLibrary(storage);
  saveFont(storage, index, createBlankFont({ family: "Queda" }));
  const kept = index.active;
  index.active = newId();
  saveFont(storage, index, createBlankFont({ family: "Rota" }));
  storage.setItem(`experimental-letters:font:${index.active}`, "{roto");
  const again = openLibrary(storage);
  assert.equal(again.index.active, kept);
  assert.equal(again.data.meta.family, "Queda");
  assert.equal(again.index.fonts.length, 2);
});

test("the open font is remembered without saving it again", () => {
  const storage = memory();
  const { index } = openLibrary(storage);
  saveFont(storage, index, createBlankFont({ family: "Uno" }));
  const first = index.active;
  index.active = newId();
  saveFont(storage, index, createBlankFont({ family: "Dos" }));
  index.active = first;
  setActive(storage, index);
  assert.equal(openLibrary(storage).data.meta.family, "Uno");
});

test("a backup is suggested for newer work, at most every few days", () => {
  const day = 24 * 60 * 60 * 1000, now = 100 * day;
  assert.equal(needsBackup([], null, now), false);
  assert.equal(needsBackup([{ updated: now }], null, now), true);
  assert.equal(needsBackup([{ updated: now }], now - day, now), false);
  assert.equal(needsBackup([{ updated: now }], now - 4 * day, now), true);
  assert.equal(needsBackup([{ updated: now - 5 * day }], now - 4 * day, now), false);
});
