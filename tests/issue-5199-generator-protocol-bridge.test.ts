// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { wrapCompiledExports } from "../src/runtime.js";
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { instantiateWithRuntime } from "./equivalence/helpers.js";

const cases = [
  {
    name: "first-class generator factory exports its state through the closure ABI",
    source:
      "function* base(){yield 1;}export function test(){var factory=base;var gen=factory();return gen.next().value===1?1:0;}",
  },
  {
    name: "a captured native state survives a first-class factory call",
    source:
      "function* base(){yield 1;}export function test(){var gen=base();function* outer(){return yield* gen;}var factory=outer;return factory().next().value===1?1:0;}",
  },
  {
    name: "deleting native protocol shadows restores inherited methods",
    source:
      "function* base(){yield 1;}export function test(){var gen=base(),caught=0;gen.next=undefined;function* outer(){yield* gen;}try{outer().next();}catch(e){if(e instanceof TypeError)caught++;}delete gen.next;gen[Symbol.iterator]=undefined;try{outer().next();}catch(e){if(e instanceof TypeError)caught++;}delete gen[Symbol.iterator];return caught===2&&gen.next().value===1?1:0;}",
  },
  {
    name: "native string generators keep a valid protocol return wrapper",
    source:
      "function* base(){yield* 'ab';}export function test(){var gen=base();var first=gen.next(),second=gen.next(),done=gen.next();return first.value==='a'&&second.value==='b'&&done.done?1:0;}",
  },
];

describe("#5199 native generator protocol bridge", () => {
  for (const item of cases) {
    it(item.name, async () => {
      const result = await compile(item.source, { target: "standalone", skipSemanticDiagnostics: true });
      expect(result.success, JSON.stringify(result.errors)).toBe(true);
      expect(result.imports).toEqual([]);
      expect(WebAssembly.validate(result.binary!)).toBe(true);
      const { instance } = await WebAssembly.instantiate(result.binary!, result.importObject);
      expect((wrapCompiledExports(result, instance).test as () => number)()).toBe(1);
    });
  }

  it("keeps the original #439 host IteratorResult reads in the planned string-constant path", async () => {
    const result = await compile(`function* gen(): Generator<number> {
      yield 10;
      yield 20;
      yield 30;
    }
    export function test(): number {
      const it = gen();
      const r1 = it.next();
      const r2 = it.next();
      return r1.value + r2.value;
    }`);
    expect(result.success, JSON.stringify(result.errors)).toBe(true);
    expect(WebAssembly.validate(result.binary!)).toBe(true);
    expect(result.stringPool).toEqual(expect.arrayContaining(["value", "done"]));
    const instance = await instantiateWithRuntime(result);
    expect((instance.exports.test as () => number)()).toBe(30);
  });

  it("keeps the original #763 yield-as-IIFE-argument fixture runnable on the host lane", async () => {
    const result = await compile(`
      function *gen(): Generator<undefined, number, number> {
        return (function(arg: number): number {
          return arg + 1;
        }(yield));
      }
      export function test(): number {
        const iter = gen();
        iter.next();
        const result = iter.next(42);
        return result.done ? 1 : 0;
      }
    `);
    expect(result.success, JSON.stringify(result.errors)).toBe(true);
    expect(WebAssembly.validate(result.binary!)).toBe(true);
    const instance = await instantiateWithRuntime(result);
    expect((instance.exports.test as () => number)()).toBe(1);
  });

  it("keeps a rest-parameter generator producer runnable", async () => {
    // Rest parameters were outside the native generator candidate gate and this
    // control pinned the host-buffer producer path. (#6979 S7-f, #7010) That
    // path is retired: the producer must run without any `__gen_*` /
    // `__create_generator` import.
    const result = await compile(
      "export function test():number{function* legacy(...values:number[]){yield values[0];return 9;}const iterator:any=legacy(7);const first:any=iterator.next();const done:any=iterator.next();return first.value===7&&!first.done&&done.done&&done.value===9?1:0;}",
      { fileName: "issue-5199-legacy-producer.ts", target: "standalone", skipSemanticDiagnostics: true },
    );
    expect(result.success, JSON.stringify(result.errors)).toBe(true);
    expect(WebAssembly.validate(result.binary!)).toBe(true);
    expect(result.imports.filter((entry) => /^__gen_|^__create_(async_)?generator$/.test(entry.name))).toEqual([]);
    const instance = await instantiateWithRuntime(result);
    expect((instance.exports.test as () => number)()).toBe(1);
  });
});
