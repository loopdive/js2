// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9987) A function that is declared inside another function takes and gives numbers as numbers where the compiler
// knows all of its calls, as an arrow function does (#9173). Each program runs compiled and in the JS engine.
import { expect, it } from "vitest";
import { buildNumberProgram, expectSameNumber, numberProgramSource, seen } from "./helpers/number-programs.js";

/** The bodies of functions of `a` and `b`, two numbers. */
const FUNCTIONS = {
  // What it reads and writes around it.
  helper: `function g(x) { return x * 2 + 1; } let s = 0; for (let i = 0; i < 9; i++) s = s + g(i); return s;`,
  captures: `const k = a; let n = b; function g(x) { return x * k + n; } let s = 0; for (let i = 0; i < 9; i++) { s = s + g(i); n = i; } return s;`,
  writes: `let s = 0; function add(x) { s = s + x; } for (let i = 0; i < 9; i++) add(i); return s;`,
  readsLater: `let c = 0; try { g(1); } catch (e) { c = e instanceof ReferenceError ? 5 : 6; } const k = a; function g(x) { return x * k; } return c + g(3);`,
  neverSet: `function g(x) { let v = x; v = v + (k % 2); return k % a; } const k = g(b); return k;`,
  // How it is called.
  recursion: `function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); } return fib(12);`,
  eachOther: `function even(n) { return n === 0 ? 1 : odd(n - 1); } function odd(n) { return n === 0 ? 0 : even(n - 1); } return even(10) * 10 + odd(7);`,
  inBlock: `{ function g(x) { return x * 2; } a = g(b); } return g(a);`,
  fewerArguments: `function g(x, y) { return y === undefined ? x : x + y; } return g(a) + g(a, b);`,
  otherTypes: `function g(x) { return x + x; } return g(a) + g("b");`,
  asValue: `function g(x) { return x * 2; } const h = g; return [a, b].map(g).join() + h(a) + g(b) + g.length + g.name;`,
  constructs: `function G(x) { return x; } return typeof new G(a) + G(b);`,
  // What its name holds.
  replaced: `function g(x) { return x * 2; } let s = g(a); g = (x) => x + 1; return s + g(b);`,
  noFunction: `function g(x) { return x * 2; } let s = g(a); g = 5; try { s = s + g(b); } catch (e) { s = e instanceof TypeError; } return s;`,
  twice: `function g(x) { return x * 2; } function g(x) { return x * 3; } return g(a);`,
  variable: `let s = g(a); var g = (x) => x * 5; function g(x) { return x * 2; } return s + g(b);`,
  parameter: `function b(x) { return x * 2; } return b(a);`,
  // What it takes and gives.
  writesParameter: `function g(p) { let v = 0; p = p + 1; v = p; return v; } return g(a);`,
  arrowWritesParameter: `const g = (p) => { let v = 0; p = p + 1; v = p; return v; }; return g(a);`,
  missingResult: `function g(x) { if (x > 2) return x; } let t = 0; for (let i = 0; i < 5; i++) { const v = g(i); t = t + (v === undefined ? 100 : v); } return t;`,
  bigInts: `const o = { valueOf() { return 5n; } }; function g(x, y) { return x - y; } const h = (x, y) => x - y; return typeof g(o, o) + typeof h(o, o);`,
  // A function that only throws has no result that a number operator could make another type of.
  throws: `function g() { throw new Error("no"); } let v = a; try { const d = g() * 2; v = v + d; v = v + (g() * 2 || -g()); if (d === undefined) v = 9; } catch (e) { v = v + 5; } return v;`,
};

it.each(["wasmgc", "linear"] as const)("functions declared in functions on %s", (backend) => {
  const functions = Object.entries(FUNCTIONS);
  return expectSameNumber(
    seen(
      functions.map(([name, body]) => `function ${name}(a, b) { ${body} }`).join("\n"),
      functions.map(([name]) => `try { out.push(${name}(3, 4)); } catch (e) { out.push(e.name); }`).join("\n"),
    ),
    backend,
  );
});

// The dispatcher is what a call through a value of any type needs.
it("needs no dispatcher for them", async () => {
  const bytesWith = async (helper: string): Promise<number> => {
    const body = `${helper} let s = 0; for (let i = 0; i < 9; i++) s = g(s, i); return s;`;
    return (await buildNumberProgram(numberProgramSource(["", body]), "wasmgc")).bytes;
  };
  const declared = await bytesWith("function g(x, y) { return x + y; }");
  expect(declared).toBeLessThan((await bytesWith("const g = function own(x, y) { return x + y; };")) * 0.6);
});
