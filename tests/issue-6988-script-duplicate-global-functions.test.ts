// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #6988 — a script may declare the same top-level function twice, or a `var` and
 * a `function` with one name: §16.1.7 GlobalDeclarationInstantiation binds the
 * LAST function declaration and `var` initialisers overwrite it at run time. A
 * module must reject them (§16.2.1.1).
 */
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { printedLines } from "./helpers/both-answers.js";

const CASES: { name: string; expected: string; source: string }[] = [
  {
    name: "duplicate function declarations: the last one wins, even for earlier calls",
    expected: "33",
    source: `
      function f() { return 1; }
      var early = f();
      function f() { return 3; }
      function main() { return early * 10 + f(); }`,
  },
  {
    name: "var initialiser overwrites a same-named function at run time",
    expected: "52",
    source: `
      var before = typeof g === "function" ? g() : -1;
      var g = 5;
      function g() { return 2; }
      function main() { return (typeof g === "number" ? g : -100) * 10 + before; }`,
  },
  {
    name: "duplicate declarations with different arities",
    expected: "9",
    source: `
      function add(a) { return a; }
      function add(a, b) { return a + b; }
      function main() { return add(4, 5); }`,
  },
];

describe("duplicate global function / var declarations (last wins)", () => {
  it.each(CASES)("script: $name", async ({ expected, source }) => {
    expect(await printedLines(`${source}\nconsole.log(main());`)).toEqual([expected]);
  });

  it("a module rejects duplicate top-level functions", async () => {
    const result = await compile(
      `function f() { return 1; }\nfunction f() { return 2; }\nexport function main() { return f(); }`,
      { fileName: "dup-module.ts" },
    );
    expect(result.success).toBe(false);
    expect(result.errors.map((e) => e.message).join("\n")).toMatch(/Duplicate|Duplicate function implementation/);
  });
});
