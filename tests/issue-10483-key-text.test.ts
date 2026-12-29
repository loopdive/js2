// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { watFunction } from "./helpers/wat-functions.js";

const builder = `
function names(o) {
 var key, text="";
 for(key in o) o[key] && (text && (text += "|"), text += key);
 return text;
}
`;
const choices = `
function triple(a,i,q){return {a,i,"🌐":q};}
var out="";
for (var index=0;index<8;index++) {
 var p={a:index&1,b:index&2};
 out+="["+names(p)+"]";
 out+="("+names(triple(index&1,index&2,index&4))+")";
 p.b=!p.b;
 out+=names(p)+";";
}
`;
const changes = `
function record(a,b){return {a,b,c:1};}
function drop(obj,key){delete obj[key];}
var obj=record(1,1), calls=0;
var out=names(obj);
drop(obj,"a");obj.a=1;
out+=","+names(obj);
obj=record(1,1);
Object.defineProperty(obj,"a",{get(){ calls++; drop(this,"b"); return true;}});
out+=","+names(obj)+calls;
var hidden=record(1,1);
Object.defineProperty(hidden,"a",{enumerable:false});
out+=","+names(hidden);
obj=record(1,0); Object.setPrototypeOf(obj,{inherited:1}); out+=","+names(obj);
obj=record(1,1);obj[Symbol()]=true;out+=","+names(obj);
out+=","+names(Object.freeze(record(1,1)));
obj=record(1,1);
Object.defineProperty(obj,"b",{get(){ calls++; throw 7; }});
try {out+=names(obj);} catch(e){out+=e+"."+calls;}
`;
const ambiguous = `
function first(n){return {a:n,i:1};}
function second(n){return {i:n,a:1};}
function long(n){return {a:n,i:1,b:1,c:1};}
var out=names(first(1))+names(second(1))+names(long(1));
`;
const other = builder.replace("names", "other").replace('"|"', '"/"');
const prefix = builder.replace("names", "prefixed").replace("for(key", 'if(o)text+="pre"; for(key');
describe("precomputed key text", () => {
  it("selects only bounded, unambiguous layouts", async () => {
    const { wat, errors } = await compileAfterRpc(builder + choices, { ...runnerOptions(), emitWat: true });
    expect(errors.filter((e) => e.severity !== "warning")).toEqual([]);
    expect(wat?.includes("literalKeyText2")).toBe(true);
    expect(wat?.includes("literalKeyText3")).toBe(true);
    const body = watFunction(wat!, "native-realm:source-objects:js.object.try-joined-keys");
    expect(body).toContain("array.get");
  });
  it("checks a matching data layout before reading changed descriptors", async () => {
    const { wat } = await compileAfterRpc(builder + changes, { ...runnerOptions(), emitWat: true });
    expect(wat?.includes("literalKeyText3")).toBe(true);
  });
  it("skips competing orders and four-key tables", async () => {
    const { wat, errors } = await compileAfterRpc(builder + ambiguous, { ...runnerOptions(), emitWat: true });
    expect(errors.filter((e) => e.severity !== "warning")).toEqual([]);
    expect(wat).toBeDefined();
    expect(wat?.includes("literalKeyText")).toBe(false);
  });
  it("keeps the original loop under forced misses", async () => {
    const { wat, errors } = await compileAfterRpc(builder + choices, {
      ...runnerOptions(),
      emitWat: true,
      forcedMisses: { every: 1, first: 0 },
    });
    expect(errors.filter((e) => e.severity !== "warning")).toEqual([]);
    expect(wat?.includes("literalKeyText")).toBe(false);
  });
  for (const backend of ["wasmgc", "linear"] as const) {
    it(
      "agrees on forced misses on " + backend,
      async () => {
        await agreesWithNode(
          builder + choices,
          true,
          { ...runnerOptions(), ...laneOptions(backend), forcedMisses: { every: 1, first: 0 } },
          freshRealmOut,
        );
      },
      60000,
    );
    for (const [name, source] of Object.entries({
      choices,
      changes,
      ambiguous,
      "compact records without a table": `
        function Record(v){this.a=v;this.b=null;}
        function render(o){return names(o);}
        var out=render({a:true,b:true})+","+render(new Record(1));
      `,
      "proxy traps": `
        var events="";
        var obj={a:true,b:true};
        var p=new Proxy(obj,{
          ownKeys(){events+="K";return ["b","a"];},
          get(target,k){events+=k;return target[k];}
        });
        var out=names(obj)+","+names(p)+events;
      `,
      "mixed truth values": 'var out=names({a:"abc",i:NaN})+names({a:null,i:{}})+names({a:[],i:true});',
      "a primitive wrapper": 'var out=names("abc")+names({a:true,i:1})+names(null);',
      "a pair of UTF-16 units":
        builder.replace("names", "wide").replace('"|"', '"🌐"') + "var out=wide({a:1,i:1})+wide({a:0,i:1});",
      "embedded zero": builder.replace("names", "zero").replace('"|"', '"x\\0"') + "var out=zero({a:1,i:1});",
      "different separators and prefixes":
        other + prefix + choices + "out+=names(triple(1,1,1))+other(triple(1,1,1))+prefixed(triple(1,1,1));",
      "a live key":
        "var outKey;" +
        builder.replace("names", "last").replace("return text;", "outKey=key;return text;") +
        choices +
        "out+=last(triple(1,0,0))+outKey;",
      "empty and numeric names": 'var out=names({"":1,a:1})+","+names({b:true,1:true});',
    }))
      it(
        name + " on " + backend,
        async () =>
          agreesWithNode(builder + source, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut),
        60000,
      );
  }
});
