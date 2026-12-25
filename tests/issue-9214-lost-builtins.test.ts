// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9214 — built-ins that only the ordinary pipeline still answered. Each program prints what node prints.
import { expect, it } from "vitest";
import { printedWithoutAborts, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const SLOW = 180_000;

it.each([
  [
    "Date.parse called, held and passed",
    `print("" + Date.parse("1970-01-01")); print("" + Date.parse("-000000-03-31T00:45Z")); print("" + Date.parse());
     print("" + Date.parse(new Date(0).toString())); print("" + Date.parse("+275760-09-13T00:00:00.001Z"));
     print("" + Date.parse({ toString: function () { return "2020-02-03T04:05:06.789Z"; } })); print("" + Date.parse(2020));
     var parse = Date.parse; print("" + parse("2001-01-01T00:00Z")); print(Date.parse.length + Date.parse.name);
     print(["2020-01-01", "x"].map(Date.parse).join("|")); print(typeof Date["par" + "se"]);
     try { Date.parse(Symbol()); } catch (e) { print(e.name); }
     print("" + JSON.parse("[1]")[0]); var own = { parse: function (x) { return "own" + x; } }; print(own.parse(1));`,
  ],
  [
    "a function that returns a built-in object",
    `function math() { return Math; } function array() { return Array; } function json() { var j = JSON; return j; }
     function either(a) { return a ? Date : Object; }
     print(typeof math()); print("" + [1].some(math)); print("" + (array() === Array)); print("" + (json() === JSON));
     print("" + (either(1) === Date)); print("" + new (either(1))(5).getTime()); print("" + math().max(1, 2));`,
  ],
  [
    "a callback without a receiver reads and writes the global object",
    `var x = 1; [1].forEach(function () { print("" + this.x); });
     function g() { print("" + this.x); return this.nope; } print("" + [2].map(g)[0]);
     [1].forEach(function () { this.made = 3; }); print(typeof made);
     function call(f) { return f(); } call(function () { this.x++; }); print("" + x);
     var late = function () { print(typeof this.never); }; call(late);
     function strict() { "use strict"; return "" + this; } print([1].map(strict)[0]);
     function F() { this.k = 5; } function make(C) { return new C(); } print("" + make(F).k); print(typeof k);
     function outer() { this.own = true; function inner() { return this.own; } this.r = ![1].some(inner); }
     print("" + new outer().r);`,
  ],
  [
    "a string search with a template that holds $",
    `var s = "foo-x-bar", x = "x";
     print(s.replace(x, "|$0|$1|$&|$$|$\`|$'|$<a>|$")); print(s.replaceAll("o", "[$&$\`]"));
     print("abc".replace("z", "$&")); print("abc".replace("", "$'")); print("abc".replace("b")); print("abc".replaceAll("b"));
     function r(t) { return "a.b.c".replace(".", t) + "a.b.c".replaceAll(".", t); }
     print(r("$$")); print(r("-")); print(r(function (m, p, s) { return "$&" + m + p + s; }));
     print(r({ toString: function () { return "$\`"; } })); print(r(5)); print(String.prototype.replace.call(12321, 3, "$\`"));`,
  ],
  [
    "%ThrowTypeError% called as a value",
    `var thrower = Object.getOwnPropertyDescriptor(function () { "use strict"; return arguments; }(), "callee");
     function name(f) { try { f(); return "none"; } catch (e) { return "" + (e.constructor === TypeError); } }
     print(name(thrower.get)); print(name(thrower.set)); print(name.call(null, function () {}));`,
  ],
])("%s", (_, body) => printsAsNode(body), SLOW);

// Not V8's answer, which has two such functions: a realm has one %ThrowTypeError% (§10.2.4.1).
it(
  "%ThrowTypeError% is the same for `callee` and for Function.prototype.caller",
  async () =>
    expect(
      await printedWithoutAborts(
        `var thrower = Object.getOwnPropertyDescriptor(function () { "use strict"; return arguments; }(), "callee");
         console.log(thrower.get === Object.getOwnPropertyDescriptor(Function.prototype, "caller").get);`,
        runnerOptions(),
      ),
    ).toEqual(["true"]),
  SLOW,
);
