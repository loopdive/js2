// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9160) Unbound names in shorthand properties, `debugger`, and `typeof` of a function written in place.
import { describe, it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (_what: string, source: string) => agreesWithNode(source, true, runnerOptions());

describe("#9160 Prepared path: small syntax gaps", () => {
  it.each([
    [
      "a shorthand property of a name nothing declares throws",
      `var out = ""; try { out += ({ missing }).missing; } catch (e) { out += e.name; }
       (function () { try { out += ({ a: 1, missing }).a; } catch (e) { out += e.name; } })();`,
    ],
    [
      "a shorthand property reads a binding, a built-in, or a global made at run time",
      `var a = 1, out; out = (function (b) { let c = 3; var o = { a, b, c, undefined, NaN, Math }; return [o.a, o.b, o.c, o.undefined, o.NaN, o.Math === Math].join(); })(2);`,
    ],
    [
      "a shorthand target of a name nothing declares creates a global",
      `var out; ({ made } = { made: 4 }); out = made + "" + { made }.made;`,
    ],
    [
      "debugger wherever a statement stands",
      `var out = ""; debugger; while (false) debugger; if (out === "") debugger; else out += "x"; l: debugger;
       function last() { out += "a"; debugger; } function only() { debugger; } last(); out += only();
       for (var i = 0; i < 2; i++) { debugger; out += i; } switch (1) { case 1: debugger; out += "s"; }
       out += (() => { debugger; return 5; debugger; })();`,
    ],
    [
      "typeof of a function written in place",
      `var x = 1, out = [typeof (() => {}), typeof function () { return x; }, typeof (async () => x), typeof function* () {}, typeof class {},
        Object.getPrototypeOf(() => {}) === Function.prototype, "prototype" in (() => {})].join();`,
    ],
  ])("%s", { timeout: 120_000 }, agrees);
});
