// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9910: a written result is a hint. js2's own flow says what the functions of a TypeScript file return. */
import { describe, expect, it } from "vitest";
import { compile, compileMulti } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";

type Api = Record<string, (...args: unknown[]) => unknown>;

async function load(source: string | Record<string, string>, target: "standalone" | "linear", hostBridge?: "off") {
  const options = { ir: true, target, hostBridge, fileName: "main.ts" };
  const result = await (typeof source === "string"
    ? compile(source, options)
    : compileMulti(source, "./main.ts", options));
  expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
  return {
    api: wrapCompiledExports(result, instance) as Api,
    bytes: result.binary.length,
    warnings: result.errors.map(({ message }) => message),
  };
}

describe.each(["standalone", "linear"] as const)("#9910 exports of TypeScript files (%s)", (target) => {
  it("return what they return, not what is written", { timeout: 120_000 }, async () => {
    const { api } = await load(
      `const list = [1]; const pass = (x: number): number => x;
       export function cast(): number { return "abc" as any; }
       export function parsed(): number { return JSON.parse('"abc"'); }
       export function through(): number { return pass(JSON.parse('"abc"')); }
       export function ignored(): number {
         // @ts-ignore
         return "abc"; }
       export function overloaded(x: number): number;
       export function overloaded(x: any): any { return "w" + x; }
       export function past(): number { return list[4]; }
       export const variable: number = () => 5;
       export const push: () => void = () => list.push(2);`,
      target,
    );
    expect(["cast", "parsed", "through", "ignored"].map((name) => api[name]!())).toEqual(Array(4).fill("abc"));
    expect([api.overloaded!(2), api.past!(), api.variable!(), api.push!()]).toEqual(["w2", undefined, 5, 2]);
  });

  it("need no value bridge where only numbers cross", { timeout: 120_000 }, async () => {
    const { api, bytes } = await load(
      `export function five(): number { return 5; }
       export const next: (x: number) => number = (x) => x + 1;
       export function fib(n: number): number { return n < 2 ? n : fib(n - 1) + fib(n - 2); }
       export function clamp(x: number, most: number) { if (x > most) x = most; return x; }`,
      target,
    );
    expect([api.five!(), api.next!(1), api.fib!(15), api.clamp!(9, 4)]).toEqual([5, 2, 610, 4]);
    expect(bytes).toBeLessThan(100_000);
  });
  it("that hold one of several functions return what that one does", { timeout: 120_000 }, async () => {
    const { api } = await load(
      `const list = [1];
       function keep(x: number): number { return x; }
       function name(x: number): any { return "s" + x; }
       export const chosen = list.length > 3 ? keep : name;
       export const picked = [keep, name][1];
       export let replaced = keep; replaced = name;
       const holder = { method(x: number): number { return x; } };
       holder.method = (x): any => "m" + x;
       export const taken = holder.method;
       const wrap = <T extends Function>(inner: T): T => ((x: any) => "w" + inner(x)) as any;
       export const wrapped = wrap(keep);`,
      target,
    );
    expect(["chosen", "picked", "replaced", "taken", "wrapped"].map((key) => api[key]!(1))).toEqual([
      "s1",
      "s1",
      "s1",
      "m1",
      "w1",
    ]);
  });

  it("that the program calls itself with other values", { timeout: 120_000 }, async () => {
    const { api } = await load(
      `export function same(x: number): number { return x; }
       export function text(): number { return same("q" as any); }
       export function nothing(): number { return same(undefined as any); }
       export function preset(x: number = 7): number { return x; }`,
      target,
    );
    expect([api.same!(1), api.text!(), api.nothing!(), api.preset!(), api.preset!(2)]).toEqual([
      1,
      "q",
      undefined,
      7,
      2,
    ]);
  });

  it("do not take what the program passes on for what JavaScript passes", { timeout: 120_000 }, async () => {
    const { api } = await load(
      `let last: any = 0;
       export function keep(x: number): number { last = x; return 1; }
       export function pass(x: any): number { return keep(x); }
       export function seen(): number { return last; }`,
      target,
    );
    expect([api.pass!("abc"), api.seen!()]).toEqual([1, "abc"]);
  });

  it("see what a namespace and a store add to an object", { timeout: 120_000 }, async () => {
    const { api } = await load(
      {
        "./main.ts": `import { Size } from "./size"; import * as all from "./size";
          class Vector { x = 1; }
          namespace Vector { export const dimensions = 3; }
          (all.Size as any).Small = "s";
          export function dimensions(): number { return Vector.dimensions; }
          export function small(): number { return Size.Small; }`,
        "./size.ts": `export enum Size { Small = 1, Large = 4 }`,
      },
      target,
    );
    expect([api.dimensions!(), api.small!()]).toEqual([3, "s"]);
  });

  it("know the enums of other modules", { timeout: 120_000 }, async () => {
    const { api, bytes } = await load(
      {
        "./main.ts": `import { Size } from "./size"; export function large(): number { return Size.Large; }`,
        "./size.ts": `export enum Size { Small = 1, Large = 4 }`,
      },
      target,
    );
    expect(api.large!()).toBe(4);
    expect(bytes).toBeLessThan(100_000);
  });

  it("without the bridge leave out what is no number", { timeout: 120_000 }, async () => {
    const { api, warnings } = await load(
      `export function one(): number { return 1; } export function cast(): number { return "abc" as any; }`,
      target,
      "off",
    );
    expect([api.one!(), "cast" in api]).toEqual([1, false]);
    expect(warnings).toEqual([expect.stringContaining("does not export 'cast'")]);
  });
});
