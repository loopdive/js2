// @vitest-environment jsdom
// #8911 — the npm page lists every package of the sample-call set.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { mount } from "./helpers/npm-page.js";

const ROOT = resolve(import.meta.dirname, "..");
const results = JSON.parse(readFileSync(resolve(ROOT, "benchmarks/results/npm-sample-calls.json"), "utf8"));

const render = (files: Record<string, unknown>) =>
  mount("npm-sample-calls", files, { src: "results", "parents-src": "parents" });

describe("#8911 <npm-sample-calls>", () => {
  it("shows one row per package of the committed results", async () => {
    const root = await render({ results });
    const names = [...root.querySelectorAll("tbody a")].map((link) => link.textContent);
    expect(names.sort()).toEqual(results.packages.map((pkg: { name: string }) => pkg.name).sort());
  });

  it("keeps the packages that others bring along behind the rest of their group (#11020)", async () => {
    const base = { version: "1.0.0", matched: 1, total: 1 };
    const packages = [
      { ...base, name: "ansi", outcome: "matches" },
      { ...base, name: "react", outcome: "matches" },
      { ...base, name: "broken", outcome: "stops" },
    ];
    const root = await render({
      results: { packages, generatedAt: "2026-12-31", commit: "abc", node: "22" },
      parents: { ansi: "jest" },
    });
    expect([...root.querySelectorAll("tbody a")].map((link) => link.textContent)).toEqual(["react", "ansi", "broken"]);
    expect(root.querySelectorAll(".version")[1]!.textContent).toBe("1.0.0 · also installed by jest");
    const links = [...root.querySelectorAll("npm-package-links")];
    expect(links.map((link) => link.getAttribute("package-version"))).toEqual([
      "react@1.0.0",
      "ansi@1.0.0",
      "broken@1.0.0",
    ]);
  });

  it("filters by outcome", async () => {
    const root = await render({ results });
    const refused = [...root.querySelectorAll("button")].find((button) => button.textContent!.startsWith("Does not"))!;
    refused.click();
    const visible = [...root.querySelectorAll<HTMLElement>("tbody tr")].filter((row) => !row.hidden);
    expect(refused.textContent).toBe(`Does not compile · ${visible.length}`);
    expect(new Set(visible.map((row) => row.dataset.outcome))).toEqual(new Set(["refused"]));
  });

  it("says so when the results cannot be loaded", async () => {
    const root = await render({});
    expect(root.textContent).toContain("failed to load: HTTP 404");
  });

  it("is copied to the published site", () => {
    const build = readFileSync(resolve(ROOT, "scripts/build-pages.js"), "utf8");
    expect(build).toContain('"npm-sample-calls.js"');
    expect(build).toContain('"npm-sample-calls"');
  });
});
