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

  it("reads a `var` an unread `export default` names before its declaration (hoisted: inert)", async () => {
    const driver = `import { k } from "./pkg.mjs";\nexport function run(n) { return k + n; }`;
    await expectNodeResult("dflt-var-later", driver, {
      "pkg.mjs": `export default c;\nvar c = 1;\nexport const k = 2;\n`,
    });
  });

  it("reads a leaf's default with no import cycle to run first: a diamond, and a module importing itself", async () => {
    const leaf = { "l.mjs": `export default 40;\n` };
    await expectNodeResult(
      "diamond",
      `import { g } from "./a.mjs";\nimport { h } from "./b.mjs";\nexport function run(n) { return g() + h() + n; }`,
      {
        ...leaf,
        "a.mjs": `import d from "./l.mjs";\nexport function g() { return d; }\n`,
        "b.mjs": `import * as L from "./l.mjs";\nimport "./a.mjs";\nexport function h() { return L.default; }\n`,
      },
    );
    await expectNodeResult("self-import", `import { g } from "./a.mjs";\nexport function run(n) { return g() + n; }`, {
      ...leaf,
      "a.mjs": `import "./a.mjs";\nimport d from "./l.mjs";\nexport function g() { return d; }\n`,
    });
  });

  describe("refuses at planning what it cannot answer as Node does (never an abort body)", () => {
    async function expectRefusal(driver: string, files: Files, reason: RegExp) {
      const program = typedEntryProgram(driver, [{ name: "run", arity: 1 }]);
      const build = await compilePreparedBenchmark(
        { ...program, files: { ...program.files, ...files } },
        { target: "standalone" },
      );
      expect(build.ok ? "compiled" : `${build.stage}: ${build.error}`).toMatch(
        new RegExp(`^refused: .*${reason.source}`),
      );
    }
    const nsRun = (module: string, body: string) =>
      `import * as ns from "./${module}";\nexport function run(n) { ${body} }`;
    const ambiguous = {
      "mid.mjs": `export * from "./a.mjs";\nexport * from "./b.mjs";\n`,
      "a.mjs": `export let x = 10;\nexport function f() { return 10; }\n`,
      "b.mjs": `export let x = 20;\nexport function f() { return 20; }\n`,
    };

    it("a name two `export *` provide (§16.2.1.6.3 ResolveExport is ambiguous)", async () => {
      await expectRefusal(
        nsRun("mid.mjs", "return (ns.x === undefined ? 1 : ns.x) + n;"),
        ambiguous,
        /resolves to no binding \(ambiguous\)/,
      );
      await expectRefusal(nsRun("mid.mjs", "return ns.f() + n;"), ambiguous, /resolves to no binding \(ambiguous\)/);
      const named = `import { x } from "./mid.mjs";\nexport function run(n) { return x + n; }`;
      await expectRefusal(named, ambiguous, /import of x names conflicting `export \*` bindings/);
    });

    it("a namespace member that resolves to no binding: missing through a star cycle, or a namespace binding", async () => {
      const cycle = {
        "a.mjs": `export * from "./b.mjs"; export let x = 1;`,
        "b.mjs": `export * from "./a.mjs"; export let z = 5;`,
      };
      await expectRefusal(
        nsRun("a.mjs", "return (ns.y === undefined ? 1 : 2) + n;"),
        cycle,
        /ns\.y resolves to no binding \(missing\)/,
      );
      const inner = { "m.mjs": `export * as inner from "./a.mjs";`, "a.mjs": `export let x = 9;` };
      await expectRefusal(
        nsRun("m.mjs", "return ns.inner.x + n;"),
        inner,
        /ns\.inner resolves to no binding \(unmodelled\)/,
      );
    });

    it("a write, update or delete of a namespace member (its [[Set]] and [[Delete]] answer false)", async () => {
      for (const write of ["ns.x = 5;", "ns.x++;", "ns.x += 1;", "delete ns.x;"])
        await expectRefusal(
          nsRun("a.mjs", `try { ${write} return 1; } catch (e) { return -1; }`),
          { "a.mjs": `export let x = 9;` },
          /writes a namespace object's member/,
        );
    });

    it("a read of an `export default <expression>` with no home: a module that imports, or `export *` beside it", async () => {
      const nonLeaf = {
        "m.mjs": `import { q } from "./q.mjs";\nexport default 5;\n`,
        "q.mjs": `export const q = 1;\n`,
      };
      await expectRefusal(
        `import d from "./m.mjs";\nexport function run(n) { return d + n; }`,
        nonLeaf,
        /d reads an export with no Prepared home/,
      );
      await expectRefusal(
        nsRun("m.mjs", "return ns.default + n;"),
        nonLeaf,
        /ns\.default reads an export with no Prepared home/,
      );
      const star = {
        "m.mjs": `export * from "./a.mjs";\nexport default 100;\n`,
        "a.mjs": `export default 5;\nexport let y = 1;\n`,
      };
      await expectRefusal(
        nsRun("m.mjs", "return ns.default + ns.y + n;"),
        star,
        /ns\.default reads an export with no Prepared home/,
      );
    });

    it("a namespace member call with no direct-call plan (an anonymous default that reads `this`)", async () => {
      const files = { "m.mjs": `export default function () { return this; }` };
      await expectRefusal(
        nsRun("m.mjs", "return (ns.default() === ns ? 1 : 2) + n;"),
        files,
        /ns\.default\(\) has no direct-call plan/,
      );
    });

    it("a namespace import read as a value: there is no namespace object yet (#8162)", async () => {
      for (const body of ["return Object.keys(ns).length + n;", 'return ns["words"]("a").length + n;'])
        await expectRefusal(nsRun("pkg.mjs", body), { "pkg.mjs": PKG }, /ns is a namespace import read as a value/);
    });

    it("a namespace member call of a function that reads `this` (the namespace object)", async () => {
      const pkg = `export function t() { return this === undefined ? 100 : 200; }`;
      await expectRefusal(nsRun("pkg.mjs", "return ns.t() + n;"), { "pkg.mjs": pkg }, /passes no namespace object/);
    });

    const EARLY_READ = /is read in code that may run before its export is initialized/;

    it("a read with no TDZ slot from a module on an import cycle, which may run before the leaf (Node: -97)", async () => {
      const entry = `import "./r.mjs";\nimport { v } from "./a.mjs";\nexport function run(n) { return v + n; }`;
      const a = `import { g } from "./r.mjs";\nexport let v = 0;\ntry { g(); v = 2; } catch (e) { v = -100; }\n`;
      for (const [read, imports, leaf] of [
        ["d", `import d from "./l.mjs";`, `export default 40;`],
        ["L.default", `import * as L from "./l.mjs";`, `export default 40;`],
        ["L.k", `import * as L from "./l.mjs";`, `export let k = 40;`],
      ]) {
        const r = `import "./a.mjs";\n${imports}\nexport function g() { return ${read}; }\n`;
        await expectRefusal(entry, { "r.mjs": r, "a.mjs": a, "l.mjs": leaf }, EARLY_READ);
      }
    });

    it("a read with no TDZ slot from a module a cycle imports: its function runs before its imports (Node: -97)", async () => {
      // x and y are on a cycle; y runs first and calls x's `f`, which calls `g` of r before r's imports have run.
      const y = `import { f } from "./x.mjs";\nexport let v = 0;\ntry { f(); v = 2; } catch (e) { v = -100; }\n`;
      const entry = `import "./x.mjs";\nimport { v } from "./y.mjs";\nexport function run(n) { return v + n; }`;
      const x = (call: string, imports: string) =>
        `import "./y.mjs";\n${imports}\nexport function f() { return ${call}; }\n`;
      const direct = x("g()", `import { g } from "./r.mjs";`);
      for (const [read, imports, leaf, caller] of [
        ["d", `import d from "./l.mjs";`, `export default 40;`, direct],
        ["typeof d", `import d from "./l.mjs";`, `export default 40;`, direct],
        ["L.default", `import * as L from "./l.mjs";`, `export default 40;`, direct],
        ["L.k", `import * as L from "./l.mjs";`, `export let k = 40;`, direct],
        ["L.k", `import * as L from "./l.mjs";`, `export const k = 40;`, direct],
        [
          "L.default",
          `import * as L from "./l.mjs";`,
          `export default 40;`,
          x("R.g()", `import * as R from "./r.mjs";`),
        ],
      ]) {
        const r = `${imports}\nexport function g() { return ${read}; }\n`;
        await expectRefusal(entry, { "x.mjs": caller, "y.mjs": y, "r.mjs": r, "l.mjs": leaf }, EARLY_READ);
      }
      // The entry itself on the cycle: y calls the entry's `f` before the entry's import of r has run.
      const onCycle = `import { v } from "./y.mjs";\nimport { g } from "./r.mjs";\nexport function f() { return g(); }\nexport function run(n) { return v + n; }`;
      const yEntry = y.replace("./x.mjs", "./bench.mjs");
      const r = `import d from "./l.mjs";\nexport function g() { return d; }\n`;
      await expectRefusal(onCycle, { "y.mjs": yEntry, "r.mjs": r, "l.mjs": `export default 40;` }, EARLY_READ);
    });

    it("a write of a default import (an immutable binding: a TypeError)", async () => {
      for (const body of ["try { d = 5; } catch (e) { return -1; } return d + n;", "if (n > 100) d++; return d + n;"])
        await expectRefusal(
          `import d from "./m.mjs";\nexport function run(n) { ${body} }`,
          { "m.mjs": `export default 6 * 7;` },
          /d writes an import binding, which is not writable/,
        );
    });

    it("a default import of `export default <namespace import>`: there is no namespace object yet (#8162)", async () => {
      await expectRefusal(
        `import d from "./a.mjs";\nexport function run(n) { return d.k + n; }`,
        { "a.mjs": `import * as x from "./b.mjs";\nexport default x;\n`, "b.mjs": `export const k = 6;\n` },
        /d reads `export default x`, a namespace import/,
      );
    });

    it("a default import of `export default <identifier>` whose binding is written (Node reads the snapshot)", async () => {
      const driver = `import * as ns from "./pkg.mjs";\nimport d from "./pkg.mjs";\nexport function run(n) { return ns.default + d + n; }`;
      await expectRefusal(
        driver,
        { "pkg.mjs": `let v = 1;\nexport default v;\nv = 50;\n` },
        /d reads `export default v`, whose binding is written/,
      );
    });

    it("an unread `export default` whose evaluation is observable: effects, a TDZ throw, a closure call", async () => {
      const driver = `import { get } from "./pkg.mjs";\nexport function run(n) { return get() + n; }`;
      for (const dflt of ["(c = 5)", "(() => { c = 5; return 1; })()"])
        await expectRefusal(
          driver,
          { "pkg.mjs": `let c = 0;\nexport function get() { return c; }\nexport default ${dflt};\n` },
          DROPPED_DEFAULT,
        );
      const tdz = {
        "a.mjs": `import "./b.mjs";\nexport let y = 1;\n`,
        "b.mjs": `import { y } from "./a.mjs";\nexport default y;\n`,
      };
      await expectRefusal(`import "./a.mjs";\nexport function run(n) { return n; }`, tdz, DROPPED_DEFAULT);
    });

    it("the `default` of a module that imports: its `export default` has no home", async () => {
      const files = { "mid.mjs": `import { k } from "./pkg.mjs";\nexport default k + 1;\n`, "pkg.mjs": PKG_K };
      await expectRefusal(nsRun("mid.mjs", "return ns.default + n;"), files, DROPPED_DEFAULT);
    });
  });
});
