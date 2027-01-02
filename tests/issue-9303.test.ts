// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #9303 — the blog post reads one figure per backend from the published results and names its dates.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";
import { CONFORMANCE_SCRIPTS, conformanceScript, measured } from "./helpers/landing-page.js";

const read = (path: string) => readFileSync(resolve(import.meta.dirname, "../website", path), "utf8");
const html = read("blog/index.html");
const report = (target: "standalone" | "linear", pass: number, timestamp: string) =>
  measured(target, {
    timestamp,
    summary: { pass, fail: 90 - pass, compile_error: 8, compile_timeout: 2, skip: 0, total: 100 },
  });

/** Runs the page's inline script against `files`, keyed by their path below results/. */
async function boot(files: Record<string, unknown>) {
  const dom = new JSDOM(html, { url: "https://example.test/blog/", runScripts: "outside-only" });
  const requests: string[] = [];
  dom.window.fetch = (async (url: string) => {
    const path = new URL(url, dom.window.location.href).pathname.split("/results/")[1]!;
    requests.push(path);
    return { ok: path in files, json: async () => files[path] };
  }) as never;
  for (const name of CONFORMANCE_SCRIPTS) dom.window.eval(conformanceScript(name));
  const { document } = dom.window;
  dom.window.eval([...document.querySelectorAll("script:not([src])")].map((node) => node.textContent).join("\n"));
  const cell = (backend: string) => document.querySelector(`[data-backend="${backend}"]`)!;
  await vi.waitFor(() => expect(document.body.textContent).not.toContain("Loading…"));
  await new Promise((done) => setTimeout(done));
  return { document, cell, requests };
}
const WASMGC = "test262-standalone-ir-report.json";
const LINEAR = "ir/linear/test262-standalone-ir-report.json";

describe("#9303 blog post", () => {
  it("shows linear memory with the others in a line, and dates the numbers by the older run", async () => {
    const { document, cell, requests } = await boot({
      [WASMGC]: report("standalone", 80, "2026-12-25T04:00:00Z"),
      [LINEAR]: report("linear", 60, "2026-12-24T12:00:00Z"),
    });
    const donut = cell("linear").querySelector("t262-donut")!;
    expect([donut.getAttribute("pass"), donut.getAttribute("ce")]).toEqual(["60", "10"]);
    expect(document.querySelector(".other-targets")!.textContent).toBe("WasmGC 80.0%, 80 of 100 · Native not measured");
    expect(document.querySelector("#numbers-date time")!.textContent).toBe("24 December 2026");
    expect(requests.every((path) => path === WASMGC || path.startsWith("ir/"))).toBe(true);
  });

  it("says that a backend is not measured instead of showing an older lane", async () => {
    const { document, cell } = await boot({ [WASMGC]: report("standalone", 80, "2026-12-25T04:00:00Z") });
    expect(cell("linear").textContent).toMatch(/^Not measured yetLinear memory/);
    expect(document.querySelector<HTMLElement>("#numbers-date")!.hidden).toBe(false);
  });

  it("names its publication date", () => {
    expect(html).toContain('<time datetime="2026-07-03">3 July 2026</time>');
  });
});
