// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9055: an array literal of numbers that never leaves its function lies at a fixed place, where one at a time is enough. */
import { describe, expect, it } from "vitest";
import { annotateIr } from "../scripts/annotate-ir.mts";
import { AllocSiteRegistry } from "../src/ir/analysis/alloc-registry.js";
import { reentryIn } from "../src/ir/analysis/reentry.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irUnitFuncRef } from "../src/ir/core/callable-bindings.js";
import { irVal, irVec, type IrFunction, type IrInstr, type IrValueId } from "../src/ir/nodes.js";
import { staticArrays } from "../src/ir/passes/static-arrays.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { describeNumberPrograms, type ProgramWithFunctions } from "./helpers/integer-programs.js";

const LOOP = "for (let k = 0; k < 6; k++)";

/** Each literal needs one place. */
const STATIC: Record<string, ProgramWithFunctions> = {
  "an array of the function": [
    "",
    `const a = [1, 2, 3]; ${LOOP} for (let i = 0; i < 3; i++) a[i] = a[i] * 2 + k; return a[0] * 100 + a[1] * 10 + a[2];`,
  ],
  "an array of each pass": [
    "",
    `let s = 1; ${LOOP} { const a = [k * 0.5, k]; a[1] = a[1] + a[0]; s = s * 2 + a[1]; } return s;`,
  ],
  "the length": [
    "",
    "const a = [4, 5, 6]; let s = 0; for (let i = 0; i < a.length; i++) s = s + a[i]; return s * a.length;",
  ],
  "a branch and a loop around the uses": [
    "",
    `let s = 0; const a = [1, 2]; ${LOOP} { if (k & 1) a[0] = a[0] + k; else { a[1] = a[1] * 2; s = s + a[0]; } } return s + a[1];`,
  ],
  "a call of a function that calls others": [
    "function twice(n) { return n * 2; } function more(n) { return twice(n) + twice(n + 1); }",
    `let s = 0; ${LOOP} { const a = [k, 1]; a[1] = more(a[0] * 1); s = s + a[0] * a[1]; } return s;`,
  ],
  "a function that calls itself before the literal": [
    "function sum(n) { let below = 1; if (n > 0) below = sum(n - 1); const a = [n, below]; a[0] = a[0] + 1; return a[0] * a[1]; }",
    "return sum(5);",
  ],
  "a function that calls itself behind the last use": [
    "function sum(n) { const a = [n, n + 1]; a[0] = a[0] * a[1]; const own = a[0] * 1; let below = 0; if (n > 0) below = sum(n - 1); return own + below; }",
    "return sum(5);",
  ],
  "one constant that is overwritten": [
    "function next(n) { const a = [1, 2]; a[0] = a[0] + n; return a[0] * a[1]; }",
    "return next(1) * 100 + next(2);",
  ],
  "a constant beside a number, never overwritten": [
    "function half(n) { const a = [0.5, n]; return a[0] * a[1]; }",
    "return half(1) * 100 + half(2);",
  ],
  "uses behind a return": [
    "function pick(n) { const a = [n, 2, 3]; if (n < 2) return a[0] * 5; if (n > 3) { a[1] = a[1] + n; return a[1] * 7; } a[2] = a[2] * a[0]; return a[2] + a[1] * 10; }",
    "let s = 0; for (let i = 0; i < 6; i++) s = s * 3 + pick(i); return s;",
  ],
  "a function that calls one that calls itself": [
    "function sum(n) { let below = 1; if (n > 0) below = sum(n - 1); return below * 2 + n; }",
    `let s = 0; ${LOOP} { const a = [k, 1]; a[1] = sum(k); s = s * 2 + a[0] * a[1]; } return s;`,
  ],
  "a visit of each element": [
    "",
    `let s = 0; ${LOOP} { const a = [k, 2, 3]; a[0] = a[0] + 1; a.forEach((x) => { s = s * 2 + x; }); } return s;`,
  ],
  "constants in a function that calls itself": [
    "function sum(n) { const w = [0.5, -0, 2]; let below = 0; if (n > 0) below = sum(n - 1); return below * w[0] + w[2] * n + (1 / w[1] < 0 ? 1 : 0); }",
    "return sum(6);",
  ],
};

/** Each literal makes arrays that are in use at the same time, or that leave the function. */
const ON_THE_HEAP: Record<string, ProgramWithFunctions> = {
  "a function that calls itself": [
    "function tree(n) { const a = [n, n - 1, 0]; if (n > 0) a[2] = tree(n - 1); return a[0] * 3 + a[1] + a[2]; }",
    "return tree(5);",
  ],
  "functions that call each other": [
    "function even(n) { const a = [n, 1]; if (n > 0) a[1] = odd(n - 1); return a[0] * 3 + a[1]; } function odd(n) { if (n > 0) return even(n - 1) * 2; return 1; }",
    "return even(6);",
  ],
  "a use in a later pass than the call": [
    "function tree(n) { let s = 0; const a = [n, 1]; for (let i = 0; i < 2; i++) { s = s * 3 + a[0] + a[1]; a[0] = a[0] + 1; if (n > 0) s = s + tree(n - 1); } return s; }",
    "return tree(3);",
  ],
  "a use behind a return that follows the call": [
    "function tree(n) { const a = [n, 2, 3]; a[1] = n * 5; if (n < 1) return a[0] + a[1] * 1; const below = tree(n - 1); if (below > 1000) return a[2] * 1; return below * 2 + a[0] + a[1] * 1; }",
    "return tree(4) * 1;",
  ],
  "a closure that calls the function": [
    "let depth = 0; function own(n) { const a = [n, 1]; const below = () => { depth = depth * 3 + own(n - 1); }; if (n > 0) below(); return a[0] * 10 + a[1]; }",
    "depth = 0; return own(4) * 1000 + depth;",
  ],
  "a method that needs an array": ["", `const a = [4, 2, 3]; ${LOOP} a.push(k); return a[2] * a.length;`],
  "a conversion that runs the function": [
    "function own(n) { const a = [n, 1]; const o = { valueOf() { return n > 0 ? own(n - 1) : 2; } }; a[1] = +o; return a[0] * 10 + a[1]; }",
    "return own(4);",
  ],
};

