// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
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
  it("uses a single constant table for the prefix and defines the computed key at runtime", async () => {
    const { wat, errors } = await compileAfterRpc(program, { ...runnerOptions(), emitWat: true });
    expect(errors.filter((e) => e.severity !== "warning")).toEqual([]);
    const make = watFunction(wat!, "make");
    expect(make.match(/\barray\.new_fixed\b/g)).toHaveLength(1);
    expect(make).toMatch(/\barray\.new_fixed \d+ 8\b/);
    expect(watCallTargets(wat!, make).filter((target) => target === "__ordinary_object_define_data")).toHaveLength(1);
  });
});
