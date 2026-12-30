// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10523) Exercise actual constructor records through both standalone backends. The constructors
// are selected at run time, so neither the receiver nor the value of a later store is sealed.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const names = Array.from({ length: 128 }, (_, i) => "o.wide" + i + " = " + i + ";").join(" ");
const setup = `
var out = "";
function C(v) { this.x=1; this.y=2; this.id=v; }
function D(v) { this.x=3; this.y=4; this.id=v; }
var makers=[C,D];
function make(i) { return new (makers[i])(i); }
function write(o, key, v) { o[key] = v; }
function show(v) { out += (v === 0 ? 1/v : String(v)) + ";"; }
function read(o) { show(o.x); show(o.y); }
var a=make(0), b=make(1);
b.x=1.5;
read(a);read(b);
`;

const small = '"use strict";' + setup;
const program = `"use strict";
(function(o) { ${names} delete o.wide0; })({});
${setup}`;

const cases = [
  [
    "a hot loop reuses its reads until a callback or alias may have changed them",
    `
var calls=0;
function scan(o, n) {
  var sum = 0;
  for (var i = 0; i < n; i++) sum += o.x + o.y;
  return sum;
}
function change(o, n, callback) {
  var sum = 0;
  for (var i = 0; i < n; i++) {
    if (i===2) callback(o);
    sum += o.x + o.y;
  }
  return sum;
}
show(scan(a,8));
show(change(a,8,function(o){calls++;write(o,"y",1.25);}));
show(change(b,8,function(o){calls++;o.x="changed";}));
show(calls); show(scan(b,3)); show(scan(a,8));
`,
  ],
  [
    "a miss runs each getter once and a zero trip loop runs no getters",
    `
var trace="";
function sum(o,n) {var s=0; for(var i=0;i<n;i++)s+=o.x+o.y;return s;}
function twice(o){return o.x+o.x;}
Object.defineProperty(a,"x",{get:function(){trace+="x";this.y++;return this.y;}});
show(sum(a,0)); show(trace); show(sum(a,3)); show(twice(a)); show(trace);
Object.defineProperty(b,"y",{get:function(){trace+="y";throw 19;}});
try{sum(b,1);}catch(e){show(e);}
show(trace);
`,
  ],
  [
    "a later use of the original boxed value remains live after arithmetic",
    `
var conversions=0;
var token={valueOf:function(){conversions++;return 9;}};
function keep(o, f) {
  var old=o.x, y=o.y, total=old+y;
  f(o);
  show(old); show(y===token ? 'same object' : y); show(total); show(o.x);
}
keep(a,function(o){o.x="new";}); keep(b,function(o){o.y=11;});
write(b,"y",token);
keep(b,function(o){o.x=null;o.y=0;}); show(conversions);
`,
  ],
  [
    "mixed initializers sharing a filler keep their individual values",
    `
function Later(v){this.x=7;this.y=v;this.id=v;}
makers.push(Later);
for(var i=0;i<8;i++){
  var v=i%2===0 ? "moved" : 33;
  var item=new makers[2](v);
  read(item); show(item.y===v); read(make(i%2));
}
`,
  ],
  [
    "a live caller observes moves through a computed alias exactly once",
    `
var log = 0;
function watch(o, f) {
  var before = o.x;
  f(o);
  show(before); read(o); read(b);
}
watch(a, function (o) { write(o, "x", "changed" + ++log); });
watch(a, function (o) { o.x = -0; write(o, "y", -2147483648); });
show(log); show(Object.keys(a).join()); show(JSON.stringify(b)); show(JSON.stringify(a));
`,
  ],
  [
    "null, undefined, object identity, integer limits and numeric corner cases",
    `
var token = {};
var values = [1073741823,-1073741824,1073741824,-2147483647,0,-0,NaN,Infinity,-Infinity,null,undefined,token,false,"",1];
for (var i = 0; i < values.length; i++) {
  var o=make(i%2), v=values[i];
  o.x=v; o.y=v;
  show(Object.is(o.x,v)); show(Object.is(o.y,v));
  show("x" in o); show(o.hasOwnProperty("y")); read(b);
  write(o,"x",17); write(o,"y",18); read(o);
  show(Object.getOwnPropertyDescriptor(o,"x").value);
}
`,
  ],
  [
    "materialization, descriptors and inherited accessors",
    `
var count=0;
a.x="side"; write(a,"y",null);
show(Object.getOwnPropertyDescriptor(a,"x").value);
show(JSON.stringify(a)); for (var k in a) show(k);
delete a.x; show("x" in a);
Object.defineProperty(C.prototype,"x",{get:function(){count++;return this.y;},set:function(v){count++;this.y=v;}});
a.x=30; read(a); show(count);
Object.defineProperty(a,"y",{value:44,writable:false});
try { a.y="no"; } catch(e) { show(e.name); }
read(a); read(b);
`,
  ],
  [
    "a crafted NaN cannot forge a missing or moved field",
    `
var data = new DataView(new ArrayBuffer(8));
data.setUint32(0,0x7ff00000);
for(var lo of [0xdeadc01e,0xdeadc03e,0xdeadc0de]) {
  data.setUint32(4,lo);
  var o=make(0);
  o.x=data.getFloat64(0); show(Number.isNaN(o.x)); show("x" in o);
  o.x=33; show(o.x); read(b);
}
`,
  ],
] as const;