const numbers = (count: number): string => Array.from({ length: count }, (_, i) => (i % 9) / 8).join();

const MATRICES: ProgramWithFunctions = [
  "",
  `const a = [${numbers(64)}]; const b = [${numbers(63)}, 5]; const c = [${numbers(64)}];
  for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) {
    let s = 0; for (let k = 0; k < 8; k++) s = s + a[i * 8 + k] * b[k * 8 + j];
    c[i * 8 + j] = s;
  }
  let t = 0; for (let i = 0; i < 64; i++) t = t * 0.5 + c[i]; return t;`,
];

const numbersWithOneWrite = (count: number): ProgramWithFunctions => [
  "",
  `const a = [${numbers(count)}]; a[1] = a[2] * 3; let s = 0; for (let i = 0; i < ${count}; i++) s = s * 0.5 + a[i]; return s;`,
];

const programOf = ([functions, body]: ProgramWithFunctions): string => `${functions} export function run() { ${body} }`;
const irOf = (program: ProgramWithFunctions): string => annotateIr("main.js", programOf(program));

describe("#9055 an array literal of numbers", () => {
  it.each(Object.entries(STATIC))("is a buffer for %s", (_, program) => {
    expect(irOf(program)).toContain("buffer.get");
    expect(irOf(program)).not.toContain("vec.");
  });

  it.each(Object.entries(ON_THE_HEAP))("stays an array for %s", (_, program) => {
    expect(irOf(program)).toContain("vec.new_fixed");
    expect(irOf(program)).not.toContain("buffer.");
  });

  it("is written once where nothing else writes to it", () => {
    expect(irOf(STATIC["constants in a function that calls itself"]!)).not.toContain("buffer.set");
  });

  it("takes several passes of a loop around the accesses at once, as an array does", () => {
    expect(irOf(MATRICES).match(/buffer\.get /g)!.length).toBeGreaterThan(4);
  });

  it("stays an array where storing its many elements costs more than its accesses save", () => {
    expect(irOf(numbersWithOneWrite(256))).toContain("buffer.set");
    expect(irOf(numbersWithOneWrite(257))).toContain("vec.set");
  });
});

/** What no JavaScript program compiles to today, but the IR can say. */
describe("#9055 an array of constructed IR", () => {
  const identities = createTestIrFunctionIdentityFactory("static-arrays");
  const F64 = irVal({ kind: "f64" });
  const I32 = irVal({ kind: "i32" });
  const VEC = irVec(F64, false);

  /** The function makes an array of one element and returns what `use` answers. */
  const functionWith = (use: (array: IrValueId, b: IrFunctionBuilder) => IrValueId, element = F64): IrFunction => {
    const b = new IrFunctionBuilder(identities.next("own"), [F64]);
    b.openBlock();
    const array = b.emitVecNewFixed([b.emitConst({ kind: "f64", value: 7 }, element)], element, VEC);
    b.terminate({ kind: "return", values: [use(array, b)] });
    return b.finish();
  };
  const firstOf = (array: IrValueId, b: IrFunctionBuilder, access = { inBounds: true }): IrValueId =>
    b.emitVecGet(array, b.emitConst({ kind: "i32", value: 0 }, I32), F64, access);
  const kindsOf = (fn: IrFunction): readonly string[] =>
    fn.blocks.flatMap(({ instrs }) => instrs.map(({ kind }) => kind));
  const isStatic = (fn: IrFunction): boolean =>
    !kindsOf(staticArrays(fn, reentryIn([fn])(fn), new AllocSiteRegistry())).includes("vec.new_fixed");

  it("stays one where it leaves the function, may lack the element, holds no f64, or outlives a stop", () => {
    expect(isStatic(functionWith(firstOf))).toBe(true);
    expect(isStatic(functionWith((array) => array))).toBe(false);
    expect(isStatic(functionWith((array, b) => firstOf(array, b, { inBounds: false })))).toBe(false);
    expect(isStatic(functionWith(firstOf, I32))).toBe(false);
    expect(isStatic({ ...functionWith(firstOf), funcKind: "generator" })).toBe(false);
  });

  it("is in use while an iterator or an async function that waits runs code", () => {
    const own = functionWith(firstOf);
    const callee = functionWith(firstOf);
    const call: IrInstr = { kind: "call", target: irUnitFuncRef(callee), args: [], result: null, resultType: null };
    const visit = { kind: "forof.iter", body: [] } as unknown as IrInstr;
    const startsAgain = (instr: IrInstr, others: Partial<IrFunction> = {}): boolean =>
      reentryIn([own, { ...callee, ...others }])(own)(instr);
    expect(startsAgain(call)).toBe(false);
    expect(startsAgain(call, { funcKind: "async" })).toBe(true);
    expect(startsAgain(visit)).toBe(true);
    const branch = { kind: "if.stmt", then: [visit, ...own.blocks[0]!.instrs], else: [] } as unknown as IrInstr;
    expect(startsAgain(branch)).toBe(true);
  });
});

describeNumberPrograms("#9055 answers what the JS engine does", {
  ...STATIC,
  ...ON_THE_HEAP,
  "a product of matrices": MATRICES,
  "a long array": numbersWithOneWrite(257),
});
