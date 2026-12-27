// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { compile } from "../src/index.js";
// IR-overlay runtime controls; not whole-program Test262 qualification.
for (const strict of [false, true])
  for (const [op, expected, initial] of [
    ["^=", 4, "5"],
    ["<<=", 10, "5"],
    ["%=", 0, "5"],
    ["-=", 4, "5"],
    ["*=", 5, "5"],
    ["/=", 5, "5"],
    ["|=", 5, "5"],
    ["&=", 1, "5"],
    [">>=", 2, "5"],
    [">>>=", 2, "5"],
    ["-=", 4, '"5"'],
    ["-=", 0, "true"],
    ["-=", "NaN", "undefined"],
    ["-=", "NaN", "void-rhs"],
  ] as const) {
    it(`lowers script dynamic ${initial} ${op} (${strict ? "strict" : "sloppy"})`, async () => {
      const result = await compile(
        `${strict ? '"use strict";' : ""}var x; x = ${initial === "void-rhs" ? "5" : initial}; var calls = 0; function rhs() { calls = calls + 1; x = 100; return 1; } x ${op} ${initial === "void-rhs" ? "void rhs()" : "rhs()"}; if (${expected === "NaN" ? "x === x" : `x !== ${expected}`}) throw "wrong result or LHS read too late"; if (calls !== 1) throw "RHS evaluation count";`,
        { fileName: "compound.js", allowJs: true, target: "standalone", deferTopLevelInit: true },
      );
      expect(result.success, JSON.stringify(result.errors)).toBe(true);
      const module = await WebAssembly.compile(result.binary);
      expect(WebAssembly.Module.imports(module)).toEqual([]);
      const instance = await WebAssembly.instantiate(module, {});
      (instance.exports.__module_init as () => void)();
    });
  }

const PRELUDE = 'function fs() { return "2"; } var n; n = 3; var y; y = 1;';

// (#7375) Any other operand is read with ToNumber: the answer is Node's.
for (const [op, rhs] of [
  ["-=", '"2"'],
  ["*=", "true"],
  ["-=", "fs()"],
  ["<<=", "fs()"],
  ["-=", '"a" + "b"'],
  ["<<=", '"a" + "b"'],
  ["-=", "null"],
  ["-=", '(0, "2")'],
  ["-=", '"ab".charAt(0)'],
  ["<<=", '"ab".charAt(0)'],
  ["-=", "String(n)"],
] as const)
  it(`lowers script dynamic ${op} ${rhs} with ToNumber`, async () => {
    const program = `${PRELUDE} y ${op} ${rhs};`;
    const expected = new Function(`${program} return y;`)() as number;
    const check = Number.isNaN(expected) ? "y === y" : `y !== ${expected}`;
    const result = await compile(`${program} if (${check}) throw "wrong result";`, {
      fileName: "compound-operand.js",
      allowJs: true,
      target: "standalone",
      deferTopLevelInit: true,
    });
    expect(result.success, JSON.stringify(result.errors)).toBe(true);
    const instance = await WebAssembly.instantiate(await WebAssembly.compile(result.binary), {});
    (instance.exports.__module_init as () => void)();
  });
