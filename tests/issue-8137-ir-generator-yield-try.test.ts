// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8137 — a `yield` inside `try`/`catch`/`finally` on the Prepared path: the generator's state graph protects a try's
// states with handlers; a throw (from the body, or `throw(e)` at a suspended `yield`) enters the `catch`, and a
// `finally` runs on every way out of its block, including `return(v)` at a suspended `yield`, then continues as its
// completion record selects.
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { analyzeSource } from "../src/checker/index.js";
import { lowerFunctionAstToIr } from "../src/ir/from-ast.js";
import { generatorLoweringOption } from "../src/ir/async/generator-selection.js";
import { GENERATOR_SUSPENSION, prepareLinearSuspendingIrFunction } from "../src/ir/async/async-linear-prepare.js";
import { AllocSiteRegistry } from "../src/ir/analysis/alloc-registry.js";
import { verifyIrAsyncPlan } from "../src/ir/analysis/async-plan.js";
import { legalizeDynamicValues } from "../src/ir/program/dynamic-value-legalization.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { TEST_GENERATOR_HOME } from "./helpers/generator-home.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const SLOW = 180_000;
const all = `function all(it) { var r = [], k = it.next(); while (!k.done) { r.push(k.value); k = it.next(); }
  r.push("R" + k.value); return r.join(); }
`;

const identities = createTestIrFunctionIdentityFactory("issue-8137-ir-generator-yield-try");

/** The plan of a declaration's body unit, which must verify. */
function plan(code: string) {
  const fn = analyzeSource(code).sourceFile.statements.find(ts.isFunctionDeclaration)!;
  const body = lowerFunctionAstToIr(fn, {
    ownerUnitId: identities.next(fn.name!.text).unitId,
    ...generatorLoweringOption(true),
    ownFunctionObject: TEST_GENERATOR_HOME,
  }).lifted.find((unit) => unit.funcKind === "generator")!;
  const asyncPlan = prepareLinearSuspendingIrFunction(
    legalizeDynamicValues(body, new AllocSiteRegistry()),
    GENERATOR_SUSPENSION,
  )!.main.asyncPlan!;
  expect(verifyIrAsyncPlan(asyncPlan)).toEqual([]);
  return asyncPlan;
}

describe("#8137 the state graph's handlers", () => {
  const source = `function* g() { var x = 1; try { x = 2; yield x; } catch (e) { x = 4; } finally { x = 3; } }`;

  it("protects the try block by the catch, the catch by the finally, whose return entry a yield inside needs", () => {
    const { states, handlers } = plan(source);
    const [final, caught] = handlers;
    expect(caught).toMatchObject({ parent: final!.id });
    expect(caught!.returnEntry).toBeUndefined();
    const entry = (id: number) => states.find((state) => state.id === id)!;
    expect(entry(final!.entry).resume?.source).toBe("rejected");
    expect(entry(final!.returnEntry!).resume?.source).toBe("returned");
    expect(entry(caught!.entry).handler).toBe(final!.id);
    const suspend = states.find((state) => state.terminator.kind === "suspend" && state.handler !== undefined)!;
    expect(suspend.terminator).toMatchObject({ rejected: { kind: "handler", handler: caught!.id } });
  });

  it("protects a return entry by the handler around its finally, not by the handler of the yield that needs it", () => {
    const { states, handlers } = plan(`function* g() { try { try { yield 1; } catch (e) {} } finally {} }`);
    const final = handlers.find((handler) => handler.returnEntry !== undefined)!;
    expect(final.parent).toBeNull();
    expect(states.find((state) => state.id === final.returnEntry)!.handler).toBeUndefined();
  });

  it("refuses a generator suspend whose throw would leave its resumed state's handler", () => {
    const asyncPlan = plan(source);
    const broken = {
      ...asyncPlan,
      states: asyncPlan.states.map((state) =>
        state.terminator.kind === "suspend" && state.handler !== undefined
          ? { ...state, terminator: { ...state.terminator, rejected: { kind: "reject" as const } } }
          : state,
      ),
    };
    expect(verifyIrAsyncPlan(broken).map((error) => error.code)).toContain("invalid-suspend");
  });

  it("(#9499) refuses a handler that does not declare what its catch entry needs", () => {
    const asyncPlan = plan(`function* g() { var x = 1; try { x = 2; yield x; } catch (e) { yield x; } }`);
    const [caught] = asyncPlan.handlers;
    expect(caught!.live.length).toBeGreaterThan(0);
    const broken = { ...asyncPlan, handlers: [{ ...caught!, live: [] }] };
    expect(verifyIrAsyncPlan(broken).map((error) => error.code)).toContain("liveness-mismatch");
  });
});

