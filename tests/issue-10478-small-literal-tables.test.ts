// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, it, expect } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { watFunction } from "./helpers/wat-functions.js";

// The low two bits coincide, so the second slot needs linear probing.
const factories = `
function single(a){return {a};}
function pair(a,i){ return {a,i}; }
function triple(a,i,q){ return {a,i,q}; }
function computed(a,i,k){return {a,i,[k]:a};}
function growing(a,i,k){ const o={a,i};o[k]=i+1;return o; }
`;
const body = `
var out="";
function show(o){
  for(const k in o) out+=k+o[k]+"/";
  out+=Object.keys(o).join(",")+";";
}
var p=pair(1,2);
show(computed(1,2,"q"));show(single(2));show(p);show(triple(1,2,3));show(growing(1,2,"q"));
delete p.a;
show(p);p.q=3;p.a=4;show(p);
p.y=5;p.z=6;p.zero=0;show(p);
Object.defineProperty(p,"i",{get(){return p.y}});
show(p);show(Object.freeze(pair(5,6)));
`;
describe("#10478 small literal tables", () => {
  it("keeps space for immediate extensions and larger literals", async () => {
    const { wat, errors } = await compileAfterRpc(factories + body, { ...runnerOptions(), emitWat: true });
    expect(errors.filter((e) => e.severity !== "warning")).toEqual([]);
    expect(watFunction(wat!, "single")).toMatch(/\barray\.new_fixed \d+ 4\b/);
    expect(watFunction(wat!, "pair")).toMatch(/\barray\.new_fixed \d+ 4\b/);
    expect(watFunction(wat!, "triple")).toMatch(/\barray\.new_fixed \d+ 8\b/);
    expect(watFunction(wat!, "computed")).toMatch(/\barray\.new_fixed \d+ 8\b/);
    expect(watFunction(wat!, "growing")).toMatch(/\barray\.new_fixed \d+ 8\b/);
  });
  for (const mixed of [false, true])
    it("checks the capacity when sharing literal keys, mixed=" + mixed, async () => {
      const source = `
      var out="";
      function pair(a,i){ return {a,i}; }
      ${mixed ? "function extra(a,i,k){ const o={a,i};o[k]=i+1;return o; }" : ""}
      function show(o){ for(const k in o) out+=k+o[k]+"/"; }
      var p=pair(1,2), q={a:3,i:4}, r={a:5,i:6};
      show(p);show(q);show(r);
      ${mixed ? 'show(extra(3,4,"a"));' : ""}

      `;
      const { wat, errors } = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
      expect(errors.filter((e) => e.severity !== "warning")).toEqual([]);
      const keys = watFunction(wat!, "native-realm:source-objects:js.object.for-in-keys");
      expect(/array\.len\s+i32\.const 4\s+i32\.ne\s+br_if 0/.test(keys)).toBe(!mixed);
      expect(wat?.includes("literalKeyList2")).toBe(!mixed);
    });
  for (const backend of ["wasmgc", "linear"] as const)
    it(
      "keeps collision and insertion order through growth on " + backend,
      async () => {
        await agreesWithNode(factories + body, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
      },
      60000,
    );
});
