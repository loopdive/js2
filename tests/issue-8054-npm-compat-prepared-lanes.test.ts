// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8054 slice 3 — the npm-compat perf lanes compile on the Prepared whole-program path. The generic driver keeps
// its state inside the exported function, calls the imported bindings directly and accumulates `Number(...)`, so a
// package the Prepared path can compile measures; one it cannot is a failed lane with the refusal (#3904).
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.ts";
import { compileMulti } from "../src/test262/test262-prepared-entry.ts";
import { loadRuntimeInput } from "./dogfood/acorn-runtime-input.mjs";
import { acornDriverProgram, resolvedDriverProgram } from "../scripts/lib/npm-compat-driver-program.mjs";
import {
  buildNpmCompatPerfDriver,
  getNpmCompatPerfSpec,
  labelDriverShapeRefusal,
  NPM_COMPAT_PERF_BENCHMARK_EXPORT,
  NPM_COMPAT_PERF_LANE_ARITY,
} from "./dogfood/npm-compat-perf-specs.mjs";

const CLSX_LIKE = `export function clsx(first, second) { return first + " " + second; }\n`;
const nativeClsx = { clsx: (first: string, second: string) => `${first} ${second}` };

async function runLane(lane: "standalone-static" | "standalone-dynamic", iterations: number, seed: number) {
  const driver = buildNpmCompatPerfDriver(getNpmCompatPerfSpec("clsx"), "./clsx.mjs", lane);
  const typed = typedEntryProgram(driver, [
    { name: NPM_COMPAT_PERF_BENCHMARK_EXPORT, arity: NPM_COMPAT_PERF_LANE_ARITY[lane] },
  ]);
  const build = await compilePreparedBenchmark(
    { files: { "clsx.mjs": CLSX_LIKE, ...typed.files }, entry: typed.entry },
    { target: "standalone" },
  );
  if (!build.ok) throw new Error(`${build.stage}: ${build.error}`);
  const { instance } = await WebAssembly.instantiate(build.binary, {});
  const exports = instance.exports as Record<string, (...args: number[]) => number>;
  exports.__module_init?.();
  return exports[NPM_COMPAT_PERF_BENCHMARK_EXPORT](iterations, seed);
}

