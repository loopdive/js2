// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { execFileSync } from "node:child_process";
import { lstatSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Script } from "node:vm";
import { expect, it, vi } from "vitest";
import { programScript, SCRIPT_GLOBAL } from "../benchmarks/cold/script.mjs";
import { packagePerfEntry } from "../scripts/lib/npm-compat-driver-program.mjs";
import { packagePerfLimits } from "../scripts/lib/npm-compat-limits.mjs";
import { resolvedProgram } from "../scripts/lib/resolved-program.mjs";
import { compilePreparedBenchmark } from "../src/benchmarks/prepared-compile.js";
import { buildNpmCompatPerfDriver, NPM_COMPAT_PERF_BENCHMARK_EXPORT } from "./dogfood/npm-compat-perf-specs.mjs";
import { packageEntryCompileOptions, PACKAGE_ENTRY_LIMITS } from "./dogfood/package-entry-harness.mjs";
import { popularSpecs } from "./dogfood/popular/operations.mjs";
import { setupPopular, whichPath } from "./dogfood/popular/setup.mjs";

const spec = popularSpecs.which;
const installed = it.runIf(process.env.DOGFOOD_WHICH === "1");
const commands = [...spec.samples, "js2-noexec"];
const expectedPaths = [whichPath + "/node", null, whichPath + "/npm", null];

function fixture() {
  const setup = setupPopular("which");
  return { ...packagePerfEntry(setup, { importPath: setup.pin.entryModule }), privateFs: setup.privateFs };
}

it("keeps all three commands and requires two hits on the private search path", () => {
  expect(spec.samples).toEqual(["node", "js2-nonexistent-xyz", "npm"]);
  expect(spec.expectedSamples).toEqual([1, 0, 1]);
  expect(packageEntryCompileOptions("which")).toMatchObject({ platform: "node", privateFs: true });
  expect(packagePerfLimits("which")).toEqual(PACKAGE_ENTRY_LIMITS);
  for (const lane of ["standalone-static", "standalone-dynamic"]) {
    const driver = buildNpmCompatPerfDriver(spec, "./which.js", lane);
    expect(driver).toContain(JSON.stringify(whichPath));
  }
});

installed(
  "checks both generated drivers against which.sync with an empty host PATH",
  async () => {
    const { url, privateFs } = fixture();
    const root = join(import.meta.dirname, "..");
    expect(process.cwd()).toBe(root);
    expect(readdirSync(whichPath).sort()).toEqual(["js2-noexec", "node", "npm"]);
    for (const command of ["node", "npm", "js2-noexec"]) {
      const info = lstatSync(join(whichPath, command));
      expect(info.isFile()).toBe(true);
      expect(info.size).toBe(0);
      expect(privateFs["/" + whichPath + "/" + command]).toEqual({ text: "", mode: info.mode & 0o777 });
    }
    const api = await import(/* @vite-ignore */ url);
    const lookup = vi.spyOn(api.default, "sync");
    try {
      expect(commands.map((command) => spec.nativeOperation(api, command))).toEqual([1, 0, 1, 0]);
      expect(lookup.mock.calls).toEqual(commands.map((cmd) => [cmd, { path: whichPath, nothrow: true }]));
      expect(lookup.mock.results.map(({ value }) => value)).toEqual(expectedPaths);
    } finally {
      lookup.mockRestore();
    }
    expect(() => spec.nativeOperation(api, spec.dynamicInput(spec.staticInput, -1, 0))).toThrow(TypeError);
    for (const lane of ["standalone-static", "standalone-dynamic"]) {
      const source =
        buildNpmCompatPerfDriver(spec, url, lane) +
        `\nconsole.log(JSON.stringify([0,1,2].map(seed => ${NPM_COMPAT_PERF_BENCHMARK_EXPORT}(1, seed))))`;
      const out = execFileSync(process.execPath, ["--input-type=module", "--eval", source], {
        cwd: root,
        env: { ...process.env, PATH: "" },
        encoding: "utf8",
      });
      expect(JSON.parse(out)).toEqual(lane === "standalone-static" ? [1, 1, 1] : spec.expectedSamples);
    }
  },
  200_000,
);

// Keep the timed loop intact. Check the full lookup values, including the mode-0644 file,
// in a second test-only export of the same driver.
async function checkedDriver() {
  const { driverRoot, specifier, privateFs } = fixture();
  const path = join(driverRoot, `.which-control-${process.pid}.mjs`);
  const source =
    buildNpmCompatPerfDriver(spec, specifier, "standalone-dynamic") +
    `
export function exact(seed, expected) {
  ${spec.helperSource}
  const command = ${JSON.stringify(commands)}[seed];
  const result = api.sync(command, { path, nothrow: true });
  return Number(result === ${JSON.stringify(expectedPaths)}[expected]);
}`;
  writeFileSync(path, source, { flag: "wx" });
  try {
    return await resolvedProgram(
      driverRoot,
      path,
      [
        { name: NPM_COMPAT_PERF_BENCHMARK_EXPORT, arity: 2 },
        { name: "exact", arity: 2 },
      ],
      { platform: spec.platform, privateFs },
    );
  } finally {
    rmSync(path);
  }
}

type Guest = Record<string, (...args: number[]) => number>;

function checkResults(exports: Guest) {
  const run = exports[NPM_COMPAT_PERF_BENCHMARK_EXPORT]!;
  expect([0, 1, 2].map((seed) => run(1, seed))).toEqual(spec.expectedSamples);
  expect(run(6, 0)).toBe(4);
  const exact = exports.exact!;
  for (const [seed, command] of commands.entries()) expect(exact(seed, seed), command).toBe(1);
  expect(exact(0, 2)).toBe(0); // Two successful lookups still have different paths.
  expect(exact(3, 0)).toBe(0);
}

installed(
  "checks exact paths and rejected commands in the cold JavaScript bundle",
  async () => {
    const context: Record<string, Guest> = {};
    new Script(await programScript(await checkedDriver())).runInNewContext(context);
    checkResults(context[SCRIPT_GLOBAL]!);
  },
  200_000,
);

installed(
  "checks exact paths, rejected commands and the repeated which.sync loop in import-free Wasm",
  async () => {
    const built = await compilePreparedBenchmark(await checkedDriver(), { target: "standalone" });
    if (!built.ok) throw new Error(built.error);
    const module = new WebAssembly.Module(built.binary);
    expect(WebAssembly.Module.imports(module)).toEqual([]);
    const exports = new WebAssembly.Instance(module, {}).exports as Guest;
    exports.__module_init?.();
    checkResults(exports);
    // A negative seed produces an invalid command. It must not be reported as a miss.
    expect(() => exports[NPM_COMPAT_PERF_BENCHMARK_EXPORT]!(1, -1)).toThrow(WebAssembly.Exception);
  },
  PACKAGE_ENTRY_LIMITS.timeoutMs,
);
