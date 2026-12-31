// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunctionVersions } from "./helpers/wat-functions.js";

async function readProbes(source: string, name: string, options: ReturnType<typeof runnerOptions>) {
  const result = await compileAfterRpc(source, { ...options, emitWat: true });
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  const targets = watCallTargets(result.wat!, watFunctionVersions(result.wat!, name));
  return {
    dense: targets.some((target) => target.includes("dense-element")),
    typed: targets.some((target) => target.includes("typed-array-read-number")),
  };
}

it("probes ordinary arrays at numeric indices without requiring typed arrays", async () => {
  const source = `
    function at(a, i) { return a[i | 0]; }
    var a = [11, null, 33];
    var out = String(at(a, 0)) + ":" + at(a, 1);
    delete a[0];
    Object.setPrototypeOf(a, { 0: 42 });
    out += ":" + at(a, 0) + ":" + at({get 0(){ return 12; }}, 0);
  `;
  expect(await readProbes(source, "at", runnerOptions())).toEqual({ dense: true, typed: false });
  await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
}, 120_000);

it("tests the numeric key before using a dense element and keeps observable reads", async () => {
  const source = `
    var out = "";
    function read(a,i){ var n = a.length, value = a[+i]; out += n + ":" + value + ";"; }
    function first(a){return a[0];}
    var a = [1,null,undefined,4]; a[-1]=7; a[1.5]=9; a[NaN]=13;
    read(a,-1); read(a,-0); read(a,1); read(a,2); read(a,1.5); read(a,NaN); read(a,Infinity);
    read(a,4294967296); read(new Uint8Array([5,6]),1); read("abc",1);
    a.pop(); read(a,3); delete a[1];
    var p = Object.create(Array.prototype); p[1]=31;
    read(Object.setPrototypeOf(a,p),1);
    read({get length(){out += "L";return 9;},get 0(){out += "G";return 5;}},0);
    read(new Proxy([2],{get(t,k){out += k; return t[k];}}),0);
    var dense = [51,52]; read(dense,1); out += first(dense);
    Object.freeze(dense); read(dense,1); out += first(dense);
    var frozen = Object.freeze({get length(){out+="A";return 2;},get 0(){out+="B";return 17;},1:6});
    read(frozen,0); var value=first(frozen); out += value;
    read(Object.freeze([null]),0);
  `;
  for (const forced of [false, true]) {
    const options = { ...runnerOptions(), ...(forced && { forcedMisses: { every: 1, first: 0 } }) };
    expect(await readProbes(source, "read", options)).toEqual({ dense: !forced, typed: true });
    await agreesWithNode(source, !forced, options, freshRealmOut);
  }
}, 120_000);