describe("#8054 npm-compat perf lanes on the Prepared path", () => {
  it("a generic static driver compiles host-free and matches the native checksum", async () => {
    const spec = getNpmCompatPerfSpec("clsx");
    expect(await runLane("standalone-static", 3, 0)).toBe(3 * spec.nativeOperation(nativeClsx, spec.staticInput));
  });

  it("a generic dynamic driver takes its seed after compilation", async () => {
    const spec = getNpmCompatPerfSpec("clsx");
    let expected = 0;
    for (let index = 0; index < 3; index++) {
      expected += spec.nativeOperation(nativeClsx, spec.dynamicInput(spec.staticInput, 4381, index));
    }
    expect(await runLane("standalone-dynamic", 3, 4381)).toBe(expected);
  });

  it("loads the Acorn benchmark input after instantiation and replaces it without any suffix", async () => {
    // Expose the exact length the parser received through the normal checksum.
    const parser = "export function parse(text) { return { body: text }; } // unique-parser-marker";
    const program = acornDriverProgram(parser);
    expect(program.files["acorn.mjs"]).toBe(parser);
    for (const [file, text] of Object.entries(program.files)) {
      if (file !== "acorn.mjs") expect(text).not.toContain("unique-parser-marker");
    }
    program.files["driver.ts"] += `
      export function unit(i: number): number { return +runtimeInputBuffer.source.charCodeAt(i); }
    `;
    const build = await compilePreparedBenchmark(program, { target: "standalone" });
    if (!build.ok) throw new Error(`${build.stage}: ${build.error}`);
    const { instance } = await WebAssembly.instantiate(build.binary, {});
    const exports = instance.exports as Record<string, (...args: number[]) => number>;
    exports.__module_init?.();
    const batch = exports[NPM_COMPAT_PERF_BENCHMARK_EXPORT]!;
    expect(batch.length).toBe(1);
    expect(() => loadRuntimeInput({ [NPM_COMPAT_PERF_BENCHMARK_EXPORT]: batch }, parser)).toThrow(/resetSource/);
    const { appendSourceBlock64, appendSourceBlock, ...singles } = exports;
    expect(appendSourceBlock64).toHaveLength(64);
    expect(appendSourceBlock).toHaveLength(32);
    const split = "x".repeat(63) + "🙂" + "\u0000\udc00\ud800".repeat(11);
    const acrossChunks = Array.from({ length: 2050 }, (_, i) => String.fromCharCode(i)).join("");
    const widths: number[] = [];
    const count =
      (invoke: (...args: number[]) => number) =>
      (...units: number[]) => {
        widths.push(units.length);
        return invoke(...units);
      };
    const counted = {
      ...exports,
      appendSourceBlock64: count(appendSourceBlock64!),
      appendSourceBlock: count(appendSourceBlock!),
      appendSourceUnit: count(exports.appendSourceUnit!),
    };
    loadRuntimeInput(counted, split);
    expect(widths).toEqual([64, 32, 1, 1]);
    for (const api of [exports, { ...singles, appendSourceBlock }, singles]) {
      for (const text of [acrossChunks, "x".repeat(511) + "🙂", parser, split, "Z".repeat(split.length), ""]) {
        loadRuntimeInput(api, text);
        expect(batch(3)).toBe(3 * text.length);
        const units = Array.from({ length: text.length }, (_, i) => exports.unit!(i));
        expect(String.fromCharCode(...units)).toBe(text);
      }
    }
  });

  it("skips the Acorn static lane and never builds an embedded self-parse", () => {
    const source = readFileSync(join(__dirname, "..", "scripts", "generate-npm-compat-report.mjs"), "utf-8");
    const acorn = source.slice(
      source.indexOf("async function perfAcorn("),
      source.indexOf("function packagePerfFailure("),
    );
    expect(acorn).toContain('skippedPerfLane("standalone", "compile-time-static")');
    expect(acorn).toContain("loadRuntimeInput(exports, source)");
    expect(acorn).toContain("parse(source, parseOptions)");
    expect(acorn).not.toMatch(/runtimeSeed|chunkedStringArray|staticOperationExport|npm-compat-runtime/);
  });

  it("a package graph resolved on disk keeps its bare-specifier edges", async () => {
    // Two packages: `pkg` imports `dep` by its bare name. Without the resolver's edges the in-memory checker cannot
    // find `dep`, and the call to `twice` has no exact AST-site plan.
    const root = mkdtempSync(join(tmpdir(), "js2-8054-bare-"));
    try {
      const write = (file: string, text: string) => {
        mkdirSync(join(root, file, ".."), { recursive: true });
        writeFileSync(join(root, file), text);
      };
      const manifest = (name: string) => JSON.stringify({ name, type: "module", main: "index.js" });
      write("node_modules/dep/package.json", manifest("dep"));
      write("node_modules/dep/index.js", "export function twice(x) { return x * 2; }\n");
      write("node_modules/pkg/package.json", manifest("pkg"));
      write(
        "node_modules/pkg/index.js",
        'import { twice } from "dep";\nexport function op(x) { return twice(x) + 1; }\n',
      );
      const driver = `import { op } from "pkg";
export function ${NPM_COMPAT_PERF_BENCHMARK_EXPORT}(iterations) {
  let sum = 0;
  for (let i = 0; i < iterations; i += 1) sum += Number(op(i));
  return sum;
}
`;
      const program = await resolvedDriverProgram(root, "standalone-static", driver);
      expect(program.projectResolutions).toMatchObject({
        "./node_modules/pkg/index.js": { dep: "./node_modules/dep/index.js" },
      });
      const build = await compilePreparedBenchmark(program, { target: "standalone" });
      if (!build.ok) throw new Error(`${build.stage}: ${build.error}`);
      const { instance } = await WebAssembly.instantiate(build.binary, {});
      const exports = instance.exports as Record<string, (...args: number[]) => number>;
      exports.__module_init?.();
      expect(exports[NPM_COMPAT_PERF_BENCHMARK_EXPORT](3)).toBe(1 + 3 + 5);

      const { projectResolutions: _edges, ...withoutEdges } = program;
      const refused = await compilePreparedBenchmark(withoutEdges, { target: "standalone" });
      expect(refused.ok).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects import edges whose importer or target is not a supplied source", async () => {
    const files = {
      "./main.js": 'import { x } from "dep";\nexport const y = x;\n',
      "./dep.js": "export const x = 1;\n",
    };
    const request = (projectResolutions: unknown) =>
      compileMulti(files, "./main.js", {
        target: "standalone",
        allowJs: true,
        wholeProgram: { kind: "prepared-program-required", version: 1 },
        projectResolutions: projectResolutions as Record<string, Record<string, string>>,
      });
    await expect(request({ "./main.js": { dep: "./missing.js" } })).rejects.toThrow(
      "test262 prepared entry: projectResolutions target of ./main.js -> dep is not a supplied source",
    );
    await expect(request({ "./other.js": { dep: "./dep.js" } })).rejects.toThrow(
      "test262 prepared entry: projectResolutions importer is not a supplied source: ./other.js",
    );
    await expect(request({ "./main.js": { dep: 7 } })).rejects.toThrow("is not a supplied source");
    await expect(request({ "./main.js": null })).rejects.toThrow(
      "test262 prepared entry: projectResolutions of ./main.js must be a record",
    );
  });

  it("labels a refusal of the driver's own default or namespace binding as the driver's (#8093)", () => {
    const notInScope = (id: string) =>
      `abort-body: 1 abort body(ies): f: body-shape-rejected: ir/from-ast: identifier "${id}" is not in scope in f`;
    expect(labelDriverShapeRefusal(getNpmCompatPerfSpec("lodash"), notInScope("api"))).toBe(
      `driver: ${notInScope("api")}`,
    );
    expect(labelDriverShapeRefusal(getNpmCompatPerfSpec("jest"), notInScope("__pkgNs"))).toBe(
      `driver: ${notInScope("__pkgNs")}`,
    );
    // A named import, or a refusal that names no driver binding, stays the package's.
    expect(labelDriverShapeRefusal(getNpmCompatPerfSpec("clsx"), notInScope("clsx"))).toBe(notInScope("clsx"));
    expect(labelDriverShapeRefusal(getNpmCompatPerfSpec("lodash"), notInScope("other"))).toBe(notInScope("other"));
  });

  it("the generator compiles only through the Prepared helper and never falls back", () => {
    const source = readFileSync(join(__dirname, "..", "scripts", "generate-npm-compat-report.mjs"), "utf-8");
    expect(source).not.toMatch(/\bcompileProject\(|\bcompileMulti\(|await compile\(/);
    expect(source).not.toMatch(/"js-host"/);
    const failed = source.slice(source.indexOf("function failedLane("));
    expect(failed.slice(0, failed.indexOf("\n}\n"))).toContain("compilerPath: PREPARED_COMPILER_PATH");
    const measured = source.slice(source.indexOf("async function measureBuilt("));
    expect(measured.slice(0, measured.indexOf("\n}\n"))).toContain("compilerPath: PREPARED_COMPILER_PATH");
  });
});
