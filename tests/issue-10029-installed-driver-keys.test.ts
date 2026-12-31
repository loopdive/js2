// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { resolvedDriverProgram } from "../scripts/lib/npm-compat-driver-program.mjs";
import { compilePreparedBenchmark } from "../src/benchmarks/prepared-compile.ts";
import { buildNpmCompatPerfDriver, NPM_COMPAT_PERF_BENCHMARK_EXPORT } from "./dogfood/npm-compat-perf-specs.mjs";

const spec = {
  importClause: "{ count }",
  staticInput: "abc",
  dynamicSource: "__npmCompatStaticInput + seed",
  operation: "count(input)",
};

const nested = "node_modules/outer/node_modules/@scope/counter";
const loader = "exports.load = fileURL => import(fileURL.href);";

// Both the configuration reader and the hoisted dependency have computed imports.
async function programAt(directory: string, lane: string) {
  const root = mkdtempSync(join(tmpdir(), "js2-10029-"));
  try {
    const pkg = join(root, directory);
    const dep = join(root, "node_modules/dep");
    mkdirSync(pkg, { recursive: true });
    mkdirSync(dep, { recursive: true });
    writeFileSync(join(dep, "package.json"), '{"main":"index.js"}');
    writeFileSync(join(dep, "index.js"), `${loader} exports.count = s => s.length;`);
    writeFileSync(join(pkg, "package.json"), '{"type":"commonjs"}');
    writeFileSync(
      join(pkg, "api.js"),
      'const { load } = require("./config.js"); const { count } = require("dep"); module.exports = { count, load };',
    );
    writeFileSync(join(pkg, "config.js"), loader);
    const driver = directory === nested ? join(root, "node_modules/alias") : pkg;
    if (driver !== pkg) symlinkSync(pkg, driver, "dir");
    return await resolvedDriverProgram(driver, lane, buildNpmCompatPerfDriver(spec, "./api.js", lane));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it.each([
  ["standalone-static", "node_modules/counter", [3], 9],
  ["standalone-dynamic", nested, [3, 123], 18],
] as const)("keeps the installed package in the %s graph", async (lane, directory, args, checksum) => {
  const program = await programAt(directory, lane);
  const build = await compilePreparedBenchmark(program, { target: "standalone" });
  if (!build.ok) throw new Error(build.error);
  expect(program.projectResolutions[`./${directory}/api.js`]).toMatchObject({
    "./config.js": `./${directory}/config.js`,
    dep: "./node_modules/dep/index.js",
  });
  const { instance } = await WebAssembly.instantiate(build.binary, {});
  const exports = instance.exports as Record<string, (...args: number[]) => number>;
  exports.__module_init?.();
  const run = exports[NPM_COMPAT_PERF_BENCHMARK_EXPORT];
  expect(run).toHaveLength(args.length);
  expect(run(...args)).toBe(checksum);
});

it("still checks a computed import in application code against the typed entry", async () => {
  const program = await programAt("app", "standalone-static");
  expect(program.projectResolutions["./api.js"]["./config.js"]).toBe("./config.js");
  const build = await compilePreparedBenchmark(program, { target: "standalone" });
  expect(build).toMatchObject({
    ok: false,
    stage: "refused",
    error: "import(fileURL.href) reads an export with no Prepared home",
  });
});
