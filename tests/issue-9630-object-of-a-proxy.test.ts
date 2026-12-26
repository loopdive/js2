// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9630 — the constructors and Number.isInteger take a proxy as the object that it is.
import { it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

it("Object of a proxy is the proxy, and runs no trap", { timeout: 120_000 }, () =>
  agreesWithNode(
    `var log = [];
     var p = new Proxy({ a: 1 }, { get: function (t, k) { log.push(String(k)); return t[k]; } });
     var f = new Proxy(function () { return 3; }, {});
     var r = Proxy.revocable({}, {});
     r.revoke();
     var o = Object;
     class S extends Object {}
     var out = [Object(p) === p, new Object(p) === p, log.length, Object(f)(), Object(r.proxy) === r.proxy, o(p) === p,
       [p].map(Object)[0] === p, Reflect.construct(Object, [p]) === p, new S(p) === p, Object(p).a, log.join()].join();`,
    true,
    runnerOptions(),
  ),
);

it("Array, String, Date and Number's predicates of a proxy", { timeout: 120_000 }, () =>
  agreesWithNode(
    `var p = new Proxy({ length: 1, 0: "z" }, {});
     var seven = new Proxy({}, { get: function (t, k) { return k === "valueOf" ? function () { return 7; } : t[k]; } });
     var name = String(Symbol("x"));
     var out = [Array(p)[0] === p, new Array(p).length, String(p), [p].map(String)[0], name, new Date(p).getTime(),
       new Date(seven).getTime(), Number.isInteger(p), Number.isFinite(p), Number.isNaN(p)].join();`,
    true,
    runnerOptions(),
  ),
);
