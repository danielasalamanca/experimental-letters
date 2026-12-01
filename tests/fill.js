// Gives every glyph without a drawing (or components) one square in the
// corner, so it goes into the exported font: blank glyphs are left out.
export function fillAll(font) {
  for (const [key, g] of Object.entries(font.glyphs)) {
    if (key !== " " && !g.cells.length && !g.pieces.length && !g.outline && !g.components.length) g.cells = ["0,0"];
  }
  return font;
}
