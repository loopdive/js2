// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8139 — `yield*` on the Prepared path: the generator delegates to the iterator of its operand. Each step passes what
// the generator received to the inner `next`, `throw` or `return`, as it was resumed, and while the inner result is
// not done, the generator's `next` answers that result object as it is; a done result's `value` is the `yield*`'s,
// or (after a `return`) the generator's return value.
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { analyzeSource } from "../src/checker/index.js";
import { lowerFunctionAstToIr } from "../src/ir/from-ast.js";
import { generatorLoweringOption } from "../src/ir/async/generator-selection.js";
import { GENERATOR_SUSPENSION, prepareLinearSuspendingIrFunction } from "../src/ir/async/async-linear-prepare.js";
import { AllocSiteRegistry } from "../src/ir/analysis/alloc-registry.js";
import { verifyIrAsyncPlan } from "../src/ir/analysis/async-plan.js";
import { irDynamic } from "../src/ir/nodes.js";
import { legalizeDynamicValues } from "../src/ir/program/dynamic-value-legalization.js";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { TEST_GENERATOR_HOME } from "./helpers/generator-home.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const SLOW = 600_000;
const show = `function show(r) { return String(r.value) + (r.done ? "!" : ""); }
`;

const identities = createTestIrFunctionIdentityFactory("issue-8139-ir-generator-yield-star");

describe("#8139 the state graph of a yield*", () => {
  it("yields the inner result object at a suspend whose handler delivers throw(e) and return(v) to the step", () => {
    const ast = analyzeSource("function* g(it: any) { var r = yield* it; return r; }");
    const fn = ast.sourceFile.statements.find(ts.isFunctionDeclaration)!;
    const body = lowerFunctionAstToIr(fn, {
      ownerUnitId: identities.next("g").unitId,
      checker: ast.checker,
      paramTypeOverrides: [irDynamic()],
      resolver: { createsFunctionObjects: () => true, iteratesByProtocol: () => true },
      ...generatorLoweringOption(true),
      ownFunctionObject: TEST_GENERATOR_HOME,
    }).lifted.find((unit) => unit.funcKind === "generator")!;
    const plan = prepareLinearSuspendingIrFunction(
      legalizeDynamicValues(body, new AllocSiteRegistry()),
      GENERATOR_SUSPENSION,
    )!.main.asyncPlan!;
    expect(verifyIrAsyncPlan(plan)).toEqual([]);
    const state = (id: number) => plan.states.find((candidate) => candidate.id === id)!;
    const [delegated, ...others] = plan.states.flatMap(({ terminator }) =>
      terminator.kind === "suspend" && terminator.cause === "yield" ? [terminator] : [],
    );
    expect(others).toEqual([]);
    expect(delegated).toMatchObject({ mark: "delegated", rejected: { kind: "handler" } });
    const handler = plan.handlers.find(
      ({ id }) => delegated!.rejected.kind === "handler" && id === delegated!.rejected.handler,
    )!;
    expect(state(delegated!.resume.state).handler).toBe(handler.id);
    expect(state(handler.entry)).toMatchObject({ resume: { source: "rejected" } });
    expect(state(handler.returnEntry!)).toMatchObject({ resume: { source: "returned" } });
    expect([state(handler.entry).handler, state(handler.returnEntry!).handler]).toEqual([undefined, undefined]);
  });
});

