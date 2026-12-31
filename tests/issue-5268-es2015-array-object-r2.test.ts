// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #5268 — ES2015 Array and Object built-ins. Every script prints what it does in Node.
import { describe, expect, it } from "vitest";
import { scriptLines } from "./helpers/script-lines.js";

describe("#5268 step 1 — Object.prototype.__proto__ accessor pair (standalone)", () => {
  it("gOPD(Object.prototype, '__proto__') is an accessor pair with the §17 names", async () => {
    const lines = await scriptLines(`
      var desc = Object.getOwnPropertyDescriptor(Object.prototype, "__proto__");
      LOG("value=" + (desc.value === undefined));
      LOG("get=" + (typeof desc.get));
      LOG("set=" + (typeof desc.set));
      LOG("getName=" + desc.get.name);
      LOG("setName=" + desc.set.name);
      LOG("getLength=" + desc.get.length);
      LOG("setLength=" + desc.set.length);
      LOG("enumerable=" + desc.enumerable);
      LOG("configurable=" + desc.configurable);
    `);
    expect(lines).toEqual([
      "value=true",
      "get=function",
      "set=function",
      "getName=get __proto__",
      "setName=set __proto__",
      "getLength=0",
      "setLength=1",
      "enumerable=false",
      "configurable=true",
    ]);
  });

  it("the reflective getter reads [[GetPrototypeOf]] and throws for nullish `this`", async () => {
    const lines = await scriptLines(`
      var get = Object.getOwnPropertyDescriptor(Object.prototype, "__proto__").get;
      var proto = {};
      var withCustomProto = Object.create(proto);
      var withNullProto = Object.create(null);
      LOG("custom=" + (get.call(withCustomProto) === proto));
      LOG("null=" + (get.call(withNullProto) === null));
      var verdict = "no-throw";
      try { get.call(undefined); } catch (e) { verdict = e instanceof TypeError ? "TypeError" : "other"; }
      LOG("undef=" + verdict);
      verdict = "no-throw";
      try { get.call(null); } catch (e) { verdict = e instanceof TypeError ? "TypeError" : "other"; }
      LOG("nul=" + verdict);
    `);
    expect(lines).toEqual(["custom=true", "null=true", "undef=TypeError", "nul=TypeError"]);
  });

  it("the reflective setter ignores a non-Object proto and a non-Object receiver", async () => {
    const lines = await scriptLines(`
      var set = Object.getOwnPropertyDescriptor(Object.prototype, "__proto__").set;
      var proto = {};
      var subject = Object.create(proto);
      LOG("bool=" + set.call(subject, true));
      LOG("num=" + set.call(subject, 1));
      LOG("str=" + set.call(subject, "string"));
      LOG("kept=" + (Object.getPrototypeOf(subject) === proto));
      LOG("primThis=" + set.call(true));
      var verdict = "no-throw";
      try { set.call(undefined); } catch (e) { verdict = e instanceof TypeError ? "TypeError" : "other"; }
      LOG("nullish=" + verdict);
    `);
    expect(lines).toEqual([
      "bool=undefined",
      "num=undefined",
      "str=undefined",
      "kept=true",
      "primThis=undefined",
      "nullish=TypeError",
    ]);
  });

  it("the syntactic `o.__proto__ = v` form throws on a refused [[SetPrototypeOf]]", async () => {
    const lines = await scriptLines(`
      var root = {};
      var intermediary = Object.create(root);
      var leaf = Object.create(intermediary);
      var verdict = "no-throw";
      try { root.__proto__ = leaf; } catch (e) { verdict = e instanceof TypeError ? "TypeError" : "other"; }
      LOG("cycle=" + verdict);
    `);
    expect(lines).toEqual(["cycle=TypeError"]);
  });

  it("%Object.prototype% is an immutable-prototype exotic object (§10.4.7)", async () => {
    const lines = await scriptLines(`
      var ObjProto = Object.prototype;
      var verdict = "no-throw";
      try { Object.setPrototypeOf(ObjProto, {}); } catch (e) { verdict = e instanceof TypeError ? "TypeError" : "other"; }
      LOG("obj=" + verdict);
      verdict = "no-throw";
      try { Object.setPrototypeOf(ObjProto, ObjProto); } catch (e) { verdict = e instanceof TypeError ? "TypeError" : "other"; }
      LOG("self=" + verdict);
      LOG("reflect=" + Reflect.setPrototypeOf(ObjProto, {}));
    `);
    expect(lines).toEqual(["obj=TypeError", "self=TypeError", "reflect=false"]);
  });
});

