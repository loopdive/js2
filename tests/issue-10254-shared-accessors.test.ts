// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { calledIntrinsic, forEachBodyInstruction } from "../src/ir/core/node-questions.js";
import { subscribePreparedIrProgram } from "../src/ir/prepared-program/program-observation.js";
import {
  DISTINCT_RECORD_INITIALIZER,
  SHARED_RECORD_INITIALIZER,
} from "../src/shared/contracts/ordinary-record-layout.js";
import { compile, compileMulti, requiredPreparedAbortBodies } from "../src/test262/test262-prepared-entry.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";

const targets = ["standalone", "linear"] as const;
const keys = Array.from({ length: 144 }, (_, i) => (i ? `key${i}` : "alpha"));

async function load(text: string, target: (typeof targets)[number], mode?: "guarded" | "script") {
  const build = () => {
    if (mode === "script")
      return compile(text, { ...runnerOptions(), ...laneOptions(target === "linear" ? "linear" : "wasmgc") });
    const { files, entry } = typedEntryProgram(text, [{ name: "run", arity: 1 }]);
    return compileMulti(files, entry, {
      allowJs: true,
      target,
      guardKeys: mode === "guarded",
      emitWat: false,
      wholeProgram: { kind: "prepared-program-required", version: 1 },
    });
  };
  const counts = new Map<string, number>();
  const initializers = new Map<string, number>();
  const stop = subscribePreparedIrProgram(({ phase, program }) => {
    if (phase !== "prepared") return;
    for (const fn of program.ir.functions)
      forEachBodyInstruction(fn, (op) => {
        const symbol = calledIntrinsic(op);
        if (symbol === DISTINCT_RECORD_INITIALIZER || symbol === SHARED_RECORD_INITIALIZER)
          initializers.set(symbol, (initializers.get(symbol) ?? 0) + 1);
        if (op.kind !== "closure.new" || op.liftedFunc.binding.kind !== "unit") return;
        const id = op.liftedFunc.binding.unitId;
        counts.set(id, (counts.get(id) ?? 0) + 1);
      });
  });
  const result = await build().finally(stop);
  expect(result.success, result.errors.map((e) => e.message).join("\n")).toBe(true);
  expect(requiredPreparedAbortBodies(result)).toEqual([]);
  expect(counts.size).toBeGreaterThan(0);
  const mod = await WebAssembly.compile(result.binary as BufferSource);
  expect(WebAssembly.Module.imports(mod)).toEqual([]);
  const { exports } = await WebAssembly.instantiate(mod, {});
  const fns = exports as Record<string, (i?: number) => number>;
  if (mode === "script") expect(fns.__module_init).toBeTypeOf("function");
  fns.__module_init?.();
  return { run: fns.run!, shared: [...counts.values()].filter((n) => n > 1), initializers };
}

const entries = keys
  .map(
    (key) => `
  get ${key}(){try{return this.read("${key}")+offset;}finally{calls++;}}
  set ${key}(value){try{this.write("${key}",value+offset);}finally{calls++;}}
`,
  )
  .join("\n");

const source = `
let calls=0;
function build(offset){
  class Data {
    constructor(){this.values=Object.create(null);}
    read(k){return this.values[k];}
    write(k,v){this.values[k]=v;}
    ${entries}
    get odd(){try{return this.read("alpha")-offset;}finally{calls++;}}
    get alternate(){try{return this.read("alpha")+calls;}finally{calls++;}}
  }
  return Data;
}
const names=${JSON.stringify(keys)};
export function run(index){
  calls=0;
  const A=build(1),B=build(12);
  const a=new A(),b=new B();
  const key=names[index%names.length];
  const get=Object.getOwnPropertyDescriptor(A.prototype,key).get;
  const other=Object.getOwnPropertyDescriptor(A.prototype,names[(index+1)%names.length]).get;
  if(get===other || get===Object.getOwnPropertyDescriptor(B.prototype,key).get)return -1;
  if(get.name!=="get "+key || get.length!==0)return -2;
  a[key]=index;
  b[key]=index;
  const result=a[key]+b[key]+get.call(b);
  if(calls!==5)return -3;
  const bad={ read(k){throw k;} };
  try {get.call(bad);return -4;} catch(e){if(e!==key || calls!==6)return -5;}
  a.alpha=10;
  return result*100+a.odd+a.alternate;
}
`;

it.each(targets)(
  "shares large accessor groups with distinct receivers, captures, names and finally effects on %s",
  async (target) => {
    const { run, shared } = await load(source, target);
    expect(shared).toEqual([keys.length, keys.length]);
    const native = Function('"use strict";' + source.replace("export function run", "function run") + ";return run;")();
    for (let i = 0; i < keys.length; i++) {
      const expected = native(i);
      expect(expected).toBeGreaterThan(0);
      expect(run(i)).toBe(expected);
    }
  },
);

