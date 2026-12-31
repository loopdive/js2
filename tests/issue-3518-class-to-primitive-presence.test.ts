// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { createHash } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { compile } from "../src/index.js";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
afterEach(async () => {
  vi.restoreAllMocks();
  await setImmediate();
});

type Completion = { kind: "return"; value: number } | { kind: "throw"; name: string };
type NumericExports = Record<string, (seed?: number) => number>;
function nativeExports(source: string): NumericExports {
  const exports = {};
  const js = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.CommonJS },
  }).outputText;
  runInNewContext(js, { exports });
  return exports;
}
const observer = `
let observedValue=0;
export function observe(seed:number):number {
  try { observedValue=run(seed);return 1; }
  catch(error) { if(error instanceof TypeError)return 2;throw error; }
}
export function observation():number { return observedValue; }
`;
function completion(exports: NumericExports): Completion {
  const kind = exports.observe!(7);
  if (kind === 1) return { kind: "return", value: exports.observation!() };
  if (kind === 2) return { kind: "throw", name: "TypeError" };
  throw new Error(`unrecognized class completion ${kind}`);
}
async function execute(body: string) {
  const source = `export function run(seed:number):number { ${body} }`;
  let expected: Completion;
  try {
    expected = { kind: "return", value: nativeExports(source).run!(7) };
  } catch (error) {
    expected = { kind: "throw", name: String((error as Error).name) };
  }
  expect(completion(nativeExports(source + observer))).toEqual(expected);
  const result = await compile(source + observer, { target: "standalone", emitWat: true });
  expect(result.success, JSON.stringify(result.errors)).toBe(true);
  expect(WebAssembly.validate(result.binary)).toBe(true);
  const module = new WebAssembly.Module(result.binary);
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  const actual = completion(new WebAssembly.Instance(module, {}).exports as NumericExports);
  console.info("class primitive completion", JSON.stringify({ sourceSha256: sha(source), expected, actual }));
  expect(actual).toEqual(expected);
  return result;
}

const cases: [string, string][] = [
  [
    "real null returns without the fallback call",
    `
    const x:any={};let first=0;let second=0;
    x.valueOf=function():any{first++;return null;};
    x.toString=function():any{second++;return "wrong";};
    return x*seed===0 && first===1 && second===0 ? 1:0;`,
  ],
  [
    "canonical undefined returns without the fallback call",
    `
    const x:any={};let first=0;let second=0;
    x.valueOf=function():any{first++;return undefined;};
    x.toString=function():any{second++;return "wrong";};
    const v=x*seed;return v!==v && first===1 && second===0 ? 1:0;`,
  ],
  [
    "a completed void method returns undefined",
    `
    const x:any={};let first=0;let second=0;
    x.valueOf=function():void{first++;};
    x.toString=function():any{second++;return "wrong";};
    const v=x*seed;return v!==v && first===1 && second===0 ? 1:0;`,
  ],
  [
    "a missing first method advances to the second",
    `
    const x:any={};let calls=0;x.toString=function():any{calls++;return "13";};
    return x*seed+calls;`,
  ],
  [
    "a null method field is skipped instead of called",
    `
    const x:any={};let calls=0;x.valueOf=function():any{return 99;};x.valueOf=null;
    x.toString=function():any{calls++;return "13";};return x*seed+calls;`,
  ],
  [
    "an undefined method field is skipped instead of called",
    `
    const x:any={};let calls=0;x.valueOf=function():any{return 99;};x.valueOf=undefined;
    x.toString=function():any{calls++;return "13";};return x*seed+calls;`,
  ],
  [
    "a numeric noncallable field is skipped",
    `
    const x:any={};let calls=0;x.valueOf=42;
    x.toString=function():any{calls++;return "13";};return x*seed+calls;`,
  ],
  [
    "an object return advances exactly once",
    `
    const x:any={};let first=0;let second=0;
    x.valueOf=function():any{first++;return {};};
    x.toString=function():any{second++;return "13";};
    return x*seed+first*10+second;`,
  ],
  [
    "two object returns still throw TypeError",
    `
    const x:any={};x.valueOf=function():any{return {};};
    x.toString=function():any{return {};};return x*seed;`,
  ],
  [
    "a nested no-match cannot overwrite the outer matched null",
    `
    const x:any={};let first=0;let second=0;let innerCalls=0;
    x.valueOf=function():any{first++;const inner:any={pad:seed};
      const value=inner*seed;if(value!==value)innerCalls++;return null;};
    x.toString=function():any{second++;return "wrong";};
    return x*seed===0 && first===1 && second===0 && innerCalls===1 ? 1:0;`,
  ],
  [
    "the original receiver is visible once inside the method",
    `
    const x:any={};let calls=0;let receivers=0;
    x.valueOf=function():any{calls++;if(this===x)receivers++;return null;};
    x.toString=function():any{throw new Error("unexpected fallback");};
    return x*seed===0 && calls===1 && receivers===1 ? 1:0;`,
  ],
  [
    "throwing the caller's exact object stays abrupt",
    `
    const x:any={};const token:any={id:seed};let calls=0;let fallback=0;
    x.valueOf=function():any{calls++;throw token;};
    x.toString=function():any{fallback++;return "wrong";};
    try { const value=x*seed;return value; }
    catch(error) { return error===token && calls===1 && fallback===0 ? 1:0; }`,
  ],
];

describe("nominal method completion preserves presence separately from value", () => {
  it.each(cases)("%s", async (_name, body) => {
    await execute(body);
  });
});
