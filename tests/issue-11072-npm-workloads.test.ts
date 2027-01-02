// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#11072) The speed test of an npm package does real work: the same function runs in Node and in the driver, its
// result depends on the package, and one call takes longer than an empty one could.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildNpmCompatPerfDriver, NPM_COMPAT_PERF_BENCHMARK_EXPORT } from "./dogfood/npm-compat-perf-specs.mjs";
import { popularSpecs } from "./dogfood/popular/operations.mjs";
import { catalogSpecs } from "./dogfood/workloads/catalog.mjs";
import { workload } from "./dogfood/workloads/workload.mjs";

const PROBE = fileURLToPath(new URL("./dogfood/workloads/run-in-node.mjs", import.meta.url));
/** An empty call, a property read or one comparison takes some nanoseconds on any machine. */
const LEAST_US = 0.3;

/** In a process of their own: packages keep what they read from the environment when they are loaded. */
function runInNode(names: string[]) {
  const env = { ...process.env, NODE_ENV: "production" };
  return JSON.parse(execFileSync(process.execPath, ["--import", "tsx", PROBE, ...names], { encoding: "utf8", env }));
}

function expectRealWork(names: string[]) {
  const rows = runInNode(names);
  expect(Object.keys(rows)).toEqual(names);
  for (const [name, { results, again, driver, us }] of Object.entries<any>(rows)) {
    for (const result of results) expect(result, name).toEqual(expect.any(Number));
    expect(
      results.some((result: number) => result !== 0),
      name,
    ).toBe(true);
    expect(again, name).toEqual(results);
    if (driver) expect(driver, name).toEqual(results);
    expect(us, `${name} times nearly nothing`).toBeGreaterThan(LEAST_US);
  }
}

describe("#11072 workloads of the npm packages", () => {
  it("does real work, with the same result each time, for every package with a tarball of its own", () => {
    expectRealWork(Object.keys(catalogSpecs));
  }, 180_000);

  // Installs the 50 packages from their lockfile.
  it.runIf(process.env.DOGFOOD_POPULAR === "1")(
    "does real work for the most downloaded packages",
    () => expectRealWork(Object.keys(popularSpecs)),
    300_000,
  );

  it("runs one function in Node and in both drivers", async () => {
    const source = "export const add = (a, b) => a + b; export default add;";
    const url = `data:text/javascript,${encodeURIComponent(source)}`;
    const spec = workload(
      "a sum",
      ["a", "bcd", "ef"],
      ({ add, sum }: any) => {
        const ten = add(4, 6);
        return (text: string) => sum(text.length, ten);
      },
      { names: ["add"], parts: { sum: `${url}#default` } },
    );
    const namespace = { add: (a: number, b: number) => a + b, sum: (a: number, b: number) => a + b };
    expect(spec.samples.map((text: string) => spec.nativeOperation(namespace, text))).toEqual([11, 13, 12]);
    for (const [lane, expected] of [
      ["standalone-static", 33],
      ["standalone-dynamic", 36],
    ] as const) {
      const driver = buildNpmCompatPerfDriver(spec, url, lane);
      const run = (await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(driver)}`))[
        NPM_COMPAT_PERF_BENCHMARK_EXPORT
      ];
      expect(run(3, 7)).toBe(expected);
    }
  });

  it("gives a changed workload another id, so that no chart continues the old one", () => {
    const start = () => (text: string) => text.length;
    const { workloadId } = workload("length", ["a", "b"], start);
    expect(workload("renamed", ["a", "b"], start).workloadId).toBe(workloadId);
    expect(workload("length", ["a", "c"], start).workloadId).not.toBe(workloadId);
    expect(workload("length", ["a", "b"], () => (text: string) => text.length + 1).workloadId).not.toBe(workloadId);
    const all = Object.values<any>({ ...popularSpecs, ...catalogSpecs }).map((spec) => spec.workloadId);
    // lodash and lodash-es do the same work.
    expect(new Set(all).size).toBe(all.length - 1);
  });
});
