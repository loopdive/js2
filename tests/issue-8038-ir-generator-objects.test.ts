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
import { AllocSiteRegistry } from "../src/ir/analysis/alloc-registry.js";
import { legalizeDynamicValues } from "../src/ir/program/dynamic-value-legalization.js";
import { asBlockId, asValueId, irDynamic, irVal, type IrFunction, type IrInstr } from "../src/ir/nodes.js";
import { TEST_GENERATOR_HOME } from "./helpers/generator-home.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { abortsAtRunTime, agreesWithNode, runnerOptions, runPrepared } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const identities = createTestIrFunctionIdentityFactory("issue-8038-ir-generator-objects");
const F64 = irVal({ kind: "f64" });
const EXTERN = irVal({ kind: "externref" });
const BOOL = irVal({ kind: "i32", boolean: true });
const SLOW = 180_000;

/** (#8125) The declaration's body unit, the generator its ordinary entry calls, legalized as the lane legalizes it. */
function lowered(code: string): IrFunction {
  const fn = analyzeSource(code).sourceFile.statements.find(ts.isFunctionDeclaration)!;
  const unit = lowerFunctionAstToIr(fn, {
    ownerUnitId: identities.next(fn.name!.text).unitId,
    paramTypeOverrides: [F64],
    returnTypeOverride: null,
    ...generatorLoweringOption(true, TEST_GENERATOR_HOME),
  }).lifted.find((lifted) => lifted.funcKind === "generator")!;
  return legalizeDynamicValues(unit, new AllocSiteRegistry());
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
    // (#8125) The function object the start suspend hands out is a parameter of the body unit; the last helper is
    // the body's `undefined` completion. (#8128) A helper defines the constants it reads.
    expect(helperKinds("function* g(n: number) { const m = n > 1 ? n + 1 : 0; yield m; return; }")).toEqual([
      "const+binary",
      "if",
      "intrinsic",
    ]);
    expect(helperKinds("function* g(n: number) { if (n > 1) { Math.sqrt(n); } yield n; return; }")).toEqual([
      "const+binary",
      "if.stmt",
      "intrinsic",
    ]);
  });

  // (#8128) Where a branch writes a slot of the function or suspends, the producer takes it apart into states.
  it("is taken apart where a branch writes a slot of the function or suspends", () => {
    expect(helperKinds("function* g(n: number) { let x = 0; if (n > 1) { x = n; } yield x; return; }")).toEqual([
      "const+binary",
      "intrinsic",
    ]);
    expect(helperKinds("function* g(n: number) { if (n > 1) { yield n; } return; }")).toEqual([
      "const+binary",
      "intrinsic",
    ]);
  });

  it("is refused by the async profile, so the host lane's async plans do not change", () => {
    const generator = branching("generator", (operand, result) => ({
      kind: "gen.start",
      operand: asValueId(operand),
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
      (fn) => fn.blocks[0]!.instrs.at(-1)!.kind === "if",
    )!;
    // The helper takes the `if`'s outer reads, not the values its branches define; (#8128) it defines the constant.
    expect(helper.params.map(({ value }) => value)).toEqual([asValueId(2), asValueId(0)]);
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
    "runs a Prepared generator whose branch writes a local (#8128)",
    async () => {
      const program = `export function* g(a) { var x = 0; if (a) { x = 1; } return x; }
var r = g(1).next();`;
      expect(await runPrepared(`${program}\nif (r.value !== 1 || !r.done) throw 1;`)).toBe("returned");
      expect(await runPrepared(`${program}\nif (r.value !== 0) throw 1;`)).toBe("threw");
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

// The adversarial review's probes: each answer agrees with node, or the program ends at the run-time abort where the
// realm does not hold what the answer needs (%GeneratorFunction.prototype%, %IteratorPrototype%'s members).
describe("#8038 generator functions and generator objects have the specification's prototypes", () => {
  const generators = `function* g(a) { yield 1; }
function* h() { yield 2; }
function t(f) { try { return String(f()); } catch (e) { return "E:" + e.constructor.name; } }
`;

  it(
    "a generator object inherits its function's own prototype, which inherits %GeneratorPrototype%",
    async () =>
      agreesWithNode(
        `${generators}var GP = Object.getPrototypeOf(g.prototype), it = g();
var d = Object.getOwnPropertyDescriptor(g, "prototype");
var out = [typeof g.prototype, Object.getPrototypeOf(it) === g.prototype, it instanceof g, g() instanceof h,
  Object.getPrototypeOf(it) === Object.getPrototypeOf(h()), GP === Object.getPrototypeOf(h.prototype),
  g.prototype !== h.prototype, Object.getOwnPropertyNames(g.prototype).length, g.prototype.hasOwnProperty("constructor"),
  Object.getPrototypeOf(it).hasOwnProperty("next"), GP.hasOwnProperty("next"),
  Object.getPrototypeOf(GP) === Object.prototype, Object.getPrototypeOf(Object.getPrototypeOf(GP)) === Object.prototype,
  typeof d.value, d.writable, d.enumerable, d.configurable, delete g.prototype, Object.getOwnPropertyNames(g).join(),
  t(function () { return new g(); }), g instanceof Function, Function.prototype.isPrototypeOf(g)].join();`,
      ),
    SLOW,
  );

  it(
    "OrdinaryCreateFromConstructor reads the generator function's prototype at each call",
    async () =>
      agreesWithNode(
        `${generators}var GP = Object.getPrototypeOf(h.prototype);
g.prototype = { x: 1 }; var a = g();
g.prototype = 1; var b = g();
var out = [Object.getPrototypeOf(a).x, Object.getPrototypeOf(b) === GP, GP.next.call(a).value,
  g.call(null, 3).next().done].join();`,
        true,
        // A script without the checker's diagnostics: the source writes a number to `g.prototype`.
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "a generator object's tag is %GeneratorPrototype%'s @@toStringTag",
    async () =>
      agreesWithNode(`${generators}var out = [String(g(5)), "" + g(), Object.prototype.toString.call(h())].join();`),
    SLOW,
  );

  it(
    "a %GeneratorPrototype% method reached through a generator's prototype throws a TypeError for another receiver",
    async () =>
      agreesWithNode(
        `${generators}var GP = Object.getPrototypeOf(g.prototype);
var out = [t(function () { GP.next.call({}); }), t(function () { GP.throw.call({}); }),
  t(function () { GP.return.call(1); })].join();`,
      ),
    SLOW,
  );

  // (#8130) %GeneratorFunction.prototype% is held: a generator function's [[Prototype]], tag and %GeneratorPrototype%'s
  // `constructor` agree with node (`tests/issue-8130-ir-generator-function-prototype.test.ts`); its `constructor`,
  // %GeneratorFunction%, is not held.
  it.each([["a generator function's constructor", "typeof g.constructor"]])(
    "ends at the run-time abort for %s, which the realm does not hold",
    async (_, read) => {
      // `Function` is read, so a member read of a function is the realm's [[Get]].
      await abortsAtRunTime(`var F = Function;\n${generators}var out = String(${read});`);
    },
    SLOW,
  );

  it(
    "a non-finite constant in a generator body is outlined, not plan data",
    async () =>
      agreesWithNode(
        `var c = 0; function* r() { c = NaN; yield Infinity; c = -Infinity; }
var it = r(); var v = it.next().value; var out = [c !== c, v, it.next().done, c].join();`,
      ),
    SLOW,
  );
});