describe("#8137 yield inside try on the Prepared path", () => {
  it(
    "normal completion, a throw from the body caught, finally on every exit",
    async () =>
      agreesWithNode(
        `${all}var log = "";
function boom() { throw "b"; }
function* a() { var x = 1; try { x = 2; yield x; x = 3; boom(); x = 4; } catch (e) { log += e + x; yield 9; }
  finally { log += "f" + x; } yield x; return 7; }
function* b(n) { for (var i = 0; i < n; i++) { try { if (i == 1) continue; if (i == 3) break; yield i; }
  finally { log += "<" + i + ">"; } } try { yield "t"; return "r"; } finally { log += "F"; } }
var out = all(a()) + "/" + all(b(5)) + "/" + log;`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "throw(e) at a suspended yield reaches its catch or runs its finally; return(v) runs the finally",
    async () =>
      agreesWithNode(
        `var log = "";
function show(r) { return String(r.value) + (r.done ? "!" : ""); }
function* g() { try { yield 1; yield 2; } catch (e) { log += "c" + e; yield "in-catch"; } finally { log += "f"; }
  yield 3; }
var it = g(), r = [show(it.next()), show(it.throw("E")), show(it.next()), show(it.next()), show(it.next())];
function* h() { try { yield 1; } finally { log += "h"; yield "in-finally"; log += "H"; } yield "after"; }
it = h(); r.push(show(it.next()), show(it.return(42)), show(it.next()), show(it.next()));
it = h(); r.push(show(it.return(5)), show(it.next()));
function* k() { try { yield 1; } finally { log += "k"; } }
it = k(); it.next();
try { it.throw("T"); } catch (e) { r.push("caught " + e); }
r.push(show(it.next()));
function* m() { try { yield 1; } catch (e) { log += "m"; } yield 2; }
it = m(); it.next(); r.push(show(it.return(8)), show(it.next()));
var out = r.join() + "/" + log;`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "completion records: nested finally blocks, a return or throw in a finally, break and continue past two",
    async () =>
      agreesWithNode(
        `var log = "";
function show(r) { return String(r.value) + (r.done ? "!" : ""); }
function all(it) { var r = []; for (var k = it.next(); !k.done; k = it.next()) r.push(k.value); return r.join() + ":" + k.value; }
function* a() { try { try { yield 1; return "inner"; } finally { log += "1"; yield 2; } } finally { log += "2"; } }
function* b() { try { yield 1; } finally { return "override"; } }
function* c() { try { yield 1; throw "x"; } catch (e) { yield "c" + e; throw "y"; } finally { log += "3"; } }
function* d() { outer: for (var i = 0; i < 3; i++) { try { try { yield i; if (i == 0) continue outer; break outer; }
  finally { log += "i" + i; } } finally { log += "o" + i; } } return i; }
function* e() { try { yield 1; } finally { log += "e"; } }
var r = [all(a()), all(b()), all(d())];
var it = c(); r.push(show(it.next()), show(it.next()));
try { it.next(); } catch (x) { r.push("threw " + x); }
it = a(); it.next(); r.push(show(it.return(9)), show(it.next()));
it = b(); it.next(); r.push(show(it.return(9)));
it = e(); it.next(); r.push(show(it.return(4)), show(it.return(5)));
var out = r.join() + "/" + log;`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "a catch sees the slots a loop inside its block wrote; a try without a yield; a rethrow to an outer catch",
    async () =>
      agreesWithNode(
        `function show(r) { return String(r.value) + (r.done ? "!" : ""); }
function fail(n) { if (n > 2) throw "n" + n; return n; }
function* a() { var i = 0, s = 0; try { while (true) { i = i + 1; s = s + fail(i); if (i == 2) yield s; } }
  catch (e) { yield e + ":" + i + ":" + s; } try { fail(5); } catch (e) { s = -1; } yield s; }
function* b() { try { try { yield 1; } catch (e) { yield "inner " + e; throw e + "!"; } } catch (e) { yield "outer " + e; } }
var it = a(), r = [show(it.next()), show(it.next()), show(it.next()), show(it.next())];
it = b(); r.push(show(it.next()), show(it.throw("x")), show(it.next()), show(it.next()));
it = b(); it.next(); it.throw("y");
try { it.throw("z"); r.push("no"); } catch (e) { r.push("rethrown"); }
var out = r.join();`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "a bare return inside try/finally in a script, a catch body that concatenates its binding",
    async () =>
      agreesWithNode(
        `var r = [];
function show(o) { return String(o.value) + (o.done ? "!" : ""); }
function* a(t) { try { yield 1; if (t) return; yield 2; } finally { r.push("af"); } yield 3; }
var it = a(true); r.push(show(it.next()), show(it.next()));
function* b() { for (var i = 0; i < 3; i++) { try { if (i == 1) return; yield i; } finally { r.push("bf" + i); } } }
it = b(); r.push(show(it.next()), show(it.next()));
function* c() { try { yield 0; } catch (e) { var n = 1; r.push("a" + n + e); } }
it = c(); it.next(); it.throw("x");
var out = r.join();`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );
});

describe("#8137 a switch clause that reads an earlier clause's lexical binding", () => {
  it(
    "reads it in a generator, or throws where the declaration did not run (#8477 covers a function)",
    () =>
      agreesWithNode(
        `${all}function* g(t) { switch (t) { case 0: let s = 5; yield s; case 1: yield s + 1; } }
var out = all(g(0)) + "|"; try { out += all(g(1)); } catch (e) { out += e.name; }`,
      ),
    SLOW,
  );
});
