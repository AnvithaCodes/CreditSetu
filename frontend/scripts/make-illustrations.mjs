/**
 * Draws CreditSetu's illustration set as vector art and writes it to public/illustrations/.
 *
 * Every picture is original, drawn here from shapes and gradients (no third-party material).
 * Rasters are rendered to WebP by headless Chromium; the arch and the logo stay SVG.
 *
 *   node scripts/make-illustrations.mjs            # all files
 *   node scripts/make-illustrations.mjs hero/      # only paths that contain "hero/"
 *
 * Set CHROME_PATH to use an installed Chrome instead of Playwright's Chromium. To replace a
 * drawing with commissioned or generated art, save the new file over the same path and update
 * assets/LICENSES.md; no code changes (src/brand/illustrations.ts is the manifest).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "illustrations");

/* ------------------------------------------------------------------ helpers */

const svg = (w, h, body, defs = "") =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><defs>${defs}</defs>${body}</svg>`;

const grad = (id, stops, x1 = 0, y1 = 0, x2 = 0, y2 = 1) =>
  `<linearGradient id="${id}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}">${stops
    .map(([o, c, a = 1]) => `<stop offset="${o}" stop-color="${c}" stop-opacity="${a}"/>`)
    .join("")}</linearGradient>`;

const glow = (id, color, inner = 1) =>
  `<radialGradient id="${id}"><stop offset="0" stop-color="${color}" stop-opacity="${inner}"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></radialGradient>`;

const rect = (x, y, w, h, fill, r = 0, extra = "") =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" ${extra}/>`;
const circle = (cx, cy, r, fill, extra = "") => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" ${extra}/>`;
const ellipse = (cx, cy, rx, ry, fill, extra = "") =>
  `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="${fill}" ${extra}/>`;
const path = (d, fill, extra = "") => `<path d="${d}" fill="${fill}" ${extra}/>`;
const line = (d, stroke, width, extra = "") =>
  `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" ${extra}/>`;

/** Seeded, so a rebuild draws the same leaves and stars. */
function random(seed) {
  let s = seed;
  return () => {
    s = (s * 48271) % 2147483647;
    return s / 2147483647;
  };
}

const C = {
  violet: "#6A4BF0",
  violetDeep: "#3E2AAE",
  violetLight: "#A996FF",
  lavender: "#ECE7FF",
  indigo: "#2A2270",
  navy: "#131736",
  saffron: "#F5A524",
  saffronDeep: "#D9780C",
  peach: "#FFE3CB",
  cream: "#FFF6EC",
  rose: "#E9718D",
  teal: "#22A7A0",
  leaf: "#4E9E6A",
  leafDeep: "#2F7550",
  skin: "#B9764F",
  skinShade: "#9C5F3E",
  hair: "#2B1B1E",
  wood: "#B87945",
  woodDeep: "#8C5530",
  white: "#FFFFFF",
};

/** A soft tree: trunk plus a cluster of leaf discs lit from the upper left. */
function tree(x, y, s, seed = 7, tones = [C.leafDeep, C.leaf, "#7FBE86"]) {
  const r = random(seed);
  let out = path(`M${x - 5 * s} ${y} L${x - 3 * s} ${y - 46 * s} L${x + 3 * s} ${y - 46 * s} L${x + 5 * s} ${y} Z`, C.woodDeep);
  for (let layer = 0; layer < 3; layer += 1) {
    for (let i = 0; i < 11 - layer * 2; i += 1) {
      const dx = (r() - 0.5) * (62 - layer * 14) * s - layer * 6 * s;
      const dy = (r() - 0.5) * (46 - layer * 10) * s - 62 * s - layer * 8 * s;
      out += circle(x + dx, y + dy, (17 - layer * 3 + r() * 6) * s, tones[layer]);
    }
  }
  return out;
}

/** Terracotta pot with a leafy plant. */
function plant(x, y, s, seed = 3) {
  const r = random(seed);
  let out = "";
  for (let i = 0; i < 12; i += 1) {
    const a = -Math.PI / 2 + (r() - 0.5) * 2.1;
    const len = (26 + r() * 30) * s;
    const ex = x + Math.cos(a) * len;
    const ey = y - 22 * s + Math.sin(a) * len;
    const nx = -Math.sin(a) * 7 * s;
    const ny = Math.cos(a) * 7 * s;
    const mx = (x + ex) / 2;
    const my = (y - 22 * s + ey) / 2;
    out += path(
      `M${x} ${y - 20 * s} Q${mx + nx} ${my + ny} ${ex} ${ey} Q${mx - nx} ${my - ny} ${x} ${y - 20 * s}Z`,
      i % 3 === 0 ? "#76B57F" : i % 3 === 1 ? C.leaf : C.leafDeep,
    );
  }
  out += path(`M${x - 17 * s} ${y - 24 * s} H${x + 17 * s} L${x + 12 * s} ${y} H${x - 12 * s} Z`, "#C8693F");
  out += rect(x - 20 * s, y - 28 * s, 40 * s, 7 * s, "#DD8357", 3 * s);
  return out;
}

const bird = (x, y, s, color = C.indigo) =>
  line(`M${x - 12 * s} ${y} Q${x - 5 * s} ${y - 8 * s} ${x} ${y} Q${x + 5 * s} ${y - 8 * s} ${x + 12 * s} ${y}`, color, 2.2 * s, 'opacity=".55"');

const cloud = (x, y, s, opacity = 0.8) =>
  `<g opacity="${opacity}">${ellipse(x, y, 70 * s, 18 * s, C.white)}${circle(x - 22 * s, y - 10 * s, 22 * s, C.white)}${circle(
    x + 14 * s,
    y - 16 * s,
    28 * s,
    C.white,
  )}${circle(x + 44 * s, y - 4 * s, 16 * s, C.white)}</g>`;

/* ----------------------------------------------------------- Indian skyline */

function dome(x, base, w, h, fill) {
  const half = w / 2;
  return (
    path(
      `M${x - half} ${base} C${x - half * 1.18} ${base - h * 0.5} ${x - half * 0.55} ${base - h * 0.72} ${x - 3} ${base - h}
       L${x + 3} ${base - h} C${x + half * 0.55} ${base - h * 0.72} ${x + half * 1.18} ${base - h * 0.5} ${x + half} ${base} Z`,
      fill,
    ) + rect(x - 1.5, base - h - 16, 3, 17, fill) + circle(x, base - h - 17, 3.4, fill)
  );
}

