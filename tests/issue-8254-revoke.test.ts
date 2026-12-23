// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it("keeps the active handler when the trap getter revokes its proxy", async () => {
  await agreesWithNode(
    `
    var trace = "";
    var target = { x: 7 };
    var handler = { get get() {
      trace += "G";
      pair.revoke();
      return function(t,k) {
        trace += (this === handler) + ":" + (t === target);
        return t[k];
      };
    }};
    var pair = Proxy.revocable(target, handler);
    var out = "" + pair.proxy.x + ":" + trace;
    try { pair.proxy.x; } catch (e) { out += ":" + (e instanceof TypeError); }
    out += ":" + trace;
  `,
    true,
    runnerOptions(),
  );
}, 180000);

it("isolates detached revokers and preserves callable identity through forwarding", async () => {
  await agreesWithNode(
    `
    function F() { return 12; }
    var a = Proxy.revocable(F, {});
    var b = Proxy.revocable(F, {});
    var stop = a.revoke;
    var outer = new Proxy(a.proxy, {});
    var out = "" + outer() + ":" + stop.call(b, 7) + ":" + stop() + ":" + typeof outer;
    try { outer(); } catch (e) { out += ":" + (e instanceof TypeError); }
    try { new outer(); } catch (e) { out += ":" + (e instanceof TypeError); }
    out += ":" + b.proxy();
  `,
    true,
    runnerOptions(),
  );
}, 180000);

it("throws from the operations on a revoked proxy, and makes each revoker a plain anonymous function", async () => {
  await agreesWithNode(
    `
    var log = [];
    function note(name, make) { try { log.push(name + ":" + make()); } catch (e) { log.push(name + "!" + e.name); } }
    function revoked(target, handler) { var r = Proxy.revocable(target, handler || {}); r.revoke(); r.revoke(); return r.proxy; }
    note("shape", function () { var r = Proxy.revocable({}, {}); return Object.keys(r).join() + r.revoke.length + "[" + r.revoke.name + "]"; });
    note("newRevoker", function () { return new (Proxy.revocable({}, {}).revoke)(); });
    note("badTarget", function () { return Proxy.revocable(1, {}); });
    note("asValue", function () { var f = Proxy.revocable; return f({ b: 2 }, {}).proxy.b + f.name + f.length; });
    note("typeof", function () { return typeof revoked(function () {}) + typeof revoked({}); });
    note("wrap", function () { return typeof new Proxy(revoked({}), revoked({})); });
    note("get", function () { return revoked({ a: 1 }).a; });
    note("set", function () { revoked({}, { set: function () { return true; } }).a = 1; });
    note("has", function () { return "a" in revoked({}); });
    note("delete", function () { return delete revoked({}).a; });
    note("define", function () { return Object.defineProperty(revoked({}), "a", { value: 1 }); });
    note("descriptor", function () { return Object.getOwnPropertyDescriptor(revoked({}), "a"); });
    note("prototype", function () { return Object.getPrototypeOf(revoked({})); });
    note("extensible", function () { return Object.isExtensible(revoked({})); });
    note("prevent", function () { return Object.preventExtensions(revoked({})); });
    note("call", function () { return revoked(function () { return 1; })(); });
    note("construct", function () { return new (revoked(function () {}))(); });
    note("newTargetRealm", function () { var r = Proxy.revocable(function () {}, { get: function () { r.revoke(); } }); return typeof new r.proxy(); });
    note("newTargetRead", function () { var r = Proxy.revocable(function () { this.a = 1; }, { get: function (t, k) { r.revoke(); return t[k]; } }); return new r.proxy().a; });
    note("isArray", function () { return Array.isArray(Proxy.revocable([], {}).proxy) + "" + Array.isArray(new Proxy(revoked([]), {})); });
    note("concat", function () { return [].concat(revoked([1])).length; });
    note("concatRevokes", function () { var r = Proxy.revocable({}, { get: function () { r.revoke(); } }); return [].concat(r.proxy).length; });
    note("concatReads", function () { var n = 0; var i = Proxy.revocable([1], {}); var o = new Proxy(i.proxy, { get get() { n++; return undefined; } }); i.revoke(); try { [].concat(o); } catch (e) { return n + e.name; } });
    note("concatThrows", function () { var i = Proxy.revocable([1], {}); var o = new Proxy(i.proxy, { get: function () { throw new RangeError(); } }); i.revoke(); return [].concat(o); });
    note("concatReceiver", function () { return [].concat.call(new Proxy([1, 2], {}), [3], 4).join(); });
    note("bound", function () { var r = Proxy.revocable(function () { return 5; }, {}); var f = r.proxy.bind(null); r.revoke(); return f(); });
    note("ownKeys", function () { return Reflect.ownKeys(revoked({})).length; });
    note("tag", function () { return Object.prototype.toString.call(revoked([])); });
    note("argument", function () { var r = Proxy.revocable(function (a) { return a; }, {}); return r.proxy((r.revoke(), 3)); });
    var out = log.join("\\n");
  `,
    true,
    runnerOptions(),
  );
}, 300000);

it("throws for a revoked proxy as a class heritage, of a constructor and of a function that is none", async () => {
  await agreesWithNode(
    `
    var log = [];
    for (var target of [function () {}, () => 1]) {
      var pair = Proxy.revocable(target, {});
      pair.revoke();
      try { class C extends pair.proxy {} log.push(typeof C); } catch (e) { log.push(e.name); }
    }
    var out = log.join();
  `,
    true,
    runnerOptions(),
  );
}, 180000);
