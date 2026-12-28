// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { packagePerfEntry } from "../scripts/lib/npm-compat-driver-program.mjs";
import { resolvedProgram } from "../scripts/lib/resolved-program.mjs";
import { compilePreparedBenchmark } from "../src/benchmarks/prepared-compile.js";
import { resolveProject } from "../src/project-resolution.js";
import { packageDirectory } from "../src/shared/package-directory.js";
import { setupNpmCompatCatalogPackage } from "./dogfood/npm-compat-catalog.mjs";
import { getNpmCompatPerfSpec } from "./dogfood/npm-compat-perf-specs.mjs";
import { installedPackage } from "./dogfood/setup-pinned-package.mjs";

it("keeps the driver outside the verified Stylelint implementation", () => {
  const setup = setupNpmCompatCatalogPackage("stylelint");
  const { driverRoot, specifier } = packagePerfEntry(setup, getNpmCompatPerfSpec("stylelint"));
  expect(driverRoot).not.toBe(setup.root);
  expect(specifier).toBe("./node_modules/stylelint/lib/index.mjs");
  const dependency = createRequire(setup.entryModulePath);
  const fromConfig = createRequire(dependency.resolve("cosmiconfig"));
  expect(() => fromConfig.resolve("typescript")).toThrow(/Cannot find module/);
  expect(fromConfig.resolve("parse-json")).toMatch(/parse-json[/\\]index\.js$/);
});

it("preserves installed entry, rule loader and hoisted dependency identities", () => {
  const root = mkdtempSync(join(tmpdir(), "js2-stylelint-"));
  try {
    const pkg = "node_modules/outer/node_modules/@scope/lib";
    const dir = join(root, pkg);
    const dep = join(root, "node_modules/other");
    mkdirSync(join(dir, "rules"), { recursive: true });
    mkdirSync(dep, { recursive: true });
    writeFileSync(join(dir, "index.mjs"), 'export { load } from "./rules/index.mjs"; import "other";');
    writeFileSync(join(dir, "rules/index.mjs"), "export const load = name => import(name);");
    writeFileSync(join(dep, "package.json"), '{"main":"index.mjs"}');
    writeFileSync(join(dep, "index.mjs"), "export const value = 1;");
    const { program, failures } = resolveProject(join(dir, "index.mjs"), {
      target: "standalone",
    });
    expect(failures).toEqual([]);
    expect(program.entry).toBe("./" + pkg + "/index.mjs");
    const imports = program.resolutions[program.entry]!;
    expect(imports["./rules/index.mjs"]).toBe("./" + pkg + "/rules/index.mjs");
    expect(packageDirectory(imports["./rules/index.mjs"]!)).toBe(packageDirectory(program.entry));
    expect(imports.other).toBe("./node_modules/other/index.mjs");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("rejects a changed dependency file even when the version and entry match", () => {
  const root = mkdtempSync(join(tmpdir(), "js2-package-"));
  try {
    const entryModulePath = join(root, "package/index.mjs");
    for (const dir of ["package", "installed"]) {
      mkdirSync(join(root, dir));
      writeFileSync(join(root, dir, "package.json"), '{"name":"example","version":"1"}');
      writeFileSync(join(root, dir, "index.mjs"), 'import "./other.mjs";');
      writeFileSync(join(root, dir, "other.mjs"), JSON.stringify(dir));
    }
    const setup = {
      root,
      entryModulePath,
      pin: { name: "example", version: "1" },
    };
    expect(() => installedPackage(setup, join(root, "installed"))).toThrow(/other\.mjs: bytes differ/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The static import supplies a module to the closed graph and lets us check the
// computed loader's result by identity. Run the returned rule on two PostCSS
// root fixtures, including real option validation and warning construction.
const driver = `
  import rules from "./node_modules/stylelint/lib/rules/index.mjs";
  import loaded from "./node_modules/stylelint/lib/rules/no-empty-source/index.mjs";
  const pending = rules["no-empty-source"];
  let check;
  export const ready = pending.then(rule => {
    if (rule === loaded && pending === rules["no-empty-source"]) check = rule(true, undefined, {});
  });
  export function run(empty) {
    const root = {
      source: { input: { css: empty ? "" : "a{}" } }, nodes: empty ? [] : [{type: "rule"}], raws: {},
      rangeBy() { return {start: {line: 1, column: 1}, end: {line: 1, column: 1}}; }
    };
    let warnings = 0;
    check(root, {
      stylelint: {
        config: {validate: true}, disabledRanges: {}, ruleSeverities: {}, customMessages: {}, customUrls: {}, ruleMetadata: {}
      },
      warn(text, details) {
        if (text !== "Empty source (no-empty-source)" || details.rule !== "no-empty-source") throw new Error(text);
        warnings++;
      }
    });
    return warnings;
  }
`;

it("loads no-empty-source via Stylelint's rule cache and reports the same warnings as Node", async () => {
  const { driverRoot } = setupNpmCompatCatalogPackage("stylelint");
  const path = join(driverRoot, "rule.mjs");
  writeFileSync(path, driver);
  const native = await import(path);
  await native.ready;
  const expected = [native.run(1), native.run(0)];
  expect(expected).toEqual([1, 0]);

  const program = await resolvedProgram(driverRoot, path, [{ name: "run", arity: 1 }]);
  const build = await compilePreparedBenchmark(program, { target: "standalone" });
  if (!build.ok) throw new Error(build.error);
  const { instance } = await WebAssembly.instantiate(build.binary as BufferSource, {});
  const exports = instance.exports as Record<string, (input?: number) => number>;
  exports.__module_init?.();
  expect([exports.run!(1), exports.run!(0)]).toEqual(expected);
}, 120_000);
