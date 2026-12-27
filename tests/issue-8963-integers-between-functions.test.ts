// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #8963: an argument or a result that is an int32 or a uint32 in every call goes from function to function as an i32. A
 * function with a call of itself is not inlined, nor is one with a loop where another loop stands beside its call.
 */
import { describe, expect, it } from "vitest";
import { annotateIr } from "../scripts/annotate-ir.mts";
import { functionsWithKnownCallers } from "../src/ir/analysis/known-callers.js";
import { irUnitFuncRef } from "../src/ir/core/callable-bindings.js";
import type { IrFunctionIdentity } from "../src/ir/identity.js";
import { asBlockId, type IrFunction, type IrInstr } from "../src/ir/nodes.js";
import { createTestIrClassId, createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { describeNumberPrograms, type ProgramWithFunctions } from "./helpers/integer-programs.js";
import { agreesWithNode } from "./helpers/prepared-node-agreement.js";

const COUNT =
  "function count(from, end) { let n = 0; for (let i = from; i < end; i++) n = (n + (i & 1)) | 0; return n; }";
const MIX = "function mix(h, n) { for (let i = 0; i < n; i++) h = (h ^ (i * 40503)) >>> 0; return h; }";

/**
 * What the function of a program gets and returns, by the program: its last part is the body of `run`. A call with
 * constants alone is computed while compiling (#9585).
 */
const SIGNATURES: Record<string, readonly [string, string, string]> = {
  "int32 in every call": [
    COUNT,
    "const end = INTS[2] & 63; return count(0, end) + count(-3, end);",
    "(%0: i32 from, %1: i32 end) -> i32",
  ],
  "a uint32": [MIX, "return mix(4000000000, INTS[2] & 63);", "(%0: i32 h, %1: i32 n) -> i32"],
  "a fraction in one call": [
    COUNT,
    "const end = INTS[2] & 63; return count(0, end) + count(0.5, end);",
    "(%0: f64 from, %1: i32 end) -> i32",
  ],
  "a number that may be NaN": [COUNT, "return count(0, position / position);", "(%0: i32 from, %1: f64 end) -> i32"],
  "-0 as a result": [
    "function low(i) { while (i > 9) i = i - 7; return -i; }",
    "return 1 / low(INTS[0]) + low(12);",
    "(%0: i32 i) -> f64",
  ],
  "a function that is a value too": [
    `${COUNT} const table = [count];`,
    "return count(0, 50) + table[0](0.5, 3);",
    "(%0: externref from, %1: externref end) -> i32",
  ],
};

const PROGRAMS: Record<string, ProgramWithFunctions> = {
  "a search that hands its place on": [
    "function find(low, high, key) { if (low >= high) return low; const mid = (low + high) >> 1; return INTS[mid] < key ? find(mid + 1, high, key) : find(low, mid, key); }",
    "for (let i = 0; i < 16; i++) INTS[i] = i * i - 40; let n = 0; for (let key = -50; key < 200; key = key + 9) n = n * 17 % 1000003 + find(0, 16, key); return n;",
  ],
  "arguments past int32 and below zero": [
    MIX,
    "let n = 0; for (let k = 0; k < 9; k++) n = n * 3 % 1000003 + mix(-k >>> 0, k); return n;",
  ],
  "an int32 and a uint32 for one parameter": [
    "function show(x, n) { return n > 0 ? show(x, n - 1) : x / 3; }",
    "return show(-5, 2) + show(4294967290, 2);",
  ],
  "a uint32 as a result and as an argument": [
    "function half(x, n) { while (n > 0) { x = (x - 1) >>> 0; n--; } return x; } function third(x, n) { return n > 0 ? third(x, n - 1) : x / 3 + (x > 5 ? 1 : 2); }",
    "return third(half(0, 3), 2) + half(2147483650, 1) / 7;",
  ],
  "arguments that swap in the call": [
    "function gcd(a, b) { return b === 0 ? a : gcd(b, a % b); }",
    "let n = 0; for (let i = 1; i < 30; i++) n = n * 7 % 1000003 + gcd(i * 12, 90 - i); return n;",
  ],
  "a counter that a call moves": [
    "function step(k, n) { position = position + k; return n > 0 ? step(k + 1, n - 1) : position; }",
    "let n = 0; for (let i = 0; i < 5; i++) n = n * 5 + step(i, 3) + position; return n;",
  ],
  "a result from a loop and one behind it": [
    "function seek(from, value) { for (let i = from; i < 64; i++) if (BYTES[i] === value) return i; return from > 0 ? seek(0, value) : -1; }",
    "return seek(9, 37) * 1000 + seek(3, 222) * 10 + seek(2, 1);",
  ],
  "a fraction as the early result": [
    "function quarter(k, n) { for (let i = 0; i < n; i++) if (i > k) return i / 4; return n; }",
    "return quarter(4, 9) * 100 + quarter(9, 4);",
  ],
  "an argument that a call computes": [
    "function up(x, n) { while (n > 0) { x = x + 1; n--; } return x; }",
    "return up(up(up(1, 2), up(0, 3)), up(2147483640, 7) & 7);",
  ],
  "a parameter that is written": [
    "function halves(x, n) { let steps = 0; while (x > 1) { x = x >>> 1; steps++; } return n > 0 ? steps + halves(steps, n - 1) : steps; }",
    "return halves(4000000000, 3);",
  ],
  "a sum that leaves int32 in a recursion": [
    "function grow(x, n) { return n > 0 ? grow(x + 1000000000, n - 1) : x; }",
    "return grow(1, 2) + grow(1, 9);",
  ],
  "a result that grows through four functions, the caller first": [
    `${["one", "two", "three", "four"]
      .map((name, i, names) => {
        const next = names[i + 1] ? `${names[i + 1]}(k)` : "INTS[5]";
        return `function ${name}(k) { let x = 1; for (let i = 0; i < 2; i++) if (INTS[i + 1] > k) x = ${next}; return x; }`;
      })
      .join(" ")}`,
    "for (let i = 0; i < 16; i++) INTS[i] = i * 3; return one(0) * 2 + two(1);",
  ],
  "a missing argument and one too many": [
    `${COUNT} function twice(k, n) { for (let i = 0; i < k; i++) n = n + 2; return n; }`,
    "const n = count(3); return count(0, 9, 0.5) * 10 + (n === 0 ? 1 : 2) + twice(3, 4);",
  ],
};

const signatureOf = (functions: string, body: string): string => {
  const module =
    "const INTS = new Int32Array(16); let position = 0; export function move() { position = position + 0.5; INTS[2] = 5; return 0; }";
  const loop = "while (position > 9) position = position / 2;";
  const ir = annotateIr("main.js", `${module} ${functions} export function run() { ${loop} ${body} }`);
  return /func @(?:count|mix|low)(\(.*\) -> .*) \{/.exec(ir)![1]!;
};

describe("#8963 a function whose callers are all known", () => {
  const identities = createTestIrFunctionIdentityFactory("issue-8963-integers-between-functions");
  const helper = identities.next("helper");
  const target = irUnitFuncRef(helper);
  const call: IrInstr = { kind: "call", target, args: [], result: null, resultType: null };
  const functionOf = (
    { unitId, name }: IrFunctionIdentity,
    instrs: readonly IrInstr[],
    others: Partial<IrFunction> = {},
  ): IrFunction => ({
    unitId,
    name,
    params: [],
    resultTypes: [],
    blocks: [
      { id: asBlockId(0), blockArgs: [], blockArgTypes: [], instrs, terminator: { kind: "return", values: [] } },
    ],
    exported: false,
    valueCount: 0,
    ...others,
  });
  const isKnown = (instrs: readonly IrInstr[], caller: Partial<IrFunction> = {}, callee: Partial<IrFunction> = {}) =>
    functionsWithKnownCallers([
      functionOf(helper, [], callee),
      functionOf(identities.next("caller"), instrs, caller),
    ]).has(helper.unitId);

  it("is only called, by functions that do not suspend", () => {
    const signature = { params: [], returnType: null };
    const closure: IrInstr = {
      kind: "closure.new",
      liftedFunc: target,
      signature,
      captureFieldTypes: [],
      captures: [],
      result: null,
      resultType: null,
    };
    const construction: IrInstr = {
      kind: "class.new",
      target,
      shape: {
        classId: createTestIrClassId("Point", 0),
        className: "Point",
        fields: [],
        methods: [],
        constructorParams: [],
      },
      args: [],
      result: null,
      resultType: null,
    };
    expect(isKnown([call])).toBe(true);
    expect(isKnown([])).toBe(false);
    expect(isKnown([], {}, { blocks: functionOf(helper, [call]).blocks })).toBe(false);
    expect(isKnown([call, closure])).toBe(false);
    expect(isKnown([call, construction])).toBe(false);
    expect(isKnown([call], { funcKind: "generator" })).toBe(false);
    expect(isKnown([call], {}, { funcKind: "generator" })).toBe(false);
    expect(isKnown([call], {}, { exported: true })).toBe(false);
  });
});

describe("#8963 numbers from function to function", () => {
  it.each(Object.entries(SIGNATURES))("%s", (_, [functions, body, signature]) => {
    expect(signatureOf(functions, body)).toBe(signature);
  });
});

it("#8963 a function that the host can call keeps its f64", () => {
  const own = "export function own(x: number): number { while (x > 9) x = x - 7; return x >>> 0; }";
  const ir = annotateIr("main.ts", `${own} export function run(): number { return own(30); }`);
  // Its entry for the host, which the checker names.
  expect(ir).toMatch(/export func @\S*host\S*\(%0: f64 \S+\) -> f64 \{/);
});

describeNumberPrograms("#8963 answers what the JS engine does across calls", PROGRAMS);
describeNumberPrograms(
  "#8963 answers what the JS engine does for the functions above",
  Object.fromEntries(Object.entries(SIGNATURES).map(([name, [functions, body]]) => [name, [functions, body]])),
);

it("#8963 a function that a generator calls answers an f64", async () => {
  await agreesWithNode(`
    ${MIX}
    function* walk(p) {
      const t = p >>> 0;
      yield t;
      if (t > 5) yield 1; else yield 2;
      for (let c = 4294967295; c > 4294967292; c = (c - 1) >>> 0) yield c;
      const m = mix(4000000000, 3);
      yield m / 3;
    }
    var out = "";
    for (const v of walk(-4)) out += v + " ";`);
});