function chhatri(x, base, s, fill) {
  return (
    rect(x - 16 * s, base - 4 * s, 32 * s, 4 * s, fill) +
    [-12, -4, 4, 12].map((dx) => rect(x + (dx - 1.4) * s, base - 24 * s, 2.8 * s, 21 * s, fill)).join("") +
    rect(x - 17 * s, base - 28 * s, 34 * s, 5 * s, fill, 2 * s) +
    dome(x, base - 28 * s, 28 * s, 20 * s, fill)
  );
}

function minaret(x, base, h, fill) {
  return (
    path(`M${x - 7} ${base} L${x - 4.5} ${base - h} H${x + 4.5} L${x + 7} ${base} Z`, fill) +
    rect(x - 8, base - h * 0.68, 16, 4, fill, 2) +
    rect(x - 8, base - h - 3, 16, 5, fill, 2) +
    chhatri(x, base - h - 3, 0.5, fill)
  );
}

function shikhara(x, base, w, h, fill) {
  let out = path(
    `M${x - w / 2} ${base} C${x - w / 2} ${base - h * 0.55} ${x - w * 0.22} ${base - h * 0.82} ${x - w * 0.1} ${base - h}
     H${x + w * 0.1} C${x + w * 0.22} ${base - h * 0.82} ${x + w / 2} ${base - h * 0.55} ${x + w / 2} ${base} Z`,
    fill,
  );
  out += ellipse(x, base - h - 4, w * 0.15, 5, fill) + rect(x - 1.5, base - h - 20, 3, 14, fill);
  return out;
}

/** A gateway with a pointed arch cut through it. */
function gate(x, base, w, h, fill) {
  const l = x - w / 2;
  const r = x + w / 2;
  const iw = w * 0.42;
  return (
    `<path fill="${fill}" fill-rule="evenodd" d="M${l} ${base} V${base - h} H${r} V${base} Z
      M${x - iw / 2} ${base} V${base - h * 0.45} Q${x - iw / 2} ${base - h * 0.68} ${x} ${base - h * 0.76}
      Q${x + iw / 2} ${base - h * 0.68} ${x + iw / 2} ${base - h * 0.45} V${base} Z"/>` +
    rect(l - 6, base - h - 8, w + 12, 9, fill) +
    chhatri(l + 8, base - h - 8, 0.7, fill) +
    chhatri(r - 8, base - h - 8, 0.7, fill) +
    dome(x, base - h - 8, w * 0.32, h * 0.2, fill)
  );
}

function monument(x, base, s, fill) {
  return (
    minaret(x - 82 * s, base, 112 * s, fill) +
    minaret(x + 82 * s, base, 112 * s, fill) +
    rect(x - 62 * s, base - 52 * s, 124 * s, 52 * s, fill) +
    dome(x, base - 52 * s, 76 * s, 76 * s, fill) +
    chhatri(x - 45 * s, base - 52 * s, 0.95 * s, fill) +
    chhatri(x + 45 * s, base - 52 * s, 0.95 * s, fill)
  );
}

function skylineRow(width, base, fill, seed, scale = 1) {
  const r = random(seed);
  let out = "";
  for (let x = -20; x < width + 20; ) {
    const w = (26 + r() * 40) * scale;
    const h = (18 + r() * 34) * scale;
    out += rect(x, base - h, w, h + 4, fill, 3);
    if (r() > 0.62) out += dome(x + w / 2, base - h, w * 0.62, w * 0.42, fill);
    x += w + 3;
  }
  return out;
}

/* --------------------------------------------------------------- hero layers */

function heroSky() {
  const defs =
    grad("sky", [
      [0, "#E9E2FF"],
      [0.42, "#FBE3EC"],
      [0.72, "#FFE2C6"],
      [1, "#F1E6FB"],
    ]) +
    glow("sun", "#FFC678", 0.95) +
    glow("haze", "#FFFFFF", 0.9);
  let body = rect(0, 0, 1200, 720, "url(#sky)");
  body += circle(820, 360, 300, "url(#sun)") + circle(820, 372, 74, "#FFD9A1", 'opacity=".9"');
  body += cloud(180, 150, 1.1, 0.75) + cloud(520, 92, 0.7, 0.65) + cloud(1040, 168, 0.95, 0.8) + cloud(700, 220, 0.5, 0.55);
  body += ellipse(300, 600, 420, 110, "url(#haze)") + ellipse(1000, 590, 380, 100, "url(#haze)");
  [[380, 176, 1], [412, 160, 0.72], [350, 150, 0.6], [930, 106, 0.85], [962, 122, 0.55]].forEach(
    ([x, y, s]) => (body += bird(x, y, s)),
  );
  return svg(1200, 720, body, defs);
}

function heroSkyline() {
  const defs = grad("far", [[0, "#C5B6F2"], [1, "#E9DEF8"]]) + grad("near", [[0, "#9D8AE0"], [1, "#CDBDF0"]]);
  let body = `<g opacity=".75">${skylineRow(1200, 262, "url(#far)", 11, 1.15)}`;
  body += monument(190, 232, 0.82, "url(#far)") + shikhara(520, 232, 58, 142, "url(#far)") + shikhara(566, 236, 40, 96, "url(#far)");
  body += gate(790, 238, 112, 116, "url(#far)") + monument(1040, 236, 0.62, "url(#far)") + "</g>";
  body += skylineRow(1200, 282, "url(#near)", 5, 0.75);
  body += chhatri(92, 258, 1.3, "url(#near)") + shikhara(358, 266, 42, 92, "url(#near)") + gate(655, 270, 70, 66, "url(#near)");
  body += minaret(912, 266, 116, "url(#near)") + chhatri(1140, 262, 1.2, "url(#near)");
  [[38, 0.7], [270, 0.85], [455, 0.65], [715, 0.75], [868, 0.6], [975, 0.8], [1180, 0.7]].forEach(
    ([x, s], i) => (body += tree(x, 288, s, i + 21, ["#7E70BE", "#9183CE", "#A89ADE"])),
  );
  return svg(1200, 290, body, defs);
}

