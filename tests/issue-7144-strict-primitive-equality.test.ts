// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it("evaluates both operands in order before comparing different primitive types", async () => {
  await agreesWithNode(
    `var state = {order:""};
     function left() { state.order += "l"; return 1; }
     function right() { state.order += "r"; return true; }
     var eq = left() === right();
     var ne = right() !== left();
     var out = state.order + eq + ne;`,
    true,
    runnerOptions(),
  );
});

it("propagates a throwing operand before deciding strict equality", async () => {
  await agreesWithNode(
    `var state = {entered:false};
     function right() { state.entered = true; if (state.entered) throw 7; return "1"; }
     var out = "skipped";
     try { if (1 === right()) out = "equal"; }
     catch (e) { if (e === 7 && state.entered) out = "caught"; }`,
    true,
    runnerOptions(),
  );
});

it("compares ordinary object identity without invoking either conversion method", async () => {
  await agreesWithNode(
    `var obj = {valueOf:function(){throw 1;}, toString:function(){throw 2;}};
     var alias = obj;
     var primitive = 1 === {valueOf:function(){throw 3;}};
     var distinct = {x:1} !== {x:1};
     var out = "" + primitive + distinct + (alias === obj) + (obj === {valueOf:obj.valueOf});`,
    true,
    runnerOptions(),
  );
});

it("preserves effects beside parenthesized null comparisons", async () => {
  await agreesWithNode(
    `var state = {calls:0};
     function left() { state.calls++; return 1; }
     var out = "" + ((null) === (null)) + (null != (null)) + (left() === null) + state.calls;`,
    true,
    runnerOptions(),
  );
});

it("distinguishes global and shadowed undefined in nullish comparisons", async () => {
  await agreesWithNode(
    `function shadow(undefined) { return undefined === null; }
     var out = "" + (undefined == null) + (null === undefined) + (void 0 != null)
       + (undefined !== void 0) + shadow(null) + shadow(1);`,
    true,
    runnerOptions(),
  );
});

it("compares nullish values without coercion and evaluates object initializers once", async () => {
  await agreesWithNode(
    `var state = {calls:0};
     function touch() { state.calls++; return 1; }
     var obj = null == {x:touch(), valueOf:function(){throw 1;}};
     var threw = false;
     function failInitializer() { if (state.calls) throw 7; return 0; }
     try { ({x:failInitializer()}) != undefined; } catch (e) { threw = e === 7; }
     var out = "" + obj + state.calls + threw + (null === "null") + ("null" !== null) + ("" == null)
       + (undefined == 0) + (false != void 0) + ("x" == "x");`,
    true,
    runnerOptions(),
  );
});
