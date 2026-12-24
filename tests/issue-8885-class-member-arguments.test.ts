// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8885 — a class method or accessor passes its arguments object on, as a constructor does. Class code is strict, so
// no index aliases a parameter (§10.4.4.6).
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const KEPT = "function count(a) { return a.length; } function first(a) { return a[0]; }";

it.each([
  [
    "a method, a static one, a private one and one of a computed name",
    `class R {
      m() { return count(arguments); }
      static s() { return count(arguments); }
      #p() { return count(arguments); }
      p() { return this.#p(1, 2); }
      ["c" + 1]() { return count(arguments); }
    }
    var r = new R(), m = R.prototype.m;
    var out = [r.m(), r.m(1, 2, 3), R.s(4), r.p(), r.c1(1, 2), m(5)].join();`,
  ],
  [
    "a getter has none, a setter one",
    `class R {
      get x() { return count(arguments); }
      set x(v) { v = 0; this.y = count(arguments) + ":" + first(arguments) + arguments.length; }
      static get z() { return count(arguments); }
      get n() { return arguments.length; }
      set n(v) { v = 0; this.k = arguments[0] + arguments.length; }
    }
    var r = new R(); r.x = 4; r.n = 6;
    var out = [r.x, r.y, R.z, r.n, r.k].join();`,
  ],
  [
    "a parameter and its index are apart",
    `class R {
      a(p) { p = 9; return first(arguments); }
      b(p) { (function (o) { o[0] = 7; })(arguments); return p; }
      c(p = 5) { return p + ":" + count(arguments) + first(arguments); }
      d(...rest) { return rest.length * 10 + count(arguments); }
      e({ k }) { return k + count(arguments); }
    }
    var r = new R();
    var out = [r.a(1), r.b(1), r.c(), r.c(1, 2), r.d(1, 2, 3), r.e({ k: 1 }, 2)].join();`,
  ],
  [
    "it is the arguments object of strict code",
    `function callee(a) { try { return a.callee; } catch (e) { return e.name; } }
    class R { m() { return callee(arguments) + Object.prototype.toString.call(arguments) + typeof arguments; } }
    var out = new R().m(1);`,
  ],
  [
    "each call has its own",
    `class R {
      m() { return [].slice.call(arguments).join("-") + "/" + this.n(8) + "/" + count(arguments); }
      n() { return first(arguments); }
    }
    var out = new R().m(1, 2, 3);`,
  ],
  [
    "it is passed on by Reflect.apply, as Node's primordials do",
    `var apply = Reflect.apply, slice = Array.prototype.slice;
    class R {
      #list;
      constructor() { this.#list = Reflect.construct(Array, arguments); }
      cut() { return apply(slice, this.#list, arguments); }
      max() { return Reflect.apply(Math.max, null, arguments); }
    }
    var r = new R(4, 5, 6, 7);
    var out = r.cut(1, 3).join() + r.max(2, 9, 3);`,
  ],
  [
    "an arrow function names its member's arguments",
    `class R {
      constructor(p) { this.c = (() => count(arguments) + first(arguments))(); }
      m(p) { p = 9; return (() => count(arguments) + ":" + first(arguments))(); }
      static s() { return () => () => arguments.length; }
      set x(v) { this.k = [1].map(() => arguments[0])[0]; }
    }
    var r = new R(3, 4); r.x = 6;
    var out = [r.c, r.m(1, 2), R.s(1, 2, 3)()(), r.k].join();`,
  ],
])("%s", (_, program) => agreesWithNode(`${KEPT}\n${program}`, true, runnerOptions(), freshRealmOut), 120_000);
