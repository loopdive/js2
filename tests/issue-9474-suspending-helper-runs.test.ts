// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9474 — the instructions of a suspending body that stand next to each other share a helper where at most one value
// of theirs is read after them, and a helper numbers its values from zero.
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { analyzeSource } from "../src/checker/index.js";
import { AllocSiteRegistry } from "../src/ir/analysis/alloc-registry.js";
import { verifyIrAsyncPlan } from "../src/ir/analysis/async-plan.js";
import { GENERATOR_SUSPENSION, prepareLinearSuspendingIrFunction } from "../src/ir/async/async-linear-prepare.js";
import { generatorLoweringOption } from "../src/ir/async/generator-selection.js";
import { lowerFunctionAstToIr } from "../src/ir/from-ast.js";
import { irVal } from "../src/ir/nodes.js";
import { legalizeDynamicValues } from "../src/ir/program/dynamic-value-legalization.js";
import { TEST_GENERATOR_HOME } from "./helpers/generator-home.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { TICKS, printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(() => vi.restoreAllMocks());

const identities = createTestIrFunctionIdentityFactory("issue-9474");

function helpersOf(code: string) {
  const fn = analyzeSource(code).sourceFile.statements.find(ts.isFunctionDeclaration)!;
  const unit = lowerFunctionAstToIr(fn, {
    ownerUnitId: identities.next(fn.name!.text).unitId,
    paramTypeOverrides: [irVal({ kind: "f64" })],
    returnTypeOverride: null,
    ...generatorLoweringOption(true),
    ownFunctionObject: TEST_GENERATOR_HOME,
  }).lifted.find((lifted) => lifted.funcKind === "generator")!;
  const prepared = prepareLinearSuspendingIrFunction(
    legalizeDynamicValues(unit, new AllocSiteRegistry()),
    GENERATOR_SUSPENSION,
  )!;
  expect(verifyIrAsyncPlan(prepared.main.asyncPlan!)).toEqual([]);
  return prepared.stateFunctions;
}

const kindsOf = (code: string): string[] =>
  helpersOf(code).map((fn) => fn.blocks[0]!.instrs.map(({ kind }) => kind).join("+"));

describe("#9474 the helpers of a suspending body", () => {
  it("run a computation whole", () => {
    expect(kindsOf("function* g(n: number) { yield (n + 1) * (n - 1) / 2; }")[0]).toBe(
      "const+const+const+binary+binary+binary+binary",
    );
  });

  it("answer one value each: two values read after a suspension have two", () => {
    const kinds = kindsOf("function* g(n: number) { const a = n * n; const b = n - n; yield n; yield a / b; }");
    expect(kinds.slice(0, 3)).toEqual(["binary", "binary", "binary"]);
  });

  it("keep a run whole around a constant that the plan reads", () => {
    expect(
      kindsOf("function* g(n: number) { const a = n * n; const z = NaN; const b = a - n; yield z; yield b; }"),
    ).toEqual(["const", "binary+binary", "intrinsic"]);
  });

  it("number their values from zero", () => {
    for (const fn of helpersOf("function* g(n: number) { yield n * 2; yield n * 3; yield n * 4; }")) {
      const values = [
        ...fn.params.map(({ value }) => value),
        ...fn.blocks[0]!.instrs.flatMap(({ result }) => (result === null ? [] : [result])),
      ];
      expect([...values].sort((a, b) => a - b)).toEqual(values.map((_, index) => index));
      expect(fn.valueCount).toBe(values.length);
    }
  });
});

it("a run keeps the order of what it does, its throws and the values that a handler sees", async () => {
  await printsAsNode(`${TICKS}
function say(s) { print(tick + " " + s); return s; }
function key(k) { return { toString: function () { say("key " + k); return k; } }; }
var o = { get a() { say("get a"); return 1; }, get b() { say("get b"); throw "b"; }, set c(v) { say("set c " + v); } };
function* order(x) {
  var seen = "none";
  try {
    seen = say("l") + o[key("a")] + say("r");
    o.c = o.a + (x ? say("then") : say("else"));
    seen += (say("m"), typeof seen);
    seen = "lost" + o.b + say("never");
  } catch (e) { say("caught " + e + " " + seen); yield seen; } finally { say("finally " + seen); }
  return [say("x"), yield say("y"), say("z")].join();
}
var it = order(true), r;
while (!(r = it.next("sent")).done) say("yielded " + r.value);
say("returned " + r.value);
function* nan(n) { var a = say(n * 2), z = NaN, i = Infinity, b = say(a + 1); yield z; yield b; for (;;) yield i; }
var numbers = nan(4);
say([numbers.next().value, numbers.next().value, numbers.next().value, numbers.next().value].join());
var sum = async function (n) {
  var t = 0;
  for await (var v of [n, Promise.resolve(n + 1), { valueOf: function () { say("valueOf"); return 5; } }]) t = t * 10 + +v;
  return t + (await n) * (await 2) + (n > 1 ? await 3 : 4);
};
on("sum", sum(2)); on("one", sum(1));
ticks(40);`);
}, 600_000);