describe.each(["wasmgc", "linear"] as const)("#10523 expected fields on %s", (backend) => {
  const options = { ...runnerOptions(), ...laneOptions(backend) };
  it.each(cases)(
    "%s",
    async (_, body) => {
      await agreesWithNode(program + body, false, options, freshRealmOut);
    },
    120_000,
  );
  it("moves invariant checks before the loop and writes known integers straight into fresh records", async () => {
    const source =
      program +
      `
function scan(o,n) {var s=0; for(var i=0;i<n;i++)s+=o.x+o.y;return s;}
show(scan(a,30)); show(scan(b,30));`;
    const { wat, errors } = await compileAfterRpc(source, { ...options, emitWat: true });
    expect(errors.filter((e) => e.severity !== "warning")).toEqual([]);
    if (backend === "wasmgc") {
      const scan = watFunction(wat!, "scan");
      const loop = scan.indexOf("(loop");
      expect(loop).toBeGreaterThan(0);
      expect(scan.slice(0, loop)).toContain("struct.get");
      expect(scan.slice(0, loop)).toContain("f64.ne");
      const fill = watFunctionNames(wat!).find((n) => /^__fill_wide_record_\d+_\d+_\d+$/.test(n));
      expect(fill).toBeDefined();
      expect(watFunction(wat!, fill!)).toContain("i32 i32");
    }
    await agreesWithNode(source, false, options, freshRealmOut);
  }, 120_000);
  it("selects small receivers only for repeated numeric reads", async () => {
    const source =
      small +
      `
function add(o,n) {var s=0; for(var i=0;i<n;i++)s+=o.x+o.y;return s;}
show(add(a,30)); write(a, "y", "x"); show(add(a,3)); show(add(b,30));`;
    for (const [body, selected] of [
      [small, false],
      [source, true],
    ] as const) {
      const { wat, errors } = await compileAfterRpc(body, { ...options, emitWat: true });
      expect(errors.filter((e) => e.severity !== "warning")).toEqual([]);
      expect(watFunctionNames(wat!).includes("__write_moved_field")).toBe(selected);
    }
    await agreesWithNode(source, false, options, freshRealmOut);
  }, 120_000);
  it("observes a write through the external JS interface without affecting another instance", async () => {
    const source = `
class Pair {constructor(x){this.x=1; this.y=2; this.other=x;}}
class Second {constructor(y){this.x=3; this.y=4; this.other=y;}}
const makers=[Pair, Second];
function make(i) {return new (makers[i])(i);}
const buf=[make(0),make(1)];
buf[1].x=1.5;
export function write(i:number,key:string,value:any) {buf[i][key]=value;}
export function read(i:number,key:string) {return buf[i][key];}
export function sum(i:number,n:number) {const obj=buf[i];let s=0;for(let j=0;j<n;j++) s+=obj.x+obj.y; return s;}`;
    const result = await compile(source, {
      ir: true,
      ...laneOptions(backend),
      fileName: "target.ts",
      allowJs: true,
      skipSemanticDiagnostics: true,
      sourceMap: false,
      optimize: false,
      emitWat: true,
    });
    expect(result.errors.filter((e) => e.severity === "error")).toEqual([]);
    expect(watFunctionNames(result.wat!)).toContain("__write_moved_field");
    const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
    const api = wrapCompiledExports(result, instance) as Record<string, (...args: unknown[]) => unknown>;
    expect(api.sum!(0, 2)).toBe(6);
    api.write!(0, "x", "s");
    expect(api.sum!(0, 2)).toBe("0s2s2");
    expect(api.sum!(1, 2)).toBe(11);
    expect(api.read!(0, "x")).toBe("s");
    expect(api.read!(0, "y")).toBe(2);
    api.write!(0, "x", 7);
    expect(api.sum!(0, 2)).toBe(18);
  }, 120_000);
  it("uses the marker for both numeric representations and allocates the side table lazily", async () => {
    const { wat, errors } = await compileAfterRpc(program, { ...options, emitWat: true });
    expect(errors.filter((e) => e.severity !== "warning")).toEqual([]);
    const names = watFunctionNames(wat!);
    for (const kind of ["i32", "f64"]) {
      expect(names.some((name) => name.startsWith("__read_expected_" + kind + "_"))).toBe(true);
      expect(names.some((name) => name.startsWith("__write_expected_" + kind + "_"))).toBe(true);
    }
    if (backend === "wasmgc") {
      expect(watFunction(wat!, "__write_moved_field")).toContain("array.new_default");
      expect(watFunction(wat!, "__create_wide_record")).not.toContain("array.new_default");
    }
  }, 120_000);
});
