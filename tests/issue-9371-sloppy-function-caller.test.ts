// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9371 — a sloppy function's own `caller` reads `undefined` on the Prepared path, where node answers the active
// sloppy caller or `null`. Both are implementation-defined; the probes compare what a program may rely on.
import { it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (source: string) =>
  agreesWithNode(`var out = [];\n${source}\nout = out.join(" ");`, true, runnerOptions());

it("calls the caller back, or takes `undefined` as the extension not supported", async () => {
  await agrees(`
    var called = false;
    function test1(flag) { if (flag !== true) test2(); else called = true; }
    function test2() {
      var caller = arguments.callee.caller;
      if (caller === undefined) called = true;
      else caller(true);
    }
    test1();
    out.push(called);
  `);
}, 600_000);

it("keeps the own read-only shape of the property, and the accessors of Function.prototype", async () => {
  await agrees(`
    function f() {}
    var own = Object.getOwnPropertyDescriptor(f, "caller");
    out.push(f.hasOwnProperty("caller"), own.writable, own.enumerable, own.configurable);
    out.push(f.caller === undefined || f.caller === null);
    f.caller = 1;
    out.push(f.caller !== 1);
    var inherited = Object.getOwnPropertyDescriptor(Function.prototype, "caller");
    out.push(typeof inherited.get, inherited.get === inherited.set);
    function g() { "use strict"; }
    try { g.caller; out.push("read"); } catch (e) { out.push(e instanceof TypeError); }
    function gNonStrict() { return gNonStrict.caller || gNonStrict.caller.throwTypeError; }
    function strictCaller() { "use strict"; return gNonStrict(); }
    try { strictCaller(); out.push("read"); } catch (e) { out.push(e instanceof TypeError); }
  `);
}, 600_000);
