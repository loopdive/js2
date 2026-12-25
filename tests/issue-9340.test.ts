// #9340 — browsers recolour pages that don't say whether they support dark mode: Safari's
// Adaptive Dark Mode and Chrome's automatic dark theme turned white buttons dark grey.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const WEBSITE = join(import.meta.dirname, "..", "website");
const pages = readdirSync(WEBSITE, { recursive: true, encoding: "utf8" }).filter(
  (path) => path.endsWith(".html") && !path.includes("node_modules"),
);

describe("#9340 — the website's pages", () => {
  it.each(pages)("%s declares its colour scheme", (path) => {
    const html = readFileSync(join(WEBSITE, path), "utf8");
    expect(html).toMatch(/<meta name="color-scheme" content="light dark"|^\s*color-scheme: (dark|light);/m);
  });
});