it.each(targets)(
  "leaves small groups separate and preserves differing global bindings and operations on %s",
  async (target) => {
    const text = `
const first = { mark(s){return "a"+s;} }, second = { mark(s){return "b"+s;} };
function make(label){
 let stamp=label;
 class C {
   get x(){ return first.mark("x")+stamp++; }
   get y(){ return first.mark("y")+stamp++; }
   get z(){ return first.mark("z")+stamp++; }
   get w(){ return second.mark("w")+stamp++; }
   get r(){ return first.mark("r")+stamp--; }
 }
 return new C();
}
export function run(index){
 const c=make(index), d=make(index+10);
 const bits=[c.x,d.y,c.z,c.w,c.r,c.y,d.z].join(",");
 return bits==="ax1,ay11,az2,bw3,ar4,ay3,az12"?1:0;
}`;
    const { run, shared } = await load(text, target);
    expect(shared).toEqual([]);
    expect(run(1)).toBe(1);
  },
);

it.each(targets)("keeps spelled built-in names distinct from computed keys with guardKeys on %s", async (target) => {
  const methods = ["from", "of", "isArray"];
  // The equal-sized built-in readers must not hide a later group of ordinary ones.
  const getters = [...methods, ...keys].map(
    (key, i) => `
    get x${i}(){
      try {
        if(!C) throw 1;
        const fn=C.${key};
        return typeof fn==="function"?fn:undefined;
      } finally {calls++;}
    }`,
  );
  const text = `
let calls=0;
function make(C){
  class T { ${getters.join("\n")} }
  return new T();
}
const methods=${JSON.stringify(methods)};
export function run(i){
  calls=0;
  const t=make(Array);
  for(let j=0;j<${getters.length};j++){
    const fn=t["x"+j];
    if(j<${methods.length}?typeof fn!=="function":fn!==undefined)return 0;
  }
  if(calls!==${getters.length})return -1;
  return Array[methods[i%3]]===undefined?1:2;
}`;
  const ordinary = await load(text, target);
  expect(ordinary.shared).toEqual([keys.length]);
  const guarded = await load(text, target, "guarded");
  expect(guarded.shared).toEqual([]);
  for (let i = 0; i < methods.length; i++) {
    expect(ordinary.run(i)).toBe(2);
    expect(guarded.run(i)).toBe(1);
  }
});

it.each(targets)("retains RegExp static accessors named only by getter bodies on %s", async (target) => {
  const members = keys.map(
    (key, i) => `
    get ${key}(){
      try {
        if(!C)throw 1;
        const v=C.${["$1", "$2", "lastMatch"][i % 3]};
        return v!==undefined?1:0;
      } finally {calls++;}
    }`,
  );
  const text = `
var calls=0;
function make(C){
  class T { ${members.join("\n")} }
  return new T();
}
var t=make(RegExp), total=0, names=${JSON.stringify(keys)};
for(var i=0;i<names.length;i++)total+=t[names[i]];
if(total!==names.length || calls!==names.length)throw 99;`;
  const { shared } = await load(text, target, "script");
  expect(shared).toEqual([]);
});

it.each(targets)("keeps literal keys even when fresh record slot selectors collide on %s", async (target) => {
  // aa and ai occupy the same first slot for either initializer.
  const members = Array.from({ length: 40 }, (_, i) => {
    const key = i % 2 ? "ai" : "aa";
    return `
    get x${i}(){this.${key}=1; this.b=2; this.c=3; if(this.c!==3)throw 7; return 7;}
    get y${i}(){this.${key}=this.b=this.diff=this.extra=this.c=3; if(this.c!==3)throw 7; return 7;}`;
  });
  const text = `
function make(){
  class T { ${members.join("\n")} }
  return new T();
}
var t=make(), total=0;
for(var i=0;i<40;i++)total+=t["x"+i]+t["y"+i];
if(total!==560 || t.aa!==3 || t.ai!==3)throw 99;`;
  const { shared, initializers } = await load(text, target, "script");
  expect(shared).toEqual([]);
  expect(initializers.get(DISTINCT_RECORD_INITIALIZER)).toBe(40);
  expect(initializers.get(SHARED_RECORD_INITIALIZER)).toBe(40);
});

it.each(targets)("preserves primitive accesses, built-in calls and read-only property errors on %s", async (target) => {
  const members = keys.map(
    (key, i) => `
    get ${key}(){
      if(n.${key}!==undefined || !delete n.${key})return "bad";
      return s.${i % 2 ? "slice" : "substring"}(-1);
    }
    set ${key}(value){
      try {
        if(!dest || typeof value!=="number")throw 1;
        dest.${key}=value+1;
      } finally {calls++;}
    }`,
  );
  const text = `
let calls=0;
function make(n,s,dest){
  class T { ${members.join("\n")} }
  return new T();
}
const names=${JSON.stringify(keys)};
export function run(i){
  const data={};
  for(const key of names)data[key]=i;
  const t=make(7,"abc",Object.freeze(data));
  calls=0;
  for(let j=0;j<names.length;j++){
    const key=names[j];
    if(t[key]!== (j%2?"c":"abc"))return -1;
    try {t[key]=i;return -2;} catch(e){if(!e.message.includes("'"+key+"'"))return -3;}
  }
  return calls;
}`;
  const { run, shared } = await load(text, target);
  expect(run(1)).toBe(keys.length);
  expect(shared).toContain(keys.length);
});
