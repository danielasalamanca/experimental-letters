// "Mis tipografías": several fonts saved in the browser.
//
// The index (which fonts exist and which one is open) and each font live in
// separate localStorage keys, so saving the open font only rewrites that
// font. `storage` is localStorage in the page and a stand-in in tests; every
// access is wrapped because storage can be unavailable or full.

const INDEX_KEY = "experimental-letters:library";
const FONT_PREFIX = "experimental-letters:font:";
const OLD_KEYS = ["experimental-letters:v2", "experimental-letters"]; // single-font versions

// "Regular" is the default style, so it's left out of the name.
const shownStyle = (style) => (style && style.trim().toLowerCase() !== "regular" ? style : "");

export const fontName = (font) =>
  [font.meta?.family, shownStyle(font.meta?.style)].filter((s) => s && s.trim()).join(" ") || "Sin nombre";

export const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

function read(storage, k) {
  try {
    const raw = storage.getItem(k);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

// Returns { index, data }: the library index and the raw data of the open
// font (null when there is none yet). Projects saved by earlier versions
// become the first font of the library.
export function openLibrary(storage) {
  let index = read(storage, INDEX_KEY);
  if (index?.fonts && index.active && read(storage, FONT_PREFIX + index.active)) {
    // Names saved by earlier versions ended in " Regular".
    for (const f of index.fonts) if (typeof f.name === "string") f.name = f.name.replace(/ Regular$/i, "") || f.name;
    return { index, data: read(storage, FONT_PREFIX + index.active) };
  }
  const old = OLD_KEYS.map((k) => read(storage, k)).find(Boolean) ?? null;
  index = { active: newId(), fonts: [] };
  return { index, data: old };
}

// Saves `font` as the open font. Returns false if the browser refused
// (e.g. storage full), so the caller can warn.
export function saveFont(storage, index, font) {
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

export const loadFont = (storage, id) => read(storage, FONT_PREFIX + id);

// --- Backups: every saved font in a single .json file ---
// rescate/index.html writes this same format.
const BACKUP_FORMAT = "experimental-letters-backup";

const isProject = (data) => data?.format === "experimental-letters" || Array.isArray(data?.filled);

// `openFont` is the one in memory, which may be newer than the saved copy
// (e.g. when storage is full).
export function createBackup(storage, index, openFont) {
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
  index.fonts = index.fonts.filter((f) => f.id !== id);
  try {
    storage.removeItem(FONT_PREFIX + id);
    storage.setItem(INDEX_KEY, JSON.stringify(index));
  } catch {}
}
