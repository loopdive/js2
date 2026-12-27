// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10051: `Object.defineProperty instanceof Function` is true in a program that replaces neither. */
import { describe, expect, it } from "vitest";
import { comparedWithNode } from "./helpers/functions-that-run.js";
import { compiled, keepsText, runs } from "./helpers/whole-program.js";

const IS_THERE = "Object.defineProperty instanceof Function";
const polyfill = (condition: string): string => `
  if (${condition}) Object.defineProperty = function (o, k, d) { o[k] = d.value; return "unused"; };
  if (Object.defineProperty({}, "a", { value: 1 }).a !== 1) throw 1;`;

/** Each runs `ran` where the test is false, because of what the program does before it. */
const OTHERWISE: readonly string[] = [
  `Object.defineProperty=1`,
  `delete Object.defineProperty`,
  `var k=["defineProperty"][0];Object[k]=undefined`,
  `var o=Object;o.defineProperty=null`,
  `Object.assign(Object,{defineProperty:0})`,
  `Object.setPrototypeOf(Object.defineProperty,null)`,
  `Object.setPrototypeOf(Object.defineProperty,{})`,
  `Object.defineProperty.__proto__=null`,
  `Reflect.setPrototypeOf(Object.defineProperty,Array.prototype)`,
  `[Object.defineProperty].forEach(f=>Object.setPrototypeOf(f,null))`,
  `Object.defineProperty(Function,Symbol.hasInstance,{value:()=>false})`,
  `Object.defineProperties(Function,{[Symbol.hasInstance]:{value:()=>false}})`,
  `Object.setPrototypeOf(Function,{[Symbol.hasInstance]:()=>false})`,
  `Function.__proto__={[Symbol.hasInstance]:()=>false}`,
  `Reflect.defineProperty(Function,Symbol.hasInstance,{get:()=>()=>0})`,
  `globalThis.Object={}`,
  `globalThis.Function=Array`,
  `Function=Array`,
  `Object={defineProperty:{}}`,
  `Object.defineProperty(globalThis,"Function",{value:Array})`,
  `var Function=Array`,
  `var Object={defineProperty:{}}`,
  `eval("Object"+".defineProperty=0")`,
  `(0,eval)("var Function"+"=Array")`,
];

describe("#10051 whether a function of the language is there", () => {
  it.each([
    `!(${IS_THERE})`,
    `!(${IS_THERE}) && Object.prototype.__defineGetter__ instanceof Function`,
    `!(Array.prototype.push instanceof Function)`,
  ])("drops what replaces it: %s", async (condition) => {
    const result = await compiled(polyfill(condition), "wasmgc");
    expect(keepsText(result, "wasmgc", "unused")).toBe(false);
    runs(result.binary);
  });

  it("keeps what an answer that it does not know can run", async () => {
    const result = await compiled(polyfill(`!(Object.defineProperty instanceof Object)`), "wasmgc");
    expect(keepsText(result, "wasmgc", "unused")).toBe(true);
    runs(result.binary);
  });

  it.each(OTHERWISE)("knows that it can be another: %s", async (change) => {
    for (const code of [
      `${change};if(!(${IS_THERE}))(()=>{ran()})()`,
      `var go=()=>{if(!(${IS_THERE}))(()=>{ran()})()};${change};go()`,
    ]) {
      const { wrong, calls } = await comparedWithNode(code);
      expect(wrong).toEqual([]);
      expect(calls).toBe(1);
    }
  });
});
