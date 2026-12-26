// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9381: a small function that calls itself takes copies of its own body in the place of these calls. The first part
 * counts the calls that are left; the second runs programs on both backends next to the JS engine.
 */
import { describe, expect, it } from "vitest";
import { AllocSiteRegistry } from "../src/ir/alloc-registry.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irUnitFuncRef } from "../src/ir/core/callable-bindings.js";
import { irVal, type IrFunction, type IrValueId } from "../src/ir/nodes.js";
import { reentryIn } from "../src/ir/analysis/reentry.js";
import { countInstrs } from "../src/ir/passes/inline-small.js";
import { unfoldRecursion } from "../src/ir/passes/unfold-recursion.js";
import { verifyIrFunction } from "../src/ir/runtime/verify.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { runProgram } from "./helpers/prepared-program-answers.js";
import { expected, runAll, type VectorProgramTarget } from "./helpers/number-vector-programs.js";

const identities = createTestIrFunctionIdentityFactory("9381-unfold-recursion");
const F64 = irVal({ kind: "f64" });
const I32 = irVal({ kind: "i32" });

/**
 * `f(n) = n < 2 ? n : f(n - 1) + f(n - 2)`, with as many `calls` and followed by `more` additions; `callee` is called in
 * place of `f`.
 */
function fib({ calls = 2, more = 0, callee }: { calls?: number; more?: number; callee?: IrFunction } = {}): IrFunction {
  const identity = identities.next("fib");
  const b = new IrFunctionBuilder(identity, [F64]);
  const n = b.addParam("n", F64);
  const constant = (value: number) => b.emitConst({ kind: "f64", value }, F64);
  const callOf = (by: number): IrValueId =>
    b.emitCall(irUnitFuncRef(callee ?? identity), [b.emitBinary("f64.sub", n, constant(by), F64)], F64)!;
  b.openBlock();
  const isLeaf = b.emitBinary("f64.lt", n, constant(2), I32);
  let sum!: IrValueId;
  const otherwise = b.collectBodyInstrs(() => {
    sum = callOf(1);
    for (let by = 2; by <= calls; by++) sum = b.emitBinary("f64.add", sum, callOf(by), F64);
    for (let i = 0; i < more; i++) sum = b.emitBinary("f64.add", sum, n, F64);
  });
  const value = b.emitIfElse({
    cond: isLeaf,
    then: [],
    thenValue: n,
    else: otherwise,
    elseValue: sum,
    resultType: F64,
  });
  b.terminate({ kind: "return", values: [value] });
  return b.finish();
}

/** The calls that are left in `fn`, which must be valid. */
function callsAfter(fn: IrFunction, levels: number, ...others: readonly IrFunction[]): number {
  const unfolded = unfoldRecursion(fn, levels, reentryIn([fn, ...others])(fn), new AllocSiteRegistry());
  expect(verifyIrFunction(unfolded)).toEqual([]);
  return countInstrs(unfolded, ({ kind }) => kind === "call");
}

describe("#9381 the calls left in a function", () => {
  it("doubles them with every level", () => {
    expect([0, 1, 2, 3].map((levels) => callsAfter(fib(), levels))).toEqual([2, 4, 8, 16]);
  });

  it("stops where the copies would get too large", () => {
    expect(callsAfter(fib(), 9)).toBe(16);
    expect(callsAfter(fib({ more: 9 }), 3)).toBe(8);
    expect(callsAfter(fib({ more: 10 }), 3)).toBe(2);
  });

  it("copies all calls of a level", () => {
    expect(callsAfter(fib({ calls: 4 }), 1)).toBe(16);
  });

  it("leaves a function alone that calls only another one", () => {
    const other = fib();
    expect(callsAfter(fib({ callee: other }), 3, other)).toBe(2);
  });
});

