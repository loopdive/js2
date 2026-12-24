// #8270 — a harness self-test (test/harness/, no edition marker in its
// frontmatter) belongs to the first edition whose grammar accepts it and the
// harness files it includes, not to ES5 by its path. Exercised on fixture
// test262 trees through the classifier and the IR gate's own path list.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { classifyTest262File } from "../scripts/generate-editions.ts";
import { editionScope, scopePaths } from "../scripts/test262-edition-scope.ts";

const header = (yaml: string) => `/*---\n${yaml}\n---*/\n`;
const roots: string[] = [];

function fixtureTree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "issue-8270-"));
  roots.push(root);
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  }
  return root;
}
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("#8270 harness self-test edition", () => {
  let root: string;
  beforeAll(() => {
    root = fixtureTree({
      "harness/es5Helper.js": "function es5Helper() { return 1; }\n",
      "harness/es2015Helper.js": "var es2015Helper = (a) => a;\n",
      "test/harness/es5.js": header("description: ES5 only\nincludes: [es5Helper.js]") + "var x = es5Helper();\n",
      "test/harness/const.js": header("description: const") + "const x = 1;\n",
      "test/harness/async.js": header("description: async\nflags: [async]") + "async function f() { await 1; }\n",
      "test/harness/es2015-include.js":
        header("description: include\nincludes:\n  - es5Helper.js\n  - es2015Helper.js") + "var x = 1;\n",
      "test/harness/tagged.js": header("description: tagged\nfeatures: [Symbol]") + "async function f() {}\n",
      "test/language/untagged-const.js": header("description: const") + "const x = 1;\n",
      "test/language/untagged-var.js": header("description: var") + "var x = 1;\n",
    });
  });

  it("puts each self-test in the edition of its newest syntax, its includes' syntax counted", () => {
    expect(scopePaths(root, editionScope("", [5]))).toEqual(["test/harness/es5.js"]);
    expect(scopePaths(root, editionScope("", [2015]))).toEqual([
      "test/harness/const.js",
      "test/harness/es2015-include.js",
      "test/harness/tagged.js",
    ]);
    expect(scopePaths(root, editionScope("", [2017]))).toEqual(["test/harness/async.js"]);
  });

  it("lets a features line win over syntax", () => {
    expect(classifyTest262File(root, "test/harness/tagged.js")).toBe(2015);
  });

  it("reads syntax only for harness self-tests", () => {
    expect(classifyTest262File(root, "test/language/untagged-const.js")).toBe(
      classifyTest262File(root, "test/language/untagged-var.js"),
    );
  });

  it("fails on an include the checkout lacks instead of reading it as ES5", () => {
    const broken = fixtureTree({
      "test/harness/missing-include.js": header("description: missing\nincludes: [absent.js]") + "var x = 1;\n",
    });
    expect(() => classifyTest262File(broken, "test/harness/missing-include.js")).toThrow(/absent\.js/);
  });

  it("decides by the test262-relative path, wherever the checkout lives", () => {
    const parent = fixtureTree({});
    const nested = join(parent, "harness", "t262");
    mkdirSync(join(nested, "test", "language"), { recursive: true });
    writeFileSync(join(nested, "test", "language", "arrow.js"), header("description: arrow") + "var f = (a) => a;\n");
    writeFileSync(join(nested, "test", "language", "var.js"), header("description: var") + "var x = 1;\n");
    expect(classifyTest262File(nested, "test/language/arrow.js")).toBe(
      classifyTest262File(nested, "test/language/var.js"),
    );
  });
});

// Each row's edition is the first whose grammar accepts it (checked against
// acorn's per-edition parser when the table was written).
const CONSTRUCTS: [string, string, number][] = [
  [
    "ES5 accessors, strict mode, typeof",
    "var o = { get x() { return 1; }, set x(v) {} }; function f(a) { 'use strict'; return typeof a; }",
    5,
  ],
  ["let", "let x = 1;", 2015],
  ["const", "const x = 1;", 2015],
  ["arrow function", "var f = (a) => a;", 2015],
  ["class", "var C = class {};", 2015],
  ["template literal", "var s = `a${1}`;", 2015],
  ["destructuring binding", "var { a } = {};", 2015],
  ["destructuring assignment", "var a; [a] = [1];", 2015],
  ["spread", "Math.max(...[1]);", 2015],
  ["computed property name", "var o = { ['a']: 1 };", 2015],
  ["shorthand property", "var a = 1, o = { a };", 2015],
  ["method in an object literal", "var o = { m() {} };", 2015],
  ["generator", "function* g() { yield 1; }", 2015],
  ["default parameter", "function f(a = 1) {}", 2015],
  ["rest parameter", "function f(...a) {}", 2015],
  ["for-of", "for (var x of []) {}", 2015],
  ["new.target", "function F() { return new.target; }", 2015],
  ["exponentiation", "var x = 2 ** 3;", 2016],
  ["async function", "async function f() { await 1; }", 2017],
  ["async arrow function", "var f = async () => 1;", 2017],
  ["object spread", "var o = { ...{} };", 2018],
  ["object rest", "var { ...r } = {};", 2018],
  ["async generator", "async function* g() {}", 2018],
  ["for await", "async function f() { for await (var x of []) {} }", 2018],
  ["optional catch binding", "try {} catch {}", 2019],
  ["optional chaining", "var o; o?.a;", 2020],
  ["nullish coalescing", "var a = null ?? 1;", 2020],
  ["BigInt literal", "var n = 1n;", 2020],
  ["dynamic import", "import('./x.js');", 2020],
  ["logical assignment", "var a; a ||= 1;", 2021],
  ["public class field", "class C { x = 1; }", 2022],
  ["private class member", "class C { #x; }", 2022],
  ["class static block", "class C { static {} }", 2022],
  ["trailing comma in parameters", "function f(a,) {}", 2017],
  ["trailing comma in arguments", "function f() {} f(1,); new f(1,);", 2017],
  ["hashbang", "#!/usr/bin/env node\nvar x = 1;", 2023],
  ["let as an ES5 identifier", "var let = []; let[0] = 1;", 5],
  ["regular-expression u flag", "var r = /a/u;", 2015],
  ["binary literal", "var n = 0b1;", 2015],
  ["numeric separator", "var n = 1_000;", 2021],
];

describe("#8270 syntax read per construct", () => {
  let root: string;
  beforeAll(() => {
    root = fixtureTree(
      Object.fromEntries(
        // Source first, so a hashbang is the file's first line.
        CONSTRUCTS.map(([, source], i) => [
          `test/harness/construct-${i}.js`,
          `${source}\n${header("description: row")}`,
        ]),
      ),
    );
  });

  it.each(CONSTRUCTS.map(([name, , edition], i) => [name, edition, i] as const))("%s → %i", (_name, edition, i) => {
    expect(classifyTest262File(root, `test/harness/construct-${i}.js`)).toBe(edition);
  });
});
