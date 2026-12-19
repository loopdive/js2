// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * #8093 — on the Prepared whole-program path, a function body reads a default import of an
 * `export default <expression>` and the members of a namespace import, as it reads a named import. An imported default
 * export's expression is evaluated at its statement into the module's `*default*` binding. Each result is Node's.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";

const PKG = `export function words(s) { return s.split(" "); }
export function kebabCase(s) { return s.toLowerCase(); }
export let counter = 1;
export function bump() { counter += 1; }
export default { words, kebabCase };
`;

const nodeDir = mkdtempSync(join(tmpdir(), "issue-8093-"));
afterAll(() => rmSync(nodeDir, { recursive: true, force: true }));

/** `run(arg)` under Node, from the same two files. */
async function nodeRun(name: string, driver: string, pkg: string, arg: number): Promise<number> {
  const dir = join(nodeDir, name);
  mkdirSync(dir);
  writeFileSync(join(dir, "pkg.mjs"), pkg);
  writeFileSync(join(dir, "bench.mjs"), driver);
  const module = await import(pathToFileURL(join(dir, "bench.mjs")).href);
  return Number(module.run(arg));
}

async function preparedRun(driver: string, pkg: string, arg: number): Promise<number> {
  const program = typedEntryProgram(driver, [{ name: "run", arity: 1 }]);
  const build = await compilePreparedBenchmark(
    { ...program, files: { ...program.files, "pkg.mjs": pkg } },
    { target: "standalone" },
  );
  if (!build.ok) throw new Error(`${build.stage}: ${build.error}`);
  const { instance } = await WebAssembly.instantiate(build.binary as BufferSource, {});
  const exports = instance.exports as Record<string, Function>;
  exports.__module_init?.();
  return exports.run!(arg) as number;
}

async function expectNodeResult(name: string, driver: string, pkg = PKG, arg = 3): Promise<void> {
  expect(await preparedRun(driver, pkg, arg)).toBe(await nodeRun(name, driver, pkg, arg));
}

const LOOP = (call: string) =>
  `export function run(iterations) {
  let sum = 0;
  for (let i = 0; i < iterations; i += 1) sum += Number(${call}.length);
  return sum;
}`;

describe("#8093 import bindings read in a Prepared function body", () => {
  it("reads a default import of an `export default <expression>`", async () => {
    await expectNodeResult("default", `import __pkg from "./pkg.mjs";\n${LOOP('__pkg.words("a b c")')}`);
  });

  it("calls a namespace import's member", async () => {
    await expectNodeResult("namespace", `import * as __pkgNs from "./pkg.mjs";\n${LOOP('__pkgNs.words("a b")')}`);
  });

  it("reads a namespace member's live binding after a statement call writes it", async () => {
    await expectNodeResult(
      "live",
      `import * as ns from "./pkg.mjs";\nexport function run(n) { ns.bump(); ns.bump(); return ns.counter * 10 + n; }`,
    );
  });

  it("evaluates an imported `export default <expression>` at its statement", async () => {
    const pkg = `let log = 0;
export function get() { return log; }
log = log * 10 + 1;
export default (log = log * 10 + 2);
log = log * 10 + 3;
`;
    await expectNodeResult(
      "order",
      `import two, { get } from "./pkg.mjs";\nexport function run(n) { return get() * 1000 + (two === 12 ? 10 : 0) + n; }`,
      pkg,
    );
  });

  it("still refuses a namespace import read as a value: there is no namespace object yet", async () => {
    const driver = `import * as ns from "./pkg.mjs";\nexport function run(n) { return Object.keys(ns).length + n; }`;
    await expect(preparedRun(driver, PKG, 3)).rejects.toThrow(/identifier "ns" is not in scope/);
  });
});
