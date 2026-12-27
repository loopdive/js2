// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { ts } from "../src/ts-api.js";
import { prototypesArePristine } from "../src/ir/realm/pristine-prototypes.js";
import { typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { expected, runProgram } from "./helpers/prepared-program-answers.js";

function pristine(text: string) {
  const file = ts.createSourceFile("input.js", text, ts.ScriptTarget.Latest, true);
  return prototypesArePristine("String", [file], () => false);
}

describe("computed reads and string method resolution", () => {
  it.each([
    "if(x[k]) f();",
    "return !x[k];",
    "return (x[k]) && y;",
    "return x[k] ? a : b;",
    "var i; for(i=0;i<n;i++) f(x[i]);",
    "var i; f(x[i]); i=1;",
    "var i=2; i--; f(x[i]);",
    "var i; for(i=0;i<n;i++) if (x[i]) f(x[i]); for(var k in x) x[k] && f(k);",
  ])("keeps the proof with %s", (source) => expect(pristine("function run(x){" + source + "}")).toBe(true));
  it.each([
    "return x[k];",
    "return x[k] || y;",
    "return x[k] ?? y;",
    "return x[k]();",
    "const C=class {static {var i=0;}}; return x[i];",
    "if (x[y[k]()]) f();",
    "if (x[y[k]]) f();",
    "return x[k].a;",
    "return y && x[k];",
    "return (x[k] && y[k]).a;",
    "if(x[k]) x[k].trim = f;",
    "var i; i=y; f(x[i]);",
    "var i=0; i+=y; f(x[i]);",
    "var i; for(i in y) f(x[i]);",
    "var i; for(i of y) f(x[i]);",
    "var i; [i]=y; f(x[i]);",
    "var i; ({i}=y); f(x[i]);",
    "var i; function set(){i=y} f(x[i]);",
    "var i; if(y){function i(){}} f(x[i]);",
    "var i; i=0; { let i=y; f(x[i]); }",
    "var x; x=0; f(y[x]);",
    "var arguments; arguments=0; f(x[arguments]);",
    "var i; i=0; eval(s); f(x[i]);",
  ])("declines the proof with %s", (source) => expect(pristine("function run(x){" + source + "}")).toBe(false));
  it("rejects a global and a parameter initializer before the local exists", () => {
    expect(pristine("var i=0;f(x[i]);")).toBe(false);
    expect(pristine("function f(a=x[i]){var i=0;}")).toBe(false);
  });
});
it.each([
  ["function f(o,k){if(o[k]) return 1}", true],
  ["var i; Array.prototype[0]=42;", false],
  ["Array.prototype.push=function(){};", false],
  ["function f(o,k){o[k].push=fn;}", false],
])("checks Array.prototype with %s", (source, want) => {
  const file = ts.createSourceFile("array.js", source, ts.ScriptTarget.Latest, true);
  expect(prototypesArePristine("Array", [file], () => false)).toBe(want);
});

const cases = [
  [
    "a key with effects",
    `export function run(){
 let calls=0;function key(){calls++;return "a"}
 const obj={a:1};return (obj[key()] && "ab".charCodeAt(1))+calls;
 }`,
  ],
  [
    "an inherited element",
    `export function run(){
 var i; i=0; Array.prototype[0]=7; const words=[]; return words[i];
 }`,
  ],
  [
    "a replaced push",
    `export function run(){
 const x={a:1}; var k="a"; Array.prototype.push=function(){return 42}; return x[k] && [].push(1);
 }`,
  ],
  [
    "computed getters",
    `export function run(){
 let count=0; const obj={get a(){count++;return true}};
 let sum=0; for(var k in obj) obj[k] && (sum+="𝕊".charCodeAt(1));
 return sum+count;
 }`,
  ],
  [
    "numeric keys",
    `function sum(words){var j,s=0;for(j=0;j<words.length;j++){let v=words[j];for(var i=0;i<v.length;i++)s+=v.charCodeAt(i)}return s}
 export function run(){return sum(["a","𝕊","λ",""])}`,
  ],
  [
    "a changed method",
    `export function run(){
 var i; i=0; const x=["ab"]; const a=x[i].charCodeAt(0);
 String.prototype.charCodeAt=function(){return 42};
 return a+x[i].charCodeAt(1);
 }`,
  ],
] as const;
describe.each(["standalone", "linear"] as const)("computed keys on %s", (target) => {
  it.each([false, true])(
    "selects direct calls only with intact methods (replacement %s)",
    async (replaced) => {
      const source = `export function run(){
      ${replaced ? "String.prototype.charCodeAt=function(){return 42};" : ""}
      var i; var a=["ab","c"],s=0;for(i=0;i<2;i++)s+=a[i].charCodeAt(0);return s
    }`;
      const { values, binary } = await runProgram(typedEntryProgram(source, [{ name: "run", arity: 0 }]), ["run"], {
        target,
        preserveNames: true,
      });
      expect(values).toEqual([expected(source)]);
      expect(binary.includes("__same_read_builtin")).toBe(replaced);
    },
    60000,
  );
  it.each(cases)(
    "%s",
    async (_, source) => {
      const { values } = await runProgram(typedEntryProgram(source, [{ name: "run", arity: 0 }]), ["run"], { target });
      expect(values).toEqual([expected(source)]);
    },
    60000,
  );
});
