// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9169) Object literals and `var` patterns in a `with` body, and names that exist as properties of the global object.
import { describe, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (_what: string, source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

describe("#9169 a closure of a with body", () => {
  it.each([
    [
      "methods and accessors of an object literal resolve names through the records",
      `var out = 0; with ({ x: 4 }) { var o = { get q() { return x; }, m(a) { return a + x; }, set s(v) { x = v; } }; out = o.q + o.m(2); o.s = 9; out += "" + x; }`,
    ],
    [
      "in the target of an inner with, with this, super and a computed key",
      `var out = "", o = { a: 1 }; with (o) { with ({ b: a, get c() { return this.b + a; } }) out += b + c;
       var p = { get g() { return this.b + a; }, b: 10, set g(v) { a = v; }, ["m" + a]() { return super.toString === Object.prototype.toString ? a : 0; } }; }
       out += p.g; p.g = 3; out += o.a + p.m1();`,
    ],
    [
      "strict code writes no name that nothing holds",
      `var out = ""; this.y = 1; with ({ x: 1 }) { var p = { m() { "use strict"; z = 2; }, n() { "use strict"; y = x = 3; return x + y; } }; }
       try { p.m(); } catch (e) { out = e.name; } out += typeof z + p.n() + this.y;`,
    ],
  ])("%s", { timeout: 120_000 }, agrees);
});

describe("#9169 a var pattern in a with body", () => {
  it.each([
    [
      "its leaves write the object's property or the var",
      `var out = ""; with ({ b: 1 }) { var { a, b, c = a + b } = { a: 5, b: 6 }, [d] = [7]; out = [a, b, c, d].join(); } out += b;`,
    ],
    [
      "in a function, a for head and nested",
      `var out = (function (o) { var f; with (o) { for (var [x, ...r] = [1, 2, 3], i = 0; i < 2; i++) x++; var { q: [q, z = x] } = { q: [x] }; f = function () { return q + z; }; }
       return [x, r.length, q, o.i, i, f()].join(); })({ i: 1 });`,
    ],
    [
      "null throws, a function of the body has its own vars",
      `var out = "", o = { b: 1 }; try { with (o) { var { b } = null; } } catch (e) { out = e.name + b; }
       with (o) (function () { var { b } = { b: 7 }; out += b; })(); out += o.b;`,
    ],
  ])("%s", { timeout: 120_000 }, agrees);
});

describe("#9169 a name written as a property of the global object", () => {
  it.each([
    [
      "this.x and globalThis.x",
      `var out; this.zz = 5; globalThis.yy = 6; function f() { return zz + yy; } out = f() + typeof zz; zz++; out += this.zz;
       delete globalThis.yy; try { yy; } catch (e) { out += e.name; } with ({ a: 1 }) { out += zz + a; }`,
    ],
    [
      "a key of Object.prototype where code may shadow it",
      `var out = "", g = this, k = "valueOf"; out += typeof valueOf; g[k] = 3; out += valueOf; delete g[k]; out += typeof valueOf;
       with ({ a: 1 }) out += typeof toString + toString.call(1); out += hasOwnProperty.call({ a: 1 }, "a");`,
    ],
  ])("%s", { timeout: 120_000 }, agrees);
});
