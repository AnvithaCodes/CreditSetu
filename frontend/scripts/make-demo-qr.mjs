#!/usr/bin/env node
/**
 * Write a QR code (SVG) that opens the 90-second demo on a phone, for slides and posters.
 *
 *   node scripts/make-demo-qr.mjs https://creditsetu-demo.onrender.com  [out.svg]
 *
 * Encodes <url>/?tour=1 at error-correction level M with qrcode-generator (the same encoder
 * the in-app QR uses). Dark on light, 4-module quiet zone.
 */
import { writeFileSync } from "node:fs";
import qrcode from "qrcode-generator";

const [base, out = "../docs/demo-qr.svg"] = process.argv.slice(2);
if (!base || !/^https?:\/\//.test(base)) {
  console.error("usage: node scripts/make-demo-qr.mjs https://your-demo-url [out.svg]");
  process.exit(2);
}
const url = `${base.replace(/\/+$/, "")}/?tour=1`;
const qr = qrcode(0, "M");
qr.addData(url);
qr.make();
const n = qr.getModuleCount();
let d = "";
for (let r = 0; r < n; r += 1) for (let c = 0; c < n; c += 1) if (qr.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
const size = n + 8;
// Plain black on white: an SVG file outside the app cannot read the --qr-ink / --qr-bg tokens.
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" role="img" aria-label="QR code for ${url}"><rect width="${size}" height="${size}" fill="white"/><path d="${d}" fill="black"/></svg>\n`;
writeFileSync(out, svg);
console.log(`wrote ${out} for ${url}`);
