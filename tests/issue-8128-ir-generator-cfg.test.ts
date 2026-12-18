// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8128 — generator bodies that branch and loop on the Prepared path: the generator producer takes the body's blocks
// and its `if`, loops, labelled blocks, `switch`, `break`/`continue` and `return` apart into plan states joined by
// `goto` and `branch`; a slot whose value differs where edges meet becomes a phi that each arriving `goto` writes
// through its updates. A `yield` is an expression whose value `next(v)` sends. A `yield` inside a `try` still refuses
// by name: its generator is the run-time abort, never the program's build.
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
const identities = createTestIrFunctionIdentityFactory("issue-8128-ir-generator-cfg");
const all = `function all(it) { var r = [], k = it.next(); while (!k.done) { r.push(k.value); k = it.next(); }
  r.push("R" + k.value); return r.join(); }
`;

/** The plan of a declaration's body unit, which must verify. */
function plan(code: string) {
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
  const asyncPlan = prepared.main.asyncPlan!;
  expect(verifyIrAsyncPlan(asyncPlan)).toEqual([]);
  return asyncPlan;
}

describe("#8128 the generator producer's state graph", () => {
  it("joins a loop's slot through a phi that the entry and the back edge write", () => {
    const { states, spills } = plan("function* g(n: number) { let x = 0; while (x < n) { x = x + 1; yield x; } }");
    const updates = states.flatMap((state) => state.updates ?? []);
    const phi = updates[0]!.target;
    expect(updates.map((update) => update.target)).toEqual([phi, phi]);
    expect(spills).toContainEqual(expect.objectContaining({ value: phi, storage: "slot" }));
    expect(states.map((state) => state.terminator.kind)).toContain("branch");
  });

  it("verifies a phi that no update writes on the way from the entry as undefined", () => {
    const asyncPlan = plan("function* g(n: number) { let x = 0; while (x < n) { x = x + 1; yield x; } }");
    const entryEdge = asyncPlan.states.find((state) => state.updates?.length)!;
    const broken = {
      ...asyncPlan,
      states: asyncPlan.states.map((state) => (state === entryEdge ? { ...state, updates: [] } : state)),
    };
    expect(verifyIrAsyncPlan(broken).map((error) => error.code)).toContain("missing-value-definition");
  });

  it("copies a phi another write of the same edge reads before it writes the phis (a swap)", () => {
    const { states } = plan(
      "function* g(n: number) { let p = 1, q = 2; while (n > 0) { n = n - 1; const t = p; p = q; q = t; yield p; } }",
    );
    for (const state of states) {
      const targets = new Set((state.updates ?? []).map((update) => update.target));
      expect((state.updates ?? []).some((update) => targets.has(update.value))).toBe(false);
    }
  });
});

describe("#8128 generator control flow on the Prepared path", () => {
  it(
    "if/else, while, do-while, for with labelled continue and break, switch and labelled blocks",
    async () =>
      agreesWithNode(
        `${all}function* g(n) { var x = 0; if (n > 1) { yield 1; } else { yield 2; } while (x < 3) { x = x + 1; yield x; }
  return x; }
function* h(n) { outer: for (var i = 0; i < n; i++) { if (i == 2) continue outer; if (i == 5) break; yield i; }
  do { n--; yield n; } while (n > 0); }
function* s(n) { switch (n) { case 0: yield 10; case 1: yield 11; break; default: yield 12; }
  lbl: { yield 1; if (n) break lbl; yield 2; } }
var out = all(g(2)) + "/" + all(g(0)) + "/" + all(h(7)) + "/" + all(h(1)) + "/" + all(s(0)) + "/" + all(s(1)) +
  "/" + all(s(5));`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "values held across yields and joins: post-increment, nested loops, swaps, a conditional yield, a do-while break",
    async () =>
      agreesWithNode(
        `${all}function* a(n) { var x = 0; while (x < n) yield x++; return x; }
function* b(n) { var i = 0, s = 0; for (; i < n; i++) { for (var j = 0; j < i; j++) { s = s + j; if (j == 2) continue;
  yield s; } } return s; }
function* c(n) { var y = (n > 1 ? yield 1 : 5); yield y; }
function* d(n) { var p = 1, q = 2; while (n-- > 0) { var t = p; p = q; q = t; yield p; } }
function* e(n) { var x = 1; if (n) x = 2; else yield 9; yield x; }
function* f(n) { var k = 0; do { k = k + 1; if (k > 3) break; yield k; } while (true); return k; }
var out = all(d(4)) + all(a(3)) + "/" + all(b(4)) + "/" + all(c(2)) + "/" + all(c(0)) + "/" + all(e(0)) + "/" +
  all(e(1)) + "/" + all(f(0));`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "a yield's value is what next(v) sends, and a return inside a loop or a switch completes the generator",
    async () =>
      agreesWithNode(
        `${all}function* g(a) { var x = yield a; var y = (yield x + 1) + 2; if (yield) { yield "t"; } return y; }
var it = g(1), r = [];
r.push(it.next("ignored").value, it.next(10).value, it.next(5).value, it.next(true).value);
var last = it.next(); r.push(String(last.value), last.done);
function* w(n) { var i = 0; while (true) { if (i == n) return i * 10; yield i; i++; } }
function* v(n) { for (var i = 0; i < 5; i++) { switch (i) { case 2: continue; case 3: if (n) return "r"; break; }
  yield i; } }
var out = r.join() + "/" + all(w(3)) + "/" + all(v(0)) + "/" + all(v(1));`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "a yield inside a try refuses by name as its generator's abort body, called or nested in an uncalled function",
    async () => {
      const program = `var log = "";
function outer() { return function* () { try { yield 1; } finally { log += "f"; } }; }
function* g() { try { yield 1; } finally { log += "f"; } }
var out = "ok" + log;`;
      await agreesWithNode(program, true, runnerOptions());
      expect((await abortBodies(program, runnerOptions())).sort()).toEqual([
        "g: ir/from-ast: g__generator: the generator producer cannot represent its body",
        "outer__closure_0: ir/from-ast: outer__closure_0__generator: the generator producer cannot represent its body",
      ]);
    },
    SLOW,
  );
});
