// "Pruebas": a page apart from the editor to try the font as it will be
// installed, in the manner of Dinamo's Font Gauntlet. The variable .ttf is
// built in the browser and set with CSS, so spacing, kerning, weights and
// alternates are the exported file's, not the editor's drawing. The editor
// passes in what it owns (see initSpecimen).

import { alternateOf, codepoint } from "./charset.js";
import { charUnicodes } from "./model.js";
import { normalizeAxis, weightName } from "./masters.js";
import { exportableChars } from "./preflight.js";
import { fontName } from "./library.js";
import { baseName, downloadBlob } from "./export.js";

const $ = (id) => document.getElementById(id);

const SETTINGS_KEY = "experimental-letters:specimen";

const PARAGRAPH = "Una tipografía se prueba leyendo. En un párrafo se ve el color de la mancha, "
  + "si el espaciado respira y qué letras saltan a la vista porque pesan más o menos que sus vecinas. "
  + "El veloz murciélago hindú comía feliz cardillo y kiwi, mientras la cigüeña tocaba el saxofón "
  + "detrás del palenque de paja. En 1984 había 27 pingüinos, 350 ñandúes y 6 zorros.";

const SAMPLES = {
  title: "Hamburgefonstiv",
  pangram: "El veloz murciélago hindú comía feliz cardillo y kiwi. La cigüeña tocaba el saxofón detrás del palenque de paja.",
  paragraph: PARAGRAPH,
  waterfall: "Hamburgefonstiv 0123456789 AVATAR niño",
};
// Size and line height each sample starts with.
const START = { title: [160, 0.95], pangram: [72, 1.1], paragraph: [20, 1.35], waterfall: [72, 1.1], glyphs: [52, 1.2] };
const WATERFALL = [144, 112, 84, 64, 48, 36, 28, 22, 18, 14, 12, 10];