/** The Setu: the violet arch bridge. SVG, because it is also the brand's shape. */
function heroArch() {
  const defs =
    grad("face", [[0, "#8F74FF"], [0.55, "#6246E8"], [1, "#4630B8"]]) +
    grad("top", [[0, "#C9BBFF"], [1, "#9B85FF"]]) +
    grad("under", [[0, "#2F1F8C"], [1, "#4B36B6"]]) +
    grad("deck", [[0, "#D9CFFF"], [1, "#A892F2"]]);
  const outer = "M40 500 C40 215 245 52 500 52 C755 52 960 215 960 500";
  let body = path("M96 500 C96 250 276 116 500 116 C724 116 904 250 904 500 L862 500 C862 276 704 160 500 160 C296 160 138 276 138 500 Z", "url(#under)");
  body += path(`${outer} L878 500 C878 262 712 132 500 132 C288 132 122 262 122 500 Z`, "url(#face)");
  body += line(outer, "url(#top)", 13);
  body += line("M70 500 C70 233 262 84 500 84 C738 84 930 233 930 500", "#FFFFFF", 2.5, 'opacity=".42" stroke-dasharray="2 15"');
  body += line("M108 500 C108 254 280 120 500 120 C720 120 892 254 892 500", "#CBBEFF", 2, 'opacity=".7"');
  // Voussoir joints
  for (let i = 1; i < 18; i += 1) {
    const a = Math.PI + (Math.PI * i) / 18;
    body += line(
      `M${500 + Math.cos(a) * 392} ${500 + Math.sin(a) * 380} L${500 + Math.cos(a) * 450} ${500 + Math.sin(a) * 438}`,
      "#FFFFFF",
      1.4,
      'opacity=".16"',
    );
  }
  body += rect(8, 494, 150, 20, "url(#deck)", 6) + rect(842, 494, 150, 20, "url(#deck)", 6);
  return svg(1000, 520, body, defs);
}

function jar(x, y, w, h, color, lid = "#E7E1F7") {
  return (
    rect(x, y - h, w, h, color, w * 0.28) +
    rect(x + w * 0.14, y - h - 5, w * 0.72, 7, lid, 2) +
    rect(x + w * 0.16, y - h * 0.8, w * 0.16, h * 0.55, "#FFFFFF", 3, 'opacity=".38"') +
    rect(x + w * 0.1, y - h * 0.52, w * 0.8, h * 0.22, "#FFF6EC", 2, 'opacity=".85"')
  );
}

function sack(x, y, s, grain) {
  return (
    path(
      `M${x - 34 * s} ${y} C${x - 44 * s} ${y - 36 * s} ${x - 30 * s} ${y - 56 * s} ${x - 24 * s} ${y - 62 * s}
       H${x + 24 * s} C${x + 30 * s} ${y - 56 * s} ${x + 44 * s} ${y - 36 * s} ${x + 34 * s} ${y} Z`,
      "#D9B184",
    ) +
    ellipse(x, y - 62 * s, 27 * s, 9 * s, "#B98D5F") +
    path(`M${x - 22 * s} ${y - 63 * s} Q${x} ${y - 84 * s} ${x + 22 * s} ${y - 63 * s} Z`, grain) +
    line(`M${x - 18 * s} ${y - 30 * s} Q${x} ${y - 22 * s} ${x + 18 * s} ${y - 30 * s}`, "#B98D5F", 2 * s)
  );
}

function heroKirana() {
  const defs =
    grad("wall", [[0, "#FFF0DD"], [1, "#F4CFA6"]]) +
    grad("inside", [[0, "#5B3A52"], [1, "#8B5A4C"]]) +
    grad("counter", [[0, "#C88B53"], [1, "#94592F"]]) +
    grad("sign", [[0, "#7A5CF5"], [1, "#4E33C4"]]) +
    glow("lamp", "#FFD68A", 0.9) +
    glow("shadow", "#3E2AAE", 0.35);
  let body = ellipse(260, 424, 262, 18, "url(#shadow)");
  // building
  body += rect(52, 86, 416, 336, "url(#wall)", 10);
  body += rect(40, 74, 440, 20, "#C7764A", 5) + rect(60, 56, 400, 22, "#E0955F", 5);
  for (let i = 0; i < 14; i += 1) body += path(`M${66 + i * 28} 56 q14 -17 28 0 z`, "#C7764A");
  // signboard
  body += rect(128, 96, 264, 52, "url(#sign)", 10) + rect(135, 103, 250, 38, "none", 6, 'stroke="#FFD58A" stroke-width="2.5"');
  body += `<text x="260" y="132" text-anchor="middle" font-family="Arial Black, Arial, sans-serif" font-weight="900" font-size="30" letter-spacing="7" fill="#FFFFFF">KIRANA</text>`;
  // opening
  body += rect(84, 190, 352, 202, "url(#inside)", 6) + circle(260, 214, 120, "url(#lamp)", 'opacity=".55"');
  // shelves and stock
  const r = random(41);
  const tones = [C.saffron, C.rose, C.teal, C.violetLight, "#F7D154", "#7FBE86", "#F08A4B", "#5C8DE8"];
  [240, 290, 340].forEach((shelfY, row) => {
    body += rect(92, shelfY, 336, 7, "#E3B07A", 2) + rect(92, shelfY + 7, 336, 4, "#000000", 0, 'opacity=".18"');
    let x = 98;
    while (x < 402) {
      const w = 17 + r() * 13;
      const h = 22 + r() * 17;
      const color = tones[Math.floor(r() * tones.length)];
      if (row === 1) body += rect(x, shelfY - h, w, h, color, 3) + rect(x + 3, shelfY - h * 0.65, w - 6, h * 0.28, "#FFF6EC", 1);
      else body += jar(x, shelfY, w, h, color);
      x += w + 5 + r() * 5;
    }
  });
  // hanging strips of sachets
  [112, 150, 370, 408].forEach((x, i) => {
    body += line(`M${x} 190 V${226 + (i % 2) * 12}`, "#FFE9C8", 1.5);
    for (let k = 0; k < 3; k += 1) body += rect(x - 8, 194 + k * 14 + (i % 2) * 6, 16, 12, tones[(i + k * 3) % tones.length], 2);
  });
  // awning
  const stripes = 12;
  for (let i = 0; i < stripes; i += 1) {
    const top = 66 + i * (388 / stripes);
    const bottom = 40 + i * (440 / stripes);
    const color = i % 2 ? "#FFF6EC" : C.saffronDeep;
    body += path(`M${top} 154 H${top + 388 / stripes} L${bottom + 440 / stripes} 196 H${bottom} Z`, color);
    body += path(`M${bottom} 196 q${440 / stripes / 2} 22 ${440 / stripes} 0 z`, color);
  }
  body += rect(62, 148, 396, 9, "#8E4A24", 4);
  // lamp
  body += line("M260 196 V212", "#3A2436", 2) + path("M246 224 q14 -20 28 0 z", "#3A2436") + circle(260, 226, 6, "#FFE29A");
  body += circle(260, 228, 34, "url(#lamp)", 'opacity=".8"');
  // counter
  body += rect(74, 352, 372, 70, "url(#counter)", 8) + rect(66, 346, 388, 15, "#E6B078", 5);
  for (let i = 0; i < 4; i += 1) body += rect(94 + i * 86, 372, 72, 38, "none", 5, 'stroke="#F0C393" stroke-width="2.5" opacity=".75"');
  // goods on the counter
  body += jar(102, 346, 28, 34, "#F7D154", "#B9442F") + jar(136, 346, 28, 28, "#F08A4B", "#B9442F") + jar(170, 346, 28, 38, "#9FD3C7", "#B9442F");
  body += rect(330, 322, 52, 24, "#3A2E66", 4) + rect(336, 327, 40, 10, "#8FF0D2", 2) + rect(392, 316, 24, 30, "#FFFFFF", 4) +
    `<path d="M397 322h5v5h-5zM406 322h5v5h-5zM397 331h5v5h-5zM406 335h5v3h-5zM402 328h3v3h-3z" fill="#2A2270"/>`;
  // sacks and plant at the front
  body += sack(62, 426, 1, "#F2C14E") + sack(112, 428, 0.82, "#C94F35") + sack(462, 428, 0.9, "#F4EBD9");
  body += plant(496, 424, 1.1, 9);
  return svg(520, 440, body, defs);
}

