// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#8652) §10.5.13 step 7: `new` on a proxy without a `construct` trap constructs the target with the proxy as
// new.target.
import { afterEach, expect, it, vi } from "vitest";

import { agreesWithNode, nodeOut } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const FUNCTION = "function F(a) { this.a = a; this.t = new.target; } var P = new Proxy(F, {});";

it.each([
  [
    "a function",
    `${FUNCTION} var o = new P(3); var out = o.a + "," + (o.t === P) + "," + (o instanceof F);`,
    "3,true,true",
  ],
  ["a proxy of a proxy", `${FUNCTION} var Q = new Proxy(P, {}); var out = String(new Q(1).t === Q);`, "true"],
  [
    "a class and a class derived from it",
    `class B { constructor(a) { this.b = a; } m() { return 5; } } class D extends B {}
     var P = new Proxy(B, {}), Q = new Proxy(D, {}), o = new Q(4);
     var out = new P(3).b + "," + new P(3).m() + "," + o.b + "," + (o instanceof D);`,
    "3,5,4,true",
  ],
  [
    "Reflect.construct, without and with another new.target",
    `${FUNCTION} function G() {} var o = Reflect.construct(P, [7], G);
     var out = (Reflect.construct(P, [7]).t === P) + "," + o.a + "," + (o.t === G) + "," + (o instanceof G);`,
    "true,7,true,true",
  ],
  [
    "a handler that constructs the target itself while it is asked",
    `${FUNCTION} var seen; var R = new Proxy(F, {
       get construct() { seen = new F(1).t === F; return undefined; },
       get: function (t, k) { if (k === "prototype") new F(2); return t[k]; } });
     var out = (new R(3).t === R) + "," + seen;`,
    "true,true",
  ],
  [
    "a bound function, whose target gets the bound arguments and not the bound `this`",
    `${FUNCTION} function S(a, b) { this.s = a + b; } var self = {}, R = new Proxy(S.bind(self, 1), {});
     var B = new Proxy(F.bind(null), {});
     var out = new R(2).s + "," + self.s + "," + (new B(1).t === B);`,
    "3,undefined,true",
  ],
  [
    "a bound class with another new.target",
    `class C { constructor(a, b) { this.s = a + b; } } class D extends C {}
     var o = Reflect.construct(new Proxy(C.bind(null, 1), {}), [3], D); var out = o.s + "," + (o instanceof D);`,
    "4,true",
  ],
  [
    "a bound function that is also the new.target, which its target replaces",
    `${FUNCTION} var B = F.bind(null), o = Reflect.construct(new Proxy(B, {}), [2], B);
     var out = o.a + "," + (o.t === F) + "," + (o instanceof F);`,
    "2,true,true",
  ],
  [
    "the arguments, the handler and the prototype, in this order",
    `var log = ""; function F() {} function f(n) { log += n; return n; }
     var P = new Proxy(F, {
       get construct() { log += "C"; return undefined; },
       get: function (t, k, r) { log += k + (r === P); return t[k]; } });
     new P(f("x"), f("y")); var out = log;`,
    "xyCprototypetrue",
  ],
  [
    "a call after a construction that threw",
    `${FUNCTION} function T() { throw new RangeError("x"); } function N() { return new.target === undefined; }
     try { new (new Proxy(T, {}))(); } catch (e) {} var out = String(N());`,
    "true",
  ],
])("constructs through %s", (_, body, expected) => {
  expect(nodeOut(body)).toBe(expected);
  return agreesWithNode(body);
});
