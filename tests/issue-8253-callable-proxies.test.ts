// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it("preserves callable identity, trap arguments, forwarding and the original newTarget", async () => {
  await agreesWithNode(
    `
    var trace = "";
    function Target(x) { this.x = x; }
    var handler = {
      get apply() {
        trace += "g";
        return function (fn, self, args) {
          trace += (this === handler) + ":" + (fn === Target) + ":" + args.length;
          return self.base + args[0];
        };
      },
      construct: function(fn, args, nt) {
        trace += (nt === outer) + ":" + (fn === Target);
        return { sum: args[0] + args[1] };
      }
    };
    var p = new Proxy(Target, handler);
    var outer = new Proxy(p, {apply:null, construct:undefined});
    var out = typeof outer + ":" + (typeof p === "function") + ":" + (typeof outer === "object");
    out += "|" + outer.call({base:4}, 5);
    out += "|" + new outer(2, 6).sum;
    var list = {get length() {trace += "l"; return 1;}, get 0() {trace += "i"; return 7;}};
    out += "|" + Reflect.apply(outer, {base:8}, list);
    out += "|" + trace;
  `,
    true,
    runnerOptions(),
  );
}, 180000);

it("forwards absent traps and checks capabilities before evaluating getters", async () => {
  await agreesWithNode(
    `
    var trace = "";
    function Foo(x) {this.x = x;}
    var proxy = new Proxy(Foo, { get: function(t,k) { trace += k; return t[k]; } });
    var instance = new proxy(23);
    var out = "" + instance.x + ":" + (Object.getPrototypeOf(instance) === Foo.prototype);
    var bad = new Proxy({}, {get apply() {trace += "A";}, get construct() {trace += "C";}});
    var list = {get length() {trace += "L"; return 0;}};
    try { Reflect.apply(bad, null, list); } catch (e) {out += "|" + (e instanceof TypeError);}
    try { Reflect.construct(bad, list); } catch (e) {out += "|" + (e instanceof TypeError);}
    var arrow = new Proxy(() => 4, {get construct() {trace += "X";}});
    try { new arrow(); } catch (e) {out += "|" + (e instanceof TypeError);}
    out += "|" + arrow() + "|" + trace;
  `,
    true,
    runnerOptions(),
  );
}, 180000);
