// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { wrapCompiledExports } from "../src/runtime.js";
import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
import { setImmediate } from "node:timers/promises";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { compile } from "../src/index.js";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
afterEach(async () => {
  vi.restoreAllMocks();
  await setImmediate();
});

type Completion = { kind: "return"; value: number } | { kind: "throw"; name: string };
function nativeExports(source: string): Record<string, (seed?: number) => number> {
  const exports = {};
  const js = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.CommonJS },
  }).outputText;
  runInNewContext(js, { exports });
  return exports;
}
const observer = `
let __wrapper_value=0;
export function __wrapper_observe(seed:number):number {
  try { __wrapper_value=run(seed); return 1; }
  catch(error) { if(error instanceof TypeError) return 2; throw error; }
}
export function __wrapper_result():number { return __wrapper_value; }
`;
function completion(exports: Record<string, (seed?: number) => number>): Completion {
  const kind = exports.__wrapper_observe!(7);
  if (kind === 1) return { kind: "return", value: exports.__wrapper_result!() };
  if (kind === 2) return { kind: "throw", name: "TypeError" };
  throw new Error(`unrecognized wrapper completion ${kind}`);
}
async function execute(body: string) {
  const source = `export function run(seed:number):number { ${body} }`;
  let native: Completion;
  try {
    native = { kind: "return", value: nativeExports(source).run!(7) };
  } catch (error) {
    native = { kind: "throw", name: String((error as Error).name) };
  }
  expect(completion(nativeExports(source + observer))).toEqual(native);
  const result = await compile(source + observer, {
    target: "standalone",
    fileName: "to-primitive-wrapper-forward.ts",
    emitWat: true,
  });
  expect(result.success, JSON.stringify(result.errors)).toBe(true);
  expect(WebAssembly.validate(result.binary)).toBe(true);
  const module = new WebAssembly.Module(result.binary);
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  const instance = new WebAssembly.Instance(module, result.importObject);
  const actual = completion(wrapCompiledExports(result, instance) as Record<string, (seed?: number) => number>);
  console.info("ToPrimitive wrapper completion", JSON.stringify({ sourceSha256: sha(source), native, actual }));
  expect(actual).toEqual(native);
  return result;
}

