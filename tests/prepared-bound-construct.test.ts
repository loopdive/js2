// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

it("new on a bound function constructs its target over the bound arguments, then the site's", () =>
  agrees(`
    function P(a, b, c) { this.sum = "" + a + b + c; this.count = arguments.length; }
    P.prototype.kind = "p";
    var none = P.bind({}), one = P.bind(null, 1), all = P.bind({ ignored: true }, 1, 2, 3);
    var x = new none(4, 5, 6), y = new one(7), z = new all(8);
    var out = [x.sum, x.count, y.sum, y.count, z.sum, z.count, x.kind, x instanceof P, y.ignored].join(",");
  `));

it("a bound constructor's object result replaces the new object, and its this is the new object", () =>
  agrees(`
    var seen;
    function F(x) { seen = this; return new Boolean(x === 1 && arguments.length === 1); }
    var G = Function.prototype.bind.call(F, { bound: true });
    var r = new G(1);
    var out = [r.valueOf(), seen.bound, seen instanceof F, typeof r].join(",");
  `));

it("new on a bound non-constructor is a TypeError", () =>
  agrees(`
    var out = "";
    var accessor = Object.getOwnPropertyDescriptor({ get g() { return 1; } }, "g").get.bind(null);
    try { new accessor(); } catch (e) { out += e instanceof TypeError; }
  `));

it("walks nested bindings in argument order and substitutes only a matching new.target", () =>
  agrees(`
    function A(a,b,c,d) { this.args = "" + a + b + c + d; this.target = new.target === A; }
    var B = A.bind({}, 1), C = B.bind(null, 2), D = C.bind(null, 3);
    var x = new D(4), y = Reflect.construct(D, [5], B), z = Reflect.construct(D, [6], A);
    var out = [x.args, y.args, z.args, x.target, y.target, z.target, Object.getPrototypeOf(y) === A.prototype].join(",");
  `));

it("keeps a distinct bound newTarget even when both bindings wrap the same constructor", () =>
  agrees(`
    function A(x) { this.x = x; }
    var B = A.bind(null, 7), other = A.bind(null, 8);
    other.prototype = { tag: "other" };
    var result = Reflect.construct(B, [], other);
    var out = [result.x, result.tag, Object.getPrototypeOf(result) === other.prototype].join(",");
  `));

it("validates a bound target and newTarget before reading the arguments", () =>
  agrees(`
    var count = 0, out = "";
    var list = {get length() { count++; return 0; }};
    var bad = Object.getOwnPropertyDescriptor({get x() {}}, "x").get.bind(null).bind(null);
    function F() {}
    try { Reflect.construct(bad, list); } catch (e) { out += e instanceof TypeError; }
    try { Reflect.construct(F.bind(null), list, bad); } catch (e) { out += e instanceof TypeError; }
    out += count;
  `));

it("new on a bound built-in function the program cannot construct through a value is the run-time abort", () =>
  abortsAtRunTime(
    `var B = Function.prototype.bind.call(Map, null, []); var out = new B();`,
    runnerOptions(),
    "new on a bound built-in function",
  ));
