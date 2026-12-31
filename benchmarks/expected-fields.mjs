// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10523) node --import tsx benchmarks/expected-fields.mjs [path/to/control/compiler.mjs]
// Keep checks outside the timed loop. The constructors and the key of a later store
// are dynamic. Each process starts over, including the one with a moved field.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmdirSync, statSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { buildNativeBenchmark, runNativeBenchmark } from "../src/benchmarks/native-program.ts";

const source = `"use strict";

function C(v) { this.x=1; this.y=2; this.id=v; }
function D(v) { this.x=3; this.y=4; this.id=v; }
var makers=[C,D];
function make(i) { return new (makers[i])(i); }
function write(o, key, v) { o[key] = v; }
var buf=[];
for(var i=0;i<64;i++){ var item=make(i%2);item.x=1.5;buf.push(item); }
function change(o) {write(o,"y", "x");}
function check(o, other) {
  var before=o.y;change(o);
  if(before!==2 || o.y!=="x" || other.y!==4 || o.x!==1)throw 1;
  write(o,"y", -2147483648);
  if(o.y!==-2147483648)throw 2;
  o.x="moved"; if(o.x!=="moved")throw 3;
  o.x=-0; if(1/o.x!==-Infinity)throw 4;
  o.y=null; if(o.y!==null||!("y" in o))throw 5;
  if(Object.getOwnPropertyDescriptor(o,"x").value!==0)throw 6;
  delete o.x; if("x" in o)throw 7;
}
check(make(0),make(1));
function scan(o,n) {
 var sum=0;
 for(var i=0;i<n;i++) sum += o.x+o.y;
 return sum;
}
export function run(n: number): number {
 if(n===0)return scan(buf[0],65536);
 if(n===77) {change(buf[0]);write(buf[0],"y",1.25);return scan(buf[0],65536);}
  var sum=0;
  if(n<0){write(buf[0],"y",1.25);n=-n;}
  for(var i=0;i<n;i++) {
   var o=buf[i&63];
   sum+=o.x+o.y;
  }
  return sum;
}`;
const cases = [
  ["stable", 0, 229376],
  ["rotate", 65536, 294912],
  ["moved", -65536, 294144],
];

async function build(compiler, output) {
  const start = performance.now();
  const result = await compiler.compile(source, {
    wholeProgram: { kind: "prepared-program-required", version: 1 },
    target: "linear",
    backend: "linear",
    laneWidth: "open",
    fileName: "target.ts",
    allowJs: true,
    skipSemanticDiagnostics: true,
    sourceMap: false,
    optimize: false,
    emitWat: false,
  });
  const wasm = performance.now();
  assert.ok(result.success, JSON.stringify(result.errors.slice(0, 3)));
  buildNativeBenchmark(result.binary, output, { entry: "run", takesNumber: true });
  const native = performance.now();
  return {
    compileMs: wasm - start,
    nativeMs: native - wasm,
    wasmBytes: result.binary.length,
    nativeBytes: statSync(output).size,
  };
}

function measure(output, argument, expected) {
  const start = performance.now();
  const { result, sampleResult, us, samplesUs } = runNativeBenchmark(output, {
    argument,
    warmup: 30,
    samples: 21,
    sampleUs: 1350,
  });
  const wallMs = performance.now() - start;
  assert.equal(Number(result), expected);
  assert.equal(Number(sampleResult), expected);
  return { wallMs, firstUs: us, warmUs: samplesUs.toSorted((a, b) => a - b)[10] };
}

const directory = mkdtempSync(join(tmpdir(), "js2-fields-"));
const builds = [["candidate", new URL("../src/test262/test262-prepared-entry.ts", import.meta.url)]];
if (process.argv[2]) builds.unshift(["base", pathToFileURL(resolve(process.argv[2]))]);
const report = { compiler: {}, samples: [] };
try {
  for (const [name, entry] of builds)
    report.compiler[name] = await build(await import(entry.href), join(directory, name));
  for (const [mode, argument, expected] of cases) {
    for (let i = 0; i < 20; i++) {
      const group = { mode };
      for (const [name] of i % 2 ? builds.toReversed() : builds)
        group[name] = measure(join(directory, name), argument, expected);
      report.samples.push(group);
    }
  }
  console.log(JSON.stringify(report));
} finally {
  for (const [name] of builds) {
    const file = join(directory, name);
    if (existsSync(file)) unlinkSync(file);
  }
  rmdirSync(directory);
}