describe("#8139 yield* on the Prepared path", () => {
  it(
    "over generators, arrays (holes too), strings, Sets and user iterators; its value is the inner return value",
    async () =>
      agreesWithNode(
        `${show}function* inner(n) { var x = yield n; yield x; return "r" + n; }
function* g() { var a = yield* inner(1); var b = (yield* inner(2)) + "!"; yield a + b; yield* [7, , 8]; yield* "a\\u{1F600}";
  yield* new Set(["s"]); return yield* [9]; }
var it = g(), r = [];
for (var k = it.next(); !k.done; k = it.next("sent" + r.length)) r.push(show(k));
r.push(show(k));
function* nested() { yield* g(); }
for (var v of nested()) r.push(v);
var out = r.join();`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "next answers the inner result object as it is, and the step calls next with what the generator received",
    async () =>
      agreesWithNode(
        `var log = [], results = [{ value: 1, done: false }, { done: false }, { value: "end", done: true }], i = 0;
var inner = { next: function () { log.push(arguments.length + ":" + arguments[0] + ":" + (this === inner)); return results[i++]; } };
var iterable = {}; iterable[Symbol.iterator] = function () { log.push("get"); return inner; };
function* g() { log.push("ret " + (yield* iterable)); }
var it = g();
var same = [it.next("a") === results[0], it.next("b") === results[1]];
var last = it.next("c");
var out = log.join() + "/" + same.join() + "/" + last.value + last.done;`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "throw(e) and return(v) reach the inner iterator's throw and return; without them the protocol's fallbacks",
    async () =>
      agreesWithNode(
        `${show}var log = [];
function iterator(methods) { var o = {}; o[Symbol.iterator] = function () { return methods; }; return o; }
var full = iterator({ next: function () { return { value: "n", done: false }; },
  throw: function (e) { log.push("t" + e); return { value: "tv", done: e === "stop" }; },
  return: function (v) { log.push("r" + v); return { value: "rv" + v, done: v !== "again" }; } });
function* g(source) { try { log.push("got " + (yield* source)); } finally { log.push("fin"); } return "after"; }
var it = g(full), r = [show(it.next()), show(it.throw("x")), show(it.throw("stop")), show(it.next())];
it = g(full); it.next(); r.push(show(it.return("again")), show(it.return("v")), show(it.next()));
var bare = iterator({ next: function () { return { done: false }; }, return: function () { log.push("closed"); return {}; } });
it = g(bare); it.next();
try { it.throw("e"); } catch (e) { r.push(e.constructor === TypeError); }
it = g(iterator({ next: function () { return { done: false }; } })); it.next(); r.push(show(it.return(5)));
function* inner() { try { yield 1; yield 2; } catch (e) { log.push("inner " + e); yield "caught"; } finally { log.push("if"); } }
function* outer() { yield* inner(); yield "o"; }
it = outer(); r.push(show(it.next()), show(it.throw("E")), show(it.return("R")), show(it.next()));
var out = r.join() + "/" + log.join();`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "abrupt inner protocol: a non-object result, a throwing done, a non-iterable operand; a loop of yield*",
    async () =>
      agreesWithNode(
        `var r = [];
function iterator(next) { var o = {}; o[Symbol.iterator] = function () { return { next: next }; }; return o; }
function* g(source) { yield* source; }
function attempt(source) { try { g(source).next(); r.push("ok"); } catch (e) { r.push(typeof e === "string" ? e : e.constructor.name); } }
attempt(iterator(function () { return 1; }));
attempt(iterator(function () { return { get done() { throw "done"; } }; }));
attempt(undefined);
attempt({});
function* loop(n) { for (var i = 0; i < n; i++) { if (i % 2) yield* [i, i * 10]; else yield i; } }
for (var v of loop(4)) r.push(v);
var out = r.join();`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "over a default array iterator: return(v) answers the done result, throw(e) its TypeError after the close",
    async () =>
      agreesWithNode(
        `${show}var r = [];
function* g() { var x = yield* [1, 2]; r.push("x=" + x); }
var it = g(); r.push(show(it.next()), show(it.return(7)), show(it.next()));
function* t() { yield* [1]; }
it = t(); it.next();
try { it.throw(new Error("boom")); } catch (e) { r.push(e instanceof TypeError); }
var out = r.join();`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "a yield* of a primitive leaves a method or class generator's program compiled; a Number's GetIterator throws",
    async () => {
      await agreesWithNode(
        `var o = { *bad() { yield* false; }, ok: 3 };
class C { *bad() { yield* 1; } }
function* h() { yield* "ab"; }
var r = [o.ok, typeof C];
for (var w of h()) r.push(w);
var out = r.join();`,
        true,
        runnerOptions(),
      );
      await agreesWithNode(
        `function* g() { yield* 1; }
var out; try { g().next(); } catch (e) { out = String(e instanceof TypeError); }`,
        true,
        runnerOptions(),
      );
    },
    SLOW,
  );

  it(
    "a return the program defined on a default iterator's chain is the run-time abort of the delegation",
    async () =>
      abortsAtRunTime(
        `var ArrayIteratorPrototype = Object.getPrototypeOf([][Symbol.iterator]());
Object.getPrototypeOf(ArrayIteratorPrototype).return = function () { return {}; };
function* g() { yield* [1, 2]; }
var it = g(); it.next(); it.return(5);`,
        runnerOptions(),
        "iteration delegating to an iterator whose \`return\` the program defined",
      ),
    SLOW,
  );
});
