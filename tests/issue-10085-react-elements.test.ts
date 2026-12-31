// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { mergeNpmCompatPartials } from "../scripts/lib/npm-compat-partials.mjs";
import { packagePerfRecord } from "../scripts/lib/npm-compat-perf.mjs";
import {
  buildNpmCompatPerfDriver,
  getNpmCompatPerfSpec,
  NPM_COMPAT_PERF_BENCHMARK_EXPORT,
} from "./dogfood/npm-compat-perf-specs.mjs";
import { setupReact } from "./dogfood/setup-react.mjs";

const spec = getNpmCompatPerfSpec("react");
const generatedAt = "2026-12-27T00:00:00Z";
const previous = {
  generatedAt: "2026-12-26T00:00:00Z",
  packages: { react: { standalone: { dynamic: 3 } } },
};
const existingHistory = { schemaVersion: 1, runs: [previous] };

function aggregate(standaloneDynamic: object) {
  const perf = packagePerfRecord(spec.sampleOp, { standaloneDynamic }, spec.workloadId);
  return mergeNpmCompatPartials([{ packages: [{ name: "react", perf }] }], {
    generatedAt,
    existingHistory,
    expectedNames: ["react"],
  });
}

function ratios(pkg: object, history: object) {
  const dom = new JSDOM("", { runScripts: "outside-only" });
  try {
    dom.window.eval(readFileSync(new URL("../website/components/npm-compat-chart.js", import.meta.url), "utf8"));
    const chart = dom.window.document.createElement("npm-compat-chart") as HTMLElement & {
      _data: { generatedAt: string };
      _historyPoints(pkg: object, history: object): { snapshot: { standalone: { dynamic: number } } }[];
    };
    chart._data = { generatedAt };
    return chart._historyPoints(pkg, history).map(({ snapshot }) => snapshot.standalone.dynamic);
  } finally {
    dom.window.close();
  }
}

describe("#10085 React elements", () => {
  it("runs the same operation on the pinned public entry and both generated drivers", async () => {
    const { entryModulePath, pin } = setupReact();
    expect(spec.importPath).toBe(pin.entryModule);
    const url = pathToFileURL(entryModulePath).href;
    const react = await import(/* @vite-ignore */ url);
    expect(() => spec.nativeOperation({ ...react, cloneElement: (value: unknown) => value }, "test")).toThrow(
      /element mismatch/,
    );
    expect(() => spec.nativeOperation({ ...react, isValidElement: undefined }, "test")).toThrow(TypeError);
    for (const lane of ["standalone-static", "standalone-dynamic"] as const) {
      const driver = buildNpmCompatPerfDriver(spec, url, lane);
      const source = "data:text/javascript," + encodeURIComponent(driver);
      const run = (await import(/* @vite-ignore */ source))[NPM_COMPAT_PERF_BENCHMARK_EXPORT];
      for (const seed of [0, 6, 7]) {
        const dynamic = lane === "standalone-dynamic";
        const input = dynamic ? spec.dynamicInput(spec.staticInput, seed, 0) : spec.staticInput;
        const expected = spec.nativeOperation(react, input);
        expect(expected).toBe(dynamic ? 48 + (seed % 7) : 111);
        expect(run(3, seed)).toBe(3 * expected);
      }
    }
  });

  it("keeps the import probe in the archive and displays only the selected operation", () => {
    const { summary, perfRows, perfHistory } = aggregate({ status: "measured", ratio: 0.5 });
    expect(spec.workloadId).toBe("react-elements-v1");
    expect(perfRows[0].workloadId).toBe(spec.workloadId);
    expect(perfHistory.runs).toHaveLength(2);
    expect(perfHistory.runs[0]).toEqual(previous);
    expect(perfHistory.runs[1].packages.react.workloadId).toBe(spec.workloadId);
    expect(ratios(summary.packages[0], perfHistory)).toEqual([0.5]);
    const failed = aggregate({ status: "compile-error" }).summary.packages[0];
    expect(ratios(failed, perfHistory)).toEqual([0.5]);
    expect(ratios({ name: "react", perf: { workloadId: "react-elements-v2", lanes: {} } }, perfHistory)).toEqual([]);
    expect(ratios({ name: "react", perf: { lanes: {} } }, perfHistory)).toEqual([3]);
  });

  it("does not substitute old speeds for a failed or stale first measurement", () => {
    const { summary, perfRows, perfHistory } = aggregate({ status: "compile-error" });
    expect(perfRows).toEqual([]);
    expect(perfHistory).toEqual(existingHistory);
    expect(ratios(summary.packages[0], perfHistory)).toEqual([]);
    const measured = aggregate({ status: "measured", ratio: 0.5 });
    const stale = mergeNpmCompatPartials([], {
      expectedNames: ["react"],
      existingHistory,
      existingPackages: measured.summary.packages,
      allowStaleFallback: true,
    });
    expect(stale.perfHistory).toEqual(existingHistory);
    expect(ratios(stale.summary.packages[0], stale.perfHistory)).toEqual([]);
  });
});
