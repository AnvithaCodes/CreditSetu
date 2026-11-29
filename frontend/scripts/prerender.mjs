/**
 * Inject the prerendered landing (src/entry-prerender.tsx, built with `vite build --ssr`) into
 * dist/index.html. Run by `npm run build` after the client and SSR builds.
 */
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// The landing's first render reads storage for the session and theme: none at build time.
const memory = new Map();
globalThis.localStorage ??= {
  getItem: (k) => (memory.has(k) ? memory.get(k) : null),
  setItem: (k, v) => memory.set(k, String(v)),
  removeItem: (k) => memory.delete(k),
  clear: () => memory.clear(),
};

const root = resolve(process.cwd());
const ssrEntry = resolve(root, "dist-ssr", "entry-prerender.js");
const { render } = await import(pathToFileURL(ssrEntry).href);
const html = render();
if (!html.includes("cs-landing__headline")) throw new Error("prerender: the landing hero is missing");

const indexPath = resolve(root, "dist", "index.html");
const index = readFileSync(indexPath, "utf8");
const MARK = "<!--prerender-landing-->";
if (!index.includes(MARK)) throw new Error(`prerender: ${MARK} not found in dist/index.html`);
writeFileSync(indexPath, index.replace(MARK, `<template id="cs-prerender">${html}</template>`));
rmSync(resolve(root, "dist-ssr"), { recursive: true, force: true });
console.log(`prerender: landing injected (${(html.length / 1024).toFixed(1)} KB)`);