/** The shopkeeper: sari, phone in hand. */
function heroShopkeeper() {
  const defs =
    grad("sari", [[0, "#FFB52E"], [1, "#E4740B"]]) +
    grad("pallu", [[0, "#FF9E2C"], [1, "#D45A12"]], 0, 0, 1, 1) +
    grad("blouse", [[0, "#7559E8"], [1, "#4B33B8"]]) +
    glow("shadow", "#3E2AAE", 0.38) +
    glow("screen", "#9BE8FF", 0.9);
  let body = ellipse(120, 430, 92, 11, "url(#shadow)");
  // feet
  body += ellipse(100, 427, 17, 6, C.skinShade) + ellipse(142, 427, 17, 6, C.skinShade);
  // skirt
  body += path("M92 214 C80 258 66 338 58 420 C92 432 150 432 182 420 C172 336 160 262 148 214 Z", "url(#sari)");
  [88, 104, 121].forEach((x, i) => (body += line(`M${x + 8} 262 Q${x - 4} 340 ${x - 12 + i * 3} 424`, "#C25F06", 2.5, 'opacity=".55"')));
  body += path("M58 420 C92 432 150 432 182 420 L180 404 C146 416 94 416 61 404 Z", "#8B2F63");
  body += line("M62 408 C96 420 144 420 179 408", "#FFD36E", 2.5);
  // blouse and neck
  body += path("M110 106 H132 L130 128 H112 Z", C.skinShade);
  body += path("M92 132 C98 120 108 118 121 126 C134 118 146 120 152 132 L150 216 H92 Z", "url(#blouse)");
  // pallu: over the left shoulder, falling behind
  body += path("M91 132 C86 190 66 250 50 318 C70 312 82 300 90 284 C94 232 104 178 112 126 Z", "url(#pallu)");
  body += path("M92 134 C106 122 114 124 120 128 L150 202 C150 218 148 226 146 232 C122 206 102 172 92 134 Z", "url(#pallu)");
  body += line("M97 134 C108 166 124 196 148 224", "#FFD36E", 3) + line("M91 134 C86 190 68 246 52 314", "#FFD36E", 3);
  body += rect(92, 208, 58, 12, "#8B2F63", 5);
  // far arm resting
  body += line("M148 140 C166 168 170 204 164 244", C.skin, 15) + line("M148 138 C156 150 160 160 162 170", "url(#blouse)", 21);
  body += circle(164, 248, 8.5, C.skin) + line("M158 232 H172", "#FFD36E", 4);
  // head
  body += circle(97, 66, 18, C.hair) + circle(88, 66, 9, "#C94F7C");
  body += ellipse(121, 80, 27, 32, C.skin);
  body += path("M94 82 C90 48 108 40 126 42 C146 44 154 60 148 80 C144 66 138 60 130 58 C118 66 104 68 97 70 C96 74 95 78 94 82 Z", C.hair);
  body += circle(112, 82, 2.6, C.hair) + circle(134, 82, 2.6, C.hair) + circle(124, 70, 2.6, "#C0263C");
  body += line("M106 74 Q112 71 118 74 M129 74 Q134 71 140 74", C.hair, 1.8);
  body += line("M124 82 Q127 91 123 93", C.skinShade, 1.8) + line("M114 99 Q123 106 133 98", "#7A2438", 2.4);
  body += circle(95, 92, 3.2, "#FFD36E") + line("M109 114 Q122 124 134 114", "#FFD36E", 2.5);
  // near arm holding the phone
  body += line("M97 142 C80 176 90 200 130 188", C.skin, 15) + line("M98 138 C90 150 86 160 86 170", "url(#blouse)", 21);
  body += circle(178, 164, 36, "url(#screen)", 'opacity=".75"');
  body += line("M124 190 C146 186 156 180 164 174", C.skin, 12);
  body += `<g transform="rotate(14 174 160)">${rect(160, 138, 30, 50, "#1E1B4B", 6)}${rect(163, 143, 24, 39, "#C9F1FF", 3)}${rect(167, 148, 16, 4, "#6246E8", 2)}${rect(167, 156, 12, 3, "#6246E8", 1.5)}${circle(175, 171, 7, "#2FBF71")}${line("M171.5 171 l2.5 2.5 l4.5 -5", "#FFFFFF", 1.8)}</g>`;
  body += circle(163, 176, 8.5, C.skin) + line("M108 196 L112 183", "#FFD36E", 4);
  return svg(240, 440, body, defs);
}

