// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8038 — the generator producer takes an `if` that does not suspend as one ordinary instruction: the dynamic-value
// legalization turns nearly every dynamic operation into such an `if` (a kind chain), so before this change almost no
// real generator body reached the frame. The async profile keeps refusing it (its host-lane plans do not change).
// Stage 2: a generator object is a realm object over its frame whose %GeneratorPrototype% methods resume it, a
// non-exported `function*` declaration is admitted, and an empty generator body is lowered.
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";

import { analyzeSource } from "../src/checker/index.js";
import { lowerFunctionAstToIr } from "../src/ir/from-ast.js";
import { generatorLoweringOption } from "../src/ir/generator-selection.js";
import {
  ASYNC_SUSPENSION,
  GENERATOR_SUSPENSION,
  prepareLinearSuspendingIrFunction,
} from "../src/ir/async-linear-prepare.js";
import { verifyIrAsyncPlan } from "../src/ir/analysis/async-plan.js";
import { asBlockId, asValueId, irVal, type IrFunction, type IrInstr } from "../src/ir/nodes.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { agreesWithNode, refusal, runPrepared } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const identities = createTestIrFunctionIdentityFactory("issue-8038-ir-generator-objects");
const F64 = irVal({ kind: "f64" });
const EXTERN = irVal({ kind: "externref" });
const BOOL = irVal({ kind: "i32", boolean: true });
const SLOW = 180_000;

function lowered(code: string): IrFunction {
  const fn = analyzeSource(code).sourceFile.statements.find(ts.isFunctionDeclaration)!;
  return lowerFunctionAstToIr(fn, {
    ownerUnitId: identities.next(fn.name!.text).unitId,
    paramTypeOverrides: [F64],
    returnTypeOverride: null,
    ...generatorLoweringOption(true),
  }).main;
}

/** The kinds of each state function's one instruction. */
function helperKinds(code: string): string[] | null {
  const prepared = prepareLinearSuspendingIrFunction(lowered(code), GENERATOR_SUSPENSION);
  if (!prepared) return null;
  expect(verifyIrAsyncPlan(prepared.main.asyncPlan!)).toEqual([]);
  return prepared.stateFunctions.map((fn) => fn.blocks[0]!.instrs.map((instr) => instr.kind).join("+"));
}

/** `seed`, then `seed > 1 ? seed : 0` through a value `if`, then the suspension `suspend` makes of a null. */
function branching(funcKind: "async" | "generator", suspend: (operand: number, result: number) => IrInstr): IrFunction {
  const [seed, zero, cond, picked, promise, resumed] = [0, 1, 2, 3, 4, 5].map(asValueId);
  return {
    unitId: identities.next(`branching_${funcKind}`).unitId,
    name: `branching_${funcKind}`,
    params: [{ name: "seed", value: seed, type: F64 }],
    resultTypes: [],
    blocks: [
      {
        id: asBlockId(0),
        blockArgs: [],
        blockArgTypes: [],
        instrs: [
          { kind: "const", value: { kind: "f64", value: 0 }, result: zero, resultType: F64 },
          { kind: "binary", op: "f64.gt", lhs: seed, rhs: zero, result: cond, resultType: BOOL },
          { kind: "if", cond, then: [], thenValue: seed, else: [], elseValue: zero, result: picked, resultType: F64 },
          { kind: "const", value: { kind: "null", ty: EXTERN }, result: promise, resultType: EXTERN },
          suspend(promise, resumed),
        ],
        terminator: { kind: "return", values: [] },
      },
    ],
    exported: false,
    valueCount: 6,
    funcKind,
  };
}