describe("#5268 step 2 — the Proxy MOP inside the Object statics (standalone)", () => {
  it("Object.freeze/seal on a Proxy run SetIntegrityLevel through the traps", async () => {
    const lines = await scriptLines(`
      var p = new Proxy({}, { preventExtensions: function () { throw new TypeError("nope"); } });
      var verdict = "no-throw";
      try { Object.freeze(p); } catch (e) { verdict = e instanceof TypeError ? "TypeError" : "other"; }
      LOG("freeze=" + verdict);
      verdict = "no-throw";
      try { Object.seal(p); } catch (e) { verdict = e instanceof TypeError ? "TypeError" : "other"; }
      LOG("seal=" + verdict);
    `);
    expect(lines).toEqual(["freeze=TypeError", "seal=TypeError"]);
  });

  it("the per-key define runs in ownKeys order and includes the symbol key", async () => {
    const lines = await scriptLines(`
      var sym = Symbol("s");
      var target = {};
      target[sym] = 1;
      target.foo = 2;
      target[0] = 3;
      var seen = [];
      var proxy = new Proxy(target, {
        getOwnPropertyDescriptor: function (t, key) {
          seen.push(String(key));
          return Object.getOwnPropertyDescriptor(t, key);
        },
      });
      Object.freeze(proxy);
      LOG("order=" + seen.join(","));
      LOG("frozen=" + Object.isFrozen(proxy));
    `);
    expect(lines).toEqual(["order=0,foo,Symbol(s)", "frozen=true"]);
  });

  it("Object.values/entries on a Proxy run EnumerableOwnProperties through the traps", async () => {
    const lines = await scriptLines(`
      var log = "";
      var object = { a: 0, b: 0, c: 0 };
      var proxy = new Proxy(object, {
        get: function (t, k) { log += "|get:" + k; return t[k]; },
        getOwnPropertyDescriptor: function (t, k) {
          log += "|gopd:" + k;
          return Object.getOwnPropertyDescriptor(t, k);
        },
        ownKeys: function (t) { log += "|ownKeys"; return Object.getOwnPropertyNames(t); },
      });
      var result = Object.values(proxy);
      LOG("log=" + log);
      LOG("len=" + result.length);
    `);
    expect(lines).toEqual(["log=|ownKeys|gopd:a|get:a|gopd:b|get:b|gopd:c|get:c", "len=3"]);
  });
});

describe("#5268 review F1/F2 — the Proxy-provenance routing stays inside its lane", () => {
  it("Object.keys, values and entries over an alias of a proxy", async () => {
    expect(
      await scriptLines(`var p = new Proxy({ a: 1 }, {}); var q = p; LOG("keys:" + Object.keys(q).join());`),
    ).toEqual(["keys:a"]);
    expect(
      await scriptLines(`var p = new Proxy({ a: 1 }, {}); var q = p; LOG("values:" + Object.values(q).join());`),
    ).toEqual(["values:1"]);
    expect(
      await scriptLines(`var p = new Proxy({ a: 1 }, {}); var q = p; LOG("entries:" + Object.entries(q).join());`),
    ).toEqual(["entries:a,1"]);
  });

  it("…through a second alias, and inside a function", async () => {
    expect(
      await scriptLines(`var p = new Proxy({ a: 1 }, {}); var q = p; var w = q; LOG("deep:" + Object.keys(w).join());`),
    ).toEqual(["deep:a"]);
    expect(
      await scriptLines(
        `function f() { var p = new Proxy({ a: 1 }, {}); var q = p; return Object.keys(q).join(); }\nLOG("fn:" + f());`,
      ),
    ).toEqual(["fn:a"]);
  });

  it("an alias of a proxy is the same object", async () => {
    expect(
      await scriptLines(`
        var t = { a: 1 };
        var pt = new Proxy(t, {});
        var qt = pt;
        LOG("isnull:" + (qt === null));
        LOG("alias:" + Object.keys(qt).join());
        LOG("direct:" + Object.keys(pt).join());
      `),
    ).toEqual(["isnull:false", "alias:a", "direct:a"]);
  });

  it("a proxy from `Proxy.revocable`", async () => {
    expect(
      await scriptLines(`
        var r = Proxy.revocable({ a: 1 }, {});
        var proxy = r.proxy;
        LOG("isnull:" + (proxy === null));
        LOG("keys:" + Object.keys(proxy).join());
      `),
    ).toEqual(["isnull:false", "keys:a"]);
  });

  it("…while the direct binding still runs the traps", async () => {
    // The step-2 win must survive the narrowing: a direct `new Proxy` binding
    // still routes to the native enumerator.
    expect(
      await scriptLines(`
        var log = "";
        var proxy = new Proxy({ a: 0, b: 0 }, {
          get: function (t, k) { log += "|get:" + k; return t[k]; },
          getOwnPropertyDescriptor: function (t, k) {
            log += "|gopd:" + k;
            return Object.getOwnPropertyDescriptor(t, k);
          },
          ownKeys: function (t) { log += "|ownKeys"; return Object.getOwnPropertyNames(t); },
        });
        var r = Object.values(proxy);
        LOG("log=" + log);
        LOG("len=" + r.length);
      `),
    ).toEqual(["log=|ownKeys|gopd:a|get:a|gopd:b|get:b", "len=2"]);
  });
});