/** A tailor at a sewing machine: the second small business in the scene. */
function heroArtisan() {
  const defs =
    grad("shirt", [[0, "#2FB7AE"], [1, "#167A80"]]) +
    grad("table", [[0, "#C88B53"], [1, "#8C5530"]]) +
    grad("cloth", [[0, "#E9718D"], [1, "#B83E68"]]) +
    glow("shadow", "#3E2AAE", 0.35);
  let body = ellipse(180, 286, 170, 12, "url(#shadow)");
  // stool and legs
  body += rect(42, 212, 74, 12, C.woodDeep, 5) + line("M54 224 L46 282 M104 224 L112 282", C.woodDeep, 8);
  body += line("M80 210 L142 212 L146 276", "#2D2A55", 22) + ellipse(158, 280, 22, 8, "#231A33");
  // torso
  body += path("M56 122 C66 102 106 98 122 118 L128 212 H62 Z", "url(#shirt)");
  body += path("M84 108 L96 124 L108 106 Z", "#F4EBD9");
  // head
  body += ellipse(100, 76, 25, 29, C.skin) + rect(92, 96, 17, 16, C.skinShade, 5);
  body += path("M73 76 C70 40 100 36 118 48 C132 58 126 70 124 74 C116 60 100 58 86 60 C84 68 80 74 73 76 Z", C.hair);
  body += circle(109, 76, 2.4, C.hair) + circle(122, 77, 2.4, C.hair) + line("M104 69 q6 -3 11 0", C.hair, 1.8);
  body += path("M104 91 q12 -7 22 1 q-10 6 -22 -1 z", C.hair) + line("M108 99 q8 4 15 0", "#7A2438", 2);
  // arm to the machine
  body += line("M108 130 C118 168 138 180 184 174", "url(#shirt)", 22) + line("M170 175 L194 172", C.skin, 13);
  // table
  body += rect(142, 188, 210, 15, "url(#table)", 5) + line("M158 202 L150 282 M336 202 L344 282", C.woodDeep, 10) + line("M154 250 H340", C.woodDeep, 6);
  // fabric flowing off the table
  body += path("M166 188 C196 178 238 180 266 188 L272 190 C262 214 270 238 250 258 C240 236 232 214 214 202 Z", "url(#cloth)");
  // sewing machine
  body += path("M204 184 V176 H312 V184 Z", "#2A2547") + path("M286 176 C286 142 282 126 258 124 H214 C204 124 200 132 200 142 V160 H218 V148 H262 C268 150 268 164 268 176 Z", "#3B3468");
  body += rect(206, 160, 6, 18, "#CFC8F2") + circle(296, 142, 15, "#3B3468") + circle(296, 142, 6, "#FFD36E") + line("M222 136 H258", "#FFD36E", 2.5);
  body += rect(240, 108, 12, 16, C.saffron, 3) + line("M246 108 L212 130 L208 160", "#E9718D", 1.5);
  // folded bolts
  body += rect(310, 168, 38, 10, "#5C8DE8", 4) + rect(314, 158, 32, 10, "#F7D154", 4) + rect(312, 178, 40, 10, "#7FBE86", 4);
  return svg(360, 300, body, defs);
}

/** Foreground planting that anchors the scene to the page. */
function heroForeground() {
  const defs = grad("ground", [[0, "#E4D3F5", 0], [0.35, "#E4D3F5", 0.9], [1, "#F2ECFD"]]);
  let body = path("M0 96 Q300 58 600 86 T1200 74 V160 H0 Z", "url(#ground)");
  body += tree(42, 142, 1.25, 31) + plant(112, 146, 0.95, 4) + plant(1092, 142, 1.05, 12) + tree(1166, 140, 1.4, 77) + plant(612, 150, 0.6, 18) + plant(690, 154, 0.45, 2);
  const r = random(99);
  for (let i = 0; i < 70; i += 1) {
    const x = r() * 1200;
    const y = 116 + r() * 38;
    body += line(`M${x} ${y} q-3 -9 -6 -12 M${x} ${y} q1 -10 2 -15 M${x} ${y} q4 -8 8 -10`, "#8DBE95", 1.8, 'opacity=".75"');
  }
  return svg(1200, 160, body, defs);
}

/* --------------------------------------------------------------- role icons */

function tile(id, a, b) {
  return {
    defs:
      grad(id, [[0, a], [1, b]], 0, 0, 1, 1) +
      grad(`${id}g`, [[0, "#FFFFFF", 0.55], [1, "#FFFFFF", 0]]) +
      glow(`${id}s`, b, 0.45),
    body:
      ellipse(80, 146, 56, 10, `url(#${id}s)`) +
      rect(18, 14, 124, 124, `url(#${id})`, 38) +
      path("M18 62 C18 30 34 14 66 14 H94 C124 14 138 28 142 52 C110 78 58 80 18 62 Z", `url(#${id}g)`) +
      rect(19, 15, 122, 122, "none", 37, 'stroke="#FFFFFF" stroke-opacity=".45" stroke-width="2"'),
  };
}

const badge = (x, y, fill, mark) => circle(x, y, 19, "#FFFFFF") + circle(x, y, 15, fill) + mark;
const tick = (x, y, s = 1, color = "#FFFFFF") => line(`M${x - 7 * s} ${y} l${5 * s} ${5 * s} l${9 * s} ${-10 * s}`, color, 3.6 * s);

