// #8911 — the npm page lists every package of the sample-call set.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "..");
const component = readFileSync(resolve(ROOT, "website/components/npm-sample-calls.js"), "utf8");
const results = JSON.parse(readFileSync(resolve(ROOT, "benchmarks/results/npm-sample-calls.json"), "utf8"));

async function render(response: { ok: boolean; status: number; json: () => Promise<unknown> }) {
  const { window } = new JSDOM('<npm-sample-calls src="results.json"></npm-sample-calls>', {
    runScripts: "outside-only",
  });
  window.fetch = async () => response as Response;
  window.eval(component);
  await new Promise((done) => setTimeout(done, 0));
  return window.document.querySelector("npm-sample-calls")!.shadowRoot!;
}

describe("#8911 <npm-sample-calls>", () => {
  it("shows one row per package of the committed results", async () => {
    const root = await render({ ok: true, status: 200, json: async () => results });
    const names = [...root.querySelectorAll("tbody a")].map((link) => link.textContent);
    expect(names.sort()).toEqual(results.packages.map((pkg: { name: string }) => pkg.name).sort());
  });

  it("filters by outcome", async () => {
    const root = await render({ ok: true, status: 200, json: async () => results });
    const refused = [...root.querySelectorAll("button")].find((button) => button.textContent!.startsWith("Does not"))!;
    refused.click();
    const visible = [...root.querySelectorAll<HTMLElement>("tbody tr")].filter((row) => !row.hidden);
    expect(refused.textContent).toBe(`Does not compile · ${visible.length}`);
    expect(new Set(visible.map((row) => row.dataset.outcome))).toEqual(new Set(["refused"]));
  });

  it("says so when the results cannot be loaded", async () => {
    const root = await render({ ok: false, status: 404, json: async () => null });
    expect(root.textContent).toContain("failed to load: HTTP 404");
  });

  it("is copied to the published site", () => {
    const build = readFileSync(resolve(ROOT, "scripts/build-pages.js"), "utf8");
    expect(build).toContain('"npm-sample-calls.js"');
    expect(build).toContain('"npm-sample-calls"');
  });
});
