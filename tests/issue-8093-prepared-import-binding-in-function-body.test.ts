// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * #8093 — on the Prepared whole-program path, a function body reads a default import of an
 * `export default <expression>` and the members of a namespace import, as it reads a named import. An imported default
 * export's expression is evaluated at its statement into the module's `*default*` binding; a namespace member resolves
 * as §16.2.1.6.3 ResolveExport does. Each result is Node's, or a refusal where the path cannot answer as Node does.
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

const DROPPED_DEFAULT = /`export default <expression>` is evaluated only for an importer's read/;
const PKG_K = `export const k = 4;\n`;

const nodeDir = mkdtempSync(join(tmpdir(), "issue-8093-"));
afterAll(() => rmSync(nodeDir, { recursive: true, force: true }));

type Files = Readonly<Record<string, string>>;

/** `run(arg)` under Node, from the same files. */
async function nodeRun(name: string, driver: string, files: Files, arg: number): Promise<number> {
  const dir = join(nodeDir, name);
  mkdirSync(dir);
  for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text);
  writeFileSync(join(dir, "bench.mjs"), driver);
  const module = await import(pathToFileURL(join(dir, "bench.mjs")).href);
  return Number(module.run(arg));
}

async function preparedRun(driver: string, files: Files, arg: number): Promise<number> {
  const program = typedEntryProgram(driver, [{ name: "run", arity: 1 }]);
  const build = await compilePreparedBenchmark(
    { ...program, files: { ...program.files, ...files } },
    { target: "standalone" },
  );
  if (!build.ok) throw new Error(`${build.stage}: ${build.error}`);
  const { instance } = await WebAssembly.instantiate(build.binary as BufferSource, {});
  const exports = instance.exports as Record<string, Function>;
  exports.__module_init?.();
  return exports.run!(arg) as number;
}

async function expectNodeResult(name: string, driver: string, files: Files = { "pkg.mjs": PKG }, arg = 3) {
  expect(await preparedRun(driver, files, arg)).toBe(await nodeRun(name, driver, files, arg));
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
      { "pkg.mjs": pkg },
    );
  });

  it("does not compile a namespace import read as a value: there is no namespace object yet (#8162)", async () => {
    // Main `197afd8286` overflows the stack in preparation here (base too), where `b4e8d25a71` refused with
    // `identifier "ns" is not in scope`; either way no binary is produced (#8162).
    const driver = `import * as ns from "./pkg.mjs";\nexport function run(n) { return Object.keys(ns).length + n; }`;
    await expect(preparedRun(driver, { "pkg.mjs": PKG }, 3)).rejects.toThrow();
  });

  it("evaluates an `export default` call, its callee planned in the module-init", async () => {
    const make = `function make() { return { a: 5 }; }\nexport default make();\n`;
    const driver = `import d from "./pkg.mjs";\nexport function run(n) { return d.a + n; }`;
    await expectNodeResult("default-call", driver, { "pkg.mjs": make });
    const object = `function f() { return 6; }\nexport default { a: f() };\n`;
    await expectNodeResult("default-object-call", driver, { "pkg.mjs": object });
  });

  it("reads a namespace import's `default`, a snapshot of `export default <identifier>`", async () => {
    const driver = `import * as ns from "./pkg.mjs";\nexport function run(n) { return ns.default + n; }`;
    await expectNodeResult("ns-default", driver, { "pkg.mjs": `let v = 1;\nexport default v;\nv = 50;\n` });
  });

  it("resolves a namespace member through `export *` and `export { default } from`", async () => {
    const star = `import * as ns from "./mid.mjs";\nexport function run(n) { return ns.f() + ns.k + n; }`;
    await expectNodeResult("ns-star", star, {
      "mid.mjs": `export * from "./pkg.mjs";`,
      "pkg.mjs": `export const k = 4;\nexport function f() { return 20; }\n`,
    });
    const reexport = `import * as ns from "./mid.mjs";\nexport function run(n) { return ns.default + n; }`;
    await expectNodeResult("ns-default-from", reexport, {
      "mid.mjs": `export { default } from "./pkg.mjs";`,
      "pkg.mjs": `export default 2 * 5;`,
    });
  });

  it("calls a namespace import's member in top-level code", async () => {
    const driver = `import * as ns from "./pkg.mjs";\nns.bump();\nconst v = ns.counter * 10 + ns.words("a b").length;\nexport function run(n) { return v + n; }`;
    await expectNodeResult("ns-top-level", driver);
  });

  describe("refuses what it cannot answer as Node does", () => {
    const ambiguous = (member: string) => ({
      "mid.mjs": `export * from "./a.mjs";\nexport * from "./b.mjs";\n`,
      "a.mjs": `export let x = 10;\nexport function f() { return 10; }\n`,
      "b.mjs": `export let x = 20;\nexport function f() { return 20; }\n`,
      member,
    });

    it("a name two `export *` provide: no binding (§16.2.1.6.3 ResolveExport is ambiguous)", async () => {
      for (const member of ["(ns.x === undefined ? 1 : ns.x)", "ns.f()"]) {
        const { member: read, ...files } = ambiguous(member);
        const driver = `import * as ns from "./mid.mjs";\nexport function run(n) { return ${read} + n; }`;
        await expect(preparedRun(driver, files, 3)).rejects.toThrow(/identifier "ns" is not in scope/);
      }
    });

    it("a namespace member call of a function that reads `this` (the namespace object)", async () => {
      const driver = `import * as ns from "./pkg.mjs";\nexport function run(n) { return ns.t() + n; }`;
      const pkg = `export function t() { return this === undefined ? 100 : 200; }`;
      await expect(preparedRun(driver, { "pkg.mjs": pkg }, 3)).rejects.toThrow(/passes no namespace object/);
    });

    it("the `default` of a module that imports: its `export default` has no home", async () => {
      const driver = `import * as ns from "./mid.mjs";\nexport function run(n) { return ns.default + n; }`;
      const files = { "mid.mjs": `import { k } from "./pkg.mjs";\nexport default k + 1;\n`, "pkg.mjs": PKG_K };
      await expect(preparedRun(driver, files, 3)).rejects.toThrow(DROPPED_DEFAULT);
    });

    it("an `export default` no importer reads, whose effects would be dropped", async () => {
      const driver = `import { get } from "./pkg.mjs";\nexport function run(n) { return get() + n; }`;
      const pkg = `let c = 0;\nexport function get() { return c; }\nexport default (c = 5);\n`;
      await expect(preparedRun(driver, { "pkg.mjs": pkg }, 3)).rejects.toThrow(DROPPED_DEFAULT);
    });
  });
});