function roleIcon(kind) {
  const styles = {
    applicant: ["#FFB547", "#E4740B"],
    officer: ["#8F74FF", "#4B33B8"],
    researcher: ["#44C7E8", "#2563C9"],
    admin: ["#B58BFF", "#7A2FE0"],
    supervisor: ["#34C79A", "#0F7B7A"],
    compliance: ["#FF8FA6", "#C43A6B"],
  };
  const t = tile("t", ...styles[kind]);
  let g = "";
  if (kind === "applicant") {
    g = circle(70, 54, 18, "#FFFFFF") + path("M40 112 c0 -42 60 -42 60 0 z", "#FFFFFF") +
      rect(92, 62, 28, 48, "#2A2270", 7) + rect(96, 69, 20, 32, "#D8F3FF", 3) + tick(107, 85, 0.75, "#0F7B4F");
  } else if (kind === "officer") {
    g = rect(62, 40, 36, 22, "none", 7, 'stroke="#FFFFFF" stroke-width="8"') + rect(38, 55, 84, 58, "#FFFFFF", 13) +
      rect(38, 76, 84, 9, "#6246E8", 0, 'opacity=".35"') + rect(70, 72, 20, 17, "#6246E8", 5) + badge(114, 108, "#2FBF71", tick(114, 108, 0.9));
  } else if (kind === "researcher") {
    g = path("M62 38 H86 V44 H83 V66 L104 104 C108 112 102 118 94 118 H52 C44 118 38 112 42 104 L65 66 V44 H62 Z", "#FFFFFF") +
      path("M55 92 H91 L102 112 C103 114 100 114 96 114 H50 C46 114 43 114 44 112 Z", "#2FBF71", 'opacity=".85"') +
      circle(68, 102, 4, "#FFFFFF") + circle(82, 96, 2.6, "#FFFFFF") + rect(100, 66, 9, 24, "#FFFFFF", 3) + rect(113, 52, 9, 38, "#FFD36E", 3);
  } else if (kind === "admin") {
    for (let i = 0; i < 8; i += 1) g += `<rect x="73" y="35" width="14" height="22" rx="5" fill="#FFFFFF" transform="rotate(${i * 45} 80 76)"/>`;
    g += circle(80, 76, 29, "#FFFFFF") + circle(80, 76, 13, "#8B4DE8") + badge(114, 108, "#F5A524", line("M108 108 h12 M114 102 v12", "#FFFFFF", 3.4));
  } else if (kind === "supervisor") {
    g = rect(44, 38, 66, 82, "#FFFFFF", 12) + rect(62, 31, 30, 15, "#0B5F5E", 6) +
      [62, 80, 98].map((y, i) => circle(58, y, 5.5, i < 2 ? "#2FBF71" : "#F5A524") + rect(70, y - 3, 28 - i * 4, 6, "#B7D9D4", 3)).join("") +
      badge(112, 106, "#6246E8", ellipse(112, 106, 9, 6, "#FFFFFF") + circle(112, 106, 3, "#6246E8"));
  } else {
    g = path("M80 32 L118 46 V76 C118 100 102 116 80 124 C58 116 42 100 42 76 V46 Z", "#FFFFFF") +
      path("M80 43 L108 53 V76 C108 94 96 106 80 113 Z", "#FFD3DC") + tick(80, 78, 2, "#B8325F");
  }
  return svg(160, 160, t.body + g, t.defs);
}

/* ------------------------------------------------------------- other slots */

function copilot() {
  const defs =
    grad("shell", [[0, "#FFFFFF"], [1, "#C9BDF5"]]) + grad("visor", [[0, "#2A2270"], [1, "#4B33B8"]]) +
    grad("body", [[0, "#8F74FF"], [1, "#4B33B8"]]) + glow("halo", "#8F74FF", 0.55) + glow("eye", "#7CF3FF", 1);
  let b = circle(160, 150, 150, "url(#halo)") + ellipse(160, 296, 76, 12, "#3E2AAE", 'opacity=".22"');
  b += line("M160 68 V40", "#8F74FF", 7) + circle(160, 36, 13, C.saffron) + circle(156, 32, 4, "#FFE4B0");
  b += path("M104 214 C104 190 216 190 216 214 L206 268 C196 292 124 292 114 268 Z", "url(#body)");
  b += circle(160, 236, 20, "#FFFFFF", 'opacity=".95"') + line("M148 242 Q160 220 172 242", "#6246E8", 5);
  b += `<g transform="rotate(24 90 224)">${rect(76, 208, 26, 52, "url(#shell)", 13)}</g>`;
  b += `<g transform="rotate(-38 232 214)">${rect(220, 170, 26, 56, "url(#shell)", 13)}</g>`;
  b += rect(52, 112, 26, 56, "url(#body)", 13) + rect(242, 112, 26, 56, "url(#body)", 13);
  b += rect(66, 66, 188, 140, "url(#shell)", 62) + rect(84, 90, 152, 92, "url(#visor)", 42);
  [126, 194].forEach((x) => (b += circle(x, 130, 24, "url(#eye)", 'opacity=".55"') + ellipse(x, 130, 11, 15, "#8DF6FF") + circle(x - 3, 124, 4, "#FFFFFF")));
  b += line("M138 160 Q160 174 182 160", "#8DF6FF", 5);
  b += path("M92 82 Q130 66 176 72", "none", 'stroke="#FFFFFF" stroke-width="6" stroke-linecap="round" opacity=".8"');
  return svg(320, 320, b, defs);
}

function qrPattern(x, y, size, color) {
  const n = 21;
  const c = size / n;
  const r = random(2026);
  const finder = (fx, fy) => rect(x + fx * c, y + fy * c, 7 * c, 7 * c, color) + rect(x + (fx + 1) * c, y + (fy + 1) * c, 5 * c, 5 * c, "#FFFFFF") + rect(x + (fx + 2) * c, y + (fy + 2) * c, 3 * c, 3 * c, color);
  let out = "";
  for (let i = 0; i < n; i += 1)
    for (let j = 0; j < n; j += 1) {
      const inFinder = (i < 8 && j < 8) || (i > 12 && j < 8) || (i < 8 && j > 12);
      if (!inFinder && r() > 0.52) out += rect(x + i * c, y + j * c, c + 0.3, c + 0.3, color);
    }
  return out + finder(0, 0) + finder(14, 0) + finder(0, 14);
}

function passport() {
  const defs = grad("cover", [[0, "#6D52EE"], [0.6, "#3F2BAD"], [1, "#241A6E"]], 0, 0, 1, 1) + grad("sheen", [[0, "#FFFFFF", 0.35], [1, "#FFFFFF", 0]], 0, 0, 1, 1) + glow("sh", "#3E2AAE", 0.45);
  let b = ellipse(186, 414, 150, 18, "url(#sh)");
  b += `<g transform="rotate(-8 180 220)">`;
  b += rect(78, 44, 236, 346, "#D9D0F8", 22) + rect(70, 40, 236, 346, "#F4F1FF", 22);
  b += rect(56, 34, 236, 346, "url(#cover)", 22) + rect(56, 34, 118, 346, "url(#sheen)", 22) + rect(70, 34, 4, 346, "#1D1458", 0, 'opacity=".45"');
  b += rect(72, 50, 204, 314, "none", 14, 'stroke="#FFD36E" stroke-width="2" opacity=".75"');
  b += line("M132 124 Q174 56 216 124", "#FFD36E", 11) + line("M150 124 Q174 88 198 124", "#FFE9B8", 5) + line("M120 126 H228", "#FFD36E", 6);
  b += `<text x="174" y="164" text-anchor="middle" font-family="Arial, sans-serif" font-weight="700" font-size="25" fill="#FFFFFF">Credit</text>`;
  b += `<text x="174" y="194" text-anchor="middle" font-family="Arial, sans-serif" font-weight="700" font-size="25" fill="#FFFFFF">Passport</text>`;
  b += rect(120, 218, 108, 108, "#FFFFFF", 12) + qrPattern(129, 227, 90, "#241A6E");
  b += rect(142, 342, 64, 5, "#FFD36E", 2.5) + "</g>";
  return svg(360, 440, b, defs);
}

