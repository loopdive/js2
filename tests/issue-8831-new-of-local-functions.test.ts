// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8831) `new E()` where `E` is a local that holds a function expression and is never written again: the checker and
// the lowering know the closure, and it is constructed as any other function value is.
import { describe, it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

/** The body of a function whose answer is `out`. */
const inFunction = (body: string) =>
  agreesWithNode(`function f() { ${body} } var out = String(f());`, true, runnerOptions());

describe("#8831 new of a local that holds a function", () => {
  it.each([
    [
      "a replaced prototype",
      `var Empty = function Empty() {}; Empty.prototype = { z: 3 };
       var r = new Empty(); Empty.prototype = null; return r.z;`,
    ],
    ["its receiver and arguments", `const E = function (a, b) { this.a = a + b; }; return new E(1, 2).a;`],
    [
      "methods",
      `let E = function () { this.a = 4; }; E.prototype.g = function () { return this.a; }; return new E().g();`,
    ],
    ["an object result", `var E = function () { return { q: 7 }; }; return new E().q;`],
    ["a primitive result", `var E = function () { this.a = 1; return 5; }; return new E().a;`],
    [
      "identity",
      `var E = function () { this.t = new.target === E; }; var e = new E();
       return [e.t, e instanceof E, e.constructor === E, Object.getPrototypeOf(e) === E.prototype];`,
    ],
    [
      "a prototype that is no object",
      `var E = function () {}; E.prototype = 3;
       return Object.getPrototypeOf(new E()) === Object.prototype;`,
    ],
    ["a captured one", `var E = function () { this.a = 1; }; return (function () { return new E().a; })();`],
    [
      "one that constructs itself",
      `var E = function E() { if (!(this instanceof E)) return new E(); this.a = 2; }; return E().a + new E().a;`,
    ],
    ["its own name", `var E = function Q(n) { this.n = n; if (n > 0) this.c = new Q(n - 1); }; return new E(2).c.c.n;`],
    [
      "a choice of two",
      `var E = function () { this.a = 1; }, F = function () { this.a = 2; }; return new (E ? F : E)().a;`,
    ],
    [
      "one per call",
      `function make() { var E = function () {}; E.prototype = {}; return E; }
       var a = make(), b = make(); return [new a() instanceof a, new a() instanceof b];`,
    ],
  ])("constructs with %s", (_, body) => inFunction(body));

  it("reads the local, not an outer function, class or built-in of its name", () =>
    agreesWithNode(`
      class K { constructor() { this.a = 1; } }
      function outer() { this.a = 1; }
      function f() {
        var K = function () { this.a = 2; }, outer = function () { this.a = 3; }, Map = function () { this.a = 4; };
        return new K().a * 100 + new outer().a * 10 + new Map().a;
      }
      function g(K) { return new K().a; }
      var out = String([f(), g(function () { this.a = 5; })]);`));

  it("throws a TypeError for a local that is no constructor, after its arguments", () =>
    agreesWithNode(`
      var log = "";
      function constructs(run) { try { run(); return "no error"; } catch (error) { return error instanceof TypeError; } }
      var out = String([
        constructs(function () { var E = () => 1; new E((log += "a")); }),
        constructs(function () { var E = 3; new E((log += "b")); }),
        constructs(function () { var E = { a: 1 }; new E((log += "c")); }),
        constructs(function () { var E = function* () {}; new E((log += "d")); }),
      ]) + log;`));

  it("runs the core of function-bind", () =>
    agreesWithNode(`
      function bind(target, first) {
        var bound = function () { return target.call(this, first, arguments[0]); };
        var Empty = function Empty() {};
        Empty.prototype = target.prototype;
        bound.prototype = new Empty();
        Empty.prototype = null;
        return bound;
      }
      function Pair(a, b) { this.sum = a * 10 + b; }
      var Bound = bind(Pair, 1), pair = new Bound(2);
      var out = String([pair.sum, pair instanceof Pair, pair instanceof Bound]);`));
});
