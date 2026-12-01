// "Mis tipografías": several fonts saved in the browser.
//
// The index (which fonts exist and which one is open) and each font live in
// separate localStorage keys, so saving the open font only rewrites that
// font. `storage` is localStorage in the page and a stand-in in tests; every
// access is wrapped because storage can be unavailable or full.
//
// Several tabs share that storage, so nothing held in memory is written over
// it blindly: the index is read again before every change, and the open font
// goes through syncFont, which never overwrites what another tab saved.

const INDEX_KEY = "experimental-letters:library";
const FONT_PREFIX = "experimental-letters:font:";
const OLD_KEYS = ["experimental-letters:v2", "experimental-letters"]; // single-font versions

// "Regular" is the default style, so it's left out of the name.
const shownStyle = (style) => (style && style.trim().toLowerCase() !== "regular" ? style : "");

export const fontName = (font) =>
  [font.meta?.family, shownStyle(font.meta?.style)].filter((s) => s && s.trim()).join(" ") || "Sin nombre";

export const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

function readText(storage, k) {
  try {
    return storage.getItem(k);
  } catch {
    return null;
  }
}

function read(storage, k) {
  try {
    const raw = storage.getItem(k);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

// Brings the list of fonts up to date with what is saved: another tab may have
// added or deleted some. Which font is open stays this tab's own.
export function refreshIndex(storage, index) {
  const stored = read(storage, INDEX_KEY);
  if (Array.isArray(stored?.fonts)) index.fonts = stored.fonts;
}

// True if `key` is where the open font is saved (for "storage" events).
export const isOpenFontKey = (index, key) => key === FONT_PREFIX + index.active;
export const isLibraryKey = (key) => key === INDEX_KEY || !!key?.startsWith(FONT_PREFIX);

// Returns { index, data }: the library index and the raw data of the open
// font (null when there is none yet). Projects saved by earlier versions
// become the first font of the library.
export function openLibrary(storage) {
  let index = read(storage, INDEX_KEY);
  if (index?.fonts) {
    // The font that was open or, if it's gone, another one of the list.
    for (const id of [index.active, ...index.fonts.map((f) => f.id)]) {
      const data = id ? read(storage, FONT_PREFIX + id) : null;
      if (!data) continue;
      index.active = id;
      // Names saved by earlier versions ended in " Regular".
      for (const f of index.fonts) if (typeof f.name === "string") f.name = f.name.replace(/ Regular$/i, "") || f.name;
      return { index, data };
    }
  }
  const old = OLD_KEYS.map((k) => read(storage, k)).find(Boolean) ?? null;
  // The list is kept even if none of its fonts can be read.
  index = { active: newId(), fonts: index?.fonts ?? [] };
  return { index, data: old };
}

// Saves `font` as the open font. Returns false if the browser refused
// (e.g. storage full), so the caller can warn.
export function saveFont(storage, index, font) {
  refreshIndex(storage, index);
  const entry = { id: index.active, name: fontName(font), updated: Date.now() };
  index.fonts = [entry, ...index.fonts.filter((f) => f.id !== index.active)];
  try {
    storage.setItem(FONT_PREFIX + index.active, JSON.stringify(font));
    storage.setItem(INDEX_KEY, JSON.stringify(index));
    return true;
  } catch {
    return false;
  }
}

// Remembers which saved font is open, to open it again next time.
export function setActive(storage, index) {
  refreshIndex(storage, index);
  if (!index.fonts.some((f) => f.id === index.active)) return;
  try { storage.setItem(INDEX_KEY, JSON.stringify(index)); } catch {}
}

// What a tab knows about its open font: the saved text it last read or wrote,
// and its own copy at that moment. Null for a font that isn't saved yet.
export function knownState(storage, index, font) {
  const stored = readText(storage, FONT_PREFIX + index.active);
  return stored === null ? null : { stored, mine: JSON.stringify(font) };
}

// Saves the open font if this tab changed it, without overwriting what another
// tab did meanwhile. `known` comes from knownState or from the previous call.
// Returns { status, known }:
//   "saved"     this tab's changes were written
//   "unchanged" there was nothing to write
//   "outdated"  only another tab changed the font: load it again
//   "removed"   another tab deleted it, and this one had no changes
//   "copied"    both changed it (or this one changed a deleted font), so this
//               tab's version was saved apart: `font` and `index.active` are
//               now those of the new copy
//   "failed"    the browser refused to save
export function syncFont(storage, index, font, known) {
  let status = "saved";
  if (known) {
    const stored = readText(storage, FONT_PREFIX + index.active);
    const mine = JSON.stringify(font);
    const changedHere = mine !== known.mine;
    if (stored === mine) return { status: "unchanged", known: { stored, mine } };
    if (stored !== known.stored) {
      if (!changedHere) return { status: stored === null ? "removed" : "outdated", known };
      index.active = newId();
      font.meta = { ...font.meta, family: `${font.meta?.family?.trim() || "Sin nombre"} (copia)` };
      status = "copied";
    } else if (!changedHere) {
      return { status: "unchanged", known };
    }
  }
  if (!saveFont(storage, index, font)) return { status: "failed", known: status === "copied" ? null : known };
  return { status, known: knownState(storage, index, font) };
}

// --- Backup reminder ---
const REMIND_AFTER = 3 * 24 * 60 * 60 * 1000;

// True when there is work newer than the last backup (`lastBackup`, a time or
// null) and that backup is old or was never made.
export function needsBackup(fonts, lastBackup, now = Date.now()) {
  if (!fonts.some((f) => (f.updated ?? 0) > (lastBackup ?? 0))) return false;
  return !lastBackup || now - lastBackup > REMIND_AFTER;
}

export const loadFont = (storage, id) => read(storage, FONT_PREFIX + id);

// --- Backups: every saved font in a single .json file ---
// rescate/index.html writes this same format.
const BACKUP_FORMAT = "experimental-letters-backup";

const isProject = (data) => data?.format === "experimental-letters" || Array.isArray(data?.filled);

// `openFont` is the one in memory, which may be newer than the saved copy
// (e.g. when storage is full).
export function createBackup(storage, index, openFont) {
  refreshIndex(storage, index);
  const fonts = index.fonts.flatMap(({ id, updated }) => {
    const font = id === index.active ? openFont : loadFont(storage, id);
    return font ? [{ updated, font }] : [];
  });
  if (openFont && !index.fonts.some((f) => f.id === index.active)) fonts.unshift({ updated: Date.now(), font: openFont });
  return { format: BACKUP_FORMAT, exported: new Date().toISOString(), fonts };
}

// The fonts in an opened .json file, as [{ font, updated }]: all of a
// backup's, or the single one of a project file. Empty if it's neither.
export function fontsInFile(data) {
  const list = data?.format === BACKUP_FORMAT ? data.fonts : [{ font: data }];
  return Array.isArray(list) ? list.filter((item) => isProject(item?.font)) : [];
}

// Adds fonts to the library as new ones, leaving the open one as it is.
// Returns how many fit in storage.
export function addFonts(storage, index, items) {
  refreshIndex(storage, index);
  let added = 0;
  for (const { font, updated } of items) {
    const id = newId();
    const fonts = [...index.fonts, { id, name: fontName(font), updated: updated ?? Date.now() }];
    try {
      storage.setItem(FONT_PREFIX + id, JSON.stringify(font));
      storage.setItem(INDEX_KEY, JSON.stringify({ ...index, fonts }));
    } catch {
      try { storage.removeItem(FONT_PREFIX + id); } catch {}
      break;
    }
    index.fonts = fonts;
    added++;
  }
  return added;
}

export function deleteFont(storage, index, id) {
  refreshIndex(storage, index);
  index.fonts = index.fonts.filter((f) => f.id !== id);
  try {
    storage.removeItem(FONT_PREFIX + id);
    storage.setItem(INDEX_KEY, JSON.stringify(index));
  } catch {}
}
