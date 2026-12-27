// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#10067) Exercise the real shadow DOM, including the edition filter and both input modes.
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, expect, it } from "vitest";

const script = readFileSync(new URL("../website/components/npm-compat-chart.js", import.meta.url), "utf8");
const windows: JSDOM[] = [];
afterEach(() => {
  for (const dom of windows.splice(0)) dom.window.close();
});

const measured = { status: "measured", wasmUs: 5, nodeUs: 2, ratio: 0.4 };
const failed = { status: "compile-error", diagnostic: "import(fileURL.href) reads an export with no Prepared home" };
const ok = { passed: 3, total: 3 };
function page(packages: object[], history: object = {}) {
  const dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only" });
  windows.push(dom);
  dom.window.eval(script);
  const el = dom.window.document.createElement("npm-compat-chart") as HTMLElement & {
    _render(data: unknown, history: object): void;
  };
  dom.window.document.body.append(el);
  el._render(
    {
      generatedAt: "2026-12-27T00:00:00Z",
      packages: packages.map((data, i) => ({
        name: "pkg-" + i,
        version: "1.0",
        entryFile: "index.js",
        compile: { success: true },
        validation: { validates: true },
        ...data,
      })),
    },
    history,
  );
  const root = el.shadowRoot!;
  const text = (selector: string) => root.querySelector(selector)?.textContent?.replace(/\s+/g, " ").trim();
  return { dom, root, text };
}

it("distinguishes a blocked API and both failed benchmarks from passing utility tests", () => {
  const { root, text } = page([
    {
      tests: { ...ok, packageApiWorkload: { status: "blocked", reason: "heap out of memory <img src=x>" } },
      perf: {
        lanes: {
          standaloneDynamic: failed,
          standalone: { status: "compile-error", diagnostic: "exceeded the 120000ms budget" },
        },
      },
    },
  ]);
  expect(text(".rows")).toContain("3/3");
  expect(text(".rows")).toContain("API check");
  expect(text(".rows")).toContain("Memory limit reached");
  expect(text(".standalone-dynamic-chart")).toContain("Unresolved dynamic import");
  expect(text(".standalone-precompiled-chart")).toContain("Time limit reached");
  expect(root.querySelector(".card img, .chart-empty svg")).toBeNull();
  expect(text(".speed-factor")).not.toContain("×");
});

it("keeps historical ratios dated and separate from the latest outcome", () => {
  const { text } = page(
    [
      {
        tests: { ...ok, packageApiWorkload: { passed: 1, total: 2 } },
        perf: { lanes: { standaloneDynamic: { ...failed, ratio: 0.99 }, standalone: measured } },
      },
    ],
    { runs: [{ generatedAt: "2026-12-01T10:00:00Z", packages: { "pkg-0": { standalone: { dynamic: 0.25 } } } }] },
  );
  expect(text(".rows")).toContain("1/2 matched Node");
  expect(text(".standalone-dynamic-chart .chart-legend")).toMatch(/history at .*2026/);
  expect(text(".standalone-dynamic-chart .lane-detail")).toContain("Unresolved dynamic import");
  expect(text(".standalone-precompiled-chart")).toContain("Wasm 5 µs · Node 2 µs");
  expect(text(".coverage")).toContain("0/1 dynamic speed");
  expect(text(".coverage")).toContain("1/1 static speed");
});

it("updates the counts when filtering, excluding stale, missing and unscored results", () => {
  const perf = { lanes: { standaloneDynamic: measured } };
  const { dom, root, text } = page([
    { tests: ok, perf, esEdition: { required: 5, requiredLabel: "ES5" } },
    { tests: ok, perf, refresh: { status: "stale" } },
    { tests: { passed: 1, total: 2 } },
    { tests: { passed: 0, total: 0 } },
    { tests: { passed: null, total: null } },
    {},
  ]);
  expect(text(".coverage")).toContain("2/6 test results");
  expect(text(".coverage")).toContain("1/6 all selected tests pass");
  expect(text(".coverage")).toContain("1/6 dynamic speed (+1 previous)");
  expect(text(".package-groups")).not.toMatch(/null\/null|0\/0|undefined\/undefined/);
  const unknown = root.querySelector<HTMLInputElement>("#es-unknown")!;
  unknown.checked = false;
  unknown.dispatchEvent(new dom.window.Event("change"));
  expect(text(".coverage")).toContain("1/1 test results");
  expect(text(".coverage")).toContain("1/1 dynamic speed");
});

it("shows a real entry timeout even when the suite passes", () => {
  const { text } = page([
    {
      tests: ok,
      compile: { success: false, timedOut: true },
      validation: { validates: false },
      perf: { lanes: { standaloneDynamic: { status: "result-mismatch" }, standalone: { status: "skipped" } } },
    },
  ]);
  expect(text(".badges")).toContain("compile failed");
  expect(text(".badges")).toContain("not validated");
  expect(text(".rows")).toContain("Time limit reached");
  expect(text(".speed-standalone-dynamic")).toBe("Result mismatch");
  expect(text(".speed-standalone-static")).toBe("Skipped");
});

it("keeps upstream registration counts separate from generated cases", () => {
  const { text } = page([{ tests: { ...ok, executed: 3, upstreamTestsSeen: 1 } }]);
  expect(text(".rows")).toContain("3 executed · upstream count 1");
  expect(text(".rows")).not.toContain("3 of 1");
});
