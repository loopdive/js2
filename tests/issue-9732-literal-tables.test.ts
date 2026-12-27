// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { createHash } from "node:crypto";
import { collectPropertyReadProfile } from "../src/backend/wasmgc/program/property-read-profile.js";
import { describe, expect, it, vi } from "vitest";
import * as calls from "../src/backend/wasmgc/program/call-target-profile.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

// a, i and q collide at capacity eight. A computed key can overwrite one of them.
const program = `
var out = "";
function make(a, i, q, k, v) { return { a, i, q, [k]: v }; }
function show(o) {
  out += Object.keys(o).join() + "/" + o.a + "/" + o.i + "/" + o.q + "/" + o.z + ";";
}
var writes = 0;
Object.defineProperty(Object.prototype, "i", {set: function () { writes++; }, configurable: true});
var x = make("A", "B", "C", "z", "D");
var y = make("a", "b", "c", "a", "again");
show(x); show(y);
out += writes + "/" + (Object.getPrototypeOf(x) === Object.prototype) + ";";
delete Object.prototype.i;
out += JSON.stringify(Object.getOwnPropertyDescriptor(x,"i"));
delete x.i; x.i = "new"; x.q = "q"; show(x); show(y);
var s = Symbol("q");
var obj = make(null, undefined, true, s, "symbol");
out += obj[s] + "/" + (Object.getOwnPropertySymbols(obj)[0] === s);
function more(a,b,c) { return {a, i:b, q:c, x:a, y:b, z:c, last:c}; }
var m = more(1,2,3);
out += Object.keys(m).join() + "/" + m.last + "/" + m.z;
function mixed(a,b,c) {
  return {a, i:b, a:c, get q(){ return this.i+1; }, z:(out+="!", c)};
}
show(mixed(3,4,5));
var proto = { z:"inherited" };
function changed(a,b) { return {a, i:b, __proto__:proto, q:(a=b)}; }
show(changed(1,2));
`;

describe("#9732 literal property tables", () => {
  for (const backend of ["wasmgc", "linear"] as const) {
    it(backend, async () => {
      await agreesWithNode(program, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
    });
  }
  it("uses the profiled descriptor layout for literal entries (#9784)", async () => {
    // Enable the closed-module layout without requesting any particular method inline.
    const heat = vi.spyOn(calls, "preparedGuardedCallHeat").mockReturnValue(new Map([["unused", new Map()]]));
    try {
      // Primitive reads require receiver normalization. Method reads enable receiver layouts.
      const source =
        program +
        `
        function read(value) { return value.test; }
        out += read(1) + read("a") + read(new String("a")) + read(true);
        function C(n) { this.x = n; }
        C.prototype.readX = function() { return this.x; };
        C.prototype.run = function() { return this.readX(); };
        out += new C(5).run();
      `;
      const { binary, wat, errors } = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
      expect(errors.filter((e) => e.severity !== "warning")).toEqual([]);
      expect(WebAssembly.validate(binary)).toBe(true);
      const make = watFunction(wat!, "make");
      expect(make).toMatch(/\barray\.new_fixed \d+ 8\b/);
      expect(watCallTargets(wat!, make)).toContain("__create_data_entry");
      const training = await compileAfterRpc(source, {
        ...runnerOptions(),
        propertyReadProfiling: { mode: "instrument" },
      });
      const instance = new WebAssembly.Instance(new WebAssembly.Module(training.binary));
      (instance.exports.__module_init as () => void)();
      const profile = collectPropertyReadProfile(instance);
      expect(profile.moduleSha256).toBe(createHash("sha256").update(binary).digest("hex"));
      await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
    } finally {
      heat.mockRestore();
    }
  });
  it("uses a single constant table for the prefix and defines the computed key at runtime", async () => {
    const { wat, errors } = await compileAfterRpc(program, { ...runnerOptions(), emitWat: true });
    expect(errors.filter((e) => e.severity !== "warning")).toEqual([]);
    const make = watFunction(wat!, "make");
    expect(make.match(/\barray\.new_fixed\b/g)).toHaveLength(1);
    expect(make).toMatch(/\barray\.new_fixed \d+ 8\b/);
    expect(watCallTargets(wat!, make).filter((target) => target === "__ordinary_object_define_data")).toHaveLength(1);
  });
});
