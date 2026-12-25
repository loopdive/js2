// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9630 — Object(proxy) is the proxy.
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
