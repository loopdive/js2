// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8054 — the npm-compat speed history switched from the ordinary compiler to the Prepared path. A series must not
// draw one unlabelled line across the switch: it breaks there, and a marker names the path the later points measure.
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";

const script = readFileSync(new URL("../website/components/npm-compat-chart.js", import.meta.url), "utf8");
const windows: JSDOM[] = [];
afterEach(() => {
  for (const dom of windows.splice(0)) dom.window.close();
});

function render(lanes: object, history: object) {
  const dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only", pretendToBeVisual: true });
  windows.push(dom);
  dom.window.eval(script);
  const element = dom.window.document.createElement("npm-compat-chart") as HTMLElement & {
    _render: (data: unknown, history: unknown) => void;
  };
  dom.window.document.body.append(element);
  element._render(
    {
      generatedAt: "2026-12-16T00:00:00.000Z",
      performanceMethodology: { compilerPath: "prepared-ir" },
      packages: [
        {
          name: "pkg",
          version: "1.0.0",
          entryFile: "index.js",
          compile: { success: true },
          perf: { lanes },
        },
      ],
    },
    history,
  );
  return element.shadowRoot!;
}

const lane = { status: "measured", wasmUs: 2, nodeUs: 1, ratio: 0.5 };
const speedChart = (history: object) =>
  render({ standaloneDynamic: lane }, history).querySelector(".standalone-dynamic-chart svg")!;

const run = (day: number, compilerPath?: string) => ({
  generatedAt: `2026-12-${String(day).padStart(2, "0")}T00:00:00.000Z`,
  ...(compilerPath ? { compilerPath } : {}),
  packages: { pkg: { jsHost: {}, standalone: { dynamic: day / 10 } } },
});

describe("#8054 npm-compat speed history across the Prepared switch", () => {
  it("breaks the series at the switch and marks it with the new compile path", () => {
    const svg = speedChart({ runs: [run(1), run(2), run(3, "prepared-ir")] });
    const markers = [...svg.querySelectorAll("line title")].map((title) => title.textContent);
    expect(markers).toEqual(["Compile path switched to prepared-ir"]);
    const line = svg.querySelector('path[fill="none"]')!.getAttribute("d")!;
    // Ordinary runs 1-2, then Prepared runs 3 and the current report: two segments, each starting with a move.
    expect(line.match(/M /g)).toHaveLength(2);
  });

  it("draws one unmarked series when every run is on one path", () => {
    const svg = speedChart({ runs: [run(1, "prepared-ir"), run(2, "prepared-ir")] });
    expect(svg.querySelectorAll("line title")).toHaveLength(0);
    expect(svg.querySelector('path[fill="none"]')!.getAttribute("d")!.match(/M /g)).toHaveLength(1);
  });
});

describe("#9175 npm-compat chart with multiple backends", () => {
  const legend = (lanes: object) =>
    [...render(lanes, { runs: [] }).querySelectorAll(".standalone-dynamic-chart .chart-legend-item")].map((item) =>
      item.textContent!.replace(/\s+/g, " ").trim(),
    );

  it("draws linear memory beside WasmGC and names both", () => {
    const items = legend({ standaloneDynamic: lane, linearDynamic: { ...lane, wasmUs: 4, ratio: 0.25 } });
    expect(items).toHaveLength(2);
    expect(items[0]).toMatch(/^WasmGC .*2/);
    expect(items[1]).toMatch(/^Linear memory .*4/);
  });

  it("says so when the linear lane has no measurement", () => {
    const items = legend({ standaloneDynamic: lane, linearDynamic: { status: "compile-error" } });
    expect(items[1]).toBe("Linear memory not measured");
  });

  it("names the sole measured backend without inventing other series", () => {
    const items = legend({ standaloneDynamic: lane });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatch(/^WasmGC /);
  });

  it("names the native executable beside WasmGC without inventing a linear series", () => {
    const nativeDynamic = { ...lane, placement: "native", wasmUs: 4, ratio: 0.25 };
    const items = legend({ standaloneDynamic: lane, nativeDynamic });
    expect(items).toHaveLength(2);
    expect(items[0]).toMatch(/^Native .*4/);
    expect(items[1]).toMatch(/^WasmGC .*2/);
    const panel = render({ standaloneDynamic: lane, nativeDynamic }, { runs: [] });
    expect(panel.textContent).toContain("Native 4 µs");
  });
});