function shield() {
  const defs = grad("s", [[0, "#9B83FF"], [1, "#4B33B8"]], 0, 0, 1, 1) + grad("i", [[0, "#FFFFFF", 0.5], [1, "#FFFFFF", 0.05]]) + glow("h", "#8F74FF", 0.6);
  let b = circle(160, 156, 154, "url(#h)");
  b += ellipse(160, 160, 138, 52, "none", 'stroke="#A996FF" stroke-width="1.6" stroke-dasharray="3 9" transform="rotate(-18 160 160)"');
  b += path("M160 44 L250 76 V150 C250 214 212 254 160 278 C108 254 70 214 70 150 V76 Z", "url(#s)");
  b += path("M160 64 L230 90 V150 C230 202 202 234 160 256 C118 234 90 202 90 150 V90 Z", "url(#i)");
  b += tick(158, 156, 5.2);
  [[48, 108, 9, C.saffron], [276, 202, 12, "#44C7E8"], [262, 78, 6, "#E9718D"], [66, 232, 6, "#2FBF71"]].forEach(([x, y, r, c]) => (b += circle(x, y, r, c)));
  return svg(320, 320, b, defs);
}

function stairs() {
  const defs = grad("f", [[0, "#A28CFF"], [1, "#6246E8"]]) + grad("sd", [[0, "#5A41D6"], [1, "#3B2799"]]) + glow("h", "#FFC678", 0.8);
  let b = circle(280, 66, 80, "url(#h)") + ellipse(180, 284, 168, 12, "#3E2AAE", 'opacity=".18"');
  for (let i = 0; i < 5; i += 1) {
    const x = 28 + i * 60;
    const y = 238 - i * 36;
    b += path(`M${x} ${y} l14 -12 h60 l-14 12 z`, "#CFC2FF") + rect(x, y, 60, 280 - y, "url(#f)") + path(`M${x + 60} ${y} l14 -12 v${280 - y} l-14 12 z`, "url(#sd)");
  }
  b += line("M316 94 V32", "#3B2799", 5) + path("M318 34 H352 L342 46 L352 58 H318 Z", C.saffron);
  // climber
  b += ellipse(158, 116, 13, 15, C.skin) + path("M145 114 c-2 -24 30 -24 28 -4 c-8 -8 -18 -6 -28 4z", C.hair);
  b += line("M156 134 L152 166", "#22A7A0", 22) + line("M152 164 L170 174 L168 166", "#2D2A55", 10) + line("M150 164 L134 188 L124 202", "#2D2A55", 10);
  b += line("M157 140 L180 150 L188 138", C.skin, 8) + line("M154 142 L136 156", C.skin, 8) + rect(128, 130, 18, 30, C.saffronDeep, 8);
  return svg(360, 300, b, defs);
}

/** Indian cities as a network. Points only: it deliberately draws no border or coastline. */
function indiaNodes() {
  const cities = [
    ["Srinagar", 74.8, 34.1], ["Amritsar", 74.9, 31.6], ["Delhi", 77.2, 28.6], ["Jaipur", 75.8, 26.9], ["Lucknow", 80.9, 26.8],
    ["Patna", 85.1, 25.6], ["Guwahati", 91.7, 26.1], ["Imphal", 93.9, 24.8], ["Kolkata", 88.4, 22.6], ["Ranchi", 85.3, 23.3],
    ["Bhopal", 77.4, 23.3], ["Ahmedabad", 72.6, 23.0], ["Rajkot", 70.8, 22.3], ["Mumbai", 72.9, 19.1], ["Pune", 73.9, 18.5],
    ["Nagpur", 79.1, 21.1], ["Raipur", 81.6, 21.3], ["Bhubaneswar", 85.8, 20.3], ["Hyderabad", 78.5, 17.4], ["Visakhapatnam", 83.2, 17.7],
    ["Panaji", 73.8, 15.5], ["Bengaluru", 77.6, 13.0], ["Chennai", 80.3, 13.1], ["Mangaluru", 74.9, 12.9], ["Kochi", 76.3, 9.9],
    ["Madurai", 78.1, 9.9], ["Jodhpur", 73.0, 26.3], ["Dehradun", 78.0, 30.3], ["Varanasi", 83.0, 25.3], ["Indore", 75.9, 22.7],
    ["Surat", 72.8, 21.2], ["Vijayawada", 80.6, 16.5], ["Hubballi", 75.1, 15.4], ["Thiruvananthapuram", 76.9, 8.5],
  ];
  const px = ([, lon, lat]) => [30 + ((lon - 69) / 26) * 420, 30 + ((35.5 - lat) / 28) * 460];
  const pts = cities.map(px);
  const defs = glow("n", "#A996FF", 0.9) + glow("sf", "#FFC15C", 0.95) + glow("bg", "#6246E8", 0.4);
  let b = ellipse(240, 260, 232, 252, "url(#bg)");
  pts.forEach((p, i) => {
    pts
      .map((q, j) => [Math.hypot(p[0] - q[0], p[1] - q[1]), j])
      .sort((a, z) => a[0] - z[0])
      .slice(1, 4)
      .forEach(([, j]) => {
        if (j > i || !pts[j]) b += line(`M${p[0]} ${p[1]} L${pts[j][0]} ${pts[j][1]}`, "#A996FF", 1.1, 'opacity=".5"');
      });
  });
  const hubs = new Set([2, 13, 8, 21, 18]);
  hubs.forEach((i) => hubs.forEach((j) => {
    if (i < j) {
      const [a, z] = [pts[i], pts[j]];
      b += line(`M${a[0]} ${a[1]} Q${(a[0] + z[0]) / 2 - 34} ${(a[1] + z[1]) / 2 - 24} ${z[0]} ${z[1]}`, "#FFC15C", 1.2, 'opacity=".5"');
    }
  }));
  pts.forEach(([x, y], i) => {
    const hub = hubs.has(i);
    b += circle(x, y, hub ? 17 : 8, `url(#${hub ? "sf" : "n"})`) + circle(x, y, hub ? 4.6 : 2.4, hub ? "#FFE4B0" : "#FFFFFF");
  });
  return svg(480, 520, b, defs);
}

