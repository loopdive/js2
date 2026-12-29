// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { laneOptions } from "./helpers/backend-parity.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { modulesAgreeWithNode } from "./helpers/prepared-module-agreement.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

const methods = `const own = Object.prototype.hasOwnProperty, has = Object.hasOwn;
const listed = Object.prototype.propertyIsEnumerable;
function ask(o, k) { return [own.call(o, k), has(o, k), listed.call(o, k)].join(); }`;

it("boxes a presence hit before symbol checks in the ordinary and function arms", async () => {
  const source = `${methods}
    function f() {}
    var obj = { a: 1 }, keys = Reflect.ownKeys(obj);
    var out = ask(obj, keys[0]) + ask(f, "name");`;
  const { wat, errors } = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
  expect(errors.filter((e) => e.severity !== "warning")).toEqual([]);
  const calls = (fn: string) => watCallTargets(wat!, watFunction(wat!, fn));
  const probe = (target: string) => target.endsWith("js.object.has-own");
  for (const fn of ["__borrowed:1:hasOwnProperty", "__borrowed:2:hasOwn"]) {
    const targets = calls(fn);
    const probes = targets.flatMap((name, i) => (probe(name) ? [i] : []));
    expect(probes).toHaveLength(2);
    for (const [arm, i] of probes.entries()) {
      const after = targets.slice(i + 1, probes[arm + 1]);
      expect(after[0]).toBe("__box_boolean");
      expect(after).toContain("__box_symbol");
    }
  }
  expect(calls("__borrowed:1:propertyIsEnumerable").filter(probe)).toHaveLength(4);
});

it.each(["wasmgc", "linear"] as const)(
  "checks each converted key after mutations and preserves proxy traps (%s)",
  async (backend) => {
    const source = `${methods}
    var calls = "", symbol = Symbol("s"), o = { get a() { throw 1; }, [symbol]: 1 };
    var out = "";
    function check(v,k) { out += ask(v,k) + ";"; }
    for (var k of Reflect.ownKeys(o)) {
      check(o,k);
      Object.defineProperty(o,k,{enumerable:false});
      check(o,k);
      delete o[k];
      check(o,k);
    }
    var key = { toString() { calls += "k"; if ("b" in o) delete o.b; else o.b = 1; return "b"; } };
    var p = new Proxy(o,{ getOwnPropertyDescriptor(t,k) {
      calls += "p"; return Reflect.getOwnPropertyDescriptor(t,k);
    } });
    check(p,key);
    check(function f(){}, "length");
    check("abc",1);
    check(123,"toString");
    try { Object.hasOwn(null, key); } catch(e) { calls += e.name; }
    try { own.call(null, key); } catch(e) { calls += e.name; }
    out += calls;`;
    await agreesWithNode(source, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
  },
);

it("keeps the namespace binding check for computed keys", async () => {
  await modulesAgreeWithNode({
    "entry.mjs": `import * as ns from "./entry.mjs";
      ${methods}
      var key = Reflect.ownKeys(ns)[0], out = "";
      try { has(ns, key); } catch (e) { out += e.name; }
      try { own.call(ns, key); } catch (e) { out += e.name; }
      export let exposed = 5;
      out += ask(ns, key);`,
  });
});