describe("#5268 review F3 — SetIntegrityLevel must not corrupt a trap-less target", () => {
  it("a trap-less Object.freeze(proxy) leaves the target's own-key list intact", async () => {
    expect(
      await scriptLines(`
        var t = { a: 1, b: 2 };
        var p = new Proxy(t, {});
        Object.freeze(p);
        LOG("ownKeys:" + Reflect.ownKeys(t).join());
        LOG("names:" + Object.getOwnPropertyNames(t).length);
      `),
    ).toEqual(["ownKeys:a,b", "names:2"]);
  });

  it("…and Object.isFrozen and isSealed answer over a trap-less proxy", async () => {
    expect(
      await scriptLines(`
        var p1 = new Proxy({ a: 1 }, {});
        LOG("unfrozen:" + Object.isFrozen(p1) + "," + Object.isSealed(p1));
        var p2 = new Proxy({ a: 1 }, {});
        Object.freeze(p2);
        LOG("frozen:" + Object.isFrozen(p2) + "," + Object.isSealed(p2));
        var p3 = new Proxy({ a: 1 }, {});
        Object.seal(p3);
        LOG("sealed:" + Object.isSealed(p3));
      `),
    ).toEqual(["unfrozen:false,false", "frozen:true,true", "sealed:true"]);
  });

  it("…while a proxy WITH traps still drives the spec sequence", async () => {
    // The step-2 win must survive both F3 halves: the gopd trap fires per key
    // in ownKeys order (symbol included) and the predicate uses the loop.
    expect(
      await scriptLines(`
        var sym = Symbol("s");
        var target = {};
        target[sym] = 1;
        target.foo = 2;
        target[0] = 3;
        var seen = [];
        var proxy = new Proxy(target, {
          getOwnPropertyDescriptor: function (t, key) {
            seen.push(String(key));
            return Object.getOwnPropertyDescriptor(t, key);
          },
        });
        Object.freeze(proxy);
        LOG("order=" + seen.join(","));
      `),
    ).toEqual(["order=0,foo,Symbol(s)"]);
  });
});

