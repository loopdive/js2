// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

const source = `
var out = "";
function note(x) { out += String(x) + ";"; }
function run(f) { try { note(f()); } catch (e) { note(e.name || e); } }
function pair(held, proposed, key) {
  var t = Object.defineProperty({}, key, { value: held });
  var p = new Proxy(t, {get(){ return proposed; }, set(){return true;}});
  run(() => p[key]);
  run(() => Reflect.set(p, key, proposed));
}
pair(NaN, NaN, "x");
pair(0, -0, "x");
pair(null, null, "x");
pair(1, null, "x");
pair(1, 2, Symbol("x"));
var none = Object.defineProperty({}, "x", {get: undefined, set: undefined});
var empty = new Proxy(none, {get(){return null;}, set(){return true;}});
run(() => empty.x);
run(() => Reflect.set(empty, "x", null));
function lock(t) {
  Object.defineProperty(t,"x",{value:2,writable:false,configurable:false});
}
run(() => new Proxy({x:1},{get(t){lock(t); return 1;}}).x);
run(() => Reflect.set(new Proxy({x:1},{set(t){lock(t); return true;}}), "x", 1));
var other = new Proxy({x:1},{get(){return 2;},set(){return true;}});
run(() => other.x);
run(() => Reflect.set(other,"x",2));
var inner = new Proxy({x:1},{getOwnPropertyDescriptor(t,k){
  note("descriptor"); return Object.getOwnPropertyDescriptor(t,k);
}});
var outer = new Proxy(inner,{get(){return 1;},set(){return true;}});
run(() => outer.x);
run(() => Reflect.set(outer,"x",1));
run(() => Reflect.set(new Proxy(inner,{set(){return false;}}),"x",1));
run(() => new Proxy(inner,{get(){throw "stop";}}).x);
`;

describe("#9865 proxy invariants after traps", () => {
  for (const backend of ["wasmgc", "linear"] as const) {
    it(backend, async () => {
      await agreesWithNode(source, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
    });
  }

  it("probes own data before falling back to the full descriptor for both traps", async () => {
    const { wat, errors } = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
    expect(errors.filter((e) => e.severity !== "warning")).toEqual([]);
    for (const name of ["__object_get", "__object_set"]) {
      const calls = watCallTargets(wat!, watFunction(wat!, name));
      const probe = calls.indexOf("native-realm:source-objects:js.object.try-read-own-data");
      expect(probe, name).toBeGreaterThanOrEqual(0);
      const same = calls.indexOf("native-realm:source-objects:js.object.same-value", probe + 1);
      expect(same, name).toBeGreaterThan(probe);
      expect(calls.indexOf("__object_own-descriptor"), name).toBeGreaterThan(same);
    }
  });
});