/** Functions of the module and what is asked of them. Each name is used once, since all are in one module. */
const PROGRAMS: Readonly<Record<string, readonly [functions: string, answer: string]>> = {
  fib: [`function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }`, `fib(20)`],
  "fib with statements": [
    `function fib2(n) { if (n === 0) return 0; if (n === 1) return 1; return fib2(n - 1) + fib2(n - 2); }`,
    `fib2(17)`,
  ],
  tak: [
    `function tak(x, y, z) { if (y >= x) return z; return tak(tak(x - 1, y, z), tak(y - 1, z, x), tak(z - 1, x, y)); }`,
    `tak(12, 8, 4)`,
  ],
  "a call in an argument": [
    `function ack(m, n) { return m === 0 ? n + 1 : n === 0 ? ack(m - 1, 1) : ack(m - 1, ack(m, n - 1)); }`,
    `ack(2, 7)`,
  ],
  "binomial numbers": [
    `function bin(n, k) { return k === 0 || k === n ? 1 : bin(n - 1, k - 1) + bin(n - 1, k); }`,
    `bin(12, 5)`,
  ],
  "parameters that change": [
    `function change(n, s) { if (n <= 0) return s; n = n - 1; s = s * 3 + n; return change(n, s) - change(n - 2, s); }`,
    `change(9, 1)`,
  ],
  "parameters that change places": [
    `function swap(a, b, n) { return n === 0 ? a * 10 + b : swap(b, a + 1, n - 1); }`,
    `swap(3, 5, 7)`,
  ],
  "the order of effects": [
    `let log = 0; function step(n) { log = (log * 7 + n) % 1000003; return n <= 0 ? 0 : step(n - 1) * 2 + step(n - 3); }`,
    `step(8) * 1e7 + log`,
  ],
  "an effect between two calls": [
    `let moves = 0; function hanoi(n) { if (n === 0) return 0; const a = hanoi(n - 1); moves = moves * 2 + a; return a + hanoi(n - 1) + 1; }`,
    `hanoi(5) + moves`,
  ],
  "a missing argument": [
    `function missing(n, m) { return n === 0 ? (m === undefined ? 1 : 2) : missing(n - 1); }`,
    `missing(5, 1) * 10 + missing(0, 1)`,
  ],
  "not a number, and minus zero": [
    `function turn(n, x) { return n > 0 ? turn(n - 1, -x) : x; }`,
    `(1 / turn(4, -0) < 0 ? 1 : 0) + (Number.isNaN(turn(3, NaN)) ? 2 : 0)`,
  ],
  texts: [`function rev(s) { return s === "" ? "" : rev(s.slice(1)) + s[0]; }`, `rev("abcdef") === "fedcba" ? 1 : 0`],
  "objects of their own": [
    `function make(d) { return d === 0 ? { l: null, r: null } : { l: make(d - 1), r: make(d - 1) }; }
     function check(t) { return t.l === null ? 1 : 1 + check(t.l) + check(t.r); }
     function apart(t) { return t.l === null ? 1 : t.l === t.r ? 0 : apart(t.l) * apart(t.r); }`,
    `check(make(5)) * 10 + apart(make(5))`,
  ],
  "a throw out of the copies": [
    `function thrower(n) { if (n === 3) throw new RangeError("x"); return n < 0 ? 0 : 1 + thrower(n - 1); }
     function caught(n) { try { return thrower(n); } catch (e) { return e instanceof RangeError ? 7 : 8; } }`,
    `caught(10) * 10 + caught(2)`,
  ],
  "two functions that call each other": [
    `function even(n) { return n === 0 ? 1 : odd(n - 1); } function odd(n) { return n === 0 ? 0 : even(n - 1); }`,
    `even(10) * 10 + odd(7)`,
  ],
  "a function that calls itself and another one": [
    `function back(n) { return n < 0 ? 0 : both(n - 4) + 1; } function both(n) { return n < 2 ? 1 : both(n - 1) + back(n - 2); }`,
    `both(9)`,
  ],
  "a function given to itself": [
    `function given(n, g) { return n === 0 ? 1 : g(n - 1, given) + given(n - 1, g); }`,
    `given(8, given)`,
  ],
  "a function that is replaced": [
    `let replaced = function (n) { return n < 2 ? n : replaced(n - 1) + replaced(n - 2); }; const old = replaced; replaced = (n) => n * 100;`,
    `old(5)`,
  ],
  "a depth the engine reaches too": [`function sum(n) { return n === 0 ? 0 : n + sum(n - 1); }`, `sum(5000)`],
};

describe("#9381 in a build", () => {
  const size = async (source: string, prefer?: "compact") => {
    const program = typedEntryProgram(`${source}\nexport function run() { return f(9); }`, [{ name: "run", arity: 0 }]);
    const { values, binary } = await runProgram(program, ["run"], { target: "standalone", prefer });
    expect(values).toEqual([expected(`${source}\nfunction run() { return f(9); }`)]);
    return binary.length;
  };

  it("unfolds a function, but not for a compact module", async () => {
    const fib = "function f(n) { return n < 2 ? n : f(n - 1) + f(n - 2); }";
    expect((await size(fib)) - (await size(fib, "compact"))).toBeGreaterThan(400);
  });

  it("keeps a function as it is that also comes back by way of another one", async () => {
    // A copy would save no frame on the way through `g`, and make each one of `f` larger.
    const both = `function f(n) { return n <= 0 ? 1 : n === 5 ? f(n - 1) * f(n - 2) : g(n) + 1; }
      function g(n) { return n <= 0 ? 2 : n === 6 ? g(n - 1) * g(n - 2) : f(n - 1) - 1; }`;
    expect(await size(both)).toBe(await size(both, "compact"));
  });
});

describe.each<VectorProgramTarget>(["standalone", "linear"])("#9381 on %s", (target) => {
  it("answers as the engine does", async () => {
    const programs = Object.entries(PROGRAMS);
    const names = programs.map((_, at) => `r${at}`);
    const source = programs
      .map(([, [functions, answer]], at) => `${functions}\nexport function r${at}() { return ${answer}; }\n`)
      .join("");
    const { values } = await runAll(source, names, target);
    expect(Object.fromEntries(programs.map(([title], at) => [title, values[at]]))).toEqual(
      Object.fromEntries(programs.map(([title], at) => [title, expected(source, names[at]!)])),
    );
  }, 180_000);
});
