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

it("new on a bound function whose target is bound is the run-time abort", () =>
  abortsAtRunTime(
    `function F() {} var B = F.bind(null).bind(null); var out = new B();`,
    runnerOptions(),
    "new on a bound function whose target is bound",
  ));

it("new on a bound built-in function is the run-time abort", () =>
  abortsAtRunTime(
    `var B = Function.prototype.bind.call(Object, null, 5); var out = new B();`,
    runnerOptions(),
    "new on a bound built-in function",
  ));