const cases: [string, string][] = [
  [
    "late dynamic TypedArray demand remains a real positive requirement",
    `
    function primitive(x:any):number{return Number(x);}
    function erased(x:any):any{return x;}
    const w:any=new Number(seed);const n=primitive(w);
    const a=new Float64Array(erased([2,3]));return n+a[0]+a.length;`,
  ],
  [
    "String default order: intrinsic valueOf precedes an own toString",
    `
    const w:any=new String("7");let calls=0;
    w.toString=function():any{calls++;return "99";};
    return Number(w)*100+calls;`,
  ],
  [
    "String string order: intrinsic toString precedes an own valueOf",
    `
    const w:any=new String("xy");let calls=0;
    w.valueOf=function():any{calls++;return "own";};
    return (String(w)==="xy"?100:0)+calls;`,
  ],
  [
    "Number default order calls own valueOf once",
    `
    const w:any=new Number(seed);let calls=0;
    w.valueOf=function():any{calls++;return seed+2;};
    return Number(w)*100+calls;`,
  ],
  [
    "Number intrinsic toString converts the slot after object-returning valueOf",
    `
    const w:any=new Number(seed);let calls=0;
    w.valueOf=function():any{calls++;return {};};
    return Number(w)*100+calls;`,
  ],
  [
    "Number string order falls through object-returning toString to intrinsic valueOf",
    `
    const w:any=new Number(seed);let calls=0;
    w.toString=function():any{calls++;return {};};
    return (String(w)==="7"?100:0)+calls;`,
  ],
  [
    "Boolean intrinsic string result remains a string",
    `
    const w:any=new Boolean(true);let calls=0;
    w.valueOf=function():any{calls++;return {};};
    const n=Number(w);return (n!==n?100:0)+calls;`,
  ],
  [
    "String first method object result reaches its intrinsic second method",
    `
    const w:any=new String("7");let calls=0;
    w.valueOf=function():any{calls++;return {};};return Number(w)*100+calls;`,
  ],
  [
    "two object-returning Number overrides throw TypeError",
    `
    const w:any=new Number(seed);w.valueOf=function():any{return {};};
    w.toString=function():any{return {};};return Number(w);`,
  ],
  [
    "two object-returning String overrides throw TypeError",
    `
    const w:any=new String("xy");w.valueOf=function():any{return {};};
    w.toString=function():any{return {};};return String(w).length;`,
  ],
  [
    "null valueOf shadows the intrinsic",
    `
    const w:any=new Number(seed);let calls=0;w.valueOf=null;
    w.toString=function():any{calls++;return "13";};return Number(w)*100+calls;`,
  ],
  [
    "undefined valueOf shadows the intrinsic",
    `
    const w:any=new Number(seed);let calls=0;w.valueOf=undefined;
    w.toString=function():any{calls++;return "13";};return Number(w)*100+calls;`,
  ],
  [
    "noncallable valueOf shadows the intrinsic",
    `
    const w:any=new Number(seed);let calls=0;w.valueOf=42;
    w.toString=function():any{calls++;return "13";};return Number(w)*100+calls;`,
  ],
  [
    "null toString advances to own valueOf",
    `
    const w:any=new Number(seed);let calls=0;w.toString=null;
    w.valueOf=function():any{calls++;return 13;};return (String(w)==="13"?100:0)+calls;`,
  ],
  [
    "undefined toString advances to own valueOf",
    `
    const w:any=new Number(seed);let calls=0;w.toString=undefined;
    w.valueOf=function():any{calls++;return 13;};return (String(w)==="13"?100:0)+calls;`,
  ],
  [
    "inherited valueOf receives the original wrapper",
    `
    const w:any=new Number(seed);let calls=0;let receiver=0;const p:any={};
    p.valueOf=function():any{calls++;if(this===w)receiver++;return 13;};
    Object.setPrototypeOf(w,p);return Number(w)*100+calls*10+receiver;`,
  ],
  [
    "replaced prototype does not retain the old Number intrinsic",
    `
    const w:any=new Number(seed);let calls=0;const p:any={};
    p.toString=function():any{calls++;return "13";};
    Object.setPrototypeOf(w,p);return Number(w)*100+calls;`,
  ],
  [
    "inherited toString getter and method each see original receiver once",
    `
    const w:any=new Number(seed);let gets=0;let calls=0;let receivers=0;const p:any={};
    Object.defineProperty(p,"toString",{get:function():any{
      gets++;if(this===w)receivers++;return function():any{calls++;if(this===w)receivers++;return "13";};
    }});Object.setPrototypeOf(w,p);
    return (String(w)==="13"?1000:0)+gets*100+calls*10+receivers;`,
  ],
  [
    "own getter deletes itself and returns undefined without reviving intrinsic",
    `
    const w:any=new Number(seed);let gets=0;let calls=0;
    Object.defineProperty(w,"toString",{configurable:true,get:function():any{gets++;delete w.toString;return undefined;}});
    w.valueOf=function():any{calls++;return 13;};
    return (String(w)==="13"?1000:0)+gets*10+calls;`,
  ],
  [
    "inherited getter deletes itself and returns undefined without object fallback",
    `
    const w:any=new Number(seed);const p:any={};let gets=0;let calls=0;
    Object.defineProperty(p,"toString",{configurable:true,get:function():any{gets++;delete p.toString;return undefined;}});
    w.valueOf=function():any{calls++;return 13;};Object.setPrototypeOf(w,p);
    return (String(w)==="13"?1000:0)+gets*10+calls;`,
  ],
  [
    "companion getter deletion retains pre-Get presence",
    `
    const w:any=new Number(seed);let gets=0;let calls=0;
    Object.defineProperty(Number.prototype,"toString",{configurable:true,get:function():any{
      gets++;delete (Number.prototype as any).toString;return undefined;
    }});w.valueOf=function():any{calls++;return 13;};
    return (String(w)==="13"?1000:0)+gets*10+calls;`,
  ],
  [
    "throwing getter preserves thrown identity and prevents later method",
    `
    const w:any=new Number(seed);let gets=0;let calls=0;const abrupt:any={seed};
    Object.defineProperty(w,"valueOf",{get:function():any{gets++;throw abrupt;}});
    w.toString=function():any{calls++;return "13";};
    try {Number(w);return 0;}catch(e:any){return (e===abrupt?100:0)+gets*10+calls;}`,
  ],
  [
    "an explicit null prototype does not synthesize wrapper intrinsics",
    `
    const w:any=new Number(seed);Object.setPrototypeOf(w,null);return Number(w);`,
  ],
];
describe("ToPrimitive forward wrapper completion through the real compiler", () => {
  it.each(cases)("%s", async (_name, source) => {
    await execute(source);
  });
  // #8896 gap: a Proxy as the prototype of a wrapper is refused when the program gets there.
  it.fails("a Proxy as the prototype sees no `has`", async () => {
    await execute(`
    let has=0;const target:any={};target.valueOf=function():any{return seed;};
    const p:any=new Proxy(target,{has:function(_t:any,_k:any):boolean{has++;throw new TypeError("unexpected has");}});
    const w:any=new Number(seed);Object.setPrototypeOf(w,p);return Number(w)*100+has;`);
  });
});
