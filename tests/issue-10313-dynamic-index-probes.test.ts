// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { finalIr } from "../scripts/annotate-ir.mts";
import { functionContents } from "../src/ir/analysis/function-contents.js";
import { irOrdinaryObjectCallableDeclaration } from "../src/ir/runtime/ordinary-object-callables.js";
import { withForcedMisses } from "../src/shared/contracts/forced-misses.js";
import { type Backend, buildNumberProgram } from "./helpers/number-programs.js";
import { expectedTexts, textProgram } from "./helpers/text-programs.js";

const shared = `
function first(o) { return o[0]; }
function read(o,k) { return o[k]; }
function write(o,k,v) { try { o[k]=v; return "ok"; } catch(e) { return e.name; } }
`;
const cases = {
  "actual elements including null": `
    let s = "";
    for(const x of [[1], [false], [null], [undefined], ["x"], [""]]) s += String(first(x)) + ";";
    return s;`,
  "string indices return one UTF-16 code unit": `
    let s = "";
    for(const text of ["", "a", "Ω", "ab", "😀"]) {
      const unit=first(text);
      s+=unit===undefined ? "-" : unit.length+":"+unit.charCodeAt(0)+",";
    }
    return s;`,
  "storage changes between reads": `
    const a = [1,2];
    let s = "" + first(a);
    a.length = 0; s += first(a);
    a.push(3); s += first(a);
    a.pop(); s += first(a);
    a[0]=4; s += first(a); delete a[0]; s += first(a);
    let count = 0;
    Object.defineProperty(a, 0, {get(){count++;return this.length;}});
    return s + first(a) + count;`,
  "holes, inherited reads and a proxy": `
    const a = [,2];
    let count = 0;
    const proto = Object.create(Array.prototype, {0:{get(){count++;return this[1];}}});
    Object.setPrototypeOf(a,proto);
    const p = new Proxy([3], {get(t,k){count++; return t[k]+2;}});
    return "" + first(a) + first(p) + count;`,
  "primitive reads and errors": `
    let s = "";
    for(const x of ["hi", "", 4, true, null, undefined, {0:7}, new Uint8Array([9])])
      try {s += String(first(x)) + ",";} catch(e) {s += e.name;}
    return s;`,
  "integrity levels keep write semantics": `
    let s="";
    for(const o of [Object.freeze({x:1}),Object.seal({x:2}),Object.preventExtensions({x:3})]){
      s+=read(o,"x")+write(o,"x",7)+read(o,"x")+write(o,"missing",9);
    }
    return s;`,
  "accessor and inherited data on a frozen table": `
    let count=0;
    const t=Object.create({inherited:"parent"});
    t.a=[1]; t.b=null;
    Object.defineProperty(t,"c",{get(){count++;return this.a[0];}});
    Object.freeze(t);
    const value=read(t,"a"); value[0]=8;
    return ""+first(read(t,"a"))+read(t,"b")+read(t,"c")+read(t,"inherited")+read(t,"absent")+count;`,
  "fixed array entries and writable sealed indices": `
    let s="";
    for(const a of [Object.freeze([1]),Object.seal([2]),Object.preventExtensions([3]),Object.freeze([null])]){
      s+=first(a)+":"+read(a,"0")+":"+read(a,"length")+":"+write(a,0,9)+":"+first(a)+";";
    }
    return s;`,
  "an exposed entry can change kind or disappear": `
    const a=[5];
    let count=0;
    Object.defineProperty(a,0,{enumerable:false});
    let s=""+first(a);
    Object.defineProperty(a,0,{get(){count++;return this.length+6;}});
    s+=first(a);
    a.length=0;
    Object.setPrototypeOf(a, {0:11});
    return s+first(a)+read(a,"0")+count;`,
  "computed strings and proxy traps on a frozen array": `
    const a=Object.freeze([5]);
    let count=0;
    const p=new Proxy(a,{get(t,k){count++; return t[k];}});
    const table=Object.freeze({name:p});
    return ""+first(read(table,["na","me"].join("")))+read(p,"0")+read(p,"length")+count;`,
  "a proxy must agree with fixed data": `
    const p=new Proxy(Object.freeze({x:1}), {get(){return 2;}});
    try { return ""+read(p,"x"); } catch(e) {return e.name;}`,
};
const names = Object.keys(cases);
const source = textProgram(shared, Object.values(cases));
const expected = expectedTexts(source, names.length);

function probes(key: string, backend: Backend, feature = "js.object.dense-element") {
  // A mutable row keeps this test on the dynamic receiver path even with column projection.
  // A computed string selects the row without introducing a separate Number probe.
  const js = `const rows=[[2],[3]];
    export function change(x){rows[0]=[x];}
    export function run(i){return rows[String(i & 1)][${key}];}`;
  const program = finalIr("rows.js", js, backend);
  return program.ir.functions.some((fn) =>
    functionContents(fn)
      .ofKind("call")
      .some((c) => irOrdinaryObjectCallableDeclaration(c.target)?.feature === feature),
  );
}

describe.each<Backend>(["wasmgc", "linear"])("#10313 constant indices on dynamic receivers (%s)", (backend) => {
  it("uses a dense read for an array index and preserves the forced fallback", () => {
    expect(probes("0", backend)).toBe(true);
    expect(probes("0", backend, "js.object.try-read-own-data")).toBe(true);
    expect(withForcedMisses({ every: 1, first: 0 }, () => probes("0", backend))).toBe(false);
    expect(probes('"01"', backend)).toBe(false);
    expect(probes("4294967295", backend)).toBe(false);
  });
  const answers = buildNumberProgram(source, backend).then(({ value, run }) => [
    value,
    ...names.slice(1).map(() => run()),
  ]);
  it.each(names)("%s", async (name) => {
    const i = names.indexOf(name);
    expect((await answers)[i]).toBe(expected[i]);
  });
});