describe("#8038 a suspension-free `if` in a generator body", () => {
  it("is one helper, whether it is a value or a statement `if`", () => {
    expect(helperKinds("function* g(n: number) { const m = n > 1 ? n + 1 : 0; yield m; return; }")).toEqual([
      "binary",
      "if",
    ]);
    expect(helperKinds("function* g(n: number) { if (n > 1) { Math.sqrt(n); } yield n; return; }")).toEqual([
      "binary",
      "if.stmt",
    ]);
  });

  it("is still refused where a branch writes a slot of the function or suspends", () => {
    expect(helperKinds("function* g(n: number) { let x = 0; if (n > 1) { x = n; } yield x; return; }")).toBeNull();
    expect(helperKinds("function* g(n: number) { if (n > 1) { yield n; } return; }")).toBeNull();
  });

  it("is refused by the async profile, so the host lane's async plans do not change", () => {
    const generator = branching("generator", (_operand, result) => ({
      kind: "gen.start",
      result: asValueId(result),
      resultType: EXTERN,
    }));
    const async = branching("async", (operand, result) => ({
      kind: "await",
      operand: asValueId(operand),
      result: asValueId(result),
      resultType: F64,
    }));
    const helper = prepareLinearSuspendingIrFunction(generator, GENERATOR_SUSPENSION)!.stateFunctions.find(
      (fn) => fn.blocks[0]!.instrs[0]!.kind === "if",
    )!;
    // The helper takes the `if`'s outer reads, not the values its branches define.
    expect(helper.params.map(({ value }) => value)).toEqual([asValueId(2), asValueId(0), asValueId(1)]);
    expect(prepareLinearSuspendingIrFunction(async, ASYNC_SUSPENSION)).toBeNull();
  });

  it(
    "lets a Prepared generator whose body branches on a dynamic value compile, and its call stays lazy",
    async () => {
      const program = `var ran = 0;
export function* g(a) { ran = a ? 1 : 2; if (a) { ran = 3; } }
var it = g(9);`;
      expect(await runPrepared(`${program}\nif (ran !== 0 || typeof it !== "object") throw 1;`)).toBe("returned");
      expect(await runPrepared(`${program}\nif (ran === 0) throw 1;`)).toBe("threw");
    },
    SLOW,
  );

  it(
    "refuses a Prepared generator whose branch writes a local by name",
    async () => {
      const source = `export function* g(a) { var x = 0; if (a) { x = 1; } return x; } g(1);`;
      expect(await refusal(source)).toContain("generator-plan producer cannot represent the complete body of g");
    },
    SLOW,
  );
});

describe("#8038 generator objects on the Prepared path", () => {
  // A generator body here holds no string: a frame value of type string is the next slice (the issue's gaps).
  it(
    "next, return and throw resume the frame and answer iterator results; the call stays lazy",
    async () =>
      agreesWithNode(
        `var log = 0;
function* g(a) { log = log * 10 + a; yield a; log = log * 10 + 9; yield a + 1; return 7; }
var it = g(1); var out = log + "|";
function step(r) { return r.value + ":" + r.done + ","; }
out += step(it.next()) + step(it.next(5)) + step(it.next()) + step(it.next()) + log;
var t = g(2); t.next(); var caught;
try { t.throw("x"); } catch (e) { caught = e; }
out += "|" + caught + step(t.next());
var u = g(3); out += "|" + step(u.return(4)) + step(u.next()) + log;
out += "|" + typeof it + (Object.getPrototypeOf(it) === Object.getPrototypeOf(u)) + (it !== u) + Object.keys(it).length;`,
      ),
    SLOW,
  );

  it(
    "a %GeneratorPrototype% method throws a TypeError for a receiver that is no generator",
    async () =>
      agreesWithNode(
        `function t(f) { try { f(); return "ok"; } catch (e) { return e.constructor.name; } }
function* g() { yield 1; }
var proto = Object.getPrototypeOf(g());
var out = t(function () { proto.next.call({}); }) + t(function () { proto.return.call(1); }) + t(function () { proto.throw.call([]); }) + t(function () { proto.next.call(g()); });`,
      ),
    SLOW,
  );

  it(
    "an empty generator body completes on its first resume",
    async () =>
      agreesWithNode(
        `function* g() {}
var it = g(); var r = it.next(); var out = "" + r.value + r.done + it.next().done;`,
      ),
    SLOW,
  );
});