function skylineNight() {
  const defs = grad("a", [[0, "#3A2F86", 0.75], [1, "#1B1F4B", 0.95]]) + grad("b", [[0, "#241F5E"], [1, "#0F1230"]]) + glow("w", "#FFC15C", 0.8);
  let b = `<g>${skylineRow(1200, 260, "url(#a)", 17, 1.5)}${monument(250, 216, 0.9, "url(#a)")}${shikhara(560, 218, 52, 150, "url(#a)")}${gate(860, 222, 104, 118, "url(#a)")}</g>`;
  b += skylineRow(1200, 262, "url(#b)", 23, 0.85) + chhatri(90, 228, 1.4, "url(#b)") + minaret(690, 236, 108, "url(#b)") + monument(1080, 240, 0.55, "url(#b)");
  const r = random(61);
  for (let i = 0; i < 90; i += 1) {
    const x = r() * 1200;
    const y = 222 + r() * 34;
    b += rect(x, y, 2.5, 4, "#FFD58A", 1, `opacity="${0.35 + r() * 0.6}"`);
    if (i % 9 === 0) b += circle(x, y + 2, 11, "url(#w)", 'opacity=".5"');
  }
  return svg(1200, 260, b, defs);
}

function emptyState(kind) {
  const defs = grad("c", [[0, "#FFFFFF"], [1, "#E5DEFC"]]) + grad("v", [[0, "#9B83FF"], [1, "#5A3FD6"]]) + glow("h", "#A996FF", 0.55);
  let b = circle(160, 118, 118, "url(#h)") + ellipse(160, 214, 100, 11, "#3E2AAE", 'opacity=".16"');
  b += line("M44 196 Q160 84 276 196", "#B9A8FB", 6, 'stroke-dasharray="3 14"');
  b += rect(96, 54, 128, 140, "url(#c)", 18, 'stroke="#C7BAF8" stroke-width="2"');
  if (kind === "no-data") {
    b += [84, 106, 128].map((y, i) => rect(118, y, 84 - i * 18, 10, "#CFC4F7", 5)).join("");
    b += circle(214, 176, 26, "url(#v)") + line("M204 176 h20 M214 166 v20", "#FFFFFF", 5);
  } else if (kind === "no-results") {
    b += circle(152, 114, 34, "none", 'stroke="url(#v)" stroke-width="12"') + line("M178 140 L206 168", "#5A3FD6", 15);
  } else if (kind === "offline") {
    b += line("M122 110 Q160 76 198 110", "#CFC4F7", 10) + line("M136 130 Q160 108 184 130", "url(#v)", 10) + circle(160, 150, 9, "#5A3FD6");
    b += line("M118 168 L204 82", C.saffronDeep, 8);
  } else {
    b += path("M160 78 L204 156 H116 Z", C.saffron) + rect(155, 102, 10, 30, "#4A2A00", 5) + circle(160, 144, 6, "#4A2A00");
  }
  [[74, 70, 7, C.saffron], [250, 92, 5, "#2FBF71"], [60, 140, 4, "#E9718D"]].forEach(([x, y, r, c]) => (b += circle(x, y, r, c)));
  return svg(320, 240, b, defs);
}

function logo() {
  const defs = grad("l", [[0, "#6D4FF6"], [1, "#4B35C8"]], 0, 0, 1, 1);
  const b = rect(0, 0, 48, 48, "url(#l)", 13) + line("M9 32 Q24 6 39 32", "#FFFFFF", 5) + line("M17 32 Q24 20 31 32", "#FFD36E", 3) + line("M7 34 H41", "#FFFFFF", 3.4);
  return svg(48, 48, b, defs);
}

/* ------------------------------------------------------------------ outputs */

/** [path, svg source, raster scale]. A null scale keeps the file as SVG. */
const FILES = [
  ["hero/sky.webp", heroSky(), 1],
  ["hero/skyline.webp", heroSkyline(), 1.25],
  ["hero/arch.svg", heroArch(), null],
  ["hero/kirana.webp", heroKirana(), 1.7],
  ["hero/shopkeeper.webp", heroShopkeeper(), 1.7],
  ["hero/artisan.webp", heroArtisan(), 1.7],
  ["hero/foreground.webp", heroForeground(), 1.25],
  ...["applicant", "officer", "researcher", "admin", "supervisor", "compliance"].map((k) => [`roles/${k}.webp`, roleIcon(k), 1.6]),
  ["copilot-mascot.webp", copilot(), 1],
  ["passport-booklet.webp", passport(), 1.25],
  ["shield-check.webp", shield(), 1.25],
  ["stairs-improve.webp", stairs(), 1.5],
  ["india-nodes.webp", indiaNodes(), 1.25],
  ["skyline-night.webp", skylineNight(), 1.25],
  ...["no-data", "no-results", "offline", "error"].map((k) => [`empty/${k}.webp`, emptyState(k), 1.25]),
  ["logo.svg", logo(), null],
];

const only = process.argv[2];
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
const page = await browser.newPage();
for (const [name, source, scale] of FILES) {
  if (only && !name.includes(only)) continue;
  const target = join(OUT, name);
  mkdirSync(dirname(target), { recursive: true });
  if (scale === null) {
    writeFileSync(target, source.replace(/\n\s*/g, " "));
    console.log(`${name}  ${source.length} B (svg)`);
    continue;
  }
  const data = await page.evaluate(
    async ({ markup, factor }) => {
      const image = new Image();
      image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(image.naturalWidth * factor);
      canvas.height = Math.round(image.naturalHeight * factor);
      canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL("image/webp", 0.86).split(",")[1];
    },
    { markup: source, factor: scale },
  );
  const bytes = Buffer.from(data, "base64");
  writeFileSync(target, bytes);
  console.log(`${name}  ${(bytes.length / 1024).toFixed(1)} KB`);
}
await browser.close();