describe("#5268 round-2 review R2-1 — a forwarded define must not duplicate an own key", () => {
  it("control — a direct Reflect.defineProperty on an EXISTING key updates in place", async () => {
    expect(
      await scriptLines(`
        var u = { a: 1, b: 2 };
        Reflect.defineProperty(u, "a", { configurable: false, writable: false });
        LOG("keys:" + Reflect.ownKeys(u).join() + ":" + Object.getOwnPropertyNames(u).length);
        Reflect.defineProperty(u, "c", { value: 9, configurable: true, writable: true, enumerable: true });
        LOG("newkey:" + Reflect.ownKeys(u).join());
      `),
    ).toEqual(["keys:a,b:2", "newkey:a,b,c"]);
  });

  it("freeze and seal through a Reflect-forwarding defineProperty trap", async () => {
    expect(
      await scriptLines(`
        var log = [];
        var t = { a: 1, b: 2 };
        var p = new Proxy(t, {
          defineProperty: function (x, k, d) { log.push(String(k)); return Reflect.defineProperty(x, k, d); },
        });
        Object.freeze(p);
        LOG("trap:" + log.join());
        LOG("rok:" + Reflect.ownKeys(t).join() + ":" + Object.getOwnPropertyNames(t).length);
      `),
    ).toEqual(["trap:a,b", "rok:a,b:2"]);
    expect(
      await scriptLines(`
        var log = [];
        var t = { a: 1, b: 2 };
        var p = new Proxy(t, {
          defineProperty: function (x, k, d) { log.push(String(k)); return Reflect.defineProperty(x, k, d); },
        });
        Object.seal(p);
        LOG("trap:" + log.join());
        LOG("rok:" + Reflect.ownKeys(t).join() + ":" + Object.getOwnPropertyNames(t).length);
      `),
    ).toEqual(["trap:a,b", "rok:a,b:2"]);
  });

  it("the gopd+define pair matches node's full trap sequence", async () => {
    expect(
      await scriptLines(`
        var log = [];
        var t = { a: 1, b: 2 };
        var p = new Proxy(t, {
          getOwnPropertyDescriptor: function (x, k) {
            log.push("gopd:" + String(k));
            return Reflect.getOwnPropertyDescriptor(x, k);
          },
          defineProperty: function (x, k, d) { log.push("dp:" + String(k)); return Reflect.defineProperty(x, k, d); },
        });
        Object.freeze(p);
        LOG("freeze:" + log.join("|"));
        log.length = 0;
        LOG("rok:" + Reflect.ownKeys(t).join());
        LOG("isFrozen:" + Object.isFrozen(p) + " log:" + log.join("|"));
      `),
    ).toEqual(["freeze:gopd:a|dp:a|gopd:b|dp:b", "rok:a,b", "isFrozen:true log:gopd:a|gopd:b"]);
  });
});

describe("#5268 round-2 review R2-2 — the deferral must not skip observable trap calls", () => {
  it("isFrozen still invokes isExtensible and ownKeys before deferring", async () => {
    expect(
      await scriptLines(`
        var log = [];
        var t = { a: 1 };
        var p = new Proxy(t, {
          isExtensible: function (x) { log.push("isext"); return Reflect.isExtensible(x); },
          ownKeys: function (x) { log.push("ownKeys"); return Reflect.ownKeys(x); },
        });
        Object.preventExtensions(p);
        log.length = 0;
        Object.isFrozen(p);
        LOG("traps:" + log.join("|"));
      `),
    ).toEqual(["traps:isext|ownKeys"]);
  });
});

describe("#5268 review F4 — the syntactic `__proto__` write needs an inherited accessor", () => {
  it("a null-prototype receiver keeps the ordinary-write posture", async () => {
    expect(
      await scriptLines(`
        var o = Object.create(null);
        Object.preventExtensions(o);
        var v = "no-throw";
        try { o.__proto__ = { z: 1 }; } catch (e) { v = e instanceof TypeError ? "TypeError" : "other"; }
        LOG("nonext:" + v);
        var o2 = Object.create(null);
        v = "no-throw";
        try { o2.__proto__ = { z: 1 }; } catch (e) { v = e instanceof TypeError ? "TypeError" : "other"; }
        LOG("ext:" + v);
      `),
    ).toEqual(["nonext:no-throw", "ext:no-throw"]);
  });

  it("…and an ORDINARY receiver still throws on a refused [[SetPrototypeOf]]", async () => {
    // The step-1 win, re-pinned here so the F4 narrowing cannot silently undo it.
    expect(
      await scriptLines(`
        var root = {};
        var intermediary = Object.create(root);
        var leaf = Object.create(intermediary);
        var v = "no-throw";
        try { root.__proto__ = leaf; } catch (e) { v = e instanceof TypeError ? "TypeError" : "other"; }
        LOG("cycle:" + v);
      `),
    ).toEqual(["cycle:TypeError"]);
  });
});

describe("#5268 step 6 — IsArray over a Proxy (§7.2.2 step 3, standalone)", () => {
  it("unwraps a live proxy to its target and throws for a revoked one", async () => {
    const lines = await scriptLines(`
      var p = new Proxy([], {});
      LOG("live=" + Array.isArray(p));
      LOG("nested=" + Array.isArray(new Proxy(p, {})));
      LOG("nonarr=" + Array.isArray(new Proxy({}, {})));
      var handle = Proxy.revocable([], {});
      LOG("before=" + Array.isArray(handle.proxy));
      handle.revoke();
      var verdict = "no-throw";
      try { Array.isArray(handle.proxy); } catch (e) { verdict = e instanceof TypeError ? "TypeError" : "other"; }
      LOG("revoked=" + verdict);
    `);
    expect(lines).toEqual(["live=true", "nested=true", "nonarr=false", "before=true", "revoked=TypeError"]);
  });
});