// Wires the page. `getFont()` gives the open font, `getLibrary()` the saved
// ones and `openFont(id)` switches to another. Returns show (builds the font
// and draws) and hide.
export function initSpecimen({ getFont, getLibrary, openFont, toast }) {
  const state = { mode: "title", size: 160, leading: 0.95, tracking: 0, weight: null, center: false, caps: false, kern: true, alts: new Set(), ink: "#111111", paper: "#f3f2ee" };
  const texts = { ...SAMPLES };
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY));
    for (const key of ["mode", "size", "leading", "tracking", "center", "caps", "kern", "ink", "paper"]) {
      if (typeof saved?.[key] === typeof state[key]) state[key] = saved[key];
    }
    if (!START[state.mode]) state.mode = "title";
  } catch {}

  let face = null; // the FontFace in use
  let family = ""; // its CSS name
  let buffer = null; // the .ttf it was built from
  let chars = []; // the glyph keys in it
  let builds = 0;
  let animation = 0;

  const save = () => {
    const { weight, alts, ...kept } = state;
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(kept)); } catch {}
  };

  const stage = $("specStage"), sample = $("specSample"), status = $("specStatus");

  const drawn = () => chars.some((c) => c !== " ");

  // Characters of the texts on screen that the font doesn't have: the
  // browser sets them in another typeface, so they are named.
  function missing() {
    if (state.mode === "glyphs") return [];
    const font = getFont();
    const have = new Set(chars.flatMap((c) => charUnicodes(font, c)));
    const text = state.caps ? texts[state.mode].toUpperCase() : texts[state.mode];
    return [...new Set([...text].filter((c) => c.trim() && !have.has(c.codePointAt(0))))];
  }

  function syncStatus() {
    if (!family) return;
    const lacking = missing();
    status.textContent = !drawn() ? "Esta tipografía todavía no tiene letras dibujadas."
      : lacking.length ? `Sin dibujar (se ven en otra letra): ${lacking.slice(0, 40).join(" ")}${lacking.length > 40 ? " …" : ""}` : "";
  }

  const features = () => [`"kern" ${state.kern ? 1 : 0}`, ...[...state.alts].map((n) => `"ss${String(n).padStart(2, "0")}" 1`)].join(", ");

  // Everything that changes without rebuilding the sample.
  function applyStyle() {
    stage.style.background = state.paper;
    stage.style.color = state.ink;
    const s = sample.style;
    s.fontFamily = family ? `"${family}", var(--sans)` : "";
    s.fontKerning = state.kern ? "normal" : "none";
    s.fontFeatureSettings = features();
    s.fontVariationSettings = `"wght" ${state.weight}`;
    s.letterSpacing = `${state.tracking / 1000}em`;
    s.lineHeight = state.leading;
    s.textAlign = state.center ? "center" : "left";
    s.textTransform = state.caps ? "uppercase" : "none";
    sample.querySelectorAll(".spec-size").forEach((n) => { n.style.fontSize = `${state.size}px`; });
    $("specSizeOut").textContent = state.size;
    $("specTrackingOut").textContent = state.tracking;
    $("specLeadingOut").textContent = state.leading.toFixed(2);
    $("specWeightOut").textContent = Math.round(state.weight ?? 400);
    $("specWeight").title = weightName(Math.round(state.weight ?? 400));
    $("specCenter").setAttribute("aria-pressed", String(state.center));
    $("specCaps").setAttribute("aria-pressed", String(state.caps));
    $("specKern").setAttribute("aria-pressed", String(state.kern));
  }

  function syncControls() {
    $("specSize").value = state.size;
    $("specTracking").value = state.tracking;
    $("specLeading").value = state.leading;
    $("specInk").value = state.ink;
    $("specPaper").value = state.paper;
    $("specSize").disabled = state.mode === "waterfall" || state.mode === "glyphs";
    for (const b of $("specModes").children) b.setAttribute("aria-pressed", String(b.dataset.mode === state.mode));
  }

  function editable(className) {
    const node = document.createElement("div");
    node.className = `spec-text ${className}`;
    node.contentEditable = "plaintext-only";
    node.spellcheck = false;
    node.setAttribute("role", "textbox");
    node.setAttribute("aria-label", "Texto de prueba");
    node.textContent = texts[state.mode];
    node.addEventListener("input", () => {
      texts[state.mode] = node.innerText;
      // The other rows of the cascade follow the one being written.
      sample.querySelectorAll(".spec-text").forEach((n) => { if (n !== node) n.textContent = texts[state.mode]; });
      syncStatus();
    });
    return node;
  }

  function glyphCard(char) {
    const font = getFont();
    const alt = alternateOf(char);
    const code = charUnicodes(font, alt ? alt.base : char)[0];
    const card = document.createElement("div");
    card.className = "spec-glyph";
    const big = document.createElement("b");
    big.textContent = code === undefined ? "" : String.fromCodePoint(code);
    if (alt) big.style.fontFeatureSettings = `"ss${String(alt.n).padStart(2, "0")}" 1`;
    const small = document.createElement("small");
    small.textContent = alt ? `${alt.base} · alt. ${alt.n}` : codepoint(char);
    card.append(big, small);
    return card;
  }

  function renderSample() {
    if (state.mode === "glyphs") {
      const grid = document.createElement("div");
      grid.className = "spec-glyphs";
      const font = getFont();
      grid.append(...chars.filter((c) => c !== " " && charUnicodes(font, alternateOf(c)?.base ?? c).length).map(glyphCard));
      sample.replaceChildren(grid);
    } else if (state.mode === "waterfall") {
      sample.replaceChildren(...WATERFALL.map((size) => {
        const row = document.createElement("div");
        row.className = "spec-row";
        const label = document.createElement("span");
        label.textContent = `${size}px`;
        const text = editable("");
        text.style.fontSize = `${size}px`;
        row.append(label, text);
        return row;
      }));
    } else {
      sample.replaceChildren(editable(state.mode === "paragraph" ? "spec-size spec-columns" : "spec-size"));
    }
    applyStyle();
    syncStatus();
  }

  // One button for each stylistic set the font offers (ss01 = alternate 1).
  function syncAlternates() {
    const numbers = [...new Set(chars.map((c) => alternateOf(c)?.n).filter((n) => n >= 1 && n <= 20))].sort((a, b) => a - b);
    for (const n of state.alts) if (!numbers.includes(n)) state.alts.delete(n);
    $("specAltBlock").hidden = !numbers.length;
    $("specAlts").replaceChildren(...numbers.map((n) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "ghost small";
      b.textContent = `ss${String(n).padStart(2, "0")}`;
      b.title = chars.filter((c) => alternateOf(c)?.n === n).map((c) => alternateOf(c).base).join(" ");
      b.setAttribute("aria-pressed", String(state.alts.has(n)));
      b.addEventListener("click", () => {
        state.alts.has(n) ? state.alts.delete(n) : state.alts.add(n);
        b.setAttribute("aria-pressed", String(state.alts.has(n)));
        applyStyle();
      });
      return b;
    }));
  }

  function syncFontList() {
    const { fonts, active } = getLibrary();
    $("specFont").replaceChildren(...fonts.map((f) => new Option(f.name, f.id)));
    if (!fonts.some((f) => f.id === active)) $("specFont").add(new Option(fontName(getFont()), active));
    $("specFont").value = active;
  }

  function unload() {
    if (face) document.fonts.delete(face);
    face = null;
    family = "";
    buffer = null;
    chars = [];
  }

  // Builds the .ttf from the open font and loads it into the page.
  async function show() {
    const build = ++builds;
    stop();
    syncFontList();
    syncControls();
    unload();
    sample.replaceChildren();
    applyStyle();
    status.textContent = "Generando la fuente…";
    $("specDownload").disabled = true;
    try {
      const { buildVariableTtf } = await import("./variable.js");
      // Building fills in spacing and masters: a copy leaves the open font alone.
      const font = structuredClone(getFont());
      const axis = normalizeAxis(font.axis);
      const data = await buildVariableTtf(font);
      const name = `prueba-${build}`;
      const loaded = await new FontFace(name, data, { weight: `${axis.min} ${axis.max}` }).load();
      if (build !== builds) return; // a newer build is on its way
      document.fonts.add(loaded);
      face = loaded;
      family = name;
      buffer = data;
      chars = exportableChars(font);
      const slider = $("specWeight");
      slider.min = axis.min;
      slider.max = axis.max;
      state.weight = Math.min(axis.max, Math.max(axis.min, state.weight ?? axis.min));
      slider.value = state.weight;
      $("specDownload").disabled = !drawn();
      syncAlternates();
      renderSample();
    } catch (err) {
      if (build !== builds) return;
      console.error(err);
      status.textContent = `No se pudo generar la fuente: ${err.message}`;
    }
  }

  function stop() {
    cancelAnimationFrame(animation);
    animation = 0;
    $("specAnimate").setAttribute("aria-pressed", "false");
  }

  function hide() {
    builds++;
    stop();
  }

  $("specAnimate").addEventListener("click", () => {
    if (animation) return stop();
    if (!family) return;
    const slider = $("specWeight");
    const min = +slider.min, max = +slider.max;
    const start = performance.now() - Math.acos(1 - 2 * ((state.weight - min) / (max - min || 1))) * 600;
    const step = (now) => {
      state.weight = min + (max - min) * (0.5 - 0.5 * Math.cos((now - start) / 600));
      slider.value = state.weight;
      applyStyle();
      animation = requestAnimationFrame(step);
    };
    animation = requestAnimationFrame(step);
    $("specAnimate").setAttribute("aria-pressed", "true");
  });

  for (const [id, key] of [["specSize", "size"], ["specWeight", "weight"], ["specTracking", "tracking"], ["specLeading", "leading"]]) {
    $(id).addEventListener("input", (e) => {
      if (key === "weight") stop();
      state[key] = +e.target.value;
      applyStyle();
      save();
    });
  }
  for (const [id, key] of [["specCenter", "center"], ["specCaps", "caps"], ["specKern", "kern"]]) {
    $(id).addEventListener("click", () => {
      state[key] = !state[key];
      applyStyle();
      syncStatus();
      save();
    });
  }
  for (const [id, key] of [["specInk", "ink"], ["specPaper", "paper"]]) {
    $(id).addEventListener("input", (e) => {
      state[key] = e.target.value;
      applyStyle();
      save();
    });
  }
  $("specSwap").addEventListener("click", () => {
    [state.ink, state.paper] = [state.paper, state.ink];
    syncControls();
    applyStyle();
    save();
  });
  $("specModes").addEventListener("click", (e) => {
    const mode = e.target.closest("button")?.dataset.mode;
    if (!mode) return;
    state.mode = mode;
    [state.size, state.leading] = START[mode];
    syncControls();
    if (family) renderSample();
    stage.scrollTop = 0;
    save();
  });
  $("specFont").addEventListener("change", (e) => {
    if (openFont(e.target.value)) show();
    else syncFontList();
  });
  $("specDownload").addEventListener("click", () => {
    if (!buffer) return;
    downloadBlob(new Blob([buffer], { type: "font/ttf" }), `${baseName(getFont(), false)}-Variable.ttf`);
    toast("Fuente variable descargada.");
  });

  return { show, hide };
}
