// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#11024) Below every speed chart stands what its figures were measured with.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { MANIFEST } from "../benchmarks/octane/fetch.mjs";
import { publishedOctane } from "../benchmarks/octane/publish.mjs";
import { measurementEnvironment } from "../scripts/lib/measurement-environment.mjs";
import { npmPerfRows } from "../scripts/lib/npm-compat-perf.mjs";
import { SETUPS, setupParts } from "../website/components/benchmark-setup.js";

const ROOT = join(import.meta.dirname, "..");
const read = (path: string) => JSON.parse(readFileSync(join(ROOT, path), "utf8"));
const environment = { node: "v25.7.0", v8: "14.1.146.11-node.20", cpu: "Some CPU", cpus: 4 };

it("names the days, versions and machines of all runs, each once", () => {
  const runs = [
    { measuredAt: "2027-01-01T10:00:00Z", environment },
    { measuredAt: "2026-12-30T10:00:00Z", environment: { ...environment, cpu: "Other CPU" } },
  ];
  expect(setupParts(SETUPS.npm.runs(runs))).toEqual([
    "Measured 30 December 2026 to 1 January 2027",
    "Node.js 25.7.0 (V8 14.1.146.11)",
    "Some CPU, 4 cores or Other CPU, 4 cores",
  ]);
});

it("names Wasmtime only for the benchmarks that run in it", () => {
  const toolVersions = { node: "v25.7.0", wasmtime: "wasmtime 46.0.1 (823d1b8f2 2026-06-24)" };
  const [, tools] = setupParts(SETUPS.wasmtime.runs({ generatedAt: "2027-01-01", toolVersions }));
  expect(tools).toBe("Node.js 25.7.0, Wasmtime 46.0.1");
  expect(setupParts(SETUPS.small.runs({ toolVersions }))).toEqual(["Node.js 25.7.0"]);
});

it("leaves out what a file does not say", () => {
  expect(setupParts(SETUPS.npm.runs([{}]))).toEqual([]);
});

it.each(Object.entries(SETUPS))("reads the published file of %s and names a command that exists", (_, setup) => {
  const [name] = setup.command.split(" ").slice(-1);
  expect(name in read("package.json").scripts || existsSync(join(ROOT, name))).toBe(true);
  const file = `benchmarks/results/${setup.file}`;
  const runs = setup.runs(read(existsSync(join(ROOT, file)) ? file : `website/public/${file}`));
  expect(runs.length).toBeGreaterThan(0);
});

it("records the machine of an Octane run, and the first run per round of the program", () => {
  const rows = Object.keys(MANIFEST.benchmarks).flatMap((bench) =>
    ["node", "ir", "ir-linear", "native"].map((lane) => ({ bench, lane, minUsPerRun: 1, coldUs: 30 })),
  );
  const report = { generatedAt: "2027-01-01T00:00:00.000Z", machine: measurementEnvironment(), rows };
  const published = publishedOctane(report, { programs: [] });
  expect(published.environment).toEqual(measurementEnvironment());
  for (const { bench, coldJsUs } of published.programs) {
    expect(coldJsUs).toBe(30 / MANIFEST.benchmarks[bench].minReps);
  }
});

it("keeps the machine of each npm package in its rows", () => {
  const perf = { lanes: { linearDynamic: { status: "measured", wasmUs: 1, nodeUs: 1 } } };
  const [row] = npmPerfRows([{ name: "a", measuredAt: "2027-01-01T00:00:00.000Z", environment, perf }]);
  expect(row).toMatchObject({ measuredAt: "2027-01-01T00:00:00.000Z", environment });
});
