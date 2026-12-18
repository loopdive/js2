// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8125 — generator bodies on the Prepared path: a generator declaration's entry runs in an ordinary function that
// hands its bound values to the body unit (as a generator expression's does, #8123); the generator producer takes a
// string constant (rematerialized in each helper that reads it), a value the native frame cannot hold whose one
// reader is the next instruction (run in that instruction's helper) and a top-level `throw` (whose block ends in the
// reject of its value); the native frame holds a Boolean on its i32 carrier; the body unit reads the arguments count
// its entry took. What stays out refuses by name, at the lowering or once the build has legalized the body: the
// generator's body is the run-time abort, never the program's build.
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { analyzeSource } from "../src/checker/index.js";
import { lowerFunctionAstToIr } from "../src/ir/from-ast.js";
import { generatorLoweringOption } from "../src/ir/generator-selection.js";
import { GENERATOR_SUSPENSION, prepareLinearSuspendingIrFunction } from "../src/ir/async-linear-prepare.js";
import { AllocSiteRegistry } from "../src/ir/analysis/alloc-registry.js";
import { verifyIrAsyncPlan } from "../src/ir/analysis/async-plan.js";
import { irVal } from "../src/ir/core/types.js";
import { legalizeDynamicValues } from "../src/ir/program/dynamic-value-legalization.js";
import { abortBodies, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { TEST_GENERATOR_HOME } from "./helpers/generator-home.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const SLOW = 180_000;
const identities = createTestIrFunctionIdentityFactory("issue-8125-ir-generator-control-flow");
const probes = `function t(f) { try { return String(f()); } catch (e) { return "E:" + (e instanceof TypeError ? "TypeError" : e); } }
function all(it) { var r = [], n = it.next(); while (!n.done) { r.push(n.value); n = it.next(); } return r.join(); }
`;

/** The kinds of each helper's instructions, and the kinds of the plan's values, of a declaration's body unit. */
function produced(code: string) {
  const fn = analyzeSource(code).sourceFile.statements.find(ts.isFunctionDeclaration)!;
  const body = lowerFunctionAstToIr(fn, {
    ownerUnitId: identities.next(fn.name!.text).unitId,
    paramTypeOverrides: [irVal({ kind: "f64" })],
    ...generatorLoweringOption(true, TEST_GENERATOR_HOME),
  }).lifted.find((unit) => unit.funcKind === "generator")!;
  const prepared = prepareLinearSuspendingIrFunction(
    legalizeDynamicValues(body, new AllocSiteRegistry()),
    GENERATOR_SUSPENSION,
  )!;
  const plan = prepared.main.asyncPlan!;
  expect(verifyIrAsyncPlan(plan)).toEqual([]);
  return {
    helpers: prepared.stateFunctions.map((unit) => unit.blocks[0]!.instrs.map(({ kind }) => kind).join("+")),
    values: plan.values.map(({ type }) => (type.kind === "val" ? type.val.kind : type.kind)),
    final: plan.states.at(-1)!.terminator.kind,
  };
}

describe("#8125 the generator producer's native frame shapes", () => {
  it("rematerializes a string constant in each helper that reads it: no plan value is a string", () => {
    const { helpers, values } = produced(
      'function* g(n: number) { const k = "key"; yield k.length; yield n; return k.length; }',
    );
    expect(helpers).toEqual(["string.const+string.len", "string.const+string.len", "intrinsic"]);
    expect(values).not.toContain("string");
  });

  it("gives each later copy of a rematerialized string constant its own allocation site", () => {
    const fn = analyzeSource(
      'function* g(n: number) { const k = "key"; yield k.length; yield k.length; }',
    ).sourceFile.statements.find(ts.isFunctionDeclaration)!;
    const allocations = new AllocSiteRegistry();
    const body = lowerFunctionAstToIr(fn, {
      ownerUnitId: identities.next("g").unitId,
      paramTypeOverrides: [irVal({ kind: "f64" })],
      allocRegistry: allocations,
      ...generatorLoweringOption(true, TEST_GENERATOR_HOME),
    }).lifted.find((unit) => unit.funcKind === "generator")!;
    const sites = prepareLinearSuspendingIrFunction(
      legalizeDynamicValues(body, allocations),
      GENERATOR_SUSPENSION,
      allocations,
    )!
      .stateFunctions.flatMap((unit) => unit.blocks[0]!.instrs)
      .filter((instr) => instr.kind === "string.const")
      .map((instr) => instr.alloc);
    expect(sites).toHaveLength(2);
    expect(new Set(sites).size).toBe(2);
    expect(sites.every((site) => site !== undefined && allocations.resolve(site) !== null)).toBe(true);
  });

  it("runs a top-level throw in its helper, and ends the block in the reject of the thrown value", () => {
    expect(produced('function* g(n: number) { throw "x"; }')).toEqual({
      helpers: ["string.const+coerce.to_externref", "throw"],
      values: ["externref", "f64", "externref", "externref"],
      final: "reject",
    });
  });
});

describe("#8125 generator bodies on the Prepared path", () => {
  it(
    "string constants and Booleans cross yields in declarations and expressions",
    async () =>
      agreesWithNode(
        `${probes}var log = "";
var o = { key: "v" };
var e = function* (a) { var k = "key"; yield o[k] + a; log += "|"; yield "lit"; yield k.length; yield a > 1;
  var b = a > 1; yield 0; yield b; yield !b; yield typeof b; };
function* d(a) { yield "s"; yield o.key === "v"; var c = a === 1; yield 0; yield c; }
var out = all(e(2)) + "/" + all(e(0)) + "/" + all(d(1)) + "/" + all(d(2)) + log;`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "a generator declaration binds its parameters at the call and runs its body at the first next",
    async () =>
      agreesWithNode(
        `${probes}var log = 0;
function* g([a, b = 2], { c } = { c: 3 }) { log = log * 10 + 1; yield a + b + c; }
var it = g([1]); var out = log + ",";
out += it.next().value + "," + log + ",";
out += t(function () { g(null); return "called"; }) + ",";
out += t(function () { g([1], null); return "called"; }) + ",";
out += (Object.getPrototypeOf(g([1])) === g.prototype) + ",";
function* empty() {}
out += empty().next().done + "," + log;`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "a top-level throw completes the generator, at its first next or after a yield, and skips what follows it",
    async () =>
      agreesWithNode(
        `${probes}var following = 0;
var iter = function* () { throw "x"; following += 1; }();
var out = t(function () { return iter.next().value; }) + following + t(function () { return iter.next().done; });
function* g(a) { yield a; throw a + 1; }
var it = g(1);
out += "|" + it.next().value + t(function () { return it.next(); }) + it.next().done;
function* thrower(e) { throw e; }
var th = thrower(new TypeError("m"));
out += "|" + t(function () { return th.next(); }) + t(function () { return th.next().done; });
var r = thrower(1);
out += "|" + r.return(4).value + r.next().done;`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  // Review of #8125: the legalization spells `"a" + x` with frame values between the string and its reader.
  it(
    "a string the legalization computes before its reader joins the reader's helper, called or not",
    async () =>
      agreesWithNode(
        `${probes}var e = function* (x) { yield "a" + x; };
var f = function* (x) { yield 1; var s = "a" + x; yield s; };
var h = function* (x) { var s = "a" + x; yield 1; yield s; };
var j = function* (x) { var s = "a" + x; yield s + s; };
var uncalled = function* (x) { yield "u" + x; };
function* d(x) { yield "d" + x; }
var out = typeof uncalled + all(e(1)) + all(f(2)) + all(h(3)) + all(j(5)) + all(d(6));`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "a string constant that is also a property key keeps one allocation site per copy",
    async () =>
      agreesWithNode(
        `${probes}function* g() { var k = "key"; var o = {}; o[k] = 1; yield 0; yield k + k; yield k.length; yield o.key; }
var out = all(g());`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "a generator's body reads the arguments count its entry took",
    async () =>
      agreesWithNode(
        `${probes}function* g(a) { yield arguments.length; }
function* d(a = arguments.length) { yield a; }
var e = function* () { yield arguments.length; };
var out = all(g(1, 2, 3)) + all(d(undefined, 2)) + all(e()) + all(e(1, 2));`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "a body the producer or the frame does not take refuses by name: its generator is the run-time abort",
    async () => {
      const program = `function* branch(x) { try { yield 1; } catch (e) {} }
var held = function* (x) { var s = typeof x; yield 1; yield s; };
function* legalized(x) { yield [x, "q" + x].join(); }
function* indexed(a) { yield arguments[0]; }
var out = typeof branch + typeof held + typeof legalized + typeof indexed;`;
      await agreesWithNode(program, true, runnerOptions());
      expect((await abortBodies(program, runnerOptions())).sort()).toEqual([
        "<module-init>__closure_3: ir/from-ast: <module-init>__closure_3__generator: its frame cannot hold value 3 of type string",
        "branch: ir/from-ast: branch__generator: the generator producer cannot represent its body",
        "indexed: ir/from-ast: a generator's arguments object (indexed)",
        // (#8128) The producer takes the legalization's branches apart; the string they compute stays unheld.
        "legalized: legalized__generator: its frame cannot hold value 121 of type string",
      ]);
    },
    SLOW,
  );
});
