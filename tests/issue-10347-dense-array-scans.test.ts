// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { runProgram } from "./helpers/prepared-program-answers.js";
import { finalIr } from "../scripts/annotate-ir.mts";
import { functionContents } from "../src/ir/analysis/function-contents.js";
import { withForcedMisses } from "../src/shared/contracts/forced-misses.js";
import { type Backend, buildNumberProgram, expectedNumber } from "./helpers/number-programs.js";

const counter = String.raw`function count(input){
 let hits=0;
 for(let j=0;j<input.length;++j){
   if(input[j]===";" || ":"===input[j] || input[j]==="\ud83d" || input[j]===";") hits++;
 }
 return hits;
}`;
const table = String.raw`const rows=["😀:;", ["😀",":",";;"], [";","\ud83d"], ""];`;
const measured =
  counter +
  table +
  `
let visits=0;
function key(i){visits++;return i;}
function check(i) {
  try {return count(rows[+key(i)]);}
  catch(e){return e.name==="TypeError" ? 7 : 100;}
}
export function run(){
 let n=0;
 for(let i=-1;i<=4;i++) n=n*10+check(i);
 return n+check(-0)+check(0.5)+check(NaN)+check(Infinity)+check(4294967296)+10000000*visits;
}`;

const writable =
  counter +
  `
const rows=[[";","x"],["x",":"],"😀"];
const selected=rows[1];
function write(value){
 rows[0][0]=value;
 rows[0][1]=value;
 selected[1]=value;
}
function set(row,key,value){row[key]=value;}
function replace(value){set(rows[0],0,value);}
function read(){
 let n=0;
 for(let i=0;i<3;i++)n=n*10+count(rows[i]);
 return n;
}
function fail(){throw 1;}
function interrupted(){rows[0][0]=fail();}
export function run(){
 const first=read();
 write(";");
 replace("no");
 const second=read();
 replace(":");
 try{interrupted();}catch(e){}
 const third=read();
 write("xx");
 write("xx");
 return first*1000000000+second*1000000+third*1000+read();
}`;

const outside =
  counter +
  `
const rows=[["x"],[";",":"]];
export function run(){
 rows[0][3]=";";
 let n=0;
 for(let i=0;i<2;i++)n=n*10+count(rows[i]);
 return n;
}`;

const discarded =
  counter +
  `
const rows=[["x"],[";",":"]];
const alias=rows[1];
function alter(a,v){a[0]=v;return a;}
export function run(){
 alter(alias,"x");
 let n=0;
 for(let i=0;i<2;i++)n=n*10+count(rows[i]);
 return n;
}`;

const escaped = discarded.replace('alter(alias,"x");', 'alter(alias,"x")[1]="x";');
const computed = discarded.replace("return a;", 'return a[1]="x";');

const twoCalls =
  counter +
  `
const rows=[[";","x"],[";",":"]];
function change(a,i,v){a[i]=v;}
export function run(){
 change(rows[0],0,"x");
 change(rows[1],1,"x");
 let n=0;
 for(let i=0;i<2;i++)n=n*10+count(rows[i]);
 return n;
}`;
const changed =
  counter +
  table +
  `
const alias=rows[1];
export function run(){
 const first=count(rows[1]);
 alias[1]="x";alias[2]="";
 const before=count(rows[1]);
 rows[1]=[";",";",":",";"];
 return first*100+before*10+count(rows[1]);
}`;

const inherited =
  counter +
  `
const rows=[[";"],[";",";"]];
function read(){this[0]=[":",";"];return [";"];}
export function run(){
 Object.defineProperty(Array.prototype, 17,{configurable:true,get:read});
 const first=count(rows[17]);
 delete Array.prototype[17];
 return first*10+count(rows[0]);
}`;

const changedCount =
  counter.replace("hits++;", "{calls++;hits++;}") +
  table +
  `
let calls=0;
export function run(){return count(rows[0])+10*calls;}`;

function columns(source: string, backend: Backend, owner = "") {
  const { ir } = finalIr("scans.js", source, backend);
  return ir.functions
    .filter((fn) => fn.name.startsWith(owner))
    .flatMap((fn) => functionContents(fn).ofKind("buffer.get"))
    .filter((i) => i.buffer.id.endsWith(":column:scan"))
    .map((i) => i.buffer.contents);
}

describe.each<Backend>(["wasmgc", "linear"])("#10347 dense array scans on %s", (backend) => {
  it("projects private rows and keeps one ordinary path for misses", () => {
    expect(columns(measured, backend)).toContainEqual([3, 1, 2, 0]);
    expect(withForcedMisses({ every: 1, first: 0 }, () => columns(measured, backend))).toEqual([]);
  });
  it("maintains counts across repeated writes, exceptions and separate activations", async () => {
    expect(columns(writable, backend, "read")).toContainEqual([1, 1, 1]);
    expect(withForcedMisses({ every: 1, first: 0 }, () => columns(writable, backend, "read"))).toEqual([]);
    const program = await buildNumberProgram(writable, backend);
    expect(program.value).toBe(expectedNumber(writable));
    expect(program.run()).toBe(
      expectedNumber(writable.replace("const first=read();", "write('xx');const first=read();")),
    );
  }, 90000);

  it("runs the ordinary path for mutable rows on forced misses", async () => {
    const target = backend === "wasmgc" ? "standalone" : "linear";
    const source = typedEntryProgram(writable, [{ name: "run", arity: 0 }]);
    const result = await runProgram(source, ["run"], { target, forcedMisses: { every: 1, first: 0 } });
    expect(result.values).toEqual([expectedNumber(writable)]);
  }, 90000);

  it("keeps the count when the only caller discards the returned row", async () => {
    expect(columns(discarded, backend, "run")).toContainEqual([0, 2]);
    expect((await buildNumberProgram(discarded, backend)).value).toBe(expectedNumber(discarded));
  }, 90000);

  it.each([
    ["numeric keys run once on hits and misses", measured],
    ["aliases and writes keep ordinary reads", changed],
    ["length-changing stores keep ordinary reads", outside],
    ["a write through a returned row escapes", escaped],
    ["a discarded expression can still change another cell", computed],
    ["a writer with multiple callers keeps ordinary reads", twoCalls],
    ["an inherited getter can rewrite the private table", inherited],
    ["side effects in the counter stay observable", changedCount],
  ] as const)(
    "%s",
    async (_, source) => {
      if (source !== measured) expect(columns(source, backend)).toEqual([]);
      expect((await buildNumberProgram(source, backend)).value).toBe(expectedNumber(source));
    },
    90000,
  );
});
